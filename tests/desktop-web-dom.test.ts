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
let api: Any;
let root: Any;
let host: HTMLElement;
let w: Any;
let origListDirs: Any;
let origCreateProject: Any;
let origSetChatCwd: Any;
let origWindowOpen: Any;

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
  ({ window: w, host, react: { createElement, act } } = await installDomGlobals());
  ({ createRoot } = await import('react-dom/client'));
  desktop = await import('../web/src/util/desktop.js');
  ({ ProjectSheet } = await import('../web/src/components/sessions/ProjectSheet.js'));
  ({ ChangeFolderSheet } = await import('../web/src/components/sessions/ChangeFolderSheet.js'));
  ({ api } = await import('../web/src/api/rest.js'));

  origListDirs = api.listDirs;
  origCreateProject = api.createProject;
  origSetChatCwd = api.setChatCwd;
  origWindowOpen = w.open;
});

after(() => {
  act(() => root?.unmount());
  delete w.kiroDesktop;
  api.listDirs = origListDirs;
  api.createProject = origCreateProject;
  api.setChatCwd = origSetChatCwd;
  w.open = origWindowOpen;
});

beforeEach(() => {
  delete w.kiroDesktop;
  stubListDirs();
  api.createProject = origCreateProject;
  api.setChatCwd = origSetChatCwd;
  w.open = origWindowOpen;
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

    await desktop.openExternal('https://example.com');
    assert.deepEqual(opened, [['https://example.com', '_blank', 'noopener,noreferrer']]);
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
