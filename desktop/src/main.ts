import crypto from 'node:crypto';
import path from 'node:path';
import url from 'node:url';
import {
  app,
  BrowserWindow,
  dialog,
  ipcMain,
  Notification,
  screen,
  session,
  shell,
} from 'electron';
import { loginAndGetCookie } from './authBridge.js';
import { NotificationWatcher, type DesktopNotificationEvent } from './notifications.js';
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
  preloadPath: string;
  windowStatePath: string;
}

function resolveDesktopPaths(): DesktopPaths {
  const preloadPath = path.join(__dirname, 'preload.cjs');
  const windowStatePath = path.join(app.getPath('userData'), 'window-state.json');

  if (app.isPackaged) {
    return {
      serverEntry: path.join(process.resourcesPath, 'server', 'dist', 'server.js'),
      webDist: path.join(process.resourcesPath, 'server', 'dist', 'web'),
      iconPath: path.join(process.resourcesPath, 'icon.png'),
      preloadPath,
      windowStatePath,
    };
  }

  const repoRoot = path.resolve(__dirname, '../..');
  return {
    serverEntry: path.join(repoRoot, 'server', 'dist', 'server.js'),
    webDist: path.join(repoRoot, 'server', 'dist', 'web'),
    iconPath: path.join(repoRoot, 'web', 'public', 'icons', 'icon-512.png'),
    preloadPath,
    windowStatePath,
  };
}

let mainWindow: BrowserWindow | null = null;
let serverHandle: EmbeddedServerHandle | null = null;
let trayHandle: DesktopTrayHandle | null = null;
let watcher: NotificationWatcher | null = null;
let runningCount = 0;
let isQuitting = false;
let quitInProgress = false;
let shutdownCompleted = false;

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

  const allowedOrigin = new URL(baseUrl).origin;
  win.webContents.on('will-navigate', (event, targetUrl) => {
    try {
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
  const shellEnv = resolveLoginShellEnv();
  const launchToken = crypto.randomBytes(32).toString('hex');

  serverHandle = await startEmbeddedServer({
    serverEntry: paths.serverEntry,
    webDist: paths.webDist,
    host: '127.0.0.1',
    port: 0,
    token: launchToken,
    env: shellEnv,
  });

  const cookie = await loginAndGetCookie(serverHandle.baseUrl, launchToken);
  await session.defaultSession.cookies.set({
    url: serverHandle.baseUrl,
    name: cookie.name,
    value: cookie.value,
    path: '/',
    httpOnly: true,
    sameSite: 'lax',
  });

  registerIpcHandlers();

  const actions = {
    showWindow: () => showMainWindow(),
    newChat: () => navigateTo('/new'),
    openActivity: () => navigateTo('/activity'),
    openSettings: () => openSettingsInWindow(),
    quit: () => void confirmAndShutdown(),
  };

  setupApplicationMenu(actions);
  trayHandle = createDesktopTray(paths.iconPath, actions);
  mainWindow = createMainWindow(paths, serverHandle.baseUrl);

  watcher = new NotificationWatcher({
    baseUrl: serverHandle.baseUrl,
    cookieHeader: `${cookie.name}=${cookie.value}`,
    shouldNotify: () =>
      !mainWindow || mainWindow.isDestroyed() || !mainWindow.isVisible() || !mainWindow.isFocused(),
    onNotify: (event) => showDesktopNotification(event),
    onUpdate: (chats) => {
      runningCount = chats.filter((c) => c.running).length;
      const waitingCount = chats.filter((c) => c.waitingFor !== undefined).length;
      trayHandle?.updateStatus(runningCount, waitingCount);
    },
  });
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
