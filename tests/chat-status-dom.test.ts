// Live chat status in the sidebar and chats list, rendered in jsdom from the store's
// office feed projection. jsdom applies no stylesheet and measures nothing, so this proves
// the wiring and labels, not the painted geometry.

import { describe, it, before, beforeEach, after } from 'node:test';
import assert from 'node:assert/strict';
import type { ChatSummary, OfficeAgent, OfficeAgentStatus, OfficeSessionView } from '@kiro-desk/shared';
import { installDomGlobals } from './helpers.js';

type Any = any;

let createElement: Any;
let act: Any;
let createRoot: Any;
let MemoryRouter: Any;
let Sidebar: Any;
let ChatsPage: Any;
let useStore: Any;
let subscribeOfficeFeed: Any;
let root: Any;
let host: HTMLElement;
let w: Any;

const T0 = '2026-01-01T00:00:00.000Z';

const chat = (i: number, extra: Partial<ChatSummary> = {}): ChatSummary =>
  ({
    chatId: `c${i}`,
    title: `chat ${i}`,
    cwd: '/work',
    createdAt: T0,
    updatedAt: new Date(Date.now() - i * 60_000).toISOString(),
    liveness: 'dormant',
    running: false,
    pinned: false,
    ...extra,
  }) as ChatSummary;

const agent = (status: OfficeAgentStatus = 'running'): OfficeAgent => ({
  id: 'main',
  role: 'main',
  name: 'Kiro',
  status,
  createdAt: T0,
  updatedAt: T0,
});

const session = (chatId: string, extra: Partial<OfficeSessionView> = {}): OfficeSessionView => ({
  chatId,
  running: true,
  agents: [agent()],
  ...extra,
});

const sidebarProps = (sessions: ChatSummary[]) => ({
  sessions,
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
});

const render = (el: Any) =>
  act(() => {
    root.render(createElement(MemoryRouter, null, el));
  });

const sidebarRow = (title: string) =>
  [...host.querySelectorAll('.srow')].find(
    (row) => row.querySelector('.srow-title')?.textContent === title,
  ) as HTMLElement | undefined;

const chatsRow = (title: string) =>
  [...host.querySelectorAll('.chats-row')].find(
    (row) => row.querySelector('.chats-title')?.textContent === title,
  ) as HTMLElement | null;

const glyphLabel = (row: Element | null | undefined) =>
  row?.querySelector('.chat-status')?.getAttribute('aria-label') ?? null;

const setFeed = (sessions: OfficeSessionView[]) =>
  act(() => useStore.getState().setOfficeSessions(sessions));

before(async () => {
  ({ window: w, host, react: { createElement, act } } = await installDomGlobals([
    'localStorage',
    'history',
    'location',
  ]));
  ({ createRoot } = await import('react-dom/client'));
  ({ MemoryRouter } = await import('react-router'));
  ({ Sidebar } = await import('../web/src/components/layout/Sidebar.js'));
  ({ ChatsPage } = await import('../web/src/components/layout/ChatsPage.js'));
  ({ useStore } = await import('../web/src/state/store.js'));
  ({ subscribeOfficeFeed } = await import('../web/src/state/officeFeed.js'));
});

after(() => act(() => root?.unmount()));

beforeEach(() => {
  w.localStorage.clear();
  act(() => root?.unmount());
  act(() => {
    useStore.setState({ chatStatus: {} });
  });
  root = createRoot(host);
});

describe('chat status projection', () => {
  it('derives running, waiting and stopped from the office session snapshot', () => {
    setFeed([
      session('c1', { running: true }),
      session('c2', { running: false, waitingFor: 'choice' }),
      session('c3', { running: false, waitingFor: 'permission' }),
      session('c4', { running: false, agents: [agent('failed')] }),
      session('c5', { running: false, agents: [agent('stopped')] }),
    ]);
    const statuses = useStore.getState().chatStatus;
    assert.deepEqual(statuses.c1, { running: true, stopped: false });
    assert.deepEqual(statuses.c2, { running: false, waitingFor: 'choice', stopped: false });
    assert.deepEqual(statuses.c3, { running: false, waitingFor: 'permission', stopped: false });
    assert.deepEqual(statuses.c4, { running: false, stopped: true });
    assert.deepEqual(statuses.c5, { running: false, stopped: true });
  });
});

describe('sidebar chat status', () => {
  const chats = [chat(1), chat(2), chat(3), chat(4), chat(5), chat(6)];

  it('marks running, waiting and stopped rows with labelled, distinct glyphs', () => {
    render(createElement(Sidebar, sidebarProps(chats)));
    const idleBefore = sidebarRow('chat 6')!.querySelector('.srow-open')!.innerHTML;

    setFeed([
      session('c1', { running: true }),
      session('c2', { running: false, waitingFor: 'choice' }),
      session('c3', { running: false, waitingFor: 'permission' }),
      session('c4', { running: false, agents: [agent('failed')] }),
      session('c5', { running: false, agents: [agent('stopped')] }),
    ]);

    assert.equal(glyphLabel(sidebarRow('chat 1')), 'running');
    assert.equal(glyphLabel(sidebarRow('chat 2')), 'waiting for your answer');
    assert.equal(glyphLabel(sidebarRow('chat 3')), 'waiting for permission');
    assert.equal(glyphLabel(sidebarRow('chat 4')), 'stopped');
    assert.equal(glyphLabel(sidebarRow('chat 5')), 'stopped');
    assert.equal(glyphLabel(sidebarRow('chat 6')), null, 'an idle row has no glyph');

    const choice = sidebarRow('chat 2')!.querySelector('.chat-status') as HTMLElement;
    const permission = sidebarRow('chat 3')!.querySelector('.chat-status') as HTMLElement;
    assert.ok(choice.classList.contains('is-waiting-choice'));
    assert.ok(permission.classList.contains('is-waiting-permission'));
    assert.notEqual(
      choice.querySelector('svg')!.innerHTML,
      permission.querySelector('svg')!.innerHTML,
      'choice and permission use distinct marks',
    );
    assert.ok(sidebarRow('chat 1')!.querySelector('.chat-status.is-running'));
    assert.ok(sidebarRow('chat 4')!.querySelector('.chat-status.is-stopped'));

    assert.equal(
      sidebarRow('chat 6')!.querySelector('.srow-open')!.innerHTML,
      idleBefore,
      'an idle row keeps its original structure',
    );
  });

  it('clears a row to idle once its chat leaves the office feed', () => {
    render(createElement(Sidebar, sidebarProps([chat(1), chat(2)])));
    setFeed([session('c1', { running: true }), session('c2', { waitingFor: 'choice', running: false })]);
    assert.equal(glyphLabel(sidebarRow('chat 1')), 'running');
    assert.equal(glyphLabel(sidebarRow('chat 2')), 'waiting for your answer');

    setFeed([session('c2', { waitingFor: 'choice', running: false })]);
    assert.equal(glyphLabel(sidebarRow('chat 1')), null, 'the removed chat is idle again');
    assert.equal(glyphLabel(sidebarRow('chat 2')), 'waiting for your answer');
    assert.equal(useStore.getState().chatStatus.c1, undefined);

    setFeed([]);
    assert.equal(glyphLabel(sidebarRow('chat 2')), null);
    assert.deepEqual(useStore.getState().chatStatus, {});
  });
});

describe('chats page chat status', () => {
  const chats = [chat(1), chat(2), chat(3), chat(4), chat(5)];
  const page = () =>
    render(createElement(ChatsPage, { chats, navOpen: false, onToggleNav: () => {}, onNew: () => {} }));

  it('marks the matching rows and leaves idle rows untouched', () => {
    page();
    const idleBefore = chatsRow('chat 5')!.innerHTML;

    setFeed([
      session('c1', { running: true }),
      session('c2', { running: false, waitingFor: 'choice' }),
      session('c3', { running: false, waitingFor: 'permission' }),
      session('c4', { running: false, agents: [agent('stopped')] }),
    ]);

    assert.equal(glyphLabel(chatsRow('chat 1')), 'running');
    assert.equal(glyphLabel(chatsRow('chat 2')), 'waiting for your answer');
    assert.equal(glyphLabel(chatsRow('chat 3')), 'waiting for permission');
    assert.equal(glyphLabel(chatsRow('chat 4')), 'stopped');
    assert.equal(glyphLabel(chatsRow('chat 5')), null);
    assert.equal(chatsRow('chat 5')!.innerHTML, idleBefore, 'an idle row keeps its structure');
  });

  it('updates from a single office socket snapshot event', async () => {
    const OriginalWebSocket = (globalThis as Any).WebSocket;
    const sockets: FakeSocket[] = [];
    class FakeSocket {
      static CONNECTING = 0;
      static OPEN = 1;
      static CLOSING = 2;
      static CLOSED = 3;
      readyState = FakeSocket.CONNECTING;
      onopen: Any = null;
      onmessage: Any = null;
      onclose: Any = null;
      onerror: Any = null;
      constructor(readonly url: string) {
        sockets.push(this);
      }
      open() {
        this.readyState = FakeSocket.OPEN;
        this.onopen?.({});
      }
      message(msg: unknown) {
        this.onmessage?.({ data: JSON.stringify(msg) });
      }
      send() {}
      close() {
        this.readyState = FakeSocket.CLOSED;
      }
    }
    const originalInterval = w.setInterval;
    const originalClearInterval = w.clearInterval;
    w.setInterval = () => 1;
    w.clearInterval = () => {};
    (globalThis as Any).WebSocket = FakeSocket;
    page();
    const unsubscribe = subscribeOfficeFeed({
      onSnapshot: (sessions: OfficeSessionView[]) => useStore.getState().setOfficeSessions(sessions),
    });
    try {
      const socket = sockets[0]!;
      assert.equal(socket.url, 'wss://kiro-desk.test/ws/office');
      assert.equal(glyphLabel(chatsRow('chat 2')), null);
      act(() => {
        socket.open();
        socket.message({
          type: 'office_snapshot',
          sessions: [session('c2', { running: false, waitingFor: 'permission' })],
        });
      });
      assert.equal(glyphLabel(chatsRow('chat 2')), 'waiting for permission');
    } finally {
      unsubscribe();
      (globalThis as Any).WebSocket = OriginalWebSocket;
      w.setInterval = originalInterval;
      w.clearInterval = originalClearInterval;
    }
  });
});
