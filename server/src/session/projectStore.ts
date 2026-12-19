import crypto from 'node:crypto';
import type { ProjectSummary } from '@kiro-desk/shared';
import { sanitizeTitle } from '@kiro-desk/shared';
import { db } from './db.js';

interface RawRow {
  project_id: string;
  name: string;
  cwd: string;
  created_at: string;
  last_used_at: string;
}

const COLUMNS = 'project_id, name, cwd, created_at, last_used_at';

const rowOf = (r: RawRow): ProjectSummary => ({
  projectId: r.project_id,
  name: r.name,
  cwd: r.cwd,
  createdAt: r.created_at,
  lastUsedAt: r.last_used_at,
});

/**
 * A project is a folder the user keeps chats in. One row per cwd: adding a folder that is
 * already a project returns that project. The caller resolves the cwd before it gets here.
 */
export class ProjectStore {
  /** Most recently used first. */
  all(): ProjectSummary[] {
    return (
      db().prepare(`SELECT ${COLUMNS} FROM projects ORDER BY last_used_at DESC, created_at DESC`).all() as unknown as RawRow[]
    ).map(rowOf);
  }

  get(projectId: string): ProjectSummary | undefined {
    const r = db().prepare(`SELECT ${COLUMNS} FROM projects WHERE project_id = ?`).get(projectId) as unknown as RawRow | undefined;
    return r ? rowOf(r) : undefined;
  }

  getByCwd(cwd: string): ProjectSummary | undefined {
    const r = db().prepare(`SELECT ${COLUMNS} FROM projects WHERE cwd = ?`).get(cwd) as unknown as RawRow | undefined;
    return r ? rowOf(r) : undefined;
  }

  /** Returns the existing project for this cwd, or inserts one. `lastUsedAt` dates a new
   *  row only; an existing project keeps its own timestamps. */
  create(input: { cwd: string; name: string; lastUsedAt?: string }): ProjectSummary {
    const existing = this.getByCwd(input.cwd);
    if (existing) return existing;
    const now = input.lastUsedAt ?? new Date().toISOString();
    const projectId = crypto.randomUUID();
    db()
      .prepare(`INSERT INTO projects (${COLUMNS}) VALUES (?, ?, ?, ?, ?) ON CONFLICT(cwd) DO NOTHING`)
      .run(projectId, input.name, input.cwd, now, now);
    // A concurrent insert for the same cwd wins the conflict; read back whichever stuck.
    return this.getByCwd(input.cwd) as ProjectSummary;
  }

  /** Returns false when there is no such project or the name is empty once sanitised. */
  rename(projectId: string, name: string): boolean {
    const clean = sanitizeTitle(name);
    if (!clean) return false;
    const r = db().prepare('UPDATE projects SET name = ? WHERE project_id = ?').run(clean, projectId);
    return Number(r.changes) > 0;
  }

  /** Returns false when there is no such project. */
  remove(projectId: string): boolean {
    const r = db().prepare('DELETE FROM projects WHERE project_id = ?').run(projectId);
    return Number(r.changes) > 0;
  }

  touch(projectId: string): void {
    db().prepare('UPDATE projects SET last_used_at = ? WHERE project_id = ?').run(new Date().toISOString(), projectId);
  }
}
