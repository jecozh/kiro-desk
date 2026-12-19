// Continue here on an external session: the button and its dialog in the viewer, the controller
// call behind them, the mark on an adopted chat and the wording of its delete. jsdom measures
// nothing, so this proves wiring and text; sizes and paint are checked in a real browser by the
// QA captures. The server's answers are stubs: whether kiro accepts such a session is not tested.

import { describe, it, before, beforeEach, afterEach, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import type { ChatDetail, ChatSummary, ExternalSessionListResponse, ExternalSessionSummary, ExternalTranscriptResponse } from '@kiro-desk/shared';
import { installDomGlobals } from './helpers.js';

type Any = any;

let createElement: Any;
let act: Any;
let createRoot: Any;
let MemoryRouter: Any;
let Routes: Any;
let Route: Any;
let useLocation: Any;
let ExternalSessionView: Any;
let ExternalSessionsPage: Any;
let Sidebar: Any;
/** What kiro answers to session/load for a session another program holds. */
const KIRO_REFUSAL =
  'This session is loaded in another program, kiro-ide (pid 123), which owns its execution. Close the session there to drive it from here.';
let ChatsPage: Any;
let SessionController: Any;
let sessionController: Any;
let friendlyPromptError: Any;
let ApiError: Any;
let api: Any;
let useStore: Any;
let util: Any;
let route: Any;
let root: Any;
let host: HTMLElement;
let w: Any;

let listCalls: Any[];
let listImpl: (p: Any) => Promise<ExternalSessionListResponse>;
let transcriptImpl: () => Promise<ExternalTranscriptResponse>;
let adoptCalls: string[];
let adoptImpl: (id: string) => Promise<void>;
let here = '';

const NO_COUNTS = { ide: 0, terminal: 0, desk: 0, other: 0 };
const iso = (minutesAgo: number) => new Date(Date.now() - minutesAgo * 60_000).toISOString();
const summary = (over: Partial<ExternalSessionSummary> = {}): ExternalSessionSummary => ({
  sessionId: 'sess_001',
  title: 'Fix the parser',
  cwd: '/work/kiro-desk',
  createdAt: iso(100),
  updatedAt: iso(2),
  origin: 'terminal',
  hasMessages: true,
  outsideRoot: false,
  ...over,
});
const answer = (sessions: ExternalSessionSummary[]): ExternalSessionListResponse => ({ sessions, total: sessions.length, counts: NO_COUNTS });
const transcript = (live = false): ExternalTranscriptResponse => ({
  items: [{ type: 'message', message: { id: 'm1', role: 'user', text: 'hello' } }],
  total: 1,
  live,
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

const flush = async () => {
  for (let i = 0; i < 4; i++) await act(async () => void (await new Promise((r) => setImmediate(r))));
};
const click = (el: Element | null) => act(async () => void (el as HTMLElement).dispatchEvent(new w.MouseEvent('click', { bubbles: true })));
const press = (key: string) => act(async () => void w.document.dispatchEvent(new w.KeyboardEvent('keydown', { key, bubbles: true })));

const continueBtn = () => host.querySelector('.ext-continue') as HTMLElement;
const dialog = () => w.document.body.querySelector('.confirm-modal') as HTMLElement | null;
const confirmBtn = () => w.document.body.querySelector('.confirm-actions .btn-primary') as HTMLElement;
const cancelBtn = () => w.document.body.querySelector('.confirm-actions .btn-secondary') as HTMLButtonElement;
const alertText = () => w.document.body.querySelector('.confirm-modal [role="alert"]')?.textContent ?? null;
const whyText = () => host.querySelector('#ext-continue-why')?.textContent ?? null;

function Where() {
  here = useLocation().pathname;
  return null;
}
function mountView(opts: { summary?: ExternalSessionSummary | null } = {}) {
  const state = opts.summary === null ? undefined : { summary: opts.summary ?? summary() };
  act(() => {
    root.render(
      createElement(
        MemoryRouter,
        { initialEntries: [{ pathname: '/external/sess_001', state }] },
        createElement(
          Routes,
          null,
          createElement(Route, {
            path: '/external/:sessionId',
            element: createElement(ExternalSessionView, { sessionId: 'sess_001', navOpen: true, onToggleNav: () => {} }),
          }),
          createElement(Route, { path: '*', element: createElement('p', null, 'elsewhere') }),
        ),
        createElement(Where),
      ),
    );
  });
}

const chatRow = (i: number, extra: Partial<ChatSummary> = {}) =>
  ({
    chatId: `c${i}`,
    title: `chat ${i}`,
    cwd: '/work',
    createdAt: '',
    updatedAt: new Date(Date.now() - i * 86_400_000).toISOString(),
    liveness: 'dormant',
    running: false,
    pinned: false,
    ...extra,
  }) as ChatSummary;

before(async () => {
  (globalThis as Any).requestIdleCallback = () => 0;
  ({ window: w, host, react: { createElement, act } } = await installDomGlobals(['localStorage', 'history', 'location', 'MessageEvent', 'WheelEvent', 'KeyboardEvent']));
  ({ createRoot } = await import('react-dom/client'));
  ({ MemoryRouter, Routes, Route, useLocation } = await import('react-router'));
  ({ ExternalSessionView } = await import('../web/src/components/layout/ExternalSessionView.js'));
  ({ ExternalSessionsPage } = await import('../web/src/components/layout/ExternalSessionsPage.js'));
  ({ Sidebar } = await import('../web/src/components/layout/Sidebar.js'));
  ({ ChatsPage } = await import('../web/src/components/layout/ChatsPage.js'));
  ({ SessionController, sessionController, friendlyPromptError } = await import('../web/src/state/sessionController.js'));
  ({ api, ApiError } = await import('../web/src/api/rest.js'));
  ({ useStore } = await import('../web/src/state/store.js'));
  util = await import('../web/src/util/continueSession.js');
  route = await import('../web/src/util/route.js');

  for (const key of Object.keys(api)) api[key] = () => Promise.reject(new Error(`unexpected call: ${key}`));
  api.listExternalSessions = (p: Any) => {
    listCalls.push(p);
    return listImpl(p);
  };
  api.externalTranscript = () => transcriptImpl();
  // The singleton's adopt is replaced, so the view is tested on its own; the controller has its own tests.
  sessionController.adoptExternal = (id: string) => {
    adoptCalls.push(id);
    return adoptImpl(id);
  };
});

after(() => act(() => root?.unmount()));

beforeEach(() => {
  listCalls = [];
  adoptCalls = [];
  here = '';
  listImpl = async () => answer([]);
  transcriptImpl = async () => transcript();
  adoptImpl = async () => {};
  useStore.getState().clearActive();
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  w.document.body.querySelectorAll('.confirm-backdrop').forEach((n: Element) => n.remove());
});

async function openDialog() {
  mountView();
  await flush();
  continueBtn().focus();
  await click(continueBtn());
}

describe('Continue here in the viewer', () => {
  it('opens a dialog that says what Kiro Desk will do, and names the folder', async () => {
    await openDialog();
    const d = dialog()!;
    assert.ok(d, 'the dialog opened');
    assert.equal(d.getAttribute('aria-label'), 'Continue this session in Kiro Desk?');
    const text = d.querySelector('.confirm-message')!.textContent!;
    assert.match(text, /Kiro Desk will open this session in \/work\/kiro-desk and let the agent continue it\./);
    assert.match(text, /Kiro Desk allows every tool call the agent asks for, the same as any Kiro Desk chat, so it can run commands in that folder\./);
    assert.match(text, /deleting the chat in Kiro Desk only removes it from Kiro Desk\./);
    assert.deepEqual([...d.querySelectorAll('button')].map((b) => b.textContent), ['Cancel', 'Continue']);
    assert.equal(adoptCalls.length, 0, 'nothing is requested until Continue');
  });

  it('closes on Cancel and on Escape, and hands focus back to the Continue button', async () => {
    await openDialog();
    await click(cancelBtn());
    assert.ok(dialog() === null, 'the dialog is closed');
    assert.ok(w.document.activeElement === continueBtn(), 'Cancel returns focus');

    continueBtn().focus();
    await click(continueBtn());
    assert.ok(dialog());
    await press('Escape');
    assert.ok(dialog() === null, 'the dialog is closed');
    assert.ok(w.document.activeElement === continueBtn(), 'Escape returns focus');
    assert.equal(adoptCalls.length, 0);
  });

  it('asks the controller once for this session on Continue, then closes', async () => {
    await openDialog();
    await click(confirmBtn());
    await flush();
    assert.deepEqual(adoptCalls, ['sess_001']);
    assert.ok(dialog() === null, 'the dialog is closed');
  });

  it('holds the dialog while the request runs: label swap, no second request, no Escape', async () => {
    const d = deferred<void>();
    adoptImpl = () => d.promise;
    await openDialog();
    await click(confirmBtn());
    assert.equal(confirmBtn().textContent, 'Continuing…');
    assert.equal(confirmBtn().getAttribute('aria-disabled'), 'true');
    assert.equal(confirmBtn().getAttribute('aria-busy'), 'true');
    assert.equal(cancelBtn().disabled, true);
    await click(confirmBtn());
    await click(confirmBtn());
    await press('Escape');
    assert.equal(adoptCalls.length, 1, 'a second press does not send a second request');
    assert.ok(dialog(), 'Escape does not close it mid-request');
    d.resolve();
    await flush();
    assert.ok(dialog() === null, 'the dialog is closed');
    assert.equal(adoptCalls.length, 1);
  });

  const REFUSALS: [string, number, Any, RegExp][] = [
    ['held', 409, { error: 'This session is open in kiro-cli (pid 9120). Close it there first.', lease: { clientName: 'kiro-cli', pid: 9120 } }, /^kiro-cli has this session open \(pid 9120\)\. Close it there, then try again\.$/],
    ['outside the root', 403, { error: "The session's folder is outside the allowed root: /srv" }, /^This session works in a folder outside the file root, so Kiro Desk cannot open it\.$/],
    ['folder missing', 409, { error: "The session's folder no longer exists: /work/kiro-desk" }, /^The folder this session worked in no longer exists\.$/],
    ['unknown', 404, { error: 'Unknown session: sess_001' }, /^This session no longer exists\.$/],
    ['subagent', 400, { error: 'A subagent session has no conversation of its own to continue' }, /^Subagent sessions cannot be continued on their own\.$/],
    ['anything else', 500, { error: 'The store is unreadable' }, /^The store is unreadable$/],
  ];
  for (const [name, status, body, expected] of REFUSALS) {
    it(`shows a refusal (${name}) in an alert and keeps the dialog open`, async () => {
      adoptImpl = () => Promise.reject(new ApiError(body.error, status, body));
      await openDialog();
      assert.equal(alertText(), '', 'the line is there from the start, empty');
      await click(confirmBtn());
      await flush();
      assert.match(alertText()!, expected);
      assert.ok(dialog(), 'the dialog stays open');
      assert.equal(confirmBtn().textContent, 'Continue', 'the button is ready again');
      assert.equal(cancelBtn().disabled, false);
    });
  }

  it('reserves the error line before there is an error, so the dialog does not grow', async () => {
    await openDialog();
    const line = dialog()!.querySelector('.confirm-error');
    assert.ok(line, 'present with no text');
    assert.equal(line!.getAttribute('role'), 'alert');
  });

  it('turns the button off for good once the server says it is a subagent session', async () => {
    adoptImpl = () => Promise.reject(new ApiError('A subagent session has no conversation of its own to continue', 400, {}));
    await openDialog();
    await click(confirmBtn());
    await flush();
    await click(cancelBtn());
    assert.equal(continueBtn().getAttribute('aria-disabled'), 'true');
    assert.equal(whyText(), 'Subagent sessions cannot be continued on their own.');
  });
});

describe('ConfirmDialog while pending', () => {
  it('ignores Escape and a click on the backdrop, and a press of confirm', async () => {
    const { ConfirmDialog } = await import('../web/src/components/common/ConfirmDialog.js');
    let cancels = 0;
    let confirms = 0;
    act(() => {
      root.render(
        createElement(ConfirmDialog, {
          title: 'Sure?',
          pending: true,
          pendingLabel: 'Working…',
          error: '',
          onConfirm: () => confirms++,
          onCancel: () => cancels++,
        }),
      );
    });
    await press('Escape');
    await click(w.document.body.querySelector('.confirm-backdrop'));
    await click(confirmBtn());
    assert.equal(cancels, 0);
    assert.equal(confirms, 0);
    assert.equal(confirmBtn().textContent, 'Working…');
  });
});

describe('when Continue is off', () => {
  const offWith = async (over: Partial<ExternalSessionSummary>, live = false) => {
    transcriptImpl = async () => transcript(live);
    mountView({ summary: summary(over) });
    await flush();
  };
  const assertOff = async (reason: RegExp) => {
    const btn = continueBtn();
    assert.equal(btn.getAttribute('aria-disabled'), 'true');
    assert.equal(btn.getAttribute('aria-describedby'), 'ext-continue-why', 'the reason is tied to the button');
    assert.match(whyText()!, reason);
    await click(btn);
    assert.ok(dialog() === null, 'a press opens nothing');
  };

  it('says so when the folder is outside the file root', async () => {
    await offWith({ outsideRoot: true });
    await assertOff(/outside the file root/);
    assert.ok(host.querySelector('#ext-continue-why.is-blocked'), 'a reason is marked, a hint is not');
  });

  it('names the program that holds the session, and its pid', async () => {
    await offWith({ lease: { clientName: 'kiro-ide', pid: 4321 } }, true);
    await assertOff(/^kiro-ide has it open \(pid 4321\)\. Close it there first\.$/);
  });

  it('does not count a lease Kiro Desk itself holds', async () => {
    await offWith({ lease: { clientName: 'kiro-desk', pid: 1 } }, true);
    assert.equal(continueBtn().getAttribute('aria-disabled'), null);
  });

  it('is off when the transcript says a program has it open that the row did not know of', async () => {
    await offWith({}, true);
    await assertOff(/Another program has it open/);
  });

  it('is on, with its hint, when nothing stands in the way', async () => {
    await offWith({});
    assert.equal(continueBtn().getAttribute('aria-disabled'), null);
    assert.equal(continueBtn().getAttribute('aria-describedby'), 'ext-continue-why');
    assert.equal(whyText(), 'Kiro Desk will open this session and let the agent continue it.');
  });

  it('waits while the page is opened by URL and the header lookup runs, then follows the server', async () => {
    const d = deferred<ExternalSessionListResponse>();
    listImpl = () => d.promise;
    mountView({ summary: null });
    await flush();
    assert.equal(continueBtn().getAttribute('aria-disabled'), 'true');
    assert.equal(whyText(), 'Checking this session…');
    d.resolve(answer([])); // no row found: the dialog and the server decide
    await flush();
    assert.equal(continueBtn().getAttribute('aria-disabled'), null, 'left on when no row is found');
  });

  it('uses the row a URL lookup finds, so an outside folder still turns it off', async () => {
    listImpl = async () => answer([summary({ outsideRoot: true })]);
    mountView({ summary: null });
    await flush();
    assert.equal(continueBtn().getAttribute('aria-disabled'), 'true');
    assert.match(whyText()!, /outside the file root/);
  });

  it('asks for subagent sessions in the header lookup, and learns a session is one when the plain list lacks it', async () => {
    listImpl = async (p) => (p.includeSubagents ? answer([summary()]) : answer([]));
    mountView({ summary: null });
    await flush();
    assert.equal(listCalls[0].includeSubagents, true, 'the lookup includes subagent sessions');
    assert.equal(listCalls[1].includeSubagents, undefined, 'the second look is the list as the page shows it');
    assert.equal(listCalls[1].cwd, '/work/kiro-desk');
    assert.equal(continueBtn().getAttribute('aria-disabled'), 'true');
    assert.equal(whyText(), 'Subagent sessions cannot be continued on their own.');
    // The origin pill and folder come from that row.
    assert.ok(host.querySelector('.ext-pill'));
    assert.equal(host.querySelector('.ext-view-cwd')!.textContent, '/work/kiro-desk');
  });

  it('does not call a session a subagent\'s when the plain list holds it', async () => {
    listImpl = async () => answer([summary()]);
    mountView({ summary: null });
    await flush();
    assert.equal(continueBtn().getAttribute('aria-disabled'), null);
    assert.ok(host.querySelector('.ext-pill'));
  });

  it('keeps the list page from asking for subagent sessions', async () => {
    listImpl = async () => answer([summary()]);
    act(() => {
      root.render(
        createElement(MemoryRouter, { initialEntries: ['/external'] }, createElement(ExternalSessionsPage, { navOpen: true, onToggleNav: () => {} })),
      );
    });
    await flush();
    assert.ok(listCalls.length > 0);
    assert.ok(listCalls.every((p) => !p.includeSubagents), 'what the list shows is unchanged');
  });

  it('hides the button when there is no session to continue', async () => {
    transcriptImpl = () => Promise.reject(new ApiError('Unknown session', 404));
    mountView();
    await flush();
    assert.ok(!host.querySelector('.ext-continue'), 'no button without a session');
    assert.ok(host.querySelector('.ext-view-act'), 'its slot stays');
  });
});

describe('the controller', () => {
  const detail = (chatId: string): ChatDetail =>
    ({
      summary: chatRow(7, { chatId, source: 'external' }),
      modes: [],
      transcript: [],
      transcriptTotal: 0,
      observability: { turnStatus: 'idle', contextUsagePercentage: 0, compacting: false },
      head: 0,
    }) as unknown as ChatDetail;

  function controller(adopt: (id: string) => Promise<ChatDetail>) {
    const navigated: string[] = [];
    const handlers: Any[] = [];
    const sent: Any[] = [];
    const calls: string[] = [];
    const fakeApi = {
      adoptExternalSession: (id: string) => {
        calls.push(id);
        return adopt(id);
      },
      listChats: () => {
        calls.push('listChats');
        return Promise.resolve({ chats: [] });
      },
      getChat: () => Promise.reject(new Error('getChat must not be needed')),
    };
    const c = new SessionController({
      api: fakeApi,
      listCoalesceMs: 0,
      createSocket: (_id: string, h: Any) => {
        handlers.push(h);
        return { connect() {}, close() {}, reset() {}, prompt: (content: Any) => (sent.push(content), true) };
      },
    });
    c.attach({ navigate: (p: string) => navigated.push(p), onLock() {} });
    return { c, navigated, handlers, sent, calls };
  }

  it('opens the adopted chat with the detail it was given, after refreshing the list', async () => {
    const { c, navigated, calls } = controller(async () => detail('adopted-1'));
    await c.adoptExternal('sess_001');
    await new Promise((r) => setTimeout(r, 20));
    assert.deepEqual(navigated, [route.pathForChat('adopted-1')]);
    assert.equal(useStore.getState().activeId, 'adopted-1', 'opened without a second fetch');
    assert.equal(calls.filter((x) => x === 'sess_001').length, 1);
    assert.ok(calls.includes('listChats'), 'the chat list is refreshed');
    c.closeSocket();
  });

  it('opens the chat that already has the session when the server says so (409 with chatId)', async () => {
    useStore.getState().clearActive();
    const { c, navigated } = controller(() => Promise.reject(new ApiError('This session is already a chat', 409, { chatId: 'existing-9' })));
    await c.adoptExternal('sess_001');
    assert.deepEqual(navigated, [route.pathForChat('existing-9')]);
    assert.equal(useStore.getState().activeId, null, 'the route opens it, not a second adopt');
  });

  it('throws any other refusal for the dialog to show', async () => {
    const held = new ApiError('held', 409, { lease: { clientName: 'kiro-cli', pid: 1 } });
    const { c, navigated } = controller(() => Promise.reject(held));
    await assert.rejects(() => c.adoptExternal('sess_001'), (err) => err === held);
    assert.deepEqual(navigated, []);
  });

  it('shows a plain reason on a first message kiro refused because another program holds the session', async () => {
    useStore.getState().clearActive();
    const { c, handlers } = controller(async () => detail('adopted-2'));
    await c.adoptExternal('sess_001');
    c.send([{ type: 'text', text: 'carry on' }]);
    const raw = KIRO_REFUSAL;
    handlers.at(-1).onAck('prompt', false, raw);
    const failed = useStore.getState().pending.find((p: Any) => p.status === 'failed');
    assert.ok(failed, 'the message is marked failed');
    assert.match(failed.error, /^This session is open in another program \(kiro CLI or the IDE\)\. Close it there, then retry\./);
    assert.ok(failed.error.includes(raw), 'kiro\'s own text is kept');
    c.closeSocket();
  });
});

describe('friendlyPromptError', () => {
  const FRIENDLY = 'This session is open in another program (kiro CLI or the IDE). Close it there, then retry.';

  it('recognises kiro\'s refusal and its error class, and keeps the original text', () => {
    for (const raw of [
      KIRO_REFUSAL,
      `ACP session/load failed: ${KIRO_REFUSAL}`,
      'held by another program',
      'Session held elsewhere',
      'SessionHeldElsewhereError',
      'ANOTHER PROGRAM has it',
      'sessionheldelsewhereerror',
    ]) {
      const out = friendlyPromptError(raw);
      assert.equal(out, `${FRIENDLY} (kiro said: ${raw})`, raw);
    }
  });

  it('does not take the generic -32000 code for the refusal', () => {
    for (const raw of [
      'ACP session/prompt failed: Internal error (code -32000)',
      'JSON-RPC error -32000: boom',
      'Server error -32000: the model is overloaded',
      '-32000',
    ]) {
      assert.equal(friendlyPromptError(raw), raw, raw);
    }
  });

  it('leaves every other reason as it was', () => {
    for (const raw of ['The server rejected the request.', 'Not connected', '']) assert.equal(friendlyPromptError(raw), raw);
    assert.equal(friendlyPromptError(null as unknown as string), null);
    assert.equal(friendlyPromptError(undefined as unknown as string), undefined);
  });
});

describe('the mark on an adopted chat', () => {
  const sidebar = (sessions: ChatSummary[], onDelete: (id: string) => void = () => {}) =>
    act(() => {
      root.render(
        createElement(
          MemoryRouter,
          null,
          createElement(Sidebar, {
            sessions,
            activeId: null,
            loadingId: null,
            onOpen: () => {},
            onPrefetch: () => {},
            onNew: () => {},
            onViewAll: () => {},
            onDelete,
            onRename: () => {},
            onPin: () => {},
            onLock: () => {},
          }),
        ),
      );
    });
  const chatsPage = (chats: ChatSummary[]) =>
    act(() => {
      root.render(createElement(MemoryRouter, null, createElement(ChatsPage, { chats, navOpen: true, onToggleNav: () => {}, onNew: () => {} })));
    });

  it('is in the sidebar row of an external chat only, with its name and tooltip', () => {
    sidebar([chatRow(1, { source: 'external' }), chatRow(2)]);
    const rows = [...host.querySelectorAll('.srow')];
    const badge = rows[0]!.querySelector('.srow-ext')!;
    assert.ok(badge);
    assert.equal(badge.getAttribute('role'), 'img');
    assert.equal(badge.getAttribute('aria-label'), 'Opened from an external session');
    assert.equal(badge.getAttribute('title'), 'Opened from an external session');
    assert.ok(badge.querySelector('svg'), 'an SVG, not a character');
    assert.ok(!rows[1]!.querySelector('.srow-ext'), 'no mark on a chat Kiro Desk made');
    assert.ok(rows[1]!.querySelector('.srow-dot'), 'other rows keep their dot');
  });

  it('is on the Chats page row of an external chat only', () => {
    chatsPage([chatRow(1, { source: 'external' }), chatRow(2)]);
    const rows = [...host.querySelectorAll('.chats-row')];
    assert.equal(rows[0]!.querySelectorAll('[role="img"].chats-ext').length, 1);
    assert.equal(rows[0]!.querySelector('.chats-ext')!.getAttribute('aria-label'), 'Opened from an external session');
    assert.ok(!rows[1]!.querySelector('[role="img"]'), 'no mark on a chat Kiro Desk made');
    assert.ok(rows[1]!.querySelector('.chats-ext[aria-hidden]'), 'only its empty slot, so the columns line up');
  });

  it('adds no slot at all while no chat is external', () => {
    chatsPage([chatRow(1), chatRow(2)]);
    assert.equal(host.querySelectorAll('.chats-ext').length, 0);
  });

  it('gives a sidebar delete of an external chat the remove-from-Kiro Desk wording', async () => {
    sidebar([chatRow(1, { source: 'external' }), chatRow(2)]);
    const del = async (n: number) => {
      await click(host.querySelectorAll('button[aria-label="Session actions"]')[n]!);
      await click([...w.document.body.querySelectorAll('[role="menuitem"]')].find((b: Any) => b.textContent === 'Delete') as Element);
    };
    await del(0);
    assert.equal(dialog()!.querySelector('.confirm-title')!.textContent, 'Remove this chat from Kiro Desk?');
    assert.equal(
      dialog()!.querySelector('.confirm-message')!.textContent,
      'The session itself stays in kiro, so it will show up again under External sessions.',
    );
    await click(cancelBtn());
    await del(1);
    assert.equal(dialog()!.querySelector('.confirm-title')!.textContent, 'Delete session?');
    assert.match(dialog()!.querySelector('.confirm-message')!.textContent!, /permanently deleted/);
  });

  it('counts how many a mixed bulk delete only removes from Kiro Desk', async () => {
    chatsPage([chatRow(1, { source: 'external' }), chatRow(2), chatRow(3), chatRow(4, { source: 'external' })]);
    const named = (t: string) => [...host.querySelectorAll('button')].find((b) => b.textContent?.trim() === t) as Element;
    await click(named('Select'));
    await click(named('Select all'));
    await click(host.querySelector('.btn-danger'));
    const text = dialog()!.querySelector('.confirm-message')!.textContent!;
    assert.equal(dialog()!.querySelector('.confirm-title')!.textContent, 'Delete 4 chats?');
    assert.match(text, /^2 of them and their history will be permanently deleted\./);
    assert.match(text, /The other 2 are only removed from Kiro Desk: their sessions stay in kiro/);
    assert.ok(dialog()!.querySelector('.confirm-actions .btn-danger'), 'still the red button: some are deleted for good');
  });

  it('words a bulk delete of external chats alone as a removal, not a deletion', async () => {
    chatsPage([chatRow(1, { source: 'external' }), chatRow(2, { source: 'external' }), chatRow(3)]);
    const named = (t: string) => [...host.querySelectorAll('button')].find((b) => b.textContent?.trim() === t) as Element;
    await click(named('Select'));
    await click(host.querySelectorAll('.chats-row')[0]!);
    await click(host.querySelectorAll('.chats-row')[1]!);
    await click(host.querySelector('.btn-danger'));
    assert.equal(dialog()!.querySelector('.confirm-title')!.textContent, 'Remove 2 chats from Kiro Desk?');
    assert.match(dialog()!.querySelector('.confirm-message')!.textContent!, /^The sessions themselves stay in kiro/);
    assert.equal(confirmBtn().textContent, 'Remove');
  });

  it('keeps the usual wording when no chat is external', async () => {
    chatsPage([chatRow(1), chatRow(2)]);
    const named = (t: string) => [...host.querySelectorAll('button')].find((b) => b.textContent?.trim() === t) as Element;
    await click(named('Select'));
    await click(named('Select all'));
    await click(host.querySelector('.btn-danger'));
    assert.equal(dialog()!.querySelector('.confirm-title')!.textContent, 'Delete 2 chats?');
    assert.equal(dialog()!.querySelector('.confirm-message')!.textContent, "They and their history will be permanently deleted. This can't be undone.");
  });

  it('has a wording function that returns nothing without an external chat', () => {
    assert.equal(util.externalDeleteWording([{}, {}]), null);
    assert.equal(util.externalDeleteWording([{ source: 'external' }])!.danger, false);
    assert.match(util.externalDeleteWording([{ source: 'external' }, {}, {}])!.message, /The other 1 is only removed/);
  });
});

describe('the list row at a phone width', () => {
  it('keeps the whole notes in the page, split so a phone can shorten them', async () => {
    listImpl = async () =>
      answer([summary({ lease: { clientName: 'kiro-cli', pid: 9120 }, outsideRoot: true })]);
    act(() => {
      root.render(
        createElement(MemoryRouter, { initialEntries: ['/external'] }, createElement(ExternalSessionsPage, { navOpen: true, onToggleNav: () => {} })),
      );
    });
    await flush();
    const meta = host.querySelector('.ext-meta')!;
    assert.ok(meta.classList.contains('has-both'));
    assert.equal(meta.querySelector('.ext-note.is-live')!.textContent, 'Open in kiro-cli (pid 9120)');
    assert.equal(meta.querySelector('.ext-note.is-live')!.getAttribute('title'), 'Open in kiro-cli (pid 9120)', 'the pid stays in the tooltip');
    assert.equal(meta.querySelector('.ext-outside')!.textContent, 'outside file root', 'a screen reader still reads the words');
    assert.ok(meta.querySelector('.ext-outside-icon'));
    assert.ok(meta.querySelector('.ext-outside')!.getAttribute('title'));
  });
});

// The 390px rules, read from the stylesheet as text: which selectors the phone block changes.
describe('the phone rules in app.css', () => {
  const css = fs.readFileSync(path.resolve(import.meta.dirname, '../web/src/styles/app.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');

  /** The bodies of every `@media` block with this query, found by matching braces. */
  function mediaBlocks(query: string): string[] {
    const out: string[] = [];
    let at = css.indexOf(`@media ${query}`);
    while (at >= 0) {
      const open = css.indexOf('{', at);
      let depth = 0;
      let i = open;
      for (; i < css.length; i++) {
        if (css[i] === '{') depth++;
        else if (css[i] === '}' && --depth === 0) break;
      }
      out.push(css.slice(open + 1, i));
      at = css.indexOf(`@media ${query}`, i);
    }
    return out;
  }
  const rule = (src: string, selector: string) =>
    [...src.matchAll(/([^{}]+)\{([^{}]*)\}/g)]
      .filter((m) => m[1]!.split(',').map((s) => s.trim()).includes(selector))
      .map((m) => m[2]!)
      .join(';');
  const phoneBlocks = mediaBlocks('(max-width: 560px)');
  const phone = phoneBlocks.join('\n');
  const outsidePhone = phoneBlocks.reduce((rest, block) => rest.replace(block, ''), css);

  it('drops the pid from the note, and gives the folder room when both notes are on a row', () => {
    assert.match(rule(phone, '.ext-note-pid'), /display:\s*none/);
    assert.doesNotMatch(rule(outsidePhone, '.ext-note-pid'), /display:\s*none/, 'wider than a phone the note says it all');
    assert.match(rule(phone, '.ext-meta.has-both .ext-cwd'), /min-width:\s*72px/);
  });

  it('turns the second note into its icon, keeping its words for a screen reader', () => {
    assert.match(rule(outsidePhone, '.ext-outside-icon'), /display:\s*none/, 'hidden outside the phone case');
    assert.match(rule(phone, '.ext-meta.has-both .ext-outside-icon'), /display:\s*block/);
    const words = rule(phone, '.ext-meta.has-both .ext-outside-text');
    assert.match(words, /position:\s*absolute/);
    assert.match(words, /clip:\s*rect\(0 0 0 0\)/);
    assert.doesNotMatch(words, /display:\s*none/, 'display none would hide them from a screen reader');
  });

  it('fixes what Continue and its dialog change: one width, one row height, one reserved line', () => {
    assert.match(rule(css, '.ext-continue'), /width:\s*132px/);
    assert.match(rule(css, '.ext-view-act'), /min-height:\s*36px/);
    assert.match(rule(css, '.confirm-actions.has-status .btn-primary'), /width:\s*128px/);
    assert.match(rule(css, '.confirm-error'), /height:\s*42px/);
    assert.match(rule(css, '.ext-view-why.is-blocked'), /color:\s*var\(--n5\)/);
    assert.doesNotMatch(css.match(/\.ext-view-why\s*\{[^}]*\}/)![0], /#|rgb/, 'a token, not a colour');
  });
});

describe('api errors', () => {
  it('keeps the parsed body of an error answer on the ApiError', async () => {
    const real = await import('../web/src/api/rest.js');
    const answerWith = (status: number, body: string) => {
      (globalThis as Any).fetch = async () => ({ ok: false, status, text: async () => body });
    };
    answerWith(409, JSON.stringify({ error: 'already a chat', chatId: 'c1', lease: { clientName: 'kiro-cli', pid: 3 } }));
    const err = await real.login('x').then(
      () => null,
      (e: Any) => e,
    );
    assert.equal(err.status, 409);
    assert.equal(err.message, 'already a chat');
    assert.deepEqual(err.body, { error: 'already a chat', chatId: 'c1', lease: { clientName: 'kiro-cli', pid: 3 } });
    answerWith(502, '<html>bad gateway</html>');
    const plain = await real.login('x').then(
      () => null,
      (e: Any) => e,
    );
    assert.equal(plain.status, 502);
    assert.deepEqual(plain.body, {}, 'a body that is not JSON leaves it empty');
    assert.match(plain.message, /failed \(502\)/);
  });
});
