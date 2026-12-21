// The agent office page styles read as text from app.css: token-only colours, a fixed 16:9
// stage and fixed row/header heights so activity changes cannot shift layout.

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const STYLES = path.resolve(import.meta.dirname, '../web/src/styles');
const strip = (css: string) => css.replace(/\/\*[\s\S]*?\*\//g, '');
const APP = strip(fs.readFileSync(path.join(STYLES, 'app.css'), 'utf8'));

const rules = [...APP.matchAll(/([^{}]+)\{([^{}]*)\}/g)].map((m) => ({
  selectors: m[1]!.split(',').map((s) => s.trim().replace(/\s+/g, ' ')),
  body: m[2]!,
}));
const css = (selector: string) =>
  rules.filter((r) => r.selectors.includes(selector)).map((r) => r.body).join(';');
const decl = (selector: string, prop: string) =>
  new RegExp(`(?:^|[;\\s])${prop}:\\s*([^;]+)`).exec(css(selector))?.[1]?.trim();

const own = rules.filter((r) => r.selectors.some((s) => /\.office-/.test(s)));

describe('office page rules', () => {
  it('finds the office rules', () => {
    assert.ok(own.length > 30, `only ${own.length} office rules`);
  });

  it('names every colour by a theme token: no hex, rgb or hsl', () => {
    for (const r of own) {
      assert.doesNotMatch(r.body, /#[0-9a-f]{3,8}\b|\b(rgba?|hsla?)\(/i, r.selectors.join(', '));
      for (const m of r.body.matchAll(
        /(?:^|[;\s])(color|background|background-color|border|border-color|outline|box-shadow):\s*([^;]+)/g,
      )) {
        const value = m[2]!.trim();
        if (/^(none|transparent|inherit|0)$/.test(value) || /var\(--/.test(value)) continue;
        assert.fail(`${r.selectors.join(', ')}: ${m[1]}: ${value}`);
      }
    }
  });

  it('keeps the stage at 16:9 and scales the canvas pixelated', () => {
    assert.equal(decl('.office-stage', 'aspect-ratio'), '16 / 9');
    assert.equal(decl('.office-stage', 'width'), '100%');
    assert.equal(decl('.office-stage', 'overflow'), 'hidden');
    assert.equal(decl('.office-canvas', 'width'), '100%');
    assert.equal(decl('.office-canvas', 'height'), '100%');
    assert.equal(decl('.office-canvas', 'image-rendering'), 'pixelated');
  });

  it('fixes the heights of rows, badges and session headers', () => {
    assert.equal(decl('.office-agent-row', 'height'), '44px');
    assert.equal(decl('.office-role-badge', 'height'), '20px');
    assert.equal(decl('.office-session-head', 'height'), '40px');
    assert.equal(decl('.office-session-empty', 'height'), '40px');
    assert.equal(decl('.office-back', 'height'), '32px');
  });

  it('truncates long names, purposes and labels in one line', () => {
    for (const sel of [
      '.office-agent-name',
      '.office-agent-purpose',
      '.office-agent-activity-text',
      '.office-session-title',
    ]) {
      const body = css(sel);
      assert.match(body, /overflow:\s*hidden/, sel);
      assert.match(body, /text-overflow:\s*ellipsis/, sel);
      assert.match(body, /white-space:\s*nowrap/, sel);
    }
  });

  it('never puts readable text in --n3 or --n4 on --n2', () => {
    for (const r of own) {
      const color = /(?:^|[;\s])color:\s*([^;]+)/.exec(r.body)?.[1]?.trim();
      assert.notEqual(color, 'var(--n3)', r.selectors.join(', '));
      if (color === 'var(--n4)') {
        assert.doesNotMatch(r.body, /background(-color)?:\s*var\(--n2\)/, r.selectors.join(', '));
      }
    }
  });
});
