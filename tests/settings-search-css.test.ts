// Settings search and scope styles, read as text from app.css: the dialog's fixed geometry
// stays put, scope metadata keeps --n4 contrast off any --n2 fill, and no raw colours enter.

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const APP = fs
  .readFileSync(path.resolve(import.meta.dirname, '../web/src/styles/app.css'), 'utf8')
  .replace(/\/\*[\s\S]*?\*\//g, '');

const rules = [...APP.matchAll(/([^{}]+)\{([^{}]*)\}/g)].map((m) => ({
  selectors: m[1]!.split(',').map((s) => s.trim().replace(/\s+/g, ' ')),
  body: m[2]!,
}));
const css = (selector: string) =>
  rules
    .filter((r) => r.selectors.includes(selector))
    .map((r) => r.body)
    .join(';');
const decl = (selector: string, prop: string) =>
  new RegExp(`(?:^|[;\\s])${prop}:\\s*([^;]+)`).exec(css(selector))?.[1]?.trim();

describe('settings search and scope styles', () => {
  it('keeps the 860x620 dialog and its fixed 60px header', () => {
    assert.equal(decl('.settings-modal', 'max-width'), '860px');
    assert.equal(decl('.settings-modal', 'height'), 'min(620px, 80vh)');
    assert.equal(decl('.devices-head', 'height'), '60px');
    assert.equal(decl('.settings-search-input', 'height'), '34px');
  });

  it('sets scope labels in quiet --n4 mono with no --n2 fill behind them', () => {
    assert.equal(decl('.settings-scope', 'color'), 'var(--n4)');
    assert.equal(decl('.settings-scope', 'font-family'), 'var(--font-mono)');
    assert.equal(decl('.settings-scope', 'font-size'), '11px');
    assert.doesNotMatch(css('.settings-scope'), /background(-color)?:\s*var\(--n2\)/);
  });

  it('names every colour in the new rules by a theme token', () => {
    for (const sel of [
      '.settings-search',
      '.settings-search-icon',
      '.settings-search-input',
      '.settings-search-input::placeholder',
      '.settings-search-input:focus',
      '.settings-search-esc',
      '.settings-card-heading',
      '.settings-scope',
      '.settings-search-results',
      '.settings-search-empty',
    ]) {
      assert.ok(css(sel).length > 0, `${sel} has a rule`);
      assert.doesNotMatch(css(sel), /#[0-9a-f]{3,8}\b|\b(rgba?|hsla?)\(/i, sel);
      assert.doesNotMatch(css(sel), /color:\s*var\(--n3\)/, sel);
    }
  });
});
