// Git routes, the REST approval endpoints, branch lineage, ephemeral chats and project
// steering docs. Driven through SessionManager with fake kiro processes and a real
// temporary `git init` repo.

import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import Fastify, { type FastifyInstance } from 'fastify';
import type { ChatDetail, GitDiffResponse, GitStatusResponse, ProjectDocsResponse, ProjectSummary } from '@kiro-desk/shared';
import { config } from '../server/src/config.js';
import { closeDb } from '../server/src/session/db.js';
import { SessionManager } from '../server/src/session/SessionManager.js';
import { registerAuth } from '../server/src/routes/auth.js';
import { registerChatRoutes } from '../server/src/routes/chats.js';
import { registerGitRoutes } from '../server/src/routes/git.js';
import { registerProjectRoutes } from '../server/src/routes/projects.js';
import { fakeKiroProcess, noopLogger, writeV3Session, type FakeProcess, type V3Line } from './helpers.js';

const base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'kiro-desk-git-')));
const dataDir = path.join(base, 'data');
const sessionsDir = path.join(base, 'kiro-sessions');
const work = path.join(base, 'work');
const outside = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'kiro-desk-git-out-')));
for (const d of [dataDir, sessionsDir, work]) fs.mkdirSync(d, { recursive: true });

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
  token: 'git-test-token',
});
closeDb();

after(() => {
  closeDb();
  Object.assign(config, prev);
  fs.rmSync(base, { recursive: true, force: true });
  fs.rmSync(outside, { recursive: true, force: true });
});

const git = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, encoding: 'utf8' });
const write = (cwd: string, rel: string, text: string) => {
  fs.mkdirSync(path.dirname(path.join(cwd, rel)), { recursive: true });
  fs.writeFileSync(path.join(cwd, rel), text);
};

const line = (id: string, type: 'user' | 'assistant', content: string, sec: number): V3Line => ({
  id,
  timestamp: new Date(Date.UTC(2026, 0, 1, 0, 0, sec)).toISOString(),
  payload: { type, content },
});

let n = 0;
function newRepo(): string {
  const dir = path.join(work, `repo${n++}`);
  fs.mkdirSync(dir);
  git(dir, 'init', '-q');
  git(dir, 'config', 'user.name', 'Test');
  git(dir, 'config', 'user.email', 'test@example.com');
  git(dir, 'config', 'commit.gpgsign', 'false');
  return dir;
}

describe('git, approvals, lineage, ephemeral and project docs', () => {
  let app: FastifyInstance;
  let manager: SessionManager;
  let cookie: string;
  let permProc: FakeProcess;
  let finishTurn: () => void = () => {};
  let sessionCount = 0;

  before(async () => {
    manager = new SessionManager(noopLogger(), {
      spawn: () =>
        fakeKiroProcess({
          sessionId: `sess_git_${sessionCount++}`,
          onPrompt: () => new Promise((resolve) => (finishTurn = () => resolve({ stopReason: 'end_turn' }))),
        }),
    });
    app = Fastify();
    await registerAuth(app);
    registerChatRoutes(app, manager);
    registerGitRoutes(app, manager);
    registerProjectRoutes(app, manager);
    await app.ready();
    const login = await app.inject({ method: 'POST', url: '/api/login', payload: { token: config.token } });
    assert.equal(login.statusCode, 200);
    const set = login.headers['set-cookie'];
    cookie = String(Array.isArray(set) ? set[0] : set).split(';')[0]!;
  });

  after(async () => {
    finishTurn();
    manager.disposeAll();
    await app.close();
  });

  const call = (method: 'GET' | 'POST' | 'PUT', url: string, payload?: unknown, authed = true) =>
    app.inject({ method, url, payload: payload as object | undefined, headers: authed ? { cookie } : {} });
  const newChat = async (cwd: string, extra: object = {}) =>
    (await call('POST', '/api/chats', { cwd, ...extra })).json<ChatDetail>().summary;

  describe('git routes', () => {
    it('reports a non-repo as isRepo:false', async () => {
      const dir = path.join(work, 'plain');
      fs.mkdirSync(dir);
      const chat = await newChat(dir);
      const res = await call('GET', `/api/chats/${chat.chatId}/git/status`);
      assert.equal(res.statusCode, 200);
      assert.deepEqual(res.json<GitStatusResponse>(), { isRepo: false, files: [] });
    });

    it('walks status, diff, stage, unstage, discard and commit', async () => {
      const dir = newRepo();
      write(dir, 'a.txt', 'one\n');
      git(dir, 'add', '.');
      git(dir, 'commit', '-q', '-m', 'init');
      const { chatId } = await newChat(dir);
      const url = (p: string) => `/api/chats/${chatId}/git/${p}`;

      write(dir, 'a.txt', 'one\ntwo\n');
      write(dir, 'sub/new.txt', 'fresh\n');

      let status = (await call('GET', url('status'))).json<GitStatusResponse>();
      assert.equal(status.isRepo, true);
      assert.ok(status.branch);
      const byPath = (s: GitStatusResponse, p: string) => s.files.find((f) => f.path === p);
      assert.equal(byPath(status, 'a.txt')?.worktree, 'M');
      assert.equal(byPath(status, 'a.txt')?.staged, false);
      assert.equal(byPath(status, 'sub/new.txt')?.untracked, true);

      const tracked = (await call('GET', `${url('diff')}?path=a.txt&staged=0`)).json<GitDiffResponse>();
      assert.match(tracked.diff, /\+two/);
      const synthetic = (await call('GET', `${url('diff')}?path=sub/new.txt`)).json<GitDiffResponse>();
      assert.match(synthetic.diff, /new file mode/);
      assert.match(synthetic.diff, /\+fresh/);

      assert.equal((await call('POST', url('stage'), { paths: ['a.txt', 'sub/new.txt'] })).statusCode, 200);
      status = (await call('GET', url('status'))).json<GitStatusResponse>();
      assert.equal(byPath(status, 'a.txt')?.staged, true);
      assert.equal(byPath(status, 'sub/new.txt')?.index, 'A');
      const stagedDiff = (await call('GET', `${url('diff')}?path=a.txt&staged=1`)).json<GitDiffResponse>();
      assert.match(stagedDiff.diff, /\+two/);

      assert.equal((await call('POST', url('unstage'), { paths: ['sub/new.txt'] })).statusCode, 200);
      status = (await call('GET', url('status'))).json<GitStatusResponse>();
      assert.equal(byPath(status, 'sub/new.txt')?.untracked, true);

      // Discard removes an untracked file and restores a tracked one.
      assert.equal((await call('POST', url('discard'), { paths: ['sub/new.txt', 'a.txt'] })).statusCode, 200);
      assert.equal(fs.existsSync(path.join(dir, 'sub/new.txt')), false);
      assert.equal(fs.readFileSync(path.join(dir, 'a.txt'), 'utf8'), 'one\n');

      write(dir, 'b.txt', 'b\n');
      await call('POST', url('stage'), { paths: ['b.txt'] });
      assert.equal((await call('POST', url('commit'), { message: '  ' })).statusCode, 400);
      assert.equal((await call('POST', url('commit'), { message: 'add b' })).statusCode, 200);
      assert.equal(git(dir, 'log', '-1', '--format=%s').trim(), 'add b');
      assert.deepEqual((await call('GET', url('status'))).json<GitStatusResponse>().files, []);
    });

    it('caps a large diff', async () => {
      const dir = newRepo();
      const { chatId } = await newChat(dir);
      write(dir, 'big.txt', 'x'.repeat(1024) .repeat(1024) + '\n');
      const d = (await call('GET', `/api/chats/${chatId}/git/diff?path=big.txt`)).json<GitDiffResponse>();
      assert.ok(d.diff.length < 600 * 1024);
      assert.match(d.diff, /diff truncated/);
    });

    it('rejects empty, escaping and outside-root paths without touching them', async () => {
      const dir = newRepo();
      write(dir, 'a.txt', 'a\n');
      write(outside, 'victim.txt', 'keep\n');
      fs.symlinkSync(outside, path.join(dir, 'link'));
      const { chatId } = await newChat(dir);
      const url = (p: string) => `/api/chats/${chatId}/git/${p}`;

      for (const action of ['stage', 'unstage', 'discard']) {
        assert.equal((await call('POST', url(action), { paths: [] })).statusCode, 400, `${action} empty`);
        assert.equal((await call('POST', url(action), {})).statusCode, 400, `${action} missing`);
        assert.equal((await call('POST', url(action), { paths: ['../x'] })).statusCode, 400, `${action} ../`);
        assert.equal((await call('POST', url(action), { paths: [path.join(outside, 'victim.txt')] })).statusCode, 400, `${action} absolute`);
        assert.equal((await call('POST', url(action), { paths: ['link/victim.txt'] })).statusCode, 403, `${action} symlink`);
      }
      assert.equal((await call('GET', `${url('diff')}?path=../x`)).statusCode, 400);
      assert.equal((await call('GET', `${url('diff')}?path=link/victim.txt`)).statusCode, 403);
      assert.equal((await call('GET', url('diff'))).statusCode, 400);
      assert.equal(fs.readFileSync(path.join(outside, 'victim.txt'), 'utf8'), 'keep\n');
    });

    it('answers 404 for an unknown chat and 401 without a session', async () => {
      assert.equal((await call('GET', '/api/chats/nope/git/status')).statusCode, 404);
      for (const [method, p, payload] of [
        ['GET', 'status', undefined],
        ['GET', 'diff?path=a', undefined],
        ['POST', 'stage', { paths: ['a'] }],
        ['POST', 'unstage', { paths: ['a'] }],
        ['POST', 'discard', { paths: ['a'] }],
        ['POST', 'commit', { message: 'm' }],
      ] as const) {
        assert.equal((await call(method, `/api/chats/x/git/${p}`, payload, false)).statusCode, 401, p);
      }
    });
  });

  describe('approval endpoints, lineage and ephemeral', () => {
    it('answers a held permission over REST and projects it into the summary', async () => {
      permProc = fakeKiroProcess({
        sessionId: 'sess_git_perm',
        onPrompt: () => new Promise((resolve) => (finishTurn = () => resolve({ stopReason: 'end_turn' }))),
      });
      const mgr = new SessionManager(noopLogger(), { spawn: () => permProc });
      const a = Fastify();
      await registerAuth(a);
      registerChatRoutes(a, mgr);
      await a.ready();
      try {
        const login = await a.inject({ method: 'POST', url: '/api/login', payload: { token: config.token } });
        const ck = String(login.headers['set-cookie']).split(';')[0]!;
        const post = (url: string, payload: object) => a.inject({ method: 'POST', url, payload, headers: { cookie: ck } });
        const { summary } = await mgr.createChat({ cwd: work });
        const chatId = summary.chatId;
        mgr.setPermissionMode(chatId, 'ask_all');
        await mgr.runPrompt(chatId, [{ type: 'text', text: 'go' }]);
        permProc.bus.emit('permission', 31, {
          sessionId: 'sess_git_perm',
          toolCall: { toolCallId: 'tc-1', title: 'execute_bash' },
          options: [{ optionId: 'allow_once', name: 'Allow', kind: 'allow_once' }],
        });
        const waiting = (await mgr.getDetail(chatId)).summary;
        assert.equal(waiting.pendingPermission?.requestId, '31');
        assert.equal(waiting.waitingFor, 'permission');

        assert.equal((await post(`/api/chats/${chatId}/permission`, {})).statusCode, 400);
        assert.equal((await post(`/api/chats/${chatId}/permission`, { requestId: 'nope', optionId: 'allow_once' })).statusCode, 409);
        assert.equal((await post(`/api/chats/${chatId}/permission`, { requestId: '31', optionId: 'allow_once' })).statusCode, 200);
        assert.deepEqual(
          permProc.args.filter((_, i) => permProc.calls[i] === 'answerPermission'),
          [[31, { outcome: 'selected', optionId: 'allow_once' }]],
        );
        assert.equal((await mgr.getDetail(chatId)).summary.pendingPermission, undefined);

        // A choice: tool call, then the elicitation that holds it.
        permProc.bus.emit('notification', {
          method: 'session/update',
          params: {
            sessionId: 'sess_git_perm',
            update: { sessionUpdate: 'tool_call', toolCallId: 'c1', title: '@kiro-desk/show_choice', status: 'in_progress', _meta: { kiro: { serverName: 'kiro-desk' } } },
          },
        });
        permProc.bus.emit('elicitation', 41, { sessionId: 'sess_git_perm', toolCallId: 'c1', elicitation: { mode: 'form', message: 'Q?' } });
        assert.equal((await mgr.getDetail(chatId)).summary.pendingChoice?.toolCallId, 'c1');
        assert.equal((await post(`/api/chats/${chatId}/choice`, { toolCallId: 'c1' })).statusCode, 400);
        assert.equal((await post(`/api/chats/${chatId}/choice`, { toolCallId: 'other', answer: 'x' })).statusCode, 409);
        assert.equal((await post(`/api/chats/${chatId}/choice`, { toolCallId: 'c1', answer: 'Yes' })).statusCode, 200);
        assert.deepEqual(
          permProc.args.filter((_, i) => permProc.calls[i] === 'answerElicitation'),
          [[41, { action: 'accept', content: { answer: 'Yes' } }]],
        );
        finishTurn();
        const unauth = await a.inject({ method: 'POST', url: `/api/chats/${chatId}/permission`, payload: {} });
        assert.equal(unauth.statusCode, 401);
      } finally {
        mgr.disposeAll();
        await a.close();
      }
    });

    it('persists ephemeral on create and branch origin on branch', async () => {
      const normal = await newChat(work);
      assert.equal(normal.ephemeral, undefined);
      const temp = await newChat(work, { ephemeral: true });
      assert.equal(temp.ephemeral, true);
      assert.equal((await manager.listChats()).find((c) => c.chatId === temp.chatId)?.ephemeral, true);

      const sessionId = (await manager.getDetail(normal.chatId)).summary.sessionId!;
      writeV3Session(sessionsDir, {
        id: sessionId,
        cwd: work,
        messages: [line('m1', 'user', 'hello', 10), line('m2', 'assistant', 'hi', 11)],
      });
      const branch = (await call('POST', `/api/chats/${normal.chatId}/branch`, { messageId: 'm1' })).json<ChatDetail>();
      assert.equal(branch.summary.parentChatId, normal.chatId);
      assert.equal(branch.summary.branchedFromMessageId, 'm1');
      assert.equal((await manager.listChats()).find((c) => c.chatId === branch.summary.chatId)?.parentChatId, normal.chatId);
    });
  });

  describe('project docs', () => {
    const makeProject = async (): Promise<{ project: ProjectSummary; dir: string }> => {
      const dir = path.join(work, `proj${n++}`);
      fs.mkdirSync(dir, { recursive: true });
      const project = (await call('POST', '/api/projects', { cwd: dir })).json<ProjectSummary>();
      return { project, dir };
    };

    it('lists AGENTS.md and steering files, then writes them', async () => {
      const { project, dir } = await makeProject();
      const docsUrl = `/api/projects/${project.projectId}/docs`;
      write(dir, '.kiro/steering/style.md', '# Style\n');
      write(dir, '.kiro/steering/notes.txt', 'ignored');

      let docs = (await call('GET', docsUrl)).json<ProjectDocsResponse>().docs;
      assert.deepEqual(docs.map((d) => [d.name, d.exists]), [['AGENTS.md', false], ['.kiro/steering/style.md', true]]);
      assert.equal(docs[1]!.content, '# Style\n');

      assert.equal((await call('PUT', docsUrl, { path: 'AGENTS.md', content: 'rules é\n' })).statusCode, 200);
      assert.equal(fs.readFileSync(path.join(dir, 'AGENTS.md'), 'utf8'), 'rules é\n');
      assert.equal((await call('PUT', docsUrl, { path: '.kiro/steering/new-doc.md', content: 'x' })).statusCode, 200);
      assert.equal(fs.readFileSync(path.join(dir, '.kiro/steering/new-doc.md'), 'utf8'), 'x');
      docs = (await call('GET', docsUrl)).json<ProjectDocsResponse>().docs;
      assert.equal(docs[0]!.content, 'rules é\n');
      assert.deepEqual(docs.map((d) => d.name), ['AGENTS.md', '.kiro/steering/new-doc.md', '.kiro/steering/style.md']);
    });

    it('creates .kiro/steering when it is missing', async () => {
      const { project, dir } = await makeProject();
      assert.equal(fs.existsSync(path.join(dir, '.kiro')), false);
      assert.equal((await call('PUT', `/api/projects/${project.projectId}/docs`, { path: '.kiro/steering/a.md', content: 'a' })).statusCode, 200);
      assert.equal(fs.readFileSync(path.join(dir, '.kiro/steering/a.md'), 'utf8'), 'a');
    });

    it('rejects any other path, traversal, and symlinks leaving fileRoot', async () => {
      const { project, dir } = await makeProject();
      const url = `/api/projects/${project.projectId}/docs`;
      for (const bad of [
        'README.md', '../AGENTS.md', '.kiro/steering/../../x.md', '.kiro/steering/a/b.md', '.kiro/steering/.md/x',
        '/etc/passwd', '.kiro/steering/a.txt', 'sub/AGENTS.md', '.kiro/steering/a b.md',
      ]) {
        assert.equal((await call('PUT', url, { path: bad, content: 'x' })).statusCode, 400, bad);
      }
      assert.equal((await call('PUT', url, { path: 'AGENTS.md' })).statusCode, 400);

      fs.mkdirSync(path.join(dir, '.kiro'));
      fs.symlinkSync(outside, path.join(dir, '.kiro/steering'));
      assert.equal((await call('PUT', url, { path: '.kiro/steering/evil.md', content: 'x' })).statusCode, 403);
      assert.equal(fs.existsSync(path.join(outside, 'evil.md')), false);
    });

    it('answers 404 for an unknown project and 401 without a session', async () => {
      const id = '00000000-0000-4000-8000-000000000000';
      assert.equal((await call('GET', `/api/projects/${id}/docs`)).statusCode, 404);
      assert.equal((await call('PUT', `/api/projects/${id}/docs`, { path: 'AGENTS.md', content: '' })).statusCode, 404);
      assert.equal((await call('GET', `/api/projects/${id}/docs`, undefined, false)).statusCode, 401);
      assert.equal((await call('PUT', `/api/projects/${id}/docs`, { path: 'AGENTS.md', content: '' }, false)).statusCode, 401);
    });
  });
});
