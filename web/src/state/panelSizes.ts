export const SIDEBAR_WIDTH_KEY = 'kiro-desk.sidebarWidth';
export const WORKSPACE_WIDTH_KEY = 'kiro-desk.workspaceWidth';
export const TERMINAL_HEIGHT_KEY = 'kiro-desk.terminalHeight';

export const DEFAULT_SIDEBAR_WIDTH = 260;
export const MIN_SIDEBAR_WIDTH = 200;
export const MAX_SIDEBAR_WIDTH = 420;

export const DEFAULT_WORKSPACE_WIDTH = 300;
export const MIN_WORKSPACE_WIDTH = 240;
export const MAX_WORKSPACE_WIDTH = 640;

export const DEFAULT_TERMINAL_HEIGHT = 240;
export const MIN_TERMINAL_HEIGHT = 120;
export const MAX_TERMINAL_HEIGHT = 520;

export const MIN_CHAT_WIDTH = 320;

export function clampSidebarWidth(
  width: number,
  viewportWidth?: number,
  rightOpenWidth = 0,
): number {
  let upper = MAX_SIDEBAR_WIDTH;
  if (typeof viewportWidth === 'number' && Number.isFinite(viewportWidth) && viewportWidth > 0) {
    const safeRight = Number.isFinite(rightOpenWidth) && rightOpenWidth > 0 ? rightOpenWidth : 0;
    const maxForViewport = viewportWidth - safeRight - MIN_CHAT_WIDTH;
    upper = Math.max(MIN_SIDEBAR_WIDTH, Math.min(upper, maxForViewport));
  }
  const base = Number.isFinite(width) ? width : DEFAULT_SIDEBAR_WIDTH;
  return Math.round(Math.min(upper, Math.max(MIN_SIDEBAR_WIDTH, base)));
}

export function clampWorkspaceWidth(
  width: number,
  viewportWidth?: number,
  leftOpenWidth = 0,
): number {
  let upper = MAX_WORKSPACE_WIDTH;
  if (typeof viewportWidth === 'number' && Number.isFinite(viewportWidth) && viewportWidth > 0) {
    const safeLeft = Number.isFinite(leftOpenWidth) && leftOpenWidth > 0 ? leftOpenWidth : 0;
    const maxForViewport = viewportWidth - safeLeft - MIN_CHAT_WIDTH;
    upper = Math.max(MIN_WORKSPACE_WIDTH, Math.min(upper, maxForViewport));
  }
  const base = Number.isFinite(width) ? width : DEFAULT_WORKSPACE_WIDTH;
  return Math.round(Math.min(upper, Math.max(MIN_WORKSPACE_WIDTH, base)));
}

export function clampTerminalHeight(height: number, viewportHeight?: number): number {
  let upper = MAX_TERMINAL_HEIGHT;
  if (
    typeof viewportHeight === 'number' &&
    Number.isFinite(viewportHeight) &&
    viewportHeight > 0
  ) {
    upper = Math.max(MIN_TERMINAL_HEIGHT, Math.min(upper, viewportHeight - 160));
  }
  const base = Number.isFinite(height) ? height : DEFAULT_TERMINAL_HEIGHT;
  return Math.round(Math.min(upper, Math.max(MIN_TERMINAL_HEIGHT, base)));
}

function readStoredWidth(
  key: string,
  fallback: number,
  clamp: (w: number) => number,
): number {
  try {
    if (typeof localStorage === 'undefined') return fallback;
    const raw = localStorage.getItem(key);
    if (raw === null || raw.trim() === '') return fallback;
    const parsed = Number(raw);
    if (!Number.isFinite(parsed)) return fallback;
    return clamp(Math.round(parsed));
  } catch {
    return fallback;
  }
}

function writeStoredWidth(key: string, width: number, clamp: (w: number) => number): void {
  try {
    if (typeof localStorage === 'undefined') return;
    localStorage.setItem(key, String(clamp(width)));
  } catch {
    // Ignore storage quota or privacy-mode failures.
  }
}

export function loadSidebarWidth(): number {
  return readStoredWidth(SIDEBAR_WIDTH_KEY, DEFAULT_SIDEBAR_WIDTH, clampSidebarWidth);
}

export function loadWorkspaceWidth(): number {
  return readStoredWidth(WORKSPACE_WIDTH_KEY, DEFAULT_WORKSPACE_WIDTH, clampWorkspaceWidth);
}

export function saveSidebarWidth(width: number): void {
  writeStoredWidth(SIDEBAR_WIDTH_KEY, width, clampSidebarWidth);
}

export function saveWorkspaceWidth(width: number): void {
  writeStoredWidth(WORKSPACE_WIDTH_KEY, width, clampWorkspaceWidth);
}

export function loadTerminalHeight(): number {
  return readStoredWidth(TERMINAL_HEIGHT_KEY, DEFAULT_TERMINAL_HEIGHT, clampTerminalHeight);
}

export function saveTerminalHeight(height: number): void {
  writeStoredWidth(TERMINAL_HEIGHT_KEY, height, clampTerminalHeight);
}
