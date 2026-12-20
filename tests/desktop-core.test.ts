// Desktop server hooks & core Electron main-process modules.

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
import { parseNullSeparatedEnv } from '../desktop/src/shellEnv.js';
import { extractSessionCookie, loginAndGetCookie } from '../desktop/src/authBridge.js';
import {
  clampWindowBounds,
  loadWindowState,
  MIN_WINDOW_HEIGHT,
  MIN_WINDOW_WIDTH,
  saveWindowState,
  type DisplayArea,
} from '../desktop/src/windowState.js';
import {
  diffSessionNotifications,
  type SessionSnapshot,
} from '../desktop/src/notifications.js';
import { formatTrayStatus, isAllowedExternalUrl } from '../desktop/src/trayAndMenu.js';
import { startEmbeddedServer } from '../desktop/src/serverProcess.js';
import {
  DEFAULT_DESKTOP_SETTINGS,
  loadDesktopSettings,
  resolveLanUrls,
  saveDesktopSettings,
  supportsOpenAtLogin,
} from '../desktop/src/desktopSettings.js';
import {
  readReleaseVersion,
  resolveRuntimePackages,
  stageDesktopResources,
} from '../scripts/prepare-desktop.mjs';
import { buildPackageArgs } from '../desktop/scripts/package.mjs';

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

describe('parseNullSeparatedEnv', () => {
  it('parses valid entries and preserves values containing "="', () => {
    const raw =
      'PATH=/opt/homebrew/bin:/usr/bin\0NODE_OPTIONS=--max-old-space-size=4096\0EMPTY=\0';
    assert.deepEqual(parseNullSeparatedEnv(raw), {
      PATH: '/opt/homebrew/bin:/usr/bin',
      NODE_OPTIONS: '--max-old-space-size=4096',
      EMPTY: '',
    });
  });

  it('skips empty, malformed, and whitespace-corrupted keys', () => {
    const raw =
      '\0NO_EQUALS\0=orphan\0welcome banner\nHOME=/Users/dev\0VALID_KEY=ok\0BAD KEY=nope\0';
    assert.deepEqual(parseNullSeparatedEnv(raw), {
      VALID_KEY: 'ok',
    });
  });
});

describe('authBridge', () => {
  it('extracts cookie from a single Set-Cookie header string', () => {
    const cookie = extractSessionCookie(
      'kiro-desk.sid=tok_abc123; Path=/; HttpOnly; SameSite=Lax',
    );
    assert.deepEqual(cookie, { name: 'kiro-desk.sid', value: 'tok_abc123' });
  });

  it('extracts cookie from an array of Set-Cookie headers', () => {
    const cookie = extractSessionCookie([
      'other=1; Path=/',
      'kiro-desk.sid=sess_xyz; Max-Age=3600; Path=/; HttpOnly',
    ]);
    assert.deepEqual(cookie, { name: 'kiro-desk.sid', value: 'sess_xyz' });
  });

  it('extracts cookie from a comma-joined header containing an Expires date', () => {
    const combined =
      'first=a; Expires=Wed, 21 Oct 2026 07:28:00 GMT; Path=/, kiro-desk.sid=joined_99; Path=/; HttpOnly';
    assert.deepEqual(extractSessionCookie(combined), {
      name: 'kiro-desk.sid',
      value: 'joined_99',
    });
  });

  it('returns null when cookie is absent or empty', () => {
    assert.equal(extractSessionCookie(null), null);
    assert.equal(extractSessionCookie(undefined), null);
    assert.equal(extractSessionCookie('other=value; Path=/'), null);
    assert.equal(extractSessionCookie('kiro-desk.sid=; Path=/'), null);
  });

  it('exchanges a token at /api/login and returns the session cookie', async () => {
    const prevToken = config.token;
    (config as { token: string }).token = 'desktop-test-secret';
    const { app, manager } = await buildApp();
    try {
      const injectFetch: typeof fetch = async (input, init) => {
        const target = new URL(typeof input === 'string' ? input : input.toString());
        const headers: Record<string, string> = {};
        if (init?.headers && !Array.isArray(init.headers) && !(init.headers instanceof Headers)) {
          for (const [k, v] of Object.entries(init.headers)) {
            if (typeof v === 'string') headers[k] = v;
          }
        }
        const injected = await app.inject({
          method: (init?.method as 'POST') ?? 'GET',
          url: `${target.pathname}${target.search}`,
          headers,
          payload: typeof init?.body === 'string' ? init.body : undefined,
        });
        const resHeaders = new Headers();
        for (const [key, val] of Object.entries(injected.headers)) {
          if (Array.isArray(val)) {
            for (const item of val) resHeaders.append(key, item);
          } else if (val !== undefined) {
            resHeaders.set(key, String(val));
          }
        }
        return new Response(injected.body, {
          status: injected.statusCode,
          headers: resHeaders,
        });
      };

      const cookie = await loginAndGetCookie(
        'http://127.0.0.1:4319',
        'desktop-test-secret',
        undefined,
        injectFetch,
      );
      assert.equal(cookie.name, 'kiro-desk.sid');
      assert.ok(cookie.value.length > 10);

      await assert.rejects(
        () => loginAndGetCookie('http://127.0.0.1:4319', 'wrong-secret', undefined, injectFetch),
        /HTTP 401/,
      );
    } finally {
      manager.disposeAll();
      await app.close();
      (config as { token: string }).token = prevToken;
    }
  });
});

describe('windowState', () => {
  const primary: DisplayArea = { x: 0, y: 0, width: 1920, height: 1080 };
  const secondary: DisplayArea = { x: 1920, y: 0, width: 1440, height: 900 };

  it('preserves valid in-bounds coordinates and maximized flag', () => {
    const bounds = clampWindowBounds(
      { x: 200, y: 120, width: 1300, height: 820, maximized: true },
      [primary, secondary],
    );
    assert.deepEqual(bounds, {
      x: 200,
      y: 120,
      width: 1300,
      height: 820,
      maximized: true,
    });
  });

  it('recenters windows whose saved coordinates are off-screen', () => {
    const bounds = clampWindowBounds(
      { x: 4000, y: 2000, width: 1200, height: 800 },
      [primary],
    );
    assert.deepEqual(bounds, {
      x: 360,
      y: 140,
      width: 1200,
      height: 800,
      maximized: false,
    });
  });

  it('enforces minimum width and height', () => {
    const bounds = clampWindowBounds(
      { x: 100, y: 100, width: 320, height: 240 },
      [primary],
    );
    assert.equal(bounds.width, MIN_WINDOW_WIDTH);
    assert.equal(bounds.height, MIN_WINDOW_HEIGHT);
  });

  it('persists and loads window state safely', () => {
    const stateFile = path.join(dataDir, 'window-state.json');
    assert.equal(loadWindowState(stateFile), null);

    saveWindowState(stateFile, { x: 50, y: 60, width: 1100, height: 700, maximized: false });
    assert.deepEqual(loadWindowState(stateFile), {
      x: 50,
      y: 60,
      width: 1100,
      height: 700,
      maximized: false,
    });

    fs.writeFileSync(stateFile, '{not-valid-json');
    assert.equal(loadWindowState(stateFile), null);
  });
});

describe('diffSessionNotifications', () => {
  it('does not spam notifications on initial snapshot when prev is empty', () => {
    const initial: SessionSnapshot[] = [
      { chatId: 'c1', title: 'Build', running: true, waitingFor: 'permission' },
      { chatId: 'c2', title: 'Review', running: false },
    ];
    const { events, nextMap } = diffSessionNotifications(new Map(), initial);
    assert.equal(events.length, 0);
    assert.equal(nextMap.size, 2);
  });

  it('fires on newly waiting permission, choice, and running->idle completion without duplicates', () => {
    const step1: SessionSnapshot[] = [
      { chatId: 'c1', title: 'Deploy', running: true },
      { chatId: 'c2', title: 'Refactor', running: true },
      { chatId: 'c3', title: 'Tests', running: true },
    ];
    const r1 = diffSessionNotifications(new Map(), step1);
    assert.equal(r1.events.length, 0);

    const step2: SessionSnapshot[] = [
      { chatId: 'c1', title: 'Deploy', running: true, waitingFor: 'permission' },
      { chatId: 'c2', title: 'Refactor', running: true, waitingFor: 'choice' },
      { chatId: 'c3', title: 'Tests', running: false },
    ];
    const r2 = diffSessionNotifications(r1.nextMap, step2);
    assert.deepEqual(
      r2.events.map((e) => ({ kind: e.kind, chatId: e.chatId, route: e.route })),
      [
        { kind: 'permission', chatId: 'c1', route: '/c/c1' },
        { kind: 'choice', chatId: 'c2', route: '/c/c2' },
        { kind: 'completed', chatId: 'c3', route: '/c/c3' },
      ],
    );

    // Repeating the same state emits no duplicate notifications.
    const r3 = diffSessionNotifications(r2.nextMap, step2);
    assert.equal(r3.events.length, 0);
  });
});

describe('trayAndMenu helpers', () => {
  it('strictly allows only http and https external URLs', () => {
    assert.equal(isAllowedExternalUrl('https://example.com/docs'), true);
    assert.equal(isAllowedExternalUrl('http://localhost:3000/test'), true);
    assert.equal(isAllowedExternalUrl('file:///etc/passwd'), false);
    assert.equal(isAllowedExternalUrl('javascript:alert(1)'), false);
    assert.equal(isAllowedExternalUrl('data:text/html,<script>alert(1)</script>'), false);
    assert.equal(isAllowedExternalUrl('ftp://example.com'), false);
    assert.equal(isAllowedExternalUrl(''), false);
    assert.equal(isAllowedExternalUrl('   '), false);
    assert.equal(isAllowedExternalUrl('not a url'), false);
  });

  it('formats tray status labels cleanly', () => {
    assert.equal(formatTrayStatus(0, 0), 'Idle');
    assert.equal(formatTrayStatus(2, 0), 'Running (2)');
    assert.equal(formatTrayStatus(2, 1), 'Needs input (1)');
  });
});

describe('startEmbeddedServer', () => {
  it('resolves when child sends IPC ready and stops cleanly', async () => {
    const fakeServer = path.join(dataDir, 'fake-server.mjs');
    fs.writeFileSync(
      fakeServer,
      `
      if (process.env.ELECTRON_RUN_AS_NODE !== '1') process.exit(2);
      process.send?.({ type: 'ready', host: process.env.KIRO_DESK_HOST, port: 43210 });
      process.on('SIGTERM', () => process.exit(0));
      setInterval(() => {}, 10000);
      `,
    );

    const handle = await startEmbeddedServer({
      serverEntry: fakeServer,
      webDist: dataDir,
      token: 'ephemeral-token',
      startupTimeoutMs: 5000,
    });
    try {
      assert.equal(handle.host, '127.0.0.1');
      assert.equal(handle.port, 43210);
      assert.equal(handle.baseUrl, 'http://127.0.0.1:43210');
      assert.equal(handle.isRunning(), true);
    } finally {
      await handle.stop();
    }
    assert.equal(handle.isRunning(), false);
  });

  it('uses 127.0.0.1 for baseUrl when server binds 0.0.0.0', async () => {
    const fakeServer = path.join(dataDir, 'fake-lan-server.mjs');
    fs.writeFileSync(
      fakeServer,
      `
      process.send?.({ type: 'ready', host: process.env.KIRO_DESK_HOST, port: 4319 });
      process.on('SIGTERM', () => process.exit(0));
      setInterval(() => {}, 10000);
      `,
    );

    const handle = await startEmbeddedServer({
      serverEntry: fakeServer,
      webDist: dataDir,
      host: '0.0.0.0',
      port: 4319,
      token: 'lan-token',
      startupTimeoutMs: 5000,
    });
    try {
      assert.equal(handle.host, '0.0.0.0');
      assert.equal(handle.port, 4319);
      assert.equal(handle.baseUrl, 'http://127.0.0.1:4319');
    } finally {
      await handle.stop();
    }
  });

  it('rejects when child exits before becoming ready', async () => {
    const failingServer = path.join(dataDir, 'failing-server.mjs');
    fs.writeFileSync(failingServer, `console.error('boom'); process.exit(1);`);

    await assert.rejects(
      () =>
        startEmbeddedServer({
          serverEntry: failingServer,
          webDist: dataDir,
          token: 'ephemeral-token',
          startupTimeoutMs: 5000,
        }),
      /exited before ready.*boom/s,
    );
  });
});

describe('prepare-desktop staging', () => {
  it('resolves transitive and scoped runtime packages and stages server resources', () => {
    const fakeRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'kiro-desk-stage-'));
    try {
      // Synthetic server build artifacts
      fs.mkdirSync(path.join(fakeRoot, 'server/dist/web'), { recursive: true });
      fs.mkdirSync(path.join(fakeRoot, 'server/dist/agents'), { recursive: true });
      fs.mkdirSync(path.join(fakeRoot, 'web/public/icons'), { recursive: true });
      fs.mkdirSync(path.join(fakeRoot, 'desktop/assets'), { recursive: true });
      fs.writeFileSync(path.join(fakeRoot, 'server/dist/server.js'), '// server');
      fs.writeFileSync(path.join(fakeRoot, 'server/dist/mcp.js'), '// mcp');
      fs.writeFileSync(path.join(fakeRoot, 'server/dist/web/index.html'), '<html></html>');
      fs.writeFileSync(path.join(fakeRoot, 'server/dist/agents/prompt.txt'), 'prompt');
      fs.writeFileSync(path.join(fakeRoot, 'web/public/icons/icon-512.png'), 'png');
      fs.writeFileSync(path.join(fakeRoot, 'desktop/assets/trayTemplate.png'), 'png1x');
      fs.writeFileSync(path.join(fakeRoot, 'desktop/assets/trayTemplate@2x.png'), 'png2x');
      fs.writeFileSync(
        path.join(fakeRoot, 'server/package.json'),
        JSON.stringify({ version: '1.2.3', dependencies: { '@scope/pkg': '^1.0.0' } }),
      );

      // Synthetic node_modules graph: @scope/pkg -> leaf-dep
      fs.mkdirSync(path.join(fakeRoot, 'node_modules/@scope/pkg'), { recursive: true });
      fs.writeFileSync(
        path.join(fakeRoot, 'node_modules/@scope/pkg/package.json'),
        JSON.stringify({ name: '@scope/pkg', dependencies: { 'leaf-dep': '^1.0.0' } }),
      );
      fs.mkdirSync(path.join(fakeRoot, 'node_modules/leaf-dep'), { recursive: true });
      fs.writeFileSync(
        path.join(fakeRoot, 'node_modules/leaf-dep/package.json'),
        JSON.stringify({ name: 'leaf-dep' }),
      );

      const resolved = resolveRuntimePackages(['@scope/pkg'], [path.join(fakeRoot, 'node_modules')]);
      assert.deepEqual([...resolved.keys()].sort(), ['@scope/pkg', 'leaf-dep']);

      const result = stageDesktopResources(fakeRoot);
      assert.equal(result.packageCount, 2);
      assert.ok(fs.existsSync(path.join(result.stagedServerDir, 'dist/server.js')));
      assert.ok(fs.existsSync(path.join(result.stagedServerDir, 'dist/mcp.js')));
      assert.ok(fs.existsSync(path.join(result.stagedServerDir, 'dist/web/index.html')));
      assert.ok(fs.existsSync(path.join(result.stagedServerDir, 'dist/agents/prompt.txt')));
      assert.ok(fs.existsSync(path.join(result.stagedServerDir, 'node_modules/@scope/pkg/package.json')));
      assert.ok(fs.existsSync(path.join(result.stagedServerDir, 'node_modules/leaf-dep/package.json')));
      assert.ok(fs.existsSync(path.join(result.resourcesDir, 'icon.png')));
      assert.ok(fs.existsSync(path.join(result.resourcesDir, 'trayTemplate.png')));
      assert.ok(fs.existsSync(path.join(result.resourcesDir, 'trayTemplate@2x.png')));
    } finally {
      fs.rmSync(fakeRoot, { recursive: true, force: true });
    }
  });

  it('ships valid 22x22 and 44x44 RGBA macOS tray template PNG icons', () => {
    const repoRoot = path.resolve(import.meta.dirname, '..');
    const checks: Array<[string, number, number]> = [
      ['desktop/assets/trayTemplate.png', 22, 22],
      ['desktop/assets/trayTemplate@2x.png', 44, 44],
    ];
    for (const [rel, expectedW, expectedH] of checks) {
      const buf = fs.readFileSync(path.join(repoRoot, rel));
      assert.deepEqual(
        [...buf.subarray(0, 8)],
        [137, 80, 78, 71, 13, 10, 26, 10],
        `${rel} must start with PNG signature`,
      );
      assert.equal(buf.subarray(12, 16).toString('ascii'), 'IHDR');
      assert.equal(buf.readUInt32BE(16), expectedW, `${rel} width`);
      assert.equal(buf.readUInt32BE(20), expectedH, `${rel} height`);
      assert.equal(buf[25], 6, `${rel} must be RGBA (color type 6)`);
    }
  });
});

describe('desktopSettings and LAN discovery', () => {
  it('returns defaults on missing or invalid files and falls back invalid ports', () => {
    const missingFile = path.join(dataDir, 'nonexistent-desktop-settings.json');
    assert.deepEqual(loadDesktopSettings(missingFile), DEFAULT_DESKTOP_SETTINGS);

    const invalidFile = path.join(dataDir, 'invalid-desktop-settings.json');
    fs.writeFileSync(invalidFile, '{broken');
    assert.deepEqual(loadDesktopSettings(invalidFile), DEFAULT_DESKTOP_SETTINGS);

    fs.writeFileSync(
      invalidFile,
      JSON.stringify({ lanAccess: true, lanPort: 99999, openAtLogin: 'yes' }),
    );
    assert.deepEqual(loadDesktopSettings(invalidFile), {
      lanAccess: true,
      lanPort: 4319,
      openAtLogin: false,
    });

    fs.writeFileSync(invalidFile, JSON.stringify({ lanAccess: false, lanPort: 0 }));
    assert.equal(loadDesktopSettings(invalidFile).lanPort, 4319);
  });

  it('round-trips settings and writes with 0600 permissions on POSIX', () => {
    const settingsFile = path.join(dataDir, 'nested', 'desktop-settings.json');
    saveDesktopSettings(settingsFile, {
      lanAccess: true,
      lanPort: 8443,
      openAtLogin: true,
    });

    assert.deepEqual(loadDesktopSettings(settingsFile), {
      lanAccess: true,
      lanPort: 8443,
      openAtLogin: true,
    });

    if (process.platform !== 'win32') {
      const mode = fs.statSync(settingsFile).mode & 0o777;
      assert.equal(mode, 0o600);
    }
  });

  it('resolves deduplicated sorted non-internal non-link-local IPv4 LAN URLs', () => {
    const urls = resolveLanUrls(
      {
        lo0: [
          {
            address: '127.0.0.1',
            netmask: '255.0.0.0',
            family: 'IPv4',
            mac: '00:00:00:00:00:00',
            internal: true,
            cidr: '127.0.0.1/8',
          },
          {
            address: '::1',
            netmask: 'ffff:ffff:ffff:ffff:ffff:ffff:ffff:ffff',
            family: 'IPv6',
            mac: '00:00:00:00:00:00',
            internal: true,
            cidr: '::1/128',
            scopeid: 0,
          },
        ],
        en0: [
          {
            address: 'fe80::1',
            netmask: 'ffff:ffff:ffff:ffff::',
            family: 'IPv6',
            mac: 'aa:bb:cc:dd:ee:ff',
            internal: false,
            cidr: 'fe80::1/64',
            scopeid: 4,
          },
          {
            address: '192.168.1.42',
            netmask: '255.255.255.0',
            family: 'IPv4',
            mac: 'aa:bb:cc:dd:ee:ff',
            internal: false,
            cidr: '192.168.1.42/24',
          },
          {
            address: '169.254.12.34',
            netmask: '255.255.0.0',
            family: 'IPv4',
            mac: 'aa:bb:cc:dd:ee:ff',
            internal: false,
            cidr: '169.254.12.34/16',
          },
        ],
        en1: [
          {
            address: '10.0.0.8',
            netmask: '255.255.255.0',
            family: 'IPv4',
            mac: '11:22:33:44:55:66',
            internal: false,
            cidr: '10.0.0.8/24',
          },
          {
            address: '192.168.1.42',
            netmask: '255.255.255.0',
            family: 'IPv4',
            mac: '11:22:33:44:55:66',
            internal: false,
            cidr: '192.168.1.42/24',
          },
        ],
      },
      4319,
    );

    assert.deepEqual(urls, ['http://10.0.0.8:4319', 'http://192.168.1.42:4319']);
    assert.deepEqual(resolveLanUrls({}, 0), []);
  });

  it('reports Launch at Login support on macOS and Windows only', () => {
    assert.equal(supportsOpenAtLogin('darwin'), true);
    assert.equal(supportsOpenAtLogin('win32'), true);
    assert.equal(supportsOpenAtLogin('linux'), false);
  });
});

describe('release version sync and packaging args', () => {
  it('reads authoritative release version from server/package.json', () => {
    const repoRoot = path.resolve(import.meta.dirname, '..');
    const serverPkg = JSON.parse(
      fs.readFileSync(path.join(repoRoot, 'server/package.json'), 'utf8'),
    ) as { version: string };
    assert.equal(readReleaseVersion(repoRoot), serverPkg.version);

    const emptyRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'kiro-desk-ver-'));
    try {
      fs.mkdirSync(path.join(emptyRoot, 'server'), { recursive: true });
      fs.writeFileSync(path.join(emptyRoot, 'server/package.json'), JSON.stringify({ version: ' ' }));
      assert.throws(() => readReleaseVersion(emptyRoot), /Missing or empty "version"/);
    } finally {
      fs.rmSync(emptyRoot, { recursive: true, force: true });
    }
  });

  it('builds electron-builder args with version metadata and forwards extra flags', () => {
    assert.deepEqual(buildPackageArgs('1.1.0', ['--dir']), [
      '--config',
      'electron-builder.yml',
      '--publish',
      'never',
      '-c.extraMetadata.version=1.1.0',
      '--dir',
    ]);
    assert.throws(() => buildPackageArgs('   '), /non-empty/);
  });
});
