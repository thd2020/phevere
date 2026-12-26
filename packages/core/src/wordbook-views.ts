/**
 * Word book pieces of the Words tab, shared by the desktop window and the phone: the scope
 * switcher (My words, each subscribed book, All books, Add a word book), the header of a book
 * with its progress ring and counts, a book's word list in order, and the library ordered
 * as a learning path. HTML strings with `data-act` hooks, like the other notebook views.
 *
 * Hooks: wb-scope (data-scope), wb-library, wb-sub and wb-unsub (data-book), wb-save and
 * wb-known (data-q, data-known), wb-more, wb-sort (data-sort: book, recent or az), wb-expand
 * (data-q) to open a row on its brief definition, nb-copy (data-q) to copy the word, and
 * lookup (data-q).
 * The open list's chip in the switcher carries wb-menu (data-scope), which opens the list's
 * own menu (`bookMenuItems`): Export, Export for Anki and, for a book, Remove or Delete, as
 * Anki's deck menu and Quizlet's set menu hold them. The library's wb-new creates an empty
 * custom word book and wb-import imports a file, since both add a book.
 *
 * Sources (scope 'sources') lists My words grouped by the document or site they were saved
 * from. Its hooks: src-book (data-source) makes a word book from a source, src-add (data-source,
 * data-book) adds the source's newer words to that book. In a made book, a change on the title
 * input (name "book-title", data-book) renames it, the form with data-act-form="ub-add" (data-book,
 * input name "word") adds a word, ub-drop (data-book, data-q) removes one, and wb-unsub deletes
 * the book. The title input and the form carry no data-act, so typing in them is never a click.
 */
import { boldCount, esc, type NotebookEntry } from './notebook-shared';
import {
  bookProgress,
  sourceGroups,
  wordbookMeta,
  wordStatus,
  WORDBOOKS,
  type BookProgress,
  type SourceGroup,
  type WordsContext,
  type WordsEntry,
  type WordsScope,
} from './wordbooks';
import { bookWordKey, type UserBook } from './wordbook-store';
import { cleanSourceUrl, siteIconUrl, siteMonogram } from './source-context';
import { vocabLookupLang } from './vocab-lang';
import { addToBookButtonHtml, compareAz, copyButtonHtml, entryReadings, sourceFactHtml, sourceSentenceHtml, vocabSenses } from './vocab-view';
import type { MenuItem } from './popover-menu';
import { formatDate, formatNumber, formatPercent, t, tHtml, type MessageKey } from './i18n/runtime';

const ICON = {
  plus: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 5v14M5 12h14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg>',
  heart: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 20s-7-4.4-7-10a4 4 0 0 1 7-2.6A4 4 0 0 1 19 10c0 5.6-7 10-7 10z" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linejoin="round"/></svg>',
  heartOn: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 20s-7-4.4-7-10a4 4 0 0 1 7-2.6A4 4 0 0 1 19 10c0 5.6-7 10-7 10z" fill="currentColor" stroke="currentColor" stroke-width="1.9" stroke-linejoin="round"/></svg>',
  check: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="m5 12.5 4.5 4.5L19 7.5" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round"/></svg>',
  stack: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 7l8-4 8 4-8 4zM4 12l8 4 8-4M4 17l8 4 8-4" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round"/></svg>',
  book: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 4.5h9.5A2.5 2.5 0 0 1 17 7v12.5H7.5A2.5 2.5 0 0 1 5 17zM5 17a2.5 2.5 0 0 1 2.5-2.5H17M9 8h5" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/></svg>',
  globe: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 20a8 8 0 1 0 0-16 8 8 0 0 0 0 16zM4 12h16M12 4c2.2 2.3 3.2 5 3.2 8s-1 5.7-3.2 8c-2.2-2.3-3.2-5-3.2-8s1-5.7 3.2-8z" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linejoin="round"/></svg>',
  sources: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 5.5h6l2 2h8v11H4zM8 12h8M8 15.5h5" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/></svg>',
  lookup: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M10.5 17a6.5 6.5 0 1 0 0-13 6.5 6.5 0 0 0 0 13zM20 20l-4.8-4.8" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round"/></svg>',
  close: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M7 7l10 10M17 7 7 17" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg>',
  more: '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="5" cy="12" r="1.9" fill="currentColor"/><circle cx="12" cy="12" r="1.9" fill="currentColor"/><circle cx="19" cy="12" r="1.9" fill="currentColor"/></svg>',
};

const STATUS_KEY: Record<'new' | 'learning' | 'known', MessageKey> = {
  new: 'notebook.books.status.new',
  learning: 'notebook.books.status.learning',
  known: 'notebook.books.status.known',
};
/** How a book's list is ordered: the book's own order, newest first as in My words, or alphabetical. */
export type BookSort = 'book' | 'recent' | 'az';
const SORT_KEY: Record<BookSort, MessageKey> = { book: 'notebook.books.sort.book', recent: 'notebook.books.sort.recent', az: 'notebook.books.sort.az' };
/** Senses an opened row shows. */
const BRIEF_SENSES = 3;
/** Rows a book list shows before "Show more". */
export const BOOK_LIST_PAGE = 200;

const fmt = (n: number) => formatNumber(n);

/** "12 known", "3 learning", "40 new" with the numbers in bold, as a book's header shows them. */
function countsHtml(p: { known: number; learning: number; total: number }): string {
  const count = (key: MessageKey, n: number) => `<span>${boldCount(tHtml(key, { count: n }), n)}</span>`;
  return `<p class="wb-counts">${count('notebook.books.counts.known', p.known)}${count('notebook.books.counts.learning', p.learning)}${count(
    'notebook.books.counts.new',
    p.total - p.known - p.learning,
  )}</p>`;
}

/** Known as a full arc, learning as a lighter arc after it. */
export function progressRingSvg(known: number, learning: number, total: number, size = 36): string {
  const r = 15;
  const c = 2 * Math.PI * r;
  const k = total ? (known / total) * c : 0;
  const l = total ? (learning / total) * c : 0;
  const pct = total ? Math.round((known / total) * 100) : 0;
  return `<svg class="wb-ring" viewBox="0 0 36 36" width="${size}" height="${size}" role="img" aria-label="${tHtml('notebook.books.knownOf', { known, total })}">
    <circle class="wb-ring__track" cx="18" cy="18" r="${r}"/>
    ${l ? `<circle class="wb-ring__learning" cx="18" cy="18" r="${r}" stroke-dasharray="${(k + l).toFixed(2)} ${c.toFixed(2)}"/>` : ''}
    ${k ? `<circle class="wb-ring__known" cx="18" cy="18" r="${r}" stroke-dasharray="${k.toFixed(2)} ${c.toFixed(2)}"/>` : ''}
    ${size >= 48 ? `<text x="18" y="21.5">${formatPercent(pct / 100)}</text>` : ''}
  </svg>`;
}

function barHtml(p: { known: number; learning: number; total: number }): string {
  const k = p.total ? (p.known / p.total) * 100 : 0;
  const l = p.total ? (p.learning / p.total) * 100 : 0;
  return `<span class="wb-bar" role="img" aria-label="${tHtml('notebook.books.knownOf', { known: p.known, total: p.total })}"><i class="wb-bar__known" style="width:${k.toFixed(2)}%"></i><i class="wb-bar__learning" style="width:${l.toFixed(2)}%"></i></span>`;
}

/* ----------------------------------------------------------------- switcher */

export function wordsScopeSwitchHtml(scope: WordsScope, ctx: WordsContext, library: boolean, now = Date.now()): string {
  const btn = (id: string, label: string, extra = '', title = label) =>
    `<button type="button" role="tab" class="wb-scope${!library && scope === id ? ' is-active' : ''}" data-act="wb-scope" data-scope="${esc(id)}" aria-selected="${!library && scope === id}" title="${esc(title)}">${extra}<span>${esc(label)}</span></button>`;
  // The open list's chip carries a button for its menu (Export, Remove), like a split button.
  const withMenu = (id: string, title: string, chip: string) =>
    !library && scope === id
      ? `<span class="wb-scope-wrap is-active">${chip}<button type="button" class="wb-scope__more" data-act="wb-menu" data-scope="${esc(id)}" data-title="${esc(title)}" aria-haspopup="menu" aria-expanded="false" aria-label="${tHtml('notebook.books.menuLabel', { book: title })}" title="${tHtml('common.more')}">${ICON.more}</button></span>`
      : chip;
  const books = ctx.subs
    .map((s) => {
      const meta = wordbookMeta(s.bookId);
      if (!meta) return '';
      const p = bookProgress(s.bookId, ctx, now);
      const chip = btn(s.bookId, meta.short, progressRingSvg(p.known, p.learning, p.total, 18), t('notebook.learn.scope.bookTitle', { book: meta.title, known: p.known, total: p.total }));
      return withMenu(s.bookId, meta.title, chip);
    })
    .join('');
  const count = ctx.mine.length ? `<b class="wb-scope__n">${fmt(ctx.mine.length)}</b>` : '';
  const mine = t('notebook.myWords');
  return `<div class="wb-switch" role="tablist" aria-label="${tHtml('notebook.books.listsLabel')}">
    ${withMenu('mine', mine, btn('mine', mine, '').replace('</span></button>', `</span>${count}</button>`))}
    ${books}
    ${ctx.subs.length ? btn('all', t('notebook.allBooks'), ICON.stack) : ''}
    ${scope === 'sources' || sourceGroups(ctx).length ? btn('sources', t('notebook.books.sources'), ICON.sources) : ''}
    <button type="button" class="wb-scope wb-scope--add${library ? ' is-active' : ''}" data-act="wb-library" aria-pressed="${library}">${ICON.plus}<span>${tHtml('notebook.books.addBook')}</span></button>
  </div>`;
}

/* ------------------------------------------------------------------- header */

/** Above the views when the scope is a book or All books. */
export function wordbookHeaderHtml(scope: WordsScope, ctx: WordsContext, now = Date.now()): string {
  if (scope === 'mine') return '';
  if (scope === 'all') {
    const rows = ctx.subs.map((s) => bookProgress(s.bookId, ctx, now));
    return `<section class="wb-head wb-head--all">${rows
      .map((p) => {
        const meta = wordbookMeta(p.bookId)!;
        return `<button type="button" class="wb-mini" data-act="wb-scope" data-scope="${esc(p.bookId)}"><span class="wb-mini__name">${esc(meta.short)}</span>${barHtml(p)}<span class="wb-mini__n">${fmt(p.known)} / ${fmt(p.total)}</span></button>`;
      })
      .join('')}</section>`;
  }
  if (scope === 'sources') return '';
  const meta = wordbookMeta(scope);
  if (!meta) return '';
  const p = bookProgress(scope, ctx, now);
  if (meta.user) {
    const matchedGroup = meta.sourceKey ? sourceGroups(ctx).find((g) => g.key === meta.sourceKey) : undefined;
    return madeBookHeaderHtml(scope, meta.title, matchedGroup?.label || meta.sourceKey, p);
  }
  return `<section class="wb-head">
    ${progressRingSvg(p.known, p.learning, p.total, 64)}
    <div class="wb-head__text">
      <p class="wb-level">${esc(meta.level)}</p>
      <h2 class="wb-title">${esc(meta.title)}</h2>
      ${countsHtml(p)}
    </div>
  </section>`;
}

/** A made book: its title can be edited in place and words added by name. */
function madeBookHeaderHtml(bookId: string, title: string, sourceLabelOrKey: string | undefined, p: BookProgress): string {
  const from = sourceLabelOrKey ? sourceLabelOrKey.replace(/^(doc|site|app):/, '') : '';
  const id = esc(bookId);
  return `<section class="wb-head wb-head--made">
    ${progressRingSvg(p.known, p.learning, p.total, 64)}
    <div class="wb-head__text">
      <p class="wb-level">${from ? tHtml('notebook.books.from', { source: from }) : tHtml('notebook.books.myBook')}</p>
      <input class="wb-title wb-title-input" name="book-title" data-book="${id}" value="${esc(title)}" maxlength="80" aria-label="${tHtml('notebook.books.nameLabel')}" spellcheck="false" />
      ${countsHtml(p)}
    </div>
    <div class="wb-head__side">
      <form class="wb-add" data-act-form="ub-add" data-book="${id}">
        <input name="word" type="text" placeholder="${tHtml('notebook.books.addWord')}" aria-label="${tHtml('notebook.books.addWord')}" autocomplete="off" autocapitalize="off" spellcheck="false" />
        <button type="submit" class="nbv-secondary">${tHtml('notebook.books.addWordButton')}</button>
      </form>
    </div>
  </section>`;
}

/* --------------------------------------------------------------- word lists */

function badgesHtml(books: string[] | null | undefined, except = ''): string {
  const list = (books || []).filter((b) => b !== except);
  if (!list.length) return '';
  return `<span class="wb-badges">${list.map((b) => `<span class="wb-badge" title="${esc(wordbookMeta(b)?.title || b)}">${esc(wordbookMeta(b)?.short || b)}</span>`).join('')}</span>`;
}

/** Small book badges for any row (My words list, cards). */
export function wordBookBadgesHtml(e: { books?: string[] | null }, except = ''): string {
  return badgesHtml(e.books || undefined, except);
}

/** An opened row: pronunciation, part of speech, first senses, and captured original sentence/source. */
function briefHtml(e: WordsEntry, loading: boolean): string {
  const senses = vocabSenses(e.definition).slice(0, BRIEF_SENSES);
  const ipa = entryReadings(e)[0]?.ipa || '';
  const pos = String(e.partOfSpeech || '').trim();
  const body = senses.length
    ? `<ol class="wb-brief__senses">${senses.map((s) => `<li>${esc(s)}</li>`).join('')}</ol>`
    : loading
      ? `<span class="wb-brief__wait" aria-label="${tHtml('common.loading')}"><i></i><i></i></span>`
      : `<p class="wb-brief__none">${tHtml('notebook.books.noDefinition')}</p>`;
  const quote = sourceSentenceHtml(e.context, e.lemma);
  const src = sourceFactHtml(e.context);
  return `<div class="wb-brief">${ipa || pos ? `<p class="wb-brief__head">${ipa ? `<span class="wb-brief__ipa">${esc(ipa)}</span>` : ''}${pos ? `<span class="wb-brief__pos">${esc(pos)}</span>` : ''}</p>` : ''}${body}${quote}${src ? `<p class="wb-brief__src">${src}</p>` : ''}</div>`;
}

/**
 * When a word came into your words: saved to My words, or for a book word not saved, started
 * in Learn. 0 when neither. A review does not move it, as in My words' Recent order.
 */
function addedAt(e: WordsEntry): number {
  const at = typeof e.createdAt === 'string' ? Date.parse(e.createdAt) : Number(e.createdAt || 0);
  return at || 0;
}

/**
 * The entries in the chosen order, each with its place in the book. Recent puts the words you
 * saved or started, newest first, before the ones you have not, which keep the book's order.
 */
export function sortBookEntries(entries: WordsEntry[], sort: BookSort): Array<{ e: WordsEntry; n: number }> {
  const rows = entries.map((e, i) => ({ e, n: i + 1 }));
  if (sort === 'az') rows.sort((a, b) => compareAz(a.e.lemma, b.e.lemma) || a.n - b.n);
  else if (sort === 'recent') rows.sort((a, b) => addedAt(b.e) - addedAt(a.e) || a.n - b.n);
  return rows;
}

/**
 * The sorts a list offers. A book Phevere ships has its own order and no words you put there,
 * so it has no Recent; a book you made or imported, and All books, keep it.
 */
export function bookSorts(scope: WordsScope): BookSort[] {
  const meta = wordbookMeta(String(scope));
  return meta && !meta.user ? ['book', 'az'] : ['book', 'recent', 'az'];
}

function sortBarHtml(sort: BookSort, sorts: BookSort[]): string {
  return `<div class="wb-sort" role="group" aria-label="${tHtml('notebook.books.sort.label')}">${sorts
    .map((k) => `<button type="button" class="nbv-chip${k === sort ? ' is-active' : ''}" data-act="wb-sort" data-sort="${k}" aria-pressed="${k === sort}">${tHtml(SORT_KEY[k])}</button>`)
    .join('')}</div>`;
}

/** A book's words in order, or All books' words, each with its state and actions. */
export function wordbookListHtml(
  entries: WordsEntry[],
  opts: {
    scope: WordsScope;
    limit: number;
    filtered?: boolean;
    sort?: BookSort;
    /** Lowercase headwords whose row is open on its brief definition. */
    expanded?: Set<string>;
    /** Lowercase headwords whose meaning is being looked up. */
    loading?: Set<string>;
    /** The learner has books of their own: rows offer "Add to word book". */
    bookPick?: boolean;
  },
): string {
  if (!entries.length) return `<p class="nbv-empty">${opts.filtered ? tHtml('notebook.books.noMatches') : tHtml('notebook.books.noWords')}</p>`;
  const sorts = bookSorts(opts.scope);
  const sort = opts.sort && sorts.includes(opts.sort) ? opts.sort : 'book';
  const shown = sortBookEntries(entries, sort).slice(0, opts.limit);
  const except = opts.scope === 'all' ? '' : String(opts.scope);
  const made = !!wordbookMeta(String(opts.scope))?.user;
  const rows = shown
    .map(({ e, n }) => {
      const st = wordStatus(e);
      const q = esc(e.lemma);
      const word = e.lemma;
      const save = e.saved
        ? `<span class="wb-act is-on" title="${tHtml('notebook.books.inMyWords')}" aria-label="${tHtml('notebook.books.inMyWords')}">${ICON.heartOn}</span>`
        : `<button type="button" class="wb-act" data-act="wb-save" data-q="${q}" title="${tHtml('notebook.books.addToMyWords')}" aria-label="${tHtml('notebook.books.addWordToMyWords', { word })}">${ICON.heart}</button>`;
      const known = `<button type="button" class="wb-act${e.known ? ' is-on' : ''}" data-act="wb-known" data-q="${q}" data-known="${e.known ? '0' : '1'}" aria-pressed="${!!e.known}" title="${
        e.known ? tHtml('notebook.books.markedKnown') : tHtml('notebook.books.markKnown')
      }" aria-label="${e.known ? tHtml('notebook.books.unmarkWordKnown', { word }) : tHtml('notebook.books.markWordKnown', { word })}">${ICON.check}</button>`;
      const lang = vocabLookupLang({ lemma: word, sourceLang: e.sourceLang || undefined });
      const key = bookWordKey(e.lemma);
      const open = !!opts.expanded?.has(key);
      return `<li class="wb-row is-${st}${open ? ' is-open' : ''}">
        <span class="wb-row__n">${n}</span>
        <button type="button" class="wb-row__word" data-act="wb-expand" data-q="${q}" aria-expanded="${open}">${q}</button>
        ${badgesHtml(e.books, except)}
        <span class="wb-state wb-state--${st}">${tHtml(STATUS_KEY[st])}</span>
        <span class="wb-row__acts">${copyButtonHtml(e.lemma, 'wb-act wb-copy')}<button type="button" class="wb-act" data-act="lookup" data-q="${q}"${lang ? ` data-lang="${esc(lang)}"` : ''} title="${tHtml('common.lookup')}" aria-label="${tHtml('notebook.lookUpWord', { word })}">${ICON.lookup}</button>${known}${opts.bookPick ? addToBookButtonHtml(e.lemma, 'wb-act') : ''}${save}${
          made
            ? `<button type="button" class="wb-act wb-act--drop" data-act="ub-drop" data-book="${esc(String(opts.scope))}" data-q="${q}" title="${tHtml('notebook.books.removeFromBook')}" aria-label="${tHtml('notebook.books.removeWordFromBook', { word })}">${ICON.close}</button>`
            : ''
        }</span>
        ${open ? briefHtml(e, !!opts.loading?.has(key)) : ''}
      </li>`;
    })
    .join('');
  const more =
    entries.length > shown.length
      ? `<button type="button" class="nbv-secondary wb-more" data-act="wb-more">${tHtml('notebook.books.showMore', { count: Math.min(BOOK_LIST_PAGE, entries.length - shown.length) })}</button>`
      : '';
  return `${sortBarHtml(sort, sorts)}<ol class="wb-list">${rows}</ol>${more}`;
}

/* ------------------------------------------------------------------ sources */

/** Words a source row shows before "and N more". */
const SOURCE_WORDS_SHOWN = 14;

/**
 * Site icons by host: loaded ones show at once on the next paint, failed ones are not asked
 * for again this session. One listener for the whole document, since load and error events do
 * not bubble and the lists are repainted as HTML.
 */
const siteIcons = new Map<string, 'ok' | 'failed'>();
if (typeof document !== 'undefined') {
  const settle = (ev: Event, state: 'ok' | 'failed') => {
    const img = ev.target as HTMLElement | null;
    const host = img?.tagName === 'IMG' ? img.getAttribute('data-site-icon') : null;
    if (!img || !host) return;
    siteIcons.set(host, state);
    if (state === 'ok') img.classList.add('is-on');
    else img.remove();
  };
  document.addEventListener('load', (ev) => settle(ev, 'ok'), true);
  document.addEventListener('error', (ev) => settle(ev, 'failed'), true);
}

/**
 * A site's tile: its first letter, covered by the site's own icon once that loads, so a site
 * whose icon does not load (offline, or none at /favicon.ico) keeps its letter, as Chrome's
 * new tab tiles do.
 */
function siteIconHtml(host: string): string {
  const url = siteIconUrl(host);
  const letter = siteMonogram(host);
  const state = siteIcons.get(host);
  return `<span class="wb-src__icon wb-src__icon--site" aria-hidden="true">${letter ? `<b>${esc(letter)}</b>` : ICON.globe}${
    url && state !== 'failed'
      ? `<img src="${esc(url)}" alt="" width="20" height="20" decoding="async" referrerpolicy="no-referrer" data-site-icon="${esc(host)}"${state === 'ok' ? ' class="is-on"' : ''} />`
      : ''
  }</span>`;
}

/** The shell's installed-app icons (a data URL, or '' while unknown); none on desktop. */
let appIconSource: ((appId: string) => string) | null = null;

export function setAppIconSource(source: ((appId: string) => string) | null): void {
  appIconSource = source;
}

/** An app's tile: its first letter, covered by the app's own icon when the phone has it. */
function appIconHtml(g: SourceGroup): string {
  const letter = (g.label.match(/[\p{L}\p{N}]/u)?.[0] || '').toLocaleUpperCase('en');
  const src = g.appId && appIconSource ? appIconSource(g.appId) : '';
  return `<span class="wb-src__icon wb-src__icon--app" aria-hidden="true">${letter ? `<b>${esc(letter)}</b>` : ''}${
    src ? `<img src="${esc(src)}" alt="" width="36" height="36" decoding="async" />` : ''
  }</span>`;
}

function sourceIconHtml(g: SourceGroup): string {
  if (g.kind === 'doc') return `<span class="wb-src__icon" aria-hidden="true">${ICON.book}</span>`;
  return g.kind === 'app' ? appIconHtml(g) : siteIconHtml(g.label);
}

function sourceRowHtml(g: SourceGroup, ctx: WordsContext, now: number): string {
  const words = g.entries.map((e) => e.lemma);
  const shown = g.entries.slice(-SOURCE_WORDS_SHOWN).reverse();
  const chips = shown
    .map((e) => {
      const lang = vocabLookupLang({ lemma: e.lemma, sourceLang: e.sourceLang || undefined });
      return `<button type="button" class="wb-src__word" data-act="lookup" data-q="${esc(e.lemma)}"${lang ? ` data-lang="${esc(lang)}"` : ''}>${esc(e.lemma)}</button>`;
    })
    .join('');
  const more = words.length > shown.length ? `<span class="wb-src__more">${tHtml('notebook.books.andMore', { count: words.length - shown.length })}</span>` : '';
  const key = esc(g.key);
  let action: string;
  if (g.bookId) {
    const inBook = new Set((ctx.books.get(g.bookId) || []).map(bookWordKey));
    const fresh = words.filter((w) => !inBook.has(bookWordKey(w))).length;
    const p = bookProgress(g.bookId, ctx, now);
    action = `<span class="wb-src__book">${progressRingSvg(p.known, p.learning, p.total, 18)}<button type="button" class="nbv-secondary" data-act="wb-scope" data-scope="${esc(g.bookId)}">${tHtml('notebook.books.openBook')}</button></span>${
      fresh ? `<button type="button" class="nbv-link" data-act="src-add" data-source="${key}" data-book="${esc(g.bookId)}">${tHtml('notebook.books.addNew', { count: fresh })}</button>` : ''
    }`;
  } else action = `<button type="button" class="nbv-primary" data-act="src-book" data-source="${key}">${tHtml('notebook.books.makeBook')}</button>`;
  const last = g.latest ? formatDate(g.latest, { day: 'numeric', month: 'short' }) : '';
  const withSentence = g.entries.filter((e) => !!e.context?.sentence).length;
  const pages = [...new Set(g.entries.map((e) => e.context?.page).filter((p): p is number => typeof p === 'number' && p > 0))].sort((a, b) => a - b);
  const pageSpan = pages.length === 1
    ? t('notebook.list.page', { page: String(pages[0]) })
    : pages.length > 1
      ? t('notebook.list.page', { page: `${pages[0]}–${pages[pages.length - 1]}` })
      : '';
  // Expandable context list: every word saved from this source with its original sentence, page, and link.
  const detailRows = g.entries
    .slice()
    .reverse()
    .map((e) => {
      const lang = vocabLookupLang({ lemma: e.lemma, sourceLang: e.sourceLang || undefined });
      const quote = sourceSentenceHtml(e.context, e.lemma);
      const pg = e.context?.page ? `<span class="wb-src__pg">${esc(t('notebook.list.page', { page: String(e.context.page) }))}</span>` : '';
      const safeUrl = cleanSourceUrl(e.context?.url);
      const titleLink = e.context?.title && e.context.title !== g.label
        ? safeUrl
          ? `<a class="wb-src__link" href="${esc(safeUrl)}" target="_blank" rel="noopener noreferrer">${esc(e.context.title)}</a>`
          : `<span class="wb-src__title">${esc(e.context.title)}</span>`
        : safeUrl
          ? `<a class="wb-src__link" href="${esc(safeUrl)}" target="_blank" rel="noopener noreferrer">${esc(safeUrl.replace(/^https?:\/\//i, '').slice(0, 60))}</a>`
          : '';
      return `<li class="wb-src__entry">
        <div class="wb-src__entry-head">
          <button type="button" class="wb-src__entry-word" data-act="lookup" data-q="${esc(e.lemma)}"${lang ? ` data-lang="${esc(lang)}"` : ''}>${esc(e.lemma)}</button>
          ${pg}${titleLink}
        </div>
        ${quote}
      </li>`;
    })
    .join('');
  const details = withSentence > 0 || words.length > SOURCE_WORDS_SHOWN || pages.length > 0
    ? `<details class="wb-src__details"><summary class="wb-src__details-sum">${tHtml('notebook.words', { count: words.length })}${withSentence ? ` · ${fmt(withSentence)} ❝` : ''}</summary><ol class="wb-src__entries">${detailRows}</ol></details>`
    : '';
  return `<li class="wb-src wb-src--${g.kind}">
    ${sourceIconHtml(g)}
    <div class="wb-src__main">
      <h3 class="wb-src__name" title="${esc(g.label)}">${esc(g.label)}</h3>
      <p class="wb-src__meta"><span>${tHtml('notebook.words', { count: words.length })}</span>${pageSpan ? `<span>${esc(pageSpan)}</span>` : ''}${last ? `<span>${esc(last)}</span>` : ''}</p>
      <div class="wb-src__words">${chips}${more}</div>
      ${details}
    </div>
    <div class="wb-src__acts">${action}</div>
  </li>`;
}

/** My words grouped by the document or site they were saved from. */
export function sourcesHtml(ctx: WordsContext, now = Date.now()): string {
  const groups = sourceGroups(ctx);
  if (!groups.length) return `<p class="nbv-empty">${tHtml('notebook.books.sourcesEmpty')}</p>`;
  return `<section class="wb-sources"><ol class="wb-src-list">${groups.map((g) => sourceRowHtml(g, ctx, now)).join('')}</ol></section>`;
}

/* ------------------------------------------------------------------ library */

export function wordbookLibraryHtml(ctx: WordsContext, now = Date.now()): string {
  const subscribed = new Set(ctx.subs.map((s) => s.bookId));
  let level = '';
  const items = WORDBOOKS.map((meta) => {
    const on = subscribed.has(meta.id);
    const p: BookProgress | null = on && ctx.books.has(meta.id) ? bookProgress(meta.id, ctx, now) : null;
    const levelHead = meta.level !== level ? `<p class="wb-path__level">${esc((level = meta.level))}</p>` : '';
    return `${levelHead}<li class="wb-path__item${on ? ' is-on' : ''}">
      <span class="wb-path__dot" aria-hidden="true">${p ? progressRingSvg(p.known, p.learning, p.total, 28) : ''}</span>
      <div class="wb-path__card">
        <div class="wb-path__main">
          <h3>${esc(meta.title)}</h3>
          <div class="wb-path__meta"><span>${tHtml('notebook.words', { count: meta.count })}</span><details class="wb-path__src">
            <summary>${tHtml('notebook.books.source')}</summary>
            <p><a href="${esc(meta.sourceUrl)}" target="_blank" rel="noopener noreferrer">${esc(meta.source)}</a><a href="${esc(meta.licenceUrl)}" target="_blank" rel="noopener noreferrer">${esc(meta.licence)}</a></p>
          </details></div>
          ${p ? `<div class="wb-path__progress">${barHtml(p)}<span>${fmt(p.known)} / ${fmt(p.total)}</span></div>` : ''}
        </div>
        <div class="wb-path__acts">${
          on
            ? `<button type="button" class="nbv-secondary" data-act="wb-scope" data-scope="${esc(meta.id)}" aria-label="${tHtml('notebook.books.openNamed', { book: meta.title })}">${tHtml('common.open')}</button><button type="button" class="nbv-link" data-act="wb-unsub" data-book="${esc(meta.id)}" aria-label="${tHtml('notebook.books.removeNamed', { book: meta.title })}">${tHtml('common.remove')}</button>`
            : `<button type="button" class="nbv-primary" data-act="wb-sub" data-book="${esc(meta.id)}" aria-label="${tHtml('notebook.books.addNamed', { book: meta.title })}">${tHtml('notebook.books.add')}</button>`
        }</div>
      </div>
    </li>`;
  }).join('');
  return `<section class="wb-library"><div class="wb-library__bar"><button type="button" class="nbv-primary" data-act="wb-new">${tHtml('notebook.books.makeBook')}</button><button type="button" class="nbv-secondary" data-act="wb-import">${tHtml('notebook.books.import')}</button></div><ol class="wb-path">${items}</ol></section>`;
}

/**
 * A list's own menu, opened from its chip: My words exports; a book also has Remove (a book
 * Phevere ships) or Delete (one you made or imported).
 */
export function bookMenuItems(scope: WordsScope): MenuItem[] {
  if (scope === 'all' || scope === 'sources') return [];
  const meta = scope === 'mine' ? null : wordbookMeta(String(scope));
  if (scope !== 'mine' && !meta) return [];
  const id = String(scope);
  const items: MenuItem[] = [
    { label: t('notebook.books.export'), act: 'wb-export', data: { scope: id, fmt: 'book' } },
    { label: t('notebook.books.exportAnki'), act: 'wb-export', data: { scope: id, fmt: 'anki' } },
  ];
  if (meta) items.push({ label: meta.user ? t('notebook.books.deleteBook') : t('common.remove'), act: 'wb-unsub', data: { book: id }, danger: true });
  return items;
}

/**
 * The confirmation before a book leaves your lists. Progress belongs to the word, so it stays
 * either way and comes back if the book is added again.
 */
export function bookRemovalPrompt(bookId: string): { title: string; detail: string; confirm: string } {
  const meta = wordbookMeta(bookId);
  const name = meta?.title || bookId;
  return meta?.user
    ? { title: t('notebook.books.deletePrompt', { book: name }), detail: t('notebook.books.progressKept'), confirm: t('common.delete') }
    : { title: t('notebook.books.removePrompt', { book: name }), detail: t('notebook.books.progressKept'), confirm: t('common.remove') };
}

/**
 * The books a word can be added to, for "Add to word book": the ones you made or imported, in
 * the order you made them, ticked when they hold the word. Phevere's own books are fixed lists
 * and are not offered. Each pick is ub-toggle (data-book, data-q) and applies at once.
 */
export function bookPickItems(word: string, books: UserBook[]): MenuItem[] {
  const key = bookWordKey(word);
  return books
    .filter((b) => !b.deleted)
    .map((b) => ({
      label: b.title,
      act: 'ub-toggle',
      data: { book: b.bookId, q: word },
      checked: b.words.some((w) => bookWordKey(w) === key),
    }));
}

/** Book rows for the Review plan panel: today's new and due words and progress per book. */
export function reviewBookRows(scope: WordsScope, ctx: WordsContext, now = Date.now()): BookProgress[] {
  if (scope === 'mine' || scope === 'sources') return [];
  const ids = scope === 'all' ? ctx.subs.map((s) => s.bookId) : [scope];
  return ids.filter((id) => ctx.books.has(id)).map((id) => bookProgress(id, ctx, now));
}

export type { NotebookEntry };
