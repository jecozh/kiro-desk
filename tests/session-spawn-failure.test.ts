// A kiro process whose startup fails (initialize, load, fork or new refused) is stopped
// at once, instead of living on unreferenced. A refusal is an ordinary outcome now, since
// kiro will not load a session another program holds, so each retry used to leak a child.
// kiro is a fake process that records its dispose calls; temp directories only.

import { describe, it, beforeEach, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { config } from '../server/src/config.js';
import { closeDb } from '../server/src/session/db.js';
import { SessionManager } from '../server/src/session/SessionManager.js';
import { fakeKiroProcess, noopLogger, waitFor, writeV3Session, type FakeProcess, type V3Line } from './helpers.js';

const base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'kiro-desk-spawnfail-')));
const sessionsDir = path.join(base, 'kiro-sessions');
const cwd = path.join(base, 'work');
fs.mkdirSync(cwd, { recursive: true });
Object.assign(config, {
  kiroDeskDataDir: path.join(base, 'data'),
  kiroSessionsDir: sessionsDir,
  fileRoot: base,
  defaultCwd: cwd,
});
closeDb();

after(() => {
  closeDb();
  fs.rmSync(base, { recursive: true, force: true });
});

const REFUSAL =
  'This session is loaded in another program, kiro-ide (pid 123), which owns its execution. Close the session there to drive it from here.';
const line = (id: string, type: string, content: string, s: number): V3Line => ({
  id,
  timestamp: `2026-11-07T07:00:${String(s).padStart(2, '0')}.000Z`,
  payload: { type, content },
});
const TURNS = [line('u1', 'user', 'one', 10), line('a1', 'assistant', 'first', 11), line('u2', 'user', 'two', 20), line('a2', 'assistant', 'second', 21)];

const disposals = (p: FakeProcess) => p.calls.filter((c) => c === 'dispose').length;
const text = [{ type: 'text' as const, text: 'go' }];

let spawned = 0;
let queue: FakeProcess[] = [];
let mgr: SessionManager;

beforeEach(() => {
  spawned = 0;
  queue = [];
  fs.rmSync(sessionsDir, { recursive: true, force: true });
  mgr = new SessionManager(noopLogger(), {
    spawn: () => {
      spawned++;
      const next = queue.shift();
      if (!next) throw new Error('no fake process left');
      return next;
    },
  });
});

/** An adopted chat: a session another program made, so the first prompt loads it. */
async function adopted(id: string): Promise<string> {
  writeV3Session(sessionsDir, { id, cwd, messages: TURNS });
  return (await mgr.adoptExternalSession(id)).summary.chatId;
}

const refusing = (id: string) => {
  const p = fakeKiroProcess({ sessionId: id });
  p.loadSession = async () => {
    throw new Error(REFUSAL);
  };
  return p;
};
const kinds = (chatId: string) => mgr.getStore(chatId)!.getSince(0).events.map((e) => e.payload.kind);
const orphans = () => (mgr as unknown as { sessions: Map<string, unknown> }).sessions.size;

describe('a failed kiro startup', () => {
  it('stops the process when session/load is refused, and rejects with the same error', async () => {
    const chatId = await adopted('sess_a');
    const proc = refusing('sess_a');
    queue.push(proc);

    await assert.rejects(mgr.runPrompt(chatId, text), (err: Error) => err.message === REFUSAL);
    assert.equal(disposals(proc), 1);
    assert.equal((await mgr.getDetail(chatId)).summary.running, false);
    assert.equal(mgr.liveCount, 0);
  });

  it('stops the process when initialize fails', async () => {
    const chatId = await adopted('sess_b');
    const proc = fakeKiroProcess({
      sessionId: 'sess_b',
      onInitialize: async () => {
        throw new Error('initialize broke');
      },
    });
    queue.push(proc);

    await assert.rejects(mgr.runPrompt(chatId, text), /initialize broke/);
    assert.equal(disposals(proc), 1);
    assert.deepEqual(proc.calls.filter((c) => c.endsWith('Session')), []);
  });

  it('stops the process when a fork is refused, and still drops the branch', async () => {
    const parent = fakeKiroProcess({ sessionId: 'sess_parent' });
    const branch = fakeKiroProcess({ sessionId: 'sess_branch' });
    branch.forkSession = async () => {
      throw new Error('fork refused');
    };
    queue.push(parent, branch);
    const { summary } = await mgr.createChat({ cwd });
    writeV3Session(sessionsDir, { id: 'sess_parent', cwd, messages: TURNS });

    await assert.rejects(mgr.branchChat(summary.chatId, 'u1'), /fork refused/);
    assert.equal(disposals(branch), 1);
    assert.equal(disposals(parent), 0, 'the parent keeps its process');
    assert.equal((await mgr.listChats()).length, 1);
  });

  it('stops the process when the load after a fork fails', async () => {
    const parent = fakeKiroProcess({ sessionId: 'sess_parent2' });
    const branch = fakeKiroProcess({ sessionId: 'sess_branch2' });
    branch.loadSession = async () => {
      throw new Error('load after fork refused');
    };
    queue.push(parent, branch);
    const { summary } = await mgr.createChat({ cwd });
    writeV3Session(sessionsDir, { id: 'sess_parent2', cwd, messages: TURNS });

    await assert.rejects(mgr.branchChat(summary.chatId, 'u1'), /load after fork refused/);
    assert.equal(disposals(branch), 1);
    assert.equal(disposals(parent), 0);
  });

  it('stops the process when a new session is refused, and leaves no session behind', async () => {
    const proc = fakeKiroProcess();
    proc.newSession = async () => {
      throw new Error('new refused');
    };
    queue.push(proc);

    await assert.rejects(mgr.createChat({ cwd }), /new refused/);
    assert.equal(disposals(proc), 1);
    assert.equal(orphans(), 0, 'no pending session stays in the manager');
    assert.equal((await mgr.listChats()).length, 0);
  });

  it('spawns a new process on the next prompt, and keeps that one running', async () => {
    const chatId = await adopted('sess_e');
    const failed = refusing('sess_e');
    const retry = fakeKiroProcess({ sessionId: 'sess_e' });
    queue.push(failed, retry);

    await assert.rejects(mgr.runPrompt(chatId, text), /another program/);
    assert.equal(spawned, 1);

    await mgr.runPrompt(chatId, text);
    await waitFor('the turn to end', () => kinds(chatId).includes('turn_ended'));
    assert.equal(spawned, 2, 'a fresh process, not the failed one');
    assert.ok(retry.calls.includes('prompt'), 'the turn ran on the new process');
    assert.equal(disposals(retry), 0);
    assert.equal(disposals(failed), 1, 'the failed one is not disposed again');
    assert.equal(mgr.liveCount, 1);
  });

  it('never disposes a process that started', async () => {
    const chatId = await adopted('sess_f');
    const proc = fakeKiroProcess({ sessionId: 'sess_f' });
    queue.push(proc);

    await mgr.runPrompt(chatId, text);
    await waitFor('the turn to end', () => kinds(chatId).includes('turn_ended'));
    assert.equal(disposals(proc), 0);
    assert.equal(mgr.liveCount, 1);
  });

  it('records no process_exited for the failed process, even when it then exits', async () => {
    const chatId = await adopted('sess_g');
    const proc = refusing('sess_g');
    queue.push(proc);

    await assert.rejects(mgr.runPrompt(chatId, text), /another program/);
    proc.bus.emit('exit', 0, null);
    assert.ok(!kinds(chatId).includes('process_exited'));
  });

  it('stops a process shared by concurrent callers once', async () => {
    const chatId = await adopted('sess_h');
    const proc = fakeKiroProcess({ sessionId: 'sess_h' });
    let refuse!: (err: Error) => void;
    proc.loadSession = () => new Promise((_, reject) => (refuse = reject));
    queue.push(proc);

    const first = mgr.setMode(chatId, 'kiro-desk');
    await waitFor('the load to start', () => typeof refuse === 'function');
    const second = mgr.setModel(chatId, 'claude-test');
    // Both are now past their awaits and share the one spawn in flight.
    await new Promise((r) => setImmediate(r));
    refuse(new Error(REFUSAL));

    const results = await Promise.allSettled([first, second]);
    assert.deepEqual(results.map((r) => r.status), ['rejected', 'rejected']);
    assert.equal(spawned, 1);
    assert.equal(disposals(proc), 1);
  });
});
