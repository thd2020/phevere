import {
  AccountController,
  HolarkyAccount,
  HOLARKY_ACCOUNT,
  HolarkyAccountError,
  browserStorage,
  getHttp,
  httpClientFetch,
  resolveAccountApi,
  t,
  type AccountState,
} from '@phevere/core';
import { hasNativeBridge, nativeCall } from './native';

/** Registered for the phevere mobile app in Auth0; Android and iOS route it back to the app. */
const REDIRECT_URI = 'com.phevere.app:/oauth/callback';
const SIGN_IN_TIMEOUT_MS = 10 * 60 * 1000;

let controller: AccountController | null = null;
let cancelPending: (() => void) | null = null;

export function initAccount(hooks: { onState: (state: AccountState) => void; onNotebookChanged: () => void }): void {
  const apiBase = resolveAccountApi(import.meta.env.VITE_PHEVERE_ACCOUNT_API as string | undefined);
  const storage = browserStorage();
  const account = apiBase
    ? new HolarkyAccount({
        domain: HOLARKY_ACCOUNT.domain,
        audience: HOLARKY_ACCOUNT.audience,
        clientId: HOLARKY_ACCOUNT.clientIds.mobile,
        apiBase,
        redirectUri: REDIRECT_URI,
        storage,
        // The native HTTP bridge, like lookups: no WebView CORS or mixed-content limits.
        fetch: httpClientFetch(getHttp()),
      })
    : null;
  controller = new AccountController({
    account,
    meta: storage,
    onState: hooks.onState,
    onNotebookChanged: () => hooks.onNotebookChanged(),
    log: (message, detail) => console.warn('[account]', message, detail),
  });
  void controller.init().then(() => resumeSignIn());
}

/** Android may restart the app while the browser is open; finish that sign-in on launch. */
async function resumeSignIn(): Promise<void> {
  const account = controller?.account;
  if (!account || !hasNativeBridge()) return;
  try {
    const res = await nativeCall<{ url?: string | null }>('takeAuthCallback', {});
    if (res.url && (await account.isLinkCallback(res.url))) {
      await controller!.linkIdentity((a) => a.completeLinkSignIn(res.url!));
    } else if (res.url && (await account.isSignInCallback(res.url))) {
      await controller!.signIn((a) => a.completeSignIn(res.url!));
    }
  } catch {
    /* older native shell without the method */
  }
}

export function getAccountState(): AccountState | null {
  return controller ? controller.getState() : null;
}

async function runNativeAuth(url: string): Promise<string> {
  if (!hasNativeBridge()) throw new Error(t('mobile.account.signInNeedsApp'));
  const cancelled = new Promise<never>((_, reject) => {
    cancelPending = () => reject(new HolarkyAccountError('access_denied', 0));
  });
  try {
    const res = await Promise.race([
      nativeCall<{ url?: string }>('openAuth', { url }, SIGN_IN_TIMEOUT_MS),
      cancelled,
    ]);
    if (!res.url) throw new Error(t('mobile.account.signInUnfinished'));
    return res.url;
  } catch (err) {
    // iOS reports a closed sign-in sheet as "cancelled".
    if (err instanceof Error && err.message === 'cancelled') throw new HolarkyAccountError('access_denied', 0);
    throw err;
  } finally {
    cancelPending = null;
  }
}

export function signIn(connection?: string): Promise<void> {
  if (!controller) return Promise.resolve();
  return controller.signIn(async (account) => {
    // Always pass prompt='login' so Auth0 shows the login/provider picker instead of silently
    // reusing a lingering browser SSO cookie from an earlier provider (e.g. LINUX DO).
    const url = await account.beginSignIn(connection ? { connection, prompt: 'login' } : { prompt: 'login' });
    const callbackUrl = await runNativeAuth(url);
    await account.completeSignIn(callbackUrl);
  });
}

export function linkIdentity(connection?: string): Promise<void> {
  if (!controller) return Promise.resolve();
  return controller.linkIdentity(async (account) => {
    const url = await account.beginLinkSignIn(connection ? { connection } : {});
    const callbackUrl = await runNativeAuth(url);
    await account.completeLinkSignIn(callbackUrl);
  });
}

export function unlinkIdentity(identityId: string): Promise<boolean> {
  return controller ? controller.unlinkIdentity(identityId) : Promise.resolve(false);
}

export function cancelSignIn(): void {
  cancelPending?.();
  controller?.cancelSignIn();
}

export function signOut(): Promise<void> {
  return controller ? controller.signOut() : Promise.resolve();
}

export function deleteAccount(confirmEmail: string): Promise<boolean> {
  return controller ? controller.deleteAccount(confirmEmail) : Promise.resolve(false);
}

export function syncNow(): Promise<void> {
  return controller ? controller.syncNow() : Promise.resolve();
}

/** Coming back to the app: pick up edits made on other devices. */
export function syncSoon(): void {
  controller?.requestSync(1000);
}

/** Going to the background: flush pending reviews before the OS suspends the WebView. */
export function flushSync(timeoutMs = 3000): Promise<void> {
  return controller ? controller.flushSync(timeoutMs) : Promise.resolve();
}
