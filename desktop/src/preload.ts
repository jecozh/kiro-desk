import { contextBridge, ipcRenderer } from 'electron';

export interface DesktopSettingsSnapshot {
  lanAccess: boolean;
  lanPort: number;
  lanUrls: string[];
  openAtLogin: boolean;
  canSetOpenAtLogin: boolean;
  appVersion: string;
}

export interface LanAccessResult {
  ok: boolean;
  error?: string;
  settings: DesktopSettingsSnapshot;
}

export interface KiroDesktopApi {
  isDesktop: true;
  platform: NodeJS.Platform;
  pickDirectory: () => Promise<string | null>;
  openExternal: (url: string) => Promise<boolean>;
  getServerInfo: () => Promise<{ url: string }>;
  getDesktopSettings: () => Promise<DesktopSettingsSnapshot>;
  setOpenAtLogin: (enabled: boolean) => Promise<DesktopSettingsSnapshot>;
  setLanAccess: (enabled: boolean) => Promise<LanAccessResult>;
  copyLanToken: () => Promise<{ ok: boolean }>;
}

const api: KiroDesktopApi = {
  isDesktop: true,
  platform: process.platform,
  pickDirectory: () => ipcRenderer.invoke('kiro-desk:pick-directory') as Promise<string | null>,
  openExternal: (url: string) =>
    ipcRenderer.invoke('kiro-desk:open-external', url) as Promise<boolean>,
  getServerInfo: () => ipcRenderer.invoke('kiro-desk:server-info') as Promise<{ url: string }>,
  getDesktopSettings: () =>
    ipcRenderer.invoke('kiro-desk:get-desktop-settings') as Promise<DesktopSettingsSnapshot>,
  setOpenAtLogin: (enabled: boolean) =>
    ipcRenderer.invoke(
      'kiro-desk:set-open-at-login',
      enabled,
    ) as Promise<DesktopSettingsSnapshot>,
  setLanAccess: (enabled: boolean) =>
    ipcRenderer.invoke('kiro-desk:set-lan-access', enabled) as Promise<LanAccessResult>,
  copyLanToken: () =>
    ipcRenderer.invoke('kiro-desk:copy-lan-token') as Promise<{ ok: boolean }>,
};

contextBridge.exposeInMainWorld('kiroDesktop', api);
