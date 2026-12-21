import type { OfficeServerMessage, OfficeSessionView } from '@kiro-desk/shared';
import type { ConnStatus } from './SessionSocket.js';
import { shouldPing, shouldReconnect } from './socketHealth.js';

// 1008 (policy violation) is the server's close code for an unauthorized upgrade.
// Reconnecting can't fix this, so stop and surface it instead.
const WS_UNAUTHORIZED = 1008;

export interface OfficeSocketHandlers {
  onSnapshot: (sessions: OfficeSessionView[]) => void;
  onStatus: (status: ConnStatus) => void;
  onServerError?: (message: string) => void;
  onUnauthorized?: () => void;
}

/**
 * The shared office's websocket. Every message is a full snapshot, so there is no cursor or
 * replay: reconnecting simply replaces the state. Health, backoff and wake-up follow SessionSocket.
 */
export class OfficeSocket {
  private ws: WebSocket | null = null;
  private closedByUser = false;
  private backoff = 500;
  private attempt = 0;
  private reconnectTimer: number | null = null;
  private connectingSince = 0;
  private lastMessageAt = 0;
  private watchdog: number | null = null;

  constructor(private readonly handlers: OfficeSocketHandlers) {
    window.addEventListener('online', this.eager);
    document.addEventListener('visibilitychange', this.onVisibility);
  }

  private eager = () => {
    if (this.closedByUser) return;
    if (shouldReconnect(this.sample())) this.connect();
  };

  private sample() {
    return {
      state: this.ws?.readyState,
      connectingSince: this.connectingSince,
      lastMessageAt: this.lastMessageAt,
      now: Date.now(),
    };
  }

  private onVisibility = () => {
    if (document.visibilityState === 'visible') this.eager();
  };

  private startWatchdog(): void {
    if (this.watchdog !== null) return;
    this.watchdog = window.setInterval(() => {
      if (this.closedByUser) return;
      const s = this.sample();
      if (shouldReconnect(s)) this.connect();
      else if (shouldPing(s)) this.send({ type: 'ping' });
    }, 5_000);
  }

  connect(): void {
    if (this.closedByUser) return;
    if (this.reconnectTimer) {
      window.clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }

    // Same re-entry guard as SessionSocket: drop the old socket's handlers before closing it.
    const stale = this.ws;
    if (stale) {
      this.ws = null;
      stale.onopen = null;
      stale.onmessage = null;
      stale.onclose = null;
      stale.onerror = null;
      if (stale.readyState === WebSocket.OPEN || stale.readyState === WebSocket.CONNECTING) {
        stale.close();
      }
    }

    this.connectingSince = Date.now();
    this.lastMessageAt = Date.now();
    this.startWatchdog();
    this.handlers.onStatus(this.attempt > 0 ? 'reconnecting' : 'connecting');

    // The same-origin session cookie authenticates the WS upgrade automatically.
    const proto = location.protocol === 'https:' ? 'wss' : 'ws';
    const ws = new WebSocket(`${proto}://${location.host}/ws/office`);
    this.ws = ws;

    ws.onopen = () => {
      if (this.ws !== ws) return;
      this.backoff = 500;
    };

    ws.onmessage = (ev) => {
      if (this.ws !== ws) return;
      this.lastMessageAt = Date.now();
      let msg: OfficeServerMessage;
      try {
        msg = JSON.parse(ev.data as string) as OfficeServerMessage;
      } catch {
        return;
      }
      switch (msg.type) {
        case 'office_snapshot':
          this.attempt = 0;
          this.handlers.onSnapshot(msg.sessions);
          this.handlers.onStatus('connected');
          break;
        case 'error':
          console.warn('office ws error:', msg.message);
          this.handlers.onServerError?.(msg.message);
          break;
        case 'pong':
          break;
      }
    };

    ws.onclose = (ev) => {
      if (this.ws !== ws) return;
      if (this.closedByUser) {
        this.handlers.onStatus('closed');
        return;
      }
      if (ev.code === WS_UNAUTHORIZED) {
        this.closedByUser = true;
        this.handlers.onStatus('closed');
        this.handlers.onUnauthorized?.();
        return;
      }
      this.attempt += 1;
      this.handlers.onStatus('reconnecting');
      this.reconnectTimer = window.setTimeout(() => this.connect(), this.backoff);
      this.backoff = Math.min(this.backoff * 1.7, 10_000);
    };

    ws.onerror = () => {
      if (this.ws === ws) ws.close();
    };
  }

  private send(msg: { type: 'ping' }): boolean {
    if (this.ws?.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify(msg));
      return true;
    }
    return false;
  }

  close(): void {
    this.closedByUser = true;
    window.removeEventListener('online', this.eager);
    document.removeEventListener('visibilitychange', this.onVisibility);
    if (this.reconnectTimer) {
      window.clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    if (this.watchdog !== null) {
      window.clearInterval(this.watchdog);
      this.watchdog = null;
    }
    const ws = this.ws;
    this.ws = null;
    if (ws) {
      ws.onopen = null;
      ws.onmessage = null;
      ws.onclose = null;
      ws.onerror = null;
      ws.close();
    }
    this.handlers.onStatus('closed');
  }
}
