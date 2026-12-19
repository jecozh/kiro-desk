import type { FastifyInstance } from 'fastify';
import type { SessionManager } from '../session/SessionManager.js';

export function registerAnalyticsRoutes(
  app: FastifyInstance,
  manager: SessionManager,
): void {
  app.get<{ Querystring: { days?: string } }>('/api/analytics/usage', async (req) => {
    const parsed = req.query.days ? Number.parseInt(req.query.days, 10) : 30;
    const days = Number.isFinite(parsed) ? parsed : 30;
    return manager.getUsageAnalytics(days);
  });
}
