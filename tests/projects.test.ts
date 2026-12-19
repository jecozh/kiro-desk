// Projects: the store, the kiro-desk.db migration, the /api/projects routes, and how chats
// take a project's folder (create, branch, set cwd, delete, backfill). Driven through
// SessionManager with fake kiro processes, so no kiro binary is needed.

import { describe, it, before, beforeEach, after } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import Fastify, { type FastifyInstance } from 'fastify';
import type { ChatSummary, ProjectListResponse, ProjectSummary } from '@kiro-desk/shared';
import { config } from '../server/src/config.js';
import { closeDb, db } from '../server/src/session/db.js';
import { ChatStore } from '../server/src/session/chatStore.js';
import { ProjectStore } from '../server/src/session/projectStore.js';
import { chatWorkspaceDir } from '../server/src/session/chats.js';
import { SessionManager } from '../server/src/session/SessionManager.js';
import { registerAuth } from '../server/src/routes/auth.js';
import { registerChatRoutes } from '../server/src/routes/chats.js';
import { registerProjectRoutes } from '../server/src/routes/projects.js';
import { fakeKiroProcess, noopLogger, writeV3Session, type FakeProcess, type V3Line } from './helpers.js';

// One root for everything the tests may touch, so fileRoot can be narrowed to it. The
// real paths matter: macOS tmp is a symlink, and projects store the resolved cwd.
const base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'kiro-desk-projects-')));
const dataDir = path.join(base, 'data');
const sessionsDir = path.join(base, 'kiro-sessions');
const repos = path.join(base, 'repos');
const outside = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'kiro-desk-projects-out-')));
fs.mkdirSync(repos, { recursive: true });
fs.mkdirSync(sessionsDir, { recursive: true });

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
  fileRoot: base,
  defaultCwd: base,
  token: 'projects-test-token',
});
closeDb();

after(() => {
  closeDb();
  Object.assign(config, prev);
  fs.rmSync(base, { recursive: true, force: true });
  fs.rmSync(outside, { recursive: true, force: true });
});

// Each test starts from no projects and no chats; the folders are fresh per call.
beforeEach(() => {
  db().exec('DELETE FROM projects; DELETE FROM chats;');
});

const store = new ChatStore();
const projects = new ProjectStore();

let dirCount = 0;
/** A new empty folder under the test root. */
function repo(name = `repo${dirCount++}`): string {
  const dir = path.join(repos, `${name}-${crypto.randomUUID().slice(0, 8)}`);
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

let sessionCount = 0;
/** A manager whose spawns take the given processes in order, then plain fakes. */
function managerOn(procs: FakeProcess[] = []): SessionManager {
  const queue = [...procs];
  return new SessionManager(noopLogger(), {
    spawn: () => queue.shift() ?? fakeKiroProcess({ sessionId: `sess_projects_${sessionCount++}` }),
  });
}

const iso = (n: number) => new Date(Date.UTC(2026, 0, 1, 0, 0, n)).toISOString();

describe('ProjectStore', () => {
  it('reuses the project for the same cwd: same id, one row', () => {
    const cwd = repo();
    const a = projects.create({ cwd, name: 'first' });
    const b = projects.create({ cwd, name: 'second' });
    assert.equal(b.projectId, a.projectId);
    assert.equal(b.name, 'first', 'the existing project keeps its name');
    assert.equal(projects.all().length, 1);
  });

  it('lists the most recently used first, and touch moves a project to the front', () => {
    const a = projects.create({ cwd: repo(), name: 'a', lastUsedAt: iso(1) });
    const b = projects.create({ cwd: repo(), name: 'b', lastUsedAt: iso(3) });
    const c = projects.create({ cwd: repo(), name: 'c', lastUsedAt: iso(2) });
    assert.deepEqual(projects.all().map((p) => p.projectId), [b.projectId, c.projectId, a.projectId]);

    projects.touch(a.projectId);
    const after = projects.all();
    assert.equal(after[0]!.projectId, a.projectId);
    assert.ok(after[0]!.lastUsedAt > b.lastUsedAt, 'touch stamps the current time');
    assert.deepEqual(after.slice(1).map((p) => p.projectId), [b.projectId, c.projectId]);
  });

  it('applies lastUsedAt only to a new row, never to an existing project', () => {
    const cwd = repo();
    const made = projects.create({ cwd, name: 'p', lastUsedAt: iso(10) });
    assert.equal(made.lastUsedAt, iso(10));
    assert.equal(made.createdAt, iso(10));

    const again = projects.create({ cwd, name: 'p', lastUsedAt: iso(50) });
    assert.equal(again.lastUsedAt, iso(10), 'not moved forward');
    const older = projects.create({ cwd, name: 'p', lastUsedAt: iso(1) });
    assert.equal(older.lastUsedAt, iso(10), 'not moved backwards');
    assert.equal(projects.get(made.projectId)!.createdAt, iso(10));

    const now = projects.create({ cwd: repo(), name: 'q' });
    assert.ok(Date.now() - Date.parse(now.lastUsedAt) < 60_000, 'defaults to now');
  });

  it('renames with a sanitised name, and rejects an empty or unknown one', () => {
    const p = projects.create({ cwd: repo(), name: 'old' });
    assert.equal(projects.rename(p.projectId, '  My \n  repo\t '), true);
    assert.equal(projects.get(p.projectId)!.name, 'My repo');
    assert.equal(projects.rename(p.projectId, ' \n\t '), false);
    assert.equal(projects.get(p.projectId)!.name, 'My repo', 'an empty name changes nothing');
    assert.equal(projects.rename(crypto.randomUUID(), 'x'), false);
  });

  it('removes a project, once', () => {
    const p = projects.create({ cwd: repo(), name: 'gone' });
    assert.equal(projects.remove(p.projectId), true);
    assert.equal(projects.get(p.projectId), undefined);
    assert.equal(projects.remove(p.projectId), false);
    assert.deepEqual(projects.all(), []);
  });
});

describe('kiro-desk.db migration', () => {
  it('opens a database from before projects, adds project_id and projects, and reopens', () => {
    const oldDir = path.join(base, 'old-data');
    fs.mkdirSync(oldDir, { recursive: true });
    const old = new DatabaseSync(path.join(oldDir, 'kiro-desk.db'));
    old.exec(`CREATE TABLE chats (
      chat_id TEXT PRIMARY KEY,
      session_id TEXT UNIQUE,
      title TEXT,
      cwd TEXT
    );
    INSERT INTO chats (chat_id, session_id, title, cwd) VALUES ('old-chat', 'old-session', 'Kept', '/somewhere');`);
    old.close();

    closeDb();
    (config as { kiroDeskDataDir: string }).kiroDeskDataDir = oldDir;
    try {
      const columns = (table: string) =>
        (db().prepare(`PRAGMA table_info(${table})`).all() as { name: string }[]).map((c) => c.name);
      assert.ok(columns('chats').includes('project_id'), 'chats gains project_id');
      assert.deepEqual(columns('projects').sort(), ['created_at', 'cwd', 'last_used_at', 'name', 'project_id']);

      const row = store.get('old-chat');
      assert.equal(row?.title, 'Kept', 'the existing row survives');
      assert.equal(row?.projectId, null);
      const p = projects.create({ cwd: repo(), name: 'p' });
      assert.ok(store.setProject('old-chat', p.projectId));

      closeDb();
      assert.equal(store.get('old-chat')?.projectId, p.projectId, 'reopening keeps it, without error');
      assert.equal(projects.all().length, 1);
    } finally {
      closeDb();
      (config as { kiroDeskDataDir: string }).kiroDeskDataDir = dataDir;
    }
  });
});

describe('/api/projects and POST /api/chats', () => {
  let app: FastifyInstance;
  let manager: SessionManager;
  let cookie: string;

  before(async () => {
    manager = managerOn();
    app = Fastify();
    await registerAuth(app);
    registerChatRoutes(app, manager);
    registerProjectRoutes(app, manager);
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

  const call = (method: 'GET' | 'POST' | 'PATCH' | 'DELETE', url: string, payload?: unknown, authed = true) =>
    app.inject({ method, url, payload: payload as object | undefined, headers: authed ? { cookie } : {} });
  const create = async (cwd: string, name?: string) => (await call('POST', '/api/projects', { cwd, name })).json<ProjectSummary>();

  it('answers 401 to every project route without a session', async () => {
    const id = crypto.randomUUID();
    for (const [method, url, payload] of [
      ['GET', '/api/projects', undefined],
      ['POST', '/api/projects', { cwd: repo() }],
      ['PATCH', `/api/projects/${id}`, { name: 'x' }],
      ['DELETE', `/api/projects/${id}`, undefined],
    ] as const) {
      const res = await call(method, url, payload, false);
      assert.equal(res.statusCode, 401, `${method} ${url}`);
    }
    assert.deepEqual(projects.all(), [], 'nothing was created');
  });

  it('creates a project for a folder and returns its summary', async () => {
    const cwd = repo('my-app');
    const res = await call('POST', '/api/projects', { cwd });
    assert.equal(res.statusCode, 200);
    const p = res.json<ProjectSummary>();
    assert.match(p.projectId, /^[0-9a-f-]{36}$/);
    assert.equal(p.cwd, cwd);
    assert.equal(p.name, path.basename(cwd));
    assert.ok(p.createdAt && p.lastUsedAt);
  });

  it('resolves a relative folder against the default cwd', async () => {
    const cwd = repo('rel');
    const p = await create(path.relative(config.defaultCwd, cwd));
    assert.equal(p.cwd, cwd);
  });

  it('returns the same project for the same folder', async () => {
    const cwd = repo();
    const a = await create(cwd);
    const b = await create(cwd + path.sep);
    assert.equal(b.projectId, a.projectId);
    assert.equal(projects.all().length, 1);
  });

  it('refuses a folder outside fileRoot, and one reached through a symlink out of it', async () => {
    const res = await call('POST', '/api/projects', { cwd: outside });
    assert.equal(res.statusCode, 403);
    const link = path.join(repos, `escape-${crypto.randomUUID().slice(0, 8)}`);
    fs.symlinkSync(outside, link);
    const viaLink = await call('POST', '/api/projects', { cwd: link });
    assert.equal(viaLink.statusCode, 403);
    assert.deepEqual(projects.all(), []);
  });

  it('refuses a missing folder without creating it, and a file', async () => {
    const missing = path.join(repos, `missing-${crypto.randomUUID().slice(0, 8)}`);
    const res = await call('POST', '/api/projects', { cwd: missing });
    assert.equal(res.statusCode, 400);
    assert.equal(fs.existsSync(missing), false, 'the folder is not made');

    const file = path.join(repos, `file-${crypto.randomUUID().slice(0, 8)}.txt`);
    fs.writeFileSync(file, 'x');
    assert.equal((await call('POST', '/api/projects', { cwd: file })).statusCode, 400);
    assert.equal((await call('POST', '/api/projects', {})).statusCode, 400, 'cwd is required');
    assert.deepEqual(projects.all(), []);
  });

  it('names the project from the body, or from the folder when the name is empty', async () => {
    const named = await create(repo(), '  Backend \n API ');
    assert.equal(named.name, 'Backend API');
    const dir = repo('basename');
    assert.equal((await create(dir, '   ')).name, path.basename(dir));
    const dir2 = repo('basename2');
    assert.equal((await create(dir2, '')).name, path.basename(dir2));
  });

  it('renames: 200, 400 for an empty name, 404 for an unknown or malformed id', async () => {
    const p = await create(repo());
    const ok = await call('PATCH', `/api/projects/${p.projectId}`, { name: ' Renamed ' });
    assert.equal(ok.statusCode, 200);
    assert.equal(projects.get(p.projectId)!.name, 'Renamed');
    assert.equal((await call('PATCH', `/api/projects/${p.projectId}`, { name: '  ' })).statusCode, 400);
    assert.equal((await call('PATCH', `/api/projects/${p.projectId}`, {})).statusCode, 400);
    assert.equal(projects.get(p.projectId)!.name, 'Renamed');
    assert.equal((await call('PATCH', `/api/projects/${crypto.randomUUID()}`, { name: 'x' })).statusCode, 404);
    assert.equal((await call('PATCH', '/api/projects/not-a-uuid', { name: 'x' })).statusCode, 404);
  });

  it('deletes once, then answers 404', async () => {
    const p = await create(repo());
    assert.equal((await call('DELETE', `/api/projects/${p.projectId}`)).statusCode, 200);
    assert.equal(projects.get(p.projectId), undefined);
    assert.equal((await call('DELETE', `/api/projects/${p.projectId}`)).statusCode, 404);
    assert.equal((await call('DELETE', '/api/projects/not-a-uuid')).statusCode, 404);
  });

  it('lists projects most recently used first', async () => {
    const a = projects.create({ cwd: repo(), name: 'a', lastUsedAt: iso(1) });
    const b = projects.create({ cwd: repo(), name: 'b', lastUsedAt: iso(3) });
    const c = projects.create({ cwd: repo(), name: 'c', lastUsedAt: iso(2) });
    const res = await call('GET', '/api/projects');
    assert.equal(res.statusCode, 200);
    assert.deepEqual(res.json<ProjectListResponse>().projects.map((p) => p.projectId), [b.projectId, c.projectId, a.projectId]);
  });

  it('creates a chat in a project through POST /api/chats, in the project folder', async () => {
    const cwd = repo();
    const p = await create(cwd);
    const res = await call('POST', '/api/chats', { projectId: p.projectId, cwd: repo(), freshWorkspace: true });
    assert.equal(res.statusCode, 200);
    const summary = res.json<{ summary: ChatSummary }>().summary;
    assert.equal(summary.projectId, p.projectId);
    assert.equal(summary.cwd, cwd);
  });

  it('rejects a non-string projectId with 400, and an unknown project with 400', async () => {
    for (const projectId of [42, { id: 'x' }, ['a'], true]) {
      const res = await call('POST', '/api/chats', { projectId });
      assert.equal(res.statusCode, 400, JSON.stringify(projectId));
    }
    const unknown = await call('POST', '/api/chats', { projectId: crypto.randomUUID() });
    assert.equal(unknown.statusCode, 400);
    assert.match(unknown.json<{ error: string }>().error, /Unknown project/);
    assert.deepEqual(store.all(), [], 'no chat was made');
  });
});

describe('createChat with a project', () => {
  it("uses the project's folder whatever cwd or freshWorkspace say, and touches the project", async () => {
    const cwd = repo();
    const p = projects.create({ cwd, name: 'p', lastUsedAt: iso(1) });
    const other = projects.create({ cwd: repo(), name: 'other', lastUsedAt: iso(5) });
    const proc = fakeKiroProcess({ sessionId: 'sess_proj_a' });
    const mgr = managerOn([proc]);
    try {
      const { summary } = await mgr.createChat({ projectId: p.projectId, cwd: repo(), freshWorkspace: true });
      assert.equal(summary.cwd, cwd);
      assert.equal(summary.projectId, p.projectId);
      assert.equal((proc.args[proc.calls.indexOf('newSession')]![0] as { cwd: string }).cwd, cwd, 'kiro starts in it');
      assert.equal(store.get(summary.chatId)?.projectId, p.projectId);
      assert.equal(fs.existsSync(chatWorkspaceDir(summary.chatId)), false, 'no scratch workspace is made');
      const touched = projects.all();
      assert.equal(touched[0]!.projectId, p.projectId, 'the project moved to the front');
      assert.notEqual(touched[0]!.lastUsedAt, iso(1));
      assert.equal(touched[1]!.projectId, other.projectId);
    } finally {
      mgr.disposeAll();
    }
  });

  it('puts two chats of one project in the same folder', async () => {
    const p = projects.create({ cwd: repo(), name: 'p' });
    const mgr = managerOn();
    try {
      const a = await mgr.createChat({ projectId: p.projectId });
      const b = await mgr.createChat({ projectId: p.projectId });
      assert.notEqual(a.summary.chatId, b.summary.chatId);
      assert.equal(a.summary.cwd, p.cwd);
      assert.equal(b.summary.cwd, p.cwd);
      const listed = (await mgr.listChats()).filter((c) => c.projectId === p.projectId);
      assert.equal(listed.length, 2);
    } finally {
      mgr.disposeAll();
    }
  });

  it('rejects an unknown project, starting nothing', async () => {
    const proc = fakeKiroProcess({ sessionId: 'sess_proj_unknown' });
    const mgr = managerOn([proc]);
    try {
      await assert.rejects(mgr.createChat({ projectId: crypto.randomUUID() }), /Unknown project/);
      assert.deepEqual(proc.calls, [], 'kiro was not started');
      assert.deepEqual(store.all(), []);
    } finally {
      mgr.disposeAll();
    }
  });

  it('rejects a project whose folder was deleted, and does not recreate it', async () => {
    const cwd = repo();
    const p = projects.create({ cwd, name: 'p' });
    fs.rmSync(cwd, { recursive: true, force: true });
    const proc = fakeKiroProcess({ sessionId: 'sess_proj_gone' });
    const mgr = managerOn([proc]);
    try {
      await assert.rejects(mgr.createChat({ projectId: p.projectId }), /no longer exists/);
      assert.equal(fs.existsSync(cwd), false, 'the folder stays gone');
      assert.deepEqual(proc.calls, []);
      assert.deepEqual(store.all(), []);
      assert.ok(projects.get(p.projectId), 'the project record stays');
    } finally {
      mgr.disposeAll();
    }
  });

  it('rejects a project folder that is now a symlink out of fileRoot', async () => {
    const cwd = repo();
    const p = projects.create({ cwd, name: 'p' });
    fs.rmSync(cwd, { recursive: true, force: true });
    fs.symlinkSync(outside, cwd);
    const mgr = managerOn();
    try {
      await assert.rejects(mgr.createChat({ projectId: p.projectId }), /outside the allowed root/);
    } finally {
      mgr.disposeAll();
    }
  });
});

describe('branching and changing the folder of a project chat', () => {
  const at = (s: number) => `2026-11-07T07:00:${String(s).padStart(2, '0')}.000Z`;
  const line = (id: string, type: 'user' | 'assistant', content: string, s: number): V3Line => ({
    id,
    timestamp: at(s),
    payload: { type, content },
  });

  it('a branch of a project chat is in the same project and folder', async () => {
    const p = projects.create({ cwd: repo(), name: 'p' });
    const parent = fakeKiroProcess({ sessionId: 'sess_pb_parent' });
    const branch = fakeKiroProcess({ sessionId: 'sess_pb_branch' });
    const mgr = managerOn([parent, branch]);
    try {
      const { summary } = await mgr.createChat({ projectId: p.projectId });
      writeV3Session(sessionsDir, {
        id: 'sess_pb_parent',
        cwd: p.cwd,
        messages: [line('u1', 'user', 'one', 10), line('a1', 'assistant', 'first', 11), line('u2', 'user', 'two', 20), line('a2', 'assistant', 'second', 21)],
      });
      const detail = await mgr.branchChat(summary.chatId, 'u2');
      assert.notEqual(detail.summary.chatId, summary.chatId);
      assert.equal(detail.summary.projectId, p.projectId);
      assert.equal(detail.summary.cwd, p.cwd);
      assert.equal(store.get(detail.summary.chatId)?.projectId, p.projectId);
    } finally {
      mgr.disposeAll();
    }
  });

  it('refuses setChatCwd for a project chat, and still allows it for a chat without one', async () => {
    const p = projects.create({ cwd: repo(), name: 'p' });
    const target = repo();
    const mgr = managerOn();
    try {
      const inProject = await mgr.createChat({ projectId: p.projectId });
      await assert.rejects(mgr.setChatCwd(inProject.summary.chatId, target), /belongs to a project/);
      assert.equal(store.getCwd(inProject.summary.chatId), undefined, 'nothing was stored');
      assert.equal((await mgr.getDetail(inProject.summary.chatId)).summary.cwd, p.cwd);

      const plain = await mgr.createChat({ cwd: repo() });
      assert.equal(await mgr.setChatCwd(plain.summary.chatId, target), target);
      assert.equal(store.getCwd(plain.summary.chatId), target);
      assert.equal((await mgr.getDetail(plain.summary.chatId)).summary.cwd, target);
    } finally {
      mgr.disposeAll();
    }
  });
});

describe('deleting a project', () => {
  it('keeps its chats, clears their projectId, and leaves the folder and its files alone', async () => {
    const cwd = repo();
    fs.writeFileSync(path.join(cwd, 'keep.txt'), 'keep me');
    fs.mkdirSync(path.join(cwd, 'src'));
    fs.writeFileSync(path.join(cwd, 'src', 'a.ts'), 'a');
    const p = projects.create({ cwd, name: 'p' });
    const mgr = managerOn();
    try {
      const a = await mgr.createChat({ projectId: p.projectId });
      const b = await mgr.createChat({ projectId: p.projectId });
      assert.equal(mgr.deleteProject(p.projectId), true);
      assert.equal(projects.get(p.projectId), undefined);

      assert.equal(store.get(a.summary.chatId)?.projectId, null);
      assert.equal(store.get(b.summary.chatId)?.projectId, null);
      const listed = await mgr.listChats();
      for (const id of [a.summary.chatId, b.summary.chatId]) {
        const c = listed.find((x) => x.chatId === id);
        assert.ok(c, 'still listed');
        assert.equal(c.projectId, undefined);
        assert.equal(c.cwd, cwd, 'and still works in the same folder');
      }
      assert.equal(fs.readFileSync(path.join(cwd, 'keep.txt'), 'utf8'), 'keep me');
      assert.equal(fs.readFileSync(path.join(cwd, 'src', 'a.ts'), 'utf8'), 'a');
      assert.equal(mgr.deleteProject(p.projectId), false, 'a second delete finds nothing');
    } finally {
      mgr.disposeAll();
    }
  });
});

describe('backfillProjects', () => {
  /** A chat row for a session kiro stored in `cwd`. `rowCwd` also sets Kiro Desk's own override. */
  function chat(chatId: string, sessionId: string, cwd: string, o: { updatedAt?: string; rowCwd?: boolean } = {}): void {
    store.create(chatId);
    store.bindSession(chatId, sessionId);
    if (o.rowCwd) store.setCwd(chatId, cwd);
    writeV3Session(sessionsDir, { id: sessionId, cwd, lastModifiedAt: o.updatedAt ?? iso(1) });
  }
  const uid = () => crypto.randomUUID();

  it('groups chats by folder, naming each project after its folder', async () => {
    const a = repo('alpha');
    const b = repo('beta');
    const [a1, a2, b1] = [uid(), uid(), uid()];
    chat(a1, `s-${a1}`, a);
    chat(a2, `s-${a2}`, a, { rowCwd: true });
    chat(b1, `s-${b1}`, b);
    const mgr = managerOn();
    try {
      await mgr.backfillProjects();
      const all = await mgr.listProjects();
      assert.deepEqual(all.map((p) => p.cwd).sort(), [a, b].sort());
      const pa = all.find((p) => p.cwd === a)!;
      const pb = all.find((p) => p.cwd === b)!;
      assert.equal(pa.name, path.basename(a));
      assert.equal(store.get(a1)?.projectId, pa.projectId);
      assert.equal(store.get(a2)?.projectId, pa.projectId);
      assert.equal(store.get(b1)?.projectId, pb.projectId);
    } finally {
      mgr.disposeAll();
    }
  });

  it('skips a Kiro Desk-made workspace, a folder outside fileRoot, and one that does not exist', async () => {
    const [managed, out, gone, nocwd] = [uid(), uid(), uid(), uid()];
    fs.mkdirSync(chatWorkspaceDir(managed), { recursive: true });
    chat(managed, `s-${managed}`, chatWorkspaceDir(managed), { rowCwd: true });
    chat(out, `s-${out}`, outside, { rowCwd: true });
    chat(gone, `s-${gone}`, path.join(repos, 'does-not-exist'), { rowCwd: true });
    store.create(nocwd);
    const mgr = managerOn();
    try {
      await mgr.backfillProjects();
      assert.deepEqual(projects.all(), []);
      for (const id of [managed, out, gone, nocwd]) assert.equal(store.get(id)?.projectId, null, id);
      assert.equal(fs.existsSync(path.join(repos, 'does-not-exist')), false, 'nothing is created');
    } finally {
      mgr.disposeAll();
    }
  });

  it('skips a folder that is a symlink out of fileRoot', async () => {
    const link = path.join(repos, `link-${uid().slice(0, 8)}`);
    fs.symlinkSync(outside, link);
    const id = uid();
    chat(id, `s-${id}`, link, { rowCwd: true });
    const mgr = managerOn();
    try {
      await mgr.backfillProjects();
      assert.deepEqual(projects.all(), []);
      assert.equal(store.get(id)?.projectId, null);
    } finally {
      mgr.disposeAll();
    }
  });

  it('is idempotent: running twice leaves the same projects and links', async () => {
    const a = repo();
    const b = repo();
    const ids = [uid(), uid(), uid()];
    chat(ids[0]!, `s-${ids[0]}`, a);
    chat(ids[1]!, `s-${ids[1]}`, a);
    chat(ids[2]!, `s-${ids[2]}`, b);
    const mgr = managerOn();
    try {
      await mgr.backfillProjects();
      const first = projects.all();
      const links = ids.map((id) => store.get(id)?.projectId);
      await mgr.backfillProjects();
      await mgr.listProjects();
      assert.deepEqual(projects.all(), first, 'same ids, names and timestamps');
      assert.equal(first.length, 2);
      assert.deepEqual(ids.map((id) => store.get(id)?.projectId), links);
    } finally {
      mgr.disposeAll();
    }
  });

  it('does not override a chat that already has a project, and reuses an existing project for the folder', async () => {
    const a = repo();
    const elsewhere = projects.create({ cwd: repo(), name: 'elsewhere' });
    const existing = projects.create({ cwd: a, name: 'Mine', lastUsedAt: iso(500) });
    const [owned, loose] = [uid(), uid()];
    chat(owned, `s-${owned}`, a, { rowCwd: true });
    store.setProject(owned, elsewhere.projectId);
    chat(loose, `s-${loose}`, a, { rowCwd: true });
    const mgr = managerOn();
    try {
      await mgr.backfillProjects();
      assert.equal(store.get(owned)?.projectId, elsewhere.projectId, 'left in its own project');
      assert.equal(store.get(loose)?.projectId, existing.projectId, 'joins the project already on this folder');
      assert.equal(projects.all().length, 2, 'no duplicate project');
      assert.deepEqual(projects.get(existing.projectId), existing, 'name and timestamps unchanged');
    } finally {
      mgr.disposeAll();
    }
  });

  it("dates each project by its newest chat, so the most recently active folder lists first", async () => {
    const older = repo('older');
    const newer = repo('newer');
    const middle = repo('middle');
    const rows: [string, string, string][] = [
      [uid(), middle, '2026-02-01T00:00:00.000Z'],
      [uid(), older, '2026-01-01T00:00:00.000Z'],
      [uid(), newer, '2026-01-15T00:00:00.000Z'],
      [uid(), newer, '2026-03-01T00:00:00.000Z'],
      [uid(), older, '2025-12-01T00:00:00.000Z'],
    ];
    for (const [id, cwd, updatedAt] of rows) chat(id, `s-${id}`, cwd, { updatedAt });
    const mgr = managerOn();
    try {
      const listed = await mgr.listProjects();
      assert.deepEqual(listed.map((p) => p.cwd), [newer, middle, older]);
      assert.deepEqual(listed.map((p) => p.lastUsedAt), [
        '2026-03-01T00:00:00.000Z',
        '2026-02-01T00:00:00.000Z',
        '2026-01-01T00:00:00.000Z',
      ]);
      assert.deepEqual(listed.map((p) => p.createdAt), listed.map((p) => p.lastUsedAt));
    } finally {
      mgr.disposeAll();
    }
  });

  it('listProjects backfills once, before listing', async () => {
    const a = repo();
    const id = uid();
    chat(id, `s-${id}`, a);
    const mgr = managerOn();
    try {
      let listed: ProjectSummary[] = [];
      await Promise.all([mgr.listProjects(), mgr.listProjects().then((l) => (listed = l))]);
      assert.equal(store.get(id)?.projectId, listed[0]!.projectId);
      assert.equal(listed.length, 1);
      assert.equal(listed[0]!.cwd, a);
    } finally {
      mgr.disposeAll();
    }
  });
});
