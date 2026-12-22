import { useEffect, useRef, useState } from 'react';
import type { ITerminalOptions, ITheme, Terminal } from '@xterm/xterm';
import type { FitAddon } from '@xterm/addon-fit';
import type { WebglAddon } from '@xterm/addon-webgl';
import { CloseIcon, TerminalIcon } from '../common/icons.js';
import { TerminalWriter } from '../../util/terminalWriter.js';

export interface TerminalBundle {
  terminal: Terminal;
  fitAddon: FitAddon;
  /** Default factory only: activates the WebGL renderer after `terminal.open()`. */
  attachWebgl?: (terminal: Terminal) => WebglAddon | null;
}

export interface TerminalFactoryOptions {
  theme: ITheme;
  fontFamily: string;
  fontSize: number;
}

export type TerminalFactory = (options: TerminalFactoryOptions) => Promise<TerminalBundle>;

export interface TerminalPanelProps {
  chatId: string;
  onClose?: () => void;
  /** Tests inject a fake xterm instead of loading the real package. */
  terminalFactory?: TerminalFactory;
  /** Tests inject a fake WebSocket; the browser default is the global WebSocket. */
  webSocketFactory?: (url: string) => WebSocket;
}

type TerminalStatus = 'connecting' | 'connected' | 'closed' | 'error' | 'unauthorized';

const STATUS_LABEL: Record<TerminalStatus, string> = {
  connecting: 'Connecting…',
  connected: 'Connected',
  closed: 'Disconnected',
  error: 'Connection failed',
  unauthorized: 'Unauthorized',
};

const WS_OPEN = 1;

const DARK_THEME: ITheme = {
  background: '#171717',
  foreground: '#ececec',
  cursor: '#5aa2ff',
  cursorAccent: '#171717',
  selectionBackground: '#3a3a3a',
  selectionForeground: '#ececec',
  black: '#5a5a5a',
  red: '#ff6b6b',
  green: '#4ade80',
  yellow: '#e8c454',
  blue: '#5aa2ff',
  magenta: '#c792ea',
  cyan: '#4fd1c5',
  white: '#ececec',
  brightBlack: '#9b9b9b',
  brightRed: '#ff6b6b',
  brightGreen: '#4ade80',
  brightYellow: '#e8c454',
  brightBlue: '#7db4ff',
  brightMagenta: '#c792ea',
  brightCyan: '#4fd1c5',
  brightWhite: '#ffffff',
};

const LIGHT_THEME: ITheme = {
  background: '#f9f9f9',
  foreground: '#0d0d0d',
  cursor: '#0a68e0',
  cursorAccent: '#f9f9f9',
  selectionBackground: '#e3e3e3',
  selectionForeground: '#0d0d0d',
  black: '#6b6b6b',
  red: '#c62828',
  green: '#157a3a',
  yellow: '#8a6100',
  blue: '#0a68e0',
  magenta: '#8e3fb0',
  cyan: '#0b7d77',
  white: '#0d0d0d',
  brightBlack: '#6b6b6b',
  brightRed: '#c62828',
  brightGreen: '#157a3a',
  brightYellow: '#8a6100',
  brightBlue: '#0a56b8',
  brightMagenta: '#8e3fb0',
  brightCyan: '#0b7d77',
  brightWhite: '#000000',
};

type TerminalCtor = new (options?: ITerminalOptions) => Terminal;
type FitAddonCtor = new () => FitAddon;
type WebglAddonCtor = new () => WebglAddon;

/** `ws(s)://<host>/ws/chats/<id>/terminal`, authenticated by the same-origin session cookie. */
export function buildTerminalSocketUrl(chatId: string): string {
  const proto = window.location.protocol === 'https:' ? 'wss' : 'ws';
  return `${proto}://${window.location.host}/ws/chats/${encodeURIComponent(chatId)}/terminal`;
}

/** Reads the active theme's tokens into an xterm palette, with the theme.css values as fallback. */
export function readTerminalTheme(root: Element = document.documentElement): ITheme {
  const style = getComputedStyle(root);
  const light = root.getAttribute('data-theme') === 'light';
  const fallback = light ? LIGHT_THEME : DARK_THEME;
  const read = (token: string, fb: string | undefined): string => {
    const value = style.getPropertyValue(token).trim();
    return value || fb || '';
  };
  return {
    background: read('--n0', fallback.background),
    foreground: read('--n5', fallback.foreground),
    cursor: read('--frost', fallback.cursor),
    cursorAccent: read('--n0', fallback.cursorAccent),
    selectionBackground: read('--n2', fallback.selectionBackground),
    selectionForeground: read('--n5', fallback.selectionForeground),
    black: read(light ? '--n4' : '--n3', fallback.black),
    red: read('--aurora-red', fallback.red),
    green: read('--aurora-green', fallback.green),
    yellow: read('--aurora-yellow', fallback.yellow),
    blue: read('--frost', fallback.blue),
    magenta: read('--aurora-purple', fallback.magenta),
    cyan: read('--frost-teal', fallback.cyan),
    white: read('--n5', fallback.white),
    brightBlack: read('--n4', fallback.brightBlack),
    brightRed: read('--aurora-red', fallback.brightRed),
    brightGreen: read('--aurora-green', fallback.brightGreen),
    brightYellow: read('--aurora-yellow', fallback.brightYellow),
    brightBlue: read('--frost-deep', fallback.brightBlue),
    brightMagenta: read('--aurora-purple', fallback.brightMagenta),
    brightCyan: read('--frost-teal', fallback.brightCyan),
    brightWhite: read('--n6', fallback.brightWhite),
  };
}

function monoFontFamily(): string {
  const value = getComputedStyle(document.documentElement).getPropertyValue('--font-mono').trim();
  return value || "ui-monospace, 'SF Mono', Menlo, Consolas, monospace";
}

const createDefaultTerminal: TerminalFactory = async (options) => {
  const [xtermModule, fitModule, webglModule] = await Promise.all([
    import('@xterm/xterm'),
    import('@xterm/addon-fit'),
    import('@xterm/addon-webgl').catch(() => null),
  ]);
  const xterm = xtermModule as unknown as {
    Terminal?: TerminalCtor;
    default?: { Terminal?: TerminalCtor };
  };
  const fit = fitModule as unknown as {
    FitAddon?: FitAddonCtor;
    default?: { FitAddon?: FitAddonCtor };
  };
  const webgl = webglModule as unknown as {
    WebglAddon?: WebglAddonCtor;
    default?: { WebglAddon?: WebglAddonCtor };
  } | null;
  const TerminalCtor = xterm.Terminal ?? xterm.default?.Terminal;
  const FitAddonCtor = fit.FitAddon ?? fit.default?.FitAddon;
  if (!TerminalCtor || !FitAddonCtor) throw new Error('xterm failed to load');
  const WebglAddonCtor = webgl?.WebglAddon ?? webgl?.default?.WebglAddon;

  const terminal = new TerminalCtor({
    cursorBlink: true,
    fontFamily: options.fontFamily,
    fontSize: options.fontSize,
    lineHeight: 1.2,
    scrollback: 5000,
    theme: options.theme,
  });
  const fitAddon = new FitAddonCtor();
  terminal.loadAddon(fitAddon);
  const attachWebgl = WebglAddonCtor
    ? (term: Terminal): WebglAddon | null => {
        const addon = new WebglAddonCtor();
        try {
          term.loadAddon(addon);
        } catch (error) {
          try {
            addon.dispose();
          } catch {
            /* ignore */
          }
          throw error;
        }
        return addon;
      }
    : undefined;
  return { terminal, fitAddon, attachWebgl };
};

/** Lazy-loaded xterm.js drawer connected to `/ws/chats/{id}/terminal`. */
export function TerminalPanel({
  chatId,
  onClose,
  terminalFactory = createDefaultTerminal,
  webSocketFactory,
}: TerminalPanelProps) {
  const mountRef = useRef<HTMLDivElement>(null);
  const [status, setStatus] = useState<TerminalStatus>('connecting');

  useEffect(() => {
    const mount = mountRef.current;
    if (!mount) return;

    let disposed = false;
    let terminal: Terminal | null = null;
    let fitAddon: FitAddon | null = null;
    let webglAddon: WebglAddon | null = null;
    let writer: TerminalWriter | null = null;
    let socket: WebSocket | null = null;
    let resizeObserver: ResizeObserver | null = null;
    let themeObserver: MutationObserver | null = null;
    let dataDisposable: { dispose(): void } | null = null;
    let resizeDisposable: { dispose(): void } | null = null;
    let frame: number | null = null;
    let lastSent: { cols: number; rows: number } | null = null;

    const sendJson = (payload: unknown) => {
      if (socket && socket.readyState === WS_OPEN) socket.send(JSON.stringify(payload));
    };

    const sendResize = () => {
      if (!terminal) return;
      const { cols, rows } = terminal;
      if (!Number.isFinite(cols) || !Number.isFinite(rows) || cols <= 0 || rows <= 0) return;
      if (lastSent && lastSent.cols === cols && lastSent.rows === rows) return;
      lastSent = { cols, rows };
      sendJson({ type: 'resize', cols, rows });
    };

    const fit = () => {
      if (disposed || !terminal || !fitAddon) return;
      try {
        fitAddon.fit();
      } catch {
        /* container has no layout yet */
      }
      sendResize();
    };

    const scheduleFit = () => {
      if (frame !== null) return;
      frame = window.requestAnimationFrame(() => {
        frame = null;
        fit();
      });
    };

    const connect = (term: Terminal) => {
      let ws: WebSocket;
      try {
        const factory = webSocketFactory ?? ((url: string) => new WebSocket(url));
        ws = factory(buildTerminalSocketUrl(chatId));
      } catch {
        setStatus('error');
        return;
      }
      socket = ws;
      try {
        ws.binaryType = 'arraybuffer';
      } catch {
        /* fake sockets may be read-only */
      }
      ws.onopen = () => {
        if (disposed || socket !== ws) return;
        setStatus('connected');
        lastSent = null;
        fit();
        term.focus();
      };
      ws.onmessage = (event: MessageEvent) => {
        if (disposed || socket !== ws) return;
        const data = event.data as unknown;
        if (typeof data === 'string') {
          try {
            const parsed = JSON.parse(data) as { type?: string };
            if (parsed.type === 'error') setStatus('error');
          } catch {
            /* ignore non-JSON text */
          }
          return;
        }
        if (data instanceof ArrayBuffer) {
          writer?.push(new Uint8Array(data));
        } else if (ArrayBuffer.isView(data)) {
          const view = data as ArrayBufferView;
          writer?.push(new Uint8Array(view.buffer, view.byteOffset, view.byteLength));
        }
      };
      ws.onclose = (event: CloseEvent) => {
        if (disposed || socket !== ws) return;
        setStatus(event.code === 1008 ? 'unauthorized' : 'closed');
      };
      ws.onerror = () => {
        if (!disposed && socket === ws) setStatus('error');
      };
    };

    const startThemeObserver = () => {
      if (typeof MutationObserver === 'undefined') return;
      themeObserver = new MutationObserver(() => {
        if (!disposed && terminal) terminal.options.theme = readTerminalTheme();
      });
      themeObserver.observe(document.documentElement, {
        attributes: true,
        attributeFilter: ['data-theme'],
      });
    };

    void (async () => {
      try {
        const bundle = await terminalFactory({
          theme: readTerminalTheme(),
          fontFamily: monoFontFamily(),
          fontSize: 13,
        });
        if (disposed) {
          bundle.terminal.dispose();
          return;
        }
        terminal = bundle.terminal;
        fitAddon = bundle.fitAddon;
        const term = terminal;
        term.open(mount);
        if (bundle.attachWebgl) {
          try {
            webglAddon = bundle.attachWebgl(term);
          } catch {
            webglAddon = null;
          }
        }
        writer = new TerminalWriter(term);
        startThemeObserver();
        dataDisposable = term.onData((data) => {
          if (socket && socket.readyState === WS_OPEN) {
            socket.send(JSON.stringify({ type: 'input', data }));
          }
        });
        if (typeof term.onResize === 'function') {
          resizeDisposable = term.onResize(() => sendResize());
        }
        if (typeof ResizeObserver !== 'undefined') {
          resizeObserver = new ResizeObserver(scheduleFit);
          resizeObserver.observe(mount);
        }
        connect(term);
        fit();
      } catch {
        if (!disposed) setStatus('error');
      }
    })();

    return () => {
      disposed = true;
      if (frame !== null) window.cancelAnimationFrame(frame);
      writer?.dispose();
      resizeObserver?.disconnect();
      themeObserver?.disconnect();
      resizeDisposable?.dispose();
      dataDisposable?.dispose();
      if (socket) {
        socket.onopen = null;
        socket.onmessage = null;
        socket.onclose = null;
        socket.onerror = null;
        try {
          socket.close();
        } catch {
          /* ignore */
        }
        socket = null;
      }
      try {
        webglAddon?.dispose();
      } catch {
        /* ignore */
      }
      try {
        fitAddon?.dispose();
      } catch {
        /* ignore */
      }
      try {
        terminal?.dispose();
      } catch {
        /* ignore */
      }
    };
  }, [chatId, terminalFactory, webSocketFactory]);

  return (
    <section className="terminal-panel" aria-label="Terminal" data-status={status}>
      <header className="terminal-head">
        <span className="terminal-title">
          <TerminalIcon size={14} />
          <span>Terminal</span>
        </span>
        <span className="terminal-status" role="status" aria-live="polite">
          {STATUS_LABEL[status]}
        </span>
        {onClose && (
          <button
            type="button"
            className="iconbtn terminal-close"
            aria-label="Close terminal"
            title="Close terminal"
            onClick={onClose}
          >
            <CloseIcon size={14} />
          </button>
        )}
      </header>
      <div className="terminal-body" ref={mountRef} />
    </section>
  );
}

export default TerminalPanel;
