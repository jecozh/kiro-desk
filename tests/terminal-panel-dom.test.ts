// Integrated terminal drawer: xterm lifecycle, authenticated WebSocket URL, resize
// wiring, theme palette, close button/unmount cleanup, and titlebar/shortcut toggles.

import { describe, it, before, beforeEach, after } from 'node:test';
import assert from 'node:assert/strict';
import { installDomGlobals, waitFor as waitForGlobal } from './helpers.js';

type Any = any;

let createElement: Any;
let act: Any;
let createRoot: Any;
let TerminalPanel: Any;
let buildTerminalSocketUrl: Any;
let readTerminalTheme: Any;
let DesktopTitlebar: Any;
let ResizeHandle: Any;
let useStore: Any;
let root: Any;
let host: HTMLElement;
let w: Any;
let dom: Any;
let origResizeObserver: Any;

const waitFor = (what: string, ok: () => boolean) => waitForGlobal(what, ok, 3000);

const click = (el: Element) =>
  act(async () => {
    el.dispatchEvent(new w.MouseEvent('click', { bubbles: true }));
  });

class FakeSocket {
  static OPEN = 1;
  static instances: FakeSocket[] = [];
  url: string;
  readyState = 0;
  binaryType = 'blob';
  sent: string[] = [];
  closed = 0;
  onopen: (() => void) | null = null;
  onmessage: ((event: MessageEvent) => void) | null = null;
  onclose: ((event: CloseEvent) => void) | null = null;
  onerror: (() => void) | null = null;

  constructor(url: string) {
    this.url = url;
    FakeSocket.instances.push(this);
  }

  send(data: string) {
    this.sent.push(data);
  }

  close() {
    this.closed++;
    this.readyState = 3;
  }

  open() {
    this.readyState = 1;
    this.onopen?.();
  }

  emitMessage(data: unknown) {
    this.onmessage?.({ data } as MessageEvent);
  }

  emitClose(code = 1000) {
    this.readyState = 3;
    this.onclose?.({ code } as CloseEvent);
  }
}

class FakeResizeObserver {
  static last: FakeResizeObserver | null = null;
  callback: ResizeObserverCallback;
  observed: Element[] = [];
  disconnected = false;

  constructor(callback: ResizeObserverCallback) {
    this.callback = callback;
    FakeResizeObserver.last = this;
  }

  observe(el: Element) {
    this.observed.push(el);
  }

  unobserve() {}

  disconnect() {
    this.disconnected = true;
  }

  trigger() {
    this.callback([], this as unknown as ResizeObserver);
  }
}

function makeFakeTerminal() {
  let nextSize: { cols: number; rows: number } | null = null;
  let dataCb: ((data: string) => void) | null = null;
  let resizeCb: (() => void) | null = null;
  let opened: HTMLElement | null = null;
  let focused = 0;
  let disposed = 0;
  let fitCalls = 0;
  const writes: (string | Uint8Array)[] = [];

  const terminal = {
    cols: 80,
    rows: 24,
    options: {} as Record<string, unknown>,
    loadAddon() {},
    open(el: HTMLElement) {
      opened = el;
    },
    write(data: string | Uint8Array, callback?: () => void) {
      writes.push(data);
      callback?.();
    },
    focus() {
      focused++;
    },
    onData(cb: (data: string) => void) {
      dataCb = cb;
      return {
        dispose() {
          if (dataCb === cb) dataCb = null;
        },
      };
    },
    onResize(cb: () => void) {
      resizeCb = cb;
      return {
        dispose() {
          if (resizeCb === cb) resizeCb = null;
        },
      };
    },
    dispose() {
      disposed++;
    },
  };

  const fitAddon = {
    fit() {
      fitCalls++;
      if (nextSize) {
        terminal.cols = nextSize.cols;
        terminal.rows = nextSize.rows;
        nextSize = null;
      }
    },
    dispose() {},
  };

  return {
    terminal,
    fitAddon,
    setNextSize(cols: number, rows: number) {
      nextSize = { cols, rows };
    },
    emitData(data: string) {
      dataCb?.(data);
    },
    emitResize() {
      resizeCb?.();
    },
    state() {
      return { opened, focused, disposed, fitCalls, writes };
    },
  };
}

const jsonFrames = (socket: FakeSocket) => socket.sent.map((raw) => JSON.parse(raw));

before(async () => {
  ({ dom, window: w, host, react: { createElement, act } } = await installDomGlobals([
    'localStorage',
    'MutationObserver',
  ]));
  ({ createRoot } = await import('react-dom/client'));
  ({ TerminalPanel, buildTerminalSocketUrl, readTerminalTheme } = await import(
    '../web/src/components/chat/TerminalPanel.js'
  ));
  ({ DesktopTitlebar } = await import('../web/src/components/layout/DesktopTitlebar.js'));
  ({ ResizeHandle } = await import('../web/src/components/common/ResizeHandle.js'));
  ({ useStore } = await import('../web/src/state/store.js'));
  origResizeObserver = (globalThis as Any).ResizeObserver;
});

after(() => {
  act(() => root?.unmount());
  (globalThis as Any).ResizeObserver = origResizeObserver;
  delete w.kiroDesktop;
  dom.window.close();
});

beforeEach(() => {
  FakeSocket.instances = [];
  FakeResizeObserver.last = null;
  (globalThis as Any).ResizeObserver = FakeResizeObserver;
  document.documentElement.setAttribute('data-theme', 'dark');
  useStore.setState({ terminalOpen: false, activeId: null, chats: [], projects: [] });
  act(() => {
    root?.unmount();
    root = createRoot(host);
  });
});

describe('TerminalPanel', () => {
  it('builds the authenticated WebSocket URL for the chat terminal route', () => {
    assert.equal(
      buildTerminalSocketUrl('c/1'),
      'wss://kiro-desk.test/ws/chats/c%2F1/terminal',
    );
  });

  it('reads dark and light palettes from theme tokens or fallbacks', () => {
    document.documentElement.setAttribute('data-theme', 'dark');
    assert.equal(readTerminalTheme().background, '#171717');
    document.documentElement.setAttribute('data-theme', 'light');
    assert.equal(readTerminalTheme().background, '#f9f9f9');
  });

  it('connects, streams input/output, resizes, and cleans up on close', async () => {
    const fake = makeFakeTerminal();
    const factoryOptions: Any[] = [];
    const terminalFactory = async (options: Any) => {
      factoryOptions.push(options);
      return { terminal: fake.terminal as Any, fitAddon: fake.fitAddon as Any };
    };
    let closed = 0;

    await act(async () => {
      root.render(
        createElement(TerminalPanel, {
          chatId: 'chat-1',
          onClose: () => closed++,
          terminalFactory,
          webSocketFactory: (url: string) => new FakeSocket(url) as Any,
        }),
      );
    });

    await waitFor('terminal and socket', () => {
      const state = fake.state();
      return Boolean(state.opened) && FakeSocket.instances.length === 1;
    });
    assert.equal(factoryOptions[0].theme.background, '#171717');
    assert.ok(factoryOptions[0].fontFamily.length > 0);
    assert.equal(fake.state().opened, host.querySelector('.terminal-body'));

    const socket = FakeSocket.instances[0]!;
    assert.equal(socket.url, 'wss://kiro-desk.test/ws/chats/chat-1/terminal');
    assert.equal(socket.binaryType, 'arraybuffer');
    assert.equal(host.querySelector('.terminal-panel')!.getAttribute('data-status'), 'connecting');

    await act(async () => {
      socket.open();
    });
    await waitFor('resize frame on open', () =>
      jsonFrames(socket).some((f) => f.type === 'resize' && f.cols === 80 && f.rows === 24),
    );
    assert.equal(host.querySelector('.terminal-panel')!.getAttribute('data-status'), 'connected');
    assert.ok(fake.state().focused >= 1, 'terminal receives focus on open');

    await act(async () => {
      fake.emitData('ls\r');
    });
    assert.ok(
      jsonFrames(socket).some((f) => f.type === 'input' && f.data === 'ls\r'),
      'terminal input is forwarded as a JSON input frame',
    );

    // A ResizeObserver trigger re-fits and sends the new dimensions.
    const observer = FakeResizeObserver.last!;
    assert.ok(observer, 'ResizeObserver wired to the terminal container');
    assert.equal(observer.observed[0], host.querySelector('.terminal-body'));
    fake.setNextSize(120, 40);
    await act(async () => {
      observer.trigger();
    });
    await waitFor('resized frame', () =>
      jsonFrames(socket).some((f) => f.type === 'resize' && f.cols === 120 && f.rows === 40),
    );

    // Server PTY output arrives as binary and is written to xterm on the next frame.
    await act(async () => {
      socket.emitMessage(new Uint8Array([104, 105]).buffer);
    });
    await waitFor('output written', () => {
      const lastWrite = fake.state().writes.at(-1);
      return lastWrite instanceof Uint8Array && new TextDecoder().decode(lastWrite) === 'hi';
    });

    // Server error control frames update the status text.
    await act(async () => {
      socket.emitMessage('{"type":"error","message":"boom"}');
    });
    assert.equal(host.querySelector('.terminal-panel')!.getAttribute('data-status'), 'error');

    // Theme attribute changes repaint the terminal palette.
    await act(async () => {
      document.documentElement.setAttribute('data-theme', 'light');
    });
    await waitFor('light theme applied', () =>
      (fake.terminal.options as Any).theme?.background === '#f9f9f9',
    );

    await click(host.querySelector('button[aria-label="Close terminal"]')!);
    assert.equal(closed, 1);

    act(() => root.unmount());
    root = null;
    assert.equal(socket.closed, 1, 'unmount closes the terminal WebSocket');
    assert.ok(fake.state().disposed >= 1, 'unmount disposes xterm');
    assert.equal(observer.disconnected, true, 'unmount disconnects ResizeObserver');
  });

  it('marks the terminal unauthorized when the server closes with 1008', async () => {
    const fake = makeFakeTerminal();
    const terminalFactory = async () => ({
      terminal: fake.terminal as Any,
      fitAddon: fake.fitAddon as Any,
    });
    await act(async () => {
      root.render(
        createElement(TerminalPanel, {
          chatId: 'chat-2',
          terminalFactory,
          webSocketFactory: (url: string) => new FakeSocket(url) as Any,
        }),
      );
    });
    await waitFor('socket connected', () => FakeSocket.instances.length === 1);
    const socket = FakeSocket.instances[0]!;
    await act(async () => {
      socket.open();
      socket.emitClose(1008);
    });
    assert.equal(
      host.querySelector('.terminal-panel')!.getAttribute('data-status'),
      'unauthorized',
    );
    assert.equal(host.querySelector('button[aria-label="Close terminal"]'), null);
    act(() => root.unmount());
    root = null;
  });
});

describe('terminal toggles', () => {
  it('DesktopTitlebar terminal button toggles the store drawer state', async () => {
    w.kiroDesktop = {
      isDesktop: true,
      platform: 'darwin',
      getServerInfo: async () => ({ url: 'http://127.0.0.1:4319' }),
      isMaximized: async () => false,
      toggleMaximize: async () => false,
    };
    useStore.setState({ activeId: 'c1' });
    await act(async () => {
      root.render(createElement(DesktopTitlebar));
      await Promise.resolve();
    });
    const button = host.querySelector('button[aria-label="Toggle terminal"]') as HTMLElement;
    assert.ok(button, 'titlebar exposes a terminal toggle');
    await click(button);
    assert.equal(useStore.getState().terminalOpen, true);
    assert.equal(button.getAttribute('aria-pressed'), 'true');
    await click(button);
    assert.equal(useStore.getState().terminalOpen, false);
    delete w.kiroDesktop;
  });

  it('top ResizeHandle drags upward to grow the drawer and supports arrows', async () => {
    const changes: number[] = [];
    const commits: number[] = [];
    let resets = 0;
    await act(async () => {
      root.render(
        createElement(ResizeHandle, {
          side: 'top',
          value: 240,
          min: 120,
          max: 520,
          defaultValue: 240,
          label: 'Resize terminal',
          onChange: (n: number) => changes.push(n),
          onCommit: (n: number) => commits.push(n),
          onReset: () => {
            resets++;
          },
        }),
      );
    });
    const sep = host.querySelector('[role="separator"]') as HTMLElement;
    assert.ok(sep);
    assert.equal(sep.getAttribute('aria-orientation'), 'horizontal');

    await act(async () => {
      sep.dispatchEvent(
        new w.MouseEvent('pointerdown', { bubbles: true, button: 0, clientY: 500 }),
      );
      w.dispatchEvent(new w.MouseEvent('pointermove', { bubbles: true, clientY: 460 }));
      w.dispatchEvent(new w.MouseEvent('pointerup', { bubbles: true, clientY: 460 }));
    });
    assert.equal(changes.at(-1), 280, 'dragging upward increases height');
    assert.equal(commits.at(-1), 280);

    await act(async () => {
      sep.dispatchEvent(new w.KeyboardEvent('keydown', { key: 'ArrowUp', bubbles: true }));
    });
    assert.equal(changes.at(-1), 256);
    await act(async () => {
      sep.dispatchEvent(new w.KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }));
    });
    assert.equal(changes.at(-1), 224);
    await act(async () => {
      sep.dispatchEvent(new w.MouseEvent('dblclick', { bubbles: true }));
    });
    assert.equal(resets, 1);
  });
});
