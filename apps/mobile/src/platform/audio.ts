import {
  accentToBcp47,
  commonsDirectUploadUrl,
  ipaToEspeakPhonemes,
  ipaToKokoroPhonemes,
  recordedPronunciationUrls,
  recordedPronunciationUrlsForAccent,
  type DictionaryResult,
  type Pronunciation,
} from '@phevere/core';
import { hasNativeBridge, nativeCall } from './native';
import type { MobilePrefs } from './prefs';

let clip: HTMLAudioElement | null = null;
let cancelClipWait: (() => void) | null = null;

function speechLang(lang?: string): string | undefined {
  const c = String(lang || '').trim();
  return c && c.toLowerCase() !== 'auto' ? c : undefined;
}

function cleanIpaKey(raw?: string): string {
  return String(raw || '')
    .replace(/<[\s\S]*$/, '')
    .replace(/\{\{[\s\S]*$/, '')
    .trim()
    .replace(/^\/+|\/+$/g, '')
    .trim();
}

/** Convert Commons Special:FilePath URLs directly to upload.wikimedia.org to skip the 302 round trip. */
function directUrl(url: string): string {
  return (typeof commonsDirectUploadUrl === 'function' ? commonsDirectUploadUrl(url) : null) || url;
}

/** Direct upload.wikimedia.org candidate first, falling back to the original URL if 404. */
function urlCandidates(url: string): string[] {
  const direct = directUrl(url);
  return direct && direct !== url ? [direct, url] : [url];
}

export function recordedUrls(result: DictionaryResult | null): string[] {
  return recordedPronunciationUrls(result?.pronunciations);
}

/** Download a result's recorded clips ahead of a press; the phone keeps them in its cache. */
export function prefetchRecorded(result: DictionaryResult | null): void {
  const urls = recordedUrls(result).slice(0, 4).map(directUrl);
  if (!urls.length || !hasNativeBridge()) return;
  void nativeCall('prefetchAudio', { urls }).catch(() => undefined);
}

/** True when the word's first recording plays without a download (kept on the phone, or none). */
export async function recordedReady(result: DictionaryResult | null): Promise<boolean> {
  const url = recordedUrls(result)[0];
  if (!url || !hasNativeBridge()) return true;
  try {
    for (const target of urlCandidates(url)) {
      if ((await nativeCall<{ cached?: boolean }>('clipCached', { url: target })).cached) return true;
    }
    return false;
  } catch {
    return false;
  }
}

function waitClipEnd(el: HTMLAudioElement): Promise<void> {
  cancelClipWait?.();
  return new Promise((resolve) => {
    const done = () => {
      if (cancelClipWait === done) cancelClipWait = null;
      el.removeEventListener('ended', done);
      el.removeEventListener('error', done);
      resolve();
    };
    cancelClipWait = done;
    el.addEventListener('ended', done);
    el.addEventListener('error', done);
  });
}

function rate(prefs: MobilePrefs): number {
  return prefs.audioSpeed || 1;
}

/** Playback gain 0–2 from the 0–1 slider; the browser preview caps it at 1. */
function volume(prefs: MobilePrefs): number {
  const v = Number(prefs.audioVolume);
  const gain = Number.isFinite(v) ? Math.max(0, Math.min(1, v)) * 2 : 1;
  return hasNativeBridge() ? gain : Math.min(1, gain);
}

/** Plays one recorded clip; rejects when it cannot be loaded or played. */
export function playClip(url: string, prefs: MobilePrefs): Promise<void> {
  return playUrl(url, prefs);
}

/** onStart fires once the clip is playing; native reports only the end, so it fires then. */
async function playSingleUrl(url: string, prefs: MobilePrefs, onStart?: () => void): Promise<void> {
  if (!prefs.audioEnabled || !url) return;
  if (hasNativeBridge()) {
    await nativeCall('playUrl', { url, rate: rate(prefs), volume: volume(prefs) });
    onStart?.();
    return;
  }
  if (!clip) clip = new Audio();
  clip.playbackRate = rate(prefs);
  clip.volume = volume(prefs);
  clip.src = url;
  const ended = waitClipEnd(clip);
  try {
    await clip.play();
  } catch (err) {
    cancelClipWait?.();
    throw err;
  }
  onStart?.();
  await ended;
}

/** Plays a URL using direct upload.wikimedia.org first, falling back to the original URL on failure. */
async function playUrl(
  url: string,
  prefs: MobilePrefs,
  onStart?: () => void,
  alive: () => boolean = () => true,
): Promise<void> {
  if (!prefs.audioEnabled || !url) return;
  const candidates = urlCandidates(url);
  let lastErr: unknown;
  for (let i = 0; i < candidates.length; i++) {
    if (i > 0 && !alive()) return;
    try {
      await playSingleUrl(candidates[i], prefs, onStart);
      return;
    } catch (err) {
      lastErr = err;
      if (!alive()) return;
    }
  }
  throw lastErr || new Error('Could not play recording');
}

/**
 * The word's recording, or the synthetic voice when it has none or none plays. `alive` turns
 * false once a newer press has come; a clip that newer press stopped then ends this one quietly,
 * instead of trying the next clip or the synthetic voice over it.
 */
export async function playRecorded(
  result: DictionaryResult | null,
  prefs: MobilePrefs,
  onStart?: () => void,
  alive: () => boolean = () => true,
): Promise<void> {
  if (!prefs.audioEnabled) return;
  const lang = speechLang(result?.detectedLanguage);
  const urls = recordedUrls(result);
  if (!urls.length) {
    if (!alive()) return;
    onStart?.();
    await speakText(result?.word || '', prefs, lang);
    return;
  }
  for (const url of urls) {
    try {
      await playUrl(url, prefs, onStart, alive);
      if (!alive()) return;
      return;
    } catch {
      if (!alive()) return;
    }
  }
  if (!alive()) return;
  stopAudio();
  if (!alive()) return;
  onStart?.();
  await speakText(result?.word || '', prefs, lang);
}

export async function speakText(text: string, prefs: MobilePrefs, lang?: string): Promise<void> {
  if (!prefs.audioEnabled || !text) return;
  const effectiveLang = speechLang(lang);
  if (hasNativeBridge()) {
    await nativeCall('speak', { text, lang: effectiveLang || 'en-US', rate: rate(prefs), volume: volume(prefs) });
    return;
  }
  if (!window.speechSynthesis) return;
  window.speechSynthesis.cancel();
  const u = new SpeechSynthesisUtterance(text);
  u.rate = rate(prefs);
  u.volume = volume(prefs);
  if (effectiveLang) u.lang = effectiveLang;
  await new Promise<void>((resolve) => {
    u.onend = () => resolve();
    u.onerror = () => resolve();
    window.speechSynthesis.speak(u);
  });
}

/**
 * Chip speaker: plays a matching-accent human recording first for the primary IPA of an accent
 * (or a clip directly attached to that exact pronunciation). Variant IPA chips of the same
 * accent skip the primary recording and synthesize their own IPA (Kokoro neural or eSpeak).
 */
export async function speakIpa(
  p: Pronunciation,
  prefs: MobilePrefs,
  word?: string,
  pronunciations?: Pronunciation[],
  alive: () => boolean = () => true,
): Promise<void> {
  if (!prefs.audioEnabled || !alive()) return;
  const clipUrls: string[] = [];
  const seen = new Set<string>();
  const addClip = (raw?: string) => {
    const u = String(raw || '').trim();
    if (!u || !/^https?:\/\//i.test(u) || seen.has(u)) return;
    seen.add(u);
    clipUrls.push(u);
  };
  const targetAccent = p.accent || 'other';
  const targetIpa = cleanIpaKey(p.ipa);
  const sameAccent = (pronunciations || []).filter((x) => (x?.accent || 'other') === targetAccent && cleanIpaKey(x?.ipa));
  const primaryIpa = sameAccent.length ? cleanIpaKey(sameAccent[0].ipa) : '';
  const isVariant = !!(primaryIpa && targetIpa && primaryIpa !== targetIpa);
  addClip(p.audioUrl);
  if (targetIpa) {
    for (const entry of sameAccent) {
      if (cleanIpaKey(entry.ipa) === targetIpa) addClip(entry.audioUrl);
    }
  }
  if (!isVariant && pronunciations?.length && typeof recordedPronunciationUrlsForAccent === 'function') {
    for (const u of recordedPronunciationUrlsForAccent(pronunciations, p.accent)) addClip(u);
  }
  for (const url of clipUrls) {
    if (!alive()) return;
    try {
      await playUrl(url, prefs, undefined, alive);
      return;
    } catch {
      if (!alive()) return;
      stopAudio();
      /* try next clip or fall back to synthetic IPA */
    }
  }
  if (!alive()) return;
  const lang = accentToBcp47(p.accent);
  const phonemes = ipaToEspeakPhonemes(p.ipa);
  if (hasNativeBridge() && phonemes) {
    // Android's eSpeak reads the [[phonemes]]; iOS speaks the word with the raw IPA attached.
    await nativeCall('speak', {
      text: phonemes,
      lang,
      rate: rate(prefs),
      volume: volume(prefs),
      phonemes: true,
      ipa: p.ipa,
      word: word || '',
      kokoro: ipaToKokoroPhonemes(p.ipa, p.accent),
      speaker: p.accent === 'uk' ? 20 : 0,
    });
    return;
  }
  // Browser preview: speechSynthesis cannot read IPA, so say the headword in that accent.
  await speakText(word || '', prefs, lang);
}

export function stopAudio(): void {
  cancelClipWait?.();
  try {
    clip?.pause();
  } catch {
    /* ignore */
  }
  try {
    window.speechSynthesis?.cancel();
  } catch {
    /* ignore */
  }
  if (hasNativeBridge()) void nativeCall('stopAudio', {}).catch(() => undefined);
}
