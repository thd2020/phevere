/**
 * Where a saved word was met: the app, the web page or document, the page number and the
 * sentence around the word. Desktop capture fills it at the moment of a selection lookup, the
 * phone fills the launching app (and a page title, URL, or sentence when available).
 *
 * It is stored as JSON in the nullable `vocab.context` column, written when the word is first
 * saved and field-merged when richer metadata arrives on sync or form folding. Titles, URLs and
 * sentences are personal data: they stay in the learner's own notebook and travel only through
 * the learner's own account sync.
 */

export interface SourceContext {
  /** The app the word was selected in ("Chrome", "Acrobat", "Kindle"). */
  app?: string;
  /** That app's package name on Android ("ai.x.grok"), which finds its icon. */
  appId?: string;
  /** The web page or window title, without the app's name. */
  title?: string;
  /** The page address, http or https only. */
  url?: string;
  /** The document name ("GEB.pdf"). */
  doc?: string;
  /** The page number in the document, when the reader shows it. */
  page?: number;
  /** The sentence around the word, at most about 300 characters. */
  sentence?: string;
}

const LIMITS = { app: 60, title: 300, url: 2000, doc: 300, sentence: 400 } as const;

function cleanText(v: unknown, max: number): string | undefined {
  if (typeof v !== 'string') return undefined;
  const s = v.replace(/[\u0000-\u001f\u007f\u200b-\u200d\ufeff]+/g, ' ').replace(/\s+/g, ' ').trim();
  if (!s) return undefined;
  return s.length > max ? `${s.slice(0, max - 1).trimEnd()}…` : s;
}

/** Keeps a web address only when it is http or https; local paths and script URLs are dropped. */
export function cleanSourceUrl(v: unknown): string | undefined {
  if (typeof v !== 'string') return undefined;
  const s = v.trim();
  if (!/^https?:\/\/[^\s]+$/i.test(s) || s.length > LIMITS.url) return undefined;
  try {
    const u = new URL(s);
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return undefined;
    // Credentials in a URL never belong in a notebook.
    u.username = '';
    u.password = '';
    return u.toString();
  } catch {
    return undefined;
  }
}

/** A package name or bundle ID: dot-separated identifiers, as Android and iOS define them. */
function cleanAppId(v: unknown): string | undefined {
  if (typeof v !== 'string') return undefined;
  const s = v.trim();
  return s.length <= 200 && /^[A-Za-z][A-Za-z0-9_-]*(\.[A-Za-z0-9_-]+)+$/.test(s) ? s : undefined;
}

/** Validates any value (a parsed JSON column, a sync record, an IPC payload) into a SourceContext. */
export function normalizeSourceContext(raw: unknown): SourceContext | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  const out: SourceContext = {};
  const app = cleanText(r.app, LIMITS.app);
  const appId = app ? cleanAppId(r.appId) : undefined;
  const title = cleanText(r.title, LIMITS.title);
  const url = cleanSourceUrl(r.url);
  const doc = cleanText(r.doc, LIMITS.doc);
  const sentence = cleanText(r.sentence, LIMITS.sentence);
  const page = Number(r.page);
  if (app) out.app = app;
  if (appId) out.appId = appId;
  if (title) out.title = title;
  if (url) out.url = url;
  if (doc) out.doc = doc;
  if (Number.isInteger(page) && page > 0 && page < 100000) out.page = page;
  if (sentence) out.sentence = sentence;
  return Object.keys(out).length ? out : null;
}

/**
 * Field-by-field merge of two contexts, preferring `primary` for each field while filling any
 * missing fields (such as `url`, `doc`, `page`, `title`, or `sentence`) from `fallback`.
 * Prevents a sparse mobile capture (`{ app: 'Chrome' }`) from discarding rich desktop metadata.
 */
export function mergeSourceContext(
  primary: SourceContext | null | undefined,
  fallback: SourceContext | null | undefined,
): SourceContext | undefined {
  const a = normalizeSourceContext(primary);
  const b = normalizeSourceContext(fallback);
  if (!a) return b || undefined;
  if (!b) return a;
  return (
    normalizeSourceContext({
      app: a.app || b.app,
      appId: a.appId || (a.app && b.app && a.app.toLowerCase() === b.app.toLowerCase() ? b.appId : !a.app ? b.appId : undefined),
      title: a.title || b.title,
      url: a.url || b.url,
      doc: a.doc || b.doc,
      page: a.page ?? b.page,
      sentence: a.sentence || b.sentence,
    }) || undefined
  );
}

/** The `vocab.context` column value: JSON, or null when there is nothing to keep. */
export function sourceContextToJson(ctx: unknown): string | null {
  const n = normalizeSourceContext(ctx);
  return n ? JSON.stringify(n) : null;
}

export function sourceContextFromJson(v: unknown): SourceContext | undefined {
  if (v == null || v === '') return undefined;
  if (typeof v === 'object') return normalizeSourceContext(v) || undefined;
  try {
    return normalizeSourceContext(JSON.parse(String(v))) || undefined;
  } catch {
    return undefined;
  }
}

/* --------------------------------------------------------------- sentence */

const SENTENCE_CAP = 300;

/** Abbreviations whose trailing period does not terminate a sentence. */
const ABBREV_END_RE =
  /(?:^|[\s(])(?:mr|mrs|ms|dr|prof|st|jr|sr|vs|etc|e\.g|i\.e|cf|c|ca|al|fig|figs|no|nos|vol|vols|ch|pp?|sec|eq|ed|eds|u\.s|u\.k|a\.m|p\.m|jan|feb|mar|apr|jun|jul|aug|sep|sept|oct|nov|dec)\.?$/i;

/**
 * The sentence of `text` (a paragraph or a line read from the page) that holds `word`, at most
 * `cap` characters. Skips abbreviation periods ("Dr.", "e.g.", "U.S.") and decimal points ("3.14")
 * so sentences stay intact; longer sentences are windowed around the word at word boundaries.
 */
export function extractSentence(text: string, word: string, cap = SENTENCE_CAP): string | undefined {
  const para = String(text || '').replace(/\s+/g, ' ').trim();
  const w = String(word || '').replace(/\s+/g, ' ').trim();
  if (!para || !w) return undefined;
  const lower = para.toLowerCase();
  const at = lower.indexOf(w.toLowerCase());
  if (at < 0) return undefined;

  const ends: number[] = [];
  const re = /[.!?。！？]+["'”’)\]]*(?=\s|$)|[。！？]/g;
  for (let m = re.exec(para); m; m = re.exec(para)) {
    const endIdx = m.index + m[0].length;
    if (m[0].startsWith('.')) {
      const before = para.slice(Math.max(0, m.index - 12), m.index);
      // Do not break on decimal numbers (3.14), single-letter initials (J. K.), or common abbreviations.
      if (/\d$/.test(before) && /^\s*\d/.test(para.slice(endIdx))) continue;
      if (/(?:^|[\s(])[A-Z]$/.test(before)) continue;
      if (ABBREV_END_RE.test(before)) continue;
    }
    ends.push(endIdx);
  }

  let start = 0;
  let end = para.length;
  for (const e of ends) {
    if (e <= at) start = e;
    else if (e >= at + w.length) {
      end = e;
      break;
    }
  }
  let s = para.slice(start, end).trim();
  if (s.length <= cap) return s.length > w.length ? s : undefined;
  // Too long: a window around the word.
  const rel = s.toLowerCase().indexOf(w.toLowerCase());
  const half = Math.max(0, Math.floor((cap - w.length) / 2));
  let a = Math.max(0, rel - half);
  let b = Math.min(s.length, rel + w.length + half);
  if (a > 0) {
    const sp = s.indexOf(' ', a);
    if (sp >= 0 && sp < rel) a = sp + 1;
  }
  if (b < s.length) {
    const sp = s.lastIndexOf(' ', b);
    if (sp > rel + w.length) b = sp;
  }
  s = `${a > 0 ? '…' : ''}${s.slice(a, b).trim()}${b < s.length ? '…' : ''}`;
  return s;
}

/** Common irregular English inflections keyed by lemma so sentences highlight the exact form used. */
const IRREGULAR_FORMS: Record<string, readonly string[]> = {
  be: ['am', 'is', 'are', 'was', 'were', 'been', 'being'],
  go: ['goes', 'went', 'gone', 'going'],
  do: ['does', 'did', 'done', 'doing'],
  have: ['has', 'had', 'having'],
  buy: ['bought', 'buying', 'buys'],
  bring: ['brought', 'bringing', 'brings'],
  think: ['thought', 'thinking', 'thinks'],
  teach: ['taught', 'teaching', 'teaches'],
  catch: ['caught', 'catching', 'catches'],
  seek: ['sought', 'seeking', 'seeks'],
  fight: ['fought', 'fighting', 'fights'],
  run: ['ran', 'running', 'runs'],
  begin: ['began', 'begun', 'beginning', 'begins'],
  write: ['wrote', 'written', 'writing', 'writes'],
  take: ['took', 'taken', 'taking', 'takes'],
  give: ['gave', 'given', 'giving', 'gives'],
  see: ['saw', 'seen', 'seeing', 'sees'],
  know: ['knew', 'known', 'knowing', 'knows'],
  grow: ['grew', 'grown', 'growing', 'grows'],
  draw: ['drew', 'drawn', 'drawing', 'draws'],
  fall: ['fell', 'fallen', 'falling', 'falls'],
  rise: ['rose', 'risen', 'rising', 'rises'],
  speak: ['spoke', 'spoken', 'speaking', 'speaks'],
  break: ['broke', 'broken', 'breaking', 'breaks'],
  choose: ['chose', 'chosen', 'choosing', 'chooses'],
  drive: ['drove', 'driven', 'driving', 'drives'],
  wear: ['wore', 'worn', 'wearing', 'wears'],
  bear: ['bore', 'borne', 'born', 'bearing', 'bears'],
  tear: ['tore', 'torn', 'tearing', 'tears'],
  eat: ['ate', 'eaten', 'eating', 'eats'],
  fly: ['flew', 'flown', 'flying', 'flies'],
  find: ['found', 'finding', 'finds'],
  hold: ['held', 'holding', 'holds'],
  keep: ['kept', 'keeping', 'keeps'],
  leave: ['left', 'leaving', 'leaves'],
  make: ['made', 'making', 'makes'],
  say: ['said', 'saying', 'says'],
  sing: ['sang', 'sung', 'singing', 'sings'],
  sink: ['sank', 'sunk', 'sinking', 'sinks'],
  sit: ['sat', 'sitting', 'sits'],
  stand: ['stood', 'standing', 'stands'],
  swim: ['swam', 'swum', 'swimming', 'swims'],
  win: ['won', 'winning', 'wins'],
  goose: ['geese'],
  tooth: ['teeth'],
  foot: ['feet'],
  mouse: ['mice'],
  child: ['children'],
  ox: ['oxen'],
  person: ['people'],
  man: ['men'],
  woman: ['women'],
};

/**
 * Where the saved word sits in the sentence: matches exact multi-word phrases on word boundaries,
 * regular inflections (including doubled consonants like `run` -> `running`, `stop` -> `stopped`,
 * `-y` -> `-ied`, drop-`e` `-ing`), and common irregular forms (`go` -> `went`, `buy` -> `bought`,
 * `goose` -> `geese`), without falsely highlighting substrings like "art" inside "cart".
 */
export function findWordInSentence(sentence: string, lemma: string): { index: number; length: number } | null {
  const s = String(sentence || '');
  const w = String(lemma || '').trim().toLowerCase();
  if (!s || !w) return null;

  // Multi-word or CJK/non-Latin phrase: match directly with Latin word boundaries when Latin.
  if (/\s/.test(w) || !/^[\p{L}\p{M}'’-]+$/u.test(w)) {
    const escaped = w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const latinEdge = /[a-z0-9]/i.test(w);
    const re = latinEdge ? new RegExp(`(?<![\\p{L}\\p{N}])${escaped}(?![\\p{L}\\p{N}])`, 'iu') : new RegExp(escaped, 'iu');
    const hit = re.exec(s);
    return hit ? { index: hit.index, length: hit[0].length } : null;
  }

  const irregulars = IRREGULAR_FORMS[w];
  const tokenRe = /[\p{L}\p{M}'’-]+/gu;
  const stem = w.length > 4 ? w.replace(/(e|y|ies|es|s)$/u, '') : w.endsWith('e') && w.length >= 4 ? w.slice(0, -1) : w;
  const doubled = w.length >= 3 && /[bcdfghjklmnpqrstvwxz]$/.test(w) ? `${w}${w[w.length - 1]}` : '';
  const yStem = w.length >= 3 && /[bcdfghjklmnpqrstvwxz]y$/.test(w) ? w.slice(0, -1) : '';

  let inflected: { index: number; length: number } | null = null;
  for (let m = tokenRe.exec(s); m; m = tokenRe.exec(s)) {
    const t = m[0].toLowerCase().replace(/’/g, "'");
    const bare = t.replace(/'s$/, '');
    if (bare === w) return { index: m.index, length: m[0].length };
    if (inflected) continue;
    if (irregulars && irregulars.includes(bare)) {
      inflected = { index: m.index, length: m[0].length };
      continue;
    }
    if (doubled && (bare === `${doubled}ed` || bare === `${doubled}ing` || bare === `${doubled}er`)) {
      inflected = { index: m.index, length: m[0].length };
      continue;
    }
    if (yStem && (bare === `${yStem}ies` || bare === `${yStem}ied` || bare === `${yStem}ier` || bare === `${yStem}iest`)) {
      inflected = { index: m.index, length: m[0].length };
      continue;
    }
    if (stem.length >= 3 && bare.startsWith(stem) && bare.length - stem.length <= 4) {
      const tail = bare.slice(stem.length);
      if (/^(?:s|es|ed|d|ing|er|ers|est|ly|n|en)$/.test(tail)) {
        inflected = { index: m.index, length: m[0].length };
      }
    }
  }
  return inflected;
}

/* ------------------------------------------------------------------ sources */

export interface SourceGroupKey {
  key: string;
  kind: 'doc' | 'site' | 'app';
  label: string;
  /** For an app: its package name when one of its words recorded it. */
  appId?: string;
}

/** Normalized site host (strips `www.`, mobile `m.`/`mobile.`, `old.reddit.com`, maps `twitter.com` -> `x.com`). */
export function siteOf(url: string | undefined): string {
  if (!url) return '';
  try {
    let h = new URL(url).hostname.toLowerCase();
    h = h.replace(/^www\./, '');
    // en.m.wikipedia.org -> en.wikipedia.org
    h = h.replace(/^([a-z]{2,3})\.m\.(wikipedia|wiktionary|wikisource|wikibooks)\.org$/, '$1.$2.org');
    // m.youtube.com, mobile.twitter.com, old.reddit.com -> canonical host
    h = h.replace(/^(?:m|mobile|amp)\.(?=[a-z0-9-]+\.[a-z]{2,}$)/, '');
    if (h === 'old.reddit.com' || h === 'np.reddit.com' || h === 'new.reddit.com') h = 'reddit.com';
    if (h === 'twitter.com') h = 'x.com';
    if (h === 'youtu.be') h = 'youtube.com';
    return h;
  } catch {
    return '';
  }
}

/**
 * The site's own icon, the way browsers find one when a page names none: /favicon.ico at the
 * site's address. It comes from the site the word was read on, not from a third-party icon
 * service, so it loads wherever that site does. '' for an unreadable host.
 */
export function siteIconUrl(host: string): string {
  const h = String(host || '').trim().toLowerCase();
  return /^[a-z0-9.-]+\.[a-z]{2,}$/.test(h) ? `https://${h}/favicon.ico` : '';
}

/** Second-level labels that countries register names under, as in bbc.co.uk or sina.com.cn. */
const SECOND_LEVEL = new Set(['co', 'com', 'net', 'org', 'gov', 'edu', 'ac', 'or', 'ne', 'go', 'gob', 'mil', 'nic']);

/**
 * The letter on a site's tile when its icon does not load, as Chrome's new tab page draws one:
 * the first letter of the site's name, skipping "www", subdomains such as "en", the top-level
 * domain and a short second level such as the "co" of bbc.co.uk.
 */
export function siteMonogram(host: string): string {
  const labels = String(host || '').toLowerCase().split('.').filter(Boolean);
  const tld = labels.length > 1 ? labels.pop()! : '';
  // Only a country's own second level ("co.uk", "com.cn"), so a short name such as cnn in
  // edition.cnn.com or qq in mail.qq.com stays the name.
  if (tld.length === 2 && labels.length > 1 && SECOND_LEVEL.has(labels[labels.length - 1])) labels.pop();
  const name = labels[labels.length - 1] || '';
  return (name.match(/[\p{L}\p{N}]/u)?.[0] || '').toLocaleUpperCase('en');
}

/**
 * The group a saved word belongs to: the document when there is one, otherwise the web site,
 * otherwise the app it was selected in (a chat or reading app that shows no address).
 */
export function sourceGroupOf(ctx: SourceContext | null | undefined): SourceGroupKey | null {
  if (!ctx) return null;
  if (ctx.doc) return { key: `doc:${ctx.doc.toLowerCase()}`, kind: 'doc', label: ctx.doc };
  const site = siteOf(ctx.url);
  if (site) return { key: `site:${site}`, kind: 'site', label: site };
  // By name, so words saved before the package name was recorded join the same group. The
  // phone reports an app's name the same way every time, so the key keeps its capitals for
  // the word book's "From Grok".
  if (ctx.app) return { key: `app:${ctx.app}`, kind: 'app', label: ctx.app, ...(ctx.appId ? { appId: ctx.appId } : {}) };
  return null;
}

/** A document name without its extension, as a word book title ("GEB.pdf" becomes "GEB"). */
export function sourceBookTitle(label: string): string {
  const t = String(label || '').trim();
  const bare = t.replace(/\.(pdf|epub|mobi|azw3?|djvu|docx?|txt)$/i, '').trim();
  return (bare || t).slice(0, 80);
}

/** Whether a word saved from the pop-up is the text that was selected (or an inflected form of it). */
export function lookupTextMatches(selected: string, lemma: string): boolean {
  const s = String(selected || '').trim().toLowerCase();
  const l = String(lemma || '').trim().toLowerCase();
  if (!s || !l) return false;
  if (s === l || s.includes(l) || l.includes(s)) return true;
  if (IRREGULAR_FORMS[l]?.includes(s) || IRREGULAR_FORMS[s]?.includes(l)) return true;
  let i = 0;
  while (i < s.length && i < l.length && s[i] === l[i]) i += 1;
  return i >= Math.min(4, Math.min(s.length, l.length) - 1) && i >= 3;
}
