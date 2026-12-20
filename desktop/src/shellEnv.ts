import { execFileSync } from 'node:child_process';

const ENV_SENTINEL = '__KIRO_DESK_ENV_START__';

/** Parses NUL-delimited `KEY=VALUE\0...` output from `env -0`, ignoring malformed entries. */
export function parseNullSeparatedEnv(raw: string): Record<string, string> {
  const parsed: Record<string, string> = {};
  if (!raw) return parsed;

  for (const entry of raw.split('\0')) {
    if (!entry) continue;
    const eq = entry.indexOf('=');
    if (eq <= 0) continue;
    const key = entry.slice(0, eq);
    if (/[\s\r\n]/.test(key)) continue;
    parsed[key] = entry.slice(eq + 1);
  }
  return parsed;
}

function normalizeEnv(env: NodeJS.ProcessEnv): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [key, value] of Object.entries(env)) {
    if (typeof value === 'string') out[key] = value;
  }
  return out;
}

/**
 * Resolves the user's login shell environment on macOS/Linux so GUI-launched Electron
 * apps inherit `PATH` (e.g. `~/.toolbox/bin`, `/opt/homebrew/bin`, nvm) for `kiro-cli`
 * and developer tools. Falls back safely to `baseEnv` on Windows or on any failure.
 */
export function resolveLoginShellEnv(
  baseEnv: NodeJS.ProcessEnv = process.env,
): Record<string, string> {
  const base = normalizeEnv(baseEnv);
  if (process.platform === 'win32') return base;

  const shell = base.SHELL || (process.platform === 'darwin' ? '/bin/zsh' : '/bin/sh');
  try {
    const raw = execFileSync(
      shell,
      ['-ilc', `printf '${ENV_SENTINEL}\\0'; env -0`],
      {
        encoding: 'utf8',
        timeout: 3000,
        stdio: ['ignore', 'pipe', 'ignore'],
        env: base,
      },
    );
    const marker = `${ENV_SENTINEL}\0`;
    const idx = raw.indexOf(marker);
    const payload = idx >= 0 ? raw.slice(idx + marker.length) : raw;
    const resolved = parseNullSeparatedEnv(payload);
    return { ...base, ...resolved };
  } catch {
    return base;
  }
}
