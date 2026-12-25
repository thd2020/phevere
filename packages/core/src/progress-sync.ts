/**
 * Optional learning-progress sync ('phevere/progress'), only used when enabled by the sync server.
 *
 * Normal user accounts sync saved words and word-book subscriptions (vocab-sync.ts,
 * wordbook-sync.ts) without review progress: the server strips review fields from both. When
 * enabled for an account, progress travels as the answer history (answer-history.ts): each answer
 * is an append-only event `ev:<id>` that never changes once stored. After a pull, every word that
 * received answers from another device has its schedule rebuilt by replaying its merged history,
 * so all devices land on the same FSRS state.
 *
 * When the server declines progress sync (HTTP 402), answers stay on the device marked unsent.
 * When the server empties the collection, it sends `state:purged` as a deletion so local history
 * can be re-sent if progress sync is later enabled.
 */
import { isPlusRequired, PROGRESS_NAMESPACE, type ProgressRecord, type SyncChange, type SyncResult } from './holarky-account';
import { getVocabDb } from './runtime';
import { ensureVocabReady, notifyVocabChanged } from './vocab-store';
import { answerKey, insertAnswer, localLemma, rowToAnswer, skillFor, type AnswerKind, type AnswerRecord } from './answer-history';
import { rebuildWordSchedule } from './wordbook-store';
import type { ScheduleFields } from './review-schedule';

export const PROGRESS_SYNC_NAMESPACE = PROGRESS_NAMESPACE;
export const REVIEW_GOAL_RECORD_ID = 'state:reviewGoal';
const PAGE = 500;
const GOAL_KEY = 'progress.reviewGoal';
const GOAL_AT_KEY = 'progress.reviewGoalAt';
const GOAL_PUSHED_AT_KEY = 'progress.reviewGoalPushedAt';

/** The part of HolarkyAccount progress sync needs, so tests can pass a fake. */
export interface ProgressSyncAccount {
  getUser(): Promise<{ id: string } | null>;
  sync<T>(namespace: string, cursor: number, changes: SyncChange<T>[]): Promise<SyncResult<T>>;
}

export type ProgressSyncResult =
  | { status: 'synced'; pushed: number; received: number; rebuilt: number; goalChanged?: boolean; dailyGoal?: number }
  /** Progress sync is not enabled for this account. */
  | { status: 'plus_required'; keptUntil: number | null };

function clampGoal(goal: number): number | null {
  const n = Math.round(Number(goal));
  if (!Number.isFinite(n) || n < 1 || n > 999) return null;
  return n;
}

/** The event sent for one answer. Field names follow the server's ProgressEvent. */
export function answerToEvent(r: AnswerRecord): SyncChange<ProgressRecord> {
  const data: Record<string, unknown> = {
    lemma: r.lemma,
    reviewedAt: r.answeredAt,
    questionType: r.kind ?? 'unknown',
    correct: r.correct,
  };
  if (r.wordId) data.wordId = r.wordId;
  if (r.ms != null) data.responseMs = r.ms;
  if (r.grade != null) data.grade = r.grade;
  if (r.skill) data.skill = r.skill;
  if (r.bookId) data.bookId = r.bookId;
  if (r.device) data.device = r.device;
  if (r.prior) data.prior = r.prior;
  return { id: `ev:${r.id}`, updatedAt: r.answeredAt, deleted: false, data };
}

/** The answer an event describes, or null when it is not one this app understands. */
export function eventToAnswer(change: SyncChange<ProgressRecord>): AnswerRecord | null {
  if (!change.id.startsWith('ev:') || change.deleted || !change.data) return null;
  const e = change.data as Record<string, unknown>;
  const lemma = typeof e.lemma === 'string' ? answerKey(e.lemma) : '';
  const at = Number(e.reviewedAt);
  if (!lemma || !Number.isFinite(at) || at <= 0) return null;
  const kind = typeof e.questionType === 'string' && e.questionType !== 'unknown' ? (e.questionType as AnswerKind) : null;
  const grade = Number(e.grade);
  return {
    id: change.id.slice(3),
    lemma,
    wordId: typeof e.wordId === 'string' ? e.wordId : null,
    bookId: typeof e.bookId === 'string' ? e.bookId : null,
    answeredAt: at,
    kind,
    skill: skillFor(kind),
    correct: e.correct === true,
    ms: Number.isFinite(Number(e.responseMs)) && e.responseMs != null ? Number(e.responseMs) : null,
    grade: Number.isInteger(grade) && grade >= 1 && grade <= 4 ? (grade as 1 | 2 | 3 | 4) : null,
    device: typeof e.device === 'string' ? e.device : null,
    prior: e.prior && typeof e.prior === 'object' ? (e.prior as ScheduleFields) : null,
  };
}

async function readState(key: string): Promise<string | null> {
  const row = await getVocabDb().queryOne(`SELECT value FROM sync_state WHERE key = ?`, [key]);
  return row && row.value != null ? String(row.value) : null;
}

async function writeState(key: string, value: string): Promise<void> {
  await getVocabDb().runWrite(`INSERT OR REPLACE INTO sync_state (key, value) VALUES (?, ?)`, [key, value]);
}

/** The synced My words daily goal stored in `sync_state`, or null when never set/synced. */
export async function getSyncedReviewGoal(): Promise<{ goal: number; updatedAt: number } | null> {
  await ensureVocabReady();
  const rawGoal = await readState(GOAL_KEY);
  const rawAt = await readState(GOAL_AT_KEY);
  if (rawGoal == null) return null;
  const goal = clampGoal(Number(rawGoal));
  const updatedAt = Number(rawAt) || 0;
  if (goal == null || updatedAt <= 0) return null;
  return { goal, updatedAt };
}

/** Stores a local My words daily goal update and marks it for cross-device sync (`state:reviewGoal`). */
export async function setSyncedReviewGoal(goal: number, now = Date.now()): Promise<void> {
  await ensureVocabReady();
  const clean = clampGoal(goal);
  if (clean == null) return;
  const at = Number.isFinite(now) && now > 0 ? Math.floor(now) : Date.now();
  await writeState(GOAL_KEY, String(clean));
  await writeState(GOAL_AT_KEY, String(at));
  notifyVocabChanged();
}

let running: Promise<ProgressSyncResult> | null = null;

/** Runs one progress sync; concurrent calls share it. */
export function syncProgress(account: ProgressSyncAccount): Promise<ProgressSyncResult> {
  if (!running) {
    running = runSync(account).finally(() => {
      running = null;
    });
  }
  return running;
}

async function runSync(account: ProgressSyncAccount): Promise<ProgressSyncResult> {
  await ensureVocabReady();
  const db = getVocabDb();
  await db.refresh?.();
  const user = await account.getUser();
  if (!user) throw new Error('Not signed in');
  // Progress belongs to one account: a different account starts over and gets this device's answers.
  if ((await readState('progress.user')) !== user.id) {
    await writeState('progress.user', user.id);
    await writeState('progress.cursor', '0');
    await writeState(GOAL_PUSHED_AT_KEY, '0');
    await db.runWrite(`UPDATE answer_history SET synced = 0`);
  }
  let cursor = Number(await readState('progress.cursor')) || 0;
  let pushed = 0;
  let received = 0;
  let goalChanged = false;
  let appliedGoal: number | undefined;
  const touched = new Set<string>();
  try {
    for (let round = 0; round < 2; round++) {
      let purged = false;
      const outgoingAnswers = (await db.queryAll(`SELECT * FROM answer_history WHERE synced = 0 ORDER BY answered_at ASC, id ASC`)).map(rowToAnswer);
      const localGoal = await getSyncedReviewGoal();
      const pushedGoalAt = Number(await readState(GOAL_PUSHED_AT_KEY)) || 0;
      const goalToPush = localGoal && localGoal.updatedAt > pushedGoalAt ? localGoal : null;
      const outgoingChanges: Array<{ change: SyncChange<ProgressRecord>; answerId?: string; goalAt?: number }> = outgoingAnswers.map((r) => ({
        change: answerToEvent(r),
        answerId: r.id,
      }));
      if (goalToPush) {
        outgoingChanges.push({
          change: {
            id: REVIEW_GOAL_RECORD_ID,
            updatedAt: goalToPush.updatedAt,
            deleted: false,
            data: { dailyGoal: goalToPush.goal },
          },
          goalAt: goalToPush.updatedAt,
        });
      }
      let offset = 0;
      let more = true;
      while (more || offset < outgoingChanges.length) {
        const batch = outgoingChanges.slice(offset, offset + PAGE);
        const res = await account.sync<ProgressRecord>(
          PROGRESS_SYNC_NAMESPACE,
          cursor,
          batch.map((b) => b.change),
        );
        offset += PAGE;
        if (batch.length) {
          for (const item of batch) {
            if (item.answerId) await db.runWrite(`UPDATE answer_history SET synced = 1 WHERE id = ?`, [item.answerId]);
            if (item.goalAt != null) await writeState(GOAL_PUSHED_AT_KEY, String(item.goalAt));
          }
          pushed += batch.length;
        }
        for (const change of res.changes) {
          if (change.id === 'state:purged' && change.deleted) {
            purged = true;
            continue;
          }
          if (change.id === REVIEW_GOAL_RECORD_ID) {
            if (!change.deleted && change.data && typeof change.data === 'object') {
              const nextGoal = clampGoal(Number((change.data as Record<string, unknown>).dailyGoal));
              const curAt = Number(await readState(GOAL_AT_KEY)) || 0;
              const curGoal = Number(await readState(GOAL_KEY)) || 0;
              if (nextGoal != null && (change.updatedAt > curAt || (change.updatedAt === curAt && nextGoal !== curGoal))) {
                await writeState(GOAL_KEY, String(nextGoal));
                await writeState(GOAL_AT_KEY, String(change.updatedAt));
                await writeState(GOAL_PUSHED_AT_KEY, String(change.updatedAt));
                goalChanged = true;
                appliedGoal = nextGoal;
              }
            }
            continue;
          }
          const answer = eventToAnswer(change);
          // A device that has not folded "gleaned" into "glean" still sends the old headword.
          if (answer) answer.lemma = await localLemma(answer.lemma);
          if (answer && (await insertAnswer(answer, true))) {
            received += 1;
            touched.add(answer.lemma);
          }
        }
        cursor = res.cursor;
        await writeState('progress.cursor', String(cursor));
        more = res.more;
      }
      // The server emptied the collection (Plus had lapsed): send everything again, once.
      if (!purged) break;
      await writeState(GOAL_PUSHED_AT_KEY, '0');
      await db.runWrite(`UPDATE answer_history SET synced = 0`);
    }
  } catch (err) {
    // isPlusRequired checks the class; an error from another copy of the client has the code only.
    if (isPlusRequired(err) || (err as { code?: unknown })?.code === 'plus_required') {
      const details = ((err as { details?: unknown }).details || {}) as { keptUntil?: unknown };
      const kept = Number(details.keptUntil);
      return { status: 'plus_required', keptUntil: Number.isFinite(kept) && kept > 0 ? kept : null };
    }
    throw err;
  }
  let rebuilt = 0;
  for (const lemma of touched) if (await rebuildWordSchedule(lemma, undefined, { silent: true })) rebuilt += 1;
  if (rebuilt > 0 || received > 0 || goalChanged) notifyVocabChanged('remote');
  return {
    status: 'synced',
    pushed,
    received,
    rebuilt,
    ...(goalChanged ? { goalChanged: true, dailyGoal: appliedGoal } : {}),
  };
}
