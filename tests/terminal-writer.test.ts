// Batched terminal output writer: frame coalescing, write-callback backpressure,
// per-write byte cap, and clean disposal.

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { TerminalWriter } from '../web/src/util/terminalWriter.js';

function makeScheduler() {
  let nextId = 1;
  let requested = 0;
  const pending = new Map<number, () => void>();
  return {
    requestFrame(callback: () => void) {
      requested++;
      const id = nextId++;
      pending.set(id, callback);
      return id;
    },
    cancelFrame(id: number) {
      pending.delete(id);
    },
    runFrame() {
      if (pending.size === 0) return false;
      const callbacks = [...pending.values()];
      pending.clear();
      for (const callback of callbacks) callback();
      return true;
    },
    pending: () => pending.size,
    requested: () => requested,
  };
}

function makeTarget() {
  const writes: Uint8Array[] = [];
  const callbacks: (() => void)[] = [];
  let autoComplete = true;
  return {
    target: {
      write(data: string | Uint8Array, callback?: () => void) {
        writes.push(typeof data === 'string' ? new TextEncoder().encode(data) : data);
        if (callback) callbacks.push(callback);
        if (autoComplete) callback?.();
      },
    },
    writes,
    deferCallbacks() {
      autoComplete = false;
    },
    completeWrite() {
      callbacks.shift()?.();
    },
    pendingCallbacks: () => callbacks.length,
  };
}

const bytes = (text: string) => new TextEncoder().encode(text);
const textOf = (data: Uint8Array) => new TextDecoder().decode(data);

describe('TerminalWriter', () => {
  it('coalesces chunks queued in one frame into a single write', () => {
    const scheduler = makeScheduler();
    const terminal = makeTarget();
    const writer = new TerminalWriter(terminal.target, scheduler);

    writer.push(bytes('he'));
    writer.push(bytes('ll'));
    writer.push(bytes('o'));
    assert.equal(terminal.writes.length, 0, 'no synchronous write before the frame');
    assert.equal(scheduler.requested(), 1, 'one frame scheduled for the batch');
    assert.equal(scheduler.pending(), 1);

    assert.equal(scheduler.runFrame(), true);
    assert.equal(terminal.writes.length, 1);
    assert.equal(textOf(terminal.writes[0]!), 'hello');
    assert.equal(scheduler.requested(), 1);
    writer.dispose();
  });

  it('holds the next flush until the write callback fires', () => {
    const scheduler = makeScheduler();
    const terminal = makeTarget();
    terminal.deferCallbacks();
    const writer = new TerminalWriter(terminal.target, scheduler);

    writer.push(bytes('first'));
    scheduler.runFrame();
    assert.equal(terminal.writes.length, 1);
    assert.equal(terminal.pendingCallbacks(), 1);

    writer.push(bytes('sec'));
    writer.push(bytes('ond'));
    assert.equal(scheduler.pending(), 0, 'no frame scheduled while a write is in flight');
    assert.equal(scheduler.runFrame(), false);
    assert.equal(terminal.writes.length, 1, 'no second write before the callback');

    terminal.completeWrite();
    assert.equal(scheduler.pending(), 1, 'callback schedules the next frame');
    scheduler.runFrame();
    assert.equal(terminal.writes.length, 2);
    assert.equal(textOf(terminal.writes[1]!), 'second');
    terminal.completeWrite();
    writer.dispose();
  });

  it('caps batch size and preserves order across frames', () => {
    const scheduler = makeScheduler();
    const terminal = makeTarget();
    const writer = new TerminalWriter(terminal.target, { ...scheduler, maxWriteBytes: 4 });

    writer.push(bytes('abcdefghij'));
    scheduler.runFrame();
    assert.equal(terminal.writes.length, 1);
    assert.equal(textOf(terminal.writes[0]!), 'abcd');
    scheduler.runFrame();
    assert.equal(textOf(terminal.writes[1]!), 'efgh');
    scheduler.runFrame();
    assert.equal(textOf(terminal.writes[2]!), 'ij');
    assert.equal(terminal.writes.map(textOf).join(''), 'abcdefghij');
    writer.dispose();
  });

  it('drops queued output and cancels the frame on dispose', () => {
    const scheduler = makeScheduler();
    const terminal = makeTarget();
    const writer = new TerminalWriter(terminal.target, scheduler);

    writer.push(bytes('pending'));
    assert.equal(scheduler.pending(), 1);
    writer.dispose();
    assert.equal(scheduler.pending(), 0, 'pending frame cancelled');
    assert.equal(scheduler.runFrame(), false);
    assert.equal(terminal.writes.length, 0);
  });

  it('does not reschedule from a late write callback after dispose', () => {
    const scheduler = makeScheduler();
    const terminal = makeTarget();
    terminal.deferCallbacks();
    const writer = new TerminalWriter(terminal.target, scheduler);

    writer.push(bytes('one'));
    scheduler.runFrame();
    writer.push(bytes('two'));
    writer.dispose();
    const requested = scheduler.requested();
    terminal.completeWrite();
    assert.equal(scheduler.pending(), 0);
    assert.equal(scheduler.requested(), requested);
    assert.equal(terminal.writes.length, 1);
  });
});
