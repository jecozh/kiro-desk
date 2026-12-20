import fs from 'node:fs/promises';
import path from 'node:path';
import type { FastifyInstance } from 'fastify';
import type {
  CreateProjectRequest,
  ProjectDocInfo,
  ProjectDocsResponse,
  SaveProjectDocRequest,
  ProjectListResponse,
  ProjectSummary,
  RenameProjectRequest,
} from '@kiro-desk/shared';
import { sanitizeTitle } from '@kiro-desk/shared';
import { config } from '../config.js';
import type { SessionManager } from '../session/SessionManager.js';
import { isWithinRoot, realConfineAncestor, realConfineToRoot } from '../util/paths.js';

// Project ids are random UUIDs, so anything else is not worth a lookup.
const PROJECT_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const STEERING_DIR = '.kiro/steering';
const DOC_NAME = /^(AGENTS\.md|\.kiro\/steering\/[A-Za-z0-9._-]+\.md)$/;
const MAX_DOC_BYTES = 1024 * 1024;

/** The project's folder, or null when the id is unknown or its folder left fileRoot. */
async function projectCwd(manager: SessionManager, id: string): Promise<string | null> {
  const project = PROJECT_ID.test(id) ? manager.getProject(id) : undefined;
  if (!project || !isWithinRoot(config.fileRoot, project.cwd)) return null;
  return (await realConfineToRoot(config.fileRoot, project.cwd)) ? project.cwd : null;
}

/** A doc's absolute path, or null when it escapes the project folder or fileRoot. */
async function docPath(cwd: string, name: string): Promise<string | null> {
  const abs = path.resolve(cwd, name);
  if (!isWithinRoot(cwd, abs) || !(await realConfineAncestor(config.fileRoot, abs))) return null;
  return abs;
}

async function readDoc(cwd: string, name: string): Promise<ProjectDocInfo> {
  const abs = await docPath(cwd, name);
  const stat = abs ? await fs.stat(abs).catch(() => null) : null;
  if (!abs || !stat?.isFile() || !(await realConfineToRoot(config.fileRoot, abs))) return { name, exists: false };
  const content = stat.size <= MAX_DOC_BYTES ? await fs.readFile(abs, 'utf8').catch(() => undefined) : undefined;
  return { name, exists: true, size: stat.size, ...(content === undefined ? {} : { content }) };
}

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

  // Steering docs: AGENTS.md and .kiro/steering/*.md in the project folder, nothing else.
  app.get<{ Params: { id: string } }>('/api/projects/:id/docs', async (req, reply): Promise<ProjectDocsResponse | { error: string }> => {
    const cwd = await projectCwd(manager, req.params.id);
    if (!cwd) {
      reply.code(404);
      return { error: `Unknown project: ${req.params.id}` };
    }
    const names = ['AGENTS.md'];
    const entries = await fs.readdir(path.join(cwd, STEERING_DIR)).catch(() => [] as string[]);
    for (const e of entries.sort()) if (DOC_NAME.test(`${STEERING_DIR}/${e}`)) names.push(`${STEERING_DIR}/${e}`);
    return { docs: await Promise.all(names.map((n) => readDoc(cwd, n))) };
  });

  app.put<{ Params: { id: string }; Body: SaveProjectDocRequest }>('/api/projects/:id/docs', async (req, reply) => {
    const cwd = await projectCwd(manager, req.params.id);
    if (!cwd) {
      reply.code(404);
      return { error: `Unknown project: ${req.params.id}` };
    }
    const name = req.body?.path ?? req.body?.name;
    const content = req.body?.content;
    if (typeof name !== 'string' || !DOC_NAME.test(name) || name.includes('..')) {
      reply.code(400);
      return { error: 'path must be AGENTS.md or .kiro/steering/<name>.md' };
    }
    if (typeof content !== 'string' || Buffer.byteLength(content) > MAX_DOC_BYTES) {
      reply.code(400);
      return { error: 'content must be a string under 1 MB' };
    }
    const abs = await docPath(cwd, name);
    if (!abs) {
      reply.code(403);
      return { error: 'Path outside allowed root' };
    }
    await fs.mkdir(path.dirname(abs), { recursive: true });
    // The directory now exists: resolve past symlinks again before writing.
    if (!(await realConfineAncestor(config.fileRoot, abs))) {
      reply.code(403);
      return { error: 'Path outside allowed root' };
    }
    await fs.writeFile(abs, content, 'utf8');
    return readDoc(cwd, name);
  });
}
