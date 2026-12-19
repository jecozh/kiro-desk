import type { FastifyInstance } from 'fastify';
import type { ChatDetail, ExternalOrigin, ExternalSessionListResponse, ExternalTranscriptResponse } from '@kiro-desk/shared';
import { AdoptError, type AdoptErrorCode, UNKNOWN_SESSION } from '../session/externalSessions.js';
import type { SessionManager } from '../session/SessionManager.js';
import { isValidSessionId } from '../util/paths.js';

const ORIGINS: readonly string[] = ['ide', 'terminal', 'desk', 'other'];
const DEFAULT_PAGE = 100;
const MAX_PAGE = 500;
// kiro's ids are `sess_` and a UUID, 41 characters. The router itself turns away a
// parameter over 100.
const MAX_ID_LENGTH = 64;

const flag = (v: string | undefined) => v === 'true' || v === '1';

interface ListQuery {
  q?: string;
  origin?: string;
  cwd?: string;
  includeEmpty?: string;
  includeSubagents?: string;
  limit?: string;
  offset?: string;
}

const ADOPT_STATUS: Record<AdoptErrorCode, number> = {
  invalid: 400,
  unknown: 404,
  subagent: 400,
  bound: 409,
  'outside-root': 403,
  'folder-missing': 409,
  held: 409,
};

// These list and show sessions other programs made, and adopt turns one into a chat.
// Nothing here writes to kiro's store.
export function registerExternalRoutes(app: FastifyInstance, manager: SessionManager): void {
  app.get<{ Querystring: ListQuery }>(
    '/api/external-sessions',
    async (req, reply): Promise<ExternalSessionListResponse | { error: string }> => {
      const { q, origin, cwd, includeEmpty, includeSubagents, limit, offset } = req.query;
      // One origin or a comma-separated list. An empty member is as unknown as a wrong one.
      const origins = origin === undefined ? undefined : String(origin).split(',');
      if (origins && !origins.every((o) => ORIGINS.includes(o))) {
        reply.code(400);
        return { error: `origin must be one or more of ${ORIGINS.join(', ')}` };
      }
      return manager.listExternalSessions({
        q: typeof q === 'string' ? q : undefined,
        origin: origins as ExternalOrigin[] | undefined,
        cwd: typeof cwd === 'string' && cwd ? cwd : undefined,
        includeEmpty: flag(includeEmpty),
        includeSubagents: flag(includeSubagents),
        limit: Number.parseInt(limit ?? '', 10),
        offset: Number.parseInt(offset ?? '', 10),
      });
    },
  );

  app.get<{ Params: { sessionId: string }; Querystring: { offset?: string; limit?: string } }>(
    '/api/external-sessions/:sessionId/transcript',
    async (req, reply): Promise<ExternalTranscriptResponse | { error: string }> => {
      const { sessionId } = req.params;
      if (sessionId.length > MAX_ID_LENGTH || !isValidSessionId(sessionId)) {
        reply.code(400);
        return { error: 'Invalid session id' };
      }
      const offset = req.query.offset === undefined ? 0 : Number.parseInt(req.query.offset, 10);
      const limit = req.query.limit === undefined ? DEFAULT_PAGE : Number.parseInt(req.query.limit, 10);
      if (!Number.isFinite(offset) || offset < 0 || !Number.isFinite(limit) || limit <= 0) {
        reply.code(400);
        return { error: 'offset (>=0) and limit (>0) must be numbers' };
      }
      try {
        return await manager.getExternalTranscript(sessionId, offset, Math.min(limit, MAX_PAGE));
      } catch (err) {
        if ((err as Error).message !== UNKNOWN_SESSION) throw err;
        reply.code(404);
        return { error: `Unknown session: ${sessionId}` };
      }
    },
  );

  // No body: the session is named by the path. Only Kiro Desk's own row is made.
  app.post<{ Params: { sessionId: string } }>(
    '/api/external-sessions/:sessionId/adopt',
    async (req, reply): Promise<ChatDetail | { error: string; chatId?: string; lease?: { clientName: string; pid: number } }> => {
      const { sessionId } = req.params;
      if (sessionId.length > MAX_ID_LENGTH || !isValidSessionId(sessionId)) {
        reply.code(400);
        return { error: 'Invalid session id' };
      }
      try {
        return await manager.adoptExternalSession(sessionId);
      } catch (err) {
        if (!(err instanceof AdoptError)) throw err;
        reply.code(ADOPT_STATUS[err.code]);
        return {
          error: err.message,
          ...(err.chatId ? { chatId: err.chatId } : {}),
          ...(err.lease ? { lease: { clientName: err.lease.clientName, pid: err.lease.pid } } : {}),
        };
      }
    },
  );
}
