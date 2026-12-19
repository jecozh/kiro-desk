// Markup the phase-3 styling relies on, rendered in jsdom: the code block header, the table
// wrapper and the failed tool line's icon. jsdom applies no stylesheet and measures nothing,
// so this proves structure and behaviour, not how any of it looks.

import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { installDomGlobals } from './helpers.js';

type Any = any;

let createElement: Any;
let act: Any;
let createRoot: Any;
let CodeBlock: Any;
let MarkdownRenderer: Any;
let ToolCallCard: Any;
let root: Any;
let host: HTMLElement;
let dom: Any;
const copied: string[] = [];

const mount = (el: Any) => {
  root = createRoot(host);
  act(() => root.render(el));
};
const unmount = () => {
  act(() => root?.unmount());
  root = null;
};

before(async () => {
  ({ dom, host, react: { createElement, act } } = await installDomGlobals());
  Object.defineProperty(globalThis, 'navigator', {
    value: { userAgent: 'node', clipboard: { writeText: (t: string) => (copied.push(t), Promise.resolve()) } },
    configurable: true,
  });
  // MarkdownRenderer preloads KaTeX's stylesheet when idle, which node cannot import.
  (globalThis as Any).requestIdleCallback = () => 0;
  ({ createRoot } = await import('react-dom/client'));
  ({ CodeBlock } = await import('../web/src/components/chat/CodeBlock.js'));
  ({ MarkdownRenderer } = await import('../web/src/components/chat/MarkdownRenderer.js'));
  ({ ToolCallCard } = await import('../web/src/components/chat/ToolCallCard.js'));
});

after(() => {
  unmount();
  dom.window.close();
});

describe('CodeBlock header', () => {
  it('shows the language on the left and an icon-only copy button on the right', () => {
    mount(createElement(CodeBlock, { code: 'let answer = 42', lang: 'ts' }));
    const bar = host.querySelector('.codeblock > .codeblock-bar')!;
    assert.ok(bar, 'the header row exists above the code');
    assert.equal(bar.firstElementChild!.className, 'codeblock-lang');
    assert.equal(bar.querySelector('.codeblock-lang')!.textContent, 'ts');
    const button = bar.querySelector('button.codeblock-copy') as HTMLButtonElement;
    assert.equal(button.getAttribute('aria-label'), 'Copy code');
    assert.equal(button.textContent, '', 'no text label: an SVG icon');
    assert.ok(button.querySelector('svg'));
    assert.equal(bar.lastElementChild, button, 'the button is on the right');
    unmount();
  });

  it('labels an untagged fence "text"', () => {
    mount(createElement(CodeBlock, { code: 'plain', lang: '' }));
    assert.equal(host.querySelector('.codeblock-lang')!.textContent, 'text');
    unmount();
  });

  it('copies the code and marks the button copied', () => {
    mount(createElement(CodeBlock, { code: 'echo hi', lang: 'bash' }));
    const button = host.querySelector('.codeblock-copy') as HTMLButtonElement;
    act(() => {
      button.dispatchEvent(new (globalThis as Any).MouseEvent('click', { bubbles: true }));
    });
    assert.deepEqual(copied, ['echo hi']);
    assert.ok(button.classList.contains('is-copied'));
    assert.equal(button.getAttribute('aria-label'), 'Copy code', 'the accessible name does not change');
    unmount();
  });
});

describe('markdown tables', () => {
  it('wraps each table in .md-table, the box that scrolls sideways', () => {
    mount(createElement(MarkdownRenderer, { text: '| a | b |\n| - | - |\n| 1 | 2 |\n' }));
    const wrap = host.querySelector('.md > .md-table') as HTMLElement;
    assert.ok(wrap, 'the wrapper is a direct child of .md');
    assert.equal(wrap.children.length, 1);
    assert.equal(wrap.firstElementChild!.tagName, 'TABLE');
    assert.equal(wrap.querySelectorAll('th').length, 2);
    unmount();
  });
});

describe('failed tool line', () => {
  const tool = (status: string) => ({
    id: 't1',
    name: 'shell',
    title: 'shell',
    status,
    input: { command: 'false' },
    content: [],
  });

  it('carries a Failed icon as well as the red text', () => {
    mount(createElement(ToolCallCard, { tool: tool('failed') }));
    const line = host.querySelector('.toolline') as HTMLElement;
    assert.ok(line.classList.contains('is-failed'));
    const status = line.querySelector('.toolline-status') as HTMLElement;
    assert.equal(status.getAttribute('role'), 'img');
    assert.equal(status.getAttribute('aria-label'), 'Failed');
    assert.ok(status.querySelector('svg'));
    assert.equal(line.firstElementChild, status, 'the icon leads the line');
    unmount();
  });

  it('has no icon on a completed call', () => {
    mount(createElement(ToolCallCard, { tool: tool('completed') }));
    assert.equal(host.querySelector('.toolline-status'), null);
    unmount();
  });
});
