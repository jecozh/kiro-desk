export interface SessionSnapshot {
  chatId: string;
  title: string;
  running: boolean;
  waitingFor?: 'choice' | 'permission';
}

export interface DesktopNotificationEvent {
  kind: 'permission' | 'choice' | 'completed';
  chatId: string;
  title: string;
  body: string;
  route: string;
}

/**
 * Pure state-transition detector for desktop notifications.
 * Emits events when a chat newly awaits permission/choice or completes a running turn,
 * while staying silent on the initial snapshot (`prev.size === 0`) and unchanged states.
 */
export function diffSessionNotifications(
  prev: Map<string, SessionSnapshot>,
  next: SessionSnapshot[],
): { events: DesktopNotificationEvent[]; nextMap: Map<string, SessionSnapshot> } {
  const nextMap = new Map<string, SessionSnapshot>();
  for (const snap of next) {
    nextMap.set(snap.chatId, snap);
  }

  if (prev.size === 0) {
    return { events: [], nextMap };
  }

  const events: DesktopNotificationEvent[] = [];
  for (const curr of next) {
    const old = prev.get(curr.chatId);
    const label = curr.title.trim() || 'Kiro Desk';
    const route = `/c/${encodeURIComponent(curr.chatId)}`;

    if (curr.waitingFor === 'permission' && old?.waitingFor !== 'permission') {
      events.push({
        kind: 'permission',
        chatId: curr.chatId,
        title: 'Permission needed',
        body: `${label} is waiting for your approval.`,
        route,
      });
    } else if (curr.waitingFor === 'choice' && old?.waitingFor !== 'choice') {
      events.push({
        kind: 'choice',
        chatId: curr.chatId,
        title: 'Input needed',
        body: `${label} is waiting for your choice.`,
        route,
      });
    } else if (old?.running === true && !curr.running && !curr.waitingFor) {
      events.push({
        kind: 'completed',
        chatId: curr.chatId,
        title: 'Turn completed',
        body: `${label} finished.`,
        route,
      });
    }
  }

  return { events, nextMap };
}

export interface NotificationWatcherOptions {
  baseUrl: string;
  cookieHeader: string;
  intervalMs?: number;
  shouldNotify: () => boolean;
  onNotify: (event: DesktopNotificationEvent) => void;
  onUpdate?: (chats: SessionSnapshot[]) => void;
}

interface RawChatItem {
  chatId?: unknown;
  title?: unknown;
  running?: unknown;
  waitingFor?: unknown;
}

function toSnapshots(payload: unknown): SessionSnapshot[] {
  if (!payload || typeof payload !== 'object') return [];
  const chats = (payload as { chats?: unknown }).chats;
  if (!Array.isArray(chats)) return [];

  const result: SessionSnapshot[] = [];
  for (const item of chats as RawChatItem[]) {
    if (typeof item?.chatId !== 'string') continue;
    const waitingFor =
      item.waitingFor === 'permission' || item.waitingFor === 'choice'
        ? item.waitingFor
        : undefined;
    result.push({
      chatId: item.chatId,
      title: typeof item.title === 'string' ? item.title : '',
      running: item.running === true,
      waitingFor,
    });
  }
  return result;
}

/** Polls `/api/chats` to keep tray status fresh and dispatch native OS notifications. */
export class NotificationWatcher {
  private prev = new Map<string, SessionSnapshot>();
  private timer: NodeJS.Timeout | undefined;
  private inFlight = false;
  private readonly opts: NotificationWatcherOptions;

  constructor(opts: NotificationWatcherOptions) {
    this.opts = opts;
  }

  start(): void {
    if (this.timer) return;
    void this.pollOnce();
    const interval = this.opts.intervalMs ?? 3000;
    this.timer = setInterval(() => void this.pollOnce(), interval);
  }

  stop(): void {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = undefined;
    }
  }

  async pollOnce(): Promise<void> {
    if (this.inFlight) return;
    this.inFlight = true;
    try {
      const url = `${this.opts.baseUrl.replace(/\/+$/, '')}/api/chats`;
      const res = await fetch(url, {
        headers: { cookie: this.opts.cookieHeader },
        signal: AbortSignal.timeout(3000),
      });
      if (!res.ok) return;
      const snapshots = toSnapshots(await res.json());
      this.opts.onUpdate?.(snapshots);
      const { events, nextMap } = diffSessionNotifications(this.prev, snapshots);
      this.prev = nextMap;
      if (events.length > 0 && this.opts.shouldNotify()) {
        for (const event of events) {
          this.opts.onNotify(event);
        }
      }
    } catch {
      // transient network/shutdown errors are ignored until next tick
    } finally {
      this.inFlight = false;
    }
  }
}
