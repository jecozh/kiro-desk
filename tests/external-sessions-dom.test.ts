// The External sessions page and its read-only viewer, rendered in jsdom with the api module
// stubbed. jsdom measures nothing, so scroll geometry is defined by hand where a test needs it,
// and this proves wiring, not layout: heights and paint are checked in a real browser.

import { describe, it, before, beforeEach, afterEach, after, mock } from 'node:test';
import assert from 'node:assert/strict';
import type { ExternalOrigin, ExternalSessionListResponse, ExternalSessionSummary, ExternalTranscriptResponse, TranscriptItem } from '@kiro-desk/shared';
import { installDomGlobals } from './helpers.js';

type Any = any;

let createElement: Any;
let act: Any;
let createRoot: Any;
let MemoryRouter: Any;
let Routes: Any;
let Route: Any;
let useLocation: Any;
let useParams: Any;
let useNavigate: Any;
let ExternalSessionsPage: Any;
let ExternalSessionView: Any;
let Sidebar: Any;
let WidgetBlock: Any;
let ReadOnlyTranscriptProvider: Any;
let useShellRoute: Any;
let useDraftProjectSync: Any;
let sessionController: Any;
let useStore: Any;
let api: Any;
let route: Any;
let root: Any;
let host: HTMLElement;
let w: Any;

// What the stubs saw.
let listCalls: Any[];
let transcriptCalls: [string, number, number][];
let chatCalls: string[];
let fetchCalls: string[];
let listImpl: (p: Any) => Promise<ExternalSessionListResponse>;
let transcriptImpl: (id: string, offset: number, limit: number) => Promise<ExternalTranscriptResponse>;
let here = '';

const NO_COUNTS = { ide: 0, terminal: 0, desk: 0, other: 0 };
const iso = (minutesAgo: number) => new Date(Date.now() - minutesAgo * 60_000).toISOString();

const summary = (i: number, over: Partial<ExternalSessionSummary> = {}): ExternalSessionSummary => ({
  sessionId: `sess_${String(i).padStart(3, '0')}`,
  title: `Session ${i}`,
  cwd: `/work/proj${i}`,
  createdAt: iso(100 + i),
  updatedAt: iso(i + 1),
  origin: 'terminal',
  hasMessages: true,
  outsideRoot: false,
  ...over,
});

const answer = (sessions: ExternalSessionSummary[], total = sessions.length, counts: Partial<Record<ExternalOrigin, number>> = {}): ExternalSessionListResponse => ({
  sessions,
  total,
  counts: { ...NO_COUNTS, ...counts },
});

const deferred = <T>() => {
  let resolve!: (v: T) => void;
  let reject!: (e: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
};

const msg = (i: number): TranscriptItem => ({
  type: 'message',
  message: { id: `m${i}`, role: i % 2 ? 'assistant' : 'user', text: `m${i}` },
});
const conversation = (n: number): TranscriptItem[] => Array.from({ length: n }, (_, i) => msg(i));
/** A transcript served from a list, as the server pages it. */
const serving = (items: TranscriptItem[], live = false) => async (_id: string, offset: number, limit: number) => ({
  items: items.slice(offset, offset + limit),
  total: items.length,
  live,
});

// setImmediate, not setTimeout: a test with fake timers must still get its promises settled.
const flush = async () => {
  for (let i = 0; i < 3; i++) await act(async () => void (await new Promise((r) => setImmediate(r))));
};
// Async acts, so what a click starts (a request, its answer) settles inside the same scope.
const click = (el: Element | null) => act(async () => void (el as HTMLElement).dispatchEvent(new w.MouseEvent('click', { bubbles: true })));
const typeInto = (input: HTMLInputElement, text: string) =>
  act(async () => {
    Object.getOwnPropertyDescriptor(Object.getPrototypeOf(input), 'value')!.set!.call(input, text);
    input.dispatchEvent(new w.Event('input', { bubbles: true }));
  });
const chip = (label: string) => [...host.querySelectorAll('.ext-chip')].find((c) => c.querySelector('.ext-chip-label')?.textContent === label) as HTMLElement;
const rows = () => [...host.querySelectorAll('a.ext-row')] as HTMLAnchorElement[];
const buttonNamed = (text: string) => [...host.querySelectorAll('button')].find((b) => b.textContent?.trim().startsWith(text)) ?? null;

let go: (to: string) => void;
function Where() {
  here = useLocation().pathname;
  go = useNavigate();
  return null;
}
function ViewHost() {
  const { sessionId } = useParams();
  return createElement(ExternalSessionView, { sessionId, navOpen: true, onToggleNav: () => {} });
}
function mount(initial: string) {
  act(() => {
    root.render(
      createElement(
        MemoryRouter,
        { initialEntries: [initial] },
        createElement(
          Routes,
          null,
          createElement(Route, { path: '/external', element: createElement(ExternalSessionsPage, { navOpen: true, onToggleNav: () => {} }) }),
          createElement(Route, { path: '/external/:sessionId', element: createElement(ViewHost) }),
          createElement(Route, { path: '*', element: createElement('p', null, 'elsewhere') }),
        ),
        createElement(Where),
      ),
    );
  });
}

before(async () => {
  // MarkdownRenderer would import KaTeX's stylesheet two seconds after the first render, which
  // tsx cannot load; an idle callback that never runs keeps the suite from reaching for it.
  (globalThis as Any).requestIdleCallback = () => 0;
  ({ window: w, host, react: { createElement, act } } = await installDomGlobals(['localStorage', 'history', 'location', 'MessageEvent', 'WheelEvent']));
  ({ createRoot } = await import('react-dom/client'));
  ({ MemoryRouter, Routes, Route, useLocation, useNavigate, useParams } = await import('react-router'));
  ({ ExternalSessionsPage } = await import('../web/src/components/layout/ExternalSessionsPage.js'));
  ({ ExternalSessionView } = await import('../web/src/components/layout/ExternalSessionView.js'));
  ({ Sidebar } = await import('../web/src/components/layout/Sidebar.js'));
  ({ WidgetBlock } = await import('../web/src/components/chat/WidgetBlock.js'));
  ({ ReadOnlyTranscriptProvider } = await import('../web/src/components/chat/readOnlyTranscript.js'));
  ({ useShellRoute } = await import('../web/src/state/useShellRoute.js'));
  ({ useDraftProjectSync } = await import('../web/src/state/useDraftProjectSync.js'));
  ({ sessionController } = await import('../web/src/state/sessionController.js'));
  ({ useStore } = await import('../web/src/state/store.js'));
  ({ api } = await import('../web/src/api/rest.js'));
  route = await import('../web/src/util/route.js');

  // Every chat endpoint is a tripwire: the external pages must never reach one.
  for (const key of Object.keys(api)) {
    api[key] = (..._args: unknown[]) => {
      chatCalls.push(key);
      return Promise.reject(new Error(`unexpected chat call: ${key}`));
    };
  }
  api.listExternalSessions = (p: Any) => {
    listCalls.push(p);
    return listImpl(p);
  };
  api.externalTranscript = (id: string, offset: number, limit: number) => {
    transcriptCalls.push([id, offset, limit]);
    return transcriptImpl(id, offset, limit);
  };
  (globalThis as Any).fetch = (url: unknown) => {
    fetchCalls.push(String(url));
    return Promise.reject(new Error('no network in tests'));
  };
});

after(() => act(() => root?.unmount()));

beforeEach(() => {
  listCalls = [];
  transcriptCalls = [];
  chatCalls = [];
  fetchCalls = [];
  here = '';
  listImpl = async () => answer([]);
  transcriptImpl = serving([]);
  useStore.getState().clearActive();
  root = createRoot(host);
});

afterEach(() => {
  mock.timers.reset();
  act(() => root.unmount());
});

describe('the list', () => {
  it('shows a row per session with its origin, folder, time and notes', async () => {
    listImpl = async () =>
      answer(
        [
          summary(1, { title: 'Fix the parser', origin: 'ide', cwd: '/home/dev/kiro-desk', lease: { clientName: 'kiro-ide', pid: 4321 } }),
          summary(2, { title: '', origin: 'terminal', outsideRoot: true }),
          summary(3, { origin: 'other' }),
        ],
        3,
        { ide: 1, terminal: 1, other: 1 },
      );
    mount('/external');
    await flush();
    const r = rows();
    assert.equal(r.length, 3);
    assert.equal(r[0]!.querySelector('.ext-title')!.textContent, 'Fix the parser');
    assert.equal(r[0]!.querySelector('.ext-pill')!.textContent, 'IDE');
    assert.equal(r[0]!.querySelector('.ext-cwd')!.textContent, 'dev/kiro-desk', 'the last two folders');
    assert.equal(r[0]!.querySelector('.ext-cwd')!.getAttribute('title'), '/home/dev/kiro-desk', 'the whole path on hover');
    assert.equal(r[0]!.querySelector('.ext-note.is-live')!.textContent, 'Open in kiro-ide (pid 4321)');
    assert.ok(r[0]!.querySelector('.ext-time')!.textContent, 'a relative time');
    assert.equal(r[1]!.querySelector('.ext-title')!.textContent, 'Untitled');
    assert.ok(r[1]!.querySelector('.ext-title.is-untitled'));
    assert.equal(r[1]!.querySelector('.ext-note:not(.is-live)')!.textContent, 'outside file root');
    assert.equal(r[2]!.querySelector('.ext-pill')!.textContent, 'Other');
    assert.equal(r[2]!.querySelector('.ext-note'), null, 'no notes without a lease or an outside folder');
    // Each pill carries an icon as well as its word.
    for (const row of r) assert.ok(row.querySelector('.ext-pill svg'));
    assert.equal(host.querySelector('.ext-total')!.textContent, '3 sessions');
    assert.equal(r[0]!.getAttribute('href'), '/external/sess_001');
  });

  it('asks for IDE, Terminal and Kiro Desk first, and Other joins the request when switched on', async () => {
    mount('/external');
    await flush();
    assert.equal(listCalls.length, 1);
    assert.deepEqual(listCalls[0].origin, ['ide', 'terminal', 'desk']);
    assert.equal(listCalls[0].offset, 0);
    assert.equal(listCalls[0].limit, 50);
    assert.ok(!listCalls[0].includeEmpty);
    assert.deepEqual([...host.querySelectorAll('.ext-chip')].map((c) => c.getAttribute('aria-pressed')), ['true', 'true', 'true', 'false']);

    await click(chip('Other'));
    await flush();
    assert.equal(listCalls.length, 2);
    assert.deepEqual(listCalls[1].origin, ['ide', 'terminal', 'desk', 'other']);
    assert.equal(chip('Other').getAttribute('aria-pressed'), 'true');

    await click(chip('IDE'));
    await flush();
    assert.deepEqual(listCalls[2].origin, ['terminal', 'desk', 'other']);
  });

  it('shows the server counts on the chips, and keeps them when a chip is toggled', async () => {
    listImpl = async () => answer([summary(1)], 1, { ide: 12, terminal: 3, desk: 0, other: 1200 });
    mount('/external');
    await flush();
    const counts = () => ['IDE', 'Terminal', 'Kiro Desk', 'Other'].map((l) => chip(l).querySelector('.ext-chip-count')!.textContent);
    assert.deepEqual(counts(), ['12', '3', '0', '999+']);
    // The count of a chip that is off is shown too: it is what turning it on would add.
    await click(chip('IDE'));
    await flush();
    assert.deepEqual(counts(), ['12', '3', '0', '999+']);
  });

  it('is a group of toggle buttons with names, and a switch', async () => {
    mount('/external');
    await flush();
    const group = host.querySelector('.ext-chips')!;
    assert.equal(group.getAttribute('role'), 'group');
    assert.ok(group.getAttribute('aria-label'));
    for (const c of group.querySelectorAll('button')) {
      assert.equal(c.getAttribute('type'), 'button');
      assert.ok(c.hasAttribute('aria-pressed'));
      assert.ok(c.textContent!.trim().length > 0, 'a name');
    }
    const sw = host.querySelector('.ext-switch input')!;
    assert.equal(sw.getAttribute('role'), 'switch');
    assert.equal(host.querySelector('.ext-switch')!.textContent, 'Include empty sessions');
    assert.equal(host.querySelector('input[aria-label="Search external sessions"]') !== null, true);
    assert.equal(host.querySelector('button.navbtn')!.getAttribute('aria-label'), 'Hide sessions');
  });

  it('sends the search once, after typing pauses', async () => {
    mock.timers.enable({ apis: ['setTimeout'] });
    mount('/external');
    await flush();
    assert.equal(listCalls.length, 1);
    const input = host.querySelector('input[aria-label="Search external sessions"]') as HTMLInputElement;
    await typeInto(input, 'pa');
    await typeInto(input, 'pay');
    await typeInto(input, ' payment ');
    await act(async () => mock.timers.tick(200));
    await flush();
    assert.equal(listCalls.length, 1, 'nothing sent while typing');
    await act(async () => mock.timers.tick(100));
    await flush();
    assert.equal(listCalls.length, 2);
    assert.equal(listCalls[1].q, 'payment', 'trimmed');
    assert.equal(listCalls.filter((c) => c.q).length, 1, 'once');
  });

  it('includes empty sessions when the switch is on', async () => {
    mount('/external');
    await flush();
    assert.ok(!listCalls[0].includeEmpty);
    await click(host.querySelector('.ext-switch input'));
    await flush();
    assert.equal(listCalls.at(-1).includeEmpty, true);
    await click(host.querySelector('.ext-switch input'));
    await flush();
    assert.ok(!listCalls.at(-1).includeEmpty);
  });

  it('loads more at the offset after the rows it has, and drops the button when nothing is left', async () => {
    const all = Array.from({ length: 70 }, (_, i) => summary(i));
    listImpl = async (p) => answer(all.slice(p.offset, p.offset + p.limit), all.length);
    mount('/external');
    await flush();
    assert.equal(rows().length, 50);
    assert.equal(host.querySelector('.ext-total')!.textContent, 'Showing 50 of 70 sessions');
    const more = buttonNamed('Load more')!;
    assert.equal(more.textContent, 'Load more (20 left)');
    await click(more);
    await flush();
    assert.equal(listCalls.at(-1).offset, 50);
    assert.equal(rows().length, 70);
    assert.deepEqual(rows().map((r) => r.querySelector('.ext-title')!.textContent), all.map((s) => s.title));
    assert.equal(buttonNamed('Load more'), null);
    assert.equal(host.querySelector('.ext-total')!.textContent, '70 sessions');
  });

  it('keeps a session once when the store shifted between pages', async () => {
    const all = Array.from({ length: 60 }, (_, i) => summary(i));
    listImpl = async (p) => answer(p.offset ? all.slice(p.offset - 1, p.offset + p.limit - 1) : all.slice(0, p.limit), all.length);
    mount('/external');
    await flush();
    await click(buttonNamed('Load more'));
    await flush();
    assert.equal(new Set(rows().map((r) => r.getAttribute('href'))).size, rows().length);
  });

  it('ignores an answer that arrives after the filters changed', async () => {
    const first = deferred<ExternalSessionListResponse>();
    const second = deferred<ExternalSessionListResponse>();
    listImpl = (p) => (p.origin.includes('other') ? second.promise : first.promise);
    mount('/external');
    await flush();
    await click(chip('Other'));
    await flush();
    assert.equal(listCalls.length, 2);
    second.resolve(answer([summary(2, { title: 'newest' })]));
    await flush();
    first.resolve(answer([summary(1, { title: 'stale' })]));
    await flush();
    assert.deepEqual(rows().map((r) => r.querySelector('.ext-title')!.textContent), ['newest']);
  });

  it('ignores a late page of an older filter', async () => {
    const page = deferred<ExternalSessionListResponse>();
    const all = Array.from({ length: 60 }, (_, i) => summary(i));
    listImpl = (p) => (p.offset > 0 ? page.promise : Promise.resolve(answer(all.slice(0, 50), 60)));
    mount('/external');
    await flush();
    await click(buttonNamed('Load more'));
    listImpl = async () => answer([summary(99, { title: 'filtered' })]);
    await click(chip('Kiro Desk'));
    await flush();
    page.resolve(answer(all.slice(50), 60));
    await flush();
    assert.deepEqual(rows().map((r) => r.querySelector('.ext-title')!.textContent), ['filtered']);
    assert.equal(buttonNamed('Loading…'), null);
  });

  it('shows placeholder rows while the first answer is awaited', async () => {
    const pending = deferred<ExternalSessionListResponse>();
    listImpl = () => pending.promise;
    mount('/external');
    await flush();
    const skel = host.querySelectorAll('.ext-skel');
    assert.equal(skel.length, 6);
    assert.ok([...skel].every((s) => s.classList.contains('ext-row')), 'the same class, so the same 56px');
    assert.equal(host.querySelector('.ext-list')!.getAttribute('aria-hidden'), 'true');
    assert.equal(host.querySelector('[role="status"]')!.textContent, 'Loading sessions…');
    pending.resolve(answer([summary(1)]));
    await flush();
    assert.equal(host.querySelectorAll('.ext-skel').length, 0);
    assert.equal(rows().length, 1);
  });

  it('says so when nothing matches, and when no source is chosen, without asking the server', async () => {
    mount('/external');
    await flush();
    assert.equal(host.querySelector('.ext-state-title')!.textContent, 'No sessions found');
    await click(chip('IDE'));
    await click(chip('Terminal'));
    await flush();
    assert.deepEqual(listCalls.at(-1).origin, ['desk']);
    const sent = listCalls.length;
    await click(chip('Kiro Desk'));
    await flush();
    assert.equal(listCalls.length, sent, 'an empty origin list is never sent');
    assert.equal(host.querySelector('.ext-state-title')!.textContent, 'No source selected');
  });

  it('shows an error with Retry, and Retry asks again', async () => {
    let fail = true;
    listImpl = async () => {
      if (fail) throw new Error('kiro store unreadable');
      return answer([summary(1)]);
    };
    mount('/external');
    await flush();
    const alert = host.querySelector('[role="alert"]')!;
    assert.match(alert.textContent!, /Couldn't load sessions/);
    assert.match(alert.textContent!, /kiro store unreadable/);
    assert.equal(rows().length, 0);
    fail = false;
    await click(buttonNamed('Retry'));
    await flush();
    assert.equal(listCalls.length, 2);
    assert.equal(rows().length, 1);
    assert.equal(host.querySelector('[role="alert"]'), null);
  });

  it('keeps the list when a later page fails and retries that page', async () => {
    const all = Array.from({ length: 60 }, (_, i) => summary(i));
    let failPage = true;
    listImpl = async (p) => {
      if (p.offset > 0 && failPage) throw new Error('page failed');
      return answer(all.slice(p.offset, p.offset + p.limit), 60);
    };
    mount('/external');
    await flush();
    await click(buttonNamed('Load more'));
    await flush();
    assert.equal(rows().length, 50);
    assert.match(host.querySelector('.ext-more-error')!.textContent!, /page failed/);
    failPage = false;
    await click(buttonNamed('Retry'));
    await flush();
    assert.equal(rows().length, 60);
  });

  it('opens the viewer on a click, without asking for the summary again', async () => {
    listImpl = async () => answer([summary(1, { title: 'Open me', origin: 'ide' })]);
    transcriptImpl = serving(conversation(4));
    mount('/external');
    await flush();
    await click(rows()[0]!);
    await flush();
    assert.equal(here, '/external/sess_001');
    assert.equal(host.querySelector('.ext-view-title')!.textContent, 'Open me');
    assert.equal(host.querySelector('.chat-head .ext-pill')!.textContent, 'IDE');
    assert.equal(listCalls.length, 1, 'the row travelled with the navigation');
    assert.equal(host.querySelectorAll('.ext-transcript .msg').length, 4);
  });
});

describe('the viewer', () => {
  it('opens on the last 80 items, learning the total from a one-item request first', async () => {
    transcriptImpl = serving(conversation(200));
    mount('/external/sess_001');
    await flush();
    assert.deepEqual(transcriptCalls, [
      ['sess_001', 0, 1],
      ['sess_001', 120, 80],
    ]);
    const texts = [...host.querySelectorAll('.ext-transcript .msg')].map((m) => m.textContent);
    assert.equal(texts.length, 80);
    assert.equal(texts[0], 'm120');
    assert.equal(texts.at(-1), 'm199');
    assert.equal(buttonNamed('Load earlier')!.textContent, 'Load earlier (120 before)');
  });

  it('shows a short conversation whole, with no Load earlier', async () => {
    transcriptImpl = serving(conversation(5));
    mount('/external/sess_001');
    await flush();
    assert.deepEqual(transcriptCalls[1], ['sess_001', 0, 5]);
    assert.equal(host.querySelectorAll('.ext-transcript .msg').length, 5);
    assert.equal(buttonNamed('Load earlier'), null);
  });

  it('has no composer, no pickers and no editing', async () => {
    transcriptImpl = serving(conversation(6));
    mount('/external/sess_001');
    await flush();
    assert.equal(host.querySelector('.composer-box, .composer-wrap, textarea'), null);
    assert.equal(host.querySelector('.dd-trigger, .pp-trigger'), null);
    assert.equal(host.querySelector('button[aria-label="Edit message"]'), null, 'a message cannot be edited');
    assert.equal(host.querySelector('button[aria-label="Branch from here"]'), null, 'a user message cannot be branched');
    assert.equal(host.querySelector('button[aria-label="Branch in new chat"]'), null, 'an assistant message cannot be branched');
    assert.equal(host.querySelector('.ftree-toggle'), null);
    assert.equal(host.querySelector('main')!.getAttribute('class'), 'chatpane ext-view');
  });

  it('prepends the earlier page and keeps the reader where they were', async () => {
    // jsdom lays nothing out: a message is 10px tall, and scrollTop is a plain number.
    const tops = new WeakMap<object, number>();
    const proto = w.HTMLElement.prototype;
    Object.defineProperty(proto, 'scrollHeight', {
      configurable: true,
      get(this: HTMLElement) {
        return this.classList.contains('ext-transcript') ? this.querySelectorAll('.msg').length * 10 : 0;
      },
    });
    Object.defineProperty(proto, 'scrollTop', {
      configurable: true,
      get(this: HTMLElement) {
        return tops.get(this) ?? 0;
      },
      set(this: HTMLElement, v: number) {
        tops.set(this, v);
      },
    });
    try {
      transcriptImpl = serving(conversation(200));
      mount('/external/sess_001');
      await flush();
      const el = host.querySelector('.ext-transcript') as HTMLElement;
      assert.equal(el.scrollTop, 800, 'opens at the end');

      // The reader scrolls up; a key press tells the view to stop resting at the end.
      el.scrollTop = 100;
      act(() => el.dispatchEvent(new w.KeyboardEvent('keydown', { bubbles: true, key: 'ArrowUp' })));
      await click(buttonNamed('Load earlier'));
      await flush();
      assert.deepEqual(transcriptCalls.at(-1), ['sess_001', 40, 80]);
      const texts = [...host.querySelectorAll('.ext-transcript .msg')].map((m) => m.textContent);
      assert.equal(texts.length, 160);
      assert.equal(texts[0], 'm40', 'older items go in front');
      assert.equal(texts[80], 'm120', 'and the ones that were there follow');
      // 700px of content sat below the reader's position, and still does.
      assert.equal(el.scrollTop, 1600 - (800 - 100));

      await click(buttonNamed('Load earlier'));
      await flush();
      assert.deepEqual(transcriptCalls.at(-1), ['sess_001', 0, 40]);
      assert.equal(host.querySelectorAll('.ext-transcript .msg').length, 200);
      assert.equal(buttonNamed('Load earlier'), null);
    } finally {
      delete (proto as Any).scrollHeight;
      delete (proto as Any).scrollTop;
    }
  });

  it('says the session no longer exists on a 404, and offers the way back', async () => {
    transcriptImpl = async () => {
      throw Object.assign(new Error('Unknown session: sess_gone'), { status: 404 });
    };
    mount('/external/sess_gone');
    await flush();
    assert.equal(host.querySelector('.chat-blank-title')!.textContent, 'This session no longer exists');
    assert.equal(host.querySelector('.chat-blank a')!.getAttribute('href'), '/external');
    assert.equal(host.querySelector('.ext-transcript'), null);
  });

  it('shows any other failure with Retry', async () => {
    let fail = true;
    transcriptImpl = async (id, o, l) => {
      if (fail) throw Object.assign(new Error('disk on fire'), { status: 500 });
      return serving(conversation(3))(id, o, l);
    };
    mount('/external/sess_001');
    await flush();
    assert.equal(host.querySelector('.chat-blank-title')!.textContent, "Couldn't load this session");
    assert.match(host.querySelector('.chat-blank-sub')!.textContent!, /disk on fire/);
    fail = false;
    await click(buttonNamed('Retry'));
    await flush();
    assert.equal(host.querySelectorAll('.ext-transcript .msg').length, 3);
  });

  it('ignores a transcript that arrives after the user moved to another session', async () => {
    const slow = deferred<ExternalTranscriptResponse>();
    transcriptImpl = (id, o, l) => (id === 'sess_slow' ? slow.promise : serving([msg(7)])(id, o, l));
    mount('/external/sess_slow');
    await flush();
    await act(async () => go('/external/sess_fast'));
    await flush();
    assert.deepEqual([...host.querySelectorAll('.ext-transcript .msg')].map((m) => m.textContent), ['m7']);
    slow.resolve({ items: [msg(1), msg(2)], total: 2, live: false });
    await flush();
    assert.deepEqual([...host.querySelectorAll('.ext-transcript .msg')].map((m) => m.textContent), ['m7']);
  });

  it('shows the lease note when a program holds the session', async () => {
    transcriptImpl = serving(conversation(2), true);
    mount('/external/sess_001');
    await flush();
    // Opened by URL: the viewer finds the row in the list for the title and the lease.
    listImpl = async () => answer([]);
    assert.equal(host.querySelector('.ext-view-note')!.textContent, 'Snapshot; this session is open in another program, the end may be missing.');
    act(() => root.unmount());
    root = createRoot(host);
    listImpl = async () => answer([summary(1, { title: 'Held', origin: 'ide', lease: { clientName: 'kiro-ide', pid: 4321 } })]);
    mount('/external/sess_001');
    await flush();
    assert.equal(host.querySelector('.ext-view-title')!.textContent, 'Held');
    assert.equal(host.querySelector('.ext-view-note')!.textContent, 'Snapshot; this session is open in kiro-ide (pid 4321), the end may be missing.');
    assert.ok(host.querySelector('.ext-view-note.is-live'));
    assert.equal(host.querySelector('.ext-view-cwd')!.getAttribute('title'), '/work/proj1');
    assert.deepEqual(listCalls.at(-1).origin, ['ide', 'terminal', 'desk', 'other']);
    assert.equal(listCalls.at(-1).includeEmpty, true);
  });

  it('says plainly that it is read-only when nothing holds the session', async () => {
    transcriptImpl = serving(conversation(2), false);
    mount('/external/sess_001');
    await flush();
    assert.equal(host.querySelector('.ext-view-note')!.textContent, 'Read-only view of a session made outside Kiro Desk.');
    assert.ok(!host.querySelector('.ext-view-note.is-live'));
  });

  it('goes back to the list from the back button', async () => {
    mount('/external/sess_001');
    await flush();
    const back = host.querySelector('a.ext-back')!;
    assert.equal(back.getAttribute('aria-label'), 'Back to external sessions');
    assert.equal(back.getAttribute('href'), '/external');
  });

  describe('with a chat open elsewhere, and tool calls in the transcript', () => {
    const tool = (id: string, name: string, input: Record<string, unknown>): TranscriptItem =>
      ({ type: 'tool_call', tool: { id, name, title: name, status: 'completed', input, content: [] } }) as Any;

    beforeEach(() => {
      // A chat whose workspace contains the file the transcript names: in a chat that makes a link.
      useStore.setState({ activeId: 'c1', chats: [{ chatId: 'c1', cwd: '/work/proj' }] });
    });

    it('keeps file names as text, though the same call in a chat is a link', async () => {
      transcriptImpl = serving([msg(0), tool('w1', 'write', { command: 'create', path: '/work/proj/src/a.ts', content: 'x\n' })]);
      mount('/external/sess_001');
      await flush();
      await click(host.querySelector('.ext-transcript .toolline'));
      const name = host.querySelector('.toolcall-file-name');
      assert.ok(name, 'the heading renders');
      assert.equal(name!.tagName, 'SPAN');
      assert.equal(name!.textContent, '/work/proj/src/a.ts', 'the whole path, not workspace-relative');
      assert.equal(host.querySelector('button.toolcall-file-name'), null);
      assert.equal(useStore.getState().previewPath ?? null, null);

      // The control: outside the read-only provider the very same call is a button.
      act(() => root.unmount());
      root = createRoot(host);
      const { ToolCallCard } = await import('../web/src/components/chat/ToolCallCard.js');
      act(() => root.render(createElement(ToolCallCard, { tool: (transcriptItemTool(1)) })));
      await click(host.querySelector('.toolline'));
      assert.equal(host.querySelector('.toolcall-file-name')!.tagName, 'BUTTON');

      function transcriptItemTool(n: number) {
        return (tool(`w${n}`, 'write', { command: 'create', path: '/work/proj/src/a.ts', content: 'x\n' }) as Any).tool;
      }
    });

    it('shows a subagent call as one plain line and fetches nothing for it', async () => {
      transcriptImpl = serving([msg(0), tool('s1', 'invoke_sub_agent', { name: 'reviewer' })]);
      mount('/external/sess_001');
      await flush();
      const line = host.querySelector('.ext-transcript .toolline')!;
      assert.equal(line.textContent, 'Ran 1 subagent: reviewer');
      assert.equal(line.tagName, 'DIV', 'not a button: nothing opens');
      assert.deepEqual(chatCalls, []);
    });

    it('calls no chat endpoint and requests no chat URL while it loads, pages and renders', async () => {
      transcriptImpl = serving([
        ...conversation(120),
        tool('s1', 'invoke_sub_agent', { name: 'a' }),
        tool('w1', 'write', { command: 'create', path: '/work/proj/a.ts', content: 'x' }),
      ]);
      mount('/external/sess_001');
      await flush();
      await click(buttonNamed('Load earlier'));
      await flush();
      assert.deepEqual(chatCalls, []);
      assert.deepEqual(fetchCalls.filter((u) => u.includes('/api/chats')), []);
      assert.ok(transcriptCalls.every(([id]) => id === 'sess_001'));
    });
  });

  describe('a widget', () => {
    const frameOf = () => host.querySelector('iframe.widget-frame') as HTMLIFrameElement;
    const say = (text: string) =>
      act(() => {
        window.dispatchEvent(new w.MessageEvent('message', { data: { type: 'kiro-desk:prompt', text }, source: frameOf().contentWindow }));
      });
    let sent: unknown[][];

    beforeEach(() => {
      sent = [];
      sessionController.send = (...a: unknown[]) => void sent.push(a);
      // A chat is open and idle, so a prompt from a widget would be sent.
      useStore.setState({ activeId: 'c1' });
    });

    it('can send a prompt in a chat, as the control', async () => {
      act(() => root.render(createElement(WidgetBlock, { code: '<p>hi</p>' })));
      await flush();
      say('Replay again');
      assert.equal(sent.length, 1);
    });

    it('cannot in a read-only transcript: its prompt goes nowhere', async () => {
      act(() => root.render(createElement(ReadOnlyTranscriptProvider, { value: true }, createElement(WidgetBlock, { code: '<p>hi</p>' }))));
      await flush();
      assert.ok(frameOf().getAttribute('sandbox') === 'allow-scripts', 'still the same sandbox');
      say('Replay again');
      assert.deepEqual(sent, []);
    });
  });
});

describe('the sidebar link', () => {
  const props = (over: Record<string, unknown> = {}) => ({
    sessions: [],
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
    ...over,
  });
  // A new root each time: a MemoryRouter keeps the history it started with.
  const at = (path: string, over: Record<string, unknown> = {}) => {
    act(() => root.unmount());
    root = createRoot(host);
    act(() => root.render(createElement(MemoryRouter, { initialEntries: [path] }, createElement(Sidebar, props(over)))));
  };
  const link = () =>
    host.querySelector('nav.sidebar-nav a.snav-item[aria-label="External sessions"]') as HTMLAnchorElement;

  it('is in the rail nav, named, pointing at /external', () => {
    at('/c/abc');
    assert.equal(link().getAttribute('aria-label'), 'External sessions');
    assert.equal(link().getAttribute('title'), 'External sessions');
    assert.equal(link().textContent, '', 'the rail item is icon-only');
    assert.equal(link().getAttribute('href'), '/external');
    assert.ok(link().querySelector('svg'), 'an SVG icon');
    assert.ok(!link().classList.contains('is-active'));
    assert.equal(link().getAttribute('aria-current'), null);
  });

  it('is marked active on the list and on a session under it, and nowhere else', () => {
    for (const path of ['/external', '/external/sess_1']) {
      at(path);
      assert.ok(link().classList.contains('is-active'), path);
      assert.equal(link().getAttribute('aria-current'), 'page', path);
    }
    for (const path of ['/', '/chats', '/new', '/externals']) {
      at(path);
      assert.ok(!link().classList.contains('is-active'), path);
    }
  });

  it('tells the shell when it is followed, so a phone closes the drawer', () => {
    let n = 0;
    at('/', { onOpenExternal: () => n++ });
    act(() => link().dispatchEvent(new w.MouseEvent('click', { bubbles: true, button: 0 })));
    assert.equal(n, 1);
  });

  it('leaves the buttons of the rail nav as they were', () => {
    at('/');
    assert.deepEqual(
      [...host.querySelectorAll('nav.sidebar-nav button')].map((b) => b.getAttribute('aria-label')),
      ['Search'],
    );
    assert.deepEqual(
      [...host.querySelectorAll('.sidebar-new')].map((b) => b.textContent?.trim()),
      ['New chat'],
      'New chat heads the list column instead of the rail',
    );
  });
});

describe('the route', () => {
  it('names the page and the session route', () => {
    assert.equal(route.EXTERNAL_PAGE, '/external');
    assert.equal(route.EXTERNAL_ROUTE, '/external/:sessionId');
  });
});

describe('the shell route', () => {
  let seen: Any;
  let projectCalls: unknown[];
  function Probe() {
    seen = useShellRoute();
    useDraftProjectSync(seen.isDraft, seen.projectId);
    return null;
  }
  const at = (path: string) => {
    act(() => root.unmount());
    root = createRoot(host);
    act(() => root.render(createElement(MemoryRouter, { initialEntries: [path] }, createElement(Probe))));
    return seen;
  };

  beforeEach(() => {
    projectCalls = [];
    sessionController.setDraftProject = (id: unknown) => void projectCalls.push(id);
  });

  it('reads back the id of any session from the path pathForExternal makes', () => {
    for (const id of ['sess_a1b2', 'a b', 'a/b', 'a?b#c', '100%', 'ünï', 'a+b&c=d']) {
      const path = route.pathForExternal(id);
      assert.ok(!path.slice('/external/'.length).includes('/'), `${id}: one segment`);
      assert.equal(at(path).externalId, id, id);
    }
  });

  it('does not take the external pages for a draft', () => {
    for (const path of ['/external', '/external/sess_1', '/chats']) {
      assert.equal(at(path).isDraft, false, path);
    }
    assert.equal(at('/external/a%2Fb').externalId, 'a/b');
    assert.equal(at('/external').onExternalList, true);
    assert.equal(at('/external').externalId, null);
    assert.equal(at('/external/x').onExternalList, false);
    assert.equal(at('/external/x').matchedId, null, 'no chat is open for it');
  });

  it('still takes a new chat, a project draft and the empty home for drafts', () => {
    assert.equal(at('/new').isDraft, true);
    assert.equal(at('/p/proj').isDraft, true);
    assert.equal(at('/').isDraft, true);
    assert.equal(at('/c/abc').isDraft, false);
  });

  it('does not touch the draft project on an external page', () => {
    projectCalls = [];
    at('/external');
    at('/external/sess_1');
    assert.deepEqual(projectCalls, []);
    at('/new');
    assert.deepEqual(projectCalls, [null], 'but a draft does');
  });
});
