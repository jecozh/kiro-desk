// Dialogs, the search palette, dropdown check marks and the token gate, rendered in jsdom.
// jsdom applies no stylesheet and measures nothing: this proves wiring (focus, keys, markup),
// not layout. It has no layout, so every element reports no client rects; the focus trap
// skips elements with none, so the test gives each one a box.

import { describe, it, before, beforeEach, afterEach, after } from 'node:test';
import assert from 'node:assert/strict';
import type { ChatSummary } from '@kiro-desk/shared';
import { installDomGlobals } from './helpers.js';

type Any = any;

let createElement: Any;
let act: Any;
let createRoot: Any;
let ConfirmDialog: Any;
let SearchModal: Any;
let Dropdown: Any;
let TokenGate: Any;
let useModalFocus: Any;
let useRef: Any;
let sessionController: Any;
let root: Any;
let host: HTMLElement;
let w: Any;

const key = (target: Element, k: string, init: Any = {}) =>
  act(() => {
    target.dispatchEvent(new w.KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true, ...init }));
  });
const click = (el: Element | null) => act(() => (el as HTMLElement).dispatchEvent(new w.MouseEvent('click', { bubbles: true })));
const mount = (el: Any) =>
  act(() => {
    root?.unmount();
    root = createRoot(host);
    root.render(el);
  });
const active = () => w.document.activeElement as HTMLElement;

before(async () => {
  ({ window: w, host, react: { createElement, act } } = await installDomGlobals(['localStorage']));
  w.HTMLElement.prototype.getClientRects = () => [{}];
  w.HTMLElement.prototype.scrollIntoView = () => {};
  ({ createRoot } = await import('react-dom/client'));
  ({ ConfirmDialog } = await import('../web/src/components/common/ConfirmDialog.js'));
  ({ SearchModal } = await import('../web/src/components/sessions/SearchModal.js'));
  ({ Dropdown } = await import('../web/src/components/common/Dropdown.js'));
  ({ TokenGate } = await import('../web/src/components/common/TokenGate.js'));
  ({ sessionController } = await import('../web/src/state/sessionController.js'));
  ({ useModalFocus } = await import('../web/src/components/common/useModalFocus.js'));
  ({ useRef } = await import('react'));
});

afterEach(() => {
  act(() => root?.unmount());
  root = undefined;
  w.document.body.innerHTML = '<div id="host"></div>';
  host = w.document.getElementById('host');
});
beforeEach(() => {
  sessionController.attach({ navigate: () => {}, onLock: () => {} });
});
after(() => act(() => root?.unmount()));

describe('a dialog holds and returns keyboard focus', () => {
  /** An opener on the page, focused, then the dialog on top. */
  function open(onCancel: () => void = () => {}, onConfirm: () => void = () => {}) {
    const opener = w.document.createElement('button');
    opener.textContent = 'Delete…';
    // Beside the host, not in it: React empties the container it renders into.
    w.document.body.appendChild(opener);
    opener.focus();
    mount(createElement(ConfirmDialog, { title: 'Delete session?', message: 'Gone.', confirmLabel: 'Delete', danger: true, onConfirm, onCancel }));
    return opener as HTMLElement;
  }

  it('Escape cancels', () => {
    let cancelled = 0;
    open(() => cancelled++);
    key(w.document.body, 'Escape');
    assert.equal(cancelled, 1);
  });

  it('keeps Tab and Shift+Tab inside the dialog, wrapping at both ends', () => {
    open();
    const modal = w.document.body.querySelector('.confirm-modal') as HTMLElement;
    const [cancel, confirm] = [...modal.querySelectorAll('button')] as HTMLElement[];
    assert.equal(active(), confirm, 'the confirm button takes focus');
    key(confirm, 'Tab');
    assert.equal(active(), cancel, 'Tab from the last control wraps to the first');
    key(cancel, 'Tab', { shiftKey: true });
    assert.equal(active(), confirm, 'Shift+Tab from the first wraps to the last');
  });

  it('pulls focus back in if it was outside when Tab is pressed', () => {
    const opener = open();
    opener.focus();
    key(opener, 'Tab');
    assert.ok(w.document.body.querySelector('.confirm-modal')!.contains(active()));
  });

  it('gives focus back to the control that opened it when it closes', () => {
    const opener = open();
    assert.notEqual(active(), opener);
    act(() => root.unmount());
    root = createRoot(host);
    assert.equal(active(), opener);
  });

  it('parks focus on the panel itself when nothing inside takes it, without a ring', () => {
    // A sheet-like dialog whose first control is not autofocused.
    const opener = w.document.createElement('button');
    w.document.body.appendChild(opener);
    opener.focus();
    function Panel() {
      const ref = useRef(null);
      useModalFocus(ref);
      return createElement('div', { ref, className: 'sheet', role: 'dialog' }, createElement('button', null, 'ok'));
    }
    mount(createElement(Panel));
    const panel = host.querySelector('.sheet') as HTMLElement;
    assert.equal(active(), panel);
    assert.equal(panel.tabIndex, -1);
    // The browser's own Tab then moves to the first control; the trap must not block it.
    const tab = new w.KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true });
    panel.dispatchEvent(tab);
    assert.equal(tab.defaultPrevented, false);
  });
});

describe('the search palette', () => {
  const chats = [
    { chatId: 'a', title: 'Alpha', updatedAt: new Date().toISOString() },
    { chatId: 'b', title: 'Beta', updatedAt: new Date().toISOString() },
  ] as unknown as ChatSummary[];
  const rows = () => [...w.document.body.querySelectorAll('.search-result')] as HTMLElement[];
  const show = (onClose: () => void = () => {}) =>
    mount(createElement(SearchModal, { sessions: chats, onOpen: () => {}, onClose }));

  it('closes on Escape from a result, not only from the input', () => {
    let closed = 0;
    show(() => closed++);
    const second = rows()[1]!;
    second.focus();
    key(second, 'Escape');
    assert.equal(closed, 1);
  });

  it('is a listbox of options, and the keyboard-selected one is marked in markup and with its enter hint', () => {
    show();
    const list = w.document.body.querySelector('.search-results')!;
    assert.equal(list.getAttribute('role'), 'listbox');
    assert.deepEqual(rows().map((r) => r.getAttribute('role')), ['option', 'option']);
    assert.deepEqual(rows().map((r) => r.getAttribute('aria-selected')), ['true', 'false']);
    const input = w.document.body.querySelector('.search-modal-input') as HTMLElement;
    key(input, 'ArrowDown');
    assert.deepEqual(rows().map((r) => r.getAttribute('aria-selected')), ['false', 'true']);
    assert.equal(input.getAttribute('aria-activedescendant'), 'search-hit-b');
    assert.ok(rows()[1]!.classList.contains('is-active'));
    for (const r of rows()) assert.ok(r.querySelector('svg.search-result-enter'), 'each row reserves the hint, so none changes size');
  });

  it('hands focus back to the Search button on close', () => {
    const opener = w.document.createElement('button');
    w.document.body.appendChild(opener);
    opener.focus();
    show();
    act(() => root.unmount());
    root = createRoot(host);
    assert.equal(active(), opener);
  });
});

describe('a selected dropdown option', () => {
  it('shows a check icon, not only a colour', () => {
    mount(
      createElement(Dropdown, {
        ariaLabel: 'Agent',
        value: 'b',
        onChange: () => {},
        options: [
          { value: 'a', label: 'Alpha' },
          { value: 'b', label: 'Beta' },
        ],
      }),
    );
    click(host.querySelector('button[aria-label="Agent"]'));
    const options = [...host.querySelectorAll('.dd-option')] as HTMLElement[];
    assert.equal(options.length, 2);
    assert.equal(options[0]!.querySelector('.dd-check svg'), null);
    assert.ok(options[1]!.classList.contains('is-selected'));
    assert.ok(options[1]!.querySelector('.dd-check svg'), 'the chosen option carries the check');
    assert.equal(options[1]!.getAttribute('aria-selected'), 'true');
  });
});

describe('the token gate', () => {
  const real = globalThis.fetch;
  afterEach(() => {
    globalThis.fetch = real;
    w.document.documentElement.removeAttribute('data-theme');
  });

  for (const theme of ['dark', 'light']) {
    it(`renders its logo, field and a full-width primary button in the ${theme} theme`, () => {
      w.document.documentElement.setAttribute('data-theme', theme);
      mount(createElement(TokenGate, { onReady: () => {} }));
      assert.equal(w.document.documentElement.getAttribute('data-theme'), theme);
      assert.ok(host.querySelector('img.gate-logo'));
      const input = host.querySelector('input.gate-input') as HTMLInputElement;
      assert.equal(input.type, 'password');
      assert.equal(input.getAttribute('aria-label'), 'Access token');
      const button = host.querySelector('button.btn-primary.gate-btn');
      assert.equal(button?.textContent, 'Continue');
      assert.match(host.querySelector('.gate-hint')?.textContent ?? '', /kiro-desk token/);
    });
  }

  it('puts an error under the button, so the button does not move when it appears', async () => {
    globalThis.fetch = (async () => ({ status: 401, ok: false, text: async () => '' })) as Any;
    mount(createElement(TokenGate, { onReady: () => {} }));
    const button = host.querySelector('button.gate-btn') as HTMLElement;
    const before = [...host.querySelector('.gate')!.children].indexOf(button);
    await act(async () => button.click());
    const error = host.querySelector('.gate-error');
    assert.equal(error?.textContent, 'Unauthorized');
    assert.equal(error?.getAttribute('role'), 'alert');
    const kids = [...host.querySelector('.gate')!.children];
    assert.equal(kids.indexOf(button), before, 'the button keeps its place in the column');
    assert.ok(kids.indexOf(error!) > kids.indexOf(button), 'the error comes after it');
  });
});
