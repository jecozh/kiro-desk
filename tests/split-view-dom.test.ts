// Split view: two chats side by side on desktop (>= 1024px), resizable ratio persisted
// per browser, entry points, focus-aware workspace panel and status rail, and the phase A
// read-only second pane. jsdom computes no layout, so this proves wiring and markup: the
// draggable divider and widths are checked through the ResizeHandle contract and CSS text.

import { describe, it, before, beforeEach, afterEach, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import type { ChatDetail, ChatSummary, TranscriptItem } from '@kiro-desk/shared';
import { installDomGlobals } from './helpers.js';

type Any = any;

let createElement: Any;
let act: Any;
let createRoot: Any;
let MemoryRouter: Any;
let Routes: Any;
let Route: Any;
let Sidebar: Any;
let ChatPane: Any;
let SplitView: Any;
let Shell: Any;
let useStore: Any;
let api: Any;
let sessionController: Any;
let panelSizes: Any;
let splitView: Any;
let root: Any;
let host: HTMLElement;
let w: Any;
let initialSplitState: { open: boolean; chatId: string | null };
let savedApi: Record<string, Any>;

const c1: ChatSummary = {
  chatId: 'c1',
  title: 'Alpha chat',
  cwd: '/repo-a',
  gitBranch: 'main',
  createdAt: '2026-01-01T00:00:00Z',
  updatedAt: '2026-01-02T00:00:00Z',
  liveness: 'live',
  running: false,
  pinned: false,
  agentId: 'vibe',
  modelId: 'auto',
};

const c2: ChatSummary = {
  ...c1,
  chatId: 'c2',
  title: 'Beta chat',
  cwd: '/repo-b',
  gitBranch: 'feat/split',
  updatedAt: '2026-01-01T00:00:00Z',
};

const detailOf = (id: string, text = `hello from ${id}`): ChatDetail => {
  const summary = id === 'c2' ? c2 : c1;
  return {
    summary,
    modes: [{ id: 'vibe', name: 'Vibe' }],
    currentModeId: 'vibe',
    transcript: [
      { type: 'message', message: { id: `m-${id}`, role: 'user', text } },
      { type: 'message', message: { id: `a-${id}`, role: 'assistant', text: `reply in ${id}` } },
    ] as TranscriptItem[],
    transcriptTotal: 2,
    observability: {
      turnStatus: 'idle',
      compacting: false,
      contextUsagePercentage: 12,
    } as Any,
    head: 2,
  };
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

const click = (el: Element | null | undefined) => {
  assert.ok(el, 'element to click exists');
  act(() => {
    el!.dispatchEvent(new w.MouseEvent('click', { bubbles: true, cancelable: true }));
  });
};

/** Makes `matchMedia` answer the split breakpoint from the given desktop state. */
const setSplitBreakpoint = (on: boolean, width = on ? 1400 : 900) => {
  Object.defineProperty(w, 'innerWidth', { configurable: true, value: width });
  w.matchMedia = (query: string) => {
    const matches = query.includes('1024')
      ? on && width >= 1024
      : query.includes('768')
        ? width <= 768
        : false;
    return {
      matches,
      media: query,
      addEventListener() {},
      removeEventListener() {},
      addListener() {},
      removeListener() {},
    };
  };
};

const mount = async (el: Any) => {
  await act(async () => {
    root?.unmount();
    root = createRoot(host);
    root.render(el);
    await new Promise((r) => setTimeout(r, 0));
  });
};

const splitLayout = (supported = true, navOpen = true, sidebarWidth = 260) =>
  createElement(SplitView, {
    isDraft: false,
    navOpen,
    onToggleNav: () => {},
    sidebarWidth: navOpen ? sidebarWidth : 0,
    supported,
  });

before(async () => {
  (globalThis as Any).requestIdleCallback = () => 0;
  ({ window: w, host, react: { createElement, act } } = await installDomGlobals([
    'localStorage',
    'history',
    'location',
    'HTMLTextAreaElement',
  ]));
  // Written before the store is imported, so the module's initial state is the reload path.
  w.localStorage.setItem(
    'kiro-desk.splitView',
    JSON.stringify({ open: true, chatId: 'c2' }),
  );
  ({ createRoot } = await import('react-dom/client'));
  ({ MemoryRouter, Routes, Route } = await import('react-router'));
  ({ Sidebar } = await import('../web/src/components/layout/Sidebar.js'));
  ({ ChatPane } = await import('../web/src/components/layout/ChatPane.js'));
  ({ SplitView } = await import('../web/src/components/layout/SplitView.js'));
  ({ Shell } = await import('../web/src/App.js'));
  ({ useStore } = await import('../web/src/state/store.js'));
  ({ api } = await import('../web/src/api/rest.js'));
  ({ sessionController } = await import('../web/src/state/sessionController.js'));
  panelSizes = await import('../web/src/state/panelSizes.js');
  splitView = await import('../web/src/state/splitView.js');
  sessionController.attach({ navigate: () => {}, onLock: () => {} });
  initialSplitState = {
    open: useStore.getState().splitOpen,
    chatId: useStore.getState().splitChatId,
  };
});

beforeEach(() => {
  savedApi = { getChat: api.getChat, tree: api.tree, gitStatus: api.gitStatus };
  api.getChat = async (id: string) => detailOf(id);
  api.tree = async () => ({ cwd: '/repo-a', relativeTo: '', entries: [] });
  api.gitStatus = async () => ({ isRepo: false, files: [] });
  setSplitBreakpoint(true, 1400);
  w.localStorage.clear();
  act(() => root?.unmount());
  root = createRoot(host);
  useStore.getState().clearActive();
  useStore.setState({
    chats: [c1, c2],
    activeId: 'c1',
    chatId: 'c1',
    items: [],
    models: [{ modelId: 'auto', modelName: 'Auto', isDefault: true } as Any],
    agents: [{ id: 'vibe', name: 'Vibe' } as Any],
    defaultAgentId: 'vibe',
    currentModeId: 'vibe',
    currentModelId: 'auto',
    splitOpen: false,
    splitChatId: null,
    splitFocused: 'primary',
    workspacePanelOpen: false,
    workspacePanelTab: 'files',
    previewPath: null,
    previewLine: null,
    previewMode: 'dock',
  });
});

afterEach(() => {
  Object.assign(api, savedApi);
  act(() => root?.unmount());
  root = undefined;
});

after(() => {
  act(() => root?.unmount());
});

describe('split state persistence helpers', () => {
  it('clamps and persists the split ratio per browser', () => {
    assert.equal(panelSizes.clampSplitRatio(0), panelSizes.MIN_SPLIT_RATIO);
    assert.equal(panelSizes.clampSplitRatio(1), panelSizes.MAX_SPLIT_RATIO);
    assert.equal(panelSizes.clampSplitRatio(Number.NaN), panelSizes.DEFAULT_SPLIT_RATIO);

    panelSizes.saveSplitRatio(0.62);
    assert.equal(panelSizes.loadSplitRatio(), 0.62);
    assert.equal(w.localStorage.getItem(panelSizes.SPLIT_RATIO_KEY), '0.62');
    w.localStorage.setItem(panelSizes.SPLIT_RATIO_KEY, 'not-a-number');
    assert.equal(panelSizes.loadSplitRatio(), panelSizes.DEFAULT_SPLIT_RATIO);
  });

  it('loads and saves the split layout safely', () => {
    w.localStorage.setItem(splitView.SPLIT_VIEW_KEY, '{broken');
    assert.deepEqual(splitView.loadSplitView(), { open: false, chatId: null });
    w.localStorage.setItem(splitView.SPLIT_VIEW_KEY, JSON.stringify({ open: true, chatId: 7 }));
    assert.deepEqual(splitView.loadSplitView(), { open: false, chatId: null });

    splitView.saveSplitView({ open: true, chatId: 'c2' });
    assert.deepEqual(splitView.loadSplitView(), { open: true, chatId: 'c2' });
    assert.deepEqual(
      JSON.parse(w.localStorage.getItem(splitView.SPLIT_VIEW_KEY)),
      { open: true, chatId: 'c2' },
    );
  });

  it('the store starts from the persisted split state (reload path)', () => {
    assert.equal(initialSplitState.open, true);
    assert.equal(initialSplitState.chatId, 'c2');
  });

  it('picks another chat beside the active one for the toggle', () => {
    assert.equal(splitView.pickSplitChat([c1, c2], 'c1'), 'c2');
    assert.equal(splitView.pickSplitChat([c1], 'c1'), null);
    assert.equal(splitView.pickSplitChat([c1, { ...c2, ephemeral: true }], 'c1'), null);
    assert.equal(splitView.pickSplitChat([], null), null);
  });

  it('lists split candidates without the active or ephemeral chats', () => {
    const ids = splitView
      .splitCandidates([c1, c2, { ...c1, chatId: 'e1', ephemeral: true }], 'c1')
      .map((c: ChatSummary) => c.chatId);
    assert.deepEqual(ids, ['c2']);
    assert.deepEqual(splitView.splitCandidates([], null), []);
  });

  it('resolves the secondary chat only when the stored split state is valid', () => {
    assert.equal(
      splitView.resolveSplitSecondary([c1, c2], 'c1', { open: true, chatId: 'c2' }),
      'c2',
    );
    assert.equal(
      splitView.resolveSplitSecondary([c1, c2], 'c1', { open: false, chatId: 'c2' }),
      null,
    );
    assert.equal(
      splitView.resolveSplitSecondary([c1, c2], 'c1', { open: true, chatId: 'missing' }),
      null,
    );
    assert.equal(
      splitView.resolveSplitSecondary([c1, c2], 'c1', { open: true, chatId: 'c1' }),
      null,
    );
    assert.equal(
      splitView.resolveSplitSecondary([c1, { ...c2, ephemeral: true }], 'c1', {
        open: true,
        chatId: 'c2',
      }),
      null,
    );
    assert.equal(
      splitView.resolveSplitSecondary([c1, { ...c2, archived: true }], 'c1', {
        open: true,
        chatId: 'c2',
      }),
      'c2',
    );
  });
});

describe('split view layout and divider', () => {
  it('renders two chat panes with a draggable divider between them on desktop', async () => {
    setSplitBreakpoint(true, 1400);
    useStore.setState({ splitOpen: true, splitChatId: 'c2', splitFocused: 'primary' });
    await mount(splitLayout(true, true, 260));
    await waitUntil(
      'secondary pane loaded',
      () => host.querySelector('.chatpane-secondary .msg-user') !== null,
    );

    const wrapper = host.querySelector('.split-view') as HTMLElement;
    assert.ok(wrapper, 'split wrapper renders');
    const panes = [...host.querySelectorAll('main.chatpane')] as HTMLElement[];
    assert.equal(panes.length, 2);
    assert.ok(host.querySelector('main.chatpane-primary'));
    assert.ok(host.querySelector('main.chatpane-secondary'));
    assert.equal(wrapper.children.length, 3, 'primary, divider, secondary');
    assert.equal((panes[0] as HTMLElement).parentElement?.parentElement, wrapper);
    assert.equal((panes[1] as HTMLElement).parentElement?.parentElement, wrapper);

    const divider = host.querySelector(
      '[role="separator"][aria-label="Resize split view"]',
    ) as HTMLElement;
    assert.ok(divider, 'the divider is a ResizeHandle');
    assert.equal(divider.getAttribute('aria-orientation'), 'vertical');
    assert.equal(divider.getAttribute('aria-valuenow'), String(Math.round(0.5 * 1140)));
    assert.equal(panes[0]!.parentElement?.style.flexGrow, '0.5');
    assert.equal(panes[1]!.parentElement?.style.flexGrow, '0.5');
    assert.equal(panes[0]!.style.height, '', 'the divider changes widths only');
    assert.equal(panes[1]!.style.height, '');
  });

  it('drags the divider to change the split ratio and persists it', async () => {
    setSplitBreakpoint(true, 1400);
    useStore.setState({ splitOpen: true, splitChatId: 'c2' });
    await mount(splitLayout(true, true, 260));
    await waitUntil(
      'secondary pane loaded',
      () => host.querySelector('.chatpane-secondary .msg-user') !== null,
    );

    const divider = host.querySelector(
      '[role="separator"][aria-label="Resize split view"]',
    ) as HTMLElement;
    assert.ok(divider);
    const before = panelSizes.loadSplitRatio();
    act(() => {
      divider.dispatchEvent(
        new w.KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true, cancelable: true }),
      );
    });
    const saved = Number(w.localStorage.getItem(panelSizes.SPLIT_RATIO_KEY));
    assert.ok(saved > before, 'ArrowLeft on a right-side divider widens the primary pane');
    assert.equal(panelSizes.loadSplitRatio(), saved);

    // Double-click resets it back to the default and saves that.
    act(() => {
      divider.dispatchEvent(new w.MouseEvent('dblclick', { bubbles: true }));
    });
    assert.equal(panelSizes.loadSplitRatio(), panelSizes.DEFAULT_SPLIT_RATIO);
  });

  it('the secondary pane is a read-only snapshot with a disabled composer and the reason', async () => {
    setSplitBreakpoint(true, 1400);
    useStore.setState({ splitOpen: true, splitChatId: 'c2' });
    await mount(splitLayout());

    await waitUntil(
      'secondary transcript',
      () => host.querySelector('.chatpane-secondary .msg-user') !== null,
    );
    const second = host.querySelector('.chatpane-secondary') as HTMLElement;
    assert.match(second.textContent ?? '', /hello from c2/);
    assert.match(second.querySelector('.pane-readonly-pill')?.textContent ?? '', /Read-only/);
    const composer = second.querySelector('textarea.composer-input') as HTMLTextAreaElement;
    assert.ok(composer, 'the disabled composer renders');
    assert.equal(composer.disabled, true);
    assert.match(
      second.querySelector('.composer-readonly-note')?.textContent ?? '',
      /read-only snapshot/i,
    );
  });

  it('restores the split state through the store actions and saves it', () => {
    useStore.getState().openSplit('c2');
    assert.equal(useStore.getState().splitOpen, true);
    assert.equal(useStore.getState().splitChatId, 'c2');
    assert.deepEqual(
      JSON.parse(w.localStorage.getItem(splitView.SPLIT_VIEW_KEY)),
      { open: true, chatId: 'c2' },
    );

    useStore.getState().closeSplit();
    assert.equal(useStore.getState().splitOpen, false);
    assert.equal(useStore.getState().splitChatId, 'c2', 'the second chat is remembered');
    assert.deepEqual(
      JSON.parse(w.localStorage.getItem(splitView.SPLIT_VIEW_KEY)),
      { open: false, chatId: 'c2' },
    );
  });

  it('openSplit rejects the active, missing, and ephemeral chats', () => {
    useStore.getState().openSplit('c1');
    assert.equal(useStore.getState().splitOpen, false);
    assert.equal(useStore.getState().splitChatId, null);
    assert.equal(w.localStorage.getItem(splitView.SPLIT_VIEW_KEY), null);

    useStore.getState().openSplit('missing');
    assert.equal(useStore.getState().splitOpen, false);
    assert.equal(useStore.getState().splitChatId, null);

    act(() => useStore.setState({ chats: [c1, { ...c2, ephemeral: true }], activeId: 'c1' }));
    useStore.getState().openSplit('c2');
    assert.equal(useStore.getState().splitOpen, false);

    act(() => useStore.setState({ chats: [c1, c2], activeId: 'c1' }));
    useStore.getState().openSplit('c2');
    assert.equal(useStore.getState().splitOpen, true);
    assert.equal(useStore.getState().splitChatId, 'c2');
  });

  it('toggleSplit no-ops without another chat and normalizes stale state', () => {
    act(() => useStore.setState({ chats: [c1], activeId: 'c1', splitOpen: false, splitChatId: null }));
    useStore.getState().toggleSplit(splitView.pickSplitChat(useStore.getState().chats, 'c1'));
    assert.equal(useStore.getState().splitOpen, false);
    useStore.getState().toggleSplit();
    assert.equal(useStore.getState().splitOpen, false);
    assert.equal(useStore.getState().splitChatId, null);

    act(() =>
      useStore.setState({
        chats: [c1, c2],
        activeId: 'c1',
        splitOpen: true,
        splitChatId: 'missing',
      }),
    );
    useStore.getState().toggleSplit();
    assert.equal(useStore.getState().splitOpen, true);
    assert.equal(useStore.getState().splitChatId, 'c2');
    assert.deepEqual(
      JSON.parse(w.localStorage.getItem(splitView.SPLIT_VIEW_KEY)),
      { open: true, chatId: 'c2' },
    );
  });
});

describe('split entry points and focus', () => {
  it('sidebar row menu offers Split right only when desktop split is available', async () => {
    const splitCalls: string[] = [];
    const renderSidebar = (onSplit?: (id: string) => void) =>
      mount(
        createElement(
          MemoryRouter,
          null,
          createElement(Sidebar, {
            sessions: [c1, c2],
            activeId: 'c1',
            loadingId: null,
            onOpen: () => {},
            onPrefetch: () => {},
            onNew: () => {},
            onDelete: () => {},
            onRename: () => {},
            onPin: () => {},
            onLock: () => {},
            onSplit,
          }),
        ),
      );

    await renderSidebar((id: string) => splitCalls.push(id));
    // The active row cannot be split beside itself.
    click(host.querySelectorAll('button[aria-label="Session actions"]')[0]);
    assert.equal(
      [...w.document.querySelectorAll('.menu-item')].some(
        (b: Element) => b.textContent?.trim() === 'Split right',
      ),
      false,
      'the active row has no Split right',
    );
    act(() => w.document.dispatchEvent(new w.KeyboardEvent('keydown', { key: 'Escape' })));

    click(host.querySelectorAll('button[aria-label="Session actions"]')[1]);
    const splitItem = [...w.document.querySelectorAll('.menu-item')].find(
      (b: Element) => b.textContent?.trim() === 'Split right',
    ) as HTMLElement | undefined;
    assert.ok(splitItem, 'Split right is in the row menu');
    click(splitItem);
    assert.deepEqual(splitCalls, ['c2']);

    act(() => w.document.dispatchEvent(new w.KeyboardEvent('keydown', { key: 'Escape' })));
    await renderSidebar(undefined);
    click(host.querySelectorAll('button[aria-label="Session actions"]')[0]);
    assert.equal(
      [...w.document.querySelectorAll('.menu-item')].some(
        (b: Element) => b.textContent?.trim() === 'Split right',
      ),
      false,
      'below the breakpoint the menu entry is absent',
    );
  });

  it('the header split toggle renders on desktop, toggles and persists', async () => {
    setSplitBreakpoint(true, 1400);
    await mount(splitLayout());

    const toggle = host.querySelector('button.split-toggle') as HTMLButtonElement;
    assert.ok(toggle, 'the split header button renders');
    assert.equal(toggle.getAttribute('aria-label'), 'Split view');
    assert.equal(toggle.getAttribute('aria-pressed'), 'false');
    assert.equal(toggle.disabled, false);
    click(toggle);
    assert.equal(useStore.getState().splitOpen, true);
    assert.equal(useStore.getState().splitChatId, 'c2');
    assert.equal(
      useStore.getState().splitChatId,
      splitView.pickSplitChat(useStore.getState().chats, useStore.getState().activeId),
    );
    assert.deepEqual(
      JSON.parse(w.localStorage.getItem(splitView.SPLIT_VIEW_KEY)),
      { open: true, chatId: 'c2' },
    );

    await waitUntil('split rendered', () => host.querySelector('.split-view') !== null);
    assert.equal(host.querySelectorAll('main.chatpane').length, 2);
    assert.ok(host.querySelector('[aria-label="Resize split view"]'));
    const activeToggle = host.querySelector('button.split-toggle') as HTMLButtonElement;
    assert.equal(activeToggle.getAttribute('aria-pressed'), 'true');
    assert.equal(activeToggle.getAttribute('aria-label'), 'Close split view');

    click(activeToggle);
    await waitUntil('split closed', () => host.querySelector('.split-view') === null);
    assert.equal(useStore.getState().splitOpen, false);
    assert.equal(useStore.getState().splitChatId, 'c2');
    assert.equal(host.querySelectorAll('main.chatpane').length, 1);
    assert.equal(host.querySelector('[aria-label="Resize split view"]'), null);
    assert.equal(
      (host.querySelector('button.split-toggle') as HTMLButtonElement).getAttribute('aria-pressed'),
      'false',
    );
  });

  it('disables the split toggle when there is no other chat', async () => {
    setSplitBreakpoint(true, 1400);
    act(() => useStore.setState({ chats: [c1], activeId: 'c1', splitOpen: false, splitChatId: null }));
    await mount(splitLayout());

    const toggle = host.querySelector('button.split-toggle') as HTMLButtonElement;
    assert.ok(toggle, 'the split header button renders');
    assert.equal(toggle.disabled, true);
    assert.equal(toggle.getAttribute('title'), 'Open another chat to split');
    assert.equal(toggle.getAttribute('aria-label'), 'Split view');
    assert.equal(toggle.getAttribute('aria-pressed'), 'false');
    click(toggle);
    assert.equal(useStore.getState().splitOpen, false);
    assert.equal(useStore.getState().splitChatId, null);
    assert.equal(useStore.getState().splitOpen, false);
    assert.equal(host.querySelector('.split-view'), null);
    assert.equal(host.querySelector('[aria-label="Resize split view"]'), null);
    assert.equal(host.querySelectorAll('main.chatpane').length, 1);
  });

  it('renders no split wrapper or divider for stale persisted split state', async () => {
    setSplitBreakpoint(true, 1400);
    for (const splitChatId of ['missing', 'c1']) {
      act(() =>
        useStore.setState({
          chats: [c1, c2],
          activeId: 'c1',
          splitOpen: true,
          splitChatId,
        }),
      );
      await mount(splitLayout());
      assert.equal(host.querySelector('.split-view'), null, `no wrapper for ${splitChatId}`);
      assert.equal(
        host.querySelector('[aria-label="Resize split view"]'),
        null,
        `no divider for ${splitChatId}`,
      );
      assert.equal(host.querySelectorAll('main.chatpane').length, 1);
      const toggle = host.querySelector('button.split-toggle') as HTMLButtonElement;
      assert.equal(toggle.getAttribute('aria-pressed'), 'false');
    }
  });

  it('the split toggle is absent below 1024px', async () => {
    setSplitBreakpoint(false, 900);
    await mount(createElement(ChatPane, { isDraft: false, navOpen: true, onToggleNav: () => {} }));
    assert.equal(host.querySelector('button.split-toggle'), null);
  });

  it('pane headers carry Replace with new chat and Remove from split', async () => {
    setSplitBreakpoint(true, 1400);
    useStore.setState({ splitOpen: true, splitChatId: 'c2' });
    const calls: string[] = [];
    const origStartDraft = sessionController.startDraft;
    const origGoToChat = sessionController.goToChat;
    sessionController.startDraft = () => calls.push('startDraft');
    sessionController.goToChat = (id: string) => calls.push(`goToChat:${id}`);

    try {
      await mount(splitLayout());
      await waitUntil(
        'secondary pane loaded',
        () => host.querySelector('.chatpane-secondary .msg-user') !== null,
      );

      const openPaneMenu = (pane: Element) => {
        const button = pane.querySelector('button[aria-label="Pane actions"]') as HTMLElement;
        assert.ok(button, 'pane actions button');
        click(button);
        return [...w.document.querySelectorAll('.menu-item')].map((b: Element) =>
          b.textContent?.trim(),
        );
      };

      const primaryItems = openPaneMenu(host.querySelector('.chatpane-primary')!);
      assert.ok(primaryItems.includes('Replace with new chat'));
      assert.ok(primaryItems.includes('Remove from split'));
      const primaryReplace = [...w.document.querySelectorAll('.menu-item')].find(
        (b: Element) => b.textContent?.trim() === 'Replace with new chat',
      ) as HTMLElement;
      click(primaryReplace);
      assert.deepEqual(calls, ['startDraft']);
      assert.equal(useStore.getState().splitOpen, true, 'replacing the primary keeps the split');

      const secondaryItems = openPaneMenu(host.querySelector('.chatpane-secondary')!);
      assert.ok(secondaryItems.includes('Replace with new chat'));
      assert.ok(secondaryItems.includes('Remove from split'));
      const secondaryRemove = [...w.document.querySelectorAll('.menu-item')].find(
        (b: Element) => b.textContent?.trim() === 'Remove from split',
      ) as HTMLElement;
      click(secondaryRemove);
      assert.equal(useStore.getState().splitOpen, false);
      assert.equal(host.querySelector('.chatpane-secondary'), null);

      // Removing the primary pane from the split leaves the second chat as the main one.
      act(() => useStore.getState().openSplit('c2'));
      await waitUntil(
        'secondary pane loaded again',
        () => host.querySelector('.chatpane-secondary .msg-user') !== null,
      );
      const removePrimary = (() => {
        click(
          host.querySelector('.chatpane-primary button[aria-label="Pane actions"]') as HTMLElement,
        );
        return [...w.document.querySelectorAll('.menu-item')].find(
          (b: Element) => b.textContent?.trim() === 'Remove from split',
        ) as HTMLElement;
      })();
      click(removePrimary);
      assert.equal(useStore.getState().splitOpen, false);
      assert.ok(calls.includes('goToChat:c2'), 'the primary switches to the remaining chat');
    } finally {
      sessionController.startDraft = origStartDraft;
      sessionController.goToChat = origGoToChat;
    }
  });

  it('focusing a pane makes it active and binds the workspace panel and status rail', async () => {
    setSplitBreakpoint(true, 1400);
    useStore.setState({ splitOpen: true, splitChatId: 'c2', splitFocused: 'primary' });
    await mount(splitLayout());
    await waitUntil(
      'secondary pane loaded',
      () => host.querySelector('.chatpane-secondary .msg-user') !== null,
    );

    const primary = host.querySelector('.chatpane-primary') as HTMLElement;
    const secondary = host.querySelector('.chatpane-secondary') as HTMLElement;
    assert.ok(primary.classList.contains('is-focused-pane'));
    assert.ok(!secondary.classList.contains('is-focused-pane'));
    assert.equal(primary.getAttribute('data-focused'), 'true');
    assert.equal(secondary.getAttribute('data-focused'), 'false');

    // Each pane's rail reads its own chat.
    assert.equal(
      primary.querySelector('.chat-rail-seg-cwd')?.getAttribute('title'),
      '/repo-a',
    );
    assert.equal(
      secondary.querySelector('.chat-rail-seg-cwd')?.getAttribute('title'),
      '/repo-b',
    );
    assert.equal(
      secondary.querySelector('.chat-rail-seg-branch .chat-rail-value')?.textContent,
      'feat/split',
    );

    // Focusing the secondary pane makes it active and moves the workspace panel there.
    const secondaryButton = secondary.querySelector('button[aria-label="Pane actions"]') as HTMLElement;
    act(() => {
      secondaryButton.focus();
    });
    assert.equal(useStore.getState().splitFocused, 'secondary');
    assert.ok(secondary.classList.contains('is-focused-pane'));
    assert.ok(!primary.classList.contains('is-focused-pane'));

    act(() => useStore.getState().setWorkspacePanelOpen(true));
    await waitUntil('workspace panel rendered', () => host.querySelector('.wsp') !== null);
    assert.equal(
      host.querySelector('.wsp')?.getAttribute('data-chat-id'),
      'c2',
      'the workspace panel is bound to the focused pane',
    );

    // Focusing the primary pane binds the workspace panel back to it.
    const primaryButton = primary.querySelector('button[aria-label="Pane actions"]') as HTMLElement;
    act(() => {
      primaryButton.focus();
    });
    assert.equal(useStore.getState().splitFocused, 'primary');
    assert.equal(host.querySelector('.wsp')?.getAttribute('data-chat-id'), 'c1');
  });
});

describe('split boundary and shortcuts', () => {
  it('below 1024px the split renders nothing even if state says open, and Cmd/Ctrl+\\ is absent', async () => {
    setSplitBreakpoint(false, 900);
    const origLoadPickers = sessionController.loadPickers;
    const origRefresh = sessionController.refreshSessions;
    const origSyncRoute = sessionController.syncRoute;
    sessionController.loadPickers = () => {};
    sessionController.refreshSessions = () => {};
    sessionController.syncRoute = () => {};
    try {
      useStore.setState({ splitOpen: true, splitChatId: 'c2', activeId: 'c1' });
      act(() => {
        root.unmount();
        root = createRoot(host);
        root.render(
          createElement(
            MemoryRouter,
            { initialEntries: ['/c/c1'] },
            createElement(
              Routes,
              null,
              createElement(
                Route,
                { element: createElement(Shell, { onLock: () => {} }) },
                createElement(Route, { path: '/c/:chatId', element: null }),
                createElement(Route, { path: '/', element: null }),
                createElement(Route, { path: '*', element: null }),
              ),
            ),
          ),
        );
      });

      assert.equal(host.querySelector('.split-view'), null);
      assert.equal(host.querySelector('.chatpane-secondary'), null);
      assert.equal(host.querySelector('button.split-toggle'), null);
      assert.equal(host.querySelector('button[aria-label="Pane actions"]'), null);

      // Reset the layout and try the shortcut: it must stay absent below the breakpoint.
      useStore.setState({ splitOpen: false, splitChatId: null });
      act(() => {
        w.dispatchEvent(new w.KeyboardEvent('keydown', { key: '\\', metaKey: true, bubbles: true }));
      });
      assert.equal(useStore.getState().splitOpen, false);

      // Selecting a sidebar row menu has no Split right either.
      click(
        [...host.querySelectorAll('button[aria-label="Session actions"]')].find(
          (b: Element) =>
            b.closest('.srow')?.textContent?.includes('Beta chat') ?? false,
        ),
      );
      assert.equal(
        [...w.document.querySelectorAll('.menu-item')].some(
          (b: Element) => b.textContent?.trim() === 'Split right',
        ),
        false,
      );
    } finally {
      sessionController.loadPickers = origLoadPickers;
      sessionController.refreshSessions = origRefresh;
      sessionController.syncRoute = origSyncRoute;
    }
  });

  it('Cmd/Ctrl+\\ toggles the split view on desktop', async () => {
    setSplitBreakpoint(true, 1400);
    const origLoadPickers = sessionController.loadPickers;
    const origRefresh = sessionController.refreshSessions;
    const origSyncRoute = sessionController.syncRoute;
    sessionController.loadPickers = () => {};
    sessionController.refreshSessions = () => {};
    sessionController.syncRoute = () => {};
    try {
      act(() => {
        root.unmount();
        root = createRoot(host);
        root.render(
          createElement(
            MemoryRouter,
            { initialEntries: ['/c/c1'] },
            createElement(
              Routes,
              null,
              createElement(
                Route,
                { element: createElement(Shell, { onLock: () => {} }) },
                createElement(Route, { path: '/c/:chatId', element: null }),
                createElement(Route, { path: '/', element: null }),
                createElement(Route, { path: '*', element: null }),
              ),
            ),
          ),
        );
      });

      act(() => {
        w.dispatchEvent(new w.KeyboardEvent('keydown', { key: '\\', metaKey: true, bubbles: true }));
      });
      assert.equal(useStore.getState().splitOpen, true);
      assert.equal(useStore.getState().splitChatId, 'c2');
      await waitUntil('split rendered', () => host.querySelector('.split-view') !== null);
      assert.equal(host.querySelectorAll('main.chatpane').length, 2);
      await waitUntil(
        'secondary pane loaded',
        () => host.querySelector('.chatpane-secondary .msg-user') !== null,
      );

      act(() => {
        w.dispatchEvent(new w.KeyboardEvent('keydown', { key: '\\', ctrlKey: true, bubbles: true }));
      });
      assert.equal(useStore.getState().splitOpen, false);
      await waitUntil('split closed', () => host.querySelector('.split-view') === null);
      assert.equal(host.querySelectorAll('main.chatpane').length, 1);
    } finally {
      sessionController.loadPickers = origLoadPickers;
      sessionController.refreshSessions = origRefresh;
      sessionController.syncRoute = origSyncRoute;
    }
  });

  it('keeps the split css scoped to widths and a full border focus indicator', () => {
    const CSS = fs
      .readFileSync(path.resolve(import.meta.dirname, '../web/src/styles/app.css'), 'utf8')
      .replace(/\/\*[\s\S]*?\*\//g, '');
    assert.match(CSS, /\.split-view\s*\{[^}]*display:\s*flex/);
    const splitPane = /\.split-pane\s*\{([^}]*)\}/.exec(CSS)?.[1] ?? '';
    assert.doesNotMatch(splitPane, /(?:^|[;\s])height\s*:/, 'the divider changes widths only');
    const focused = /\.chatpane\.is-focused-pane\s*\{([^}]*)\}/.exec(CSS)?.[1] ?? '';
    assert.match(focused, /box-shadow:\s*inset 0 0 0 2px var\(--frost\)/);
    assert.doesNotMatch(focused, /border-(left|right)/, 'no side stripe');
  });

  it('lists the split shortcut in the shortcuts modal', () => {
    const src = fs.readFileSync(
      path.resolve(import.meta.dirname, '../web/src/components/common/ShortcutsModal.tsx'),
      'utf8',
    );
    assert.match(src, /Toggle split view/);
    assert.match(src, /\\\\/);
  });
});
