// The sidebar's project groups: which chats each section lists, the per-project controls, and
// what a failed rename or delete shows. Rendered in jsdom, so this proves wiring, not layout.
// The last group runs a delete through the real store and a real SessionController whose api
// is a stub.

import { describe, it, before, beforeEach, after } from 'node:test';
import assert from 'node:assert/strict';
import type { ChatSummary, ProjectSummary } from '@kiro-desk/shared';
import { installDomGlobals } from './helpers.js';

type Any = any;

let createElement: Any;
let act: Any;
let createRoot: Any;
let MemoryRouter: Any;
let Sidebar: Any;
let SessionController: Any;
let useStore: Any;
let root: Any;
let host: HTMLElement;
let w: Any;
const calls: string[] = [];

const now = new Date().toISOString();
const chat = (chatId: string, title: string, extra: Partial<ChatSummary> = {}) =>
  ({
    chatId,
    title,
    cwd: '/tmp',
    createdAt: '',
    updatedAt: now,
    liveness: 'dormant',
    running: false,
    pinned: false,
    ...extra,
  }) as ChatSummary;
const proj = (projectId: string, name: string): ProjectSummary => ({
  projectId,
  name,
  cwd: `/work/${name.toLowerCase()}`,
  createdAt: '',
  lastUsedAt: '',
});

const projects = [proj('p1', 'Alpha'), proj('p2', 'Beta')];
const sessions = [
  chat('a1', 'alpha one', { projectId: 'p1' }),
  chat('a2', 'alpha two', { projectId: 'p1' }),
  chat('a3', 'alpha pinned', { projectId: 'p1', pinned: true }),
  chat('b1', 'beta one', { projectId: 'p2' }),
  chat('s1', 'scratch plain'),
  chat('s2', 'scratch orphan', { projectId: 'gone' }),
];

const sectionNames = () =>
  [...host.querySelectorAll('.sidebar-section')].map((el) => el.getAttribute('aria-label'));
const rowsIn = (name: string) =>
  [...host.querySelectorAll(`.sidebar-section[aria-label="${name}"] .srow-title`)].map((t) => t.textContent);
const allRowTitles = () => [...host.querySelectorAll('.srow-title')].map((t) => t.textContent);
const projectSection = (name: string) =>
  host.querySelector(`.sidebar-section.sproj[aria-label="${name}"]`) as HTMLElement;
const byLabel = (scope: ParentNode, label: string) => scope.querySelector(`[aria-label="${label}"]`) as HTMLElement;
const floatingMenu = () => w.document.body.querySelector('.menu-list-floating') as HTMLElement | null;
const menuItem = (text: string) =>
  [...(floatingMenu()?.querySelectorAll('.menu-item') ?? [])].find((b) => b.textContent === text) as HTMLElement;
const alertEl = () => host.querySelector('[role="alert"]') as HTMLElement | null;
const confirmDialog = () => w.document.body.querySelector('.confirm-modal') as HTMLElement | null;
const confirmButton = (text: string) =>
  [...(confirmDialog()?.querySelectorAll('button') ?? [])].find((b) => b.textContent === text) as HTMLElement;

const click = (el: Element) =>
  act(() => {
    el.dispatchEvent(new w.MouseEvent('click', { bubbles: true }));
  });
const clickAsync = (el: Element) =>
  act(async () => {
    el.dispatchEvent(new w.MouseEvent('click', { bubbles: true }));
  });
const typeInto = (input: HTMLInputElement, text: string) =>
  act(() => {
    Object.getOwnPropertyDescriptor(w.HTMLInputElement.prototype, 'value')!.set!.call(input, text);
    input.dispatchEvent(new w.Event('input', { bubbles: true }));
  });
const keyAsync = (el: Element, key: string) =>
  act(async () => {
    el.dispatchEvent(new w.KeyboardEvent('keydown', { key, bubbles: true }));
  });
/** Polls to a deadline inside act, so a settled promise's state update is flushed before each check. */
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

interface Handlers {
  onRenameProject?: (id: string, name: string) => Promise<void>;
  onDeleteProject?: (id: string) => Promise<void>;
}
const props = (over: Record<string, unknown> = {}) => ({
  sessions,
  projects,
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
  onNewInProject: (id: string) => calls.push(`new-in:${id}`),
  onRenameProject: async (id: string, name: string) => void calls.push(`rename:${id}:${name}`),
  onDeleteProject: async (id: string) => void calls.push(`delete:${id}`),
  ...over,
});
const mount = (over: Record<string, unknown> = {}) =>
  act(() => {
    root.render(createElement(MemoryRouter, null, createElement(Sidebar, props(over) as Handlers)));
  });

before(async () => {
  ({ window: w, host, react: { createElement, act } } = await installDomGlobals(['localStorage', 'history', 'location']));
  ({ createRoot } = await import('react-dom/client'));
  ({ MemoryRouter } = await import('react-router'));
  ({ Sidebar } = await import('../web/src/components/layout/Sidebar.js'));
  ({ SessionController } = await import('../web/src/state/sessionController.js'));
  ({ useStore } = await import('../web/src/state/store.js'));
});

after(() => {
  act(() => root?.unmount());
});

beforeEach(() => {
  calls.length = 0;
  w.localStorage.clear();
  act(() => {
    root?.unmount();
    root = createRoot(host);
  });
});

describe('project groups in the sidebar', () => {
  it('lists each project with its own chats, pinned ones apart, and the rest under Scratch', () => {
    mount();
    assert.deepEqual(sectionNames(), ['Pinned', 'Alpha', 'Beta', 'Scratch']);
    assert.deepEqual(rowsIn('Pinned'), ['alpha pinned']);
    assert.deepEqual(rowsIn('Alpha'), ['alpha one', 'alpha two']);
    assert.deepEqual(rowsIn('Beta'), ['beta one']);
    assert.deepEqual(rowsIn('Scratch'), ['scratch plain', 'scratch orphan']);
  });

  it('puts chats with no projectId, or one the list does not know, under Scratch', () => {
    mount();
    assert.deepEqual(rowsIn('Scratch'), ['scratch plain', 'scratch orphan']);
    assert.ok(!rowsIn('Alpha').includes('scratch orphan'));
    assert.ok(!rowsIn('Beta').includes('scratch orphan'));
  });

  it('keeps an orphaned chat in Scratch before the project list has loaded', () => {
    mount({ projects: [] });
    assert.deepEqual(allRowTitles().sort(), sessions.map((s) => s.title).sort());
    assert.equal(host.querySelectorAll('.sproj').length, 0);
  });

  it('shows a pinned chat once, in Pinned, even though it belongs to a project', () => {
    mount();
    assert.equal(allRowTitles().filter((t) => t === 'alpha pinned').length, 1);
    assert.deepEqual(rowsIn('Pinned'), ['alpha pinned']);
    assert.ok(!rowsIn('Alpha').includes('alpha pinned'));
    assert.equal(allRowTitles().length, sessions.length, 'every chat is listed exactly once');
  });

  it('counts only the chats listed in the project, and explains an empty one', () => {
    mount({ projects: [...projects, proj('p3', 'Empty'), proj('p4', 'Pins')], sessions: [...sessions, chat('x1', 'only pinned', { projectId: 'p4', pinned: true })] });
    assert.equal(projectSection('Alpha').querySelector('.sproj-count')?.textContent, '2');
    assert.equal(projectSection('Empty').querySelector('.sproj-empty')?.textContent, 'No chats yet');
    assert.equal(projectSection('Pins').querySelector('.sproj-empty')?.textContent, 'Chats are pinned above');
  });

  it('with no projects there are no project sections, just the plain Chats list and a hint', () => {
    mount({ projects: [] });
    assert.equal(host.querySelectorAll('.sproj').length, 0);
    assert.deepEqual(sectionNames(), ['Pinned', 'Chats']);
    assert.equal(rowsIn('Chats').length, 5);
    assert.ok(!sectionNames().includes('Scratch'), 'Scratch only exists next to projects');
    assert.match(host.querySelector('.sidebar-hint')?.textContent ?? '', /Add a folder/);
    click(byLabel(host, 'Projects options'));
    assert.ok(menuItem('Add project'), 'adding one is still offered');
    act(() => {
      w.document.dispatchEvent(new w.KeyboardEvent('keydown', { key: 'Escape' }));
    });
  });

  it('folding a project hides its chats and unfolding brings them back', () => {
    mount();
    const toggle = projectSection('Alpha').querySelector('.sproj-toggle') as HTMLElement;
    assert.equal(toggle.getAttribute('aria-expanded'), 'true');
    click(toggle);
    assert.equal(toggle.getAttribute('aria-expanded'), 'false');
    assert.deepEqual(rowsIn('Alpha'), []);
    assert.deepEqual(rowsIn('Beta'), ['beta one'], 'another project is untouched');
    click(toggle);
    assert.deepEqual(rowsIn('Alpha'), ['alpha one', 'alpha two']);
  });

  it('unfolds the project of the chat that becomes active', () => {
    mount();
    click(projectSection('Alpha').querySelector('.sproj-toggle')!);
    assert.deepEqual(rowsIn('Alpha'), []);
    mount({ activeId: 'a2' });
    assert.deepEqual(rowsIn('Alpha'), ['alpha one', 'alpha two']);
  });

  it('groups by date inside each project when asked', () => {
    mount();
    click(byLabel(host, 'Projects options'));
    click(menuItem('Group chats by date'));
    assert.deepEqual(rowsIn('Today').length > 0, true);
    assert.ok(projectSection('Alpha'), 'the project section is still there');
    const alpha = [...projectSection('Alpha').querySelectorAll('.srow-title')].map((t) => t.textContent);
    assert.deepEqual(alpha, ['alpha one', 'alpha two']);
  });
});

describe('project controls', () => {
  it('puts New chat in this project in the project ⋮ menu and keeps the plus off the header', () => {
    mount();
    const actions = [...projectSection('Alpha').querySelectorAll('.sproj-actions button')];
    assert.deepEqual(
      actions.map((b) => b.getAttribute('aria-label')),
      ['Project actions'],
      'the project header carries the ⋮ button alone',
    );
    assert.equal(
      projectSection('Alpha').querySelector('.sproj-head [aria-label^="New chat in"]'),
      null,
      'no inline plus',
    );
    click(byLabel(projectSection('Alpha'), 'Project actions'));
    click(menuItem('New chat in this project'));
    assert.deepEqual(calls, ['new-in:p1']);
    click(byLabel(projectSection('Beta'), 'Project actions'));
    click(menuItem('New chat in this project'));
    assert.deepEqual(calls, ['new-in:p1', 'new-in:p2']);
  });

  it('the menu offers New chat in this project, Project overview, Rename and Delete project, and marks its header while open', () => {
    mount();
    const section = projectSection('Alpha');
    const button = byLabel(section, 'Project actions');
    assert.equal(button.getAttribute('aria-expanded'), 'false');
    click(button);
    assert.deepEqual(
      [...floatingMenu()!.querySelectorAll('.menu-item')].map((b) => b.textContent),
      ['New chat in this project', 'Project overview', 'Rename', 'Delete project'],
    );
    assert.equal(button.getAttribute('aria-expanded'), 'true');
    assert.ok(section.querySelector('.sproj-head')!.classList.contains('is-menu-open'));
    assert.ok(projectSection('Beta').querySelector('.is-menu-open') === null);
  });

  it('Escape closes the menu and releases the header', () => {
    mount();
    click(byLabel(projectSection('Alpha'), 'Project actions'));
    act(() => {
      w.document.dispatchEvent(new w.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    });
    assert.ok(floatingMenu() === null);
    assert.ok(host.querySelector('.sproj-head.is-menu-open') === null);
  });

  it('renames through the menu and Enter', async () => {
    mount();
    click(byLabel(projectSection('Alpha'), 'Project actions'));
    click(menuItem('Rename'));
    assert.ok(floatingMenu() === null, 'choosing an item closes the menu');
    const input = byLabel(host, 'Project name') as HTMLInputElement;
    assert.equal(input.value, 'Alpha', 'starts from the current name');
    typeInto(input, '  Alpha 2  ');
    await keyAsync(input, 'Enter');
    assert.deepEqual(calls, ['rename:p1:Alpha 2']);
    assert.ok(byLabel(host, 'Project name') === null, 'the field is gone');
    assert.ok(alertEl() === null);
  });

  it('Escape in the rename field, an empty name, or the same name renames nothing', async () => {
    mount();
    const open = () => {
      click(byLabel(projectSection('Alpha'), 'Project actions'));
      click(menuItem('Rename'));
      return byLabel(host, 'Project name') as HTMLInputElement;
    };
    let input = open();
    typeInto(input, 'Changed');
    await keyAsync(input, 'Escape');
    assert.ok(byLabel(host, 'Project name') === null);

    input = open();
    typeInto(input, '   ');
    await keyAsync(input, 'Enter');
    input = open();
    await keyAsync(input, 'Enter');
    assert.deepEqual(calls, []);
  });

  it('a rejected rename shows the reason in an alert and leaves no menu open', async () => {
    mount({
      onRenameProject: async () => {
        throw new Error('A project with that name exists');
      },
    });
    click(byLabel(projectSection('Alpha'), 'Project actions'));
    click(menuItem('Rename'));
    const input = byLabel(host, 'Project name') as HTMLInputElement;
    typeInto(input, 'Beta');
    await keyAsync(input, 'Enter');
    await waitFor('the error', () => alertEl() !== null);

    assert.equal(alertEl()!.textContent, 'A project with that name exists');
    assert.ok(floatingMenu() === null, 'no stuck menu');
    assert.ok(host.querySelector('.sproj-head.is-menu-open') === null);
    assert.ok(byLabel(host, 'Project name') === null, 'no stuck rename field');
    assert.equal(byLabel(projectSection('Alpha'), 'Project actions').getAttribute('aria-expanded'), 'false');
    assert.equal(projectSection('Alpha').querySelector('.sproj-name')?.textContent, 'Alpha', 'the name is unchanged');
  });

  it('Delete project asks first, saying the chats are kept and move to Scratch', () => {
    mount();
    click(byLabel(projectSection('Alpha'), 'Project actions'));
    click(menuItem('Delete project'));
    assert.ok(floatingMenu() === null);
    const text = confirmDialog()!.textContent ?? '';
    assert.match(confirmDialog()!.getAttribute('aria-label') ?? '', /Delete project "Alpha"\?/);
    assert.match(text, /Its folder and files are not touched/);
    assert.match(text, /Its 3 chats are kept and move to Scratch\./, 'counts the pinned one too');
    assert.deepEqual(calls, [], 'nothing is deleted until confirmed');
  });

  it('says "chat is kept and moves" for one, and says nothing about chats for none', () => {
    mount({ sessions: [chat('a1', 'alpha one', { projectId: 'p1' })], projects: [...projects] });
    click(byLabel(projectSection('Alpha'), 'Project actions'));
    click(menuItem('Delete project'));
    assert.match(confirmDialog()!.textContent ?? '', /Its chat is kept and moves to Scratch\./);
    click(confirmButton('Cancel'));

    click(byLabel(projectSection('Beta'), 'Project actions'));
    click(menuItem('Delete project'));
    assert.doesNotMatch(confirmDialog()!.textContent ?? '', /Scratch/);
  });

  it('Cancel and Escape leave the project alone; Delete project confirms it', async () => {
    mount();
    click(byLabel(projectSection('Alpha'), 'Project actions'));
    click(menuItem('Delete project'));
    click(confirmButton('Cancel'));
    assert.ok(confirmDialog() === null);
    click(byLabel(projectSection('Alpha'), 'Project actions'));
    click(menuItem('Delete project'));
    act(() => {
      w.document.dispatchEvent(new w.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    });
    assert.ok(confirmDialog() === null);
    assert.deepEqual(calls, []);

    click(byLabel(projectSection('Alpha'), 'Project actions'));
    click(menuItem('Delete project'));
    await clickAsync(confirmButton('Delete project'));
    assert.deepEqual(calls, ['delete:p1']);
    assert.ok(confirmDialog() === null);
    assert.ok(alertEl() === null);
  });

  it('a rejected delete shows the reason in an alert, closes the dialog and leaves no menu', async () => {
    mount({
      onDeleteProject: async () => {
        throw new Error('Server is busy');
      },
    });
    click(byLabel(projectSection('Alpha'), 'Project actions'));
    click(menuItem('Delete project'));
    await clickAsync(confirmButton('Delete project'));
    await waitFor('the error', () => alertEl() !== null);

    assert.equal(alertEl()!.textContent, 'Server is busy');
    assert.ok(confirmDialog() === null, 'the dialog is not stuck');
    assert.ok(floatingMenu() === null);
    assert.ok(host.querySelector('.sproj-head.is-menu-open') === null);
    assert.ok(projectSection('Alpha'), 'the project is still listed');
  });

  it('a later success clears the earlier error', async () => {
    let fail = true;
    mount({
      onDeleteProject: async (id: string) => {
        if (fail) throw new Error('Server is busy');
        calls.push(`delete:${id}`);
      },
    });
    const del = async () => {
      click(byLabel(projectSection('Beta'), 'Project actions'));
      click(menuItem('Delete project'));
      await clickAsync(confirmButton('Delete project'));
    };
    await del();
    await waitFor('the error', () => alertEl() !== null);
    fail = false;
    await del();
    await waitFor('the error to clear', () => alertEl() === null);
    assert.deepEqual(calls, ['delete:p2']);
  });
});

describe('deleting a project through the store and controller', () => {
  /** What App's Shell wires: the real store feeds the sidebar, the controller does the deleting. */
  const App = (controller: Any) =>
    function Harness() {
      const chats = useStore((s: Any) => s.chats);
      const list = useStore((s: Any) => s.projects);
      return createElement(Sidebar, props({
        sessions: chats,
        projects: list,
        onDeleteProject: (id: string) => controller.deleteProject(id),
        onRenameProject: (id: string, name: string) => controller.renameProject(id, name),
      }) as Handlers);
    };

  const seed = () => {
    useStore.getState().setChats(sessions.map((s) => ({ ...s })));
    useStore.getState().setProjects(projects.map((p) => ({ ...p })));
  };
  const removeProject = async (name: string) => {
    click(byLabel(projectSection(name), 'Project actions'));
    click(menuItem('Delete project'));
    await clickAsync(confirmButton('Delete project'));
  };

  it('keeps every chat, clears its projectId and lists it under Scratch', async () => {
    const deleted: string[] = [];
    let listed = 0;
    // The follow-up list never answers, so what the sidebar shows comes from the store alone.
    const controller = new SessionController({
      api: {
        deleteProject: async (id: string) => void deleted.push(id),
        listChats: () => (listed++, new Promise(() => {})),
      } as Any,
      listCoalesceMs: 0,
    });
    act(() => {
      root.render(createElement(MemoryRouter, null, createElement(App(controller))));
    });
    act(seed);
    assert.deepEqual(rowsIn('Alpha'), ['alpha one', 'alpha two']);

    await removeProject('Alpha');
    await waitFor('the project to go', () => !projectSection('Alpha'));

    assert.deepEqual(deleted, ['p1']);
    await waitFor('the follow-up list request', () => listed === 1);
    const chats = useStore.getState().chats as ChatSummary[];
    assert.equal(chats.length, sessions.length, 'no chat was removed');
    for (const id of ['a1', 'a2', 'a3']) {
      const c = chats.find((x) => x.chatId === id)!;
      assert.ok(c, `${id} is still there`);
      assert.equal('projectId' in c, false, `${id} has no projectId`);
    }
    assert.equal(chats.find((c) => c.chatId === 'b1')!.projectId, 'p2', 'another project keeps its chats');
    assert.deepEqual(sectionNames(), ['Pinned', 'Beta', 'Scratch']);
    assert.deepEqual(rowsIn('Scratch').sort(), ['alpha one', 'alpha two', 'scratch orphan', 'scratch plain']);
    assert.deepEqual(rowsIn('Pinned'), ['alpha pinned'], 'a pinned chat stays pinned');
    assert.equal(allRowTitles().length, sessions.length);
  });

  it('keeps the project and its chats when the server refuses', async () => {
    const controller = new SessionController({
      api: { deleteProject: async () => { throw new Error('Cannot delete right now'); } } as Any,
    });
    act(() => {
      root.render(createElement(MemoryRouter, null, createElement(App(controller))));
    });
    act(seed);

    await removeProject('Alpha');
    await waitFor('the error', () => alertEl() !== null);

    assert.equal(alertEl()!.textContent, 'Cannot delete right now');
    assert.equal(useStore.getState().projects.length, 2);
    assert.deepEqual(rowsIn('Alpha'), ['alpha one', 'alpha two']);
    assert.equal((useStore.getState().chats as ChatSummary[]).filter((c) => c.projectId === 'p1').length, 3);
  });

  it('renames in place through the controller', async () => {
    const renamed: string[] = [];
    const controller = new SessionController({
      api: { renameProject: async (id: string, name: string) => void renamed.push(`${id}:${name}`) } as Any,
    });
    act(() => {
      root.render(createElement(MemoryRouter, null, createElement(App(controller))));
    });
    act(seed);

    click(byLabel(projectSection('Alpha'), 'Project actions'));
    click(menuItem('Rename'));
    const input = byLabel(host, 'Project name') as HTMLInputElement;
    typeInto(input, 'Gamma');
    await keyAsync(input, 'Enter');
    await waitFor('the new name', () => !!projectSection('Gamma'));

    assert.deepEqual(renamed, ['p1:Gamma']);
    assert.deepEqual(rowsIn('Gamma'), ['alpha one', 'alpha two']);
  });
});
