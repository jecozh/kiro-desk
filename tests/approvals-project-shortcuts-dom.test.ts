import { describe, it, before, beforeEach, afterEach, after } from 'node:test';
import assert from 'node:assert/strict';
import type {
  ChatSummary,
  ProjectDocInfo,
  ProjectDocsResponse,
  ProjectSummary,
  TranscriptItem,
  UsageAnalyticsResponse,
} from '@kiro-desk/shared';
import { installDomGlobals } from './helpers.js';

type Any = any;

let createElement: Any;
let act: Any;
let createRoot: Any;
let MemoryRouter: Any;
let Routes: Any;
let Route: Any;
let ActivityPage: Any;
let ProjectHomePage: Any;
let ShortcutsModal: Any;
let Shell: Any;
let Composer: Any;
let useShellRoute: Any;
let route: Any;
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

const typeInto = (el: HTMLInputElement | HTMLTextAreaElement, text: string) =>
  act(() => {
    const proto =
      el.tagName === 'TEXTAREA' ? w.HTMLTextAreaElement.prototype : w.HTMLInputElement.prototype;
    Object.getOwnPropertyDescriptor(proto, 'value')!.set!.call(el, text);
    el.dispatchEvent(new w.Event('input', { bubbles: true }));
  });

const keyDown = (target: EventTarget, key: string, init: Record<string, unknown> = {}) =>
  act(() => {
    target.dispatchEvent(new w.KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...init }));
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
  cwd: '/work/proj',
  createdAt: '2026-01-01T00:00:00Z',
  updatedAt: '2026-01-05T10:00:00Z',
  liveness: 'live',
  running: false,
  pinned: false,
  ...extra,
});

const makeProject = (projectId: string, name: string, cwd = `/work/${name.toLowerCase()}`): ProjectSummary => ({
  projectId,
  name,
  cwd,
  createdAt: '2026-01-01T00:00:00Z',
  lastUsedAt: '2026-01-05T10:00:00Z',
});

before(async () => {
  (globalThis as Any).requestIdleCallback = () => 0;
  ({ window: w, host, react: { createElement, act } } = await installDomGlobals([
    'localStorage',
    'history',
    'location',
    'HTMLTextAreaElement',
    'HTMLInputElement',
    'DataTransfer',
    'File',
  ]));
  ({ createRoot } = await import('react-dom/client'));
  ({ MemoryRouter, Routes, Route } = await import('react-router'));
  ({ ActivityPage } = await import('../web/src/components/layout/ActivityPage.js'));
  ({ ProjectHomePage } = await import('../web/src/components/layout/ProjectHomePage.js'));
  ({ ShortcutsModal } = await import('../web/src/components/common/ShortcutsModal.js'));
  ({ Shell } = await import('../web/src/App.js'));
  ({ Composer } = await import('../web/src/components/chat/Composer.js'));
  ({ useShellRoute } = await import('../web/src/state/useShellRoute.js'));
  route = await import('../web/src/util/route.js');
  ({ sessionController } = await import('../web/src/state/sessionController.js'));
  ({ useStore } = await import('../web/src/state/store.js'));
  ({ api } = await import('../web/src/api/rest.js'));
});

beforeEach(() => {
  navigated.length = 0;
  sessionController.attach({ navigate: (p: string) => navigated.push(p), onLock: () => {} });
  useStore.getState().clearActive();
  useStore.setState({
    chats: [],
    projects: [],
    projectsLoaded: true,
    workspacePanelOpen: false,
  });
  root = createRoot(host);
});

afterEach(() => {
  act(() => root?.unmount());
  root = null;
});

after(() => {
  act(() => root?.unmount());
});

describe('ActivityPage centralized approvals', () => {
  it('approves and denies pending permissions inline and refreshes sessions', async () => {
    const origPerm = api.answerPermissionRest;
    const origRefresh = sessionController.refreshSessions;
    const permCalls: Any[] = [];
    let refreshes = 0;

    api.answerPermissionRest = async (id: string, body: Any) => {
      permCalls.push([id, body]);
      return { ok: true };
    };
    sessionController.refreshSessions = () => {
      refreshes++;
    };

    const sessions: ChatSummary[] = [
      makeChat('c-perm-1', 'Run tests', {
        running: true,
        waitingFor: 'permission',
        pendingPermission: {
          requestId: 'req-1',
          title: 'execute_bash: npm test',
          kind: 'execute',
          options: [
            { optionId: 'allow_once', name: 'Allow once', kind: 'allow_once' },
            { optionId: 'reject_once', name: 'Reject', kind: 'reject_once' },
          ],
        },
      }),
      makeChat('c-perm-2', 'Write file', {
        running: true,
        waitingFor: 'permission',
        pendingPermission: {
          requestId: 'req-2',
          title: 'fs_write: README.md',
          options: [{ optionId: 'allow_always', name: 'Allow', kind: 'allow_always' }],
        },
      }),
    ];

    try {
      act(() => {
        root.render(
          createElement(
            MemoryRouter,
            null,
            createElement(ActivityPage, { sessions, navOpen: true, onToggleNav: () => {} }),
          ),
        );
      });

      const approvals = [...host.querySelectorAll('.act-approval')];
      assert.equal(approvals.length, 2);
      assert.equal(approvals[0]!.querySelector('.act-approval-title')?.textContent, 'execute_bash: npm test');

      // Allow on first permission picks allow_once optionId
      const allowBtn = [...approvals[0]!.querySelectorAll('button')].find((b) => b.textContent === 'Allow')!;
      click(allowBtn);
      await waitFor('first permission call', () => permCalls.length === 1 && refreshes === 1);
      assert.deepEqual(permCalls[0], ['c-perm-1', { requestId: 'req-1', optionId: 'allow_once' }]);

      // Deny on first permission picks reject_once optionId
      const denyBtn1 = [...approvals[0]!.querySelectorAll('button')].find((b) => b.textContent === 'Deny')!;
      click(denyBtn1);
      await waitFor('second permission call', () => permCalls.length === 2 && refreshes === 2);
      assert.deepEqual(permCalls[1], ['c-perm-1', { requestId: 'req-1', optionId: 'reject_once' }]);

      // Deny on second permission (no reject option) sends cancelled: true
      const denyBtn2 = [...approvals[1]!.querySelectorAll('button')].find((b) => b.textContent === 'Deny')!;
      click(denyBtn2);
      await waitFor('third permission call', () => permCalls.length === 3 && refreshes === 3);
      assert.deepEqual(permCalls[2], ['c-perm-2', { requestId: 'req-2', cancelled: true }]);
    } finally {
      api.answerPermissionRest = origPerm;
      sessionController.refreshSessions = origRefresh;
    }
  });

  it('shows an inline error when a permission approval fails', async () => {
    const origPerm = api.answerPermissionRest;
    api.answerPermissionRest = async () => {
      throw new Error('Permission expired');
    };

    const sessions: ChatSummary[] = [
      makeChat('c-perm-err', 'Deploy', {
        running: true,
        waitingFor: 'permission',
        pendingPermission: {
          requestId: 'req-err',
          title: 'execute_bash',
          options: [{ optionId: 'allow_once', name: 'Allow', kind: 'allow_once' }],
        },
      }),
    ];

    try {
      act(() => {
        root.render(
          createElement(
            MemoryRouter,
            null,
            createElement(ActivityPage, { sessions, navOpen: true, onToggleNav: () => {} }),
          ),
        );
      });

      const allowBtn = [...host.querySelectorAll('.act-approval button')].find(
        (b) => b.textContent === 'Allow',
      ) as HTMLButtonElement;
      click(allowBtn);
      await waitFor('inline error', () => host.querySelector('.act-approval-error') !== null);
      assert.equal(host.querySelector('.act-approval-error')?.textContent, 'Permission expired');
      assert.equal(allowBtn.disabled, false);
    } finally {
      api.answerPermissionRest = origPerm;
    }
  });

  it('answers pending choices via quick options and custom input (including when options are empty)', async () => {
    const origChoice = api.answerChoiceRest;
    const origRefresh = sessionController.refreshSessions;
    const choiceCalls: Any[] = [];
    let refreshes = 0;

    api.answerChoiceRest = async (chatId: string, toolCallId: string, answer: string) => {
      choiceCalls.push([chatId, toolCallId, answer]);
      return { ok: true };
    };
    sessionController.refreshSessions = () => {
      refreshes++;
    };

    const sessions: ChatSummary[] = [
      makeChat('c-choice-1', 'Choose DB', {
        running: true,
        waitingFor: 'choice',
        pendingChoice: {
          toolCallId: 'tc-choice-1',
          title: 'Which database should we use?',
          options: ['SQLite', 'Postgres'],
        },
      }),
      makeChat('c-choice-2', 'Open question', {
        running: true,
        waitingFor: 'choice',
        pendingChoice: {
          toolCallId: 'tc-choice-2',
          title: '',
          options: [],
        },
      }),
    ];

    try {
      act(() => {
        root.render(
          createElement(
            MemoryRouter,
            null,
            createElement(ActivityPage, { sessions, navOpen: true, onToggleNav: () => {} }),
          ),
        );
      });

      const boxes = [...host.querySelectorAll('.act-approval-choice')];
      assert.equal(boxes.length, 2);
      assert.equal(boxes[0]!.querySelector('.act-approval-title')?.textContent, 'Which database should we use?');
      assert.equal(boxes[1]!.querySelector('.act-approval-title')?.textContent, 'Choice required');

      // Click quick option button
      const optBtn = [...boxes[0]!.querySelectorAll('.act-approval-opt')].find(
        (b) => b.textContent === 'Postgres',
      )!;
      click(optBtn);
      await waitFor('quick choice call', () => choiceCalls.length === 1 && refreshes === 1);
      assert.deepEqual(choiceCalls[0], ['c-choice-1', 'tc-choice-1', 'Postgres']);

      // Submit custom answer on choice with empty options
      const input = boxes[1]!.querySelector('.act-approval-input') as HTMLInputElement;
      const sendBtn = boxes[1]!.querySelector('button[type="submit"]') as HTMLButtonElement;
      assert.equal(sendBtn.disabled, true);
      typeInto(input, 'Use Redis cache');
      assert.equal(sendBtn.disabled, false);
      act(() => {
        boxes[1]!.querySelector('form')!.dispatchEvent(new w.Event('submit', { bubbles: true, cancelable: true }));
      });
      await waitFor('custom choice call', () => choiceCalls.length === 2 && refreshes === 2);
      assert.deepEqual(choiceCalls[1], ['c-choice-2', 'tc-choice-2', 'Use Redis cache']);
    } finally {
      api.answerChoiceRest = origChoice;
      sessionController.refreshSessions = origRefresh;
    }
  });
});

describe('ProjectHomePage, route, and steering docs editor', () => {
  it('matches /p/:projectId/overview in useShellRoute with isDraft false and projectId null', () => {
    let seen: Any;
    function Probe() {
      seen = useShellRoute();
      return null;
    }
    const p = route.pathForProjectHome('proj-42');
    assert.equal(p, '/p/proj-42/overview');
    act(() => {
      root.render(createElement(MemoryRouter, { initialEntries: [p] }, createElement(Probe)));
    });
    assert.equal(seen.projectHomeId, 'proj-42');
    assert.equal(seen.projectId, null);
    assert.equal(seen.isDraft, false);
  });

  it('renders project chats, credit stats, loads docs, creates a steering file, and saves via api.saveProjectDoc', async () => {
    const origAnalytics = api.usageAnalytics;
    const origDocs = api.projectDocs;
    const origSave = api.saveProjectDoc;
    const origStartDraft = sessionController.startDraft;

    const savedCalls: Any[] = [];
    const draftCalls: Any[] = [];

    const analyticsPayload: UsageAnalyticsResponse = {
      days: 30,
      totals: { credits: 40, turns: 50, elapsedMs: 1000, activeChats: 5 },
      daily: [],
      byModel: [],
      byProject: [
        { projectId: 'p-alpha', name: 'Alpha', credits: 23.5, turns: 31 },
      ],
    };

    const docsPayload: ProjectDocsResponse = {
      docs: [
        { name: 'AGENTS.md', exists: true, content: '# Rules\nBe concise.\n' },
        { name: '.kiro/steering/style.md', exists: true, content: '# Style\nUse tokens.\n' },
      ],
    };

    api.usageAnalytics = async () => analyticsPayload;
    api.projectDocs = async (id: string) => {
      assert.equal(id, 'p-alpha');
      return docsPayload;
    };
    api.saveProjectDoc = async (projectId: string, docPath: string, content: string): Promise<ProjectDocInfo> => {
      savedCalls.push([projectId, docPath, content]);
      return { name: docPath, exists: true, content };
    };
    sessionController.startDraft = (projectId?: string) => {
      draftCalls.push(projectId);
    };

    useStore.setState({
      projects: [makeProject('p-alpha', 'Alpha', '/work/alpha')],
      projectsLoaded: true,
      chats: [
        makeChat('c-a1', 'Build feature', { projectId: 'p-alpha', updatedAt: '2026-01-05T12:00:00Z' }),
        makeChat('c-a2', 'Temp scratch', { projectId: 'p-alpha', ephemeral: true }),
        makeChat('c-other', 'Other project chat', { projectId: 'p-beta' }),
      ],
    });

    try {
      act(() => {
        root.render(
          createElement(
            MemoryRouter,
            null,
            createElement(ProjectHomePage, {
              projectId: 'p-alpha',
              navOpen: true,
              onToggleNav: () => {},
            }),
          ),
        );
      });

      await waitFor('docs and usage loaded', () => {
        const editor = host.querySelector('.proj-docs-editor') as HTMLTextAreaElement | null;
        return Boolean(editor && editor.value.includes('Be concise.')) && host.textContent!.includes('23.5');
      });

      assert.equal(host.querySelector('.proj-home-title')?.textContent, 'Alpha');
      assert.equal(host.querySelector('.proj-home-cwd')?.textContent, '/work/alpha');

      // KPIs: 1 non-ephemeral chat, 23.5 credits, 31 turns
      const kpis = [...host.querySelectorAll('.proj-home-kpis .analytics-kpi-value')].map((el) => el.textContent);
      assert.deepEqual(kpis, ['1', '23.5', '31']);

      // Chats list excludes ephemeral and other-project chats, clicking navigates via goToChat
      const chatRows = [...host.querySelectorAll('.proj-chats .chats-row')];
      assert.equal(chatRows.length, 1);
      assert.equal(chatRows[0]!.querySelector('.chats-title')?.textContent, 'Build feature');
      click(chatRows[0]!);
      assert.deepEqual(navigated, ['/c/c-a1']);

      // New chat button starts a draft scoped to p-alpha
      click(host.querySelector('.proj-home-new')!);
      assert.deepEqual(draftCalls, ['p-alpha']);

      // Switch to existing steering doc
      const tabs = () => [...host.querySelectorAll('.proj-docs-tab')] as HTMLButtonElement[];
      assert.deepEqual(
        tabs().map((t) => t.getAttribute('title')),
        ['AGENTS.md', '.kiro/steering/style.md'],
      );
      click(tabs()[1]!);
      const editor = host.querySelector('.proj-docs-editor') as HTMLTextAreaElement;
      assert.equal(editor.value, '# Style\nUse tokens.\n');

      // Create a new steering file ("conventions" -> ".kiro/steering/conventions.md")
      click(host.querySelector('.proj-docs-add')!);
      const newInput = host.querySelector('.proj-docs-new-input') as HTMLInputElement;
      typeInto(newInput, 'conventions');
      act(() => {
        host.querySelector('.proj-docs-new')!.dispatchEvent(new w.Event('submit', { bubbles: true, cancelable: true }));
      });
      assert.equal(tabs().length, 3);
      assert.equal(tabs()[2]!.getAttribute('title'), '.kiro/steering/conventions.md');
      assert.equal(host.querySelector('.proj-docs-path')?.textContent, '.kiro/steering/conventions.md');

      // Edit and save
      const updatedEditor = host.querySelector('.proj-docs-editor') as HTMLTextAreaElement;
      typeInto(updatedEditor, '# Conventions\nAlways test.\n');
      click(host.querySelector('.proj-docs-save')!);

      await waitFor('save completes', () => savedCalls.length === 1 && host.querySelector('.proj-docs-status')?.textContent === 'Saved');
      assert.deepEqual(savedCalls[0], [
        'p-alpha',
        '.kiro/steering/conventions.md',
        '# Conventions\nAlways test.\n',
      ]);
    } finally {
      api.usageAnalytics = origAnalytics;
      api.projectDocs = origDocs;
      api.saveProjectDoc = origSave;
      sessionController.startDraft = origStartDraft;
    }
  });
});

describe('Global keyboard shortcuts and ShortcutsModal', () => {
  it('handles Cmd/Ctrl+K, ?, Cmd/Ctrl+B, Cmd/Ctrl+Shift+F, Cmd/Ctrl+Shift+O, and ignores ? in inputs', async () => {
    const origLoadPickers = sessionController.loadPickers;
    const origRefresh = sessionController.refreshSessions;
    const origSyncRoute = sessionController.syncRoute;
    const origStartDraft = sessionController.startDraft;
    let draftStarted = 0;

    sessionController.loadPickers = () => {};
    sessionController.refreshSessions = () => {};
    sessionController.syncRoute = () => {};
    sessionController.startDraft = () => {
      draftStarted++;
    };

    useStore.setState({
      chats: [makeChat('c-1', 'Alpha Chat')],
      activeId: 'c-1',
      workspacePanelOpen: false,
    });

    try {
      act(() => {
        root.render(
          createElement(
            MemoryRouter,
            { initialEntries: ['/c/c-1'] },
            createElement(
              Routes,
              null,
              createElement(
                Route,
                { element: createElement(Shell, { onLock: () => {} }) },
                createElement(Route, { path: '/c/:chatId', element: null }),
                createElement(Route, { path: '*', element: null }),
              ),
            ),
          ),
        );
      });

      // Cmd/Ctrl+K opens SearchModal and toggles it closed
      assert.equal(w.document.body.querySelector('.search-modal'), null);
      keyDown(w, 'k', { ctrlKey: true });
      assert.ok(w.document.body.querySelector('.search-modal'), 'Ctrl+K opens SearchModal');
      keyDown(w, 'k', { metaKey: true });
      assert.equal(w.document.body.querySelector('.search-modal'), null, 'Cmd+K closes SearchModal');

      // ? opens ShortcutsModal, Escape closes it
      keyDown(w, '?', { shiftKey: true });
      const modal = w.document.body.querySelector('.shortcuts-modal');
      assert.ok(modal, '? opens ShortcutsModal');
      assert.match(modal!.textContent!, /Search sessions and messages/);
      assert.match(modal!.textContent!, /Recall prompt history/);
      keyDown(w.document, 'Escape');
      assert.equal(w.document.body.querySelector('.shortcuts-modal'), null, 'Escape closes ShortcutsModal');

      // ? is ignored when target is a textarea or input
      const textarea = host.querySelector('textarea.composer-input') as HTMLTextAreaElement;
      assert.ok(textarea, 'composer textarea is present');
      keyDown(textarea, '?', { shiftKey: true });
      assert.equal(w.document.body.querySelector('.shortcuts-modal'), null, '? ignored inside textarea');

      const input = w.document.createElement('input');
      host.appendChild(input);
      keyDown(input, '?', { shiftKey: true });
      assert.equal(w.document.body.querySelector('.shortcuts-modal'), null, '? ignored inside input');
      input.remove();

      // Cmd/Ctrl+B toggles sidebar nav-open, keeping the rail in the DOM as a margin
      const layout = host.querySelector('.layout')!;
      const wasOpen = layout.classList.contains('nav-open');
      keyDown(w, 'b', { ctrlKey: true });
      assert.equal(layout.classList.contains('nav-open'), !wasOpen);
      assert.ok(host.querySelector('aside.sidebar'), 'the sidebar stays mounted when collapsed');
      assert.ok(host.querySelector('.sidebar-rail'), 'the rail stays in the DOM when collapsed');
      assert.ok(host.querySelector('.sidebar-col'), 'only CSS hides the list column');
      assert.equal(host.querySelector('.nav-scrim') !== null, !wasOpen, 'the scrim shows only while open');
      keyDown(w, 'b', { metaKey: true });
      assert.equal(layout.classList.contains('nav-open'), wasOpen);

      // Cmd/Ctrl+Shift+F toggles workspacePanelOpen when activeId is set
      assert.equal(useStore.getState().workspacePanelOpen, false);
      keyDown(w, 'F', { metaKey: true, shiftKey: true });
      assert.equal(useStore.getState().workspacePanelOpen, true);
      keyDown(w, 'F', { ctrlKey: true, shiftKey: true });
      assert.equal(useStore.getState().workspacePanelOpen, false);

      // Cmd/Ctrl+Shift+O starts a draft
      keyDown(w, 'O', { metaKey: true, shiftKey: true });
      assert.equal(draftStarted, 1);
    } finally {
      sessionController.loadPickers = origLoadPickers;
      sessionController.refreshSessions = origRefresh;
      sessionController.syncRoute = origSyncRoute;
      sessionController.startDraft = origStartDraft;
    }
  });

  it('ShortcutsModal closes on Close button click', () => {
    let closed = 0;
    act(() => {
      root.render(createElement(ShortcutsModal, { open: true, onClose: () => closed++ }));
    });
    const closeBtn = w.document.body.querySelector('button[aria-label="Close keyboard shortcuts"]')!;
    click(closeBtn);
    assert.equal(closed, 1);
  });
});

describe('Composer prompt history recall', () => {
  it('cycles previous user messages with ArrowUp and ArrowDown when empty, and exits history on edit', () => {
    const items: TranscriptItem[] = [
      { type: 'message', message: { id: 'm1', role: 'user', text: 'First question' } },
      { type: 'message', message: { id: 'm2', role: 'assistant', text: 'First answer' } },
      { type: 'message', message: { id: 'm3', role: 'user', text: 'Second question' } },
      { type: 'message', message: { id: 'm4', role: 'user', text: 'Second question' } },
      { type: 'message', message: { id: 'm5', role: 'assistant', text: 'Second answer' } },
      { type: 'message', message: { id: 'm6', role: 'user', text: 'Third question' } },
    ];
    useStore.setState({ items });

    act(() => {
      root.render(
        createElement(Composer, {
          chatId: 'c-hist',
          connStatus: 'connected',
        }),
      );
    });

    const textarea = host.querySelector('textarea.composer-input') as HTMLTextAreaElement;
    assert.equal(textarea.value, '');

    // ArrowUp cycles newest -> older -> oldest (clamped), deduplicating adjacent duplicates
    keyDown(textarea, 'ArrowUp');
    assert.equal(textarea.value, 'Third question');
    keyDown(textarea, 'ArrowUp');
    assert.equal(textarea.value, 'Second question');
    keyDown(textarea, 'ArrowUp');
    assert.equal(textarea.value, 'First question');
    keyDown(textarea, 'ArrowUp');
    assert.equal(textarea.value, 'First question', 'clamped at oldest entry');

    // ArrowDown cycles forward and restores empty string past newest
    keyDown(textarea, 'ArrowDown');
    assert.equal(textarea.value, 'Second question');
    keyDown(textarea, 'ArrowDown');
    assert.equal(textarea.value, 'Third question');
    keyDown(textarea, 'ArrowDown');
    assert.equal(textarea.value, '');

    // Typing text exits history mode so ArrowUp does not hijack normal editing
    typeInto(textarea, 'In-progress draft');
    keyDown(textarea, 'ArrowUp');
    assert.equal(textarea.value, 'In-progress draft', 'does not overwrite non-empty draft');
  });
});
