import type { EditorInfo } from '@kiro-desk/shared';

export type { EditorInfo } from '@kiro-desk/shared';

export interface DesktopServerInfo {
  url: string;
  lanUrl?: string;
}

export interface DesktopSettingsSnapshot {
  lanAccess: boolean;
  lanPort: number;
  lanUrls: string[];
  openAtLogin: boolean;
  canSetOpenAtLogin: boolean;
  appVersion: string;
  confirmOnQuit?: boolean;
  closeToTray?: boolean;
  notifications?: boolean;
}

export interface NotificationStatus {
  enabled: boolean;
  permission: string;
}

export interface TestNotificationResult {
  ok: boolean;
}

export const DESKTOP_FILES_DROPPED_EVENT = 'kiro-desktop:files-dropped';

export interface LanAccessResult {
  ok: boolean;
  error?: string;
  settings: DesktopSettingsSnapshot;
}

export interface UpdateCheckResult {
  available: boolean;
  currentVersion: string;
  latestVersion?: string;
  notes?: string;
  releaseUrl?: string;
  canAutoInstall: boolean;
  error?: string;
}

export interface InstallUpdateResult {
  ok: boolean;
  installed: boolean;
  error?: string;
}

export interface KiroDesktopBridge {
  isDesktop: boolean;
  platform: string;
  pickDirectory(): Promise<string | null>;
  openExternal(url: string): Promise<boolean | void>;
  getServerInfo(): Promise<DesktopServerInfo>;
  getDesktopSettings?(): Promise<DesktopSettingsSnapshot>;
  setOpenAtLogin?(enabled: boolean): Promise<DesktopSettingsSnapshot>;
  setLanAccess?(enabled: boolean): Promise<LanAccessResult>;
  setQuitPreferences?(
    confirmOnQuit: boolean,
    closeToTray: boolean,
  ): Promise<DesktopSettingsSnapshot>;
  getNotificationStatus?(): Promise<NotificationStatus>;
  setNotificationsEnabled?(enabled: boolean): Promise<DesktopSettingsSnapshot>;
  requestNotificationPermission?(): Promise<string>;
  sendTestNotification?(): Promise<TestNotificationResult>;
  copyLanToken?(): Promise<{ ok: boolean }>;
  checkForUpdate?(opts?: { silent?: boolean }): Promise<UpdateCheckResult>;
  installUpdate?(): Promise<InstallUpdateResult>;
  detectEditors?(): Promise<EditorInfo[]>;
  openInEditor?(targetPath: string, editorId: string): Promise<boolean>;
  openPreviewWindow?(chatId: string, path: string, line?: number | null): Promise<void>;
  closeWindow?(): Promise<void>;
  startDragging?(): Promise<void>;
  toggleMaximize?(): Promise<boolean>;
  isMaximized?(): Promise<boolean>;
}

interface TauriInternals {
  invoke: <T = unknown>(cmd: string, args?: Record<string, unknown>) => Promise<T>;
}

declare global {
  interface Window {
    kiroDesktop?: KiroDesktopBridge;
    __TAURI_INTERNALS__?: TauriInternals;
  }
}

function detectTauriPlatform(): string {
  const nav =
    typeof window !== 'undefined'
      ? window.navigator
      : typeof navigator !== 'undefined'
        ? navigator
        : undefined;
  if (!nav) return 'linux';
  const raw = `${nav.platform ?? ''} ${nav.userAgent ?? ''}`.toLowerCase();
  if (raw.includes('mac')) return 'darwin';
  if (raw.includes('win')) return 'win32';
  return 'linux';
}

function createTauriFallbackBridge(internals: TauriInternals): KiroDesktopBridge {
  const invoke = internals.invoke.bind(internals);
  return {
    isDesktop: true,
    platform: detectTauriPlatform(),
    pickDirectory: () => invoke<string | null>('pick_directory'),
    openExternal: (url: string) => invoke<boolean>('open_external', { url }),
    getServerInfo: () => invoke<DesktopServerInfo>('get_server_info'),
    getDesktopSettings: () => invoke<DesktopSettingsSnapshot>('get_desktop_settings'),
    setOpenAtLogin: (enabled: boolean) =>
      invoke<DesktopSettingsSnapshot>('set_open_at_login', { enabled }),
    setLanAccess: (enabled: boolean) =>
      invoke<LanAccessResult>('set_lan_access', { enabled }),
    setQuitPreferences: (confirmOnQuit: boolean, closeToTray: boolean) =>
      invoke<DesktopSettingsSnapshot>('set_quit_preferences', {
        confirmOnQuit,
        closeToTray,
      }),
    getNotificationStatus: () => invoke<NotificationStatus>('get_notification_status'),
    setNotificationsEnabled: (enabled: boolean) =>
      invoke<DesktopSettingsSnapshot>('set_notifications_enabled', { enabled }),
    requestNotificationPermission: () => invoke<string>('request_notification_permission'),
    sendTestNotification: () => invoke<TestNotificationResult>('send_test_notification'),
    copyLanToken: () => invoke<{ ok: boolean }>('copy_lan_token'),
    checkForUpdate: (opts?: { silent?: boolean }) =>
      invoke<UpdateCheckResult>('check_for_update', { silent: Boolean(opts?.silent) }),
    installUpdate: () => invoke<InstallUpdateResult>('install_update'),
    detectEditors: () => invoke<EditorInfo[]>('detect_editors'),
    openInEditor: (targetPath: string, editorId: string) =>
      invoke<boolean>('open_in_editor', { targetPath, editorId }),
    openPreviewWindow: (chatId: string, path: string, line?: number | null) =>
      invoke<void>('open_preview_window', {
        chatId,
        path,
        line: line == null ? null : Number(line),
      }),
    closeWindow: () => invoke<void>('close_window'),
    startDragging: () => invoke<void>('plugin:window|start_dragging'),
    toggleMaximize: () => invoke<boolean>('toggle_maximize'),
    isMaximized: () => invoke<boolean>('is_maximized'),
  };
}

function getBridge(): KiroDesktopBridge | undefined {
  if (typeof window === 'undefined') return undefined;
  if (window.kiroDesktop !== undefined) {
    return window.kiroDesktop?.isDesktop ? window.kiroDesktop : undefined;
  }
  const tauri = window.__TAURI_INTERNALS__;
  if (tauri && typeof tauri.invoke === 'function') {
    return createTauriFallbackBridge(tauri);
  }
  return undefined;
}

/**
 * Applies desktop shell document markers (`data-desktop="mac" | "other"`) and unregisters
 * any prior PWA service worker. Returns `true` when running inside Electron or Tauri.
 */
export function applyDesktopDocumentSetup(
  doc: Document | undefined = typeof document !== 'undefined' ? document : undefined,
  nav: Navigator | undefined = typeof navigator !== 'undefined' ? navigator : undefined,
): boolean {
  if (!isDesktop()) return false;
  if (doc?.documentElement) {
    doc.documentElement.dataset.desktop = isMacDesktop() ? 'mac' : 'other';
  }
  if (nav && 'serviceWorker' in nav && typeof nav.serviceWorker?.getRegistrations === 'function') {
    nav.serviceWorker
      .getRegistrations()
      .then((regs) => Promise.all(regs.map((r) => r.unregister())))
      .catch(() => {});
  }
  return true;
}

export function isDesktop(): boolean {
  return Boolean(getBridge());
}

export function isMacDesktop(): boolean {
  return getBridge()?.platform === 'darwin';
}

export async function pickDirectory(): Promise<string | null> {
  const bridge = getBridge();
  if (!bridge) return null;
  return bridge.pickDirectory();
}

export async function openExternal(url: string): Promise<void> {
  const bridge = getBridge();
  if (bridge) {
    await bridge.openExternal(url);
    return;
  }
  if (typeof window !== 'undefined' && typeof window.open === 'function') {
    window.open(url, '_blank', 'noopener,noreferrer');
  }
}

export async function getDesktopServerInfo(): Promise<DesktopServerInfo | null> {
  const bridge = getBridge();
  if (!bridge) return null;
  return bridge.getServerInfo();
}

export async function getDesktopSettings(): Promise<DesktopSettingsSnapshot | null> {
  const bridge = getBridge();
  if (!bridge || typeof bridge.getDesktopSettings !== 'function') return null;
  return bridge.getDesktopSettings();
}

export async function setOpenAtLogin(enabled: boolean): Promise<DesktopSettingsSnapshot | null> {
  const bridge = getBridge();
  if (!bridge || typeof bridge.setOpenAtLogin !== 'function') return null;
  return bridge.setOpenAtLogin(enabled);
}

export async function setLanAccess(enabled: boolean): Promise<LanAccessResult | null> {
  const bridge = getBridge();
  if (!bridge || typeof bridge.setLanAccess !== 'function') return null;
  return bridge.setLanAccess(enabled);
}

export async function setQuitPreferences(
  confirmOnQuit: boolean,
  closeToTray: boolean,
): Promise<DesktopSettingsSnapshot | null> {
  const bridge = getBridge();
  if (!bridge || typeof bridge.setQuitPreferences !== 'function') return null;
  return bridge.setQuitPreferences(confirmOnQuit, closeToTray);
}

export async function getNotificationStatus(): Promise<NotificationStatus | null> {
  const bridge = getBridge();
  if (!bridge || typeof bridge.getNotificationStatus !== 'function') return null;
  return bridge.getNotificationStatus();
}

export async function setNotificationsEnabled(
  enabled: boolean,
): Promise<DesktopSettingsSnapshot | null> {
  const bridge = getBridge();
  if (!bridge || typeof bridge.setNotificationsEnabled !== 'function') return null;
  return bridge.setNotificationsEnabled(enabled);
}

export async function requestNotificationPermission(): Promise<string | null> {
  const bridge = getBridge();
  if (!bridge || typeof bridge.requestNotificationPermission !== 'function') return null;
  return bridge.requestNotificationPermission();
}

export async function sendTestNotification(): Promise<TestNotificationResult> {
  const bridge = getBridge();
  if (!bridge || typeof bridge.sendTestNotification !== 'function') return { ok: false };
  return bridge.sendTestNotification();
}

export async function copyLanToken(): Promise<{ ok: boolean }> {
  const bridge = getBridge();
  if (!bridge || typeof bridge.copyLanToken !== 'function') return { ok: false };
  return bridge.copyLanToken();
}

export async function checkForUpdate(opts?: {
  silent?: boolean;
}): Promise<UpdateCheckResult | null> {
  const bridge = getBridge();
  if (!bridge || typeof bridge.checkForUpdate !== 'function') return null;
  return opts ? bridge.checkForUpdate(opts) : bridge.checkForUpdate();
}

export async function installUpdate(): Promise<InstallUpdateResult | null> {
  const bridge = getBridge();
  if (!bridge || typeof bridge.installUpdate !== 'function') return null;
  return bridge.installUpdate();
}

export async function detectEditors(): Promise<EditorInfo[]> {
  const bridge = getBridge();
  if (!bridge || typeof bridge.detectEditors !== 'function') return [];
  return bridge.detectEditors();
}

export async function openInEditor(targetPath: string, editorId: string): Promise<boolean> {
  const bridge = getBridge();
  if (!bridge || typeof bridge.openInEditor !== 'function') return false;
  return bridge.openInEditor(targetPath, editorId);
}

export async function openPreviewWindow(
  chatId: string,
  path: string,
  line?: number | null,
): Promise<void> {
  const bridge = getBridge();
  if (!bridge || typeof bridge.openPreviewWindow !== 'function') return;
  await bridge.openPreviewWindow(chatId, path, line ?? null);
}

/** Whether the desktop bridge can open a native preview window. */
export function canOpenPreviewWindow(): boolean {
  const bridge = getBridge();
  return Boolean(bridge && typeof bridge.openPreviewWindow === 'function');
}

export async function closeWindow(): Promise<void> {
  const bridge = getBridge();
  if (!bridge || typeof bridge.closeWindow !== 'function') return;
  await bridge.closeWindow();
}

export async function startWindowDrag(): Promise<void> {
  const bridge = getBridge();
  if (!bridge || typeof bridge.startDragging !== 'function') return;
  await bridge.startDragging();
}

/** Listens for native OS file/folder drops forwarded by the desktop shell. */
export function onFileDrop(callback: (paths: string[]) => void): () => void {
  if (typeof window === 'undefined') return () => {};
  const listener = (event: Event) => {
    const detail = (event as CustomEvent<unknown>).detail;
    if (!Array.isArray(detail)) return;
    const paths = detail.filter((entry): entry is string => typeof entry === 'string');
    if (paths.length > 0) callback(paths);
  };
  window.addEventListener(DESKTOP_FILES_DROPPED_EVENT, listener);
  return () => window.removeEventListener(DESKTOP_FILES_DROPPED_EVENT, listener);
}

export async function toggleMaximize(): Promise<boolean | null> {
  const bridge = getBridge();
  if (!bridge || typeof bridge.toggleMaximize !== 'function') return null;
  return bridge.toggleMaximize();
}

export async function isMaximized(): Promise<boolean | null> {
  const bridge = getBridge();
  if (!bridge || typeof bridge.isMaximized !== 'function') return null;
  return bridge.isMaximized();
}
