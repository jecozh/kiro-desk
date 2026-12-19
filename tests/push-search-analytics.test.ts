import { describe, it, after } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import Fastify from 'fastify';
import type {
  PushConfigResponse,
  TranscriptItem,
  TranscriptSearchResponse,
  UsageAnalyticsResponse,
  WorkspaceFileListResponse,
} from '@kiro-desk/shared';
import { config } from '../server/src/config.js';
import { closeDb } from '../server/src/session/db.js';
import { SessionManager } from '../server/src/session/SessionManager.js';
import { registerChatRoutes } from '../server/src/routes/chats.js';
import { registerPushRoutes } from '../server/src/routes/push.js';
import { registerAnalyticsRoutes } from '../server/src/routes/analytics.js';
import { registerWorkspaceRoutes } from '../server/src/routes/workspace.js';
import {
  buildVapidAuthHeader,
  encryptWebPushPayload,
  getVapidKeys,
  hasSubscriptions,
  isSubscribed,
  sendPushNotification,
  subscribe,
  unsubscribe,
} from '../server/src/util/webPush.js';
import {
  indexChatTranscript,
  removeChatFromSearch,
  sanitizeFtsQuery,
  searchTranscripts,
} from '../server/src/session/transcriptSearch.js';
import { getUsageAnalytics, recordTurnUsage } from '../server/src/session/usageAnalytics.js';
import { fakeKiroProcess, noopLogger, writeV3Session } from './helpers.js';

const rootTmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'kiro-desk-psa-root-')));
const sessionsDir = path.join(rootTmp, 'sessions');
const dataDir = path.join(rootTmp, 'data');
const workspaceRoot = path.join(rootTmp, 'workspaces');
const outsideDir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'kiro-desk-psa-outside-')));
fs.mkdirSync(sessionsDir, { recursive: true });
fs.mkdirSync(dataDir, { recursive: true });
fs.mkdirSync(workspaceRoot, { recursive: true });

(config as { kiroSessionsDir: string }).kiroSessionsDir = sessionsDir;
(config as { kiroDeskDataDir: string }).kiroDeskDataDir = dataDir;
(config as { fileRoot: string }).fileRoot = workspaceRoot;
(config as { defaultCwd: string }).defaultCwd = workspaceRoot;
closeDb();

after(() => {
  closeDb();
  fs.rmSync(rootTmp, { recursive: true, force: true });
  fs.rmSync(outsideDir, { recursive: true, force: true });
});

function makeSubscriberKeys(): {
  ecdh: crypto.ECDH;
  p256dh: string;
  auth: string;
  authBuf: Buffer;
} {
  const ecdh = crypto.createECDH('prime256v1');
  const pub = ecdh.generateKeys();
  const authBuf = crypto.randomBytes(16);
  return {
    ecdh,
    p256dh: pub.toString('base64url'),
    auth: authBuf.toString('base64url'),
    authBuf,
  };
}

describe('Web Push (RFC 8291 + VAPID + routes)', () => {
  it('generates and persists VAPID keys across DB reopens', () => {
    const first = getVapidKeys();
    const pubBuf = Buffer.from(first.publicKey, 'base64url');
    assert.equal(pubBuf.length, 65);
    assert.equal(pubBuf[0], 0x04);
    assert.ok(first.privateKey.includes('BEGIN PRIVATE KEY'));

    closeDb();
    const second = getVapidKeys();
    assert.equal(second.publicKey, first.publicKey);
    assert.equal(second.privateKey, first.privateKey);
  });

  it('builds a valid ES256 VAPID Authorization header', () => {
    const endpoint = 'https://push.example.com/v1/send/abc123';
    const header = buildVapidAuthHeader(endpoint);
    const match = /^vapid t=([^,]+), k=([A-Za-z0-9_-]+)$/.exec(header);
    assert.ok(match, 'header should match vapid t=<jwt>, k=<key>');
    const [, jwt, pubKey] = match;
    assert.equal(pubKey, getVapidKeys().publicKey);

    const parts = jwt!.split('.');
    assert.equal(parts.length, 3);
    const jwtHeader = JSON.parse(Buffer.from(parts[0]!, 'base64url').toString('utf8'));
    const jwtClaims = JSON.parse(Buffer.from(parts[1]!, 'base64url').toString('utf8'));
    assert.deepEqual(jwtHeader, { typ: 'JWT', alg: 'ES256' });
    assert.equal(jwtClaims.aud, 'https://push.example.com');
    assert.equal(jwtClaims.sub, 'mailto:kiro-desk@localhost');
    assert.ok(jwtClaims.exp > Math.floor(Date.now() / 1000));

    // Verify ES256 signature using public key
    const pubRaw = Buffer.from(pubKey!, 'base64url');
    const pubKeyObj = crypto.createPublicKey({
      key: {
        kty: 'EC',
        crv: 'P-256',
        x: pubRaw.subarray(1, 33).toString('base64url'),
        y: pubRaw.subarray(33, 65).toString('base64url'),
      },
      format: 'jwk',
    });
    const ok = crypto.verify(
      'sha256',
      Buffer.from(`${parts[0]}.${parts[1]}`, 'utf8'),
      { key: pubKeyObj, dsaEncoding: 'ieee-p1363' },
      Buffer.from(parts[2]!, 'base64url'),
    );
    assert.equal(ok, true);
  });

  it('encrypts payload according to RFC 8291 and round-trips with receiver ECDH key', () => {
    const sub = makeSubscriberKeys();
    const plaintext = JSON.stringify({ title: 'Kiro Desk', body: 'Turn finished' });
    const encrypted = encryptWebPushPayload(plaintext, sub.p256dh, sub.auth);

    // Header: salt(16) || rs(4) || idlen(1) || keyid(65)
    assert.ok(encrypted.length > 86 + 16);
    const salt = encrypted.subarray(0, 16);
    const rs = encrypted.readUInt32BE(16);
    const idlen = encrypted.readUInt8(20);
    const asPublic = encrypted.subarray(21, 21 + idlen);
    const ciphertext = encrypted.subarray(21 + idlen, encrypted.length - 16);
    const tag = encrypted.subarray(encrypted.length - 16);

    assert.equal(rs, 4096);
    assert.equal(idlen, 65);
    assert.equal(asPublic[0], 0x04);

    // Decrypt on receiver side to verify cryptographic correctness
    const uaPublic = Buffer.from(sub.p256dh, 'base64url');
    const sharedSecret = sub.ecdh.computeSecret(asPublic);
    const keyInfo = Buffer.concat([Buffer.from('WebPush: info\0', 'utf8'), uaPublic, asPublic]);
    const ikm = Buffer.from(crypto.hkdfSync('sha256', sharedSecret, sub.authBuf, keyInfo, 32));
    const cek = Buffer.from(
      crypto.hkdfSync('sha256', ikm, salt, Buffer.from('Content-Encoding: aes128gcm\0', 'utf8'), 16),
    );
    const nonce = Buffer.from(
      crypto.hkdfSync('sha256', ikm, salt, Buffer.from('Content-Encoding: nonce\0', 'utf8'), 12),
    );
    const decipher = crypto.createDecipheriv('aes-128-gcm', cek, nonce);
    decipher.setAuthTag(tag);
    const decrypted = Buffer.concat([decipher.update(ciphertext), decipher.final()]);
    assert.equal(decrypted[decrypted.length - 1], 0x02);
    assert.equal(decrypted.subarray(0, decrypted.length - 1).toString('utf8'), plaintext);
  });

  it('sends push notifications and prunes 410 subscriptions', async () => {
    const subOk = makeSubscriberKeys();
    const subGone = makeSubscriberKeys();
    const epOk = 'https://push.example.com/ok';
    const epGone = 'https://push.example.com/gone';

    subscribe({ endpoint: epOk, keys: { p256dh: subOk.p256dh, auth: subOk.auth } });
    subscribe({ endpoint: epGone, keys: { p256dh: subGone.p256dh, auth: subGone.auth } });
    assert.equal(hasSubscriptions(), true);
    assert.equal(isSubscribed(epOk), true);
    assert.equal(isSubscribed(epGone), true);

    const seenHeaders = new Map<string, Headers>();
    const fakeFetch: typeof fetch = async (input, init) => {
      const url = String(input);
      seenHeaders.set(url, new Headers(init?.headers));
      if (url === epGone) return new Response(null, { status: 410 });
      return new Response(null, { status: 201 });
    };

    const result = await sendPushNotification(
      { title: 'Kiro Desk', body: 'Done', tag: 'turn', url: '/chats/1' },
      fakeFetch,
    );
    assert.deepEqual(result, { sent: 1, failed: 0, pruned: 1 });
    assert.equal(isSubscribed(epOk), true);
    assert.equal(isSubscribed(epGone), false);

    const okHeaders = seenHeaders.get(epOk);
    assert.equal(okHeaders?.get('content-encoding'), 'aes128gcm');
    assert.equal(okHeaders?.get('ttl'), '60');
    assert.equal(okHeaders?.get('content-type'), 'application/octet-stream');
    assert.ok(okHeaders?.get('authorization')?.startsWith('vapid t='));

    unsubscribe(epOk);
    assert.equal(hasSubscriptions(), false);
  });

  it('exposes /api/push/* routes with validation', async () => {
    const app = Fastify();
    registerPushRoutes(app);

    const cfg1 = await app.inject({ method: 'GET', url: '/api/push/config' });
    assert.equal(cfg1.statusCode, 200);
    const body1 = cfg1.json<PushConfigResponse>();
    assert.equal(body1.supported, true);
    assert.equal(body1.publicKey, getVapidKeys().publicKey);
    assert.equal(body1.subscribed, false);

    // Rejects invalid endpoint scheme
    const bad = await app.inject({
      method: 'POST',
      url: '/api/push/subscribe',
      payload: { endpoint: 'http://evil.example.com/push', keys: { p256dh: 'a', auth: 'b' } },
    });
    assert.equal(bad.statusCode, 400);

    const sub = makeSubscriberKeys();
    const ep = 'https://push.example.com/route-test';
    const okSub = await app.inject({
      method: 'POST',
      url: '/api/push/subscribe',
      payload: { endpoint: ep, keys: { p256dh: sub.p256dh, auth: sub.auth } },
    });
    assert.equal(okSub.statusCode, 200);

    const cfg2 = await app.inject({
      method: 'GET',
      url: `/api/push/config?endpoint=${encodeURIComponent(ep)}`,
    });
    assert.equal(cfg2.json<PushConfigResponse>().subscribed, true);

    const del = await app.inject({
      method: 'DELETE',
      url: '/api/push/subscribe',
      payload: { endpoint: ep },
    });
    assert.equal(del.statusCode, 200);

    const cfg3 = await app.inject({
      method: 'GET',
      url: `/api/push/config?endpoint=${encodeURIComponent(ep)}`,
    });
    assert.equal(cfg3.json<PushConfigResponse>().subscribed, false);

    await app.close();
  });
});

describe('FTS5 transcript search + GET /api/chats/search', () => {
  it('sanitizes FTS5 queries with special characters', () => {
    assert.equal(sanitizeFtsQuery('hello world'), '"hello"* "world"*');
    assert.equal(sanitizeFtsQuery('foo:bar "baz" (test)-1*'), '"foo:bar"* "baz"* "(test)-1*"*');
    assert.equal(sanitizeFtsQuery('   ::: --- ""   '), '');
  });

  it('indexes, searches with special chars, filters by projectId, and removes on delete', async () => {
    const itemsA: TranscriptItem[] = [
      { type: 'message', message: { id: 'm1', role: 'user', text: 'Configure nginx:8080 reverse proxy' } },
      { type: 'message', message: { id: 'm2', role: 'assistant', text: 'Updated nginx configuration for upstream.' } },
      { type: 'message', message: { id: 'm3', role: 'thinking', text: 'secret internal thought tokenxyz' } },
    ];
    const itemsB: TranscriptItem[] = [
      { type: 'message', message: { id: 'm4', role: 'user', text: 'Deploy nginx ingress controller' } },
    ];

    indexChatTranscript('chat-a', itemsA);
    indexChatTranscript('chat-b', itemsB);

    const chats = [
      {
        chatId: 'chat-a',
        projectId: 'proj-1',
        title: 'Nginx Proxy',
        cwd: workspaceRoot,
        createdAt: '2026-01-01T00:00:00.000Z',
        updatedAt: '2026-01-02T00:00:00.000Z',
        liveness: 'dormant' as const,
        running: false,
        pinned: false,
      },
      {
        chatId: 'chat-b',
        projectId: 'proj-2',
        title: 'K8s Ingress',
        cwd: workspaceRoot,
        createdAt: '2026-01-01T00:00:00.000Z',
        updatedAt: '2026-01-03T00:00:00.000Z',
        liveness: 'dormant' as const,
        running: false,
        pinned: false,
      },
    ];

    const allHits = await searchTranscripts('nginx:8080', {
      chats,
      hydrate: async () => [],
    });
    assert.equal(allHits.length, 1);
    assert.equal(allHits[0]?.chatId, 'chat-a');
    assert.ok(allHits[0]?.snippet.includes('[[nginx:8080]]'));

    // Thinking messages are not indexed
    const thinkingHits = await searchTranscripts('tokenxyz', {
      chats,
      hydrate: async () => [],
    });
    assert.equal(thinkingHits.length, 0);

    // Project filter
    const projHits = await searchTranscripts('nginx', {
      chats,
      projectId: 'proj-2',
      hydrate: async () => [],
    });
    assert.equal(projHits.length, 1);
    assert.equal(projHits[0]?.chatId, 'chat-b');

    // Remove from index
    removeChatFromSearch('chat-a');
    const afterRemove = await searchTranscripts('nginx', {
      chats,
      hydrate: async () => [],
    });
    assert.equal(afterRemove.length, 1);
    assert.equal(afterRemove[0]?.chatId, 'chat-b');
    removeChatFromSearch('chat-b');
  });

  it('serves GET /api/chats/search before /api/chats/:id', async () => {
    const cwd = path.join(workspaceRoot, 'search-proj');
    fs.mkdirSync(cwd, { recursive: true });
    const proc = fakeKiroProcess({ sessionId: 'sess-search-1' });
    const mgr = new SessionManager(noopLogger(), { spawn: () => proc });
    const app = Fastify();
    registerChatRoutes(app, mgr);

    try {
      const created = await mgr.createChat({ cwd });
      writeV3Session(sessionsDir, {
        id: 'sess-search-1',
        cwd,
        title: 'Quantum Search',
        messages: [
          {
            id: 'msg-1',
            timestamp: '2026-11-07T06:39:08.000Z',
            payload: { type: 'user', content: [{ type: 'text', text: 'Explain entanglement calibration' }] },
          },
          {
            id: 'msg-2',
            timestamp: '2026-11-07T06:39:10.000Z',
            payload: {
              type: 'assistant',
              content: [{ type: 'text', text: 'Entanglement calibration aligns qubit phases.' }],
            },
          },
        ],
      });

      const res = await app.inject({
        method: 'GET',
        url: '/api/chats/search?q=entanglement',
      });
      assert.equal(res.statusCode, 200);
      const body = res.json<TranscriptSearchResponse>();
      assert.equal(body.hits.length, 1);
      assert.equal(body.hits[0]?.chatId, created.summary.chatId);
      assert.ok(body.hits[0]?.snippet.toLowerCase().includes('entanglement'));
    } finally {
      await app.close();
      mgr.disposeAll();
    }
  });
});

describe('Usage analytics + GET /api/analytics/usage', () => {
  it('records turn usage and aggregates daily, model, and project series', async () => {
    const today = new Date().toISOString();
    const yesterday = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString();

    recordTurnUsage({
      chatId: 'u-chat-1',
      projectId: 'p-alpha',
      modelId: 'claude-sonnet-4',
      credits: 1.5,
      elapsedMs: 4200,
      createdAt: today,
    });
    recordTurnUsage({
      chatId: 'u-chat-1',
      projectId: 'p-alpha',
      modelId: 'claude-opus-4',
      credits: 4.0,
      elapsedMs: 9100,
      createdAt: today,
    });
    recordTurnUsage({
      chatId: 'u-chat-2',
      modelId: 'claude-sonnet-4',
      credits: 0.5,
      elapsedMs: 1800,
      createdAt: yesterday,
    });

    const analytics = getUsageAnalytics(7, [{ projectId: 'p-alpha', name: 'Alpha' }]);
    assert.equal(analytics.days, 7);
    assert.equal(analytics.daily.length, 7);
    assert.equal(analytics.totals.turns, 3);
    assert.equal(analytics.totals.activeChats, 2);
    assert.ok(Math.abs(analytics.totals.credits - 6.0) < 1e-9);
    assert.equal(analytics.totals.elapsedMs, 15100);

    assert.equal(analytics.byModel[0]?.modelId, 'claude-opus-4');
    assert.equal(analytics.byModel[1]?.modelId, 'claude-sonnet-4');
    assert.equal(analytics.byModel[1]?.turns, 2);

    assert.equal(analytics.byProject[0]?.name, 'Alpha');
    assert.equal(analytics.byProject[0]?.projectId, 'p-alpha');
    assert.equal(analytics.byProject[1]?.name, 'Scratch');
    assert.equal(analytics.byProject[1]?.projectId, undefined);

    // Route test
    const mgr = new SessionManager(noopLogger());
    const app = Fastify();
    registerAnalyticsRoutes(app, mgr);
    try {
      const res = await app.inject({ method: 'GET', url: '/api/analytics/usage?days=14' });
      assert.equal(res.statusCode, 200);
      const body = res.json<UsageAnalyticsResponse>();
      assert.equal(body.days, 14);
      assert.equal(body.daily.length, 14);
      assert.equal(body.totals.turns, 3);
    } finally {
      await app.close();
      mgr.disposeAll();
    }
  });
});

describe('Workspace file index (GET /api/chats/:id/files)', () => {
  it('skips ignored dirs, filters by q, and respects config.fileRoot', async () => {
    const cwd = path.join(workspaceRoot, 'file-index-proj');
    fs.mkdirSync(path.join(cwd, 'src', 'components'), { recursive: true });
    fs.mkdirSync(path.join(cwd, 'node_modules', 'pkg'), { recursive: true });
    fs.mkdirSync(path.join(cwd, '.git', 'objects'), { recursive: true });
    fs.mkdirSync(path.join(cwd, 'dist'), { recursive: true });
    fs.mkdirSync(path.join(cwd, '.worktrees', 'feat'), { recursive: true });

    fs.writeFileSync(path.join(cwd, 'README.md'), '# hello');
    fs.writeFileSync(path.join(cwd, 'src', 'index.ts'), 'export {};');
    fs.writeFileSync(path.join(cwd, 'src', 'components', 'Button.tsx'), 'export {};');
    fs.writeFileSync(path.join(cwd, 'node_modules', 'pkg', 'index.js'), '');
    fs.writeFileSync(path.join(cwd, '.git', 'HEAD'), 'ref: refs/heads/main');
    fs.writeFileSync(path.join(cwd, 'dist', 'bundle.js'), '');
    fs.writeFileSync(path.join(cwd, '.worktrees', 'feat', 'a.ts'), '');

    // Symlink escaping config.fileRoot must be excluded
    const secretFile = path.join(outsideDir, 'secret.txt');
    fs.writeFileSync(secretFile, 'top-secret');
    fs.symlinkSync(secretFile, path.join(cwd, 'escape.txt'));

    const app = Fastify();
    registerWorkspaceRoutes(app, {
      getChatCwd: async (id: string) => {
        if (id === 'chat-files') return cwd;
        throw new Error('Unknown chat');
      },
    });

    try {
      const allRes = await app.inject({ method: 'GET', url: '/api/chats/chat-files/files' });
      assert.equal(allRes.statusCode, 200);
      const all = allRes.json<WorkspaceFileListResponse>();
      assert.equal(all.truncated, false);
      assert.deepEqual(all.files, ['README.md', 'src/index.ts', 'src/components/Button.tsx']);

      const filteredRes = await app.inject({
        method: 'GET',
        url: '/api/chats/chat-files/files?q=button',
      });
      assert.equal(filteredRes.statusCode, 200);
      assert.deepEqual(filteredRes.json<WorkspaceFileListResponse>(), {
        files: ['src/components/Button.tsx'],
        truncated: false,
      });

      const limitedRes = await app.inject({
        method: 'GET',
        url: '/api/chats/chat-files/files?limit=2',
      });
      assert.equal(limitedRes.statusCode, 200);
      const limited = limitedRes.json<WorkspaceFileListResponse>();
      assert.equal(limited.files.length, 2);
      assert.equal(limited.truncated, true);
    } finally {
      await app.close();
    }
  });
});
