// Session office page in jsdom: header, back link, status pill, agent list, snapshot fetch,
// live office_changed updates, offline/error states, refresh refetch and reduced-motion
// rendering. jsdom measures nothing and has no canvas context, so this proves wiring and
// drawn operations through a recording context, not layout or pixels.

import { describe, it, before, beforeEach, afterEach, after } from 'node:test';
import assert from 'node:assert/strict';
import type { ChatSummary, OfficeAgent, OfficeSnapshotResponse } from '@kiro-desk/shared';
import { installDomGlobals } from './helpers.js';

type Any = any;

let createElement: Any;
let act: Any;
let createRoot: Any;
let MemoryRouter: Any;
let SessionOfficePage: Any;
let useStore: Any;
let api: Any;
let root: Any;
let host: HTMLElement;
let w: Any;
let originalOffice: Any;
let originalGetContext: Any;
let originalMatchMedia: Any;
let originalRaf: Any;
let originalCancelRaf: Any;

const T0 = '2026-01-01T00:00:00.000Z';

const chat = (overrides: Partial<ChatSummary> = {}): ChatSummary => ({
  chatId: 'c1',
  title: 'Office chat',
  cwd: '/w',
  createdAt: T0,
  updatedAt: T0,
  liveness: 'live',
  running: true,
  pinned: false,
  ...overrides,
});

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
  purpose: 'Implement the office canvas',
  toolCallId: 'tc-1',
  status: 'working',
  activity: { kind: 'editing', label: 'Editing OfficeCanvas.tsx', startedAt: T0, updatedAt: T0 },
});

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

const render = async (
  props: Partial<{ chatId: string; navOpen: boolean; onToggleNav: () => void }> = {},
) => {
  unmount();
  root = createRoot(host);
  await act(async () => {
    root.render(
      createElement(
        MemoryRouter,
        { initialEntries: [`/c/${props.chatId ?? 'c1'}/office`] },
        createElement(SessionOfficePage, {
          chatId: props.chatId ?? 'c1',
          navOpen: props.navOpen ?? true,
          onToggleNav: props.onToggleNav ?? (() => {}),
        }),
      ),
    );
    await Promise.resolve();
    await new Promise((r) => setTimeout(r, 0));
  });
};

before(async () => {
  ({ window: w, host, react: { createElement, act } } = await installDomGlobals([
    'localStorage',
    'history',
    'location',
  ]));
  ({ createRoot } = await import('react-dom/client'));
  ({ MemoryRouter } = await import('react-router'));
  ({ SessionOfficePage } = await import('../web/src/components/office/SessionOfficePage.js'));
  ({ useStore } = await import('../web/src/state/store.js'));
  ({ api } = await import('../web/src/api/rest.js'));
  originalOffice = api.office;
  originalGetContext = w.HTMLCanvasElement.prototype.getContext;
  originalMatchMedia = w.matchMedia;
  originalRaf = w.requestAnimationFrame;
  originalCancelRaf = w.cancelAnimationFrame;
});

beforeEach(() => {
  unmount();
  w.HTMLCanvasElement.prototype.getContext = () => null;
  w.matchMedia = originalMatchMedia;
  w.requestAnimationFrame = originalRaf;
  w.cancelAnimationFrame = originalCancelRaf;
  api.office = async () => ({ live: true, agents: [mainAgent, builderAgent] });
  useStore.setState({
    chats: [chat()],
    officeAgents: [],
    officeLive: false,
    officeRefreshKey: 0,
    appliedSeq: 0,
    connStatus: 'connected',
    activeId: 'c1',
    chatId: 'c1',
  });
  root = createRoot(host);
});

afterEach(() => {
  unmount();
  api.office = originalOffice;
});

after(() => {
  w.HTMLCanvasElement.prototype.getContext = originalGetContext;
  w.matchMedia = originalMatchMedia;
  w.requestAnimationFrame = originalRaf;
  w.cancelAnimationFrame = originalCancelRaf;
});

describe('SessionOfficePage', () => {
  it('renders the header, back link, status pill, ConnDot and agent rows from the snapshot', async () => {
    let toggled = 0;
    useStore.setState({ connStatus: 'closed' });
    await render({ onToggleNav: () => toggled++ });
    await waitUntil('agent rows', () => host.querySelectorAll('.office-agent-row').length === 2);

    const main = host.querySelector('[data-office="session"]') as HTMLElement;
    assert.ok(main);
    assert.ok(main.classList.contains('office-page'));
    assert.equal(main.getAttribute('aria-label'), 'Agent office');

    const nav = main.querySelector('button.navbtn') as HTMLButtonElement;
    assert.equal(nav.getAttribute('aria-label'), 'Hide sessions');
    assert.equal(nav.getAttribute('aria-expanded'), 'true');
    click(nav);
    assert.equal(toggled, 1);

    const back = main.querySelector('a.office-back') as HTMLAnchorElement;
    assert.ok(back, 'back link');
    assert.equal(back.getAttribute('href'), '/c/c1');
    assert.match(back.textContent ?? '', /Back to chat/);
    assert.ok(back.querySelector('svg'));

    assert.equal(main.querySelector('h1.chats-heading')?.textContent, 'Office chat');
    const pill = main.querySelector('.activity-pill') as HTMLElement;
    assert.equal(pill.textContent, 'Running');
    assert.ok(pill.classList.contains('is-running'));
    assert.match(main.querySelector('.conndot')?.textContent ?? '', /Offline/);

    const canvas = main.querySelector('canvas') as HTMLCanvasElement;
    assert.ok(canvas, 'canvas stage is rendered');
    assert.equal(canvas.getAttribute('role'), 'img');
    assert.match(canvas.getAttribute('aria-label') ?? '', /Office chat.*2 agents/);

    const list = main.querySelector('ul[aria-label="Agents in this office"]') as HTMLElement;
    assert.ok(list, 'accessible agent list');
    const rows = [...list.querySelectorAll('.office-agent-row')];
    assert.equal(rows.length, 2);
    assert.equal(rows[0]!.querySelector('.office-role-badge')?.textContent, 'Lead');
    assert.match(rows[0]!.textContent ?? '', /Kiro/);
    assert.match(rows[0]!.textContent ?? '', /Thinking…/);
    assert.equal(rows[1]!.querySelector('.office-role-badge')?.textContent, 'Builder');
    assert.match(rows[1]!.textContent ?? '', /builder/);
    assert.match(rows[1]!.textContent ?? '', /Implement the office canvas/);
    assert.match(rows[1]!.textContent ?? '', /Editing OfficeCanvas\.tsx/);

    // The nav button label follows the prop.
    act(() => {
      root.render(
        createElement(
          MemoryRouter,
          { initialEntries: ['/c/c1/office'] },
          createElement(SessionOfficePage, { chatId: 'c1', navOpen: false, onToggleNav: () => {} }),
        ),
      );
    });
    const closedNav = host.querySelector('button.navbtn') as HTMLButtonElement;
    assert.equal(closedNav.getAttribute('aria-label'), 'Show sessions');
    assert.equal(closedNav.getAttribute('aria-expanded'), 'false');
  });

  it('reflects the chat summary in the status pill', async () => {
    const pillFor = async (overrides: Partial<ChatSummary>): Promise<string> => {
      act(() => {
        useStore.setState({ chats: [chat(overrides)] });
      });
      await flush();
      return host.querySelector('.activity-pill')?.textContent ?? '';
    };
    await render();
    await waitUntil('rows', () => host.querySelectorAll('.office-agent-row').length === 2);
    assert.equal(await pillFor({ waitingFor: 'permission' }), 'Waiting for approval');
    assert.equal(await pillFor({ waitingFor: 'choice' }), 'Waiting for choice');
    assert.equal(await pillFor({ lastTurnStatus: 'failed', running: false }), 'Failed');
    assert.equal(await pillFor({ lastTurnStatus: 'interrupted', running: false }), 'Interrupted');
    assert.equal(await pillFor({ running: false }), 'Idle');
  });

  it('updates the list live from office_changed events in the store', async () => {
    await render();
    await waitUntil('initial rows', () => host.querySelectorAll('.office-agent-row').length === 2);

    const updated = [
      agent({
        status: 'running',
        activity: { kind: 'replying', label: 'Writing a reply', startedAt: T0, updatedAt: T0 },
      }),
      agent({
        id: 'sub-1',
        role: 'subagent',
        name: 'validator',
        stageName: 'validator',
        purpose: 'Review the page',
        status: 'completed',
        activity: { kind: 'done', label: 'Done', startedAt: T0, updatedAt: T0 },
      }),
    ];
    act(() => {
      useStore.getState().applyEvent({
        seq: 1,
        ts: 1,
        chatId: 'c1',
        payload: { kind: 'office_changed', agents: updated },
      });
    });
    await waitUntil('live update', () => (host.textContent ?? '').includes('Writing a reply'));
    const listText = host.querySelector('ul[aria-label="Agents in this office"]')?.textContent ?? '';
    assert.match(listText, /validator/);
    assert.match(listText, /Review the page/);
    assert.doesNotMatch(listText, /Editing OfficeCanvas\.tsx/);
    assert.equal(useStore.getState().officeLive, true);
  });

  it('shows the offline note while still rendering a dormant snapshot', async () => {
    api.office = async () => ({ live: false, agents: [mainAgent] });
    await render();
    await waitUntil('offline note', () => (host.textContent ?? '').includes('not running'));
    assert.match(
      host.textContent ?? '',
      /This session is not running; showing its last recorded state\./,
    );
    assert.equal(host.querySelectorAll('.office-agent-row').length, 1);
    assert.match(host.querySelector('.office-agent-row')?.textContent ?? '', /Kiro/);
    assert.equal(host.querySelector('[role="alert"]'), null);
    assert.equal(useStore.getState().officeLive, false);
  });

  it('renders an error state when the snapshot fails, keeping the stable canvas stage', async () => {
    api.office = async () => {
      throw new Error('office unavailable');
    };
    await render();
    await waitUntil('error alert', () => Boolean(host.querySelector('[role="alert"]')));
    assert.match(host.querySelector('[role="alert"]')?.textContent ?? '', /office unavailable/);
    assert.equal(host.querySelectorAll('.office-agent-row').length, 0);
    assert.ok(host.querySelector('.office-stage canvas'), 'stage stays rendered');
  });

  it('refetches on officeRefreshKey and ignores stale responses', async () => {
    const resolvers: ((snap: OfficeSnapshotResponse) => void)[] = [];
    let calls = 0;
    api.office = () => {
      calls += 1;
      return new Promise<OfficeSnapshotResponse>((resolve) => resolvers.push(resolve));
    };
    await render();
    await waitUntil('first fetch', () => calls === 1 && resolvers.length === 1);

    act(() => {
      useStore.setState({ officeRefreshKey: 1 });
    });
    await waitUntil('second fetch', () => calls === 2 && resolvers.length === 2);

    const fresh = agent({ name: 'Fresh main', status: 'running' });
    act(() => {
      resolvers[1]!({ live: true, agents: [fresh] });
    });
    await waitUntil('fresh agent', () => (host.textContent ?? '').includes('Fresh main'));

    act(() => {
      resolvers[0]!({ live: true, agents: [agent({ name: 'Stale main' })] });
    });
    await flush();
    assert.match(host.textContent ?? '', /Fresh main/);
    assert.doesNotMatch(host.textContent ?? '', /Stale main/);
  });

  it('shows a loading placeholder inside the stage before the snapshot lands', async () => {
    let resolve!: (snap: OfficeSnapshotResponse) => void;
    api.office = () => new Promise<OfficeSnapshotResponse>((r) => (resolve = r));
    await render();
    await waitUntil('loading note', () => host.querySelector('.office-stage-note') !== null);
    assert.match(host.querySelector('.office-stage-note')?.textContent ?? '', /Loading office/);
    assert.ok(host.querySelector('.office-stage canvas'), 'canvas is already mounted');
    act(() => {
      resolve({ live: true, agents: [mainAgent] });
    });
    await waitUntil('rows after load', () => host.querySelectorAll('.office-agent-row').length === 1);
    assert.equal(host.querySelector('.office-stage-note'), null);
  });

  it('does not crash when canvas has no 2D context, and still exposes the list', async () => {
    w.HTMLCanvasElement.prototype.getContext = () => null;
    await assert.doesNotReject(async () => {
      await render();
    });
    await waitUntil('rows', () => host.querySelectorAll('.office-agent-row').length === 2);
    assert.ok(host.querySelector('canvas[role="img"]'));
  });

  it('with reduced motion draws one settled frame and starts no rAF loop', async () => {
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
        return { width: text.length * 3.6 };
      },
      setTransform() {},
      imageSmoothingEnabled: false,
    };
    w.HTMLCanvasElement.prototype.getContext = () => fakeCtx;
    let rafCalls = 0;
    w.requestAnimationFrame = (cb: Any) => {
      rafCalls += 1;
      return rafCalls;
    };
    w.matchMedia = (query: string) => ({
      matches: query.includes('prefers-reduced-motion'),
      media: query,
      addEventListener() {},
      removeEventListener() {},
    });

    await render();
    await waitUntil('rows', () => host.querySelectorAll('.office-agent-row').length === 2);
    await flush();

    assert.equal(rafCalls, 0, 'reduced motion must not start a requestAnimationFrame loop');
    assert.ok(fills.length > 0, 'a static frame was drawn');
    assert.ok(texts.includes('…'), 'a thinking bubble was drawn in the canvas');
    assert.match(host.querySelector('ul[aria-label="Agents in this office"]')?.textContent ?? '', /builder/);
  });

  it('runs one rAF loop when motion is allowed and stops it on unmount', async () => {
    const fakeCtx: Any = {
      fillStyle: '',
      globalAlpha: 1,
      fillRect() {},
      fillText() {},
      measureText(text: string) {
        return { width: text.length * 3.6 };
      },
      setTransform() {},
    };
    w.HTMLCanvasElement.prototype.getContext = () => fakeCtx;
    let scheduled = 0;
    const cancelled: number[] = [];
    w.requestAnimationFrame = () => {
      scheduled += 1;
      return scheduled;
    };
    w.cancelAnimationFrame = (id: number) => {
      cancelled.push(id);
    };

    await render();
    await waitUntil('rows', () => host.querySelectorAll('.office-agent-row').length === 2);
    await waitUntil('rAF scheduled', () => scheduled >= 1);

    unmount();
    assert.ok(cancelled.length >= 1, 'the pending animation frame is cancelled on unmount');
    assert.ok(cancelled.includes(scheduled));
  });
});
