# Account and notebook sync

Recent changes (2026-12-04): added direct sign-in with LINUX DO Connect alongside email/password and Google, forced `prompt=login` on browser sign-in so signing out lets you pick another provider instead of reusing the last Auth0 browser cookie, added linking and unlinking multiple sign-in providers (Google, email/password, LINUX DO) under one account, and trimmed all paid-tier notices from the app and docs. Normal accounts sync saved words and word-book subscriptions only; learning progress stays on each device.

Recent changes (2026-10-30): the account moved out of Settings. On the desktop it is a button in the main window's title bar, left of the gear, that opens a popover; on the phone it is a button at the end of the app bar that opens a bottom sheet. The button shows the account icon when signed out and the user's initial when signed in.

Phevere supports optional sign-in to sync your notebook between every desktop and phone signed in to the same account. Lookups never wait on the account or the network; without an account Phevere works completely offline and locally.

Identity runs on Auth0 (OAuth 2.0 authorization code with PKCE): people can sign in with email and password, Google, or [LINUX DO Connect](https://connect.linux.do/). Profiles and notebook records are stored by the sync API at `https://holarky-api.thdfreelancer.workers.dev`.

## Where the code is

| Piece | File |
|---|---|
| OAuth 2.0 + sync client | `packages/core/src/holarky-account.ts` |
| Signed-in state, automatic sync, account settings | `packages/core/src/account.ts` |
| Notebook sync | `packages/core/src/vocab-sync.ts` |
| Word-book subscriptions | `packages/core/src/wordbook-sync.ts` |
| Account button and panel markup (both platforms) | `packages/core/src/account-view.ts` |
| Desktop: session file, browser sign-in | `src/services/account.ts`, IPC in `src/index.ts`, `accountAPI` in `src/preload.ts` |
| Desktop: title-bar button and popover | `wireAccountMenu` in `src/renderer.ts`, `#accountSlot` and `#accountMenu` in `src/index.html` |
| Mobile: session, sign-in | `apps/mobile/src/platform/account.ts` |
| Mobile: app-bar button and bottom sheet | `appBarHtml` in `apps/mobile/src/views.ts`, `accountOpen` in `apps/mobile/src/app.ts` |
| Android callback | intent filter on `MainActivity` (`AndroidManifest.xml`), `openAuth` / `takeAuthCallback` in `BridgeRouter.java` |
| iOS callback | `openAuth` in `PhevereViewController.swift` (`ASWebAuthenticationSession`) |
| Tests | `scripts/test-vocab-sync.js`, `scripts/test-review.js` |

## Account settings

`HOLARKY_ACCOUNT` in `packages/core/src/account.ts` holds the Auth0 tenant, API audience, public client ids, `linuxDoConnection` (`'linuxdo'`), and `apiBase` (`https://holarky-api.thdfreelancer.workers.dev`). Set `apiBase` to an empty string to build Phevere with sign-in off, which hides the account button.

To use another API address without editing the file:

- **Desktop:** start Phevere with `PHEVERE_ACCOUNT_API=<address>`.
- **Mobile:** build with `VITE_PHEVERE_ACCOUNT_API=<address> npm run mobile:build`.

Addresses must be `https://`, except `localhost` and `127.0.0.1` for development.

## How signing in works

- **Desktop** (native Auth0 client): Phevere listens on the first free of ports 47231, 47232 and 47233 on `127.0.0.1` (all three are registered), opens the sign-in page in the default browser with `prompt=login` (so signing out and signing back in always lets you choose Google, email/password, or another account rather than silently reusing the browser's Auth0 cookie), and the browser returns to `http://127.0.0.1:<port>/callback`. Clicking **Sign in with LINUX DO** passes `connection=linuxdo` so Auth0 jumps directly to LINUX DO Connect. While signed in, the account panel lists your linked sign-in methods and lets you link another provider (merging synced words, subscriptions, and entitlements into one account) or unlink a secondary provider. If all three ports are busy, sign-in says so. The session is saved in `userData/holarky-account.json`, encrypted with Electron `safeStorage`; where the OS offers no encryption (some Linux setups without a keyring) it is saved unencrypted with owner-only permissions, and the log says so. Sign-in gives up after 5 minutes; Cancel stops it sooner.
- **Android** (native mobile Auth0 client): the sign-in page opens in the browser and returns to `com.phevere.app:/oauth/callback`, which `MainActivity` receives. If Android restarted Phevere meanwhile, the page picks the result up on launch (`takeAuthCallback`).
- **iOS** (same client id): the sign-in page opens in an `ASWebAuthenticationSession` sheet, which hands back the `com.phevere.app:` address directly.

The mobile session is kept in the WebView's local storage under `holarky-account:*`.

## How the notebook syncs

Normal accounts sync saved words (`phevere/vocab`) and word-book subscriptions (`phevere/wordbooks`), without review progress. Learning progress stays on each device because storing and syncing per-answer review history consumes far more server storage and compute resources than saved word lists; you can still move full progress between devices with `.pvbook` export and import ([`BOOK_FORMAT.md`](BOOK_FORMAT.md)).

| Collection | Records | Synced for normal accounts |
|---|---|---|
| `phevere/vocab` | one per saved word, without review fields | yes |
| `phevere/wordbooks` | `sub:<book>`, a subscription and its daily goal | yes |

The server strips review fields (due date, interval, ease, repetitions and FSRS memory state) from `phevere/vocab` and `phevere/wordbooks` on the way in and out, and Phevere does not send them. When a word record comes back, the device keeps the local schedule it already has for that row. When another device folds a duplicate row into a different id, the deleted row's schedule moves to the surviving row, so `mergeDuplicateLemmas` never loses local progress either.

Each notebook row is sent as a record `{ id, updatedAt, deleted, data }` to the `phevere/vocab` collection.

- **Push:** rows and deletions changed since the last push. Deleting a word leaves a tombstone in the `vocab_deleted` table so the deletion reaches other devices.
- **Pull:** everything the server has after this device's cursor, in pages of 500. A remote record replaces the local row unless the local row is newer; on a tie the server's copy wins, so devices converge.
- **The same word saved on two devices** gets two ids. After each pull, rows with the same lemma (ignoring case) fold into the row with the smallest id: text fields keep the newest non-empty value, sources and tags are combined, and the local review progress comes from the most-reviewed row. The other rows become tombstones. Every device folds the same way.
- **When:** after sign-in, at startup, 5 seconds after a notebook edit, every 15 minutes, when the phone app comes back to the foreground, and on Sync now.
- **Sync state** (cursor, last push time, which account it belongs to) is in the `sync_state` table. Signing in with a different account starts over and adds this device's notebook to that account. Signing out keeps the notebook on the device.
- **Delete account** (in the account panel) asks you to type your account email (or account name when signed in through an email-less provider such as LINUX DO), then removes the account everywhere: the Auth0 sign-in, the profile and the synced notebook. The notebook on the device stays.

## Testing locally

1. Run the sync API locally on `http://localhost:8787`. It checks tokens against the Auth0 tenant, so sign-in works as in production.
2. Sync logic, two simulated devices: `node scripts/test-vocab-sync.js` (in-memory server), or against a running API with an access token for a test user with an empty notebook: `PHEVERE_SYNC_TEST_API=http://127.0.0.1:8787 PHEVERE_SYNC_TEST_TOKEN=<token> node scripts/test-vocab-sync.js`.
3. Desktop end to end: `PHEVERE_ACCOUNT_API=http://localhost:8787 npm start`, then the account button in the title bar, then Sign in.
4. Android: `adb reverse tcp:8787 tcp:8787` makes the phone's `localhost:8787` reach your computer; then `VITE_PHEVERE_ACCOUNT_API=http://localhost:8787 npm run mobile:build` and install. Phevere accepts plain `http://` only for `localhost` and `127.0.0.1`, so for iOS test against the deployed API.

## Not yet verified

- The desktop sign-in has not been run end to end in Electron with a live browser callback. The title-bar popover was checked with a stubbed `accountAPI` (sign-in, sync, delete, Escape and outside click).
- The Android and iOS sign-in flows have not been built or run on a device.
