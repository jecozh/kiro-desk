import type { ResolvedTheme } from '../state/preferences.js';

/** The shiki themes the worker preloads, one per resolved app theme. */
export const SHIKI_THEMES = ['github-dark', 'github-light'] as const;
export type ShikiTheme = (typeof SHIKI_THEMES)[number];

/** The only place that decides which shiki theme goes with which app theme. */
export function shikiThemeFor(resolved: ResolvedTheme): ShikiTheme {
  return resolved === 'light' ? 'github-light' : 'github-dark';
}

export interface HighlightRequest {
  id: number;
  code: string;
  lang: string;
  theme: ShikiTheme;
}

export function buildHighlightRequest(
  id: number,
  code: string,
  lang: string,
  resolved: ResolvedTheme,
): HighlightRequest {
  return { id, code, lang, theme: shikiThemeFor(resolved) };
}

/** A theme name from a message; anything unknown renders dark, as the page does by default. */
export function parseShikiTheme(raw: unknown): ShikiTheme {
  return SHIKI_THEMES.find((t) => t === raw) ?? 'github-dark';
}
