// Prompt Queue, Branch Lineage Switcher, Per-Message Model Badge, and Temporary Chat,
// rendered in jsdom against the real store and SessionController.

import { describe, it, before, beforeEach, afterEach, after } from 'node:test';
import assert from 'node:assert/strict';
import type { ChatDetail, ChatSummary, KiroDeskEvent, ModelInfo, TranscriptItem } from '@kiro-desk/shared';
import { emptyObservabilitySnapshot } from '@kiro-desk/shared';
import { installDomGlobals } from './helpers.js';

type Any = any;

let createElement: Any;
let act: Any;
let createRoot: Any;
let MemoryRouter: Any;
let Composer: Any;
let ChatPane: Any;
let TranscriptEntries: Any;
let Sidebar: Any;
let useStore: Any;
let SessionController: Any;
let sessionController: Any;
let root: Any;
let host: HTMLElement;
let w: Any;

const render = (el: Any) =>
  act(() => {
    root.render(el);
  });

const click = async (el: Element | null) => {
  assert.ok(el, 'expected element to exist');
  await act(async () => {
    (el as HTMLElement).dispatchEvent(new w.MouseEvent('click', { bubbles: true }));
  });
};

const setFieldValue = (el: HTMLTextAreaElement | HTMLInputElement, value: string) => {
  act(() => {
    const proto = Object.getPrototypeOf(el);
    Object.getOwnPropertyDescriptor(proto, 'value')!.set!.call(el, value);
    el.dispatchEvent(new w.Event('input', { bubbles: true }));
  });
};

const pressKey = (el: Element, init: Record<string, unknown>) => {
  act(() => {
    el.dispatchEvent(new w.KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...init }));
  });
};

const makeChat = (id: string, title: string, extra: Partial<ChatSummary> = {}): ChatSummary => ({
  chatId: id,
  title,
  cwd: '/workspace/app',
  modelId: 'claude-sonnet-4',
  createdAt: '2026-01-15T10:00:00Z',
  updatedAt: '2026-01-15T10:05:00Z',
  liveness: 'live',
  running: false,
  pinned: false,
  ...extra,
});

const makeDetail = (summary: ChatSummary, head = 0): ChatDetail => ({
  summary,
  modes: [{ id: 'kiro-desk', name: 'Kiro Desk' }],
  currentModeId: 'kiro-desk',
  transcript: [],
  transcriptTotal: 0,
  observability: emptyObservabilitySnapshot(),
  head,
});

const MODELS: ModelInfo[] = [
  {
    modelId: 'claude-sonnet-4',
    modelName: 'Claude Sonnet 4',
    description: 'Balanced',
    contextWindowTokens: 200_000,
    rateMultiplier: 1,
    rateUnit: 'credit',
    isDefault: true,
  },
  {
    modelId: 'claude-opus-4',
    modelName: 'Claude Opus 4',
    description: 'Deep reasoning',
    contextWindowTokens: 200_000,
    rateMultiplier: 2,
    rateUnit: 'credit',
    isDefault: false,
  },
];

before(async () => {
  ({ window: w, host, react: { createElement, act } } = await installDomGlobals([
    'localStorage', 'history', 'location',
  ]));
  w.HTMLElement.prototype.scrollIntoView = () => {};
  (globalThis as Any).requestIdleCallback = () => 0;
  ({ createRoot } = await import('react-dom/client'));
  ({ MemoryRouter } = await import('react-router'));
  ({ Composer } = await import('../web/src/components/chat/Composer.js'));
  ({ ChatPane } = await import('../web/src/components/layout/ChatPane.js'));
  ({ TranscriptEntries } = await import('../web/src/components/chat/TranscriptEntries.js'));
  ({ Sidebar } = await import('../web/src/components/layout/Sidebar.js'));
  ({ useStore } = await import('../web/src/state/store.js'));
  ({ SessionController, sessionController } = await import('../web/src/state/sessionController.js'));
  sessionController.attach({ navigate: () => {}, onLock: () => {} });
});

after(() => {
  act(() => root?.unmount());
});

beforeEach(() => {
  w.localStorage.clear();
  host.innerHTML = '';
  root = createRoot(host);
  useStore.getState().clearActive();
  useStore.setState({
    chats: [],
    projects: [],
    projectsLoaded: true,
    draftProjectId: null,
    draftEphemeral: false,
    models: MODELS,
    loadingChatId: null,
    createError: null,
    connStatus: 'connected',
    chatNotice: null,
    promptQueue: [],
  });
});

/**
 * A controller built here stands in for the app's one long-lived controller, so nothing
 * drains it at the end of a test. Left to its own defaults it schedules a chat-list
 * refresh on a timer that then fires during the next test, writing its empty list into
 * the shared store and taking that test's chats with it. Coalesce immediately and drain.
 */
const throwawayControllers: Any[] = [];

const makeController = (opts: Any) => {
  const ctrl = new SessionController({ listCoalesceMs: 0, turnEndedRefreshMs: 0, ...opts });
  throwawayControllers.push(ctrl);
  return ctrl;
};

afterEach(async () => {
  act(() => root?.unmount());
  // Both timers the controller schedules are zero-delay now, so a few turns of the event
  // loop finish the refresh while the store still belongs to this test.
  await act(async () => {
    for (let i = 0; i < 3; i++) await new Promise((r) => setTimeout(r, 0));
  });
  for (const ctrl of throwawayControllers) ctrl.closeSocket();
  throwawayControllers.length = 0;
});

describe('Prompt Queue', () => {
  it('enqueues via Queue button and Cmd/Ctrl+Enter while running, and supports inline edit and remove', async () => {
    useStore.setState({
      activeId: 'c1',
      chatId: 'c1',
      chats: [makeChat('c1', 'Working', { running: true })],
      observability: { ...emptyObservabilitySnapshot(), turnStatus: 'running' },
    });
    render(createElement(Composer, { chatId: 'c1', connStatus: 'connected', draft: false }));

    const textarea = host.querySelector('textarea.composer-input') as HTMLTextAreaElement;
    assert.equal(host.querySelector('button[aria-label="Queue prompt"]'), null, 'hidden when input is empty');

    // Type and click Queue button
    setFieldValue(textarea, 'First follow-up');
    const queueBtn = host.querySelector('button[aria-label="Queue prompt"]') as HTMLButtonElement;
    assert.ok(queueBtn);
    assert.match(queueBtn.title, /Cmd\/Ctrl\+Enter/);
    await click(queueBtn);

    assert.equal(textarea.value, '', 'clears composer after enqueue');
    assert.deepEqual(
      useStore.getState().promptQueue.map((q: Any) => q.text),
      ['First follow-up'],
    );

    // Enqueue a second item via Cmd+Enter
    setFieldValue(textarea, 'Second follow-up');
    pressKey(textarea, { key: 'Enter', metaKey: true });
    assert.equal(textarea.value, '');
    assert.deepEqual(
      useStore.getState().promptQueue.map((q: Any) => q.text),
      ['First follow-up', 'Second follow-up'],
    );

    // Enqueue a third item via Ctrl+Enter
    setFieldValue(textarea, 'Third follow-up');
    pressKey(textarea, { key: 'Enter', ctrlKey: true });
    assert.deepEqual(
      [...host.querySelectorAll('.composer-queue-text')].map((el) => el.textContent),
      ['First follow-up', 'Second follow-up', 'Third follow-up'],
    );

    // Inline edit the first queued item, preserving FIFO order
    const editButtons = [...host.querySelectorAll('button[aria-label="Edit queued prompt"]')];
    await click(editButtons[0]!);
    const editInput = host.querySelector('input.composer-queue-edit') as HTMLInputElement;
    assert.ok(editInput);
    assert.equal(editInput.value, 'First follow-up');
    setFieldValue(editInput, 'First follow-up (edited)');
    pressKey(editInput, { key: 'Enter' });

    assert.deepEqual(
      useStore.getState().promptQueue.map((q: Any) => q.text),
      ['First follow-up (edited)', 'Second follow-up', 'Third follow-up'],
    );

    // Remove the middle item
    const removeButtons = [...host.querySelectorAll('button[aria-label="Remove queued prompt"]')];
    await click(removeButtons[1]!);
    assert.deepEqual(
      useStore.getState().promptQueue.map((q: Any) => q.text),
      ['First follow-up (edited)', 'Third follow-up'],
    );
  });

  it('auto-dispatches queued prompts sequentially in FIFO order on turn_ended without double-firing', async () => {
    const sentPrompts: string[] = [];
    let handlers: Any;

    const fakeApi = {
      listChats: async () => ({ chats: [] }),
      getChat: async (id: string) => makeDetail(makeChat(id, 'Queued Chat'), 1),
      createChat: async () => makeDetail(makeChat('new', 'New')),
      adoptExternalSession: async () => makeDetail(makeChat('ext', 'Ext')),
      deleteChat: async () => ({ ok: true }),
      renameChat: async () => ({ ok: true }),
      pinChat: async () => ({ ok: true }),
      reloadChat: async (id: string) => makeDetail(makeChat(id, 'Queued Chat')),
      branchChat: async () => makeDetail(makeChat('b', 'Branch')),
      rewindChat: async () => makeDetail(makeChat('r', 'Rewind')),
      models: async () => ({ models: MODELS }),
      agents: async () => ({ agents: [], defaultAgentId: 'kiro-desk' }),
      listProjects: async () => ({ projects: [] }),
      createProject: async () => { throw new Error('unused'); },
      renameProject: async () => ({ ok: true }),
      deleteProject: async () => ({ ok: true }),
    };

    const ctrl = makeController({
      api: fakeApi,
      createSocket: (_id: string, h: Any) => {
        handlers = h;
        return {
          connect() { h.onStatus('connected'); },
          close() {},
          reset() {},
          prompt(content: Any[]) {
            sentPrompts.push(content.map((b) => b.text ?? '').join(''));
            return true;
          },
          steer: () => true,
          choice: () => true,
          permission: () => true,
          cancel() {},
          setMode() {},
          setModel() {},
          setEffort() {},
          watchPaths() {},
          execCommand() {},
        };
      },
    });
    ctrl.attach({ navigate: () => {}, onLock: () => {} });

    await act(async () => {
      await ctrl.openChat('c1');
    });
    const emit = (seq: number, payload: KiroDeskEvent['payload']) =>
      act(() => {
        handlers.onEvent({ seq, ts: 1000 + seq, chatId: 'c1', payload });
      });

    // Start turn 1 and queue two follow-ups
    emit(2, { kind: 'turn_started', prompt: [{ type: 'text', text: 'Initial prompt' }] });
    act(() => {
      useStore.getState().enqueuePrompt('Follow-up A');
      useStore.getState().enqueuePrompt('Follow-up B');
    });

    // End turn 1 -> dispatches Follow-up A only
    emit(3, { kind: 'turn_ended', stopReason: 'end_turn' });
    assert.deepEqual(sentPrompts, ['Follow-up A']);
    assert.deepEqual(useStore.getState().promptQueue.map((q: Any) => q.text), ['Follow-up B']);

    // Duplicate seq replay of turn_ended must NOT double-fire
    emit(3, { kind: 'turn_ended', stopReason: 'end_turn' });
    assert.deepEqual(sentPrompts, ['Follow-up A']);

    // Turn 2 starts and finishes -> dispatches Follow-up B
    emit(4, { kind: 'turn_started', prompt: [{ type: 'text', text: 'Follow-up A' }] });
    emit(5, { kind: 'turn_ended', stopReason: 'end_turn' });
    assert.deepEqual(sentPrompts, ['Follow-up A', 'Follow-up B']);
    assert.equal(useStore.getState().promptQueue.length, 0);

    // Cancelled turn does NOT auto-dispatch
    emit(6, { kind: 'turn_started', prompt: [{ type: 'text', text: 'Follow-up B' }] });
    useStore.getState().enqueuePrompt('Do not run after cancel');
    emit(7, { kind: 'turn_ended', stopReason: 'cancelled' });
    assert.deepEqual(sentPrompts, ['Follow-up A', 'Follow-up B']);
    assert.equal(useStore.getState().promptQueue.length, 1);

    // Switching to another chat clears promptQueue
    useStore.getState().loadDetail(makeDetail(makeChat('c2', 'Other Chat'), 0));
    assert.equal(useStore.getState().promptQueue.length, 0);

    ctrl.closeSocket();
  });
});

describe('Branch Lineage Switcher', () => {
  let origGoToChat: Any;
  let navigated: string[];

  beforeEach(() => {
    navigated = [];
    origGoToChat = sessionController.goToChat;
    sessionController.goToChat = (id: string) => {
      navigated.push(id);
    };
  });

  afterEach(() => {
    sessionController.goToChat = origGoToChat;
  });

  it('shows .chat-branch-pill with parent and child links and navigates on click', async () => {
    const parent = makeChat('p1', 'Original Exploration');
    const current = makeChat('c1', 'Approach B', { parentChatId: 'p1', branchedFromMessageId: 'm1' });
    const child1 = makeChat('ch1', 'Spike: Alt API', { parentChatId: 'c1', branchedFromMessageId: 'm2' });
    const child2 = makeChat('ch2', 'Spike: Fast Path', { parentChatId: 'c1', branchedFromMessageId: 'm3' });

    useStore.setState({
      activeId: 'c1',
      chatId: 'c1',
      chats: [parent, current, child1, child2],
      items: [],
    });
    render(createElement(ChatPane, { isDraft: false, navOpen: true, onToggleNav: () => {} }));

    const pill = host.querySelector('button.chat-branch-pill[aria-label="Branch lineage"]') as HTMLButtonElement;
    assert.ok(pill, 'branch lineage pill renders in header');
    assert.equal(pill.getAttribute('aria-expanded'), 'false');

    await click(pill);
    assert.equal(pill.getAttribute('aria-expanded'), 'true');

    const menu = w.document.body.querySelector('.menu-list-floating[role="menu"]');
    assert.ok(menu, 'lineage popover menu opens');
    const items = [...menu!.querySelectorAll('button[role="menuitem"]')];
    assert.equal(items.length, 3);
    assert.ok(items[0]!.textContent!.includes('Branched from'));
    assert.ok(items[0]!.textContent!.includes('Original Exploration'));
    assert.ok(items[1]!.textContent!.includes('Spike: Alt API'));
    assert.ok(items[2]!.textContent!.includes('Spike: Fast Path'));

    // Click parent
    await click(items[0]!);
    assert.deepEqual(navigated, ['p1']);

    // Reopen and click child branch
    await click(pill);
    const items2 = [...w.document.body.querySelectorAll('.menu-list-floating button[role="menuitem"]')];
    await click(items2[2]!);
    assert.deepEqual(navigated, ['p1', 'ch2']);
  });

  it('hides .chat-branch-pill when a chat has no parent and no children', () => {
    useStore.setState({
      activeId: 'solo',
      chatId: 'solo',
      chats: [makeChat('solo', 'Standalone Chat')],
      items: [],
    });
    render(createElement(ChatPane, { isDraft: false, navOpen: true, onToggleNav: () => {} }));
    assert.equal(host.querySelector('.chat-branch-pill'), null);
  });
});

describe('Per-Message Model Badge', () => {
  const mountEntries = (items: TranscriptItem[]) =>
    render(
      createElement(TranscriptEntries, {
        entries: items.map((item) => ({ type: 'other', item })),
        lastActive: false,
        chatId: 'c1',
        onOpenFile: () => {},
      }),
    );

  it('omits the badge in a single-model chat and renders friendly model names inside .msg-assistant-actions when the model changes', () => {
    const singleModel: TranscriptItem[] = [
      { type: 'message', message: { id: 'u1', role: 'user', text: 'Hi', messageId: 'm1' } },
      { type: 'message', message: { id: 'a1', role: 'assistant', text: 'Hello', modelId: 'claude-sonnet-4' } },
      { type: 'message', message: { id: 'u2', role: 'user', text: 'Next', messageId: 'm2' } },
      { type: 'message', message: { id: 'a2', role: 'assistant', text: 'Sure', modelId: 'claude-sonnet-4' } },
    ];
    useStore.setState({ activeId: 'c1', chatId: 'c1', currentModelId: 'claude-sonnet-4', items: singleModel });
    mountEntries(singleModel);
    assert.equal(host.querySelectorAll('.msg-model-badge').length, 0);

    const multiModel: TranscriptItem[] = [
      { type: 'message', message: { id: 'u1', role: 'user', text: 'Hi', messageId: 'm1' } },
      { type: 'message', message: { id: 'a1', role: 'assistant', text: 'Hello', modelId: 'claude-sonnet-4' } },
      { type: 'message', message: { id: 'u2', role: 'user', text: 'Go deeper', messageId: 'm2' } },
      { type: 'message', message: { id: 'a2', role: 'assistant', text: 'Deep dive', modelId: 'claude-opus-4' } },
      { type: 'message', message: { id: 'u3', role: 'user', text: 'Custom', messageId: 'm3' } },
      { type: 'message', message: { id: 'a3', role: 'assistant', text: 'Custom reply', modelId: 'custom-model-x' } },
    ];
    useStore.setState({ activeId: 'c1', chatId: 'c1', currentModelId: 'custom-model-x', items: multiModel });
    mountEntries(multiModel);

    const badges = [...host.querySelectorAll('.msg-assistant-actions .msg-model-badge')];
    assert.deepEqual(
      badges.map((b) => b.textContent),
      ['Claude Sonnet 4', 'Claude Opus 4', 'custom-model-x'],
    );
  });

  it('stamps currentModelId onto live assistant messages committed by applyEvent', () => {
    useStore.setState({ activeId: 'c1', chatId: 'c1', currentModelId: 'claude-sonnet-4', appliedSeq: 0, items: [] });
    useStore.getState().applyEvent({
      seq: 1,
      ts: 1000,
      chatId: 'c1',
      payload: { kind: 'session_update', update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Reply 1' } } },
    });
    useStore.getState().applyEvent({ seq: 2, ts: 1001, chatId: 'c1', payload: { kind: 'turn_ended', stopReason: 'end_turn' } });
    useStore.getState().applyEvent({ seq: 3, ts: 1002, chatId: 'c1', payload: { kind: 'settings_changed', modelId: 'claude-opus-4', effortLevel: null } });
    useStore.getState().applyEvent({
      seq: 4,
      ts: 1003,
      chatId: 'c1',
      payload: { kind: 'session_update', update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Reply 2' } } },
    });
    useStore.getState().applyEvent({ seq: 5, ts: 1004, chatId: 'c1', payload: { kind: 'turn_ended', stopReason: 'end_turn' } });

    const assistantModels = useStore
      .getState()
      .items.filter((it: TranscriptItem) => it.type === 'message' && it.message.role === 'assistant')
      .map((it: Any) => it.message.modelId);
    assert.deepEqual(assistantModels, ['claude-sonnet-4', 'claude-opus-4']);
  });
});

describe('Temporary Chat', () => {
  it('toggles Temporary chat on draft, sends ephemeral: true on create, and resets draftEphemeral', async () => {
    useStore.getState().newChatId();
    render(createElement(ChatPane, { isDraft: true, navOpen: true, onToggleNav: () => {} }));

    const toggle = host.querySelector('button.draft-temp-toggle') as HTMLButtonElement;
    assert.ok(toggle);
    assert.equal(toggle.getAttribute('aria-pressed'), 'false');

    await click(toggle);
    assert.equal(toggle.getAttribute('aria-pressed'), 'true');
    assert.equal(useStore.getState().draftEphemeral, true);

    const createdPayloads: Any[] = [];
    const ctrl = makeController({
      api: {
        listChats: async () => ({ chats: [] }),
        getChat: async (id: string) => makeDetail(makeChat(id, 'Temp', { ephemeral: true })),
        createChat: async (req: Any) => {
          createdPayloads.push(req);
          return makeDetail(makeChat('tmp-1', 'Temp Chat', { ephemeral: true }));
        },
        adoptExternalSession: async () => makeDetail(makeChat('ext', 'Ext')),
        deleteChat: async () => ({ ok: true }),
        renameChat: async () => ({ ok: true }),
        pinChat: async () => ({ ok: true }),
        reloadChat: async (id: string) => makeDetail(makeChat(id, 'Temp')),
        branchChat: async () => makeDetail(makeChat('b', 'Branch')),
        rewindChat: async () => makeDetail(makeChat('r', 'Rewind')),
        models: async () => ({ models: MODELS }),
        agents: async () => ({ agents: [], defaultAgentId: 'kiro-desk' }),
        listProjects: async () => ({ projects: [] }),
        createProject: async () => { throw new Error('unused'); },
        renameProject: async () => ({ ok: true }),
        deleteProject: async () => ({ ok: true }),
      },
      createSocket: (_id: string, h: Any) => ({
        connect() { h.onStatus('connected'); },
        close() {},
        reset() {},
        prompt: () => true,
        steer: () => true,
        choice: () => true,
        permission: () => true,
        cancel() {},
        setMode() {},
        setModel() {},
        setEffort() {},
        watchPaths() {},
        execCommand() {},
      }),
    });
    ctrl.attach({ navigate: () => {}, onLock: () => {} });
    ctrl.syncRoute(null, true);
    await act(async () => {
      useStore.getState().setDraftEphemeral(true);
      ctrl.send([{ type: 'text', text: 'Throwaway question' }]);
      await new Promise((r) => setTimeout(r, 10));
    });

    assert.equal(createdPayloads.length, 1);
    assert.equal(createdPayloads[0].ephemeral, true);
    assert.equal(useStore.getState().draftEphemeral, false, 'resets after creating the temporary chat');
    ctrl.closeSocket();
  });

  it('shows Temporary pill with quick delete in active chat header and excludes ephemeral chats from Sidebar', async () => {
    const deleted: string[] = [];
    const origDelete = sessionController.deleteChat;
    sessionController.deleteChat = async (id: string) => {
      deleted.push(id);
    };

    try {
      const tempChat = makeChat('tmp-1', 'Secret Scratchpad', { ephemeral: true, pinned: true });
      const normalChat = makeChat('c-1', 'Persistent Chat');
      useStore.setState({
        activeId: 'tmp-1',
        chatId: 'tmp-1',
        chats: [tempChat, normalChat],
        items: [],
      });
      render(createElement(ChatPane, { isDraft: false, navOpen: true, onToggleNav: () => {} }));

      const pill = host.querySelector('.chat-temp-pill');
      assert.ok(pill, 'Temporary pill renders in header for ephemeral chat');
      assert.ok(pill!.textContent!.includes('Temporary'));

      const delBtn = host.querySelector('button[aria-label="Delete temporary chat"]');
      await click(delBtn);
      assert.deepEqual(deleted, ['tmp-1']);

      // Sidebar strictly excludes ephemeral chats (even if pinned or active)
      render(
        createElement(
          MemoryRouter,
          null,
          createElement(Sidebar, {
            sessions: [tempChat, normalChat],
            activeId: 'tmp-1',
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

      const titles = [...host.querySelectorAll('.srow-title')].map((el) => el.textContent);
      assert.deepEqual(titles, ['Persistent Chat']);
    } finally {
      sessionController.deleteChat = origDelete;
    }
  });
});
