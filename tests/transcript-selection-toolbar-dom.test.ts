// The transcript selection toolbar is portaled to body and fixed, so jsdom can prove the
// event wiring, portal target, copy/quote actions and dismissal without layout.

import { describe, it, before, beforeEach, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import type { TranscriptItem } from '@kiro-desk/shared';
import { installDomGlobals, waitFor } from './helpers.js';

type Any = any;

let createElement: Any;
let act: Any;
let createRoot: Any;
let Transcript: Any;
let Composer: Any;
let useStore: Any;
let api: Any;
let root: Any;
let host: HTMLElement;
let w: Any;

const items = (): TranscriptItem[] =>
  [
    { type: 'message', message: { id: 'u1', role: 'user', text: 'First line\nSecond line' } },
    {
      type: 'message',
      message: {
        id: 'a1',
        role: 'assistant',
        text: 'Prose reply here.\n\n```ts\nconst answer = 42;\n```\n',
      },
    },
  ] as TranscriptItem[];

const transcript = () => host.querySelector('.transcript') as HTMLElement;
const toolbar = () => w.document.body.querySelector('.selection-toolbar') as HTMLElement | null;
const toolbarButton = (label: string) =>
  toolbar()?.querySelector(`button[aria-label="${label}"]`) as HTMLButtonElement | null;

const findTextNode = (rootNode: Node, needle: string): Text => {
  const walker = w.document.createTreeWalker(rootNode, 4);
  let node: Node | null = walker.nextNode();
  while (node) {
    if ((node as Text).data.includes(needle)) return node as Text;
    node = walker.nextNode();
  }
  throw new Error(`no text node containing ${needle}`);
};

const selectText = (node: Text, start: number, end: number) => {
  const range = w.document.createRange();
  range.setStart(node, start);
  range.setEnd(node, start + end);
  const sel = w.document.getSelection()!;
  sel.removeAllRanges();
  sel.addRange(range);
  act(() => {
    (node.parentElement ?? w.document.body).dispatchEvent(
      new w.MouseEvent('mouseup', { bubbles: true }),
    );
  });
};

const selectPhrase = (needle: string) => {
  const node = findTextNode(transcript(), needle);
  selectText(node, node.data.indexOf(needle), needle.length);
};

const click = (el: Element) => {
  act(() => {
    el.dispatchEvent(new w.MouseEvent('click', { bubbles: true }));
  });
};

const setTextarea = (el: HTMLTextAreaElement, value: string) => {
  const setter = Object.getOwnPropertyDescriptor(w.HTMLTextAreaElement.prototype, 'value')!.set!;
  act(() => {
    setter.call(el, value);
    el.dispatchEvent(new w.Event('input', { bubbles: true }));
  });
};

const mountTranscript = () => {
  act(() => {
    root?.unmount();
    root = createRoot(host);
    root.render(createElement(Transcript, {}));
  });
};

const mountWithComposer = () => {
  act(() => {
    root?.unmount();
    root = createRoot(host);
    root.render(
      createElement(
        'div',
        null,
        createElement(Transcript),
        createElement(Composer, { chatId: 's1', connStatus: 'connected' }),
      ),
    );
  });
};

let savedClipboard: PropertyDescriptor | undefined;

before(async () => {
  ({ window: w, host, react: { createElement, act } } = await installDomGlobals());
  (globalThis as Any).requestIdleCallback = () => 0;
  ({ createRoot } = await import('react-dom/client'));
  ({ Transcript } = await import('../web/src/components/chat/Transcript.js'));
  ({ Composer } = await import('../web/src/components/chat/Composer.js'));
  ({ useStore } = await import('../web/src/state/store.js'));
  ({ api } = await import('../web/src/api/rest.js'));
  savedClipboard = Object.getOwnPropertyDescriptor(globalThis.navigator, 'clipboard');
});

after(() => {
  act(() => root?.unmount());
  if (savedClipboard) Object.defineProperty(globalThis.navigator, 'clipboard', savedClipboard);
  else delete (globalThis.navigator as Any).clipboard;
});

beforeEach(() => {
  Object.defineProperty(globalThis.navigator, 'clipboard', { configurable: true, value: undefined });
  api.gitStatus = async () => ({ isRepo: false, branch: null, files: [] });
  useStore.getState().clearActive();
  useStore.setState({
    activeId: 's1',
    chatId: 's1',
    items: items(),
    remainingOlder: 0,
    composerInsert: null,
  });
  mountTranscript();
});

describe('transcript selection toolbar', () => {
  it('shows Copy and Quote for a prose selection, portaled outside the transcript', () => {
    const childrenBefore = transcript().childElementCount;
    selectPhrase('Prose reply here.');

    const bar = toolbar();
    assert.ok(bar, 'the toolbar appears for a prose selection');
    assert.equal(bar.parentElement, w.document.body, 'portaled to body');
    assert.equal(transcript().contains(bar), false, 'not inside the transcript');
    assert.equal(transcript().childElementCount, childrenBefore, 'transcript structure is unchanged');
    assert.equal(bar.getAttribute('role'), 'toolbar');

    const copy = toolbarButton('Copy');
    const quote = toolbarButton('Quote into composer');
    assert.ok(copy && quote, 'both actions are present');
    assert.equal(copy.textContent, 'Copy');
    assert.match(quote.textContent ?? '', /Quote/);
    assert.equal(copy.getAttribute('type'), 'button');
    assert.equal(quote.getAttribute('type'), 'button');

    act(() => {
      bar.dispatchEvent(new w.MouseEvent('mousedown', { bubbles: true }));
    });
    assert.ok(toolbar(), 'clicking the toolbar itself does not dismiss it');
  });

  it('does not show for a selection inside a code card or a mermaid wrapper', () => {
    const code = findTextNode(transcript().querySelector('.codeblock')!, 'const answer = 42;');
    selectText(code, 0, 'const answer = 42;'.length);
    assert.equal(toolbar(), null, 'code cards keep their own copy affordance');

    const wrap = w.document.createElement('div');
    wrap.className = 'mermaid-wrap';
    const block = w.document.createElement('div');
    block.className = 'mermaid-block';
    block.textContent = 'graph TD';
    wrap.appendChild(block);
    transcript().appendChild(wrap);
    try {
      const text = block.firstChild as Text;
      selectText(text, 0, text.data.length);
      assert.equal(toolbar(), null, 'mermaid blocks keep their own copy affordance');
    } finally {
      wrap.remove();
    }
  });

  it('Copy writes the selection to the clipboard and dismisses', async () => {
    const copied: string[] = [];
    Object.defineProperty(globalThis.navigator, 'clipboard', {
      configurable: true,
      value: {
        writeText: async (value: string) => {
          copied.push(value);
        },
      },
    });
    selectPhrase('Prose reply here.');
    click(toolbarButton('Copy')!);

    await waitFor('clipboard write', () => copied.length === 1);
    assert.equal(copied[0], 'Prose reply here.');
    assert.equal(toolbar(), null, 'dismissed after copying');
  });

  it('Copy falls back to execCommand when the clipboard API is unavailable', () => {
    const commands: string[] = [];
    const doc = w.document as Any;
    const original = doc.execCommand;
    doc.execCommand = (command: string) => {
      commands.push(command);
      return true;
    };
    try {
      selectPhrase('Prose reply here.');
      click(toolbarButton('Copy')!);
      assert.deepEqual(commands, ['copy']);
      assert.equal(w.document.querySelectorAll('textarea').length, 0, 'fallback field removed');
    } finally {
      doc.execCommand = original;
    }
  });

  it('Quote appends quoted text to the composer, focuses it, and does not send', async () => {
    mountWithComposer();
    const textarea = host.querySelector('textarea.composer-input') as HTMLTextAreaElement;
    assert.ok(textarea, 'composer is rendered');
    setTextarea(textarea, 'Draft');
    await waitFor('draft applied', () => textarea.value === 'Draft');

    selectPhrase('First line\nSecond line');
    click(toolbarButton('Quote into composer')!);

    await waitFor('quoted text inserted', () =>
      textarea.value.includes('> First line\n> Second line'),
    );
    assert.equal(textarea.value, 'Draft\n\n> First line\n> Second line');
    await waitFor('composer focused', () => w.document.activeElement === textarea);
    assert.equal(toolbar(), null, 'toolbar dismissed after quoting');
    assert.equal(useStore.getState().composerInsert, null, 'insert consumed once');
    assert.equal(useStore.getState().pending.length, 0, 'nothing was sent');
  });

  it('dismisses on Escape, selection collapse, transcript scroll, and outside click', () => {
    selectPhrase('Prose reply here.');
    assert.ok(toolbar());
    act(() => {
      w.document.dispatchEvent(new w.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    });
    assert.equal(toolbar(), null, 'Escape dismisses');

    selectPhrase('Prose reply here.');
    assert.ok(toolbar());
    w.document.getSelection()!.removeAllRanges();
    act(() => {
      w.document.dispatchEvent(new w.Event('selectionchange'));
    });
    assert.equal(toolbar(), null, 'selection collapse dismisses');

    selectPhrase('Prose reply here.');
    assert.ok(toolbar());
    act(() => {
      transcript().dispatchEvent(new w.Event('scroll'));
    });
    assert.equal(toolbar(), null, 'transcript scroll dismisses');

    selectPhrase('Prose reply here.');
    assert.ok(toolbar());
    act(() => {
      w.document.body.dispatchEvent(new w.MouseEvent('mousedown', { bubbles: true }));
    });
    assert.equal(toolbar(), null, 'outside click dismisses');
  });

  it('keeps toolbar buttons keyboard reachable and returns focus to the opener on Escape', () => {
    const opener = transcript().querySelector('.msg-action') as HTMLButtonElement;
    assert.ok(opener);
    opener.focus();
    selectPhrase('Prose reply here.');
    const quote = toolbarButton('Quote into composer')!;
    quote.focus();
    assert.equal(w.document.activeElement, quote, 'toolbar buttons take keyboard focus');

    act(() => {
      quote.dispatchEvent(new w.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    });
    assert.equal(toolbar(), null);
    assert.equal(w.document.activeElement, opener, 'focus returns to where it was');
  });

  it('uses the shared popover surface and a fixed overlay outside the transcript flow', () => {
    const css = fs
      .readFileSync(path.resolve(import.meta.dirname, '../web/src/styles/app.css'), 'utf8')
      .replace(/\/\*[\s\S]*?\*\//g, '');
    const bodyOf = (selector: string) =>
      [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)]
        .filter((m) => m[1]!.split(',').map((s) => s.trim()).includes(selector))
        .map((m) => m[2]!)
        .join(';');
    const decl = (selector: string, prop: string) =>
      new RegExp(`(?:^|[;\\s])${prop}:\\s*([^;]+)`).exec(bodyOf(selector))?.[1]?.trim();
    assert.equal(decl('.selection-toolbar', 'position'), 'fixed');
    assert.equal(decl('.selection-toolbar', 'background'), 'var(--pop-bg)');
    assert.equal(decl('.selection-toolbar', 'border'), '1px solid var(--modal-edge)');
    assert.equal(decl('.selection-toolbar', 'height'), '34px');
    assert.equal(decl('.selection-toolbar-btn', 'color'), 'var(--n5)');
    assert.equal(decl('.selection-toolbar-btn:hover', 'background'), 'var(--pop-hover)');
  });
});
