// The draft's project chip, the Add project sheet, and where ChatPane shows them. Rendered in
// jsdom against the real store and controller, with the REST api stubbed on the shared `api`
// object. This proves wiring (what is rendered, what is called, where it navigates), not layout
// or paint: jsdom measures nothing, so the dropdown's placement is out of reach here.

import { describe, it, before, beforeEach, after } from 'node:test';
import assert from 'node:assert/strict';
import type { ProjectSummary } from '@kiro-desk/shared';
import { installDomGlobals } from './helpers.js';

type Any = any;

let createElement: Any;
let act: Any;
let createRoot: Any;
let ProjectPicker: Any;
let ProjectSheet: Any;
let ChatPane: Any;
let RECENT_PROJECTS: number;
let folderName: (dir: string) => string;
let sessionController: Any;
let useStore: Any;
let api: Any;
let root: Any;
let host: HTMLElement;
let w: Any;

const navigated: string[] = [];

const project = (i: number): ProjectSummary => ({
  projectId: `p${i}`,
  name: `repo-${i}`,
  cwd: `/work/repo-${i}`,
  createdAt: '2025-01-01T00:00:00.000Z',
  lastUsedAt: `2025-01-01T00:00:${String(60 - i).padStart(2, '0')}.000Z`,
});
const many = (n: number) => Array.from({ length: n }, (_, i) => project(i));

const trigger = () => host.querySelector('button.pp-trigger') as HTMLButtonElement;
const panel = () => w.document.body.querySelector('[role="menu"].pp-panel') as HTMLElement | null;
const options = () => [...(panel()?.querySelectorAll('button.pp-option') ?? [])] as HTMLElement[];
const optionLabel = (o: HTMLElement) =>
  o.querySelector('.pp-option-name')?.textContent ?? o.querySelector('.dd-option-label')?.textContent;
const labels = () => options().map(optionLabel);
const active = () => options().findIndex((o) => o.classList.contains('is-active'));

const click = (el: Element) =>
  act(() => {
    el.dispatchEvent(new w.MouseEvent('click', { bubbles: true }));
  });
const press = (el: Element, key: string) =>
  act(() => {
    el.dispatchEvent(new w.KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }));
  });
/** Polls to a deadline inside act, so state set by a settled promise is flushed before each check. */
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
const mount = (el: Any) =>
  act(() => {
    root.render(el);
  });
const setProjects = (projects: ProjectSummary[], draftProjectId: string | null = null) =>
  useStore.setState({ projects, projectsLoaded: true, draftProjectId });

before(async () => {
  ({ window: w, host, react: { createElement, act } } = await installDomGlobals());
  ({ createRoot } = await import('react-dom/client'));
  ({ ProjectPicker, RECENT_PROJECTS } = await import('../web/src/components/controls/ProjectPicker.js'));
  ({ ProjectSheet, folderName } = await import('../web/src/components/sessions/ProjectSheet.js'));
  ({ ChatPane } = await import('../web/src/components/layout/ChatPane.js'));
  ({ sessionController } = await import('../web/src/state/sessionController.js'));
  ({ useStore } = await import('../web/src/state/store.js'));
  ({ api } = await import('../web/src/api/rest.js'));
});

after(() => {
  act(() => root?.unmount());
});

beforeEach(() => {
  navigated.length = 0;
  sessionController.attach({ navigate: (p: string) => navigated.push(p), onLock: () => {} });
  // Unmount first: a store write while a component is subscribed would update it outside act.
  act(() => {
    root?.unmount();
    root = createRoot(host);
  });
  useStore.getState().clearActive();
  useStore.setState({ projects: [], projectsLoaded: true, draftProjectId: null });
});

describe('the project chip', () => {
  it('names Scratch when the draft has no project, and the project otherwise', () => {
    setProjects(many(2));
    mount(createElement(ProjectPicker));
    assert.equal(trigger().querySelector('.pp-label')?.textContent, 'Scratch');
    assert.equal(trigger().getAttribute('aria-label'), 'Project: Scratch');
    assert.ok(trigger().classList.contains('is-scratch'));

    act(() => useStore.setState({ draftProjectId: 'p1' }));
    assert.equal(trigger().querySelector('.pp-label')?.textContent, 'repo-1');
    assert.equal(trigger().getAttribute('aria-label'), 'Project: repo-1');
    assert.ok(!trigger().classList.contains('is-scratch'));
    assert.equal(trigger().title, '/work/repo-1', 'the tooltip is the folder');
  });

  it('falls back to Scratch for a draft project the list does not have', () => {
    setProjects(many(2), 'gone');
    mount(createElement(ProjectPicker));
    assert.equal(trigger().querySelector('.pp-label')?.textContent, 'Scratch');
  });

  it('lists recent projects in store order, then Add folder and Scratch', () => {
    setProjects(many(3));
    mount(createElement(ProjectPicker));
    click(trigger());
    assert.deepEqual(labels(), ['repo-0', 'repo-1', 'repo-2', 'Add folder…', 'Scratch (empty workspace)']);
    assert.equal(options()[0]!.title, '/work/repo-0');
    assert.equal(options()[0]!.querySelector('.pp-option-path')?.textContent, '/work/repo-0');
  });

  it('keeps store order, not alphabetical or by id', () => {
    const [a, b, c] = many(3);
    setProjects([c!, a!, b!]);
    mount(createElement(ProjectPicker));
    click(trigger());
    assert.deepEqual(labels().slice(0, 3), ['repo-2', 'repo-0', 'repo-1']);
  });

  it('caps the recent list at 8', () => {
    assert.equal(RECENT_PROJECTS, 8);
    setProjects(many(12));
    mount(createElement(ProjectPicker));
    click(trigger());
    assert.equal(options().length, 8 + 2);
    assert.deepEqual(labels().slice(0, 8), many(8).map((p) => p.name));
  });

  it('appends the current project when it falls outside the cap, marked as selected', () => {
    setProjects(many(12), 'p10');
    mount(createElement(ProjectPicker));
    click(trigger());
    assert.equal(options().length, 8 + 1 + 2);
    assert.equal(labels()[8], 'repo-10');
    assert.equal(options()[8]!.getAttribute('aria-checked'), 'true');
    assert.deepEqual(labels().slice(9), ['Add folder…', 'Scratch (empty workspace)']);
  });

  it('does not repeat the current project when it is already within the cap', () => {
    setProjects(many(12), 'p3');
    mount(createElement(ProjectPicker));
    click(trigger());
    assert.equal(options().length, 8 + 2);
    assert.equal(labels().filter((l) => l === 'repo-3').length, 1);
  });

  it('checks the current project, or Scratch when there is none', () => {
    setProjects(many(2), 'p1');
    mount(createElement(ProjectPicker));
    click(trigger());
    const checked = () =>
      options().filter((o) => o.getAttribute('aria-checked') === 'true').map(optionLabel);
    assert.deepEqual(checked(), ['repo-1']);

    press(trigger(), 'Escape');
    act(() => useStore.setState({ draftProjectId: null }));
    click(trigger());
    assert.deepEqual(checked(), ['Scratch (empty workspace)']);
  });
});

describe('choosing where the draft works', () => {
  it('a project sets draftProjectId, goes to /p/<id>, and keeps the draft chat id', () => {
    setProjects(many(3));
    const chatId = useStore.getState().newChatId();
    mount(createElement(ProjectPicker));
    click(trigger());
    click(options()[2]!);

    assert.equal(useStore.getState().draftProjectId, 'p2');
    assert.deepEqual(navigated, ['/p/p2']);
    assert.equal(useStore.getState().chatId, chatId, 'files uploaded to the draft stay with it');
    assert.ok(panel() === null, 'the menu closed');
  });

  it('Scratch clears draftProjectId, goes to /new, and keeps the draft chat id', () => {
    setProjects(many(3), 'p1');
    const chatId = useStore.getState().newChatId();
    mount(createElement(ProjectPicker));
    click(trigger());
    click(options().find((o) => optionLabel(o) === 'Scratch (empty workspace)')!);

    assert.equal(useStore.getState().draftProjectId, null);
    assert.deepEqual(navigated, ['/new']);
    assert.equal(useStore.getState().chatId, chatId);
  });

  it('choosing what is already chosen navigates nowhere', () => {
    setProjects(many(3), 'p1');
    mount(createElement(ProjectPicker));
    click(trigger());
    click(options()[1]!);
    assert.deepEqual(navigated, []);
    assert.equal(useStore.getState().draftProjectId, 'p1');
  });

  it('returns focus to the chip after choosing', () => {
    setProjects(many(3));
    mount(createElement(ProjectPicker));
    click(trigger());
    click(options()[0]!);
    assert.ok(w.document.activeElement === trigger(), 'focus is on the chip');
  });

  it('Add folder opens the sheet and leaves the draft alone', () => {
    setProjects(many(2), 'p1');
    const chatId = useStore.getState().newChatId();
    mount(createElement(ProjectPicker));
    click(trigger());
    click(options().find((o) => optionLabel(o) === 'Add folder…')!);
    assert.ok(w.document.body.querySelector('[role="dialog"]'), 'the sheet is open');
    assert.ok(panel() === null);
    assert.deepEqual(navigated, []);
    assert.equal(useStore.getState().chatId, chatId);
  });
});

describe('the chip from the keyboard', () => {
  it('has the aria attributes of a menu button', () => {
    setProjects(many(2), 'p0');
    mount(createElement(ProjectPicker));
    assert.equal(trigger().getAttribute('aria-haspopup'), 'menu');
    assert.equal(trigger().getAttribute('aria-expanded'), 'false');
    assert.equal(trigger().getAttribute('aria-controls'), null);

    click(trigger());
    assert.equal(trigger().getAttribute('aria-expanded'), 'true');
    assert.equal(trigger().getAttribute('aria-controls'), panel()!.id);
    assert.equal(panel()!.getAttribute('role'), 'menu');
    assert.deepEqual(
      options().map((o) => o.getAttribute('role')),
      ['menuitemradio', 'menuitemradio', 'menuitem', 'menuitemradio'],
    );
    assert.equal(panel()!.querySelectorAll('[role="separator"]').length, 1);
  });

  for (const key of ['ArrowDown', 'Enter', ' ']) {
    it(`opens with ${key === ' ' ? 'Space' : key}`, () => {
      setProjects(many(2));
      mount(createElement(ProjectPicker));
      press(trigger(), key);
      assert.ok(panel(), 'the menu is open');
      assert.equal(trigger().getAttribute('aria-expanded'), 'true');
    });
  }

  it('starts on the current choice, moves with the arrows and stops at the ends', () => {
    setProjects(many(3), 'p1');
    mount(createElement(ProjectPicker));
    press(trigger(), 'ArrowDown');
    assert.equal(active(), 1, 'the current project');
    press(trigger(), 'ArrowDown');
    press(trigger(), 'ArrowDown');
    press(trigger(), 'ArrowDown');
    press(trigger(), 'ArrowDown');
    assert.equal(active(), options().length - 1, 'clamped at the last row');
    for (let i = 0; i < 10; i++) press(trigger(), 'ArrowUp');
    assert.equal(active(), 0, 'clamped at the first row');
  });

  it('starts on Scratch when the draft has no project', () => {
    setProjects(many(3));
    mount(createElement(ProjectPicker));
    press(trigger(), 'Enter');
    assert.equal(active(), options().length - 1);
  });

  it('selects the highlighted row with Enter', () => {
    setProjects(many(3));
    mount(createElement(ProjectPicker));
    press(trigger(), 'Enter');
    press(trigger(), 'ArrowUp');
    press(trigger(), 'ArrowUp');
    assert.equal(labels()[active()], 'repo-2');
    press(trigger(), 'Enter');
    assert.deepEqual(navigated, ['/p/p2']);
    assert.equal(useStore.getState().draftProjectId, 'p2');
    assert.ok(panel() === null);
  });

  it('selects with Space too', () => {
    setProjects(many(3), 'p0');
    mount(createElement(ProjectPicker));
    press(trigger(), ' ');
    press(trigger(), 'ArrowDown');
    press(trigger(), ' ');
    assert.deepEqual(navigated, ['/p/p1']);
  });

  it('Escape closes the menu and keeps focus on the chip', () => {
    setProjects(many(2));
    mount(createElement(ProjectPicker));
    act(() => trigger().focus());
    press(trigger(), 'Enter');
    assert.ok(panel());
    press(trigger(), 'Escape');
    assert.ok(panel() === null);
    assert.equal(trigger().getAttribute('aria-expanded'), 'false');
    assert.ok(w.document.activeElement === trigger(), 'focus is on the chip');
    assert.deepEqual(navigated, [], 'closing chooses nothing');
  });

  it('Escape pressed inside the open panel closes it and returns focus to the chip', () => {
    setProjects(many(2));
    mount(createElement(ProjectPicker));
    press(trigger(), 'Enter');
    (options()[0] as HTMLElement).focus();
    press(options()[0]!, 'Escape');
    assert.ok(panel() === null);
    assert.ok(w.document.activeElement === trigger(), 'focus is on the chip');
  });

  it('closes when focus leaves the chip', () => {
    setProjects(many(2));
    mount(createElement(ProjectPicker));
    act(() => trigger().focus());
    press(trigger(), 'Enter');
    assert.ok(panel());
    act(() => trigger().blur());
    assert.ok(panel() === null);
  });

  it('closes on a press outside the panel', () => {
    setProjects(many(2));
    mount(createElement(ProjectPicker));
    press(trigger(), 'Enter');
    act(() => {
      w.document.body.dispatchEvent(new w.MouseEvent('mousedown', { bubbles: true }));
    });
    assert.ok(panel() === null);
  });
});

/** Stands in for GET /api/fs/dirs: whatever is typed is the chosen folder. */
const answered: string[] = [];
const installDirs = () => {
  answered.length = 0;
  api.listDirs = async (q: string) => {
    const target = q.length > 1 ? q.replace(/\/+$/, '') : q;
    answered.push(target);
    return { dir: target.slice(0, target.lastIndexOf('/')) || '/', entries: [], target, targetKind: 'directory' };
  };
};
const typeInto = (el: HTMLInputElement, text: string) =>
  act(() => {
    Object.getOwnPropertyDescriptor(w.HTMLInputElement.prototype, 'value')!.set!.call(el, text);
    el.dispatchEvent(new w.Event('input', { bubbles: true }));
  });
const dirInput = () => w.document.querySelector('.dirpick-input') as HTMLInputElement;
const nameInput = () => w.document.querySelector('.sheet-field input') as HTMLInputElement;
const submitBtn = () => w.document.querySelector('.sheet-actions .btn-primary') as HTMLButtonElement;
const cancelBtn = () => w.document.querySelector('.sheet-actions .btn-secondary') as HTMLButtonElement;
const alertEl = () => w.document.querySelector('.sheet [role="alert"]') as HTMLElement | null;
const dialog = () => w.document.querySelector('[role="dialog"]');

/** Types a path and waits for the picker's debounced listing to report it as the choice. */
const chooseFolder = async (path: string) => {
  typeInto(dirInput(), path);
  await waitFor('the folder to be reported', () => !submitBtn().disabled);
};

describe('the Add project sheet', () => {
  let origCreate: Any;
  let origListDirs: Any;
  let created: Any[];
  let added: ProjectSummary[];
  let closed: number;

  const mountSheet = async () => {
    await act(async () => {
      root.render(
        createElement(ProjectSheet, {
          onAdded: (p: ProjectSummary) => added.push(p),
          onClose: () => closed++,
        }),
      );
    });
  };

  before(() => {
    origCreate = api.createProject;
    origListDirs = api.listDirs;
  });
  beforeEach(() => {
    created = [];
    added = [];
    closed = 0;
    installDirs();
    api.createProject = origCreate;
  });
  after(() => {
    api.createProject = origCreate;
    api.listDirs = origListDirs;
  });

  it('folderName takes the last segment, whatever the separator', () => {
    assert.equal(folderName('/home/joey/kiro-desk'), 'kiro-desk');
    assert.equal(folderName('/home/joey/kiro-desk/'), 'kiro-desk');
    assert.equal(folderName('C:\\work\\app'), 'app');
    assert.equal(folderName('/'), '');
    assert.equal(folderName(''), '');
  });

  it('cannot submit before a folder is chosen', async () => {
    await mountSheet();
    assert.equal(submitBtn().disabled, true);
    assert.equal(nameInput().value, '');
  });

  it('names the project after the folder until the user edits the name', async () => {
    await mountSheet();
    await chooseFolder('/work/alpha');
    assert.equal(nameInput().value, 'alpha');
    await chooseFolder('/work/beta');
    await waitFor('the name to follow', () => nameInput().value === 'beta');

    typeInto(nameInput(), 'My thing');
    assert.equal(nameInput().value, 'My thing');
    typeInto(dirInput(), '/work/gamma');
    await waitFor('the new folder to be listed', () => answered.includes('/work/gamma'));
    await act(async () => {});
    assert.equal(nameInput().value, 'My thing', 'an edited name stays put when the folder changes');
  });

  it('sends the folder and the name, and on success tells the parent once and closes', async () => {
    api.createProject = async (req: Any) => {
      created.push(req);
      return { projectId: 'px', name: req.name, cwd: req.cwd, createdAt: '', lastUsedAt: '' };
    };
    await mountSheet();
    await chooseFolder('/work/alpha');
    await act(async () => click(submitBtn()));
    await waitFor('the project to be added', () => added.length === 1);

    assert.deepEqual(created, [{ cwd: '/work/alpha', name: 'alpha' }]);
    assert.equal(added[0]!.projectId, 'px');
    assert.equal(closed, 1);
    assert.equal(useStore.getState().projects.some((p: ProjectSummary) => p.projectId === 'px'), true, 'the store has it');
  });

  it('disables submit and Cancel while saving, and blocks a second submit', async () => {
    let release!: (p: ProjectSummary) => void;
    api.createProject = (req: Any) => {
      created.push(req);
      return new Promise<ProjectSummary>((r) => (release = r));
    };
    await mountSheet();
    await chooseFolder('/work/alpha');
    await act(async () => click(submitBtn()));
    assert.equal(submitBtn().disabled, true);
    assert.equal(submitBtn().textContent, 'Adding…');
    assert.equal(cancelBtn().disabled, true);
    await act(async () => {
      nameInput().dispatchEvent(new w.KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    });
    assert.equal(created.length, 1, 'Enter in the name field does not submit twice');

    await act(async () => release({ projectId: 'px', name: 'alpha', cwd: '/work/alpha', createdAt: '', lastUsedAt: '' }));
    await waitFor('the sheet to finish', () => closed === 1);
  });

  it('shows the server message, stays open, and lets the user retry', async () => {
    let attempts = 0;
    api.createProject = async (req: Any) => {
      created.push(req);
      if (++attempts === 1) throw new Error('Folder is outside the allowed root');
      return { projectId: 'px', name: req.name, cwd: req.cwd, createdAt: '', lastUsedAt: '' };
    };
    await mountSheet();
    await chooseFolder('/work/alpha');
    await act(async () => click(submitBtn()));
    await waitFor('the error', () => alertEl() !== null);

    assert.equal(alertEl()!.textContent, 'Folder is outside the allowed root');
    assert.ok(dialog(), 'the sheet stays open');
    assert.deepEqual([added.length, closed], [0, 0], 'nothing is reported as added or closed');
    assert.equal(submitBtn().disabled, false, 'submit works again');
    assert.equal(submitBtn().textContent, 'Add project');
    assert.equal(nameInput().value, 'alpha', 'what the user chose is kept');

    await act(async () => click(submitBtn()));
    await waitFor('the retry to land', () => added.length === 1);
    assert.equal(added.length, 1, 'onAdded once');
    assert.equal(closed, 1, 'closed once');
    assert.equal(created.length, 2);
    assert.ok(alertEl() === null, 'the old message is gone');
  });

  it('clears an old error when the next attempt starts', async () => {
    let release!: (p: ProjectSummary) => void;
    let attempts = 0;
    api.createProject = (req: Any) => {
      if (++attempts === 1) return Promise.reject(new Error('nope'));
      return new Promise<ProjectSummary>((r) => (release = r));
    };
    await mountSheet();
    await chooseFolder('/work/alpha');
    await act(async () => click(submitBtn()));
    await waitFor('the error', () => alertEl() !== null);
    await act(async () => click(submitBtn()));
    assert.ok(alertEl() === null, 'cleared while the retry is in flight');
    await act(async () => release({ projectId: 'px', name: 'alpha', cwd: '/work/alpha', createdAt: '', lastUsedAt: '' }));
    await waitFor('done', () => closed === 1);
  });

  it('Escape and Cancel close it without adding anything', async () => {
    api.createProject = async (req: Any) => (created.push(req), project(1));
    await mountSheet();
    act(() => {
      w.document.dispatchEvent(new w.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    });
    assert.equal(closed, 1);
    click(cancelBtn());
    assert.equal(closed, 2);
    assert.deepEqual([created.length, added.length], [0, 0]);
  });

  it('from the chip: a saved project becomes the draft project and the URL follows', async () => {
    api.createProject = async (req: Any) => ({ projectId: 'pn', name: req.name, cwd: req.cwd, createdAt: '', lastUsedAt: '' });
    setProjects(many(1));
    const chatId = useStore.getState().newChatId();
    mount(createElement(ProjectPicker));
    click(trigger());
    click(options().find((o) => optionLabel(o) === 'Add folder…')!);
    await chooseFolder('/work/alpha');
    await act(async () => click(submitBtn()));
    await waitFor('the draft to move', () => useStore.getState().draftProjectId === 'pn');

    assert.deepEqual(navigated, ['/p/pn']);
    assert.equal(useStore.getState().chatId, chatId, 'the draft keeps its chat id');
    assert.ok(dialog() === null, 'the sheet closed');
  });
});

describe('ChatPane draft header', () => {
  const pane = (isDraft: boolean) =>
    mount(createElement(ChatPane, { isDraft, navOpen: true, onToggleNav: () => {} }));
  const pathLine = () => host.querySelector('.draft-project-path') as HTMLElement | null;

  it('a draft shows the picker and an Empty workspace line for Scratch', () => {
    setProjects(many(2));
    useStore.getState().newChatId();
    pane(true);
    assert.ok(host.querySelector('button.pp-trigger'), 'the picker is there');
    assert.equal(pathLine()?.textContent, 'Empty workspace');
    assert.ok(pathLine()!.classList.contains('is-scratch'));
  });

  it('a draft in a project shows its folder path', () => {
    setProjects(many(2), 'p1');
    useStore.getState().newChatId();
    pane(true);
    assert.equal(pathLine()?.textContent, '/work/repo-1');
    assert.equal(pathLine()?.title, '/work/repo-1');
    assert.ok(!pathLine()!.classList.contains('is-scratch'));
  });

  it('the line follows the picked project', () => {
    setProjects(many(2));
    useStore.getState().newChatId();
    pane(true);
    click(trigger());
    click(options()[1]!);
    assert.equal(pathLine()?.textContent, '/work/repo-1');
  });

  it('an open chat shows neither the picker nor the path line', () => {
    setProjects(many(2), 'p1');
    act(() => {
      useStore.setState({ activeId: 'c1', chatId: 'c1' });
    });
    pane(false);
    assert.ok(host.querySelector('button.pp-trigger') === null);
    assert.ok(pathLine() === null);
    assert.ok(host.querySelector('.draft-project') === null);
  });

  it('a draft that already has a message sent shows neither', () => {
    setProjects(many(2));
    useStore.getState().newChatId();
    act(() => {
      useStore.getState().addPending({ id: 'm1', text: 'hi', content: [{ type: 'text', text: 'hi' }] });
    });
    pane(true);
    assert.ok(host.querySelector('button.pp-trigger') === null);
    assert.ok(pathLine() === null);
  });
});
