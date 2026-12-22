// Theme, chat-width and font preferences: the pure helpers, the store that follows the system
// theme, and the inline script in web/index.html that must resolve them the same way.

import { describe, it, before, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { JSDOM } from 'jsdom';
import { installDomGlobals } from './helpers.js';
import {
  FONT_KEY,
  THEME_COLORS,
  THEME_KEY,
  WIDTH_KEY,
  applyPreferences,
  initPreferences,
  parseFont,
  parseTheme,
  parseWidth,
  resolveTheme,
  usePreferences,
  type FontPref,
  type ThemePref,
  type WidthPref,
} from '../web/src/state/preferences.js';

type Any = any;

const THEMES: ThemePref[] = ['light', 'dark', 'system'];
const WIDTHS: WidthPref[] = ['standard', 'wide'];
const FONTS: FontPref[] = ['system', 'rounded', 'serif', 'mono'];

/** A matchMedia result the test can flip, with the listeners the store registers. */
function fakeMedia(matches: boolean) {
  const listeners = new Set<(e: { matches: boolean }) => void>();
  const mql = {
    matches,
    addEventListener: (_t: string, fn: (e: { matches: boolean }) => void) => listeners.add(fn),
    removeEventListener: (_t: string, fn: (e: { matches: boolean }) => void) => listeners.delete(fn),
    listeners,
    fire(next: boolean) {
      mql.matches = next;
      for (const fn of [...listeners]) fn({ matches: next });
    },
  };
  return mql;
}

function freshDom(): JSDOM {
  return new JSDOM(
    '<!doctype html><html><head><meta name="theme-color" content="#000000"></head><body></body></html>',
    { url: 'https://kiro-desk.test/', runScripts: 'outside-only' },
  );
}

const meta = (doc: Document) => doc.querySelector('meta[name="theme-color"]')?.getAttribute('content');

describe('helpers', () => {
  it('resolveTheme follows the system only for "system"', () => {
    const cases: [ThemePref, boolean, 'light' | 'dark'][] = [
      ['light', true, 'light'],
      ['light', false, 'light'],
      ['dark', true, 'dark'],
      ['dark', false, 'dark'],
      ['system', true, 'dark'],
      ['system', false, 'light'],
    ];
    for (const [pref, sys, want] of cases) assert.equal(resolveTheme(pref, sys), want, `${pref}/${sys}`);
  });

  it('parseTheme, parseWidth and parseFont fall back on anything unknown', () => {
    for (const raw of [null, undefined, '', 'Dark', 'auto', '{}', '1', 'wide']) {
      assert.equal(parseTheme(raw), 'system', String(raw));
    }
    for (const raw of [null, undefined, '', 'Wide', 'narrow', '{}', 'dark']) {
      assert.equal(parseWidth(raw), 'standard', String(raw));
    }
    for (const raw of [null, undefined, '', 'System', 'sans', '{}', 'monospace', 'serif foo']) {
      assert.equal(parseFont(raw), 'system', String(raw));
    }
    for (const t of THEMES) assert.equal(parseTheme(t), t);
    for (const w of WIDTHS) assert.equal(parseWidth(w), w);
    for (const f of FONTS) assert.equal(parseFont(f), f);
  });

  it('applyPreferences sets data-theme, data-width, data-font and the theme-color meta', () => {
    const { window: win } = freshDom();
    for (const theme of THEMES) {
      for (const width of WIDTHS) {
        for (const font of FONTS) {
          for (const dark of [true, false]) {
            const root = win.document.documentElement;
            const resolved = applyPreferences(root, win.document, { theme, width, font }, dark);
            const want = resolveTheme(theme, dark);
            assert.equal(resolved, want);
            assert.equal(root.getAttribute('data-theme'), want);
            assert.equal(root.getAttribute('data-width'), width);
            assert.equal(root.getAttribute('data-font'), font);
            assert.equal(meta(win.document), THEME_COLORS[want]);
          }
        }
      }
    }
  });

  it('applyPreferences copes with a page that has no theme-color meta', () => {
    const { window: win } = new JSDOM('<!doctype html><html><head></head><body></body></html>');
    assert.doesNotThrow(() =>
      applyPreferences(
        win.document.documentElement,
        win.document,
        { theme: 'dark', width: 'wide', font: 'serif' },
        true,
      ),
    );
    assert.equal(win.document.documentElement.getAttribute('data-width'), 'wide');
    assert.equal(win.document.documentElement.getAttribute('data-font'), 'serif');
  });
});

describe('store', () => {
  let w: Any;
  let media: ReturnType<typeof fakeMedia>;
  let off: (() => void) | undefined;
  const html = () => w.document.documentElement as HTMLElement;

  before(async () => {
    ({ window: w } = await installDomGlobals(['localStorage']));
    const tag = w.document.createElement('meta');
    tag.setAttribute('name', 'theme-color');
    w.document.head.appendChild(tag);
  });

  beforeEach(() => {
    w.localStorage.clear();
    media = fakeMedia(false);
    w.matchMedia = () => media;
  });

  afterEach(() => {
    off?.();
    off = undefined;
  });

  it('starts from storage and applies it', () => {
    w.localStorage.setItem(THEME_KEY, 'dark');
    w.localStorage.setItem(WIDTH_KEY, 'wide');
    w.localStorage.setItem(FONT_KEY, 'serif');
    off = initPreferences();
    const s = usePreferences.getState();
    assert.deepEqual([s.theme, s.width, s.font, s.resolved, s.themeVersion], ['dark', 'wide', 'serif', 'dark', 0]);
    assert.equal(html().getAttribute('data-theme'), 'dark');
    assert.equal(html().getAttribute('data-width'), 'wide');
    assert.equal(html().getAttribute('data-font'), 'serif');
  });

  it('defaults to the system theme, standard width and system font on empty or garbage storage', () => {
    w.localStorage.setItem(THEME_KEY, 'neon');
    w.localStorage.setItem(WIDTH_KEY, '9000');
    w.localStorage.setItem(FONT_KEY, 'comic-sans');
    off = initPreferences();
    const s = usePreferences.getState();
    assert.deepEqual([s.theme, s.width, s.font, s.resolved], ['system', 'standard', 'system', 'light']);
    assert.equal(html().getAttribute('data-font'), 'system');
  });

  it('persists a change and applies it', () => {
    off = initPreferences();
    usePreferences.getState().setTheme('dark');
    usePreferences.getState().setWidth('wide');
    for (const font of FONTS) {
      usePreferences.getState().setFont(font);
      assert.equal(w.localStorage.getItem(FONT_KEY), font);
      assert.equal(html().getAttribute('data-font'), font);
      assert.equal(usePreferences.getState().font, font);
    }
    assert.equal(w.localStorage.getItem(THEME_KEY), 'dark');
    assert.equal(w.localStorage.getItem(WIDTH_KEY), 'wide');
    assert.equal(html().getAttribute('data-theme'), 'dark');
    assert.equal(html().getAttribute('data-width'), 'wide');
    assert.equal(meta(w.document), THEME_COLORS.dark);
  });

  it('survives blocked storage', () => {
    const proto = w.Storage.prototype;
    const { getItem, setItem } = proto;
    proto.getItem = () => {
      throw new Error('blocked');
    };
    proto.setItem = () => {
      throw new Error('blocked');
    };
    try {
      assert.doesNotThrow(() => {
        off = initPreferences();
      });
      assert.equal(usePreferences.getState().theme, 'system');
      assert.doesNotThrow(() => usePreferences.getState().setTheme('dark'));
      assert.equal(usePreferences.getState().theme, 'dark');
      assert.equal(html().getAttribute('data-theme'), 'dark');
    } finally {
      proto.getItem = getItem;
      proto.setItem = setItem;
    }
  });

  it('follows a system theme change while the preference is "system"', () => {
    off = initPreferences();
    assert.equal(usePreferences.getState().resolved, 'light');
    media.fire(true);
    const s = usePreferences.getState();
    assert.deepEqual([s.resolved, s.themeVersion], ['dark', 1]);
    assert.equal(html().getAttribute('data-theme'), 'dark');
    media.fire(false);
    assert.equal(html().getAttribute('data-theme'), 'light');
    assert.equal(usePreferences.getState().themeVersion, 2);
  });

  it('ignores a system change under an explicit theme', () => {
    w.localStorage.setItem(THEME_KEY, 'light');
    off = initPreferences();
    media.fire(true);
    assert.equal(html().getAttribute('data-theme'), 'light');
    assert.equal(usePreferences.getState().themeVersion, 0);
    // The change is remembered for when the user goes back to "system".
    usePreferences.getState().setTheme('system');
    assert.equal(usePreferences.getState().resolved, 'dark');
    assert.equal(usePreferences.getState().themeVersion, 1);
  });

  it('bumps themeVersion only when the resolved theme changes', () => {
    off = initPreferences(); // system, light
    const version = () => usePreferences.getState().themeVersion;
    usePreferences.getState().setWidth('wide');
    assert.equal(version(), 0);
    usePreferences.getState().setTheme('light'); // light -> light
    assert.equal(version(), 0);
    usePreferences.getState().setTheme('dark');
    assert.equal(version(), 1);
    usePreferences.getState().setTheme('dark');
    assert.equal(version(), 1);
    usePreferences.getState().setTheme('light');
    assert.equal(version(), 2);
  });

  it('removes its listener when cleaned up and when initialised again', () => {
    const first = initPreferences();
    assert.equal(media.listeners.size, 1);
    first();
    assert.equal(media.listeners.size, 0);
    initPreferences();
    off = initPreferences();
    assert.equal(media.listeners.size, 1);
  });

  it('works without matchMedia', () => {
    w.matchMedia = undefined;
    assert.doesNotThrow(() => {
      off = initPreferences();
    });
    assert.equal(usePreferences.getState().resolved, 'dark');
  });
});

describe('inline script in index.html', () => {
  const indexHtml = fs.readFileSync(path.resolve(import.meta.dirname, '../web/index.html'), 'utf8');
  const script = /<script>([\s\S]*?)<\/script>/.exec(indexHtml)?.[1];

  const run = (stored: Record<string, string>, dark: boolean | 'none', blocked = false) => {
    const dom = freshDom();
    const win = dom.window as Any;
    for (const [k, v] of Object.entries(stored)) win.localStorage.setItem(k, v);
    if (dark === 'none') win.matchMedia = undefined;
    else win.matchMedia = () => ({ matches: dark });
    if (blocked) {
      win.Storage.prototype.getItem = () => {
        throw new Error('blocked');
      };
    }
    win.eval(script);
    const root = win.document.documentElement as HTMLElement;
    return [
      root.getAttribute('data-theme'),
      root.getAttribute('data-width'),
      root.getAttribute('data-font'),
      meta(win.document),
    ];
  };

  const viaApply = (stored: Record<string, string>, dark: boolean) => {
    const { window: win } = freshDom();
    applyPreferences(
      win.document.documentElement,
      win.document,
      {
        theme: parseTheme(stored[THEME_KEY]),
        width: parseWidth(stored[WIDTH_KEY]),
        font: parseFont(stored[FONT_KEY]),
      },
      dark,
    );
    const root = win.document.documentElement;
    return [
      root.getAttribute('data-theme'),
      root.getAttribute('data-width'),
      root.getAttribute('data-font'),
      meta(win.document),
    ];
  };

  it('is present, inline, and ahead of the app script', () => {
    assert.ok(script, 'no inline script');
    assert.ok(indexHtml.indexOf(script) < indexHtml.indexOf('src="/src/main.tsx"'));
  });

  it('yields what applyPreferences yields for every stored combination', () => {
    const themes = [undefined, 'garbage', ...THEMES];
    const widths = [undefined, 'garbage', ...WIDTHS];
    const fonts = [undefined, 'garbage', ...FONTS];
    for (const t of themes) {
      for (const wd of widths) {
        for (const f of fonts) {
          for (const dark of [true, false]) {
            const stored: Record<string, string> = {};
            if (t !== undefined) stored[THEME_KEY] = t;
            if (wd !== undefined) stored[WIDTH_KEY] = wd;
            if (f !== undefined) stored[FONT_KEY] = f;
            assert.deepEqual(run(stored, dark), viaApply(stored, dark), JSON.stringify({ stored, dark }));
          }
        }
      }
    }
  });

  it('sets each valid font and falls back to system for an unknown one', () => {
    for (const f of FONTS) assert.equal(run({ [FONT_KEY]: f }, false)[2], f);
    assert.equal(run({ [FONT_KEY]: 'sans' }, false)[2], 'system');
  });

  it('falls back to the defaults when storage is blocked', () => {
    assert.deepEqual(run({}, false, true), viaApply({}, false));
    assert.deepEqual(run({}, true, true), viaApply({}, true));
  });

  it('stays dark without matchMedia, as the store does', () => {
    assert.deepEqual(run({}, 'none'), ['dark', 'standard', 'system', THEME_COLORS.dark]);
  });
});
