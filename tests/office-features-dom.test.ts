// Agent office feature flags, entry points and route gating, rendered in jsdom against the
// real preferences and store modules. jsdom applies no stylesheet and measures nothing, so
// this proves markup and wiring, not layout or paint.

import { describe, it, before, beforeEach, afterEach, after } from 'node:test';
import assert from 'node:assert/strict';
import type { ChatDetail, ChatSummary, KiroDeskEvent, OfficeAgent, OfficeSessionView } from '@kiro-desk/shared';
import { installDomGlobals } from './helpers.js';

type Any = any;

let createElement: Any;
let act: Any;
let createRoot: Any;
let MemoryRouter: Any;
let Routes: Any;
let Route: Any;
let useLocation: Any;
let Sidebar: Any;
let ChatPane: Any;
let Shell: Any;
let SettingsModal: Any;
let useStore: Any;
let useShellRoute: Any;
let sessionController: Any;
let api: Any;
let route: typeof import('../web/src/util/route.js');
let prefs: typeof import('../web/src/state/preferences.js');
let OfficeSocket: Any;
let root: Any;
let host: HTMLElement;
let w: Any;
let prefOff: (() => void) | undefined;

const setFeatures = (sessionOffice: boolean, sharedOffice: boolean) =>
  prefs.usePreferences.setState({ features: { sessionOffice, sharedOffice } });

const click = (el: Element) =>
  act(() => {
    el.dispatchEvent(new w.MouseEvent('click', { bubbles: true, button: 0 }));
  });

const waitUntil = async (what: string, ok: () => boolean, timeoutMs = 2000) => {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (ok()) return;
    await act(async () => {
      await new Promise((r) => setTimeout(r, 5));
    });
  }
  assert.fail(`timed out waiting for ${what}`);
};

const chat = (id: string, title: string): ChatSummary => ({
  chatId: id,
  title,
  cwd: '/w',
  createdAt: '2025-01-01T00:00:00Z',
  updatedAt: '2025-01-01T00:00:00Z',
  liveness: 'dormant',
  running: false,
  pinned: false,
});

const agent: OfficeAgent = {
  id: 'main',
  role: 'main',
  name: 'Kiro',
  status: 'running',
  activity: { kind: 'editing', label: 'Editing file', startedAt: '', updatedAt: '' },
  createdAt: '2025-01-01T00:00:00Z',
  updatedAt: '2025-01-01T00:00:00Z',
};

const sessions: OfficeSessionView[] = [
  { chatId: 'c1', title: 'One', running: true, agents: [agent] },
];

let syncCalls: [string | null, boolean][] = [];

before(async () => {
  ({ window: w, host, react: { createElement, act } } = await installDomGlobals([
    'localStorage', 'history', 'location', 'WebSocket',
  ]));
  ({ createRoot } = await import('react-dom/client'));
  ({ MemoryRouter, Routes, Route, useLocation } = await import('react-router'));
  ({ Sidebar } = await import('../web/src/components/layout/Sidebar.js'));
  ({ ChatPane } = await import('../web/src/components/layout/ChatPane.js'));
  ({ Shell } = await import('../web/src/App.js'));
  ({ SettingsModal } = await import('../web/src/components/sessions/SettingsModal.js'));
  ({ useStore } = await import('../web/src/state/store.js'));
  ({ useShellRoute } = await import('../web/src/state/useShellRoute.js'));
  ({ sessionController } = await import('../web/src/state/sessionController.js'));
  ({ api } = await import('../web/src/api/rest.js'));
  route = await import('../web/src/util/route.js');
  prefs = await import('../web/src/state/preferences.js');
  ({ OfficeSocket } = await import('../web/src/api/OfficeSocket.js'));
});

beforeEach(() => {
  w.localStorage.clear();
  setFeatures(true, true);
  prefs.usePreferences.setState({ theme: 'system', width: 'standard' });
  useStore.getState().clearActive();
  useStore.setState({
    chats: [],
    projects: [],
    projectsLoaded: true,
    draftProjectId: null,
    loadingChatId: null,
    connStatus: 'closed',
  });
  sessionController.loadPickers = () => {};
  sessionController.refreshSessions = () => {};
  sessionController.setDraftProject = () => {};
  syncCalls = [];
  sessionController.syncRoute = (id: string | null, draft: boolean) => {
    syncCalls.push([id, draft]);
  };
  act(() => {
    root?.unmount();
    root = createRoot(host);
  });
});

afterEach(() => {
  prefOff?.();
  prefOff = undefined;
  act(() => root?.unmount());
  root = undefined;
});

after(() => {
  act(() => root?.unmount());
});

describe('feature preferences', () => {
  it('parseFeature treats only "0" as off', () => {
    assert.equal(prefs.parseFeature('0'), false);
    for (const raw of ['1', '', 'true', 'off', 'garbage', null, undefined]) {
      assert.equal(prefs.parseFeature(raw), true, String(raw));
    }
  });

  it('defaults both features on and reads each key independently', () => {
    prefOff = prefs.initPreferences();
    assert.deepEqual(prefs.usePreferences.getState().features, {
      sessionOffice: true,
      sharedOffice: true,
    });

    w.localStorage.setItem(prefs.FEATURE_KEYS.sessionOffice, '0');
    w.localStorage.setItem(prefs.FEATURE_KEYS.sharedOffice, 'nonsense');
    prefOff();
    prefOff = prefs.initPreferences();
    assert.deepEqual(prefs.usePreferences.getState().features, {
      sessionOffice: false,
      sharedOffice: true,
    });
  });

  it('setFeature persists the key, leaves the other flag alone and survives a re-init', () => {
    prefOff = prefs.initPreferences();
    prefs.usePreferences.getState().setFeature('sessionOffice', false);
    assert.equal(w.localStorage.getItem(prefs.FEATURE_KEYS.sessionOffice), '0');
    assert.equal(prefs.usePreferences.getState().features.sharedOffice, true);

    prefs.usePreferences.getState().setFeature('sharedOffice', false);
    assert.equal(w.localStorage.getItem(prefs.FEATURE_KEYS.sharedOffice), '0');
    assert.deepEqual(prefs.usePreferences.getState().features, {
      sessionOffice: false,
      sharedOffice: false,
    });

    // Theme and width changes preserve the feature flags.
    prefs.usePreferences.getState().setTheme('dark');
    prefs.usePreferences.getState().setWidth('wide');
    assert.deepEqual(prefs.usePreferences.getState().features, {
      sessionOffice: false,
      sharedOffice: false,
    });

    prefOff();
    prefOff = prefs.initPreferences();
    assert.deepEqual(prefs.usePreferences.getState().features, {
      sessionOffice: false,
      sharedOffice: false,
    });

    prefs.usePreferences.getState().setFeature('sessionOffice', true);
    assert.equal(w.localStorage.getItem(prefs.FEATURE_KEYS.sessionOffice), '1');
    assert.equal(prefs.usePreferences.getState().features.sharedOffice, false);
  });

  it('defaults both features on when storage is blocked', () => {
    const proto = w.Storage.prototype;
    const { getItem, setItem } = proto;
    proto.getItem = () => {
      throw new Error('blocked');
    };
    proto.setItem = () => {
      throw new Error('blocked');
    };
    try {
      assert.doesNotThrow(() => {
        prefOff = prefs.initPreferences();
      });
      assert.deepEqual(prefs.usePreferences.getState().features, {
        sessionOffice: true,
        sharedOffice: true,
      });
      assert.doesNotThrow(() => prefs.usePreferences.getState().setFeature('sharedOffice', false));
      assert.equal(prefs.usePreferences.getState().features.sharedOffice, false);
    } finally {
      proto.getItem = getItem;
      proto.setItem = setItem;
    }
  });
});

describe('sidebar entry point', () => {
  const sidebar = (path: string, onViewAll: () => void = () => {}) => {
    act(() => root.unmount());
    root = createRoot(host);
    act(() => {
      root.render(
        createElement(
          MemoryRouter,
          { initialEntries: [path] },
          createElement(Sidebar, {
            sessions: [],
            activeId: null,
            loadingId: null,
            onOpen: () => {},
            onPrefetch: () => {},
            onNew: () => {},
            onViewAll,
            onDelete: () => {},
            onRename: () => {},
            onPin: () => {},
            onLock: () => {},
          }),
        ),
      );
    });
  };
  const officeLink = () =>
    host.querySelector('nav.sidebar-nav a.snav-item[aria-label="Office"]') as HTMLAnchorElement | null;

  it('shows the Office link after Analytics and before External sessions', () => {
    sidebar('/c/abc');
    const link = officeLink();
    assert.ok(link, 'Office link is in the rail nav');
    assert.equal(link.getAttribute('aria-label'), 'Office');
    assert.equal(link.getAttribute('title'), 'Office');
    assert.equal(link.textContent, '', 'the rail item is icon-only');
    assert.equal(link.getAttribute('href'), '/office');
    assert.ok(link.querySelector('svg'), 'an SVG icon');
    assert.ok(!link.classList.contains('is-active'));
    assert.equal(link.getAttribute('aria-current'), null);
    const labels = [...host.querySelectorAll('nav.sidebar-nav a.snav-item')].map((a) =>
      a.getAttribute('aria-label'),
    );
    assert.deepEqual(labels, ['Chats', 'Activity', 'Analytics', 'Office', 'External sessions']);
  });

  it('is marked active on /office and not elsewhere', () => {
    sidebar('/office');
    assert.ok(officeLink()!.classList.contains('is-active'));
    assert.equal(officeLink()!.getAttribute('aria-current'), 'page');
    sidebar('/chats');
    assert.ok(!officeLink()!.classList.contains('is-active'));
    sidebar('/c/abc');
    assert.ok(!officeLink()!.classList.contains('is-active'));
  });

  it('calls onViewAll when followed and hides when sharedOffice is off', () => {
    let closed = 0;
    sidebar('/c/abc', () => closed++);
    click(officeLink()!);
    assert.equal(closed, 1);

    act(() => setFeatures(true, false));
    assert.equal(officeLink(), null);
    act(() => setFeatures(true, true));
    assert.ok(officeLink(), 'comes back when re-enabled');
  });

  it('toggles immediately through setFeature', () => {
    sidebar('/');
    assert.ok(officeLink());
    act(() => prefs.usePreferences.getState().setFeature('sharedOffice', false));
    assert.equal(officeLink(), null);
    act(() => prefs.usePreferences.getState().setFeature('sharedOffice', true));
    assert.ok(officeLink());
  });
});

describe('chat header entry point', () => {
  const pane = (isDraft = false) => {
    act(() => {
      root.render(
        createElement(
          MemoryRouter,
          null,
          createElement(ChatPane, { isDraft, navOpen: true, onToggleNav: () => {} }),
        ),
      );
    });
  };
  const officeLink = () => host.querySelector('a.office-entry') as HTMLAnchorElement | null;

  it('shows the office link for an open chat, before the file tree', () => {
    act(() => {
      useStore.setState({ activeId: 'c1', chatId: 'c1', chats: [chat('c1', 'One')] });
    });
    pane();
    const link = officeLink();
    assert.ok(link);
    assert.equal(link.getAttribute('href'), '/c/c1/office');
    assert.equal(link.getAttribute('aria-label'), 'Open agent office');
    assert.equal(link.getAttribute('title'), 'Agent office');
    assert.ok(link.querySelector('svg'));
    assert.ok(link.classList.contains('chat-head-btn'));
    const head = [...host.querySelectorAll('.chat-head > *')].map((e) => e.className);
    const at = (needle: string) => head.findIndex((c) => String(c).includes(needle));
    assert.ok(at('office-entry') > 0);
    assert.ok(at('office-entry') < at('ftree-toggle'));
  });

  it('hides the office link when sessionOffice is off, and shows it again immediately', () => {
    act(() => {
      useStore.setState({ activeId: 'c1', chatId: 'c1', chats: [chat('c1', 'One')] });
      setFeatures(false, true);
    });
    pane();
    assert.equal(officeLink(), null);
    assert.ok(host.querySelector('button[aria-label="Toggle file tree"]'));
    act(() => setFeatures(true, true));
    assert.ok(officeLink());
    act(() => setFeatures(false, true));
    assert.equal(officeLink(), null);
  });

  it('shows no office link on a draft', () => {
    useStore.getState().newChatId();
    pane(true);
    assert.equal(officeLink(), null);
  });
});

describe('settings Agent office card', () => {
  const modal = () => w.document.body.querySelector('.settings-modal') as HTMLElement;
  const open = () => {
    act(() => {
      root.render(createElement(SettingsModal, { onClose: () => {}, onLock: () => {} }));
    });
  };
  const card = () =>
    modal().querySelector('section.settings-card[aria-label="Agent office"]') as HTMLElement;
  const switchFor = (label: string) =>
    card().querySelector(`button[role="switch"][aria-label="${label}"]`) as HTMLButtonElement;

  let origSettings: Any;
  let origPushConfig: Any;

  beforeEach(() => {
    origSettings = api.settings;
    origPushConfig = api.pushConfig;
    api.settings = () => new Promise(() => {});
    api.pushConfig = async () => ({ supported: false, publicKey: '', subscribed: false });
  });

  afterEach(() => {
    api.settings = origSettings;
    api.pushConfig = origPushConfig;
  });

  it('sits after Appearance and before Defaults, with two switches and the scope', () => {
    open();
    assert.deepEqual(
      [...modal().querySelectorAll('section.settings-card')].map((c) => c.getAttribute('aria-label')),
      ['Appearance', 'Agent office', 'Defaults for new chats', 'Notifications'],
    );
    assert.equal(card().querySelector('.settings-card-title')?.textContent, 'Agent office');
    assert.equal(card().querySelector('.settings-scope')?.textContent, 'this browser');
    assert.deepEqual(
      [...card().querySelectorAll('.settings-item-name')].map((e) => e.textContent),
      ['Session office', 'Shared office'],
    );
    assert.match(
      card().textContent ?? '',
      /A pixel office for the open chat, with one character per agent\. Opens from the chat header\./,
    );
    assert.match(card().textContent ?? '', /One office showing every live session\. Opens from the sidebar\./);
    for (const label of ['Session office', 'Shared office']) {
      const sw = switchFor(label);
      assert.ok(sw, `${label} switch`);
      assert.equal(sw.getAttribute('role'), 'switch');
      assert.equal(sw.getAttribute('aria-label'), label);
      assert.equal(sw.getAttribute('aria-checked'), 'true');
    }
  });

  it('toggles each feature independently, persists it and updates the store', () => {
    open();
    click(switchFor('Session office'));
    assert.equal(switchFor('Session office').getAttribute('aria-checked'), 'false');
    assert.equal(switchFor('Shared office').getAttribute('aria-checked'), 'true');
    assert.deepEqual(prefs.usePreferences.getState().features, {
      sessionOffice: false,
      sharedOffice: true,
    });
    assert.equal(w.localStorage.getItem(prefs.FEATURE_KEYS.sessionOffice), '0');

    click(switchFor('Shared office'));
    assert.equal(switchFor('Session office').getAttribute('aria-checked'), 'false');
    assert.equal(switchFor('Shared office').getAttribute('aria-checked'), 'false');
    assert.equal(w.localStorage.getItem(prefs.FEATURE_KEYS.sharedOffice), '0');

    click(switchFor('Session office'));
    assert.equal(switchFor('Session office').getAttribute('aria-checked'), 'true');
    assert.equal(switchFor('Shared office').getAttribute('aria-checked'), 'false');
    assert.equal(w.localStorage.getItem(prefs.FEATURE_KEYS.sessionOffice), '1');
    assert.equal(prefs.usePreferences.getState().features.sharedOffice, false);
  });
});

describe('shell route and route gating', () => {
  let loc = '';
  function LocProbe() {
    loc = useLocation().pathname;
    return null;
  }

  const renderAt = (path: string) => {
    act(() => root.unmount());
    root = createRoot(host);
    act(() => {
      root.render(
        createElement(
          MemoryRouter,
          { initialEntries: [path] },
          createElement(
            'div',
            null,
            createElement(LocProbe),
            createElement(
              Routes,
              null,
              createElement(
                Route,
                { element: createElement(Shell, { onLock: () => {} }) },
                createElement(Route, { index: true, element: null }),
                createElement(Route, { path: route.CHAT_ROUTE, element: null }),
                createElement(Route, { path: route.OFFICE_ROUTE, element: null }),
                createElement(Route, { path: route.SHARED_OFFICE_PAGE, element: null }),
              ),
            ),
          ),
        ),
      );
    });
  };

  it('useShellRoute reads officeId and onSharedOfficePage', () => {
    let seen: Any;
    function Probe() {
      seen = useShellRoute();
      return null;
    }
    const at = (path: string) => {
      act(() => root.unmount());
      root = createRoot(host);
      act(() => {
        root.render(createElement(MemoryRouter, { initialEntries: [path] }, createElement(Probe)));
      });
      return seen;
    };
    const office = at(route.pathForOffice('a b/c'));
    assert.equal(office.officeId, 'a b/c');
    assert.equal(office.matchedId, 'a b/c', 'the chat stays matched through its office route');
    assert.equal(office.onSharedOfficePage, false);
    assert.equal(office.isDraft, false);

    const shared = at(route.SHARED_OFFICE_PAGE);
    assert.equal(shared.onSharedOfficePage, true);
    assert.equal(shared.officeId, null);
    assert.equal(shared.matchedId, null);
    assert.equal(shared.isDraft, false);

    const chatRoute = at(route.pathForChat('abc'));
    assert.equal(chatRoute.officeId, null);
    assert.equal(chatRoute.matchedId, 'abc');
    assert.equal(chatRoute.onSharedOfficePage, false);
  });

  it('renders the shared office when enabled and redirects /office home when disabled', async () => {
    renderAt(route.SHARED_OFFICE_PAGE);
    assert.ok(host.querySelector('[data-office="shared"]'), 'shared office renders');
    assert.equal(loc, '/office');

    setFeatures(true, false);
    await act(async () => {});
    await waitUntil('redirect to /', () => loc === '/');
    assert.equal(host.querySelector('[data-office="shared"]'), null);
  });

  it('renders the session office when enabled and still opens its chat', () => {
    setFeatures(true, false);
    renderAt(route.pathForOffice('abc'));
    assert.ok(host.querySelector('[data-office="session"]'), 'session office renders');
    assert.equal(loc, '/c/abc/office');
    assert.equal(
      syncCalls.some(([id, draft]) => id === 'abc' && draft === false),
      true,
      'the chat route stays attached on the office route',
    );
    assert.match(host.querySelector('[data-office="session"]')!.textContent ?? '', /Back to chat/);
  });

  it('redirects /c/:id/office back to the chat when sessionOffice is disabled', async () => {
    setFeatures(false, true);
    renderAt(route.pathForOffice('abc'));
    await act(async () => {});
    await waitUntil('redirect to chat', () => loc === '/c/abc');
    assert.equal(host.querySelector('[data-office="session"]'), null);
  });

  it('lets session office work while shared office is off, and vice versa', () => {
    setFeatures(true, false);
    renderAt(route.pathForOffice('abc'));
    assert.ok(host.querySelector('[data-office="session"]'));

    setFeatures(false, true);
    renderAt(route.SHARED_OFFICE_PAGE);
    assert.ok(host.querySelector('[data-office="shared"]'));
  });
});

describe('office store', () => {
  const detail = (): ChatDetail => ({
    summary: chat('c1', 'One'),
    modes: [],
    transcript: [],
    transcriptTotal: 0,
    observability: useStore.getState().observability,
    head: 5,
  });

  it('applies office_changed, and resets on loadDetail and clearActive', () => {
    useStore.getState().clearActive();
    const event: KiroDeskEvent = {
      seq: 1,
      ts: 1,
      chatId: 'c1',
      payload: { kind: 'office_changed', agents: [agent] },
    };
    useStore.getState().applyEvent(event);
    assert.deepEqual(useStore.getState().officeAgents, [agent]);
    assert.equal(useStore.getState().officeLive, true);

    useStore.getState().clearActive();
    assert.deepEqual(useStore.getState().officeAgents, []);
    assert.equal(useStore.getState().officeLive, false);

    useStore.getState().applyEvent({ ...event, seq: 2 });
    assert.equal(useStore.getState().officeLive, true);
    const key = useStore.getState().officeRefreshKey;
    useStore.getState().loadDetail(detail());
    assert.deepEqual(useStore.getState().officeAgents, []);
    assert.equal(useStore.getState().officeLive, false);
    assert.equal(useStore.getState().officeRefreshKey, key + 1, 'resync and detail loads bump the refresh key');
  });

  it('sets a snapshot through setOfficeSnapshot', () => {
    useStore.getState().setOfficeSnapshot({ live: true, agents: [agent] });
    assert.deepEqual(useStore.getState().officeAgents, [agent]);
    assert.equal(useStore.getState().officeLive, true);
    useStore.getState().setOfficeSnapshot({ live: false, agents: [] });
    assert.deepEqual(useStore.getState().officeAgents, []);
    assert.equal(useStore.getState().officeLive, false);
  });

  it('exposes the office REST endpoints', async () => {
    const originalFetch = globalThis.fetch;
    const calls: [string, string][] = [];
    (globalThis as Any).fetch = async (path: string, init: RequestInit) => {
      calls.push([path, init.method ?? 'GET']);
      const body = path === '/api/office' ? { sessions } : { live: true, agents: [agent] };
      return new Response(JSON.stringify(body), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    };
    try {
      assert.deepEqual(await api.office('c1'), { live: true, agents: [agent] });
      assert.deepEqual(await api.officeSessions(), { sessions });
      assert.deepEqual(calls, [
        ['/api/chats/c1/office', 'GET'],
        ['/api/office', 'GET'],
      ]);
    } finally {
      globalThis.fetch = originalFetch;
    }
  });
});

describe('OfficeSocket', () => {
  const OriginalWebSocket = globalThis.WebSocket;
  let sockets: FakeSocket[] = [];
  let active: Any = null;
  let intervals: { id: number; fn: () => void; cleared: boolean }[] = [];
  let timeouts: { id: number; fn: () => void; ms: number; cleared: boolean }[] = [];
  let nextTimerId = 1;
  let savedTimers: Any = null;

  class FakeSocket {
    static CONNECTING = 0;
    static OPEN = 1;
    static CLOSING = 2;
    static CLOSED = 3;
    readyState = FakeSocket.CONNECTING;
    sent: string[] = [];
    closed = false;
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
    raw(data: string) {
      this.onmessage?.({ data });
    }
    send(data: string) {
      this.sent.push(data);
    }
    serverClose(code = 1006) {
      this.readyState = FakeSocket.CLOSED;
      this.onclose?.({ code });
    }
    close() {
      this.closed = true;
      this.readyState = FakeSocket.CLOSED;
    }
  }

  beforeEach(() => {
    sockets = [];
    active = null;
    intervals = [];
    timeouts = [];
    nextTimerId = 1;
    (globalThis as Any).WebSocket = FakeSocket;

    // Drive the watchdog and reconnect timers by hand, so no interval outlives the test.
    savedTimers = {
      setInterval: w.setInterval,
      clearInterval: w.clearInterval,
      setTimeout: w.setTimeout,
      clearTimeout: w.clearTimeout,
      globalClearInterval: globalThis.clearInterval,
      globalClearTimeout: globalThis.clearTimeout,
    };
    const wAny = w as Any;
    wAny.setInterval = (fn: () => void) => {
      const id = nextTimerId++;
      intervals.push({ id, fn, cleared: false });
      return id;
    };
    wAny.clearInterval = (id: number) => {
      const entry = intervals.find((t) => t.id === id);
      if (entry) entry.cleared = true;
    };
    wAny.setTimeout = (fn: () => void, ms: number) => {
      const id = nextTimerId++;
      timeouts.push({ id, fn, ms, cleared: false });
      return id;
    };
    wAny.clearTimeout = (id: number) => {
      const entry = timeouts.find((t) => t.id === id);
      if (entry) entry.cleared = true;
    };
    (globalThis as Any).clearInterval = wAny.clearInterval;
    (globalThis as Any).clearTimeout = wAny.clearTimeout;
  });

  afterEach(() => {
    active?.close();
    active = null;
    (globalThis as Any).WebSocket = OriginalWebSocket;
    if (savedTimers) {
      Object.assign(w, {
        setInterval: savedTimers.setInterval,
        clearInterval: savedTimers.clearInterval,
        setTimeout: savedTimers.setTimeout,
        clearTimeout: savedTimers.clearTimeout,
      });
      (globalThis as Any).clearInterval = savedTimers.globalClearInterval;
      (globalThis as Any).clearTimeout = savedTimers.globalClearTimeout;
      savedTimers = null;
    }
  });

  it('connects to /ws/office and delivers snapshots', () => {
    const snapshots: OfficeSessionView[][] = [];
    const statuses: string[] = [];
    active = new OfficeSocket({
      onSnapshot: (s: OfficeSessionView[]) => snapshots.push(s),
      onStatus: (st: string) => statuses.push(st),
    });
    active.connect();
    assert.equal(sockets.length, 1);
    assert.equal(sockets[0]!.url, 'wss://kiro-desk.test/ws/office');
    assert.deepEqual(statuses, ['connecting']);

    sockets[0]!.open();
    sockets[0]!.message({ type: 'office_snapshot', sessions });
    assert.deepEqual(snapshots, [sessions]);
    assert.deepEqual(statuses, ['connecting', 'connected']);

    // A pong is liveness only: no snapshot and no status change.
    sockets[0]!.message({ type: 'pong' });
    assert.equal(snapshots.length, 1);
    assert.deepEqual(statuses, ['connecting', 'connected']);

    // Garbage and server errors do not crash or fake a snapshot.
    sockets[0]!.raw('not json');
    sockets[0]!.message({ type: 'error', message: 'oops' });
    assert.equal(snapshots.length, 1);
  });

  it('reports server errors through onServerError', () => {
    const errors: string[] = [];
    active = new OfficeSocket({
      onSnapshot: () => {},
      onStatus: () => {},
      onServerError: (message: string) => errors.push(message),
    });
    active.connect();
    sockets[0]!.open();
    sockets[0]!.message({ type: 'error', message: 'oops' });
    assert.deepEqual(errors, ['oops']);
  });

  it('stops reconnecting and reports unauthorized on close 1008', () => {
    const statuses: string[] = [];
    let unauthorized = 0;
    active = new OfficeSocket({
      onSnapshot: () => {},
      onStatus: (st: string) => statuses.push(st),
      onUnauthorized: () => unauthorized++,
    });
    active.connect();
    sockets[0]!.open();
    sockets[0]!.serverClose(1008);
    assert.deepEqual(statuses, ['connecting', 'closed']);
    assert.equal(unauthorized, 1);
    active.connect();
    assert.equal(sockets.length, 1, 'an unauthorized socket does not reconnect');
  });

  it('reconnects with backoff after other closes and takes the new snapshot', () => {
    const snapshots: OfficeSessionView[][] = [];
    const statuses: string[] = [];
    active = new OfficeSocket({
      onSnapshot: (s: OfficeSessionView[]) => snapshots.push(s),
      onStatus: (st: string) => statuses.push(st),
    });
    active.connect();
    sockets[0]!.open();
    sockets[0]!.message({ type: 'office_snapshot', sessions });
    assert.equal(statuses.at(-1), 'connected');

    sockets[0]!.serverClose(1006);
    assert.equal(statuses.at(-1), 'reconnecting');
    const retry = timeouts.find((t) => !t.cleared);
    assert.ok(retry, 'a retry is scheduled');
    assert.equal(sockets.length, 1);
    retry.fn();
    assert.equal(sockets.length, 2);
    assert.equal(statuses.at(-1), 'reconnecting');

    const updated: OfficeSessionView[] = [{ chatId: 'c2', running: false, agents: [] }];
    sockets[1]!.open();
    sockets[1]!.message({ type: 'office_snapshot', sessions: updated });
    assert.deepEqual(snapshots.at(-1), updated);
    assert.equal(statuses.at(-1), 'connected');
  });

  it('pings a quiet open socket and ignores the pong', () => {
    let now = 1_000_000;
    const originalNow = Date.now;
    Date.now = () => now;
    try {
      const snapshots: OfficeSessionView[][] = [];
      active = new OfficeSocket({ onSnapshot: (s: OfficeSessionView[]) => snapshots.push(s), onStatus: () => {} });
      active.connect();
      sockets[0]!.open();
      const watchdog = intervals.find((t) => !t.cleared);
      assert.ok(watchdog, 'a watchdog is running');
      now += 25_001;
      watchdog.fn();
      assert.deepEqual(sockets[0]!.sent, ['{"type":"ping"}']);
      sockets[0]!.message({ type: 'pong' });
      assert.deepEqual(snapshots, []);
    } finally {
      Date.now = originalNow;
    }
  });

  it('closes without scheduling a reconnect', () => {
    const statuses: string[] = [];
    active = new OfficeSocket({
      onSnapshot: () => {},
      onStatus: (st: string) => statuses.push(st),
    });
    active.connect();
    sockets[0]!.open();
    active.close();
    assert.equal(sockets[0]!.closed, true);
    assert.deepEqual(statuses, ['connecting', 'closed']);
    active.connect();
    assert.equal(sockets.length, 1, 'a closed socket stays closed');
  });
});
