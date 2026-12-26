/**
 * Notebook rows shared by the desktop window and the phone app. The notebook doubles as a memory
 * check, so a collapsed row shows the word, one pronunciation and the part of speech but never the
 * meaning; expanding it reveals the senses, every pronunciation, the note, sources and Remove.
 * Play, Copy and Look up sit at the end of every row, collapsed or not. Recent lookups use the
 * same row, so both lists read alike. Buttons carry `data-act`, which each shell wires.
 *
 * Copy (nb-copy, data-q) puts the word on the clipboard as saved, the way the copy icon in
 * Google Translate and Reverso copies the text beside it. An opened row adds "Copy with
 * meaning" (nb-copy, data-id), which copies `vocabCopyText` for that entry.
 */
import { stripGlossText } from './lookup-policy';
import { formatVocabLangPair, vocabHeadwordLang, vocabLookupLang } from './vocab-lang';
import { cleanSourceUrl, findWordInSentence, siteOf, type SourceContext } from './source-context';
import { bookName } from './book-names';
import { tidyPronunciations, type AccentTag } from './pronunciation';
import { sourceDisplayName } from './lexicon-parts';
import { formatDate, formatList, formatRelativeTime, t, tHtml, uiLocale } from './i18n/runtime';

/** A phrase put at the start of a line, with its first letter capitalised as that language does. */
function sentenceStart(s: string): string {
  return s ? s.charAt(0).toLocaleUpperCase(uiLocale()) + s.slice(1) : s;
}

export interface VocabViewEntry {
  id: string;
  lemma: string;
  reading?: string | null;
  definition?: string | null;
  partOfSpeech?: string | null;
  sourceLang?: string | null;
  targetLang?: string | null;
  sources?: string[] | null;
  note?: string | null;
  createdAt?: number | string | null;
  updatedAt?: number | string | null;
  /** The device the word was first saved on. */
  device?: string | null;
  /** Where the word was first saved (source-context.ts). */
  context?: SourceContext | null;
  reviewDue?: number | null;
  reps?: number | null;
  /** Marked "Already know it". */
  known?: boolean;
  /** Subscribed word books that list the word, shown as small badges. */
  books?: string[] | null;
}

export interface VocabListOptions {
  sort: 'recent' | 'az';
  expanded: Set<string>;
  now?: number;
  /** Day heading already shown above these rows, when a long list is rendered in chunks. */
  afterGroup?: string;
  /** The learner has books of their own: rows offer "Add to word book". */
  bookPick?: boolean;
}

const ICON = {
  play: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 9.5v5h3.5l4.5 4v-13l-4.5 4zM15.5 9a4 4 0 0 1 0 6M18.5 6a8 8 0 0 1 0 12" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"/></svg>',
  lookup: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M10.5 17a6.5 6.5 0 1 0 0-13 6.5 6.5 0 0 0 0 13zM20 20l-4.8-4.8" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"/></svg>',
  remove: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 7h14M10 7V5h4v2M7 7l1 12h8l1-12M10.5 11v5M13.5 11v5" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"/></svg>',
  chevron: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="m8 10 4 4 4-4" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"/></svg>',
  bookAdd: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 19.5H7.5A2.5 2.5 0 0 1 5 17V4.5h9.5A2.5 2.5 0 0 1 17 7v5M5 17a2.5 2.5 0 0 1 2.5-2.5H12M18 15v6M15 18h6" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/></svg>',
  check: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="m5 12.5 4.5 4.5L19 7.5" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round"/></svg>',
  heart: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 20s-7-4.4-7-10a4 4 0 0 1 7-2.6A4 4 0 0 1 19 10c0 5.6-7 10-7 10z" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linejoin="round"/></svg>',
  dismiss: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M7 7l10 10M17 7 7 17" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round"/></svg>',
};

/** The usual copy glyph, two overlapping sheets, as Material's content_copy and SF Symbols' doc.on.doc draw it. */
export const COPY_ICON =
  '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="8.5" y="8.5" width="11.5" height="11.5" rx="2.2" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linejoin="round"/><path d="M15.5 8.5V6.2A2.2 2.2 0 0 0 13.3 4H6.2A2.2 2.2 0 0 0 4 6.2v7.1a2.2 2.2 0 0 0 2.2 2.2h2.3" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"/></svg>';

/**
 * Copy on a word's row: the word itself goes on the clipboard (hook nb-copy, data-q). `cls` is the
 * button's class in its row, so it takes the size and colour of the row's other icon buttons.
 */
export function copyButtonHtml(lemma: string, cls = 'vocab-open vocab-copy'): string {
  const q = esc(clean(lemma));
  return `<button type="button" class="${cls}" data-act="nb-copy" data-q="${q}" title="${tHtml('common.copy')}" aria-label="${tHtml('notebook.list.copyWord', { word: clean(lemma) })}">${COPY_ICON}</button>`;
}

/**
 * "Add to word book": opens the list of the learner's own books (made or imported) with a tick
 * on those that hold the word (hook ub-pick, data-q). `cls` is the button's class in its row.
 */
export function addToBookButtonHtml(lemma: string, cls = 'vocab-open vocab-tobook'): string {
  const q = esc(clean(lemma));
  return `<button type="button" class="${cls}" data-act="ub-pick" data-q="${q}" aria-haspopup="menu" aria-expanded="false" title="${tHtml('notebook.list.addToBook')}" aria-label="${tHtml('notebook.list.addWordToBook', { word: clean(lemma) })}">${ICON.bookAdd}</button>`;
}

/** Senses shown before "Show more". */
const SENSES_SHOWN = 4;

// The usual dictionary abbreviations of English part-of-speech labels, which come from the
// dictionaries; they stay as dictionaries print them.
const POS_SHORT: Record<string, string> = {
  noun: 'n.', verb: 'v.', adjective: 'adj.', adverb: 'adv.', preposition: 'prep.', pronoun: 'pron.',
  conjunction: 'conj.', interjection: 'interj.', determiner: 'det.', article: 'art.', numeral: 'num.',
  phrase: 'phr.', idiom: 'idiom', abbreviation: 'abbr.', prefix: 'prefix', suffix: 'suffix',
};

function esc(s: unknown): string {
  return String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);
}

function clean(s: unknown): string {
  const t = String(s ?? '').trim();
  return t === 'null' || t === 'None' || t === 'undefined' ? '' : t;
}

/**
 * "US /tʃɝn/ · UK /tʃɜːn/ · /tʃɜː(ɹ)n/" as labelled transcriptions, duplicates dropped. With the
 * word's language, they are put in the order the lookup now shows (`tidyPronunciations`): British,
 * then American, then one variant, so a row saved before that reads the same as its lookup.
 */
export function vocabReadings(reading: unknown, lang?: string): Array<{ label: string; ipa: string }> {
  const out: Array<{ label: string; ipa: string }> = [];
  const seen = new Set<string>();
  for (const part of clean(reading).split(/\s*[·•|]\s*|\s{2,}(?=(?:US|UK)\b)/)) {
    const m = part.trim().match(/^(US|UK|AU|CA)?\s*(.*)$/i);
    if (!m) continue;
    let ipa = m[2].trim().replace(/^\/+|\/+$/g, '');
    if (!ipa) continue;
    ipa = `/${ipa}/`;
    const key = ipa.replace(/[͜͡]/g, '');
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ label: (m[1] || '').toUpperCase(), ipa });
  }
  if (!lang || out.some((r) => r.label === 'AU' || r.label === 'CA')) return out;
  const accent = (label: string): AccentTag => (label === 'US' ? 'us' : label === 'UK' ? 'uk' : 'other');
  return tidyPronunciations(out.map((r) => ({ ipa: r.ipa.slice(1, -1), accent: accent(r.label) })), lang).map((p) => ({
    // i18n-ignore: accent labels as dictionaries print them in every language, like the saved line
    label: p.accent === 'us' ? 'US' : p.accent === 'uk' ? 'UK' : '',
    ipa: `/${p.ipa}/`,
  }));
}

/** The language a saved word is in (`vocabHeadwordLang`), for rows whose fields may be null. */
function entryLang(e: { lemma?: string | null; sourceLang?: string | null }): string {
  return vocabHeadwordLang({ lemma: clean(e.lemma), sourceLang: clean(e.sourceLang) });
}

/** A saved word's transcriptions in the order its lookup shows them. */
export function entryReadings(e: { reading?: unknown; lemma?: string | null; sourceLang?: string | null }): Array<{ label: string; ipa: string }> {
  return vocabReadings(e.reading, entryLang(e));
}

/** One sense per line of the saved definition, markup and duplicates removed. */
export function vocabSenses(definition: unknown): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const line of clean(definition).split(/\n+/)) {
    const sense = stripGlossText(line).replace(/^\d+[.)]\s*/, '');
    const key = sense.toLowerCase();
    if (!sense || seen.has(key)) continue;
    seen.add(key);
    out.push(sense);
  }
  return out;
}

/**
 * What "Copy with meaning" puts on the clipboard: the word with its first pronunciation and part
 * of speech on one line, then the saved senses, numbered when there are several, the way a
 * dictionary entry reads when pasted into notes.
 */
export function vocabCopyText(e: Pick<VocabViewEntry, 'lemma' | 'reading' | 'partOfSpeech' | 'definition'>): string {
  const pos = clean(e.partOfSpeech);
  const head = [clean(e.lemma), entryReadings(e)[0]?.ipa || '', pos ? POS_SHORT[pos.toLowerCase()] || pos : '']
    .filter(Boolean)
    .join(' ');
  const senses = vocabSenses(e.definition);
  if (senses.length < 2) return [head, ...senses].join('\n');
  return [head, ...senses.map((s, i) => `${i + 1}. ${s}`)].join('\n');
}

/** When the word was saved. Reviews and sync bump updatedAt, which must not reorder the list. */
function at(e: VocabViewEntry): number {
  const n = Number(e.createdAt || e.updatedAt || 0);
  return Number.isFinite(n) ? n : 0;
}

function dayStart(t: number): number {
  const d = new Date(t);
  d.setHours(0, 0, 0, 0);
  return d.getTime();
}

/** Heading for the Recent sort. */
export function vocabDayGroup(when: number, now = Date.now()): string {
  if (!when) return t('notebook.list.group.earlier');
  const days = Math.round((dayStart(now) - dayStart(when)) / 86_400_000);
  if (days <= 0) return t('notebook.list.group.today');
  if (days === 1) return t('notebook.list.group.yesterday');
  if (days < 7) return t('notebook.list.group.thisWeek');
  const d = new Date(when);
  const sameYear = d.getFullYear() === new Date(now).getFullYear();
  return formatDate(d, sameYear ? { month: 'long' } : { month: 'long', year: 'numeric' });
}

/** Short time at the end of a row: a clock time today, a weekday this week, otherwise a date. */
export function vocabWhen(when: number, now = Date.now()): string {
  if (!when) return '';
  const d = new Date(when);
  const days = Math.round((dayStart(now) - dayStart(when)) / 86_400_000);
  if (days <= 0) return formatDate(d, { hour: '2-digit', minute: '2-digit' });
  if (days < 7) return formatDate(d, { weekday: 'short' });
  const sameYear = d.getFullYear() === new Date(now).getFullYear();
  return formatDate(d, sameYear ? { month: 'short', day: 'numeric' } : { year: 'numeric', month: 'short', day: 'numeric' });
}

/** The rail letter a word files under; an accented Latin letter files under its base letter. */
export function vocabAzLetter(lemma: string): string {
  const up = (lemma || '').trim().normalize('NFD').charAt(0).toLocaleUpperCase('en');
  return up >= 'A' && up <= 'Z' ? up : '#';
}

/**
 * The A–Z rail's entries. Words that do not start with a Latin letter (digits, symbols, other
 * scripts) share "#", which comes after Z, as in iOS Contacts and Android's contacts index.
 */
export const AZ_INDEX: readonly string[] = [...Array.from({ length: 26 }, (_, i) => String.fromCharCode(65 + i)), '#'];

/** A to Z order with the "#" words last, matching the rail. */
export function compareAz(a: string, b: string): number {
  const ha = vocabAzLetter(a) === '#' ? 1 : 0;
  const hb = vocabAzLetter(b) === '#' ? 1 : 0;
  return ha - hb || String(a || '').localeCompare(String(b || ''), undefined, { sensitivity: 'base', numeric: true });
}

function posTag(pos: string): string {
  if (!pos) return '';
  const short = POS_SHORT[pos.toLowerCase()] || pos;
  return `<span class="vocab-pos" title="${esc(pos)}">${esc(short)}</span>`;
}

/** `lang`: the language the word is in, so a sentence saved from Japanese is read in Japanese. */
function playButton(lemma: string, lang = ''): string {
  return `<button type="button" class="vocab-play" data-act="nb-play" data-lemma="${esc(lemma)}"${lang ? ` data-lang="${esc(lang)}"` : ''} title="${tHtml('notebook.list.playPronunciation')}" aria-label="${tHtml('notebook.review.play', { word: lemma })}">${ICON.play}</button>`;
}

/** `lang`: the language to open the word in, for a word saved in another language than its letters suggest. */
function lookupButton(lemma: string, lang = ''): string {
  return `<button type="button" class="vocab-open" data-act="lookup" data-q="${esc(lemma)}" data-lemma="${esc(lemma)}"${lang ? ` data-lang="${esc(lang)}"` : ''} title="${tHtml('common.lookup')}" aria-label="${tHtml('notebook.lookUpWord', { word: lemma })}">${ICON.lookup}</button>`;
}

/** When the next review is, in words: "Due now", "Tomorrow", "In 5 days". */
function dueIn(due: number, now: number): string {
  const day = (x: number) => {
    const d = new Date(x);
    d.setHours(0, 0, 0, 0);
    return d.getTime();
  };
  const days = Math.round((day(due) - day(now)) / 86_400_000);
  if (days <= 0) return t('notebook.list.dueNow');
  return sentenceStart(days < 60 ? formatRelativeTime(days, 'day') : formatRelativeTime(Math.round(days / 30), 'month'));
}

/** Saved when and on which device, where the senses came from, and where review stands. */
/**
 * Where the word was saved, as Kindle's Vocabulary Builder and Readlang show it: the book or page
 * title, the page number, and the site, linked to the page when there is an address. The app is
 * named only when there is nothing better.
 */
export function sourceFactHtml(ctx: SourceContext | null | undefined): string {
  if (!ctx) return '';
  const site = siteOf(ctx.url);
  const name = clean(ctx.doc) || clean(ctx.title) || site || clean(ctx.app);
  if (!name) return '';
  const safeUrl = cleanSourceUrl(ctx.url);
  const label = safeUrl ? `<a href="${esc(safeUrl)}" target="_blank" rel="noopener noreferrer">${esc(name)}</a>` : esc(name);
  const extra: string[] = [];
  if (ctx.page) extra.push(t('notebook.list.page', { page: String(ctx.page) }));
  if (site && name !== site && !ctx.doc) extra.push(site);
  else if (!ctx.url && !ctx.doc && ctx.app && name !== clean(ctx.app)) extra.push(clean(ctx.app));
  return `${label}${extra.map((x) => `<span class="vocab-source__more">${esc(x)}</span>`).join('')}`;
}

/** The captured sentence as a quote, with the saved word (or the form used there) marked. */
export function sourceSentenceHtml(ctx: SourceContext | null | undefined, lemma: string): string {
  const s = clean(ctx?.sentence);
  if (!s) return '';
  const at = findWordInSentence(s, lemma);
  const body = at ? `${esc(s.slice(0, at.index))}<mark>${esc(s.slice(at.index, at.index + at.length))}</mark>${esc(s.slice(at.index + at.length))}` : esc(s);
  return `<blockquote class="vocab-context">${body}</blockquote>`;
}

function factsHtml(e: VocabViewEntry, saved: number, now: number): string {
  // [what the fact is, its label, its value as HTML]
  const facts: Array<[string, string, string]> = [];
  if (saved) facts.push(['saved', t('notebook.list.fact.saved'), esc(formatDate(saved, { dateStyle: 'medium', timeStyle: 'short' }))]);
  const source = sourceFactHtml(e.context);
  if (source) facts.push(['source', t('notebook.list.fact.source'), source]);
  const device = clean(e.device);
  if (device) facts.push(['device', t('notebook.list.fact.device'), esc(device)]);
  // Named as the lookup's "Definitions from" line names them.
  const sources = [...new Set((e.sources || []).map((s) => sourceDisplayName(clean(s))).filter(Boolean))].slice(0, 4);
  if (sources.length) facts.push(['dictionary', t('notebook.list.fact.dictionary'), esc(formatList(sources))]);
  const reps = Number(e.reps || 0);
  if (e.known) {
    facts.push(['review', t('notebook.list.fact.review'), tHtml('notebook.books.markedKnown')]);
  } else if (e.reviewDue != null && reps > 0) {
    facts.push(['review', t('notebook.list.fact.review'), tHtml('notebook.list.reviewsSoFar', { when: dueIn(Number(e.reviewDue), now), count: reps })]);
  } else facts.push(['review', t('notebook.list.fact.review'), tHtml('notebook.list.reviewNew')]);
  return `<dl class="vocab-facts">${facts.map(([k, label, v]) => `<div${k === 'source' ? ' class="vocab-source"' : ''}><dt>${esc(label)}</dt><dd>${v}</dd></div>`).join('')}</dl>`;
}

export function vocabEntryHtml(e: VocabViewEntry, open: boolean, now = Date.now(), opts: { bookPick?: boolean } = {}): string {
  const lemma = clean(e.lemma);
  const readings = entryReadings(e);
  const senses = vocabSenses(e.definition);
  const pos = clean(e.partOfSpeech);
  const note = clean(e.note);
  const saved = at(e);
  // The language pair only matters for a translation.
  const pair = formatVocabLangPair({
    sourceLang: clean(e.sourceLang) || undefined,
    targetLang: clean(e.targetLang) || undefined,
    definition: clean(e.definition),
    sources: e.sources || [],
  });
  const [from, to] = pair.split(/\s*→\s*/);
  const langs = from && to && from !== to ? pair : '';
  const id = esc(e.id);
  const play = playButton(lemma, entryLang(e));
  const head = `<div class="vocab-row__head">
        <h3 class="vocab-lemma">${esc(lemma)}</h3>
        ${readings[0] ? `<span class="vocab-reading">${esc(readings[0].ipa)}</span>` : ''}
        ${posTag(pos)}
        ${langs ? `<span class="vocab-langs">${esc(langs)}</span>` : ''}
        ${e.books?.length ? `<span class="wb-badges">${e.books
          .map((b) => `<span class="wb-badge" title="${esc(bookName(b)?.title || b)}">${esc(bookName(b)?.short || b)}</span>`)
          .join('')}</span>` : ''}
      </div>`;
  const more = senses.length > SENSES_SHOWN;
  const details = `<div class="vocab-entry__details">
      ${readings.length ? `<div class="vocab-ipas">${readings
        .map((r) => `<span class="vocab-ipa-chip">${r.label ? `<b>${esc(r.label)}</b>` : ''}${esc(r.ipa)}</span>`)
        .join('')}</div>` : ''}
      ${senses.length
        ? `<ol class="vocab-def vocab-senses${more ? ' is-clamped' : ''}">${senses.map((s) => `<li>${esc(s)}</li>`).join('')}</ol>${more
          ? `<button type="button" class="vocab-more btn-link" data-act="nb-more">${tHtml('notebook.list.showMore')}</button>` : ''}`
        : `<p class="vocab-empty-def">${tHtml('notebook.list.noDefinition')}</p>`}
      ${sourceSentenceHtml(e.context, lemma)}
      ${note ? `<p class="vocab-note">${esc(note)}</p>` : ''}
      <div class="vocab-foot">
        ${factsHtml(e, saved, now)}
        <span class="vocab-actions">
          <button type="button" class="vocab-action vocab-copy-full" data-act="nb-copy" data-id="${id}">${COPY_ICON}<span>${tHtml('notebook.list.copyWithMeaning')}</span></button>
          ${!vocabLookupLang({ lemma, sourceLang: clean(e.sourceLang) }) || e.known ? `<button type="button" class="vocab-action vocab-known${e.known ? ' is-on' : ''}" data-act="wb-known" data-q="${esc(lemma)}" data-known="${e.known ? '0' : '1'}" aria-pressed="${!!e.known}">${ICON.check}<span>${e.known ? tHtml('notebook.books.markedKnown') : tHtml('notebook.books.markKnown')}</span></button>` : ''}
          ${opts.bookPick ? `<button type="button" class="vocab-action vocab-tobook" data-act="ub-pick" data-q="${esc(lemma)}" aria-haspopup="menu" aria-expanded="false">${ICON.bookAdd}<span>${tHtml('notebook.list.addToBook')}</span></button>` : ''}
          <button type="button" class="vocab-action vocab-remove" data-act="nb-del" data-id="${id}">${ICON.remove}<span>${tHtml('common.remove')}</span></button>
        </span>
      </div>
    </div>`;
  const lookupLang = vocabLookupLang({ lemma, sourceLang: clean(e.sourceLang) });
  return `<article class="vocab-item ${open ? 'is-expanded' : 'is-collapsed'}" data-id="${id}" data-az="${vocabAzLetter(lemma)}">
    <div class="vocab-entry__toggle">
      <div class="vocab-row__main" data-act="nb-toggle" data-id="${id}" role="button" tabindex="0" aria-expanded="${open}">${head}</div>
      <span class="vocab-row__end">
        ${play}
        ${copyButtonHtml(lemma)}
        ${lookupButton(lemma, lookupLang)}
        <time class="vocab-when" datetime="${saved ? new Date(saved).toISOString() : ''}">${esc(vocabWhen(saved, now))}</time>
        <span class="vocab-chevron" data-act="nb-toggle" data-id="${id}" aria-hidden="true">${ICON.chevron}</span>
      </span>
    </div>
    ${details}
  </article>`;
}

/** Day heading the Recent sort puts above this entry. */
export function vocabEntryGroup(e: VocabViewEntry, now = Date.now()): string {
  return vocabDayGroup(at(e), now);
}

/** Rows in the given order, with day headings for the Recent sort. */
export function vocabListHtml(entries: VocabViewEntry[], opts: VocabListOptions): string {
  const now = opts.now ?? Date.now();
  let group = opts.afterGroup || '';
  return entries
    .map((e) => {
      let heading = '';
      if (opts.sort === 'recent') {
        const g = vocabDayGroup(at(e), now);
        if (g !== group) {
          group = g;
          heading = `<h4 class="vocab-group">${esc(g)}</h4>`;
        }
      }
      return heading + vocabEntryHtml(e, opts.expanded.has(e.id), now, { bookPick: opts.bookPick });
    })
    .join('');
}

export interface RecentLookup {
  q: string;
  /** Milliseconds since epoch; 0 when an old entry kept only a clock time. */
  at: number;
}

/**
 * Recent lookups as notebook rows: the word, and when it is in the notebook its first
 * pronunciation and part of speech, then Play, Copy, Look up, the same save control a lookup has
 * (the heart for My words and, with books of your own, "Add to word book"), and the time.
 * The row itself looks up. The heart saves with wb-save (data-q) and removes with nb-del
 * (data-id), as Google Translate's history rows star a word in place.
 */
/**
 * Recent lookups that contain the search text, in their stored order, the way a browser's
 * history page filters as you type. An empty search keeps every entry.
 */
export function filterRecentLookups(items: RecentLookup[], query: string): RecentLookup[] {
  const q = String(query || '').trim().toLowerCase();
  if (!q) return items;
  return items.filter((item) => clean(item.q).toLowerCase().includes(q));
}

export function recentListHtml(
  items: RecentLookup[],
  saved: (q: string) => VocabViewEntry | undefined,
  now = Date.now(),
  opts: { bookPick?: boolean } = {},
): string {
  let group = '';
  return items
    .map((item) => {
      const q = clean(item.q);
      if (!q) return '';
      const g = vocabDayGroup(item.at, now);
      const heading = g !== group ? `<h4 class="vocab-group">${esc(g)}</h4>` : '';
      group = g;
      const e = saved(q);
      const reading = e ? entryReadings(e)[0] : undefined;
      const pos = e ? clean(e.partOfSpeech) : '';
      const lang = e ? vocabLookupLang({ lemma: clean(e.lemma), sourceLang: clean(e.sourceLang) }) : '';
      return `${heading}<article class="vocab-item recent-item is-collapsed${e ? ' is-saved' : ''}" data-q="${esc(q)}">
    <div class="vocab-entry__toggle">
      <div class="vocab-row__main" data-act="lookup" data-q="${esc(q)}"${lang ? ` data-lang="${esc(lang)}"` : ''} role="button" tabindex="0" aria-label="${tHtml('notebook.lookUpWord', { word: q })}"><div class="vocab-row__head">
        <h3 class="vocab-lemma">${esc(q)}</h3>
        ${reading ? `<span class="vocab-reading">${esc(reading.ipa)}</span>` : ''}
        ${posTag(pos)}
      </div></div>
      <span class="vocab-row__end">
        ${playButton(q, e ? entryLang(e) : vocabHeadwordLang({ lemma: q }))}
        ${copyButtonHtml(q)}
        ${lookupButton(q, lang)}
        ${e
          ? `<button type="button" class="vocab-open vocab-save is-on" data-act="nb-del" data-id="${esc(e.id)}" aria-pressed="true" title="${tHtml('notebook.list.removeFromMyWords')}" aria-label="${tHtml('notebook.list.removeWordFromMyWords', { word: q })}">${ICON.heart}</button>`
          : `<button type="button" class="vocab-open vocab-save" data-act="wb-save" data-q="${esc(q)}" aria-pressed="false" title="${tHtml('notebook.list.saveToMyWords')}" aria-label="${tHtml('notebook.list.saveWordToMyWords', { word: q })}">${ICON.heart}</button>`}
        ${opts.bookPick ? addToBookButtonHtml(q) : ''}
        <time class="vocab-when"${item.at ? ` datetime="${new Date(item.at).toISOString()}"` : ''}>${esc(vocabWhen(item.at, now))}</time>
        <button type="button" class="vocab-open vocab-recent-del" data-act="recent-del" data-q="${esc(q)}" title="${tHtml('notebook.list.removeFromRecent')}" aria-label="${tHtml('notebook.list.removeWordFromRecent', { word: q })}">${ICON.dismiss}</button>
      </span>
    </div>
  </article>`;
    })
    .join('');
}
