// Packages the Electron desktop app via electron-builder using the authoritative
// release version from server/package.json.
import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import path from 'node:path';
import url from 'node:url';
import { readReleaseVersion } from '../../scripts/prepare-desktop.mjs';

const require = createRequire(import.meta.url);

/** Builds the electron-builder CLI argument list with version sync applied. */
export function buildPackageArgs(version, extraArgs = []) {
  const trimmed = typeof version === 'string' ? version.trim() : '';
  if (!trimmed) {
    throw new Error('Release version must be a non-empty string');
  }
  return [
    '--config',
    'electron-builder.yml',
    '--publish',
    'never',
    `-c.extraMetadata.version=${trimmed}`,
    ...extraArgs,
  ];
}

const isMain =
  process.argv[1] && path.resolve(process.argv[1]) === url.fileURLToPath(import.meta.url);

if (isMain) {
  const desktopDir = path.resolve(path.dirname(url.fileURLToPath(import.meta.url)), '..');
  const repoRoot = path.resolve(desktopDir, '..');
  const version = readReleaseVersion(repoRoot);
  const args = buildPackageArgs(version, process.argv.slice(2));
  const builderCli = require.resolve('electron-builder/cli.js');

  const result = spawnSync(process.execPath, [builderCli, ...args], {
    cwd: desktopDir,
    stdio: 'inherit',
  });
  if (result.error) {
    throw result.error;
  }
  process.exit(result.status ?? 1);
}
