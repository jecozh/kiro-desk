import fs from 'node:fs/promises';
import path from 'node:path';
import type { FastifyInstance } from 'fastify';
import type {
  CreateProjectRequest,
  ProjectListResponse,
  ProjectSummary,
  RenameProjectRequest,
} from '@kiro-desk/shared';
import { sanitizeTitle } from '@kiro-desk/shared';
import { config } from '../config.js';
import type { SessionManager } from '../session/SessionManager.js';
import { isWithinRoot, realConfineToRoot } from '../util/paths.js';

// Project ids are random UUIDs, so anything else is not worth a lookup.
const PROJECT_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function registerProjectRoutes(app: FastifyInstance, manager: SessionManager): void {
  app.get('/api/projects', async (): Promise<ProjectListResponse> => {
    return { projects: await manager.listProjects() };
  });

  // The folder must already exist inside fileRoot: a mistyped path should be an error,
  // not a new empty directory that then becomes a project.
  app.post<{ Body: CreateProjectRequest }>('/api/projects', async (req, reply): Promise<ProjectSummary | { error: string }> => {
    const input = typeof req.body?.cwd === 'string' ? req.body.cwd.trim() : '';
    if (!input) {
      reply.code(400);
      return { error: 'cwd is required' };
    }
    const cwd = path.resolve(config.defaultCwd, input);
    if (!isWithinRoot(config.fileRoot, cwd)) {
      reply.code(403);
      return { error: 'Path outside allowed root' };
    }
    const stat = await fs.stat(cwd).catch(() => null);
    if (!stat) {
      reply.code(400);
      return { error: `Folder does not exist: ${cwd}` };
    }
    if (!stat.isDirectory()) {
      reply.code(400);
      return { error: `Not a folder: ${cwd}` };
    }
    // A symlink under fileRoot may lead out of it.
    if (!(await realConfineToRoot(config.fileRoot, cwd))) {
      reply.code(403);
      return { error: 'Path outside allowed root' };
    }
    const name = (typeof req.body.name === 'string' ? sanitizeTitle(req.body.name) : '') || path.basename(cwd) || 'root';
    return manager.createProject({ cwd, name });
  });

  app.patch<{ Params: { id: string }; Body: RenameProjectRequest }>('/api/projects/:id', async (req, reply) => {
    const name = typeof req.body?.name === 'string' ? sanitizeTitle(req.body.name) : '';
    if (!name) {
      reply.code(400);
      return { error: 'name is required' };
    }
    if (!PROJECT_ID.test(req.params.id) || !manager.renameProject(req.params.id, name)) {
      reply.code(404);
      return { error: `Unknown project: ${req.params.id}` };
    }
    return { ok: true };
  });

  // Chats and files stay: the chats go back to Scratch.
  app.delete<{ Params: { id: string } }>('/api/projects/:id', async (req, reply) => {
    if (!PROJECT_ID.test(req.params.id) || !manager.deleteProject(req.params.id)) {
      reply.code(404);
      return { error: `Unknown project: ${req.params.id}` };
    }
    return { ok: true };
  });
}
