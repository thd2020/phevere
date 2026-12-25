/**
 * electron-packager ignore for Forge's webpack plugin.
 *
 * The plugin's default ignore keeps only `/.webpack`, which drops webpack
 * externals (onnxruntime-node, @gutenye/ocr-common, @gutenye/ocr-models, koffi).
 * OCR then cannot start in a packaged app. Keep those production trees.
 *
 * Keep `/node_modules` itself — if the directory is ignored, packager never
 * visits children. Same for scoped roots (`/node_modules/@gutenye`): treating
 * `@gutenye` as a package name would drop every `@gutenye/*` tree.
 * Forge `packagerConfig.prune` is false so galactus does not drop optional natives.
 */
'use strict';

const fs = require('fs');
const path = require('path');
const { ROOT, OCR_SEED_PACKAGES, targetPlatformArch, usesSharp } = require('./ocr-pack-layout');

function readJson(p) {
  try {
    return JSON.parse(fs.readFileSync(p, 'utf8'));
  } catch {
    return null;
  }
}

function pkgDir(name) {
  return path.join(ROOT, 'node_modules', ...name.split('/'));
}

function collectKeepPackages() {
  const keep = new Set(OCR_SEED_PACKAGES);
  const queue = [...OCR_SEED_PACKAGES];
  while (queue.length) {
    const name = queue.pop();
    const dir = pkgDir(name);
    const pkg = readJson(path.join(dir, 'package.json'));
    if (!pkg) continue;
    keep.add(name);
    const deps = { ...(pkg.dependencies || {}), ...(pkg.optionalDependencies || {}) };
    for (const dep of Object.keys(deps)) {
      if (fs.existsSync(path.join(pkgDir(dep), 'package.json'))) queue.push(dep);
    }
  }
  return keep;
}

let cachedKeep = null;
function getKeep() {
  if (!cachedKeep) cachedKeep = collectKeepPackages();
  return cachedKeep;
}

function posix(file) {
  return String(file || '').replace(/\\/g, '/');
}

function topPackage(normalized) {
  const m = normalized.match(/^\/node_modules\/(@[^/]+\/[^/]+|[^/]+)/);
  return m ? m[1] : null;
}

function isScopeOnly(pkg) {
  return Boolean(pkg && pkg.startsWith('@') && !pkg.includes('/'));
}

function keepHasScope(scope) {
  const prefix = `${scope}/`;
  for (const name of getKeep()) {
    if (name === scope || name.startsWith(prefix)) return true;
  }
  return false;
}

/**
 * @param {string} file path relative to project root, leading slash
 * @returns {boolean} true = omit from the asar
 */
function packagerIgnore(file) {
  if (!file) return false;
  const normalized = posix(file);
  const { platform, arch } = targetPlatformArch();

  if (normalized === '/.webpack' || normalized.startsWith('/.webpack/')) {
    return normalized.endsWith('.map');
  }

  // Must keep the folder itself or packager never visits children (asar ends up
  // with an empty node_modules from webpack's afterCopy mkdir).
  if (normalized === '/node_modules' || normalized === '/node_modules/') return false;

  const pkg = topPackage(normalized);
  if (pkg) {
    if (
      !usesSharp(platform) &&
      (pkg === 'sharp' || pkg === '@img' || pkg.startsWith('@img/') || pkg === '@gutenye/ocr-node')
    ) {
      return true;
    }
    if (isScopeOnly(pkg)) return !keepHasScope(pkg);
    if (!getKeep().has(pkg)) return true;

    // The npm package carries its own copy of the PP-OCR models (~16 MB). The app
    // passes explicit model paths from the OCR pack, so packages ship without them.
    if (/^\/node_modules\/@gutenye\/ocr-models\/assets(\/|$)/.test(normalized)) return true;

    const bin = normalized.match(
      /^\/node_modules\/onnxruntime-node\/bin\/napi-v6\/([^/]+)\/([^/]+)(?:\/(.*))?/
    );
    if (bin) {
      const [, plat, pkgArch, rest] = bin;
      if (plat !== platform || pkgArch !== arch) return true;
      // CPU execution provider only; DirectML GPU DLLs are delay-loaded and unused.
      if (plat === 'win32' && rest && /^(DirectML|dxcompiler|dxil)\.dll$/i.test(rest)) {
        return true;
      }
      return false;
    }

    // koffi ships C++ sources, vendor headers, docs & tests alongside prebuilt koffi.node.
    if (/^\/node_modules\/koffi\/(?:src|vendor|lib|doc|test)(?:\/|$)/.test(normalized)) return true;

    const koffiPlat = normalized.match(/^\/node_modules\/koffi\/build\/koffi\/([^/]+)/);
    if (koffiPlat) {
      return koffiPlat[1] !== `${platform}_${arch}`;
    }

    // @techstark/opencv-js runtime entry is dist/opencv.js; drop TS sources, types, maps & patches.
    if (
      /^\/node_modules\/@techstark\/opencv-js\/(?:src|dist\/src)(?:\/|$)/.test(normalized) ||
      /^\/node_modules\/@techstark\/opencv-js\/.*\.(?:d\.ts|ts|map|patch)$/i.test(normalized)
    ) {
      return true;
    }

    return false;
  }

  return true;
}

module.exports = { packagerIgnore };
