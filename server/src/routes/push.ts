import type { FastifyInstance } from 'fastify';
import type { PushConfigResponse, PushSubscriptionInput } from '@kiro-desk/shared';
import {
  getVapidKeys,
  isSubscribed,
  sendPushNotification,
  subscribe,
  unsubscribe,
} from '../util/webPush.js';

function isValidEndpoint(raw: unknown): raw is string {
  if (typeof raw !== 'string' || !raw.trim() || raw.length > 2048) return false;
  try {
    const u = new URL(raw);
    if (u.protocol === 'https:') return true;
    if (u.protocol === 'http:' && (u.hostname === 'localhost' || u.hostname === '127.0.0.1')) {
      return true;
    }
    return false;
  } catch {
    return false;
  }
}

export function registerPushRoutes(app: FastifyInstance): void {
  app.get<{ Querystring: { endpoint?: string } }>('/api/push/config', async (req) => {
    const { publicKey } = getVapidKeys();
    const endpoint = req.query.endpoint?.trim() || undefined;
    const response: PushConfigResponse = {
      supported: true,
      publicKey,
      subscribed: isSubscribed(endpoint),
    };
    return response;
  });

  app.post<{ Body: Partial<PushSubscriptionInput> }>('/api/push/subscribe', async (req, reply) => {
    const body = req.body ?? {};
    const endpoint = body.endpoint;
    const p256dh = body.keys?.p256dh;
    const auth = body.keys?.auth;
    if (!isValidEndpoint(endpoint)) {
      reply.code(400);
      return { error: 'Valid https:// (or localhost) endpoint is required' };
    }
    if (typeof p256dh !== 'string' || !p256dh.trim() || typeof auth !== 'string' || !auth.trim()) {
      reply.code(400);
      return { error: 'keys.p256dh and keys.auth are required' };
    }
    subscribe({
      endpoint,
      keys: { p256dh: p256dh.trim(), auth: auth.trim() },
    });
    return { ok: true };
  });

  app.delete<{ Body?: { endpoint?: string }; Querystring?: { endpoint?: string } }>(
    '/api/push/subscribe',
    async (req, reply) => {
      const endpoint = (req.body?.endpoint ?? req.query?.endpoint ?? '').trim();
      if (!endpoint) {
        reply.code(400);
        return { error: 'endpoint is required' };
      }
      unsubscribe(endpoint);
      return { ok: true };
    },
  );

  app.post('/api/push/test', async () => {
    const result = await sendPushNotification({
      title: 'Kiro Desk',
      body: 'Push notifications are working.',
      tag: 'test',
      url: '/',
    });
    return { ok: true, ...result };
  });
}
