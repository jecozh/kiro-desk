// Command Palette + frecency, /close archiving, thread icons, KiroConfigPanel, plan handoff,
// drag-and-drop context pills and the error shake animation, rendered in jsdom.

import { describe, it, before, beforeEach, afterEach, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import type {
  ChatDetail,
  ChatSummary,
  KiroConfigResponse,
  ModelInfo,
  TranscriptItem,
} from '@kiro-desk/shared';
import { emptyObservabilitySnapshot } from '@kiro-desk/shared';
import { installDomGlobals, waitFor } from './helpers.js';

type Any = any;

let createElement: Any;
let act: Any;
let createRoot: Any;
let MemoryRouter: Any;
let SearchModal: Any;
let Composer: Any;
let BUILT_IN_COMMANDS: Any;
let ChatPane: Any;
let Sidebar: Any;
let ChatsPage: Any;
let ThreadIconPicker: Any;
let renderThreadIcon: Any;
let THREAD_EMOJIS: Any;
let PROJECT_FILE_ICONS: Any;
let KiroConfigPanel: Any;
let WorkspacePanel: Any;
let PlanHandoffBanner: Any;
let extractLatestPlan: Any;
let isPlanMode: Any;
let handoffDismissKey: Any;
let TranscriptEntries: Any;
let groupToolCalls: Any;
let sessionController: Any;
let SessionController: Any;
let useStore: Any;
let usePreferences: Any;
let api: Any;
let frecency: Any;
let desktop: Any;
let root: Any;
let host: HTMLElement;
let w: Any;

const apiStubs = new Map<string, Any>();
const ctrlStubs = new Map<string, Any>();

const stubApi = (key: string, fn: Any) => {
  if (!apiStubs.has(key)) apiStubs.set(key, api[key]);
  api[key] = fn;
};

const stubCtrl = (key: string, fn: Any) => {
  if (!ctrlStubs.has(key)) ctrlStubs.set(key, sessionController[key]);
  sessionController[key] = fn;
};

const chat = (chatId: string, title: string, extra: Partial<ChatSummary> = {}): ChatSummary => ({
  chatId,
  title,
  cwd: '/work/proj',
  createdAt: '2026-01-01T00:00:00Z',
  updatedAt: new Date().toISOString(),
  liveness: 'dormant',
  running: false,
  pinned: false,
  ...extra,
});

const model = (modelId: string, modelName: string): ModelInfo => ({
  modelId,
  modelName,
  description: `${modelName} model`,
  contextWindowTokens: 200_000,
  rateMultiplier: 1,
  rateUnit: 'credit',
  isDefault: false,
});

const render = (el: Any) => {
  act(() => {
    root?.unmount();
    root = createRoot(host);
    root.render(el);
  });
};

const buttonWithLabel = (scope: ParentNode, label: string): HTMLElement | null =>
  ([...scope.querySelectorAll('button')] as HTMLElement[]).find(
    (b) => b.getAttribute('aria-label') === label,
  ) ?? null;

const click = (el: Element | null) => {
  assert.ok(el, 'element to click exists');
  act(() => {
    el!.dispatchEvent(new w.MouseEvent('click', { bubbles: true, cancelable: true }));
  });
};

const clickAsync = async (el: Element | null) => {
  assert.ok(el, 'element to click exists');
  await act(async () => {
    el!.dispatchEvent(new w.MouseEvent('click', { bubbles: true, cancelable: true }));
    await Promise.resolve();
  });
};

const keyDown = (el: Element, key: string, extra: Record<string, unknown> = {}) => {
  act(() => {
    el.dispatchEvent(new w.KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...extra }));
  });
};

const typeInput = (el: HTMLInputElement | HTMLTextAreaElement, value: string) => {
  const proto = el.tagName === 'TEXTAREA' ? w.HTMLTextAreaElement.prototype : w.HTMLInputElement.prototype;
  act(() => {
    Object.getOwnPropertyDescriptor(proto, 'value')!.set!.call(el, value);
    el.dispatchEvent(new w.Event('input', { bubbles: true }));
    el.dispatchEvent(new w.Event('change', { bubbles: true }));
  });
};

const dragEvent = (type: string, dataTransfer: Any) => {
  const event = new w.Event(type, { bubbles: true, cancelable: true });
  Object.defineProperty(event, 'dataTransfer', { configurable: true, value: dataTransfer });
  return event;
};

const detailFor = (summary: ChatSummary, head = 0): ChatDetail => ({
  summary,
  modes: [{ id: 'vibe', name: 'Vibe' }],
  currentModeId: 'vibe',
  transcript: [],
  transcriptTotal: 0,
  observability: emptyObservabilitySnapshot(),
  head,
});

before(async () => {
  ({ window: w, host, react: { createElement, act } } = await installDomGlobals([
    'localStorage',
    'history',
    'location',
    'File',
    'DataTransfer',
  ]));
  ({ createRoot } = await import('react-dom/client'));
  ({ MemoryRouter } = await import('react-router'));
  ({ SearchModal } = await import('../web/src/components/sessions/SearchModal.js'));
  ({ Composer } = await import('../web/src/components/chat/Composer.js'));
  ({ BUILT_IN_COMMANDS } = await import('../web/src/components/chat/ComposerPopover.js'));
  ({ ChatPane } = await import('../web/src/components/layout/ChatPane.js'));
  ({ Sidebar } = await import('../web/src/components/layout/Sidebar.js'));
  ({ ChatsPage } = await import('../web/src/components/layout/ChatsPage.js'));
  ({ ThreadIconPicker, renderThreadIcon, THREAD_EMOJIS, PROJECT_FILE_ICONS } = await import(
    '../web/src/components/chat/ThreadIconPicker.js'
  ));
  ({ KiroConfigPanel } = await import('../web/src/components/chat/KiroConfigPanel.js'));
  ({ WorkspacePanel } = await import('../web/src/components/chat/WorkspacePanel.js'));
  ({
    PlanHandoffBanner,
    extractLatestPlan,
    isPlanMode,
    handoffDismissKey,
  } = await import('../web/src/components/chat/PlanHandoffBanner.js'));
  ({ TranscriptEntries } = await import('../web/src/components/chat/TranscriptEntries.js'));
  ({ groupToolCalls } = await import('../web/src/util/toolGroups.js'));
  ({ sessionController, SessionController } = await import('../web/src/state/sessionController.js'));
  ({ useStore } = await import('../web/src/state/store.js'));
  ({ usePreferences } = await import('../web/src/state/preferences.js'));
  ({ api } = await import('../web/src/api/rest.js'));
  frecency = await import('../web/src/util/frecency.js');
  desktop = await import('../web/src/util/desktop.js');
  w.HTMLElement.prototype.scrollIntoView = () => {};
});

beforeEach(() => {
  w.localStorage.clear();
  w.document.body.innerHTML = '<div id="host"></div>';
  host = w.document.getElementById('host') as HTMLElement;
  useStore.getState().clearActive();
  useStore.setState({
    chats: [],
    projects: [],
    projectsLoaded: true,
    models: [],
    agents: [],
    defaultAgentId: 'vibe',
    modes: [],
    workspacePanelOpen: false,
    workspacePanelTab: 'files',
    terminalOpen: false,
    gitRefreshKey: 0,
    composerInsert: null,
    items: [],
    observability: { ...emptyObservabilitySnapshot(), turnStatus: 'idle', compacting: false },
  });
  usePreferences.setState({ theme: 'dark', width: 'standard', resolved: 'dark' });
  act(() => {
    root?.unmount();
  });
  root = null;
});

afterEach(() => {
  act(() => {
    root?.unmount();
  });
  root = null;
  for (const [key, value] of apiStubs) api[key] = value;
  apiStubs.clear();
  for (const [key, value] of ctrlStubs) sessionController[key] = value;
  ctrlStubs.clear();
  w.document.body.querySelectorAll('.menu-list-floating, .icon-picker-backdrop').forEach((el: Element) => el.remove());
});

after(() => {
  act(() => root?.unmount());
});

describe('frecency scoring and persistence', () => {
  const storage = () => {
    const map = new Map<string, string>();
    return {
      getItem: (k: string) => map.get(k) ?? null,
      setItem: (k: string, v: string) => void map.set(k, v),
    };
  };

  it('rewards frequency and decays with age', () => {
    const DAY = 86_400_000;
    const now = 1_700_000_000_000;
    assert.equal(frecency.frecencyScore(undefined, now), 0);
    const once = frecency.frecencyScore({ count: 1, lastUsed: now }, now);
    const thrice = frecency.frecencyScore({ count: 3, lastUsed: now }, now);
    assert.ok(thrice > once, 'more uses rank higher');
    const weekOld = frecency.frecencyScore({ count: 2, lastUsed: now }, now + 7 * DAY);
    assert.ok(Math.abs(weekOld - 1) < 1e-9, 'a week-old count of 2 decays to 1');
    const stale = frecency.frecencyScore({ count: 2, lastUsed: now }, now + 28 * DAY);
    assert.ok(stale < weekOld, 'older use ranks lower');
  });

  it('persists uses in localStorage and ranks repeated items first', () => {
    const s = storage();
    assert.deepEqual(frecency.loadFrecency(s), {});
    const t0 = 1_700_000_000_000;
    frecency.recordFrecency('nav:activity', t0, s);
    frecency.recordFrecency('nav:activity', t0 + 1000, s);
    frecency.recordFrecency('nav:chats', t0, s);
    const loaded = frecency.loadFrecency(s);
    assert.equal(loaded['nav:activity'].count, 2);
    assert.equal(loaded['nav:chats'].count, 1);
    const ranked = frecency.sortByFrecency(
      ['nav:chats', 'nav:activity'],
      (x) => x,
      loaded,
      { now: t0 + 2000 },
    );
    assert.deepEqual(ranked, ['nav:activity', 'nav:chats']);
  });

  it('survives blocked or malformed storage', () => {
    const bad = {
      getItem: () => '{not json',
      setItem: () => {
        throw new Error('blocked');
      },
    };
    assert.deepEqual(frecency.loadFrecency(bad), {});
    assert.doesNotThrow(() => frecency.saveFrecency({ a: { count: 1, lastUsed: 1 } }, bad));
  });
});

describe('Command Palette', () => {
  const openCommands = (onClose: () => void = () => {}) => {
    render(
      createElement(SearchModal, {
        sessions: [chat('c1', 'Alpha')],
        onOpen: () => {},
        onClose,
      }),
    );
    click(w.document.body.querySelector('.search-mode-btn'));
  };
  const input = () => w.document.body.querySelector('.search-modal-input') as HTMLInputElement;
  const rows = () => [...w.document.body.querySelectorAll('.search-result')] as HTMLElement[];
  const titles = () => rows().map((r) => r.querySelector('.search-result-title')?.textContent);

  beforeEach(() => {
    useStore.setState({
      activeId: 'c1',
      chatId: 'c1',
      chats: [chat('c1', 'Alpha')],
      projects: [
        { projectId: 'p1', name: 'Borealis', cwd: '/work/borealis', createdAt: '', lastUsedAt: '' },
      ],
      modes: [
        { id: 'plan', name: 'Plan' },
        { id: 'vibe', name: 'Vibe' },
      ],
      models: [model('opus', 'Opus'), model('sonnet', 'Sonnet')],
    });
  });

  it('keeps the Sessions/Messages radios and adds a Commands mode with navigation, git, panels, project, mode and model actions', () => {
    render(
      createElement(SearchModal, {
        sessions: [chat('c1', 'Alpha')],
        onOpen: () => {},
        onClose: () => {},
      }),
    );
    const radios = [...w.document.body.querySelectorAll('[role="radiogroup"] [role="radio"]')] as HTMLElement[];
    assert.deepEqual(radios.map((r) => r.textContent), ['Sessions', 'Messages']);
    assert.equal(w.document.body.querySelector('.search-result-cmd'), null, 'initially two radios only');
    click(w.document.body.querySelector('.search-mode-btn'));
    const list = w.document.body.querySelector('.search-results') as HTMLElement;
    assert.equal(list.getAttribute('aria-label'), 'Commands');
    assert.equal(w.document.body.querySelector('.search-mode-btn')?.getAttribute('aria-pressed'), 'true');
    const all = titles();
    for (const expected of [
      'Go to Activity',
      'Git: Open changes',
      'Toggle sidebar',
      'Open project Borealis',
      'New chat in Borealis',
      'Switch agent: Vibe',
      'Switch model: Opus',
    ]) {
      assert.ok(all.includes(expected), `commands include "${expected}"`);
    }
    assert.ok(rows().every((r) => r.querySelector('.search-result-enter')), 'every row reserves the enter hint');
  });

  it('executes navigation, project switching, panel toggles, theme/width and mode/model switches', async () => {
    const navigated: string[] = [];
    sessionController.attach({ navigate: (p: string) => navigated.push(p), onLock: () => {} });
    const changedAgents: string[] = [];
    const changedModels: string[] = [];
    stubCtrl('changeAgent', (id: string) => changedAgents.push(id));
    stubCtrl('changeModel', (id: string) => changedModels.push(id));
    const sidebarEvents: string[] = [];
    const onSidebar = () => sidebarEvents.push('sidebar');
    w.addEventListener('kiro-desk:toggle-sidebar', onSidebar);

    try {
      let closed = 0;
      openCommands(() => closed++);
      typeInput(input(), 'activity');
      assert.deepEqual(titles().slice(0, 1), ['Go to Activity']);
      keyDown(input(), 'Enter');
      await act(async () => {
        await Promise.resolve();
      });
      assert.equal(closed, 1);
      assert.deepEqual(navigated, ['/activity']);

      const run = async (query: string) => {
        openCommands();
        typeInput(input(), query);
        click(rows()[0]!);
        await act(async () => {
          await Promise.resolve();
        });
      };

      await run('open project borealis');
      assert.deepEqual(navigated.at(-1), '/p/p1/overview');

      await run('open files panel');
      assert.equal(useStore.getState().workspacePanelOpen, true);
      assert.equal(useStore.getState().workspacePanelTab, 'files');

      await run('toggle sidebar');
      assert.deepEqual(sidebarEvents, ['sidebar']);

      await run('open kiro config');
      assert.equal(useStore.getState().workspacePanelTab, 'config');

      await run('open terminal');
      assert.equal(useStore.getState().terminalOpen, true);

      await run('switch to light theme');
      assert.equal(usePreferences.getState().theme, 'light');

      await run('use wide chat width');
      assert.equal(usePreferences.getState().width, 'wide');

      await run('switch agent vibe');
      assert.deepEqual(changedAgents, ['vibe']);
      await run('switch model opus');
      assert.deepEqual(changedModels, ['opus']);
    } finally {
      w.removeEventListener('kiro-desk:toggle-sidebar', onSidebar);
    }
  });

  it('runs git actions: open changes, refresh and stage all', async () => {
    const staged: string[][] = [];
    assert.ok(BUILT_IN_COMMANDS.some((c: Any) => c.name === 'close'));
    stubApi('gitStatus', async () => ({
      isRepo: true,
      branch: 'main',
      files: [
        { path: 'src/a.ts', index: ' ', worktree: 'M', staged: false, untracked: false },
        { path: 'src/b.ts', index: 'M', worktree: ' ', staged: true, untracked: false },
        { path: 'new.txt', index: '?', worktree: '?', staged: false, untracked: true },
      ],
    }));
    stubApi('gitStage', async (_id: string, paths: string[]) => {
      staged.push(paths);
      return { ok: true };
    });
    useStore.setState({ workspacePanelOpen: false, workspacePanelTab: 'files' });

    openCommands();
    typeInput(input(), 'git open changes');
    click(rows()[0]!);
    assert.equal(useStore.getState().workspacePanelOpen, true);
    assert.equal(useStore.getState().workspacePanelTab, 'changes');

    const beforeRefresh = useStore.getState().gitRefreshKey;
    openCommands();
    typeInput(input(), 'git refresh changes');
    click(rows()[0]!);
    assert.equal(useStore.getState().gitRefreshKey, beforeRefresh + 1);

    openCommands();
    typeInput(input(), 'git stage all');
    click(rows()[0]!);
    await waitFor('stage all', () => staged.length === 1);
    assert.deepEqual(staged[0]!.sort(), ['new.txt', 'src/a.ts']);
  });

  it('ranks a repeated command higher via frecency across opens', async () => {
    openCommands();
    const initial = titles();
    assert.ok(initial.indexOf('Go to Activity') > 0, 'not first before using it');
    typeInput(input(), 'go to activity');
    click(rows()[0]!);
    await act(async () => {
      await Promise.resolve();
    });
    assert.ok(w.localStorage.getItem(frecency.FRECENCY_STORAGE_KEY)?.includes('nav:activity'));

    openCommands();
    assert.equal(titles()[0], 'Go to Activity', 'repeated command rises to the top');
  });

  it('supports keyboard navigation in Commands mode', async () => {
    const modelCalls: string[] = [];
    stubCtrl('changeModel', (id: string) => modelCalls.push(id));
    let closed = 0;
    openCommands(() => closed++);
    typeInput(input(), 'switch model');
    assert.deepEqual(titles().slice(0, 2), ['Switch model: Opus', 'Switch model: Sonnet']);
    keyDown(input(), 'ArrowDown');
    keyDown(input(), 'Enter');
    await act(async () => {
      await Promise.resolve();
    });
    assert.deepEqual(modelCalls, ['sonnet']);
    assert.equal(closed, 1);
  });
});

describe('thread archiving', () => {
  it('lists /close in built-in commands and archives through the API while clearing the input', async () => {
    const archiveCalls: [string, boolean][] = [];
    stubApi('archiveChat', async (id: string, archived: boolean) => {
      archiveCalls.push([id, archived]);
      return { ok: true };
    });
    stubApi('listChats', async () => ({ chats: [chat('c1', 'Alpha', { archived: true })] }));
    useStore.setState({ activeId: 'c1', chatId: 'c1', chats: [chat('c1', 'Alpha')] });

    render(createElement(Composer, { chatId: 'c1', connStatus: 'connected' }));
    const textarea = host.querySelector('textarea.composer-input') as HTMLTextAreaElement;
    typeInput(textarea, '/close');
    const option = [...host.querySelectorAll('.composer-popover-item')].find(
      (el) => el.querySelector('.composer-popover-label')?.textContent === '/close',
    );
    assert.ok(option, '/close appears in the command popover');
    keyDown(textarea, 'Enter');
    await waitFor('archive API call', () => archiveCalls.length === 1);
    assert.deepEqual(archiveCalls, [['c1', true]]);
    assert.equal(textarea.value, '');
    assert.equal(useStore.getState().chats.find((c) => c.chatId === 'c1')?.archived, true);
  });

  it('tracks archived state from controller responses and avoids opening a socket for archived chats', async () => {
    const archiveCalls: [string, boolean][] = [];
    const socketEvents: string[] = [];
    const base = chat('c1', 'Archived chat', { archived: true });
    let current = base;
    const mockApi = {
      listChats: async () => ({ chats: [current] }),
      getChat: async () => detailFor(current),
      createChat: async () => detailFor(current),
      adoptExternalSession: async () => detailFor(current),
      deleteChat: async () => ({ ok: true }),
      renameChat: async () => ({ ok: true }),
      pinChat: async () => ({ ok: true }),
      archiveChat: async (id: string, archived: boolean) => {
        archiveCalls.push([id, archived]);
        current = { ...base, archived };
        return { ok: true };
      },
      setChatIcon: async () => ({ ok: true }),
      reloadChat: async () => detailFor(current),
      branchChat: async () => detailFor(current),
      rewindChat: async () => detailFor(current),
      models: async () => ({ models: [] }),
      agents: async () => ({ agents: [], defaultAgentId: 'vibe' }),
      listProjects: async () => ({ projects: [] }),
      createProject: async () => {
        throw new Error('unused');
      },
      renameProject: async () => ({ ok: true }),
      deleteProject: async () => ({ ok: true }),
    };
    const ctrl = new SessionController({
      api: mockApi,
      listCoalesceMs: 1,
      createSocket: () => ({
        connect() {
          socketEvents.push('connect');
        },
        close() {
          socketEvents.push('close');
        },
        reset() {},
        prompt: () => true,
        steer: () => true,
        choice: () => true,
        cancel() {},
        setMode() {},
        setModel() {},
        setEffort() {},
        watchPaths() {},
        execCommand() {},
      }),
    });
    ctrl.attach({ navigate: () => {}, onLock: () => {} });

    try {
      await ctrl.openChat('c1');
      assert.equal(useStore.getState().chats.find((c) => c.chatId === 'c1')?.archived, true);
      assert.deepEqual(socketEvents, [], 'an archived chat never connects or spawns a process');

      await ctrl.archiveChat('c1', false);
      assert.deepEqual(archiveCalls, [['c1', false]]);
      assert.equal(useStore.getState().chats.find((c) => c.chatId === 'c1')?.archived, false);
      assert.ok(socketEvents.includes('connect'), 'unarchiving reopens the interactive session');
    } finally {
      ctrl.closeSocket();
      await new Promise((r) => setTimeout(r, 10));
      useStore.getState().clearActive();
    }
  });

  it('replaces Composer with a read-only archived banner and restores prompting on Unarchive', async () => {
    const archivedCalls: [string, boolean][] = [];
    stubCtrl('archiveChat', async (id: string, archived: boolean) => {
      archivedCalls.push([id, archived]);
      useStore.getState().setChatArchived(id, archived);
    });
    useStore.setState({
      activeId: 'c1',
      chatId: 'c1',
      chats: [chat('c1', 'Archived', { archived: true })],
    });
    render(createElement(ChatPane, { isDraft: false, navOpen: true, onToggleNav: () => {} }));
    assert.ok(host.querySelector('.archived-banner'));
    assert.equal(host.querySelector('.composer'), null, 'no composer while archived');
    assert.equal(host.querySelector('textarea.composer-input'), null);
    assert.match(host.querySelector('.archived-banner')!.textContent ?? '', /archived/i);

    await clickAsync(host.querySelector('.archived-unarchive'));
    assert.deepEqual(archivedCalls, [['c1', false]]);
    assert.equal(host.querySelector('.archived-banner'), null);
    assert.ok(host.querySelector('textarea.composer-input'), 'composer is back after unarchiving');
  });

  it('wires Archive/Unarchive in the sidebar row menu and lists archived chats in their own section', () => {
    const actions: [string, boolean][] = [];
    const sessions = [chat('s1', 'Live chat'), chat('s2', 'Old chat', { archived: true })];
    render(
      createElement(
        MemoryRouter,
        null,
        createElement(Sidebar, {
          sessions,
          activeId: 's1',
          loadingId: null,
          onOpen: () => {},
          onPrefetch: () => {},
          onNew: () => {},
          onViewAll: () => {},
          onDelete: () => {},
          onRename: () => {},
          onPin: () => {},
          onArchive: (id: string, archived: boolean) => actions.push([id, archived]),
          onLock: () => {},
        }),
      ),
    );
    const sections = [...host.querySelectorAll('.sidebar-section')].map((el) => el.getAttribute('aria-label'));
    assert.deepEqual(sections, ['Chats', 'Archived']);
    assert.deepEqual(
      [...host.querySelectorAll('.sidebar-section[aria-label="Archived"] .srow-title')].map((t) => t.textContent),
      ['Old chat'],
    );
    const menus = [...host.querySelectorAll('button[aria-label="Session actions"]')] as HTMLElement[];
    click(menus[0]!);
    click([...w.document.body.querySelectorAll('.menu-item')].find((b: Element) => b.textContent === 'Archive')!);
    assert.deepEqual(actions, [['s1', true]]);

    click(menus[1]!);
    const unarchive = [...w.document.body.querySelectorAll('.menu-item')].find(
      (b: Element) => b.textContent === 'Unarchive',
    );
    assert.ok(unarchive, 'archived rows offer Unarchive');
    click(unarchive);
    assert.deepEqual(actions, [['s1', true], ['s2', false]]);
  });

  it('filters chats with Active / Archived tabs on the chats page', () => {
    render(
      createElement(
        MemoryRouter,
        null,
        createElement(ChatsPage, {
          chats: [chat('a1', 'Active chat'), chat('a2', 'Archived chat', { archived: true })],
          navOpen: false,
          onToggleNav: () => {},
          onNew: () => {},
        }),
      ),
    );
    const tabs = [...host.querySelectorAll('[role="tab"]')] as HTMLElement[];
    assert.deepEqual(tabs.map((t) => t.textContent), ['Active', 'Archived']);
    const titles = () => [...host.querySelectorAll('.chats-title')].map((t) => t.textContent);
    assert.deepEqual(titles(), ['Active chat']);
    assert.equal(tabs[0]!.getAttribute('aria-selected'), 'true');
    click(tabs[1]!);
    assert.deepEqual(titles(), ['Archived chat']);
    assert.equal(tabs[1]!.getAttribute('aria-selected'), 'true');
    click(tabs[0]!);
    assert.deepEqual(titles(), ['Active chat']);
  });
});

describe('ThreadIconPicker and custom thread icons', () => {
  it('offers emoji and project-file SVG icons, selects one and can remove it', () => {
    const picked: (string | null)[] = [];
    let closed = 0;
    render(
      createElement(ThreadIconPicker, {
        icon: null,
        onSelect: (v: string | null) => picked.push(v),
        onClose: () => closed++,
      }),
    );
    const dialog = w.document.body.querySelector('.icon-picker') as HTMLElement;
    assert.ok(dialog);
    assert.equal(dialog.querySelectorAll('.icon-picker-emoji').length, THREAD_EMOJIS.length);
    assert.equal(dialog.querySelectorAll('.icon-picker-svg').length, PROJECT_FILE_ICONS.length);
    assert.equal(w.document.body.querySelectorAll('.icon-picker-svg svg').length, PROJECT_FILE_ICONS.length);
    click(buttonWithLabel(dialog, 'Use 🐛 icon'));
    assert.deepEqual(picked, ['🐛']);
    assert.equal(closed, 1);

    render(
      createElement(ThreadIconPicker, {
        icon: '🐛',
        onSelect: (v: string | null) => picked.push(v),
        onClose: () => {},
      }),
    );
    const remove = buttonWithLabel(w.document.body, 'Remove icon') as HTMLButtonElement;
    assert.equal(remove.disabled, false);
    click(remove);
    assert.deepEqual(picked, ['🐛', null]);
  });

  it('renders emoji and project-file icons as theme-aware SVG', () => {
    const emoji = renderThreadIcon('🐛') as Any;
    assert.equal(emoji.props.children, '🐛');
    const svgIcon = renderThreadIcon('file-code') as Any;
    assert.ok(svgIcon.props.children, 'an SVG component is rendered for a known icon id');
    assert.equal(renderThreadIcon(null), null);
  });

  it('wires the picker into sidebar rows and the chat header, persisting through api.setChatIcon', async () => {
    const iconCalls: [string, string | null][] = [];
    stubApi('setChatIcon', async (id: string, icon: string | null) => {
      iconCalls.push([id, icon]);
      return { ok: true };
    });
    stubApi('listChats', async () => ({
      chats: [chat('c1', 'Alpha', { icon: 'file-code' })],
    }));
    stubApi('gitStatus', async () => ({ isRepo: false, files: [] }));
    stubApi('tree', async () => ({ cwd: '/work/proj', relativeTo: '', entries: [] }));

    const sidebarIconCalls: [string, string | null][] = [];
    render(
      createElement(
        MemoryRouter,
        null,
        createElement(Sidebar, {
          sessions: [chat('c1', 'Alpha', { icon: '🐛' })],
          activeId: 'c1',
          loadingId: null,
          onOpen: () => {},
          onPrefetch: () => {},
          onNew: () => {},
          onViewAll: () => {},
          onDelete: () => {},
          onRename: () => {},
          onPin: () => {},
          onSetIcon: (id: string, icon: string | null) => sidebarIconCalls.push([id, icon]),
          onLock: () => {},
        }),
      ),
    );
    assert.match(host.querySelector('.srow-custom-icon')?.textContent ?? '', /🐛/);
    click(host.querySelector('button[aria-label="Session actions"]'));
    click([...w.document.body.querySelectorAll('.menu-item')].find((b: Element) => b.textContent === 'Icon…')!);
    const picker = w.document.body.querySelector('.icon-picker') as HTMLElement;
    assert.ok(picker);
    click(buttonWithLabel(picker, 'Use Code file icon'));
    assert.deepEqual(sidebarIconCalls, [['c1', 'file-code']]);

    useStore.setState({
      activeId: 'c1',
      chatId: 'c1',
      chats: [chat('c1', 'Alpha')],
      connStatus: 'connected',
    });
    render(createElement(ChatPane, { isDraft: false, navOpen: true, onToggleNav: () => {} }));
    const trigger = host.querySelector('button[aria-label="Choose chat icon"]') as HTMLButtonElement;
    assert.ok(trigger);
    click(trigger);
    click(buttonWithLabel(w.document.body, 'Use 🚀 icon'));
    await waitFor('setChatIcon call', () => iconCalls.length === 1);
    assert.deepEqual(iconCalls, [['c1', '🚀']]);
    assert.equal(useStore.getState().chats.find((c) => c.chatId === 'c1')?.icon, '🚀');
    assert.match(host.querySelector('button[aria-label="Choose chat icon"]')?.textContent ?? '', /🚀/);
  });
});

describe('KiroConfigPanel and Config workspace tab', () => {
  const config: KiroConfigResponse = {
    agents: [
      {
        name: 'frontend-agent',
        description: 'Builds the UI',
        path: '/work/proj/.kiro/agents/frontend-agent.json',
        relativePath: '.kiro/agents/frontend-agent.json',
        scope: 'project',
        group: 'frontend',
        stack: 'frontend',
        config: { name: 'frontend-agent', tools: ['read', 'write'] },
      },
      {
        name: 'kiro-desk',
        description: 'Global helper',
        path: '/home/.kiro/agents/kiro-desk.json',
        scope: 'global',
        group: 'global',
        config: { name: 'kiro-desk' },
      },
    ],
    skills: [
      {
        name: 'deploy',
        description: 'Deploy the app',
        path: '/work/proj/.kiro/skills/deploy/SKILL.md',
        relativePath: '.kiro/skills/deploy/SKILL.md',
        scope: 'project',
      },
    ],
    steering: [
      {
        name: 'style',
        description: 'Coding style',
        path: '/work/proj/.kiro/steering/style.md',
        relativePath: '.kiro/steering/style.md',
        scope: 'project',
        inclusion: 'auto',
      },
    ],
    mcpServers: [
      {
        name: 'figma',
        command: 'npx',
        args: ['-y', 'figma-mcp'],
        envKeys: ['FIGMA_API_KEY'],
        disabled: false,
        path: '/work/proj/.kiro/settings/mcp.json',
        scope: 'project',
      },
    ],
  };

  it('shows collapsible groups for agents by stack/scope, skills, steering and MCP servers (env keys only)', async () => {
    stubApi('kiroConfig', async () => config);
    const agentCalls: string[] = [];
    stubCtrl('changeAgent', (id: string) => agentCalls.push(id));
    useStore.setState({
      activeId: 'c1',
      chatId: 'c1',
      modes: [
        { id: 'frontend-agent', name: 'Frontend Agent' },
        { id: 'vibe', name: 'Vibe' },
      ],
    });
    render(createElement(KiroConfigPanel, { chatId: 'c1' }));
    await waitFor('kiro config loaded', () => host.textContent!.includes('frontend-agent'));

    const sections = [...host.querySelectorAll('.cfg-section')].map((s) => s.getAttribute('aria-label'));
    assert.deepEqual(sections, ['Agents', 'Skills', 'Steering Rules', 'MCP Servers']);
    assert.deepEqual(
      [...host.querySelectorAll('.cfg-subhead')].map((s) => s.textContent?.replace(/\d+$/, '').trim()),
      ['frontend', 'global'],
    );
    assert.match(host.textContent ?? '', /Builds the UI/);
    assert.match(host.textContent ?? '', /deploy/);
    assert.match(host.textContent ?? '', /Coding style/);
    assert.match(host.textContent ?? '', /env: FIGMA_API_KEY/);
    assert.doesNotMatch(host.textContent ?? '', /figma-secret-value/);

    // Switch agent when available.
    const frontend = [...host.querySelectorAll('button.cfg-item-main')].find(
      (b) => b.textContent?.includes('frontend-agent'),
    ) as HTMLElement;
    click(frontend);
    assert.deepEqual(agentCalls, ['frontend-agent']);

    // Preview agent JSON.
    const jsonBtn = host.querySelector('button[aria-label="Preview frontend-agent JSON"]') as HTMLButtonElement;
    assert.equal(jsonBtn.getAttribute('aria-expanded'), 'false');
    click(jsonBtn);
    assert.equal(jsonBtn.getAttribute('aria-expanded'), 'true');
    assert.match(host.querySelector('.cfg-json')?.textContent ?? '', /"tools"/);

    // Collapse a group.
    const agentsHead = host.querySelector('#cfg-head-agents') as HTMLButtonElement;
    click(agentsHead);
    assert.equal(agentsHead.getAttribute('aria-expanded'), 'false');

    // Project skill previews through the workspace preview.
    const skillBtn = [...host.querySelectorAll('button.cfg-item-main')].find(
      (b) => b.textContent?.includes('deploy'),
    ) as HTMLElement;
    click(skillBtn);
    assert.equal(useStore.getState().previewPath, '.kiro/skills/deploy/SKILL.md');
    assert.ok(host.querySelector('button[aria-label="Refresh kiro config"]'));
  });

  it('registers a Config tab in WorkspacePanel', async () => {
    stubApi('tree', async () => ({ cwd: '/work/proj', relativeTo: '', entries: [] }));
    stubApi('gitStatus', async () => ({ isRepo: false, files: [] }));
    stubApi('kiroConfig', async () => config);
    useStore.setState({
      activeId: 'c1',
      chatId: 'c1',
      chats: [chat('c1', 'Alpha')],
      workspacePanelOpen: true,
      workspacePanelTab: 'files',
    });
    render(createElement(WorkspacePanel, { chatId: 'c1' }));
    const tabs = [...host.querySelectorAll('[role="tab"]')] as HTMLButtonElement[];
    assert.deepEqual(tabs.map((t) => t.textContent), ['Files', 'Changes', 'Artifacts', 'Workflow', 'Config']);
    click(tabs[4]!);
    assert.equal(useStore.getState().workspacePanelTab, 'config');
    await waitFor('config panel', () => host.textContent!.includes('Kiro config') && host.textContent!.includes('frontend-agent'));
  });
});

describe('PlanHandoffBanner', () => {
  const planItems: TranscriptItem[] = [
    { type: 'message', message: { id: 'u1', role: 'user', text: 'Plan the feature' } },
    {
      type: 'message',
      message: {
        id: 'a1',
        role: 'assistant',
        text: 'Plan:\n1. Add API\n2. Write tests\nSee specs/feature.md',
      },
    },
  ];
  const setContext = (pct: number, modeId: string) => {
    useStore.setState({
      activeId: 'c1',
      chatId: 'c1',
      items: planItems,
      currentModeId: modeId,
      modes: [
        { id: 'plan', name: 'Plan' },
        { id: 'vibe', name: 'Vibe' },
        { id: 'kiro-desk', name: 'Kiro Desk' },
      ],
      observability: { ...emptyObservabilitySnapshot(), contextUsagePercentage: pct },
    });
  };

  it('recognises planning modes and extracts the latest plan plus a linked spec file', () => {
    assert.equal(isPlanMode('plan'), true);
    assert.equal(isPlanMode('architect'), true);
    assert.equal(isPlanMode('spec-writer'), true);
    assert.equal(isPlanMode('vibe'), false);
    assert.equal(isPlanMode('custom', [{ id: 'custom', name: 'Planner' }]), true);
    assert.deepEqual(extractLatestPlan(planItems), {
      text: 'Plan:\n1. Add API\n2. Write tests\nSee specs/feature.md',
      specPath: 'specs/feature.md',
    });
  });

  it('shows only at >=30% context in a planning mode and hides when dismissed', () => {
    setContext(29, 'plan');
    render(createElement(PlanHandoffBanner, { chatId: 'c1' }));
    assert.equal(host.querySelector('.plan-handoff-banner'), null, 'below threshold');

    setContext(30, 'vibe');
    render(createElement(PlanHandoffBanner, { chatId: 'c1' }));
    assert.equal(host.querySelector('.plan-handoff-banner'), null, 'not a planning mode');

    setContext(30, 'plan');
    render(createElement(PlanHandoffBanner, { chatId: 'c1' }));
    const banner = host.querySelector('.plan-handoff-banner') as HTMLElement;
    assert.ok(banner);
    assert.equal(banner.getAttribute('data-context-pct'), '30');
    const select = banner.querySelector('select[aria-label="Implement mode"]') as HTMLSelectElement;
    assert.equal(select.value, 'vibe', 'defaults to the vibe implement mode');
    assert.deepEqual(
      [...select.options].map((o) => o.value),
      ['vibe', 'kiro-desk'],
      'planning modes are not offered as implement modes',
    );
    click(banner.querySelector('button[aria-label="Dismiss plan handoff"]'));
    assert.equal(host.querySelector('.plan-handoff-banner'), null);
    assert.equal(w.localStorage.getItem(handoffDismissKey('c1')), '1');

    setContext(35, 'plan');
    render(createElement(PlanHandoffBanner, { chatId: 'c1' }));
    assert.equal(host.querySelector('.plan-handoff-banner'), null, 'stays dismissed for this chat');
    render(createElement(PlanHandoffBanner, { chatId: 'c2' }));
    assert.ok(host.querySelector('.plan-handoff-banner'), 'another chat is not dismissed');
  });

  it('compacts, switches to implement mode and preserves the plan in a structured handoff prompt', async () => {
    const calls: string[] = [];
    let handoffMode: string | undefined;
    let handoffPrompt: string | undefined;
    stubCtrl('compact', () => calls.push('compact'));
    stubCtrl('changeAgent', (mode: string) => {
      calls.push(`mode:${mode}`);
      handoffMode = mode;
    });
    const originalHandoff = sessionController.handoffPlan.bind(sessionController);
    stubCtrl('handoffPlan', (prompt: string, modeId?: string) => {
      handoffPrompt = prompt;
      originalHandoff(prompt, modeId);
    });
    setContext(45, 'plan');
    render(createElement(PlanHandoffBanner, { chatId: 'c1' }));
    await clickAsync(host.querySelector('.plan-handoff-btn'));
    assert.deepEqual(calls, ['compact', 'mode:vibe']);
    assert.equal(handoffMode, 'vibe');
    assert.ok(handoffPrompt);
    assert.match(handoffPrompt!, /1\. Add API/);
    assert.match(handoffPrompt!, /2\. Write tests/);
    assert.match(handoffPrompt!, /specs\/feature\.md/);
    assert.match(handoffPrompt!, /Implement mode: Vibe/);
    assert.match(useStore.getState().composerInsert?.text ?? '', /1\. Add API/);
    assert.equal(w.localStorage.getItem(handoffDismissKey('c1')), '1');
    assert.equal(host.querySelector('.plan-handoff-banner'), null, 'handoff dismisses the banner');
  });

  it('renders above the composer without shifting layout classes', () => {
    setContext(40, 'plan');
    stubApi('gitStatus', async () => ({ isRepo: false, files: [] }));
    render(createElement(Composer, { chatId: 'c1', connStatus: 'connected' }));
    const composer = host.querySelector('.composer') as HTMLElement;
    const banner = composer.querySelector('.plan-handoff-banner') as HTMLElement;
    const box = composer.querySelector('.composer-box') as HTMLElement;
    assert.ok(banner && box);
    assert.ok(
      [...composer.children].indexOf(banner) < [...composer.children].indexOf(box),
      'banner sits above the input box',
    );
  });
});

describe('Composer drag-and-drop context pills', () => {
  beforeEach(() => {
    stubApi('gitStatus', async () => ({ isRepo: false, files: [] }));
    useStore.setState({
      activeId: 'c1',
      chatId: 'c1',
      chats: [chat('c1', 'Alpha', { cwd: '/work/proj' })],
    });
  });

  it('attaches removable @path/ pills from FileTree drags and serializes them with the prompt', async () => {
    const sent: Any[] = [];
    stubCtrl('send', (content: Any, attachments: Any, opts: Any) => {
      sent.push({ content, attachments, opts });
    });
    render(createElement(Composer, { chatId: 'c1', connStatus: 'connected' }));
    const composer = host.querySelector('.composer') as HTMLElement;

    const overFile = dragEvent('dragover', {
      types: ['application/x-kiro-workspace-path'],
      dropEffect: '',
    });
    act(() => {
      composer.dispatchEvent(overFile);
    });
    assert.equal(overFile.defaultPrevented, true);
    assert.ok(composer.classList.contains('is-drop-target'));

    const dropFile = dragEvent('drop', {
      types: ['application/x-kiro-workspace-path'],
      files: [],
      getData: (type: string) =>
        type === 'application/x-kiro-workspace-path'
          ? JSON.stringify({ path: 'src/app.ts', name: 'app.ts', kind: 'file' })
          : '',
    });
    act(() => {
      composer.dispatchEvent(dropFile);
    });
    assert.ok(!composer.classList.contains('is-drop-target'));
    assert.equal(host.querySelector('.composer-pill-text')?.textContent, '@src/app.ts');

    const dropDir = dragEvent('drop', {
      types: ['application/x-kiro-workspace-path'],
      files: [],
      getData: (type: string) =>
        type === 'application/x-kiro-workspace-path'
          ? JSON.stringify({ path: 'src/lib', name: 'lib', kind: 'directory' })
          : '',
    });
    act(() => {
      composer.dispatchEvent(dropDir);
    });
    assert.deepEqual(
      [...host.querySelectorAll('.composer-pill-text')].map((p) => p.textContent),
      ['@src/app.ts', '@src/lib/'],
    );
    const removeButtons = [...host.querySelectorAll('.composer-pill-x')] as HTMLElement[];
    click(removeButtons[0]!);
    assert.deepEqual(
      [...host.querySelectorAll('.composer-pill-text')].map((p) => p.textContent),
      ['@src/lib/'],
    );

    typeInput(host.querySelector('textarea.composer-input') as HTMLTextAreaElement, 'fix the bug');
    await clickAsync(host.querySelector('button[aria-label="Send"]'));
    await waitFor('prompt sent', () => sent.length === 1);
    const textBlocks = sent[0].content.filter((b: Any) => b.type === 'text').map((b: Any) => b.text);
    assert.ok(textBlocks.some((text: string) => text.includes('@src/lib/') && text.includes('fix the bug')));
    assert.equal(host.querySelectorAll('.composer-pill').length, 0, 'pills clear after sending');
  });

  it('adds uploaded attachments from standard web file drops', () => {
    render(createElement(Composer, { chatId: 'c1', connStatus: 'connected' }));
    const composer = host.querySelector('.composer') as HTMLElement;
    const file = new w.File(['hello'], 'notes.txt', { type: 'text/plain' });
    const drop = dragEvent('drop', {
      types: ['Files'],
      files: [file],
      getData: () => '',
    });
    act(() => {
      composer.dispatchEvent(drop);
    });
    assert.ok(host.querySelector('.composer-att'));
    assert.match(host.querySelector('.composer-att-file-name')?.textContent ?? '', /notes\.txt/);
  });

  it('adds removable context pills from native desktop folder/file drops', () => {
    render(createElement(Composer, { chatId: 'c1', connStatus: 'connected' }));
    act(() => {
      w.dispatchEvent(
        new w.CustomEvent(desktop.DESKTOP_FILES_DROPPED_EVENT, {
          detail: ['/work/proj/src/', '/work/proj/README.md'],
        }),
      );
    });
    assert.deepEqual(
      [...host.querySelectorAll('.composer-pill-text')].map((p) => p.textContent),
      ['@src/', '@README.md'],
    );
    assert.equal(host.querySelectorAll('.composer-pill-x').length, 2);
  });

  it('auto-creates a draft chat before uploading files, then queues the prompt', async () => {
    const order: string[] = [];
    const sent: Any[] = [];
    stubCtrl('ensureDraftChat', async () => {
      order.push('create');
      return 'real-chat';
    });
    stubApi('uploadFiles', async (id: string, files: File[]) => {
      order.push(`upload:${id}:${files.length}`);
      return {
        files: [{ name: 'notes.txt', path: '/up/notes.txt', size: 5, mimeType: 'text/plain', kind: 'text' }],
      };
    });
    stubCtrl('send', (content: Any, attachments: Any, opts: Any) => {
      order.push('send');
      sent.push({ content, attachments, opts });
    });

    render(createElement(Composer, { chatId: 'draft-1', connStatus: 'connecting', draft: true }));
    const file = new w.File(['hello'], 'notes.txt', { type: 'text/plain' });
    const drop = dragEvent('drop', {
      types: ['Files'],
      files: [file],
      getData: () => '',
    });
    act(() => {
      (host.querySelector('.composer') as HTMLElement).dispatchEvent(drop);
    });
    typeInput(host.querySelector('textarea.composer-input') as HTMLTextAreaElement, 'take a look');
    await clickAsync(host.querySelector('button[aria-label="Send"]'));
    await waitFor('draft upload and send', () => order.length === 3);
    assert.deepEqual(order, ['create', 'upload:real-chat:1', 'send']);
    assert.deepEqual(sent[0].opts, { queue: true });
    assert.equal(sent[0].attachments[0].path, '/up/notes.txt');
  });
});

describe('error shake animation', () => {
  const CSS = fs.readFileSync(path.resolve(import.meta.dirname, '../web/src/styles/app.css'), 'utf8');
  const THEME = fs.readFileSync(path.resolve(import.meta.dirname, '../web/src/styles/theme.css'), 'utf8');

  it('defines kiro-shake as transform-only and neutralises animations under reduced motion', () => {
    const match = /@keyframes kiro-shake\s*\{([\s\S]*?)\n\}/.exec(CSS);
    assert.ok(match, '@keyframes kiro-shake exists');
    const body = match![1]!;
    assert.match(body, /transform:\s*translateX\(/);
    assert.doesNotMatch(body, /height|width|margin|padding|top|left/);
    assert.match(CSS, /\.turn-end\.is-failed\.is-shaking\s*\{[^}]*animation:\s*kiro-shake/);
    assert.match(CSS, /\.composer-error\.is-shaking\s*\{[^}]*animation:\s*kiro-shake/);
    assert.match(THEME, /@media \(prefers-reduced-motion: reduce\)[\s\S]*animation-duration:\s*0\.001ms !important/);
  });

  it('shakes a failed TurnEndCard only when it arrived live', () => {
    const items: TranscriptItem[] = [
      { type: 'message', message: { id: 'u1', role: 'user', text: 'Fix it' } },
      { type: 'turn_error', id: 'err-1', message: 'boom' },
    ];
    useStore.setState({ activeId: 'c1', items, pending: [] });
    render(
      createElement(TranscriptEntries, {
        entries: groupToolCalls(items),
        lastActive: false,
        chatId: 'c1',
        onOpenFile: () => {},
        arrivedLive: (id: string) => id === 'err-1',
      }),
    );
    assert.ok(host.querySelector('.turn-end.is-failed.is-shaking'));

    render(
      createElement(TranscriptEntries, {
        entries: groupToolCalls(items),
        lastActive: false,
        chatId: 'c1',
        onOpenFile: () => {},
        arrivedLive: () => false,
      }),
    );
    assert.ok(host.querySelector('.turn-end.is-failed'));
    assert.equal(host.querySelector('.turn-end.is-shaking'), null, 'hydrated failures do not shake');
  });

  it('shakes composer-error when an error arrives', async () => {
    stubApi('gitStatus', async () => ({ isRepo: false, files: [] }));
    useStore.setState({ activeId: null, chatId: null, chats: [] });
    render(createElement(Composer, { chatId: null, connStatus: 'connected' }));
    const composer = host.querySelector('.composer') as HTMLElement;
    const file = new w.File(['hello'], 'notes.txt', { type: 'text/plain' });
    const drop = dragEvent('drop', {
      types: ['Files'],
      files: [file],
      getData: () => '',
    });
    act(() => {
      composer.dispatchEvent(drop);
    });
    await clickAsync(host.querySelector('button[aria-label="Send"]'));
    const error = host.querySelector('.composer-error') as HTMLElement;
    assert.ok(error);
    assert.ok(error.classList.contains('is-shaking'));
    assert.match(error.textContent ?? '', /No chat to upload to/);
  });
});
