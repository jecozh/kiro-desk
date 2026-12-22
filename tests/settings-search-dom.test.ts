// Settings search and scope labels, rendered in jsdom against the real SettingsModal.
// jsdom applies no stylesheet and measures nothing, so this proves markup and wiring, not
// the fixed dialog geometry or paint.

import { describe, it, before, beforeEach, afterEach, after } from 'node:test';
import assert from 'node:assert/strict';
import { installDomGlobals } from './helpers.js';

type Any = any;

let createElement: Any;
let act: Any;
let createRoot: Any;
let SettingsModal: Any;
let useStore: Any;
let api: Any;
let sessionController: Any;
let root: Any;
let host: HTMLElement;
let w: Any;

let savedSettings: Any;
let savedTools: Any;
let savedDevices: Any;
let savedPushConfig: Any;

const sampleSettings = {
  defaultAgentId: 'kiro-desk',
  server: {
    version: '1.2.3',
    kiroVersion: 'kiro-cli 3.1.0',
    kiroBin: '/bin/kiro-cli',
    host: '0.0.0.0',
    port: 4319,
    authEnabled: true,
    fileRoot: '/work',
    defaultCwd: '/work',
    dataDir: '/data',
    configFile: '/data/config.json',
    maxLiveSessions: 6,
    liveSessions: 1,
    uptimeMs: 90_000,
  },
};

const sampleTools = {
  mcpServers: [
    { name: 'figma', command: 'npx', args: ['-y', 'figma'], envKeys: ['FIGMA_API_KEY'], disabled: false },
  ],
  skills: [{ name: 'grilling', description: 'Grill the user.', path: '/k/skills/grilling/SKILL.md' }],
};

const sampleDevices = {
  devices: [
    { id: 'd1', current: true, userAgent: 'Mozilla/5.0 (X11; Linux x86_64) Chrome/156', createdAt: '', lastSeenAt: new Date().toISOString() },
    { id: 'd2', current: false, userAgent: 'Mozilla/5.0 (iPhone) Safari/1', createdAt: '', lastSeenAt: new Date().toISOString() },
  ],
};

const desktopSnapshot = {
  lanAccess: false,
  lanPort: 4319,
  lanUrls: [] as string[],
  openAtLogin: false,
  canSetOpenAtLogin: true,
  appVersion: '1.2.3',
  confirmOnQuit: false,
  closeToTray: true,
  notifications: true,
};

const modal = () => w.document.body.querySelector('.settings-modal') as HTMLElement;
const searchInput = () => modal().querySelector('input[aria-label="Search settings"]') as HTMLInputElement;
const cardLabels = () => [...modal().querySelectorAll('section.settings-card')].map((c) => c.getAttribute('aria-label'));
const scopeOf = (label: string) =>
  modal().querySelector(`section.settings-card[aria-label="${label}"] .settings-scope`)?.textContent ?? null;
const marks = () => [...modal().querySelectorAll('mark.search-mark')].map((m) => m.textContent);

const click = (el: Element) =>
  act(() => {
    el.dispatchEvent(new w.MouseEvent('click', { bubbles: true }));
  });

const typeInto = (input: HTMLInputElement, text: string) =>
  act(() => {
    Object.getOwnPropertyDescriptor(w.HTMLInputElement.prototype, 'value')!.set!.call(input, text);
    input.dispatchEvent(new w.Event('input', { bubbles: true }));
  });

const flush = () =>
  act(async () => {
    await new Promise((r) => setTimeout(r, 0));
  });

const pressEscape = async () => {
  act(() => {
    w.document.dispatchEvent(new w.KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
  });
  await flush();
};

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

const open = async (onClose: () => void = () => {}) => {
  act(() => {
    root.render(createElement(SettingsModal, { onClose, onLock: () => {} }));
  });
  await flush();
};

const type = async (text: string) => {
  typeInto(searchInput(), text);
  await flush();
};

const tab = (name: string) =>
  [...modal().querySelectorAll('[role="tab"]')].find((t) => t.textContent === name) as HTMLButtonElement;

before(async () => {
  ({ window: w, host, react: { createElement, act } } = await installDomGlobals([
    'localStorage',
    'history',
    'location',
  ]));
  ({ createRoot } = await import('react-dom/client'));
  ({ SettingsModal } = await import('../web/src/components/sessions/SettingsModal.js'));
  ({ useStore } = await import('../web/src/state/store.js'));
  ({ api } = await import('../web/src/api/rest.js'));
  ({ sessionController } = await import('../web/src/state/sessionController.js'));
  sessionController.attach({ navigate: () => {}, onLock: () => {} });
});

beforeEach(() => {
  savedSettings = api.settings;
  savedTools = api.tools;
  savedDevices = api.devices;
  savedPushConfig = api.pushConfig;
  api.settings = async () => sampleSettings;
  api.tools = async () => sampleTools;
  api.devices = async () => sampleDevices;
  api.pushConfig = async () => ({ supported: false, publicKey: '', subscribed: false });
  useStore.setState({ models: [], agents: [] });
  act(() => {
    root?.unmount();
    root = createRoot(host);
  });
});

afterEach(() => {
  api.settings = savedSettings;
  api.tools = savedTools;
  api.devices = savedDevices;
  api.pushConfig = savedPushConfig;
  delete w.kiroDesktop;
  act(() => root?.unmount());
  root = undefined;
});

after(() => {
  act(() => root?.unmount());
});

describe('Settings search', () => {
  it('filters cards across every tab by title and helper text and marks the match', async () => {
    await open();
    // Start on Tools, then search: matches from General appear all the same.
    click(tab('Tools'));
    await flush();
    await waitFor('Tools cards', () => cardLabels().join('|') === 'MCP servers|Skills');

    await type('theme');
    assert.deepEqual(cardLabels(), ['Appearance']);
    assert.deepEqual(marks().map((m) => m.toLowerCase()), ['theme']);

    await type('TOKEN');
    assert.deepEqual(cardLabels(), [], 'no token setting exists without the desktop bridge');

    await type('office');
    assert.deepEqual(cardLabels(), ['Agent office']);
    assert.ok(marks().some((m) => m.toLowerCase() === 'office'));

    // A word only in helper text still finds the card and is marked there.
    await type('sidebar');
    assert.deepEqual(cardLabels(), ['Agent office']);
    assert.ok(marks().some((m) => m.toLowerCase() === 'sidebar'));

    await type('mcp');
    await waitFor('MCP card', () => cardLabels().includes('MCP servers'));
    assert.deepEqual(cardLabels(), ['MCP servers']);

    await type('file access root');
    await waitFor('Folders card', () => cardLabels().includes('Folders'));
    assert.deepEqual(cardLabels(), ['Folders'], 'matching every word finds the About card');
    assert.deepEqual(marks().map((m) => m.toLowerCase()), ['file', 'access', 'root', 'file']);

    await type('devices');
    await waitFor('devices card', () => cardLabels().includes('Logged-in devices'));
    assert.deepEqual(cardLabels(), ['Defaults for new chats', 'MCP servers', 'Skills', 'Logged-in devices']);
    assert.ok(marks().length > 0);
  });

  it('finds desktop access-token settings by "token" and labels the card this device', async () => {
    w.kiroDesktop = {
      isDesktop: true,
      platform: 'darwin',
      pickDirectory: async () => null,
      openExternal: async () => true,
      getServerInfo: async () => ({ url: 'http://127.0.0.1:4319' }),
      getDesktopSettings: async () => ({ ...desktopSnapshot, lanUrls: [...desktopSnapshot.lanUrls] }),
    };
    await open();
    await waitFor('desktop card loaded', () => modal().textContent!.includes('Allow LAN access'));

    await type('token');
    assert.deepEqual(cardLabels(), ['Desktop']);
    await waitFor('token marked', () => marks().some((m) => m.toLowerCase() === 'token'));
    assert.deepEqual(marks().map((m) => m.toLowerCase()), ['token']);
    assert.equal(scopeOf('Desktop'), 'this device');
  });

  it('finds native notification settings in the Desktop card on desktop', async () => {
    w.kiroDesktop = {
      isDesktop: true,
      platform: 'darwin',
      pickDirectory: async () => null,
      openExternal: async () => true,
      getServerInfo: async () => ({ url: 'http://127.0.0.1:4319' }),
      getDesktopSettings: async () => ({ ...desktopSnapshot, lanUrls: [...desktopSnapshot.lanUrls] }),
      getNotificationStatus: async () => ({ enabled: true, permission: 'granted' }),
    };
    await open();
    await waitFor('desktop card loaded', () => modal().textContent!.includes('Allow LAN access'));

    await type('notifications');
    assert.deepEqual(cardLabels(), ['Desktop']);
    await waitFor(
      'notification controls shown',
      () => modal().textContent!.includes('Notification permission') && modal().textContent!.includes('Send test'),
    );
    assert.ok(marks().some((m) => m.toLowerCase() === 'notifications'));
    assert.equal(modal().querySelector('section.settings-card[aria-label="Notifications"]'), null);
  });

  it('shows a plain empty state when nothing matches, and recovers on the next query', async () => {
    await open();
    await type('zzzz');
    assert.deepEqual(cardLabels(), []);
    assert.equal(modal().querySelector('.settings-search-empty')?.textContent, 'No settings match');

    await type('theme');
    assert.deepEqual(cardLabels(), ['Appearance']);
    assert.equal(modal().querySelector('.settings-search-empty'), null);

    await type('zzzz');
    assert.deepEqual(cardLabels(), []);
    assert.equal(modal().querySelector('.settings-search-empty')?.textContent, 'No settings match');
  });

  it('clears on Escape, refocuses the field, keeps the dialog, and closes on the next Escape', async () => {
    let closed = 0;
    await open(() => {
      closed++;
    });
    await type('theme');
    assert.deepEqual(cardLabels(), ['Appearance']);
    assert.notEqual(w.document.activeElement, searchInput(), 'typing alone does not move focus');

    await pressEscape();
    assert.equal(closed, 0, 'the first Escape clears the search instead of closing');
    assert.equal(searchInput().value, '');
    assert.equal(w.document.activeElement, searchInput(), 'focus returns to the search field');
    assert.ok(modal().querySelector('section[aria-label="Appearance"]'));
    assert.deepEqual(cardLabels(), ['Appearance', 'Agent office', 'Defaults for new chats', 'Notifications']);

    await pressEscape();
    assert.equal(closed, 1, 'an empty search lets Escape close the dialog');
  });

  it('keeps the search field in the fixed header slot and clears the search when a tab is picked', async () => {
    await open();
    const field = searchInput();
    assert.ok(field.closest('.devices-head'), 'the search lives in the dialog header');
    assert.equal(field.getAttribute('type'), 'search');
    assert.equal(field.getAttribute('placeholder'), 'Search settings');
    assert.ok(modal().querySelector('.settings-body .settings-pane'), 'the body and pane are still there');

    typeInto(field, 'office');
    await flush();
    await flush();
    assert.deepEqual(cardLabels(), ['Agent office']);
    click(tab('Tools'));
    await flush();
    assert.equal(searchInput().value, '');
    await waitFor('Tools cards', () => cardLabels().join('|') === 'MCP servers|Skills');
    await flush();
    await flush();
  });
});

describe('Settings account pane in the desktop app', () => {
  it('hides logged-in devices and keeps the Lock this app card', async () => {
    w.kiroDesktop = {
      isDesktop: true,
      platform: 'darwin',
      pickDirectory: async () => null,
      openExternal: async () => true,
      getServerInfo: async () => ({ url: 'http://127.0.0.1:4319' }),
      getDesktopSettings: async () => ({ ...desktopSnapshot, lanUrls: [...desktopSnapshot.lanUrls] }),
    };
    await open();
    click(tab('Account'));
    await flush();
    await waitFor('Lock this app card', () =>
      modal().querySelector('section.settings-card[aria-label="This browser"]') !== null,
    );
    assert.deepEqual(cardLabels(), ['This browser']);
    assert.equal(modal().querySelector('section.settings-card[aria-label="Logged-in devices"]'), null);
    assert.ok(modal().textContent!.includes('Lock this app'));
    assert.ok(!modal().textContent!.includes('Logged-in devices'));

    await type('logged-in devices');
    assert.deepEqual(cardLabels(), []);
    assert.equal(modal().querySelector('.settings-search-empty')?.textContent, 'No settings match');

    await type('devices');
    await waitFor('device-scoped cards', () => cardLabels().includes('MCP servers'));
    assert.ok(!cardLabels().includes('Logged-in devices'));
  });
});

describe('Settings scope labels', () => {
  it('separates all devices, this browser and the defaults for new chats', async () => {
    await open();
    assert.equal(scopeOf('Appearance'), 'this browser');
    assert.equal(scopeOf('Agent office'), 'this browser');
    assert.equal(scopeOf('Defaults for new chats'), 'all devices');
    assert.match(
      modal().querySelector('section.settings-card[aria-label="Defaults for new chats"]')?.textContent ?? '',
      /Defaults for new chats/,
    );
    assert.equal(scopeOf('Notifications'), 'this browser');

    click(tab('Tools'));
    await flush();
    await waitFor('Tools cards', () => cardLabels().join('|') === 'MCP servers|Skills');
    assert.equal(scopeOf('MCP servers'), 'all devices');
    assert.equal(scopeOf('Skills'), 'all devices');

    click(tab('Account'));
    await flush();
    await waitFor('devices card', () => scopeOf('Logged-in devices') === 'all devices');
    assert.equal(scopeOf('Logged-in devices'), 'all devices');
    assert.ok(modal().querySelector('section.settings-card[aria-label="This browser"]'));
  });
});
