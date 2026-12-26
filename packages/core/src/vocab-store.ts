/**
 * Vocabulary notebook — Anki-light local saves for retrospect.
 * AI card enrichment is optional later (note field reserved).
 */

import { getDeviceName, getNewId, getVocabDb } from './runtime';
import { normalizeVocabLemma } from './vocab-lemma';
import { vocabHeadwordLang } from './vocab-lang';
import { scheduleReview, type ReviewGrade } from './review-schedule';
import { sourceContextFromJson, sourceContextToJson, type SourceContext } from './source-context';
import { logGradedAnswer, type AnswerDetails } from './answer-history';
import { isStubOrCrossRefGloss } from './lookup-policy';
import { isCorruptedVocabDefinition } from './vocab-payload';

export type VocabChangeReason = 'local' | 'remote';
type VocabChangeListener = (reason: VocabChangeReason) => void;
const changeListeners = new Set<VocabChangeListener>();

/** Called after any local notebook edit or remote progress rebuild. Returns an unsubscribe. */
export function onVocabChanged(listener: VocabChangeListener): () => void {
  changeListeners.add(listener);
  return () => changeListeners.delete(listener);
}

/** Word book edits (wordbook-store.ts) and progress rebuilds use the same signal, so they sync and repaint too. */
export function notifyVocabChanged(reason: VocabChangeReason = 'local'): void {
  notifyChanged(reason);
}

function notifyChanged(reason: VocabChangeReason = 'local'): void {
  for (const listener of changeListeners) {
    try {
      listener(reason);
    } catch {
      /* a listener must not break a save */
    }
  }
}

export interface VocabEntry {
  id: string;
  lemma: string;
  reading?: string;
  definition?: string;
  partOfSpeech?: string;
  sourceLang?: string;
  targetLang?: string;
  sources?: string[];
  note?: string;
  tags?: string[];
  createdAt: number;
  updatedAt: number;
  reviewDue?: number;
  reviewInterval?: number;
  ease?: number;
  reps?: number;
  /** FSRS memory state (see review-schedule.ts). Absent on rows an older app wrote. */
  stability?: number;
  difficulty?: number;
  state?: number;
  lapses?: number;
  lastReview?: number;
  learningSteps?: number;
  /** The device the word was first saved on. */
  device?: string;
  /** Where the word was first saved: app, page or document, page number, sentence. */
  context?: SourceContext;
}

export interface VocabAddInput {
  lemma: string;
  reading?: string;
  definition?: string;
  partOfSpeech?: string;
  sourceLang?: string;
  targetLang?: string;
  sources?: string[];
  note?: string;
  tags?: string[];
  /** Kept only when the word has no context yet; a later save never replaces it. */
  context?: SourceContext | null;
  /** When the word was first saved, and on which device; set by an import, used only for a new row. */
  createdAt?: number;
  device?: string;
  /**
   * Set by the save button: the word goes through the lookup's form check first, so "geese"
   * tapped before the page has turned to goose is saved as goose. Imports leave it unset.
   */
  resolveForm?: boolean;
}

type HeadwordResolver = (word: string, lang: string) => Promise<string>;
let headwordResolver: HeadwordResolver | null = null;
/** Returns the word the saved row was folded into, if it was. */
type SaveHook = (entry: VocabEntry) => Promise<string | null>;
let saveHook: SaveHook | null = null;

/** Registered by dictionary.ts: the word a lookup of `word` opens ("goose" for "geese"). */
export function registerHeadwordResolver(fn: HeadwordResolver): void {
  headwordResolver = fn;
}

/** Registered by vocab-sync.ts: folds a word saved as a form of a saved word into it. */
export function registerSaveHook(fn: SaveHook): void {
  saveHook = fn;
}

/** The word to save: the one the lookup opens, when the input asks for it and the check answers. */
async function headwordFor(input: VocabAddInput): Promise<VocabAddInput> {
  if (!input.resolveForm || !headwordResolver) return input;
  const lang = String(input.sourceLang || 'en').toLowerCase().split('-')[0];
  const word = String(input.lemma || '').trim();
  if (lang !== 'en' || !word || /\s/.test(word)) return input;
  const target = await headwordResolver(word, lang).catch(() => word);
  if (!target || target.toLowerCase() === word.toLowerCase()) return input;
  // The form's IPA is not the lemma's, and "plural of goose" / GCIDE stubs are not a meaning; the lemma's fill in.
  const meaning = String(input.definition || '')
    .split('\n')
    .filter(
      (l) =>
        l.trim() &&
        !isStubOrCrossRefGloss(l) &&
        !/^(?:(?:simple|the)\s+)?(?:plural|past|present|third-person|comparative|superlative|alternative|misspelling)\b[^.]*\bof\s+\S+\.?$/i.test(l.trim()),
    )
    .join('\n');
  return { ...input, lemma: target, reading: undefined, definition: meaning || undefined };
}

async function afterSave(entry: VocabEntry): Promise<VocabEntry> {
  if (!saveHook) return entry;
  // The fold waits its turn behind a running sync; the save does not wait for it longer than this.
  const fold = saveHook(entry).catch((err): null => {
    console.warn('[vocab] fold after save skipped', err);
    return null;
  });
  const into = await Promise.race([fold, new Promise<null>((r) => setTimeout(() => r(null), 1500))]);
  return (await getVocab(entry.id)) || (typeof into === 'string' ? await findByLemma(into, entry.sourceLang) : null) || entry;
}

export function rowToEntry(row: Record<string, unknown>): VocabEntry {
  return {
    id: String(row.id),
    lemma: String(row.lemma || ''),
    reading: row.reading ? String(row.reading) : undefined,
    definition: row.definition ? String(row.definition) : undefined,
    partOfSpeech: row.part_of_speech ? String(row.part_of_speech) : undefined,
    sourceLang: row.source_lang ? String(row.source_lang) : undefined,
    targetLang: row.target_lang ? String(row.target_lang) : undefined,
    sources: row.sources ? JSON.parse(String(row.sources)) : undefined,
    note: row.note ? String(row.note) : undefined,
    tags: row.tags ? JSON.parse(String(row.tags)) : undefined,
    createdAt: Number(row.created_at) || 0,
    updatedAt: Number(row.updated_at) || 0,
    reviewDue: row.review_due != null ? Number(row.review_due) : undefined,
    reviewInterval: row.review_interval != null ? Number(row.review_interval) : undefined,
    ease: row.ease != null ? Number(row.ease) : undefined,
    reps: row.reps != null ? Number(row.reps) : undefined,
    stability: row.stability != null ? Number(row.stability) : undefined,
    difficulty: row.difficulty != null ? Number(row.difficulty) : undefined,
    state: row.state != null ? Number(row.state) : undefined,
    lapses: row.lapses != null ? Number(row.lapses) : undefined,
    lastReview: row.last_review != null ? Number(row.last_review) : undefined,
    learningSteps: row.learning_steps != null ? Number(row.learning_steps) : undefined,
    device: row.device ? String(row.device) : undefined,
    context: sourceContextFromJson(row.context),
  };
}

export async function ensureVocabReady(): Promise<void> {
  const db = getVocabDb();
  try {
    await db.ready();
  } catch (error) {
    const detail = db.initError() || (error instanceof Error ? error.message : String(error));
    throw new Error(`Notebook database unavailable: ${detail}`);
  }
}

export async function addVocab(raw: VocabAddInput): Promise<VocabEntry> {
  await ensureVocabReady();
  const db = getVocabDb();
  const input = await headwordFor(raw);
  const lemma = normalizeVocabLemma(input.lemma || '', { pos: input.partOfSpeech, lang: input.sourceLang });
  if (!lemma) throw new Error('lemma required');

  // "give" saved from the Danish entry is a word of its own beside the English "give".
  const existing = await rowFor(lemma, input.sourceLang);
  const now = Date.now();

  if (existing) {
    const id = String(existing.id);
    const fillingDef = !String(existing.definition || '').trim() && !!String(input.definition || '').trim();
    await db.runWrite(
      `UPDATE vocab SET lemma = ?, definition = COALESCE(NULLIF(definition, ''), NULLIF(?, ''), definition),
       part_of_speech = CASE WHEN ? = 1 AND NULLIF(?, '') IS NOT NULL THEN ? ELSE COALESCE(NULLIF(part_of_speech, ''), NULLIF(?, ''), part_of_speech) END,
       sources = COALESCE(NULLIF(sources, ''), NULLIF(?, ''), sources),
       note = COALESCE(NULLIF(note, ''), NULLIF(?, ''), note),
       reading = COALESCE(NULLIF(reading, ''), NULLIF(?, ''), reading),
       source_lang = COALESCE(NULLIF(?, ''), source_lang),
       target_lang = COALESCE(NULLIF(?, ''), target_lang),
       context = COALESCE(NULLIF(context, ''), ?),
       updated_at = ? WHERE id = ?`,
      [
        lemma,
        input.definition || null,
        fillingDef ? 1 : 0,
        input.partOfSpeech || null,
        input.partOfSpeech || null,
        input.partOfSpeech || null,
        input.sources ? JSON.stringify(input.sources) : null,
        input.note || null,
        input.reading || null,
        input.sourceLang || null,
        input.targetLang || null,
        sourceContextToJson(input.context),
        now,
        id,
      ],
    );
    const updated = await getVocab(id);
    if (!updated) throw new Error('Failed to reload saved entry');
    notifyChanged();
    return raw.resolveForm ? afterSave(updated) : updated;
  }

  const id = getNewId();
  await db.runWrite(
    `INSERT INTO vocab (id, lemma, reading, definition, part_of_speech, source_lang, target_lang, sources, note, tags, created_at, updated_at, review_due, review_interval, ease, reps, device, context)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, 2.5, 0, ?, ?)`,
    [
      id,
      lemma,
      input.reading || null,
      input.definition || null,
      input.partOfSpeech || null,
      input.sourceLang || null,
      input.targetLang || null,
      input.sources ? JSON.stringify(input.sources) : null,
      input.note || null,
      input.tags ? JSON.stringify(input.tags) : null,
      input.createdAt && Number.isFinite(input.createdAt) ? input.createdAt : now,
      now,
      now,
      input.device || getDeviceName() || null,
      sourceContextToJson(input.context),
    ],
  );
  const created = await getVocab(id);
  if (!created) throw new Error('Failed to reload saved entry');
  notifyChanged();
  return raw.resolveForm ? afterSave(created) : created;
}

/** Fill notebook rows that were saved as lemma-only, or that still lack IPA. */
export async function fillEmptyDefinitions(
  lemmas: string[],
  input: Omit<VocabAddInput, 'lemma'> & { lemma?: string },
): Promise<VocabEntry | null> {
  const incomingDef = String(input.definition || '').trim();
  const incomingReading = String(input.reading || '').trim();
  if (!incomingDef && !incomingReading) return null;
  const seen = new Set<string>();
  for (const raw of lemmas) {
    const lemma = (raw || '').trim();
    if (!lemma) continue;
    const key = lemma.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    // The lookup's language only: an English entry never fills the saved Danish "give".
    const existing = await findByLemma(lemma, input.sourceLang);
    if (!existing) continue;
    const needsDef = !existing.definition || !existing.definition.trim();
    const needsReading = !existing.reading || !existing.reading.trim();
    if (!needsDef && !needsReading) continue;
    if (needsDef && !incomingDef && !needsReading) continue;
    if (!needsDef && needsReading && !incomingReading) continue;
    return addVocab({
      lemma: existing.lemma,
      reading: incomingReading || undefined,
      definition: incomingDef || undefined,
      partOfSpeech: input.partOfSpeech,
      sourceLang: input.sourceLang,
      targetLang: input.targetLang,
      sources: input.sources,
    });
  }
  return null;
}

/** Keyed premium dictionaries that only a configured device can query. */
const KEYED_PREMIUM_SOURCE = /oxford|collins|wordsapi|youdao/i;
/** Offline dictionary packs installed on a device (upgradable whenever modern online senses arrive). */
const OFFLINE_SOURCE = /wordnet|webster|gcide|cedict|freedict|jmdict|kengdic|offline/i;
/** Modern online dictionary sources whose definitions may upgrade offline/Webster-1913 rows. */
const MODERN_ONLINE_SOURCE = /free\s*dictionary|wiktionary|datamuse|kaikki|jisho|openrussian|oxford|collins|wordsapi|youdao/i;

/**
 * Brings a saved row up to date with a finished lookup of its word: the definition, its sources,
 * the pronunciations and the part of speech become the lookup's, so the row in Words says what the
 * lookup says. A row often gets its definition from an early result, before the slower
 * dictionaries answer, and `addVocab` never replaces one. The definition is always the
 * dictionaries' (the learner writes the note), the note and context stay, and a row that already
 * matches is not written. Healthy rows backed by keyed premium dictionaries (Oxford/Collins/
 * WordsAPI/Youdao) are kept when this lookup did not query them; offline / Webster 1913 (GCIDE)
 * rows and corrupted/stub rows are upgraded whenever modern online senses arrive. Returns the row
 * it changed.
 */
export async function refreshFromLookup(
  lemmas: string[],
  input: Omit<VocabAddInput, 'lemma'> & { lemma?: string },
): Promise<VocabEntry | null> {
  const definition = String(input.definition || '').trim();
  if (!definition) return null;
  const incomingSources = input.sources || [];
  const incomingCorrupted = isCorruptedVocabDefinition({ definition, sources: incomingSources });
  const incomingFirstLine = definition.split('\n').map((l) => l.trim()).find(Boolean) || '';
  const incomingIsStub = isStubOrCrossRefGloss(incomingFirstLine);
  const hasModernOnline = incomingSources.some((s) => MODERN_ONLINE_SOURCE.test(s));
  const seen = new Set<string>();
  for (const raw of lemmas) {
    const lemma = (raw || '').trim();
    if (!lemma || seen.has(lemma.toLowerCase())) continue;
    seen.add(lemma.toLowerCase());
    const existing = await findByLemma(lemma, input.sourceLang);
    if (!existing) continue;
    const existingCorrupted = isCorruptedVocabDefinition(existing);
    const existingSources = existing.sources || [];
    if (!existingCorrupted && incomingCorrupted) return null;
    if (existing.definition?.trim() && incomingIsStub) return null;
    if (!existingCorrupted) {
      if (existingSources.some((s) => KEYED_PREMIUM_SOURCE.test(s) && !incomingSources.includes(s))) return null;
      if (!hasModernOnline && existingSources.some((s) => OFFLINE_SOURCE.test(s) && !incomingSources.includes(s))) return null;
    }
    const reading = String(input.reading || '').trim() || existing.reading || '';
    const pos = input.partOfSpeech || existing.partOfSpeech || '';
    const sources = incomingSources.length ? incomingSources : existingSources;
    if (
      existing.definition === definition &&
      (existing.reading || '') === reading &&
      (existing.partOfSpeech || '') === pos &&
      JSON.stringify(existingSources) === JSON.stringify(sources)
    ) {
      return null;
    }
    await getVocabDb().runWrite(
      `UPDATE vocab SET definition = ?, reading = ?, part_of_speech = ?, sources = ?, updated_at = ? WHERE id = ?`,
      [definition, reading || null, pos || null, sources.length ? JSON.stringify(sources) : null, Date.now(), existing.id],
    );
    notifyChanged();
    return getVocab(existing.id);
  }
  return null;
}

/** Saved rows whose definition is empty, a stub/cross-ref/obsolete-first gloss, or Webster-1913-only. */
export async function listCorruptedVocab(limit = 80): Promise<VocabEntry[]> {
  await ensureVocabReady();
  const rows = await getVocabDb().queryAll(`SELECT * FROM vocab ORDER BY updated_at DESC`);
  const out: VocabEntry[] = [];
  for (const row of rows) {
    const entry = rowToEntry(row);
    if (isCorruptedVocabDefinition(entry)) {
      out.push(entry);
      if (out.length >= limit) break;
    }
  }
  return out;
}

export async function listEmptyDefinitions(limit = 80): Promise<VocabEntry[]> {
  await ensureVocabReady();
  const rows = await getVocabDb().queryAll(
    `SELECT * FROM vocab WHERE IFNULL(TRIM(definition), '') = '' ORDER BY updated_at DESC LIMIT ?`,
    [limit],
  );
  return rows.map(rowToEntry);
}

export async function listEmptyReadings(limit = 80): Promise<VocabEntry[]> {
  await ensureVocabReady();
  const rows = await getVocabDb().queryAll(
    `SELECT * FROM vocab WHERE IFNULL(TRIM(definition), '') != '' AND IFNULL(TRIM(reading), '') = '' ORDER BY updated_at DESC LIMIT ?`,
    [limit],
  );
  return rows.map(rowToEntry);
}

export async function getVocab(id: string): Promise<VocabEntry | null> {
  const row = await getVocabDb().queryOne(`SELECT * FROM vocab WHERE id = ?`, [id]);
  return row ? rowToEntry(row) : null;
}

/** A language code as rows keep it ("en" for "en-GB"); '' for none or "auto". */
function langKey(code?: string): string {
  const c = String(code || '').toLowerCase().split('-')[0].trim();
  return c && c !== 'auto' ? c : '';
}

/**
 * The newest row saved for `lemma`, in `lang` when one is given. A saved word is the word in one
 * language, as a phrasebook or a deck keeps it: the English "give" and the Danish "give" are two
 * rows. A row saved without a language counts as the language its letters suggest (English for
 * Latin script), as the Words language chips read it.
 */
async function rowFor(lemma: string, lang?: string): Promise<Record<string, unknown> | null> {
  const rows = await getVocabDb().queryAll(`SELECT * FROM vocab WHERE lower(lemma) = lower(?) ORDER BY updated_at DESC`, [lemma]);
  const want = langKey(lang);
  if (!want) return rows[0] || null;
  return rows.find((r) => vocabHeadwordLang({ lemma: String(r.lemma || ''), sourceLang: String(r.source_lang || '') }) === want) || null;
}

/** The saved word `lemma`, in `lang` when given ("give" in Danish is not the English "give"). */
export async function findByLemma(lemma: string, lang?: string): Promise<VocabEntry | null> {
  await ensureVocabReady();
  const q = (lemma || '').trim();
  if (!q) return null;
  const row = await rowFor(q, lang);
  return row ? rowToEntry(row) : null;
}

let lemmaMigration: (() => Promise<unknown>) | null = null;
let lemmaMigrationRun: Promise<unknown> | null = null;

/** Registered by vocab-sync: puts saved headwords in dictionary form once per launch. */
export function registerLemmaMigration(fn: () => Promise<unknown>): void {
  lemmaMigration = fn;
}

export async function listVocab(limit = 200): Promise<VocabEntry[]> {
  if (lemmaMigration && !lemmaMigrationRun) {
    lemmaMigrationRun = lemmaMigration().catch((err) => console.warn('[vocab] lemma normalization skipped', err));
  }
  if (lemmaMigrationRun) await lemmaMigrationRun;
  await ensureVocabReady();
  const rows = await getVocabDb().queryAll(`SELECT * FROM vocab ORDER BY updated_at DESC LIMIT ?`, [limit]);
  return rows.map(rowToEntry);
}

export async function removeVocab(id: string): Promise<boolean> {
  await ensureVocabReady();
  const db = getVocabDb();
  await db.runWrite(`DELETE FROM vocab WHERE id = ?`, [id]);
  // The tombstone carries the deletion to other devices (see vocab-sync.ts).
  await db.runWrite(`INSERT OR REPLACE INTO vocab_deleted (id, deleted_at) VALUES (?, ?)`, [id, Date.now()]);
  notifyChanged();
  return true;
}

/**
 * Records where a saved word was met, when the row has no context yet. Desktop capture finishes
 * after the save (it never holds up the pop-up), so it lands here. Returns the row when it changed.
 */
export async function setVocabContextIfEmpty(id: string, context: SourceContext | null | undefined, now = Date.now()): Promise<VocabEntry | null> {
  const json = sourceContextToJson(context);
  if (!json) return null;
  await ensureVocabReady();
  const db = getVocabDb();
  const row = await db.queryOne(`SELECT context FROM vocab WHERE id = ?`, [id]);
  if (!row || (row.context != null && String(row.context) !== '')) return null;
  await db.runWrite(`UPDATE vocab SET context = ?, updated_at = ? WHERE id = ?`, [json, now, id]);
  notifyChanged();
  return getVocab(id);
}

export async function updateVocabNote(id: string, note: string): Promise<VocabEntry | null> {
  await ensureVocabReady();
  await getVocabDb().runWrite(`UPDATE vocab SET note = ?, updated_at = ? WHERE id = ?`, [note, Date.now(), id]);
  notifyChanged();
  return getVocab(id);
}

/**
 * One review graded 1 Again, 2 Hard, 3 Good or 4 Easy, scheduled with FSRS and recorded in the
 * answer history with what the shell knows about the question (`details`).
 */
export async function reviewVocab(id: string, grade: ReviewGrade, now = Date.now(), details: AnswerDetails = {}): Promise<VocabEntry | null> {
  await ensureVocabReady();
  const db = getVocabDb();
  const row = await db.queryOne(`SELECT * FROM vocab WHERE id = ?`, [id]);
  if (!row) return null;
  const before = rowToEntry(row);
  const next = scheduleReview(before, grade, now);
  await db.runWrite(
    `UPDATE vocab SET review_due = ?, review_interval = ?, ease = ?, reps = ?, stability = ?, difficulty = ?, state = ?, lapses = ?,
     last_review = ?, learning_steps = ? WHERE id = ?`,
    [
      next.reviewDue,
      next.reviewInterval,
      next.ease,
      next.reps,
      next.stability,
      next.difficulty,
      next.state,
      next.lapses,
      next.lastReview,
      next.learningSteps,
      id,
    ],
  );
  await logGradedAnswer(before.lemma, grade, now, before, details, id);
  notifyChanged();
  return getVocab(id);
}
