// Phase 4 (modals, buttons, menus, chats page) rules, read as text from app.css and theme.css:
// which token a rule names, not what a browser paints. The two palettes are parsed from
// theme.css so the button and menu pairings are checked as numbers.

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const STYLES = path.resolve(import.meta.dirname, '../web/src/styles');
const strip = (css: string) => css.replace(/\/\*[\s\S]*?\*\//g, '');
const APP = strip(fs.readFileSync(path.join(STYLES, 'app.css'), 'utf8'));
const THEME = strip(fs.readFileSync(path.join(STYLES, 'theme.css'), 'utf8'));

const rulesOf = (css: string) =>
  [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)].map((m) => ({
    selectors: m[1]!.split(',').map((s) => s.trim().replace(/\s+/g, ' ')),
    body: m[2]!,
  }));
const rules = rulesOf(APP);
const css = (selector: string) => rules.filter((r) => r.selectors.includes(selector)).map((r) => r.body).join(';');
const decl = (selector: string, prop: string) =>
  new RegExp(`(?:^|[;\\s])${prop}:\\s*([^;]+)`).exec(css(selector))?.[1]?.trim();

/** The token table of one theme: `--name: #hex` for the block that starts at `header`. */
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
const ratio = (a: string, b: string) => {
  const [x, y] = [lum(a), lum(b)];
  return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05);
};

describe('buttons', () => {
  it('the primary button is the neutral inverse, not the accent', () => {
    assert.equal(decl('.btn-primary', 'background'), 'var(--inverse-bg)');
    assert.equal(decl('.btn-primary', 'color'), 'var(--inverse-fg)');
    assert.equal(decl('.btn-danger', 'background'), 'var(--aurora-red)');
    assert.equal(decl('.btn-danger', 'color'), 'var(--on-danger)');
  });

  it('every variant shares one height, one radius and a min-width, so a label swap cannot resize it', () => {
    const shared = rules.find((r) => r.selectors.includes('.btn-primary') && r.selectors.includes('.btn-secondary') && r.selectors.includes('.btn-ghost'));
    assert.ok(shared, 'one rule for the variants');
    assert.match(shared.body, /height:\s*36px/);
    assert.match(shared.body, /min-width:\s*72px/);
    assert.match(shared.body, /border-radius:\s*var\(--r-pill\)/);
  });

  for (const [name, p] of [['dark', DARK], ['light', LIGHT]] as const) {
    it(`${name}: text on the inverse and danger fills is at least 4.5:1`, () => {
      assert.ok(ratio(p['--inverse-fg']!, p['--inverse-bg']!) >= 4.5);
      assert.ok(ratio(p['--on-danger']!, p['--aurora-red']!) >= 4.5);
    });
  }
});

describe('focus ring', () => {
  it('has one definition: 2px --frost, offset 2px, on :focus-visible', () => {
    const ring = rulesOf(THEME).filter((r) => r.selectors.includes(':focus-visible'));
    assert.equal(ring.length, 1);
    assert.match(ring[0]!.body, /outline:\s*2px solid var\(--frost\)/);
    assert.match(ring[0]!.body, /outline-offset:\s*2px/);
  });

  it('any other ring in app.css is that same ring', () => {
    for (const r of rules) {
      const m = /outline:\s*([^;]+)/.exec(r.body);
      if (!m || m[1] === 'none') continue;
      assert.equal(m[1], '2px solid var(--frost)', r.selectors.join(', '));
      assert.match(r.body, /outline-offset:\s*2px/, r.selectors.join(', '));
    }
  });

  // Fields whose own ring is replaced by a border or shadow in the same rule set, or whose
  // container shows the focus (a rule with :focus-within), or that are not controls.
  const ALLOWED_BARE = new Set([
    '.srow-rename:focus', // 1px --frost border at all times
    '.sproj-rename:focus', // same
    '.search-modal-input:focus', // the dialog is the focus context; the caret shows where
    '.composer-input', // .composer-box:focus-within
    '.chats-search input', // .chats-search:focus-within
  ]);
  it('no `outline: none` without a replacement', () => {
    const bare: string[] = [];
    for (const r of rules) {
      if (!/outline:\s*(none|0)\s*(;|$)/.test(r.body)) continue;
      const sel = r.selectors.join(', ');
      const replaced = /border-color:|box-shadow:/.test(r.body);
      if (!replaced && !r.selectors.every((s) => ALLOWED_BARE.has(s) || /(\.search-modal|\.confirm-modal|\.sheet|\.fpreview-modal):focus$/.test(s))) bare.push(sel);
    }
    assert.deepEqual(bare, []);
  });

  it('the containers named above do show focus', () => {
    assert.match(css('.composer-box:focus-within'), /border-color/);
    assert.match(css('.chats-search:focus-within'), /border-color/);
  });
});

describe('modal, sheet and menu surfaces', () => {
  it('every theme defines the surface tokens', () => {
    for (const p of [DARK, LIGHT]) {
      for (const t of ['--row-selected', '--pop-bg', '--pop-hover', '--modal-edge']) {
        assert.ok(THEME.includes(t), t);
      }
    }
    assert.equal((THEME.match(/--modal-edge:/g) ?? []).length, 2, 'one per theme');
    assert.equal((THEME.match(/--pop-bg:/g) ?? []).length, 2);
  });

  it('dialog panels share one surface and the backdrops use --scrim', () => {
    const shared = rules.find((r) => r.selectors.includes('.search-modal') && r.selectors.includes('.confirm-modal') && r.selectors.includes('.sheet'));
    assert.ok(shared);
    assert.match(shared.body, /background:\s*var\(--n-abyss\)/);
    assert.match(shared.body, /border:\s*1px solid var\(--modal-edge\)/);
    assert.match(shared.body, /box-shadow:\s*var\(--shadow-modal\)/);
    for (const b of ['.search-backdrop', '.confirm-backdrop', '.sheet-backdrop', '.fpreview-backdrop']) {
      assert.equal(decl(b, 'background'), 'var(--scrim)', b);
    }
    assert.equal(decl('.nav-scrim', 'background'), 'var(--scrim-strong)', 'the drawer scrim is the stronger one');
  });

  it('menus and pickers share the popover surface', () => {
    for (const sel of ['.menu-list', '.pp-panel']) {
      assert.equal(decl(sel, 'background'), 'var(--pop-bg)', sel);
      assert.equal(decl(sel, 'box-shadow'), 'var(--shadow-pop)', sel);
      assert.equal(decl(sel, 'border-radius'), 'var(--r-lg)', sel);
    }
    const panels = rules.find((r) => r.selectors.includes('.dd-panel') && r.selectors.includes('.mp-panel'));
    assert.match(panels!.body, /background:\s*var\(--pop-bg\)/);
  });

  it('menu rows are 36px, and a destructive row stays readable on its hover tint', () => {
    assert.equal(decl('.menu-item', 'height'), '36px');
    const rows = rules.find((r) => r.selectors.includes('.dd-option') && r.selectors.includes('.mp-option'));
    assert.match(rows!.body, /height:\s*36px/);
    for (const p of [DARK, LIGHT]) {
      // --danger-tint is 10% --aurora-red over --n-abyss (theme.css :root).
      const mix = (a: string, b: string, t: number) =>
        '#' + [1, 3, 5].map((i) => Math.round(parseInt(a.slice(i, i + 2), 16) * t + parseInt(b.slice(i, i + 2), 16) * (1 - t)).toString(16).padStart(2, '0')).join('');
      assert.ok(ratio(p['--aurora-red']!, mix(p['--aurora-red']!, p['--n-abyss']!, 0.1)) >= 4.5);
    }
  });

  it('the confirm dialog is the compact 400px one', () => {
    assert.equal(decl('.confirm-modal', 'max-width'), '400px');
    assert.equal(decl('.confirm-title', 'font-size'), '16px');
  });
});

describe('chats page', () => {
  it('follows the chat width setting instead of a fixed 980px', () => {
    const column = rules.find((r) => r.selectors.includes('.chats-head-row') && r.selectors.includes('.chats-body'));
    assert.ok(column);
    assert.match(column.body, /max-width:\s*calc\(var\(--chat-max\) \+ 2 \* var\(--gutter\)\)/);
    assert.doesNotMatch(APP, /980px/);
  });

  it('rows are 56px high', () => {
    assert.equal(decl('.chats-row', 'height'), '56px');
  });
});

describe('small fixes', () => {
  it('the live tool label pulses its opacity; it is not gradient text', () => {
    const live = css('.toolline-text.is-live');
    assert.match(live, /animation:\s*pulse/);
    assert.doesNotMatch(APP, /background-clip:\s*text/);
    assert.doesNotMatch(APP, /label-shimmer/);
  });

  it('the hollow sidebar dot uses --n4', () => {
    assert.match(css('.srow-dot'), /border:\s*1\.5px solid var\(--n4\)/);
  });

  it('touch devices get a 44px floor from a static media query', () => {
    const at = APP.indexOf('@media (pointer: coarse) {\n  .navbtn');
    assert.ok(at >= 0, 'the touch block exists');
    const block = APP.slice(at, APP.indexOf('\n}\n', at));
    assert.match(block, /min-height:\s*44px/);
    assert.match(block, /\.snav-item/);
    assert.match(block, /\.menu-item/);
    assert.doesNotMatch(block, /:hover/);
  });

  it('the file tree hairline is a shadow, so a closed aside takes no width', () => {
    const closed = css('.ftree-aside');
    assert.doesNotMatch(closed, /(^|[;\s])border(-left)?:/);
    assert.match(closed, /box-shadow:\s*inset 1px 0 0/);
  });
});
