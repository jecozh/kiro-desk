import { useMatch } from 'react-router';
import { useStore } from './store.js';
import {
  ACTIVITY_PAGE,
  ANALYTICS_PAGE,
  CHAT_ROUTE,
  CHATS_PAGE,
  DRAFT_PATH,
  EXTERNAL_PAGE,
  EXTERNAL_ROUTE,
  OFFICE_ROUTE,
  PROJECT_DRAFT_ROUTE,
  PROJECT_HOME_ROUTE,
  SHARED_OFFICE_PAGE,
} from '../util/route.js';

export interface ShellRoute {
  /** The chat the URL names, if any. */
  matchedId: string | null;
  /** The chat whose agent office the URL names, if any. */
  officeId: string | null;
  /** Whether the pane shows the shared office. */
  onSharedOfficePage: boolean;
  /** The project a /p/:id draft belongs to. */
  projectId: string | null;
  /** The project a /p/:id/overview page shows. */
  projectHomeId: string | null;
  onChatsPage: boolean;
  onActivityPage: boolean;
  onAnalyticsPage: boolean;
  /** The list of external sessions. */
  onExternalList: boolean;
  /** The session a /external/:id page shows. */
  externalId: string | null;
  /** Whether the pane shows a chat being composed. The list pages and the viewer are not. */
  isDraft: boolean;
}

/**
 * What the URL says the shell shows. Several matches, not one, because Shell is the layout route:
 * the param belongs to the child route, invisible to useParams here.
 */
export function useShellRoute(): ShellRoute {
  const activeId = useStore((s) => s.activeId);
  const chatId = useMatch(CHAT_ROUTE)?.params.chatId ?? null;
  const officeId = useMatch(OFFICE_ROUTE)?.params.chatId ?? null;
  const matchedId = chatId ?? officeId;
  const onSharedOfficePage = useMatch(SHARED_OFFICE_PAGE) !== null;
  const onChatsPage = useMatch(CHATS_PAGE) !== null;
  const onActivityPage = useMatch(ACTIVITY_PAGE) !== null;
  const onAnalyticsPage = useMatch(ANALYTICS_PAGE) !== null;
  const onExternalList = useMatch(EXTERNAL_PAGE) !== null;
  const externalId = useMatch(EXTERNAL_ROUTE)?.params.sessionId ?? null;
  const draftMatch = useMatch(DRAFT_PATH) !== null;
  const projectHomeId = useMatch(PROJECT_HOME_ROUTE)?.params.projectId ?? null;
  const rawProjectId = useMatch(PROJECT_DRAFT_ROUTE)?.params.projectId ?? null;
  const projectId = projectHomeId !== null ? null : rawProjectId;
  // Pages that list or read things other than the active chat are not a draft, and so leave
  // no draft to keep and no chat socket open for them (syncRoute(null, false)).
  const onOtherPage =
    onChatsPage ||
    onActivityPage ||
    onAnalyticsPage ||
    onExternalList ||
    externalId !== null ||
    projectHomeId !== null ||
    onSharedOfficePage;
  const isDraft = !onOtherPage && (draftMatch || projectId !== null || (!matchedId && activeId === null));
  return {
    matchedId,
    officeId,
    onSharedOfficePage,
    projectId,
    projectHomeId,
    onChatsPage,
    onActivityPage,
    onAnalyticsPage,
    onExternalList,
    externalId,
    isDraft,
  };
}
