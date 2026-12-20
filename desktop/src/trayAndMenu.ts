import { createRequire } from 'node:module';
import type { MenuItemConstructorOptions, Tray } from 'electron';

const require = createRequire(import.meta.url);

function loadElectron(): typeof import('electron') {
  return require('electron') as typeof import('electron');
}

/**
 * Strictly allows only `http:` and `https:` external URLs.
 * Rejects `file:`, `javascript:`, `data:`, custom schemes, and malformed strings.
 */
export function isAllowedExternalUrl(raw: string): boolean {
  const trimmed = raw.trim();
  if (!trimmed) return false;
  try {
    const parsed = new URL(trimmed);
    return parsed.protocol === 'http:' || parsed.protocol === 'https:';
  } catch {
    return false;
  }
}

export interface DesktopMenuActions {
  showWindow: () => void;
  newChat: () => void;
  openActivity: () => void;
  openSettings: () => void;
  quit: () => void;
  canSetOpenAtLogin?: boolean;
  openAtLogin?: boolean;
  onToggleOpenAtLogin?: (enabled: boolean) => void;
  lanUrls?: string[];
}

export interface TrayStatusOptions {
  openAtLogin?: boolean;
  lanUrls?: string[];
}

export interface DesktopTrayHandle {
  updateStatus: (runningCount: number, waitingCount: number, opts?: TrayStatusOptions) => void;
  destroy: () => void;
}

export function formatTrayStatus(runningCount: number, waitingCount: number): string {
  if (waitingCount > 0) return `Needs input (${waitingCount})`;
  if (runningCount > 0) return `Running (${runningCount})`;
  return 'Idle';
}

export function setupApplicationMenu(actions: DesktopMenuActions): void {
  const { Menu } = loadElectron();
  const isMac = process.platform === 'darwin';

  const template: MenuItemConstructorOptions[] = [
    ...(isMac
      ? [
          {
            label: 'Kiro Desk',
            submenu: [
              { role: 'about' as const },
              { type: 'separator' as const },
              {
                label: 'Settings…',
                accelerator: 'Command+,',
                click: () => actions.openSettings(),
              },
              { type: 'separator' as const },
              { role: 'services' as const },
              { type: 'separator' as const },
              { role: 'hide' as const },
              { role: 'hideOthers' as const },
              { role: 'unhide' as const },
              { type: 'separator' as const },
              {
                label: 'Quit Kiro Desk',
                accelerator: 'Command+Q',
                click: () => actions.quit(),
              },
            ],
          },
        ]
      : []),
    {
      label: 'File',
      submenu: [
        {
          label: 'New Chat',
          accelerator: 'CmdOrCtrl+N',
          click: () => actions.newChat(),
        },
        {
          label: 'Activity',
          accelerator: 'CmdOrCtrl+Shift+A',
          click: () => actions.openActivity(),
        },
        { type: 'separator' },
        ...(isMac
          ? [{ role: 'close' as const }]
          : [
              {
                label: 'Settings…',
                accelerator: 'Ctrl+,',
                click: () => actions.openSettings(),
              },
              { type: 'separator' as const },
              {
                label: 'Quit',
                accelerator: 'Ctrl+Q',
                click: () => actions.quit(),
              },
            ]),
      ],
    },
    {
      label: 'Edit',
      submenu: [
        { role: 'undo' },
        { role: 'redo' },
        { type: 'separator' },
        { role: 'cut' },
        { role: 'copy' },
        { role: 'paste' },
        { role: 'selectAll' },
      ],
    },
    {
      label: 'View',
      submenu: [
        { role: 'reload' },
        { role: 'forceReload' },
        { role: 'toggleDevTools' },
        { type: 'separator' },
        { role: 'resetZoom' },
        { role: 'zoomIn' },
        { role: 'zoomOut' },
        { type: 'separator' },
        { role: 'togglefullscreen' },
      ],
    },
    {
      label: 'Window',
      submenu: isMac
        ? [{ role: 'minimize' }, { role: 'zoom' }, { type: 'separator' }, { role: 'front' }]
        : [{ role: 'minimize' }, { role: 'close' }],
    },
    {
      role: 'help',
      submenu: [
        {
          label: 'Show Kiro Desk',
          click: () => actions.showWindow(),
        },
      ],
    },
  ];

  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

export function createDesktopTray(
  iconPath: string,
  actions: DesktopMenuActions,
): DesktopTrayHandle {
  const { Menu, Tray: ElectronTray, nativeImage } = loadElectron();
  const isMac = process.platform === 'darwin';

  let image = nativeImage.createFromPath(iconPath);
  if (!image.isEmpty()) {
    if (isMac) {
      image.setTemplateImage(true);
    } else {
      image = image.resize({ width: 22, height: 22 });
    }
  }

  const tray: Tray = new ElectronTray(image);
  let currentOpenAtLogin = actions.openAtLogin ?? false;
  let currentLanUrls = actions.lanUrls ?? [];

  const updateStatus = (
    runningCount: number,
    waitingCount: number,
    opts?: TrayStatusOptions,
  ) => {
    if (opts?.openAtLogin !== undefined) currentOpenAtLogin = opts.openAtLogin;
    if (opts?.lanUrls !== undefined) currentLanUrls = opts.lanUrls;

    const status = formatTrayStatus(runningCount, waitingCount);
    tray.setToolTip(`Kiro Desk — ${status}`);

    const menuItems: MenuItemConstructorOptions[] = [
      { label: `Status: ${status}`, enabled: false },
      ...(currentLanUrls.length > 0
        ? [{ label: `LAN: ${currentLanUrls[0]}`, enabled: false }]
        : []),
      { type: 'separator' },
      { label: 'Show Kiro Desk', click: () => actions.showWindow() },
      { label: 'New Chat', click: () => actions.newChat() },
      { label: 'Activity', click: () => actions.openActivity() },
      { label: 'Settings', click: () => actions.openSettings() },
      ...(actions.canSetOpenAtLogin && actions.onToggleOpenAtLogin
        ? [
            { type: 'separator' as const },
            {
              label: 'Launch at Login',
              type: 'checkbox' as const,
              checked: currentOpenAtLogin,
              click: (item: { checked: boolean }) => actions.onToggleOpenAtLogin?.(item.checked),
            },
          ]
        : []),
      { type: 'separator' },
      { label: 'Quit', click: () => actions.quit() },
    ];

    tray.setContextMenu(Menu.buildFromTemplate(menuItems));
  };

  if (!isMac) {
    tray.on('click', () => actions.showWindow());
  }
  tray.on('double-click', () => actions.showWindow());

  updateStatus(0, 0);

  return {
    updateStatus,
    destroy: () => {
      if (!tray.isDestroyed()) tray.destroy();
    },
  };
}
