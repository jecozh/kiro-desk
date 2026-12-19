import { useEffect } from 'react';
import { useNavigate } from 'react-router';
import { useStore } from './store.js';
import { sessionController } from './sessionController.js';
import { DRAFT_PATH } from '../util/route.js';

/**
 * The URL decides which project a draft belongs to. /new and /p/:id both route to
 * session null, so syncRoute keeps the draft (and its chat id) across a switch between
 * them; only the project changes here. A project that no longer exists falls back to
 * Scratch once the list has loaded, so a stale link never sends an unknown id.
 */
export function useDraftProjectSync(isDraft: boolean, projectId: string | null): void {
  const projects = useStore((s) => s.projects);
  const projectsLoaded = useStore((s) => s.projectsLoaded);
  const navigate = useNavigate();
  const projectKnown = projectId !== null && projects.some((p) => p.projectId === projectId);
  useEffect(() => {
    if (!isDraft) return;
    if (projectId !== null && projectsLoaded && !projectKnown) {
      sessionController.setDraftProject(null);
      navigate(DRAFT_PATH, { replace: true });
      return;
    }
    sessionController.setDraftProject(projectId);
  }, [isDraft, projectId, projectsLoaded, projectKnown, navigate]);
}
