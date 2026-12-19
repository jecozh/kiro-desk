import fs from 'node:fs/promises';
import path from 'node:path';
import type {
  ExternalOrigin,
  ExternalSessionListResponse,
  ExternalSessionSummary,
  ExternalTranscriptResponse,
} from '@kiro-desk/shared';
import { config } from '../config.js';
import { isValidSessionId, isWithinRoot } from '../util/paths.js';
import { hydrateTranscript } from './kiroFiles.js';
import { readV3Session, v3SessionDir, v3SessionDirs } from './kiroV3Files.js';

// Sessions in kiro's store that no Kiro Desk chat is bound to: made in a terminal or the Kiro
// IDE. Everything here only reads; kiro owns the files and the leases.

/** The message of the error externalTranscript throws for an id kiro has no session under. */
export const UNKNOWN_SESSION = 'Unknown session';

const KIRO_DESK_KEYS = new Set(['modeId', 'modelId', 'effortLevel']);
const SCAN_CONCURRENCY = 16;
const SCAN_TTL_MS = 5000;
const DEFAULT_LIMIT = 50;
const MAX_LIMIT = 200;

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);
const str = (v: unknown): string | undefined => (typeof v === 'string' ? v : undefined);

/** A lease's owner, as the lease file records it. The file's token is never read out. */
export interface LeaseInfo {
  clientName: string;
  pid: number;
  alive: boolean;
}

/**
 * Which program made a session. A heuristic: kiro records no client name in session.json,
 * so a lease's client name wins and the keys kiro put in `_meta.kiro` decide otherwise.
 */
export function classifyOrigin(meta: unknown, agentMode: string | undefined, lease?: { clientName?: string }): ExternalOrigin {
  const client = typeof lease?.clientName === 'string' ? lease.clientName.toLowerCase() : '';
  if (client.includes('ide')) return 'ide';
  if (client.includes('cli')) return 'terminal';
  if (client.includes('kiro-desk')) return 'desk';
  if (typeof agentMode === 'string' && agentMode.startsWith('kirocrew')) return 'other';
  const kiro = isRecord(meta) && isRecord(meta.kiro) ? meta.kiro : undefined;
  if (!kiro) return 'other';
  const keys = Object.keys(kiro);
  if (keys.includes('modeId') && keys.includes('modelId') && keys.every((k) => KIRO_DESK_KEYS.has(k))) return 'desk';
  if ('shellType' in kiro && 'policyPreset' in kiro) return 'ide';
  if (('shellType' in kiro || 'executionTarget' in kiro) && 'settings' in kiro) return 'terminal';
  return 'other';
}

export type AdoptErrorCode = 'invalid' | 'unknown' | 'subagent' | 'bound' | 'outside-root' | 'folder-missing' | 'held';

/** Why a session cannot be adopted. `chatId` says which chat has it, and `lease` who holds it. */
export class AdoptError extends Error {
  constructor(
    readonly code: AdoptErrorCode,
    message: string,
    readonly detail: { chatId?: string; lease?: { clientName: string; pid: number } } = {},
  ) {
    super(message);
    this.name = 'AdoptError';
  }
  get chatId() {
    return this.detail.chatId;
  }
  get lease() {
    return this.detail.lease;
  }
}

const leaseDir = () => path.join(path.dirname(config.kiroSessionsDir), 'session-leases');

function pidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === 'EPERM';
  }
}

/** Who holds a session open, or undefined without a readable lease. Reads only the client
 *  name and pid: the lease's token is a secret and goes nowhere. */
export async function readLease(sessionId: string): Promise<LeaseInfo | undefined> {
  if (!isValidSessionId(sessionId)) return undefined;
  try {
    const j: unknown = JSON.parse(await fs.readFile(path.join(leaseDir(), `${sessionId}.lease`), 'utf8'));
    if (!isRecord(j)) return undefined;
    const pid = j.pid;
    // A pid of 0 or below would signal a process group.
    if (typeof pid !== 'number' || !Number.isInteger(pid) || pid <= 0) return undefined;
    return { clientName: (str(j.clientName) ?? '').slice(0, 64), pid, alive: pidAlive(pid) };
  } catch {
    return undefined;
  }
}

/** Whether session.json marks a session as a subagent's. Unreadable counts as not. */
export async function isSubagentSession(dir: string): Promise<boolean> {
  try {
    const raw: unknown = JSON.parse(await fs.readFile(path.join(dir, 'session.json'), 'utf8'));
    return isRecord(raw) && !!raw.parentSessionId;
  } catch {
    return false;
  }
}

/** The ids that have a lease file, from one directory listing. */
async function leasedIds(): Promise<Set<string>> {
  try {
    return new Set((await fs.readdir(leaseDir())).filter((n) => n.endsWith('.lease')).map((n) => n.slice(0, -'.lease'.length)));
  } catch {
    return new Set();
  }
}

/** A session as the scan found it, before leases and the caller's filters. */
export interface ScannedSession {
  sessionId: string;
  title: string;
  cwd: string;
  createdAt: string;
  updatedAt: string;
  agentId?: string;
  modelId?: string;
  hasMessages: boolean;
  isSubagentChild: boolean;
  /** From the session file alone; a lease can change it. */
  origin: ExternalOrigin;
  agentMode?: string;
  meta?: unknown;
}

async function scanOne(sessionId: string, dir: string): Promise<ScannedSession | null> {
  let raw: unknown;
  try {
    raw = JSON.parse(await fs.readFile(path.join(dir, 'session.json'), 'utf8'));
  } catch {
    return null;
  }
  if (!isRecord(raw)) return null;
  const [persisted, size] = await Promise.all([
    readV3Session(dir),
    fs.stat(path.join(dir, 'messages.jsonl')).then((s) => s.size, () => 0),
  ]);
  if (!persisted) return null;
  const agentMode = str(raw.agentMode);
  return {
    sessionId,
    title: persisted.title,
    cwd: persisted.cwd,
    createdAt: persisted.createdAt,
    updatedAt: persisted.updatedAt,
    agentId: persisted.agentId,
    modelId: persisted.modelId,
    hasMessages: size > 0,
    isSubagentChild: !!raw.parentSessionId,
    origin: classifyOrigin(raw._meta, agentMode),
    agentMode,
    meta: raw._meta,
  };
}

async function mapLimit<T, R>(items: T[], limit: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const out = new Array<R>(items.length);
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      const i = next++;
      out[i] = await fn(items[i]!);
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return out;
}

/** Every session in the store, read with a bounded number of files open at once. */
export async function scanExternal(): Promise<ScannedSession[]> {
  const dirs = [...(await v3SessionDirs())];
  const scanned = await mapLimit(dirs, SCAN_CONCURRENCY, ([id, dir]) => scanOne(id, dir).catch(() => null));
  return scanned.filter((s): s is ScannedSession => s !== null);
}

// Only the scan is cached. Leases and the chats' bound ids change quickly, so they are
// applied on every request.
let cache: { dir: string; at: number; scan: Promise<ScannedSession[]> } | undefined;

export function clearExternalCache(): void {
  cache = undefined;
}

function cachedScan(): Promise<ScannedSession[]> {
  const now = Date.now();
  if (cache && cache.dir === config.kiroSessionsDir && now - cache.at < SCAN_TTL_MS) return cache.scan;
  const entry = { dir: config.kiroSessionsDir, at: now, scan: scanExternal() };
  cache = entry;
  entry.scan.catch(() => {
    if (cache === entry) cache = undefined;
  });
  return entry.scan;
}

export interface ListExternalOptions {
  boundIds: Set<string>;
  q?: string;
  /** One origin or several; a session matches any of them. */
  origin?: ExternalOrigin | ExternalOrigin[];
  cwd?: string;
  includeEmpty?: boolean;
  includeSubagents?: boolean;
  limit?: number;
  offset?: number;
}

const clampInt = (v: number | undefined, fallback: number, min: number, max: number): number =>
  typeof v === 'number' && Number.isFinite(v) ? Math.min(max, Math.max(min, Math.floor(v))) : fallback;

export async function listExternalSessions(opts: ListExternalOptions): Promise<ExternalSessionListResponse> {
  const q = opts.q?.trim().toLowerCase();
  let rows = (await cachedScan()).filter(
    (s) =>
      !opts.boundIds.has(s.sessionId) &&
      (opts.includeSubagents || !s.isSubagentChild) &&
      (opts.includeEmpty || s.hasMessages) &&
      (opts.cwd === undefined || s.cwd === opts.cwd) &&
      (!q || s.title.toLowerCase().includes(q) || s.cwd.toLowerCase().includes(q)),
  );

  // A lease can change a session's origin, so the filter needs the leases of the sessions
  // that have one. One listing says which, and no other lease file is opened.
  const leased = await leasedIds();
  const leases = new Map<string, LeaseInfo | undefined>();
  const leaseOf = async (id: string) => {
    if (!leased.has(id)) return undefined;
    if (!leases.has(id)) leases.set(id, await readLease(id));
    return leases.get(id);
  };
  const originOf = async (s: ScannedSession) => {
    const lease = await leaseOf(s.sessionId);
    return lease ? classifyOrigin(s.meta, s.agentMode, lease) : s.origin;
  };
  // The counts ignore the origin filter, so a chip can show how many it would add.
  const origins = await mapLimit(rows, SCAN_CONCURRENCY, originOf);
  const counts: Record<ExternalOrigin, number> = { ide: 0, terminal: 0, desk: 0, other: 0 };
  for (const o of origins) counts[o]++;
  if (opts.origin !== undefined) {
    const wanted = new Set(Array.isArray(opts.origin) ? opts.origin : [opts.origin]);
    rows = rows.filter((_, i) => wanted.has(origins[i]!));
  }

  rows.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt) || a.sessionId.localeCompare(b.sessionId));
  const offset = clampInt(opts.offset, 0, 0, Number.MAX_SAFE_INTEGER);
  const limit = clampInt(opts.limit, DEFAULT_LIMIT, 1, MAX_LIMIT);
  const page = await mapLimit(rows.slice(offset, offset + limit), SCAN_CONCURRENCY, async (s): Promise<ExternalSessionSummary> => {
    const lease = await leaseOf(s.sessionId);
    return {
      sessionId: s.sessionId,
      title: s.title,
      cwd: s.cwd,
      createdAt: s.createdAt,
      updatedAt: s.updatedAt,
      origin: lease ? classifyOrigin(s.meta, s.agentMode, lease) : s.origin,
      ...(s.agentId ? { agentId: s.agentId } : {}),
      ...(s.modelId ? { modelId: s.modelId } : {}),
      hasMessages: s.hasMessages,
      outsideRoot: !s.cwd || !isWithinRoot(config.fileRoot, s.cwd),
      ...(lease?.alive ? { lease: { clientName: lease.clientName, pid: lease.pid } } : {}),
    };
  });
  return { sessions: page, total: rows.length, counts };
}

/** One session's conversation from kiro's files, paged like a chat's. Throws for an id
 *  kiro has no session under. */
export async function externalTranscript(sessionId: string, offset: number, limit: number): Promise<ExternalTranscriptResponse> {
  if (!(await v3SessionDir(sessionId))) throw new Error(UNKNOWN_SESSION);
  const [transcript, lease] = await Promise.all([hydrateTranscript(sessionId, new Map(), []), readLease(sessionId)]);
  const start = Math.max(0, Math.min(offset, transcript.length));
  const end = Math.max(start, Math.min(start + limit, transcript.length));
  return { items: transcript.slice(start, end), total: transcript.length, live: !!lease?.alive };
}
