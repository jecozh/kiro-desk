// The External sessions rules, read as text from app.css and theme.css: which token a rule
// names and which size it fixes, not what a browser paints. Heights and contrast are measured
// in a real browser by the QA captures; the contrast checks here are computed from the tokens.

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
const css = (selector: string) => rules.filter((r) => r.selectors.includes(selector)).map((r) => r.body).join(';');
const decl = (selector: string, prop: string) => new RegExp(`(?:^|[;\\s])${prop}:\\s*([^;]+)`).exec(css(selector))?.[1]?.trim();

/** Rules whose selector names an External sessions class. */
const own = rules.filter((r) => r.selectors.some((s) => /\.ext-|\.sr-only/.test(s)));

function palette(header: string): Record<string, string> {
  const start = THEME.indexOf(header);
  assert.ok(start >= 0, header);
  const body = THEME.slice(start, THEME.indexOf('}', start));
  return Object.fromEntries([...body.matchAll(/(--[\w-]+):\s*(#[0-9a-f]{6})\s*;/gi)].map((m) => [m[1]!, m[2]!]));
}
const DARK = palette(":root[data-theme='dark']");
const LIGHT = palette(":root[data-theme='light']");
const lum = (hex: string) => {
  const c = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
  return 0.2126 * c[0]! + 0.7152 * c[1]! + 0.0722 * c[2]!;
};
const ratio = (a: string, b: string) => (Math.max(lum(a), lum(b)) + 0.05) / (Math.min(lum(a), lum(b)) + 0.05);

describe('external sessions rules', () => {
  it('finds its rules', () => {
    assert.ok(own.length > 30);
  });

  it('every row is 56px high, and the placeholder is a row', () => {
    assert.equal(decl('.ext-row', 'height'), '56px');
    // The skeleton adds a class to .ext-row and sets no height of its own.
    assert.doesNotMatch(css('.ext-skel'), /(^|[;\s])(min-|max-)?height:/);
  });

  it('fixes the heights of what changes: chips, total line, load buttons, viewer lines', () => {
    assert.equal(decl('.ext-chip', 'height'), '32px');
    assert.equal(decl('.ext-switch', 'height'), '36px');
    assert.equal(decl('.ext-total', 'height'), '20px');
    assert.equal(decl('.ext-more-slot', 'height'), '36px');
    assert.equal(decl('.ext-earlier-slot', 'height'), '36px');
    assert.equal(decl('.ext-pill', 'height'), '20px');
    assert.equal(decl('.ext-meta', 'height'), '20px');
    assert.equal(decl('.ext-view-cwd', 'height'), '20px');
    assert.equal(decl('.ext-view-note', 'height'), '20px');
    assert.equal(decl('.ext-state', 'min-height'), '336px', 'six rows, what the placeholders took');
  });

  it('a chip keeps its size on or off: the check slot and the count slot are always there', () => {
    assert.match(css('.ext-chip-check'), /width:\s*12px/);
    assert.match(css('.ext-chip-check'), /visibility:\s*hidden/);
    assert.match(css('.ext-chip[aria-pressed=\'true\'] .ext-chip-check'), /visibility:\s*visible/);
    assert.match(css('.ext-chip-count'), /min-width:\s*4ch/);
    assert.doesNotMatch(css('.ext-chip[aria-pressed=\'true\']'), /(^|[;\s])(width|padding|border|font-weight):/);
  });

  it('reserves the scrollbar, so a shorter list does not shift the controls', () => {
    assert.match(css('.ext-page .chats-scroll'), /scrollbar-gutter:\s*stable/);
  });

  it('has no side stripe on anything it draws', () => {
    for (const r of own) assert.doesNotMatch(r.body, /border-(left|right)(-width|-color|-style)?\s*:/, r.selectors.join(', '));
  });

  it('names every colour by a token: no hex, rgb, hsl or named colour', () => {
    for (const r of own) {
      assert.doesNotMatch(r.body, /#[0-9a-f]{3,8}\b|\b(rgba?|hsla?)\(/i, r.selectors.join(', '));
      for (const m of r.body.matchAll(/(?:^|[;\s])(color|background|background-color|border|border-color|outline|box-shadow):\s*([^;]+)/g)) {
        const v = m[2]!.trim();
        if (/^(none|transparent|inherit|0|1px solid var\(--[\w-]+\)|var\(--[\w-]+\))$/.test(v) || /var\(--/.test(v)) continue;
        assert.fail(`${r.selectors.join(', ')}: ${m[1]}: ${v}`);
      }
    }
  });

  it('uses the documented font sizes and radii, and no gradient text', () => {
    const SIZES = new Set(['11px', '12px', '13px', '14px', '15px', '16px', '17px', '18px', '19px', '22px', '28px']);
    for (const r of own) {
      for (const m of r.body.matchAll(/font-size:\s*([^;]+)/g)) assert.ok(SIZES.has(m[1]!.trim()), `${r.selectors.join(', ')}: ${m[1]}`);
      for (const m of r.body.matchAll(/border-radius:\s*([^;]+)/g)) assert.match(m[1]!.trim(), /^var\(--r-(sm|md|lg|xl|pill)\)$/, r.selectors.join(', '));
      assert.doesNotMatch(r.body, /gradient|background-clip:\s*text/, r.selectors.join(', '));
    }
  });

  it('never puts readable text in --n3, nor --n4 on --n2', () => {
    for (const r of own) {
      assert.doesNotMatch(r.body, /(?:^|[;\s])color:\s*var\(--n3\)/, r.selectors.join(', '));
      if (/(?:^|[;\s])color:\s*var\(--n4\)/.test(r.body)) assert.doesNotMatch(r.body, /background(-color)?:\s*var\(--n2\)/, r.selectors.join(', '));
    }
  });

  it('adds no reduced-motion rule of its own: theme.css has the only one', () => {
    assert.doesNotMatch(APP, /prefers-reduced-motion/);
    assert.equal((THEME.match(/prefers-reduced-motion/g) ?? []).length, 1);
  });

  it('adds no outline reset, so the one focus ring applies to chips, rows and buttons', () => {
    for (const r of own) assert.doesNotMatch(r.body, /outline\s*:/, r.selectors.join(', '));
  });

  it('keeps its touch targets in the one coarse-pointer block', () => {
    const at = APP.indexOf('@media (pointer: coarse) {\n  .navbtn');
    const block = APP.slice(at, APP.indexOf('\n}\n', at));
    assert.match(block, /\.ext-chip/);
    assert.match(block, /\.ext-switch/);
  });

  it('marks the open page in the sidebar with the selected fill and a stronger text, not --n4', () => {
    assert.equal(decl('.snav-item.is-active', 'background'), 'var(--row-selected)');
    assert.equal(decl('.snav-item.is-active', 'color'), 'var(--n6)');
    assert.equal(decl('.snav-item.is-active .sb-icon', 'color'), 'var(--n5)');
  });

  for (const [name, p] of [['dark', DARK], ['light', LIGHT]] as const) {
    it(`${name}: the pill, the meta text and the lease note are at least 4.5:1 on the page and on a hovered row`, () => {
      assert.equal(decl('.ext-pill', 'color'), 'var(--n4)');
      assert.equal(decl('.ext-meta', 'color'), 'var(--n4)');
      assert.equal(decl('.ext-note.is-live', 'color'), 'var(--frost-deep)');
      // --row-hover is --n1 in dark and its own value in light (theme.css).
      const hover = name === 'dark' ? p['--n1']! : /--row-hover:\s*(#[0-9a-f]{6})/i.exec(THEME.slice(THEME.indexOf(":root[data-theme='light']")))![1]!;
      for (const bg of [p['--n-abyss']!, hover]) {
        assert.ok(ratio(p['--n4']!, bg) >= 4.5, `--n4 on ${bg}: ${ratio(p['--n4']!, bg).toFixed(2)}`);
        assert.ok(ratio(p['--frost-deep']!, bg) >= 4.5, `--frost-deep on ${bg}`);
      }
      // A pressed chip and the active sidebar row: strong text on --row-selected (--n2).
      assert.ok(ratio(p['--n6']!, p['--n2']!) >= 4.5);
      assert.ok(ratio(p['--n5']!, p['--n2']!) >= 4.5);
    });
  }
});
