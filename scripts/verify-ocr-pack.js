#!/usr/bin/env node
/**
 * Assert a packaged app dir (Phevere.app / win unpacked) contains the native
 * ONNX/gutenye files for its platform/arch, and excludes sharp/@img and OCR models
 * (models come from the separate OCR pack, scripts/make-ocr-pack.js).
 *
 * Usage:
 *   node scripts/verify-ocr-pack.js
 *   node scripts/verify-ocr-pack.js --dir out/phevere-darwin-x64
 */
'use strict';

const { spawnSync } = require('child_process');
const fs = require('fs');
const path = require('path');
const { ROOT, argvFlag, onnxBindingRel, usesSharp } = require('./ocr-pack-layout');

function fail(msg) {
  const text = `[verify-ocr-pack] ${msg}`;
  if (require.main === module) {
    console.error(text);
    process.exit(1);
  }
  throw new Error(text);
}

function exists(p) {
  return Boolean(p && fs.existsSync(p));
}

function walkFiles(dir, acc = []) {
  if (!exists(dir)) return acc;
  for (const name of fs.readdirSync(dir)) {
    const p = path.join(dir, name);
    const st = fs.statSync(p);
    if (st.isDirectory()) walkFiles(p, acc);
    else acc.push(p);
  }
  return acc;
}

function assertDarwinMachO(filePath, arch) {
  const want = arch === 'arm64' ? 'arm64' : 'x86_64';
  const r = spawnSync('file', ['-b', filePath], { encoding: 'utf8' });
  const out = `${r.stdout || ''}`.trim();
  if (!out.includes(want)) {
    fail(`Wrong CPU in ${filePath}: ${out} (want ${want})`);
  }
}

function assertLinuxElf(filePath, arch) {
  const want = arch === 'arm64' ? 'aarch64' : 'x86-64';
  const r = spawnSync('file', ['-b', filePath], { encoding: 'utf8' });
  const out = `${r.stdout || ''}`.trim();
  if (r.status === 0 && out.startsWith('ELF') && !out.includes(want)) {
    fail(`Wrong CPU in ${filePath}: ${out} (want ${want})`);
  }
}

function findAppBundle(dir) {
  if (exists(path.join(dir, 'Contents', 'Resources'))) return dir;
  const names = exists(dir) ? fs.readdirSync(dir) : [];
  const app = names.find((n) => n.endsWith('.app'));
  if (app) return path.join(dir, app);
  return dir;
}

function resourcesDir(appRoot, platform) {
  if (platform === 'darwin') {
    const bundle = findAppBundle(appRoot);
    return path.join(bundle, 'Contents', 'Resources');
  }
  return path.join(appRoot, 'resources');
}

function inferPlatformArch(appRoot) {
  const base = path.basename(appRoot).toLowerCase();
  let platform = process.platform;
  let arch = process.arch;
  if (/darwin/.test(base) || exists(path.join(findAppBundle(appRoot), 'Contents'))) platform = 'darwin';
  else if (/win32/.test(base) || exists(path.join(appRoot, 'Phevere.exe'))) platform = 'win32';
  else if (/linux/.test(base)) platform = 'linux';
  if (/-arm64/.test(base)) arch = 'arm64';
  else if (/-x64/.test(base)) arch = 'x64';
  return { platform, arch };
}

function defaultOutDirs() {
  const out = path.join(ROOT, 'out');
  if (!exists(out)) return [];
  return fs
    .readdirSync(out)
    .map((n) => path.join(out, n))
    .filter((p) => fs.statSync(p).isDirectory() && /phevere-/i.test(path.basename(p)));
}

function verifyDir(appRoot, platform, arch) {
  const res = resourcesDir(appRoot, platform);
  if (!exists(res)) fail(`No Resources dir under ${appRoot} (looked at ${res})`);

  const unpackedRoot = path.join(res, 'app.asar.unpacked');
  const unpacked = path.join(unpackedRoot, 'node_modules');
  const bundledModels = [path.join(res, 'ocr-models'), path.join(unpacked, '@gutenye', 'ocr-models', 'assets')]
    .flatMap((dir) => walkFiles(dir))
    .filter((p) => /\.onnx$/i.test(p));
  if (bundledModels.length) {
    fail(`OCR models must not ship in the package (they come from the OCR pack):\n  ${bundledModels.join('\n  ')}`);
  }

  const binding = path.join(unpacked, onnxBindingRel(platform, arch));
  if (!exists(binding)) {
    fail(
      `Packaged onnxruntime binding missing for ${platform}/${arch}:\n  ${binding}\n` +
        'Forge webpack ignore must keep onnxruntime-node (see scripts/packager-ignore.js).'
    );
  }

  const gutenyeCommon = path.join(unpacked, '@gutenye', 'ocr-common', 'build', 'index.js');
  if (!exists(gutenyeCommon)) fail(`Packaged @gutenye/ocr-common missing: ${gutenyeCommon}`);

  const gutenyeModels = path.join(unpacked, '@gutenye', 'ocr-models', 'node.js');
  if (!exists(gutenyeModels)) fail(`Packaged @gutenye/ocr-models missing: ${gutenyeModels}`);

  if (!usesSharp(platform)) {
    for (const dir of [path.join(unpacked, 'sharp'), path.join(unpacked, '@img')]) {
      if (exists(dir)) fail(`sharp/@img must not ship in packaged desktop apps (nativeImage is used): ${dir}`);
    }
  }

  if (platform === 'win32') {
    const ortDir = path.dirname(binding);
    for (const dll of ['DirectML.dll', 'dxcompiler.dll', 'dxil.dll']) {
      const p = path.join(ortDir, dll);
      if (exists(p)) fail(`Unused DirectML GPU DLL must not ship in packaged Windows app: ${p}`);
    }
  }

  if (exists(path.join(unpacked, 'sql.js'))) {
    fail('node_modules/sql.js must not be unpacked (only resources/sql-asm.js is shipped)');
  }
  if (exists(path.join(res, 'sql-wasm.wasm'))) {
    fail('Unused resources/sql-wasm.wasm must not ship in packaged desktop app');
  }

  const bundledSherpa = walkFiles(path.join(res, 'speech')).filter((p) => path.basename(p) === 'sherpa-onnx.node');
  if (bundledSherpa.length) {
    fail(`sherpa-onnx native runtime must be downloaded on demand, not bundled:\n  ${bundledSherpa.join('\n  ')}`);
  }

  if (platform === 'darwin') {
    const nodes = walkFiles(unpackedRoot).filter((p) => p.endsWith('.node'));
    if (!nodes.length) fail(`No .node files under ${unpackedRoot} (AX / OCR / koffi)`);
    for (const n of nodes) assertDarwinMachO(n, arch);
  }

  if (platform === 'linux') {
    const nodes = walkFiles(unpackedRoot).filter((p) => p.endsWith('.node'));
    // Webpack's relocator renames the addon to a content hash; look inside instead.
    if (!nodes.some((n) => fs.readFileSync(n).includes('LinuxSelectionMonitor'))) {
      fail(`Linux selection addon missing under ${unpackedRoot} (select-to-look-up would be off)`);
    }
    for (const n of nodes) assertLinuxElf(n, arch);
    for (const n of walkFiles(path.join(res, 'speech')).filter((p) => p.endsWith('.node'))) assertLinuxElf(n, arch);
    assertLinuxElf(path.join(appRoot, 'phevere'), arch);
  }

  console.log(`[verify-ocr-pack] ok ${platform}/${arch}  ${appRoot}`);
}

function main() {
  const dirArg = argvFlag('--dir');
  const dirs = dirArg ? [path.resolve(dirArg)] : defaultOutDirs();
  if (dirs.length === 0) fail('No packaged app dir. Pass --dir or run electron-forge package first.');
  for (const dir of dirs) {
    const { platform, arch } = inferPlatformArch(dir);
    verifyDir(dir, platform, arch);
  }
}

if (require.main === module) main();

module.exports = { verifyDir };
