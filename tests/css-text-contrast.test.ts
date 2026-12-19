// Readable text must not use --n3 (it is for disabled and decorative marks only: 2.33:1 on the
// dark page, 1.69:1 on the light one), and --n4 text must not sit on an --n2 background (4.1:1).
// This reads app.css as text, so it checks which token a rule names, not what the browser paints.

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const CSS = fs
  .readFileSync(path.resolve(import.meta.dirname, '../web/src/styles/app.css'), 'utf8')
  .replace(/\/\*[\s\S]*?\*\//g, '');

/** Every `selector { body }` block, including those inside an @media block. */
const rules = [...CSS.matchAll(/([^{}]+)\{([^{}]*)\}/g)].map((m) => ({
  selector: m[1]!.trim().replace(/\s+/g, ' '),
  body: m[2]!,
}));

/** The value of a `color:` declaration (not border-color, background-color, ...), if any. */
const colorOf = (body: string) => /(?:^|[;\s])color:\s*([^;]+)/.exec(body)?.[1]?.trim();

const selectorsWith = (value: string) =>
  rules.filter((r) => colorOf(r.body) === value).map((r) => r.selector);

// Decorative or disabled marks, which the contrast rules do not cover.
const N3_TEXT_ALLOWED = new Set([
  '.diff-sign',
  '.todo-check',
  '.sproj-toggle .sidebar-section-chevron',
  '.composer-plus:disabled',
  '.composer-send:disabled',
]);

describe('text colour tokens in app.css', () => {
  it('finds rules to check', () => {
    assert.ok(rules.length > 500);
    assert.ok(selectorsWith('var(--n3)').length > 0, 'the allowed --n3 marks are still there');
  });

  it('uses --n4 for the faint readable text that used to use --n3', () => {
    for (const sel of [
      '.sproj-empty',
      '.draft-project-path',
      '.pp-option-path',
      '.search-result-project',
      '.todo-item.is-done .todo-text',
    ]) {
      const hits = rules.filter((r) => r.selector === sel && colorOf(r.body) !== undefined);
      assert.equal(hits.length, 1, `${sel} should set color once`);
      assert.equal(colorOf(hits[0]!.body), 'var(--n4)', sel);
    }
  });

  it('sets `color: var(--n3)` only on the decorative and disabled selectors', () => {
    const extra = selectorsWith('var(--n3)').filter((s) => !N3_TEXT_ALLOWED.has(s));
    assert.deepEqual(extra, [], 'readable text must use --n4 or stronger');
  });

  it('does not put --n4 text on an --n2 background in the same rule', () => {
    const bad = rules
      .filter((r) => colorOf(r.body) === 'var(--n4)' && /background(-color)?:\s*var\(--n2\)/.test(r.body))
      .map((r) => r.selector);
    assert.deepEqual(bad, []);
  });
});
