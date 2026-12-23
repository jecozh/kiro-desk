import type { ChatSummary } from '@kiro-desk/shared';

/** Split view state for this browser. `open` remembers the layout; `chatId` the second pane. */
export interface SplitViewState {
  open: boolean;
  chatId: string | null;
}

export const SPLIT_VIEW_KEY = 'kiro-desk.splitView';
export const SPLIT_MIN_WIDTH = 1024;
export const SPLIT_MEDIA_QUERY = `(min-width: ${SPLIT_MIN_WIDTH}px)`;

export type SplitPaneId = 'primary' | 'secondary';

const DEFAULT_SPLIT_VIEW: SplitViewState = { open: false, chatId: null };

export function loadSplitView(): SplitViewState {
  try {
    if (typeof localStorage === 'undefined') return DEFAULT_SPLIT_VIEW;
    const raw = localStorage.getItem(SPLIT_VIEW_KEY);
    if (!raw) return DEFAULT_SPLIT_VIEW;
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object') return DEFAULT_SPLIT_VIEW;
    const stored = parsed as Partial<Record<keyof SplitViewState, unknown>>;
    const chatId = typeof stored.chatId === 'string' && stored.chatId ? stored.chatId : null;
    return { open: stored.open === true && chatId !== null, chatId };
  } catch {
    return DEFAULT_SPLIT_VIEW;
  }
}

export function saveSplitView(state: SplitViewState): void {
  try {
    if (typeof localStorage === 'undefined') return;
    localStorage.setItem(
      SPLIT_VIEW_KEY,
      JSON.stringify({ open: state.open, chatId: state.chatId ?? null }),
    );
  } catch {
    // storage is blocked; the layout lasts until the page reloads
  }
}

/** Split view only exists on desktop (>= 1024px). */
export function isSplitAvailable(): boolean {
  if (typeof window === 'undefined') return false;
  if (typeof window.matchMedia === 'function') {
    return window.matchMedia(SPLIT_MEDIA_QUERY).matches;
  }
  return window.innerWidth >= SPLIT_MIN_WIDTH;
}

/** Non-ephemeral chats that can sit beside `primaryChatId`. */
export function splitCandidates(chats: ChatSummary[], primaryChatId: string | null): ChatSummary[] {
  return chats.filter((c) => !c.ephemeral && c.chatId !== primaryChatId);
}

/** The chat to show beside `activeId` when the shortcut/header toggle opens a split. */
export function pickSplitChat(chats: ChatSummary[], activeId: string | null): string | null {
  const candidates = splitCandidates(chats, activeId);
  const other = candidates.find((c) => !c.archived) ?? candidates[0];
  return other ? other.chatId : null;
}

/** The secondary chat that should actually render, or null when the split state is stale. */
export function resolveSplitSecondary(
  chats: ChatSummary[],
  primaryChatId: string | null,
  state: SplitViewState,
): string | null {
  if (!state.open || !state.chatId) return null;
  if (state.chatId === primaryChatId) return null;
  const chat = chats.find((c) => c.chatId === state.chatId);
  if (!chat || chat.ephemeral) return null;
  return state.chatId;
}
