// Desktop renderer bridge helpers and native OS folder picker integration inside
// ProjectSheet and ChangeFolderSheet. Rendered in jsdom with stubbed window.kiroDesktop
// and REST API calls so everything runs headless without Electron.

import { describe, it, before, beforeEach, after } from 'node:test';
import assert from 'node:assert/strict';
import type { DirListing, ProjectSummary } from '@kiro-desk/shared';
import { installDomGlobals } from './helpers.js';

type Any = any;

let createElement: Any;
let act: Any;
let createRoot: Any;
let desktop: typeof import('../web/src/util/desktop.js');
let ProjectSheet: Any;
let ChangeFolderSheet: Any;
let SettingsModal: Any;
let api: Any;
let root: Any;
let host: HTMLElement;
let w: Any;
let origListDirs: Any;
let origCreateProject: Any;
let origSetChatCwd: Any;
let origSettings: Any;
let origPushConfig: Any;
let origWindowOpen: Any;
let origClipboard: Any;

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

const clickAsync = (el: Element) =>
  act(async () => {
    el.dispatchEvent(new w.MouseEvent('click', { bubbles: true }));
  });

const stubListDirs = () => {
  api.listDirs = async (q: string): Promise<DirListing> => {
    const clean = q.length > 1 ? q.replace(/\/+$/, '') : q;
    const dir = clean || '/';
    return {
      dir,
      entries: [],
      target: dir,
      targetKind: 'directory',
    } as DirListing;
  };
};

before(async () => {
  ({ window: w, host, react: { createElement, act } } = await installDomGlobals(['localStorage']));
  ({ createRoot } = await import('react-dom/client'));
  desktop = await import('../web/src/util/desktop.js');
  ({ ProjectSheet } = await import('../web/src/components/sessions/ProjectSheet.js'));
  ({ ChangeFolderSheet } = await import('../web/src/components/sessions/ChangeFolderSheet.js'));
  ({ SettingsModal } = await import('../web/src/components/sessions/SettingsModal.js'));
  ({ api } = await import('../web/src/api/rest.js'));

  origListDirs = api.listDirs;
  origCreateProject = api.createProject;
  origSetChatCwd = api.setChatCwd;
  origSettings = api.settings;
  origPushConfig = api.pushConfig;
  origWindowOpen = w.open;
  origClipboard = Object.getOwnPropertyDescriptor(w.navigator, 'clipboard');
});

after(() => {
  act(() => root?.unmount());
  delete w.kiroDesktop;
  api.listDirs = origListDirs;
  api.createProject = origCreateProject;
  api.setChatCwd = origSetChatCwd;
  api.settings = origSettings;
  api.pushConfig = origPushConfig;
  w.open = origWindowOpen;
  if (origClipboard) {
    Object.defineProperty(w.navigator, 'clipboard', origClipboard);
  } else {
    delete w.navigator.clipboard;
  }
});

beforeEach(() => {
  delete w.kiroDesktop;
  stubListDirs();
  api.createProject = origCreateProject;
  api.setChatCwd = origSetChatCwd;
  api.settings = origSettings;
  api.pushConfig = origPushConfig;
  w.open = origWindowOpen;
  if (origClipboard) {
    Object.defineProperty(w.navigator, 'clipboard', origClipboard);
  } else {
    delete w.navigator.clipboard;
  }
  act(() => {
    root?.unmount();
    root = createRoot(host);
  });
});

describe('web/src/util/desktop bridge helpers', () => {
  it('returns safe fallbacks when window.kiroDesktop is absent', async () => {
    const opened: unknown[][] = [];
    w.open = (...args: unknown[]) => {
      opened.push(args);
      return null;
    };

    assert.equal(desktop.isDesktop(), false);
    assert.equal(desktop.isMacDesktop(), false);
    assert.equal(await desktop.pickDirectory(), null);
    assert.equal(await desktop.getDesktopServerInfo(), null);
    assert.equal(await desktop.getDesktopSettings(), null);
    assert.equal(await desktop.setOpenAtLogin(true), null);
    assert.equal(await desktop.setLanAccess(true), null);
    assert.deepEqual(await desktop.copyLanToken(), { ok: false });

    await desktop.openExternal('https://example.com');
    assert.deepEqual(opened, [['https://example.com', '_blank', 'noopener,noreferrer']]);
  });

  it('returns safe fallbacks when desktop bridge omits newer settings methods', async () => {
    w.kiroDesktop = {
      isDesktop: true,
      platform: 'darwin',
      pickDirectory: async () => null,
      openExternal: async () => true,
      getServerInfo: async () => ({ url: 'http://127.0.0.1:4319' }),
    };

    assert.equal(await desktop.getDesktopSettings(), null);
    assert.equal(await desktop.setOpenAtLogin(true), null);
    assert.equal(await desktop.setLanAccess(true), null);
    assert.deepEqual(await desktop.copyLanToken(), { ok: false });
  });

  it('delegates to window.kiroDesktop on macOS and non-macOS platforms', async () => {
    const externalCalls: string[] = [];
    w.kiroDesktop = {
      isDesktop: true,
      platform: 'darwin',
      pickDirectory: async () => '/Users/dev/project',
      openExternal: async (url: string) => {
        externalCalls.push(url);
        return true;
      },
      getServerInfo: async () => ({
        url: 'http://127.0.0.1:4319',
        lanUrl: 'http://192.168.1.10:4319',
      }),
    };

    assert.equal(desktop.isDesktop(), true);
    assert.equal(desktop.isMacDesktop(), true);
    assert.equal(await desktop.pickDirectory(), '/Users/dev/project');
    await desktop.openExternal('https://kiro.dev');
    assert.deepEqual(externalCalls, ['https://kiro.dev']);
    assert.deepEqual(await desktop.getDesktopServerInfo(), {
      url: 'http://127.0.0.1:4319',
      lanUrl: 'http://192.168.1.10:4319',
    });

    w.kiroDesktop = { ...w.kiroDesktop, platform: 'linux' };
    assert.equal(desktop.isDesktop(), true);
    assert.equal(desktop.isMacDesktop(), false);

    w.kiroDesktop = { ...w.kiroDesktop, isDesktop: false, platform: 'darwin' };
    assert.equal(desktop.isDesktop(), false);
    assert.equal(desktop.isMacDesktop(), false);
  });
});

describe('ProjectSheet native folder picker integration', () => {
  const browseBtn = () =>
    w.document.querySelector('.sheet .sheet-browse-btn') as HTMLButtonElement | null;
  const nameInput = () =>
    w.document.querySelector('.sheet .sheet-field input') as HTMLInputElement;
  const submitBtn = () =>
    w.document.querySelector('.sheet .sheet-actions .btn-primary') as HTMLButtonElement;
  const crumbTexts = () =>
    [...w.document.querySelectorAll('.sheet .dirpick-crumb:not(.dirpick-more)')].map(
      (el) => el.textContent,
    );

  it('does not render the Browse button in regular web browsers', async () => {
    await act(async () => {
      root.render(createElement(ProjectSheet, { onAdded: () => {}, onClose: () => {} }));
    });
    assert.equal(browseBtn(), null);
  });

  it('renders Browse… in desktop mode, updates path and derives project name on pick', async () => {
    let pickCalls = 0;
    let nextPick: string | null = '/work/alpha-app';
    w.kiroDesktop = {
      isDesktop: true,
      platform: 'darwin',
      pickDirectory: async () => {
        pickCalls++;
        return nextPick;
      },
      openExternal: async () => true,
      getServerInfo: async () => ({ url: 'http://127.0.0.1:4319' }),
    };

    const created: Array<{ cwd: string; name?: string }> = [];
    const added: ProjectSummary[] = [];
    api.createProject = async (req: { cwd: string; name?: string }) => {
      created.push(req);
      return {
        projectId: 'p-desktop',
        name: req.name ?? 'alpha-app',
        cwd: req.cwd,
        createdAt: '',
        lastUsedAt: '',
      };
    };

    await act(async () => {
      root.render(
        createElement(ProjectSheet, {
          onAdded: (p: ProjectSummary) => added.push(p),
          onClose: () => {},
        }),
      );
    });

    const btn = browseBtn();
    assert.ok(btn, 'Browse button should render in desktop mode');
    assert.equal(btn.getAttribute('type'), 'button');
    assert.equal(btn.textContent, 'Browse…');

    await clickAsync(btn);
    assert.equal(pickCalls, 1);
    assert.equal(nameInput().value, 'alpha-app');
    assert.equal(submitBtn().disabled, false);
    assert.deepEqual(crumbTexts(), ['/', 'work', 'alpha-app']);

    // Cancelled pick leaves existing selection intact.
    nextPick = null;
    await clickAsync(btn);
    assert.equal(pickCalls, 2);
    assert.equal(nameInput().value, 'alpha-app');
    assert.deepEqual(crumbTexts(), ['/', 'work', 'alpha-app']);

    await clickAsync(submitBtn());
    await waitFor('project added', () => added.length === 1);
    assert.deepEqual(created, [{ cwd: '/work/alpha-app', name: 'alpha-app' }]);
  });
});

describe('ChangeFolderSheet native folder picker integration', () => {
  const browseBtn = () =>
    host.querySelector('.sheet .sheet-browse-btn') as HTMLButtonElement | null;
  const submitBtn = () =>
    host.querySelector('.sheet .sheet-actions .btn-primary') as HTMLButtonElement;
  const crumbTexts = () =>
    [...host.querySelectorAll('.sheet .dirpick-crumb:not(.dirpick-more)')].map(
      (el) => el.textContent,
    );

  it('does not render the Browse button in regular web browsers', async () => {
    await act(async () => {
      root.render(
        createElement(ChangeFolderSheet, {
          chatId: 'c1',
          currentCwd: '/work/old',
          onChanged: () => {},
          onClose: () => {},
        }),
      );
    });
    assert.equal(browseBtn(), null);
  });

  it('renders Browse… in desktop mode, updates folder path and submits new cwd', async () => {
    let pickCalls = 0;
    let nextPick: string | null = '/work/moved-repo';
    w.kiroDesktop = {
      isDesktop: true,
      platform: 'win32',
      pickDirectory: async () => {
        pickCalls++;
        return nextPick;
      },
      openExternal: async () => true,
      getServerInfo: async () => ({ url: 'http://127.0.0.1:4319' }),
    };

    const setCwdCalls: Array<{ chatId: string; cwd: string }> = [];
    const changed: string[] = [];
    api.setChatCwd = async (chatId: string, cwd: string) => {
      setCwdCalls.push({ chatId, cwd });
      return { cwd };
    };

    await act(async () => {
      root.render(
        createElement(ChangeFolderSheet, {
          chatId: 'chat-42',
          currentCwd: '/work/old',
          onChanged: (cwd: string) => changed.push(cwd),
          onClose: () => {},
        }),
      );
    });

    const btn = browseBtn();
    assert.ok(btn, 'Browse button should render in desktop mode');
    assert.equal(btn.getAttribute('type'), 'button');
    assert.equal(btn.textContent, 'Browse…');
    assert.deepEqual(crumbTexts(), ['/', 'work', 'old']);

    await clickAsync(btn);
    assert.equal(pickCalls, 1);
    assert.deepEqual(crumbTexts(), ['/', 'work', 'moved-repo']);

    // Cancelled pick leaves selected folder unchanged.
    nextPick = null;
    await clickAsync(btn);
    assert.equal(pickCalls, 2);
    assert.deepEqual(crumbTexts(), ['/', 'work', 'moved-repo']);

    await clickAsync(submitBtn());
    await waitFor('folder change submitted', () => changed.length === 1);
    assert.deepEqual(setCwdCalls, [{ chatId: 'chat-42', cwd: '/work/moved-repo' }]);
    assert.deepEqual(changed, ['/work/moved-repo']);
  });
});

describe('SettingsModal DesktopCard integration', () => {
  const modal = () => w.document.body.querySelector('.settings-modal') as HTMLElement;
  const cardLabels = () =>
    [...modal().querySelectorAll('section.settings-card')].map((c) => c.getAttribute('aria-label'));
  const desktopCard = () =>
    modal().querySelector('section.settings-card[aria-label="Desktop"]') as HTMLElement | null;
  const switchByLabel = (label: string) =>
    desktopCard()?.querySelector(`button[role="switch"][aria-label="${label}"]`) as
      | HTMLButtonElement
      | null;
  const openSettings = () =>
    act(async () => {
      root.render(createElement(SettingsModal, { onClose: () => {}, onLock: () => {} }));
    });

  beforeEach(() => {
    api.settings = () => new Promise(() => {});
    api.pushConfig = async () => ({ supported: false, publicKey: '', subscribed: false });
  });

  it('does not render DesktopCard when window.kiroDesktop is absent', async () => {
    await openSettings();
    assert.equal(desktopCard(), null);
    assert.deepEqual(cardLabels(), ['Appearance', 'Defaults for new chats', 'Notifications']);
  });

  it('toggles Launch at login, toggles Allow LAN access, lists URLs, and copies URL & token', async () => {
    let state = {
      lanAccess: false,
      lanPort: 4319,
      lanUrls: [] as string[],
      openAtLogin: false,
      canSetOpenAtLogin: true,
      appVersion: '1.2.3',
    };
    const openAtLoginCalls: boolean[] = [];
    const lanAccessCalls: boolean[] = [];
    let copyTokenCalls = 0;
    const copiedTexts: string[] = [];

    Object.defineProperty(w.navigator, 'clipboard', {
      configurable: true,
      value: {
        writeText: async (text: string) => {
          copiedTexts.push(text);
        },
      },
    });

    w.kiroDesktop = {
      isDesktop: true,
      platform: 'darwin',
      pickDirectory: async () => null,
      openExternal: async () => true,
      getServerInfo: async () => ({ url: 'http://127.0.0.1:4319' }),
      getDesktopSettings: async () => ({ ...state, lanUrls: [...state.lanUrls] }),
      setOpenAtLogin: async (enabled: boolean) => {
        openAtLoginCalls.push(enabled);
        state = { ...state, openAtLogin: enabled };
        return { ...state, lanUrls: [...state.lanUrls] };
      },
      setLanAccess: async (enabled: boolean) => {
        lanAccessCalls.push(enabled);
        state = {
          ...state,
          lanAccess: enabled,
          lanUrls: enabled ? ['http://192.168.1.42:4319'] : [],
        };
        return { ok: true, settings: { ...state, lanUrls: [...state.lanUrls] } };
      },
      copyLanToken: async () => {
        copyTokenCalls++;
        return { ok: true };
      },
    };

    await openSettings();
    await waitFor('desktop switches', () => switchByLabel('Launch at login') !== null);

    assert.deepEqual(cardLabels(), [
      'Appearance',
      'Defaults for new chats',
      'Notifications',
      'Desktop',
    ]);
    const loginSwitch = switchByLabel('Launch at login')!;
    const lanSwitch = switchByLabel('Allow LAN access')!;
    assert.equal(loginSwitch.getAttribute('aria-checked'), 'false');
    assert.equal(lanSwitch.getAttribute('aria-checked'), 'false');
    assert.equal(desktopCard()!.querySelector('.desktop-lan-box'), null);

    await clickAsync(loginSwitch);
    await waitFor('openAtLogin enabled', () => switchByLabel('Launch at login')?.getAttribute('aria-checked') === 'true');
    assert.deepEqual(openAtLoginCalls, [true]);

    await clickAsync(lanSwitch);
    await waitFor('lanAccess enabled', () => switchByLabel('Allow LAN access')?.getAttribute('aria-checked') === 'true');
    assert.deepEqual(lanAccessCalls, [true]);

    const lanUrl = desktopCard()!.querySelector('.desktop-lan-url');
    assert.equal(lanUrl?.textContent, 'http://192.168.1.42:4319');

    const buttons = [...desktopCard()!.querySelectorAll('.desktop-lan-box button')] as HTMLButtonElement[];
    const copyUrlBtn = buttons.find((b) => b.textContent === 'Copy URL')!;
    const copyTokenBtn = buttons.find((b) => b.textContent === 'Copy access token')!;
    assert.ok(copyUrlBtn);
    assert.ok(copyTokenBtn);

    await clickAsync(copyUrlBtn);
    assert.deepEqual(copiedTexts, ['http://192.168.1.42:4319']);
    assert.equal(desktopCard()!.querySelector('.desktop-status')?.textContent, 'Copied URL');

    await clickAsync(copyTokenBtn);
    assert.equal(copyTokenCalls, 1);
    assert.equal(desktopCard()!.querySelector('.desktop-status')?.textContent, 'Copied access token');
  });

  it('displays inline alert and preserves switch state when setLanAccess returns an error', async () => {
    const state = {
      lanAccess: false,
      lanPort: 4319,
      lanUrls: [] as string[],
      openAtLogin: false,
      canSetOpenAtLogin: true,
      appVersion: '1.2.3',
    };

    w.kiroDesktop = {
      isDesktop: true,
      platform: 'darwin',
      pickDirectory: async () => null,
      openExternal: async () => true,
      getServerInfo: async () => ({ url: 'http://127.0.0.1:4319' }),
      getDesktopSettings: async () => ({ ...state }),
      setOpenAtLogin: async () => ({ ...state }),
      setLanAccess: async () => ({
        ok: false,
        error: 'Wait for running tasks to finish before changing LAN access.',
        settings: { ...state },
      }),
      copyLanToken: async () => ({ ok: false }),
    };

    await openSettings();
    await waitFor('Allow LAN access switch', () => switchByLabel('Allow LAN access') !== null);

    await clickAsync(switchByLabel('Allow LAN access')!);
    await waitFor('desktop error alert', () => desktopCard()?.querySelector('[role="alert"]') !== null);

    const alertEl = desktopCard()!.querySelector('[role="alert"]')!;
    assert.equal(alertEl.textContent, 'Wait for running tasks to finish before changing LAN access.');
    assert.equal(switchByLabel('Allow LAN access')!.getAttribute('aria-checked'), 'false');
    assert.equal(desktopCard()!.querySelector('.desktop-lan-box'), null);
  });

  it('hides Launch at login row when canSetOpenAtLogin is false (Linux)', async () => {
    const state = {
      lanAccess: false,
      lanPort: 4319,
      lanUrls: [] as string[],
      openAtLogin: false,
      canSetOpenAtLogin: false,
      appVersion: '1.2.3',
    };

    w.kiroDesktop = {
      isDesktop: true,
      platform: 'linux',
      pickDirectory: async () => null,
      openExternal: async () => true,
      getServerInfo: async () => ({ url: 'http://127.0.0.1:4319' }),
      getDesktopSettings: async () => ({ ...state }),
      setOpenAtLogin: async () => ({ ...state }),
      setLanAccess: async () => ({ ok: true, settings: { ...state } }),
      copyLanToken: async () => ({ ok: false }),
    };

    await openSettings();
    await waitFor('Allow LAN access switch', () => switchByLabel('Allow LAN access') !== null);

    assert.equal(switchByLabel('Launch at login'), null);
    assert.ok(switchByLabel('Allow LAN access'));
  });
});
