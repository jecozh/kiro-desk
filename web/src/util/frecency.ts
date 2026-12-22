/**
 * Lightweight frecency (frequency + recency) scoring for the Command Palette. Pure scoring
 * helpers plus safe localStorage persistence so repeated commands rise to the top.
 */

export interface FrecencyEntry {
  count: number;
  /** Epoch milliseconds of the last use. */
  lastUsed: number;
}

export type FrecencyMap = Record<string, FrecencyEntry>;

export const FRECENCY_STORAGE_KEY = 'kiro-desk.command-frecency';

/** Seven days: a week-old use counts half as much as one from today. */
const HALF_LIFE_MS = 7 * 24 * 60 * 60 * 1000;

export function frecencyScore(
  entry: FrecencyEntry | undefined,
  now: number = Date.now(),
): number {
  if (!entry || !Number.isFinite(entry.count) || entry.count <= 0) return 0;
  const age = Math.max(0, now - (Number.isFinite(entry.lastUsed) ? entry.lastUsed : now));
  return entry.count * Math.pow(0.5, age / HALF_LIFE_MS);
}

function defaultStorage(): Pick<Storage, 'getItem' | 'setItem'> | null {
  try {
    if (typeof localStorage === 'undefined') return null;
    return localStorage;
  } catch {
    return null;
  }
}

function isEntry(value: unknown): value is FrecencyEntry {
  if (!value || typeof value !== 'object') return false;
  const v = value as Record<string, unknown>;
  return (
    typeof v.count === 'number' &&
    Number.isFinite(v.count) &&
    v.count > 0 &&
    typeof v.lastUsed === 'number' &&
    Number.isFinite(v.lastUsed)
  );
}

export function loadFrecency(
  storage: Pick<Storage, 'getItem'> | null = defaultStorage(),
): FrecencyMap {
  if (!storage) return {};
  try {
    const raw = storage.getItem(FRECENCY_STORAGE_KEY);
    if (!raw) return {};
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
    const out: FrecencyMap = {};
    for (const [key, value] of Object.entries(parsed as Record<string, unknown>)) {
      if (isEntry(value)) out[key] = { count: value.count, lastUsed: value.lastUsed };
    }
    return out;
  } catch {
    return {};
  }
}

export function saveFrecency(
  entries: FrecencyMap,
  storage: Pick<Storage, 'setItem'> | null = defaultStorage(),
): void {
  if (!storage) return;
  try {
    storage.setItem(FRECENCY_STORAGE_KEY, JSON.stringify(entries));
  } catch {
    // storage blocked or full: the ordering lasts until reload
  }
}

/** Pure update: records one use of `key` at `now` and returns a new map. */
export function recordUseIn(
  entries: FrecencyMap,
  key: string,
  now: number = Date.now(),
): FrecencyMap {
  const prev = entries[key];
  return {
    ...entries,
    [key]: {
      count: (prev?.count ?? 0) + 1,
      lastUsed: now,
    },
  };
}

/** Records a command use into storage and returns the updated map. */
export function recordFrecency(
  key: string,
  now: number = Date.now(),
  storage: Pick<Storage, 'getItem' | 'setItem'> | null = defaultStorage(),
): FrecencyMap {
  const next = recordUseIn(loadFrecency(storage), key, now);
  saveFrecency(next, storage);
  return next;
}

/** Sorts by combined ranking when `baseScore` is supplied, otherwise by frecency alone. */
export function sortByFrecency<T>(
  items: T[],
  keyOf: (item: T) => string,
  entries: FrecencyMap,
  opts: {
    now?: number;
    baseScoreOf?: (item: T) => number;
    /** Weight applied to the frecency score before adding a base score. */
    frecencyWeight?: number;
  } = {},
): T[] {
  const now = opts.now ?? Date.now();
  const weight = opts.frecencyWeight ?? 100;
  const scored = items.map((item, index) => ({
    item,
    index,
    base: opts.baseScoreOf ? opts.baseScoreOf(item) : 0,
    freq: frecencyScore(entries[keyOf(item)], now),
  }));
  scored.sort((a, b) => {
    const aScore = a.base + a.freq * weight;
    const bScore = b.base + b.freq * weight;
    if (bScore !== aScore) return bScore - aScore;
    if (b.freq !== a.freq) return b.freq - a.freq;
    return a.index - b.index;
  });
  return scored.map((s) => s.item);
}
