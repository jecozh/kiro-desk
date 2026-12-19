import { describe, it, before, beforeEach, afterEach, after } from 'node:test';
import assert from 'node:assert/strict';
import type { ChatSummary, TranscriptSearchResponse, UsageAnalyticsResponse } from '@kiro-desk/shared';
import { installDomGlobals } from './helpers.js';

type Any = any;

let createElement: Any;
let act: Any;
let createRoot: Any;
let MemoryRouter: Any;
let SearchModal: Any;
let ActivityStrip: Any;
let ActivityPage: Any;
let AnalyticsPage: Any;
let sessionController: Any;
let useStore: Any;
let api: Any;
let host: HTMLElement;
let w: Any;
let root: Any;

const navigated: string[] = [];

const click = (el: Element) =>
  act(() => {
    el.dispatchEvent(new w.MouseEvent('click', { bubbles: true }));
  });

const typeInto = (input: HTMLInputElement, text: string) =>
  act(() => {
    Object.getOwnPropertyDescriptor(w.HTMLInputElement.prototype, 'value')!.set!.call(input, text);
    input.dispatchEvent(new w.Event('input', { bubbles: true }));
  });

const waitFor = async (what: string, ok: () => boolean, timeoutMs = 3000) => {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (ok()) return;
    await act(async () => {
      await new Promise((r) => setTimeout(r, 15));
    });
  }
  assert.fail(`timed out waiting for ${what}`);
};

const makeChat = (chatId: string, title: string, extra: Partial<ChatSummary> = {}): ChatSummary => ({
  chatId,
  title,
  cwd: '/work',
  createdAt: '2026-01-01T00:00:00Z',
  updatedAt: '2026-01-01T00:00:00Z',
  liveness: 'dormant',
  running: false,
  pinned: false,
  ...extra,
});

before(async () => {
  ({ window: w, host, react: { createElement, act } } = await installDomGlobals([
    'localStorage',
    'history',
    'location',
  ]));
  ({ createRoot } = await import('react-dom/client'));
  ({ MemoryRouter } = await import('react-router'));
  ({ SearchModal } = await import('../web/src/components/sessions/SearchModal.js'));
  ({ ActivityStrip } = await import('../web/src/components/layout/ActivityStrip.js'));
  ({ ActivityPage } = await import('../web/src/components/layout/ActivityPage.js'));
  ({ AnalyticsPage } = await import('../web/src/components/layout/AnalyticsPage.js'));
  ({ sessionController } = await import('../web/src/state/sessionController.js'));
  ({ useStore } = await import('../web/src/state/store.js'));
  ({ api } = await import('../web/src/api/rest.js'));
});

beforeEach(() => {
  navigated.length = 0;
  sessionController.attach({ navigate: (p: string) => navigated.push(p), onLock: () => {} });
  useStore.setState({ activeId: null, loadingChatId: null, projects: [] });
  root = createRoot(host);
});

afterEach(() => {
  act(() => root?.unmount());
  root = null;
});

after(() => {
  act(() => root?.unmount());
});

describe('SearchModal message full-text search', () => {
  it('switches to Messages mode, queries api.searchTranscripts, renders <mark> highlights, and opens clicked chat', async () => {
    const origSearch = api.searchTranscripts;
    const queries: string[] = [];
    const response: TranscriptSearchResponse = {
      hits: [
        {
          chatId: 'chat-fts-1',
          title: 'Deploy Pipeline',
          role: 'assistant',
          snippet: 'Fixed the [[terraform]] module state lock.',
          updatedAt: new Date().toISOString(),
        },
        {
          chatId: 'chat-fts-2',
          title: 'Infra Notes',
          role: 'user',
          snippet: 'Can we upgrade [[terraform]] to 1.9?',
          updatedAt: new Date().toISOString(),
        },
      ],
    };
    api.searchTranscripts = async (q: string) => {
      queries.push(q);
      return response;
    };

    const opened: string[] = [];
    let closed = 0;

    try {
      act(() => {
        root.render(
          createElement(SearchModal, {
            sessions: [makeChat('chat-fts-1', 'Deploy Pipeline')],
            onOpen: (id: string) => opened.push(id),
            onClose: () => closed++,
          }),
        );
      });

      const radios = [...w.document.body.querySelectorAll('[role="radiogroup"] [role="radio"]')] as HTMLElement[];
      assert.deepEqual(
        radios.map((r) => r.textContent?.trim()),
        ['Sessions', 'Messages'],
      );
      assert.equal(radios[0]!.getAttribute('aria-checked'), 'true');

      click(radios[1]!);
      assert.equal(radios[1]!.getAttribute('aria-checked'), 'true');

      const input = w.document.body.querySelector('.search-modal-input') as HTMLInputElement;
      typeInto(input, 'terraform');

      await waitFor(
        'message search hits',
        () => w.document.body.querySelectorAll('.search-result-msg').length === 2,
      );

      assert.deepEqual(queries, ['terraform']);
      const hits = [...w.document.body.querySelectorAll('.search-result-msg')] as HTMLElement[];
      const marks = [...hits[0]!.querySelectorAll('mark.search-mark')].map((m) => m.textContent);
      assert.deepEqual(marks, ['terraform']);
      assert.equal(hits[0]!.querySelector('.search-result-role')?.textContent, 'Assistant');
      assert.equal(hits[1]!.querySelector('.search-result-role')?.textContent, 'User');

      click(hits[1]!);
      assert.deepEqual(opened, ['chat-fts-2']);
      assert.deepEqual(navigated, ['/c/chat-fts-2']);
      assert.equal(closed, 1);
    } finally {
      api.searchTranscripts = origSearch;
    }
  });
});

describe('ActivityStrip and ActivityPage', () => {
  it('renders waiting and running counts in ActivityStrip and hides when idle', () => {
    act(() => {
      root.render(
        createElement(
          MemoryRouter,
          null,
          createElement(ActivityStrip, {
            sessions: [makeChat('idle-1', 'Idle')],
          }),
        ),
      );
    });
    assert.equal(host.querySelector('.activity-strip'), null, 'hidden when nothing is active');

    act(() => {
      root.render(
        createElement(
          MemoryRouter,
          null,
          createElement(ActivityStrip, {
            sessions: [
              makeChat('w1', 'Need perm', { running: true, waitingFor: 'permission' }),
              makeChat('r1', 'Building', { running: true }),
              makeChat('r2', 'Testing', { running: true }),
              makeChat('idle', 'Done'),
            ],
          }),
        ),
      );
    });
    const strip = host.querySelector('a.activity-strip') as HTMLAnchorElement;
    assert.ok(strip, 'strip renders when active sessions exist');
    assert.equal(strip.getAttribute('href'), '/activity');
    assert.equal(strip.querySelector('.activity-strip-text')?.textContent, '1 waiting · 2 running');
  });

  it('groups sessions into Needs input, Running, Failed / Interrupted, and Recent active on ActivityPage', () => {
    useStore.setState({
      projects: [{ projectId: 'p1', name: 'WebApp', cwd: '/work/webapp', createdAt: '', lastUsedAt: '' }],
    });
    const sessions: ChatSummary[] = [
      makeChat('c-perm', 'Approve shell', {
        running: true,
        waitingFor: 'permission',
        projectId: 'p1',
        updatedAt: '2026-01-05T10:00:00Z',
      }),
      makeChat('c-choice', 'Pick approach', {
        running: true,
        waitingFor: 'choice',
        updatedAt: '2026-01-05T09:00:00Z',
      }),
      makeChat('c-run', 'Refactor store', {
        running: true,
        updatedAt: '2026-01-05T08:00:00Z',
      }),
      makeChat('c-fail', 'Broken build', {
        running: false,
        lastTurnStatus: 'failed',
        updatedAt: '2026-01-05T07:00:00Z',
      }),
      makeChat('c-stop', 'Aborted task', {
        running: false,
        lastTurnStatus: 'interrupted',
        updatedAt: '2026-01-05T06:00:00Z',
      }),
      makeChat('c-recent', 'Finished chat', {
        running: false,
        lastTurnStatus: 'ok',
        updatedAt: '2026-01-05T05:00:00Z',
      }),
    ];

    act(() => {
      root.render(
        createElement(
          MemoryRouter,
          null,
          createElement(ActivityPage, { sessions, navOpen: true, onToggleNav: () => {} }),
        ),
      );
    });

    const sectionTitles = [...host.querySelectorAll('.activity-section-title')].map((el) => el.textContent);
    assert.deepEqual(sectionTitles, ['Needs input', 'Running', 'Failed / Interrupted', 'Recent active']);

    const rowsIn = (label: string) =>
      [...host.querySelectorAll(`.activity-section[aria-label="${label}"] .chats-title`)].map(
        (el) => el.textContent,
      );
    assert.deepEqual(rowsIn('Needs input'), ['Approve shell', 'Pick approach']);
    assert.deepEqual(rowsIn('Running'), ['Refactor store']);
    assert.deepEqual(rowsIn('Failed / Interrupted'), ['Broken build', 'Aborted task']);
    assert.deepEqual(rowsIn('Recent active'), ['Finished chat']);

    const needsPills = [
      ...host.querySelectorAll('.activity-section[aria-label="Needs input"] .activity-pill'),
    ].map((el) => el.textContent);
    assert.deepEqual(needsPills, ['Permission', 'Choice']);
    assert.equal(
      host.querySelector('.activity-section[aria-label="Needs input"] .chats-project')?.textContent,
      'WebApp',
    );
  });
});

describe('AnalyticsPage', () => {
  it('fetches usageAnalytics(30), renders KPIs, SVG chart, model/project breakdowns, and switches to 7d', async () => {
    const origAnalytics = api.usageAnalytics;
    const requestedDays: number[] = [];

    const payloadFor = (days: number): UsageAnalyticsResponse => ({
      days,
      totals: {
        credits: days === 7 ? 12.5 : 48.25,
        turns: days === 7 ? 18 : 74,
        elapsedMs: days === 7 ? 125_000 : 3_720_000,
        activeChats: days === 7 ? 4 : 11,
      },
      daily: [
        { date: '2026-01-01', credits: 4.5, turns: 6, elapsedMs: 60_000 },
        { date: '2026-01-02', credits: 8.0, turns: 12, elapsedMs: 65_000 },
      ],
      byModel: [
        { modelId: 'claude-sonnet-4', credits: 30.0, turns: 50 },
        { modelId: 'claude-opus-4', credits: 18.25, turns: 24 },
      ],
      byProject: [
        { projectId: 'p1', name: 'Casper', credits: 40.0, turns: 60 },
        { name: 'Scratch', credits: 8.25, turns: 14 },
      ],
    });

    api.usageAnalytics = async (days = 30) => {
      requestedDays.push(days);
      return payloadFor(days);
    };

    try {
      act(() => {
        root.render(
          createElement(
            MemoryRouter,
            null,
            createElement(AnalyticsPage, { navOpen: true, onToggleNav: () => {} }),
          ),
        );
      });

      await waitFor('analytics KPIs', () => host.querySelectorAll('.analytics-kpi').length === 4);

      assert.deepEqual(requestedDays, [30]);
      const kpiValues = [...host.querySelectorAll('.analytics-kpi-value')].map((el) => el.textContent);
      assert.deepEqual(kpiValues, ['48.25', '74', '1h 2m', '11']);

      const svg = host.querySelector('svg.analytics-chart[role="img"]');
      assert.ok(svg, 'renders accessible SVG chart');
      assert.equal(svg!.querySelectorAll('rect.analytics-chart-bar').length, 2);

      const modelNames = [
        ...host.querySelectorAll('.analytics-card[aria-label="By Model"] .analytics-item-name'),
      ].map((el) => el.textContent);
      assert.deepEqual(modelNames, ['claude-sonnet-4', 'claude-opus-4']);

      const projectNames = [
        ...host.querySelectorAll('.analytics-card[aria-label="By Project"] .analytics-item-name'),
      ].map((el) => el.textContent);
      assert.deepEqual(projectNames, ['Casper', 'Scratch']);

      const periodRadios = [...host.querySelectorAll('.analytics-period [role="radio"]')] as HTMLElement[];
      assert.deepEqual(
        periodRadios.map((r) => r.textContent?.trim()),
        ['7d', '30d', '90d'],
      );

      click(periodRadios[0]!);
      await waitFor('7d analytics data', () => requestedDays.length === 2 && host.querySelector('.analytics-kpi-value')?.textContent === '12.5');
      assert.deepEqual(requestedDays, [30, 7]);
      assert.deepEqual(
        [...host.querySelectorAll('.analytics-kpi-value')].map((el) => el.textContent),
        ['12.5', '18', '2m 5s', '4'],
      );
    } finally {
      api.usageAnalytics = origAnalytics;
    }
  });
});
