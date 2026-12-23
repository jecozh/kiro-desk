// The chat header's workspace status rail: fixed-slot segments wired to the store's
// workspace tabs, user-choosable with a per-browser preference, and the static CSS
// contract (52px header, mono values, phone cwd + ring). Rendered in jsdom proves
// wiring only; layout geometry lives in app.css.

import { describe, it, before, beforeEach, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { installDomGlobals } from './helpers.js';

type Any = any;

let createElement: Any;
let act: Any;
let createRoot: Any;
let WorkspaceRail: Any;
let useStore: Any;
let railPrefs: Any;
let root: Any;
let host: HTMLElement;
let w: Any;

const click = (el: Element) =>
  act(() => {
    el.dispatchEvent(new w.MouseEvent('click', { bubbles: true }));
  });

const mount = (el: Any) =>
  act(() => {
    root.render(el);
  });

const remount = (el: Any) => {
  act(() => {
    root.unmount();
    root = createRoot(host);
  });
  mount(el);
};

const seg = (name: 'cwd' | 'branch' | 'agent' | 'model') =>
  host.querySelector(`.chat-rail-seg-${name}`) as HTMLButtonElement | null;

const menuButton = () => host.querySelector('.chat-rail-menu-btn') as HTMLButtonElement;
const menuItems = () =>
  [...(w.document.body.querySelectorAll('[role="menu"] .rail-menu-item') ?? [])] as HTMLElement[];

const activeChat = () => ({
  chatId: 'c1',
  title: 'Workspace test',
  cwd: '/work/kiro-desk',
  gitBranch: 'main',
  createdAt: '2026-01-01T00:00:00Z',
  updatedAt: '2026-01-01T00:00:00Z',
  liveness: 'live',
  running: false,
  pinned: false,
  agentId: 'vibe',
  modelId: 'auto',
});

before(async () => {
  ({ window: w, host, react: { createElement, act } } = await installDomGlobals(['localStorage']));
  ({ createRoot } = await import('react-dom/client'));
  ({ WorkspaceRail } = await import('../web/src/components/layout/WorkspaceRail.js'));
  ({ useStore } = await import('../web/src/state/store.js'));
  railPrefs = await import('../web/src/state/railPrefs.js');
});

after(() => {
  act(() => root?.unmount());
});

beforeEach(() => {
  act(() => {
    root?.unmount();
    root = createRoot(host);
  });
  railPrefs.saveRailPrefs({ ...railPrefs.DEFAULT_RAIL_PREFS });
  useStore.getState().clearActive();
  useStore.setState({
    activeId: 'c1',
    chatId: 'c1',
    chats: [activeChat()],
    agents: [{ id: 'vibe', name: 'Vibe' }],
    modes: [],
    defaultAgentId: 'vibe',
    currentModeId: 'vibe',
    currentModelId: 'auto',
    models: [{ modelId: 'auto', modelName: 'Auto' }],
    gitBranch: 'main',
    gitBranchLoaded: true,
    workspacePanelOpen: false,
    workspacePanelTab: 'files',
  });
});

describe('workspace status rail', () => {
  it('shows cwd, branch, agent, model and the context ring in the header', () => {
    mount(createElement(WorkspaceRail, { isDraft: false }));
    assert.equal(seg('cwd')?.querySelector('.chat-rail-value')?.textContent, 'kiro-desk');
    assert.equal(seg('cwd')?.getAttribute('title'), '/work/kiro-desk');
    assert.equal(seg('branch')?.querySelector('.chat-rail-value')?.textContent, 'main');
    assert.equal(seg('agent')?.querySelector('.chat-rail-value')?.textContent, 'Vibe');
    assert.equal(seg('model')?.querySelector('.chat-rail-value')?.textContent, 'Auto');
    assert.ok(host.querySelector('.chat-rail-ctx .ctx-btn'), 'context ring lives in the rail');
    for (const name of ['cwd', 'branch', 'agent', 'model'] as const) {
      const b = seg(name)!;
      assert.ok(b.getAttribute('aria-label'), `${name} has an aria-label`);
      assert.ok(b.getAttribute('title'), `${name} has a title`);
    }
  });

  it('deep-links each segment to its matching workspace tab', () => {
    mount(createElement(WorkspaceRail, { isDraft: false }));
    click(seg('cwd')!);
    assert.equal(useStore.getState().workspacePanelOpen, true);
    assert.equal(useStore.getState().workspacePanelTab, 'files');

    useStore.setState({ workspacePanelOpen: false });
    click(seg('branch')!);
    assert.equal(useStore.getState().workspacePanelOpen, true);
    assert.equal(useStore.getState().workspacePanelTab, 'changes');

    useStore.setState({ workspacePanelOpen: false, workspacePanelTab: 'files' });
    click(seg('agent')!);
    assert.equal(useStore.getState().workspacePanelOpen, true);
    assert.equal(useStore.getState().workspacePanelTab, 'config');

    useStore.setState({ workspacePanelOpen: false, workspacePanelTab: 'files' });
    click(seg('model')!);
    assert.equal(useStore.getState().workspacePanelOpen, true);
    assert.equal(useStore.getState().workspacePanelTab, 'config');
  });

  it('reserves a dimmed placeholder for a branch that has not loaded yet', () => {
    useStore.setState({ chats: [{ ...activeChat(), gitBranch: undefined }], gitBranch: null, gitBranchLoaded: false });
    mount(createElement(WorkspaceRail, { isDraft: false }));
    const branch = seg('branch')!;
    assert.ok(branch.classList.contains('is-placeholder'));
    assert.equal(branch.querySelector('.chat-rail-value')?.textContent, '…');
    click(branch);
    assert.equal(useStore.getState().workspacePanelTab, 'changes');
  });

  it('toggles segments from the rail menu and persists the choice per browser', () => {
    const el = createElement(WorkspaceRail, { isDraft: false });
    mount(el);
    click(menuButton());
    const items = menuItems();
    assert.equal(items.length, 5);
    const branchItem = items.find((i) => i.textContent?.includes('Git branch'))!;
    assert.equal(branchItem.getAttribute('role'), 'menuitemcheckbox');
    assert.equal(branchItem.getAttribute('aria-checked'), 'true');
    click(branchItem);
    assert.equal(seg('branch'), null, 'hidden immediately');
    assert.equal(useStore.getState().workspacePanelOpen, false, 'toggling does not open a tab');
    assert.equal(JSON.parse(w.localStorage.getItem(railPrefs.RAIL_PREFS_KEY)).branch, false);

    remount(el);
    assert.equal(seg('branch'), null, 'hidden after remount');
    click(menuButton());
    click(menuItems().find((i) => i.textContent?.includes('Git branch'))!);
    assert.ok(seg('branch'), 'shown again');
  });

  it('a draft uses its project path and has no workspace tab to open', () => {
    useStore.setState({
      activeId: null,
      chatId: 'draft-1',
      chats: [],
      projects: [
        {
          projectId: 'p1',
          name: 'repo',
          cwd: '/work/repo',
          createdAt: '2026-01-01T00:00:00Z',
          lastUsedAt: '2026-01-01T00:00:00Z',
        },
      ],
      draftProjectId: 'p1',
      gitBranch: 'develop',
      gitBranchLoaded: true,
    });
    mount(createElement(WorkspaceRail, { isDraft: true }));
    assert.equal(seg('cwd')?.querySelector('.chat-rail-value')?.textContent, 'repo');
    assert.equal(seg('cwd')?.disabled, true);
    assert.equal(seg('branch')?.querySelector('.chat-rail-value')?.textContent, 'develop');
    assert.equal(seg('branch')?.disabled, true);
  });

  it('a chat with no cwd shows a No folder placeholder without collapsing', () => {
    useStore.setState({ chats: [{ ...activeChat(), cwd: '' }] });
    mount(createElement(WorkspaceRail, { isDraft: false }));
    const cwd = seg('cwd')!;
    assert.ok(cwd.classList.contains('is-placeholder'));
    assert.equal(cwd.querySelector('.chat-rail-value')?.textContent, 'No folder');
    assert.equal(cwd.getAttribute('title'), 'No folder');
    assert.match(cwd.getAttribute('aria-label') ?? '', /No folder/);
  });
});

describe('workspace status rail css contract', () => {
  const css = fs
    .readFileSync(path.resolve(import.meta.dirname, '../web/src/styles/app.css'), 'utf8')
    .replace(/\/\*[\s\S]*?\*\//g, '');
  const rules = [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)].map((m) => ({
    selector: m[1]!.trim().replace(/\s+/g, ' '),
    body: m[2]!,
  }));
  const bodyFor = (selector: string) =>
    rules.filter((r) => r.selector === selector).map((r) => r.body).join(';');

  it('keeps the header at the 52px token and the rail at 28px', () => {
    assert.match(bodyFor('.chat-head'), /height:\s*calc\(var\(--header-h\) \+ var\(--safe-top\)\)/);
    assert.match(bodyFor('.chat-rail'), /height:\s*28px/);
    assert.match(bodyFor('.chat-rail-seg'), /height:\s*28px/);
  });

  it('sets rail values in mono and reserves fixed slots for values that can load late', () => {
    assert.match(bodyFor('.chat-rail-value'), /font-family:\s*var\(--font-mono\)/);
    for (const sel of [
      '.chat-rail-seg-cwd',
      '.chat-rail-seg-branch',
      '.chat-rail-seg-agent',
      '.chat-rail-seg-model',
    ]) {
      assert.match(bodyFor(sel), /width:\s*\d+px/, `${sel} has a fixed width`);
    }
    assert.match(bodyFor('.chat-rail-seg.is-placeholder'), /opacity:/);
  });

  it('on a phone shows cwd and the context ring only, with no extra menu', () => {
    const mobile = [...css.matchAll(/@media \(max-width: 768px\)\s*\{([\s\S]*?)\n\}/g)]
      .map((m) => m[1]!)
      .find((b) => b.includes('.chat-rail'));
    assert.ok(mobile, 'one mobile rail block');
    assert.match(mobile!, /\.chat-rail-seg:not\(\.chat-rail-seg-cwd\)/);
    assert.match(mobile!, /\.chat-rail-menu-btn\s*\{[^}]*display:\s*none/);
    assert.doesNotMatch(mobile!, /chat-rail-ctx[\s\S]*display:\s*none/);
  });
});
