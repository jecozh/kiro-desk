import crypto from 'node:crypto';
import type { PushSubscriptionInput } from '@kiro-desk/shared';
import { db } from '../session/db.js';

export interface VapidKeys {
  publicKey: string;
  privateKey: string;
}

export interface StoredPushSubscription {
  endpoint: string;
  p256dh: string;
  auth: string;
  createdAt: string;
}

export interface PushNotificationPayload {
  title: string;
  body: string;
  tag?: string;
  url?: string;
}

export interface PushSendResult {
  sent: number;
  failed: number;
  pruned: number;
}

const VAPID_PUBLIC_KEY = 'vapid_public';
const VAPID_PRIVATE_KEY = 'vapid_private';
const RECORD_SIZE = 4096;

/** Reads or lazily generates and persists P-256 VAPID keys in `app_kv`. */
export function getVapidKeys(): VapidKeys {
  const d = db();
  const get = d.prepare('SELECT value FROM app_kv WHERE key = ?');
  const pubRow = get.get(VAPID_PUBLIC_KEY) as { value: string } | undefined;
  const privRow = get.get(VAPID_PRIVATE_KEY) as { value: string } | undefined;
  if (pubRow?.value && privRow?.value) {
    return { publicKey: pubRow.value, privateKey: privRow.value };
  }

  const { publicKey, privateKey } = crypto.generateKeyPairSync('ec', {
    namedCurve: 'prime256v1',
  });
  const jwk = publicKey.export({ format: 'jwk' }) as { x: string; y: string };
  const rawPublic = Buffer.concat([
    Buffer.from([0x04]),
    Buffer.from(jwk.x, 'base64url'),
    Buffer.from(jwk.y, 'base64url'),
  ]);
  const pubBase64Url = rawPublic.toString('base64url');
  const privPem = privateKey.export({ type: 'pkcs8', format: 'pem' }) as string;

  const put = d.prepare('INSERT OR REPLACE INTO app_kv (key, value) VALUES (?, ?)');
  put.run(VAPID_PUBLIC_KEY, pubBase64Url);
  put.run(VAPID_PRIVATE_KEY, privPem);

  return { publicKey: pubBase64Url, privateKey: privPem };
}

function base64UrlJson(obj: unknown): string {
  return Buffer.from(JSON.stringify(obj), 'utf8').toString('base64url');
}

/** Builds a VAPID Authorization header (`vapid t=<jwt>, k=<publicKey>`) using ES256. */
export function buildVapidAuthHeader(
  endpoint: string,
  subject = 'mailto:kiro-desk@localhost',
): string {
  const { publicKey, privateKey } = getVapidKeys();
  const origin = new URL(endpoint).origin;
  const exp = Math.floor(Date.now() / 1000) + 12 * 3600;

  const header = base64UrlJson({ typ: 'JWT', alg: 'ES256' });
  const claims = base64UrlJson({ aud: origin, exp, sub: subject });
  const signingInput = `${header}.${claims}`;

  const signature = crypto.sign('sha256', Buffer.from(signingInput, 'utf8'), {
    key: privateKey,
    dsaEncoding: 'ieee-p1363',
  });
  const jwt = `${signingInput}.${signature.toString('base64url')}`;
  return `vapid t=${jwt}, k=${publicKey}`;
}

/** Encrypts a Web Push payload using RFC 8291 (`aes128gcm` content encoding). */
export function encryptWebPushPayload(
  plaintext: string,
  p256dhBase64Url: string,
  authBase64Url: string,
): Buffer {
  const uaPublic = Buffer.from(p256dhBase64Url, 'base64url');
  const authSecret = Buffer.from(authBase64Url, 'base64url');
  if (uaPublic.length !== 65 || uaPublic[0] !== 0x04) {
    throw new Error('Invalid p256dh public key');
  }
  if (authSecret.length < 16) {
    throw new Error('Invalid auth secret');
  }

  const asEcdh = crypto.createECDH('prime256v1');
  const asPublic = asEcdh.generateKeys();
  const ecdhSecret = asEcdh.computeSecret(uaPublic);
  const salt = crypto.randomBytes(16);

  // RFC 8291 Section 3.3: IKM = HKDF(salt=auth_secret, IKM=ecdh_secret, info="WebPush: info\0" || ua_public || as_public, L=32)
  const keyInfo = Buffer.concat([Buffer.from('WebPush: info\0', 'utf8'), uaPublic, asPublic]);
  const ikm = Buffer.from(crypto.hkdfSync('sha256', ecdhSecret, authSecret, keyInfo, 32));

  // RFC 8291 Section 3.4: CEK (16 bytes) & NONCE (12 bytes)
  const cek = Buffer.from(
    crypto.hkdfSync('sha256', ikm, salt, Buffer.from('Content-Encoding: aes128gcm\0', 'utf8'), 16),
  );
  const nonce = Buffer.from(
    crypto.hkdfSync('sha256', ikm, salt, Buffer.from('Content-Encoding: nonce\0', 'utf8'), 12),
  );

  // RFC 8188 Section 2: plaintext || 0x02 (final record delimiter)
  const padded = Buffer.concat([Buffer.from(plaintext, 'utf8'), Buffer.from([0x02])]);
  const cipher = crypto.createCipheriv('aes-128-gcm', cek, nonce);
  const ciphertext = Buffer.concat([cipher.update(padded), cipher.final()]);
  const tag = cipher.getAuthTag();

  // RFC 8188 Section 2.1 header: salt(16) || rs(4) || idlen(1) || keyid(65)
  const header = Buffer.alloc(16 + 4 + 1 + asPublic.length);
  salt.copy(header, 0);
  header.writeUInt32BE(RECORD_SIZE, 16);
  header.writeUInt8(asPublic.length, 20);
  asPublic.copy(header, 21);

  return Buffer.concat([header, ciphertext, tag]);
}

export function subscribe(sub: PushSubscriptionInput): void {
  db()
    .prepare(
      `INSERT INTO push_subscriptions (endpoint, p256dh, auth, created_at)
       VALUES (?, ?, ?, ?)
       ON CONFLICT(endpoint) DO UPDATE SET p256dh = excluded.p256dh, auth = excluded.auth`,
    )
    .run(sub.endpoint, sub.keys.p256dh, sub.keys.auth, new Date().toISOString());
}

export function unsubscribe(endpoint: string): void {
  db().prepare('DELETE FROM push_subscriptions WHERE endpoint = ?').run(endpoint);
}

export function listSubscriptions(): StoredPushSubscription[] {
  const rows = db()
    .prepare('SELECT endpoint, p256dh, auth, created_at FROM push_subscriptions ORDER BY created_at DESC')
    .all() as { endpoint: string; p256dh: string; auth: string; created_at: string }[];
  return rows.map((r) => ({
    endpoint: r.endpoint,
    p256dh: r.p256dh,
    auth: r.auth,
    createdAt: r.created_at,
  }));
}

export function hasSubscriptions(): boolean {
  const row = db().prepare('SELECT 1 AS ok FROM push_subscriptions LIMIT 1').get() as
    | { ok: number }
    | undefined;
  return Boolean(row?.ok);
}

export function isSubscribed(endpoint?: string): boolean {
  if (!endpoint) return hasSubscriptions();
  const row = db()
    .prepare('SELECT 1 AS ok FROM push_subscriptions WHERE endpoint = ? LIMIT 1')
    .get(endpoint) as { ok: number } | undefined;
  return Boolean(row?.ok);
}

/** Sends an encrypted push notification to all registered subscriptions. Never throws. */
export async function sendPushNotification(
  payload: PushNotificationPayload,
  fetcher: typeof fetch = fetch,
): Promise<PushSendResult> {
  const result: PushSendResult = { sent: 0, failed: 0, pruned: 0 };
  let subs: StoredPushSubscription[];
  try {
    subs = listSubscriptions();
  } catch {
    return result;
  }
  if (subs.length === 0) return result;

  const json = JSON.stringify(payload);
  await Promise.all(
    subs.map(async (sub) => {
      try {
        const body = encryptWebPushPayload(json, sub.p256dh, sub.auth);
        const auth = buildVapidAuthHeader(sub.endpoint);
        const res = await fetcher(sub.endpoint, {
          method: 'POST',
          headers: {
            'Content-Encoding': 'aes128gcm',
            'Content-Type': 'application/octet-stream',
            TTL: '60',
            Authorization: auth,
          },
          body: new Uint8Array(body),
        });
        if (res.status === 404 || res.status === 410) {
          unsubscribe(sub.endpoint);
          result.pruned += 1;
        } else if (res.ok) {
          result.sent += 1;
        } else {
          result.failed += 1;
        }
      } catch {
        result.failed += 1;
      }
    }),
  );

  return result;
}
