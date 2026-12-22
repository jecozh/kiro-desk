// Tabbed WorkspacePanel (Files | Changes | Artifacts), GitChangesPanel, ArtifactsPanel,
// and FilePreview "Ask Kiro" selection -> Composer insertion, rendered in jsdom.

import { describe, it, before, beforeEach, afterEach, after } from 'node:test';
import assert from 'node:assert/strict';
import type { ChatSummary, GitStatusResponse, TranscriptItem } from '@kiro-desk/shared';
import { installDomGlobals } from './helpers.js';

type Any = any;

let createElement: Any;
let act: Any;
let createRoot: Any;
let WorkspacePanel: Any;
let GitChangesPanel: Any;
let ArtifactsPanel: Any;
let extractArtifacts: Any;
let FilePreview: Any;
let askKiroText: Any;
let Composer: Any;
let ChatPane: Any;
let useStore: Any;
let api: Any;
let sessionController: Any;
let root: Any;
let host: HTMLElement;
let w: Any;

const click = (el: Element) =>
  act(() => {
    el.dispatchEvent(new w.MouseEvent('click', { bubbles: true }));
  });

const setTextarea = (el: HTMLTextAreaElement, value: string) => {
  const setter = Object.getOwnPropertyDescriptor(w.HTMLTextAreaElement.prototype, 'value')!.set!;
  act(() => {
    setter.call(el, value);
    el.dispatchEvent(new w.Event('input', { bubbles: true }));
  });
};

const waitFor = async (what: string, ok: () => boolean, timeoutMs = 3000) => {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (ok()) return;
    await act(async () => {
      await new Promise((r) => setTimeout(r, 10));
    });
  }
  assert.fail(`timed out waiting for ${what}`);
};

const chatSummary = (id: string, cwd = '/repo'): ChatSummary => ({
  chatId: id,
  title: 'Workspace test',
  cwd,
  createdAt: '2026-01-01T00:00:00Z',
  updatedAt: '2026-01-01T00:00:00Z',
  liveness: 'live',
  running: false,
  pinned: false,
});

before(async () => {
  ({ window: w, host, react: { createElement, act } } = await installDomGlobals([
    'localStorage', 'history', 'location', 'File', 'FileReader', 'HTMLTextAreaElement',
  ]));
  ({ createRoot } = await import('react-dom/client'));
  ({ WorkspacePanel } = await import('../web/src/components/chat/WorkspacePanel.js'));
  ({ GitChangesPanel } = await import('../web/src/components/chat/GitChangesPanel.js'));
  ({ ArtifactsPanel, extractArtifacts } = await import('../web/src/components/chat/ArtifactsPanel.js'));
  ({ FilePreview, askKiroText } = await import('../web/src/components/chat/FilePreview.js'));
  ({ Composer } = await import('../web/src/components/chat/Composer.js'));
  ({ ChatPane } = await import('../web/src/components/layout/ChatPane.js'));
  ({ useStore } = await import('../web/src/state/store.js'));
  ({ api } = await import('../web/src/api/rest.js'));
  ({ sessionController } = await import('../web/src/state/sessionController.js'));
  sessionController.attach({ navigate: () => {}, onLock: () => {} });
});

after(() => {
  act(() => root?.unmount());
});

let savedApi: Record<string, unknown>;
let savedFetch: typeof globalThis.fetch;

beforeEach(() => {
  savedApi = {
    tree: api.tree,
    gitStatus: api.gitStatus,
    gitDiff: api.gitDiff,
    gitStage: api.gitStage,
    gitUnstage: api.gitUnstage,
    gitDiscard: api.gitDiscard,
    gitCommit: api.gitCommit,
  };
  savedFetch = globalThis.fetch;
  useStore.getState().clearActive();
  useStore.setState({
    chats: [chatSummary('c1', '/repo')],
    activeId: 'c1',
    chatId: 'c1',
    workspacePanelOpen: false,
    composerInsert: null,
    previewPath: null,
  });
  root = createRoot(host);
});

afterEach(() => {
  Object.assign(api, savedApi);
  globalThis.fetch = savedFetch;
  act(() => root.unmount());
});

describe('WorkspacePanel', () => {
  it('defaults to Files and switches cleanly between Files, Changes, and Artifacts', async () => {
    api.tree = async () => ({
      cwd: '/repo',
      relativeTo: '',
      entries: [{ name: 'index.ts', path: 'index.ts', type: 'file', size: 120 }],
    });
    api.gitStatus = async (): Promise<GitStatusResponse> => ({
      isRepo: true,
      branch: 'main',
      files: [{ path: 'src/app.ts', index: ' ', worktree: 'M', staged: false, untracked: false }],
    });
    useStore.setState({
      workspacePanelOpen: true,
      items: [
        {
          type: 'tool_call',
          tool: {
            id: 't1',
            name: 'write',
            title: 'write',
            status: 'completed',
            input: { command: 'create', path: '/repo/src/new.ts' },
            content: [],
          },
        },
      ],
    });

    act(() => {
      root.render(createElement(WorkspacePanel, { chatId: 'c1' }));
    });

    const tabs = [...host.querySelectorAll('[role="tab"]')] as HTMLButtonElement[];
    assert.deepEqual(tabs.map((t) => t.textContent), ['Files', 'Changes', 'Artifacts', 'Workflow', 'Config']);
    assert.equal(tabs[0]!.getAttribute('aria-selected'), 'true');
    await waitFor('file tree entry', () => host.textContent!.includes('index.ts'));

    // Switch to Changes
    click(tabs[1]!);
    assert.equal(tabs[1]!.getAttribute('aria-selected'), 'true');
    await waitFor('git branch and file', () => host.textContent!.includes('Branch main') && host.textContent!.includes('src/app.ts'));

    // Switch to Artifacts
    click(tabs[2]!);
    assert.equal(tabs[2]!.getAttribute('aria-selected'), 'true');
    assert.ok(host.textContent!.includes('src/new.ts'));

    // Close button closes the store-controlled workspace panel
    const closeBtn = host.querySelector('button[aria-label="Close workspace panel"]')!;
    click(closeBtn);
    assert.equal(useStore.getState().workspacePanelOpen, false);
  });

  it('wires into ChatPane and resets workspacePanelOpen when switching chats', async () => {
    api.tree = async () => ({ cwd: '/repo', relativeTo: '', entries: [] });
    useStore.setState({
      chats: [chatSummary('c1', '/repo'), chatSummary('c2', '/repo2')],
      activeId: 'c1',
      chatId: 'c1',
      workspacePanelOpen: false,
    });

    act(() => {
      root.render(createElement(ChatPane, { isDraft: false, navOpen: true, onToggleNav: () => {} }));
    });

    const toggle = host.querySelector('button[aria-label="Toggle file tree"]')!;
    click(toggle);
    assert.equal(useStore.getState().workspacePanelOpen, true);
    assert.ok(host.querySelector('.wsp-tabs'), 'WorkspacePanel renders inside .ftree-aside');

    act(() => {
      useStore.setState({ activeId: 'c2', chatId: 'c2' });
    });
    assert.equal(useStore.getState().workspacePanelOpen, false);
  });
});

describe('GitChangesPanel', () => {
  it('shows status, expands inline diff, stages, unstages, discards via confirm, and commits', async () => {
    let status: GitStatusResponse = {
      isRepo: true,
      branch: 'feat/canvas',
      files: [
        { path: 'staged.ts', index: 'A', worktree: ' ', staged: true, untracked: false },
        { path: 'edited.ts', index: ' ', worktree: 'M', staged: false, untracked: false },
        { path: 'notes.txt', index: ' ', worktree: '?', staged: false, untracked: true },
      ],
    };
    const calls: string[] = [];

    api.gitStatus = async () => status;
    api.gitDiff = async (_id: string, filePath: string, staged: boolean) => {
      calls.push(`diff:${filePath}:${staged ? 'staged' : 'worktree'}`);
      return {
        path: filePath,
        staged,
        diff: `@@ -1,2 +1,2 @@\n-old line\n+new line\n context\n`,
      };
    };
    api.gitStage = async (_id: string, paths: string[]) => {
      calls.push(`stage:${paths.join(',')}`);
      status = {
        ...status,
        files: status.files.map((f) =>
          paths.includes(f.path) ? { ...f, index: 'M', worktree: ' ', staged: true, untracked: false } : f,
        ),
      };
      return { ok: true };
    };
    api.gitUnstage = async (_id: string, paths: string[]) => {
      calls.push(`unstage:${paths.join(',')}`);
      status = {
        ...status,
        files: status.files.map((f) =>
          paths.includes(f.path) ? { ...f, index: ' ', worktree: 'M', staged: false } : f,
        ),
      };
      return { ok: true };
    };
    api.gitDiscard = async (_id: string, paths: string[]) => {
      calls.push(`discard:${paths.join(',')}`);
      status = { ...status, files: status.files.filter((f) => !paths.includes(f.path)) };
      return { ok: true };
    };
    api.gitCommit = async (_id: string, message: string) => {
      calls.push(`commit:${message}`);
      status = { ...status, files: status.files.filter((f) => !f.staged) };
      return { ok: true };
    };

    act(() => {
      root.render(createElement(GitChangesPanel, { chatId: 'c1' }));
    });

    await waitFor('git status', () => host.textContent!.includes('Branch feat/canvas'));
    assert.ok(host.textContent!.includes('Staged (1)'));
    assert.ok(host.textContent!.includes('Changes (2)'));

    const badges = [...host.querySelectorAll('.git-badge')].map((b) => b.textContent);
    assert.deepEqual(badges, ['A', 'M', '?']);

    // Expand inline diff for edited.ts
    const editedBtn = [...host.querySelectorAll('.git-file-main')].find((b) => b.textContent!.includes('edited.ts'))!;
    click(editedBtn);
    await waitFor('diff rendered', () => host.querySelector('.git-diff') !== null);
    assert.ok(host.querySelector('.git-diff-hunk')!.textContent!.includes('@@ -1,2 +1,2 @@'));
    assert.ok(host.querySelector('.diff-add')!.textContent!.includes('+new line'));
    assert.ok(host.querySelector('.diff-del')!.textContent!.includes('-old line'));
    assert.ok(calls.includes('diff:edited.ts:worktree'));

    // Stage edited.ts
    const editedRow = editedBtn.closest('.git-file-row')!;
    const stageBtn = [...editedRow.querySelectorAll('button')].find((b) => b.textContent === 'Stage')!;
    click(stageBtn);
    await waitFor('staged count updated', () => host.textContent!.includes('Staged (2)'));
    assert.ok(calls.includes('stage:edited.ts'));

    // Unstage staged.ts
    const stagedRow = [...host.querySelectorAll('.git-file-main')]
      .find((b) => b.textContent!.includes('staged.ts'))!
      .closest('.git-file-row')!;
    const unstageBtn = [...stagedRow.querySelectorAll('button')].find((b) => b.textContent === 'Unstage')!;
    click(unstageBtn);
    await waitFor('unstaged', () => calls.includes('unstage:staged.ts') && host.textContent!.includes('Staged (1)'));

    // Discard notes.txt opens ConfirmDialog first
    const notesRow = [...host.querySelectorAll('.git-file-main')]
      .find((b) => b.textContent!.includes('notes.txt'))!
      .closest('.git-file-row')!;
    const discardBtn = [...notesRow.querySelectorAll('button')].find((b) => b.textContent === 'Discard') as HTMLButtonElement;
    await waitFor('discard enabled', () => !discardBtn.disabled);
    click(discardBtn);
    await waitFor('confirm dialog', () => w.document.body.querySelector('.confirm-modal') !== null);
    const confirmBtn = [...w.document.body.querySelectorAll('.confirm-modal button')].find(
      (b) => b.textContent === 'Discard',
    )!;
    click(confirmBtn);
    await waitFor('discarded', () => calls.includes('discard:notes.txt') && !host.textContent!.includes('notes.txt'));

    // Commit staged changes
    const commitInput = host.querySelector('textarea[aria-label="Commit message"]') as HTMLTextAreaElement;
    const commitBtn = host.querySelector('.git-commit-btn') as HTMLButtonElement;
    assert.equal(commitBtn.disabled, true, 'commit disabled while message is empty');
    setTextarea(commitInput, 'feat: wire git panel');
    await waitFor('commit enabled', () => !commitBtn.disabled);
    click(commitBtn);
    await waitFor('committed and cleared', () => calls.includes('commit:feat: wire git panel') && commitInput.value === '');
  });

  it('shows a clear message when the workspace is not a git repo', async () => {
    api.gitStatus = async (): Promise<GitStatusResponse> => ({ isRepo: false, files: [] });
    act(() => {
      root.render(createElement(GitChangesPanel, { chatId: 'c1' }));
    });
    await waitFor('not a repo notice', () => host.textContent!.includes('Not a git repository'));
    assert.equal(host.querySelector('.git-commit'), null);
  });
});

describe('ArtifactsPanel', () => {
  it('extracts widgets, mermaid diagrams, and written/edited files, and previews clicked files', () => {
    const items: TranscriptItem[] = [
      {
        type: 'message',
        message: {
          id: 'm1',
          role: 'assistant',
          text: 'Here is the flow:\n```mermaid\ngraph TD\n  A --> B\n```\nDone.',
        },
      },
      {
        type: 'tool_call',
        tool: {
          id: 'w1',
          name: 'ui/show_widget',
          title: 'show_widget',
          status: 'completed',
          input: { title: 'latency_chart', widget_code: '<div>chart</div>' },
          content: [],
        },
      },
      {
        type: 'tool_call',
        tool: {
          id: 'f1',
          name: 'write',
          title: 'write',
          status: 'completed',
          input: { command: 'create', path: '/repo/src/alpha.ts' },
          content: [],
        },
      },
      {
        type: 'tool_call',
        tool: {
          id: 'f2',
          name: 'strReplace',
          title: 'strReplace',
          status: 'completed',
          input: { command: 'strReplace', path: '/repo/src/alpha.ts' },
          content: [],
        },
      },
      {
        type: 'tool_call',
        tool: {
          id: 'f3',
          name: 'write',
          title: 'write',
          status: 'completed',
          input: { command: 'create', path: '/repo/src/beta.ts' },
          content: [],
        },
      },
      {
        type: 'tool_call',
        tool: {
          id: 'f4',
          name: 'write',
          title: 'write',
          status: 'failed',
          input: { command: 'create', path: '/repo/src/failed.ts' },
          content: [],
        },
      },
    ];

    const extracted = extractArtifacts(items, '/repo');
    assert.deepEqual(
      extracted.map((a: Any) => (a.kind === 'file' ? `${a.path}:${a.verb}` : `${a.kind}:${a.title ?? 'diagram'}`)),
      ['mermaid:diagram', 'widget:latency chart', 'src/alpha.ts:Edited', 'src/beta.ts:Written'],
    );

    useStore.setState({ items });
    act(() => {
      root.render(createElement(ArtifactsPanel));
    });

    assert.ok(host.textContent!.includes('Diagram'));
    assert.ok(host.textContent!.includes('latency chart'));
    assert.ok(host.textContent!.includes('<div>chart</div>'));
    assert.equal(host.textContent!.includes('failed.ts'), false);

    const betaBtn = [...host.querySelectorAll('.art-file')].find((b) => b.textContent!.includes('src/beta.ts'))!;
    click(betaBtn);
    assert.equal(useStore.getState().previewPath, 'src/beta.ts');
  });
});

describe('FilePreview Ask Kiro selection -> Composer', () => {
  it('askKiroText computes line ranges and safe fences', () => {
    const content = 'line1\nline2\nconst x = `hi`;\nline4\n';
    assert.equal(
      askKiroText('src/a.ts', content, 'line2\nconst x = `hi`;', 'ts'),
      '@src/a.ts#L2-L3\n```ts\nline2\nconst x = `hi`;\n```\n',
    );
    assert.equal(
      askKiroText('doc.md', 'a\n```\nb\n', '```', ''),
      '@doc.md#L2\n````\n```\n````\n',
    );
  });

  it('selecting text inside FilePreview enables Ask Kiro and inserts the snippet into Composer', async () => {
    const fileContent = 'first line\nconst answer = 42;\nthird line\n';
    globalThis.fetch = (async () =>
      ({
        ok: true,
        status: 200,
        text: async () => fileContent,
      }) as Response) as typeof globalThis.fetch;

    useStore.setState({ activeId: 'c1', chatId: 'c1', previewPath: 'notes.txt' });

    act(() => {
      root.render(
        createElement(
          'div',
          null,
          createElement(FilePreview),
          createElement(Composer, { chatId: 'c1', connStatus: 'connected' }),
        ),
      );
    });

    await waitFor('preview content', () => w.document.body.querySelector('.fpreview-code') !== null);

    const askBtn = w.document.body.querySelector('button.fpreview-ask') as HTMLButtonElement;
    assert.ok(askBtn, 'Ask Kiro button is mounted in the header');
    assert.equal(askBtn.disabled, true, 'disabled with no selection');

    // Simulate selecting "const answer = 42;" inside .fpreview-code
    const pre = w.document.body.querySelector('.fpreview-code')!;
    const textNode = pre.firstChild!;
    const range = w.document.createRange();
    range.setStart(textNode, 'first line\n'.length);
    range.setEnd(textNode, 'first line\nconst answer = 42;'.length);
    const sel = w.document.getSelection()!;
    sel.removeAllRanges();
    sel.addRange(range);

    act(() => {
      w.document.dispatchEvent(new w.Event('selectionchange'));
    });

    assert.equal(askBtn.disabled, false, 'enabled once text inside .fpreview-body is selected');

    click(askBtn);

    const textarea = host.querySelector('textarea.composer-input') as HTMLTextAreaElement;
    await waitFor('preview closed and snippet inserted', () =>
      useStore.getState().previewPath === null && textarea.value.includes('@notes.txt#L2'),
    );
    assert.equal(useStore.getState().composerInsert, null, 'composerInsert cleared after insertion');
    assert.equal(textarea.value, '@notes.txt#L2\n```\nconst answer = 42;\n```\n');
  });
});
