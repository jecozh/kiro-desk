import fs from 'node:fs/promises';
import path from 'node:path';
import { execFile } from 'node:child_process';
import type { FastifyInstance, FastifyReply } from 'fastify';
import type {
  GitCommitRequest,
  GitDiffResponse,
  GitFileStatus,
  GitPathsRequest,
  GitStatusResponse,
} from '@kiro-desk/shared';
import { config } from '../config.js';
import { replyWith, resolveChatPath, type ChatCwdSource } from '../util/confinedFile.js';
import { confineToRoot, realConfineAncestor } from '../util/paths.js';

const MAX_BUFFER = 4 * 1024 * 1024;
const MAX_DIFF_BYTES = 512 * 1024;

interface GitResult {
  ok: boolean;
  stdout: string;
  stderr: string;
  /** git could not be run at all. */
  missing?: boolean;
}

// Never a shell. Literal pathspecs so a name like `*.ts` or `:(top)x` is just a file name.
function git(cwd: string, args: string[]): Promise<GitResult> {
  return new Promise((resolve) => {
    execFile(
      'git',
      ['--literal-pathspecs', ...args],
      { cwd, maxBuffer: MAX_BUFFER, env: { ...process.env, GIT_TERMINAL_PROMPT: '0', LC_ALL: 'C' } },
      (err, stdout, stderr) => {
        const code = (err as NodeJS.ErrnoException | null)?.code;
        resolve({
          ok: !err,
          stdout: String(stdout ?? ''),
          stderr: String(stderr ?? '') || (err ? err.message : ''),
          ...(code === 'ENOENT' ? { missing: true } : {}),
        });
      },
    );
  });
}

type Confined<T> = ({ ok: true } & T) | { ok: false; status: 400 | 403 | 404; error: string };

/** The chat's cwd, once it is known to sit inside fileRoot. */
async function chatCwd(manager: ChatCwdSource, chatId: string): Promise<Confined<{ cwd: string }>> {
  const r = await resolveChatPath(manager, chatId, '', 'directory');
  return r.ok ? { ok: true, cwd: r.cwd } : r;
}

/** Each path made relative to cwd; any that escapes cwd or fileRoot (lexically or past
 *  symlinks) fails the request. The path need not exist: a deleted file can be restored. */
async function confinePaths(cwd: string, input: unknown): Promise<Confined<{ paths: string[] }>> {
  if (!Array.isArray(input) || input.length === 0 || input.length > 1000) {
    return { ok: false, status: 400, error: 'paths must be a non-empty list' };
  }
  const paths: string[] = [];
  for (const p of input) {
    if (typeof p !== 'string' || !p || p.includes('\0')) return { ok: false, status: 400, error: 'Invalid path' };
    const abs = confineToRoot(cwd, p);
    if (!abs || abs === cwd) return { ok: false, status: 400, error: 'Invalid path' };
    if (!(await realConfineAncestor(config.fileRoot, abs))) {
      return { ok: false, status: 403, error: 'Path outside allowed root' };
    }
    paths.push(path.relative(cwd, abs));
  }
  return { ok: true, paths };
}

function fail(reply: FastifyReply, r: GitResult): { error: string } {
  reply.code(r.missing ? 500 : 400);
  return { error: r.missing ? 'git is not installed' : r.stderr.trim() || 'git failed' };
}

/** `status --porcelain=v1 -z -b`: paths are relative to the repo root, so rebase them on cwd. */
function parseStatus(raw: string, rootToCwd: (p: string) => string | null): { branch?: string; files: GitFileStatus[] } {
  const parts = raw.split('\0');
  let branch: string | undefined;
  const files: GitFileStatus[] = [];
  for (let i = 0; i < parts.length; i++) {
    const entry = parts[i]!;
    if (!entry) continue;
    if (entry.startsWith('## ')) {
      const head = entry.slice(3).replace(/^No commits yet on /, '').replace(/^Initial commit on /, '');
      branch = head.split('...')[0]!.split(' ')[0] || undefined;
      continue;
    }
    const index = entry[0]!;
    const worktree = entry[1]!;
    const file = entry.slice(3);
    if (index === 'R' || index === 'C') i++; // the rename's old name follows
    const rel = rootToCwd(file);
    if (rel === null) continue;
    const untracked = index === '?';
    files.push({ path: rel, index: untracked ? ' ' : index, worktree: untracked ? '?' : worktree, staged: !untracked && index !== ' ', untracked });
  }
  return { ...(branch ? { branch } : {}), files };
}

async function repoStatus(cwd: string): Promise<GitStatusResponse> {
  const top = await git(cwd, ['rev-parse', '--show-toplevel']);
  if (!top.ok) return { isRepo: false, files: [] };
  const [root, realCwd] = [await fs.realpath(top.stdout.trim()).catch(() => top.stdout.trim()), await fs.realpath(cwd).catch(() => cwd)];
  const st = await git(cwd, ['status', '--porcelain=v1', '-z', '-b', '-uall']);
  if (!st.ok) return { isRepo: false, files: [] };
  const parsed = parseStatus(st.stdout, (p) => {
    const rel = path.relative(realCwd, path.join(root, p));
    return rel.startsWith('..') || path.isAbsolute(rel) ? null : rel;
  });
  return { isRepo: true, ...parsed };
}

const capped = (text: string): string =>
  Buffer.byteLength(text) <= MAX_DIFF_BYTES
    ? text
    : `${Buffer.from(text).subarray(0, MAX_DIFF_BYTES).toString('utf8')}\n\\ diff truncated at ${MAX_DIFF_BYTES / 1024} KB\n`;

function syntheticAddDiff(rel: string, text: string): string {
  const lines = text.split('\n');
  if (lines.at(-1) === '') lines.pop();
  const head = `diff --git a/${rel} b/${rel}\nnew file mode 100644\n--- /dev/null\n+++ b/${rel}\n`;
  return lines.length ? `${head}@@ -0,0 +1,${lines.length} @@\n${lines.map((l) => `+${l}`).join('\n')}\n` : head;
}

export function registerGitRoutes(app: FastifyInstance, manager: ChatCwdSource): void {
  app.get<{ Params: { id: string } }>('/api/chats/:id/git/status', async (req, reply): Promise<GitStatusResponse | { error: string }> => {
    const c = await chatCwd(manager, req.params.id);
    if (!c.ok) return replyWith(reply, c);
    return repoStatus(c.cwd);
  });

  app.get<{ Params: { id: string }; Querystring: { path?: string; staged?: string } }>(
    '/api/chats/:id/git/diff',
    async (req, reply): Promise<GitDiffResponse | { error: string }> => {
      const c = await chatCwd(manager, req.params.id);
      if (!c.ok) return replyWith(reply, c);
      const confined = await confinePaths(c.cwd, [req.query.path]);
      if (!confined.ok) return replyWith(reply, confined);
      const rel = confined.paths[0]!;
      const staged = req.query.staged === '1';

      const status = await repoStatus(c.cwd);
      if (!status.isRepo) {
        reply.code(400);
        return { error: 'Not a git repository' };
      }
      if (!staged && status.files.some((f) => f.untracked && f.path === rel)) {
        const text = await fs.readFile(path.join(c.cwd, rel), 'utf8').catch(() => null);
        if (text === null) {
          reply.code(404);
          return { error: 'File not found' };
        }
        return { path: rel, staged, diff: capped(syntheticAddDiff(rel, text)) };
      }
      const r = await git(c.cwd, ['diff', '--no-color', '--no-ext-diff', ...(staged ? ['--cached'] : []), '--', rel]);
      // Past maxBuffer git is killed, but what it wrote is still a usable diff.
      if (!r.ok && !r.stdout) return fail(reply, r);
      return { path: rel, staged, diff: capped(r.stdout) };
    },
  );

  /** Shared by stage, unstage and discard: confine, then run `act` with the paths. */
  const pathsRoute = (
    action: string,
    act: (cwd: string, paths: string[], status: GitStatusResponse) => Promise<GitResult>,
  ): void => {
    app.post<{ Params: { id: string }; Body: GitPathsRequest }>(`/api/chats/:id/git/${action}`, async (req, reply) => {
      const c = await chatCwd(manager, req.params.id);
      if (!c.ok) return replyWith(reply, c);
      const confined = await confinePaths(c.cwd, req.body?.paths);
      if (!confined.ok) return replyWith(reply, confined);
      const status = await repoStatus(c.cwd);
      if (!status.isRepo) {
        reply.code(400);
        return { error: 'Not a git repository' };
      }
      const r = await act(c.cwd, confined.paths, status);
      return r.ok ? { ok: true } : fail(reply, r);
    });
  };

  const hasHead = async (cwd: string) => (await git(cwd, ['rev-parse', '--verify', '-q', 'HEAD'])).ok;

  pathsRoute('stage', (cwd, paths) => git(cwd, ['add', '-A', '--', ...paths]));

  pathsRoute('unstage', async (cwd, paths) =>
    (await hasHead(cwd))
      ? git(cwd, ['restore', '--staged', '--', ...paths])
      : git(cwd, ['rm', '-r', '-q', '--cached', '--', ...paths]),
  );

  pathsRoute('discard', async (cwd, paths, status) => {
    const isUntracked = (p: string) => status.files.some((f) => f.untracked && (f.path === p || f.path.startsWith(`${p}/`)));
    const untracked = paths.filter(isUntracked);
    const tracked = paths.filter((p) => !isUntracked(p));
    if (untracked.length) {
      const r = await git(cwd, ['clean', '-f', '-d', '-q', '--', ...untracked]);
      if (!r.ok) return r;
    }
    if (!tracked.length) return { ok: true, stdout: '', stderr: '' };
    return (await hasHead(cwd))
      ? git(cwd, ['restore', '--source=HEAD', '--staged', '--worktree', '--', ...tracked])
      : git(cwd, ['rm', '-r', '-f', '-q', '--cached', '--', ...tracked]);
  });

  app.post<{ Params: { id: string }; Body: GitCommitRequest }>('/api/chats/:id/git/commit', async (req, reply) => {
    const c = await chatCwd(manager, req.params.id);
    if (!c.ok) return replyWith(reply, c);
    const message = typeof req.body?.message === 'string' ? req.body.message.trim() : '';
    if (!message || message.includes('\0')) {
      reply.code(400);
      return { error: 'message is required' };
    }
    const r = await git(c.cwd, ['commit', '-m', message]);
    return r.ok ? { ok: true } : fail(reply, r);
  });
}
