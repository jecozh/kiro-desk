// Signature moments of the Operator's Console identity: the running ticker in its
// reserved fixed slot, quiet SVG empty states with the draft command splash, and the
// console-styled token gate. jsdom proves wiring and markup; the CSS contract is read
// as text from app.css.

import { describe, it, before, beforeEach, afterEach, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import type { ChatSummary, GitStatusResponse, TranscriptItem } from '@kiro-desk/shared';
import { emptyObservabilitySnapshot } from '@kiro-desk/shared';
import { installDomGlobals, waitFor } from './helpers.js';

type Any = any;

let createElement: Any;
let act: Any;
let createRoot: Any;
let MemoryRouter: Any;
let ChatPane: Any;
let Transcript: Any;
let TurnTicker: Any;
let ArtifactsPanel: Any;
let GitChangesPanel: Any;
let FileTree: Any;
let WorkflowPanel: Any;
let ChatsPage: Any;
let TokenGate: Any;
let BUILT_IN_COMMANDS: Any;
let EmptyVignette: Any;
let tickerLine: Any;
let useStore: Any;
let api: Any;
let sessionController: Any;
let root: Any;
let host: HTMLElement;
let w: Any;

const click = (el: Element | null) =>
  act(() => {
    (el as HTMLElement).dispatchEvent(new w.MouseEvent('click', { bubbles: true }));
  });

const mount = (el: Any) =>
  act(() => {
    root?.unmount();
    root = createRoot(host);
    root.render(el);
  });

const chat = (id: string): ChatSummary =>
  ({
    chatId: id,
    title: 'Console test',
    cwd: '/repo',
    createdAt: '2026-01-01T00:00:00Z',
    updatedAt: '2026-01-01T00:00:00Z',
    liveness: 'live',
    running: false,
    pinned: false,
  }) as ChatSummary;

const readTool = (status: 'in_progress' | 'completed' = 'in_progress'): TranscriptItem =>
  ({
    type: 'tool_call',
    tool: {
      id: 't1',
      name: 'read',
      title: 'read',
      status,
      input: { path: '/repo/src/app.ts' },
      content: [],
    },
  }) as unknown as TranscriptItem;

let savedApi: Record<string, Any>;
let savedFetch: typeof globalThis.fetch;

before(async () => {
  ({ window: w, host, react: { createElement, act } } = await installDomGlobals([
    'localStorage',
    'history',
    'location',
    'File',
    'FileReader',
    'HTMLTextAreaElement',
  ]));
  ({ createRoot } = await import('react-dom/client'));
  ({ MemoryRouter } = await import('react-router'));
  ({ ChatPane } = await import('../web/src/components/layout/ChatPane.js'));
  ({ Transcript } = await import('../web/src/components/chat/Transcript.js'));
  ({ TurnTicker } = await import('../web/src/components/chat/TurnTicker.js'));
  ({ ArtifactsPanel } = await import('../web/src/components/chat/ArtifactsPanel.js'));
  ({ GitChangesPanel } = await import('../web/src/components/chat/GitChangesPanel.js'));
  ({ FileTree } = await import('../web/src/components/chat/FileTree.js'));
  ({ WorkflowPanel } = await import('../web/src/components/chat/WorkflowPanel.js'));
  ({ ChatsPage } = await import('../web/src/components/layout/ChatsPage.js'));
  ({ TokenGate } = await import('../web/src/components/common/TokenGate.js'));
  ({ BUILT_IN_COMMANDS } = await import('../web/src/components/chat/ComposerPopover.js'));
  ({ EmptyVignette } = await import('../web/src/components/common/EmptyState.js'));
  ({ tickerLine } = await import('../web/src/util/turnTicker.js'));
  // MarkdownRenderer preloads katex when idle, which jsdom cannot import; skip it.
  (globalThis as Any).requestIdleCallback = () => 0;
  ({ useStore } = await import('../web/src/state/store.js'));
  ({ api } = await import('../web/src/api/rest.js'));
  ({ sessionController } = await import('../web/src/state/sessionController.js'));
  sessionController.attach({ navigate: () => {}, onLock: () => {} });
});

afterEach(() => {
  Object.assign(api, savedApi);
  globalThis.fetch = savedFetch;
  w.document.documentElement.removeAttribute('data-theme');
});

beforeEach(() => {
  savedApi = {
    gitStatus: api.gitStatus,
    tree: api.tree,
    chatWorkflows: api.chatWorkflows,
    subagents: api.subagents,
  };
  savedFetch = globalThis.fetch;
  api.gitStatus = async (): Promise<GitStatusResponse> => ({ isRepo: false, files: [] });
  api.tree = async () => ({ cwd: '/repo', relativeTo: '', entries: [] });
  api.chatWorkflows = async () => ({ workflows: [] });
  api.subagents = async () => ({ subagents: [] });
  useStore.getState().clearActive();
  useStore.setState({
    chats: [],
    projects: [],
    projectsLoaded: true,
    activeId: null,
    chatId: null,
    loadingChatId: null,
    createError: null,
    draftProjectId: null,
    draftEphemeral: false,
    items: [],
    pending: [],
    promptQueue: [],
    streamingText: '',
    streamingThought: '',
    observability: emptyObservabilitySnapshot(),
    composerInsert: null,
    workspacePanelOpen: false,
    terminalOpen: false,
    previewPath: null,
  });
  act(() => {
    root?.unmount();
    root = createRoot(host);
  });
});

after(() => {
  act(() => root?.unmount());
});

describe('running ticker', () => {
  it('derives its one line from existing grouped activity and status fields', () => {
    const base = {
      turnStatus: 'running' as const,
      compacting: false,
      waitingChoice: false,
      waitingPermission: false,
      streamingText: '',
      streamingThought: '',
      items: [] as TranscriptItem[],
      pending: [] as { status: 'sending' | 'failed'; steer?: boolean }[],
      subagents: [],
    };
    assert.equal(tickerLine({ ...base, turnStatus: 'idle' }), null);
    assert.equal(tickerLine({ ...base, streamingThought: 'thinking hard' }), 'thinking');
    assert.equal(tickerLine({ ...base, streamingText: 'hi' }), 'writing a reply');
    assert.equal(tickerLine({ ...base, compacting: true }), 'compacting conversation');
    assert.equal(tickerLine({ ...base, waitingChoice: true }), 'waiting for your choice');
    assert.equal(tickerLine({ ...base, items: [readTool()] }), 'Reading app.ts');
    assert.equal(tickerLine(base), 'working');
  });

  it('keeps a fixed reserved slot between the transcript and the composer, populated only while running', () => {
    api.gitStatus = () => new Promise<never>(() => {});
    useStore.setState({ chats: [chat('c1')], activeId: 'c1', chatId: 'c1' });
    mount(createElement(ChatPane, { isDraft: false, navOpen: true, onToggleNav: () => {} }));

    const col = host.querySelector('.chat-col')!;
    const children = [...col.children];
    const body = col.querySelector('.chat-body')!;
    const ticker = col.querySelector('.turn-ticker') as HTMLElement;
    const composer = col.querySelector('.composer-wrap')!;
    assert.ok(body && ticker && composer, 'transcript, ticker and composer are all present');
    assert.ok(children.indexOf(body) < children.indexOf(ticker), 'the ticker sits under the transcript');
    assert.ok(children.indexOf(ticker) < children.indexOf(composer), 'and above the composer');

    assert.equal(ticker.dataset.state, 'idle');
    assert.equal(ticker.querySelector('.turn-ticker-text.is-current'), null);
    const slotClass = ticker.className;

    act(() => {
      useStore.setState({
        items: [readTool()],
        observability: { ...useStore.getState().observability, turnStatus: 'running' },
      });
    });
    assert.equal(ticker.dataset.state, 'live');
    assert.equal(
      ticker.querySelector('.turn-ticker-text.is-current .turn-ticker-value')?.textContent,
      'Reading app.ts',
    );
    assert.equal(ticker.className, slotClass, 'the slot itself does not change class');

    // A new activity crossfades from the old line to the new one through opacity layers.
    act(() => {
      useStore.setState({ streamingText: 'Writing the fix' });
    });
    assert.equal(ticker.querySelector('.turn-ticker-text.is-leaving')?.textContent, 'Reading app.ts');
    assert.equal(
      ticker.querySelector('.turn-ticker-text.is-current .turn-ticker-value')?.textContent,
      'writing a reply',
    );

    act(() => {
      useStore.setState({
        items: [],
        streamingText: '',
        observability: { ...useStore.getState().observability, turnStatus: 'idle' },
      });
    });
    assert.equal(ticker.dataset.state, 'idle');
    assert.equal(ticker.querySelector('.turn-ticker-text.is-current'), null);
    assert.equal(ticker.querySelector('.turn-ticker-text.is-leaving'), null);
    assert.equal(ticker.className, slotClass, 'ending a turn leaves the slot untouched');
  });

  it('renders the ticker component standalone in both states', () => {
    mount(createElement(TurnTicker));
    const ticker = host.querySelector('.turn-ticker') as HTMLElement;
    assert.ok(ticker);
    assert.equal(ticker.dataset.state, 'idle');
    assert.equal(ticker.getAttribute('aria-live'), 'polite');
    act(() => {
      useStore.setState({
        streamingThought: 'mapping the workspace files',
        observability: { ...useStore.getState().observability, turnStatus: 'running' },
      });
    });
    assert.equal(
      ticker.querySelector('.turn-ticker-text.is-current .turn-ticker-value')?.textContent,
      'thinking',
    );
  });

  it('reserves a fixed-height mono slot with opacity-only crossfade rules', () => {
    const CSS = fs
      .readFileSync(path.resolve(import.meta.dirname, '../web/src/styles/app.css'), 'utf8')
      .replace(/\/\*[\s\S]*?\*\//g, '');
    const rules = [...CSS.matchAll(/([^{}]+)\{([^{}]*)\}/g)].map((m) => ({
      selector: m[1]!.trim().replace(/\s+/g, ' '),
      body: m[2]!,
    }));
    const bodyFor = (selector: string) =>
      rules.filter((r) => r.selector === selector).map((r) => r.body).join(';');
    const ticker = bodyFor('.turn-ticker');
    assert.match(ticker, /height:\s*28px/);
    assert.match(ticker, /flex-shrink:\s*0/);
    assert.match(ticker, /overflow:\s*hidden/);
    const text = bodyFor('.turn-ticker-text');
    assert.match(text, /font-family:\s*var\(--font-mono\)/);
    assert.match(text, /white-space:\s*nowrap/);
    assert.match(text, /text-overflow:\s*ellipsis/);

    const keyframes = [...CSS.matchAll(/@keyframes\s+(turn-ticker-[\w-]+)\s*\{([\s\S]*?)\n\}/g)];
    assert.equal(keyframes.length, 2, 'one fade for entering and one for leaving');
    for (const [, name, body] of keyframes) {
      const props = [...body!.matchAll(/([\w-]+)\s*:/g)].map((m) => m[1]);
      assert.deepEqual(new Set(props), new Set(['opacity']), `${name} animates opacity only`);
    }
    assert.doesNotMatch(CSS, /prefers-reduced-motion/, 'no per-selector reduced-motion override in app.css');
  });
});

describe('empty states and the draft splash', () => {
  it('uses quiet inline SVG vignettes on empty transcript, chats page and workspace tabs', async () => {
    mount(createElement(Transcript));
    assert.ok(host.querySelector('.transcript-empty svg.empty-vignette'));
    assert.equal(host.querySelector('.transcript-empty .empty-title')?.textContent, 'Kiro Desk is here.');

    mount(
      createElement(
        MemoryRouter,
        null,
        createElement(ChatsPage, { chats: [], navOpen: false, onToggleNav: () => {}, onNew: () => {} }),
      ),
    );
    const chatsEmpty = host.querySelector('.chats-empty')!;
    assert.equal(chatsEmpty.textContent, 'No chats yet.');
    assert.ok(chatsEmpty.querySelector('svg.empty-vignette'), 'the chats empty state includes a vignette');

    mount(createElement(ArtifactsPanel));
    assert.ok(host.querySelector('.art-body svg.empty-vignette'));
    assert.equal(host.querySelector('.art-body .empty-state-title')?.textContent, 'Nothing yet');

    api.gitStatus = async (): Promise<GitStatusResponse> => ({
      isRepo: true,
      branch: 'main',
      files: [],
    });
    mount(createElement(GitChangesPanel, { chatId: 'c1' }));
    await waitFor('empty git changes', () => host.textContent!.includes('No changes'));
    assert.ok(host.querySelector('.git-body svg.empty-vignette'));

    mount(createElement(FileTree, { chatId: 'c1' }));
    await waitFor('empty file tree', () => host.textContent!.includes('Folder is empty'));
    assert.ok(host.querySelector('.ftree-empty svg.empty-vignette'));

    mount(createElement(WorkflowPanel, { chatId: 'c1' }));
    await waitFor('empty workflow panel', () => host.textContent!.includes('No workflows or skills found'));
    assert.ok(host.querySelector('.wf-panel svg.empty-vignette'));
    assert.ok(host.textContent!.includes('No active task list'));
  });

  for (const kind of ['draft', 'transcript', 'files', 'changes', 'artifacts', 'workflow', 'config', 'chats']) {
    it(`renders the ${kind} vignette as an inline currentColor SVG, not an image asset`, () => {
      mount(createElement(EmptyVignette, { kind }));
      const svg = host.querySelector('svg.empty-vignette') as SVGElement;
      assert.ok(svg);
      assert.equal(svg.getAttribute('stroke'), 'currentColor');
      assert.equal(svg.getAttribute('fill'), 'none');
      assert.equal(svg.getAttribute('aria-hidden'), 'true');
      assert.equal(host.querySelector('img'), null);
    });
  }

  it('lists BUILT_IN_COMMANDS on the draft splash as mono rows that prefill the composer without running anything', async () => {
    const chatId = useStore.getState().newChatId();
    assert.ok(chatId);
    mount(createElement(ChatPane, { isDraft: true, navOpen: true, onToggleNav: () => {} }));

    const hero = host.querySelector('.draft-hero')!;
    assert.ok(hero.querySelector('svg.empty-vignette.draft-vignette'), 'the draft splash has a vignette');
    assert.equal(
      hero.querySelector('.draft-hint')?.textContent,
      'Choose a folder to mention files',
      'a Scratch draft tells the user to pick a folder first',
    );
    act(() => {
      useStore.setState({ draftProjectId: 'p1' });
    });
    assert.equal(
      hero.querySelector('.draft-hint')?.textContent,
      'Type @ to mention files or folders',
      'a project draft can mention files right away',
    );
    const rows = [...host.querySelectorAll('.draft-commands .draft-cmd')] as HTMLButtonElement[];
    assert.deepEqual(
      rows.map((r) => r.querySelector('.draft-cmd-label')?.textContent),
      BUILT_IN_COMMANDS.map((c: Any) => c.label),
    );
    assert.deepEqual(
      rows.map((r) => r.querySelector('.draft-cmd-desc')?.textContent),
      BUILT_IN_COMMANDS.map((c: Any) => c.description),
    );
    for (const row of rows) assert.ok(row.querySelector('svg.draft-cmd-icon'), 'each row has an inline SVG');

    const called: string[] = [];
    const original = {
      compact: sessionController.compact.bind(sessionController),
      startDraft: sessionController.startDraft.bind(sessionController),
      archiveChat: sessionController.archiveChat.bind(sessionController),
    };
    sessionController.compact = () => {
      called.push('compact');
    };
    sessionController.startDraft = () => {
      called.push('new');
    };
    sessionController.archiveChat = (id: string, archived: boolean) => {
      called.push(`close:${id}:${archived}`);
      return Promise.resolve();
    };
    try {
      const textarea = host.querySelector('textarea.composer-input') as HTMLTextAreaElement;
      assert.ok(textarea);
      click(rows[0]!);
      await waitFor('composer prefilled with /compact', () => textarea.value === '/compact ');
      await waitFor('composer focused', () => w.document.activeElement === textarea);
      assert.deepEqual(called, [], 'clicking a row only prefills; it never runs the command');

      click(rows[1]!);
      await waitFor('prefill replaces the composer text', () => textarea.value === '/new ');
      assert.deepEqual(called, [], 'still nothing executed');
    } finally {
      Object.assign(sessionController, original);
    }
  });

  it('gives the draft command block a fixed height', () => {
    const CSS = fs
      .readFileSync(path.resolve(import.meta.dirname, '../web/src/styles/app.css'), 'utf8')
      .replace(/\/\*[\s\S]*?\*\//g, '');
    const rules = [...CSS.matchAll(/([^{}]+)\{([^{}]*)\}/g)].map((m) => ({
      selector: m[1]!.trim().replace(/\s+/g, ' '),
      body: m[2]!,
    }));
    const bodyFor = (selector: string) =>
      rules.filter((r) => r.selector === selector).map((r) => r.body).join(';');
    assert.match(bodyFor('.draft-commands'), /height:\s*140px/);
    assert.match(bodyFor('.draft-cmd'), /height:\s*32px/);
    assert.match(bodyFor('.draft-cmd-label'), /font-family:\s*var\(--font-mono\)/);
    assert.doesNotMatch(bodyFor('.draft-cmd-desc'), /font-family:\s*var\(--font-mono\)/);
  });
});

describe('console token gate', () => {
  const respond = (status: number, body: string) =>
    (async () => ({
      status,
      ok: status >= 200 && status < 300,
      text: async () => body,
    })) as typeof globalThis.fetch;

  it('styles its field in mono with technical framing and keeps Display typography for the title', () => {
    const CSS = fs
      .readFileSync(path.resolve(import.meta.dirname, '../web/src/styles/app.css'), 'utf8')
      .replace(/\/\*[\s\S]*?\*\//g, '');
    const rules = [...CSS.matchAll(/([^{}]+)\{([^{}]*)\}/g)].map((m) => ({
      selector: m[1]!.trim().replace(/\s+/g, ' '),
      body: m[2]!,
    }));
    const bodyFor = (selector: string) =>
      rules.filter((r) => r.selector === selector).map((r) => r.body).join(';');
    assert.match(bodyFor('.gate-input'), /font-family:\s*var\(--font-mono\)/);
    assert.match(bodyFor('.gate-title'), /font-family:\s*var\(--font-display\)/);
    assert.equal(bodyFor('.gate-title').includes('font-size: 28px'), true);

    mount(createElement(TokenGate, { onReady: () => {} }));
    assert.ok(host.querySelector('svg.gate-frame'), 'the gate draws its technical frame');
    assert.equal(host.querySelectorAll('svg.gate-frame').length, 2, 'top and bottom rules');
    assert.equal(host.querySelector('img.gate-logo')?.getAttribute('alt'), '');
  });

  it('still submits on Enter and calls onReady on success', async () => {
    const bodies: string[] = [];
    globalThis.fetch = (async (_url: string, init?: RequestInit) => {
      bodies.push(String(init?.body ?? ''));
      return { status: 200, ok: true, text: async () => '{"ok":true}' };
    }) as typeof globalThis.fetch;
    let ready = 0;
    mount(createElement(TokenGate, { onReady: () => ready++ }));
    const input = host.querySelector('input.gate-input') as HTMLInputElement;
    const setter = Object.getOwnPropertyDescriptor(w.HTMLInputElement.prototype, 'value')!.set!;
    act(() => {
      setter.call(input, 'secret-token');
      input.dispatchEvent(new w.Event('input', { bubbles: true }));
    });
    await act(async () => {
      input.dispatchEvent(new w.KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    });
    assert.deepEqual(JSON.parse(bodies[0]!), { token: 'secret-token' });
    assert.equal(ready, 1);
  });

  it('still shows the error under the button after a failed submit, leaving layout order intact', async () => {
    globalThis.fetch = respond(401, '');
    mount(createElement(TokenGate, { onReady: () => {} }));
    const button = host.querySelector('button.gate-btn') as HTMLButtonElement;
    const before = [...host.querySelector('.gate')!.children].indexOf(button);
    await act(async () => {
      button.click();
    });
    const error = host.querySelector('.gate-error') as HTMLElement;
    assert.equal(error.textContent, 'Unauthorized');
    assert.equal(error.getAttribute('role'), 'alert');
    const kids = [...host.querySelector('.gate')!.children];
    assert.equal(kids.indexOf(button), before, 'the button keeps its place');
    assert.ok(kids.indexOf(error) > kids.indexOf(button), 'the error still appears after the button');
  });
});
