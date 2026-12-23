// Phase 3 (content) rules, read as text from app.css and theme.css: which token a rule names,
// not what a browser paints. The contrast tests compute ratios from the token tables.

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const STYLES = path.resolve(import.meta.dirname, '../web/src/styles');
const strip = (css: string) => css.replace(/\/\*[\s\S]*?\*\//g, '');
const APP = strip(fs.readFileSync(path.join(STYLES, 'app.css'), 'utf8'));
const THEME = strip(fs.readFileSync(path.join(STYLES, 'theme.css'), 'utf8'));

const rules = [...APP.matchAll(/([^{}]+)\{([^{}]*)\}/g)].map((m) => ({
  selectors: m[1]!.split(',').map((s) => s.trim().replace(/\s+/g, ' ')),
  body: m[2]!,
}));

/** The declarations of every rule that has `selector` in its list, joined. */
const css = (selector: string) =>
  rules.filter((r) => r.selectors.includes(selector)).map((r) => r.body).join(';');
const decl = (selector: string, prop: string) =>
  new RegExp(`(?:^|[;\\s])${prop}:\\s*([^;]+)`).exec(css(selector))?.[1]?.trim();

describe('card rules carry no side stripe', () => {
  // A coloured border on one side only is the stripe pattern; cards get a full border or none.
  const cards = [
    '.md blockquote',
    '.turn-end',
    '.turn-end.is-failed',
    '.toolcall-body',
    '.toolline-box',
    '.codeblock',
    '.codeblock-bar',
    '.notice-banner',
    '.compaction-body',
    '.tpl-choice-record',
    '.choice-panel',
    '.md-table',
    '.mermaid-block',
    '.msg-user',
  ];

  for (const sel of cards) {
    it(`${sel} has no border-left or border-right`, () => {
      assert.ok(css(sel).length > 0, `${sel} still has a rule`);
      assert.doesNotMatch(css(sel), /border-(left|right)(-width|-color|-style)?\s*:/);
    });
  }
});

describe('transcript content rules', () => {
  it('reads at 16px/1.65 on the message prose only', () => {
    assert.equal(decl('.msg', 'font-size'), '16px');
    assert.equal(decl('.msg', 'line-height'), '1.65');
    assert.equal(decl('.md', 'font-size'), undefined, 'the prose size is set once, on .msg');
  });

  it('spaces turns 24px apart and keeps the first item 24px below the header', () => {
    assert.match(decl('.transcript', 'padding')!, /^24px var\(--chat-inset\) var\(--transcript-end-slack\)$/);
    assert.equal(decl('.transcript', 'gap'), '16px');
    assert.equal(decl('.transcript > .msg-user-wrap:not(:first-child)', 'margin-top'), '8px');
  });

  it('sets the user bubble at 80% of the column, right-aligned with the bubble radius', () => {
    assert.equal(decl('.msg-user', 'max-width'), '80%');
    assert.equal(decl('.msg-user', 'align-self'), 'flex-end');
    assert.equal(decl('.msg-user', 'border-radius'), 'var(--r-bubble)');
    assert.equal(decl('.msg-user', 'padding'), '10px 16px');
    assert.equal(decl('.msg-user-wrap', 'max-width'), '80%');
    assert.equal(decl('.msg-user-wrap', 'align-self'), 'flex-end');
    assert.equal(decl('.msg-user-wrap', 'align-items'), 'flex-end');
  });

  it('reserves a fixed-height mono turn header with a hairline rule under it', () => {
    assert.equal(decl('.turn-header', 'height'), '26px');
    assert.equal(decl('.turn-header', 'border-bottom'), '1px solid var(--n2)');
    assert.equal(decl('.turn-header', 'overflow'), 'hidden');
    assert.equal(decl('.turn-header-label', 'font-family'), 'var(--font-mono)');
    assert.equal(decl('.turn-header-label', 'height'), '17px');
    assert.equal(decl('.turn-header-label', 'white-space'), 'nowrap');
    assert.equal(decl('.turn-header-label', 'text-overflow'), 'ellipsis');
  });

  it('keeps the hover actions out of flow with a pointer and reserved on touch', () => {
    assert.equal(decl('.msg-user-actions', 'position'), 'absolute');
    assert.equal(decl('.msg-user-actions', 'right'), '100%');
    assert.equal(decl('.msg-user-actions', 'left'), undefined);
    assert.equal(decl('.msg-user-actions', 'padding-right'), '6px');
    assert.equal(decl('.msg-user-actions', 'opacity'), '0');
    assert.equal(decl('.msg-user-actions', 'height'), '24px');
    const touch = [...APP.matchAll(/@media \(hover: none\)\s*\{([\s\S]*?)\n\}/g)].map((m) => m[1]!).find((x) => x.includes('.msg-user-actions')) ?? '';
    assert.match(touch, /\.msg-user-actions\s*\{[^}]*position:\s*static[^}]*opacity:\s*1/);
  });

  it('gives headings their sizes, weight and spacing', () => {
    assert.equal(decl('.md h1', 'font-size'), '22px');
    assert.equal(decl('.md h2', 'font-size'), '19px');
    assert.equal(decl('.md h3', 'font-size'), '17px');
    assert.equal(decl('.md h4', 'font-size'), '16px');
    assert.equal(decl('.md h1', 'font-weight'), '600');
    assert.equal(decl('.md h1', 'margin'), '20px 0 8px');
    assert.equal(decl('.md p', 'margin'), '0 0 12px');
  });

  it('fills a blockquote with --n1 instead of drawing a stripe', () => {
    assert.equal(decl('.md blockquote', 'background'), 'var(--n1)');
    assert.equal(decl('.md blockquote', 'border-radius'), 'var(--r-md)');
  });

  it('underlines links on hover only', () => {
    assert.equal(decl('.md a', 'text-decoration'), 'none');
    assert.equal(decl('.md a:hover', 'text-decoration'), 'underline');
  });

  it('sets inline code in the text colour on --n1', () => {
    assert.equal(decl('.md-inline-code', 'color'), 'var(--n5)');
    assert.equal(decl('.md-inline-code', 'background'), 'var(--n1)');
    assert.equal(decl('.md-inline-code', 'font-size'), '0.9em');
  });

  it('draws a code block as a card with a 36px header and scrolling code', () => {
    assert.equal(decl('.codeblock', 'border-radius'), 'var(--r-lg)');
    assert.equal(decl('.codeblock', 'background'), 'var(--n0)');
    assert.equal(decl('.codeblock', 'border'), '1px solid var(--card-edge)');
    assert.equal(decl('.codeblock-bar', 'height'), '36px');
    assert.equal(decl('.codeblock-copy', 'width'), '28px');
    assert.equal(decl('.codeblock-copy', 'height'), '28px');
    assert.equal(decl('.codeblock-body pre', 'white-space'), 'pre');
    assert.equal(decl('.codeblock-body pre', 'padding'), '12px 14px');
    assert.equal(decl('.codeblock-body', 'overflow-x'), 'auto');
    assert.equal(decl('.codeblock-body', 'font-size'), '13px');
    assert.equal(decl('.codeblock-body', 'line-height'), '1.55');
  });

  it('draws tables inside a bordered, scrolling, rounded wrapper', () => {
    assert.equal(decl('.md-table', 'overflow-x'), 'auto');
    assert.equal(decl('.md-table', 'border-radius'), 'var(--r-md)');
    assert.equal(decl('.md-table', 'border'), '1px solid var(--n2)');
    assert.equal(decl('.md table', 'width'), '100%');
    assert.equal(decl('.md th', 'background'), 'var(--n1)');
    assert.equal(decl('.md th', 'font-weight'), '600');
    assert.equal(decl('.md td', 'padding'), '8px 12px');
  });

  it('keeps a tool line one 28px row with a hover fill that takes no room', () => {
    assert.equal(decl('.toolline', 'min-height'), '28px');
    assert.equal(decl('.toolline', 'padding'), '0 8px');
    assert.equal(decl('.toolline', 'margin-left'), '-8px');
    assert.equal(decl('button.toolline:hover', 'background'), 'var(--row-hover)');
    assert.equal(decl('button.toolline:hover', 'color'), 'var(--n5)');
  });

  it('shows an expanded tool body as a card, flat inside a group', () => {
    assert.equal(decl('.toolcall-body', 'border-radius'), 'var(--r-lg)');
    assert.equal(decl('.toolcall-body', 'padding'), '10px 12px');
    assert.equal(decl('.toolline-row .toolcall-body', 'background'), 'none');
    assert.equal(decl('.toolline-box', 'border-radius'), 'var(--r-lg)');
  });

  it('tints a failed turn and the notice from tokens, never a literal colour', () => {
    assert.equal(decl('.turn-end.is-failed', 'background'), 'var(--danger-tint)');
    assert.equal(decl('.turn-end.is-failed', 'border-color'), 'var(--danger-edge)');
    assert.equal(decl('.notice-banner', 'background'), 'var(--danger-tint)');
    assert.equal(decl('.notice-banner', 'border'), '1px solid var(--danger-edge)');
    assert.match(THEME, /--danger-tint:\s*color-mix\(in srgb, var\(--aurora-red\) 10%, var\(--n-abyss\)\)/);
    assert.match(THEME, /--danger-edge:\s*color-mix\(in srgb, var\(--aurora-red\) 40%, var\(--n-abyss\)\)/);
  });

  it('shows a widget without a frame, clipped to the card radius', () => {
    assert.equal(decl('.widget-wrap', 'border-radius'), 'var(--r-lg)');
    assert.equal(decl('.widget-wrap', 'margin'), '0');
    assert.doesNotMatch(css('.widget-wrap'), /border:|box-shadow|background:/);
    assert.equal(decl('.widget-frame', 'border'), '0');
  });
});

describe('phase-2 fixes', () => {
  it('sets the active sidebar row apart by its title colour and a filled dot', () => {
    assert.equal(decl('.srow.is-active', 'background'), 'var(--n2)');
    assert.equal(decl('.srow.is-active .srow-title', 'color'), 'var(--n6)');
    assert.equal(decl('.srow.is-active .srow-dot', 'background'), 'var(--n6)');
    assert.equal(decl('.srow.is-active .srow-title', 'font-weight'), undefined, 'a weight would change the row width');
    assert.notEqual(decl('.srow-title', 'color'), decl('.srow.is-active .srow-title', 'color'));
  });

  it('defines the composer edge in both themes and a visible disabled send button', () => {
    const light = /:root\[data-theme='light'\]\s*\{([^}]*)\}/.exec(THEME)![1]!;
    const dark = /:root,\s*:root\[data-theme='dark'\]\s*\{([^}]*)\}/.exec(THEME)![1]!;
    assert.match(light, /--composer-border:\s*var\(--n2\)/);
    assert.match(dark, /--composer-border:\s*var\(--n2\)/);
    assert.match(light, /--send-off-fg:\s*var\(--n4\)/);
    assert.equal(decl('.composer-send:disabled', 'background'), 'var(--n2)');
    assert.equal(decl('.composer-send:disabled', 'color'), 'var(--send-off-fg)');
  });

  it('draws the project chip with a solid border in both states', () => {
    assert.doesNotMatch(css('.pp-trigger.is-scratch'), /border-style/);
    assert.doesNotMatch(css('.pp-trigger'), /dashed/);
    assert.equal(decl('.dd-trigger', 'border'), '1px solid transparent');
  });

  it('sets analytics KPI figures in mono at display size and records the choice', () => {
    assert.equal(decl('.analytics-kpi-value', 'font-family'), 'var(--font-mono)');
    assert.equal(decl('.analytics-kpi-value', 'font-size'), '22px');
    assert.equal(decl('.analytics-kpi-value', 'line-height'), '1.25');
    const design = fs.readFileSync(path.resolve(import.meta.dirname, '../DESIGN.md'), 'utf8');
    assert.match(design, /KPI figures[^\n]*mono/i);
  });
});

/* ---------- contrast, computed from the token tables ---------- */

type Rgb = [number, number, number];
type Tokens = Record<string, string>;

function table(block: string): Tokens {
  const t: Tokens = {};
  for (const m of block.matchAll(/(--[\w-]+):\s*([^;]+);/g)) t[m[1]!] = m[2]!.trim();
  return t;
}
const DARK = table(/:root,\s*:root\[data-theme='dark'\]\s*\{([^}]*)\}/.exec(THEME)![1]!);
const LIGHT = table(/:root\[data-theme='light'\]\s*\{([^}]*)\}/.exec(THEME)![1]!);

function color(t: Tokens, value: string, over?: Rgb): Rgb {
  const v = value.trim();
  const ref = /^var\((--[\w-]+)\)$/.exec(v);
  if (ref) return color(t, t[ref[1]!]!, over);
  const hex = /^#([0-9a-f]{6})$/i.exec(v);
  if (hex) return [0, 2, 4].map((i) => parseInt(hex[1]!.slice(i, i + 2), 16)) as Rgb;
  const rgba = /^rgba\((\d+),\s*(\d+),\s*(\d+),\s*([\d.]+)\)$/.exec(v);
  if (rgba && over) {
    const a = Number(rgba[4]);
    return [1, 2, 3].map((i) => Number(rgba[i]) * a + over[i - 1]! * (1 - a)) as Rgb;
  }
  throw new Error(`cannot read ${value}`);
}
const mix = (a: Rgb, b: Rgb, pctA: number): Rgb => a.map((x, i) => x * pctA + b[i]! * (1 - pctA)) as Rgb;
const lum = (c: Rgb) => {
  const f = (v: number) => ((v /= 255) <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);
  return 0.2126 * f(c[0]) + 0.7152 * f(c[1]) + 0.0722 * f(c[2]);
};
const ratio = (a: Rgb, b: Rgb) => {
  const [x, y] = [lum(a), lum(b)];
  return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05);
};

for (const [name, t] of [['dark', DARK], ['light', LIGHT]] as const) {
  describe(`content contrast, ${name} theme`, () => {
    const c = (v: string, over?: Rgb) => color(t, v, over);
    const atLeast = (r: number, min: number, what: string) =>
      assert.ok(r >= min, `${what}: ${r.toFixed(2)}:1 is below ${min}:1`);

    it('keeps the diff +/- signs readable on the add and delete tints over a tool card', () => {
      const card = c('var(--n0)');
      atLeast(ratio(c('var(--aurora-green)'), c(t['--diff-add']!, card)), 4.5, 'green sign on --diff-add');
      atLeast(ratio(c('var(--aurora-red)'), c(t['--diff-del']!, card)), 4.5, 'red sign on --diff-del');
      atLeast(ratio(c('var(--n5)'), c(t['--diff-add']!, card)), 4.5, 'code on --diff-add');
    });

    it('keeps text readable on the error tint', () => {
      const tint = mix(c('var(--aurora-red)'), c('var(--n-abyss)'), 0.1);
      atLeast(ratio(c('var(--n5)'), tint), 4.5, 'body text on the error tint');
      atLeast(ratio(c('var(--n6)'), tint), 4.5, 'title text on the error tint');
      atLeast(ratio(c('var(--aurora-red)'), tint), 3, 'the error icon on its tint');
    });

    it('keeps blockquote, inline code, code header and table header text readable', () => {
      atLeast(ratio(c('var(--n4)'), c('var(--n1)')), 4.5, '--n4 on the blockquote --n1');
      atLeast(ratio(c('var(--n5)'), c('var(--n1)')), 4.5, 'inline code on --n1');
      atLeast(ratio(c('var(--n5)'), c('var(--n2)')), 4.5, 'inline code on --n2 (in a quote or header)');
      atLeast(ratio(c('var(--n4)'), c('var(--n1)')), 4.5, 'language label on the code header');
      atLeast(ratio(c('var(--n4)'), c('var(--n0)')), 4.5, '--n4 on a tool card');
    });

    it('keeps links readable on the page', () => {
      atLeast(ratio(c('var(--frost)'), c('var(--n-abyss)')), 4.5, 'link on the page');
    });
  });
}
