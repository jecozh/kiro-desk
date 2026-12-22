import { create } from 'zustand';

// Display preferences of this browser: they live in localStorage, not on the server. The
// inline script in web/index.html repeats the read/resolve/apply steps below so the first
// paint is already themed; keep the two in step (tests/preferences.test.ts compares them).

export type ThemePref = 'light' | 'dark' | 'system';
export type ResolvedTheme = 'light' | 'dark';
export type WidthPref = 'standard' | 'wide';
export type FontPref = 'system' | 'rounded' | 'serif' | 'mono';
export type FeatureName = 'sessionOffice' | 'sharedOffice';

export interface FeaturePreferences {
  sessionOffice: boolean;
  sharedOffice: boolean;
}

export interface Preferences {
  theme: ThemePref;
  width: WidthPref;
  font: FontPref;
  features: FeaturePreferences;
}

export const THEME_KEY = 'kiro-desk.theme';
export const WIDTH_KEY = 'kiro-desk.chatWidth';
export const FONT_KEY = 'kiro-desk.font';
export const FEATURE_KEYS: Record<FeatureName, string> = {
  sessionOffice: 'kiro-desk.feature.session-office',
  sharedOffice: 'kiro-desk.feature.shared-office',
};

const DARK_QUERY = '(prefers-color-scheme: dark)';

/** The browser chrome colour per theme: the page background, as `<meta name="theme-color">`. */
export const THEME_COLORS: Record<ResolvedTheme, string> = { dark: '#212121', light: '#ffffff' };

export function parseTheme(raw: string | null | undefined): ThemePref {
  return raw === 'light' || raw === 'dark' || raw === 'system' ? raw : 'system';
}

export function parseWidth(raw: string | null | undefined): WidthPref {
  return raw === 'wide' || raw === 'standard' ? raw : 'standard';
}

export function parseFont(raw: string | null | undefined): FontPref {
  return raw === 'system' || raw === 'rounded' || raw === 'serif' || raw === 'mono' ? raw : 'system';
}

/** Feature flags default on: only a stored `'0'` turns one off. */
export function parseFeature(raw: string | null | undefined): boolean {
  return raw !== '0';
}

export function defaultFeatures(): FeaturePreferences {
  return { sessionOffice: true, sharedOffice: true };
}

export function resolveTheme(pref: ThemePref, systemPrefersDark: boolean): ResolvedTheme {
  if (pref === 'system') return systemPrefersDark ? 'dark' : 'light';
  return pref;
}

/** Sets `data-theme` (resolved), `data-width`, `data-font` and the theme-color meta; returns the resolved theme. */
export function applyPreferences(
  root: HTMLElement,
  doc: Document,
  prefs: Pick<Preferences, 'theme' | 'width' | 'font'>,
  systemPrefersDark: boolean,
): ResolvedTheme {
  const resolved = resolveTheme(prefs.theme, systemPrefersDark);
  root.setAttribute('data-theme', resolved);
  root.setAttribute('data-width', prefs.width);
  root.setAttribute('data-font', prefs.font);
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
  setFont: (font: FontPref) => void;
  setFeature: (name: FeatureName, enabled: boolean) => void;
}

let systemDark = true;

function apply(prefs: Preferences): ResolvedTheme {
  return applyPreferences(document.documentElement, document, prefs, systemDark);
}

function update(next: Partial<Preferences>): void {
  const cur = usePreferences.getState();
  const prefs: Preferences = {
    theme: next.theme ?? cur.theme,
    width: next.width ?? cur.width,
    font: next.font ?? cur.font,
    features: next.features ?? cur.features,
  };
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
  font: 'system',
  features: defaultFeatures(),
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
  setFont: (font) => {
    writeStored(FONT_KEY, font);
    update({ font });
  },
  setFeature: (name, enabled) => {
    writeStored(FEATURE_KEYS[name], enabled ? '1' : '0');
    const cur = usePreferences.getState();
    usePreferences.setState({ features: { ...cur.features, [name]: enabled } });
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
  const prefs: Preferences = {
    theme: parseTheme(readStored(THEME_KEY)),
    width: parseWidth(readStored(WIDTH_KEY)),
    font: parseFont(readStored(FONT_KEY)),
    features: {
      sessionOffice: parseFeature(readStored(FEATURE_KEYS.sessionOffice)),
      sharedOffice: parseFeature(readStored(FEATURE_KEYS.sharedOffice)),
    },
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
