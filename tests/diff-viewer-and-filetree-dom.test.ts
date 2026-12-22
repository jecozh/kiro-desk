// Shiki DiffViewer, line-numbered read/preview code, git change stats, and the
// upgraded FileTree (git badges, hidden toggle, expand/collapse, CRUD, menus, drag)
// rendered in jsdom. The highlight Worker is stood in for by a deterministic fake,
// and tree/git/filesystem API calls are mocked at the api object.

import { describe, it, before, beforeEach, afterEach, after } from 'node:test';
import assert from 'node:assert/strict';
import type { ChatSummary, FileEntry, GitStatusResponse } from '@kiro-desk/shared';
import { installDomGlobals } from './helpers.js';

type Any = any;

let host: HTMLElement;
let w: Any;
let createElement: Any;
let act: Any;
let createRoot: Any;
let root: Any;
let useStore: Any;
let usePreferences: Any;
let api: Any;
let ApiError: Any;
let highlightLinesToHtml: Any;
let DiffViewer: Any;
let ToolCallCard: Any;
let FilePreview: Any;
let GitChangesPanel: Any;
let FileTree: Any;
let lineDiff: Any;
let numberDiffLines: Any;

const escapeHtml = (s: string) =>
  s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

class FakeWorker {
  static last: FakeWorker | null = null;
  requests: Any[] = [];
  private listeners = new Set<(e: { data: Any }) => void>();

  constructor() {
    FakeWorker.last = this;
  }

  addEventListener(type: string, fn: (e: { data: Any }) => void) {
    if (type === 'message') this.listeners.add(fn);
  }

  postMessage(req: Any) {
    this.requests.push(req);
    const lines = req.code
      .split('\n')
      .map(
        (line: string) =>
          `<span class="fake-tok" data-theme="${req.theme}">${escapeHtml(line)}</span>`,
      );
    const data = req.lines
      ? { id: req.id, html: null, lines }
      : {
          id: req.id,
          html: `<pre class="shiki ${req.theme}"><code>${escapeHtml(req.code)}</code></pre>`,
        };
    queueMicrotask(() => {
      for (const fn of this.listeners) fn({ data });
    });
  }
}

const waitFor = async (what: string, ok: () => boolean, timeoutMs = 3000) => {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (ok()) return;
    await act(async () => {
      await new Promise((r) => setTimeout(r, 5));
    });
  }
  assert.fail(`timed out waiting for ${what}`);
};

const click = (el: Element | null) => {
  assert.ok(el, 'element to click exists');
  act(() => {
    el!.dispatchEvent(new w.MouseEvent('click', { bubbles: true, cancelable: true }));
  });
};

const rightClick = (el: Element) => {
  act(() => {
    el.dispatchEvent(new w.MouseEvent('contextmenu', { bubbles: true, cancelable: true }));
  });
};

const setInput = (el: HTMLInputElement, value: string) => {
  const setter = Object.getOwnPropertyDescriptor(w.HTMLInputElement.prototype, 'value')!.set!;
  act(() => {
    setter.call(el, value);
    el.dispatchEvent(new w.Event('input', { bubbles: true }));
  });
};

const pressKey = (el: Element, key: string) => {
  act(() => {
    el.dispatchEvent(new w.KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }));
  });
};

const render = (element: Any) => {
  act(() => {
    root?.unmount();
    root = createRoot(host);
    root.render(element);
  });
};

const chatSummary = (id: string, cwd: string): ChatSummary => ({
  chatId: id,
  title: 'Test chat',
  cwd,
  createdAt: '2026-01-01T00:00:00Z',
  updatedAt: '2026-01-01T00:00:00Z',
  liveness: 'live',
  running: false,
  pinned: false,
});

function resetStore(patch: Any = {}) {
  useStore.getState().clearActive();
  const obs = useStore.getState().observability;
  useStore.setState({
    chats: [chatSummary('c1', '/repo')],
    activeId: 'c1',
    chatId: 'c1',
    workspacePanelOpen: false,
    workspacePanelTab: 'files',
    previewPath: null,
    previewLine: null,
    revealTarget: null,
    fsVersion: {},
    composerInsert: null,
    observability: { ...obs, turnStatus: 'idle', compacting: false },
    ...patch,
  });
}

let savedApi: Record<string, Any> = {};
let savedFetch: typeof globalThis.fetch;

before(async () => {
  const installed = await installDomGlobals(['localStorage']);
  host = installed.host;
  w = installed.window;
  ({ createElement, act } = installed.react);
  (globalThis as Any).Worker = FakeWorker;
  ({ createRoot } = await import('react-dom/client'));
  ({ useStore } = await import('../web/src/state/store.js'));
  ({ usePreferences } = await import('../web/src/state/preferences.js'));
  ({ api, ApiError } = await import('../web/src/api/rest.js'));
  ({ highlightLinesToHtml } = await import('../web/src/util/highlighter.js'));
  ({ DiffViewer } = await import('../web/src/components/chat/DiffViewer.js'));
  ({ ToolCallCard } = await import('../web/src/components/chat/ToolCallCard.js'));
  ({ FilePreview } = await import('../web/src/components/chat/FilePreview.js'));
  ({ GitChangesPanel } = await import('../web/src/components/chat/GitChangesPanel.js'));
  ({ FileTree } = await import('../web/src/components/chat/FileTree.js'));
  ({ lineDiff, numberDiffLines } = await import('../web/src/util/diff.js'));
  savedApi = {
    tree: api.tree,
    gitStatus: api.gitStatus,
    gitDiff: api.gitDiff,
    fsCreate: api.fsCreate,
    fsRename: api.fsRename,
    fsDelete: api.fsDelete,
  };
  savedFetch = globalThis.fetch;
});

afterEach(() => {
  act(() => root?.unmount());
  root = null;
  Object.assign(api, savedApi);
  globalThis.fetch = savedFetch;
  delete w.kiroDesktop;
  try {
    delete (globalThis.navigator as Any).clipboard;
    delete w.navigator.clipboard;
  } catch {
    /* not configurable */
  }
  w.document.body.querySelectorAll('.confirm-backdrop, .menu-list-floating').forEach((el: Element) => el.remove());
  try {
    localStorage.removeItem('kiro-desk.filetree.hidden');
  } catch {
    /* ignore */
  }
});

beforeEach(() => {
  act(() => usePreferences.setState({ resolved: 'dark' }));
  resetStore();
  try {
    localStorage.removeItem('kiro-desk.filetree.hidden');
  } catch {
    /* ignore */
  }
});

after(() => {
  act(() => root?.unmount());
});

describe('highlightLinesToHtml', () => {
  it('asks the worker for per-line fragments and refuses oversized input', async () => {
    const lines = await highlightLinesToHtml('let a = 1\nlet b = 2', 'ts', 'light');
    assert.equal(lines?.length, 2);
    assert.match(lines![0]!, /fake-tok/);
    const req = FakeWorker.last!.requests.at(-1)!;
    assert.equal(req.lines, true);
    assert.equal(req.theme, 'github-light');

    const before = FakeWorker.last!.requests.length;
    assert.equal(await highlightLinesToHtml('x'.repeat(300 * 1024), 'ts', 'dark'), null);
    assert.equal(FakeWorker.last!.requests.length, before, 'oversized code never reaches the worker');
  });
});

describe('DiffViewer (rendered in a DOM)', () => {
  const oldText = 'alpha\nbeta\ngamma';
  const newText = 'alpha\nBETA\ngamma';
  const makeRows = () => numberDiffLines(lineDiff(oldText, newText));

  it('renders a Shiki-highlighted inline diff with line numbers and +N -M stats', async () => {
    render(createElement(DiffViewer, { rows: makeRows(), lang: 'typescript' }));
    await waitFor('inline highlight', () => host.querySelector('.diff-code .fake-tok') !== null);

    const del = host.querySelector('.diff-line.diff-del')!;
    const add = host.querySelector('.diff-line.diff-add')!;
    assert.equal(del.querySelector('.diff-no-old')!.textContent, '2');
    assert.equal(del.querySelector('.diff-no-new')!.textContent, '');
    assert.equal(add.querySelector('.diff-no-old')!.textContent, '');
    assert.equal(add.querySelector('.diff-no-new')!.textContent, '2');
    assert.equal(host.querySelector('.diff-stat-add')!.textContent, '+1');
    assert.equal(host.querySelector('.diff-stat-del')!.textContent, '-1');
    assert.equal(host.querySelector('.diff-code .fake-tok')!.getAttribute('data-theme'), 'github-dark');
    const req = FakeWorker.last!.requests.at(-1)!;
    assert.equal(req.lang, 'typescript');
  });

  it('toggles to side-by-side with old/new columns without changing the stats', async () => {
    render(createElement(DiffViewer, { rows: makeRows(), lang: 'typescript' }));
    await waitFor('inline highlight', () => host.querySelector('.diff-code .fake-tok') !== null);

    const side = [...host.querySelectorAll('.diff-mode-btn')].find(
      (b) => b.textContent === 'Side by side',
    ) as HTMLButtonElement;
    click(side);
    await waitFor('side-by-side rows', () => host.querySelector('.diff-sbs-row') !== null);
    assert.ok(host.querySelector('.diff-viewer-side-by-side'));
    assert.equal(side.getAttribute('aria-pressed'), 'true');
    assert.equal(host.querySelector('.diff-stat-add')!.textContent, '+1');
    assert.equal(host.querySelector('.diff-stat-del')!.textContent, '-1');

    const leftDel = host.querySelector('.diff-sbs-cell.diff-del')!;
    const rightAdd = host.querySelector('.diff-sbs-cell.diff-add')!;
    assert.equal(leftDel.querySelector('.diff-no')!.textContent, '2');
    assert.equal(rightAdd.querySelector('.diff-no')!.textContent, '2');
    assert.match(leftDel.textContent ?? '', /beta/);
    assert.match(rightAdd.textContent ?? '', /BETA/);
    await waitFor('side highlight', () => host.querySelector('.diff-sbs-cell .fake-tok') !== null);

    const inline = [...host.querySelectorAll('.diff-mode-btn')].find(
      (b) => b.textContent === 'Inline',
    ) as HTMLButtonElement;
    click(inline);
    assert.equal(host.querySelector('.diff-sbs-row'), null);
    assert.ok(host.querySelector('.diff-line.diff-add'));
  });
});

describe('tool call code, diffs and grep jumps (rendered in a DOM)', () => {
  const openBody = () => {
    const line = host.querySelector('.toolline') as HTMLButtonElement | null;
    if (line && line.tagName === 'BUTTON') click(line);
  };

  beforeEach(() => {
    resetStore({ chats: [chatSummary('c1', '/work/proj')] });
  });

  it('shows numbered lines for a read call honoring start_line and reveals it in the tree', async () => {
    render(
      createElement(ToolCallCard, {
        tool: {
          id: 'r1',
          title: 'read',
          name: 'read',
          status: 'completed',
          input: {
            operations: [{ mode: 'Line', path: '/work/proj/src/a.ts', start_line: 10 }],
          },
          content: [{ type: 'content', content: { type: 'text', text: 'line ten\nline eleven\n' } }],
        },
      }),
    );
    openBody();
    await waitFor('numbered code', () => host.querySelectorAll('.linecode-row').length === 2);
    const numbers = [...host.querySelectorAll('.linecode-no')].map((n) => n.textContent);
    assert.deepEqual(numbers, ['10', '11']);
    await waitFor('highlighted numbered code', () => host.querySelector('.linecode-text .fake-tok') !== null);
    assert.match(host.querySelector('.linecode-text')!.innerHTML, /line ten|fake-tok/);

    assert.equal(host.querySelector('button[aria-label="Open in editor"]'), null, 'non-desktop has no editor action');
    click(host.querySelector('button[aria-label="Reveal in file tree"]'));
    assert.equal(useStore.getState().workspacePanelOpen, true);
    assert.equal(useStore.getState().workspacePanelTab, 'files');
    assert.equal(useStore.getState().revealTarget?.path, 'src/a.ts');
  });

  it('opens the desktop editor when the open-in-editor action is used', async () => {
    const opened: [string, string][] = [];
    w.kiroDesktop = {
      isDesktop: true,
      platform: 'darwin',
      detectEditors: async () => [{ id: 'vscode', name: 'VS Code', installed: true }],
      openInEditor: async (target: string, editorId: string) => {
        opened.push([target, editorId]);
        return true;
      },
    };
    render(
      createElement(ToolCallCard, {
        tool: {
          id: 'r2',
          title: 'read',
          name: 'read',
          status: 'completed',
          input: { operations: [{ mode: 'Line', path: '/work/proj/src/a.ts' }] },
          content: [{ type: 'content', content: { type: 'text', text: 'body\n' } }],
        },
      }),
    );
    openBody();
    const openBtn = host.querySelector('button[aria-label="Open in editor"]');
    assert.ok(openBtn);
    click(openBtn);
    await waitFor('editor opened', () => opened.length === 1);
    assert.deepEqual(opened[0], ['/work/proj/src/a.ts', 'vscode']);
  });

  it('renders strReplace with the Shiki DiffViewer in both modes', async () => {
    render(
      createElement(ToolCallCard, {
        tool: {
          id: 's1',
          title: 'strReplace',
          name: 'strReplace',
          status: 'completed',
          input: {
            command: 'strReplace',
            path: '/work/proj/src/a.ts',
            oldStr: 'const a = 1;\nconst b = 2;',
            newStr: 'const a = 1;\nconst b = 3;',
          },
          content: [],
        },
      }),
    );
    openBody();
    await waitFor('diff viewer', () => host.querySelector('.diff-viewer') !== null);
    assert.match(host.querySelector('.diff-del .diff-code')?.textContent ?? '', /const b = 2;/);
    assert.match(host.querySelector('.diff-add .diff-code')?.textContent ?? '', /const b = 3;/);
    assert.equal(host.querySelector('.diff-stat-add')!.textContent, '+1');
    click([...host.querySelectorAll('.diff-mode-btn')].find((b) => b.textContent === 'Side by side'));
    await waitFor('side-by-side diff', () => host.querySelector('.diff-sbs-row') !== null);
  });

  it('grep filenames open the closer preview at the first matching line', async () => {
    render(
      createElement(ToolCallCard, {
        tool: {
          id: 'g1',
          title: 'grep',
          name: 'grep',
          status: 'completed',
          input: { pattern: 'const x' },
          content: [
            {
              kind: 'json',
              data: {
                results: [{ file: '/work/proj/src/a.ts', matches: ['12:const x = 1;'] }],
              },
            },
          ],
        },
      }),
    );
    openBody();
    const name = host.querySelector('.grep-fname-btn') as HTMLButtonElement;
    assert.ok(name);
    click(name);
    assert.equal(useStore.getState().previewPath, 'src/a.ts');
    assert.equal(useStore.getState().previewLine, 12);
  });
});

describe('FilePreview line numbers and actions (rendered in a DOM)', () => {
  beforeEach(() => {
    resetStore({ chats: [chatSummary('c1', '/work/proj')] });
  });

  const mockFile = (text: string) => {
    globalThis.fetch = (async () =>
      ({ ok: true, status: 200, text: async () => text }) as Response) as typeof globalThis.fetch;
  };

  it('numbers highlighted lines and scrolls to the requested line', async () => {
    mockFile('line one\nconst answer = 42;\nline three\n');
    const scrolled: number[] = [];
    w.HTMLElement.prototype.scrollIntoView = function (this: HTMLElement) {
      scrolled.push(Number(this.getAttribute('data-line')));
    };
    useStore.setState({ previewPath: 'src/a.ts', previewLine: 2 });
    render(createElement(FilePreview));
    await waitFor('highlighted preview lines', () =>
      Boolean(w.document.body.querySelector('.fpreview-highlighted .linecode-row')),
    );
    const rows = [...w.document.body.querySelectorAll('.fpreview-highlighted .linecode-row')];
    assert.deepEqual(
      rows.map((r) => r.querySelector('.linecode-no')!.textContent),
      ['1', '2', '3'],
    );
    assert.equal(rows[1]!.classList.contains('is-target-line'), true);
    assert.ok(scrolled.includes(2));

    click(w.document.body.querySelector('button[aria-label="Reveal in file tree"]'));
    assert.equal(useStore.getState().workspacePanelOpen, true);
    assert.equal(useStore.getState().workspacePanelTab, 'files');
    assert.equal(useStore.getState().revealTarget?.path, 'src/a.ts');
    assert.equal(useStore.getState().previewPath, null);
  });

  it('numbers plain text lines and hides Open in Editor outside desktop', async () => {
    mockFile('first\nsecond\n');
    useStore.setState({ previewPath: 'notes.txt' });
    render(createElement(FilePreview));
    await waitFor('plain preview', () => w.document.body.querySelector('.fpreview-code') !== null);
    const gutter = [...w.document.body.querySelectorAll('.fpreview-gutter-line')].map(
      (g) => g.textContent,
    );
    assert.deepEqual(gutter, ['1', '2']);
    assert.equal(w.document.body.querySelector('.fpreview-editor'), null);
  });

  it('shows desktop Open in Editor and calls the bridge with the absolute path', async () => {
    mockFile('const a = 1;\n');
    const opened: [string, string][] = [];
    w.kiroDesktop = {
      isDesktop: true,
      platform: 'darwin',
      detectEditors: async () => [{ id: 'zed', name: 'Zed', installed: true }],
      openInEditor: async (target: string, editorId: string) => {
        opened.push([target, editorId]);
        return true;
      },
    };
    useStore.setState({ previewPath: 'src/a.ts' });
    render(createElement(FilePreview));
    await waitFor('editor button', () => w.document.body.querySelector('.fpreview-editor') !== null);
    click(w.document.body.querySelector('button[aria-label="Open in editor"]'));
    await waitFor('editor opened', () => opened.length === 1);
    assert.deepEqual(opened[0], ['/work/proj/src/a.ts', 'zed']);
  });
});

describe('GitChangesPanel stats and Shiki diff (rendered in a DOM)', () => {
  beforeEach(() => {
    resetStore();
    api.gitStatus = async (): Promise<GitStatusResponse> => ({
      isRepo: true,
      branch: 'main',
      files: [
        {
          path: 'src/app.ts',
          index: ' ',
          worktree: 'M',
          staged: false,
          untracked: false,
          additions: 3,
          deletions: 1,
        },
      ],
      totalAdditions: 3,
      totalDeletions: 1,
    });
    api.gitDiff = async () => ({
      path: 'src/app.ts',
      staged: false,
      diff:
        'diff --git a/src/app.ts b/src/app.ts\n--- a/src/app.ts\n+++ b/src/app.ts\n@@ -1,2 +1,2 @@\n-old line\n+new line\n context\n',
    });
  });

  it('shows header totals, per-file +N -M stats and the diff in both modes', async () => {
    render(createElement(GitChangesPanel, { chatId: 'c1' }));
    await waitFor('git status', () => host.textContent!.includes('Branch main'));
    const totals = host.querySelector('.git-totals')!;
    assert.match(totals.textContent ?? '', /\+3/);
    assert.match(totals.textContent ?? '', /-1/);
    const stat = host.querySelector('.git-file-stat')!;
    assert.equal(stat.querySelector('.git-stat-add')!.textContent, '+3');
    assert.equal(stat.querySelector('.git-stat-del')!.textContent, '-1');

    click(host.querySelector('.git-file-main'));
    await waitFor('diff viewer', () => host.querySelector('.diff-viewer') !== null);
    assert.match(host.querySelector('.git-diff-hunk')!.textContent ?? '', /@@ -1,2 \+1,2 @@/);
    assert.match(host.querySelector('.diff-del')!.textContent ?? '', /-old line/);
    assert.match(host.querySelector('.diff-add')!.textContent ?? '', /\+new line/);
    assert.equal(host.querySelector('.diff-stat-add')!.textContent, '+1');
    assert.equal(host.querySelector('.diff-stat-del')!.textContent, '-1');

    click([...host.querySelectorAll('.diff-mode-btn')].find((b) => b.textContent === 'Side by side'));
    await waitFor('side by side', () => host.querySelector('.diff-sbs-row') !== null);
  });
});

describe('FileTree upgrades (rendered in a DOM)', () => {
  let tree: Record<string, FileEntry[]>;
  let git: GitStatusResponse;
  let gitCalls: number;
  let fsCalls: { name: string; body: Any }[];

  const entry = (name: string, path: string, type: 'file' | 'directory'): FileEntry => ({
    name,
    path,
    type,
    ...(type === 'file' ? { size: 12 } : {}),
  });

  beforeEach(() => {
    resetStore({ chats: [chatSummary('c1', '/repo')] });
    tree = {
      '': [
        entry('src', 'src', 'directory'),
        entry('.env', '.env', 'file'),
        entry('.hiddenDir', '.hiddenDir', 'directory'),
        entry('changed.ts', 'changed.ts', 'file'),
        entry('old.ts', 'old.ts', 'file'),
        entry('renamed.ts', 'renamed.ts', 'file'),
        entry('untracked.ts', 'untracked.ts', 'file'),
      ],
      src: [
        entry('components', 'src/components', 'directory'),
        entry('app.ts', 'src/app.ts', 'file'),
      ],
      'src/components': [
        entry('deep', 'src/components/deep', 'directory'),
        entry('Button.tsx', 'src/components/Button.tsx', 'file'),
      ],
      'src/components/deep': [
        entry('deeper', 'src/components/deep/deeper', 'directory'),
        entry('Inner.tsx', 'src/components/deep/Inner.tsx', 'file'),
      ],
      'src/components/deep/deeper': [
        entry('TooDeep.tsx', 'src/components/deep/deeper/TooDeep.tsx', 'file'),
      ],
    };
    git = {
      isRepo: true,
      branch: 'main',
      totalAdditions: 5,
      totalDeletions: 2,
      files: [
        { path: 'changed.ts', index: ' ', worktree: 'M', staged: false, untracked: false, additions: 2, deletions: 1 },
        { path: 'old.ts', index: ' ', worktree: 'D', staged: false, untracked: false },
        { path: 'renamed.ts', index: 'R', worktree: ' ', staged: true, untracked: false },
        { path: 'untracked.ts', index: ' ', worktree: '?', staged: false, untracked: true },
        { path: 'src/app.ts', index: 'A', worktree: ' ', staged: true, untracked: false },
      ],
    };
    gitCalls = 0;
    fsCalls = [];
    const clone = <T,>(v: T): T => JSON.parse(JSON.stringify(v));

    api.tree = async (_id: string, rel = '') => {
      const result = clone(tree[rel] ?? []);
      return { cwd: '/repo', relativeTo: rel, entries: result };
    };
    api.gitStatus = async () => {
      gitCalls++;
      return clone(git);
    };
    api.fsCreate = async (_id: string, body: Any) => {
      fsCalls.push({ name: 'create', body });
      const parent = body.parentPath ?? '';
      if (!tree[parent]) tree[parent] = [];
      if (tree[parent]!.some((e) => e.name === body.name)) {
        throw new ApiError('Already exists', 409);
      }
      const path = parent ? `${parent}/${body.name}` : body.name;
      tree[parent]!.push(entry(body.name, path, body.kind));
      if (body.kind === 'directory') tree[path] = [];
      return { ok: true, path };
    };
    api.fsRename = async (_id: string, body: Any) => {
      fsCalls.push({ name: 'rename', body });
      const idx = body.path.lastIndexOf('/');
      const parent = idx >= 0 ? body.path.slice(0, idx) : '';
      const list = tree[parent] ?? [];
      const target = list.find((e) => e.path === body.path);
      if (!target) throw new ApiError('File not found', 404);
      if (list.some((e) => e.name === body.newName)) {
        throw new ApiError('Destination already exists', 409);
      }
      const newPath = parent ? `${parent}/${body.newName}` : body.newName;
      target.name = body.newName;
      target.path = newPath;
      return { ok: true, path: newPath };
    };
    api.fsDelete = async (_id: string, body: Any) => {
      fsCalls.push({ name: 'delete', body });
      const idx = body.path.lastIndexOf('/');
      const parent = idx >= 0 ? body.path.slice(0, idx) : '';
      const list = tree[parent] ?? [];
      const found = list.findIndex((e) => e.path === body.path);
      if (found < 0) throw new ApiError('File not found', 404);
      list.splice(found, 1);
      delete tree[body.path];
      return { ok: true };
    };
  });

  const waitRoot = async () => {
    await waitFor('file tree root', () => Boolean(host.querySelector('[data-path="changed.ts"]')));
  };

  const row = (path: string) =>
    host.querySelector(`[data-path="${path}"]`) as HTMLElement | null;

  const menuItem = (label: string) =>
    [...w.document.body.querySelectorAll('.menu-list-floating [role="menuitem"]')].find(
      (b) => b.textContent === label,
    ) as HTMLButtonElement | undefined;

  it('shows M/A/D/R/U git badges and dirty folder dots, refreshing on fsVersion and turn idle', async () => {
    render(createElement(FileTree, { chatId: 'c1' }));
    await waitRoot();
    await waitFor('git badges', () => Boolean(row('changed.ts')?.querySelector('.ftree-git-badge')));
    const badge = (path: string) => row(path)?.querySelector('.ftree-git-badge')?.textContent;
    assert.equal(badge('changed.ts'), 'M');
    assert.equal(badge('old.ts'), 'D');
    assert.equal(badge('renamed.ts'), 'R');
    assert.equal(badge('untracked.ts'), 'U');
    assert.ok(row('src')?.querySelector('.ftree-dirty-dot'), 'src contains a changed file');

    click(row('src'));
    await waitFor('src expanded', () => Boolean(row('src/app.ts')));
    await waitFor('A badge', () => badge('src/app.ts') === 'A');

    const calls = gitCalls;
    git.files = git.files.map((f) =>
      f.path === 'changed.ts' ? { ...f, worktree: 'D' } : f,
    );
    act(() => useStore.getState().bumpFsPath(''));
    await waitFor('git refreshed after fsVersion', () => gitCalls > calls);
    await waitFor('badge updated', () => badge('changed.ts') === 'D');

    const afterFs = gitCalls;
    act(() => {
      useStore.setState({
        observability: { ...useStore.getState().observability, turnStatus: 'running' },
      });
    });
    act(() => {
      useStore.setState({
        observability: { ...useStore.getState().observability, turnStatus: 'idle' },
      });
    });
    await waitFor('git refreshed on turn idle', () => gitCalls > afterFs);
  });

  it('toggles hidden files and persists the preference in localStorage', async () => {
    render(createElement(FileTree, { chatId: 'c1' }));
    await waitRoot();
    assert.equal(row('.env'), null);
    assert.equal(row('.hiddenDir'), null);
    const toggle = host.querySelector('[data-action="toggle-hidden"]') as HTMLButtonElement;
    assert.equal(toggle.getAttribute('aria-pressed'), 'false');
    click(toggle);
    await waitFor('hidden files shown', () => Boolean(row('.env') && row('.hiddenDir')));
    assert.equal(toggle.getAttribute('aria-pressed'), 'true');
    assert.equal(localStorage.getItem('kiro-desk.filetree.hidden'), '1');

    click(toggle);
    await waitFor('hidden files hidden again', () => row('.env') === null);
    assert.equal(localStorage.getItem('kiro-desk.filetree.hidden'), '0');

    click(toggle);
    await waitFor('hidden shown before remount', () => row('.env') !== null);
    render(createElement(FileTree, { chatId: 'c1' }));
    await waitFor('persisted hidden preference', () => row('.env') !== null);
    assert.equal(
      (host.querySelector('[data-action="toggle-hidden"]') as HTMLButtonElement).getAttribute('aria-pressed'),
      'true',
    );
  });

  it('expands and collapses all folders, capped at two levels', async () => {
    render(createElement(FileTree, { chatId: 'c1' }));
    await waitRoot();
    click(row('src'));
    await waitFor('src expanded', () => Boolean(row('src/app.ts')));
    click(row('src'));
    await waitFor('src collapsed', () => row('src/app.ts') === null);

    click(host.querySelector('[data-action="expand-all"]'));
    await waitFor('components expanded', () => Boolean(row('src/components/Button.tsx')));
    await waitFor('deep listed', () => Boolean(row('src/components/deep')));
    assert.equal(row('src/components/deep')!.getAttribute('aria-expanded'), 'false');
    assert.equal(row('src/components/deep/deeper'), null, 'third level stays collapsed');
    assert.equal(row('src/components/deep/Inner.tsx'), null);

    click(host.querySelector('[data-action="collapse-all"]'));
    await waitFor('all collapsed', () => row('src/app.ts') === null && row('src/components') === null);
    assert.equal(row('src')!.getAttribute('aria-expanded'), 'false');
  });

  it('creates a file inline, creates inside a folder, and shows API errors inline', async () => {
    render(createElement(FileTree, { chatId: 'c1' }));
    await waitRoot();

    click(host.querySelector('[data-action="new-file"]'));
    const input = host.querySelector('.ftree-inline-input') as HTMLInputElement;
    assert.ok(input);
    setInput(input, 'created.ts');
    pressKey(input, 'Enter');
    await waitFor('created row', () => Boolean(row('created.ts')));
    assert.deepEqual(fsCalls.at(-1), {
      name: 'create',
      body: { parentPath: '', name: 'created.ts', kind: 'file' },
    });

    rightClick(row('src')!);
    await waitFor('context menu', () => Boolean(menuItem('New File')));
    click(menuItem('New File')!);
    await waitFor('inline create under src', () => Boolean(row('src')?.classList.contains('is-open')));
    const inner = host.querySelector('.ftree-inline-input') as HTMLInputElement;
    assert.ok(inner);
    setInput(inner, 'util.ts');
    pressKey(inner, 'Enter');
    await waitFor('created inside src', () => Boolean(row('src/util.ts')));
    assert.deepEqual(fsCalls.at(-1), {
      name: 'create',
      body: { parentPath: 'src', name: 'util.ts', kind: 'file' },
    });

    api.fsCreate = async (_id: string, body: Any) => {
      fsCalls.push({ name: 'create', body });
      throw new ApiError('Already exists', 409);
    };
    click(host.querySelector('[data-action="new-file"]'));
    const failing = host.querySelector('.ftree-inline-input') as HTMLInputElement;
    setInput(failing, 'changed.ts');
    pressKey(failing, 'Enter');
    await waitFor('inline error', () => host.querySelector('.ftree-inline-error')?.textContent === 'Already exists');
    assert.ok(host.querySelector('.ftree-inline-input'), 'editing stays open');
    pressKey(host.querySelector('.ftree-inline-input')!, 'Escape');
    await waitFor('editing cancelled', () => host.querySelector('.ftree-inline-input') === null);
  });

  it('renames inline through the context menu and reloads the parent', async () => {
    render(createElement(FileTree, { chatId: 'c1' }));
    await waitRoot();
    rightClick(row('changed.ts')!);
    await waitFor('context menu', () => Boolean(menuItem('Rename')));
    click(menuItem('Rename')!);
    const input = host.querySelector('.ftree-inline-input') as HTMLInputElement;
    assert.equal(input.value, 'changed.ts');
    setInput(input, 'renamed-new.ts');
    pressKey(input, 'Enter');
    await waitFor('renamed row', () => Boolean(row('renamed-new.ts')));
    assert.deepEqual(fsCalls.at(-1), {
      name: 'rename',
      body: { path: 'changed.ts', newName: 'renamed-new.ts' },
    });
    assert.equal(row('changed.ts'), null);
  });

  it('confirms deletes and keeps delete errors in the dialog', async () => {
    render(createElement(FileTree, { chatId: 'c1' }));
    await waitRoot();
    rightClick(row('old.ts')!);
    await waitFor('context menu', () => Boolean(menuItem('Delete')));
    click(menuItem('Delete')!);
    await waitFor('confirm dialog', () => Boolean(w.document.body.querySelector('.confirm-modal')));
    const confirm = [...w.document.body.querySelectorAll('.confirm-modal button')].find(
      (b) => b.textContent === 'Delete',
    ) as HTMLButtonElement;
    click(confirm);
    await waitFor('deleted', () => row('old.ts') === null);
    assert.deepEqual(fsCalls.at(-1), { name: 'delete', body: { path: 'old.ts' } });

    api.fsDelete = async (_id: string, body: Any) => {
      fsCalls.push({ name: 'delete', body });
      throw new ApiError('Path outside allowed root', 403);
    };
    rightClick(row('changed.ts')!);
    await waitFor('context menu', () => Boolean(menuItem('Delete')));
    click(menuItem('Delete')!);
    await waitFor('confirm dialog', () => Boolean(w.document.body.querySelector('.confirm-modal')));
    click(
      [...w.document.body.querySelectorAll('.confirm-modal button')].find(
        (b) => b.textContent === 'Delete',
      ),
    );
    await waitFor(
      'delete error in dialog',
      () => w.document.body.querySelector('.confirm-error')?.textContent === 'Path outside allowed root',
    );
    assert.ok(w.document.body.querySelector('.confirm-modal'));
    click(
      [...w.document.body.querySelectorAll('.confirm-modal button')].find(
        (b) => b.textContent === 'Cancel',
      ),
    );
    await waitFor('dialog cancelled', () => w.document.body.querySelector('.confirm-modal') === null);
  });

  it('menu Copy Path and Attach to Chat use the workspace path', async () => {
    const copied: string[] = [];
    Object.defineProperty(globalThis.navigator, 'clipboard', {
      configurable: true,
      value: { writeText: async (v: string) => copied.push(v) },
    });
    render(createElement(FileTree, { chatId: 'c1' }));
    await waitRoot();

    rightClick(row('changed.ts')!);
    await waitFor('context menu', () => Boolean(menuItem('Copy Path')));
    click(menuItem('Copy Path')!);
    await waitFor('copied', () => copied.length === 1);
    assert.equal(copied[0], '/repo/changed.ts');

    rightClick(row('src')!);
    await waitFor('context menu', () => Boolean(menuItem('Attach to Chat')));
    click(menuItem('Attach to Chat')!);
    assert.equal(useStore.getState().composerInsert?.text, '@src/ ');
  });

  it('offers Open in Editor only on desktop and calls the editor bridge', async () => {
    render(createElement(FileTree, { chatId: 'c1' }));
    await waitRoot();
    rightClick(row('changed.ts')!);
    await waitFor('context menu', () => Boolean(menuItem('Delete')));
    assert.equal(menuItem('Open in Editor'), undefined, 'non-desktop hides Open in Editor');

    const opened: [string, string][] = [];
    w.kiroDesktop = {
      isDesktop: true,
      platform: 'darwin',
      detectEditors: async () => [{ id: 'vscode', name: 'VS Code', installed: true }],
      openInEditor: async (target: string, editorId: string) => {
        opened.push([target, editorId]);
        return true;
      },
    };
    render(createElement(FileTree, { chatId: 'c1' }));
    await waitRoot();
    rightClick(row('changed.ts')!);
    await waitFor('desktop menu item', () => Boolean(menuItem('Open in Editor')));
    click(menuItem('Open in Editor')!);
    await waitFor('editor opened', () => opened.length === 1);
    assert.deepEqual(opened[0], ['/repo/changed.ts', 'vscode']);
  });

  it('drags files and folders with the workspace path JSON payload', async () => {
    render(createElement(FileTree, { chatId: 'c1' }));
    await waitRoot();
    const drag = (el: Element) => {
      const data = new Map<string, string>();
      const dt = {
        effectAllowed: '',
        setData: (k: string, v: string) => data.set(k, v),
      };
      const ev = new w.Event('dragstart', { bubbles: true, cancelable: true });
      Object.defineProperty(ev, 'dataTransfer', { value: dt });
      act(() => {
        el.dispatchEvent(ev);
      });
      return data;
    };

    const fileData = drag(row('changed.ts')!);
    const filePayload = JSON.parse(fileData.get('application/x-kiro-workspace-path')!);
    assert.deepEqual(filePayload, { path: 'changed.ts', name: 'changed.ts', kind: 'file' });

    const dirData = drag(row('src')!);
    const dirPayload = JSON.parse(dirData.get('application/x-kiro-workspace-path')!);
    assert.deepEqual(dirPayload, { path: 'src', name: 'src', kind: 'directory' });
    assert.equal(row('changed.ts')!.getAttribute('draggable'), 'true');
  });
});
