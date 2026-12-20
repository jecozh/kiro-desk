import fs from 'node:fs';
import type os from 'node:os';
import path from 'node:path';

export interface DesktopSettings {
  lanAccess: boolean;
  lanPort: number;
  openAtLogin: boolean;
}

export const DEFAULT_DESKTOP_SETTINGS: Readonly<DesktopSettings> = {
  lanAccess: false,
  lanPort: 4319,
  openAtLogin: false,
};

function normalizePort(raw: unknown): number {
  if (typeof raw === 'number' && Number.isInteger(raw) && raw >= 1 && raw <= 65535) {
    return raw;
  }
  return DEFAULT_DESKTOP_SETTINGS.lanPort;
}

function normalizeSettings(raw: Partial<Record<keyof DesktopSettings, unknown>>): DesktopSettings {
  return {
    lanAccess: raw.lanAccess === true,
    lanPort: normalizePort(raw.lanPort),
    openAtLogin: raw.openAtLogin === true,
  };
}

export function loadDesktopSettings(filePath: string): DesktopSettings {
  try {
    const raw = fs.readFileSync(filePath, 'utf8');
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return { ...DEFAULT_DESKTOP_SETTINGS };
    }
    return normalizeSettings(parsed as Partial<Record<keyof DesktopSettings, unknown>>);
  } catch {
    return { ...DEFAULT_DESKTOP_SETTINGS };
  }
}

export function saveDesktopSettings(filePath: string, settings: DesktopSettings): void {
  const normalized = normalizeSettings(settings);
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const tmp = `${filePath}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(normalized, null, 2) + '\n', { mode: 0o600 });
  if (process.platform !== 'win32') {
    fs.chmodSync(tmp, 0o600);
  }
  fs.renameSync(tmp, filePath);
  if (process.platform !== 'win32') {
    fs.chmodSync(filePath, 0o600);
  }
}

/**
 * Returns deduplicated, sorted `http://<ipv4>:<port>` URLs for non-internal,
 * non-link-local IPv4 network interfaces.
 */
export function resolveLanUrls(
  interfaces: NodeJS.Dict<os.NetworkInterfaceInfo[]>,
  port: number,
): string[] {
  if (!Number.isInteger(port) || port < 1 || port > 65535) return [];
  const urls = new Set<string>();
  for (const entries of Object.values(interfaces)) {
    if (!entries) continue;
    for (const info of entries) {
      const family = String(info.family);
      if (family !== 'IPv4' && family !== '4') continue;
      if (info.internal) continue;
      const addr = info.address?.trim();
      if (!addr) continue;
      if (addr.startsWith('127.') || addr.startsWith('169.254.')) continue;
      urls.add(`http://${addr}:${port}`);
    }
  }
  return [...urls].sort();
}

export function supportsOpenAtLogin(platform: NodeJS.Platform = process.platform): boolean {
  return platform === 'darwin' || platform === 'win32';
}
