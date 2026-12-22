/** Owns the chat URL shape: the route pattern and the paths that match it. */
const CHATS = '/c';

export const CHAT_ROUTE = `${CHATS}/:chatId`;

export function pathForChat(id: string): string {
  return `${CHATS}/${encodeURIComponent(id)}`;
}

/** The agent office of one chat, a route of its own so it can be linked to. */
export const OFFICE_ROUTE = `${CHATS}/:chatId/office`;

export function pathForOffice(id: string): string {
  return `${CHATS}/${encodeURIComponent(id)}/office`;
}

/** The shared office showing every live session. */
export const SHARED_OFFICE_PAGE = '/office';

/**
 * A chat the user is composing but the server has not been told about yet. Its own path rather
 * than a chat id, so nothing has to reserve the name "new" among real ones.
 */
export const DRAFT_PATH = '/new';

/**
 * A draft inside a project: the first message creates a chat in that project's folder.
 * `/new` stays the draft with no project (Scratch).
 */
const PROJECTS = '/p';

export const PROJECT_DRAFT_ROUTE = `${PROJECTS}/:projectId`;

export function pathForProjectDraft(projectId: string): string {
  return `${PROJECTS}/${encodeURIComponent(projectId)}`;
}

/** Project overview page: chats, usage stats, and steering docs editor. */
export const PROJECT_HOME_ROUTE = `${PROJECTS}/:projectId/overview`;

export function pathForProjectHome(projectId: string): string {
  return `${PROJECTS}/${encodeURIComponent(projectId)}/overview`;
}

/** Every chat, with search, an age filter and bulk delete. */
export const CHATS_PAGE = '/chats';

/** Sessions that kiro's terminal and IDE made, listed and read without a chat. */
const EXTERNAL = '/external';

export const EXTERNAL_PAGE = EXTERNAL;

export const EXTERNAL_ROUTE = `${EXTERNAL}/:sessionId`;

export function pathForExternal(id: string): string {
  return `${EXTERNAL}/${encodeURIComponent(id)}`;
}

/** Live and recent session status overview. */
export const ACTIVITY_PAGE = '/activity';

/** Usage and credit analytics dashboard. */
export const ANALYTICS_PAGE = '/analytics';

/** A popped-out file preview, rendered standalone in its own window. */
export const PREVIEW_ROUTE = '/preview/:chatId';

export function pathForPreview(chatId: string, path: string, line?: number | null): string {
  const qs = new URLSearchParams({ path });
  if (line != null && Number.isFinite(line) && line > 0) qs.set('line', String(Math.floor(line)));
  return `/preview/${encodeURIComponent(chatId)}?${qs.toString()}`;
}
