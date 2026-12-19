// Permission approval panel, permission mode selector in Composer, and
// Web Push Notifications card in SettingsModal.

import { describe, it, before, beforeEach, afterEach, after } from 'node:test';
import assert from 'node:assert/strict';
import type { ChatSummary, PendingPermission, PermissionMode } from '@kiro-desk/shared';
import { installDomGlobals } from './helpers.js';

type Any = any;

let createElement: Any;
let act: Any;
let createRoot: Any;
let PermissionPanel: Any;
let Composer: Any;
let SettingsModal: Any;
let useStore: Any;
let api: Any;
let sessionController: Any;
let root: Any;
let host: HTMLElement;
let w: Any;

let savedAnswerPermission: Any;
let savedSetPermissionMode: Any;
let savedSettings: Any;
let savedPushConfig: Any;
let savedPushSubscribe: Any;
let savedPushUnsubscribe: Any;
let savedPushTest: Any;

const mount = (el: Any) =>
  act(() => {
    root.render(el);
  });

const click = (el: Element) =>
  act(() => {
    el.dispatchEvent(new w.MouseEvent('click', { bubbles: true }));
  });

const waitFor = async (what: string, ok: () => boolean, timeoutMs = 3000) => {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (ok()) return;
    await act(async () => {
      await new Promise((r) => setTimeout(r, 10));
    });
  }
  assert.fail(`timed out waiting for ${what}`);
};

const samplePermission = (overrides: Partial<PendingPermission> = {}): PendingPermission => ({
  requestId: 'req-1',
  toolCallId: 'tc-1',
  title: 'Run shell command: rm -rf dist',
  kind: 'execute',
  options: [
    { optionId: 'allow-1', name: 'Allow once', kind: 'allow_once' },
    { optionId: 'reject-1', name: 'Reject once', kind: 'reject_once' },
  ],
  ...overrides,
});

const sampleChat = (overrides: Partial<ChatSummary> = {}): ChatSummary => ({
  chatId: 'chat-1',
  title: 'Test chat',
  cwd: '/tmp/test',
  createdAt: '2026-01-01T00:00:00Z',
  updatedAt: '2026-01-01T00:00:00Z',
  liveness: 'live',
  running: false,
  pinned: false,
  permissionMode: 'auto',
  ...overrides,
});

before(async () => {
  ({ window: w, host, react: { createElement, act } } = await installDomGlobals([
    'localStorage',
    'history',
    'location',
  ]));
  ({ createRoot } = await import('react-dom/client'));
  ({ PermissionPanel } = await import('../web/src/components/chat/PermissionPanel.js'));
  ({ Composer } = await import('../web/src/components/chat/Composer.js'));
  ({ SettingsModal } = await import('../web/src/components/sessions/SettingsModal.js'));
  ({ useStore } = await import('../web/src/state/store.js'));
  ({ api } = await import('../web/src/api/rest.js'));
  ({ sessionController } = await import('../web/src/state/sessionController.js'));
  sessionController.attach({ navigate: () => {}, onLock: () => {} });
});

after(() => {
  act(() => root?.unmount());
});

beforeEach(() => {
  savedAnswerPermission = sessionController.answerPermission;
  savedSetPermissionMode = sessionController.setPermissionMode;
  savedSettings = api.settings;
  savedPushConfig = api.pushConfig;
  savedPushSubscribe = api.pushSubscribe;
  savedPushUnsubscribe = api.pushUnsubscribe;
  savedPushTest = api.pushTest;

  useStore.getState().clearActive();
  useStore.setState({
    activeId: 'chat-1',
    chatId: 'chat-1',
    chats: [sampleChat()],
    models: [],
    agents: [],
  });
  act(() => {
    root?.unmount();
    root = createRoot(host);
  });
});

afterEach(() => {
  sessionController.answerPermission = savedAnswerPermission;
  sessionController.setPermissionMode = savedSetPermissionMode;
  api.settings = savedSettings;
  api.pushConfig = savedPushConfig;
  api.pushSubscribe = savedPushSubscribe;
  api.pushUnsubscribe = savedPushUnsubscribe;
  api.pushTest = savedPushTest;

  delete (w as Any).Notification;
  delete (w as Any).PushManager;
  delete (globalThis as Any).Notification;
  delete (globalThis as Any).PushManager;
  delete (w.navigator as Any).serviceWorker;

  act(() => root?.unmount());
  root = createRoot(host);
});

describe('PermissionPanel', () => {
  it('stays hidden when no permission is waiting', () => {
    mount(createElement(PermissionPanel));
    assert.equal(host.querySelector('.permission-panel'), null);
  });

  it('renders tool title, kind, and calls answerPermission on Allow', () => {
    const calls: [string, string | undefined, boolean | undefined][] = [];
    sessionController.answerPermission = (reqId: string, optionId?: string, cancelled?: boolean) => {
      calls.push([reqId, optionId, cancelled]);
      return true;
    };

    act(() => {
      useStore.setState((s: Any) => ({
        observability: { ...s.observability, waitingPermission: samplePermission() },
      }));
    });
    mount(createElement(PermissionPanel));

    assert.equal(host.querySelector('.permission-panel-title')?.textContent, 'Run shell command: rm -rf dist');
    assert.equal(host.querySelector('.permission-panel-kind')?.textContent, 'execute');

    const buttons = [...host.querySelectorAll('.permission-panel-actions button')] as HTMLButtonElement[];
    assert.deepEqual(
      buttons.map((b) => b.textContent),
      ['Allow once', 'Reject once'],
    );
    assert.ok(buttons[0]!.classList.contains('btn-primary'));
    assert.ok(buttons[1]!.classList.contains('btn-secondary'));

    click(buttons[0]!);
    assert.deepEqual(calls, [['req-1', 'allow-1', undefined]]);
    assert.deepEqual(
      buttons.map((b) => b.disabled),
      [true, true],
      'disables buttons after decision',
    );
  });

  it('calls answerPermission with reject option when Deny/Reject is clicked', () => {
    const calls: [string, string | undefined, boolean | undefined][] = [];
    sessionController.answerPermission = (reqId: string, optionId?: string, cancelled?: boolean) => {
      calls.push([reqId, optionId, cancelled]);
      return true;
    };

    act(() => {
      useStore.setState((s: Any) => ({
        observability: { ...s.observability, waitingPermission: samplePermission() },
      }));
    });
    mount(createElement(PermissionPanel));

    const buttons = [...host.querySelectorAll('.permission-panel-actions button')] as HTMLButtonElement[];
    click(buttons[1]!);
    assert.deepEqual(calls, [['req-1', 'reject-1', undefined]]);
  });

  it('shows a Cancel fallback when no reject option is provided', () => {
    const calls: [string, string | undefined, boolean | undefined][] = [];
    sessionController.answerPermission = (reqId: string, optionId?: string, cancelled?: boolean) => {
      calls.push([reqId, optionId, cancelled]);
      return true;
    };

    act(() => {
      useStore.setState((s: Any) => ({
        observability: {
          ...s.observability,
          waitingPermission: samplePermission({
            requestId: 'req-2',
            options: [{ optionId: 'allow-only', kind: 'allow_once' }],
          }),
        },
      }));
    });
    mount(createElement(PermissionPanel));

    const buttons = [...host.querySelectorAll('.permission-panel-actions button')] as HTMLButtonElement[];
    assert.deepEqual(
      buttons.map((b) => b.textContent),
      ['Allow once', 'Cancel'],
    );
    click(buttons[1]!);
    assert.deepEqual(calls, [['req-2', undefined, true]]);
  });

  it('tracks permission_waiting and clears on permission_settled and terminal turn events', () => {
    const ev = (seq: number, payload: Any) => ({ seq, ts: seq, chatId: 'chat-1', payload });
    useStore.setState({ appliedSeq: 0 });

    useStore.getState().applyEvent(ev(1, { kind: 'permission_waiting', permission: samplePermission() }));
    assert.equal(useStore.getState().observability.waitingPermission?.requestId, 'req-1');

    useStore.getState().applyEvent(ev(2, { kind: 'permission_settled', requestId: 'other' }));
    assert.equal(useStore.getState().observability.waitingPermission?.requestId, 'req-1');

    useStore.getState().applyEvent(ev(3, { kind: 'permission_settled', requestId: 'req-1' }));
    assert.equal(useStore.getState().observability.waitingPermission, undefined);

    useStore.getState().applyEvent(ev(4, { kind: 'permission_waiting', permission: samplePermission({ requestId: 'req-3' }) }));
    useStore.getState().applyEvent(ev(5, { kind: 'turn_ended', stopReason: 'end_turn' }));
    assert.equal(useStore.getState().observability.waitingPermission, undefined);
  });
});

describe('Permission mode selector in Composer', () => {
  it('switches between Auto, Ask shell, and Ask all and calls setPermissionMode', () => {
    const modes: PermissionMode[] = [];
    sessionController.setPermissionMode = async (mode: PermissionMode) => {
      modes.push(mode);
      useStore.getState().setChatPermissionMode('chat-1', mode);
    };

    mount(createElement(Composer, { chatId: 'chat-1', connStatus: 'connected', draft: false }));

    const trigger = () => host.querySelector('button[aria-label="Tool permissions"]') as HTMLButtonElement;
    assert.ok(trigger(), 'permission mode dropdown is rendered for an active chat');
    assert.equal(trigger().querySelector('.dd-value')?.textContent, 'Auto');

    click(trigger());
    const askShell = [...host.querySelectorAll('[role="option"]')].find((o) =>
      o.textContent?.includes('Ask shell'),
    )!;
    click(askShell);
    assert.deepEqual(modes, ['ask_shell']);
    assert.equal(trigger().querySelector('.dd-value')?.textContent, 'Ask shell');

    click(trigger());
    const askAll = [...host.querySelectorAll('[role="option"]')].find((o) =>
      o.textContent?.includes('Ask all'),
    )!;
    click(askAll);
    assert.deepEqual(modes, ['ask_shell', 'ask_all']);
    assert.equal(trigger().querySelector('.dd-value')?.textContent, 'Ask all');
  });

  it('is omitted in draft mode', () => {
    mount(createElement(Composer, { chatId: 'chat-1', connStatus: 'connected', draft: true }));
    assert.equal(host.querySelector('button[aria-label="Tool permissions"]'), null);
  });
});

describe('SettingsModal Notifications card', () => {
  const modal = () => w.document.body.querySelector('.settings-modal') as HTMLElement;
  const card = () => modal().querySelector('section[aria-label="Notifications"]') as HTMLElement;

  it('shows unavailable hint when browser does not support Web Push', async () => {
    api.settings = () => new Promise(() => {});
    api.pushConfig = () => new Promise(() => {});

    mount(createElement(SettingsModal, { onClose: () => {}, onLock: () => {} }));
    assert.ok(card(), 'Notifications card is rendered');
    assert.ok(card().textContent?.includes('Not supported in this browser.'));
    assert.ok(card().textContent?.includes('Unavailable'));
  });

  it('enables push, sends a test notification, and disables push', async () => {
    api.settings = () => new Promise(() => {});

    let currentSub: Any = null;
    const subscribedInputs: Any[] = [];
    const unsubscribedEndpoints: string[] = [];
    let testCalls = 0;

    const fakeSub = {
      endpoint: 'https://push.example/sub/123',
      toJSON: () => ({
        endpoint: 'https://push.example/sub/123',
        keys: { p256dh: 'key-p256dh', auth: 'key-auth' },
      }),
      unsubscribe: async () => {
        currentSub = null;
        return true;
      },
    };

    const NotificationMock = {
      requestPermission: async () => 'granted',
    };
    (w as Any).Notification = NotificationMock;
    (globalThis as Any).Notification = NotificationMock;
    (w as Any).PushManager = function PushManager() {};
    (globalThis as Any).PushManager = (w as Any).PushManager;
    Object.defineProperty(w.navigator, 'serviceWorker', {
      configurable: true,
      value: {
        ready: Promise.resolve({
          pushManager: {
            getSubscription: async () => currentSub,
            subscribe: async () => {
              currentSub = fakeSub;
              return fakeSub;
            },
          },
        }),
      },
    });

    api.pushConfig = async () => ({
      supported: true,
      publicKey: 'BEl62iUYgUivxIkv69yViEuiBIa-Ib9-SkvMeAtA3LFgDzkrxZJjSgSnfckjBJuBkr3qBUYIHBQFLXYp5Nksh8U',
      subscribed: Boolean(currentSub),
    });
    api.pushSubscribe = async (sub: Any) => {
      subscribedInputs.push(sub);
      return { ok: true };
    };
    api.pushUnsubscribe = async (endpoint: string) => {
      unsubscribedEndpoints.push(endpoint);
      return { ok: true };
    };
    api.pushTest = async () => {
      testCalls++;
      return { ok: true, sent: 1, failed: 0, pruned: 0 };
    };

    mount(createElement(SettingsModal, { onClose: () => {}, onLock: () => {} }));

    const btn = (label: string) =>
      [...card().querySelectorAll('button')].find((b) => b.textContent === label) as HTMLButtonElement | undefined;

    await waitFor('Enable button', () => btn('Enable') !== undefined);
    click(btn('Enable')!);

    await waitFor('Disable button', () => btn('Disable') !== undefined);
    assert.equal(subscribedInputs.length, 1);
    assert.equal(subscribedInputs[0].endpoint, 'https://push.example/sub/123');
    assert.equal(card().querySelector('.push-status')?.textContent, 'Notifications enabled.');

    assert.ok(btn('Send test'), 'Send test button appears once subscribed');
    click(btn('Send test')!);
    await waitFor('test status', () => card().querySelector('.push-status')?.textContent === 'Test notification sent.');
    assert.equal(testCalls, 1);

    click(btn('Disable')!);
    await waitFor('Enable button again', () => btn('Enable') !== undefined);
    assert.deepEqual(unsubscribedEndpoints, ['https://push.example/sub/123']);
    assert.equal(card().querySelector('.push-status')?.textContent, 'Notifications turned off.');
  });
});
