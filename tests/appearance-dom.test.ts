// Theme toggle, width toggle and the Appearance card, rendered in jsdom against the real
// preferences store. jsdom applies no stylesheet and measures nothing, so this proves wiring
// (store, attributes, storage, where each control renders), not layout or paint.

import { describe, it, before, beforeEach, afterEach, after } from 'node:test';
import assert from 'node:assert/strict';
import type { ChatSummary } from '@kiro-desk/shared';
import { installDomGlobals } from './helpers.js';

type Any = any;

let createElement: Any;
let act: Any;
let createRoot: Any;
let MemoryRouter: Any;
let ThemeToggleButton: Any;
let WidthToggleButton: Any;
let AppearanceCard: Any;
let ChatPane: Any;
let Sidebar: Any;
let SettingsModal: Any;
let useStore: Any;
let api: Any;
let sessionController: Any;
let prefs: typeof import('../web/src/state/preferences.js');
let root: Any;
let host: HTMLElement;
let w: Any;
let off: (() => void) | undefined;

/** A matchMedia result the test can flip, with the listeners the store registers. */
function fakeMedia(matches: boolean) {
  const listeners = new Set<(e: { matches: boolean }) => void>();
  return {
    matches,
    addEventListener: (_t: string, fn: (e: { matches: boolean }) => void) => listeners.add(fn),
    removeEventListener: (_t: string, fn: (e: { matches: boolean }) => void) => listeners.delete(fn),
  };
}

const html = () => w.document.documentElement as HTMLElement;
const metaColor = () => w.document.querySelector('meta[name="theme-color"]')?.getAttribute('content');
const stored = (key: string) => w.localStorage.getItem(key);

/** Starts the preferences store from storage, as main.tsx does, with the OS theme given. */
const boot = (systemDark: boolean) => {
  off?.();
  w.matchMedia = () => fakeMedia(systemDark);
  off = prefs.initPreferences();
};

const click = (el: Element) =>
  act(() => {
    el.dispatchEvent(new w.MouseEvent('click', { bubbles: true }));
  });
const press = (el: Element, key: string) =>
  act(() => {
    el.dispatchEvent(new w.KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }));
  });
const mount = (el: Any) =>
  act(() => {
    root.render(el);
  });
const remount = () =>
  act(() => {
    root.unmount();
    root = createRoot(host);
  });
const waitFor = async (what: string, ok: () => boolean, timeoutMs = 3000) => {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (ok()) return;
    await act(async () => {
      await new Promise((r) => setTimeout(r, 10));
    });
  }
  assert.fail(`timed out waiting for ${what}`);
};

const themeToggle = () => host.querySelector('button.theme-toggle') as HTMLButtonElement;
/** The accessible name a button gets: aria-label if set, otherwise its text (SVGs add none). */
const accessibleName = (el: Element) =>
  (el.getAttribute('aria-label') ?? el.textContent ?? '').trim();
const widthToggle = () => host.querySelector('button.width-toggle') as HTMLButtonElement;
const group = (label: string) => host.querySelector(`[role="radiogroup"][aria-label="${label}"]`) as HTMLElement;
const radios = (label: string) => [...group(label).querySelectorAll('[role="radio"]')] as HTMLButtonElement[];
const checkedLabels = (label: string) =>
  radios(label).filter((r) => r.getAttribute('aria-checked') === 'true').map((r) => r.textContent);
const radio = (label: string, text: string) => radios(label).find((r) => r.textContent === text)!;

before(async () => {
  ({ window: w, host, react: { createElement, act } } = await installDomGlobals([
    'localStorage', 'history', 'location',
  ]));
  const tag = w.document.createElement('meta');
  tag.setAttribute('name', 'theme-color');
  w.document.head.appendChild(tag);
  ({ createRoot } = await import('react-dom/client'));
  ({ MemoryRouter } = await import('react-router'));
  prefs = await import('../web/src/state/preferences.js');
  ({ ThemeToggleButton, WidthToggleButton, AppearanceCard } = await import(
    '../web/src/components/controls/AppearanceControls.js'
  ));
  ({ ChatPane } = await import('../web/src/components/layout/ChatPane.js'));
  ({ Sidebar } = await import('../web/src/components/layout/Sidebar.js'));
  ({ SettingsModal } = await import('../web/src/components/sessions/SettingsModal.js'));
  ({ useStore } = await import('../web/src/state/store.js'));
  ({ api } = await import('../web/src/api/rest.js'));
  ({ sessionController } = await import('../web/src/state/sessionController.js'));
  sessionController.attach({ navigate: () => {}, onLock: () => {} });
});

after(() => {
  act(() => root?.unmount());
  off?.();
});

let savedSettings: Any;

beforeEach(() => {
  savedSettings = api.settings;
  w.localStorage.clear();
  act(() => {
    root?.unmount();
    root = createRoot(host);
  });
  boot(false);
});

afterEach(() => {
  api.settings = savedSettings;
  act(() => root.unmount());
  root = createRoot(host);
});

describe('ThemeToggleButton', () => {
  it('titles the theme it switches to and shows the mode label', () => {
    w.localStorage.setItem(prefs.THEME_KEY, 'dark');
    boot(false);
    mount(createElement(ThemeToggleButton));
    assert.equal(themeToggle().title, 'Switch to light theme');
    assert.equal(themeToggle().textContent, 'Light mode');
    assert.ok(themeToggle().querySelector('svg'), 'the icon is an SVG');

    click(themeToggle());
    assert.equal(themeToggle().title, 'Switch to dark theme');
    assert.equal(themeToggle().textContent, 'Dark mode');
  });

  it('has an accessible name that contains its visible text, in both themes (WCAG 2.5.3)', () => {
    for (const theme of ['dark', 'light'] as const) {
      w.localStorage.setItem(prefs.THEME_KEY, theme);
      boot(false);
      mount(createElement(ThemeToggleButton));
      const visible = themeToggle().textContent!.trim();
      assert.equal(visible, theme === 'dark' ? 'Light mode' : 'Dark mode');
      assert.ok(
        accessibleName(themeToggle()).toLowerCase().includes(visible.toLowerCase()),
        `name "${accessibleName(themeToggle())}" lacks "${visible}"`,
      );
      assert.equal(themeToggle().hasAttribute('aria-label'), false);
      assert.equal(themeToggle().querySelector('svg title'), null);
      remount();
    }
  });

  it('flips explicit light and dark, and updates the page and storage each time', () => {
    w.localStorage.setItem(prefs.THEME_KEY, 'light');
    boot(false);
    mount(createElement(ThemeToggleButton));

    click(themeToggle());
    assert.equal(prefs.usePreferences.getState().theme, 'dark');
    assert.equal(html().getAttribute('data-theme'), 'dark');
    assert.equal(stored(prefs.THEME_KEY), 'dark');
    assert.equal(metaColor(), prefs.THEME_COLORS.dark);

    click(themeToggle());
    assert.equal(prefs.usePreferences.getState().theme, 'light');
    assert.equal(html().getAttribute('data-theme'), 'light');
    assert.equal(stored(prefs.THEME_KEY), 'light');
    assert.equal(metaColor(), prefs.THEME_COLORS.light);
  });

  it('switches from the resolved theme when the preference is "system" with a dark OS', () => {
    boot(true);
    assert.equal(prefs.usePreferences.getState().theme, 'system');
    mount(createElement(ThemeToggleButton));
    assert.equal(themeToggle().title, 'Switch to light theme');

    click(themeToggle());
    const s = prefs.usePreferences.getState();
    assert.deepEqual([s.theme, s.resolved], ['light', 'light'], 'an explicit choice, not "system"');
    assert.equal(html().getAttribute('data-theme'), 'light');
    assert.equal(stored(prefs.THEME_KEY), 'light');
    assert.equal(metaColor(), prefs.THEME_COLORS.light);
  });

  it('switches from the resolved theme when the preference is "system" with a light OS', () => {
    boot(false);
    mount(createElement(ThemeToggleButton));
    assert.equal(themeToggle().title, 'Switch to dark theme');
    click(themeToggle());
    assert.equal(prefs.usePreferences.getState().theme, 'dark');
    assert.equal(html().getAttribute('data-theme'), 'dark');
  });
});

describe('WidthToggleButton', () => {
  it('sets data-width, aria-pressed and storage, and flips back', () => {
    mount(createElement(WidthToggleButton));
    assert.equal(widthToggle().getAttribute('aria-label'), 'Wide chat width');
    assert.equal(widthToggle().getAttribute('aria-pressed'), 'false');
    assert.match(widthToggle().title, /^Standard width/);
    assert.equal(html().getAttribute('data-width'), 'standard');

    click(widthToggle());
    assert.equal(html().getAttribute('data-width'), 'wide');
    assert.equal(widthToggle().getAttribute('aria-pressed'), 'true');
    assert.match(widthToggle().title, /^Wide width/);
    assert.equal(stored(prefs.WIDTH_KEY), 'wide');
    assert.equal(prefs.usePreferences.getState().width, 'wide');

    click(widthToggle());
    assert.equal(html().getAttribute('data-width'), 'standard');
    assert.equal(widthToggle().getAttribute('aria-pressed'), 'false');
    assert.equal(stored(prefs.WIDTH_KEY), 'standard');
  });

  it('keeps one button and one SVG icon in both states', () => {
    mount(createElement(WidthToggleButton));
    const before = widthToggle().innerHTML;
    click(widthToggle());
    assert.equal(host.querySelectorAll('button').length, 1);
    assert.equal(widthToggle().querySelectorAll('svg').length, 1);
    assert.notEqual(widthToggle().innerHTML, before, 'the icon swapped');
  });

  it('starts pressed when the stored width is wide', () => {
    w.localStorage.setItem(prefs.WIDTH_KEY, 'wide');
    boot(false);
    mount(createElement(WidthToggleButton));
    assert.equal(widthToggle().getAttribute('aria-pressed'), 'true');
  });
});

describe('AppearanceCard', () => {
  it('is a card titled Appearance with Theme, Chat width and Font radiogroups and the hints', () => {
    mount(createElement(AppearanceCard));
    assert.equal(host.querySelector('section[aria-label="Appearance"] .settings-card-title')?.textContent, 'Appearance');
    assert.deepEqual(radios('Theme').map((r) => r.textContent), ['Light', 'Dark', 'System']);
    assert.deepEqual(radios('Chat width').map((r) => r.textContent), ['Standard', 'Wide']);
    assert.deepEqual(radios('Font').map((r) => r.textContent), ['System', 'Rounded', 'Serif', 'Mono']);
    assert.ok(host.textContent!.includes('Wide gives code, tables and diffs more room'));
    assert.ok(host.textContent!.includes('System uses the macOS system font (San Francisco)'));
    for (const r of [...radios('Theme'), ...radios('Chat width'), ...radios('Font')]) {
      assert.equal(r.getAttribute('role'), 'radio');
    }
  });

  it('names each radio by its visible text (WCAG 2.5.3)', () => {
    mount(createElement(AppearanceCard));
    for (const r of [...radios('Theme'), ...radios('Chat width'), ...radios('Font')]) {
      assert.equal(r.hasAttribute('aria-label'), false);
      assert.equal(accessibleName(r), r.textContent!.trim());
      assert.ok(accessibleName(r).length > 0);
    }
  });

  it('shows the stored choice as the only checked radio, with one tab stop per group', () => {
    mount(createElement(AppearanceCard));
    assert.deepEqual(checkedLabels('Theme'), ['System']);
    assert.deepEqual(checkedLabels('Chat width'), ['Standard']);
    assert.deepEqual(checkedLabels('Font'), ['System']);
    assert.deepEqual(radios('Theme').map((r) => r.tabIndex), [-1, -1, 0]);
    assert.deepEqual(radios('Chat width').map((r) => r.tabIndex), [0, -1]);
    assert.deepEqual(radios('Font').map((r) => r.tabIndex), [0, -1, -1, -1]);
  });

  it('selecting each font updates the store, data-font, storage and the checked radio', () => {
    mount(createElement(AppearanceCard));
    for (const [text, pref] of [
      ['Rounded', 'rounded'],
      ['Serif', 'serif'],
      ['Mono', 'mono'],
      ['System', 'system'],
    ] as const) {
      click(radio('Font', text));
      assert.equal(prefs.usePreferences.getState().font, pref);
      assert.equal(html().getAttribute('data-font'), pref);
      assert.equal(stored(prefs.FONT_KEY), pref);
      assert.deepEqual(checkedLabels('Font'), [text]);
      assert.equal(radio('Font', text).tabIndex, 0);
    }
  });

  it('keeps the selected font across unmount and a reload from storage', () => {
    mount(createElement(AppearanceCard));
    click(radio('Font', 'Mono'));
    remount();
    mount(createElement(AppearanceCard));
    assert.deepEqual(checkedLabels('Font'), ['Mono']);

    remount();
    prefs.usePreferences.setState({ font: 'system' });
    boot(false);
    mount(createElement(AppearanceCard));
    assert.deepEqual(checkedLabels('Font'), ['Mono'], 'read back from localStorage');
    assert.equal(html().getAttribute('data-font'), 'mono');
  });

  it('selecting each theme updates the store, the page and the checked radio', () => {
    mount(createElement(AppearanceCard));
    for (const [text, pref] of [['Light', 'light'], ['Dark', 'dark'], ['System', 'system']] as const) {
      click(radio('Theme', text));
      assert.equal(prefs.usePreferences.getState().theme, pref);
      assert.equal(stored(prefs.THEME_KEY), pref);
      assert.deepEqual(checkedLabels('Theme'), [text]);
    }
    click(radio('Theme', 'Dark'));
    assert.equal(html().getAttribute('data-theme'), 'dark');
  });

  it('selecting each width updates the store, the page and the checked radio', () => {
    mount(createElement(AppearanceCard));
    click(radio('Chat width', 'Wide'));
    assert.equal(prefs.usePreferences.getState().width, 'wide');
    assert.equal(html().getAttribute('data-width'), 'wide');
    assert.equal(stored(prefs.WIDTH_KEY), 'wide');
    assert.deepEqual(checkedLabels('Chat width'), ['Wide']);
    click(radio('Chat width', 'Standard'));
    assert.equal(prefs.usePreferences.getState().width, 'standard');
    assert.deepEqual(checkedLabels('Chat width'), ['Standard']);
  });

  it('arrow keys move the selection and the focus, wrapping at the ends', () => {
    mount(createElement(AppearanceCard));
    click(radio('Theme', 'Light'));
    press(radio('Theme', 'Light'), 'ArrowRight');
    assert.deepEqual(checkedLabels('Theme'), ['Dark']);
    assert.equal(w.document.activeElement, radio('Theme', 'Dark'));
    assert.equal(prefs.usePreferences.getState().theme, 'dark');

    press(radio('Theme', 'Dark'), 'ArrowDown');
    assert.deepEqual(checkedLabels('Theme'), ['System']);
    press(radio('Theme', 'System'), 'ArrowRight');
    assert.deepEqual(checkedLabels('Theme'), ['Light'], 'wraps forward');
    press(radio('Theme', 'Light'), 'ArrowLeft');
    assert.deepEqual(checkedLabels('Theme'), ['System'], 'wraps back');
    press(radio('Theme', 'System'), 'ArrowUp');
    assert.deepEqual(checkedLabels('Theme'), ['Dark']);
    assert.deepEqual(radios('Theme').map((r) => r.tabIndex), [-1, 0, -1], 'the tab stop follows');

    press(radio('Chat width', 'Standard'), 'ArrowRight');
    assert.deepEqual(checkedLabels('Chat width'), ['Wide']);
    assert.equal(html().getAttribute('data-width'), 'wide');
    press(radio('Chat width', 'Wide'), 'ArrowRight');
    assert.deepEqual(checkedLabels('Chat width'), ['Standard']);
  });

  it('Home and End jump to the first and last option', () => {
    mount(createElement(AppearanceCard));
    press(radio('Theme', 'System'), 'Home');
    assert.deepEqual(checkedLabels('Theme'), ['Light']);
    press(radio('Theme', 'Light'), 'End');
    assert.deepEqual(checkedLabels('Theme'), ['System']);
  });

  it('Enter and Space select the focused radio; other keys do nothing', () => {
    mount(createElement(AppearanceCard));
    press(radio('Theme', 'Light'), 'Enter');
    assert.deepEqual(checkedLabels('Theme'), ['Light']);
    press(radio('Theme', 'Dark'), ' ');
    assert.deepEqual(checkedLabels('Theme'), ['Dark']);
    press(radio('Theme', 'Light'), 'a');
    assert.deepEqual(checkedLabels('Theme'), ['Dark']);
  });

  it('keeps the choice across unmount and remount, and across a reload from storage', () => {
    mount(createElement(AppearanceCard));
    click(radio('Theme', 'Dark'));
    click(radio('Chat width', 'Wide'));
    click(radio('Font', 'Serif'));
    remount();
    mount(createElement(AppearanceCard));
    assert.deepEqual(checkedLabels('Theme'), ['Dark']);
    assert.deepEqual(checkedLabels('Chat width'), ['Wide']);
    assert.deepEqual(checkedLabels('Font'), ['Serif']);

    remount();
    prefs.usePreferences.setState({ theme: 'system', width: 'standard', font: 'system' });
    boot(false);
    mount(createElement(AppearanceCard));
    assert.deepEqual(checkedLabels('Theme'), ['Dark'], 'read back from localStorage');
    assert.deepEqual(checkedLabels('Chat width'), ['Wide']);
    assert.deepEqual(checkedLabels('Font'), ['Serif']);
  });
});

describe('where the controls render', () => {
  const pane = (isDraft: boolean) =>
    mount(createElement(ChatPane, { isDraft, navOpen: true, onToggleNav: () => {} }));

  beforeEach(() => {
    useStore.getState().clearActive();
    useStore.setState({ projects: [], projectsLoaded: true, draftProjectId: null, loadingChatId: null });
  });

  it('ChatPane shows the width toggle for an open chat, before reload and the file tree', () => {
    act(() => {
      useStore.setState({ activeId: 'c1', chatId: 'c1' });
    });
    pane(false);
    assert.equal(host.querySelectorAll('button.width-toggle').length, 1);
    const head = [...host.querySelectorAll('.chat-head > *')].map((e) => e.className);
    const at = (needle: string) => head.findIndex((c) => String(c).includes(needle));
    assert.ok(at('width-toggle') > at('chat-title'));
    assert.ok(at('width-toggle') < at('chat-reload'));
    assert.ok(at('chat-reload') < at('ftree-toggle'), 'reload and file tree keep their order');
    assert.ok(host.querySelector('button[aria-label="Reload session"]'));
    assert.ok(host.querySelector('button[aria-label="Toggle file tree"]'));
    click(widthToggle());
    assert.equal(html().getAttribute('data-width'), 'wide');
  });

  it('ChatPane shows the width toggle on a draft, as the only control after the menu button', () => {
    useStore.getState().newChatId();
    pane(true);
    assert.equal(host.querySelectorAll('button.width-toggle').length, 1);
    const head = [...host.querySelectorAll('.chat-head > *')].map((e) => e.className);
    assert.deepEqual(head, ['navbtn', 'chat-rail', 'chat-head-btn width-toggle']);
  });

  it('the sidebar rail footer holds the theme item once, after Settings', () => {
    act(() => {
      root.render(
        createElement(
          MemoryRouter,
          null,
          createElement(Sidebar, {
            sessions: [] as ChatSummary[],
            activeId: null,
            loadingId: null,
            onOpen: () => {},
            onPrefetch: () => {},
            onNew: () => {},
            onViewAll: () => {},
            onDelete: () => {},
            onRename: () => {},
            onPin: () => {},
            onLock: () => {},
          }),
        ),
      );
    });
    assert.equal(host.querySelectorAll('.theme-toggle').length, 1);
    const items = [...host.querySelectorAll('.sidebar-foot > button')].map((b) => b.getAttribute('aria-label'));
    assert.equal(items.length, 2);
    assert.equal(items[0], 'Settings');
    assert.match(items[1]!, /^(Light|Dark) mode$/);
    const toggle = host.querySelector('.sidebar-foot .theme-toggle')!;
    assert.ok(toggle.classList.contains('snav-item'));
    assert.ok(toggle.classList.contains('rail-item'), 'the rail variant is icon-only');
    assert.equal(toggle.textContent?.trim(), '');
    assert.match(toggle.getAttribute('title') ?? '', /^Switch to (light|dark) theme$/);
    assert.equal(host.querySelector('nav.sidebar-nav .theme-toggle'), null, 'no longer in the top nav');
  });
});

describe('Settings modal, General tab', () => {
  const modal = () => w.document.body.querySelector('.settings-modal') as HTMLElement;
  const cards = () => [...modal().querySelectorAll('section.settings-card')].map((c) => c.getAttribute('aria-label'));
  const open = () => mount(createElement(SettingsModal, { onClose: () => {}, onLock: () => {} }));

  it('shows the Appearance card first, above the defaults', async () => {
    api.settings = () => new Promise(() => {});
    open();
    assert.deepEqual(cards(), ['Appearance', 'Agent office', 'Defaults for new chats', 'Notifications']);
    assert.ok(modal().querySelector('[role="radiogroup"][aria-label="Theme"]'));
  });

  it('keeps kiro\u2019s-own-defaults note under the Defaults card, not between the cards', () => {
    api.settings = () => new Promise(() => {});
    open();
    const kids = [...modal().querySelector('.settings-stack')!.children].map((c) =>
      c.matches('section.settings-card') ? `card:${c.getAttribute('aria-label')}` : c.className,
    );
    assert.deepEqual(kids, ['card:Appearance', 'card:Agent office', 'card:Defaults for new chats', 'settings-note', 'card:Notifications']);
    assert.match(modal().querySelector('.settings-stack > .settings-note')!.textContent!, /kiro.s own defaults/);
  });

  it('still renders and works when the settings request fails', async () => {
    api.settings = () => Promise.reject(new Error('server down'));
    open();
    await waitFor('the error', () => modal().querySelector('.settings-error') !== null);
    assert.equal(modal().querySelector('.settings-error')?.textContent, 'server down');
    assert.deepEqual(cards(), ['Appearance', 'Agent office', 'Defaults for new chats', 'Notifications']);

    const wide = [...modal().querySelectorAll('[role="radiogroup"][aria-label="Chat width"] [role="radio"]')].find(
      (r) => r.textContent === 'Wide',
    )!;
    click(wide);
    assert.equal(html().getAttribute('data-width'), 'wide');
    assert.equal(wide.getAttribute('aria-checked'), 'true');
  });
});
