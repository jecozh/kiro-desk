import type { OfficeSessionView } from '@kiro-desk/shared';
import { OfficeSocket } from '../api/OfficeSocket.js';
import type { ConnStatus } from '../api/SessionSocket.js';

export interface OfficeFeedHandlers {
  onSnapshot: (sessions: OfficeSessionView[]) => void;
  onStatus?: (status: ConnStatus) => void;
  onServerError?: (message: string) => void;
  onUnauthorized?: () => void;
}

interface Subscriber extends Required<OfficeFeedHandlers> {}

let socket: OfficeSocket | null = null;
let status: ConnStatus = 'closed';
let lastSnapshot: OfficeSessionView[] | null = null;
const subscribers = new Set<Subscriber>();

function notifyStatus(next: ConnStatus): void {
  status = next;
  for (const handler of [...subscribers]) handler.onStatus(next);
}

function connect(): OfficeSocket {
  return new OfficeSocket({
    onSnapshot: (sessions) => {
      lastSnapshot = sessions;
      for (const handler of [...subscribers]) handler.onSnapshot(sessions);
    },
    onStatus: notifyStatus,
    onServerError: (message) => {
      for (const handler of [...subscribers]) handler.onServerError(message);
    },
    onUnauthorized: () => {
      for (const handler of [...subscribers]) handler.onUnauthorized();
    },
  });
}

/** One shared /ws/office connection: the shell and the office page both subscribe to it. */
export function subscribeOfficeFeed(handlers: OfficeFeedHandlers): () => void {
  const subscriber: Subscriber = {
    onSnapshot: handlers.onSnapshot,
    onStatus: handlers.onStatus ?? (() => {}),
    onServerError: handlers.onServerError ?? (() => {}),
    onUnauthorized: handlers.onUnauthorized ?? (() => {}),
  };
  subscribers.add(subscriber);

  if (!socket) {
    socket = connect();
    socket.connect();
  } else {
    if (lastSnapshot) subscriber.onSnapshot(lastSnapshot);
    if (status !== 'closed') subscriber.onStatus(status);
  }

  return () => {
    subscribers.delete(subscriber);
    if (subscribers.size > 0) return;
    socket?.close();
    socket = null;
    lastSnapshot = null;
    status = 'closed';
  };
}
