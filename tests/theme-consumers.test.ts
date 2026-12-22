// Code that takes its colours from a theme rather than from CSS: shiki highlighting, Mermaid
// diagrams and sandboxed widgets must follow the resolved theme, including when it changes
// while they are on screen. jsdom stands in for the browser, so what is mocked is listed at
// each test: the highlight Worker, the iframe's postMessage and load event, and the token
// stylesheet that getComputedStyle reads.

import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { JSDOM } from 'jsdom';
import { installDomGlobals } from './helpers.js';
import { buildWidgetShell } from '../web/src/components/chat/widgetShell.js';
import { SHIKI_THEMES, buildHighlightRequest, parseShikiTheme } from '../web/src/util/highlightTheme.js';
import { highlightToHtml, shikiThemeFor } from '../web/src/util/highlighter.js';
import { mermaidConfigFor } from '../web/src/components/chat/MermaidBlock.js';
import { CodeBlock } from '../web/src/components/chat/CodeBlock.js';
import { WidgetBlock } from '../web/src/components/chat/WidgetBlock.js';
import { usePreferences } from '../web/src/state/preferences.js';

type Any = any;

// Everything that holds state (the preferences store, the highlighter's worker) is imported
// statically, so the test and the components share one instance of each; only the DOM
// globals are installed late, because components need them at render, not at import.

const WEB_SRC = path.resolve(import.meta.dirname, '../web/src');
const THEME_CSS = fs.readFileSync(path.join(WEB_SRC, 'styles/theme.css'), 'utf8');

/** The `--name: value` pairs of the theme.css block whose selector names this theme. */
function tokens(theme: 'dark' | 'light'): Record<string, string> {
  const open = THEME_CSS.indexOf(`:root[data-theme='${theme}'] {`);
  assert.ok(open >= 0, `no ${theme} block in theme.css`);
  const body = THEME_CSS.slice(THEME_CSS.indexOf('{', open) + 1, THEME_CSS.indexOf('}', open));
  const out: Record<string, string> = {};
  for (const m of body.matchAll(/(--[\w-]+)\s*:\s*([^;]+);/g)) out[m[1]!] = m[2]!.trim();
  return out;
}

/** Polls to a deadline instead of sleeping a fixed time. */
async function until(act: Any, check: () => boolean, what: string): Promise<void> {
  const deadline = Date.now() + 3000;
  while (!check()) {
    if (Date.now() > deadline) assert.fail(`timed out waiting for ${what}`);
    await act(async () => {
      await new Promise((r) => setTimeout(r, 5));
    });
  }
}

/** Stands in for the highlight Worker: records requests and answers with tagged HTML. */
class FakeWorker {
  static last: FakeWorker | null = null;
  /** When true, replies wait for `flush()` so a test can look at the screen in between. */
  static hold = false;
  requests: { id: number; code: string; lang: string; theme: string }[] = [];
  held: { id: number; html: string }[] = [];
  private listeners = new Set<(e: { data: unknown }) => void>();
  constructor() {
    FakeWorker.last = this;
  }
  addEventListener(type: string, fn: (e: { data: unknown }) => void) {
    if (type === 'message') this.listeners.add(fn);
  }
  postMessage(req: { id: number; code: string; lang: string; theme: string }) {
    this.requests.push(req);
    const html = `<pre class="shiki ${req.theme}"><code>${req.code}</code></pre>`;
    if (FakeWorker.hold) this.held.push({ id: req.id, html });
    else queueMicrotask(() => this.reply({ id: req.id, html }));
  }
  flush() {
    for (const h of this.held.splice(0)) this.reply(h);
  }
  private reply(data: unknown) {
    for (const fn of this.listeners) fn({ data });
  }
}

describe('shiki theme mapping', () => {
  it('maps each resolved theme to its own shiki theme', () => {
    assert.equal(shikiThemeFor('dark'), 'github-dark');
    assert.equal(shikiThemeFor('light'), 'github-light');
  });

  it('preloads exactly the themes the mapping can return', () => {
    assert.deepEqual([...SHIKI_THEMES].sort(), [shikiThemeFor('dark'), shikiThemeFor('light')].sort());
  });

  it('puts the theme in the worker request', () => {
    assert.deepEqual(buildHighlightRequest(7, 'let a', 'ts', 'light'), {
      id: 7,
      code: 'let a',
      lang: 'ts',
      theme: 'github-light',
    });
    assert.equal(buildHighlightRequest(8, 'x', 'ts', 'dark').theme, 'github-dark');
  });

  it('falls back to dark for a theme the worker does not know', () => {
    assert.equal(parseShikiTheme('dracula'), 'github-dark');
    assert.equal(parseShikiTheme(undefined), 'github-dark');
    assert.equal(parseShikiTheme('github-light'), 'github-light');
  });

  it('ships the themes it asks for', async () => {
    const shiki = await import('shiki');
    for (const t of SHIKI_THEMES) assert.ok(t in shiki.bundledThemes, `${t} is not bundled`);
  });
});

describe('highlightToHtml', () => {
  before(() => {
    (globalThis as Any).Worker = FakeWorker;
  });

  it('sends the explicit theme and, without one, the store theme', async () => {
    usePreferences.setState({ resolved: 'dark' });
    await highlightToHtml('a', 'ts', 'light');
    const w = FakeWorker.last!;
    assert.equal(w.requests.at(-1)!.theme, 'github-light');

    await highlightToHtml('b', 'ts');
    assert.equal(w.requests.at(-1)!.theme, 'github-dark');
    usePreferences.setState({ resolved: 'light' });
    await highlightToHtml('c', 'ts');
    assert.equal(w.requests.at(-1)!.theme, 'github-light');
    usePreferences.setState({ resolved: 'dark' });
  });
});

describe('mermaidConfigFor', () => {
  it('differs between the light and the dark theme', () => {
    const light = mermaidConfigFor('light');
    const dark = mermaidConfigFor('dark');
    assert.notDeepEqual(light.themeVariables, dark.themeVariables);
    assert.equal(light.themeVariables.darkMode, false);
    assert.equal(dark.themeVariables.darkMode, true);
    assert.equal(light.securityLevel, 'strict');
    assert.equal(light.startOnLoad, false);
  });

  for (const theme of ['dark', 'light'] as const) {
    it(`uses the ${theme} tokens of theme.css`, () => {
      const t = tokens(theme);
      const v = mermaidConfigFor(theme).themeVariables;
      assert.equal(v.background, t['--n0']);
      assert.equal(v.primaryColor, t['--n1']);
      assert.equal(v.secondaryColor, t['--n2']);
      assert.equal(v.tertiaryColor, t['--n0']);
      // Edge labels sit on the diagram's own backdrop, not on mermaid's default grey or black.
      assert.equal(v.edgeLabelBackground, t['--n0']);
      assert.equal(v.primaryTextColor, t['--n5']);
      assert.equal(v.textColor, t['--n5']);
      assert.equal(v.lineColor, t['--n4']);
      assert.equal(v.primaryBorderColor, t['--frost']);
    });
  }

  it('takes its font from the --font-body token, with the system stack as fallback', () => {
    const g = globalThis as Any;
    const hadDoc = 'document' in g;
    const prevDoc = g.document;
    const prevGet = g.getComputedStyle;
    try {
      g.document = { documentElement: {} };
      g.getComputedStyle = () => ({
        getPropertyValue: (name: string) => (name === '--font-body' ? ' ui-serif, Georgia, serif ' : ''),
      });
      assert.equal(mermaidConfigFor('dark').themeVariables.fontFamily, 'ui-serif, Georgia, serif');
      g.getComputedStyle = () => ({ getPropertyValue: () => '' });
      assert.match(mermaidConfigFor('dark').themeVariables.fontFamily as string, /-apple-system/);
    } finally {
      g.getComputedStyle = prevGet;
      if (hadDoc) g.document = prevDoc;
      else delete g.document;
    }
  });
});

describe('no leftover Dracula palette', () => {
  const OLD = /dracula|#282a36|#bd93f9|#44475a|#f8f8f2/i;
  const files: string[] = [];
  const walk = (dir: string) => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const p = path.join(dir, e.name);
      if (e.isDirectory()) walk(p);
      else if (/\.(ts|tsx|css|html|svg)$/.test(e.name)) files.push(p);
    }
  };

  it('is absent from web/src', () => {
    walk(WEB_SRC);
    assert.ok(files.length > 20);
    const hits = files.filter((f) => OLD.test(fs.readFileSync(f, 'utf8')));
    assert.deepEqual(hits.map((f) => path.relative(WEB_SRC, f)), []);
  });

  it('is absent from the widget guidelines', () => {
    const guidelinesPath = path.resolve(
      import.meta.dirname,
      '../crates/kiro-desk-mcp/src/guidelines.rs',
    );
    const text = fs.readFileSync(guidelinesPath, 'utf8');
    assert.match(text, /## Colour/);
    assert.doesNotMatch(text, /\bpurple\b|\bpink\b|dracula/i);
    assert.match(text, /light and (a )?dark theme/);
  });
});

describe('widget shell theme message', () => {
  /** The shell with its runtime running, driven the way WidgetBlock drives it. */
  function mount(scheme?: 'light' | 'dark') {
    const dom = new JSDOM(buildWidgetShell(scheme), { runScripts: 'dangerously', pretendToBeVisual: true });
    const win = dom.window as Any;
    const send = (data: unknown) => {
      const ev = new win.MessageEvent('message', { data });
      Object.defineProperty(ev, 'source', { value: dom.window });
      win.dispatchEvent(ev);
    };
    return { win, send, dom };
  }

  it('sets the frame colour scheme from the message and the css from the host', () => {
    const { win, send, dom } = mount();
    send({ type: 'kiro-desk:theme', css: '--color-accent:#0a68e0', scheme: 'light' });
    assert.equal(win.document.documentElement.style.colorScheme, 'light');
    assert.match(win.document.getElementById('theme').textContent, /--color-accent:#0a68e0/);
    send({ type: 'kiro-desk:theme', css: '--color-accent:#5aa2ff', scheme: 'dark' });
    assert.equal(win.document.documentElement.style.colorScheme, 'dark');
    assert.match(win.document.getElementById('theme').textContent, /#5aa2ff/);
    dom.window.close();
  });

  it('still accepts a message without a scheme and ignores an unknown one', () => {
    const { win, send, dom } = mount();
    send({ type: 'kiro-desk:theme', css: '--color-accent:#111111' });
    send({ type: 'kiro-desk:theme', css: '--color-accent:#222222', scheme: 'sepia' });
    assert.equal(win.document.documentElement.style.colorScheme, '');
    assert.match(win.document.getElementById('theme').textContent, /#222222/);
    dom.window.close();
  });

  it('declares both schemes until told, or the host scheme when it is known', () => {
    assert.match(buildWidgetShell(), /<meta name="color-scheme" content="light dark">/);
    assert.match(buildWidgetShell('light'), /<meta name="color-scheme" content="light">/);
    assert.match(buildWidgetShell('dark'), /<meta name="color-scheme" content="dark">/);
  });
});

describe('themed components', () => {
  let createElement: Any;
  let act: Any;
  let createRoot: Any;
  let host: HTMLElement;
  let dom: Any;
  let root: Any;

  const setTheme = (resolved: 'light' | 'dark') => {
    // The real store applies data-theme before it notifies; do the same.
    document.documentElement.setAttribute('data-theme', resolved);
    act(() => usePreferences.setState({ resolved }));
  };

  before(async () => {
    ({ dom, host, react: { createElement, act } } = await installDomGlobals());
    ({ createRoot } = await import('react-dom/client'));
    (globalThis as Any).Worker = FakeWorker;
    // jsdom loads no stylesheet, so give getComputedStyle the real token tables.
    const style = document.createElement('style');
    for (const theme of ['dark', 'light'] as const) {
      const decls = Object.entries(tokens(theme)).map(([k, v]) => `${k}:${v}`).join(';');
      style.textContent += `:root[data-theme='${theme}']{${decls}}`;
    }
    document.head.appendChild(style);
  });

  after(() => {
    act(() => root?.unmount());
    dom.window.close();
  });

  it('CodeBlock highlights again for the new theme and keeps the old HTML meanwhile', async () => {
    FakeWorker.hold = false;
    setTheme('dark');
    root = createRoot(host);
    act(() => root.render(createElement(CodeBlock, { code: 'let answer = 42', lang: 'ts' })));
    const body = () => host.querySelector('.codeblock-body') as HTMLElement;
    await until(act, () => body().innerHTML.includes('github-dark'), 'dark highlighting');
    const worker = FakeWorker.last!;
    assert.equal(worker.requests.at(-1)!.theme, 'github-dark');

    FakeWorker.hold = true;
    setTheme('light');
        // Asked again, and the dark HTML is still showing: nothing collapsed to plain text.
    assert.equal(worker.requests.at(-1)!.theme, 'github-light');
    assert.ok(body().innerHTML.includes('github-dark'));
    assert.ok(!host.querySelector('.codeblock-plain'));

    await act(async () => worker.flush());
    await until(act, () => body().innerHTML.includes('github-light'), 'light highlighting');
    assert.ok(!body().innerHTML.includes('github-dark'));
    FakeWorker.hold = false;
    act(() => root.unmount());
    root = null;
  });

  it('WidgetBlock posts kiro-desk:theme again, with the scheme, when the theme changes', async () => {
    setTheme('dark');
    root = createRoot(host);
    act(() => root.render(createElement(WidgetBlock, { code: '<p>hi</p>' })));
    const frame = host.querySelector('iframe.widget-frame') as HTMLIFrameElement;
    assert.ok(frame, 'widget frame rendered');

    // jsdom runs no scripts in the frame, so the shell never posts and `load` may not
    // fire: spy on the frame's postMessage and dispatch `load` by hand.
    const posted: { type: string; css?: string; scheme?: string }[] = [];
    Object.defineProperty(frame.contentWindow!, 'postMessage', {
      configurable: true,
      value: (msg: (typeof posted)[number]) => posted.push(msg),
    });
    act(() => {
      frame.dispatchEvent(new (globalThis as Any).Event('load'));
    });
    const themes = () => posted.filter((m) => m.type === 'kiro-desk:theme');
    await until(act, () => themes().length >= 1, 'the first kiro-desk:theme');
    assert.equal(themes().at(-1)!.scheme, 'dark');
    assert.match(themes().at(-1)!.css!, /--color-background-primary:#171717/);

    const before = themes().length;
    setTheme('light');
    await until(act, () => themes().length > before, 'kiro-desk:theme after the switch');
    const last = themes().at(-1)!;
    assert.equal(last.scheme, 'light');
    assert.match(last.css!, /--color-background-primary:#f9f9f9/);
    assert.match(last.css!, /--color-accent:#0a68e0/);
    act(() => root.unmount());
    root = null;
  });

  it('WidgetBlock creates the frame in the scheme of the theme at that moment', () => {
    setTheme('light');
    root = createRoot(host);
    act(() => root.render(createElement(WidgetBlock, { code: '<p>hi</p>' })));
    const frame = host.querySelector('iframe.widget-frame') as HTMLIFrameElement;
    assert.match(frame.getAttribute('srcdoc')!, /<meta name="color-scheme" content="light">/);
    act(() => root.unmount());
    root = null;
    setTheme('dark');
  });
});
