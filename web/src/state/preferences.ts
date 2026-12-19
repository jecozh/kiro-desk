import { create } from 'zustand';

// Display preferences of this browser: they live in localStorage, not on the server. The
// inline script in web/index.html repeats the read/resolve/apply steps below so the first
// paint is already themed; keep the two in step (tests/preferences.test.ts compares them).

export type ThemePref = 'light' | 'dark' | 'system';
export type ResolvedTheme = 'light' | 'dark';
export type WidthPref = 'standard' | 'wide';

export interface Preferences {
  theme: ThemePref;
  width: WidthPref;
}

export const THEME_KEY = 'kiro-desk.theme';
export const WIDTH_KEY = 'kiro-desk.chatWidth';

const DARK_QUERY = '(prefers-color-scheme: dark)';

/** The browser chrome colour per theme: the page background, as `<meta name="theme-color">`. */
export const THEME_COLORS: Record<ResolvedTheme, string> = { dark: '#212121', light: '#ffffff' };

export function parseTheme(raw: string | null | undefined): ThemePref {
  return raw === 'light' || raw === 'dark' || raw === 'system' ? raw : 'system';
}

export function parseWidth(raw: string | null | undefined): WidthPref {
  return raw === 'wide' || raw === 'standard' ? raw : 'standard';
}

export function resolveTheme(pref: ThemePref, systemPrefersDark: boolean): ResolvedTheme {
  if (pref === 'system') return systemPrefersDark ? 'dark' : 'light';
  return pref;
}

/** Sets `data-theme` (resolved), `data-width` and the theme-color meta; returns the resolved theme. */
export function applyPreferences(
  root: HTMLElement,
  doc: Document,
  prefs: Preferences,
  systemPrefersDark: boolean,
): ResolvedTheme {
  const resolved = resolveTheme(prefs.theme, systemPrefersDark);
  root.setAttribute('data-theme', resolved);
  root.setAttribute('data-width', prefs.width);
  doc.querySelector('meta[name="theme-color"]')?.setAttribute('content', THEME_COLORS[resolved]);
  return resolved;
}

function readStored(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

function writeStored(key: string, value: string): void {
  try {
    localStorage.setItem(key, value);
  } catch {
    // storage is blocked; the choice lasts until the page reloads
  }
}

/** Without matchMedia the page stays on its default, dark, as the stylesheet does. */
function darkMedia(): MediaQueryList | null {
  return typeof window !== 'undefined' && typeof window.matchMedia === 'function'
    ? window.matchMedia(DARK_QUERY)
    : null;
}

interface PreferencesState extends Preferences {
  resolved: ResolvedTheme;
  /** Increments each time the resolved theme changes, so themed content can re-render. */
  themeVersion: number;
  setTheme: (theme: ThemePref) => void;
  setWidth: (width: WidthPref) => void;
}

let systemDark = true;

function apply(prefs: Preferences): ResolvedTheme {
  return applyPreferences(document.documentElement, document, prefs, systemDark);
}

function update(next: Partial<Preferences>): void {
  const cur = usePreferences.getState();
  const prefs = { theme: next.theme ?? cur.theme, width: next.width ?? cur.width };
  const resolved = apply(prefs);
  usePreferences.setState({
    ...prefs,
    resolved,
    themeVersion: resolved === cur.resolved ? cur.themeVersion : cur.themeVersion + 1,
  });
}

export const usePreferences = create<PreferencesState>(() => ({
  theme: 'system',
  width: 'standard',
  resolved: 'dark',
  themeVersion: 0,
  setTheme: (theme) => {
    writeStored(THEME_KEY, theme);
    update({ theme });
  },
  setWidth: (width) => {
    writeStored(WIDTH_KEY, width);
    update({ width });
  },
}));

let stop: (() => void) | null = null;

/**
 * Reads the stored preferences, applies them to the document and follows the system theme.
 * Call once before the first render; calling again replaces the earlier subscription.
 * Returns a function that removes the subscription.
 */
export function initPreferences(): () => void {
  stop?.();
  const media = darkMedia();
  systemDark = media ? media.matches : true;
  const prefs = {
    theme: parseTheme(readStored(THEME_KEY)),
    width: parseWidth(readStored(WIDTH_KEY)),
  };
  // The first resolution is not a change: nothing has rendered a theme yet.
  usePreferences.setState({ ...prefs, resolved: apply(prefs), themeVersion: 0 });

  const onChange = (e: { matches: boolean }) => {
    systemDark = e.matches;
    if (usePreferences.getState().theme === 'system') update({});
  };
  media?.addEventListener('change', onChange);
  const off = () => {
    media?.removeEventListener('change', onChange);
    if (stop === off) stop = null;
  };
  stop = off;
  return off;
}
