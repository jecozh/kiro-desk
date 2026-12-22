// FilePreview hosts: the docked pane, the modal host, the popped-out window route,
// the shared body for every kind, and the panel-size helpers. Rendered in jsdom, so
// this proves wiring and markup, not CSS layout.

import { describe, it, before, beforeEach, afterEach, after } from 'node:test';
import assert from 'node:assert/strict';
import type { ChatSummary } from '@kiro-desk/shared';
import { installDomGlobals } from './helpers.js';

type Any = any;

let createElement: Any;
let act: Any;
let createRoot: Any;
let MemoryRouter: Any;
let Routes: Any;
let Route: Any;
let FilePreview: Any;
let FilePreviewView: Any;
let PreviewWindowPage: Any;
let ChatPane: Any;
let useStore: Any;
let api: Any;
let sessionController: Any;
let panelSizes: Any;
let route: Any;
let root: Any;
let host: HTMLElement;
let w: Any;

const click = (el: Element | null) => {
  assert.ok(el, 'element to click exists');
  act(() => {
    el!.dispatchEvent(new w.MouseEvent('click', { bubbles: true, cancelable: true }));
  });
};

const press = (target: Element, key: string) => {
  act(() => {
    target.dispatchEvent(new w.KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }));
  });
};

const waitUntil = async (what: string, ok: () => boolean, timeoutMs = 3000) => {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (ok()) return;
    await act(async () => {
      await new Promise((r) => setTimeout(r, 5));
    });
  }
  assert.fail(`timed out waiting for ${what}`);
};

const chatSummary = (id: string, cwd = '/repo'): ChatSummary => ({
  chatId: id,
  title: 'Preview test',
  cwd,
  createdAt: '2026-01-01T00:00:00Z',
  updatedAt: '2026-01-01T00:00:00Z',
  liveness: 'live',
  running: false,
  pinned: false,
});

const mount = (el: Any) => {
  act(() => {
    root?.unmount();
    root = createRoot(host);
    root.render(el);
  });
};

const mockFetchText = (text: string) => {
  const calls: string[] = [];
  globalThis.fetch = (async (input: Any) => {
    calls.push(String(input));
    return { ok: true, status: 200, text: async () => text } as Response;
  }) as typeof globalThis.fetch;
  return calls;
};

const setViewport = (width: number) => {
  Object.defineProperty(w, 'innerWidth', { configurable: true, value: width });
};

const previewFixture = (overrides: Record<string, Any> = {}) => ({
  path: 'src/a.ts',
  name: 'a.ts',
  content: null,
  highlightedLines: null,
  kind: 'text',
  loading: false,
  error: null,
  ...overrides,
});

let savedApi: Record<string, Any>;
let savedFetch: typeof globalThis.fetch;
let savedOpen: Any;
let savedDesktop: Any;

before(async () => {
  ({ window: w, host, react: { createElement, act } } = await installDomGlobals([
    'localStorage',
  ]));
  w.HTMLElement.prototype.scrollIntoView = () => {};
  (globalThis as Any).requestIdleCallback = () => 0;
  ({ createRoot } = await import('react-dom/client'));
  ({ MemoryRouter, Routes, Route } = await import('react-router'));
  ({ FilePreview, FilePreviewView } = await import('../web/src/components/chat/FilePreview.js'));
  ({ PreviewWindowPage } = await import('../web/src/components/chat/PreviewWindowPage.js'));
  ({ ChatPane } = await import('../web/src/components/layout/ChatPane.js'));
  ({ useStore } = await import('../web/src/state/store.js'));
  ({ api } = await import('../web/src/api/rest.js'));
  ({ sessionController } = await import('../web/src/state/sessionController.js'));
  panelSizes = await import('../web/src/state/panelSizes.js');
  route = await import('../web/src/util/route.js');
  sessionController.attach({ navigate: () => {}, onLock: () => {} });
});

after(() => {
  act(() => root?.unmount());
});

beforeEach(() => {
  savedApi = { tree: api.tree, gitStatus: api.gitStatus };
  savedFetch = globalThis.fetch;
  savedOpen = w.open;
  savedDesktop = w.kiroDesktop;
  api.tree = async () => ({ cwd: '/repo', relativeTo: '', entries: [] });
  api.gitStatus = async () => ({ isRepo: false, files: [] });
  w.localStorage.clear();
  setViewport(1400);
  useStore.getState().clearActive();
  useStore.setState({
    chats: [chatSummary('c1', '/repo')],
    activeId: 'c1',
    chatId: 'c1',
    items: [],
    workspacePanelOpen: false,
    workspacePanelTab: 'files',
    previewPath: null,
    previewLine: null,
    previewMode: 'dock',
    composerInsert: null,
  });
  mockFetchText('line one\nsecond line\nthird line\n');
});

afterEach(() => {
  Object.assign(api, savedApi);
  globalThis.fetch = savedFetch;
  w.open = savedOpen;
  if (savedDesktop === undefined) delete w.kiroDesktop;
  else w.kiroDesktop = savedDesktop;
  act(() => root?.unmount());
  root = undefined;
  w.document.body.querySelectorAll('.fpreview-backdrop, .test-opener').forEach((el: Element) => el.remove());
});

describe('panelSizes preview helpers', () => {
  it('clamps, persists and shares the preview and workspace widths', () => {
    assert.equal(panelSizes.clampPreviewWidth(100), panelSizes.MIN_PREVIEW_WIDTH);
    assert.equal(panelSizes.clampPreviewWidth(9999), panelSizes.MAX_PREVIEW_WIDTH);
    assert.equal(panelSizes.clampPreviewWidth(Number.NaN), panelSizes.DEFAULT_PREVIEW_WIDTH);
    // The viewport constraint reserves MIN_CHAT_WIDTH + the occupied width.
    assert.equal(panelSizes.clampPreviewWidth(600, 1000, 260), 420);

    panelSizes.savePreviewWidth(512);
    assert.equal(panelSizes.loadPreviewWidth(), 512);
    assert.equal(w.localStorage.getItem(panelSizes.PREVIEW_WIDTH_KEY), '512');
    w.localStorage.setItem(panelSizes.PREVIEW_WIDTH_KEY, 'not-a-number');
    assert.equal(panelSizes.loadPreviewWidth(), panelSizes.DEFAULT_PREVIEW_WIDTH);

    const roomy = panelSizes.shareRightPaneWidths(300, 380, 1400, 260);
    assert.deepEqual(roomy, { workspace: 300, preview: 380, bothFit: true });

    const shared = panelSizes.shareRightPaneWidths(600, 700, 1400, 260);
    assert.equal(shared.bothFit, true);
    assert.ok(shared.workspace + shared.preview <= 1400 - 260 - panelSizes.MIN_CHAT_WIDTH);
    assert.ok(shared.workspace >= panelSizes.MIN_WORKSPACE_WIDTH);
    assert.ok(shared.preview >= panelSizes.MIN_PREVIEW_WIDTH);

    const tight = panelSizes.shareRightPaneWidths(300, 380, 800, 260);
    assert.equal(tight.bothFit, false);
    assert.equal(tight.workspace, 0, 'the dock wins and the workspace yields');
    assert.ok(tight.preview >= panelSizes.MIN_PREVIEW_WIDTH);
  });
});

describe('docked FilePreview', () => {
  it('opens docked beside the chat by default, with no modal scrim', async () => {
    mount(createElement(ChatPane, { isDraft: false, navOpen: true, onToggleNav: () => {} }));
    assert.equal(host.querySelector('.fpreview-dock'), null);

    act(() => useStore.getState().openFilePreview('src/app.ts', 2));
    assert.equal(useStore.getState().previewMode, 'dock');

    await waitUntil('dock rendered', () => host.querySelector('.fpreview-dock') !== null);
    await waitUntil(
      'file content rendered',
      () =>
        host.querySelector('.fpreview-code') !== null ||
        host.querySelector('.fpreview-highlighted') !== null,
    );

    const dock = host.querySelector('.fpreview-dock') as HTMLElement;
    assert.equal(dock.parentElement?.classList.contains('chatpane'), true);
    assert.equal(w.document.body.querySelector('.fpreview-backdrop'), null);
    assert.equal(w.document.body.querySelector('.fpreview-modal'), null);
    assert.equal(dock.querySelector('.fpreview-name')?.textContent, 'src/app.ts');
    assert.ok(dock.querySelector('.fpreview-name')?.classList.contains('is-path'));
    assert.ok(dock.querySelector('button[aria-label="Pop out"]'));
    assert.ok(dock.querySelector('button[aria-label="Close preview"]'));
  });

  it('closes on Escape and returns focus to the opener', async () => {
    const opener = w.document.createElement('button');
    opener.className = 'test-opener';
    opener.textContent = 'Open';
    w.document.body.appendChild(opener);
    opener.focus();
    assert.equal(w.document.activeElement, opener);

    mount(createElement(FilePreview, {}));
    act(() => useStore.getState().openFilePreview('notes.txt'));
    await waitUntil('dock rendered', () => host.querySelector('.fpreview-dock') !== null);

    const dock = host.querySelector('.fpreview-dock') as HTMLElement;
    assert.equal(w.document.activeElement, dock, 'focus moves into the dock');

    press(w.document.body, 'Escape');
    await waitUntil('preview closed', () => useStore.getState().previewPath === null);
    await waitUntil('dock gone', () => host.querySelector('.fpreview-dock') === null);
    assert.equal(w.document.activeElement, opener, 'focus returns to the opener');
  });

  it('pop out opens a sized popup window with the preview route, then closes the dock', async () => {
    const opened: [string, string, string | undefined][] = [];
    w.open = (url: string, target: string, features?: string) => {
      opened.push([url, target, features]);
      return null;
    };

    mount(createElement(FilePreview, {}));
    act(() => useStore.getState().openFilePreview('src/app.ts', 12));
    await waitUntil('dock rendered', () => host.querySelector('.fpreview-dock') !== null);

    click(host.querySelector('button[aria-label="Pop out"]'));
    assert.equal(opened.length, 1);
    assert.equal(opened[0]![0], '/preview/c1?path=src%2Fapp.ts&line=12');
    assert.equal(opened[0]![0], route.pathForPreview('c1', 'src/app.ts', 12));
    assert.equal(opened[0]![1], 'kiro-preview');
    assert.match(opened[0]![2] ?? '', /popup=yes/);
    assert.match(opened[0]![2] ?? '', /width=1000/);
    assert.match(opened[0]![2] ?? '', /height=760/);
    assert.equal(useStore.getState().previewPath, null);
    await waitUntil('dock closed after pop out', () => host.querySelector('.fpreview-dock') === null);
  });

  it('pop out uses the desktop bridge for a native preview window when available', async () => {
    const opened: [string, string, string | undefined][] = [];
    w.open = (url: string, target: string, features?: string) => {
      opened.push([url, target, features]);
      return null;
    };
    const calls: [string, string, number | null][] = [];
    w.kiroDesktop = {
      isDesktop: true,
      platform: 'darwin',
      pickDirectory: async () => null,
      openExternal: async () => true,
      getServerInfo: async () => ({ url: 'http://127.0.0.1:4319' }),
      openPreviewWindow: async (chatId: string, path: string, line?: number | null) => {
        calls.push([chatId, path, line ?? null]);
      },
    };

    mount(createElement(FilePreview, {}));
    act(() => useStore.getState().openFilePreview('src/app.ts', 12));
    await waitUntil('dock rendered', () => host.querySelector('.fpreview-dock') !== null);

    click(host.querySelector('button[aria-label="Pop out"]'));
    assert.deepEqual(calls, [['c1', 'src/app.ts', 12]]);
    assert.equal(opened.length, 0, 'no browser popup on desktop');
    assert.equal(useStore.getState().previewPath, null);
    await waitUntil('dock closed after pop out', () => host.querySelector('.fpreview-dock') === null);
  });

  it('persists the dock width through its ResizeHandle', async () => {
    mount(createElement(FilePreview, {}));
    act(() => useStore.getState().openFilePreview('notes.txt'));
    await waitUntil('dock rendered', () => host.querySelector('.fpreview-dock') !== null);

    const separator = host.querySelector(
      '[role="separator"][aria-label="Resize file preview"]',
    ) as HTMLElement;
    assert.ok(separator, 'the dock has a resize handle');
    assert.equal(separator.getAttribute('aria-valuenow'), String(panelSizes.DEFAULT_PREVIEW_WIDTH));

    press(separator, 'ArrowLeft');
    assert.equal(
      panelSizes.loadPreviewWidth(),
      panelSizes.DEFAULT_PREVIEW_WIDTH + 16,
      'right-side handle ArrowLeft widens the dock and commits the persisted width',
    );
  });

  it('keeps the modal host available only when explicitly requested', async () => {
    act(() => useStore.getState().openFilePreview('notes.txt', 3, 'modal'));
    assert.equal(useStore.getState().previewMode, 'modal');
    mount(createElement(FilePreview, {}));
    await waitUntil(
      'modal rendered',
      () => w.document.body.querySelector('.fpreview-modal') !== null,
    );
    assert.ok(w.document.body.querySelector('.fpreview-backdrop'));
    assert.equal(host.querySelector('.fpreview-dock'), null);
  });
});

describe('dock and workspace panel cooperation', () => {
  it('shows both as flex siblings and shares the remaining width on a wide viewport', async () => {
    setViewport(1600);
    mount(createElement(ChatPane, { isDraft: false, navOpen: true, onToggleNav: () => {} }));
    act(() => useStore.getState().setWorkspacePanelOpen(true));
    act(() => useStore.getState().openFilePreview('src/app.ts'));
    await waitUntil('dock and workspace rendered', () =>
      Boolean(host.querySelector('.fpreview-dock') && host.querySelector('.ftree-aside.is-open')),
    );

    const main = host.querySelector('main.chatpane') as HTMLElement;
    const dock = host.querySelector('.fpreview-dock') as HTMLElement;
    assert.equal(dock.parentElement, main);
    assert.ok(host.querySelector('.ftree-aside.is-open .wsp-tabs'));
    const workspaceWidth = Number.parseFloat(main.style.getPropertyValue('--wsp-w'));
    const previewWidth = Number.parseFloat(dock.style.width);
    assert.ok(workspaceWidth > 0 && previewWidth > 0);
    assert.ok(
      workspaceWidth + previewWidth <= 1600 - panelSizes.DEFAULT_SIDEBAR_WIDTH - panelSizes.MIN_CHAT_WIDTH,
      'both right panes fit beside the minimum-width chat column',
    );
  });

  it('hides the workspace panel when space is too tight for both', async () => {
    setViewport(750);
    mount(createElement(ChatPane, { isDraft: false, navOpen: true, onToggleNav: () => {} }));
    act(() => useStore.getState().setWorkspacePanelOpen(true));
    act(() => useStore.getState().openFilePreview('src/app.ts'));
    await waitUntil('workspace closed', () => useStore.getState().workspacePanelOpen === false);
    await waitUntil('dock remains', () => host.querySelector('.fpreview-dock') !== null);
    assert.equal(host.querySelector('.ftree-aside.is-open'), null);
    assert.ok(host.querySelector('.fpreview-dock'));
  });

  it('counts the collapsed desktop rail when deciding whether the workspace still fits', async () => {
    // 840px without the rail leaves 520px (both panes fit); the 48px rail leaves 472px (not both).
    setViewport(840);
    mount(createElement(ChatPane, { isDraft: false, navOpen: false, onToggleNav: () => {} }));
    act(() => useStore.getState().setWorkspacePanelOpen(true));
    act(() => useStore.getState().openFilePreview('src/app.ts'));
    await waitUntil('workspace closed', () => useStore.getState().workspacePanelOpen === false);
    await waitUntil('dock remains', () => host.querySelector('.fpreview-dock') !== null);
    assert.equal(host.querySelector('.ftree-aside.is-open'), null);
  });
});

describe('shared preview body', () => {
  it('renders code with a highlighted line, image, markdown, pdf and html', async () => {
    const props = { chatId: 'c1', highlightLine: 2 as number | null };

    mount(
      createElement(FilePreviewView, {
        ...props,
        preview: previewFixture({
          content: 'one\ntwo\n',
          highlightedLines: ['<span>one</span>', '<span>two</span>'],
        }),
      }),
    );
    assert.equal(host.querySelectorAll('.fpreview-highlighted .linecode-row').length, 2);
    const target = host.querySelector('.fpreview-highlighted .linecode-row[data-line="2"]') as HTMLElement;
    assert.ok(target.classList.contains('is-target-line'));
    assert.equal(target.querySelector('.linecode-no')?.textContent, '2');

    mount(
      createElement(FilePreviewView, {
        ...props,
        preview: previewFixture({ path: 'pics/shot.png', name: 'shot.png', kind: 'image' }),
      }),
    );
    const img = host.querySelector('.fpreview-image') as HTMLImageElement;
    assert.ok(img);
    assert.equal(img.getAttribute('src'), '/api/chats/c1/preview?path=pics%2Fshot.png');
    assert.equal(img.getAttribute('alt'), 'shot.png');

    mount(
      createElement(FilePreviewView, {
        ...props,
        preview: previewFixture({
          path: 'docs/notes.md',
          name: 'notes.md',
          kind: 'markdown',
          content: '# Heading\n\nBody text\n',
        }),
      }),
    );
    const md = host.querySelector('.fpreview-md') as HTMLElement;
    assert.ok(md);
    assert.match(md.textContent ?? '', /Heading/);
    assert.match(md.textContent ?? '', /Body text/);
    click(host.querySelector('button[aria-label="Source"]'));
    assert.match(host.querySelector('.fpreview-code')?.textContent ?? '', /# Heading/);
    click(host.querySelector('button[aria-label="Rendered"]'));
    assert.ok(host.querySelector('.fpreview-md'));

    mount(
      createElement(FilePreviewView, {
        ...props,
        preview: previewFixture({ path: 'docs/paper.pdf', name: 'paper.pdf', kind: 'pdf' }),
      }),
    );
    const pdf = host.querySelector('iframe.fpreview-pdf') as HTMLIFrameElement;
    assert.equal(pdf?.getAttribute('src'), '/api/chats/c1/preview?path=docs%2Fpaper.pdf');

    mount(
      createElement(FilePreviewView, {
        ...props,
        preview: previewFixture({
          path: 'site/page.html',
          name: 'page.html',
          kind: 'html',
          content: '<h1>Hi</h1>',
        }),
      }),
    );
    const frame = host.querySelector('iframe.fpreview-html') as HTMLIFrameElement;
    assert.equal(
      frame?.getAttribute('src'),
      '/api/chats/c1/preview?path=site%2Fpage.html&raw=1',
    );
    assert.equal(frame?.getAttribute('sandbox'), 'allow-scripts allow-forms');
    click(host.querySelector('button[aria-label="Source"]'));
    assert.match(host.querySelector('.fpreview-code')?.textContent ?? '', /<h1>Hi<\/h1>/);
  });
});

describe('popped-out preview window route', () => {
  const renderWindow = (url: string) => {
    mount(
      createElement(
        MemoryRouter,
        { initialEntries: [url] },
        createElement(
          Routes,
          null,
          createElement(Route, { path: route.PREVIEW_ROUTE, element: createElement(PreviewWindowPage) }),
        ),
      ),
    );
  };

  it('loads the file by chatId and path with the line, and refetches on remount', async () => {
    const calls = mockFetchText('first\nsecond\nthird\n');
    renderWindow(route.pathForPreview('c1', 'src/app.ts', 2));
    await waitUntil(
      'pop-out code rendered',
      () =>
        host.querySelector('.fpreview-code') !== null ||
        host.querySelector('.fpreview-highlighted') !== null,
    );

    assert.deepEqual(calls, ['/api/chats/c1/preview?path=src%2Fapp.ts']);
    assert.equal(host.querySelector('.fpreview-name')?.textContent, 'src/app.ts');
    assert.equal(host.querySelector('.fpreview-ask'), null, 'app-only actions are hidden');
    const target =
      host.querySelector('.fpreview-gutter-line.is-target-line') ??
      host.querySelector('.fpreview-highlighted .linecode-row.is-target-line');
    assert.equal(target?.getAttribute('data-line'), '2');

    renderWindow(route.pathForPreview('c1', 'src/app.ts', 2));
    await waitUntil('refetched after remount', () => calls.length === 2);
    assert.equal(calls[1], '/api/chats/c1/preview?path=src%2Fapp.ts');
  });

  it('closes through the desktop bridge when the Close button is clicked', async () => {
    let closed = 0;
    w.kiroDesktop = {
      isDesktop: true,
      platform: 'darwin',
      pickDirectory: async () => null,
      openExternal: async () => true,
      getServerInfo: async () => ({ url: 'http://127.0.0.1:4319' }),
      closeWindow: async () => {
        closed += 1;
      },
    };
    mockFetchText('first\nsecond\n');
    renderWindow(route.pathForPreview('c1', 'src/app.ts'));
    await waitUntil(
      'pop-out rendered',
      () =>
        host.querySelector('.fpreview-code') !== null ||
        host.querySelector('.fpreview-highlighted') !== null,
    );
    click(host.querySelector('button[aria-label="Close preview"]'));
    assert.equal(closed, 1);
  });

  it('renders image, markdown, pdf and html kinds through the same body', async () => {
    const cases = [
      {
        path: 'pics/shot.png',
        selector: '.fpreview-image',
        attr: 'src',
        expected: '/api/chats/c7/preview?path=pics%2Fshot.png',
      },
      {
        path: 'docs/notes.md',
        selector: '.fpreview-md',
        attr: null,
        expected: null,
      },
      {
        path: 'docs/paper.pdf',
        selector: 'iframe.fpreview-pdf',
        attr: 'src',
        expected: '/api/chats/c7/preview?path=docs%2Fpaper.pdf',
      },
      {
        path: 'site/page.html',
        selector: 'iframe.fpreview-html',
        attr: 'src',
        expected: '/api/chats/c7/preview?path=site%2Fpage.html&raw=1',
      },
    ];
    for (const entry of cases) {
      mockFetchText(entry.path.endsWith('.md') ? '# Notes\n\nhello\n' : '<h1>Site</h1>');
      renderWindow(route.pathForPreview('c7', entry.path));
      await waitUntil(`pop-out ${entry.path}`, () => host.querySelector(entry.selector) !== null);
      const el = host.querySelector(entry.selector) as HTMLElement;
      if (entry.attr) assert.equal(el.getAttribute(entry.attr), entry.expected);
      if (entry.selector === '.fpreview-md') assert.match(el.textContent ?? '', /Notes/);
      assert.equal(host.querySelector('.fpreview-name')?.textContent, entry.path);
    }
  });
});
