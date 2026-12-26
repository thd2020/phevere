/**
 * Synthetic speech with the Android app's engines and rules.
 *
 *   IPA chip           → eSpeak NG, IPA passed as phonemes, US or UK voice.
 *   Headword, notebook → recorded clip first (renderer); this service is the fallback.
 *   Text (translation) → the voice picked in Settings → Audio:
 *                        Mechanical = eSpeak NG (built in), Neural = Kokoro v1.0 (download).
 *
 * Long text (the Translation tab) is spoken as a stream of sentence chunks, so the
 * first sentence plays while the next one synthesizes; see startSpeechStream.
 *
 * Engines run in scripts/speech-worker.js (utility process). Kokoro models are the same
 * archives, hashes and folders as apps/mobile/.../SpeechModels.java.
 */

import { app, net, utilityProcess, type UtilityProcess } from 'electron';
import { createHash } from 'crypto';
import fs from 'fs';
import path from 'path';
import { Readable } from 'stream';
import { pipeline } from 'stream/promises';
import { createGunzip } from 'zlib';
import { ipaToEspeakPhonemes, ipaToKokoroPhonemes, splitSpeechText } from '@phevere/core';
import { formatMegabytes, t, type MessageKey } from '@phevere/core/i18n/runtime';
import { log } from '../logger';

export type VoiceId = 'mechanical' | 'compact' | 'full';

export interface AudioPrefs {
  enabled: boolean;
  /** 0.5–2; applies to recorded clips and synthetic speech. */
  speed: number;
  /** 0–1, the audio element's volume (1 = full level; the phone's boost above full needs Android). */
  volume: number;
  voice: VoiceId;
}

const DEFAULT_PREFS: AudioPrefs = { enabled: true, speed: 1, volume: 1, voice: 'mechanical' };

interface Variant {
  id: Exclude<VoiceId, 'mechanical'>;
  nameKey: MessageKey;
  dir: string;
  archiveDir: string;
  model: string;
  sha: string;
  downloadMb: number;
}

const VARIANTS: Variant[] = [
  {
    id: 'compact',
    nameKey: 'main.speech.voice.neuralStandard',
    dir: 'kokoro-int8-v1',
    archiveDir: 'kokoro-int8-multi-lang-v1_0',
    model: 'model.int8.onnx',
    sha: '72c347230107ef8a31098ec4d468a605244beef5f1ed00db97efa13518800653',
    downloadMb: 132,
  },
  {
    id: 'full',
    nameKey: 'main.speech.voice.neuralHigh',
    dir: 'kokoro-v1',
    archiveDir: 'kokoro-multi-lang-v1_0',
    model: 'model.onnx',
    sha: '60703707bc05ccd48d60e1eb723f38b07d6e474795a0b6a588d7220400e0f7a4',
    downloadMb: 350,
  },
];

const modelUrl = (v: Variant) => `https://github.com/k2-fsa/sherpa-onnx/releases/download/tts-models/${v.archiveDir}.tar.bz2`;

/**
 * Native sherpa-onnx runtimes downloaded on demand when a Kokoro voice is installed.
 * Versions and base64 SHA-512 integrity digests match the pinned sherpa-onnx-node
 * dependency in package.json / package-lock.json. Windows ARM64 has no upstream build.
 */
interface SherpaRuntimeSpec {
  pkg: string;
  version: string;
  sha512?: string;
}

const SHERPA_PINNED_VERSION = '1.13.8';
const SHERPA_RUNTIMES: Record<string, { pkg: string; sha512: string }> = {
  'win32/x64': {
    pkg: 'sherpa-onnx-win-x64',
    sha512: 'oZF1c9VPOKtMwn83Bboc5XSWL+76BRoyB3eUuVnCknBKxwSULZU2Foia9VHWzU+n4I12rPsP6z6H9Rp1hD9o8g==',
  },
  'win32/ia32': {
    pkg: 'sherpa-onnx-win-ia32',
    sha512: 'H0Ojln9hfvM+pxWqW0cnjB/XK8/JPq4/k0IWu2JpY5Z458M3zv+XC3Hu+wmot3AoH/K1Bgt23n/tTKtPV9x8qg==',
  },
  'darwin/arm64': {
    pkg: 'sherpa-onnx-darwin-arm64',
    sha512: 'FPNgJMgnWVl/KhRTIhG3KL3A4Om63Rn4YKXc9/uHY7SzLcvqLJLc/h7UBWJwduXvv7K18t5NpxHR6XgXn4sjWw==',
  },
  'darwin/x64': {
    pkg: 'sherpa-onnx-darwin-x64',
    sha512: '7BLRpjM6w4f9W46/nmkmq8lEKUayhebvcpslCVQ+6QN2uReYlZEMDZlSpXMjme+hUFrPfRz8P3UNq8ep/4d19g==',
  },
  'linux/x64': {
    pkg: 'sherpa-onnx-linux-x64',
    sha512: '6plnhjagsSeTntCgnlag86hWbs/uZE9Crms1LgOb68/1nKsIQjMd+WG519m+aPwT6TrsBOiEMzrx41t8sL5L5g==',
  },
  'linux/arm64': {
    pkg: 'sherpa-onnx-linux-arm64',
    sha512: 'Tlg7a70b/Wge3OF8IgTHF9jhSVCsLyKQKhwc4BsJ5A+dL/SrFtGBjzuHp4XeLhiiOT7afCxX5PdSn/D4c8Lnuw==',
  },
};

function sherpaRuntimeUrls(spec: SherpaRuntimeSpec): string[] {
  const rel = `${spec.pkg}/-/${spec.pkg}-${spec.version}.tgz`;
  return [
    `https://registry.npmmirror.com/${rel}`,
    `https://registry.npmjs.org/${rel}`,
  ];
}

// ---------- prefs ----------

const prefsPath = () => path.join(app.getPath('userData'), 'audio-prefs.json');
let prefsCache: AudioPrefs | null = null;

export function getAudioPrefs(): AudioPrefs {
  if (prefsCache) return prefsCache;
  let saved: Partial<AudioPrefs> = {};
  try {
    saved = JSON.parse(fs.readFileSync(prefsPath(), 'utf8'));
  } catch {
    /* first run */
  }
  prefsCache = { ...DEFAULT_PREFS, ...saved };
  if (prefsCache.voice !== 'mechanical' && !isInstalled(prefsCache.voice)) {
    const v = VARIANTS.find((x) => x.id === prefsCache!.voice);
    // Upgraded from an older installer that bundled sherpa-onnx: keep the saved voice
    // choice while fetching the runtime in the background; speech falls back to eSpeak
    // until the runtime is ready.
    if (v && hasModel(v) && neuralSupported()) {
      void ensureSherpaRuntime().catch((err) =>
        log.warn('speech', 'background sherpa-onnx runtime install failed', { err: String(err) }),
      );
    } else {
      prefsCache.voice = 'mechanical';
    }
  }
  return prefsCache;
}

export function setAudioPrefs(patch: Partial<AudioPrefs>): AudioPrefs {
  const next = { ...getAudioPrefs(), ...patch };
  next.speed = Math.min(2, Math.max(0.5, Number(next.speed) || 1));
  next.volume = Math.min(1, Math.max(0, Number(next.volume)));
  if (!['mechanical', 'compact', 'full'].includes(next.voice)) next.voice = 'mechanical';
  prefsCache = next;
  try {
    fs.mkdirSync(path.dirname(prefsPath()), { recursive: true });
    fs.writeFileSync(prefsPath(), JSON.stringify(next, null, 2));
  } catch (err) {
    log.warn('speech', 'could not save audio prefs', { err: String(err) });
  }
  return next;
}

// ---------- engine locations ----------

function firstExisting(candidates: string[]): string {
  return candidates.find((p) => {
    try {
      return fs.existsSync(p);
    } catch {
      return false;
    }
  }) || '';
}

function devRoot(): string {
  // .webpack/main → project root in `electron-forge start`.
  return path.resolve(__dirname, '..', '..');
}

function sherpaJsTemplateDir(): string {
  const res = process.resourcesPath || '';
  const root = devRoot();
  return firstExisting([
    path.join(res, 'speech', 'sherpa-onnx-node'),
    path.join(root, 'node_modules', 'sherpa-onnx-node'),
  ]);
}

function sherpaRuntimeSpec(platform: string = process.platform, arch: string = process.arch): SherpaRuntimeSpec | null {
  const entry = SHERPA_RUNTIMES[`${platform}/${arch}`];
  if (!entry) return null;
  let version = SHERPA_PINNED_VERSION;
  const jsDir = sherpaJsTemplateDir();
  if (jsDir) {
    try {
      const meta = JSON.parse(fs.readFileSync(path.join(jsDir, 'package.json'), 'utf8'));
      if (meta && typeof meta.version === 'string' && meta.version.trim()) {
        version = meta.version.trim();
      }
    } catch {
      /* keep pinned version */
    }
  }
  return {
    pkg: entry.pkg,
    version,
    sha512: version === SHERPA_PINNED_VERSION ? entry.sha512 : undefined,
  };
}

const runtimeRoot = () => path.join(speechRoot(), 'runtime');

function hasMatchingNative(sherpaNodeDir: string, spec: SherpaRuntimeSpec, checkVersion: boolean): boolean {
  if (!sherpaNodeDir) return false;
  const nativeDir = path.join(sherpaNodeDir, '..', spec.pkg);
  if (
    !fs.existsSync(path.join(sherpaNodeDir, 'sherpa-onnx.js')) ||
    !fs.existsSync(path.join(nativeDir, 'sherpa-onnx.node'))
  ) {
    return false;
  }
  if (checkVersion) {
    try {
      const meta = JSON.parse(fs.readFileSync(path.join(nativeDir, 'package.json'), 'utf8'));
      if (meta && typeof meta.version === 'string' && meta.version !== spec.version) return false;
    } catch {
      /* accept mocks or minimal layouts without package.json */
    }
  }
  return true;
}

/** Installed sherpa-onnx-node dir whose sibling native addon is already on disk. */
function resolveInstalledSherpaDir(): string {
  const spec = sherpaRuntimeSpec();
  if (!spec) return '';
  const res = process.resourcesPath || '';
  const root = devRoot();
  const candidates: Array<{ dir: string; checkVersion: boolean }> = [
    // On-demand downloaded runtime in userData/speech/runtime/
    { dir: path.join(runtimeRoot(), 'sherpa-onnx-node'), checkVersion: true },
    // Bundled runtime (older installers / custom builds)
    { dir: path.join(res, 'speech', 'sherpa-onnx-node'), checkVersion: false },
    // Local dev node_modules/
    { dir: path.join(root, 'node_modules', 'sherpa-onnx-node'), checkVersion: false },
  ];
  for (const { dir, checkVersion } of candidates) {
    if (hasMatchingNative(dir, spec, checkVersion)) return dir;
  }
  return '';
}

function engineDirs(): { worker: string; espeak: string; sherpa: string; ort: string } {
  const res = process.resourcesPath || '';
  const root = devRoot();
  return {
    // Packaged: bundled with its unpack libraries by scripts/stage-speech.js.
    worker: firstExisting([path.join(res, 'speech', 'speech-worker.js'), path.join(root, 'scripts', 'speech-worker.js')]),
    espeak: firstExisting([path.join(res, 'speech', 'espeak-ng'), path.join(root, 'node_modules', 'espeak-ng', 'dist')]),
    sherpa: resolveInstalledSherpaDir(),
    // Shipped unpacked for OCR (forge.config.js); the IPA chip engine reuses it.
    ort: firstExisting([
      path.join(res, 'app.asar.unpacked', 'node_modules', 'onnxruntime-node'),
      path.join(root, 'node_modules', 'onnxruntime-node'),
    ]),
  };
}

/** True once the sherpa-onnx native runtime for this OS/CPU is present on disk. */
export function hasSherpaRuntime(): boolean {
  return !!resolveInstalledSherpaDir();
}

/**
 * Neural voices need a sherpa-onnx native build for this OS and CPU (none for Windows on ARM).
 * Returns true if the runtime is already installed OR can be downloaded on demand.
 */
export function neuralSupported(): boolean {
  if (resolveInstalledSherpaDir()) return true;
  return !!sherpaRuntimeSpec() && !!sherpaJsTemplateDir();
}

// ---------- worker ----------

/** 'main' runs eSpeak and sherpa-onnx; 'ipa' runs Kokoro from IPA on onnxruntime-node. */
type WorkerKind = 'main' | 'ipa';
const workers: Record<WorkerKind, UtilityProcess | null> = { main: null, ipa: null };
const ownedJobs = new WeakMap<UtilityProcess, Set<number>>();
let seq = 0;
const pending = new Map<number, { resolve: (b: Uint8Array) => void; reject: (e: Error) => void; timer: NodeJS.Timeout }>();

function ensureWorker(kind: WorkerKind): UtilityProcess {
  const existing = workers[kind];
  if (existing) return existing;
  const dirs = engineDirs();
  if (!dirs.worker || !dirs.espeak) throw new Error('Speech engine files are missing');
  const args = ['--espeak', dirs.espeak];
  if (kind === 'ipa') {
    if (!dirs.ort) throw new Error('Neural IPA voice is not available on this system');
    args.push('--ort', dirs.ort);
  } else if (dirs.sherpa) {
    args.push('--sherpa', dirs.sherpa);
  }
  const w = utilityProcess.fork(dirs.worker, args, { serviceName: kind === 'ipa' ? 'Phevere IPA speech' : 'Phevere speech', stdio: 'pipe' });
  w.stderr?.on('data', (d) => log.warn('speech', 'worker stderr', { msg: String(d).slice(0, 400) }));
  w.on('message', (msg: { id: number; ok: boolean; wav?: Uint8Array; error?: string }) => {
    const job = pending.get(msg.id);
    if (!job) return;
    pending.delete(msg.id);
    clearTimeout(job.timer);
    if (msg.ok) job.resolve(msg.wav || new Uint8Array(0));
    else job.reject(new Error(msg.error || 'Speech failed'));
  });
  const owned = new Set<number>();
  w.on('exit', () => {
    workers[kind] = null;
    for (const id of owned) {
      const job = pending.get(id);
      if (!job) continue;
      clearTimeout(job.timer);
      job.reject(new Error('Speech engine stopped'));
      pending.delete(id);
    }
  });
  ownedJobs.set(w, owned);
  workers[kind] = w;
  return w;
}


function sendToWorker(job: Record<string, unknown>, timeoutMs: number, kind: WorkerKind): Promise<Uint8Array> {
  const w = ensureWorker(kind);
  const id = ++seq;
  const owned = ownedJobs.get(w);
  owned?.add(id);
  return new Promise<Uint8Array>((resolve, reject) => {
    const timer = setTimeout(() => {
      pending.delete(id);
      reject(new Error('Speech timed out'));
    }, timeoutMs);
    pending.set(id, { resolve, reject, timer });
    w.postMessage({ id, ...job });
  }).finally(() => owned?.delete(id));
}

/**
 * Synthesis jobs go to each worker one at a time. A job waiting here can still be
 * cancelled, and its timeout only starts once the worker takes it, so a long queue
 * no longer turns into timeouts and an eSpeak fallback stuck behind a neural job.
 */
interface QueuedJob {
  job: Record<string, unknown>;
  timeoutMs: number;
  signal?: AbortSignal;
  resolve: (b: Uint8Array) => void;
  reject: (e: Error) => void;
}
const queues: Record<WorkerKind, QueuedJob[]> = { main: [], ipa: [] };
const busy: Record<WorkerKind, boolean> = { main: false, ipa: false };

const cancelledError = () => Object.assign(new Error('Speech cancelled'), { cancelled: true });
export const isCancelled = (err: unknown): boolean => !!(err && (err as { cancelled?: boolean }).cancelled);

function pump(kind: WorkerKind): void {
  if (busy[kind]) return;
  let next = queues[kind].shift();
  while (next && next.signal?.aborted) {
    next.reject(cancelledError());
    next = queues[kind].shift();
  }
  if (!next) return;
  const item = next;
  busy[kind] = true;
  let run: Promise<Uint8Array>;
  try {
    run = sendToWorker(item.job, item.timeoutMs, kind);
  } catch (err) {
    run = Promise.reject(err);
  }
  run
    .then(
      (wav) => (item.signal?.aborted ? item.reject(cancelledError()) : item.resolve(wav)),
      (err) => item.reject(item.signal?.aborted ? cancelledError() : err),
    )
    .finally(() => {
      busy[kind] = false;
      pump(kind);
    });
}

function runWorker(job: Record<string, unknown>, timeoutMs: number, kind: WorkerKind = 'main', signal?: AbortSignal): Promise<Uint8Array> {
  if (signal?.aborted) return Promise.reject(cancelledError());
  return new Promise<Uint8Array>((resolve, reject) => {
    const item: QueuedJob = { job, timeoutMs, signal, resolve, reject };
    queues[kind].push(item);
    signal?.addEventListener(
      'abort',
      () => {
        const i = queues[kind].indexOf(item);
        if (i >= 0) {
          queues[kind].splice(i, 1);
          reject(cancelledError());
        }
      },
      { once: true },
    );
    pump(kind);
  });
}

export function stopSpeechWorker(): void {
  for (const kind of ['main', 'ipa'] as const) {
    // Drop queued jobs first, or the exit of the running one would start a new worker.
    for (const item of queues[kind].splice(0)) item.reject(cancelledError());
    try {
      workers[kind]?.kill();
    } catch {
      /* ignore */
    }
    workers[kind] = null;
  }
}

// ---------- rules ----------

function isChinese(text: string, lang?: string): boolean {
  return /^zh|^cmn/i.test(lang || '') || /[\u3400-\u9fff]/.test(text);
}

/**
 * Languages the bundled voices cannot read. eSpeak's Japanese reads kana but not kanji, and
 * the neural voice has only English and Chinese, so Japanese goes to a system or online voice
 * in the window instead of being read with the Chinese voice.
 */
const NO_LOCAL_VOICE = new Set(['ja']);

/**
 * Chinese text with a kana character or two in it, such as an OCR slip that read 口 as ロ. Written
 * Japanese has kana in nearly every clause (particles, verb endings), so a sentence of six or more
 * kanji with almost no kana is Chinese, whatever language it was saved as.
 */
export function strayKana(text: string): boolean {
  const kana = (text.match(/[\u3040-\u30ff]/g) || []).length;
  const han = (text.match(/[\u3400-\u9fff]/g) || []).length;
  return kana > 0 && han >= 6 && kana / (kana + han) < 0.15;
}

/** eSpeak voice for a BCP-47-ish tag. Chinese → cmn, en-GB → en-gb, other English → en-us. */
function espeakVoice(text: string, lang?: string): string {
  const l = String(lang || '').toLowerCase();
  const base = l.split(/[-_]/)[0];
  // Kana or a Japanese tag is Japanese even when the text is mostly kanji, unless the kana is a
  // stray character in what is plainly Chinese; hangul is Korean.
  if (!strayKana(text) && (base === 'ja' || /[\u3040-\u30ff]/.test(text))) return 'ja';
  if (base === 'ko' || /[\uac00-\ud7af]/.test(text)) return 'ko';
  if (isChinese(text, l)) return 'cmn';
  if (/^en[-_](gb|uk)/.test(l) || l === 'uk') return 'en-gb';
  if (!l || l.startsWith('en') || l === 'us' || l === 'other') return 'en-us';
  return l.split(/[-_]/)[0];
}

export interface SpeakRequest {
  text?: string;
  ipa?: string;
  /** us | uk | other (IPA chips) */
  accent?: string;
  /** BCP-47 or ISO code of `text` */
  lang?: string;
}

/** WAV bytes for a request, following the phone's rules. Pass `signal` to cancel queued synthesis. */
export async function synthesize(req: SpeakRequest, signal?: AbortSignal): Promise<Uint8Array> {
  if (signal?.aborted) throw cancelledError();
  const prefs = getAudioPrefs();
  const speed = prefs.speed;
  const ipa = String(req.ipa || '').trim();
  if (ipa) {
    const gb = req.accent === 'uk';
    // A chosen neural voice reads the chip's own IPA, so the chip sounds like the
    // rest of the app instead of always falling back to the mechanical voice.
    const variant = VARIANTS.find((v) => v.id === prefs.voice);
    const kokoro = ipaToKokoroPhonemes(ipa, req.accent);
    if (variant && kokoro && hasModel(variant)) {
      try {
        return await runWorker(
          { engine: 'kokoro-ipa', text: kokoro, speaker: gb ? 20 : 0, speed, model: { dir: installDir(variant), file: variant.model } },
          30000,
          'ipa',
          signal,
        );
      } catch (err) {
        if (isCancelled(err)) throw err;
        log.warn('speech', 'neural IPA voice failed; using eSpeak', { err: String(err) });
      }
    }
    if (signal?.aborted) throw cancelledError();
    const phonemes = ipaToEspeakPhonemes(ipa);
    if (!phonemes) throw new Error('Cannot speak this IPA');
    return runWorker({ engine: 'espeak', text: `[[${phonemes}]]`, voice: gb ? 'en-gb' : 'en-us', speed }, 15000, 'main', signal);
  }
  // NFKC folds styled letters to plain ones (mathematical italic 𝜓 to ψ, full-width Ａ to A), which
  // the voices know by name; eSpeak would otherwise spell out the code point.
  const text = String(req.text || '').normalize('NFKC').trim().slice(0, 500);
  if (!text) throw new Error('Nothing to speak');
  return synthesizeText(text, req.lang, signal);
}

/** Kokoro v1.0 multi-lang speakers and espeak-ng frontend languages. */
const KOKORO_VOICES: Record<string, { speaker: number; lang: string }> = {
  'en-us': { speaker: 0, lang: '' },
  'en-gb': { speaker: 20, lang: '' },
  cmn: { speaker: 47, lang: '' },
  fr: { speaker: 30, lang: 'fr' },
  es: { speaker: 28, lang: 'es' },
  it: { speaker: 35, lang: 'it' },
  pt: { speaker: 42, lang: 'pt' },
  hi: { speaker: 31, lang: 'hi' },
};

/**
 * One piece of text with the chosen voice. When the neural voice fails, eSpeak speaks
 * instead and `onNeuralFailed` runs, so a stream can stay on eSpeak for later chunks.
 */
function synthesizeText(
  text: string,
  lang: string | undefined,
  signal?: AbortSignal,
  allowNeural = true,
  onNeuralFailed?: () => void,
): Promise<Uint8Array> {
  const prefs = getAudioPrefs();
  const speed = prefs.speed;
  const voice = espeakVoice(text, lang);
  if (NO_LOCAL_VOICE.has(voice)) return Promise.reject(new Error(`No local voice for ${voice}`));
  const variant = VARIANTS.find((v) => v.id === prefs.voice);
  const kokoroSpec = KOKORO_VOICES[voice] || (voice.startsWith('en') ? KOKORO_VOICES['en-us'] : undefined);
  const espeak = () => runWorker({ engine: 'espeak', text, voice, speed }, 15000, 'main', signal);
  const sherpa = resolveInstalledSherpaDir();
  if (!(allowNeural && variant && kokoroSpec && hasModel(variant) && sherpa)) return espeak();
  return runWorker(
    {
      engine: 'kokoro',
      text,
      speaker: kokoroSpec.speaker,
      lang: kokoroSpec.lang,
      speed,
      sherpa,
      model: { dir: installDir(variant), file: variant.model },
    },
    60000,
    'main',
    signal,
  ).catch((err) => {
    if (isCancelled(err)) throw err;
    log.warn('speech', 'neural voice failed; using eSpeak', { err: String(err) });
    onNeuralFailed?.();
    return espeak();
  });
}

/**
 * Loads the neural voice in the worker before anyone presses a speaker. The first load
 * and run take about 4 s on a desktop CPU, which otherwise lands on top of the first
 * sentence or fallback word. Safe to call on startup, first lookup, or review entry;
 * runs once per worker and installed neural voice (`compact`/`full`).
 */
const warmedWorkers = new WeakMap<UtilityProcess, string>();
export function warmSpeech(): void {
  let variant: Variant | undefined;
  let sherpa = '';
  try {
    variant = VARIANTS.find((v) => v.id === getAudioPrefs().voice);
    sherpa = resolveInstalledSherpaDir();
    if (!variant || !hasModel(variant) || !sherpa) return;
  } catch {
    return;
  }
  let w: UtilityProcess;
  try {
    w = ensureWorker('main');
  } catch {
    return;
  }
  if (warmedWorkers.get(w) === variant.id) return;
  warmedWorkers.set(w, variant.id);
  const voiceId = variant.id;
  runWorker({ engine: 'kokoro-warm', sherpa, model: { dir: installDir(variant), file: variant.model } }, 60000).catch((err) => {
    if (warmedWorkers.get(w) === voiceId) warmedWorkers.delete(w);
    log.warn('speech', 'neural voice warm-up failed', { err: String(err) });
  });
}

// ---------- long text: sentence streaming ----------

/**
 * A paragraph is spoken chunk by chunk (see splitSpeechText). The renderer asks for
 * chunk i when it needs it; that also starts chunk i + 1, so one chunk synthesizes
 * while the previous one plays and nothing further ahead is computed. Stopping,
 * starting another stream or closing the window cancels whatever is still queued.
 */
interface SpeechStream {
  owner: number;
  chunks: string[];
  lang?: string;
  abort: AbortController;
  results: Array<Promise<Uint8Array> | undefined>;
  neural: boolean;
}
const streams = new Map<number, SpeechStream>();
let streamSeq = 0;
const MAX_STREAM_CHARS = 5000;

export function startSpeechStream(owner: number, req: { text?: string; lang?: string }): { id: number; count: number } {
  stopSpeech(owner);
  const text = String(req.text || '').normalize('NFKC');
  const voice = espeakVoice(text, req.lang);
  if (NO_LOCAL_VOICE.has(voice)) throw new Error(`No local voice for ${voice}`);
  // Each eSpeak call starts a fresh WebAssembly instance (about 0.2 s of CPU), and eSpeak
  // runs far faster than real time, so after the first sentence it gets one large chunk.
  // Kokoro is slow on a CPU and reads at most about 500 phonemes, so it gets small ones
  // that grow by at most half each time: each chunk synthesizes while the previous one
  // plays. Measured with the full model on an i5-10500, this took a 23-character sentence
  // followed by a 97-character one from a 10.6 s silence to none.
  const variant = VARIANTS.find((v) => v.id === getAudioPrefs().voice);
  const neural = !!variant && hasModel(variant) && hasSherpaRuntime();
  const chunks = splitSpeechText(text.slice(0, MAX_STREAM_CHARS), neural ? { max: 300, growth: 1.5 } : { max: 1500 });
  if (!chunks.length) throw new Error('Nothing to speak');
  const id = ++streamSeq;
  streams.set(id, { owner, chunks, lang: req.lang, abort: new AbortController(), results: [], neural: true });
  scheduleChunk(id, 0);
  return { id, count: chunks.length };
}

function scheduleChunk(id: number, index: number): Promise<Uint8Array> | undefined {
  const s = streams.get(id);
  if (!s || index < 0 || index >= s.chunks.length) return undefined;
  const have = s.results[index];
  if (have) return have;
  const prev = index > 0 ? s.results[index - 1] : undefined;
  // Wait for the previous chunk so a neural failure there switches this one to eSpeak.
  const start: Promise<void> = prev ? prev.then((): void => undefined, (): void => undefined) : Promise.resolve();
  const run = start.then(() => {
    if (s.abort.signal.aborted) throw cancelledError();
    return synthesizeText(s.chunks[index], s.lang, s.abort.signal, s.neural, () => {
      s.neural = false;
    });
  });
  run.catch(() => { /* surfaced through speechStreamChunk */ });
  s.results[index] = run;
  return run;
}

export async function speechStreamChunk(id: number, index: number): Promise<Uint8Array> {
  const s = streams.get(id);
  if (!s || s.abort.signal.aborted) throw cancelledError();
  const run = scheduleChunk(id, index);
  if (!run) throw new Error('No such speech chunk');
  scheduleChunk(id, index + 1);
  // Played chunks are not needed again.
  if (index > 0) s.results[index - 1] = Promise.resolve(new Uint8Array(0));
  const wav = await run;
  if (index === s.chunks.length - 1) streams.delete(id);
  return wav;
}

/** Cancels every stream the window started, including chunks waiting for the worker. */
export function stopSpeech(owner: number): void {
  for (const [id, s] of streams) {
    if (s.owner !== owner) continue;
    s.abort.abort();
    streams.delete(id);
  }
}

// ---------- neural voice downloads ----------

const speechRoot = () => path.join(app.getPath('userData'), 'speech');
const installDir = (v: Variant) => path.join(speechRoot(), v.dir);

function hasModel(v: Variant): boolean {
  return fs.existsSync(path.join(installDir(v), '.ready'));
}

function isInstalled(id: VoiceId): boolean {
  const v = VARIANTS.find((x) => x.id === id);
  return !!v && hasModel(v) && hasSherpaRuntime();
}

function copyDirRecursive(src: string, dest: string): void {
  fs.mkdirSync(dest, { recursive: true });
  for (const entry of fs.readdirSync(src, { withFileTypes: true })) {
    const s = path.join(src, entry.name);
    const d = path.join(dest, entry.name);
    if (entry.isDirectory()) copyDirRecursive(s, d);
    else fs.copyFileSync(s, d);
  }
}

/** Extract an npm .tgz (`package/...`) safely into `dest`, preserving POSIX executable bits and relative symlinks. */
async function extractNpmTarball(archive: string, dest: string): Promise<void> {
  // tar-stream is pure JavaScript and bundled by webpack.
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const tar = require('tar-stream');
  const root = path.resolve(dest);
  await new Promise<void>((resolve, reject) => {
    let settled = false;
    const fail = (err: Error) => {
      if (settled) return;
      settled = true;
      input.destroy();
      gunzip.destroy();
      reject(err);
    };
    const extract = tar.extract();
    extract.on(
      'entry',
      (
        header: { name: string; type: string; mode?: number; linkname?: string },
        stream: Readable,
        next: (err?: Error) => void,
      ) => {
        const stripped = String(header.name || '').replace(/\\/g, '/').replace(/^package\/?/, '');
        if (!stripped) {
          stream.on('end', () => next());
          stream.resume();
          return;
        }
        const out = path.resolve(root, stripped);
        if (!out.startsWith(root + path.sep) && out !== root) {
          stream.on('end', () => next());
          stream.resume();
          return;
        }
        if (header.type === 'directory') {
          fs.mkdirSync(out, { recursive: true });
          stream.on('end', () => next());
          stream.resume();
          return;
        }
        if (header.type === 'symlink') {
          const link = header.linkname || '';
          const target = link ? path.resolve(path.dirname(out), link) : '';
          if (link && !path.isAbsolute(link) && (target === root || target.startsWith(root + path.sep))) {
            fs.mkdirSync(path.dirname(out), { recursive: true });
            try {
              fs.rmSync(out, { force: true });
              fs.symlinkSync(link, out);
            } catch {
              /* ignore on filesystems without symlink permission */
            }
          }
          stream.on('end', () => next());
          stream.resume();
          return;
        }
        if (header.type !== 'file') {
          stream.on('end', () => next());
          stream.resume();
          return;
        }
        fs.mkdirSync(path.dirname(out), { recursive: true });
        let mode: number | undefined;
        if (process.platform !== 'win32') {
          const base = typeof header.mode === 'number' && header.mode > 0 ? header.mode & 0o777 : 0o644;
          mode = /\.(node|so|dylib)(\.|$)/i.test(path.basename(out)) ? base | 0o755 : base;
        }
        const w = fs.createWriteStream(out, mode !== undefined ? { mode } : undefined);
        let done = false;
        const finish = (err?: Error) => {
          if (done) return;
          done = true;
          next(err);
        };
        w.on('error', finish);
        w.on('finish', () => finish());
        stream.pipe(w);
      },
    );
    extract.on('finish', () => {
      if (!settled) {
        settled = true;
        resolve();
      }
    });
    extract.on('error', fail);
    const input = fs.createReadStream(archive);
    input.on('error', fail);
    const gunzip = createGunzip();
    gunzip.on('error', fail);
    input.pipe(gunzip).pipe(extract);
  });
}

let runtimeJob: Promise<string> | null = null;

/**
 * Ensure the matching sherpa-onnx native runtime is installed on disk (reusing
 * userData/speech/runtime, bundled resources, or local dev node_modules when present).
 */
export async function ensureSherpaRuntime(
  signal?: AbortSignal,
  onProgress?: (fraction: number) => void,
): Promise<string> {
  const existing = resolveInstalledSherpaDir();
  if (existing) {
    onProgress?.(1);
    return existing;
  }
  const spec = sherpaRuntimeSpec();
  if (!spec) throw new Error('Neural speech engine is unavailable on this computer');
  const jsTemplate = sherpaJsTemplateDir();
  if (!jsTemplate) throw new Error('Neural speech engine files are missing');
  if (runtimeJob) return runtimeJob;

  const job = (async (): Promise<string> => {
    const rtRoot = runtimeRoot();
    fs.mkdirSync(rtRoot, { recursive: true });
    const archive = path.join(rtRoot, `${spec.pkg}-${spec.version}.tgz.part`);
    const stagingNative = path.join(rtRoot, `${spec.pkg}.staging`);
    const stagingJs = path.join(rtRoot, 'sherpa-onnx-node.staging');
    const destNative = path.join(rtRoot, spec.pkg);
    const destJs = path.join(rtRoot, 'sherpa-onnx-node');
    let lastError: unknown = new Error('Could not download neural speech runtime');

    try {
      for (const url of sherpaRuntimeUrls(spec)) {
        if (signal?.aborted) throw cancelledError();
        fs.rmSync(archive, { force: true });
        fs.rmSync(stagingNative, { recursive: true, force: true });
        fs.rmSync(stagingJs, { recursive: true, force: true });
        try {
          const res = await net.fetch(url, { signal });
          if (!res.ok || !res.body) throw new Error(t('main.speech.downloadFailed', { status: String(res.status) }));
          const total = Number(res.headers.get('content-length')) || 12 * 1024 * 1024;
          const hash = createHash('sha512');
          const out = fs.createWriteStream(archive);
          const reader = res.body.getReader();
          let got = 0;
          const chunks = async function* () {
            try {
              for (;;) {
                const { done, value } = await reader.read();
                if (done) break;
                hash.update(value);
                got += value.length;
                onProgress?.(Math.min(0.9, (got / total) * 0.9));
                yield value;
              }
            } finally {
              await reader.cancel().catch(() => { /* network may already have stopped */ });
              reader.releaseLock();
            }
          };
          await pipeline(Readable.from(chunks()), out);
          if (spec.sha512 && hash.digest('base64') !== spec.sha512) {
            throw new Error(t('main.speech.verifyFailed'));
          }
          fs.mkdirSync(stagingNative, { recursive: true });
          await extractNpmTarball(archive, stagingNative);
          if (!fs.existsSync(path.join(stagingNative, 'sherpa-onnx.node'))) {
            throw new Error(`Downloaded ${spec.pkg} archive is missing sherpa-onnx.node`);
          }
          copyDirRecursive(jsTemplate, stagingJs);
          if (fs.existsSync(destNative) || fs.existsSync(destJs)) stopSpeechWorker();
          fs.rmSync(destNative, { recursive: true, force: true });
          fs.renameSync(stagingNative, destNative);
          fs.rmSync(destJs, { recursive: true, force: true });
          fs.renameSync(stagingJs, destJs);
          onProgress?.(1);
          log.info('speech', 'installed on-demand sherpa-onnx runtime', { pkg: spec.pkg, version: spec.version, url });
          return destJs;
        } catch (err) {
          lastError = err;
          if (signal?.aborted) throw err;
          log.warn('speech', 'sherpa-onnx runtime source failed', {
            url,
            err: err instanceof Error ? err.message : String(err),
          });
        }
      }
      throw lastError instanceof Error ? lastError : new Error(String(lastError));
    } finally {
      fs.rmSync(archive, { force: true });
      fs.rmSync(stagingNative, { recursive: true, force: true });
      fs.rmSync(stagingJs, { recursive: true, force: true });
    }
  })();

  runtimeJob = job;
  try {
    return await job;
  } finally {
    if (runtimeJob === job) runtimeJob = null;
  }
}

interface DownloadState {
  progress: number;
  error?: string;
  abort: AbortController;
}
const downloads = new Map<string, DownloadState>();
const downloadJobs = new Map<VoiceId, Promise<void>>();

export interface VoiceRow {
  id: VoiceId;
  name: string;
  detail: string;
  /** The voice to suggest on desktop: full precision keeps up on CPUs where int8 does not. */
  recommended?: boolean;
  installed: boolean;
  downloading: boolean;
  progress: number;
  error?: string;
}

export function listVoices(): VoiceRow[] {
  const rows: VoiceRow[] = [
    {
      id: 'mechanical',
      name: t('main.speech.voice.mechanical'),
      detail: t('main.speech.voice.builtIn'),
      installed: true,
      downloading: false,
      progress: 1,
    },
  ];
  if (!neuralSupported()) return rows;
  for (const v of VARIANTS) {
    const d = downloads.get(v.id);
    rows.push({
      id: v.id,
      name: t(v.nameKey),
      detail: formatMegabytes(v.downloadMb),
      recommended: v.id === 'full',
      installed: isInstalled(v.id),
      downloading: !!d && !d.error,
      progress: d ? d.progress : 0,
      error: d?.error,
    });
  }
  return rows;
}

/** Picks a voice; a neural voice not yet downloaded starts downloading and is picked once ready. */
export function selectVoice(id: VoiceId): void {
  void installAndSelectVoice(id).catch((err) => log.warn('speech', 'voice download failed', { id, err: String(err) }));
}

/** Awaitable selection used by installer provisioning and the settings download flow. */
export async function installAndSelectVoice(id: VoiceId): Promise<void> {
  if (id === 'mechanical' || isInstalled(id)) {
    setAudioPrefs({ voice: id });
    return;
  }
  const v = VARIANTS.find((x) => x.id === id);
  if (!v) throw new Error('Unknown pronunciation voice');
  if (!neuralSupported()) throw new Error('Neural speech engine is unavailable on this computer');
  let job = downloadJobs.get(id);
  if (!job) {
    job = downloadVariant(v);
    downloadJobs.set(id, job);
  }
  try {
    await job;
    setAudioPrefs({ voice: id });
  } finally {
    if (downloadJobs.get(id) === job) downloadJobs.delete(id);
  }
}

export function cancelVoiceDownload(id: VoiceId): void {
  const d = downloads.get(id);
  d?.abort.abort();
  downloads.delete(id);
}

async function downloadVariant(v: Variant): Promise<void> {
  const state: DownloadState = { progress: 0, abort: new AbortController() };
  downloads.set(v.id, state);
  const root = speechRoot();
  const archive = path.join(root, `${v.archiveDir}.tar.bz2.part`);
  const staging = path.join(root, `${v.dir}.staging`);
  try {
    fs.mkdirSync(root, { recursive: true });
    const needRuntime = !hasSherpaRuntime();
    const needModel = !hasModel(v);
    const runtimeShare = needRuntime ? (needModel ? 0.1 : 0.95) : 0;
    if (needRuntime) {
      await ensureSherpaRuntime(state.abort.signal, (p) => {
        state.progress = Math.min(runtimeShare, p * runtimeShare);
      });
    }
    if (needModel) {
      const res = await net.fetch(modelUrl(v), { signal: state.abort.signal });
      if (!res.ok || !res.body) throw new Error(t('main.speech.downloadFailed', { status: String(res.status) }));
      const total = Number(res.headers.get('content-length')) || v.downloadMb * 1024 * 1024;
      const hash = createHash('sha256');
      const out = fs.createWriteStream(archive);
      const reader = res.body.getReader();
      let got = 0;
      const chunks = async function* () {
        try {
          for (;;) {
            const { done, value } = await reader.read();
            if (done) break;
            hash.update(value);
            got += value.length;
            // Unpacking takes the last few percent.
            state.progress = Math.min(0.95, runtimeShare + (got / total) * (0.95 - runtimeShare));
            yield value;
          }
        } finally {
          await reader.cancel().catch(() => { /* network may already have stopped */ });
          reader.releaseLock();
        }
      };
      // pipeline owns errors and closes the file before cleanup, including disk-full failures.
      await pipeline(Readable.from(chunks()), out);
      if (hash.digest('hex') !== v.sha) throw new Error(t('main.speech.verifyFailed'));
      fs.rmSync(staging, { recursive: true, force: true });
      fs.mkdirSync(staging, { recursive: true });
      // Straight to the worker: unpacking must not hold up speech queued behind it.
      await sendToWorker({ engine: 'unpack', archive, dest: staging }, 10 * 60 * 1000, 'main');
      const unpacked = path.join(staging, v.archiveDir);
      const dest = installDir(v);
      fs.rmSync(dest, { recursive: true, force: true });
      fs.renameSync(unpacked, dest);
      fs.writeFileSync(path.join(dest, '.ready'), new Date().toISOString());
    }
    state.progress = 1;
    downloads.delete(v.id);
  } catch (err) {
    const aborted = state.abort.signal.aborted;
    state.error = aborted ? undefined : err instanceof Error ? err.message : String(err);
    if (aborted) downloads.delete(v.id);
    throw err;
  } finally {
    fs.rmSync(archive, { force: true });
    fs.rmSync(staging, { recursive: true, force: true });
  }
}
