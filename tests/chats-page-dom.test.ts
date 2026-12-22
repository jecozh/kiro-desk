// The sidebar lists the 30 most recent chats and links to the chats page, which lists all of
// them with search, an age filter and bulk delete.

import { describe, it, before, beforeEach, after } from 'node:test';
import assert from 'node:assert/strict';
import type { ChatSummary } from '@kiro-desk/shared';
import { installDomGlobals } from './helpers.js';

type Any = any;

let createElement: Any;
let act: Any;
let createRoot: Any;
let MemoryRouter: Any;
let Sidebar: Any;
let ChatsPage: Any;
let SIDEBAR_CHATS: number;
let sessionController: Any;
let useStore: Any;
let root: Any;
let host: HTMLElement;
let w: Any;
let deleted: string[][];

const DAY = 86_400_000;
const chat = (i: number, extra: Partial<ChatSummary> = {}) =>
  ({
    chatId: `c${i}`,
    title: `chat ${i}`,
    cwd: '/work',
    createdAt: '',
    updatedAt: new Date(Date.now() - i * DAY).toISOString(),
    liveness: 'dormant',
    running: false,
    pinned: false,
    ...extra,
  }) as ChatSummary;

const render = (el: Any) =>
  act(() => {
    root.render(createElement(MemoryRouter, null, el));
  });
const click = (el: Element | null) => act(() => (el as HTMLElement).dispatchEvent(new w.MouseEvent('click', { bubbles: true })));
const buttonNamed = (text: string) =>
  [...host.querySelectorAll('button')].find((b) => b.textContent?.trim() === text) ?? null;
const filter = (label: string) => {
  click(host.querySelector('button[aria-label="Filter by age"]'));
  click([...w.document.body.querySelectorAll('.chats-age')].find((b: Any) => b.textContent === label) ?? null);
};
const titles = () => [...host.querySelectorAll('.chats-title')].map((t) => t.textContent);
const typeInto = (input: HTMLInputElement, text: string) =>
  act(() => {
    Object.getOwnPropertyDescriptor(Object.getPrototypeOf(input), 'value')!.set!.call(input, text);
    input.dispatchEvent(new w.Event('input', { bubbles: true }));
  });

before(async () => {
  ({ window: w, host, react: { createElement, act } } = await installDomGlobals(['localStorage', 'history', 'location']));
  ({ createRoot } = await import('react-dom/client'));
  ({ MemoryRouter } = await import('react-router'));
  ({ Sidebar, SIDEBAR_CHATS } = await import('../web/src/components/layout/Sidebar.js'));
  ({ ChatsPage } = await import('../web/src/components/layout/ChatsPage.js'));
  ({ sessionController } = await import('../web/src/state/sessionController.js'));
  ({ useStore } = await import('../web/src/state/store.js'));
  sessionController.deleteChats = async (ids: string[]) => {
    deleted.push(ids);
    return ids.filter((id) => id === 'c2');
  };
});

after(() => act(() => root?.unmount()));

beforeEach(() => {
  deleted = [];
  w.localStorage.clear();
  act(() => {
    root?.unmount();
    root = createRoot(host);
  });
});

describe('the sidebar list', () => {
  const sidebar = (sessions: ChatSummary[], activeId: string | null = null) =>
    render(
      createElement(Sidebar, {
        sessions,
        activeId,
        loadingId: null,
        onOpen: () => {},
        onPrefetch: () => {},
        onNew: () => {},
        onViewAll: () => {},
        onDelete: () => {},
        onRename: () => {},
        onPin: () => {},
        onLock: () => {},
      }),
    );
  const rowTitles = () => [...host.querySelectorAll('.srow-title')].map((t) => t.textContent);

  it('shows the 30 most recent chats, every pinned one, and the Chats link in the rail', () => {
    const chats = [chat(0, { pinned: true }), ...Array.from({ length: 40 }, (_, i) => chat(i + 1))];
    sidebar(chats);
    assert.equal(rowTitles().length, 1 + SIDEBAR_CHATS);
    assert.equal(SIDEBAR_CHATS, 30);
    const link = host.querySelector('nav.sidebar-nav a[aria-label="Chats"]') as HTMLAnchorElement;
    assert.equal(link.getAttribute('aria-label'), 'Chats');
    assert.equal(link.getAttribute('title'), 'Chats');
    assert.equal(link.getAttribute('href'), '/chats');
    assert.ok(link.querySelector('svg'), 'an SVG icon');
    assert.equal(host.querySelector('a.sidebar-viewall'), null, 'the lower View all link moved to the rail');
  });

  it('keeps the open chat listed when it is older than the ones shown', () => {
    sidebar(Array.from({ length: 40 }, (_, i) => chat(i)), 'c35');
    assert.ok(rowTitles().includes('chat 35'));
    assert.equal(rowTitles().length, SIDEBAR_CHATS + 1);
  });
});

describe('the chats page', () => {
  const chats = [chat(0, { title: 'Plotting FFT', running: true }), chat(2, { title: 'Pygame fonts' }), chat(10, { title: 'Old notes', cwd: '/home/fft' }), chat(40, { title: 'Ancient' })];
  const page = () => render(createElement(ChatsPage, { chats, navOpen: false, onToggleNav: () => {}, onNew: () => {} }));

  it('lists every chat, newest first, with when it was last active', () => {
    page();
    assert.deepEqual(titles(), ['Plotting FFT', 'Pygame fonts', 'Old notes', 'Ancient']);
    assert.equal(host.querySelector('.chats-time')?.textContent, 'Just now');
    assert.equal(host.querySelectorAll('.chats-running').length, 1);
  });

  it('filters by title or folder, and by how long the chat has been idle', () => {
    page();
    assert.equal(host.querySelector('.chats-heading')?.textContent, 'Chats');
    click(host.querySelector('button[aria-label="Search chats"]'));
    typeInto(host.querySelector('.chats-search input') as HTMLInputElement, 'fft');
    assert.equal(host.querySelector('.chats-heading')?.textContent, 'Chats', 'the heading stays while searching');
    assert.deepEqual(titles(), ['Plotting FFT', 'Old notes'], 'the folder matches too');
    click(host.querySelector('button[aria-label="Close search"]'));
    assert.equal(titles().length, 4, 'closing the search clears it');
    filter('Idle a week or more');
    assert.deepEqual(titles(), ['Old notes', 'Ancient']);
    assert.ok(host.querySelector('button[aria-label="Filter by age"]')?.classList.contains('is-on'));
  });

  it('marks the chosen filter in a menu with a check icon, not only a colour', () => {
    page();
    click(host.querySelector('button[aria-label="Filter by age"]'));
    const items = [...w.document.body.querySelectorAll('.menu-list .chats-age')] as HTMLElement[];
    assert.equal(items.length, 4);
    const checked = items.filter((i) => i.getAttribute('aria-checked') === 'true');
    assert.deepEqual(checked.map((i) => i.textContent), ['Any time']);
    assert.ok(checked[0]!.querySelector('svg'), 'the chosen row carries the check');
    assert.equal(items.filter((i) => i.querySelector('svg')).length, 1, 'and no other row does');
  });

  it('keeps Delete in a fixed slot, so showing it does not move the buttons beside it', () => {
    page();
    click(buttonNamed('Select'));
    const slot = host.querySelector('.chats-delete-slot');
    assert.ok(slot, 'the slot is there before anything is picked');
    assert.equal(slot.children.length, 0);
    click(host.querySelectorAll('button.chats-row')[0]!);
    assert.equal(host.querySelector('.chats-delete-slot')?.textContent, 'Delete');
    assert.equal(host.querySelector('.chats-delete-slot'), slot, 'the same element, so it did not remount the row');
  });

  it('fades its scrollbar like the sidebar, and draws a line under the header once scrolled', () => {
    page();
    const scroller = host.querySelector('.chats-scroll') as HTMLElement;
    assert.ok(scroller.classList.contains('fade-scroll'));
    assert.ok(scroller.contains(host.querySelector('.chats-head')), 'the header sticks inside the scroller');
    scroller.scrollTop = 120;
    act(() => scroller.dispatchEvent(new w.Event('scroll', { bubbles: true })));
    assert.ok(scroller.classList.contains('is-scrolling'));
    assert.ok(host.querySelector('.chats-head')?.classList.contains('is-scrolled'));
  });

  it('selects chats and deletes them after confirming, keeping failures selected', async () => {
    page();
    click(buttonNamed('Select'));
    const rows = () => [...host.querySelectorAll('button.chats-row')];
    click(rows()[1]!);
    click(rows()[2]!);
    assert.equal(host.querySelector('.chats-count')?.textContent, '2 selected');
    click(buttonNamed('Delete'));
    assert.match(w.document.body.querySelector('.confirm-modal')?.getAttribute('aria-label') ?? '', /Delete 2 chats/);
    await act(async () => {
      [...w.document.body.querySelectorAll('.confirm-modal button')].find((b: Any) => b.textContent === 'Delete')!.click();
    });
    assert.deepEqual(deleted, [['c2', 'c10']]);
    assert.match(host.querySelector('.chats-error')?.textContent ?? '', /1 of 2/);
    assert.equal(host.querySelector('.chats-count')?.textContent, '1 selected');
  });

  it('deletes only selected chats still listed, when the list changes under a selection', async () => {
    page();
    click(buttonNamed('Select'));
    const rows = () => [...host.querySelectorAll('button.chats-row')];
    click(rows()[1]!);
    click(rows()[3]!);
    // c2 is deleted from another tab, so the next list no longer has it.
    render(createElement(ChatsPage, { chats: chats.filter((c) => c.chatId !== 'c2'), navOpen: false, onToggleNav: () => {}, onNew: () => {} }));
    assert.equal(host.querySelector('.chats-count')?.textContent, '1 selected');
    click(buttonNamed('Delete'));
    await act(async () => {
      [...w.document.body.querySelectorAll('.confirm-modal button')].find((b: Any) => b.textContent === 'Delete')!.click();
    });
    assert.deepEqual(deleted, [['c40']]);
  });

  it('selects every listed chat at once, and only those', () => {
    page();
    filter('Idle a month or more');
    click(buttonNamed('Select'));
    click(buttonNamed('Select all'));
    assert.equal(host.querySelector('.chats-count')?.textContent, '1 selected');
    click(buttonNamed('Clear selection'));
    assert.equal(host.querySelector('.chats-count')?.textContent, '0 selected');
    assert.equal(buttonNamed('Delete'), null, 'Delete shows only once something is selected');
    click(host.querySelector('button[aria-label="Stop selecting"]'));
    assert.ok(buttonNamed('Select'), 'the normal header is back');
  });
});

describe('the chats page project filter', () => {
  const proj = (projectId: string, name: string) => ({ projectId, name, cwd: `/work/${projectId}`, createdAt: '', lastUsedAt: '' });
  const chats = [
    chat(0, { title: 'Plot the spectrum', projectId: 'p1' }),
    chat(1, { title: 'Fix the parser', projectId: 'p2' }),
    chat(2, { title: 'Loose notes' }),
    chat(3, { title: 'Orphaned work', projectId: 'gone' }),
  ];
  const page = () => render(createElement(ChatsPage, { chats, navOpen: false, onToggleNav: () => {}, onNew: () => {} }));
  const filterButton = () => host.querySelector('button[aria-label="Filter by project"]') as HTMLButtonElement;
  const menuOptions = () => [...w.document.body.querySelectorAll('.chats-age')] as HTMLElement[];
  const pickProject = (label: string) => {
    click(filterButton());
    click(menuOptions().find((b) => b.textContent === label) ?? null);
  };
  const tags = () => [...host.querySelectorAll('.chats-project')].map((t) => t.textContent);

  beforeEach(() => {
    act(() => {
      useStore.setState({ projects: [proj('p1', 'Alpha'), proj('p2', 'Beta')], projectsLoaded: true });
    });
  });
  after(() => act(() => useStore.setState({ projects: [] })));

  it('is disabled while there are no projects', () => {
    act(() => useStore.setState({ projects: [] }));
    page();
    assert.equal(filterButton().disabled, true);
  });

  it('offers All projects, each project, and Scratch, with All checked to begin with', () => {
    page();
    click(filterButton());
    assert.deepEqual(menuOptions().map((b) => b.textContent), ['All projects', 'Alpha', 'Beta', 'Scratch']);
    assert.deepEqual(menuOptions().map((b) => b.getAttribute('aria-checked')), ['true', 'false', 'false', 'false']);
    assert.equal(filterButton().getAttribute('aria-haspopup'), 'menu');
  });

  it('lists every chat by default and tags those whose project is known', () => {
    page();
    assert.deepEqual(titles(), ['Plot the spectrum', 'Fix the parser', 'Loose notes', 'Orphaned work']);
    assert.deepEqual(tags(), ['Alpha', 'Beta'], 'an unknown project gets no tag');
    assert.ok(!filterButton().classList.contains('is-on'));
  });

  it('shows only a project\'s chats when it is chosen', () => {
    page();
    pickProject('Alpha');
    assert.deepEqual(titles(), ['Plot the spectrum']);
    assert.ok(filterButton().classList.contains('is-on'));
    assert.equal(filterButton().title, 'Alpha');
    click(filterButton());
    assert.deepEqual(menuOptions().map((b) => b.getAttribute('aria-checked')), ['false', 'true', 'false', 'false']);
  });

  it('Scratch lists chats with no project and chats whose project is unknown', () => {
    page();
    pickProject('Scratch');
    assert.deepEqual(titles(), ['Loose notes', 'Orphaned work']);
    assert.equal(filterButton().title, 'Scratch');
  });

  it('All projects clears the filter again', () => {
    page();
    pickProject('Beta');
    assert.deepEqual(titles(), ['Fix the parser']);
    pickProject('All projects');
    assert.equal(titles().length, 4);
    assert.ok(!filterButton().classList.contains('is-on'));
  });

  it('text search matches a project\'s name as well as the title and folder', () => {
    page();
    click(host.querySelector('button[aria-label="Search chats"]'));
    typeInto(host.querySelector('.chats-search input') as HTMLInputElement, 'alpha');
    assert.deepEqual(titles(), ['Plot the spectrum'], 'no title or folder says alpha; the project does');
    typeInto(host.querySelector('.chats-search input') as HTMLInputElement, 'beta parser');
    assert.deepEqual(titles(), ['Fix the parser'], 'every word has to match somewhere');
  });

  it('combines the project filter with the search and the age filter', () => {
    page();
    pickProject('Alpha');
    click(host.querySelector('button[aria-label="Search chats"]'));
    typeInto(host.querySelector('.chats-search input') as HTMLInputElement, 'parser');
    assert.deepEqual(titles(), [], 'the parser chat is in another project');
    assert.equal(host.querySelector('.chats-empty')?.textContent, 'No chats match.');
    typeInto(host.querySelector('.chats-search input') as HTMLInputElement, 'plot');
    assert.deepEqual(titles(), ['Plot the spectrum']);
    filter('Idle a week or more');
    assert.deepEqual(titles(), [], 'chat 0 is active today');
  });

  it('falls back to every chat when the filtered project is deleted', () => {
    page();
    pickProject('Alpha');
    assert.deepEqual(titles(), ['Plot the spectrum']);
    act(() => useStore.getState().removeProject('p1'));
    assert.equal(titles().length, 4);
    assert.ok(!filterButton().classList.contains('is-on'));
  });
});
