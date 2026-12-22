// Phase 2 shell: where Settings and the theme item live in the sidebar, the draft greeting,
// and the composer's hooks. jsdom applies no stylesheet and measures nothing, so this proves
// markup and wiring, not layout. Heights, edges and paint are checked in a real browser.

import { describe, it, before, beforeEach, afterEach, after } from 'node:test';
import assert from 'node:assert/strict';
import type { ChatSummary } from '@kiro-desk/shared';
import { installDomGlobals } from './helpers.js';

type Any = any;

let createElement: Any;
let act: Any;
let createRoot: Any;
let MemoryRouter: Any;
let Sidebar: Any;
let ChatPane: Any;
let Composer: Any;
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

const sidebar = (sessions: ChatSummary[] = []) =>
  act(() => {
    root.render(
      createElement(
        MemoryRouter,
        null,
        createElement(Sidebar, {
          sessions,
          activeId: null,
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
      ),
    );
  });

const chat = (id: string, title: string): ChatSummary => ({
  chatId: id,
  title,
  cwd: '/w',
  createdAt: '2025-01-01T00:00:00Z',
  updatedAt: '2025-01-01T00:00:00Z',
  liveness: 'dormant',
  running: false,
  pinned: false,
});

before(async () => {
  ({ window: w, host, react: { createElement, act } } = await installDomGlobals([
    'localStorage', 'history', 'location', 'File', 'FileReader',
  ]));
  ({ createRoot } = await import('react-dom/client'));
  ({ MemoryRouter } = await import('react-router'));
  ({ Sidebar } = await import('../web/src/components/layout/Sidebar.js'));
  ({ ChatPane } = await import('../web/src/components/layout/ChatPane.js'));
  ({ Composer } = await import('../web/src/components/chat/Composer.js'));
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
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
});

describe('sidebar footer', () => {
  it('holds Settings and the theme item in the rail foot, outside the nav and outside the scrolling list', () => {
    sidebar([chat('a', 'First'), chat('b', 'Second')]);
    const foot = host.querySelector('.sidebar-foot')!;
    assert.ok(foot, 'the rail footer renders');
    assert.ok(host.querySelector('.sidebar-rail')!.contains(foot), 'the footer is part of the rail');
    assert.equal(foot.closest('.sidebar-scroll'), null, 'the footer is not inside the scrolling list');
    assert.equal(host.querySelector('.sidebar-scroll')!.contains(foot), false);
    assert.deepEqual(
      [...foot.querySelectorAll('button')].map((b) => b.getAttribute('aria-label')),
      ['Settings', foot.querySelector('.theme-toggle')!.getAttribute('aria-label')],
    );
    assert.match(foot.querySelector('.theme-toggle')!.getAttribute('aria-label')!, /^(Light|Dark) mode$/);
    assert.equal(foot.querySelector('.theme-toggle')!.textContent?.trim(), '', 'the rail theme toggle is icon-only');

    const nav = host.querySelector('nav.sidebar-nav')!;
    assert.equal(nav.querySelector('.theme-toggle'), null, 'the theme item left the nav');
    assert.ok(
      ![...nav.querySelectorAll('button')].some((b) => b.getAttribute('aria-label') === 'Settings'),
      'Settings left the nav',
    );
    assert.deepEqual(
      [...nav.querySelectorAll('button')].map((b) => b.getAttribute('aria-label')),
      ['Search'],
    );
    assert.equal(host.querySelectorAll('.theme-toggle').length, 1, 'the theme item appears exactly once');
  });

  it('opens the Settings dialog from the footer', async () => {
    const original = { settings: api.settings, models: api.models, agents: api.agents };
    Object.assign(api, {
      settings: async () => ({
        defaultAgentId: 'kiro-desk',
        server: { version: '1', kiroVersion: 'k', kiroBin: '/k', host: 'h', port: 1, authEnabled: true, fileRoot: '/', defaultCwd: '/w', dataDir: '/d', configFile: '/c', maxLiveSessions: 6, liveSessions: 0, uptimeMs: 1000 },
      }),
      models: async () => ({ models: [] }),
      agents: async () => ({ agents: [], defaultAgentId: 'kiro-desk' }),
    });
    try {
      sidebar();
      assert.equal(w.document.querySelector('.settings-modal'), null);
      const settings = [...host.querySelectorAll('.sidebar-foot button')].find(
        (b) => b.getAttribute('aria-label') === 'Settings',
      )!;
      await act(async () => {
        settings.dispatchEvent(new w.MouseEvent('click', { bubbles: true }));
      });
      assert.ok(w.document.querySelector('.settings-modal'), 'the modal is open');
    } finally {
      Object.assign(api, original);
    }
  });

  it('keeps the brand in the header and the chat list as the only thing that scrolls', () => {
    sidebar([chat('a', 'First')]);
    const aside = host.querySelector('aside.sidebar')!;
    const scroll = host.querySelector('.sidebar-scroll')!;
    assert.equal(aside.querySelector('.sidebar-head .brand-logo') !== null, true);
    assert.ok(aside.querySelector('.sidebar-rail'), 'the rail sits beside the list column');
    assert.equal(scroll.contains(aside.querySelector('.sidebar-rail')), false, 'the rail does not scroll');
    assert.ok(scroll.querySelector('button.sidebar-new'), 'New chat heads the list column');
    assert.ok(scroll.querySelector('.srow'), 'chats scroll');
  });
});

describe('draft screen', () => {
  const draft = () => {
    useStore.getState().newChatId();
    act(() => {
      root.render(createElement(ChatPane, { isDraft: true, navOpen: true, onToggleNav: () => {} }));
    });
  };

  beforeEach(() => {
    useStore.getState().clearActive();
    useStore.setState({ projects: [], projectsLoaded: true, draftProjectId: null, loadingChatId: null });
  });

  it('greets with a question instead of the wordmark, under the logo', () => {
    draft();
    const hero = host.querySelector('.draft-hero')!;
    assert.ok(hero.querySelector('img.draft-logo'), 'the logo mark is there');
    const title = hero.querySelector('h1.draft-title')!;
    assert.equal(title.textContent, 'What are you working on?');
    assert.equal(
      hero.firstElementChild!.className,
      'draft-logo',
      'the logo comes first, the heading below it',
    );
  });

  it('keeps the project row between the greeting and the composer', () => {
    draft();
    const order = [...host.querySelector('.chat-draft')!.children].map((e) => e.className);
    assert.deepEqual(order, ['draft-hero', 'draft-project', 'composer-wrap']);
  });
});

describe('composer', () => {
  const mount = (props: Record<string, unknown> = {}) =>
    act(() => {
      root.render(
        createElement(Composer, { chatId: 'c0ffee00-0000-4000-8000-000000000000', connStatus: 'connected', ...props }),
      );
    });

  beforeEach(() => {
    useStore.getState().clearActive();
  });

  it('keeps its labels, ids and the textarea', () => {
    mount({ draft: true });
    assert.ok(host.querySelector('button[aria-label="Add photos and files"]'));
    assert.ok(host.querySelector('button[aria-label="Send"].composer-send'));
    const input = host.querySelector('.composer-box > textarea.composer-input') as HTMLTextAreaElement;
    assert.ok(input, 'the textarea is inside the card');
    assert.equal(
      input.getAttribute('placeholder'),
      'Write a message… type @ for files and folders',
    );
    assert.ok(host.querySelector('.composer-box .composer-actions .composer-actions-right'));
  });

  it('turns the send button into Stop while a turn runs', () => {
    useStore.setState({
      observability: { turnStatus: 'running', contextUsagePercentage: 0, compacting: false },
    });
    mount();
    assert.ok(host.querySelector('button[aria-label="Stop"].composer-stop'));
    assert.equal(host.querySelector('button[aria-label="Send"]'), null);
    useStore.getState().clearActive();
  });

  it('shows attachments inside the card, above the textarea, with an SVG icon and a remove button', () => {
    mount({ draft: true });
    const input = host.querySelector('input[type="file"]') as HTMLInputElement;
    const file = new w.File(['hi'], 'notes.txt', { type: 'text/plain' });
    Object.defineProperty(input, 'files', { value: [file], configurable: true });
    act(() => {
      input.dispatchEvent(new w.Event('change', { bubbles: true }));
    });
    const box = host.querySelector('.composer-box')!;
    const strip = box.querySelector('.composer-attachments')!;
    assert.ok(strip, 'the strip is inside .composer-box');
    assert.equal(box.firstElementChild, strip, 'and it comes before the textarea');
    assert.ok(strip.querySelector('svg.composer-att-file-icon'), 'an SVG file icon, no emoji');
    assert.equal(strip.textContent!.includes('📄'), false);
    const remove = strip.querySelector('button[aria-label="Remove notes.txt"]') as HTMLElement;
    assert.ok(remove.querySelector('svg'), 'the remove button draws an SVG cross');
    click(remove);
    assert.equal(host.querySelector('.composer-attachments'), null);
  });
});
