/**
 * Account entry shared by the desktop title bar and the phone app bar: the trigger button
 * (sync icon when signed out, the user's initial when signed in) and the panel it opens.
 * Both return HTML strings; buttons carry `data-act` so each shell wires them its own way.
 */
import type { AccountState } from './account';
import type { HolarkyIdentity } from './holarky-account';
import { formatDate, formatRelativeTime, t, tHtml } from './i18n/runtime';

/**
 * Small account icon used in the title bar and sign-in panel.
 * `id` keeps the mask unique when the mark appears more than once in a page.
 */
export function holarkyMarkSvg(id: string, size = 24): string {
  const mask = `hx-twin-${id}`;
  return `<svg class="hx-mark" viewBox="2 2 96 96" width="${size}" height="${size}" aria-hidden="true" focusable="false">
  <defs>
    <mask id="${mask}" maskUnits="userSpaceOnUse" x="-40" y="-10" width="180" height="130">
      <path d="M30 60 C32 50 42 45 53 45 C64 46 70 54 73 64 L79 82" fill="none" stroke="#fff" stroke-width="12"/>
      <polygon points="24,16 36,10 36,90 24,90" fill="#000"/>
    </mask>
  </defs>
  <g transform="translate(14 0) skewX(-12)">
    <rect x="-40" y="-10" width="180" height="130" fill="#2a9d84" mask="url(#${mask})"/>
    <polygon points="24,16 36,10 36,90 24,90" fill="#5e3a8c"/>
  </g>
</svg>`;
}

const SYNC_ICON =
  '<svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true"><path d="M20 12a8 8 0 0 1-14.3 4.9M4 12a8 8 0 0 1 14.3-4.9M18.5 3.5v4h-4M5.5 20.5v-4h4" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"/></svg>';

function esc(s: string): string {
  return String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);
}

/** "Synced just now", "Synced 5 minutes ago", "Synced 3 hours ago", then the date. */
function syncedText(at: number, now: number): string {
  const s = Math.max(0, Math.round((now - at) / 1000));
  if (s < 60) return t('settings.account.syncedJustNow');
  const m = Math.round(s / 60);
  if (m < 60) return t('settings.account.synced', { time: formatRelativeTime(-m, 'minute') });
  const h = Math.round(m / 60);
  if (h < 24) return t('settings.account.synced', { time: formatRelativeTime(-h, 'hour') });
  return t('settings.account.synced', { time: formatDate(at) });
}

/** Opaque LINUX DO privacy-relay addresses are 70+ character hashes not meant for display or typing. */
function displayEmail(email: string | null | undefined): string {
  const s = String(email || '').trim();
  return /@privaterelay\.linux\.do$/i.test(s) ? '' : s;
}

function initial(state: AccountState): string {
  const name = state.user?.name || displayEmail(state.user?.email) || '';
  return (name.trim()[0] || '?').toUpperCase();
}

/** One line under the user, or under Sign in while the browser is open. */
export function accountStatusText(state: AccountState, now = Date.now()): string {
  if (state.signingIn || state.linking) return t('settings.account.finishInBrowser');
  if (state.lastError) return state.lastError;
  if (!state.user) return '';
  if (state.syncing) return t('settings.account.syncing');
  if (state.lastSyncAt) return syncedText(state.lastSyncAt, now);
  return t('settings.account.notSynced');
}

/** Title-bar or app-bar button. Empty when this build has no account server. */
export function accountButtonHtml(state: AccountState | null, open = false): string {
  if (!state?.configured) return '';
  const user = state.user;
  const sync = state.lastError ? 'error' : state.syncing ? 'syncing' : '';
  const label = user ? t('settings.account.buttonLabel', { email: displayEmail(user.email) || user.name }) : t('settings.account.signIn');
  const face = user
    ? `<span class="hx-avatar" aria-hidden="true">${esc(initial(state))}</span>`
    : holarkyMarkSvg('btn', 22);
  return `<button type="button" class="hx-account-btn" data-act="account-open" data-sync="${sync}" aria-haspopup="dialog" aria-expanded="${open}" aria-label="${esc(label)}" title="${esc(user ? user.name || displayEmail(user.email) : t('settings.account.signIn'))}">${face}</button>`;
}

export interface AccountPanelOptions {
  /** The confirmation step of Delete account is showing. */
  deleting?: boolean;
  /** The device the notebook stays on, for the line about the local notebook. */
  device: 'phone' | 'computer';
  now?: number;
}

/** What the user must type to confirm account deletion (real email, or display name when email-less/relay). */
export function deleteConfirmTarget(state: AccountState | null): string {
  return String(displayEmail(state?.user?.email) || state?.user?.name || '').trim();
}

function providerName(provider: string): string {
  if (provider === 'google-oauth2') return 'Google';
  if (provider === 'linuxdo') return 'LINUX DO';
  if (provider === 'auth0') return t('settings.account.providerEmail');
  return provider;
}

function identitiesSectionHtml(state: AccountState, identities: HolarkyIdentity[] | undefined): string {
  const list = Array.isArray(identities) ? identities : [];
  const hasLinuxDo = list.some((i) => i.provider === 'linuxdo');
  const rows = list
    .map((ident) => {
      const name = providerName(ident.provider);
      const rawLabel = displayEmail(ident.label);
      const label = rawLabel && rawLabel.toLowerCase() !== name.toLowerCase()
        ? `<span class="hx-acct__ident-label" title="${esc(rawLabel)}">${esc(rawLabel)}</span>`
        : '';
      const canUnlink = list.length > 1 && !ident.current;
      const busy = state.unlinking === ident.id;
      const trailing = canUnlink
        ? `<button type="button" class="hx-btn hx-btn--quiet hx-acct__unlink" data-act="account-unlink" data-sub="${esc(ident.id)}" ${busy || state.linking ? 'disabled' : ''}>${tHtml('settings.account.unlink')}</button>`
        : ident.current && list.length > 1
          ? `<span class="hx-acct__ident-cur">${tHtml('settings.account.currentMethod')}</span>`
          : '';
      return `<li class="hx-acct__ident"><div class="hx-acct__ident-info"><strong>${esc(name)}</strong>${label}</div>${trailing}</li>`;
    })
    .join('');
  const listHtml = rows ? `<ul class="hx-acct__ident-list">${rows}</ul>` : '';
  const actions = state.linking
    ? `<button type="button" class="hx-btn hx-btn--quiet" data-act="account-link-cancel">${tHtml('common.cancel')}</button>`
    : `<div class="hx-acct__row">
        <button type="button" class="hx-btn hx-btn--compact" data-act="account-link">${tHtml('settings.account.linkAnother')}</button>
        ${hasLinuxDo ? '' : `<button type="button" class="hx-btn hx-btn--compact" data-act="account-link-linuxdo">${tHtml('settings.account.linkLinuxDo')}</button>`}
      </div>`;
  return `<div class="hx-acct__links">
    <div class="hx-acct__links-title">${tHtml('settings.account.signInMethods')}</div>
    ${listHtml}
    ${actions}
  </div>`;
}

/** Popover (desktop) or bottom sheet (phone) content. */
export function accountPanelHtml(state: AccountState | null, opts: AccountPanelOptions): string {
  if (!state?.configured) return '';
  const status = accountStatusText(state, opts.now);
  const statusHtml = status
    ? `<p class="hx-acct__status${state.lastError ? ' is-error' : ''}" role="status">${esc(status)}</p>`
    : '';
  const user = state.user;
  if (!user) {
    const actions = state.signingIn
      ? `<button type="button" class="hx-btn hx-btn--quiet" data-act="account-cancel">${tHtml('common.cancel')}</button>`
      : `<div class="hx-acct__actions">
          <button type="button" class="hx-btn hx-btn--primary" data-act="account-sign-in">${tHtml('settings.account.signIn')}</button>
          <button type="button" class="hx-btn hx-btn--secondary" data-act="account-sign-in-linuxdo">${tHtml('settings.account.signInLinuxDo')}</button>
        </div>`;
    return `<div class="hx-acct">
      <div class="hx-acct__brand">${holarkyMarkSvg('panel', 30)}<strong>${tHtml('settings.account.title')}</strong></div>
      ${actions}
      ${statusHtml}
    </div>`;
  }
  const role = state.role ?? user.role;
  const roleBadge = role === 'superadmin' ? `<span class="hx-acct__role">${tHtml('settings.account.superadmin')}</span>` : '';
  const email = displayEmail(user.email);
  const subLine = email ? `<span class="hx-acct__email" title="${esc(email)}">${esc(email)}</span>` : '';
  const head = `<div class="hx-acct__who">
      <span class="hx-avatar hx-avatar--lg" aria-hidden="true">${esc(initial(state))}</span>
      <div class="hx-acct__id"><div class="hx-acct__name"><strong title="${esc(user.name || email)}">${esc(user.name || email)}</strong>${roleBadge}</div>${subLine}</div>
    </div>
    <div class="hx-acct__sync">
      ${statusHtml || '<span></span>'}
      <button type="button" class="hx-icon-btn${state.syncing ? ' is-spinning' : ''}" data-act="account-sync" aria-label="${tHtml('settings.account.syncNow')}" title="${tHtml('settings.account.syncNow')}" ${state.syncing ? 'disabled' : ''}>${SYNC_ICON}</button>
    </div>`;
  if (opts.deleting) {
    const target = deleteConfirmTarget(state);
    return `<div class="hx-acct">
      ${head}
      <div class="hx-acct__delete">
        <p>${tHtml(opts.device === 'phone' ? 'settings.account.deleteWarningPhone' : 'settings.account.deleteWarningComputer', { target })}</p>
        <input id="account-delete-email" type="${email ? 'email' : 'text'}" autocomplete="off" spellcheck="false" aria-label="${tHtml('settings.account.emailField')}" placeholder="${esc(target)}" />
        <div class="hx-acct__row">
          <button type="button" class="hx-btn hx-btn--danger" data-act="account-delete-confirm" disabled>${tHtml('settings.account.delete')}</button>
          <button type="button" class="hx-btn hx-btn--quiet" data-act="account-delete-cancel">${tHtml('common.cancel')}</button>
        </div>
      </div>
    </div>`;
  }
  return `<div class="hx-acct">
    ${head}
    ${identitiesSectionHtml(state, user.identities)}
    <div class="hx-acct__row">
      <button type="button" class="hx-btn" data-act="account-sign-out">${tHtml('settings.account.signOut')}</button>
      <button type="button" class="hx-btn hx-btn--quiet hx-btn--danger-text" data-act="account-delete-start">${tHtml('settings.account.deleteStart')}</button>
    </div>
  </div>`;
}

/** Enables Delete account once the typed value matches the signed-in email or account name. */
export function deleteEmailMatches(state: AccountState | null, typed: string): boolean {
  const want = deleteConfirmTarget(state).toLowerCase();
  return !!want && typed.trim().toLowerCase() === want;
}
