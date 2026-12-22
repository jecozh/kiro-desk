// The sidebar's 48px icon rail and list column, read as text from app.css: fixed rail and
// item sizes, the active-route bar, and the mobile drawer hiding the rail while keeping the
// drawer rules. It checks which tokens and sizes the rules name, not what a browser paints.

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const APP = fs
  .readFileSync(path.resolve(import.meta.dirname, '../web/src/styles/app.css'), 'utf8')
  .replace(/\/\*[\s\S]*?\*\//g, '');

const rulesOf = (css: string) =>
  [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)].map((m) => ({
    selectors: m[1]!.split(',').map((s) => s.trim().replace(/\s+/g, ' ')),
    body: m[2]!,
  }));
const rules = rulesOf(APP);
const css = (selector: string) =>
  rules
    .filter((r) => r.selectors.includes(selector))
    .map((r) => r.body)
    .join(';');
const decl = (selector: string, prop: string) =>
  new RegExp(`(?:^|[;\\s])${prop}:\\s*([^;]+)`).exec(css(selector))?.[1]?.trim();

describe('sidebar rail', () => {
  it('is a fixed 48px column beside the list column', () => {
    assert.match(css('.sidebar'), /flex-direction:\s*row/);
    assert.equal(decl('.sidebar-rail', 'width'), '48px');
    assert.equal(decl('.sidebar-rail', 'flex'), '0 0 48px');
    assert.match(css('.sidebar-col'), /display:\s*flex/);
    assert.match(css('.sidebar-col'), /min-width:\s*0/);
  });

  it('keeps every rail item a fixed square that never grows a label', () => {
    assert.equal(decl('.snav-item.rail-item', 'width'), '36px');
    assert.equal(decl('.snav-item.rail-item', 'padding'), '0');
    assert.equal(decl('.snav-item.rail-item', 'gap'), '0');
    assert.equal(decl('.snav-item.rail-item', 'justify-content'), 'center');
    assert.equal(decl('.snav-item', 'height'), '36px');
  });

  it('marks the active route with a solid frost bar that takes no layout', () => {
    const active = css('.snav-item.rail-item.is-active::before');
    assert.equal(decl('.snav-item.rail-item.is-active::before', 'position'), 'absolute');
    assert.equal(decl('.snav-item.rail-item.is-active::before', 'background'), 'var(--frost)');
    assert.equal(decl('.snav-item.rail-item.is-active::before', 'width'), '3px');
    assert.match(active, /height:\s*18px/);
    assert.equal(decl('.snav-item.is-active', 'background'), 'var(--row-selected)');
    assert.equal(decl('.snav-item.is-active', 'color'), 'var(--n6)');
  });

  it('keeps the list column singles: New chat and the 36px rows use theme tokens', () => {
    assert.equal(decl('.sidebar-new', 'height'), '36px');
    assert.equal(decl('.sidebar-new', 'color'), 'var(--n5)');
    assert.equal(decl('.sidebar-new:hover', 'background'), 'var(--row-hover)');
    assert.equal(decl('.srow-open', 'height'), '36px');
  });

  it('keeps the 48px rail visible when the desktop sidebar collapses', () => {
    const desktop = APP.slice(0, APP.indexOf('@media (max-width: 768px) {\n  .pane-resizer'));
    const desktopRules = rulesOf(desktop);
    const bodyFor = (selector: string) =>
      desktopRules
        .filter((r) => r.selectors.includes(selector))
        .map((r) => r.body)
        .join(';');
    const collapsed = bodyFor('.layout:not(.nav-open) .sidebar');
    assert.match(collapsed, /width:\s*48px/);
    assert.doesNotMatch(collapsed, /opacity\s*:\s*0/);
    assert.doesNotMatch(collapsed, /visibility\s*:\s*hidden/);
    assert.match(bodyFor('.layout:not(.nav-open) .sidebar-col'), /display:\s*none/);
    assert.match(css('.sidebar-rail'), /display:\s*flex/);
    assert.equal(decl('.sidebar-rail', 'width'), '48px');
  });

  it('hides the rail below 768px and leaves the drawer rules in place', () => {
    const at = APP.indexOf('@media (max-width: 768px) {\n  .pane-resizer');
    assert.ok(at >= 0, 'the sidebar drawer breakpoint exists');
    const block = APP.slice(at, APP.indexOf('\n}\n', at));
    assert.match(block, /\.sidebar\s*\{[^}]*position:\s*fixed/);
    assert.match(block, /\.sidebar\s*\{[^}]*width:\s*min\(86vw,\s*320px\)/);
    assert.match(block, /\.sidebar-rail\s*\{\s*display:\s*none;\s*\}/);
    assert.match(block, /\.layout:not\(\.nav-open\) \.sidebar\s*\{[^}]*transform:\s*translateX\(-100%\)/);
    assert.match(block, /\.layout:not\(\.nav-open\) \.sidebar\s*\{[^}]*visibility:\s*hidden/);
    assert.match(block, /\.layout\.nav-open \.sidebar\s*\{\s*transform:\s*translateX\(0\);\s*\}/);
  });

  it('adds no raw colours to the rail rules', () => {
    const newRules = rules.filter((r) =>
      r.selectors.some(
        (s) => s.includes('rail-item') || s === '.sidebar-rail' || s === '.sidebar-new' || s === '.sidebar-new:hover',
      ),
    );
    assert.ok(newRules.length >= 3);
    for (const r of newRules) {
      assert.doesNotMatch(r.body, /#[0-9a-fA-F]{3,8}\b|rgba?\(/, r.selectors.join(', '));
    }
  });
});
