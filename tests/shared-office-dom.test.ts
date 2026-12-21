// Shared office page in jsdom: initial REST snapshot, /ws/office live snapshots, grouped
// session list, summary, empty state, 12-zone caption, session link + canvas-zone navigation
// under the sessionOffice toggle, socket lifecycle, 1008 close and reduced-motion rendering.

import { describe, it, before, beforeEach, afterEach, after } from 'node:test';
import assert from 'node:assert/strict';
import type { OfficeAgent, OfficeSessionView } from '@kiro-desk/shared';
import { installDomGlobals } from './helpers.js';

type Any = any;

let createElement: Any;
let act: Any;
let createRoot: Any;
let MemoryRouter: Any;
let Routes: Any;
let Route: Any;
let useLocation: Any;
let SharedOfficePage: Any;
let api: Any;
let prefs: Any;
let sessionController: Any;
let root: Any;
let host: HTMLElement;
let w: Any;
let originalOfficeSessions: Any;
let originalMarkLoading: Any;
let originalGetContext: Any;
let originalMatchMedia: Any;
let originalRaf: Any;
let originalCancelRaf: Any;
let originalGlobalWebSocket: Any;
let originalWindowWebSocket: Any;
let originalSetInterval: Any;
let originalClearInterval: Any;
let originalSetTimeout: Any;
let originalClearTimeout: Any;

const T0 = '2026-01-01T00:00:00.000Z';

const agent = (overrides: Partial<OfficeAgent> = {}): OfficeAgent => ({
  id: 'main',
  role: 'main',
  name: 'Kiro',
  status: 'running',
  activity: { kind: 'thinking', label: 'Thinking…', startedAt: T0, updatedAt: T0 },
  createdAt: T0,
  updatedAt: T0,
  ...overrides,
});

const mainAgent = agent();
const builderAgent = agent({
  id: 'sub-1',
  role: 'subagent',
  name: 'builder',
  stageName: 'builder',
  purpose: 'Build the office',
  status: 'working',
  activity: { kind: 'editing', label: 'Editing OfficeCanvas.tsx', startedAt: T0, updatedAt: T0 },
});

const session = (id: string, overrides: Partial<OfficeSessionView> = {}): OfficeSessionView => ({
  chatId: id,
  title: `Session ${id}`,
  running: true,
  agents: [mainAgent],
  ...overrides,
});

class FakeSocket {
  static CONNECTING = 0;
  static OPEN = 1;
  static CLOSING = 2;
  static CLOSED = 3;
  static instances: FakeSocket[] = [];
  readyState = FakeSocket.CONNECTING;
  sent: string[] = [];
  closed = false;
  onopen: Any = null;
  onmessage: Any = null;
  onclose: Any = null;
  onerror: Any = null;
  constructor(readonly url: string) {
    FakeSocket.instances.push(this);
  }
  open() {
    this.readyState = FakeSocket.OPEN;
    this.onopen?.({});
  }
  message(msg: unknown) {
    this.onmessage?.({ data: JSON.stringify(msg) });
  }
  serverClose(code = 1006) {
    this.readyState = FakeSocket.CLOSED;
    this.onclose?.({ code });
  }
  send(data: string) {
    this.sent.push(data);
  }
  close() {
    this.closed = true;
    this.readyState = FakeSocket.CLOSED;
  }
}

let loc = '';
function LocProbe() {
  loc = useLocation().pathname;
  return null;
}

const unmount = () => {
  if (root) {
    act(() => root.unmount());
    root = undefined;
  }
};

const click = (el: Element, init: Any = {}) =>
  act(() => {
    el.dispatchEvent(new w.MouseEvent('click', { bubbles: true, button: 0, cancelable: true, ...init }));
  });

const waitUntil = async (what: string, ok: () => boolean, timeoutMs = 2500) => {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (ok()) return;
    await act(async () => {
      await new Promise((r) => setTimeout(r, 5));
    });
  }
  assert.fail(`timed out waiting for ${what}`);
};

const flush = async () => {
  await act(async () => {
    await Promise.resolve();
    await new Promise((r) => setTimeout(r, 0));
  });
};

const render = async (initial = '/office') => {
  unmount();
  loc = '';
  root = createRoot(host);
  await act(async () => {
    root.render(
      createElement(
        MemoryRouter,
        { initialEntries: [initial] },
        createElement(
          'div',
          null,
          createElement(LocProbe),
          createElement(SharedOfficePage, { navOpen: true, onToggleNav: () => {} }),
          createElement(
            Routes,
            null,
            createElement(Route, { path: '/office', element: null }),
            createElement(Route, {
              path: '/c/:chatId/office',
              element: createElement('p', null, 'office route'),
            }),
            createElement(Route, {
              path: '/c/:chatId',
              element: createElement('p', null, 'chat route'),
            }),
            createElement(Route, {
              path: '/chats',
              element: createElement('p', null, 'chats route'),
            }),
          ),
        ),
      ),
    );
    await Promise.resolve();
    await new Promise((r) => setTimeout(r, 0));
  });
};

const sections = () => [...host.querySelectorAll('.office-session-section')];
const linkFor = (id: string) =>
  host.querySelector(`.office-session-section[data-session-id="${id}"] a.office-session-link`) as
    | HTMLAnchorElement
    | null;

before(async () => {
  ({ window: w, host, react: { createElement, act } } = await installDomGlobals([
    'localStorage',
    'history',
    'location',
    'WebSocket',
  ]));
  ({ createRoot } = await import('react-dom/client'));
  ({ MemoryRouter, Routes, Route, useLocation } = await import('react-router'));
  ({ SharedOfficePage } = await import('../web/src/components/office/SharedOfficePage.js'));
  ({ api } = await import('../web/src/api/rest.js'));
  prefs = await import('../web/src/state/preferences.js');
  ({ sessionController } = await import('../web/src/state/sessionController.js'));
  originalOfficeSessions = api.officeSessions;
  originalMarkLoading = sessionController.markLoading;
  originalGetContext = w.HTMLCanvasElement.prototype.getContext;
  originalMatchMedia = w.matchMedia;
  originalRaf = w.requestAnimationFrame;
  originalCancelRaf = w.cancelAnimationFrame;
  originalGlobalWebSocket = (globalThis as Any).WebSocket;
  originalWindowWebSocket = w.WebSocket;
  originalSetInterval = w.setInterval;
  originalClearInterval = w.clearInterval;
  originalSetTimeout = w.setTimeout;
  originalClearTimeout = w.clearTimeout;
});

beforeEach(() => {
  unmount();
  FakeSocket.instances = [];
  (globalThis as Any).WebSocket = FakeSocket;
  w.WebSocket = FakeSocket;
  // The socket's watchdog and reconnect timers are stubbed out so no interval outlives a test.
  let nextTimer = 1;
  w.setInterval = () => nextTimer++;
  w.clearInterval = () => {};
  w.setTimeout = () => nextTimer++;
  w.clearTimeout = () => {};
  w.HTMLCanvasElement.prototype.getContext = () => null;
  w.matchMedia = originalMatchMedia;
  w.requestAnimationFrame = originalRaf;
  w.cancelAnimationFrame = originalCancelRaf;
  prefs.usePreferences.setState({ features: { sessionOffice: true, sharedOffice: true } });
  api.officeSessions = async () => ({
    sessions: [
      session('c1', { title: 'Alpha', agents: [mainAgent, builderAgent] }),
      session('c2', { title: '', running: false, waitingFor: 'permission', agents: [] }),
    ],
  });
  sessionController.markLoading = () => {};
  root = createRoot(host);
});

afterEach(() => {
  unmount();
  api.officeSessions = originalOfficeSessions;
  sessionController.markLoading = originalMarkLoading;
  (globalThis as Any).WebSocket = originalGlobalWebSocket;
  w.WebSocket = originalWindowWebSocket;
});

after(() => {
  w.HTMLCanvasElement.prototype.getContext = originalGetContext;
  w.matchMedia = originalMatchMedia;
  w.requestAnimationFrame = originalRaf;
  w.cancelAnimationFrame = originalCancelRaf;
  w.setInterval = originalSetInterval;
  w.clearInterval = originalClearInterval;
  w.setTimeout = originalSetTimeout;
  w.clearTimeout = originalClearTimeout;
});

describe('SharedOfficePage', () => {
  it('renders the header summary, grouped sessions, pills and links from the initial snapshot', async () => {
    await render();
    await waitUntil('session sections', () => sections().length === 2);

    const main = host.querySelector('[data-office="shared"]') as HTMLElement;
    assert.ok(main);
    assert.ok(main.classList.contains('office-page'));
    assert.equal(main.querySelector('h1.chats-heading')?.textContent, 'Office');
    assert.equal(main.querySelector('.office-summary')?.textContent, '1 running · 1 waiting');

    const c1 = host.querySelector('.office-session-section[data-session-id="c1"]') as HTMLElement;
    const c2 = host.querySelector('.office-session-section[data-session-id="c2"]') as HTMLElement;
    assert.ok(c1 && c2);
    assert.equal(c1.querySelector('.office-session-title')?.textContent, 'Alpha');
    assert.equal(c2.querySelector('.office-session-title')?.textContent, 'Untitled session');
    assert.equal(c1.querySelector('.activity-pill')?.textContent, 'Running');
    assert.ok(c1.querySelector('.activity-pill')?.classList.contains('is-running'));
    assert.equal(c2.querySelector('.activity-pill')?.textContent, 'Waiting');
    assert.ok(c2.querySelector('.activity-pill')?.classList.contains('is-waiting'));
    assert.match(c2.textContent ?? '', /No agents active\./);

    assert.equal(linkFor('c1')?.getAttribute('href'), '/c/c1/office');
    assert.equal(linkFor('c2')?.getAttribute('href'), '/c/c2/office');

    const c1Rows = [...c1.querySelectorAll('.office-agent-row')];
    assert.equal(c1Rows.length, 2);
    assert.match(c1Rows[0]!.textContent ?? '', /Lead/);
    assert.match(c1Rows[0]!.textContent ?? '', /Kiro/);
    assert.match(c1Rows[1]!.textContent ?? '', /Builder/);
    assert.match(c1Rows[1]!.textContent ?? '', /Editing OfficeCanvas\.tsx/);

    const socket = FakeSocket.instances[0];
    assert.ok(socket, 'one office socket was opened');
    assert.equal(socket!.url, 'wss://kiro-desk.test/ws/office');
    assert.match(socket!.url, /\/ws\/office$/);
    assert.match(host.querySelector('.conndot')?.textContent ?? '', /Connecting/);

    act(() => {
      socket!.open();
      socket!.message({ type: 'office_snapshot', sessions: [session('c1', { title: 'Alpha' })] });
    });
    await waitUntil('connected', () => host.querySelector('.conndot') === null);
    assert.equal(sections().length, 1, 'a snapshot replaces the initial list');
  });

  it('updates live from office_snapshot messages as sessions come and go', async () => {
    await render();
    await waitUntil('sections', () => sections().length === 2);
    const socket = FakeSocket.instances[0]!;

    act(() => {
      socket.open();
      socket.message({
        type: 'office_snapshot',
        sessions: [
          session('c1', {
            title: 'Alpha',
            running: false,
            waitingFor: 'permission',
            agents: [
              agent({
                activity: { kind: 'waitingPermission', label: 'Waiting for approval', startedAt: T0, updatedAt: T0 },
              }),
            ],
          }),
          session('c3', { title: 'Gamma' }),
        ],
      });
    });
    await waitUntil('new session', () => sections().length === 2 && Boolean(linkFor('c3')));
    assert.equal(linkFor('c2'), null, 'the closed session left');
    const c1 = host.querySelector('.office-session-section[data-session-id="c1"]') as HTMLElement;
    assert.match(c1.textContent ?? '', /Waiting for approval/);
    assert.equal(host.querySelector('.office-summary')?.textContent, '1 running · 1 waiting');

    act(() => {
      socket.message({ type: 'office_snapshot', sessions: [] });
    });
    await waitUntil('empty state', () => (host.textContent ?? '').includes('No live sessions right now.'));
    assert.equal(sections().length, 0);
    assert.equal(host.querySelector('.office-summary')?.textContent, '0 running · 0 waiting');
  });

  it('shows an empty state with a hint and a link to chats', async () => {
    api.officeSessions = async () => ({ sessions: [] });
    await render();
    await waitUntil('empty state', () => (host.textContent ?? '').includes('No live sessions right now.'));
    const hint = host.querySelector('.office-empty-hint') as HTMLElement;
    assert.ok(hint);
    assert.equal(hint.querySelector('a')?.getAttribute('href'), '/chats');
    assert.match(host.querySelector('.office-summary')?.textContent ?? '', /0 running · 0 waiting/);
  });

  it('shows the Showing N of M caption when more than 12 sessions are live, and keeps all in the list', async () => {
    const many = Array.from({ length: 14 }, (_, i) => {
      const n = String(i + 1).padStart(2, '0');
      return session(`c${n}`, { title: `Room ${n}` });
    });
    api.officeSessions = async () => ({ sessions: many });
    await render();
    await waitUntil('caption', () => (host.textContent ?? '').includes('Showing 12 of 14 live sessions'));
    assert.equal(sections().length, 14, 'every session stays accessible in the text list');
    assert.ok(linkFor('c14'), 'overflow session is still listed');
    assert.match(host.querySelector('.office-caption')?.textContent ?? '', /Showing 12 of 14 live sessions/);
  });

  it('navigates a session link to the session office when sessionOffice is on, else to the chat', async () => {
    const loading: string[] = [];
    sessionController.markLoading = (id: string) => loading.push(id);

    await render();
    await waitUntil('link c1', () => Boolean(linkFor('c1')));
    click(linkFor('c1')!);
    await waitUntil('office location', () => loc === '/c/c1/office');
    assert.deepEqual(loading, ['c1']);

    act(() => {
      prefs.usePreferences.setState({ features: { sessionOffice: false, sharedOffice: true } });
    });
    await waitUntil('chat href', () => linkFor('c1')?.getAttribute('href') === '/c/c1');
    await render();
    await waitUntil('link c1 again', () => Boolean(linkFor('c1')));
    assert.equal(linkFor('c1')?.getAttribute('href'), '/c/c1');
    click(linkFor('c1')!);
    await waitUntil('chat location', () => loc === '/c/c1');
    assert.deepEqual(loading, ['c1', 'c1']);
  });

  it('opens a session by clicking its zone or character on the canvas', async () => {
    const loading: string[] = [];
    sessionController.markLoading = (id: string) => loading.push(id);
    await render();
    await waitUntil('link c1', () => Boolean(linkFor('c1')));
    const canvas = host.querySelector('canvas') as HTMLCanvasElement;
    assert.ok(canvas, 'canvas exists');
    // jsdom has no layout: the page falls back to the canvas backing store (640 x 360),
    // so client (10, 10) is logical world (5, 5) inside the first session zone.
    click(canvas, { clientX: 10, clientY: 10 });
    await waitUntil('office location from canvas', () => loc === '/c/c1/office');
    assert.deepEqual(loading, ['c1']);

    act(() => {
      prefs.usePreferences.setState({ features: { sessionOffice: false, sharedOffice: true } });
    });
    await render();
    await waitUntil('rendered with toggle off', () => Boolean(host.querySelector('canvas')));
    await waitUntil('sessions again', () => Boolean(linkFor('c1')));
    const canvas2 = host.querySelector('canvas') as HTMLCanvasElement;
    click(canvas2, { clientX: 10, clientY: 10 });
    await waitUntil('chat location from canvas', () => loc === '/c/c1');
  });

  it('closes the socket on unmount', async () => {
    await render();
    await waitUntil('socket', () => FakeSocket.instances.length === 1);
    const socket = FakeSocket.instances[0]!;
    assert.equal(socket.closed, false);
    unmount();
    assert.equal(socket.closed, true);
    assert.equal(FakeSocket.instances.length, 1, 'no reconnect is started after close');
  });

  it('handles a 1008 unauthorized close as a closed status without crashing', async () => {
    await render();
    await waitUntil('socket', () => FakeSocket.instances.length === 1 && sections().length === 2);
    const socket = FakeSocket.instances[0]!;
    act(() => {
      socket.open();
      socket.message({ type: 'office_snapshot', sessions: [session('c1', { title: 'Alpha' })] });
    });
    await waitUntil('connected', () => host.querySelector('.conndot') === null);

    act(() => {
      socket.serverClose(1008);
    });
    await waitUntil('offline status', () => (host.querySelector('.conndot')?.textContent ?? '').includes('Offline'));
    const alert = host.querySelector('[role="alert"]');
    assert.match(alert?.textContent ?? '', /session has ended/i);
    assert.equal(sections().length, 1, 'the last snapshot stays visible');
    assert.equal(FakeSocket.instances.length, 1, '1008 does not reconnect');
  });

  it('shows an error when the initial snapshot fails', async () => {
    api.officeSessions = async () => {
      throw new Error('office hub down');
    };
    await render();
    await waitUntil('alert', () => Boolean(host.querySelector('[role="alert"]')));
    assert.match(host.querySelector('[role="alert"]')?.textContent ?? '', /office hub down/);
    assert.ok(host.querySelector('.office-stage canvas'));
  });

  it('with reduced motion draws a settled static frame and starts no rAF loop', async () => {
    const fills: Any[] = [];
    const texts: string[] = [];
    const fakeCtx: Any = {
      fillStyle: '',
      globalAlpha: 1,
      font: '',
      textAlign: 'left',
      textBaseline: 'alphabetic',
      fillRect(x: number, y: number, width: number, height: number) {
        fills.push({ x, y, w: width, h: height, fill: String(this.fillStyle) });
      },
      fillText(text: string) {
        texts.push(String(text));
      },
      measureText(text: string) {
        return { width: text.length * 3.1 };
      },
      setTransform() {},
      imageSmoothingEnabled: false,
    };
    w.HTMLCanvasElement.prototype.getContext = () => fakeCtx;
    let rafCalls = 0;
    w.requestAnimationFrame = () => {
      rafCalls += 1;
      return rafCalls;
    };
    w.matchMedia = (query: string) => ({
      matches: query.includes('prefers-reduced-motion'),
      media: query,
      addEventListener() {},
      removeEventListener() {},
    });
    api.officeSessions = async () => ({
      sessions: [
        session('c1', {
          title: 'Alpha',
          running: false,
          waitingFor: 'permission',
          agents: [
            agent({
              status: 'waiting',
              activity: {
                kind: 'waitingPermission',
                label: 'Waiting for your approval',
                startedAt: T0,
                updatedAt: T0,
              },
            }),
          ],
        }),
      ],
    });
    await render();
    await waitUntil('section', () => sections().length === 1);
    await flush();

    assert.equal(rafCalls, 0, 'reduced motion must not start a requestAnimationFrame loop');
    assert.ok(fills.length > 0, 'a static frame was drawn');
    assert.ok(texts.includes('?'), 'a waiting bubble was drawn');
    assert.ok(texts.some((t) => t.includes('Alpha')), 'the session nameplate was drawn');
    assert.match(host.querySelector('.office-session-section')?.textContent ?? '', /Kiro/);
  });
});
