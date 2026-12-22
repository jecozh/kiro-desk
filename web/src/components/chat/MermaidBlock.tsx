import { useEffect, useRef, useState } from 'react';
import { usePreferences, type FontPref, type ResolvedTheme } from '../../state/preferences.js';

type MermaidApi = typeof import('mermaid').default;
type MermaidConfig = Parameters<MermaidApi['initialize']>[0];

const FONT_FALLBACK = '-apple-system, BlinkMacSystemFont, "SF Pro Text", "Segoe UI", system-ui, sans-serif';

/** The body font from the theme tokens, so diagrams follow the font preference. */
function bodyFont(): string {
  if (typeof document === 'undefined') return FONT_FALLBACK;
  const value = getComputedStyle(document.documentElement).getPropertyValue('--font-body').trim();
  return value || FONT_FALLBACK;
}

/**
 * Mermaid needs concrete colours, so these literals repeat the tokens in theme.css
 * (tests/theme-consumers.test.ts compares them with it): nodes fill with --n1 and
 * outline in --frost, text is --n5, lines --n4, and the backdrop is --n0, the colour of
 * `.mermaid-block`. The 'base' theme derives the remaining shades from these.
 */
const MERMAID_COLORS: Record<ResolvedTheme, Record<string, string | boolean>> = {
  dark: {
    darkMode: true,
    background: '#171717',
    edgeLabelBackground: '#171717',
    primaryColor: '#2f2f2f',
    primaryTextColor: '#ececec',
    primaryBorderColor: '#5aa2ff',
    secondaryColor: '#3a3a3a',
    tertiaryColor: '#171717',
    lineColor: '#9b9b9b',
    textColor: '#ececec',
  },
  light: {
    darkMode: false,
    background: '#f9f9f9',
    edgeLabelBackground: '#f9f9f9',
    primaryColor: '#f4f4f4',
    primaryTextColor: '#0d0d0d',
    primaryBorderColor: '#0a68e0',
    secondaryColor: '#e3e3e3',
    tertiaryColor: '#f9f9f9',
    lineColor: '#6b6b6b',
    textColor: '#0d0d0d',
  },
};

/** The mermaid configuration for a resolved app theme. */
export function mermaidConfigFor(resolved: ResolvedTheme) {
  return {
    startOnLoad: false,
    theme: 'base' as const,
    securityLevel: 'strict' as const,
    themeVariables: { ...MERMAID_COLORS[resolved], fontFamily: bodyFont() },
  } satisfies MermaidConfig;
}

let mermaidModule: Promise<MermaidApi> | null = null;
let configuredFor: string | null = null;

/** Mermaid has one global configuration, so a theme or font change initialises it again. */
async function getMermaid(resolved: ResolvedTheme, font: FontPref): Promise<MermaidApi> {
  if (!mermaidModule) mermaidModule = import('mermaid').then((m) => m.default);
  const mermaid = await mermaidModule;
  const key = `${resolved}:${font}`;
  if (configuredFor !== key) {
    mermaid.initialize(mermaidConfigFor(resolved));
    configuredFor = key;
  }
  return mermaid;
}

let idCounter = 0;

// Renders a Mermaid diagram. mermaid.render() on invalid input throws and also
// injects an error graphic into document.body, and streamed code is incomplete
// on every frame. So we validate with parse({ suppressErrors: true }) first and
// only render valid input; anything else falls back to the raw source.
export function MermaidBlock({ code }: { code: string }) {
  const ref = useRef<HTMLDivElement>(null);
  const [rendered, setRendered] = useState(false);
  const resolved = usePreferences((s) => s.resolved);
  const font = usePreferences((s) => s.font);
  // The source the SVG on screen was drawn from. A theme change redraws the same source in
  // place, keeping the old SVG until the new one is ready so the height never collapses.
  const drawn = useRef<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    const trimmed = code.trim();
    if (drawn.current !== trimmed) {
      drawn.current = null;
      setRendered(false);
    }
    if (!trimmed) return;

    void getMermaid(resolved, font)
      .then(async (mermaid) => {
        // parse() with suppressErrors returns false instead of throwing/injecting.
        const ok = await mermaid.parse(trimmed, { suppressErrors: true });
        if (cancelled || !ok) return;
        const { svg } = await mermaid.render(`mermaid-${idCounter++}`, trimmed);
        if (cancelled || !ref.current) return;
        ref.current.innerHTML = svg;
        drawn.current = trimmed;
        setRendered(true);
      })
      .catch(() => {
        /* stay in the raw-source fallback */
      });

    return () => {
      cancelled = true;
    };
  }, [code, resolved, font]);

  return (
    <div className="mermaid-wrap">
      {/* The rendered SVG target - empty (display:none) until a valid render. */}
      <div className={`mermaid-block ${rendered ? '' : 'is-hidden'}`} ref={ref} />
      {/* Raw-source fallback shown until (and unless) a valid diagram renders. */}
      {!rendered && (
        <div className="codeblock">
          <div className="codeblock-bar">
            <span className="codeblock-lang">mermaid</span>
          </div>
          <pre className="codeblock-body codeblock-plain">
            <code>{code}</code>
          </pre>
        </div>
      )}
    </div>
  );
}
