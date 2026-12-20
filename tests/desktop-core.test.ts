// Desktop server hooks: Electron MCP env and ephemeral bound-port reporting.

import { describe, it, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { config } from '../server/src/config.js';
import { closeDb } from '../server/src/session/db.js';
import { agentConfig } from '../server/src/cli/agentFile.js';
import { boundPortOf } from '../server/src/server.js';
import { buildApp } from '../server/src/app.js';

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'kiro-desk-data-desktop-core-'));
const sessionsDir = fs.mkdtempSync(path.join(os.tmpdir(), 'kiro-desk-sessions-desktop-core-'));
(config as { kiroDeskDataDir: string }).kiroDeskDataDir = dataDir;
(config as { kiroSessionsDir: string }).kiroSessionsDir = sessionsDir;
closeDb();

after(() => {
  closeDb();
  fs.rmSync(dataDir, { recursive: true, force: true });
  fs.rmSync(sessionsDir, { recursive: true, force: true });
});

describe('agentConfig desktop MCP env', () => {
  it('keeps empty env under standard Node', () => {
    const server = agentConfig('prompt', '/opt/kiro-desk/dist/mcp.js').mcpServers['kiro-desk']!;
    assert.equal(server.command, process.execPath);
    assert.deepEqual(server.args, ['/opt/kiro-desk/dist/mcp.js']);
    assert.deepEqual(server.env, {});
  });

  it('sets ELECTRON_RUN_AS_NODE=1 when running under Electron with bundled mcp.js', () => {
    const server = agentConfig('prompt', '/app/resources/server/mcp.js', {
      electronRunAsNode: true,
    }).mcpServers['kiro-desk']!;
    assert.equal(server.command, process.execPath);
    assert.deepEqual(server.args, ['/app/resources/server/mcp.js']);
    assert.deepEqual(server.env, { ELECTRON_RUN_AS_NODE: '1' });
  });

  it('keeps CLI fallback without Electron env when mcp is null', () => {
    const server = agentConfig('prompt', null, { electronRunAsNode: true }).mcpServers[
      'kiro-desk'
    ]!;
    assert.equal(server.command, 'kiro-desk');
    assert.deepEqual(server.args, ['mcp']);
    assert.deepEqual(server.env, {});
  });
});

describe('boundPortOf and ephemeral port listening', () => {
  it('returns the port from an AddressInfo-shaped object', () => {
    assert.equal(boundPortOf({ port: 51234 }, 0), 51234);
  });

  it('falls back when address is a pipe string or null', () => {
    assert.equal(boundPortOf('/tmp/kiro-desk.sock', 4319), 4319);
    assert.equal(boundPortOf(null, 4319), 4319);
  });

  it('binds port 0 to a real positive port and serves /api/health', async () => {
    const { app, manager } = await buildApp();
    try {
      const listenUrl = await app.listen({ host: '127.0.0.1', port: 0 });
      const actualPort = boundPortOf(app.server.address(), 0);
      assert.ok(
        Number.isInteger(actualPort) && actualPort > 0,
        `expected positive port, got ${actualPort}`,
      );
      assert.equal(listenUrl, `http://127.0.0.1:${actualPort}`);

      const res = await app.inject({ method: 'GET', url: '/api/health' });
      assert.equal(res.statusCode, 200);
      const body = res.json() as { status: string; liveSessions: number };
      assert.equal(body.status, 'ok');
      assert.equal(typeof body.liveSessions, 'number');
    } finally {
      manager.disposeAll();
      await app.close();
    }
  });
});
