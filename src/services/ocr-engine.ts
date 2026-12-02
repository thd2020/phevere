/**
 * OCR engine facade (docs/OCR_CONTEXT_CAPTURE.md Phase 2).
 *
 * Primary: in-process onnxruntime-node + PP-OCR ONNX (via @gutenye/ocr-node)
 * Fallback (dev / last resort): Python RapidOCR worker — not advertised in Settings
 */

import { ChildProcessWithoutNullStreams, spawn, spawnSync } from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { pathToFileURL } from 'url';
import { app, nativeImage, net } from 'electron';
import { wrapConsole } from '../logger';
import {
  findProfile,
  getOcrPackRoot,
  loadOcrSettings,
  OCR_PROFILES,
  OcrProfileMeta,
  OcrSettings,
  ocrProfileLabel,
  saveOcrSettings,
} from './ocr-settings-store';
import { t } from '@phevere/core/i18n/runtime';
import { finalizeOcrLines, glueSpacedLetters } from './ocr-text';
import { createElectronImageRaw } from './ocr-image-electron';
import { findOcrPackRoot, installedPackRoot } from './ocr-pack';
import { PpOcrPageReader, type PpOcrModels } from './ocr-page-onnx';
import { createSplitIntoLineImages, ensureOpenCvReady, fastImageToInput } from './ocr-split-lines';
import { buildOcrPage, ocrPageText, pageLines, type OcrPage, type OcrRawLine, type OcrRawPage, type OcrQuad } from '@phevere/core/ocr-layout';

export { glueSpacedLetters } from './ocr-text';

const console = wrapConsole('ocr-engine');

export interface OcrLine {
  text: string;
  /** Axis-aligned box in image pixels. */
  bounds?: { x: number; y: number; width: number; height: number };
}

export interface OcrResult {
  text: string;
  lines: OcrLine[];
  confidence?: number;
  engine: 'windows-media-ocr' | 'onnx-native' | 'onnx-rapidocr' | 'none';
  language?: string;
}

/** A whole image read for the in-place text view: the page model and its text in reading order. */
export interface OcrPageResult {
  page: OcrPage;
  text: string;
  engine: OcrResult['engine'];
}

export interface OcrEngine {
  isAvailable(): Promise<boolean>;
  recognize(png: Buffer): Promise<OcrResult>;
  /** Every line, word box and confidence of a whole image, laid out for reading. */
  recognizePage?(png: Buffer): Promise<OcrPageResult>;
  /** Warm the worker so the first interactive OCR is fast. */
  warmUp?(): Promise<void>;
  dispose?(): void;
}

export type OcrStatus = {
  engine: 'onnx-native' | 'python-fallback' | 'none';
  modelsPath: string;
  available: boolean | null;
  lastError: string | null;
  activeProfileId?: string;
  profiles?: { id: string; label: string; kind: string; installed: boolean }[];
  /** PP-OCRv4 models are on disk (downloaded pack or an older install's copy). */
  packInstalled?: boolean;
  /** The active model is PP-OCRv4 and its pack is missing: OCR cannot run. */
  needsPack?: boolean;
  /** Dev-only Python fallback metadata (omit from Settings copy). */
  python?: string;
  script?: string;
  modelRoot?: string;
};

type Pending = {
  resolve: (value: any) => void;
  reject: (err: Error) => void;
  timer: NodeJS.Timeout;
};

/** PP-OCRv4 folder: the downloaded OCR pack, else an older install's copy. */
function resolveBundledModelsRoot(): string {
  return findOcrPackRoot() || installedPackRoot();
}

function resolveWorkerScript(): string {
  const candidates = [
    path.join(__dirname, '..', '..', 'scripts', 'ocr_worker.py'),
    path.join(process.resourcesPath || '', 'ocr_worker.py'),
    path.join(process.resourcesPath || '', 'scripts', 'ocr_worker.py'),
    path.join(app.getAppPath(), 'scripts', 'ocr_worker.py'),
    path.join(process.cwd(), 'scripts', 'ocr_worker.py'),
  ];
  for (const c of candidates) {
    if (c && fs.existsSync(c)) return c;
  }
  return candidates[candidates.length - 1];
}

function commandOnPath(cmd: string): boolean {
  try {
    const r = spawnSync(process.platform === 'win32' ? 'where' : 'which', [cmd], {
      encoding: 'utf8',
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'ignore'],
    });
    return r.status === 0;
  } catch {
    return false;
  }
}

function resolvePython(): string {
  const fromEnv = process.env.PHEVERE_PYTHON || process.env.PYTHON;
  if (fromEnv) {
    if (fromEnv.includes(path.sep) || fromEnv.includes('/')) {
      if (fs.existsSync(fromEnv)) return fromEnv;
    } else {
      return fromEnv;
    }
  }

  if (process.platform === 'win32') {
    const guesses = [
      path.join(process.env.USERPROFILE || '', 'AppData', 'Local', 'anaconda3', 'python.exe'),
      path.join(process.env.LOCALAPPDATA || '', 'anaconda3', 'python.exe'),
      path.join(process.env.LOCALAPPDATA || '', 'Programs', 'Python', 'Python312', 'python.exe'),
      path.join(process.env.LOCALAPPDATA || '', 'Programs', 'Python', 'Python311', 'python.exe'),
      path.join(process.env.LOCALAPPDATA || '', 'Programs', 'Python', 'Python310', 'python.exe'),
    ];
    for (const g of guesses) {
      if (g && fs.existsSync(g)) return g;
    }
    if (commandOnPath('py')) return 'py';
    return 'python';
  }

  if (commandOnPath('python3')) return 'python3';
  if (commandOnPath('python')) return 'python';
  return 'python3';
}

function nodeModuleCandidates(...parts: string[]): string[] {
  const candidates = [
    path.join(process.cwd(), 'node_modules', ...parts),
    path.join(__dirname, '..', '..', 'node_modules', ...parts),
  ];
  try {
    const appPath = app.getAppPath();
    candidates.push(path.join(appPath, 'node_modules', ...parts));
    if (appPath.includes('app.asar')) {
      candidates.push(
        path.join(appPath.replace('app.asar', 'app.asar.unpacked'), 'node_modules', ...parts)
      );
    }
  } catch {
    /* app not ready */
  }
  if (process.resourcesPath) {
    candidates.push(path.join(process.resourcesPath, 'app.asar.unpacked', 'node_modules', ...parts));
  }
  return candidates;
}

function resolveNodeModuleFile(...parts: string[]): string | null {
  for (const c of nodeModuleCandidates(...parts)) {
    if (c && fs.existsSync(c)) return c;
  }
  return null;
}

/** Last onnxruntime-node that ships darwin/x64 (Intel Mac); 1.24+ is arm64-only on macOS. */
function onnxNativeBindingPath(): string {
  return (
    resolveNodeModuleFile(
      'onnxruntime-node',
      'bin',
      'napi-v6',
      process.platform,
      process.arch,
      'onnxruntime_binding.node'
    ) ||
    path.join(
      process.cwd(),
      'node_modules',
      'onnxruntime-node',
      'bin',
      'napi-v6',
      process.platform,
      process.arch,
      'onnxruntime_binding.node'
    )
  );
}

function assertOnnxNativeBinding(): void {
  const binding = onnxNativeBindingPath();
  if (!fs.existsSync(binding)) {
    throw new Error(
      `onnxruntime-node has no native binary for ${process.platform}/${process.arch} (${binding}). ` +
        'Intel Mac needs onnxruntime-node 1.23.x; 1.24+ dropped darwin/x64.'
    );
  }
}

const importEsm = new Function('u', 'return import(u)') as (u: string) => Promise<any>;

async function loadOpenCvAndClipper(): Promise<{ cv: any; clipper: any }> {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const cv = require('@techstark/opencv-js');
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const clipper = require('js-clipper');
  await ensureOpenCvReady(cv);
  return { cv, clipper };
}

/**
 * Linux: assemble the GutenYe backend ourselves so sharp never loads. Its
 * bundled GLib collides with the system GLib inside Electron; images go
 * through nativeImage instead (ocr-image-electron.ts).
 */
async function loadGutenOcrLinux(): Promise<{ create: (opts: unknown) => Promise<any> }> {
  const file = (...parts: string[]) => {
    const abs = resolveNodeModuleFile(...parts);
    if (!abs) throw new Error(`Cannot find ${parts.join('/')} under node_modules`);
    return pathToFileURL(abs).href;
  };
  const common = await importEsm(file('@gutenye', 'ocr-common', 'build', 'index.js'));
  const models = await importEsm(file('@gutenye', 'ocr-models', 'node.js'));
  const { cv, clipper } = await loadOpenCvAndClipper();
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { InferenceSession } = require('onnxruntime-node');
  class FileUtils extends common.FileUtilsBase {
    static async read(p: string): Promise<string> {
      return fs.promises.readFile(p, 'utf8');
    }
  }
  const ImageRaw = createElectronImageRaw(common.ImageRawBase);
  common.registerBackend({
    FileUtils,
    ImageRaw,
    InferenceSession,
    splitIntoLineImages: createSplitIntoLineImages(cv, clipper, ImageRaw as any),
    defaultModels: models.default,
  });
  return common.default;
}

type ProcessHandlers = { uncaught: Function[]; rejection: Function[] };

function snapshotProcessHandlers(): ProcessHandlers {
  return {
    uncaught: process.listeners('uncaughtException'),
    rejection: process.listeners('unhandledRejection'),
  };
}

function dropHandlersAddedSince(before: ProcessHandlers): void {
  for (const fn of process.listeners('uncaughtException')) {
    if (!before.uncaught.includes(fn)) (process as NodeJS.EventEmitter).removeListener('uncaughtException', fn as (...a: unknown[]) => void);
  }
  for (const fn of process.listeners('unhandledRejection')) {
    if (!before.rejection.includes(fn)) (process as NodeJS.EventEmitter).removeListener('unhandledRejection', fn as (...a: unknown[]) => void);
  }
}

const OPENCV_SOURCE = /[\\/]@techstark[\\/]opencv-js[\\/]/;

/**
 * opencv.js (Emscripten, pulled in by GutenYe) adds process handlers that rethrow
 * any uncaught exception and abort() on any unhandled rejection, exiting with code 7
 * over our keep-alive handler. A dismissed Wayland screencast picker was enough to
 * quit the app. Refuse them while the GutenYe graph loads, so a failure in that
 * window (sharp-wasm32 on Windows ARM64) stays an OCR error, then drop anything
 * else added meanwhile.
 */
async function withoutOpencvProcessHandlers<T>(load: () => Promise<T>): Promise<T> {
  const before = snapshotProcessHandlers();
  const proc = process as NodeJS.EventEmitter;
  const own = {
    on: Object.getOwnPropertyDescriptor(proc, 'on'),
    addListener: Object.getOwnPropertyDescriptor(proc, 'addListener'),
  };
  const guard = (add: NodeJS.EventEmitter['on']): NodeJS.EventEmitter['on'] =>
    function (this: NodeJS.EventEmitter, event, listener) {
      if (
        (event === 'uncaughtException' || event === 'unhandledRejection') &&
        OPENCV_SOURCE.test(new Error().stack || '')
      ) {
        console.log(`Ignored the ${String(event)} handler opencv.js installs`);
        return this;
      }
      return add.call(this, event, listener);
    };
  proc.on = guard(proc.on);
  proc.addListener = guard(proc.addListener);
  try {
    return await load();
  } finally {
    for (const key of ['on', 'addListener'] as const) {
      if (own[key]) Object.defineProperty(proc, key, own[key]);
      else delete (proc as Partial<NodeJS.EventEmitter>)[key];
    }
    dropHandlersAddedSince(before);
  }
}

async function loadGutenOcr(): Promise<{ create: (opts: unknown) => Promise<any> }> {
  assertOnnxNativeBinding();
  if (process.platform === 'linux') return loadGutenOcrLinux();
  const entry = resolveNodeModuleFile('@gutenye', 'ocr-node', 'build', 'index.js');
  if (!entry) {
    throw new Error('Cannot find @gutenye/ocr-node/build/index.js under node_modules');
  }
  const href = pathToFileURL(entry).href;
  const mod = await importEsm(href);
  // Replace GutenYe's OpenCV line-splitter with our leak-free, non-blocking implementation.
  const commonAbs = resolveNodeModuleFile('@gutenye', 'ocr-common', 'build', 'index.js');
  const backendAbs = resolveNodeModuleFile('@gutenye', 'ocr-common', 'build', 'backend', 'index.js');
  if (commonAbs && backendAbs) {
    const common = await importEsm(pathToFileURL(commonAbs).href);
    const backend = await importEsm(pathToFileURL(backendAbs).href);
    const { cv, clipper } = await loadOpenCvAndClipper();
    common.registerBackend({
      FileUtils: backend.FileUtils,
      ImageRaw: backend.ImageRaw,
      InferenceSession: backend.InferenceSession,
      splitIntoLineImages: createSplitIntoLineImages(cv, clipper, backend.ImageRaw),
      defaultModels: backend.defaultModels,
    });
  }
  return mod.default || mod;
}

let gutenOcrLoad: Promise<{ create: (opts: unknown) => Promise<any> }> | null = null;

/** One load at a time: overlapping handler guards would restore each other's state. */
function loadGutenOcrOnce(): Promise<{ create: (opts: unknown) => Promise<any> }> {
  if (!gutenOcrLoad) {
    gutenOcrLoad = withoutOpencvProcessHandlers(loadGutenOcr).catch((error) => {
      gutenOcrLoad = null;
      throw error;
    });
  }
  return gutenOcrLoad;
}

/** GutenYe's Detection and Recognition classes, once its backend is registered. */
async function loadGutenModels(): Promise<any> {
  await loadGutenOcrOnce();
  const abs = resolveNodeModuleFile('@gutenye', 'ocr-common', 'build', 'models', 'index.js');
  if (!abs) throw new Error('Cannot find @gutenye/ocr-common/build/models/index.js under node_modules');
  return importEsm(pathToFileURL(abs).href);
}

function resolveModelRoot(): string {
  try {
    return path.join(app.getPath('userData'), 'ocr-models');
  } catch {
    return path.join(os.tmpdir(), 'phevere-ocr-models');
  }
}

/** Pixel budget for reading a whole image, about 2048 by 2048. */
const PAGE_PIXELS = 4_200_000;

/** A page read from a scaled-down copy, with its boxes put back in the original's pixels. */
function scaleRawPage(raw: OcrRawPage, width: number, height: number, f: number): OcrRawPage {
  const q = (quad: OcrQuad): OcrQuad => quad.map(([x, y]) => [x * f, y * f]) as OcrQuad;
  return {
    ...raw,
    width,
    height,
    lines: raw.lines.map((l) => ({ ...l, quad: q(l.quad), words: l.words?.map((w) => ({ ...w, quad: q(w.quad) })) })),
  };
}

function pngSize(buf: Buffer): { width: number; height: number } | null {
  if (buf.length < 24 || buf[0] !== 0x89 || buf.toString('ascii', 1, 4) !== 'PNG') return null;
  return { width: buf.readUInt32BE(16), height: buf.readUInt32BE(20) };
}

/** Gutenye detection resizes to a multiple of 32; boxes are in that space. */
function scaleDetBoxToPng(pts: number[][] | undefined, pngW: number, pngH: number): number[][] | undefined {
  if (!pts || pts.length < 2 || pngW < 1 || pngH < 1) return pts;
  const detW = Math.max(32, Math.ceil(pngW / 32) * 32);
  const detH = Math.max(32, Math.ceil(pngH / 32) * 32);
  const sx = pngW / detW;
  const sy = pngH / detH;
  if (Math.abs(sx - 1) < 1e-6 && Math.abs(sy - 1) < 1e-6) return pts;
  return pts.map((p) => [Number(p[0]) * sx, Number(p[1]) * sy]);
}

function lineFromOcrRow(row: any, pngW?: number, pngH?: number): OcrLine {
  const text = String(row?.text || '');
  const pts = scaleDetBoxToPng(row?.box, pngW || 0, pngH || 0) || row?.box;
  let bounds = boxToBounds(pts);
  if (!bounds && row?.frame) {
    const left = Number(row.frame.left) || 0;
    const top = Number(row.frame.top) || 0;
    const width = Number(row.frame.width) || 0;
    const height = Number(row.frame.height) || 0;
    if (width > 0 || height > 0) bounds = { x: left, y: top, width, height };
  }
  return { text, bounds };
}

function boxToBounds(pts: number[][]): OcrLine['bounds'] | undefined {
  if (!pts || pts.length < 2) return undefined;
  const xs = pts.map((p) => p[0]);
  const ys = pts.map((p) => p[1]);
  const x = Math.min(...xs);
  const y = Math.min(...ys);
  return {
    x,
    y,
    width: Math.max(...xs) - x,
    height: Math.max(...ys) - y,
  };
}

function dictLineCount(filePath: string): number {
  try {
    return fs
      .readFileSync(filePath, 'utf8')
      .split(/\r?\n/)
      .map((s) => s.trim())
      .filter(Boolean).length;
  } catch {
    return 0;
  }
}

function listOnnxTriplet(dir: string): { det: string; rec: string; dict: string } | null {
  if (!dir || !fs.existsSync(dir)) return null;
  const files = fs.readdirSync(dir);
  const det =
    files.find((f) => /det/i.test(f) && /\.onnx$/i.test(f)) ||
    files.find((f) => /\.onnx$/i.test(f));
  const rec =
    files.find((f) => /rec/i.test(f) && /\.onnx$/i.test(f) && f !== det) ||
    files.filter((f) => /\.onnx$/i.test(f) && f !== det)[0];
  const dict =
    files.find((f) => /keys|dict/i.test(f) && /\.txt$/i.test(f)) ||
    files.find((f) => /\.txt$/i.test(f));
  if (!det || !rec || !dict) return null;
  return {
    det: path.join(dir, det),
    rec: path.join(dir, rec),
    dict: path.join(dir, dict),
  };
}

async function downloadFile(url: string, dest: string): Promise<void> {
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  const res = await net.fetch(url, {
    headers: { 'User-Agent': 'PhevereOCR/1.0' },
  });
  if (!res.ok) throw new Error(`Download failed ${res.status}: ${url}`);
  const buf = Buffer.from(await res.arrayBuffer());
  fs.writeFileSync(dest, buf);
}

/** In-process PP-OCR via onnxruntime-node (no Python). */
class OnnxNativeOcrEngine implements OcrEngine {
  private ocr: any = null;
  private initPromise: Promise<void> | null = null;
  private available: boolean | null = null;
  private lastError: string | null = null;
  private modelsPath = resolveBundledModelsRoot();
  private modelFiles: { det: string; rec: string; dict: string } | null = null;
  private settings: OcrSettings = loadOcrSettings();
  private pageReader: PpOcrPageReader | null = null;
  /** One detector and one recogniser, used for screen regions and whole images alike. */
  private models: PpOcrModels | null = null;
  /** Serialize ONNX / OpenCV calls so hover, warm-up, and whole-page scans never overlap. */
  private queue: Promise<void> = Promise.resolve();

  private enqueue<T>(fn: () => Promise<T>): Promise<T> {
    const next = this.queue.then(fn, fn);
    this.queue = next.then(
      (): void => undefined,
      (): void => undefined,
    );
    return next;
  }

  getActiveProfileId(): string {
    return this.settings.activeProfileId;
  }

  getStatus(): Pick<OcrStatus, 'modelsPath' | 'available' | 'lastError' | 'activeProfileId'> {
    return {
      modelsPath: this.modelsPath,
      available: this.available,
      lastError: this.lastError,
      activeProfileId: this.settings.activeProfileId,
    };
  }

  listProfiles(): { id: string; label: string; kind: string; installed: boolean }[] {
    return OCR_PROFILES.map((p) => ({
      id: p.id,
      label: ocrProfileLabel(p),
      kind: p.kind,
      installed: this.isProfileInstalled(p),
    }));
  }

  private isProfileInstalled(p: OcrProfileMeta): boolean {
    if (p.kind === 'bundled') return !!findOcrPackRoot();
    if (p.kind === 'custom') {
      return !!(this.settings.customModelsPath && listOnnxTriplet(this.settings.customModelsPath));
    }
    if (p.kind === 'download' && p.packDir && p.files) {
      const root = getOcrPackRoot(p.packDir);
      return (
        fs.existsSync(path.join(root, p.files.det)) &&
        fs.existsSync(path.join(root, p.files.rec)) &&
        fs.existsSync(path.join(root, p.files.dict))
      );
    }
    return false;
  }

  async setProfile(profileId: string, customPath?: string | null): Promise<{ ok: boolean; detail: string }> {
    const profile = findProfile(profileId);
    if (!profile) return { ok: false, detail: t('main.ocr.unknownProfile') };

    if (profile.kind === 'custom') {
      if (!customPath || !listOnnxTriplet(customPath)) {
        return {
          ok: false,
          detail: t('main.ocr.folderHasNoModel'),
        };
      }
      this.settings = { activeProfileId: 'custom', customModelsPath: customPath };
    } else if (profile.kind === 'download') {
      try {
        await this.ensureDownloaded(profile);
      } catch (error) {
        const msg = error instanceof Error ? error.message : String(error);
        return { ok: false, detail: msg };
      }
      this.settings = {
        activeProfileId: profile.id,
        customModelsPath: this.settings.customModelsPath,
      };
    } else {
      this.settings = {
        activeProfileId: profile.id,
        customModelsPath: this.settings.customModelsPath,
      };
    }

    saveOcrSettings(this.settings);
    return this.enqueue(async () => {
      this.dispose();
      this.available = null;
      this.lastError = null;
      try {
        await this.ensureReady();
        this.available = true;
        return { ok: true, detail: t('main.ocr.using', { model: ocrProfileLabel(profile) }) };
      } catch (error) {
        this.available = false;
        this.lastError = error instanceof Error ? error.message : String(error);
        return { ok: false, detail: this.lastError };
      }
    });
  }

  private async ensureDownloaded(profile: OcrProfileMeta): Promise<void> {
    if (!profile.files || !profile.packDir) throw new Error('Invalid download profile');
    const root = getOcrPackRoot(profile.packDir);
    fs.mkdirSync(root, { recursive: true });
    const targets: { url?: string; dest: string }[] = [
      { url: profile.files.detUrl, dest: path.join(root, profile.files.det) },
      { url: profile.files.recUrl, dest: path.join(root, profile.files.rec) },
      { url: profile.files.dictUrl, dest: path.join(root, profile.files.dict) },
    ];
    for (const t of targets) {
      const isV5Dict =
        profile.id === 'pp-ocrv5-mobile' && /ppocrv5_dict\.txt$/i.test(t.dest);
      const exists = fs.existsSync(t.dest) && fs.statSync(t.dest).size > 100;
      const staleV5Dict = isV5Dict && exists && dictLineCount(t.dest) < 8000;
      if (exists && !staleV5Dict) continue;
      if (staleV5Dict) {
        console.warn('PP-OCRv5 dict looks like v4 keys; re-downloading', t.dest);
        try {
          fs.unlinkSync(t.dest);
        } catch {
          /* ignore */
        }
      }
      if (!t.url) throw new Error(`Missing download URL for ${t.dest}`);
      console.log('Downloading OCR model', t.url);
      await downloadFile(t.url, t.dest);
    }
  }

  private resolveModelFiles(): { det: string; rec: string; dict: string; root: string } {
    this.settings = loadOcrSettings();
    const profile = findProfile(this.settings.activeProfileId) || OCR_PROFILES[0];

    if (profile.kind === 'custom' && this.settings.customModelsPath) {
      const trip = listOnnxTriplet(this.settings.customModelsPath);
      if (!trip) throw new Error('Custom OCR folder incomplete');
      return { ...trip, root: this.settings.customModelsPath };
    }

    if (profile.kind === 'download' && profile.packDir && profile.files) {
      const root = getOcrPackRoot(profile.packDir);
      const det = path.join(root, profile.files.det);
      const rec = path.join(root, profile.files.rec);
      const dict = path.join(root, profile.files.dict);
      if (!fs.existsSync(det) || !fs.existsSync(rec) || !fs.existsSync(dict)) {
        throw new Error(`OCR pack not installed: ${ocrProfileLabel(profile)}`);
      }
      return { det, rec, dict, root };
    }

    const root = findOcrPackRoot();
    if (!root) throw new Error('OCR pack not installed');
    const det = path.join(root, 'ch_PP-OCRv4_det_infer.onnx');
    const rec = path.join(root, 'ch_PP-OCRv4_rec_infer.onnx');
    const dict = path.join(root, 'ppocr_keys_v1.txt');
    return { det, rec, dict, root };
  }

  async isAvailable(): Promise<boolean> {
    if (this.available !== null) return this.available;
    try {
      await this.ensureReady();
      this.available = true;
      this.lastError = null;
    } catch (error) {
      this.lastError = error instanceof Error ? error.message : String(error);
      console.warn('Native OCR unavailable', this.lastError);
      this.available = false;
    }
    return this.available;
  }

  async warmUp(): Promise<void> {
    if (!(await this.isAvailable())) return;
    const tiny = Buffer.from(
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
      'base64'
    );
    await this.recognize(tiny).catch((): undefined => undefined);
  }

  async recognize(png: Buffer): Promise<OcrResult> {
    return this.enqueue(async (): Promise<OcrResult> => {
      try {
        await this.ensureReady();
      } catch (error) {
        this.lastError = error instanceof Error ? error.message : String(error);
        return { text: '', lines: [], engine: 'none' };
      }

      try {
        const size = pngSize(png);
        const linesRaw: any[] = await this.ocr.detect(png);
        const lines: OcrLine[] = (Array.isArray(linesRaw) ? linesRaw : [])
          .map((row) => lineFromOcrRow(row, size?.width, size?.height))
          .filter((l) => l.text.trim());
        const finalized = finalizeOcrLines(lines);

        const scores = (Array.isArray(linesRaw) ? linesRaw : [])
          .map((r) => Number(r?.mean ?? r?.score))
          .filter((n) => Number.isFinite(n));
        const text = finalized.text;
        const confidence =
          scores.length > 0 ? scores.reduce((a, b) => a + b, 0) / scores.length : text ? 0.8 : 0;

        return {
          text,
          lines: finalized.lines,
          confidence,
          engine: text ? 'onnx-native' : 'none',
          language: 'multi',
        };
      } catch (error) {
        this.lastError = error instanceof Error ? error.message : String(error);
        console.warn('Native OCR recognize failed', this.lastError);
        return { text: '', lines: [], engine: 'none' };
      }
    });
  }

  /** Whole image: every detected line, kept even when the recogniser is unsure, with word boxes. */
  async readPage(png: Buffer): Promise<OcrRawPage | null> {
    return this.enqueue(async (): Promise<OcrRawPage | null> => {
      try {
        await this.ensureReady();
      } catch (error) {
        this.lastError = error instanceof Error ? error.message : String(error);
        return null;
      }
      const size = pngSize(png);
      if (!size || !this.modelFiles) return null;
      if (!this.pageReader) {
        this.pageReader = new PpOcrPageReader(this.modelFiles.dict, async () => {
          await this.ensureReady();
          if (!this.models) throw new Error('OCR models are not loaded');
          return this.models;
        });
      }
      try {
        // A large photo is read at about four megapixels (RapidOCR caps the long side at 2000 px
        // for the same reason); a pixel budget rather than a side cap keeps long screenshots legible.
        const k = Math.min(1, Math.sqrt(PAGE_PIXELS / Math.max(1, size.width * size.height)));
        const w = Math.max(1, Math.round(size.width * k)), h = Math.max(1, Math.round(size.height * k));
        const inputPng = k < 1 ? nativeImage.createFromBuffer(png).resize({ width: w, height: h, quality: 'good' }).toPNG() : png;
        const raw = await this.pageReader.read(inputPng, w, h);
        return k < 1 ? scaleRawPage(raw, size.width, size.height, 1 / k) : raw;
      } catch (error) {
        this.lastError = error instanceof Error ? error.message : String(error);
        console.warn('Native OCR page read failed', this.lastError);
        return null;
      }
    });
  }

  private async ensureReady(): Promise<void> {
    if (this.ocr) return;
    if (this.initPromise) return this.initPromise;

    this.initPromise = (async () => {
      this.settings = loadOcrSettings();
      const profile = findProfile(this.settings.activeProfileId) || OCR_PROFILES[0];
      if (profile.kind === 'download') {
        await this.ensureDownloaded(profile);
      }
      const files = this.resolveModelFiles();
      this.modelsPath = files.root;
      this.modelFiles = { det: files.det, rec: files.rec, dict: files.dict };
      for (const p of [files.det, files.rec, files.dict]) {
        if (!fs.existsSync(p)) {
          throw new Error(`Missing OCR model: ${p}`);
        }
      }

      // ESM package; do not require() it (ERR_REQUIRE_ESM under webpack/Electron).
      const Ocr = await loadGutenOcrOnce();
      const dictChars = dictLineCount(files.dict);
      console.log('Loading native OCR models', {
        modelsPath: this.modelsPath,
        files: this.modelFiles,
        dictChars,
      });
      const opts = {
        models: {
          detectionPath: files.det,
          recognitionPath: files.rec,
          dictionaryPath: files.dict,
        },
        onnxOptions: {
          // Avoid pinning ~1.4 GB of ONNX CPU arena memory after scanning a single large page.
          enableCpuMemArena: false,
        },
      };
      const { Detection, Recognition } = await loadGutenModels();
      const detection = await Detection.create(opts);
      const recognition = await Recognition.create(opts);
      detection.imageToInput = fastImageToInput;
      recognition.imageToInput = fastImageToInput;
      this.models = { detection, recognition };
      this.ocr = new (Ocr as unknown as new (m: PpOcrModels) => any)({ detection, recognition });
    })();

    try {
      await this.initPromise;
    } catch (error) {
      this.initPromise = null;
      this.ocr = null;
      this.models = null;
      throw error;
    }
  }

  dispose(): void {
    this.ocr = null;
    this.models = null;
    this.initPromise = null;
    this.pageReader = null;
  }

  /** Forget a cached failure, e.g. after the OCR pack was installed. */
  reset(): void {
    this.dispose();
    this.available = null;
    this.lastError = null;
    this.modelsPath = resolveBundledModelsRoot();
  }
}

class RapidOcrWorkerEngine implements OcrEngine {
  private child: ChildProcessWithoutNullStreams | null = null;
  private buffer = '';
  private nextId = 1;
  private pending = new Map<number, Pending>();
  private starting: Promise<void> | null = null;
  private available: boolean | null = null;
  private ensuredDeps = false;
  private lastError: string | null = null;
  private readonly script = resolveWorkerScript();
  private readonly python = resolvePython();
  private readonly modelRoot = resolveModelRoot();

  getStatus(): {
    python: string;
    script: string;
    modelRoot: string;
    available: boolean | null;
    lastError: string | null;
  } {
    return {
      python: this.python,
      script: this.script,
      modelRoot: this.modelRoot,
      available: this.available,
      lastError: this.lastError,
    };
  }

  async isAvailable(): Promise<boolean> {
    if (this.available !== null) return this.available;
    try {
      await this.ensureChild();
      const pong = await this.request({ cmd: 'ping' }, 8000);
      this.available = !!(pong && pong.ok);
    } catch (error) {
      console.warn('RapidOCR worker unavailable', error);
      this.lastError = error instanceof Error ? error.message : String(error);
      this.available = false;
    }
    return this.available;
  }

  /** pip install rapidocr/onnxruntime — last-resort / dev only. */
  async ensureDeps(): Promise<{ ok: boolean; detail: string }> {
    try {
      await this.ensureChild();
      const resp = await this.request({ cmd: 'ensure_deps' }, 600000);
      this.ensuredDeps = !!(resp && resp.ok);
      if (!resp?.ok) {
        this.lastError = String(resp?.error || 'ensure_deps failed');
        return { ok: false, detail: this.lastError };
      }
      this.available = true;
      this.lastError = null;
      return { ok: true, detail: t('main.ocr.rapidReady') };
    } catch (error) {
      this.lastError = error instanceof Error ? error.message : String(error);
      return { ok: false, detail: this.lastError };
    }
  }

  async warmUp(): Promise<void> {
    if (!(await this.isAvailable())) return;
    const tiny = Buffer.from(
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
      'base64'
    );
    await this.recognize(tiny).catch((): undefined => undefined);
  }

  async recognize(png: Buffer): Promise<OcrResult> {
    if (!(await this.isAvailable())) {
      return { text: '', lines: [], engine: 'none' };
    }

    const tmp = path.join(
      os.tmpdir(),
      `phevere-ocr-${Date.now()}-${Math.random().toString(36).slice(2)}.png`
    );
    try {
      fs.writeFileSync(tmp, png);
      const resp = await this.request({ path: tmp }, 120000);
      if (!resp || !resp.ok) {
        const err = String(resp?.error || 'RapidOCR failed');
        console.warn('RapidOCR failed', err);
        this.lastError = err;
        if (!this.ensuredDeps && /No module named|rapidocr|onnxruntime|Download|model/i.test(err)) {
          this.ensuredDeps = true;
          const ensured = await this.ensureDeps();
          if (ensured.ok) {
            const retry = await this.request({ path: tmp }, 120000);
            if (retry?.ok) {
              return this.mapResponse(retry);
            }
            this.lastError = String(retry?.error || err);
          }
        }
        return { text: '', lines: [], engine: 'none' };
      }

      return this.mapResponse(resp);
    } finally {
      try {
        fs.unlinkSync(tmp);
      } catch {
        /* ignore */
      }
    }
  }

  /** Dev fallback: RapidOCR lines, with its word boxes when it gives them. */
  async readPage(png: Buffer): Promise<OcrRawPage | null> {
    if (!(await this.isAvailable())) return null;
    const size = pngSize(png);
    if (!size) return null;
    const tmp = path.join(os.tmpdir(), `phevere-ocr-page-${Date.now()}-${Math.random().toString(36).slice(2)}.png`);
    try {
      fs.writeFileSync(tmp, png);
      const resp = await this.request({ path: tmp, words: true }, 120000);
      if (!resp?.ok) return null;
      const txts: string[] = Array.isArray(resp.txts) ? resp.txts.map(String) : [];
      const scores: number[] = Array.isArray(resp.scores) ? resp.scores.map(Number) : [];
      const boxes: number[][][] = Array.isArray(resp.boxes) ? resp.boxes : [];
      const words: any[][] = Array.isArray(resp.words) ? resp.words : [];
      const lines: OcrRawLine[] = [];
      txts.forEach((text, i) => {
        const quad = boxes[i] as unknown as OcrQuad;
        if (!quad || quad.length !== 4) return;
        const ws = (words[i] || [])
          .filter((w) => Array.isArray(w) && w[2]?.length === 4)
          .map((w) => ({ text: String(w[0]), confidence: Number(w[1]), quad: w[2] as OcrQuad }));
        lines.push({ text, quad, confidence: scores[i], words: ws.length ? ws : undefined });
      });
      return { width: size.width, height: size.height, engine: 'rapidocr', lines };
    } catch (error) {
      this.lastError = error instanceof Error ? error.message : String(error);
      return null;
    } finally {
      try {
        fs.unlinkSync(tmp);
      } catch {
        /* ignore */
      }
    }
  }

  private mapResponse(resp: any): OcrResult {
    const txts: string[] = Array.isArray(resp.txts) ? resp.txts.map(String) : [];
    const scores: number[] = Array.isArray(resp.scores) ? resp.scores.map(Number) : [];
    const boxes: number[][][] = Array.isArray(resp.boxes) ? resp.boxes : [];

    const lines: OcrLine[] = txts.map((text, i) => ({
      text,
      bounds: boxToBounds(boxes[i]),
    }));
    const finalized = finalizeOcrLines(lines);
    const text = finalized.text;
    const confidence =
      scores.length > 0 ? scores.reduce((a, b) => a + b, 0) / scores.length : text ? 0.8 : 0;

    return {
      text,
      lines: finalized.lines,
      confidence,
      engine: text ? 'onnx-rapidocr' : 'none',
      language: 'multi',
    };
  }

  dispose(): void {
    for (const [, p] of this.pending) {
      clearTimeout(p.timer);
      p.reject(new Error('OCR worker disposed'));
    }
    this.pending.clear();
    if (this.child) {
      const pid = this.child.pid;
      try {
        this.child.stdin.write(JSON.stringify({ cmd: 'quit' }) + '\n');
      } catch {
        /* ignore */
      }
      try {
        this.child.kill();
      } catch {
        /* ignore */
      }
      // Windows: kill the whole process tree (onnxruntime children).
      if (process.platform === 'win32' && pid) {
        try {
          spawn('taskkill', ['/PID', String(pid), '/T', '/F'], {
            stdio: 'ignore',
            windowsHide: true,
            detached: true,
          }).unref();
        } catch {
          /* ignore */
        }
      }
      this.child = null;
    }
  }

  private async ensureChild(): Promise<void> {
    if (this.child && !this.child.killed) return;
    if (this.starting) return this.starting;

    this.starting = new Promise<void>((resolve, reject) => {
      try {
        try {
          fs.mkdirSync(this.modelRoot, { recursive: true });
        } catch {
          /* ignore */
        }
        console.log('Starting RapidOCR worker', {
          python: this.python,
          script: this.script,
          modelRoot: this.modelRoot,
        });
        const child = spawn(this.python, ['-u', this.script], {
          stdio: ['pipe', 'pipe', 'pipe'],
          windowsHide: true,
          env: {
            ...process.env,
            PYTHONIOENCODING: 'utf-8',
            PYTHONUTF8: '1',
            PHEVERE_OCR_MODEL_ROOT: this.modelRoot,
          },
        });
        this.child = child;
        this.buffer = '';

        const onReady = (line: string) => {
          try {
            const msg = JSON.parse(line);
            if (msg.ready) {
              child.stdout.off('data', bootHandler);
              child.stdout.on('data', (chunk: Buffer) => this.onStdout(chunk));
              resolve();
            }
          } catch {
            /* keep waiting */
          }
        };

        const bootHandler = (chunk: Buffer) => {
          this.buffer += chunk.toString('utf8');
          let idx: number;
          while ((idx = this.buffer.indexOf('\n')) >= 0) {
            const line = this.buffer.slice(0, idx).trim();
            this.buffer = this.buffer.slice(idx + 1);
            if (line) onReady(line);
          }
        };

        child.stdout.on('data', bootHandler);
        child.stderr.on('data', (chunk: Buffer) => {
          const msg = chunk.toString('utf8').trim();
          if (msg) console.warn('ocr_worker stderr:', msg.slice(0, 400));
        });
        child.on('error', (err) => {
          this.child = null;
          this.available = false;
          this.lastError = err.message;
          reject(err);
        });
        child.on('exit', (code) => {
          console.warn('ocr_worker exited', { code });
          this.child = null;
          for (const [, p] of this.pending) {
            clearTimeout(p.timer);
            p.reject(new Error(`OCR worker exited (${code})`));
          }
          this.pending.clear();
        });

        setTimeout(() => {
          if (this.starting) {
            // Ready line may have been missed if models printed first; still allow use.
            child.stdout.off('data', bootHandler);
            child.stdout.on('data', (chunk: Buffer) => this.onStdout(chunk));
            resolve();
          }
        }, 15000);
      } catch (error) {
        reject(error instanceof Error ? error : new Error(String(error)));
      }
    }).finally(() => {
      this.starting = null;
    });

    return this.starting;
  }

  private onStdout(chunk: Buffer): void {
    this.buffer += chunk.toString('utf8');
    let idx: number;
    while ((idx = this.buffer.indexOf('\n')) >= 0) {
      const line = this.buffer.slice(0, idx).trim();
      this.buffer = this.buffer.slice(idx + 1);
      if (!line || line[0] !== '{') continue;
      try {
        const msg = JSON.parse(line);
        const id = msg.id;
        if (typeof id === 'number' && this.pending.has(id)) {
          const p = this.pending.get(id)!;
          this.pending.delete(id);
          clearTimeout(p.timer);
          p.resolve(msg);
        }
      } catch {
        /* ignore non-JSON chatter */
      }
    }
  }

  private async request(payload: Record<string, unknown>, timeoutMs: number): Promise<any> {
    await this.ensureChild();
    if (!this.child || !this.child.stdin.writable) {
      throw new Error('OCR worker not running');
    }
    const id = this.nextId++;
    const body = { ...payload, id };
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`OCR worker timeout after ${timeoutMs}ms`));
      }, timeoutMs);
      this.pending.set(id, { resolve, reject, timer });
      this.child!.stdin.write(JSON.stringify(body) + '\n', (err) => {
        if (err) {
          clearTimeout(timer);
          this.pending.delete(id);
          reject(err);
        }
      });
    });
  }
}

class CompositeOcrEngine implements OcrEngine {
  private readonly native = new OnnxNativeOcrEngine();
  private readonly rapid = new RapidOcrWorkerEngine();
  private preferred: 'onnx-native' | 'python-fallback' | 'none' = 'none';

  async isAvailable(): Promise<boolean> {
    if (await this.native.isAvailable()) {
      this.preferred = 'onnx-native';
      return true;
    }
    // Packaged builds ship onnxruntime-node + models. Never require the user's Python.
    if (!app.isPackaged && (await this.rapid.isAvailable())) {
      this.preferred = 'python-fallback';
      return true;
    }
    this.preferred = 'none';
    return false;
  }

  async warmUp(): Promise<void> {
    if (await this.native.isAvailable()) {
      this.preferred = 'onnx-native';
      return this.native.warmUp();
    }
    if (!app.isPackaged && (await this.rapid.isAvailable())) {
      this.preferred = 'python-fallback';
      return this.rapid.warmUp();
    }
  }

  async ensureDeps(): Promise<{ ok: boolean; detail: string }> {
    if (await this.native.isAvailable()) {
      this.preferred = 'onnx-native';
      await this.native.warmUp();
      return { ok: true, detail: t('main.ocr.embeddedReady') };
    }
    const n = this.native.getStatus();
    return {
      ok: false,
      detail: n.lastError || t('main.ocr.couldNotStart', { path: String(n.modelsPath) }),
    };
  }

  getStatus(): OcrStatus {
    const n = this.native.getStatus();
    const r = this.rapid.getStatus();
    const engine =
      this.preferred !== 'none'
        ? this.preferred
        : n.available
          ? 'onnx-native'
          : r.available
            ? 'python-fallback'
            : 'none';
    const packInstalled = !!findOcrPackRoot();
    const active = findProfile(n.activeProfileId || this.native.getActiveProfileId());
    return {
      engine,
      packInstalled,
      needsPack: !packInstalled && (!active || active.kind === 'bundled'),
      modelsPath: n.modelsPath,
      available: engine === 'none' ? (n.available === null && r.available === null ? null : false) : true,
      lastError: n.lastError || r.lastError,
      activeProfileId: n.activeProfileId || this.native.getActiveProfileId(),
      profiles: this.native.listProfiles(),
      python: r.python,
      script: r.script,
      modelRoot: r.modelRoot,
    };
  }

  async setProfile(profileId: string, customPath?: string | null): Promise<{ ok: boolean; detail: string }> {
    const r = await this.native.setProfile(profileId, customPath);
    if (r.ok) this.preferred = 'onnx-native';
    return r;
  }

  listProfiles() {
    return this.native.listProfiles();
  }

  reset(): void {
    this.native.reset();
    this.preferred = 'none';
  }

  async recognizePage(png: Buffer): Promise<OcrPageResult> {
    let raw: OcrRawPage | null = null;
    let engine: OcrResult['engine'] = 'none';
    if (await this.native.isAvailable()) {
      this.preferred = 'onnx-native';
      raw = await this.native.readPage(png);
      engine = 'onnx-native';
    }
    if (!raw && !app.isPackaged && (await this.rapid.isAvailable())) {
      this.preferred = 'python-fallback';
      raw = await this.rapid.readPage(png);
      engine = 'onnx-rapidocr';
    }
    const size = pngSize(png) || { width: 1, height: 1 };
    const page = buildOcrPage(raw || { width: size.width, height: size.height, engine: 'none', lines: [] });
    // One line goes to a lookup, which reads big letters boxed one by one ("S P A C E") as the
    // region scan always has.
    const text = pageLines(page).length === 1 ? glueSpacedLetters(ocrPageText(page)) : ocrPageText(page);
    return { page, text, engine: text ? engine : 'none' };
  }

  async recognize(png: Buffer): Promise<OcrResult> {
    if (await this.native.isAvailable()) {
      this.preferred = 'onnx-native';
      const result = await this.native.recognize(png);
      if (result.engine !== 'none' || result.text.trim()) return result;
      if (!this.native.getStatus().lastError) return result;
    }

    if (!app.isPackaged && (await this.rapid.isAvailable())) {
      this.preferred = 'python-fallback';
      console.warn('Falling back to Python RapidOCR worker');
      return this.rapid.recognize(png);
    }

    return { text: '', lines: [], engine: 'none' };
  }

  dispose(): void {
    this.native.dispose();
    this.rapid.dispose();
  }
}

export const ocrEngine: OcrEngine = new CompositeOcrEngine();

export async function ensureOcrDeps(): Promise<{ ok: boolean; detail: string }> {
  return (ocrEngine as CompositeOcrEngine).ensureDeps();
}

/** Read a whole image for the in-place text view. */
export async function recognizeOcrPage(png: Buffer): Promise<OcrPageResult> {
  return (ocrEngine as CompositeOcrEngine).recognizePage(png);
}

/** Lines of a page result, for callers that only need to know how much text there is. */
export function ocrPageLineCount(result: OcrPageResult): number {
  return pageLines(result.page).length;
}

export function getOcrStatus(): OcrStatus {
  return (ocrEngine as CompositeOcrEngine).getStatus();
}

export async function setOcrProfile(
  profileId: string,
  customPath?: string | null,
): Promise<{ ok: boolean; detail: string }> {
  return (ocrEngine as CompositeOcrEngine).setProfile(profileId, customPath);
}

/** Re-check models after the OCR pack was installed or removed. */
export function resetOcrEngine(): void {
  (ocrEngine as CompositeOcrEngine).reset();
}

export function listOcrProfiles() {
  return (ocrEngine as CompositeOcrEngine).listProfiles();
}

/**
 * Prefer the line / token whose box contains (relX, relY); else nearest box;
 * else full joined text. Coordinates are in image-pixel space.
 */
export function lineNearPoint(
  result: OcrResult,
  relX: number,
  relY: number,
  opts?: { strict?: boolean },
): OcrLine | undefined {
  const lined = result.lines.filter((l) => l.text && l.bounds && l.bounds.width > 0);
  if (lined.length === 0) return undefined;

  const containing = lined.filter((l) => {
    const b = l.bounds!;
    const padX = Math.max(4, Math.min(12, b.height * 0.4));
    const padY = Math.max(2, Math.min(6, b.height * 0.25));
    return (
      relX >= b.x - padX &&
      relX <= b.x + b.width + padX &&
      relY >= b.y - padY &&
      relY <= b.y + b.height + padY
    );
  });
  if (containing.length > 0) {
    return containing.reduce((best, line) => {
      const b = line.bounds!;
      const bb = best.bounds!;
      const dy = Math.abs(relY - (b.y + b.height / 2));
      const bdy = Math.abs(relY - (bb.y + bb.height / 2));
      if (dy !== bdy) return dy < bdy ? line : best;
      const d = (relX - (b.x + b.width / 2)) ** 2 + (relY - (b.y + b.height / 2)) ** 2;
      const bd = (relX - (bb.x + bb.width / 2)) ** 2 + (relY - (bb.y + bb.height / 2)) ** 2;
      return d < bd ? line : best;
    });
  }
  if (opts?.strict) return undefined;

  let best = lined[0];
  let bestDist = Infinity;
  for (const line of lined) {
    const b = line.bounds!;
    const dx = relX < b.x ? b.x - relX : relX > b.x + b.width ? relX - (b.x + b.width) : 0;
    const dy = relY < b.y ? b.y - relY : relY > b.y + b.height ? relY - (b.y + b.height) : 0;
    const d = dx * dx + dy * dy;
    if (d < bestDist) {
      bestDist = d;
      best = line;
    }
  }
  return best;
}

export function textNearPoint(
  result: OcrResult,
  relX: number,
  relY: number,
  opts?: { strict?: boolean },
): string {
  const hit = lineNearPoint(result, relX, relY, opts);
  if (!hit?.bounds) {
    if (opts?.strict) return '';
    return pickTokenAt(glueSpacedLetters(result.text || ''), { x: 0, y: 0, width: 1, height: 1 }, 0.5);
  }
  return pickTokenAt(hit.text, hit.bounds, relX, opts);
}

const CJK_TOKEN = /[\u3400-\u9FFF\uF900-\uFAFF\u3040-\u309F\u30A0-\u30FF\uAC00-\uD7AF]/;
const LATIN_WORD_CHAR = /[A-Za-z0-9\u00C0-\u024F'’]/;

/**
 * Rough advance width in em for a proportional sans (Segoe UI, Arial, Helvetica).
 * OCR gives one box per line, not per glyph, so this stands in for glyph positions.
 */
function advanceEm(c: string): number {
  if (CJK_TOKEN.test(c) || /[＀-￯　-〿]/.test(c)) return 1;
  if (/\s/.test(c)) return 0.28;
  if (/[ijl.,:;'’!|]/.test(c)) return 0.26;
  if (/[frtI()[\]\-"]/.test(c)) return 0.36;
  if (/[mw]/.test(c)) return 0.82;
  if (/[MW@%]/.test(c)) return 0.9;
  if (/[0-9]/.test(c)) return 0.55;
  if (/[a-z]/.test(c)) return 0.52;
  if (/[A-Z]/.test(c)) return 0.64;
  return 0.56;
}

/** Character under `ratio` (0..1 across the line box), weighting each glyph by its advance. */
function charIndexAtRatio(chars: string[], ratio: number): number {
  if (!chars.length) return 0;
  const widths = chars.map(advanceEm);
  const total = widths.reduce((a, b) => a + b, 0);
  const target = ratio * total;
  let acc = 0;
  for (let i = 0; i < chars.length; i++) {
    acc += widths[i];
    if (target < acc) return i;
  }
  return chars.length - 1;
}

/** Split a line into words / CJK chars and pick the token under the x offset. */
function pickTokenAt(
  line: string,
  bounds: NonNullable<OcrLine['bounds']>,
  relX: number,
  opts?: { strict?: boolean },
): string {
  const text = glueSpacedLetters(line.replace(/\s+/g, ' ').trim());
  if (!text) return '';
  if (opts?.strict && bounds.width > 0) {
    const padX = Math.max(4, Math.min(12, bounds.height * 0.4));
    if (relX < bounds.x - padX || relX > bounds.x + bounds.width + padX) return '';
  }
  const chars = [...text];
  const ratio = bounds.width > 0 ? Math.min(1, Math.max(0, (relX - bounds.x) / bounds.width)) : 0.5;
  let idx = charIndexAtRatio(chars, ratio);

  const isGap = (c: string) => /\s/.test(c);
  if (isGap(chars[idx])) {
    let left = idx - 1;
    let right = idx + 1;
    while (left >= 0 || right < chars.length) {
      if (left >= 0 && !isGap(chars[left])) {
        idx = left;
        break;
      }
      if (right < chars.length && !isGap(chars[right])) {
        idx = right;
        break;
      }
      left--;
      right++;
    }
  }

  const ch = chars[idx];
  if (CJK_TOKEN.test(ch)) return ch;

  if (!LATIN_WORD_CHAR.test(ch)) {
    let left = idx - 1;
    let right = idx + 1;
    let found = -1;
    while (left >= 0 || right < chars.length) {
      if (left >= 0 && LATIN_WORD_CHAR.test(chars[left])) {
        found = left;
        break;
      }
      if (left >= 0 && CJK_TOKEN.test(chars[left])) return chars[left];
      if (right < chars.length && LATIN_WORD_CHAR.test(chars[right])) {
        found = right;
        break;
      }
      if (right < chars.length && CJK_TOKEN.test(chars[right])) return chars[right];
      left--;
      right++;
    }
    if (found < 0) return '';
    idx = found;
  }

  let start = idx;
  let end = idx;
  while (start > 0 && LATIN_WORD_CHAR.test(chars[start - 1])) start--;
  while (end < chars.length - 1 && LATIN_WORD_CHAR.test(chars[end + 1])) end++;
  const token = chars.slice(start, end + 1).join('');
  return token.replace(/^['’-]+|['’-]+$/g, '') || token;
}
