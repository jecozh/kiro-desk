// Desktop titlebar drag/double-click wiring, sidebar update badge, quit preferences,
// ErrorBoundary recovery, and typed desktop bridge wrappers.

import { describe, it, before, beforeEach, after } from 'node:test';
import assert from 'node:assert/strict';
import type { ChatSummary, ProjectSummary } from '@kiro-desk/shared';
import { installDomGlobals } from './helpers.js';

type Any = any;

let createElement: Any;
let act: Any;
let createRoot: Any;
let MemoryRouter: Any;
let DesktopTitlebar: Any;
let Sidebar: Any;
let SettingsModal: Any;
let ErrorBoundary: Any;
let clearUiPreferences: Any;
let desktop: typeof import('../web/src/util/desktop.js');
let useStore: Any;
let api: Any;
let root: Any;
let host: HTMLElement;
let w: Any;
let origSettings: Any;
let origPushConfig: Any;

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

const click = (el: Element) =>
  act(() => {
    el.dispatchEvent(new w.MouseEvent('click', { bubbles: true }));
  });

const chat = (id: string, title: string, projectId?: string): ChatSummary => ({
  chatId: id,
  title,
  cwd: '/work/alpha',
  projectId,
  createdAt: '2025-01-01T00:00:00Z',
  updatedAt: '2025-01-01T00:00:00Z',
  liveness: 'dormant',
  running: false,
  pinned: false,
});

const project = (id: string, name: string): ProjectSummary => ({
  projectId: id,
  name,
  cwd: `/work/${name.toLowerCase()}`,
  createdAt: '2025-01-01T00:00:00Z',
  lastUsedAt: '2025-01-01T00:00:00Z',
});

const baseBridge = (extra: Record<string, unknown> = {}) => ({
  isDesktop: true,
  platform: 'darwin',
  pickDirectory: async () => null,
  openExternal: async () => true,
  getServerInfo: async () => ({ url: 'http://127.0.0.1:4319' }),
  ...extra,
});

before(async () => {
  ({ window: w, host, react: { createElement, act } } = await installDomGlobals(['localStorage']));
  ({ createRoot } = await import('react-dom/client'));
  ({ MemoryRouter } = await import('react-router'));
  ({ DesktopTitlebar } = await import('../web/src/components/layout/DesktopTitlebar.js'));
  ({ Sidebar } = await import('../web/src/components/layout/Sidebar.js'));
  ({ SettingsModal } = await import('../web/src/components/sessions/SettingsModal.js'));
  ({ ErrorBoundary, clearUiPreferences } = await import(
    '../web/src/components/common/ErrorBoundary.js'
  ));
  desktop = await import('../web/src/util/desktop.js');
  ({ useStore } = await import('../web/src/state/store.js'));
  ({ api } = await import('../web/src/api/rest.js'));
  origSettings = api.settings;
  origPushConfig = api.pushConfig;
});

after(() => {
  act(() => root?.unmount());
  delete w.kiroDesktop;
  delete w.__TAURI_INTERNALS__;
  api.settings = origSettings;
  api.pushConfig = origPushConfig;
});

beforeEach(() => {
  delete w.kiroDesktop;
  delete w.__TAURI_INTERNALS__;
  api.settings = origSettings;
  api.pushConfig = origPushConfig;
  useStore.setState({
    chats: [],
    projects: [],
    activeId: null,
    draftProjectId: null,
    workspacePanelOpen: false,
    desktopUpdate: null,
  });
  act(() => {
    root?.unmount();
    root = createRoot(host);
  });
});

describe('DesktopTitlebar', () => {
  it('renders nothing in a web browser', async () => {
    await act(async () => {
      root.render(createElement(DesktopTitlebar));
    });
    assert.equal(host.querySelector('.desktop-titlebar'), null);
  });

  it('renders the drag region, breadcrumb, and panel toggles', async () => {
    w.kiroDesktop = baseBridge();
    useStore.setState({
      chats: [chat('c1', 'Fix the titlebar', 'p1')],
      projects: [project('p1', 'Alpha')],
      activeId: 'c1',
    });
    let toggled = 0;
    let searched = 0;
    await act(async () => {
      root.render(
        createElement(DesktopTitlebar, {
          navOpen: true,
          onToggleNav: () => toggled++,
          onSearch: () => searched++,
        }),
      );
    });

    const header = host.querySelector('.desktop-titlebar') as HTMLElement;
    assert.ok(header, 'titlebar renders on desktop');
    assert.equal(header.hasAttribute('data-tauri-drag-region'), true);
    assert.ok(header.textContent?.includes('Alpha'));
    assert.ok(header.textContent?.includes('Fix the titlebar'));
    assert.equal(host.querySelectorAll('.window-max-toggle').length, 1);

    await click(host.querySelector('button[aria-label="Show sidebar"], button[aria-label="Hide sidebar"]')!);
    assert.equal(toggled, 1);

    await click(host.querySelector('button[aria-label="Search"]')!);
    assert.equal(searched, 1);

    await click(host.querySelector('button[aria-label="Toggle workspace panel"]')!);
    assert.equal(useStore.getState().workspacePanelOpen, true);
  });

  it('toggles maximize on double-click of a blank drag region area', async () => {
    let toggles = 0;
    let maximized = false;
    w.kiroDesktop = baseBridge({
      toggleMaximize: async () => {
        toggles++;
        maximized = !maximized;
        return maximized;
      },
      isMaximized: async () => maximized,
    });
    await act(async () => {
      root.render(createElement(DesktopTitlebar));
    });
    const header = host.querySelector('.desktop-titlebar') as HTMLElement;
    await act(async () => {
      header.dispatchEvent(new w.MouseEvent('dblclick', { bubbles: true, button: 0 }));
    });
    await waitFor('maximize toggle', () => toggles === 1);
    assert.equal(maximized, true);
    await waitFor(
      'maximize button state',
      () => host.querySelector('.window-max-toggle')?.getAttribute('aria-pressed') === 'true',
    );

    const search = host.querySelector('button[aria-label="Search"]') as HTMLElement;
    await act(async () => {
      search.dispatchEvent(new w.MouseEvent('dblclick', { bubbles: true, button: 0 }));
    });
    assert.equal(toggles, 1, 'double-clicking a control does not toggle maximize');
  });

  it('starts dragging only after the pointer moves past the 3px threshold', async () => {
    let drags = 0;
    w.kiroDesktop = baseBridge({
      startDragging: async () => {
        drags++;
      },
    });
    await act(async () => {
      root.render(createElement(DesktopTitlebar));
    });
    const header = host.querySelector('.desktop-titlebar') as HTMLElement;
    await act(async () => {
      header.dispatchEvent(
        new w.MouseEvent('mousedown', {
          bubbles: true,
          button: 0,
          screenX: 100,
          screenY: 100,
        }),
      );
    });
    assert.equal(drags, 0, 'mousedown alone must not start dragging');

    await act(async () => {
      w.dispatchEvent(new w.MouseEvent('mousemove', { bubbles: true, screenX: 102, screenY: 100 }));
    });
    assert.equal(drags, 0, 'a 2px move stays below the threshold');

    await act(async () => {
      w.dispatchEvent(new w.MouseEvent('mousemove', { bubbles: true, screenX: 104, screenY: 100 }));
    });
    await waitFor('drag start', () => drags === 1);
    await act(async () => {
      w.dispatchEvent(new w.MouseEvent('mouseup', { bubbles: true, screenX: 104, screenY: 100 }));
    });
  });
});

describe('Sidebar update badge', () => {
  const renderSidebar = () =>
    act(async () => {
      root.render(
        createElement(
          MemoryRouter,
          null,
          createElement(Sidebar, {
            sessions: [chat('c1', 'First')],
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

  it('renders a fixed-size dot on Settings when an update is available', async () => {
    await renderSidebar();
    assert.equal(host.querySelector('.settings-update-dot'), null);

    useStore.setState({
      desktopUpdate: {
        available: true,
        currentVersion: '1.2.1',
        latestVersion: '1.3.0',
        canAutoInstall: true,
      },
    });
    await renderSidebar();
    const settingsButton = [...host.querySelectorAll('.sidebar-foot button')].find(
      (b) => b.getAttribute('aria-label') === 'Settings',
    ) as HTMLButtonElement;
    assert.ok(settingsButton);
    const dot = settingsButton.querySelector('.settings-update-dot');
    assert.ok(dot, 'dot appears on Settings');
    assert.equal(dot!.getAttribute('aria-label'), 'Update available');
    assert.match(dot!.getAttribute('title') ?? '', /1\.3\.0/);
    assert.equal(dot!.textContent, '');
    assert.equal(settingsButton.getAttribute('aria-label'), 'Settings');
    assert.equal(settingsButton.textContent?.trim(), '', 'the rail button is icon-only');

    useStore.setState({
      desktopUpdate: {
        available: false,
        currentVersion: '1.2.1',
        canAutoInstall: true,
      },
    });
    await renderSidebar();
    assert.equal(host.querySelector('.settings-update-dot'), null);
  });
});

describe('SettingsModal desktop quit preferences and update card', () => {
  const modal = () => w.document.body.querySelector('.settings-modal') as HTMLElement;
  const desktopCard = () =>
    modal().querySelector('section.settings-card[aria-label="Desktop"]') as HTMLElement | null;
  const switchByLabel = (label: string) =>
    desktopCard()?.querySelector(`button[role="switch"][aria-label="${label}"]`) as
      | HTMLButtonElement
      | null;

  it('pre-populates the available release and toggles quit preferences', async () => {
    api.settings = () => new Promise(() => {});
    api.pushConfig = async () => ({ supported: false, publicKey: '', subscribed: false });
    useStore.setState({
      desktopUpdate: {
        available: true,
        currentVersion: '1.2.1',
        latestVersion: '1.3.0',
        canAutoInstall: true,
      },
    });

    let snapshot = {
      lanAccess: false,
      lanPort: 4319,
      lanUrls: [] as string[],
      openAtLogin: false,
      canSetOpenAtLogin: true,
      appVersion: '1.2.1',
      confirmOnQuit: false,
      closeToTray: true,
    };
    const quitCalls: Array<[boolean, boolean]> = [];
    w.kiroDesktop = baseBridge({
      getDesktopSettings: async () => ({ ...snapshot, lanUrls: [...snapshot.lanUrls] }),
      setQuitPreferences: async (confirmOnQuit: boolean, closeToTray: boolean) => {
        quitCalls.push([confirmOnQuit, closeToTray]);
        snapshot = { ...snapshot, confirmOnQuit, closeToTray };
        return { ...snapshot, lanUrls: [...snapshot.lanUrls] };
      },
    });

    await act(async () => {
      root.render(createElement(SettingsModal, { onClose: () => {}, onLock: () => {} }));
    });
    await waitFor('quit switches', () => switchByLabel('Close to tray') !== null);
    assert.ok(desktopCard()!.textContent?.includes('Version 1.3.0 is available'));
    const buttons = [...desktopCard()!.querySelectorAll('button')];
    assert.ok(buttons.some((b) => b.textContent?.trim() === 'Install & restart'));

    assert.equal(switchByLabel('Confirm before quitting')!.getAttribute('aria-checked'), 'false');
    assert.equal(switchByLabel('Close to tray')!.getAttribute('aria-checked'), 'true');

    await click(switchByLabel('Confirm before quitting')!);
    await waitFor(
      'confirm on quit enabled',
      () => switchByLabel('Confirm before quitting')?.getAttribute('aria-checked') === 'true',
    );
    assert.deepEqual(quitCalls, [[true, true]]);

    await click(switchByLabel('Close to tray')!);
    await waitFor(
      'close to tray disabled',
      () => switchByLabel('Close to tray')?.getAttribute('aria-checked') === 'false',
    );
    assert.deepEqual(quitCalls, [
      [true, true],
      [true, false],
    ]);
  });
});

describe('ErrorBoundary', () => {
  it('clears only Kiro Desk UI preferences', () => {
    w.localStorage.setItem('kiro-desk.theme', 'dark');
    w.localStorage.setItem('kiro-desk.chatWidth', 'wide');
    w.localStorage.setItem('other-app', 'keep');
    clearUiPreferences(w.localStorage);
    assert.equal(w.localStorage.getItem('kiro-desk.theme'), null);
    assert.equal(w.localStorage.getItem('kiro-desk.chatWidth'), null);
    assert.equal(w.localStorage.getItem('other-app'), 'keep');
  });

  it('renders a recovery card with a reset action when a child throws', async () => {
    const Boom = () => {
      throw new Error('render exploded');
    };
    const origError = console.error;
    console.error = () => {};
    try {
      await act(async () => {
        root.render(createElement(ErrorBoundary, null, createElement(Boom)));
      });
    } finally {
      console.error = origError;
    }
    const card = host.querySelector('.error-boundary') as HTMLElement;
    assert.ok(card);
    assert.equal(card.getAttribute('role'), 'alert');
    assert.ok(card.textContent?.includes('render exploded'));
    const reset = [...card.querySelectorAll('button')].find(
      (b) => b.textContent?.trim() === 'Reset UI Preferences & Reload',
    );
    assert.ok(reset, 'reset button is present');
  });
});

describe('desktop typed wrappers', () => {
  it('returns safe fallbacks when desktop methods or bridge are absent', async () => {
    assert.deepEqual(await desktop.detectEditors(), []);
    assert.equal(await desktop.openInEditor('/work/a', 'vscode'), false);
    assert.equal(await desktop.setQuitPreferences(true, false), null);
    await desktop.startWindowDrag();
    const unsubscribe = desktop.onFileDrop(() => {});
    unsubscribe();

    w.kiroDesktop = baseBridge();
    assert.deepEqual(await desktop.detectEditors(), []);
    assert.equal(await desktop.openInEditor('/work/a', 'vscode'), false);
    assert.equal(await desktop.setQuitPreferences(true, false), null);
  });

  it('forwards new Tauri commands and listens for native file drops', async () => {
    const calls: Array<{ cmd: string; args?: Record<string, unknown> }> = [];
    w.__TAURI_INTERNALS__ = {
      invoke: async (cmd: string, args?: Record<string, unknown>) => {
        calls.push({ cmd, args });
        switch (cmd) {
          case 'set_quit_preferences':
            return {
              lanAccess: false,
              lanPort: 4319,
              lanUrls: [],
              openAtLogin: false,
              canSetOpenAtLogin: true,
              appVersion: '1.2.1',
              confirmOnQuit: Boolean(args?.confirmOnQuit),
              closeToTray: Boolean(args?.closeToTray),
            };
          case 'detect_editors':
            return [{ id: 'vscode', name: 'VS Code', installed: true, path: '/bin/code' }];
          case 'open_in_editor':
            return true;
          case 'plugin:window|start_dragging':
            return undefined;
          case 'check_for_update':
            return { available: false, currentVersion: '1.2.1', canAutoInstall: false };
          default:
            throw new Error(`unexpected command: ${cmd}`);
        }
      },
    };

    const snapshot = await desktop.setQuitPreferences(true, false);
    assert.equal(snapshot?.confirmOnQuit, true);
    assert.equal(snapshot?.closeToTray, false);
    assert.deepEqual(await desktop.detectEditors(), [
      { id: 'vscode', name: 'VS Code', installed: true, path: '/bin/code' },
    ]);
    assert.equal(await desktop.openInEditor('/work/a/main.rs', 'vscode'), true);
    await desktop.startWindowDrag();
    await desktop.checkForUpdate({ silent: true });

    assert.deepEqual(calls, [
      { cmd: 'set_quit_preferences', args: { confirmOnQuit: true, closeToTray: false } },
      { cmd: 'detect_editors', args: undefined },
      { cmd: 'open_in_editor', args: { targetPath: '/work/a/main.rs', editorId: 'vscode' } },
      { cmd: 'plugin:window|start_dragging', args: undefined },
      { cmd: 'check_for_update', args: { silent: true } },
    ]);

    const received: string[][] = [];
    const unsubscribe = desktop.onFileDrop((paths) => received.push(paths));
    await act(async () => {
      w.dispatchEvent(
        new w.CustomEvent(desktop.DESKTOP_FILES_DROPPED_EVENT, {
          detail: ['/work/a', '/work/b'],
        }),
      );
    });
    assert.deepEqual(received, [['/work/a', '/work/b']]);
    unsubscribe();
    await act(async () => {
      w.dispatchEvent(
        new w.CustomEvent(desktop.DESKTOP_FILES_DROPPED_EVENT, { detail: ['/ignored'] }),
      );
    });
    assert.deepEqual(received, [['/work/a', '/work/b']]);
  });
});
