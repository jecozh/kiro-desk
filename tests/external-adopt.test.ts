// Adopting an external session as a chat: the chats.source column, the adopt route and its
// refusals, and that deleting or rewinding an adopted chat never touches the session in
// kiro's store. Fixtures are written the way kiro V3 stores a session under a temp kiro
// home, and kiro is a fake process. This proves Kiro Desk's side only: that real kiro can
// load a session another program made is not tested here.

import { describe, it, before, beforeEach, after, mock } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import Fastify, { type FastifyInstance } from 'fastify';
import type { ChatDetail, ExternalSessionListResponse } from '@kiro-desk/shared';
import { config } from '../server/src/config.js';
import { closeDb, db } from '../server/src/session/db.js';
import { ChatStore } from '../server/src/session/chatStore.js';
import { ProjectStore } from '../server/src/session/projectStore.js';
import { chatDir } from '../server/src/session/chats.js';
import { clearExternalCache } from '../server/src/session/externalSessions.js';
import { SessionManager } from '../server/src/session/SessionManager.js';
import { registerAuth } from '../server/src/routes/auth.js';
import { registerExternalRoutes } from '../server/src/routes/external.js';
import { fakeKiroProcess, noopLogger, waitFor, type FakeProcess, type V3Line } from './helpers.js';

const base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'kiro-desk-adopt-')));
const dataDir = path.join(base, 'data');
const kiroHome = path.join(base, 'kiro');
const sessionsDir = path.join(kiroHome, 'sessions');
const leasesDir = path.join(kiroHome, 'session-leases');
const root = path.join(base, 'work');
const proj = path.join(root, 'proj');
const outside = path.join(base, 'outside');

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
  token: 'adopt-test-token',
});
closeDb();

after(() => {
  closeDb();
  Object.assign(config, prev);
  fs.rmSync(base, { recursive: true, force: true });
});

const LEASE_TOKEN = 'LEASE-SECRET-9b2e41c7-do-not-leak';
const TERMINAL = { shellType: 'zsh', settings: {} };
const nowIso = '2026-11-10T10:00:00.000Z';

interface Fixture {
  id: string;
  cwd?: string;
  title?: string;
  parent?: string;
}

const at = (s: number) => `2026-11-07T07:00:${String(s).padStart(2, '0')}.000Z`;
const line = (id: string, type: string, content: string, s: number): V3Line => ({ id, timestamp: at(s), payload: { type, content } });
const THREE_TURNS: V3Line[] = [
  line('u1', 'user', 'one', 10), line('a1', 'assistant', 'first', 11),
  line('u2', 'user', 'two', 20), line('a2', 'assistant', 'second', 21),
  line('u3', 'user', 'three', 30), line('a3', 'assistant', 'third', 31),
];

/** Writes one terminal-made session the way kiro V3 does and returns its directory. */
function fixture(f: Fixture): string {
  const cwd = f.cwd ?? proj;
  const workspace = crypto.createHash('sha256').update(cwd).digest('hex').slice(0, 16);
  const dir = path.join(sessionsDir, workspace, f.id);
  fs.mkdirSync(path.join(dir, 'sub-executions'), { recursive: true });
  fs.writeFileSync(
    path.join(dir, 'session.json'),
    JSON.stringify({
      schemaVersion: '1.0.0',
      id: f.id,
      title: f.title ?? 'Terminal work',
      agentMode: 'vibe',
      workspacePaths: [cwd],
      createdAt: '2026-11-01T00:00:00.000Z',
      lastModifiedAt: '2026-11-01T00:00:01.000Z',
      modelId: 'claude-test',
      _meta: { kiro: TERMINAL },
      ...(f.parent ? { parentSessionId: f.parent, createdReason: 'subagent' } : {}),
    }),
  );
  fs.writeFileSync(path.join(dir, 'messages.jsonl'), THREE_TURNS.map((l) => JSON.stringify(l)).join('\n') + '\n');
  fs.writeFileSync(path.join(dir, 'sub-executions', 'sub1.jsonl'), JSON.stringify(line('s1', 'user', 'sub', 12)) + '\n');
  return dir;
}

function writeLease(id: string, lease: { clientName?: string; pid?: number }): void {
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

/** Every path under `dir` with its size, mtime and contents, to prove nothing changed. */
function snapshot(dir: string): string[] {
  const out: string[] = [];
  const walk = (p: string) => {
    const st = fs.lstatSync(p);
    out.push(`${path.relative(dir, p)}|${st.isDirectory() ? 'd' : `${st.size}:${crypto.createHash('sha1').update(fs.readFileSync(p)).digest('hex')}`}|${st.mtimeMs}`);
    if (st.isDirectory()) for (const n of fs.readdirSync(p).sort()) walk(path.join(p, n));
  };
  walk(dir);
  return out;
}

const store = new ChatStore();
const projects = new ProjectStore();

let spawned: { cwd: string }[] = [];
let queue: FakeProcess[] = [];
let manager: SessionManager;

/** A manager whose spawns take the queued processes in order and are all recorded. */
function newManager(): SessionManager {
  return new SessionManager(noopLogger(), {
    spawn: (opts) => {
      spawned.push({ cwd: opts.cwd });
      const next = queue.shift();
      if (!next) throw new Error('no fake process left');
      return next;
    },
  });
}

const turnEnded = (chatId: string) =>
  waitFor('the turn to end', () => manager.getStore(chatId)!.getSince(0).events.some((e) => e.payload.kind === 'turn_ended'));

beforeEach(() => {
  mock.restoreAll();
  for (const d of [sessionsDir, leasesDir, root, outside]) {
    fs.rmSync(d, { recursive: true, force: true });
    fs.mkdirSync(d, { recursive: true });
  }
  fs.mkdirSync(proj, { recursive: true });
  clearExternalCache();
  db().exec('DELETE FROM chats; DELETE FROM projects; DELETE FROM message_attachments; DELETE FROM turn_endings;');
  spawned = [];
  queue = [];
});

describe('kiro-desk.db migration', () => {
  it('gives a database from before chats.source the column, keeps its rows, and reopens', () => {
    const oldDir = path.join(base, 'old-data');
    fs.mkdirSync(oldDir, { recursive: true });
    const old = new DatabaseSync(path.join(oldDir, 'kiro-desk.db'));
    old.exec(`CREATE TABLE chats (
      chat_id TEXT PRIMARY KEY, session_id TEXT UNIQUE, title TEXT, cwd TEXT,
      pinned INTEGER NOT NULL DEFAULT 0, project_id TEXT
    );
    INSERT INTO chats (chat_id, session_id, title, cwd) VALUES ('old-chat', 'old-session', 'Kept', '/somewhere');`);
    old.close();

    closeDb();
    (config as { kiroDeskDataDir: string }).kiroDeskDataDir = oldDir;
    try {
      const columns = () => (db().prepare('PRAGMA table_info(chats)').all() as { name: string }[]).map((c) => c.name);
      assert.ok(columns().includes('source'));
      assert.equal(store.get('old-chat')?.title, 'Kept');
      assert.equal(store.get('old-chat')?.source, null);
      assert.ok(store.setSource('old-chat', 'external'));

      closeDb();
      assert.equal(columns().filter((c) => c === 'source').length, 1, 'reopening adds nothing');
      assert.equal(store.get('old-chat')?.source, 'external');
    } finally {
      closeDb();
      (config as { kiroDeskDataDir: string }).kiroDeskDataDir = dataDir;
    }
  });

  it('reads a source it does not know as none', () => {
    store.create('odd');
    db().prepare("UPDATE chats SET source = 'something-else' WHERE chat_id = 'odd'").run();
    assert.equal(store.get('odd')?.source, null);
  });
});

describe('adopting an external session', () => {
  before(() => {
    manager = newManager();
  });
  after(() => manager.disposeAll());

  it('makes a chat row bound to the session without starting kiro', async () => {
    fixture({ id: 'sess_a', title: 'Fix the parser' });
    const detail = await manager.adoptExternalSession('sess_a');

    assert.equal(spawned.length, 0, 'no process is spawned');
    assert.equal(detail.summary.source, 'external');
    assert.equal(detail.summary.sessionId, 'sess_a');
    assert.equal(detail.summary.title, 'Fix the parser');
    assert.equal(detail.summary.cwd, proj);
    assert.equal(detail.summary.liveness, 'dormant');
    assert.equal(detail.summary.modelId, 'claude-test');
    assert.equal(detail.summary.projectId, undefined);
    assert.ok(detail.transcript.length > 0, 'the conversation is read from the files');

    const row = store.get(detail.summary.chatId)!;
    assert.equal(row.source, 'external');
    assert.equal(row.sessionId, 'sess_a');
    assert.equal(row.title, null, 'no Kiro Desk title, so the title resolver applies');
    assert.equal(row.cwd, proj);
  });

  it('titles the chat from its first prompt when kiro gave no title', async () => {
    fixture({ id: 'sess_untitled', title: 'New Session' });
    const detail = await manager.adoptExternalSession('sess_untitled');
    assert.equal(detail.summary.title, 'one', "the first prompt, since kiro's title is a placeholder");
  });

  it('attaches the project for the folder and touches it', async () => {
    const p = projects.create({ cwd: proj, name: 'proj', lastUsedAt: '2020-01-01T00:00:00.000Z' });
    fixture({ id: 'sess_p' });
    const detail = await manager.adoptExternalSession('sess_p');
    assert.equal(detail.summary.projectId, p.projectId);
    assert.ok(projects.get(p.projectId)!.lastUsedAt > '2020-01-01T00:00:00.000Z');
  });

  it('moves the session from the External list to the chat list', async () => {
    fixture({ id: 'sess_move' });
    fixture({ id: 'sess_stay' });
    const before = await manager.listExternalSessions({});
    assert.deepEqual(before.sessions.map((s) => s.sessionId).sort(), ['sess_move', 'sess_stay']);

    const { summary } = await manager.adoptExternalSession('sess_move');
    clearExternalCache();
    const after = await manager.listExternalSessions({});
    assert.deepEqual(after.sessions.map((s) => s.sessionId), ['sess_stay']);
    const chats = await manager.listChats();
    assert.deepEqual(chats.map((c) => [c.chatId, c.source]), [[summary.chatId, 'external']]);
  });

  it('loads the session on the first prompt, in its folder and with its model', async () => {
    fixture({ id: 'sess_run' });
    const { summary } = await manager.adoptExternalSession('sess_run');
    const proc = fakeKiroProcess({ sessionId: 'sess_run' });
    queue.push(proc);

    await manager.runPrompt(summary.chatId, [{ type: 'text', text: 'continue' }]);
    await waitFor('the prompt', () => proc.calls.includes('prompt'));

    assert.deepEqual(spawned, [{ cwd: proj }]);
    assert.deepEqual(proc.calls.filter((c) => c.endsWith('Session')), ['loadSession']);
    assert.deepEqual(proc.args[proc.calls.indexOf('loadSession')], [
      { sessionId: 'sess_run', cwd: proj, mcpServers: [], _meta: { kiro: { modelId: 'claude-test' } } },
    ]);
    assert.equal((proc.args[proc.calls.indexOf('prompt')]![0] as { sessionId: string }).sessionId, 'sess_run');
  });

  it("passes kiro's refusal to load back as the action's error, and leaves the chat intact", async () => {
    fixture({ id: 'sess_refused' });
    const { summary } = await manager.adoptExternalSession('sess_refused');
    const proc = fakeKiroProcess({ sessionId: 'sess_refused' });
    proc.loadSession = async () => {
      throw new Error('Session is held by another client');
    };
    queue.push(proc);

    await assert.rejects(manager.runPrompt(summary.chatId, [{ type: 'text', text: 'hi' }]), /held by another client/);
    assert.equal(store.get(summary.chatId)?.source, 'external');
    assert.equal((await manager.getDetail(summary.chatId)).summary.running, false);
  });
});

describe('POST /api/external-sessions/:id/adopt', () => {
  let app: FastifyInstance;
  let cookie: string;

  before(async () => {
    manager = newManager();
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

  const adopt = (id: string, authed = true) =>
    app.inject({ method: 'POST', url: `/api/external-sessions/${encodeURIComponent(id)}/adopt`, headers: authed ? { cookie } : {} });
  const list = async () => {
    clearExternalCache();
    const res = await app.inject({ method: 'GET', url: '/api/external-sessions', headers: { cookie } });
    assert.equal(res.statusCode, 200, res.body);
    return res.json<ExternalSessionListResponse>();
  };

  it('answers 200 with the chat, and the chat is the session', async () => {
    fixture({ id: 'sess_ok' });
    const res = await adopt('sess_ok');
    assert.equal(res.statusCode, 200, res.body);
    const detail = res.json<ChatDetail>();
    assert.equal(detail.summary.source, 'external');
    assert.equal(detail.summary.sessionId, 'sess_ok');
    assert.equal(spawned.length, 0);
    assert.deepEqual((await list()).sessions, []);
  });

  it('answers 401 without a login, and writes nothing', async () => {
    fixture({ id: 'sess_auth' });
    const res = await adopt('sess_auth', false);
    assert.equal(res.statusCode, 401);
    assert.equal(store.all().length, 0);
    // The read routes are still read-only GETs: a GET on the adopt path is not a route.
    const get = await app.inject({ method: 'GET', url: '/api/external-sessions/sess_auth/adopt', headers: { cookie } });
    assert.equal(get.statusCode, 404);
  });

  it('answers 400 for an invalid id and 404 for an unknown one', async () => {
    assert.equal((await adopt('bad%20id')).statusCode, 400);
    assert.equal((await adopt('a..b')).statusCode, 400);
    assert.equal((await adopt('x'.repeat(65))).statusCode, 400);
    const res = await adopt('sess_missing');
    assert.equal(res.statusCode, 404);
    assert.equal(store.all().length, 0);
  });

  it('answers 409 with the chat id for a session that already is a chat', async () => {
    fixture({ id: 'sess_twice' });
    const first = (await adopt('sess_twice')).json<ChatDetail>();
    const res = await adopt('sess_twice');
    assert.equal(res.statusCode, 409);
    assert.equal(res.json<{ chatId: string }>().chatId, first.summary.chatId);
    assert.equal(store.all().length, 1);

    // A chat Kiro Desk started counts the same.
    const own = crypto.randomUUID();
    fixture({ id: 'sess_own' });
    store.create(own);
    store.bindSession(own, 'sess_own');
    const res2 = await adopt('sess_own');
    assert.equal(res2.statusCode, 409);
    assert.equal(res2.json<{ chatId: string }>().chatId, own);
    assert.equal(store.get(own)?.source, null);
    assert.equal(store.sessionIdForChat(own), 'sess_own', 'the claim was not taken');
  });

  it('refuses a subagent session', async () => {
    fixture({ id: 'sess_parent' });
    fixture({ id: 'sess_child', parent: 'sess_parent' });
    const res = await adopt('sess_child');
    assert.equal(res.statusCode, 400);
    assert.match(res.json<{ error: string }>().error, /subagent/i);
    assert.equal(store.all().length, 0);
  });

  it('answers 403 for a folder outside fileRoot', async () => {
    fixture({ id: 'sess_out', cwd: outside });
    const res = await adopt('sess_out');
    assert.equal(res.statusCode, 403);
    assert.equal(store.all().length, 0);
  });

  it('answers 403 for a folder that is a symlink out of fileRoot', async () => {
    const link = path.join(root, 'link');
    fs.symlinkSync(outside, link);
    fixture({ id: 'sess_link', cwd: link });
    const res = await adopt('sess_link');
    assert.equal(res.statusCode, 403);
    assert.equal(store.all().length, 0);
  });

  it('answers 409 for a folder that is gone, and does not create it', async () => {
    const gone = path.join(root, 'deleted');
    fixture({ id: 'sess_gone', cwd: gone });
    const res = await adopt('sess_gone');
    assert.equal(res.statusCode, 409);
    assert.equal(fs.existsSync(gone), false);
    assert.equal(store.all().length, 0);

    // A file where the folder was is no folder either.
    const file = path.join(root, 'a-file');
    fs.writeFileSync(file, 'x');
    fixture({ id: 'sess_file', cwd: file });
    assert.equal((await adopt('sess_file')).statusCode, 409);
  });

  it('answers 409 with who holds a live lease, and never the token', async () => {
    fixture({ id: 'sess_held' });
    writeLease('sess_held', { clientName: 'kiro-ide', pid: process.pid });
    const res = await adopt('sess_held');
    assert.equal(res.statusCode, 409);
    const body = res.json<{ error: string; lease: { clientName: string; pid: number } }>();
    assert.deepEqual(body.lease, { clientName: 'kiro-ide', pid: process.pid });
    assert.match(body.error, /kiro-ide/);
    assert.match(body.error, new RegExp(`pid ${process.pid}`));
    assert.match(body.error, /close it there first/i);
    assert.ok(!res.body.includes(LEASE_TOKEN));
    assert.equal(store.all().length, 0);
  });

  it('lets a stale lease and a lease of Kiro Desk itself through', async () => {
    fixture({ id: 'sess_stale' });
    writeLease('sess_stale', { clientName: 'kiro-cli', pid: deadPid() });
    fixture({ id: 'sess_self' });
    writeLease('sess_self', { clientName: 'kiro-desk', pid: process.pid });
    for (const id of ['sess_stale', 'sess_self']) {
      const res = await adopt(id);
      assert.equal(res.statusCode, 200, `${id}: ${res.body}`);
      assert.ok(!res.body.includes(LEASE_TOKEN));
    }
  });

  it('adopts a session once when two requests race', async () => {
    fixture({ id: 'sess_race' });
    const [a, b] = await Promise.all([adopt('sess_race'), adopt('sess_race')]);
    assert.deepEqual([a.statusCode, b.statusCode].sort(), [200, 409]);
    assert.equal(store.all().length, 1);
    assert.equal(store.all()[0]!.source, 'external');
    const lost = a.statusCode === 409 ? a : b;
    assert.equal(lost.json<{ chatId: string }>().chatId, store.all()[0]!.chatId);
  });

  it('keeps the lease token out of every response', async () => {
    fixture({ id: 'sess_tok1' });
    writeLease('sess_tok1', { clientName: 'kiro-cli', pid: process.pid });
    fixture({ id: 'sess_tok2' });
    writeLease('sess_tok2', { clientName: 'kiro-desk', pid: process.pid });
    const bodies = [(await adopt('sess_tok1')).body, (await adopt('sess_tok2')).body, (await adopt('sess_tok2')).body, JSON.stringify(await list())];
    for (const body of bodies) assert.ok(!body.includes(LEASE_TOKEN));
  });
});

describe('an adopted chat leaves the session in kiro alone', () => {
  const snapshotBoth = (dir: string) => [...snapshot(dir), ...(fs.existsSync(leasesDir) ? snapshot(leasesDir) : [])];

  before(() => {
    manager = newManager();
  });
  after(() => manager.disposeAll());

  it('deleting it removes the chat and keeps the session directory byte for byte', async () => {
    const dir = fixture({ id: 'sess_keep' });
    writeLease('sess_keep', { clientName: 'kiro-cli', pid: deadPid() });
    const { summary } = await manager.adoptExternalSession('sess_keep');
    const chatId = summary.chatId;
    fs.mkdirSync(path.join(chatDir(chatId), 'uploads'), { recursive: true });
    fs.writeFileSync(path.join(chatDir(chatId), 'uploads', 'a.txt'), 'a');
    store.setAttachments(chatId, 0, [{ path: path.join(chatDir(chatId), 'uploads', 'a.txt'), name: 'a.txt', size: 1, kind: 'text' }]);
    store.addTurnEnding(chatId, { startedAt: 1, endedAt: 2, prompt: 'x', kind: 'interrupted', items: [] });
    // A process was started for it, as after the first prompt.
    const proc = fakeKiroProcess({ sessionId: 'sess_keep' });
    queue.push(proc);
    await manager.runPrompt(chatId, [{ type: 'text', text: 'hi' }]);
    await waitFor('the prompt', () => proc.calls.includes('prompt'));
    await turnEnded(chatId);

    const before = snapshotBoth(path.dirname(dir));
    const timers = mock.method(globalThis, 'setTimeout');
    await manager.deleteChat(chatId);

    assert.ok(proc.calls.includes('disposeAndWait'), 'the process is still stopped and awaited');
    assert.equal(store.get(chatId), undefined);
    assert.equal(store.attachmentsByChat(chatId).size, 0);
    assert.equal(store.turnEndingsByChat(chatId).length, 0);
    assert.equal(fs.existsSync(chatDir(chatId)), false);
    assert.deepEqual(snapshotBoth(path.dirname(dir)), before);
    assert.equal(
      timers.mock.calls.filter((c) => c.arguments[1] === 2500).length,
      0,
      'the delayed sweep that deletes the session is never scheduled',
    );

    // Its session is an external one again.
    clearExternalCache();
    assert.deepEqual((await manager.listExternalSessions({})).sessions.map((s) => s.sessionId), ['sess_keep']);
    assert.deepEqual(await manager.listChats(), []);
  });

  it('deleting a dormant adopted chat keeps the session too', async () => {
    const dir = fixture({ id: 'sess_dormant' });
    const { summary } = await manager.adoptExternalSession('sess_dormant');
    const before = snapshot(path.dirname(dir));
    await manager.deleteChat(summary.chatId);
    assert.deepEqual(snapshot(path.dirname(dir)), before);
    assert.equal(store.get(summary.chatId), undefined);
  });

  it("still deletes a chat Kiro Desk started, with its kiro session (regression)", async () => {
    const proc = fakeKiroProcess({ sessionId: 'sess_kiro_desk_own' });
    queue.push(proc);
    const { summary } = await manager.createChat({ cwd: proj });
    const dir = fixture({ id: 'sess_kiro_desk_own' });
    assert.equal(store.get(summary.chatId)?.source, null);
    assert.equal(summary.source, undefined);

    await manager.deleteChat(summary.chatId);
    assert.equal(fs.existsSync(dir), false, "the session's files are removed");
    assert.equal(store.get(summary.chatId), undefined);
  });

  it('rewinding it keeps the original session, moves the chat to the fork, and clears source', async () => {
    const dir = fixture({ id: 'sess_rw' });
    const { summary } = await manager.adoptExternalSession('sess_rw');
    const chatId = summary.chatId;
    const first = fakeKiroProcess({ sessionId: 'sess_rw' });
    const fork = fakeKiroProcess({ sessionId: 'sess_rw_fork' });
    queue.push(first, fork);
    await manager.runPrompt(chatId, [{ type: 'text', text: 'hi' }]);
    await turnEnded(chatId);

    const before = snapshot(path.dirname(dir));
    const timers = mock.method(globalThis, 'setTimeout');
    const detail = await manager.rewindChat(chatId, 'u3');

    assert.deepEqual(fork.calls.filter((c) => c === 'forkSession' || c === 'newSession'), ['forkSession']);
    assert.equal(store.sessionIdForChat(chatId), 'sess_rw_fork');
    assert.equal(store.get(chatId)?.source, null, 'the chat owns the fork now');
    assert.equal(detail.summary.source, undefined);
    assert.ok(first.disposed());
    assert.deepEqual(snapshot(path.dirname(dir)), before, 'the original session is untouched');
    assert.equal(timers.mock.calls.filter((c) => c.arguments[1] === 2500).length, 0);
  });

  it('rewinding a chat Kiro Desk started still forgets the old session (regression)', async () => {
    const first = fakeKiroProcess({ sessionId: 'sess_rw_own' });
    const fork = fakeKiroProcess({ sessionId: 'sess_rw_own_fork' });
    queue.push(first, fork);
    const { summary } = await manager.createChat({ cwd: proj });
    const dir = fixture({ id: 'sess_rw_own' });
    await manager.rewindChat(summary.chatId, 'u3');
    assert.equal(fs.existsSync(dir), false);
  });

  it('a deleted fork of a rewound chat removes only the fork', async () => {
    const dir = fixture({ id: 'sess_rw2' });
    const { summary } = await manager.adoptExternalSession('sess_rw2');
    const first = fakeKiroProcess({ sessionId: 'sess_rw2' });
    const fork = fakeKiroProcess({ sessionId: 'sess_rw2_fork' });
    queue.push(first, fork);
    await manager.runPrompt(summary.chatId, [{ type: 'text', text: 'hi' }]);
    await turnEnded(summary.chatId);
    await manager.rewindChat(summary.chatId, 'u3');
    const forkDir = fixture({ id: 'sess_rw2_fork' });
    const before = snapshot(dir);

    await manager.deleteChat(summary.chatId);
    assert.equal(fs.existsSync(forkDir), false, "Kiro Desk's own fork is deleted");
    assert.deepEqual(snapshot(dir), before, 'the session it was adopted from stays');
  });

  it('branching it makes a Kiro Desk-owned chat and leaves the parent session intact', async () => {
    const dir = fixture({ id: 'sess_br' });
    const { summary } = await manager.adoptExternalSession('sess_br');
    const parent = fakeKiroProcess({ sessionId: 'sess_br' });
    const branch = fakeKiroProcess({ sessionId: 'sess_br_branch' });
    queue.push(parent, branch);
    await manager.runPrompt(summary.chatId, [{ type: 'text', text: 'hi' }]);
    await turnEnded(summary.chatId);

    const before = snapshot(path.dirname(dir));
    const detail = await manager.branchChat(summary.chatId, 'u2');

    assert.equal(detail.summary.source, undefined);
    assert.equal(store.get(detail.summary.chatId)?.source, null);
    assert.equal(store.get(summary.chatId)?.source, 'external', 'the parent stays adopted');
    assert.equal(store.sessionIdForChat(summary.chatId), 'sess_br');
    assert.deepEqual(snapshot(path.dirname(dir)), before);
  });

  it('renaming, pinning, changing folder and reloading never touch kiro files', async () => {
    const dir = fixture({ id: 'sess_misc' });
    const { summary } = await manager.adoptExternalSession('sess_misc');
    const chatId = summary.chatId;
    const before = snapshot(path.dirname(dir));
    manager.renameChat(chatId, 'Mine');
    manager.pinChat(chatId, true);
    await manager.setChatCwd(chatId, root);
    const proc = fakeKiroProcess({ sessionId: 'sess_misc' });
    queue.push(proc);
    await manager.reloadChat(chatId);
    assert.deepEqual(snapshot(path.dirname(dir)), before);
    assert.equal(store.get(chatId)?.source, 'external');
    assert.equal(store.get(chatId)?.title, 'Mine');
  });
});
