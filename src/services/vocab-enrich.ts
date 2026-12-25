/**
 * Background notebook fill: independent of the popup window.
 * Heart-save writes the lemma immediately; this queue looks the word up in
 * main and silently patches empty rows (including ones saved in earlier sessions).
 */

import { BrowserWindow } from 'electron';
import { dictionaryService, type DictionaryResult } from './dictionary';
import { formatPronunciationLine } from './pronunciation';
import * as vocabStore from './vocab-store';
import { wrapConsole } from '../logger';
import {
  cacheBookWordMeaning,
  getVocabDb,
  isCorruptedVocabDefinition,
  isGrammaticalFormOfGloss,
  isStubOrCrossRefGloss,
  listCorruptedBookWords,
  listCorruptedVocab,
  lookupSettled,
  saveLemma,
  savedDefinition,
  savedSenses,
  stripGlossText,
} from '@phevere/core';

const console = wrapConsole('vocab-enrich');

const MAX_ATTEMPTS = 4;
const SCAN_MS = 120_000;
const BETWEEN_JOBS_MS = 400;
const SAVE_GRACE_MS = 2500;
const SETTLE_WAIT_MS = 12_000;
const REPAIR_STATE_KEY = 'definitions-repaired-v3';
const REPAIR_BATCH = 20;
const AUXILIARY_STATUS_KEYS = /^(?:translation|tatoeba|etymology|ety[-_]|cmu|phraseFrequency)$/i;

/** `refresh`: look the word up even though its row is full, to bring the row up to date. */
type Job = { lemma: string; sourceLang?: string; attempts: number; refresh?: boolean; kind?: 'vocab' | 'book'; repair?: boolean };

const queue: Job[] = [];
const queued = new Set<string>();
const timers = new Map<string, ReturnType<typeof setTimeout>>();
const exhausted = new Set<string>();
const repairAttempted = new Set<string>();
let repairHadNetworkFailure = false;
let repairRunning = false;
let repairInFlight = false;
let pumping = false;
let started = false;
let scanTimer: ReturnType<typeof setInterval> | null = null;

function keyOf(lemma: string): string {
  return lemma.trim().toLowerCase();
}

function normLang(lang?: string): string {
  const s = String(lang || '').trim().toLowerCase().split('-')[0];
  return s && s !== 'auto' ? s : '';
}

function jobKey(lemma: string, kind: 'vocab' | 'book' = 'vocab', sourceLang?: string): string {
  const lang = kind === 'vocab' ? normLang(sourceLang) : '';
  return lang ? `${kind}:${keyOf(lemma)}|${lang}` : `${kind}:${keyOf(lemma)}`;
}

function hasPendingExpectedSources(result: DictionaryResult | null | undefined): boolean {
  const meta = (result?.metadata || {}) as { sourceStatus?: Record<string, string>; expectedSources?: string[] };
  const status = meta.sourceStatus || {};
  const expected = (meta.expectedSources || []).filter((k) => k && !AUXILIARY_STATUS_KEYS.test(k));
  return expected.some((k) => !status[k]);
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function backoffMs(attempts: number): number {
  return Math.min(180_000, 15_000 * Math.pow(2, Math.max(0, attempts - 1)));
}

/** A sense as plain text, inline tags joined as a browser shows them ("work</a>." is "work.", not "work ."). */
function stripHtmlToText(s: string): string {
  return stripGlossText(s);
}

function isUsableDef(d: { source?: string; meaning?: string } | undefined): boolean {
  if (!d || d.source === 'Fallback' || d.source === 'Timeout') return false;
  const m = stripHtmlToText(d.meaning || '');
  if (!m || m === 'No definition available.' || /lookup timed out/i.test(m)) return false;
  return true;
}

export function payloadFromDictionaryResult(result?: DictionaryResult | null): vocabStore.VocabAddInput | null {
  if (!result) return null;
  const defs = (result.definitions || []).filter(isUsableDef);
  const nonStub = defs.filter((d) => !isStubOrCrossRefGloss(stripHtmlToText(d.meaning || '')));
  const pool = nonStub.length ? nonStub : defs;
  const substantive = pool.filter((d) => {
    const m = stripHtmlToText(d.meaning || '');
    return !isGrammaticalFormOfGloss(m) || m.length > 64;
  });
  const useDefs = savedSenses(substantive.length ? substantive : pool);
  const defJoined = savedDefinition(useDefs, result.detectedLanguage);
  const tx = result.translations && result.translations[0];
  const definition = defJoined || (tx && tx.text ? String(tx.text) : '');
  const reading = formatPronunciationLine(result.pronunciations) || result.pronunciation || '';
  if (!definition && !reading) return null;
  const sourceList: string[] = [];
  useDefs.slice(0, 6).forEach((d) => {
    if (Array.isArray(d.sources)) d.sources.forEach((s: string) => { if (s) sourceList.push(s); });
    else if (d.source) String(d.source).split(/\s*·\s*/).forEach((s) => { if (s) sourceList.push(s); });
  });
  const sources = Array.from(new Set(sourceList.length ? sourceList : result.sources || [])).slice(0, 6);
  const usedTxFallback = !defJoined && !!(tx && tx.text);
  const sourceLang = result.detectedLanguage;
  const targetLang = usedTxFallback
    ? (tx && tx.language) || result.language
    : vocabStore.inferVocabGlossLang({
        sourceLang,
        targetLang: result.language,
        definition: definition || undefined,
        sources,
      }) || sourceLang;
  return {
    lemma: saveLemma(result) || result.word,
    reading: reading || undefined,
    definition: definition || undefined,
    partOfSpeech: useDefs[0]?.partOfSpeech,
    sourceLang,
    targetLang,
    sources: sources.length ? sources : undefined,
  };
}

function lemmaCandidates(result: DictionaryResult, extra?: string): string[] {
  return [
    extra,
    saveLemma(result),
    result.metadata?.queriedAs,
    result.word,
    result.metadata?.matchedQuery,
    result.metadata?.originalSelection,
    result.metadata?.lemma,
  ].filter((x): x is string => typeof x === 'string' && !!x.trim());
}

function notifyVocabUpdated(entry: { id: string; lemma: string }): void {
  const payload = { id: entry.id, lemma: entry.lemma };
  for (const w of BrowserWindow.getAllWindows()) {
    if (w.isDestroyed()) continue;
    try {
      w.webContents.send('vocab-updated', payload);
    } catch {
      /* ignore */
    }
  }
}

export async function applyDictionaryResultToNotebook(
  result?: DictionaryResult | null,
  extraLemma?: string,
): Promise<vocabStore.VocabEntry | null> {
  const payload = payloadFromDictionaryResult(result);
  if (!payload || !result) return null;
  const settled = lookupSettled(result);
  // Wait for online dictionaries to settle before persisting a Webster-1913-only or stub early result;
  // onUpdate will persist the settled online result, and offline lookups fall through once no sources remain pending.
  if (!settled && hasPendingExpectedSources(result) && isCorruptedVocabDefinition(payload)) {
    return null;
  }
  // A finished lookup replaces what an early one saved; an early one only fills empty rows.
  const filled = settled
    ? await vocabStore.refreshFromLookup(lemmaCandidates(result, extraLemma), payload)
    : await vocabStore.fillEmptyDefinitions(lemmaCandidates(result, extraLemma), payload);
  if (filled) {
    cancelVocabEnrich(filled.lemma, filled.sourceLang);
    for (const lemma of lemmaCandidates(result, extraLemma)) cancelVocabEnrich(lemma, payload.sourceLang);
    notifyVocabUpdated(filled);
  }
  return filled;
}

export function cancelVocabEnrich(lemma: string, sourceLang?: string): void {
  const key = keyOf(lemma);
  if (!key) return;
  const lang = normLang(sourceLang);
  const matchesKey = (k: string) =>
    lang ? k === `vocab:${key}|${lang}` || k === `vocab:${key}` : k === `vocab:${key}` || k.startsWith(`vocab:${key}|`);
  for (const k of [...queued]) {
    if (matchesKey(k)) queued.delete(k);
  }
  for (const [k, timer] of [...timers.entries()]) {
    if (matchesKey(k)) {
      clearTimeout(timer);
      timers.delete(k);
    }
  }
  for (let i = queue.length - 1; i >= 0; i--) {
    const q = queue[i];
    if ((q.kind || 'vocab') !== 'vocab' || keyOf(q.lemma) !== key) continue;
    if (!lang || !normLang(q.sourceLang) || normLang(q.sourceLang) === lang) queue.splice(i, 1);
  }
}

export function stopVocabEnricher(): void {
  if (scanTimer) {
    clearInterval(scanTimer);
    scanTimer = null;
  }
  for (const timer of timers.values()) clearTimeout(timer);
  timers.clear();
  queued.clear();
  exhausted.clear();
  queue.length = 0;
  started = false;
}

/** Words looked up again this run to refresh their rows, so opening a row twice asks once. */
const refreshed = new Set<string>();

function scheduleJob(job: Job, delayMs: number): void {
  const qk = jobKey(job.lemma, job.kind || 'vocab', job.sourceLang);
  if (queued.has(qk)) return;
  queued.add(qk);
  if (delayMs > 0) {
    const timer = setTimeout(() => {
      timers.delete(qk);
      if (!queued.has(qk)) return;
      queue.push(job);
      void pump();
    }, delayMs);
    if (typeof timer.unref === 'function') timer.unref();
    timers.set(qk, timer);
  } else {
    queue.push(job);
    void pump();
  }
}

/**
 * Looks a saved word up again in the background when its row is opened in Words, so a row saved
 * from an early result, or before a dictionary was installed, comes to match the lookup. Usually a
 * cache hit; once per word per run.
 */
export function refreshVocabEntry(lemma: string, sourceLang?: string): void {
  const trimmed = (lemma || '').trim();
  const qk = jobKey(trimmed, 'vocab', sourceLang);
  if (!trimmed || trimmed.length > 80 || refreshed.has(qk) || queued.has(qk)) return;
  refreshed.add(qk);
  exhausted.delete(qk);
  scheduleJob({ lemma: trimmed, sourceLang: normLang(sourceLang) || undefined, attempts: 0, refresh: true, kind: 'vocab' }, 0);
}

export function enqueueVocabEnrich(lemma: string, delayMs = SAVE_GRACE_MS, sourceLang?: string): void {
  const trimmed = (lemma || '').trim();
  if (!trimmed || trimmed.length > 80) return;
  const lang = normLang(sourceLang) || undefined;
  const qk = jobKey(trimmed, 'vocab', lang);
  if (queued.has(qk)) return;
  exhausted.delete(qk);
  scheduleJob({ lemma: trimmed, sourceLang: lang, attempts: 0, kind: 'vocab' }, delayMs);
}

async function lookupSettledResult(lemma: string, sourceLang?: string): Promise<DictionaryResult | null> {
  let latest: DictionaryResult | null = null;
  let resolveSettled: ((r: DictionaryResult) => void) | null = null;
  const settledPromise = new Promise<DictionaryResult>((resolve) => {
    resolveSettled = resolve;
  });
  const onUpdate = (updated: DictionaryResult) => {
    latest = updated;
    if (lookupSettled(updated) || !hasPendingExpectedSources(updated)) {
      resolveSettled?.(updated);
      resolveSettled = null;
    }
  };
  const lang = normLang(sourceLang);
  const initial = await dictionaryService.lookup(lemma, 'auto', undefined, {
    skipEtymology: true,
    ...(lang ? { sourceLanguage: lang } : {}),
    onUpdate,
  });
  if (!initial) return latest;
  if (lookupSettled(initial) || !hasPendingExpectedSources(initial)) return initial;
  let timer: ReturnType<typeof setTimeout> | null = null;
  try {
    const waited = await Promise.race([
      settledPromise,
      new Promise<null>((resolve) => {
        timer = setTimeout(() => resolve(null), SETTLE_WAIT_MS);
        (timer as { unref?: () => void }).unref?.();
      }),
    ]);
    return waited || latest || initial;
  } finally {
    if (timer) clearTimeout(timer);
  }
}

async function enrichOne(job: Job): Promise<boolean> {
  const kind = job.kind || 'vocab';
  if (kind === 'book') {
    const result = await lookupSettledResult(job.lemma);
    if (!result) {
      if (job.repair) {
        repairHadNetworkFailure = true;
        repairAttempted.delete(jobKey(job.lemma, 'book'));
      }
      return false;
    }
    const settled = lookupSettled(result);
    if (!settled) {
      if (job.repair) {
        repairHadNetworkFailure = true;
        repairAttempted.delete(jobKey(job.lemma, 'book'));
      }
      return false;
    }
    const payload = payloadFromDictionaryResult(result);
    if (payload?.definition && !isCorruptedVocabDefinition(payload)) {
      const updated = await cacheBookWordMeaning(
        job.lemma,
        { definition: payload.definition, reading: payload.reading, partOfSpeech: payload.partOfSpeech },
        { replace: true },
      );
      if (updated) {
        console.log('Repaired book word definition', { lemma: job.lemma });
        notifyVocabUpdated({ id: `wb:${keyOf(job.lemma)}`, lemma: job.lemma });
      }
    }
    return true;
  }

  const existing = await vocabStore.findByLemma(job.lemma, job.sourceLang);
  if (!existing) return true;
  const hasDef = !!(existing.definition && existing.definition.trim());
  const hasReading = !!(existing.reading && existing.reading.trim());
  if (hasDef && hasReading && !job.refresh) return true;

  const lang = normLang(existing.sourceLang || job.sourceLang) || undefined;
  const result = await lookupSettledResult(job.lemma, lang);
  const settled = lookupSettled(result);
  if (job.repair && !settled) {
    repairHadNetworkFailure = true;
    repairAttempted.delete(jobKey(job.lemma, 'vocab', job.sourceLang));
    return false;
  }
  const filled = await applyDictionaryResultToNotebook(result, job.lemma);
  if (filled && filled.definition && filled.definition.trim()) {
    console.log(job.repair ? 'Repaired notebook row' : 'Filled notebook row', { lemma: filled.lemma, ipa: !!filled.reading });
    return true;
  }
  const still = await vocabStore.findByLemma(job.lemma, lang);
  if (hasDef) return true;
  return !!(still && still.definition && still.definition.trim());
}

async function pump(): Promise<void> {
  if (pumping) return;
  pumping = true;
  let ranRepair = false;
  try {
    while (queue.length) {
      const job = queue.shift();
      if (!job) break;
      const kind = job.kind || 'vocab';
      const qk = jobKey(job.lemma, kind, job.sourceLang);
      queued.delete(qk);
      if (job.repair) {
        ranRepair = true;
        repairInFlight = true;
      }
      let ok = false;
      try {
        ok = await enrichOne(job);
      } catch (err) {
        if (job.repair) {
          repairHadNetworkFailure = true;
          repairAttempted.delete(qk);
        }
        console.warn('Background notebook lookup failed', { lemma: job.lemma, sourceLang: job.sourceLang, err: String(err) });
      } finally {
        if (job.repair) repairInFlight = false;
      }
      if (!ok && !job.repair) {
        if (job.attempts + 1 < MAX_ATTEMPTS) {
          job.attempts += 1;
          const wait = backoffMs(job.attempts);
          console.log('Retry notebook fill later', { lemma: job.lemma, sourceLang: job.sourceLang, attempt: job.attempts, wait });
          scheduleJob(job, wait);
        } else {
          exhausted.add(qk);
        }
      }
      if (queue.length) await sleep(BETWEEN_JOBS_MS);
    }
  } finally {
    pumping = false;
    if (queue.length) void pump();
    else if (ranRepair && !repairHadNetworkFailure) void scanCorruptedForRepair();
  }
}

let ipaScanDone = false;

/**
 * One-time throttled background repair pass (gated by `sync_state` `'definitions-repaired-v3'`)
 * that re-enriches corrupted/GCIDE-only `vocab` and `book_words` rows in small batches once online.
 */
export async function scanCorruptedForRepair(): Promise<void> {
  if (repairRunning || repairInFlight || queue.some((j) => j.repair)) return;
  repairRunning = true;
  try {
    await vocabStore.ensureVocabReady();
    const db = getVocabDb();
    const done = await db.queryOne(`SELECT value FROM sync_state WHERE key = ?`, [REPAIR_STATE_KEY]);
    if (done) return;
    const corruptedVocab = (await listCorruptedVocab(100_000)).filter(
      (r) => r.lemma && r.lemma.trim().length <= 80 && !repairAttempted.has(jobKey(r.lemma, 'vocab', r.sourceLang)),
    );
    const corruptedBooks = (await listCorruptedBookWords(100_000)).filter(
      (r) => r.lemma && r.lemma.trim().length <= 80 && !repairAttempted.has(jobKey(r.lemma, 'book')),
    );
    const batch: Array<{ lemma: string; sourceLang?: string; kind: 'vocab' | 'book' }> = [];
    for (const r of corruptedVocab) {
      if (batch.length >= REPAIR_BATCH) break;
      batch.push({ lemma: r.lemma.trim(), sourceLang: normLang(r.sourceLang) || undefined, kind: 'vocab' });
    }
    for (const r of corruptedBooks) {
      if (batch.length >= REPAIR_BATCH) break;
      batch.push({ lemma: r.lemma.trim(), kind: 'book' });
    }
    if (!batch.length) {
      if (!repairHadNetworkFailure) {
        await db.runWrite(`INSERT OR REPLACE INTO sync_state (key, value) VALUES (?, ?)`, [REPAIR_STATE_KEY, String(Date.now())]);
      }
      return;
    }
    repairHadNetworkFailure = false;
    for (const item of batch) {
      const qk = jobKey(item.lemma, item.kind, item.sourceLang);
      repairAttempted.add(qk);
      if (queued.has(qk)) continue;
      queued.add(qk);
      queue.push({ lemma: item.lemma, sourceLang: item.sourceLang, attempts: 0, refresh: true, kind: item.kind, repair: true });
    }
    void pump();
  } catch (err) {
    console.warn('Corrupted-definition repair scan skipped', { err: String(err) });
  } finally {
    repairRunning = false;
  }
}

export async function scanEmptyVocabForEnrich(): Promise<void> {
  try {
    const rows = await vocabStore.listEmptyDefinitions(80);
    for (const row of rows) {
      if (!exhausted.has(jobKey(row.lemma, 'vocab', row.sourceLang))) enqueueVocabEnrich(row.lemma, 0, row.sourceLang);
    }
    if (!ipaScanDone) {
      ipaScanDone = true;
      const missingIpa = await vocabStore.listEmptyReadings(80);
      for (const row of missingIpa) {
        if (!exhausted.has(jobKey(row.lemma, 'vocab', row.sourceLang))) enqueueVocabEnrich(row.lemma, 0, row.sourceLang);
      }
    }
    await scanCorruptedForRepair();
  } catch (err) {
    console.warn('Empty-notebook scan skipped', { err: String(err) });
  }
}

export function startVocabEnricher(): void {
  if (started) return;
  started = true;
  void scanEmptyVocabForEnrich();
  scanTimer = setInterval(() => {
    void scanEmptyVocabForEnrich();
  }, SCAN_MS);
  if (typeof scanTimer.unref === 'function') scanTimer.unref();
}
