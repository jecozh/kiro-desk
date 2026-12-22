// Covers resizable panel state + ResizeHandle, desktop maximize button/bridge,
// upgraded fuzzy DirectoryPicker (substring/subsequence highlights, clear, git branches),
// Composer Git branch pill (active chat, turn refresh, click -> Changes, draft project),
// and WorkflowPanel + WorkspacePanel Workflow tab + Composer `/` workflow popover.

import { describe, it, before, beforeEach, afterEach, after } from 'node:test';
import assert from 'node:assert/strict';
import type {
  ChatSummary,
  DirListing,
  GitStatusResponse,
  ProjectGitResponse,
  SubagentSummary,
  TranscriptItem,
  WorkflowEntry,
} from '@kiro-desk/shared';
import { installDomGlobals } from './helpers.js';

type Any = any;

let createElement: Any;
let act: Any;
let createRoot: Any;
let w: Any;
let host: HTMLElement;
let root: Any;

let panelSizes: Any;
let ResizeHandle: Any;
let desktop: Any;
let WindowMaximizeButton: Any;
let DirectoryPicker: Any;
let matchDirEntry: Any;
let Composer: Any;
let WorkflowPanel: Any;
let extractLatestTasks: Any;
let WorkspacePanel: Any;
let useStore: Any;
let api: Any;

const click = (el: Element) =>
  act(() => {
    el.dispatchEvent(new w.MouseEvent('click', { bubbles: true }));
  });

const setInput = (el: HTMLInputElement, value: string) => {
  const setter = Object.getOwnPropertyDescriptor(w.HTMLInputElement.prototype, 'value')!.set!;
  act(() => {
    setter.call(el, value);
    el.dispatchEvent(new w.Event('input', { bubbles: true }));
  });
};

const setTextarea = async (el: HTMLTextAreaElement, value: string, cursor = value.length) => {
  const setter = Object.getOwnPropertyDescriptor(w.HTMLTextAreaElement.prototype, 'value')!.set!;
  await act(async () => {
    setter.call(el, value);
    el.setSelectionRange(cursor, cursor);
    el.dispatchEvent(new w.Event('input', { bubbles: true }));
  });
};

const waitUntil = async (what: string, ok: () => boolean, timeoutMs = 3000) => {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (ok()) return;
    await act(async () => {
      await new Promise((r) => setTimeout(r, 10));
    });
  }
  assert.fail(`timed out waiting for ${what}`);
};

const makeChat = (id: string, extra: Partial<ChatSummary> = {}): ChatSummary => ({
  chatId: id,
  title: 'Test chat',
  cwd: '/repo',
  createdAt: '2026-01-01T00:00:00Z',
  updatedAt: '2026-01-01T00:00:00Z',
  liveness: 'live',
  running: false,
  pinned: false,
  ...extra,
});

before(async () => {
  ({
    window: w,
    host,
    react: { createElement, act },
  } = await installDomGlobals([
    'localStorage',
    'HTMLInputElement',
    'HTMLTextAreaElement',
  ]));
  w.HTMLElement.prototype.scrollIntoView = () => {};

  ({ createRoot } = await import('react-dom/client'));
  panelSizes = await import('../web/src/state/panelSizes.js');
  ({ ResizeHandle } = await import('../web/src/components/common/ResizeHandle.js'));
  desktop = await import('../web/src/util/desktop.js');
  ({ WindowMaximizeButton } = await import('../web/src/components/controls/AppearanceControls.js'));
  ({ DirectoryPicker, matchDirEntry } = await import('../web/src/components/sessions/DirectoryPicker.js'));
  ({ Composer } = await import('../web/src/components/chat/Composer.js'));
  ({ WorkflowPanel, extractLatestTasks } = await import('../web/src/components/chat/WorkflowPanel.js'));
  ({ WorkspacePanel } = await import('../web/src/components/chat/WorkspacePanel.js'));
  ({ useStore } = await import('../web/src/state/store.js'));
  ({ api } = await import('../web/src/api/rest.js'));
});

after(() => {
  act(() => root?.unmount());
});

let savedApi: Record<string, unknown>;

beforeEach(() => {
  savedApi = {
    listDirs: api.listDirs,
    gitStatus: api.gitStatus,
    projectGit: api.projectGit,
    chatWorkflows: api.chatWorkflows,
    subagents: api.subagents,
    tools: api.tools,
    tree: api.tree,
  };
  w.localStorage.clear();
  delete w.kiroDesktop;
  delete w.__TAURI_INTERNALS__;
  useStore.getState().clearActive();
  useStore.setState({
    chats: [],
    projects: [],
    draftProjectId: null,
    workspacePanelOpen: false,
    workspacePanelTab: 'files',
    composerInsert: null,
    previewPath: null,
    subagents: [],
  });
  host.innerHTML = '';
  root = createRoot(host);
});

afterEach(() => {
  Object.assign(api, savedApi);
  delete w.kiroDesktop;
  delete w.__TAURI_INTERNALS__;
  w.document.documentElement.classList.remove('is-resizing');
  act(() => root?.unmount());
});

describe('panelSizes and ResizeHandle', () => {
  it('clamps sidebar and workspace widths and persists to localStorage', () => {
    assert.equal(panelSizes.clampSidebarWidth(100), panelSizes.MIN_SIDEBAR_WIDTH);
    assert.equal(panelSizes.clampSidebarWidth(900), panelSizes.MAX_SIDEBAR_WIDTH);
    assert.equal(panelSizes.clampSidebarWidth(Number.NaN), panelSizes.DEFAULT_SIDEBAR_WIDTH);
    // Viewport constraint reserves MIN_CHAT_WIDTH + other panel width.
    assert.equal(panelSizes.clampSidebarWidth(400, 900, 300), 280);

    assert.equal(panelSizes.clampWorkspaceWidth(120), panelSizes.MIN_WORKSPACE_WIDTH);
    assert.equal(panelSizes.clampWorkspaceWidth(900), panelSizes.MAX_WORKSPACE_WIDTH);
    assert.equal(panelSizes.clampWorkspaceWidth(600, 1000, 260), 420);

    assert.equal(panelSizes.SIDEBAR_RAIL_WIDTH, 48);
    assert.equal(panelSizes.collapsedSidebarWidth(1400), 48);
    assert.equal(panelSizes.collapsedSidebarWidth(768), 0);
    assert.equal(panelSizes.collapsedSidebarWidth(375), 0);
    assert.equal(
      panelSizes.clampWorkspaceWidth(600, 900, panelSizes.collapsedSidebarWidth(1400)),
      532,
      'the collapsed desktop rail still counts against the workspace clamp',
    );

    panelSizes.saveSidebarWidth(312);
    panelSizes.saveWorkspaceWidth(444);
    assert.equal(panelSizes.loadSidebarWidth(), 312);
    assert.equal(panelSizes.loadWorkspaceWidth(), 444);

    w.localStorage.setItem(panelSizes.SIDEBAR_WIDTH_KEY, 'not-a-number');
    assert.equal(panelSizes.loadSidebarWidth(), panelSizes.DEFAULT_SIDEBAR_WIDTH);
  });

  it('supports pointer drag, keyboard resize, and double-click reset on ResizeHandle', () => {
    const changes: number[] = [];
    const commits: number[] = [];
    let resets = 0;

    act(() => {
      root.render(
        createElement(ResizeHandle, {
          side: 'left',
          value: 260,
          min: 200,
          max: 420,
          defaultValue: 260,
          label: 'Resize sidebar',
          onChange: (n: number) => changes.push(n),
          onCommit: (n: number) => commits.push(n),
          onReset: () => {
            resets += 1;
          },
        }),
      );
    });

    const sep = host.querySelector('[role="separator"]') as HTMLElement;
    assert.ok(sep);
    assert.equal(sep.getAttribute('aria-valuenow'), '260');

    // Pointer drag (+40px right widens left sidebar to 300px)
    act(() => {
      sep.dispatchEvent(new w.MouseEvent('pointerdown', { bubbles: true, button: 0, clientX: 260 }));
    });
    assert.equal(w.document.documentElement.classList.contains('is-resizing'), true);

    act(() => {
      w.dispatchEvent(new w.MouseEvent('pointermove', { bubbles: true, clientX: 300 }));
    });
    assert.equal(changes.at(-1), 300);

    act(() => {
      w.dispatchEvent(new w.MouseEvent('pointerup', { bubbles: true, clientX: 300 }));
    });
    assert.equal(w.document.documentElement.classList.contains('is-resizing'), false);
    assert.equal(commits.at(-1), 300);

    // Keyboard controls
    const press = (key: string) =>
      act(() => {
        sep.dispatchEvent(new w.KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }));
      });
    press('ArrowRight');
    assert.equal(changes.at(-1), 276);
    press('ArrowLeft');
    assert.equal(changes.at(-1), 244);
    press('Home');
    assert.equal(changes.at(-1), 200);
    press('End');
    assert.equal(changes.at(-1), 420);
    press('Enter');
    assert.equal(resets, 1);

    // Double-click reset
    act(() => {
      sep.dispatchEvent(new w.MouseEvent('dblclick', { bubbles: true }));
    });
    assert.equal(resets, 2);
  });

  it('inverts drag and arrow direction for right-side ResizeHandle', () => {
    const changes: number[] = [];
    act(() => {
      root.render(
        createElement(ResizeHandle, {
          side: 'right',
          value: 300,
          min: 240,
          max: 640,
          defaultValue: 300,
          label: 'Resize workspace panel',
          onChange: (n: number) => changes.push(n),
          onReset: () => {},
        }),
      );
    });
    const sep = host.querySelector('[role="separator"]') as HTMLElement;

    // Dragging left (-30px) widens the right-side panel (+30px -> 330)
    act(() => {
      sep.dispatchEvent(new w.MouseEvent('pointerdown', { bubbles: true, button: 0, clientX: 800 }));
      w.dispatchEvent(new w.MouseEvent('pointermove', { bubbles: true, clientX: 770 }));
      w.dispatchEvent(new w.MouseEvent('pointerup', { bubbles: true, clientX: 770 }));
    });
    assert.equal(changes.at(-1), 330);

    act(() => {
      sep.dispatchEvent(new w.KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true }));
    });
    assert.equal(changes.at(-1), 316);
    act(() => {
      sep.dispatchEvent(new w.KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
    });
    assert.equal(changes.at(-1), 284);
  });
});

describe('desktop maximize bridge and WindowMaximizeButton', () => {
  it('returns null on web and hides WindowMaximizeButton', async () => {
    assert.equal(await desktop.isMaximized(), null);
    assert.equal(await desktop.toggleMaximize(), null);

    act(() => {
      root.render(createElement(WindowMaximizeButton));
    });
    assert.equal(host.querySelector('.window-max-toggle'), null);
  });

  it('delegates to __TAURI_INTERNALS__ fallback when kiroDesktop is absent', async () => {
    const calls: string[] = [];
    w.__TAURI_INTERNALS__ = {
      invoke: async (cmd: string) => {
        calls.push(cmd);
        return cmd === 'toggle_maximize';
      },
    };
    assert.equal(await desktop.isMaximized(), false);
    assert.equal(await desktop.toggleMaximize(), true);
    assert.deepEqual(calls, ['is_maximized', 'toggle_maximize']);
  });

  it('renders WindowMaximizeButton on desktop, syncs initial state, and toggles maximize', async () => {
    let maximized = false;
    w.kiroDesktop = {
      isDesktop: true,
      platform: 'darwin',
      pickDirectory: async () => null,
      openExternal: async () => true,
      getServerInfo: async () => ({ url: 'http://127.0.0.1:4173' }),
      isMaximized: async () => maximized,
      toggleMaximize: async () => {
        maximized = !maximized;
        return maximized;
      },
    };

    act(() => {
      root.render(createElement(WindowMaximizeButton));
    });

    const btn = host.querySelector('.window-max-toggle') as HTMLButtonElement;
    assert.ok(btn, 'maximize button renders on desktop');
    assert.equal(btn.getAttribute('aria-pressed'), 'false');
    assert.equal(btn.getAttribute('aria-label'), 'Maximize window');

    click(btn);
    await waitUntil('maximized state', () => btn.getAttribute('aria-pressed') === 'true');
    assert.equal(btn.getAttribute('aria-label'), 'Restore window size');

    click(btn);
    await waitUntil('restored state', () => btn.getAttribute('aria-pressed') === 'false');
    assert.equal(btn.getAttribute('aria-label'), 'Maximize window');
  });
});

describe('DirectoryPicker fuzzy matching, highlight, clear, and git branches', () => {
  it('matchDirEntry ranks exact/prefix/substring above fuzzy subsequence and returns indices', () => {
    const exact = matchDirEntry('kiro-desk', 'kiro-desk');
    const prefix = matchDirEntry('kiro', 'kiro-desk');
    const substr = matchDirEntry('desk', 'kiro-desk');
    const fuzzy = matchDirEntry('kd', 'kiro-desk');
    const miss = matchDirEntry('xyz', 'kiro-desk');

    assert.ok(exact && prefix && substr && fuzzy);
    assert.equal(miss, null);
    assert.ok(exact.score > prefix.score);
    assert.ok(prefix.score > substr.score);
    assert.ok(substr.score > fuzzy.score);
    assert.deepEqual(substr.indices, [5, 6, 7, 8]);
    assert.deepEqual(fuzzy.indices, [0, 5]);
  });

  it('filters by substring and subsequence with <mark> highlights, clear button, and branch pills', async () => {
    const entries = [
      '/workspace/kiro-desk',
      '/workspace/code-search',
      '/workspace/pql-parser',
    ];
    const entryBranches: Record<string, string> = {
      '/workspace/kiro-desk': 'feat/workflow',
      '/workspace/code-search': 'main',
    };

    api.listDirs = async (q: string): Promise<DirListing> => {
      const endsWithSep = q.endsWith('/');
      const dir = endsWithSep ? q.replace(/\/+$/, '') : q.slice(0, q.lastIndexOf('/'));
      const filter = endsWithSep ? '' : q.slice(q.lastIndexOf('/') + 1);
      const matched = entries.filter((e) => {
        const name = e.slice(dir.length + 1);
        return matchDirEntry(filter, name) !== null;
      });
      return {
        dir,
        entries: matched,
        entryBranches,
        target: endsWithSep ? dir : q,
        targetKind: 'directory',
      };
    };

    act(() => {
      root.render(
        createElement(DirectoryPicker, {
          initialPath: '/workspace',
          onChange: () => {},
          onSubmit: () => {},
        }),
      );
    });

    await waitUntil(
      'initial directory entries and git branches',
      () => host.querySelectorAll('[role="option"]').length === 3,
    );

    const branches = [...host.querySelectorAll('.dirpick-branch')].map((el) => el.textContent);
    assert.deepEqual(branches, ['feat/workflow', 'main']);

    const input = host.querySelector('.dirpick-input') as HTMLInputElement;
    assert.equal(host.querySelector('.dirpick-clear'), null, 'clear hidden while empty');

    // Substring ("like") match updates immediately from local cache
    setInput(input, 'desk');
    const substrOpts = [...host.querySelectorAll('[role="option"]')];
    assert.equal(substrOpts.length, 1);
    const marks = [...substrOpts[0]!.querySelectorAll('mark.dirpick-match')].map((m) => m.textContent);
    assert.deepEqual(marks, ['desk']);
    assert.equal(substrOpts[0]!.querySelector('.dirpick-tail')!.textContent, 'kiro-desk');
    assert.equal(substrOpts[0]!.querySelector('.dirpick-branch')!.textContent, 'feat/workflow');

    // Fuzzy subsequence match ("kd" -> "kiro-desk")
    setInput(input, 'kd');
    const fuzzyOpts = [...host.querySelectorAll('[role="option"]')];
    assert.equal(fuzzyOpts.length, 1);
    const fuzzyMarks = [...fuzzyOpts[0]!.querySelectorAll('mark.dirpick-match')].map((m) => m.textContent);
    assert.deepEqual(fuzzyMarks, ['k', 'd']);

    // Clear button resets query and restores full list
    const clearBtn = host.querySelector('button.dirpick-clear') as HTMLButtonElement;
    assert.ok(clearBtn);
    click(clearBtn);
    assert.equal(input.value, '');
    await waitUntil('restored list', () => host.querySelectorAll('[role="option"]').length === 3);
  });
});

describe('Composer Git branch indicator', () => {
  it('shows active chat branch, refreshes on turn completion, and opens Changes tab on click', async () => {
    let statusCalls = 0;
    let currentBranch = 'main';
    api.gitStatus = async (): Promise<GitStatusResponse> => {
      statusCalls += 1;
      return { isRepo: true, branch: currentBranch, files: [] };
    };

    useStore.setState({
      chats: [makeChat('c1', { gitBranch: 'main' })],
      activeId: 'c1',
      chatId: 'c1',
    });

    act(() => {
      root.render(createElement(Composer, { chatId: 'c1', connStatus: 'connected' }));
    });

    const branchBtn = host.querySelector('button.composer-branch') as HTMLButtonElement;
    assert.ok(branchBtn, 'renders clickable branch button for active chat');
    assert.equal(branchBtn.querySelector('.composer-branch-name')?.textContent, 'main');
    await waitUntil('initial gitStatus fetch', () => statusCalls === 1);

    // Simulate turn running -> idle after branch switch
    currentBranch = 'feat/new-branch';
    act(() => {
      useStore.setState((s: Any) => ({
        observability: { ...s.observability, turnStatus: 'running' },
      }));
    });
    act(() => {
      useStore.setState((s: Any) => ({
        observability: { ...s.observability, turnStatus: 'idle' },
      }));
    });

    await waitUntil(
      'branch refreshed after turn completion',
      () => host.querySelector('.composer-branch-name')?.textContent === 'feat/new-branch',
    );
    assert.equal(statusCalls, 2);

    // Clicking opens WorkspacePanel on the Changes tab
    click(host.querySelector('button.composer-branch')!);
    assert.equal(useStore.getState().workspacePanelOpen, true);
    assert.equal(useStore.getState().workspacePanelTab, 'changes');
  });

  it('shows static branch badge in draft mode for a git project and hides for Scratch or non-git', async () => {
    api.projectGit = async (projectId: string): Promise<ProjectGitResponse> =>
      projectId === 'proj-git' ? { isRepo: true, branch: 'develop' } : { isRepo: false };

    useStore.setState({ draftProjectId: 'proj-git' });
    act(() => {
      root.render(createElement(Composer, { chatId: 'draft-1', connStatus: 'connecting', draft: true }));
    });

    await waitUntil(
      'draft project branch',
      () => host.querySelector('.composer-branch.is-static')?.textContent === 'develop',
    );
    assert.equal(host.querySelector('button.composer-branch'), null);

    // Non-git project hides badge
    act(() => {
      useStore.setState({ draftProjectId: 'proj-plain' });
    });
    await waitUntil('badge hidden for non-git project', () => host.querySelector('.composer-branch') === null);

    // Scratch draft hides badge
    act(() => {
      useStore.setState({ draftProjectId: null });
    });
    assert.equal(host.querySelector('.composer-branch'), null);
  });
});

describe('WorkflowPanel, WorkspacePanel Workflow tab, and Composer / workflows', () => {
  it('extractLatestTasks returns tasks from the latest todo_list tool call', () => {
    const items: TranscriptItem[] = [
      {
        type: 'tool_call',
        tool: {
          id: 't1',
          name: 'todo_list',
          title: 'todo_list',
          status: 'completed',
          content: [
            {
              kind: 'json',
              data: {
                tasks: [
                  { task_description: 'Old task', completed: false },
                ],
              },
            },
          ],
        },
      },
      {
        type: 'tool_call',
        tool: {
          id: 't2',
          name: 'read',
          title: 'read',
          status: 'completed',
          content: [],
        },
      },
      {
        type: 'tool_call',
        tool: {
          id: 't3',
          name: 'todo_list',
          title: 'todo_list',
          status: 'completed',
          content: [
            {
              kind: 'json',
              data: {
                tasks: [
                  { task_description: 'Build backend', completed: true },
                  { task_description: 'Verify UI', completed: false },
                ],
              },
            },
          ],
        },
      },
    ];

    assert.deepEqual(extractLatestTasks(items), [
      { desc: 'Build backend', done: true },
      { desc: 'Verify UI', done: false },
    ]);
  });

  it('renders tasks, subagents, fuzzy-filtered workflows, preview click, and Use insertion', async () => {
    const workflows: WorkflowEntry[] = [
      {
        name: 'deploy-check',
        description: 'Run pre-release checks',
        path: '/repo/.agents/workflows/deploy-check.md',
        relativePath: '.agents/workflows/deploy-check.md',
        source: 'project-workflow',
        kind: 'workflow',
      },
      {
        name: 'team-lead',
        description: 'Orchestrate multi-agent team',
        path: '/home/.kiro/skills/team-lead/SKILL.md',
        source: 'global-skill',
        kind: 'skill',
      },
    ];
    const subagents: SubagentSummary[] = [
      {
        sessionId: 'sub-1',
        stageName: 'builder',
        status: 'completed',
        activity: 'Done',
        createdAt: '2026-01-01T00:00:00Z',
        updatedAt: '2026-01-01T00:00:12Z',
      },
    ];

    api.chatWorkflows = async () => ({ workflows });
    api.subagents = async () => ({ subagents });
    api.tree = async () => ({ cwd: '/repo', relativeTo: '', entries: [] });

    useStore.setState({
      chats: [makeChat('c1')],
      activeId: 'c1',
      chatId: 'c1',
      workspacePanelOpen: true,
      workspacePanelTab: 'files',
      items: [
        {
          type: 'tool_call',
          tool: {
            id: 'todo-1',
            name: 'todo_list',
            title: 'todo_list',
            status: 'completed',
            content: [
              {
                kind: 'json',
                data: {
                  tasks: [
                    { task_description: 'Step one', completed: true },
                    { task_description: 'Step two', completed: false },
                  ],
                },
              },
            ],
          },
        },
      ],
    });

    act(() => {
      root.render(createElement(WorkspacePanel, { chatId: 'c1' }));
    });

    // Click Workflow tab
    const wfTab = host.querySelector('#wsp-tab-workflow') as HTMLButtonElement;
    assert.ok(wfTab);
    click(wfTab);
    assert.equal(useStore.getState().workspacePanelTab, 'workflow');

    await waitUntil(
      'workflows and subagents loaded',
      () => host.querySelectorAll('.wf-item').length === 2 && host.querySelectorAll('.wf-agent').length === 1,
    );

    // Tasks checklist + progress
    assert.ok(host.textContent!.includes('1/2'));
    assert.ok(host.textContent!.includes('Step one'));
    assert.ok(host.textContent!.includes('Step two'));
    const progress = host.querySelector('[role="progressbar"]') as HTMLElement;
    assert.equal(progress.getAttribute('aria-valuenow'), '1');
    assert.equal(progress.getAttribute('aria-valuemax'), '2');

    // Subagent row
    assert.ok(host.querySelector('.wf-agent .agent-dot-completed'));
    assert.ok(host.textContent!.includes('builder'));

    // Clicking workspace-local workflow previews its relativePath
    const deployMain = host.querySelector('button.wf-item-main') as HTMLButtonElement;
    assert.ok(deployMain);
    click(deployMain);
    assert.equal(useStore.getState().previewPath, '.agents/workflows/deploy-check.md');

    // Global skill without relativePath is not a clickable preview button
    assert.equal(host.querySelectorAll('button.wf-item-main').length, 1);

    // Fuzzy filter narrows list
    const filter = host.querySelector('input.wf-filter') as HTMLInputElement;
    setInput(filter, 'dep');
    assert.equal(host.querySelectorAll('.wf-item').length, 1);
    assert.ok(host.textContent!.includes('/deploy-check'));

    // Clicking Use inserts command into composer store slot
    const useBtn = host.querySelector('button.wf-use-btn') as HTMLButtonElement;
    click(useBtn);
    assert.equal(useStore.getState().composerInsert?.text, '/deploy-check ');
  });

  it('shows empty and error states in WorkflowPanel and reloads on refresh', async () => {
    let calls = 0;
    api.chatWorkflows = async () => {
      calls += 1;
      if (calls === 1) throw new Error('Network unavailable');
      return { workflows: [] };
    };
    api.subagents = async () => ({ subagents: [] });

    act(() => {
      root.render(createElement(WorkflowPanel, { chatId: 'c-empty' }));
    });

    await waitUntil('error displayed', () => host.textContent!.includes('Network unavailable'));
    assert.ok(host.textContent!.includes('No active task list'));

    const refreshBtn = host.querySelector('button[aria-label="Refresh workflows"]') as HTMLButtonElement;
    click(refreshBtn);
    await waitUntil('empty state after refresh', () => host.textContent!.includes('No workflows or skills found'));
    assert.equal(calls, 2);
  });

  it('surfaces project workflows with a workflow badge in the Composer / popover', async () => {
    api.gitStatus = async (): Promise<GitStatusResponse> => ({ isRepo: false, files: [] });
    api.chatWorkflows = async () => ({
      workflows: [
        {
          name: 'release-prep',
          description: 'Prepare release notes',
          path: '/repo/.agents/workflows/release-prep.md',
          relativePath: '.agents/workflows/release-prep.md',
          source: 'project-workflow',
          kind: 'workflow',
        },
        {
          name: 'lint-fix',
          description: 'Fix lint issues',
          path: '/home/.kiro/skills/lint-fix/SKILL.md',
          source: 'global-skill',
          kind: 'skill',
        },
      ],
    });

    useStore.setState({
      chats: [makeChat('c-wf')],
      activeId: 'c-wf',
      chatId: 'c-wf',
    });

    act(() => {
      root.render(createElement(Composer, { chatId: 'c-wf', connStatus: 'connected' }));
    });

    const textarea = host.querySelector('textarea.composer-input') as HTMLTextAreaElement;
    await setTextarea(textarea, '/');

    await waitUntil(
      'workflow entry in slash popover',
      () => host.textContent!.includes('/release-prep'),
    );

    const options = [...host.querySelectorAll('.composer-popover-item')];
    const wfOpt = options.find((el) => el.querySelector('.composer-popover-label')?.textContent === '/release-prep')!;
    const skillOpt = options.find((el) => el.querySelector('.composer-popover-label')?.textContent === '/lint-fix')!;
    assert.equal(wfOpt.querySelector('.composer-popover-badge')?.textContent, 'workflow');
    assert.equal(skillOpt.querySelector('.composer-popover-badge')?.textContent, 'skill');

    await act(async () => {
      wfOpt.dispatchEvent(new w.MouseEvent('mousedown', { bubbles: true, cancelable: true }));
    });
    assert.equal(textarea.value, '/release-prep ');
  });
});
