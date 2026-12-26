/**
 * Word book storage: which books the learner subscribed to, and review progress on book words.
 *
 * My words stay in `vocab`, untouched. A word book is a fixed list shipped with the app
 * (`wordbooks.ts`), so only two things are stored per learner:
 *
 * - `wordbook_subs`: one row per book ever subscribed, with its daily goal for new words.
 *   Unsubscribing clears `active` rather than deleting the row, so the change syncs like any
 *   other edit and resubscribing keeps the goal.
 * - `book_words`: FSRS progress, keyed by the lowercase headword, for book words that are not in
 *   My words. A word saved to My words is scheduled on its `vocab` row instead, and its book
 *   progress moves there when it is saved (`saveBookWord`). Progress belongs to the word, not
 *   to a book, so learning "ability" once counts in every book that lists it.
 *
 * The `definition`, `reading` and `part_of_speech` columns cache what a lookup returned, so a
 * quiz can show the meaning; they stay on this device and do not change `updated_at`.
 *
 * A learner can also make a book (`user_books`), usually from a source in the Words tab: a title,
 * the source it came from, and its headwords in order. It is subscribed like a shipped book and
 * its words keep their progress where every word does, so a made book holds no progress itself.
 */
import { getNewId, getVocabDb } from './runtime';
import { scheduleReview, type ReviewGrade, type ScheduleFields } from './review-schedule';
import { listAnswerHistory, logGradedAnswer, logKnownAnswer, replaySchedule, type AnswerDetails, type AnswerRecord } from './answer-history';
import { addVocab, ensureVocabReady, findByLemma, getVocab, notifyVocabChanged, rowToEntry, type VocabAddInput, type VocabEntry } from './vocab-store';
import { isCorruptedVocabDefinition } from './vocab-payload';
import { vocabLookupLang } from './vocab-lang';
import { t } from './i18n/runtime';

export interface WordbookSub {
  bookId: string;
  dailyNew: number;
  active: boolean;
  createdAt: number;
  updatedAt: number;
}

export interface BookWordProgress extends ScheduleFields {
  lemma: string;
  /** Marked "already know it": never asked as a new word. */
  known: boolean;
  definition?: string;
  reading?: string;
  partOfSpeech?: string;
  /** First review, which is when the word was started. */
  createdAt?: number;
  updatedAt: number;
}

export interface BookWordMeaning {
  definition?: string;
  reading?: string;
  partOfSpeech?: string;
}

export const DEFAULT_DAILY_NEW = 10;

export function bookWordKey(lemma: string): string {
  return String(lemma || '').trim().toLowerCase();
}

const num = (v: unknown): number | undefined => (v == null || v === '' || !Number.isFinite(Number(v)) ? undefined : Number(v));
const text = (v: unknown): string | undefined => (v == null || v === '' ? undefined : String(v));

export function rowToSub(row: Record<string, unknown>): WordbookSub {
  return {
    bookId: String(row.book_id),
    dailyNew: num(row.daily_new) ?? DEFAULT_DAILY_NEW,
    active: Number(row.active) !== 0,
    createdAt: num(row.created_at) ?? 0,
    updatedAt: num(row.updated_at) ?? 0,
  };
}

export function rowToBookWord(row: Record<string, unknown>): BookWordProgress {
  return {
    lemma: String(row.lemma),
    known: Number(row.known) === 1,
    reviewDue: num(row.review_due) ?? null,
    reviewInterval: num(row.review_interval) ?? null,
    ease: num(row.ease) ?? null,
    reps: num(row.reps) ?? null,
    stability: num(row.stability) ?? null,
    difficulty: num(row.difficulty) ?? null,
    state: num(row.state) ?? null,
    lapses: num(row.lapses) ?? null,
    lastReview: num(row.last_review) ?? null,
    learningSteps: num(row.learning_steps) ?? null,
    definition: text(row.definition),
    reading: text(row.reading),
    partOfSpeech: text(row.part_of_speech),
    createdAt: num(row.created_at),
    updatedAt: num(row.updated_at) ?? 0,
  };
}

/* ------------------------------------------------------------ subscriptions */

export async function listWordbookSubs(includeInactive = false): Promise<WordbookSub[]> {
  await ensureVocabReady();
  const rows = await getVocabDb().queryAll(
    `SELECT * FROM wordbook_subs ${includeInactive ? '' : 'WHERE active = 1'} ORDER BY created_at ASC`,
  );
  return rows.map(rowToSub);
}

async function upsertSub(bookId: string, patch: { dailyNew?: number; active?: boolean }, now: number): Promise<WordbookSub> {
  await ensureVocabReady();
  const db = getVocabDb();
  const row = await db.queryOne(`SELECT * FROM wordbook_subs WHERE book_id = ?`, [bookId]);
  const prev = row ? rowToSub(row) : null;
  const next: WordbookSub = {
    bookId,
    dailyNew: Math.max(0, Math.round(patch.dailyNew ?? prev?.dailyNew ?? DEFAULT_DAILY_NEW)),
    active: patch.active ?? prev?.active ?? true,
    createdAt: prev?.createdAt || now,
    updatedAt: now,
  };
  await writeSub(next);
  notifyVocabChanged();
  return next;
}

export async function writeSub(s: WordbookSub): Promise<void> {
  await getVocabDb().runWrite(
    `INSERT OR REPLACE INTO wordbook_subs (book_id, daily_new, active, created_at, updated_at) VALUES (?, ?, ?, ?, ?)`,
    [s.bookId, s.dailyNew, s.active ? 1 : 0, s.createdAt, s.updatedAt],
  );
}

export function subscribeWordbook(bookId: string, dailyNew?: number, now = Date.now()): Promise<WordbookSub> {
  return upsertSub(bookId, { active: true, dailyNew }, now);
}

export function unsubscribeWordbook(bookId: string, now = Date.now()): Promise<WordbookSub> {
  return upsertSub(bookId, { active: false }, now);
}

export function setWordbookGoal(bookId: string, dailyNew: number, now = Date.now()): Promise<WordbookSub> {
  return upsertSub(bookId, { dailyNew }, now);
}

/* ---------------------------------------------------------------- progress */

export async function listBookProgress(): Promise<BookWordProgress[]> {
  await ensureVocabReady();
  return (await getVocabDb().queryAll(`SELECT * FROM book_words`)).map(rowToBookWord);
}

async function getBookWord(key: string): Promise<BookWordProgress | null> {
  const row = await getVocabDb().queryOne(`SELECT * FROM book_words WHERE lemma = ?`, [key]);
  return row ? rowToBookWord(row) : null;
}

/** Writes the progress fields; the cached meaning on an existing row is kept. */
export async function writeBookWord(p: BookWordProgress): Promise<void> {
  const db = getVocabDb();
  const n = (v: unknown) => num(v) ?? null;
  await db.runWrite(
    `INSERT INTO book_words (lemma, known, review_due, review_interval, ease, reps, stability, difficulty, state, lapses, last_review, learning_steps,
       definition, reading, part_of_speech, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(lemma) DO UPDATE SET known = excluded.known, review_due = excluded.review_due, review_interval = excluded.review_interval,
       ease = excluded.ease, reps = excluded.reps, stability = excluded.stability, difficulty = excluded.difficulty, state = excluded.state,
       lapses = excluded.lapses, last_review = excluded.last_review, learning_steps = excluded.learning_steps,
       definition = COALESCE(excluded.definition, book_words.definition), reading = COALESCE(excluded.reading, book_words.reading),
       part_of_speech = COALESCE(excluded.part_of_speech, book_words.part_of_speech),
       created_at = COALESCE(book_words.created_at, excluded.created_at), updated_at = excluded.updated_at`,
    [
      bookWordKey(p.lemma),
      p.known ? 1 : 0,
      n(p.reviewDue),
      n(p.reviewInterval) ?? 0,
      n(p.ease) ?? 2.5,
      n(p.reps) ?? 0,
      n(p.stability),
      n(p.difficulty),
      n(p.state),
      n(p.lapses) ?? 0,
      n(p.lastReview),
      n(p.learningSteps) ?? 0,
      p.definition || null,
      p.reading || null,
      p.partOfSpeech || null,
      n(p.createdAt),
      p.updatedAt,
    ],
  );
}

/**
 * One review of a book word that is not in My words, scheduled with FSRS like a saved word and
 * recorded in the answer history.
 */
export async function reviewBookWord(lemma: string, grade: ReviewGrade, now = Date.now(), details: AnswerDetails = {}): Promise<BookWordProgress> {
  await ensureVocabReady();
  const key = bookWordKey(lemma);
  const prev = (await getBookWord(key)) || { lemma: key, known: false, updatedAt: 0 };
  const before = { ...prev, createdAt: prev.createdAt ?? now };
  const next = scheduleReview(before, grade, now);
  await writeBookWord({ ...prev, ...next, lemma: key, createdAt: prev.createdAt ?? now, updatedAt: now });
  await logGradedAnswer(key, grade, now, before, details);
  notifyVocabChanged();
  return (await getBookWord(key))!;
}

/** "Already know it" (or undo): a known word is never offered as a new word. Recorded in the history. */
export async function setBookWordKnown(lemma: string, known: boolean, now = Date.now(), bookId: string | null = null): Promise<BookWordProgress> {
  await ensureVocabReady();
  const key = bookWordKey(lemma);
  const prev = (await getBookWord(key)) || { lemma: key, known: false, updatedAt: 0 };
  // Marking a word known does not start it, so it does not count against today's new words.
  await writeBookWord({ ...prev, lemma: key, known, updatedAt: now });
  await logKnownAnswer(key, known, now, bookId);
  notifyVocabChanged();
  return (await getBookWord(key))!;
}

const SCHEDULE_KEYS = [
  'reviewDue',
  'reviewInterval',
  'ease',
  'reps',
  'stability',
  'difficulty',
  'state',
  'lapses',
  'lastReview',
  'learningSteps',
] as const;

function sameSchedule(a: ScheduleFields, b: ScheduleFields): boolean {
  for (const k of SCHEDULE_KEYS) {
    const x = num(a[k]) ?? null;
    const y = num(b[k]) ?? null;
    if (x === y) continue;
    if (x == null || y == null || Math.abs(x - y) > 1e-9) return false;
  }
  return true;
}

export interface RebuildScheduleOptions {
  /** Target a specific vocab row id (e.g., a newly synced homograph row). */
  vocabId?: string;
  /** Prefer the vocab row matching this headword language. */
  sourceLang?: string;
  /** Suppress per-word notifyVocabChanged when the caller batches notifications. */
  silent?: boolean;
}

/**
 * Rebuilds a word's schedule from its answer history (`replaySchedule`) and writes it where the
 * word lives: its My words row when saved, otherwise its `book_words` row. Matches homographs
 * cleanly by `vocabId` / history `wordId` / `sourceLang` and updates by `id`, never blindly
 * overwriting another language's entry. Notifies listeners when a row actually changes. Returns
 * true when it modified a row.
 */
/** True when an entry is in the default language of its spelling (English for Latin headwords). */
function isDefaultLangRow(e: { lemma: string; sourceLang?: string | null }): boolean {
  return !vocabLookupLang({ lemma: e.lemma, sourceLang: e.sourceLang || undefined });
}

async function applyVocabSchedule(
  key: string,
  saved: VocabEntry,
  scopedRecords: AnswerRecord[],
): Promise<boolean> {
  if (!scopedRecords.length) return false;
  const db = getVocabDb();
  const { schedule: s, known } = replaySchedule(scopedRecords);
  let modified = false;
  if (s && !sameSchedule(saved, s)) {
    await db.runWrite(
      `UPDATE vocab SET review_due = ?, review_interval = ?, ease = ?, reps = ?, stability = ?, difficulty = ?, state = ?, lapses = ?,
       last_review = ?, learning_steps = ? WHERE id = ?`,
      [s.reviewDue, s.reviewInterval, s.ease, s.reps, s.stability, s.difficulty, s.state, s.lapses, s.lastReview, s.learningSteps, saved.id],
    );
    modified = true;
  }
  // "Already know it" is kept on the book row even for a saved word (default-language wordbooks only).
  if (isDefaultLangRow(saved)) {
    const prev = await getBookWord(key);
    if (prev && prev.known !== known) {
      await writeBookWord({ ...prev, known });
      modified = true;
    } else if (!prev && known) {
      await writeBookWord({ lemma: key, known: true, updatedAt: 0 });
      modified = true;
    }
  }
  return modified;
}

async function applyBookSchedule(key: string, records: AnswerRecord[]): Promise<boolean> {
  if (!records.length) return false;
  const { schedule: s, known, startedAt } = replaySchedule(records);
  const prev = await getBookWord(key);
  const sched = s ?? { reviewDue: null, reviewInterval: 0, ease: 2.5, reps: 0, stability: null, difficulty: null, state: null, lapses: 0, lastReview: null, learningSteps: 0 };
  const nextStarted = startedAt ?? prev?.createdAt;
  const changed =
    !prev ||
    !sameSchedule(prev, sched) ||
    prev.known !== known ||
    (prev.createdAt ?? null) !== (nextStarted ?? null);
  if (!changed) return false;
  await writeBookWord({ ...(prev || { lemma: key, known: false, updatedAt: 0 }), ...sched, lemma: key, known, createdAt: nextStarted, updatedAt: prev?.updatedAt ?? 0 });
  return true;
}

export async function rebuildWordSchedule(
  lemma: string,
  history?: AnswerRecord[],
  opts: RebuildScheduleOptions = {},
): Promise<boolean> {
  await ensureVocabReady();
  const key = bookWordKey(lemma);
  const records = history ?? (await listAnswerHistory({ lemma: key }));
  if (!records.length) return false;
  const db = getVocabDb();

  // Explicit single-row target (e.g. a newly synced homograph vocab row).
  if (opts.vocabId) {
    const byId = await getVocab(opts.vocabId);
    if (!byId || bookWordKey(byId.lemma) !== key) return false;
    const scoped = records.filter((r) => r.wordId === byId.id || (!r.wordId && isDefaultLangRow(byId)));
    const modified = await applyVocabSchedule(key, byId, scoped);
    if (modified && !opts.silent) notifyVocabChanged('remote');
    return modified;
  }

  if (opts.sourceLang) {
    const byLang = await findByLemma(key, opts.sourceLang);
    if (byLang) {
      const scoped = records.filter((r) => r.wordId === byLang.id || (!r.wordId && isDefaultLangRow(byLang)));
      const modified = await applyVocabSchedule(key, byLang, scoped);
      if (modified && !opts.silent) notifyVocabChanged('remote');
      return modified;
    }
    if (!isDefaultLangRow({ lemma: key, sourceLang: opts.sourceLang })) return false;
    const unscoped = records.filter((r) => !r.wordId);
    const modified = await applyBookSchedule(key, unscoped);
    if (modified && !opts.silent) notifyVocabChanged('remote');
    return modified;
  }

  // General rebuild: update EVERY homograph vocab row matching this spelling independently,
  // and rebuild book_words when unscoped book history has no default-language vocab row.
  const rows = (await db.queryAll(`SELECT * FROM vocab WHERE lower(lemma) = ? ORDER BY id ASC`, [key])).map(rowToEntry);
  if (!rows.length) {
    const modified = await applyBookSchedule(key, records);
    if (modified && !opts.silent) notifyVocabChanged('remote');
    return modified;
  }

  const allIds = new Set(rows.map((r) => r.id));
  const defaultRow = rows.find((r) => isDefaultLangRow(r)) || null;
  let modified = false;
  for (const row of rows) {
    const scoped =
      row === defaultRow
        ? records.filter((r) => r.wordId === row.id || !r.wordId || !allIds.has(r.wordId))
        : records.filter((r) => r.wordId === row.id);
    if (await applyVocabSchedule(key, row, scoped)) modified = true;
  }
  if (!defaultRow) {
    const unscoped = records.filter((r) => !r.wordId);
    if (unscoped.length && (await applyBookSchedule(key, unscoped))) modified = true;
  }
  if (modified && !opts.silent) notifyVocabChanged('remote');
  return modified;
}

/**
 * Caches a lookup's meaning for quiz questions. Local only: `updated_at` is left alone.
 * Replaces an existing cached definition when `opts.replace` is true or when the stored definition
 * is empty or corrupted/stub; never downgrades a healthy cached definition to a stub.
 */
export async function cacheBookWordMeaning(
  lemma: string,
  meaning: BookWordMeaning,
  opts: { replace?: boolean } = {},
): Promise<boolean> {
  await ensureVocabReady();
  const key = bookWordKey(lemma);
  const nextDef = String(meaning.definition || '').trim() || undefined;
  const nextReading = String(meaning.reading || '').trim() || undefined;
  const nextPos = String(meaning.partOfSpeech || '').trim() || undefined;
  if (!key || (!nextDef && !nextReading)) return false;
  const prev = await getBookWord(key);
  const prevDef = String(prev?.definition || '').trim();
  const prevCorrupted = !prevDef || isCorruptedVocabDefinition({ definition: prevDef, partOfSpeech: prev?.partOfSpeech });
  const incomingCorrupted = !!nextDef && isCorruptedVocabDefinition({ definition: nextDef, partOfSpeech: nextPos });

  let finalDef: string | null = prevDef || null;
  let replacedDef = false;
  if (nextDef) {
    if (!prev || prevCorrupted) {
      if (!prevDef || !incomingCorrupted || opts.replace) {
        finalDef = nextDef;
        replacedDef = finalDef !== prevDef;
      }
    } else if (opts.replace && !incomingCorrupted) {
      finalDef = nextDef;
      replacedDef = finalDef !== prevDef;
    }
  }
  const finalReading = opts.replace || !prev?.reading ? nextReading || prev?.reading || null : prev?.reading || null;
  const finalPos = opts.replace || replacedDef || !prev?.partOfSpeech ? nextPos || prev?.partOfSpeech || null : prev?.partOfSpeech || null;

  if (
    prev &&
    finalDef === (prev.definition || null) &&
    finalReading === (prev.reading || null) &&
    finalPos === (prev.partOfSpeech || null)
  ) {
    return false;
  }

  await getVocabDb().runWrite(
    `INSERT INTO book_words (lemma, definition, reading, part_of_speech, updated_at) VALUES (?, ?, ?, ?, 0)
     ON CONFLICT(lemma) DO UPDATE SET definition = excluded.definition, reading = excluded.reading, part_of_speech = excluded.part_of_speech`,
    [key, finalDef, finalReading, finalPos],
  );
  return true;
}

/** Cached book-word rows whose stored definition is a stub, cross-reference, or obsolete-first gloss. */
export async function listCorruptedBookWords(limit = 80): Promise<BookWordProgress[]> {
  await ensureVocabReady();
  const rows = await getVocabDb().queryAll(
    `SELECT * FROM book_words WHERE IFNULL(TRIM(definition), '') != '' ORDER BY updated_at DESC`,
  );
  const out: BookWordProgress[] = [];
  for (const row of rows) {
    const entry = rowToBookWord(row);
    if (isCorruptedVocabDefinition({ definition: entry.definition })) {
      out.push(entry);
      if (out.length >= limit) break;
    }
  }
  return out;
}

/**
 * Saves a book word to My words. The cached meaning fills the new row, and progress made in a
 * book moves onto the `vocab` row when that row has not been reviewed yet, so the word keeps
 * its schedule.
 */
export async function saveBookWord(lemma: string, payload: Partial<VocabAddInput> = {}): Promise<VocabEntry> {
  await ensureVocabReady();
  const targetLemma = payload.lemma || lemma;
  const key = bookWordKey(targetLemma);
  const book = isDefaultLangRow({ lemma: targetLemma, sourceLang: payload.sourceLang }) ? await getBookWord(key) : null;
  const entry = await addVocab({
    ...payload,
    lemma: targetLemma,
    definition: payload.definition || book?.definition,
    reading: payload.reading || book?.reading,
    partOfSpeech: payload.partOfSpeech || book?.partOfSpeech,
  });
  if (book && Number(book.reps) > 0 && !(Number(entry.reps) > 0) && entry.lastReview == null) {
    await getVocabDb().runWrite(
      `UPDATE vocab SET review_due = ?, review_interval = ?, ease = ?, reps = ?, stability = ?, difficulty = ?, state = ?, lapses = ?,
       last_review = ?, learning_steps = ? WHERE id = ?`,
      [
        book.reviewDue ?? null,
        book.reviewInterval ?? 0,
        book.ease ?? 2.5,
        book.reps ?? 0,
        book.stability ?? null,
        book.difficulty ?? null,
        book.state ?? null,
        book.lapses ?? 0,
        book.lastReview ?? null,
        book.learningSteps ?? 0,
        entry.id,
      ],
    );
    notifyVocabChanged();
    return (await getVocab(entry.id)) || entry;
  }
  return entry;
}

/* ------------------------------------------------------------ made books */

/** Ids of books the learner made start with this, so they never clash with shipped ones. */
export const USER_BOOK_PREFIX = 'mine-';

export interface UserBook {
  bookId: string;
  title: string;
  /** Headwords in order, each once. */
  words: string[];
  /** The source it was made from ("doc:geb.pdf", "site:en.wikipedia.org"). */
  source?: string;
  deleted: boolean;
  createdAt: number;
  updatedAt: number;
}

export function isUserBookId(id: string): boolean {
  return String(id || '').startsWith(USER_BOOK_PREFIX);
}

/** Headwords once each, in order, trimmed. */
export function uniqueWords(words: Iterable<string>): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const w of words) {
    const t = String(w || '').trim().replace(/\s+/g, ' ');
    const k = bookWordKey(t);
    if (!k || seen.has(k)) continue;
    seen.add(k);
    out.push(t);
  }
  return out;
}

export function rowToUserBook(row: Record<string, unknown>): UserBook {
  let words: string[] = [];
  try {
    const parsed = JSON.parse(String(row.words || '[]'));
    if (Array.isArray(parsed)) words = uniqueWords(parsed.map(String));
  } catch {
    /* an unreadable list is an empty book */
  }
  return {
    bookId: String(row.book_id),
    title: String(row.title || ''),
    words,
    source: text(row.source),
    deleted: Number(row.deleted) === 1,
    createdAt: num(row.created_at) ?? 0,
    updatedAt: num(row.updated_at) ?? 0,
  };
}

export async function writeUserBook(b: UserBook): Promise<void> {
  await getVocabDb().runWrite(
    `INSERT OR REPLACE INTO user_books (book_id, title, words, source, deleted, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)`,
    [b.bookId, b.title, JSON.stringify(uniqueWords(b.words)), b.source || null, b.deleted ? 1 : 0, b.createdAt, b.updatedAt],
  );
}

export async function listUserBooks(includeDeleted = false): Promise<UserBook[]> {
  await ensureVocabReady();
  const rows = await getVocabDb().queryAll(`SELECT * FROM user_books ${includeDeleted ? '' : 'WHERE deleted = 0'} ORDER BY created_at ASC`);
  return rows.map(rowToUserBook);
}

async function getUserBook(bookId: string): Promise<UserBook | null> {
  const row = await getVocabDb().queryOne(`SELECT * FROM user_books WHERE book_id = ?`, [bookId]);
  return row ? rowToUserBook(row) : null;
}

/** Makes a book and subscribes to it, so it shows in the Words tab with its progress. */
export async function createUserBook(title: string, words: string[], source?: string, now = Date.now()): Promise<UserBook> {
  await ensureVocabReady();
  const book: UserBook = {
    bookId: `${USER_BOOK_PREFIX}${getNewId()}`,
    title: String(title || '').trim().slice(0, 80) || t('notebook.books.myBook'),
    words: uniqueWords(words),
    source,
    deleted: false,
    createdAt: now,
    updatedAt: now,
  };
  await writeUserBook(book);
  await upsertSub(book.bookId, { active: true }, now);
  return book;
}

async function editUserBook(bookId: string, edit: (b: UserBook) => Partial<UserBook>, now: number): Promise<UserBook | null> {
  await ensureVocabReady();
  const prev = await getUserBook(bookId);
  if (!prev || prev.deleted) return null;
  const next = { ...prev, ...edit(prev), updatedAt: now };
  await writeUserBook(next);
  notifyVocabChanged();
  return next;
}

export function renameUserBook(bookId: string, title: string, now = Date.now()): Promise<UserBook | null> {
  const t = String(title || '').trim().slice(0, 80);
  return editUserBook(bookId, (b) => ({ title: t || b.title }), now);
}

/** Adds words at the end; words already in the book stay where they are. */
export function addUserBookWords(bookId: string, words: string[], now = Date.now()): Promise<UserBook | null> {
  return editUserBook(bookId, (b) => ({ words: uniqueWords([...b.words, ...words]) }), now);
}

export function removeUserBookWord(bookId: string, word: string, now = Date.now()): Promise<UserBook | null> {
  const k = bookWordKey(word);
  return editUserBook(bookId, (b) => ({ words: b.words.filter((w) => bookWordKey(w) !== k) }), now);
}

/** Deletes a made book: marked deleted (so the deletion syncs) and unsubscribed. Its words keep their progress. */
export async function deleteUserBook(bookId: string, now = Date.now()): Promise<void> {
  await ensureVocabReady();
  const prev = await getUserBook(bookId);
  if (prev) await writeUserBook({ ...prev, deleted: true, updatedAt: now });
  await upsertSub(bookId, { active: false }, now);
}
