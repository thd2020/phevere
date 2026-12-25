/**
 * Optional sync account for Phevere: signs in via Auth0 (including LINUX DO Connect) to sync
 * saved words and word-book subscriptions across devices. Platform code supplies storage and the
 * sign-in transport (a loopback port on desktop, the system browser and an app link on mobile);
 * everything else is shared.
 */

import {
  HolarkyAccount,
  HolarkyAccountError,
  type HolarkyEntitlements,
  type HolarkyRole,
  type HolarkyUser,
  type KeyValueStorage,
} from './holarky-account';
import type { HttpClient } from './http';
import { t, type MessageKey } from './i18n/runtime';
import { onVocabChanged } from './vocab-store';
import { syncVocab, type VocabSyncResult } from './vocab-sync';
import { syncWordbooks } from './wordbook-sync';
import { PROGRESS_SYNC_NAMESPACE, syncProgress } from './progress-sync';

/**
 * Sync account endpoints and public Auth0 client ids (not secrets).
 */
export const HOLARKY_ACCOUNT = {
  domain: 'pyridoxeer.us.auth0.com',
  audience: 'https://api.holarky.app',
  clientIds: { desktop: 'AciQpYMD0MGdadmLcCOPNlhUt1cCsJjN', mobile: 'HsHtoivEQhzTJjmJPSRNQ5MxkreUhiqO' },
  /** Auth0 custom OAuth2 connection name for LINUX DO Connect (https://connect.linux.do/). */
  linuxDoConnection: 'linuxdo',
  /**
   * Deployed sync API origin. Empty turns sign-in off in this build. Desktop overrides it with
   * PHEVERE_ACCOUNT_API, mobile with VITE_PHEVERE_ACCOUNT_API at build time. See docs/ACCOUNT.md.
   */
  apiBase: 'https://holarky-api.thdfreelancer.workers.dev',
};

/** The Holarky API address to use, or null when sign-in is not configured. */
export function resolveAccountApi(override?: string | null): string | null {
  const raw = String(override || HOLARKY_ACCOUNT.apiBase || '').trim();
  if (!raw) return null;
  try {
    const u = new URL(raw);
    if (u.protocol !== 'https:' && u.hostname !== 'localhost' && u.hostname !== '127.0.0.1') return null;
    return u.origin;
  } catch {
    return null;
  }
}

/**
 * fetch() on top of core's HttpClient, so account calls go through the same transport as
 * lookups (node-fetch on desktop, the native bridge on mobile).
 */
export function httpClientFetch(http: HttpClient): typeof fetch {
  return (async (input: RequestInfo | URL, init?: RequestInit) => {
    const headers: Record<string, string> = {};
    new Headers(init?.headers).forEach((value, key) => {
      headers[key] = value;
    });
    const res = await http.requestText(String(input), {
      method: init?.method || 'GET',
      headers,
      body: typeof init?.body === 'string' ? init.body : undefined,
      timeoutMs: 20_000,
    });
    const empty = res.status === 204 || res.status === 205 || res.status === 304;
    return new Response(empty ? null : res.text, { status: res.status, headers: { 'content-type': 'application/json' } });
  }) as typeof fetch;
}

export interface AccountState {
  /** False when this build has no account server address. */
  configured: boolean;
  user: HolarkyUser | null;
  signingIn: boolean;
  linking?: boolean;
  unlinking?: string | null;
  syncing: boolean;
  lastSyncAt: number | null;
  lastError: string | null;
  /** Account role from the sync server, when present. */
  role?: HolarkyRole;
}

export interface AccountControllerOptions {
  account: HolarkyAccount | null;
  /** Keeps the last sync time across restarts. */
  meta: KeyValueStorage;
  onState: (state: AccountState) => void;
  /** After a sync that changed local rows, so the notebook view can reload. */
  onNotebookChanged?: (result: VocabSyncResult) => void;
  log?: (message: string, detail?: unknown) => void;
  /** Delay between a local edit and the sync it triggers. */
  editDelayMs?: number;
  /** Background sync interval while signed in. */
  periodMs?: number;
}

const META_LAST_SYNC = 'phevere.account.lastSyncAt';

/** Signed-in state, sign-out and automatic notebook sync. */
export class AccountController {
  private readonly opts: AccountControllerOptions;
  private state: AccountState;
  private editTimer: ReturnType<typeof setTimeout> | null = null;
  private periodTimer: ReturnType<typeof setInterval> | null = null;
  private unsubscribers: (() => void)[] = [];
  private syncAgain = false;
  private syncPromise: Promise<void> | null = null;
  private disposed = false;

  constructor(opts: AccountControllerOptions) {
    this.opts = opts;
    this.state = { configured: !!opts.account, user: null, signingIn: false, linking: false, unlinking: null, syncing: false, lastSyncAt: null, lastError: null };
  }

  get account(): HolarkyAccount | null {
    return this.opts.account;
  }

  getState(): AccountState {
    return { ...this.state };
  }

  private set(patch: Partial<AccountState>): void {
    this.state = { ...this.state, ...patch };
    this.opts.onState(this.getState());
  }

  async init(): Promise<void> {
    const account = this.opts.account;
    if (!account) {
      this.opts.onState(this.getState());
      return;
    }
    const last = Number(await this.opts.meta.get(META_LAST_SYNC));
    const user = await account.getUser();
    this.set({ user, role: user?.role, lastSyncAt: last > 0 ? last : null });
    // A revoked or expired sign-in clears the session inside the client; reflect it here.
    this.unsubscribers.push(
      account.onChange((next) => this.set({ user: next, ...(next ? (next.role ? { role: next.role } : {}) : { role: undefined }) })),
    );
    this.unsubscribers.push(
      onVocabChanged((reason) => {
        if (reason !== 'remote') this.requestSync();
      }),
    );
    const period = this.opts.periodMs ?? 15 * 60 * 1000;
    this.periodTimer = setInterval(() => void this.syncNow(), period);
    (this.periodTimer as { unref?: () => void }).unref?.();
    if (this.state.user) {
      void account
        .refreshUser()
        .then((fresh) => this.set({ user: fresh, role: fresh.role ?? this.state.role }))
        .catch((err) => this.opts.log?.('account profile refresh failed', String(err)))
        .finally(() => void this.syncNow());
    }
  }

  dispose(): void {
    this.disposed = true;
    this.syncAgain = false;
    if (this.editTimer) {
      clearTimeout(this.editTimer);
      this.editTimer = null;
    }
    if (this.periodTimer) {
      clearInterval(this.periodTimer);
      this.periodTimer = null;
    }
    for (const off of this.unsubscribers) off();
    this.unsubscribers = [];
  }

  /** Runs a platform sign-in (it ends with account.completeSignIn), refreshes canonical profile, then syncs. */
  async signIn(run: (account: HolarkyAccount) => Promise<unknown>): Promise<void> {
    const account = this.opts.account;
    if (!account || this.state.signingIn) return;
    this.set({ signingIn: true, lastError: null });
    try {
      await run(account);
      // Resolve canonical account id, role and linked sign-in methods immediately so linked
      // secondary logins (e.g. LINUX DO linked to Google) land on the unified profile before sync.
      const fresh = await account.refreshUser().catch((): HolarkyUser | null => null);
      const user = fresh ?? (await account.getUser());
      this.set({ user, role: user?.role });
    } catch (err) {
      this.opts.log?.('account sign-in failed', String(err));
      this.set({ lastError: describeError(err, 'settings.account.error.signIn') });
    } finally {
      this.set({ signingIn: false });
    }
    if (this.state.user) await this.syncNow();
  }

  /** Marks an in-progress sign-in or link flow as abandoned (the person closed the browser). */
  cancelSignIn(): void {
    if (this.state.signingIn || this.state.linking) this.set({ signingIn: false, linking: false });
  }

  /** Runs a secondary browser sign-in (ends with account.completeLinkSignIn), then syncs merged records. */
  async linkIdentity(run: (account: HolarkyAccount) => Promise<unknown>): Promise<void> {
    const account = this.opts.account;
    if (!account || !this.state.user || this.state.linking || this.state.signingIn) return;
    this.set({ linking: true, lastError: null });
    let ok = false;
    try {
      await run(account);
      const user = await account.getUser();
      this.set({ user, role: user?.role });
      ok = true;
    } catch (err) {
      this.opts.log?.('account link failed', String(err));
      this.set({ lastError: describeError(err, 'settings.account.error.linkFailed') });
    } finally {
      this.set({ linking: false });
    }
    if (ok && this.state.user) await this.syncNow();
  }

  /** Unlinks another sign-in method from the current account. */
  async unlinkIdentity(identityId: string): Promise<boolean> {
    const account = this.opts.account;
    if (!account || !this.state.user || this.state.unlinking || this.state.linking) return false;
    this.set({ unlinking: identityId, lastError: null });
    try {
      const user = await account.unlinkIdentity(identityId);
      this.set({ user, role: user.role });
      return true;
    } catch (err) {
      this.opts.log?.('account unlink failed', String(err));
      this.set({ lastError: describeError(err, 'settings.account.error.unlinkFailed') });
      return false;
    } finally {
      this.set({ unlinking: null });
    }
  }

  async signOut(): Promise<void> {
    const account = this.opts.account;
    if (!account) return;
    await account.signOut();
    this.set({ user: null, lastError: null, role: undefined });
  }

  /**
   * Deletes the sync account everywhere (sign-in, profile, synced notebook) after confirmation.
   * The notebook on this device stays. Returns false, with state.lastError set, on failure.
   */
  async deleteAccount(confirmEmail: string): Promise<boolean> {
    const account = this.opts.account;
    if (!account || !this.state.user) return false;
    try {
      await account.deleteAccount(confirmEmail.trim());
      await this.opts.meta.remove(META_LAST_SYNC);
      this.set({ user: null, lastSyncAt: null, lastError: null, role: undefined });
      return true;
    } catch (err) {
      this.opts.log?.('account deletion failed', String(err));
      const code = err instanceof HolarkyAccountError ? err.code : '';
      this.set({
        lastError: code === 'confirm_email_mismatch' ? t('settings.account.error.emailMismatch') : describeError(err, 'settings.account.error.notDeleted'),
      });
      return false;
    }
  }

  /** Schedules a sync shortly after a local notebook edit; queues a follow-up if a sync is already running. */
  requestSync(delayMs = this.opts.editDelayMs ?? 5000): void {
    if (!this.state.user || this.disposed) return;
    if (this.state.syncing) {
      this.syncAgain = true;
      return;
    }
    if (this.editTimer) clearTimeout(this.editTimer);
    this.editTimer = setTimeout(() => {
      this.editTimer = null;
      void this.syncNow();
    }, delayMs);
    (this.editTimer as { unref?: () => void }).unref?.();
  }

  private syncProgressIfAllowed(account: HolarkyAccount): Promise<number> {
    return syncProgressForAccount(
      account,
      this.opts.log,
      (ent) => {
        if (ent.role) this.set({ role: ent.role });
      },
    );
  }

  /**
   * Cancels any pending debounce timer and runs an immediate sync, bounded by `timeoutMs`, so app
   * shutdown (e.g. Electron's `before-quit`) flushes newly graded answers before exiting.
   */
  async flushSync(timeoutMs = 3000): Promise<void> {
    if (!this.opts.account || !this.state.user || this.disposed) return;
    if (this.editTimer) {
      clearTimeout(this.editTimer);
      this.editTimer = null;
    }
    const work = this.syncNow();
    if (!(timeoutMs > 0)) {
      await work;
      return;
    }
    let timer: ReturnType<typeof setTimeout> | null = null;
    try {
      await Promise.race([
        work,
        new Promise<void>((resolve) => {
          timer = setTimeout(resolve, timeoutMs);
          (timer as { unref?: () => void }).unref?.();
        }),
      ]);
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  /** Syncs now. Never throws: failures land in state.lastError. Queues one follow-up if triggered mid-sync. */
  syncNow(): Promise<void> {
    const account = this.opts.account;
    if (!account || !this.state.user || this.disposed) return Promise.resolve();
    if (this.state.syncing) {
      this.syncAgain = true;
      return this.syncPromise ?? Promise.resolve();
    }
    if (this.editTimer) {
      clearTimeout(this.editTimer);
      this.editTimer = null;
    }
    const run = (async () => {
      this.set({ syncing: true });
      try {
        do {
          this.syncAgain = false;
          try {
            const isNotFound = (err: unknown): boolean => (err as { status?: unknown })?.status === 404;
            const result = await syncVocab(account);
            // Word book subscriptions travel in their own namespace. A server that does not know it yet
            // (HTTP 404) must not stop the notebook from syncing, but real failures surface in lastError.
            let books = { pushed: 0, received: 0 };
            let progress = 0;
            let partialErr: unknown = null;
            try {
              books = await syncWordbooks(account);
            } catch (err) {
              if (isNotFound(err)) {
                this.opts.log?.('word book sync unsupported', String(err));
              } else {
                this.opts.log?.('word book sync failed', String(err));
                partialErr = err;
              }
            }
            // Normal user accounts sync saved words and word-book subscriptions only; learning progress
            // stays local unless the server explicitly enables progress sync for the account.
            if (!partialErr || (partialErr as { code?: unknown })?.code !== 'signed_out') {
              try {
                progress = await this.syncProgressIfAllowed(account);
              } catch (err) {
                this.opts.log?.('progress sync failed', String(err));
                if (!partialErr) partialErr = err;
              }
            }
            if (result.received || result.merged || books.received || progress) this.opts.onNotebookChanged?.(result);
            if (partialErr) throw partialErr;
            await this.opts.meta.set(META_LAST_SYNC, String(result.at));
            this.set({ lastSyncAt: result.at, lastError: null });
          } catch (err) {
            this.opts.log?.('notebook sync failed', String(err));
            const signedOut =
              (err instanceof HolarkyAccountError && err.code === 'signed_out') ||
              (err as { code?: unknown })?.code === 'signed_out';
            this.set({ lastError: signedOut ? t('settings.account.error.signedOut') : describeError(err, 'settings.account.error.syncFailed') });
            if (signedOut) this.set({ user: null, role: undefined });
            this.syncAgain = false;
            break;
          }
        } while (this.syncAgain && this.state.user && !this.disposed);
      } finally {
        this.syncPromise = null;
        this.set({ syncing: false });
      }
    })();
    this.syncPromise = run;
    return run;
  }
}

export type ProgressSyncCapable = Pick<HolarkyAccount, 'getUser' | 'sync' | 'getEntitlements'>;

/**
 * Checks whether the server enables progress sync for this account and, if so, syncs answer
 * history. Returns how many answers (plus any remote goal update) arrived from other devices.
 * Normal user accounts keep learning progress local.
 */
export async function syncProgressForAccount(
  account: ProgressSyncCapable,
  log?: (message: string, detail?: unknown) => void,
  onEntitlements?: (ent: HolarkyEntitlements) => void,
): Promise<number> {
  let access = false;
  try {
    const ent = await account.getEntitlements();
    onEntitlements?.(ent);
    const col = ent.collections?.[PROGRESS_SYNC_NAMESPACE];
    access = !!(ent.allTiers || col?.access);
  } catch (err) {
    if ((err as { status?: unknown })?.status === 404) return 0;
    log?.('entitlements check failed', String(err));
    throw err;
  }
  if (!access) return 0;
  const res = await syncProgress(account);
  if (res.status !== 'synced') return 0;
  return res.received + (res.goalChanged ? 1 : 0);
}

/** The error line the account panel shows, in the interface language at the time of the error. */
function describeError(err: unknown, fallbackKey: MessageKey): string {
  const fallback = t(fallbackKey);
  if (err instanceof HolarkyAccountError) {
    if (err.code === 'access_denied') return t('settings.account.error.cancelled');
    if (err.status >= 500) return t('settings.account.error.server');
    return t('settings.account.error.withCode', { message: fallback, code: err.code });
  }
  const msg = err instanceof Error ? err.message : String(err);
  if (/network|fetch|timed? ?out|ECONN|ENOTFOUND|Request failed/i.test(msg)) {
    return t('settings.account.error.unreachable');
  }
  return msg ? t('settings.account.error.withDetail', { message: fallback, detail: msg }) : fallback;
}
