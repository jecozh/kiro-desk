import type { FastifyInstance } from 'fastify';
import type {
  CreateChatRequest,
  CutChatRequest,
  PermissionMode,
  PinChatRequest,
  PromptRequest,
  RenameChatRequest,
  RevertCheckpointRequest,
  SetCwdRequest,
  SetModeRequest,
  SetEffortRequest,
  SetModelRequest,
  SetPermissionModeRequest,
  TranscriptSearchResponse,
} from '@kiro-desk/shared';
import type { SessionManager } from '../session/SessionManager.js';

const PERMISSION_MODES = new Set<PermissionMode>(['auto', 'ask_shell', 'ask_all']);

export function registerChatRoutes(
  app: FastifyInstance,
  manager: SessionManager,
): void {
  app.get('/api/chats', async () => {
    return { chats: await manager.listChats() };
  });

  app.post('/api/chats', async (req, reply) => {
    const body = (req.body ?? {}) as CreateChatRequest;
    if (body.projectId != null && typeof body.projectId !== 'string') {
      reply.code(400);
      return { error: 'projectId must be a string' };
    }
    try {
      return await manager.createChat({
        cwd: body.cwd,
        projectId: body.projectId ?? undefined,
        agentId: body.agentId,
        modelId: body.modelId,
        effortLevel: body.effortLevel,
        freshWorkspace: body.freshWorkspace,
        // Not optional in practice: the client's chat already owns any file uploaded before
        // the session existed, so dropping it here strands those files under an id nothing
        // refers to again.
        chatId: body.chatId,
        ephemeral: body.ephemeral === true,
      });
    } catch (err) {
      reply.code(400);
      return { error: (err as Error).message };
    }
  });

  // Registered before /api/chats/:id so "search" is not matched as a chat id.
  app.get<{ Querystring: { q?: string; projectId?: string; limit?: string } }>(
    '/api/chats/search',
    async (req) => {
      const q = (req.query.q ?? '').trim();
      const projectId = req.query.projectId?.trim() || undefined;
      const parsedLimit = req.query.limit ? Number.parseInt(req.query.limit, 10) : undefined;
      const limit = parsedLimit && Number.isFinite(parsedLimit) ? parsedLimit : undefined;
      const hits = q ? await manager.searchTranscripts(q, projectId, limit) : [];
      const response: TranscriptSearchResponse = { hits };
      return response;
    },
  );

  app.get<{ Params: { id: string } }>('/api/chats/:id', async (req, reply) => {
    try {
      return await manager.getDetail(req.params.id);
    } catch (err) {
      reply.code(404);
      return { error: (err as Error).message };
    }
  });

  // Older transcript items for lazy load-on-scroll-up.
  app.get<{ Params: { id: string }; Querystring: { offset?: string; limit?: string } }>(
    '/api/chats/:id/transcript',
    async (req, reply) => {
      const offset = Number.parseInt(req.query.offset ?? '', 10);
      const limit = Number.parseInt(req.query.limit ?? '', 10);
      if (!Number.isFinite(offset) || offset < 0 || !Number.isFinite(limit) || limit <= 0) {
        reply.code(400);
        return { error: 'offset (>=0) and limit (>0) are required' };
      }
      try {
        return { items: await manager.getTranscriptPage(req.params.id, offset, limit) };
      } catch (err) {
        reply.code(404);
        return { error: (err as Error).message };
      }
    },
  );

  app.post<{ Params: { id: string }; Body: PromptRequest }>(
    '/api/chats/:id/prompt',
    async (req, reply) => {
      try {
        await manager.runPrompt(req.params.id, req.body.prompt, req.body.attachments);
        return { ok: true };
      } catch (err) {
        reply.code(400);
        return { error: (err as Error).message };
      }
    },
  );

  app.post<{ Params: { id: string } }>('/api/chats/:id/cancel', async (req) => {
    manager.cancel(req.params.id);
    return { ok: true };
  });

  app.post<{ Params: { id: string }; Body: SetModelRequest }>(
    '/api/chats/:id/model',
    async (req) => {
      await manager.setModel(req.params.id, req.body.modelId);
      return { ok: true };
    },
  );

  app.post<{ Params: { id: string }; Body: SetEffortRequest }>(
    '/api/chats/:id/effort',
    async (req) => {
      await manager.setEffort(req.params.id, req.body.effortLevel);
      return { ok: true };
    },
  );

  // What the chat has cost, and the plan it counts against.
  app.get<{ Params: { id: string } }>('/api/chats/:id/usage', async (req, reply) => {
    try {
      return await manager.getUsage(req.params.id);
    } catch (err) {
      reply.code(400);
      return { error: (err as Error).message };
    }
  });

  // A new chat with this chat's conversation up to and including one prompt's turn.
  app.post<{ Params: { id: string }; Body: CutChatRequest }>('/api/chats/:id/branch', async (req, reply) => {
    const messageId = req.body?.messageId;
    if (typeof messageId !== 'string' || !messageId) {
      reply.code(400);
      return { error: 'messageId is required' };
    }
    try {
      return await manager.branchChat(req.params.id, messageId);
    } catch (err) {
      reply.code(400);
      return { error: (err as Error).message };
    }
  });

  // This chat cut back to before one prompt.
  app.post<{ Params: { id: string }; Body: CutChatRequest }>('/api/chats/:id/rewind', async (req, reply) => {
    const messageId = req.body?.messageId;
    if (typeof messageId !== 'string' || !messageId) {
      reply.code(400);
      return { error: 'messageId is required' };
    }
    try {
      return await manager.rewindChat(req.params.id, messageId);
    } catch (err) {
      reply.code(400);
      return { error: (err as Error).message };
    }
  });

  // Reverts both conversation and files to before one prompt using kiro's checkpoint.
  app.post<{ Params: { id: string }; Body: RevertCheckpointRequest }>('/api/chats/:id/revert', async (req, reply) => {
    const messageId = req.body?.messageId;
    if (typeof messageId !== 'string' || !messageId) {
      reply.code(400);
      return { error: 'messageId is required' };
    }
    try {
      return await manager.revertCheckpoint(req.params.id, messageId);
    } catch (err) {
      reply.code(400);
      return { error: (err as Error).message };
    }
  });

  // Same answers the websocket takes, for approving from outside the chat's own view.
  app.post<{ Params: { id: string }; Body: { requestId?: string; optionId?: string; cancelled?: boolean } }>(
    '/api/chats/:id/permission',
    async (req, reply) => {
      const { requestId, optionId, cancelled } = req.body ?? {};
      if (typeof requestId !== 'string' || !requestId) {
        reply.code(400);
        return { error: 'requestId is required' };
      }
      if (cancelled !== true && (typeof optionId !== 'string' || !optionId)) {
        reply.code(400);
        return { error: 'optionId or cancelled is required' };
      }
      try {
        const ok = manager.answerPermission(req.params.id, requestId, optionId, cancelled === true);
        if (!ok) {
          reply.code(409);
          return { error: 'That permission request is no longer waiting' };
        }
        return { ok: true };
      } catch (err) {
        reply.code(404);
        return { error: (err as Error).message };
      }
    },
  );

  app.post<{ Params: { id: string }; Body: { toolCallId?: string; answer?: string } }>(
    '/api/chats/:id/choice',
    async (req, reply) => {
      const { toolCallId, answer } = req.body ?? {};
      if (typeof toolCallId !== 'string' || !toolCallId || typeof answer !== 'string') {
        reply.code(400);
        return { error: 'toolCallId and answer are required' };
      }
      try {
        manager.answerChoice(req.params.id, toolCallId, answer);
        return { ok: true };
      } catch (err) {
        reply.code(409);
        return { error: (err as Error).message };
      }
    },
  );

  app.post<{ Params: { id: string }; Body: SetPermissionModeRequest }>(
    '/api/chats/:id/permission-mode',
    async (req, reply) => {
      const mode = req.body?.mode;
      if (typeof mode !== 'string' || !PERMISSION_MODES.has(mode as PermissionMode)) {
        reply.code(400);
        return { error: 'mode must be one of auto, ask_shell, ask_all' };
      }
      try {
        manager.setPermissionMode(req.params.id, mode as PermissionMode);
        return { ok: true, mode };
      } catch (err) {
        reply.code(404);
        return { error: (err as Error).message };
      }
    },
  );

  app.post<{ Params: { id: string }; Body: SetModeRequest }>(
    '/api/chats/:id/mode',
    async (req) => {
      await manager.setMode(req.params.id, req.body.modeId);
      return { ok: true };
    },
  );

  app.post<{ Params: { id: string }; Body: RenameChatRequest }>(
    '/api/chats/:id/rename',
    async (req) => {
      manager.renameChat(req.params.id, req.body.title);
      return { ok: true };
    },
  );

  app.post<{ Params: { id: string }; Body: PinChatRequest }>(
    '/api/chats/:id/pin',
    async (req, reply) => {
      if (typeof req.body?.pinned !== 'boolean') {
        reply.code(400);
        return { error: 'pinned must be true or false' };
      }
      try {
        manager.pinChat(req.params.id, req.body.pinned);
        return { ok: true };
      } catch (err) {
        reply.code(404);
        return { error: (err as Error).message };
      }
    },
  );

  // Kiro Desk-side cwd override, for when the original folder was moved or deleted.
  app.post<{ Params: { id: string }; Body: SetCwdRequest }>(
    '/api/chats/:id/cwd',
    async (req, reply) => {
      const cwd = (req.body?.cwd ?? '').trim();
      if (!cwd) {
        reply.code(400);
        return { error: 'cwd is required' };
      }
      try {
        return { ok: true, cwd: await manager.setChatCwd(req.params.id, cwd) };
      } catch (err) {
        reply.code(400);
        return { error: (err as Error).message };
      }
    },
  );

  app.post<{ Params: { id: string } }>('/api/chats/:id/reload', async (req, reply) => {
    try {
      return await manager.reloadChat(req.params.id);
    } catch (err) {
      reply.code(400);
      return { error: (err as Error).message };
    }
  });

  app.delete<{ Params: { id: string } }>('/api/chats/:id', async (req) => {
    await manager.deleteChat(req.params.id);
    return { ok: true };
  });
}
