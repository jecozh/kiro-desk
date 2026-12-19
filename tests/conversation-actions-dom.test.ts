// Assistant & user message actions and ChatPane conversation Markdown export menu,
// rendered in jsdom.

import { describe, it, before, beforeEach, afterEach, after } from 'node:test';
import assert from 'node:assert/strict';
import type { ChatSummary, TranscriptItem } from '@kiro-desk/shared';
import { installDomGlobals } from './helpers.js';

type Any = any;

let createElement: Any;
let act: Any;
let createRoot: Any;
let TranscriptEntries: Any;
let ChatPane: Any;
let useStore: Any;
let api: Any;
let sessionController: Any;
let root: Any;
let host: HTMLElement;
let w: Any;

interface CapturedDownload {
  filename: string;
  href: string;
  blob: Blob | undefined;
}

let copiedTexts: string[] = [];
let downloads: CapturedDownload[] = [];
let revokedUrls: string[] = [];
let branchCalls: string[] = [];

let origClipboardDesc: PropertyDescriptor | undefined;
let origCreateObjectURL: typeof URL.createObjectURL;
let origRevokeObjectURL: typeof URL.revokeObjectURL;
let origAnchorClick: Any;
let origBranchFrom: Any;
let origTranscriptPage: Any;

const render = (el: Any) =>
  act(() => {
    root.render(el);
  });

const click = async (el: Element | null) => {
  assert.ok(el, 'expected element to exist');
  await act(async () => {
    (el as HTMLElement).dispatchEvent(new w.MouseEvent('click', { bubbles: true }));
  });
};

const makeChat = (id: string, title: string, extra: Partial<ChatSummary> = {}): ChatSummary => ({
  chatId: id,
  title,
  cwd: '/workspace/app',
  modelId: 'claude-sonnet-4',
  createdAt: '2026-01-15T10:00:00Z',
  updatedAt: '2026-01-15T10:05:00Z',
  liveness: 'dormant',
  running: false,
  pinned: false,
  ...extra,
});

before(async () => {
  ({ window: w, host, react: { createElement, act } } = await installDomGlobals(['localStorage']));
  w.HTMLElement.prototype.scrollIntoView = () => {};
  // MarkdownRenderer preloads katex when idle, which jsdom cannot import; skip it.
  (globalThis as Any).requestIdleCallback = () => 0;
  ({ createRoot } = await import('react-dom/client'));
  ({ TranscriptEntries } = await import('../web/src/components/chat/TranscriptEntries.js'));
  ({ ChatPane } = await import('../web/src/components/layout/ChatPane.js'));
  ({ useStore } = await import('../web/src/state/store.js'));
  ({ api } = await import('../web/src/api/rest.js'));
  ({ sessionController } = await import('../web/src/state/sessionController.js'));
  sessionController.attach({ navigate: () => {}, onLock: () => {} });
});

after(() => {
  act(() => root?.unmount());
});

beforeEach(() => {
  w.localStorage.clear();
  host.innerHTML = '';
  root = createRoot(host);
  useStore.getState().clearActive();
  useStore.setState({
    chats: [],
    projects: [],
    projectsLoaded: true,
    draftProjectId: null,
    loadingChatId: null,
    createError: null,
    connStatus: 'connected',
    chatNotice: null,
  });

  copiedTexts = [];
  downloads = [];
  revokedUrls = [];
  branchCalls = [];

  origClipboardDesc = Object.getOwnPropertyDescriptor(globalThis.navigator, 'clipboard');
  Object.defineProperty(globalThis.navigator, 'clipboard', {
    configurable: true,
    value: {
      writeText: async (text: string) => {
        copiedTexts.push(text);
      },
    },
  });

  const blobsByUrl = new Map<string, Blob>();
  let urlSeq = 0;
  origCreateObjectURL = URL.createObjectURL;
  origRevokeObjectURL = URL.revokeObjectURL;
  URL.createObjectURL = (obj: Blob | MediaSource) => {
    const url = `blob:kiro-desk-test-${++urlSeq}`;
    if (obj instanceof Blob) blobsByUrl.set(url, obj);
    return url;
  };
  URL.revokeObjectURL = (url: string) => {
    revokedUrls.push(url);
  };

  origAnchorClick = w.HTMLAnchorElement.prototype.click;
  w.HTMLAnchorElement.prototype.click = function (this: HTMLAnchorElement) {
    downloads.push({
      filename: this.download,
      href: this.href,
      blob: blobsByUrl.get(this.href),
    });
  };

  origBranchFrom = sessionController.branchFrom;
  sessionController.branchFrom = async (messageId: string) => {
    branchCalls.push(messageId);
  };

  origTranscriptPage = api.transcriptPage;
});

afterEach(() => {
  act(() => root?.unmount());

  if (origClipboardDesc) {
    Object.defineProperty(globalThis.navigator, 'clipboard', origClipboardDesc);
  } else {
    delete (globalThis.navigator as Any).clipboard;
  }
  URL.createObjectURL = origCreateObjectURL;
  URL.revokeObjectURL = origRevokeObjectURL;
  w.HTMLAnchorElement.prototype.click = origAnchorClick;
  sessionController.branchFrom = origBranchFrom;
  api.transcriptPage = origTranscriptPage;
});

describe('AssistantMessage actions', () => {
  const mountEntries = (items: TranscriptItem[], opts: { chatId?: string | null; readOnly?: boolean } = {}) => {
    render(
      createElement(TranscriptEntries, {
        entries: items.map((item) => ({ type: 'other', item })),
        lastActive: false,
        chatId: opts.chatId !== undefined ? opts.chatId : 'c1',
        onOpenFile: () => {},
        readOnly: opts.readOnly ?? false,
      }),
    );
  };

  it('copies raw markdown to clipboard and toggles .is-copied', async () => {
    const rawMd = 'Here is **bold** and `code`.\n\n- item 1';
    const items: TranscriptItem[] = [
      { type: 'message', message: { id: 'u-1', role: 'user', text: 'Explain', messageId: 'm1' } },
      { type: 'message', message: { id: 'a-1', role: 'assistant', text: rawMd } },
    ];
    useStore.setState({ activeId: 'c1', chatId: 'c1', chats: [makeChat('c1', 'Markdown Test')], items });
    mountEntries(items);

    const copyBtn = host.querySelector('.msg-assistant-actions button[aria-label="Copy message"]') as HTMLButtonElement;
    assert.ok(copyBtn);
    assert.equal(copyBtn.classList.contains('is-copied'), false);

    await click(copyBtn);
    assert.deepEqual(copiedTexts, [rawMd]);
    assert.equal(copyBtn.classList.contains('is-copied'), true);
  });

  it('branches using the preceding non-steer user prompt messageId', async () => {
    const items: TranscriptItem[] = [
      { type: 'message', message: { id: 'u-1', role: 'user', text: 'Main prompt', messageId: 'm-main' } },
      { type: 'message', message: { id: 'a-1', role: 'assistant', text: 'Partial reply' } },
      { type: 'message', message: { id: 'u-steer', role: 'user', text: 'Also check X', messageId: 'm-steer', steer: true } },
      { type: 'message', message: { id: 'a-2', role: 'assistant', text: 'Final reply' } },
    ];
    useStore.setState({ activeId: 'c1', chatId: 'c1', items });
    mountEntries(items);

    const msgs = [...host.querySelectorAll('.msg.msg-assistant')];
    assert.equal(msgs.length, 2);
    assert.equal(msgs[0]!.classList.contains('is-latest'), false);
    assert.equal(msgs[1]!.classList.contains('is-latest'), true);

    const branchBtn = msgs[1]!.querySelector('button[aria-label="Branch in new chat"]') as HTMLButtonElement;
    assert.ok(branchBtn);
    await click(branchBtn);
    assert.deepEqual(branchCalls, ['m-main']);
  });

  it('hides Branch in readOnly mode and when no owning messageId exists, while keeping Copy and Export', () => {
    const itemsWithOwner: TranscriptItem[] = [
      { type: 'message', message: { id: 'u-1', role: 'user', text: 'Prompt', messageId: 'm1' } },
      { type: 'message', message: { id: 'a-1', role: 'assistant', text: 'Reply' } },
    ];
    useStore.setState({ activeId: 'c1', chatId: 'c1', items: itemsWithOwner });
    mountEntries(itemsWithOwner, { readOnly: true });

    assert.ok(host.querySelector('.msg-assistant-actions button[aria-label="Copy message"]'));
    assert.ok(host.querySelector('.msg-assistant-actions button[aria-label="Export message as Markdown"]'));
    assert.equal(host.querySelector('.msg-assistant-actions button[aria-label="Branch in new chat"]'), null);

    const itemsWithoutOwner: TranscriptItem[] = [
      { type: 'message', message: { id: 'u-1', role: 'user', text: 'Unsaved prompt' } },
      { type: 'message', message: { id: 'a-1', role: 'assistant', text: 'Reply without owner' } },
    ];
    mountEntries(itemsWithoutOwner, { readOnly: false });

    assert.ok(host.querySelector('.msg-assistant-actions button[aria-label="Copy message"]'));
    assert.ok(host.querySelector('.msg-assistant-actions button[aria-label="Export message as Markdown"]'));
    assert.equal(host.querySelector('.msg-assistant-actions button[aria-label="Branch in new chat"]'), null);
  });

  it('exports assistant reply as a .md download', async () => {
    const reply = '## Answer\n\nAll tests pass.';
    const items: TranscriptItem[] = [
      { type: 'message', message: { id: 'u-1', role: 'user', text: 'Status?', messageId: 'm1' } },
      { type: 'message', message: { id: 'a-1', role: 'assistant', text: reply } },
    ];
    useStore.setState({ activeId: 'c1', chatId: 'c1', chats: [makeChat('c1', 'Release Plan')], items });
    mountEntries(items);

    const exportBtn = host.querySelector('.msg-assistant-actions button[aria-label="Export message as Markdown"]');
    await click(exportBtn);

    assert.equal(downloads.length, 1);
    assert.equal(downloads[0]!.filename, 'release-plan-reply.md');
    assert.ok(downloads[0]!.blob);
    assert.equal(await downloads[0]!.blob!.text(), reply);
    assert.deepEqual(revokedUrls, [downloads[0]!.href]);
  });
});

describe('UserMessage actions', () => {
  const mountEntries = (items: TranscriptItem[], opts: { chatId?: string | null; readOnly?: boolean } = {}) => {
    render(
      createElement(TranscriptEntries, {
        entries: items.map((item) => ({ type: 'other', item })),
        lastActive: false,
        chatId: opts.chatId !== undefined ? opts.chatId : 'c1',
        onOpenFile: () => {},
        readOnly: opts.readOnly ?? false,
      }),
    );
  };

  it('allows Copy with messageId, without messageId, and in readOnly mode, while gating Edit and Branch', async () => {
    const items: TranscriptItem[] = [
      { type: 'message', message: { id: 'u-1', role: 'user', text: 'Saved prompt', messageId: 'm1' } },
      { type: 'message', message: { id: 'u-2', role: 'user', text: 'Unsaved prompt' } },
    ];
    useStore.setState({ activeId: 'c1', chatId: 'c1', items });
    mountEntries(items, { readOnly: false });

    const [saved, unsaved] = [...host.querySelectorAll('.msg-user-wrap')];
    assert.ok(saved!.querySelector('button[aria-label="Copy message"]'));
    assert.ok(saved!.querySelector('button[aria-label="Edit message"]'));
    assert.ok(saved!.querySelector('button[aria-label="Branch from here"]'));

    assert.ok(unsaved!.querySelector('button[aria-label="Copy message"]'));
    assert.equal(unsaved!.querySelector('button[aria-label="Edit message"]'), null);
    assert.equal(unsaved!.querySelector('button[aria-label="Branch from here"]'), null);

    await click(saved!.querySelector('button[aria-label="Copy message"]'));
    await click(unsaved!.querySelector('button[aria-label="Copy message"]'));
    assert.deepEqual(copiedTexts, ['Saved prompt', 'Unsaved prompt']);

    copiedTexts = [];
    mountEntries(items, { readOnly: true });
    const [roSaved] = [...host.querySelectorAll('.msg-user-wrap')];
    assert.ok(roSaved!.querySelector('button[aria-label="Copy message"]'));
    assert.equal(roSaved!.querySelector('button[aria-label="Edit message"]'), null);
    assert.equal(roSaved!.querySelector('button[aria-label="Branch from here"]'), null);

    await click(roSaved!.querySelector('button[aria-label="Copy message"]'));
    assert.deepEqual(copiedTexts, ['Saved prompt']);
  });
});

describe('ChatPane header export menu', () => {
  const mountChatPane = (isDraft = false) =>
    render(createElement(ChatPane, { isDraft, navOpen: true, onToggleNav: () => {} }));

  it('renders Export button for non-draft chats and disables it when items is empty', () => {
    useStore.setState({
      activeId: 'c1',
      chatId: 'c1',
      chats: [makeChat('c1', 'Empty Chat')],
      items: [],
      remainingOlder: 0,
    });
    mountChatPane(false);

    const exportBtn = host.querySelector('button.chat-export[aria-label="Export conversation"]') as HTMLButtonElement;
    assert.ok(exportBtn, 'export button renders in header');
    assert.equal(exportBtn.disabled, true, 'disabled when transcript has no items');

    // Draft mode does not show the export button.
    mountChatPane(true);
    assert.equal(host.querySelector('button.chat-export'), null);
  });

  it('opens PopoverMenu with Download and Copy options on click', async () => {
    useStore.setState({
      activeId: 'c1',
      chatId: 'c1',
      chats: [makeChat('c1', 'Design Review')],
      items: [
        { type: 'message', message: { id: 'u-1', role: 'user', text: 'Hello' } },
        { type: 'message', message: { id: 'a-1', role: 'assistant', text: 'Hi there!' } },
      ],
      remainingOlder: 0,
    });
    mountChatPane(false);

    const exportBtn = host.querySelector('button.chat-export[aria-label="Export conversation"]') as HTMLButtonElement;
    assert.equal(exportBtn.disabled, false);
    assert.equal(exportBtn.getAttribute('aria-expanded'), 'false');

    await click(exportBtn);
    assert.equal(exportBtn.getAttribute('aria-expanded'), 'true');

    const menu = w.document.body.querySelector('.menu-list-floating[role="menu"]');
    assert.ok(menu, 'PopoverMenu portals into document.body');
    const labels = [...menu!.querySelectorAll('button[role="menuitem"]')].map((b) => b.textContent?.trim());
    assert.deepEqual(labels, ['Download Markdown (.md)', 'Copy as Markdown']);
  });

  it('fetches older pages when remainingOlder > 0 and downloads the full conversation Markdown', async () => {
    const pageCalls: [string, number, number][] = [];
    api.transcriptPage = async (id: string, offset: number, limit: number) => {
      pageCalls.push([id, offset, limit]);
      return {
        items: [
          { type: 'message', message: { id: 'u-0', role: 'user', text: 'Earlier question' } },
          { type: 'message', message: { id: 'a-0', role: 'assistant', text: 'Earlier answer' } },
        ],
        total: 4,
      };
    };

    useStore.setState({
      activeId: 'c1',
      chatId: 'c1',
      chats: [makeChat('c1', 'Paginated Session')],
      items: [
        { type: 'message', message: { id: 'u-1', role: 'user', text: 'Later question' } },
        { type: 'message', message: { id: 'a-1', role: 'assistant', text: 'Later answer' } },
      ],
      remainingOlder: 2,
    });
    mountChatPane(false);

    await click(host.querySelector('button.chat-export'));
    const downloadItem = [...w.document.body.querySelectorAll('button[role="menuitem"]')].find(
      (b) => b.textContent?.trim() === 'Download Markdown (.md)',
    )!;
    await click(downloadItem);

    assert.deepEqual(pageCalls, [['c1', 0, 2]]);
    assert.equal(downloads.length, 1);
    assert.equal(downloads[0]!.filename, 'paginated-session.md');
    const md = await downloads[0]!.blob!.text();
    assert.ok(md.includes('# Paginated Session'));
    assert.ok(md.includes('Earlier question'));
    assert.ok(md.includes('Earlier answer'));
    assert.ok(md.includes('Later question'));
    assert.ok(md.includes('Later answer'));
    assert.ok(md.indexOf('Earlier question') < md.indexOf('Later question'));
    assert.deepEqual(revokedUrls, [downloads[0]!.href]);
  });

  it('copies formatted conversation Markdown to clipboard', async () => {
    useStore.setState({
      activeId: 'c1',
      chatId: 'c1',
      chats: [makeChat('c1', 'Quick Chat')],
      items: [
        { type: 'message', message: { id: 'u-1', role: 'user', text: 'Ping' } },
        { type: 'message', message: { id: 'a-1', role: 'assistant', text: 'Pong' } },
      ],
      remainingOlder: 0,
    });
    mountChatPane(false);

    const exportBtn = host.querySelector('button.chat-export') as HTMLButtonElement;
    await click(exportBtn);
    const copyItem = [...w.document.body.querySelectorAll('button[role="menuitem"]')].find(
      (b) => b.textContent?.trim() === 'Copy as Markdown',
    )!;
    await click(copyItem);

    assert.equal(copiedTexts.length, 1);
    assert.ok(copiedTexts[0]!.includes('# Quick Chat'));
    assert.ok(copiedTexts[0]!.includes('## User\n\nPing'));
    assert.ok(copiedTexts[0]!.includes('## Assistant\n\nPong'));
    assert.equal(exportBtn.classList.contains('is-copied'), true);
    assert.equal(w.document.body.querySelector('.menu-list-floating[role="menu"]'), null);
  });
});
