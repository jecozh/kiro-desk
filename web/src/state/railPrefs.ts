/** Which segments of the chat header's status rail are shown, per browser. */
export type RailSegment = 'cwd' | 'branch' | 'agent' | 'model' | 'context';

export type RailPrefs = Record<RailSegment, boolean>;

export const RAIL_PREFS_KEY = 'kiro-desk.statusRail';

export const DEFAULT_RAIL_PREFS: RailPrefs = {
  cwd: true,
  branch: true,
  agent: true,
  model: true,
  context: true,
};

const SEGMENTS: RailSegment[] = ['cwd', 'branch', 'agent', 'model', 'context'];

export function loadRailPrefs(): RailPrefs {
  try {
    const raw = localStorage.getItem(RAIL_PREFS_KEY);
    if (!raw) return DEFAULT_RAIL_PREFS;
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object') return DEFAULT_RAIL_PREFS;
    const stored = parsed as Partial<Record<RailSegment, unknown>>;
    const next = { ...DEFAULT_RAIL_PREFS };
    for (const key of SEGMENTS) {
      if (typeof stored[key] === 'boolean') next[key] = stored[key] as boolean;
    }
    return next;
  } catch {
    return DEFAULT_RAIL_PREFS;
  }
}

export function saveRailPrefs(prefs: RailPrefs): void {
  try {
    localStorage.setItem(RAIL_PREFS_KEY, JSON.stringify(prefs));
  } catch {
    // storage is blocked; the choice lasts until the page reloads
  }
}
