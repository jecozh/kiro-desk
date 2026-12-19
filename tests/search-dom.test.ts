// Sidebar rows are links, so their onOpen only marks the chat as loading. Search results are
// buttons: without a navigate the spinner was raised and nothing ever opened.

import { describe, it, before, beforeEach, after } from 'node:test';
import assert from 'node:assert/strict';
import type { ChatSummary } from '@kiro-desk/shared';
import { installDomGlobals } from './helpers.js';

type Any = any;

let createElement: Any;
let act: Any;
let createRoot: Any;
let SearchModal: Any;
let sessionController: Any;
let useStore: Any;
let host: HTMLElement;
let w: Any;
let root: Any;

const navigated: string[] = [];

const chats = [
  { chatId: 'chat-alpha', title: 'Alpha', agentId: 'kiro-desk', updatedAt: new Date().toISOString() },
  { chatId: 'chat-tailoring', title: 'Tailoring', agentId: 'kiro-desk' },
] as unknown as ChatSummary[];

const results = () => [...w.document.body.querySelectorAll('.search-result')] as HTMLElement[];

before(async () => {
  ({ window: w, host, react: { createElement, act } } = await installDomGlobals());
  ({ createRoot } = await import('react-dom/client'));
  ({ SearchModal } = await import('../web/src/components/sessions/SearchModal.js'));
  ({ sessionController } = await import('../web/src/state/sessionController.js'));
  ({ useStore } = await import('../web/src/state/store.js'));
});

beforeEach(() => {
  navigated.length = 0;
  sessionController.attach({ navigate: (p: string) => navigated.push(p), onLock: () => {} });
  useStore.setState({ activeId: null, loadingChatId: null });
});

after(() => {
  act(() => root?.unmount());
});

describe('opening a chat from the search palette', () => {
  const mount = (onOpen: (id: string) => void = () => {}, onClose: () => void = () => {}) =>
    act(() => {
      root?.unmount();
      root = createRoot(host);
      root.render(createElement(SearchModal, { sessions: chats, onOpen, onClose }));
    });

  it('navigates to the chosen chat, not just marks it loading', () => {
    mount();
    const hit = results().find((b) => b.textContent?.includes('Tailoring'));
    assert.ok(hit, 'the palette lists the chat');
    act(() => hit.click());
    assert.deepEqual(navigated, ['/c/chat-tailoring'], 'the route has to change');
  });

  it('still tells the parent, so the mobile drawer closes and the row shows a spinner', () => {
    const opened: string[] = [];
    let closed = 0;
    mount((id) => opened.push(id), () => closed++);
    const hit = results().find((b) => b.textContent?.includes('Alpha'));
    act(() => hit!.click());
    assert.deepEqual(opened, ['chat-alpha']);
    assert.equal(closed, 1, 'the palette closes');
    assert.deepEqual(navigated, ['/c/chat-alpha']);
  });

  it('shows when each chat was last active in place of its agent', () => {
    mount();
    const alpha = results().find((b) => b.textContent?.includes('Alpha'))!;
    assert.equal(alpha.querySelector('.search-result-time')?.textContent, 'Just now');
    assert.equal(results().some((b) => b.textContent?.includes('kiro-desk')), false);
  });

  it('encodes the id it puts in the path', () => {
    mount();
    const odd = [{ chatId: 'a b/c', title: 'Odd', agentId: 'kiro-desk' }] as unknown as ChatSummary[];
    act(() => {
      root?.unmount();
      root = createRoot(host);
      root.render(createElement(SearchModal, { sessions: odd, onOpen: () => {}, onClose: () => {} }));
    });
    act(() => results()[0]!.click());
    assert.deepEqual(navigated, ['/c/a%20b%2Fc']);
  });
});

describe('finding a chat by its project name in the search palette', () => {
  const proj = (projectId: string, name: string) => ({ projectId, name, cwd: `/work/${projectId}`, createdAt: '', lastUsedAt: '' });
  const inProjects = [
    { chatId: 'c1', title: 'Zebra stripes', agentId: 'kiro-desk', projectId: 'p1' },
    { chatId: 'c2', title: 'Quokka facts', agentId: 'kiro-desk', projectId: 'p2' },
    { chatId: 'c3', title: 'Yak shaving', agentId: 'kiro-desk' },
    { chatId: 'c4', title: 'Walrus lore', agentId: 'kiro-desk', projectId: 'gone' },
  ] as unknown as ChatSummary[];
  const mountIn = () =>
    act(() => {
      root?.unmount();
      root = createRoot(host);
      root.render(createElement(SearchModal, { sessions: inProjects, onOpen: () => {}, onClose: () => {} }));
    });
  const input = () => w.document.body.querySelector('.search-modal-input') as HTMLInputElement;
  const type = (text: string) =>
    act(() => {
      Object.getOwnPropertyDescriptor(w.HTMLInputElement.prototype, 'value')!.set!.call(input(), text);
      input().dispatchEvent(new w.Event('input', { bubbles: true }));
    });
  const titles = () => results().map((r) => r.querySelector('.search-result-title')?.textContent);

  beforeEach(() => {
    act(() => {
      root?.unmount();
      root = null;
    });
    useStore.setState({ projects: [proj('p1', 'Borealis'), proj('p2', 'Cassiopeia')] });
  });
  after(() => act(() => useStore.setState({ projects: [] })));

  it('shows a project\'s name beside each of its chats, and nothing for the rest', () => {
    mountIn();
    const tag = (title: string) =>
      results().find((r) => r.textContent?.includes(title))!.querySelector('.search-result-project')?.textContent ?? null;
    assert.equal(tag('Zebra'), 'Borealis');
    assert.equal(tag('Quokka'), 'Cassiopeia');
    assert.equal(tag('Yak'), null);
    assert.equal(tag('Walrus'), null, 'a project the list lacks is not named');
  });

  it('finds a chat by its project name when the title does not match', () => {
    mountIn();
    type('borealis');
    assert.deepEqual(titles(), ['Zebra stripes']);
    type('cassio');
    assert.deepEqual(titles(), ['Quokka facts']);
  });

  it('still finds by title, and a chat in an unknown project matches by title only', () => {
    mountIn();
    type('yak');
    assert.deepEqual(titles(), ['Yak shaving']);
    type('walrus');
    assert.deepEqual(titles(), ['Walrus lore']);
    type('gone');
    assert.deepEqual(titles(), [], 'the stale id is never searched');
  });

  it('opens the chat found through its project name', () => {
    mountIn();
    type('borealis');
    act(() => results()[0]!.click());
    assert.deepEqual(navigated, ['/c/c1']);
  });
});
