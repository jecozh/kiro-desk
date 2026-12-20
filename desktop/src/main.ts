import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import url from 'node:url';
import {
  app,
  BrowserWindow,
  clipboard,
  dialog,
  ipcMain,
  Notification,
  screen,
  session,
  shell,
} from 'electron';
import { loginAndGetCookie } from './authBridge.js';
import {
  DEFAULT_DESKTOP_SETTINGS,
  loadDesktopSettings,
  resolveLanUrls,
  saveDesktopSettings,
  supportsOpenAtLogin,
  type DesktopSettings,
} from './desktopSettings.js';
import { NotificationWatcher, type DesktopNotificationEvent } from './notifications.js';
import type { DesktopSettingsSnapshot, LanAccessResult } from './preload.js';
import { startEmbeddedServer, type EmbeddedServerHandle } from './serverProcess.js';
import { resolveLoginShellEnv } from './shellEnv.js';
import {
  createDesktopTray,
  isAllowedExternalUrl,
  setupApplicationMenu,
  type DesktopTrayHandle,
} from './trayAndMenu.js';
import {
  clampWindowBounds,
  loadWindowState,
  MIN_WINDOW_HEIGHT,
  MIN_WINDOW_WIDTH,
  saveWindowState,
  type WindowBounds,
} from './windowState.js';

const __dirname = path.dirname(url.fileURLToPath(import.meta.url));

interface DesktopPaths {
  serverEntry: string;
  webDist: string;
  iconPath: string;
  trayIconPath: string;
  preloadPath: string;
  windowStatePath: string;
  desktopSettingsPath: string;
}

function resolveDesktopPaths(): DesktopPaths {
  const preloadPath = path.join(__dirname, 'preload.cjs');
  const userData = app.getPath('userData');
  const windowStatePath = path.join(userData, 'window-state.json');
  const desktopSettingsPath = path.join(userData, 'desktop-settings.json');
  const isMac = process.platform === 'darwin';

  if (app.isPackaged) {
    const iconPath = path.join(process.resourcesPath, 'icon.png');
    return {
      serverEntry: path.join(process.resourcesPath, 'server', 'dist', 'server.js'),
      webDist: path.join(process.resourcesPath, 'server', 'dist', 'web'),
      iconPath,
      trayIconPath: isMac ? path.join(process.resourcesPath, 'trayTemplate.png') : iconPath,
      preloadPath,
      windowStatePath,
      desktopSettingsPath,
    };
  }

  const repoRoot = path.resolve(__dirname, '../..');
  const iconPath = path.join(repoRoot, 'web', 'public', 'icons', 'icon-512.png');
  return {
    serverEntry: path.join(repoRoot, 'server', 'dist', 'server.js'),
    webDist: path.join(repoRoot, 'server', 'dist', 'web'),
    iconPath,
    trayIconPath: isMac
      ? path.join(repoRoot, 'desktop', 'assets', 'trayTemplate.png')
      : iconPath,
    preloadPath,
    windowStatePath,
    desktopSettingsPath,
  };
}

let desktopPaths: DesktopPaths | null = null;
let shellEnv: Record<string, string> = {};
let desktopSettings: DesktopSettings = { ...DEFAULT_DESKTOP_SETTINGS };
let mainWindow: BrowserWindow | null = null;
let serverHandle: EmbeddedServerHandle | null = null;
let currentServerToken: string | null = null;
let trayHandle: DesktopTrayHandle | null = null;
let watcher: NotificationWatcher | null = null;
let runningCount = 0;
let waitingCount = 0;
let isQuitting = false;
let quitInProgress = false;
let shutdownCompleted = false;
let lanChangeInFlight: Promise<LanAccessResult> | null = null;

function resolveLanToken(env: Record<string, string>): string {
  const xdgHome = env.XDG_CONFIG_HOME?.trim() || process.env.XDG_CONFIG_HOME?.trim();
  const base = xdgHome || path.join(os.homedir(), '.config');
  const configPath = path.join(base, 'kiro-desk', 'config.json');
  try {
    const raw = fs.readFileSync(configPath, 'utf8');
    const parsed: unknown = JSON.parse(raw);
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      const token = (parsed as { token?: unknown }).token;
      if (typeof token === 'string' && token.trim() !== '') {
        return token.trim();
      }
    }
  } catch {
    // No saved CLI token; fall back to a fresh random token in main-process memory.
  }
  return crypto.randomBytes(32).toString('hex');
}

function currentLanUrls(): string[] {
  if (!desktopSettings.lanAccess || !serverHandle) return [];
  return resolveLanUrls(os.networkInterfaces(), serverHandle.port);
}

function currentSettingsSnapshot(): DesktopSettingsSnapshot {
  return {
    lanAccess: desktopSettings.lanAccess,
    lanPort: desktopSettings.lanPort,
    lanUrls: currentLanUrls(),
    openAtLogin: desktopSettings.openAtLogin,
    canSetOpenAtLogin: supportsOpenAtLogin(),
    appVersion: app.getVersion(),
  };
}

function applyOpenAtLogin(enabled: boolean): void {
  if (!supportsOpenAtLogin()) return;
  try {
    app.setLoginItemSettings({ openAtLogin: enabled });
  } catch {
    // Login item registration may fail in unpackaged dev runs; ignore gracefully.
  }
}

function refreshTray(): void {
  trayHandle?.updateStatus(runningCount, waitingCount, {
    openAtLogin: desktopSettings.openAtLogin,
    lanUrls: currentLanUrls(),
  });
}

function updateOpenAtLogin(enabled: boolean): DesktopSettingsSnapshot {
  desktopSettings = { ...desktopSettings, openAtLogin: enabled };
  if (desktopPaths) {
    try {
      saveDesktopSettings(desktopPaths.desktopSettingsPath, desktopSettings);
    } catch {
      // Best-effort persistence.
    }
  }
  applyOpenAtLogin(enabled);
  refreshTray();
  return currentSettingsSnapshot();
}

function showMainWindow(): void {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  if (mainWindow.isMinimized()) mainWindow.restore();
  mainWindow.show();
  mainWindow.focus();
}

function navigateTo(route: string): void {
  showMainWindow();
  if (!mainWindow || mainWindow.isDestroyed() || !serverHandle) return;
  const target = new URL(route, serverHandle.baseUrl).toString();
  void mainWindow.loadURL(target);
}

function openSettingsInWindow(): void {
  showMainWindow();
  if (!mainWindow || mainWindow.isDestroyed()) return;
  void mainWindow.webContents.executeJavaScript(
    `document.querySelector('.sidebar-foot .snav-item')?.click();`,
  );
}

function reloadMainWindowToServer(baseUrl: string): void {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  let target = baseUrl;
  try {
    const currentUrl = new URL(mainWindow.webContents.getURL());
    target = new URL(`${currentUrl.pathname}${currentUrl.search}`, baseUrl).toString();
  } catch {
    // Fall back to the server root.
  }
  void mainWindow.loadURL(target);
}

interface StartedServerRuntime {
  handle: EmbeddedServerHandle;
  token: string;
  watcher: NotificationWatcher;
}

async function startServerAndWatcher(
  paths: DesktopPaths,
  env: Record<string, string>,
  settings: DesktopSettings,
): Promise<StartedServerRuntime> {
  const host = settings.lanAccess ? '0.0.0.0' : '127.0.0.1';
  const port = settings.lanAccess ? settings.lanPort : 0;
  const token = settings.lanAccess
    ? resolveLanToken(env)
    : crypto.randomBytes(32).toString('hex');

  const handle = await startEmbeddedServer({
    serverEntry: paths.serverEntry,
    webDist: paths.webDist,
    host,
    port,
    token,
    env,
  });

  try {
    const cookie = await loginAndGetCookie(handle.baseUrl, token);
    await session.defaultSession.cookies.set({
      url: handle.baseUrl,
      name: cookie.name,
      value: cookie.value,
      path: '/',
      httpOnly: true,
      sameSite: 'lax',
    });

    const nextWatcher = new NotificationWatcher({
      baseUrl: handle.baseUrl,
      cookieHeader: `${cookie.name}=${cookie.value}`,
      shouldNotify: () =>
        !mainWindow ||
        mainWindow.isDestroyed() ||
        !mainWindow.isVisible() ||
        !mainWindow.isFocused(),
      onNotify: (event) => showDesktopNotification(event),
      onUpdate: (chats) => {
        runningCount = chats.filter((c) => c.running).length;
        waitingCount = chats.filter((c) => c.waitingFor !== undefined).length;
        refreshTray();
      },
    });

    return { handle, token, watcher: nextWatcher };
  } catch (err) {
    await handle.stop();
    throw err;
  }
}

async function performRestartServerForLan(enabled: boolean): Promise<LanAccessResult> {
  if (!desktopPaths || !serverHandle) {
    return {
      ok: false,
      error: 'Embedded server is not running.',
      settings: currentSettingsSnapshot(),
    };
  }
  if (desktopSettings.lanAccess === enabled) {
    return { ok: true, settings: currentSettingsSnapshot() };
  }
  if (runningCount > 0) {
    return {
      ok: false,
      error: 'Wait for running tasks to finish before changing LAN access.',
      settings: currentSettingsSnapshot(),
    };
  }

  const previousSettings = desktopSettings;
  const nextSettings: DesktopSettings = { ...desktopSettings, lanAccess: enabled };

  watcher?.stop();
  watcher = null;
  await serverHandle.stop();
  serverHandle = null;
  currentServerToken = null;

  try {
    const started = await startServerAndWatcher(desktopPaths, shellEnv, nextSettings);
    desktopSettings = nextSettings;
    saveDesktopSettings(desktopPaths.desktopSettingsPath, desktopSettings);
    serverHandle = started.handle;
    currentServerToken = started.token;
    watcher = started.watcher;
    watcher.start();
    reloadMainWindowToServer(serverHandle.baseUrl);
    refreshTray();
    return { ok: true, settings: currentSettingsSnapshot() };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    try {
      const recovered = await startServerAndWatcher(desktopPaths, shellEnv, previousSettings);
      desktopSettings = previousSettings;
      serverHandle = recovered.handle;
      currentServerToken = recovered.token;
      watcher = recovered.watcher;
      watcher.start();
      reloadMainWindowToServer(serverHandle.baseUrl);
      refreshTray();
    } catch {
      // Recovery failed; surface the original error.
    }
    return { ok: false, error: message, settings: currentSettingsSnapshot() };
  }
}

async function restartServerForLan(enabled: boolean): Promise<LanAccessResult> {
  if (lanChangeInFlight) return lanChangeInFlight;
  const task = performRestartServerForLan(enabled);
  lanChangeInFlight = task;
  try {
    return await task;
  } finally {
    if (lanChangeInFlight === task) lanChangeInFlight = null;
  }
}

function createMainWindow(paths: DesktopPaths, baseUrl: string): BrowserWindow {
  const displays = screen.getAllDisplays().map((d) => d.workArea);
  const initialBounds = clampWindowBounds(loadWindowState(paths.windowStatePath), displays);
  const isMac = process.platform === 'darwin';

  const win = new BrowserWindow({
    x: initialBounds.x,
    y: initialBounds.y,
    width: initialBounds.width,
    height: initialBounds.height,
    minWidth: MIN_WINDOW_WIDTH,
    minHeight: MIN_WINDOW_HEIGHT,
    show: false,
    title: 'Kiro Desk',
    ...(isMac
      ? {
          titleBarStyle: 'hiddenInset' as const,
          trafficLightPosition: { x: 14, y: 14 },
        }
      : { icon: paths.iconPath }),
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      preload: paths.preloadPath,
    },
  });

  if (initialBounds.maximized) {
    win.maximize();
  }

  let saveTimer: NodeJS.Timeout | undefined;
  const persistBounds = () => {
    if (win.isDestroyed()) return;
    const rect = win.isMaximized() ? win.getNormalBounds() : win.getBounds();
    const state: WindowBounds = {
      x: rect.x,
      y: rect.y,
      width: rect.width,
      height: rect.height,
      maximized: win.isMaximized(),
    };
    saveWindowState(paths.windowStatePath, state);
  };
  const schedulePersist = () => {
    if (saveTimer) clearTimeout(saveTimer);
    saveTimer = setTimeout(persistBounds, 250);
  };

  win.on('resize', schedulePersist);
  win.on('move', schedulePersist);
  win.on('maximize', schedulePersist);
  win.on('unmaximize', schedulePersist);

  win.once('ready-to-show', () => {
    win.show();
  });

  win.on('close', (event) => {
    if (saveTimer) clearTimeout(saveTimer);
    persistBounds();
    if (!isQuitting) {
      event.preventDefault();
      win.hide();
    }
  });

  win.on('closed', () => {
    if (mainWindow === win) mainWindow = null;
  });

  win.webContents.setWindowOpenHandler(({ url: targetUrl }) => {
    if (isAllowedExternalUrl(targetUrl)) {
      void shell.openExternal(targetUrl);
    }
    return { action: 'deny' };
  });

  win.webContents.on('will-navigate', (event, targetUrl) => {
    try {
      const allowedOrigin = new URL(serverHandle?.baseUrl ?? baseUrl).origin;
      const targetOrigin = new URL(targetUrl).origin;
      if (targetOrigin === allowedOrigin) return;
    } catch {
      // invalid URL: block navigation below
    }
    event.preventDefault();
    if (isAllowedExternalUrl(targetUrl)) {
      void shell.openExternal(targetUrl);
    }
  });

  void win.loadURL(baseUrl);
  return win;
}

function registerIpcHandlers(): void {
  ipcMain.handle('kiro-desk:pick-directory', async () => {
    const options = { properties: ['openDirectory' as const] };
    const result =
      mainWindow && !mainWindow.isDestroyed()
        ? await dialog.showOpenDialog(mainWindow, options)
        : await dialog.showOpenDialog(options);
    if (result.canceled || result.filePaths.length === 0) return null;
    return result.filePaths[0] ?? null;
  });

  ipcMain.handle('kiro-desk:open-external', async (_event, rawUrl: unknown) => {
    if (typeof rawUrl !== 'string' || !isAllowedExternalUrl(rawUrl)) {
      return false;
    }
    await shell.openExternal(rawUrl);
    return true;
  });

  ipcMain.handle('kiro-desk:server-info', () => {
    if (!serverHandle) {
      throw new Error('Embedded server is not running');
    }
    // Never expose the raw launch token to renderer code.
    return { url: serverHandle.baseUrl };
  });

  ipcMain.handle('kiro-desk:get-desktop-settings', () => {
    return currentSettingsSnapshot();
  });

  ipcMain.handle('kiro-desk:set-open-at-login', (_event, rawEnabled: unknown) => {
    if (typeof rawEnabled !== 'boolean') {
      return currentSettingsSnapshot();
    }
    return updateOpenAtLogin(rawEnabled);
  });

  ipcMain.handle('kiro-desk:set-lan-access', async (_event, rawEnabled: unknown) => {
    if (typeof rawEnabled !== 'boolean') {
      return {
        ok: false,
        error: 'Invalid LAN access setting.',
        settings: currentSettingsSnapshot(),
      } satisfies LanAccessResult;
    }
    return restartServerForLan(rawEnabled);
  });

  ipcMain.handle('kiro-desk:copy-lan-token', () => {
    if (!desktopSettings.lanAccess || !currentServerToken) {
      return { ok: false };
    }
    clipboard.writeText(currentServerToken);
    return { ok: true };
  });
}

function showDesktopNotification(event: DesktopNotificationEvent): void {
  if (!Notification.isSupported()) return;
  const notification = new Notification({
    title: event.title,
    body: event.body,
  });
  notification.on('click', () => navigateTo(event.route));
  notification.show();
}

async function confirmAndShutdown(): Promise<void> {
  if (quitInProgress || shutdownCompleted) return;
  quitInProgress = true;

  if (runningCount > 0) {
    const message =
      runningCount === 1
        ? '1 Kiro task is still running in the background.'
        : `${runningCount} Kiro tasks are still running in the background.`;
    const options = {
      type: 'warning' as const,
      buttons: ['Cancel', 'Quit Anyway'],
      defaultId: 0,
      cancelId: 0,
      title: 'Quit Kiro Desk?',
      message,
      detail: 'Quitting stops the local Kiro Desk server and interrupts active turns.',
    };
    const choice =
      mainWindow && !mainWindow.isDestroyed()
        ? await dialog.showMessageBox(mainWindow, options)
        : await dialog.showMessageBox(options);

    if (choice.response !== 1) {
      isQuitting = false;
      quitInProgress = false;
      return;
    }
  }

  isQuitting = true;
  watcher?.stop();
  trayHandle?.destroy();
  try {
    await serverHandle?.stop();
  } finally {
    shutdownCompleted = true;
    app.quit();
  }
}

async function bootstrap(): Promise<void> {
  const paths = resolveDesktopPaths();
  desktopPaths = paths;
  shellEnv = resolveLoginShellEnv();
  desktopSettings = loadDesktopSettings(paths.desktopSettingsPath);
  applyOpenAtLogin(desktopSettings.openAtLogin);

  const started = await startServerAndWatcher(paths, shellEnv, desktopSettings);
  serverHandle = started.handle;
  currentServerToken = started.token;
  watcher = started.watcher;

  registerIpcHandlers();

  const actions = {
    showWindow: () => showMainWindow(),
    newChat: () => navigateTo('/new'),
    openActivity: () => navigateTo('/activity'),
    openSettings: () => openSettingsInWindow(),
    quit: () => void confirmAndShutdown(),
    canSetOpenAtLogin: supportsOpenAtLogin(),
    openAtLogin: desktopSettings.openAtLogin,
    onToggleOpenAtLogin: (enabled: boolean) => {
      updateOpenAtLogin(enabled);
    },
    lanUrls: currentLanUrls(),
  };

  setupApplicationMenu(actions);
  trayHandle = createDesktopTray(paths.trayIconPath, actions);
  mainWindow = createMainWindow(paths, serverHandle.baseUrl);
  watcher.start();
}

const singleInstance = app.requestSingleInstanceLock();
if (!singleInstance) {
  app.quit();
} else {
  app.on('second-instance', () => {
    showMainWindow();
  });

  app.on('activate', () => {
    showMainWindow();
  });

  app.on('window-all-closed', () => {
    // Keep running in the system tray / menu bar until explicitly quit.
  });

  app.on('before-quit', (event) => {
    if (shutdownCompleted) return;
    event.preventDefault();
    void confirmAndShutdown();
  });

  void app
    .whenReady()
    .then(() => bootstrap())
    .catch((err: unknown) => {
      const message = err instanceof Error ? err.message : String(err);
      dialog.showErrorBox('Kiro Desk failed to start', message);
      shutdownCompleted = true;
      app.quit();
    });
}
