import { describe, it, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import Fastify from 'fastify';
import type { KiroDeskEvent, RequestPermissionParams } from '@kiro-desk/shared';
import { config } from '../server/src/config.js';
import { closeDb } from '../server/src/session/db.js';
import { SessionManager, shouldPromptPermission } from '../server/src/session/SessionManager.js';
import { registerChatRoutes } from '../server/src/routes/chats.js';
import { fakeKiroProcess, noopLogger, waitFor, writeV3Session, type FakeProcess } from './helpers.js';

const sessionsDir = fs.mkdtempSync(path.join(os.tmpdir(), 'kiro-desk-perm-sessions-'));
const sessionsCwd = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'kiro-desk-perm-cwd-')));
const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'kiro-desk-perm-data-'));
(config as { kiroSessionsDir: string }).kiroSessionsDir = sessionsDir;
(config as { kiroDeskDataDir: string }).kiroDeskDataDir = dataDir;
closeDb();

after(() => {
  closeDb();
  for (const d of [sessionsDir, sessionsCwd, dataDir]) fs.rmSync(d, { recursive: true, force: true });
});

const SAMPLE_OPTIONS = [
  { optionId: 'allow_once', name: 'Allow once', kind: 'allow_once' },
  { optionId: 'reject_once', name: 'Deny', kind: 'reject_once' },
];

const permParams = (sessionId: string, title: string, toolCallId = 'tc-1'): RequestPermissionParams => ({
  sessionId,
  toolCall: { toolCallId, title },
  options: SAMPLE_OPTIONS,
});

describe('shouldPromptPermission', () => {
  it('never prompts in auto mode', () => {
    assert.equal(shouldPromptPermission('auto', permParams('s', 'execute_bash')), false);
    assert.equal(shouldPromptPermission('auto', permParams('s', 'fs_write')), false);
    assert.equal(shouldPromptPermission('auto', undefined), false);
  });

  it('always prompts in ask_all mode', () => {
    assert.equal(shouldPromptPermission('ask_all', permParams('s', 'fs_read')), true);
    assert.equal(shouldPromptPermission('ask_all', permParams('s', 'execute_bash')), true);
    assert.equal(shouldPromptPermission('ask_all', undefined), true);
  });

  it('prompts for mutating/shell tools and allows read-only tools in ask_shell mode', () => {
    assert.equal(shouldPromptPermission('ask_shell', permParams('s', 'execute_bash')), true);
    assert.equal(shouldPromptPermission('ask_shell', permParams('s', 'Run shell command')), true);
    assert.equal(shouldPromptPermission('ask_shell', permParams('s', 'fs_write')), true);
    assert.equal(shouldPromptPermission('ask_shell', permParams('s', 'Edit file')), true);
    assert.equal(shouldPromptPermission('ask_shell', permParams('s', 'delete_file')), true);
    assert.equal(shouldPromptPermission('ask_shell', permParams('s', 'fs_read')), false);
    assert.equal(shouldPromptPermission('ask_shell', permParams('s', 'read_file')), false);
    assert.equal(shouldPromptPermission('ask_shell', permParams('s', 'list_files')), false);
    assert.equal(shouldPromptPermission('ask_shell', permParams('s', 'grep_search')), false);
    assert.equal(shouldPromptPermission('ask_shell', permParams('s', '@github/get_issue')), false);
    // Unknown tool defaults to prompting.
    assert.equal(shouldPromptPermission('ask_shell', permParams('s', 'custom_tool')), true);
  });
});

describe('permission approval lifecycle', () => {
  async function runningChat(sessionId: string) {
    let finish!: (stopReason: 'end_turn' | 'cancelled') => void;
    const proc: FakeProcess = fakeKiroProcess({
      sessionId,
      onPrompt: () => new Promise((resolve) => (finish = (stopReason) => resolve({ stopReason }))),
    });
    const mgr = new SessionManager(noopLogger(), { spawn: () => proc });
    const { summary } = await mgr.createChat({ cwd: sessionsCwd });
    const chatId = summary.chatId;
    await mgr.runPrompt(chatId, [{ type: 'text', text: 'Run a tool' }]);
    const head = mgr.getStore(chatId)!.head();
    const events = () =>
      mgr
        .getStore(chatId)!
        .getSince(head)
        .events.map((e: KiroDeskEvent) => e.payload);
    const answers = () => proc.args.filter((_, i) => proc.calls[i] === 'answerPermission');
    return {
      mgr,
      proc,
      chatId,
      events,
      answers,
      finish: (r: 'end_turn' | 'cancelled' = 'end_turn') => finish(r),
    };
  }

  it('auto-answers permission requests in auto mode without emitting permission_waiting', async () => {
    const c = await runningChat('sess_perm_auto');
    try {
      c.proc.bus.emit('permission', 10, permParams('sess_perm_auto', 'execute_bash'));
      assert.deepEqual(c.answers(), [[10, { outcome: 'selected', optionId: 'allow_once' }]]);
      assert.equal(c.events().some((e) => e.kind === 'permission_waiting'), false);
      c.finish();
    } finally {
      c.mgr.disposeAll();
    }
  });

  it('holds permission in ask_all mode and settles with selected option', async () => {
    const c = await runningChat('sess_perm_select');
    try {
      c.mgr.setPermissionMode(c.chatId, 'ask_all');
      c.proc.bus.emit('permission', 21, permParams('sess_perm_select', 'execute_bash', 'tc-bash'));

      assert.deepEqual(c.answers(), [], 'should hold until user decides');
      assert.equal(c.events().at(-1)?.kind, 'permission_waiting');

      const detail = await c.mgr.getDetail(c.chatId);
      assert.equal(detail.summary.permissionMode, 'ask_all');
      assert.equal(detail.summary.waitingFor, 'permission');
      assert.equal(detail.observability.waitingPermission?.requestId, '21');
      assert.equal(detail.observability.waitingPermission?.title, 'execute_bash');

      assert.equal(c.mgr.answerPermission(c.chatId, 'wrong-id', 'allow_once'), false);
      assert.equal(c.mgr.answerPermission(c.chatId, '21', 'allow_once'), true);
      assert.deepEqual(c.answers(), [[21, { outcome: 'selected', optionId: 'allow_once' }]]);
      assert.deepEqual(c.events().at(-1), { kind: 'permission_settled', requestId: '21' });
      assert.equal((await c.mgr.getDetail(c.chatId)).observability.waitingPermission, undefined);
      assert.equal(c.mgr.answerPermission(c.chatId, '21', 'allow_once'), false);
      c.finish();
    } finally {
      c.mgr.disposeAll();
    }
  });

  it('settles held permission as cancelled when cancelled=true', async () => {
    const c = await runningChat('sess_perm_cancel_ans');
    try {
      c.mgr.setPermissionMode(c.chatId, 'ask_all');
      c.proc.bus.emit('permission', 22, permParams('sess_perm_cancel_ans', 'fs_write'));

      assert.equal(c.mgr.answerPermission(c.chatId, '22', undefined, true), true);
      assert.deepEqual(c.answers(), [[22, { outcome: 'cancelled' }]]);
      assert.deepEqual(c.events().at(-1), { kind: 'permission_settled', requestId: '22' });
      c.finish();
    } finally {
      c.mgr.disposeAll();
    }
  });

  it('auto-cancels held permission when turn is cancelled via cancel()', async () => {
    const c = await runningChat('sess_perm_turn_cancel');
    try {
      c.mgr.setPermissionMode(c.chatId, 'ask_all');
      c.proc.bus.emit('permission', 23, permParams('sess_perm_turn_cancel', 'execute_bash'));

      c.mgr.cancel(c.chatId);
      assert.deepEqual(c.answers(), [[23, { outcome: 'cancelled' }]]);
      assert.deepEqual(c.events().at(-1), { kind: 'permission_settled', requestId: '23' });

      c.finish('cancelled');
      await waitFor('turn to end', () => c.events().some((e) => e.kind === 'turn_ended'));
      const detail = await c.mgr.getDetail(c.chatId);
      assert.equal(detail.observability.waitingPermission, undefined);
      assert.equal(detail.summary.lastTurnStatus, 'interrupted');
    } finally {
      c.mgr.disposeAll();
    }
  });
});

describe('revertCheckpoint', () => {
  it('succeeds when revertTo returns true and emits history_replaced', async () => {
    const sessionId = 'sess_revert_ok';
    writeV3Session(sessionsDir, {
      id: sessionId,
      cwd: sessionsCwd,
      messages: [
        { id: 'msg-1', timestamp: '2026-11-07T06:39:08.000Z', payload: { User: { content: 'first' } } },
        { id: 'msg-2', timestamp: '2026-11-07T06:39:10.000Z', payload: { User: { content: 'second' } } },
      ],
    });
    const proc = fakeKiroProcess({ sessionId, revert: true });
    const mgr = new SessionManager(noopLogger(), { spawn: () => proc });
    try {
      const { summary } = await mgr.createChat({ cwd: sessionsCwd });
      const chatId = summary.chatId;
      const head = mgr.getStore(chatId)!.head();

      const detail = await mgr.revertCheckpoint(chatId, 'msg-2');
      assert.equal(detail.summary.chatId, chatId);
      const revertIdx = proc.calls.indexOf('revertTo');
      assert.notEqual(revertIdx, -1);
      assert.deepEqual(proc.args[revertIdx], [sessionId, 'msg-2']);
      const events = mgr.getStore(chatId)!.getSince(head).events.map((e) => e.payload);
      assert.equal(events.some((e) => e.kind === 'history_replaced'), true);
    } finally {
      mgr.disposeAll();
    }
  });

  it('throws when revertTo returns false', async () => {
    const proc = fakeKiroProcess({ sessionId: 'sess_revert_false', revert: false });
    const mgr = new SessionManager(noopLogger(), { spawn: () => proc });
    try {
      const { summary } = await mgr.createChat({ cwd: sessionsCwd });
      await assert.rejects(
        () => mgr.revertCheckpoint(summary.chatId, 'msg-1'),
        /Checkpoints are not available/,
      );
    } finally {
      mgr.disposeAll();
    }
  });

  it('throws while a turn is running', async () => {
    let finish!: () => void;
    const proc = fakeKiroProcess({
      sessionId: 'sess_revert_running',
      revert: true,
      onPrompt: () => new Promise((resolve) => (finish = () => resolve({ stopReason: 'end_turn' }))),
    });
    const mgr = new SessionManager(noopLogger(), { spawn: () => proc });
    try {
      const { summary } = await mgr.createChat({ cwd: sessionsCwd });
      await mgr.runPrompt(summary.chatId, [{ type: 'text', text: 'busy' }]);
      await assert.rejects(
        () => mgr.revertCheckpoint(summary.chatId, 'msg-1'),
        /while a turn is running/,
      );
      finish();
    } finally {
      mgr.disposeAll();
    }
  });
});

describe('HTTP routes for permission-mode and revert', () => {
  it('handles POST /api/chats/:id/permission-mode and POST /api/chats/:id/revert', async () => {
    let revertOk = true;
    const proc = fakeKiroProcess({ sessionId: 'sess_routes_perm', revert: true });
    proc.revertTo = async (_sid, _mid) => revertOk;
    const mgr = new SessionManager(noopLogger(), { spawn: () => proc });
    const app = Fastify();
    registerChatRoutes(app, mgr);

    try {
      const { summary } = await mgr.createChat({ cwd: sessionsCwd });
      const chatId = summary.chatId;

      const badMode = await app.inject({
        method: 'POST',
        url: `/api/chats/${chatId}/permission-mode`,
        payload: { mode: 'invalid' },
      });
      assert.equal(badMode.statusCode, 400);

      const unknownChat = await app.inject({
        method: 'POST',
        url: '/api/chats/nonexistent/permission-mode',
        payload: { mode: 'ask_shell' },
      });
      assert.equal(unknownChat.statusCode, 404);

      const setMode = await app.inject({
        method: 'POST',
        url: `/api/chats/${chatId}/permission-mode`,
        payload: { mode: 'ask_shell' },
      });
      assert.equal(setMode.statusCode, 200);
      assert.deepEqual(setMode.json(), { ok: true, mode: 'ask_shell' });
      assert.equal((await mgr.getDetail(chatId)).summary.permissionMode, 'ask_shell');

      const missingMsg = await app.inject({
        method: 'POST',
        url: `/api/chats/${chatId}/revert`,
        payload: {},
      });
      assert.equal(missingMsg.statusCode, 400);

      const okRevert = await app.inject({
        method: 'POST',
        url: `/api/chats/${chatId}/revert`,
        payload: { messageId: 'msg-1' },
      });
      assert.equal(okRevert.statusCode, 200);
      assert.equal(okRevert.json().summary.chatId, chatId);

      revertOk = false;
      const failRevert = await app.inject({
        method: 'POST',
        url: `/api/chats/${chatId}/revert`,
        payload: { messageId: 'msg-1' },
      });
      assert.equal(failRevert.statusCode, 400);
      assert.match(failRevert.json().error, /Checkpoints are not available/);
    } finally {
      await app.close();
      mgr.disposeAll();
    }
  });
});
