// Stages the bundled server, built web assets, agent prompt, production server
// node_modules, and app icon into desktop/resources/ for electron-builder.
import fs from 'node:fs';
import path from 'node:path';
import url from 'node:url';

function readJson(filePath) {
  return JSON.parse(fs.readFileSync(filePath, 'utf8'));
}

/** Reads the authoritative release version from server/package.json. */
export function readReleaseVersion(rootDir) {
  const pkgPath = path.join(rootDir, 'server', 'package.json');
  const pkg = readJson(pkgPath);
  const version = typeof pkg.version === 'string' ? pkg.version.trim() : '';
  if (!version) {
    throw new Error(`Missing or empty "version" in ${pkgPath}`);
  }
  return version;
}

function findInstalledPackage(pkgName, searchRoots) {
  for (const base of searchRoots) {
    const candidate = path.join(base, pkgName);
    if (fs.existsSync(path.join(candidate, 'package.json'))) {
      return candidate;
    }
  }
  return null;
}

/**
 * Recursively resolves production runtime packages starting from `entryDeps` across
 * `searchRoots`, returning a map of `packageName -> resolvedDirectory`.
 */
export function resolveRuntimePackages(entryDeps, searchRoots) {
  const resolved = new Map();
  const visitedDirs = new Set();
  const queue = [...entryDeps];

  const enqueuePackageJson = (pkgDir) => {
    if (visitedDirs.has(pkgDir)) return;
    visitedDirs.add(pkgDir);

    const pkgJson = readJson(path.join(pkgDir, 'package.json'));
    const nextDeps = [
      ...Object.keys(pkgJson.dependencies ?? {}),
      ...Object.keys(pkgJson.optionalDependencies ?? {}),
    ];
    for (const dep of nextDeps) {
      if (!resolved.has(dep)) queue.push(dep);
    }

    // Also inspect any nested node_modules inside this package so their hoisted
    // dependencies are included in the staged tree.
    const nestedRoot = path.join(pkgDir, 'node_modules');
    if (fs.existsSync(nestedRoot)) {
      for (const entry of fs.readdirSync(nestedRoot, { withFileTypes: true })) {
        if (!entry.isDirectory() || entry.name === '.bin') continue;
        if (entry.name.startsWith('@')) {
          const scopeDir = path.join(nestedRoot, entry.name);
          for (const scoped of fs.readdirSync(scopeDir, { withFileTypes: true })) {
            const candidate = path.join(scopeDir, scoped.name);
            if (scoped.isDirectory() && fs.existsSync(path.join(candidate, 'package.json'))) {
              enqueuePackageJson(candidate);
            }
          }
        } else {
          const candidate = path.join(nestedRoot, entry.name);
          if (fs.existsSync(path.join(candidate, 'package.json'))) {
            enqueuePackageJson(candidate);
          }
        }
      }
    }
  };

  while (queue.length > 0) {
    const pkgName = queue.shift();
    if (!pkgName || resolved.has(pkgName)) continue;

    const pkgDir = findInstalledPackage(pkgName, searchRoots);
    if (!pkgDir) continue;
    resolved.set(pkgName, pkgDir);
    enqueuePackageJson(pkgDir);
  }

  return resolved;
}

/** Stages server/dist, runtime node_modules, and desktop icons into `targetResourcesDir`. */
export function stageDesktopResources(rootDir, targetResourcesDir = path.join(rootDir, 'desktop', 'resources')) {
  const serverDist = path.join(rootDir, 'server', 'dist');
  const requiredFiles = [
    path.join(serverDist, 'server.js'),
    path.join(serverDist, 'mcp.js'),
    path.join(serverDist, 'web', 'index.html'),
    path.join(serverDist, 'agents', 'prompt.txt'),
  ];
  for (const file of requiredFiles) {
    if (!fs.existsSync(file)) {
      throw new Error(`Missing build artifact: ${file}. Run "npm run build" first.`);
    }
  }

  const iconSrc = path.join(rootDir, 'web', 'public', 'icons', 'icon-512.png');
  if (!fs.existsSync(iconSrc)) {
    throw new Error(`Missing desktop icon: ${iconSrc}`);
  }

  const trayTemplateIcons = ['trayTemplate.png', 'trayTemplate@2x.png'];
  for (const name of trayTemplateIcons) {
    const src = path.join(rootDir, 'desktop', 'assets', name);
    if (!fs.existsSync(src)) {
      throw new Error(`Missing desktop tray icon: ${src}`);
    }
  }

  const serverPkg = readJson(path.join(rootDir, 'server', 'package.json'));
  const directDeps = Object.keys(serverPkg.dependencies ?? {});
  const searchRoots = [
    path.join(rootDir, 'server', 'node_modules'),
    path.join(rootDir, 'node_modules'),
  ];

  const runtimePackages = resolveRuntimePackages(directDeps, searchRoots);
  for (const dep of directDeps) {
    if (!runtimePackages.has(dep)) {
      throw new Error(`Missing required server runtime dependency in node_modules: ${dep}`);
    }
  }

  const stagedServerDir = path.join(targetResourcesDir, 'server');
  const stagedDistDir = path.join(stagedServerDir, 'dist');
  const stagedModulesDir = path.join(stagedServerDir, 'node_modules');

  fs.rmSync(targetResourcesDir, { recursive: true, force: true });
  fs.mkdirSync(stagedModulesDir, { recursive: true });

  fs.cpSync(serverDist, stagedDistDir, { recursive: true });
  fs.writeFileSync(
    path.join(stagedServerDir, 'package.json'),
    JSON.stringify(
      {
        name: '@kiro-desk/desktop-server',
        private: true,
        type: 'module',
      },
      null,
      2,
    ) + '\n',
  );

  for (const [pkgName, srcDir] of runtimePackages.entries()) {
    const destDir = path.join(stagedModulesDir, pkgName);
    fs.mkdirSync(path.dirname(destDir), { recursive: true });
    fs.cpSync(srcDir, destDir, {
      recursive: true,
      dereference: true,
      filter: (src) => path.basename(src) !== '.bin',
    });
  }

  fs.copyFileSync(iconSrc, path.join(targetResourcesDir, 'icon.png'));
  for (const name of trayTemplateIcons) {
    fs.copyFileSync(
      path.join(rootDir, 'desktop', 'assets', name),
      path.join(targetResourcesDir, name),
    );
  }

  return {
    resourcesDir: targetResourcesDir,
    stagedServerDir,
    packageCount: runtimePackages.size,
  };
}

const isMain =
  process.argv[1] && path.resolve(process.argv[1]) === url.fileURLToPath(import.meta.url);

if (isMain) {
  const root = path.resolve(path.dirname(url.fileURLToPath(import.meta.url)), '..');
  const result = stageDesktopResources(root);
  console.log(
    `staged desktop resources at ${path.relative(root, result.resourcesDir)} (${result.packageCount} runtime packages)`,
  );
}
