// Smart composer (@file, / commands & skills) and UserMessage checkpoint revert UI.

import { describe, it, before, beforeEach, after } from 'node:test';
import assert from 'node:assert/strict';
import type { TranscriptItem } from '@kiro-desk/shared';
import { installDomGlobals, waitFor } from './helpers.js';

type Any = any;

let createElement: Any;
let act: Any;
let createRoot: Any;
let Composer: Any;
let detectComposerTrigger: Any;
let TranscriptEntries: Any;
let useStore: Any;
let sessionController: Any;
let api: Any;
let root: Any;
let host: HTMLElement;
let w: Any;

const render = (el: Any) =>
  act(() => {
    root.render(el);
  });

const setTextarea = async (el: HTMLTextAreaElement, value: string, cursor = value.length) => {
  await act(async () => {
    Object.getOwnPropertyDescriptor(w.HTMLTextAreaElement.prototype, 'value')!.set!.call(el, value);
    el.setSelectionRange(cursor, cursor);
    el.dispatchEvent(new w.Event('input', { bubbles: true }));
  });
  // Flush microtasks for lazy fetches.
  await act(async () => {
    await Promise.resolve();
  });
};

const keyDown = async (el: Element, key: string, extra: Record<string, unknown> = {}) => {
  await act(async () => {
    el.dispatchEvent(new w.KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...extra }));
  });
};

before(async () => {
  ({ window: w, host, react: { createElement, act } } = await installDomGlobals());
  w.HTMLElement.prototype.scrollIntoView = () => {};
  ({ createRoot } = await import('react-dom/client'));
  ({ Composer } = await import('../web/src/components/chat/Composer.js'));
  ({ detectComposerTrigger } = await import('../web/src/components/chat/ComposerPopover.js'));
  ({ TranscriptEntries } = await import('../web/src/components/chat/TranscriptEntries.js'));
  ({ useStore } = await import('../web/src/state/store.js'));
  ({ sessionController } = await import('../web/src/state/sessionController.js'));
  ({ api } = await import('../web/src/api/rest.js'));
});

after(() => {
  act(() => root?.unmount());
});

beforeEach(() => {
  act(() => root?.unmount());
  host.innerHTML = '';
  w.document.querySelectorAll('.confirm-backdrop').forEach((n: Element) => n.remove());
  root = createRoot(host);
  useStore.getState().clearActive();
});

describe('detectComposerTrigger', () => {
  it('detects @file triggers at start, after whitespace, and after open paren', () => {
    assert.deepEqual(detectComposerTrigger('@', 1), { kind: 'file', query: '', start: 0, end: 1 });
    assert.deepEqual(detectComposerTrigger('check @src/ap', 13), {
      kind: 'file',
      query: 'src/ap',
      start: 6,
      end: 13,
    });
    assert.deepEqual(detectComposerTrigger('see (@README', 12), {
      kind: 'file',
      query: 'README',
      start: 5,
      end: 12,
    });
    assert.equal(detectComposerTrigger('user@example.com', 16), null);
  });

  it('detects / slash trigger only at start of input with no spaces before cursor', () => {
    assert.deepEqual(detectComposerTrigger('/', 1), { kind: 'slash', query: '', start: 0, end: 1 });
    assert.deepEqual(detectComposerTrigger('/com', 4), {
      kind: 'slash',
      query: 'com',
      start: 0,
      end: 4,
    });
    assert.equal(detectComposerTrigger('hello /com', 10), null);
    assert.equal(detectComposerTrigger('/compact now', 12), null);
  });
});

describe('Composer @file popover', () => {
  let origWorkspaceFiles: Any;
  const workspaceCalls: unknown[][] = [];

  before(() => {
    origWorkspaceFiles = api.workspaceFiles;
    api.workspaceFiles = async (...args: unknown[]) => {
      workspaceCalls.push(args);
      return {
        files: ['src/app.ts', 'src/api/rest.ts', 'README.md'],
        directories: ['src/lib', 'docs/guides'],
        truncated: false,
      };
    };
  });

  after(() => {
    api.workspaceFiles = origWorkspaceFiles;
  });

  beforeEach(() => {
    workspaceCalls.length = 0;
    useStore.setState({ draftProjectId: null });
  });

  it('fetches workspace files, filters them, and inserts @path on Enter', async () => {
    render(createElement(Composer, { chatId: 'chat-1', connStatus: 'connected' }));
    const input = host.querySelector('textarea.composer-input') as HTMLTextAreaElement;

    await setTextarea(input, 'check @src/ap');

    assert.equal(workspaceCalls.length, 1);
    assert.deepEqual(workspaceCalls[0], ['chat-1', '', 500]);

    const listbox = host.querySelector('[role="listbox"][aria-label="Workspace files"]');
    assert.ok(listbox, 'file popover opens');
    const options = [...listbox.querySelectorAll('[role="option"]')];
    assert.equal(options.length, 2, 'filters to matching files');
    assert.equal(options[0]!.getAttribute('aria-selected'), 'true');

    await keyDown(input, 'ArrowDown');
    assert.equal(options[1]!.getAttribute('aria-selected'), 'true');

    await keyDown(input, 'Enter');

    assert.equal(input.value, 'check @src/app.ts ');
    assert.equal(host.querySelector('[role="listbox"]'), null, 'popover closes after selection');
  });

  it('inserts @path on mousedown click', async () => {
    render(createElement(Composer, { chatId: 'chat-2', connStatus: 'connected' }));
    const input = host.querySelector('textarea.composer-input') as HTMLTextAreaElement;

    await setTextarea(input, '@read');
    const option = host.querySelector('[role="option"]') as HTMLElement;
    assert.ok(option);

    await act(async () => {
      option.dispatchEvent(new w.MouseEvent('mousedown', { bubbles: true, cancelable: true }));
    });

    assert.equal(input.value, '@README.md ');
  });

  it('dismisses on Escape', async () => {
    render(createElement(Composer, { chatId: 'chat-3', connStatus: 'connected' }));
    const input = host.querySelector('textarea.composer-input') as HTMLTextAreaElement;

    await setTextarea(input, '@src');
    assert.ok(host.querySelector('[role="listbox"]'));

    await keyDown(input, 'Escape');
    assert.equal(host.querySelector('[role="listbox"]'), null);
  });

  it('renders matched folders with a folder icon and inserts a directory pill', async () => {
    render(createElement(Composer, { chatId: 'chat-4', connStatus: 'connected' }));
    const input = host.querySelector('textarea.composer-input') as HTMLTextAreaElement;

    await setTextarea(input, '@src/li');
    const options = [...host.querySelectorAll('[role="option"]')];
    assert.equal(options.length, 1, 'only the matching folder');
    assert.equal(options[0]!.querySelector('.composer-popover-label')?.textContent, 'lib');
    assert.equal(options[0]!.querySelector('.composer-popover-desc')?.textContent, 'src');
    const folderPath = options[0]!.querySelector('.composer-popover-icon svg path')?.getAttribute('d') ?? '';
    assert.match(folderPath, /^M22 19/, 'rendered with FolderIcon, not FileIcon');

    await keyDown(input, 'Enter');
    assert.equal(input.value, '', 'the @ trigger is replaced by the pill');
    assert.equal(host.querySelector('.composer-pill.is-dir .composer-pill-text')?.textContent, '@src/lib/');
    assert.equal(host.querySelector('[role="listbox"]'), null, 'popover closes after selection');
  });

  it('sends a picked folder as a directory mention with a trailing slash', async () => {
    const origSend = sessionController.send;
    const sent: Any[] = [];
    sessionController.send = (...args: Any[]) => {
      sent.push(args);
      return true;
    };
    try {
      render(createElement(Composer, { chatId: 'chat-5', connStatus: 'connected' }));
      const input = host.querySelector('textarea.composer-input') as HTMLTextAreaElement;

      await setTextarea(input, '@src/li');
      await keyDown(input, 'Enter');
      await act(async () => {
        (host.querySelector('button[aria-label="Send"]') as HTMLElement).dispatchEvent(
          new w.MouseEvent('click', { bubbles: true }),
        );
      });
      await Promise.resolve();

      assert.equal(sent.length, 1);
      const textBlocks = sent[0]![0].filter((b: Any) => b.type === 'text').map((b: Any) => b.text);
      assert.ok(textBlocks.some((t: string) => t.includes('@src/lib/')));
    } finally {
      sessionController.send = origSend;
    }
  });

  it('says files or folders when the @ popover has no matches', async () => {
    render(createElement(Composer, { chatId: 'chat-6', connStatus: 'connected' }));
    const input = host.querySelector('textarea.composer-input') as HTMLTextAreaElement;

    await setTextarea(input, '@zzzzzz');
    assert.equal(
      host.querySelector('.composer-popover-empty')?.textContent,
      'No matching files or folders',
    );
  });

  it('shows scratch draft guidance for @ without fetching workspace files', async () => {
    useStore.setState({ draftProjectId: null });
    render(createElement(Composer, { chatId: 'draft-1', connStatus: 'connected', draft: true }));
    const input = host.querySelector('textarea.composer-input') as HTMLTextAreaElement;

    await setTextarea(input, '@');
    assert.ok(host.querySelector('[role="listbox"][aria-label="Workspace files"]'));
    assert.equal(
      host.querySelector('.composer-popover-empty')?.textContent,
      'No folder — choose a folder to mention files.',
    );
    assert.equal(workspaceCalls.length, 0);
  });

  it('shows project draft guidance for @ without fetching workspace files', async () => {
    useStore.setState({ draftProjectId: 'p1' });
    render(createElement(Composer, { chatId: 'draft-2', connStatus: 'connected', draft: true }));
    const input = host.querySelector('textarea.composer-input') as HTMLTextAreaElement;

    await setTextarea(input, '@');
    assert.equal(
      host.querySelector('.composer-popover-empty')?.textContent,
      'Send the first message to mention files.',
    );
    assert.equal(workspaceCalls.length, 0);
  });

  it('explains an empty bound folder instead of saying no matches', async () => {
    const orig = api.workspaceFiles;
    api.workspaceFiles = async (...args: unknown[]) => {
      workspaceCalls.push(args);
      return { files: [], directories: [], truncated: false };
    };
    try {
      render(createElement(Composer, { chatId: 'chat-empty', connStatus: 'connected' }));
      const input = host.querySelector('textarea.composer-input') as HTMLTextAreaElement;

      await setTextarea(input, '@');
      await waitFor('empty folder message', () =>
        host.querySelector('.composer-popover-empty')?.textContent ===
        'Folder is empty — open the Files tab to add files.',
      );
    } finally {
      api.workspaceFiles = orig;
    }
  });

  it('shows Loading… while a workspace fetch is in flight', async () => {
    const orig = api.workspaceFiles;
    let resolveFiles: Any;
    const pending = new Promise((resolve) => {
      resolveFiles = resolve;
    });
    api.workspaceFiles = (...args: unknown[]) => {
      workspaceCalls.push(args);
      return pending;
    };
    try {
      render(createElement(Composer, { chatId: 'chat-loading', connStatus: 'connected' }));
      const input = host.querySelector('textarea.composer-input') as HTMLTextAreaElement;

      await setTextarea(input, '@');
      assert.equal(host.querySelector('.composer-popover-empty')?.textContent, 'Loading…');
      await act(async () => {
        resolveFiles({ files: [], directories: [], truncated: false });
        await pending;
      });
    } finally {
      api.workspaceFiles = orig;
    }
  });
});

describe('Composer / slash commands and skills', () => {
  let origTools: Any;
  let origCompact: Any;
  let compactCount = 0;

  before(() => {
    origTools = api.tools;
    origCompact = sessionController.compact;
    api.tools = async () => ({
      mcpServers: [],
      skills: [
        { name: 'my-skill', description: 'Run custom skill workflow', path: '/skills/my-skill/SKILL.md' },
      ],
    });
    sessionController.compact = () => {
      compactCount += 1;
    };
  });

  after(() => {
    api.tools = origTools;
    sessionController.compact = origCompact;
  });

  beforeEach(() => {
    compactCount = 0;
  });

  it('shows built-in commands and installed skills, and executes /compact', async () => {
    render(createElement(Composer, { chatId: 'chat-1', connStatus: 'connected' }));
    const input = host.querySelector('textarea.composer-input') as HTMLTextAreaElement;

    await setTextarea(input, '/');
    const listbox = host.querySelector('[role="listbox"][aria-label="Commands and skills"]');
    assert.ok(listbox);
    const labels = [...listbox.querySelectorAll('.composer-popover-label')].map((el) => el.textContent);
    assert.deepEqual(labels, ['/compact', '/new', '/export', '/close', '/my-skill']);

    await setTextarea(input, '/com');
    const filtered = [...host.querySelectorAll('.composer-popover-label')].map((el) => el.textContent);
    assert.deepEqual(filtered, ['/compact']);

    await keyDown(input, 'Enter');
    assert.equal(compactCount, 1);
    assert.equal(input.value, '');
  });

  it('inserts /my-skill when a skill is selected', async () => {
    render(createElement(Composer, { chatId: 'chat-1', connStatus: 'connected' }));
    const input = host.querySelector('textarea.composer-input') as HTMLTextAreaElement;

    await setTextarea(input, '/my');
    const option = host.querySelector('[role="option"]') as HTMLElement;
    assert.ok(option);
    assert.equal(option.querySelector('.composer-popover-label')?.textContent, '/my-skill');

    await keyDown(input, 'Tab');
    assert.equal(input.value, '/my-skill ');
  });

  it('omits chat-only commands in draft mode', async () => {
    render(createElement(Composer, { chatId: 'draft-1', connStatus: 'connecting', draft: true }));
    const input = host.querySelector('textarea.composer-input') as HTMLTextAreaElement;

    await setTextarea(input, '/');
    const labels = [...host.querySelectorAll('.composer-popover-label')].map((el) => el.textContent);
    assert.deepEqual(labels, ['/new', '/my-skill']);
  });
});

describe('UserMessage Revert checkpoint UI', () => {
  let origRevert: Any;
  const reverted: string[] = [];

  before(() => {
    origRevert = sessionController.revertCheckpoint;
    sessionController.revertCheckpoint = async (messageId: string) => {
      reverted.push(messageId);
      return true;
    };
  });

  after(() => {
    sessionController.revertCheckpoint = origRevert;
  });

  beforeEach(() => {
    reverted.length = 0;
  });

  const entries = (items: TranscriptItem[]) => items.map((item) => ({ type: 'other' as const, item }));

  it('opens ConfirmDialog and calls sessionController.revertCheckpoint on confirm', async () => {
    const items: TranscriptItem[] = [
      { type: 'message', message: { id: 'u-1', role: 'user', text: 'first', messageId: 'm1' } },
      { type: 'message', message: { id: 'u-2', role: 'user', text: 'unsaved' } },
    ];
    useStore.setState({ activeId: 'c1', chatId: 'c1', items, pending: [] });

    render(
      createElement(TranscriptEntries, {
        entries: entries(items),
        lastActive: false,
        chatId: 'c1',
        onOpenFile: () => {},
      }),
    );

    const wraps = [...host.querySelectorAll('.msg-user-wrap')];
    const revertBtn = wraps[0]!.querySelector('button[aria-label="Revert checkpoint"]') as HTMLButtonElement;
    assert.ok(revertBtn, 'saved message shows Revert checkpoint button');
    assert.equal(revertBtn.disabled, false);
    assert.equal(
      wraps[1]!.querySelector('button[aria-label="Revert checkpoint"]'),
      null,
      'unsaved message without messageId hides Revert checkpoint button',
    );

    await act(async () => {
      revertBtn.dispatchEvent(new w.MouseEvent('click', { bubbles: true }));
    });

    const dialog = w.document.querySelector('.confirm-modal[role="dialog"]');
    assert.ok(dialog, 'ConfirmDialog opens');
    assert.equal(dialog.querySelector('.confirm-title')?.textContent, 'Revert to before this turn?');

    const confirmBtn = dialog.querySelector('button.btn-danger') as HTMLButtonElement;
    assert.equal(confirmBtn.textContent, 'Revert');

    await act(async () => {
      confirmBtn.dispatchEvent(new w.MouseEvent('click', { bubbles: true }));
    });

    assert.deepEqual(reverted, ['m1']);
  });

  it('hides Revert checkpoint button when readOnly is true', () => {
    const items: TranscriptItem[] = [
      { type: 'message', message: { id: 'u-1', role: 'user', text: 'first', messageId: 'm1' } },
    ];
    useStore.setState({ activeId: 'c1', chatId: 'c1', items, pending: [] });

    render(
      createElement(TranscriptEntries, {
        entries: entries(items),
        lastActive: false,
        chatId: 'c1',
        onOpenFile: () => {},
        readOnly: true,
      }),
    );

    assert.equal(host.querySelector('button[aria-label="Revert checkpoint"]'), null);
  });
});
