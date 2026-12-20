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
}

export interface LanAccessResult {
  ok: boolean;
  error?: string;
  settings: DesktopSettingsSnapshot;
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
  copyLanToken?(): Promise<{ ok: boolean }>;
}

declare global {
  interface Window {
    kiroDesktop?: KiroDesktopBridge;
  }
}

function getBridge(): KiroDesktopBridge | undefined {
  if (typeof window === 'undefined') return undefined;
  const bridge = window.kiroDesktop;
  return bridge?.isDesktop ? bridge : undefined;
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

export async function copyLanToken(): Promise<{ ok: boolean }> {
  const bridge = getBridge();
  if (!bridge || typeof bridge.copyLanToken !== 'function') return { ok: false };
  return bridge.copyLanToken();
}
