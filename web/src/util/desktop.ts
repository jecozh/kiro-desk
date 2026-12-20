export interface DesktopServerInfo {
  url: string;
  lanUrl?: string;
}

export interface KiroDesktopBridge {
  isDesktop: boolean;
  platform: string;
  pickDirectory(): Promise<string | null>;
  openExternal(url: string): Promise<boolean | void>;
  getServerInfo(): Promise<DesktopServerInfo>;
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
