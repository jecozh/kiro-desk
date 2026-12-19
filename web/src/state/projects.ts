import type { ProjectSummary } from '@kiro-desk/shared';

// Most recently used first, like the server's list. createdAt and the id break ties, so the
// order never depends on the order the rows arrived in.
const byRecentUse = (a: ProjectSummary, b: ProjectSummary) =>
  b.lastUsedAt.localeCompare(a.lastUsedAt) ||
  b.createdAt.localeCompare(a.createdAt) ||
  a.projectId.localeCompare(b.projectId);

export function sortProjects(projects: ProjectSummary[]): ProjectSummary[] {
  return [...projects].sort(byRecentUse);
}

/** Folds one project into the list, replacing any row with its id. */
export function upsertProject(projects: ProjectSummary[], project: ProjectSummary): ProjectSummary[] {
  return sortProjects([...projects.filter((p) => p.projectId !== project.projectId), project]);
}

export function removeProject(projects: ProjectSummary[], projectId: string): ProjectSummary[] {
  return projects.filter((p) => p.projectId !== projectId);
}
