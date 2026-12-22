// The transcript read as a work log: mono turn headers above every turn, user prompts
// left-aligned as log entries, and compaction/error rows with mono timestamps. Rendered in
// jsdom following tests/transcript-dom.test.ts; jsdom computes no layout, so the fixed
// header slot and alignment are checked as CSS rules too.

import { describe, it, before, beforeEach, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import type { TranscriptItem } from '@kiro-desk/shared';
import { installDomGlobals } from './helpers.js';

type Any = any;

let createElement: Any;
let act: Any;
let createRoot: Any;
let TranscriptEntries: Any;
let groupToolCalls: Any;
let useStore: Any;
let root: Any;
let host: HTMLElement;

const STYLES = path.resolve(import.meta.dirname, '../web/src/styles');
const APP = fs
  .readFileSync(path.join(STYLES, 'app.css'), 'utf8')
  .replace(/\/\*[\s\S]*?\*\//g, '');
const rules = [...APP.matchAll(/([^{}]+)\{([^{}]*)\}/g)].map((m) => ({
  selectors: m[1]!.split(',').map((s) => s.trim().replace(/\s+/g, ' ')),
  body: m[2]!,
}));
const css = (selector: string) =>
  rules.filter((r) => r.selectors.includes(selector)).map((r) => r.body).join(';');
const decl = (selector: string, prop: string) =>
  new RegExp(`(?:^|[;\\s])${prop}:\\s*([^;]+)`).exec(css(selector))?.[1]?.trim();

const localTime = (hours: number, minutes: number) =>
  new Date(2026, 0, 2, hours, minutes, 0, 0).getTime();
const clock = (hours: number, minutes: number) =>
  `${String(hours).padStart(2, '0')}:${String(minutes).padStart(2, '0')}`;

const prompt = (id: string, text: string, extra: Record<string, unknown> = {}): TranscriptItem =>
  ({ type: 'message', message: { id, role: 'user', text, ...extra } }) as TranscriptItem;
const reply = (id: string, text: string, extra: Record<string, unknown> = {}): TranscriptItem =>
  ({ type: 'message', message: { id, role: 'assistant', text, ...extra } }) as TranscriptItem;

const show = (items: TranscriptItem[]) => {
  act(() => {
    useStore.setState({ activeId: 's1', items, pending: [] });
    root?.unmount();
    root = createRoot(host);
    root.render(
      createElement(TranscriptEntries, {
        entries: groupToolCalls(items),
        lastActive: false,
        chatId: 's1',
        onOpenFile: () => {},
      }),
    );
  });
};

const headers = () => [...host.querySelectorAll('.turn-header')];
const headerTexts = () => headers().map((h) => h.textContent);

before(async () => {
  ({ host, react: { createElement, act } } = await installDomGlobals());
  // MarkdownRenderer preloads katex when idle, which jsdom cannot import; skip it.
  (globalThis as Any).requestIdleCallback = () => 0;
  ({ createRoot } = await import('react-dom/client'));
  ({ TranscriptEntries } = await import('../web/src/components/chat/TranscriptEntries.js'));
  ({ groupToolCalls } = await import('../web/src/util/toolGroups.js'));
  ({ useStore } = await import('../web/src/state/store.js'));
});

after(() => {
  act(() => root?.unmount());
});

beforeEach(() => {
  useStore.getState().clearActive();
});

describe('turn headers (rendered in a DOM)', () => {
  it('labels the user and assistant turns with local HH:MM and the model when present', () => {
    show([
      prompt('u1', 'Run the tests', { timestamp: localTime(9, 5) }),
      reply('a1', 'All green.', { timestamp: localTime(9, 7), modelId: 'claude-sonnet-4' }),
    ]);

    assert.deepEqual(headerTexts(), [
      `you · ${clock(9, 5)}`,
      `kiro · claude-sonnet-4 · ${clock(9, 7)}`,
    ]);
    for (const h of headers()) {
      assert.equal(h.getAttribute('role'), 'heading');
      assert.equal(h.getAttribute('aria-level'), '3');
    }
  });

  it('keeps the header structure when timestamp and model are absent', () => {
    show([prompt('u1', 'Hello'), reply('a1', 'Hi')]);

    assert.deepEqual(headerTexts(), ['you', 'kiro']);
    assert.equal(headers()[0]!.querySelector('.turn-header-label')?.textContent, 'you');
    assert.equal(headers()[1]!.querySelector('.turn-header-label')?.textContent, 'kiro');
  });

  it('renders only the available parts when just the timestamp or just the model is present', () => {
    show([
      prompt('u1', 'Hello', { timestamp: localTime(14, 2) }),
      reply('a1', 'Hi', { modelId: 'auto' }),
    ]);

    assert.deepEqual(headerTexts(), [`you · ${clock(14, 2)}`, 'kiro · auto']);
  });

  it('does not start a new turn for a steered message', () => {
    show([
      prompt('u1', 'Main prompt', { messageId: 'm1', timestamp: localTime(10, 0) }),
      prompt('u2', 'Also check this', { steer: true, timestamp: localTime(10, 1) }),
      reply('a1', 'Done.', { timestamp: localTime(10, 2), modelId: 'auto' }),
    ]);

    assert.deepEqual(headerTexts(), [`you · ${clock(10, 0)}`, `kiro · auto · ${clock(10, 2)}`]);
    assert.ok(host.textContent?.includes('Also check this'), 'the steer stays inside the turn');
  });

  it('opens a turn once even when tool calls precede the reply', () => {
    const tool: TranscriptItem = {
      type: 'tool_call',
      tool: { id: 't1', name: 'shell', title: 'shell', status: 'completed', content: [], input: {} },
    } as unknown as TranscriptItem;
    show([
      prompt('u1', 'Fix it', { timestamp: localTime(11, 0) }),
      tool,
      reply('a1', 'Fixed.', { timestamp: localTime(11, 3), modelId: 'claude-sonnet-4' }),
    ]);

    assert.deepEqual(headerTexts(), [
      `you · ${clock(11, 0)}`,
      `kiro · claude-sonnet-4 · ${clock(11, 3)}`,
    ]);
    const order = [...host.querySelectorAll('.turn-header, .toolline, .msg-assistant')].map(
      (el) => el.className.split(' ')[0],
    );
    assert.equal(order[0], 'turn-header');
    assert.equal(order[1], 'turn-header', 'the kiro header sits above the tool call');
  });

  it('starts a fresh pair of headers for the next prompt', () => {
    show([
      prompt('u1', 'First', { timestamp: localTime(8, 0) }),
      reply('a1', 'One', { timestamp: localTime(8, 1), modelId: 'm' }),
      prompt('u2', 'Second', { timestamp: localTime(8, 2) }),
      reply('a2', 'Two', { timestamp: localTime(8, 3), modelId: 'm' }),
    ]);

    assert.deepEqual(headerTexts(), [
      `you · ${clock(8, 0)}`,
      `kiro · m · ${clock(8, 1)}`,
      `you · ${clock(8, 2)}`,
      `kiro · m · ${clock(8, 3)}`,
    ]);
  });
});

describe('log entry rows (rendered in a DOM)', () => {
  it('shows mono timestamps on failed, interrupted and compacted rows', () => {
    show([
      prompt('u1', 'Run it', { timestamp: localTime(13, 0) }),
      {
        type: 'turn_error',
        id: 'e1',
        message: 'kiro-cli crashed',
        timestamp: localTime(13, 4),
      } as TranscriptItem,
    ]);
    assert.equal(host.querySelector('.turn-end .log-time')?.textContent, clock(13, 4));
    assert.equal(host.querySelector('.turn-end-text')?.textContent, 'Turn failed');

    show([
      prompt('u1', 'Run it', { timestamp: localTime(13, 0) }),
      { type: 'turn_interrupted', id: 'i1', timestamp: localTime(13, 6) } as TranscriptItem,
    ]);
    assert.equal(host.querySelector('.turn-end .log-time')?.textContent, clock(13, 6));

    show([
      { type: 'compaction', id: 'c1', summary: 'Earlier work.', timestamp: localTime(13, 9) } as TranscriptItem,
    ]);
    assert.equal(host.querySelector('.compaction .log-time')?.textContent, clock(13, 9));
    assert.equal(host.querySelector('.compaction-label')?.textContent, 'Conversation compacted');
  });

  it('leaves the timestamp out of a row that has none', () => {
    show([{ type: 'compaction', id: 'c1', summary: 'Earlier work.' } as TranscriptItem]);
    assert.equal(host.querySelector('.compaction .log-time'), null);
  });
});

describe('work log CSS contract', () => {
  it('reserves a fixed-height mono header slot with a hairline rule and ellipsis', () => {
    assert.equal(decl('.turn-header', 'height'), '26px');
    assert.equal(decl('.turn-header', 'border-bottom'), '1px solid var(--n2)');
    assert.equal(decl('.turn-header', 'overflow'), 'hidden');
    assert.equal(decl('.turn-header-label', 'height'), '17px');
    assert.equal(decl('.turn-header-label', 'font-family'), 'var(--font-mono)');
    assert.equal(decl('.turn-header-label', 'white-space'), 'nowrap');
    assert.equal(decl('.turn-header-label', 'overflow'), 'hidden');
    assert.equal(decl('.turn-header-label', 'text-overflow'), 'ellipsis');
  });

  it('makes the user entry a right-aligned bubble with opacity-revealed actions', () => {
    assert.equal(decl('.msg-user', 'align-self'), 'flex-end');
    assert.equal(decl('.msg-user', 'max-width'), '80%');
    assert.equal(decl('.msg-user', 'background'), 'var(--n1)');
    assert.equal(decl('.msg-user', 'border-radius'), 'var(--r-bubble)');
    assert.equal(decl('.msg-user', 'padding'), '10px 16px');
    assert.equal(decl('.msg-user-wrap', 'align-self'), 'flex-end');
    assert.equal(decl('.msg-user-actions', 'position'), 'absolute');
    assert.equal(decl('.msg-user-actions', 'right'), '100%');
    assert.equal(decl('.msg-user-actions', 'left'), undefined);
    assert.equal(decl('.msg-user-actions', 'padding-right'), '6px');
    assert.equal(decl('.msg-user-actions', 'opacity'), '0');
    assert.doesNotMatch(css('.msg-user'), /border-(left|right)(-width|-color|-style)?\s*:/);
  });

  it('sets log row timestamps in mono', () => {
    assert.equal(decl('.log-time', 'font-family'), 'var(--font-mono)');
    assert.equal(decl('.log-time', 'font-variant-numeric'), 'tabular-nums');
  });
});
