import { contextBridge, ipcRenderer } from 'electron';

export interface KiroDesktopApi {
  isDesktop: true;
  platform: NodeJS.Platform;
  pickDirectory: () => Promise<string | null>;
  openExternal: (url: string) => Promise<boolean>;
  getServerInfo: () => Promise<{ url: string }>;
}

const api: KiroDesktopApi = {
  isDesktop: true,
  platform: process.platform,
  pickDirectory: () => ipcRenderer.invoke('kiro-desk:pick-directory') as Promise<string | null>,
  openExternal: (url: string) =>
    ipcRenderer.invoke('kiro-desk:open-external', url) as Promise<boolean>,
  getServerInfo: () => ipcRenderer.invoke('kiro-desk:server-info') as Promise<{ url: string }>,
};

contextBridge.exposeInMainWorld('kiroDesktop', api);
