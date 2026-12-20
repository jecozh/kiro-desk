// The chats columns for branch origin and ephemeral chats: migration of an old db and the setters.

import { describe, it, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { config } from '../server/src/config.js';
import { closeDb } from '../server/src/session/db.js';
import { ChatStore } from '../server/src/session/chatStore.js';

const base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'kiro-desk-schema-')));
const prev = config.kiroDeskDataDir;
config.kiroDeskDataDir = base;

// An old database that predates the new columns.
const old = new DatabaseSync(path.join(base, 'kiro-desk.db'));
old.exec("CREATE TABLE chats (chat_id TEXT PRIMARY KEY, session_id TEXT UNIQUE, title TEXT, cwd TEXT)");
old.exec("INSERT INTO chats (chat_id) VALUES ('old')");
old.close();

describe('chat schema', () => {
  after(() => {
    closeDb();
    config.kiroDeskDataDir = prev;
    fs.rmSync(base, { recursive: true, force: true });
  });

  it('migrates an old db and round-trips the setters', () => {
    const s = new ChatStore();
    const row = s.get('old')!;
    assert.equal(row.parentChatId, null);
    assert.equal(row.ephemeral, false);
    assert.ok(s.setBranchOrigin('old', 'p', 'm1'));
    assert.ok(s.setEphemeral('old', true));
    const r = s.get('old')!;
    assert.equal(r.parentChatId, 'p');
    assert.equal(r.branchedFromMessageId, 'm1');
    assert.equal(r.ephemeral, true);
    assert.equal(s.setEphemeral('nope', true), false);
    assert.equal(fs.statSync(path.join(base, 'kiro-desk.db')).mode & 0o777, 0o600);
  });
});
