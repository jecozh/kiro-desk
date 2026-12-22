export const SIDEBAR_WIDTH_KEY = 'kiro-desk.sidebarWidth';
export const WORKSPACE_WIDTH_KEY = 'kiro-desk.workspaceWidth';
export const PREVIEW_WIDTH_KEY = 'kiro-desk.previewWidth';
export const TERMINAL_HEIGHT_KEY = 'kiro-desk.terminalHeight';
export const SPLIT_RATIO_KEY = 'kiro-desk.splitRatio';
export const OFFICE_WIDTH_KEY = 'kiro-desk.officeWidth';

export const DEFAULT_SIDEBAR_WIDTH = 260;
export const MIN_SIDEBAR_WIDTH = 200;
export const MAX_SIDEBAR_WIDTH = 420;
/** Width the desktop sidebar keeps as an icon rail while collapsed. */
export const SIDEBAR_RAIL_WIDTH = 48;
/** At or below this viewport the sidebar is an overlay drawer and takes no layout width. */
export const MOBILE_MAX_WIDTH = 768;

/** Width a collapsed sidebar still takes from the layout: the rail on desktop, nothing in the mobile drawer. */
export function collapsedSidebarWidth(viewportWidth: number): number {
  return Number.isFinite(viewportWidth) && viewportWidth > MOBILE_MAX_WIDTH
    ? SIDEBAR_RAIL_WIDTH
    : 0;
}

export const DEFAULT_WORKSPACE_WIDTH = 300;
export const MIN_WORKSPACE_WIDTH = 240;
export const MAX_WORKSPACE_WIDTH = 640;

export const DEFAULT_PREVIEW_WIDTH = 380;
export const MIN_PREVIEW_WIDTH = 260;
export const MAX_PREVIEW_WIDTH = 720;

export const DEFAULT_TERMINAL_HEIGHT = 240;
export const MIN_TERMINAL_HEIGHT = 120;
export const MAX_TERMINAL_HEIGHT = 520;

export const MIN_CHAT_WIDTH = 320;

export const DEFAULT_SPLIT_RATIO = 0.5;
export const MIN_SPLIT_RATIO = 0.3;
export const MAX_SPLIT_RATIO = 0.7;

/** The office stage is 16:9; these widths snap to crisp world scales (320 px per 1x). */
export const DEFAULT_OFFICE_WIDTH = 960;
export const MIN_OFFICE_WIDTH = 640;
export const MAX_OFFICE_WIDTH = 1280;

export function clampOfficeWidth(
  width: number,
  viewportWidth?: number,
  sidebarWidth = 0,
): number {
  let upper = MAX_OFFICE_WIDTH;
  if (typeof viewportWidth === 'number' && Number.isFinite(viewportWidth) && viewportWidth > 0) {
    const safeSidebar = Number.isFinite(sidebarWidth) && sidebarWidth > 0 ? sidebarWidth : 0;
    const maxForViewport = viewportWidth - safeSidebar - 24;
    upper = Math.max(MIN_OFFICE_WIDTH, Math.min(upper, maxForViewport));
  }
  const base = Number.isFinite(width) ? width : DEFAULT_OFFICE_WIDTH;
  return Math.round(Math.min(upper, Math.max(MIN_OFFICE_WIDTH, base)));
}

export function clampSplitRatio(ratio: number): number {
  const base = Number.isFinite(ratio) ? ratio : DEFAULT_SPLIT_RATIO;
  return Math.min(MAX_SPLIT_RATIO, Math.max(MIN_SPLIT_RATIO, base));
}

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

export function clampPreviewWidth(
  width: number,
  viewportWidth?: number,
  occupiedWidth = 0,
): number {
  let upper = MAX_PREVIEW_WIDTH;
  if (typeof viewportWidth === 'number' && Number.isFinite(viewportWidth) && viewportWidth > 0) {
    const safeOccupied =
      Number.isFinite(occupiedWidth) && occupiedWidth > 0 ? occupiedWidth : 0;
    const maxForViewport = viewportWidth - safeOccupied - MIN_CHAT_WIDTH;
    upper = Math.max(MIN_PREVIEW_WIDTH, Math.min(upper, maxForViewport));
  }
  const base = Number.isFinite(width) ? width : DEFAULT_PREVIEW_WIDTH;
  return Math.round(Math.min(upper, Math.max(MIN_PREVIEW_WIDTH, base)));
}

export interface RightPaneWidths {
  workspace: number;
  preview: number;
  /** False when both panes cannot fit beside a minimum-width chat. */
  bothFit: boolean;
}

/**
 * Fits the workspace panel and the file preview dock into the space left by the
 * sidebar and a minimum-width chat. They share the remaining width; if even their
 * minimums do not fit, the dock wins and the workspace panel closes.
 */
export function shareRightPaneWidths(
  workspaceDesired: number,
  previewDesired: number,
  viewportWidth?: number,
  leftOpenWidth = 0,
): RightPaneWidths {
  const workspace = clampWorkspaceWidth(workspaceDesired);
  const preview = clampPreviewWidth(previewDesired);
  const hasViewport =
    typeof viewportWidth === 'number' && Number.isFinite(viewportWidth) && viewportWidth > 0;
  if (!hasViewport) return { workspace, preview, bothFit: true };

  const safeLeft = Number.isFinite(leftOpenWidth) && leftOpenWidth > 0 ? leftOpenWidth : 0;
  const available = Math.max(0, viewportWidth - safeLeft - MIN_CHAT_WIDTH);
  if (available >= workspace + preview) return { workspace, preview, bothFit: true };
  if (available < MIN_WORKSPACE_WIDTH + MIN_PREVIEW_WIDTH) {
    return {
      workspace: 0,
      preview: clampPreviewWidth(previewDesired, viewportWidth, safeLeft),
      bothFit: false,
    };
  }

  const overflow = workspace + preview - available;
  const roomW = workspace - MIN_WORKSPACE_WIDTH;
  const roomP = preview - MIN_PREVIEW_WIDTH;
  const room = roomW + roomP;
  let cutW = room > 0 ? Math.min(roomW, Math.ceil((overflow * roomW) / room)) : 0;
  let cutP = overflow - cutW;
  if (cutP > roomP) {
    cutP = roomP;
    cutW = Math.min(roomW, overflow - cutP);
  }
  let fittedWorkspace = Math.max(MIN_WORKSPACE_WIDTH, workspace - cutW);
  let fittedPreview = Math.max(MIN_PREVIEW_WIDTH, preview - cutP);
  let over = fittedWorkspace + fittedPreview - available;
  if (over > 0) {
    const fromW = Math.min(over, fittedWorkspace - MIN_WORKSPACE_WIDTH);
    fittedWorkspace -= fromW;
    over -= fromW;
    if (over > 0) {
      fittedPreview = Math.max(MIN_PREVIEW_WIDTH, fittedPreview - over);
    }
  }
  return { workspace: fittedWorkspace, preview: fittedPreview, bothFit: true };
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

export function loadPreviewWidth(): number {
  return readStoredWidth(PREVIEW_WIDTH_KEY, DEFAULT_PREVIEW_WIDTH, clampPreviewWidth);
}

export function saveSidebarWidth(width: number): void {
  writeStoredWidth(SIDEBAR_WIDTH_KEY, width, clampSidebarWidth);
}

export function saveWorkspaceWidth(width: number): void {
  writeStoredWidth(WORKSPACE_WIDTH_KEY, width, clampWorkspaceWidth);
}

export function savePreviewWidth(width: number): void {
  writeStoredWidth(PREVIEW_WIDTH_KEY, width, clampPreviewWidth);
}

export function loadTerminalHeight(): number {
  return readStoredWidth(TERMINAL_HEIGHT_KEY, DEFAULT_TERMINAL_HEIGHT, clampTerminalHeight);
}

export function saveTerminalHeight(height: number): void {
  writeStoredWidth(TERMINAL_HEIGHT_KEY, height, clampTerminalHeight);
}

export function loadSplitRatio(): number {
  try {
    if (typeof localStorage === 'undefined') return DEFAULT_SPLIT_RATIO;
    const raw = localStorage.getItem(SPLIT_RATIO_KEY);
    if (raw === null || raw.trim() === '') return DEFAULT_SPLIT_RATIO;
    return clampSplitRatio(Number(raw));
  } catch {
    return DEFAULT_SPLIT_RATIO;
  }
}

export function saveSplitRatio(ratio: number): void {
  try {
    if (typeof localStorage === 'undefined') return;
    const clamped = clampSplitRatio(ratio);
    localStorage.setItem(SPLIT_RATIO_KEY, String(Math.round(clamped * 10000) / 10000));
  } catch {
    // Ignore storage quota or privacy-mode failures.
  }
}

export function loadOfficeWidth(): number {
  return readStoredWidth(OFFICE_WIDTH_KEY, DEFAULT_OFFICE_WIDTH, clampOfficeWidth);
}

export function saveOfficeWidth(width: number): void {
  writeStoredWidth(OFFICE_WIDTH_KEY, width, clampOfficeWidth);
}
