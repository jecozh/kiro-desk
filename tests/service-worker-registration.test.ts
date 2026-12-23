// Source contract for PWA service-worker registration: the plugin must not inject its own
// registration script (desktop shells load the same bundle), main.tsx registers only in the
// browser branch, and the Workbox navigation denylist never swallows the desktop bootstrap or
// the standalone preview route.

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const read = (rel: string) =>
  fs.readFileSync(path.resolve(import.meta.dirname, '..', rel), 'utf8');
const VITE_CONFIG = read('web/vite.config.ts');
const MAIN = read('web/src/main.tsx');

describe('service worker registration', () => {
  it('disables injected registration and denies bootstrap and preview navigation fallback', () => {
    assert.match(VITE_CONFIG, /\binjectRegister:\s*false\b/);
    assert.match(VITE_CONFIG, /\/\^\\\/__tauri_bootstrap\//);
    assert.match(VITE_CONFIG, /\/\^\\\/preview\\\//);
  });

  it('registers /sw.js only in the non-desktop branch of main.tsx', () => {
    const desktopCheck = MAIN.indexOf('if (applyDesktopDocumentSetup())');
    const browserBranch = MAIN.indexOf("} else if ('serviceWorker' in navigator) {");
    const registrations = [...MAIN.matchAll(/navigator\.serviceWorker\.register\(/g)];
    assert.equal(registrations.length, 1, 'exactly one explicit registration');
    assert.ok(desktopCheck >= 0 && browserBranch > desktopCheck);
    assert.ok(registrations[0]!.index > browserBranch, 'registration sits after the desktop check');
    assert.match(MAIN.slice(browserBranch), /register\('\/sw\.js',\s*\{\s*scope:\s*'\/'\s*\}\)/);
    // The existing update handling stays wired.
    assert.match(MAIN, /addEventListener\('controllerchange'/);
    assert.match(MAIN, /serviceWorker\.ready/);
  });
});
