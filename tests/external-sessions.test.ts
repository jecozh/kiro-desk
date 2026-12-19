// External sessions: the read-only listing of sessions in kiro's store that no chat is
// bound to, and their transcripts. Fixtures are written the way kiro V3 stores a session,
// under a temp kiro home, so nothing reads ~/.kiro and no kiro binary runs.

import { describe, it, before, beforeEach, after, mock } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import Fastify, { type FastifyInstance } from 'fastify';
import type { ExternalSessionListResponse, ExternalSessionSummary, ExternalTranscriptResponse } from '@kiro-desk/shared';
import { config } from '../server/src/config.js';
import { closeDb, db } from '../server/src/session/db.js';
import { ChatStore } from '../server/src/session/chatStore.js';
import { SessionManager } from '../server/src/session/SessionManager.js';
import { classifyOrigin, clearExternalCache, readLease } from '../server/src/session/externalSessions.js';
import { registerAuth } from '../server/src/routes/auth.js';
import { registerExternalRoutes } from '../server/src/routes/external.js';
import { fakeKiroProcess, noopLogger, type V3Line } from './helpers.js';

// kiro's home is <base>/kiro: sessions in kiro/sessions, leases in kiro/session-leases.
const base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'kiro-desk-external-')));
const dataDir = path.join(base, 'data');
const kiroHome = path.join(base, 'kiro');
const sessionsDir = path.join(kiroHome, 'sessions');
const leasesDir = path.join(kiroHome, 'session-leases');
const root = path.join(base, 'work');
const elsewhere = path.join(base, 'elsewhere');

const prev = {
  kiroDeskDataDir: config.kiroDeskDataDir,
  kiroSessionsDir: config.kiroSessionsDir,
  fileRoot: config.fileRoot,
  defaultCwd: config.defaultCwd,
  token: config.token,
};
Object.assign(config, {
  kiroDeskDataDir: dataDir,
  kiroSessionsDir: sessionsDir,
  fileRoot: root,
  defaultCwd: root,
  token: 'external-test-token',
});
closeDb();

after(() => {
  closeDb();
  Object.assign(config, prev);
  fs.rmSync(base, { recursive: true, force: true });
});

const LEASE_TOKEN = 'LEASE-SECRET-3f9c1d7a-do-not-leak';

const KIRO_DESK = { modeId: 'kiro-desk', modelId: 'auto', effortLevel: 'high' };
const IDE = { shellType: 'zsh', policyPreset: ['default'], settings: {} };
const TERMINAL = { shellType: 'zsh', settings: {} };
const OTHER = { customAgents: [] };

interface Fixture {
  id: string;
  cwd?: string;
  title?: string;
  meta?: Record<string, unknown>;
  agentMode?: string;
  parent?: string;
  /** The time of the one prompt, which dates the session. */
  at?: string;
  /** 'none': no messages.jsonl, 'empty': a zero-byte one. Otherwise a prompt and a reply. */
  messages?: 'none' | 'empty' | V3Line[];
}

const nowIso = '2026-11-10T10:00:00.000Z';
const msg = (id: string, payload: Record<string, unknown>, timestamp = nowIso): V3Line => ({ id, timestamp, payload });
const turn = (n: number, at = nowIso): V3Line[] => [
  msg(`u${n}`, { type: 'user', content: `prompt ${n}` }, at),
  msg(`a${n}`, { type: 'assistant', content: `reply ${n}` }, at),
];

/** Writes one session the way kiro V3 does and returns its directory. */
function fixture(f: Fixture): string {
  const cwd = f.cwd ?? path.join(root, 'proj');
  const workspace = crypto.createHash('sha256').update(cwd).digest('hex').slice(0, 16);
  const dir = path.join(sessionsDir, workspace, f.id);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(
    path.join(dir, 'session.json'),
    JSON.stringify({
      schemaVersion: '1.0.0',
      id: f.id,
      title: f.title ?? 'New Session',
      agentMode: f.agentMode ?? 'vibe',
      workspacePaths: cwd ? [cwd] : [],
      createdAt: '2026-11-01T00:00:00.000Z',
      lastModifiedAt: '2026-11-01T00:00:01.000Z',
      modelId: 'claude-test',
      _meta: { kiro: f.meta ?? TERMINAL },
      ...(f.parent ? { parentSessionId: f.parent, createdReason: 'subagent' } : {}),
    }),
  );
  const messages = f.messages ?? turn(1, f.at ?? nowIso);
  if (messages === 'empty') fs.writeFileSync(path.join(dir, 'messages.jsonl'), '');
  else if (messages !== 'none') fs.writeFileSync(path.join(dir, 'messages.jsonl'), messages.map((l) => JSON.stringify(l)).join('\n') + '\n');
  return dir;
}

function writeLease(id: string, lease: { clientName?: string; pid?: unknown }): void {
  fs.mkdirSync(leasesDir, { recursive: true });
  fs.writeFileSync(
    path.join(leasesDir, `${id}.lease`),
    JSON.stringify({ v: 1, parentPid: 1, hostId: 'h', acquiredAt: nowIso, token: LEASE_TOKEN, ...lease }),
  );
}

/** A pid no process has: the kernel says ESRCH for it. */
function deadPid(): number {
  for (const pid of [3_999_001, 2_000_000_001, 999_983, 899_981]) {
    try {
      process.kill(pid, 0);
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'ESRCH') return pid;
    }
  }
  throw new Error('no unused pid found');
}

/** Every file and directory under the dirs, with size and mtime, to prove nothing changed. */
function snapshot(): string[] {
  const out: string[] = [];
  const walk = (p: string) => {
    const st = fs.lstatSync(p);
    out.push(`${p}|${st.isDirectory() ? 'd' : st.size}|${st.mtimeMs}`);
    if (st.isDirectory()) for (const n of fs.readdirSync(p).sort()) walk(path.join(p, n));
  };
  for (const d of [sessionsDir, leasesDir]) if (fs.existsSync(d)) walk(d);
  return out;
}

const store = new ChatStore();
let sessionCount = 0;

beforeEach(() => {
  mock.restoreAll();
  for (const d of [sessionsDir, leasesDir]) {
    fs.rmSync(d, { recursive: true, force: true });
    fs.mkdirSync(d, { recursive: true });
  }
  fs.mkdirSync(root, { recursive: true });
  fs.mkdirSync(elsewhere, { recursive: true });
  clearExternalCache();
  db().exec('DELETE FROM chats;');
});

describe('classifyOrigin', () => {
  it('tells the four origins apart by the keys kiro wrote in _meta.kiro', () => {
    assert.equal(classifyOrigin({ kiro: KIRO_DESK }, 'kiro-desk'), 'desk');
    assert.equal(classifyOrigin({ kiro: { modeId: 'kiro-desk', modelId: 'auto' } }, 'kiro-desk'), 'desk');
    assert.equal(classifyOrigin({ kiro: IDE }, 'vibe'), 'ide');
    assert.equal(classifyOrigin({ kiro: TERMINAL }, 'vibe'), 'terminal');
    assert.equal(classifyOrigin({ kiro: { executionTarget: { kind: 'local' }, settings: {} } }, 'vibe'), 'terminal');
    assert.equal(classifyOrigin({ kiro: OTHER }, 'kirocrew-lead'), 'other');
  });

  it('does not take a near miss for a known origin', () => {
    assert.equal(classifyOrigin({ kiro: { ...KIRO_DESK, extra: 1 } }, 'kiro-desk'), 'other');
    assert.equal(classifyOrigin({ kiro: { effortLevel: 'high' } }, 'kiro-desk'), 'other');
    assert.equal(classifyOrigin({ kiro: { shellType: 'zsh' } }, 'vibe'), 'other');
    assert.equal(classifyOrigin({ kiro: { policyPreset: [], settings: {} } }, 'vibe'), 'other');
    assert.equal(classifyOrigin({ kiro: { ...TERMINAL, customAgents: [] } }, 'kirocrew-x'), 'other');
  });

  it('lets a lease name the client over the keys', () => {
    assert.equal(classifyOrigin({ kiro: TERMINAL }, 'vibe', { clientName: 'kiro-ide' }), 'ide');
    assert.equal(classifyOrigin({ kiro: IDE }, 'vibe', { clientName: 'KIRO-CLI' }), 'terminal');
    assert.equal(classifyOrigin({ kiro: OTHER }, 'vibe', { clientName: 'kiro-desk' }), 'desk');
    // A name that says nothing leaves the keys to decide.
    assert.equal(classifyOrigin({ kiro: IDE }, 'vibe', { clientName: 'vscode' }), 'ide');
    assert.equal(classifyOrigin({ kiro: IDE }, 'vibe', {}), 'ide');
  });

  it('answers other for input it does not understand', () => {
    for (const meta of [undefined, null, 'x', 7, [], {}, { kiro: null }, { kiro: [] }, { kiro: 'x' }, { kiro: {} }]) {
      assert.equal(classifyOrigin(meta, undefined), 'other', JSON.stringify(meta));
    }
    assert.equal(classifyOrigin({ kiro: IDE }, undefined, { clientName: 7 as unknown as string }), 'ide');
  });
});

describe('readLease', () => {
  it('reports a live owner, a dead one, and none', async () => {
    writeLease('sess_live', { clientName: 'kiro-ide', pid: process.pid });
    const dead = deadPid();
    writeLease('sess_dead', { clientName: 'kiro-cli', pid: dead });
    assert.deepEqual(await readLease('sess_live'), { clientName: 'kiro-ide', pid: process.pid, alive: true });
    assert.deepEqual(await readLease('sess_dead'), { clientName: 'kiro-cli', pid: dead, alive: false });
    assert.equal(await readLease('sess_none'), undefined);
  });

  it('never carries the token', async () => {
    writeLease('sess_tok', { clientName: 'kiro-ide', pid: process.pid });
    const lease = await readLease('sess_tok');
    assert.deepEqual(Object.keys(lease!).sort(), ['alive', 'clientName', 'pid']);
    assert.ok(!JSON.stringify(lease).includes(LEASE_TOKEN));
  });

  it('ignores a lease file it cannot use', async () => {
    fs.writeFileSync(path.join(leasesDir, 'sess_garbage.lease'), '{not json');
    fs.writeFileSync(path.join(leasesDir, 'sess_array.lease'), '[1,2]');
    fs.writeFileSync(path.join(leasesDir, 'sess_empty.lease'), '');
    // A pid of 0 or below would make kill() signal a process group.
    for (const [i, pid] of [0, -1, 1.5, '12', null].entries()) writeLease(`sess_pid${i}`, { clientName: 'kiro-ide', pid });
    for (const id of ['sess_garbage', 'sess_array', 'sess_empty', 'sess_pid0', 'sess_pid1', 'sess_pid2', 'sess_pid3', 'sess_pid4']) {
      assert.equal(await readLease(id), undefined, id);
    }
  });

  it('does not follow an id out of the lease directory', async () => {
    // A real, readable lease of a live process, one level above where leases live.
    fs.writeFileSync(path.join(kiroHome, 'escape.lease'), JSON.stringify({ clientName: 'kiro-ide', pid: process.pid, token: LEASE_TOKEN }));
    for (const id of ['../escape', '..', '.', 'a/../../escape', '..%2Fescape', 'x/y', '']) {
      assert.equal(await readLease(id), undefined, id);
    }
  });
});

describe('/api/external-sessions', () => {
  let app: FastifyInstance;
  let manager: SessionManager;
  let cookie: string;

  before(async () => {
    manager = new SessionManager(noopLogger(), { spawn: () => fakeKiroProcess({ sessionId: `sess_external_${sessionCount++}` }) });
    app = Fastify();
    await registerAuth(app);
    registerExternalRoutes(app, manager);
    await app.ready();
    const login = await app.inject({ method: 'POST', url: '/api/login', payload: { token: config.token } });
    assert.equal(login.statusCode, 200);
    const set = login.headers['set-cookie'];
    cookie = String(Array.isArray(set) ? set[0] : set).split(';')[0]!;
  });

  after(async () => {
    manager.disposeAll();
    await app.close();
  });

  const get = (url: string, authed = true) => app.inject({ method: 'GET', url, headers: authed ? { cookie } : {} });
  const list = async (query = ''): Promise<ExternalSessionListResponse> => {
    const res = await get(`/api/external-sessions${query ? `?${query}` : ''}`);
    assert.equal(res.statusCode, 200, res.body);
    return res.json<ExternalSessionListResponse>();
  };
  const ids = (r: ExternalSessionListResponse) => r.sessions.map((s) => s.sessionId);
  const transcript = (id: string, query = '') => get(`/api/external-sessions/${encodeURIComponent(id)}/transcript${query ? `?${query}` : ''}`);

  it('answers 401 to both routes without a session when a token is set', async () => {
    fixture({ id: 'sess_a' });
    for (const url of ['/api/external-sessions', '/api/external-sessions/sess_a/transcript']) {
      const res = await get(url, false);
      assert.equal(res.statusCode, 401, url);
      assert.ok(!res.body.includes('sess_a'));
    }
  });

  it('lists a session with the fields the client needs, and a placeholder title as empty', async () => {
    fixture({ id: 'sess_a', cwd: path.join(root, 'proj'), meta: IDE, at: '2026-11-10T09:00:00.000Z' });
    fixture({ id: 'sess_b', title: 'Fix the parser', meta: TERMINAL, agentMode: 'kiro-desk' });
    const r = await list();
    assert.equal(r.total, 2);
    const a = r.sessions.find((s) => s.sessionId === 'sess_a')!;
    assert.deepEqual(a, {
      sessionId: 'sess_a',
      title: '',
      cwd: path.join(root, 'proj'),
      createdAt: '2026-11-01T00:00:00.000Z',
      updatedAt: '2026-11-10T09:00:00.000Z',
      origin: 'ide',
      agentId: 'vibe',
      modelId: 'claude-test',
      hasMessages: true,
      outsideRoot: false,
    });
    const b = r.sessions.find((s) => s.sessionId === 'sess_b')!;
    assert.equal(b.title, 'Fix the parser');
    assert.equal(b.origin, 'terminal');
    assert.equal(b.agentId, 'kiro-desk');
  });

  it('classifies the four origins from the session files', async () => {
    fixture({ id: 'sess_kiro_desk', meta: KIRO_DESK, agentMode: 'kiro-desk' });
    fixture({ id: 'sess_ide', meta: IDE });
    fixture({ id: 'sess_term', meta: TERMINAL });
    fixture({ id: 'sess_other', meta: OTHER, agentMode: 'kirocrew-lead' });
    const byId = new Map((await list()).sessions.map((s) => [s.sessionId, s.origin]));
    assert.deepEqual(Object.fromEntries(byId), { sess_kiro_desk: 'desk', sess_ide: 'ide', sess_term: 'terminal', sess_other: 'other' });
  });

  it('leaves out sessions a chat is bound to, without waiting for the cache', async () => {
    fixture({ id: 'sess_bound' });
    fixture({ id: 'sess_free' });
    assert.deepEqual(ids(await list()).sort(), ['sess_bound', 'sess_free']);
    store.create('chat-1');
    store.bindSession('chat-1', 'sess_bound');
    assert.deepEqual(ids(await list()), ['sess_free']);
    assert.equal((await list()).total, 1);
  });

  it('hides subagent children and empty sessions unless asked', async () => {
    fixture({ id: 'sess_main' });
    fixture({ id: 'sess_child', parent: 'sess_main' });
    fixture({ id: 'sess_nofile', messages: 'none' });
    fixture({ id: 'sess_zero', messages: 'empty' });
    assert.deepEqual(ids(await list()), ['sess_main']);
    assert.deepEqual(ids(await list('includeSubagents=true')).sort(), ['sess_child', 'sess_main']);
    assert.deepEqual(ids(await list('includeEmpty=1')).sort(), ['sess_main', 'sess_nofile', 'sess_zero']);
    const all = await list('includeEmpty=true&includeSubagents=1');
    assert.equal(all.total, 4);
    assert.equal(all.sessions.find((s) => s.sessionId === 'sess_nofile')!.hasMessages, false);
    assert.equal(all.sessions.find((s) => s.sessionId === 'sess_zero')!.hasMessages, false);
    assert.equal(all.sessions.find((s) => s.sessionId === 'sess_main')!.hasMessages, true);
    // Any other value is not a yes.
    assert.deepEqual(ids(await list('includeEmpty=yes&includeSubagents=false')), ['sess_main']);
  });

  it('filters by text, by origin and by cwd', async () => {
    const proj = path.join(root, 'Alpha-Repo');
    fixture({ id: 'sess_1', title: 'Parser Bug', cwd: proj, meta: IDE });
    fixture({ id: 'sess_2', title: 'a+b (draft)', cwd: path.join(root, 'beta'), meta: TERMINAL });
    fixture({ id: 'sess_3', title: 'Other thing', cwd: path.join(root, 'beta'), meta: OTHER });
    assert.deepEqual(ids(await list('q=PARSER')), ['sess_1']);
    assert.deepEqual(ids(await list('q=alpha-repo')), ['sess_1']);
    // Matches the cwd and the title as plain text, not as a pattern.
    assert.deepEqual(ids(await list('q=a%2Bb')), ['sess_2']);
    assert.deepEqual(ids(await list('q=.*')), []);
    assert.deepEqual(ids(await list('q=%28')), ['sess_2']);
    assert.deepEqual(ids(await list('origin=ide')), ['sess_1']);
    assert.deepEqual(ids(await list('origin=other')), ['sess_3']);
    assert.deepEqual(ids(await list('origin=desk')), []);
    assert.deepEqual(ids(await list(`cwd=${encodeURIComponent(path.join(root, 'beta'))}`)).sort(), ['sess_2', 'sess_3']);
    // Exact, not a prefix.
    assert.deepEqual(ids(await list(`cwd=${encodeURIComponent(root)}`)), []);
    assert.deepEqual(ids(await list(`origin=other&cwd=${encodeURIComponent(path.join(root, 'beta'))}&q=thing`)), ['sess_3']);
    assert.equal((await list('q=nomatch')).total, 0);
  });

  it('answers 400 for an origin it does not know', async () => {
    for (const origin of ['vim', 'IDE', '']) {
      const res = await get(`/api/external-sessions?origin=${origin}`);
      assert.equal(res.statusCode, 400, origin);
      assert.equal(typeof res.json<{ error: string }>().error, 'string');
    }
  });

  it('takes a comma-separated list of origins and matches any of them', async () => {
    fixture({ id: 'sess_i', meta: IDE });
    fixture({ id: 'sess_t', meta: TERMINAL });
    fixture({ id: 'sess_c', meta: KIRO_DESK, agentMode: 'kiro-desk' });
    fixture({ id: 'sess_o', meta: OTHER, agentMode: 'kirocrew-lead' });
    assert.deepEqual(ids(await list('origin=ide,terminal,desk')).sort(), ['sess_c', 'sess_i', 'sess_t']);
    assert.deepEqual(ids(await list('origin=other,ide')).sort(), ['sess_i', 'sess_o']);
    assert.deepEqual(ids(await list('origin=terminal,terminal')), ['sess_t']);
    assert.equal((await list('origin=ide,terminal,desk')).total, 3);
    // A lease still decides the origin of a session in a list.
    writeLease('sess_t', { clientName: 'kiro-ide', pid: process.pid });
    assert.deepEqual(ids(await list('origin=ide,desk')).sort(), ['sess_c', 'sess_i', 'sess_t']);
    assert.deepEqual(ids(await list('origin=terminal,other')), ['sess_o']);
  });

  it('answers 400 when any member of an origin list is unknown', async () => {
    for (const origin of ['ide,vim', 'ide,', ',ide', 'ide,,terminal', 'IDE,terminal', 'ide terminal']) {
      const res = await get(`/api/external-sessions?origin=${encodeURIComponent(origin)}`);
      assert.equal(res.statusCode, 400, origin);
      assert.equal(typeof res.json<{ error: string }>().error, 'string');
    }
    // A repeated parameter is a list too, and held to the same rule.
    assert.equal((await get('/api/external-sessions?origin=ide&origin=vim')).statusCode, 400);
    assert.equal((await get('/api/external-sessions?origin=ide&origin=terminal')).statusCode, 200);
  });

  it('counts the sessions per origin, ignoring the origin filter but not the others', async () => {
    fixture({ id: 'sess_i1', title: 'alpha one', meta: IDE });
    fixture({ id: 'sess_i2', title: 'alpha two', meta: IDE });
    fixture({ id: 'sess_t1', title: 'alpha three', meta: TERMINAL });
    fixture({ id: 'sess_t2', title: 'beta', meta: TERMINAL, cwd: path.join(root, 'beta') });
    fixture({ id: 'sess_c1', title: 'alpha four', meta: KIRO_DESK, agentMode: 'kiro-desk' });
    fixture({ id: 'sess_o1', title: 'alpha five', meta: OTHER, agentMode: 'kirocrew-lead' });
    fixture({ id: 'sess_e1', title: 'alpha empty', meta: IDE, messages: 'none' });
    fixture({ id: 'sess_s1', title: 'alpha child', meta: IDE, parent: 'sess_i1' });
    const none = { ide: 0, terminal: 0, desk: 0, other: 0 };

    // The default view: no empty sessions and no subagent children.
    assert.deepEqual((await list()).counts, { ide: 2, terminal: 2, desk: 1, other: 1 });
    // The origin filter changes the rows and the total but not the counts.
    const only = await list('origin=ide');
    assert.deepEqual([only.total, only.counts], [2, { ide: 2, terminal: 2, desk: 1, other: 1 }]);
    assert.deepEqual((await list('origin=other,desk&limit=1')).counts, { ide: 2, terminal: 2, desk: 1, other: 1 });
    // The other filters narrow them.
    assert.deepEqual((await list('q=alpha')).counts, { ide: 2, terminal: 1, desk: 1, other: 1 });
    assert.deepEqual((await list('q=ALPHA&origin=terminal')).counts, { ide: 2, terminal: 1, desk: 1, other: 1 });
    assert.deepEqual((await list('q=nomatch')).counts, none);
    assert.deepEqual((await list(`cwd=${encodeURIComponent(path.join(root, 'beta'))}`)).counts, { ...none, terminal: 1 });
    assert.deepEqual((await list('includeEmpty=1')).counts, { ide: 3, terminal: 2, desk: 1, other: 1 });
    assert.deepEqual((await list('includeEmpty=1&includeSubagents=1')).counts, { ide: 4, terminal: 2, desk: 1, other: 1 });
    // The counts add up to the total when no origin is asked for.
    const all = await list();
    assert.equal(Object.values(all.counts).reduce((a, b) => a + b, 0), all.total);

    // A session bound to a chat is in no count.
    store.create('chat-count');
    store.bindSession('chat-count', 'sess_i1');
    assert.deepEqual((await list()).counts, { ide: 1, terminal: 2, desk: 1, other: 1 });

    // A lease moves a session from the origin the files say to the one it names.
    writeLease('sess_t1', { clientName: 'kiro-ide', pid: process.pid });
    assert.deepEqual((await list()).counts, { ide: 2, terminal: 1, desk: 1, other: 1 });
    assert.deepEqual((await list('origin=terminal')).counts, { ide: 2, terminal: 1, desk: 1, other: 1 });
  });

  it('sorts by the latest prompt, then by id, and pages with a total', async () => {
    for (const [id, at] of [
      ['sess_c', '2026-11-10T10:00:00.000Z'],
      ['sess_old', '2026-11-01T10:00:00.000Z'],
      ['sess_b', '2026-11-10T10:00:00.000Z'],
      ['sess_new', '2026-11-12T10:00:00.000Z'],
      ['sess_a', '2026-11-10T10:00:00.000Z'],
    ] as const) fixture({ id, at });
    const order = ['sess_new', 'sess_a', 'sess_b', 'sess_c', 'sess_old'];
    assert.deepEqual(ids(await list()), order);
    const p1 = await list('limit=2&offset=0');
    const p2 = await list('limit=2&offset=2');
    const p3 = await list('limit=2&offset=4');
    assert.deepEqual([ids(p1), ids(p2), ids(p3)], [order.slice(0, 2), order.slice(2, 4), order.slice(4)]);
    assert.deepEqual([p1.total, p2.total, p3.total], [5, 5, 5]);
    const past = await list('limit=2&offset=50');
    assert.deepEqual([past.sessions.length, past.total], [0, 5]);
    // Total counts what the filters keep, not the page.
    assert.equal((await list('q=nomatch&limit=1')).total, 0);
  });

  it('breaks a tie in time by id whatever order the directories come in', async () => {
    // Each in a workspace of its own, so the directory listing does not come back in id order.
    const tied = Array.from({ length: 12 }, (_, i) => `sess_tie${String.fromCharCode(97 + ((i * 7) % 12))}`);
    tied.forEach((id, i) => fixture({ id, cwd: path.join(root, `tie${i}`) }));
    assert.deepEqual(ids(await list()), [...tied].sort());
  });

  it('clamps paging values instead of failing on them', async () => {
    for (let i = 0; i < 205; i++) fixture({ id: `sess_n${String(i).padStart(3, '0')}`, at: `2026-11-10T10:${String(i % 60).padStart(2, '0')}:00.000Z` });
    const all = (await list()).sessions;
    assert.equal(all.length, 50);
    assert.equal((await list()).total, 205);
    assert.equal((await list('limit=abc&offset=abc')).sessions.length, 50);
    assert.equal((await list('limit=100000')).sessions.length, 200);
    assert.equal((await list('limit=0')).sessions.length, 1);
    assert.equal((await list('limit=-7')).sessions.length, 1);
    assert.equal((await list('limit=3.9')).sessions.length, 3);
    assert.deepEqual(ids(await list('offset=-5&limit=3')), ids(await list('offset=0&limit=3')));
    assert.deepEqual(ids(await list('offset=1e3&limit=3')), ids(await list('offset=1&limit=3')));
    assert.equal((await list('offset=99999999999999999999')).sessions.length, 0);
  });

  it('marks a cwd outside the file root, and an empty one', async () => {
    fixture({ id: 'sess_in', cwd: path.join(root, 'deep', 'er') });
    fixture({ id: 'sess_root', cwd: root });
    fixture({ id: 'sess_out', cwd: path.join(elsewhere, 'proj') });
    // Shares the root's name as a prefix without being inside it.
    fixture({ id: 'sess_prefix', cwd: `${root}-sibling` });
    fixture({ id: 'sess_nocwd', cwd: '' });
    const by = new Map((await list()).sessions.map((s) => [s.sessionId, s.outsideRoot]));
    assert.deepEqual(Object.fromEntries(by), { sess_in: false, sess_root: false, sess_out: true, sess_prefix: true, sess_nocwd: true });
  });

  it('shows a live lease and leaves out a dead or missing one', async () => {
    fixture({ id: 'sess_live', meta: TERMINAL });
    fixture({ id: 'sess_dead', meta: TERMINAL });
    fixture({ id: 'sess_none', meta: TERMINAL });
    fixture({ id: 'sess_bad', meta: TERMINAL });
    writeLease('sess_live', { clientName: 'kiro-ide', pid: process.pid });
    writeLease('sess_dead', { clientName: 'kiro-ide', pid: deadPid() });
    fs.writeFileSync(path.join(leasesDir, 'sess_bad.lease'), '{"pid": ');
    const by = new Map<string, ExternalSessionSummary>((await list()).sessions.map((s) => [s.sessionId, s]));
    assert.deepEqual(by.get('sess_live')!.lease, { clientName: 'kiro-ide', pid: process.pid });
    for (const id of ['sess_dead', 'sess_none', 'sess_bad']) assert.equal(by.get(id)!.lease, undefined, id);
    // The client name wins over the keys, even for a lease whose owner is gone.
    assert.equal(by.get('sess_live')!.origin, 'ide');
    assert.equal(by.get('sess_dead')!.origin, 'ide');
    assert.equal(by.get('sess_none')!.origin, 'terminal');
    assert.equal(by.get('sess_bad')!.origin, 'terminal');
  });

  it('filters by the origin a lease names, not only by the keys', async () => {
    fixture({ id: 'sess_t', meta: TERMINAL });
    fixture({ id: 'sess_u', meta: TERMINAL });
    writeLease('sess_t', { clientName: 'kiro-ide', pid: process.pid });
    assert.deepEqual(ids(await list('origin=ide')), ['sess_t']);
    assert.deepEqual(ids(await list('origin=terminal')), ['sess_u']);
  });

  it('never puts the lease token in a response', async () => {
    fixture({ id: 'sess_tok', meta: IDE, messages: turn(1) });
    fixture({ id: 'sess_tok2', meta: TERMINAL });
    writeLease('sess_tok', { clientName: 'kiro-ide', pid: process.pid });
    writeLease('sess_tok2', { clientName: 'kiro-cli', pid: deadPid() });
    const responses = [
      await get('/api/external-sessions?includeEmpty=1&includeSubagents=1'),
      await get('/api/external-sessions?origin=ide'),
      await transcript('sess_tok'),
      await transcript('sess_tok2'),
      await transcript('sess_missing'),
      await transcript('..%2Fescape'),
    ];
    for (const res of responses) assert.ok(!res.body.includes(LEASE_TOKEN), res.body.slice(0, 80));
    assert.ok(!JSON.stringify(await manager.listExternalSessions({ includeEmpty: true })).includes(LEASE_TOKEN));
    assert.ok(!JSON.stringify(await manager.getExternalTranscript('sess_tok', 0, 10)).includes(LEASE_TOKEN));
    // The test is only worth something if the lease was there to leak.
    assert.equal((await list()).sessions.find((s) => s.sessionId === 'sess_tok')!.lease?.pid, process.pid);
  });

  it('serves a transcript in pages and says how many items there are', async () => {
    fixture({ id: 'sess_t', messages: [...turn(1), ...turn(2), ...turn(3)] });
    const full = (await transcript('sess_t')).json<ExternalTranscriptResponse>();
    const text = (r: ExternalTranscriptResponse) =>
      r.items.map((it) => (it.type === 'message' ? `${it.message.role}:${it.message.text}` : it.type));
    assert.deepEqual(text(full), ['user:prompt 1', 'assistant:reply 1', 'user:prompt 2', 'assistant:reply 2', 'user:prompt 3', 'assistant:reply 3']);
    assert.equal(full.total, 6);
    assert.equal(full.live, false);
    const mid = (await transcript('sess_t', 'offset=2&limit=2')).json<ExternalTranscriptResponse>();
    assert.deepEqual(text(mid), ['user:prompt 2', 'assistant:reply 2']);
    assert.equal(mid.total, 6);
    const tail = (await transcript('sess_t', 'offset=5&limit=100')).json<ExternalTranscriptResponse>();
    assert.deepEqual(text(tail), ['assistant:reply 3']);
    const past = (await transcript('sess_t', 'offset=60&limit=5')).json<ExternalTranscriptResponse>();
    assert.deepEqual([past.items.length, past.total], [0, 6]);
    for (const q of ['offset=-1', 'limit=0', 'limit=-3', 'offset=x', 'limit=y']) {
      assert.equal((await transcript('sess_t', q)).statusCode, 400, q);
    }
  });

  it('hydrates a conversation whose last line kiro was still writing', async () => {
    const dir = fixture({ id: 'sess_torn', messages: [...turn(1), ...turn(2)] });
    fs.appendFileSync(path.join(dir, 'messages.jsonl'), '{"id":"a3","timestamp":"2026-11-10T10:00:00.000Z","payload":{"type":"assistant","content":"half a rep');
    const res = await transcript('sess_torn', 'offset=1&limit=2');
    assert.equal(res.statusCode, 200, res.body);
    const body = res.json<ExternalTranscriptResponse>();
    assert.equal(body.total, 4);
    assert.deepEqual(
      body.items.map((it) => (it.type === 'message' ? it.message.text : it.type)),
      ['reply 1', 'prompt 2'],
    );
    // A line that is not JSON in the middle of the file is skipped too.
    fs.appendFileSync(path.join(dir, 'messages.jsonl'), '\nnot json at all\n');
    assert.equal((await transcript('sess_torn')).json<ExternalTranscriptResponse>().total, 4);
  });

  it('reports a failure other than a missing session as a server error', async () => {
    fixture({ id: 'sess_boom' });
    mock.method(manager, 'getExternalTranscript', async () => {
      throw new Error('disk on fire');
    });
    assert.equal((await transcript('sess_boom')).statusCode, 500);
  });

  it('flags a transcript as live while a program holds the session', async () => {
    fixture({ id: 'sess_live' });
    fixture({ id: 'sess_dead' });
    writeLease('sess_live', { clientName: 'kiro-cli', pid: process.pid });
    writeLease('sess_dead', { clientName: 'kiro-cli', pid: deadPid() });
    assert.equal((await transcript('sess_live')).json<ExternalTranscriptResponse>().live, true);
    assert.equal((await transcript('sess_dead')).json<ExternalTranscriptResponse>().live, false);
  });

  it('answers 404 for an unknown session and 400 for an id that is not one', async () => {
    fixture({ id: 'sess_known' });
    assert.equal((await transcript('sess_unknown')).statusCode, 404);
    assert.equal((await transcript('sess_known')).statusCode, 200);
    // A file outside the sessions directory that the id would reach if it were joined in.
    fs.writeFileSync(path.join(base, 'kiro', 'session.json'), '{"id":"x"}');
    fs.mkdirSync(path.join(sessionsDir, 'abc'), { recursive: true });
    for (const id of ['../x', '../../kiro', 'a/b', 'a b', 'x'.repeat(65), 'x'.repeat(100), '%00']) {
      const res = await get(`/api/external-sessions/${encodeURIComponent(id)}/transcript`);
      assert.equal(res.statusCode, 400, id);
    }
    // Past the router's own limit on a parameter it is refused before the handler runs.
    assert.ok((await transcript('x'.repeat(300))).statusCode >= 400);
    // The router never hands over a bare dot segment, so the layer below is checked directly.
    for (const id of ['..', '.', '../x', '../../kiro']) {
      await assert.rejects(manager.getExternalTranscript(id, 0, 10), /Unknown session/, id);
    }
    // Not reached with an encoded slash left in either.
    assert.equal((await get('/api/external-sessions/..%2F..%2Fkiro/transcript')).statusCode, 400);
  });

  it('does not touch the store: no file is created, changed or removed by any call', async () => {
    fixture({ id: 'sess_p', meta: IDE });
    fixture({ id: 'sess_q', parent: 'sess_p', messages: 'empty' });
    fixture({ id: 'sess_r', messages: 'none' });
    writeLease('sess_p', { clientName: 'kiro-ide', pid: process.pid });
    writeLease('sess_q', { clientName: 'kiro-cli', pid: deadPid() });
    const before = snapshot();
    assert.ok(before.length > 10);
    await list();
    await list('includeEmpty=1&includeSubagents=1&limit=1&offset=1');
    await list('origin=ide&q=x');
    await get('/api/external-sessions?origin=bad');
    await get('/api/external-sessions', false);
    await transcript('sess_p');
    await transcript('sess_p', 'offset=1&limit=1');
    await transcript('sess_r');
    await transcript('sess_missing');
    await get('/api/external-sessions/..%2Fx/transcript');
    clearExternalCache();
    await list();
    assert.deepEqual(snapshot(), before);
  });

  it('caches the scan for a few seconds but applies leases and bound ids to every request', async () => {
    let now = Date.now();
    mock.method(Date, 'now', () => now);
    fixture({ id: 'sess_first' });
    assert.deepEqual(ids(await list()), ['sess_first']);
    fixture({ id: 'sess_later', at: '2026-11-11T00:00:00.000Z' });
    assert.deepEqual(ids(await list()), ['sess_first'], 'served from the cache');
    // A lease and a bound chat show at once, because they are not part of the cache.
    writeLease('sess_first', { clientName: 'kiro-ide', pid: process.pid });
    assert.equal((await list()).sessions[0]!.lease?.pid, process.pid);
    clearExternalCache();
    assert.deepEqual(ids(await list()), ['sess_later', 'sess_first']);
    fixture({ id: 'sess_expiry', at: '2026-11-12T00:00:00.000Z' });
    now += 4000;
    assert.equal((await list()).total, 2);
    now += 2000;
    assert.deepEqual(ids(await list()), ['sess_expiry', 'sess_later', 'sess_first']);
  });

  it('lists a store of several hundred sessions quickly', async (t) => {
    const started = performance.now();
    for (let i = 0; i < 600; i++) {
      fixture({ id: `sess_perf${String(i).padStart(4, '0')}`, cwd: path.join(root, `p${i % 40}`), meta: i % 2 ? IDE : TERMINAL, at: `2026-11-10T10:00:${String(i % 60).padStart(2, '0')}.000Z` });
    }
    // On a machine too slow to even write them, a timing bound says nothing.
    if (performance.now() - started > 5000) return t.skip('fixtures took too long to write');
    clearExternalCache();
    const t0 = performance.now();
    const r = await list('limit=200');
    const cold = performance.now() - t0;
    assert.equal(r.total, 600);
    assert.equal(r.sessions.length, 200);
    assert.ok(cold < 2000, `cold list of 600 sessions took ${Math.round(cold)} ms`);
    const t1 = performance.now();
    await list('origin=ide&limit=200');
    assert.ok(performance.now() - t1 < 500, 'a cached list is quick');
  });
});
