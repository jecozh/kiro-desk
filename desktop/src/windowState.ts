import fs from 'node:fs';
import path from 'node:path';

export interface WindowBounds {
  x?: number;
  y?: number;
  width: number;
  height: number;
  maximized?: boolean;
}

export interface DisplayArea {
  x: number;
  y: number;
  width: number;
  height: number;
}

export const MIN_WINDOW_WIDTH = 900;
export const MIN_WINDOW_HEIGHT = 600;
export const DEFAULT_WINDOW_WIDTH = 1280;
export const DEFAULT_WINDOW_HEIGHT = 840;

function overlapOnDisplay(
  x: number,
  y: number,
  width: number,
  height: number,
  display: DisplayArea,
): boolean {
  const left = Math.max(x, display.x);
  const right = Math.min(x + width, display.x + display.width);
  const top = Math.max(y, display.y);
  const bottom = Math.min(y + height, display.y + display.height);
  const visibleW = right - left;
  const visibleH = bottom - top;
  const titlebarReachable = y >= display.y && y < display.y + display.height - 40;
  return visibleW >= 100 && visibleH >= 60 && titlebarReachable;
}

/**
 * Enforces minimum window dimensions and ensures saved coordinates remain visible on at
 * least one connected display; otherwise recenters on the primary display.
 */
export function clampWindowBounds(
  saved: Partial<WindowBounds> | null | undefined,
  displays: DisplayArea[],
  defaults: { width: number; height: number } = {
    width: DEFAULT_WINDOW_WIDTH,
    height: DEFAULT_WINDOW_HEIGHT,
  },
): WindowBounds {
  const rawWidth =
    typeof saved?.width === 'number' && Number.isFinite(saved.width) && saved.width > 0
      ? saved.width
      : defaults.width;
  const rawHeight =
    typeof saved?.height === 'number' && Number.isFinite(saved.height) && saved.height > 0
      ? saved.height
      : defaults.height;

  let width = Math.max(MIN_WINDOW_WIDTH, Math.round(rawWidth));
  let height = Math.max(MIN_WINDOW_HEIGHT, Math.round(rawHeight));
  const maximized = saved?.maximized === true;

  const hasSavedPos =
    typeof saved?.x === 'number' &&
    Number.isFinite(saved.x) &&
    typeof saved?.y === 'number' &&
    Number.isFinite(saved.y);

  if (displays.length === 0) {
    return hasSavedPos
      ? { x: Math.round(saved.x!), y: Math.round(saved.y!), width, height, maximized }
      : { width, height, maximized };
  }

  if (hasSavedPos) {
    const x = Math.round(saved.x!);
    const y = Math.round(saved.y!);
    const matched = displays.find((d) => overlapOnDisplay(x, y, width, height, d));
    if (matched) {
      width = Math.min(width, matched.width);
      height = Math.min(height, matched.height);
      return { x, y, width, height, maximized };
    }
  }

  const primary = displays[0]!;
  width = Math.min(width, primary.width);
  height = Math.min(height, primary.height);
  const x = Math.round(primary.x + Math.max(0, (primary.width - width) / 2));
  const y = Math.round(primary.y + Math.max(0, (primary.height - height) / 2));
  return { x, y, width, height, maximized };
}

export function loadWindowState(filePath: string): Partial<WindowBounds> | null {
  try {
    const raw = fs.readFileSync(filePath, 'utf8');
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
    return parsed as Partial<WindowBounds>;
  } catch {
    return null;
  }
}

export function saveWindowState(filePath: string, bounds: WindowBounds): void {
  try {
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    const tmp = `${filePath}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(bounds, null, 2), { mode: 0o600 });
    fs.renameSync(tmp, filePath);
  } catch {
    // best-effort persistence; never fail app shutdown
  }
}
