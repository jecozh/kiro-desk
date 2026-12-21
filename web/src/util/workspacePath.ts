/**
 * Tool calls record the path the agent was given, which is normally absolute. The
 * session preview endpoint takes a path relative to the workspace and confines it
 * there, so a file outside the workspace cannot be previewed at all - null says so,
 * and the caller shows the name as plain text instead of a link.
 */
export function workspaceRelative(cwd: string, filePath: string): string | null {
  if (!cwd || !filePath) return null;

  // The file tree already deals in relative paths; take those as they are.
  if (!filePath.startsWith('/')) return collapse(filePath.replace(/^\.\//, ''));

  const root = trimSlashes(cwd);
  const target = collapse(trimSlashes(filePath));
  if (target === null) return null;
  if (target === root) return null; // the workspace itself is a directory, not a file
  return target.startsWith(`${root}/`) ? target.slice(root.length + 1) : null;
}

const trimSlashes = (p: string) => p.replace(/\/+$/, '');

/** Resolve `.` and `..` segments. Null when they climb past the start. */
function collapse(p: string): string | null {
  const absolute = p.startsWith('/');
  const out: string[] = [];
  for (const segment of p.split('/')) {
    if (segment === '' || segment === '.') continue;
    if (segment !== '..') {
      out.push(segment);
      continue;
    }
    if (out.length === 0) return null;
    out.pop();
  }
  const joined = out.join('/');
  return absolute ? `/${joined}` : joined;
}

/** Path helpers shared between the file tree, previews and drag-and-drop. */

/** MIME type carrying a workspace entry dragged out of the file tree. */
export const WORKSPACE_PATH_MIME = 'application/x-kiro-workspace-path';

export interface WorkspacePathDragPayload {
  /** Path relative to the chat's workspace root. */
  path: string;
  /** The entry's display name (last segment). */
  name: string;
  kind: 'file' | 'directory';
}

export function encodeWorkspacePathPayload(payload: WorkspacePathDragPayload): string {
  return JSON.stringify(payload);
}

export function parseWorkspacePathPayload(raw: string): WorkspacePathDragPayload | null {
  try {
    const value: unknown = JSON.parse(raw);
    if (!value || typeof value !== 'object') return null;
    const o = value as Record<string, unknown>;
    if (
      typeof o.path !== 'string' ||
      !o.path ||
      typeof o.name !== 'string' ||
      !o.name ||
      (o.kind !== 'file' && o.kind !== 'directory')
    ) {
      return null;
    }
    return { path: o.path, name: o.name, kind: o.kind };
  } catch {
    return null;
  }
}

/** Resolve an absolute path for the file's target inside `cwd`, or null when it cannot. */
export function workspaceAbsolute(cwd: string, path: string): string | null {
  const p = path.trim();
  if (!p) return null;
  if (p.startsWith('/') || /^[A-Za-z]:[\\/]/.test(p)) return p;
  if (!cwd) return null;
  const base = cwd.replace(/[\\/]+$/, '');
  return `${base}/${p.replace(/^\.\//, '')}`;
}

/** Parent directory of a workspace-relative path, '' for a top-level entry. */
export function parentPath(path: string): string {
  const idx = path.lastIndexOf('/');
  return idx >= 0 ? path.slice(0, idx) : '';
}
