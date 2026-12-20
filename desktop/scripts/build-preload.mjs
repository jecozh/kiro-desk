// Bundles desktop/src/preload.ts to CommonJS (dist/preload.cjs) so Electron's
// sandboxed preload loader works cleanly inside an ESM ("type": "module") workspace.
import esbuild from 'esbuild';
import path from 'node:path';
import url from 'node:url';

const desktopDir = path.resolve(path.dirname(url.fileURLToPath(import.meta.url)), '..');

await esbuild.build({
  entryPoints: [path.join(desktopDir, 'src/preload.ts')],
  outfile: path.join(desktopDir, 'dist/preload.cjs'),
  bundle: true,
  platform: 'node',
  target: 'node24',
  format: 'cjs',
  external: ['electron'],
  logLevel: 'warning',
});
