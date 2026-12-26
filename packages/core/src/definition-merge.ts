/**
 * Cross-source definition merge: identical / near-identical glosses collapse
 * into one sense with multiple citation labels (Free Dictionary · Wiktionary · Datamuse).
 */

import { isGrammaticalFormOfGloss } from './lookup-policy';
import { latinLemmasByPos } from './text-normalize';
import { exampleKey, tidyExample } from './example-text';
import { extractInlineSenseNotes } from './sense-notes';

export { exampleKey, tidyExample };

export interface MergeableDefinition {
  partOfSpeech: string;
  meaning: string;
  synonyms?: string[];
  antonyms?: string[];
  examples?: string[];
  source: string;
  sources?: string[];
  /** Lower = more common / earlier in Free Dictionary. */
  senseOrder?: number;
  /** SemCor tag count of the aligned WordNet sense (see sense-frequency.ts); absent when unaligned. */
  frequency?: number;
  /**
   * A sense of the looked-up form itself from a source that usually answers with its lemma's:
   * WordNet, through Datamuse, defines "savings" as "a fund of money put by as a reserve".
   */
  ownSense?: boolean;
  /** Grammar codes, usage labels and collocations (sense-notes.ts); a merge keeps them all. */
  grammar?: string[];
  labels?: string[];
  collocations?: string[];
  /** True when the source explicitly tagged this sense as a Proper noun (Wiktionary Proper noun, Datamuse N). */
  properNoun?: boolean;
}

/** Default senseOrder for sources without an explicit reading-order slot (offline packs, Youdao). */
const DEFAULT_SENSE_ORDER = 7000;

const SUBSCRIPT_MAP: Record<string, string> = {
  '₀': '0', '₁': '1', '₂': '2', '₃': '3', '₄': '4', '₅': '5', '₆': '6', '₇': '7', '₈': '8', '₉': '9',
  '⁰': '0', '¹': '1', '²': '2', '³': '3', '⁴': '4', '⁵': '5', '⁶': '6', '⁷': '7', '⁸': '8', '⁹': '9',
  '−': '-', '–': '-', '—': '-',
};

/**
 * Strip sense numbers, parenthetical asides, and normalize for comparison. `keepAsides` keeps the
 * text of the asides, for a qualifier one source puts in brackets ("(of a book or document) Not
 * abridged") and another writes into the sense ("Of a book or document, not abridged").
 */
export function normalizeMeaningForMerge(raw: string, keepAsides = false): string {
  let s = (raw || '')
    .normalize('NFC')
    // Wiktionary's inline <style> text (.mw-parser-output .defdate{…}) kept two copies of a sense apart.
    .replace(/<(style|script)\b[^>]*>[\s\S]*?<\/\1>/gi, ' ')
    // Collapse inline chemical/math <sub>/<sup> tags directly onto adjacent characters ("CH<sub>2</sub>" -> "CH2").
    .replace(/<\/?(?:sub|sup)\b[^>]*>/gi, '')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&[a-z]+;/gi, ' ')
    .replace(/[₀-₉⁰-⁹−–—]/g, (ch) => SUBSCRIPT_MAP[ch] || ch)
    .toLowerCase()
    // Normalize spaced chemical formula digits ("ch 2 =ch-" -> "ch2=ch-").
    .replace(/\b([a-z]{1,2})\s+(\d)\b/g, '$1$2')
    .replace(/[\u2018\u2019]/g, "'")
    .replace(/[\u201c\u201d]/g, '"');

  // Drop leading sense markers
  s = s.replace(/^\s*(?:\(?\d+[.)]\)?|[①②③④⑤⑥⑦⑧⑨⑩]|[a-z]\))\s*/i, '');

  // Parenthetical asides (often POS tags / register notes that differ across sources)
  if (!keepAsides) {
    s = s.replace(/\([^)]*\)/g, ' ');
    s = s.replace(/（[^）]*）/g, ' ');
  }

  // Common leading tags that sources disagree on
  s = s.replace(
    /^\s*(?:countable|uncountable|transitive|intransitive|often preceded by (?:the )?definite article|chiefly|informal|formal|slang|archaic|obsolete)\s*,?\s*/gi,
    '',
  );
  s = s.replace(
    /(?:,\s*)?(?:countable|uncountable|transitive|intransitive|often preceded by (?:the )?definite article)\b/gi,
    '',
  );

  s = s
    .replace(/[^\p{L}\p{N}\s'-]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  return s;
}

function tokenize(normalized: string): string[] {
  return normalized.split(/\s+/).filter((t) => t.length > 0);
}

/** Cheap Levenshtein ratio for short glosses (cap length to keep O(n²) sane). */
function levenshteinRatio(a: string, b: string): number {
  if (a === b) return 1;
  const maxLen = Math.max(a.length, b.length);
  if (maxLen === 0) return 1;
  if (maxLen > 280) {
    // Fall back to prefix/containment for very long strings
    const shorter = a.length <= b.length ? a : b;
    const longer = a.length <= b.length ? b : a;
    if (longer.includes(shorter) && shorter.length / longer.length >= 0.85) return 0.92;
    return 0;
  }

  const m = a.length;
  const n = b.length;
  const dp = new Array(n + 1);
  for (let j = 0; j <= n; j++) dp[j] = j;
  for (let i = 1; i <= m; i++) {
    let prev = dp[0];
    dp[0] = i;
    for (let j = 1; j <= n; j++) {
      const tmp = dp[j];
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      dp[j] = Math.min(dp[j] + 1, dp[j - 1] + 1, prev + cost);
      prev = tmp;
    }
  }
  return 1 - dp[n] / maxLen;
}

/** Webster/GCIDE `n` / `v. t.`, Datamuse `n`, WordNet `noun` → one label. */
const POS_ALIAS: Record<string, string> = {
  n: 'noun',
  noun: 'noun',
  nouns: 'noun',
  pl: 'noun',
  v: 'verb',
  vt: 'verb',
  vi: 'verb',
  vb: 'verb',
  verb: 'verb',
  verbs: 'verb',
  a: 'adjective',
  adj: 'adjective',
  adjective: 'adjective',
  pa: 'adjective',
  adv: 'adverb',
  adverb: 'adverb',
  superl: 'adjective',
  compar: 'adjective',
  prep: 'preposition',
  preposition: 'preposition',
  pron: 'pronoun',
  pronoun: 'pronoun',
  conj: 'conjunction',
  conjunction: 'conjunction',
  interj: 'interjection',
  interjection: 'interjection',
  art: 'article',
  article: 'article',
  det: 'determiner',
  determiner: 'determiner',
  num: 'numeral',
  numeral: 'numeral',
};

export function canonicalPos(raw?: string): string {
  const original = (raw || '').trim();
  if (!original) return 'unknown';
  const lower = original.toLowerCase().replace(/\./g, ' ').replace(/\s+/g, ' ').trim();
  const compact = lower.replace(/[^a-z]+/g, '');
  if (POS_ALIAS[compact]) return POS_ALIAS[compact];
  const first = lower.split(' ')[0];
  if (POS_ALIAS[first]) return POS_ALIAS[first];
  if (/^v(\s+[ti])+$/.test(lower) || compact.startsWith('vb')) return 'verb';
  if (/^p\s*(pr|p|a)\b/.test(lower)) return compact === 'pa' ? 'adjective' : 'verb';
  if (lower.includes('noun')) return 'noun';
  if (lower.includes('verb')) return 'verb';
  if (lower.includes('adjective')) return 'adjective';
  if (lower.includes('adverb')) return 'adverb';
  if (lower.includes('pronoun')) return 'pronoun';
  if (lower.includes('preposition')) return 'preposition';
  if (lower.includes('conjunction')) return 'conjunction';
  if (lower.includes('interjection')) return 'interjection';
  return lower || 'unknown';
}

const POS_CHIP_ABBREV: Record<string, string> = {
  adjective: 'adj.',
  adverb: 'adv.',
  preposition: 'prep.',
  pronoun: 'pron.',
  conjunction: 'conj.',
  interjection: 'interj.',
  article: 'art.',
  determiner: 'det.',
  numeral: 'num.',
};

/**
 * Chip label only. Noun/verb stay full (short already). Long POS → adj., adv., …
 * Headings in the main pane should use `canonicalPos`, not this.
 */
export function abbreviatePos(raw?: string): string {
  const canon = canonicalPos(raw);
  return POS_CHIP_ABBREV[canon] || canon;
}

function samePos(a: string, b: string): boolean {
  const pa = canonicalPos(a);
  const pb = canonicalPos(b);
  if (pa === pb) return true;
  if (pa === 'unknown' || pb === 'unknown') return true;
  return false;
}

function plainLength(raw: string): number {
  return String(raw || '')
    .replace(/<(style|script)\b[^>]*>[\s\S]*?<\/\1>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim().length;
}

function meaningSourceRank(def: MergeableDefinition): number {
  const blob = `${def.source || ''} ${(def.sources || []).join(' ')}`.toLowerCase();
  if (blob.includes('oxford')) return 0;
  if (blob.includes('collins')) return 1;
  if (blob.includes('wordsapi')) return 2;
  if (blob.includes('wiktionary')) return 3;
  if (blob.includes('wordnet')) return 4;
  if (blob.includes('free dictionary')) return 5;
  if (blob.includes('datamuse')) return 6;
  if (blob.includes('webster') || blob.includes('gcide')) return 7;
  return 8;
}

/**
 * Pick the display wording when two sources merge: prefer the fresher modern dictionary
 * (e.g. live Wiktionary over Free Dictionary API's older snapshot or Webster 1913) unless the
 * fresher wording is drastically shorter, and compare plain-text length rather than HTML tags.
 */
function preferMeaning(base: MergeableDefinition, incoming: MergeableDefinition): string {
  const ta = (base.meaning || '').trim();
  const tb = (incoming.meaning || '').trim();
  if (!ta) return tb;
  if (!tb) return ta;
  const la = plainLength(ta);
  const lb = plainLength(tb);
  const ra = meaningSourceRank(base);
  const rb = meaningSourceRank(incoming);
  if (ra !== rb) {
    const [hi, lo, hiLen, loLen] = ra < rb ? [ta, tb, la, lb] : [tb, ta, lb, la];
    if (hiLen >= loLen * 0.6) return hi;
    return lo;
  }
  return la >= lb ? ta : tb;
}

function unionUnique(a?: string[], b?: string[]): string[] | undefined {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const x of [...(a || []), ...(b || [])]) {
    const k = exampleKey(x);
    if (!k || seen.has(k)) continue;
    seen.add(k);
    out.push(tidyExample(String(x)));
  }
  return out.length ? out : undefined;
}

export function dedupeExamples(list?: string[]): string[] | undefined {
  return unionUnique(list, []) || undefined;
}

function citeList(def: MergeableDefinition): string[] {
  if (def.sources && def.sources.length) return [...def.sources];
  return def.source ? [def.source] : [];
}

function formatSourceLabel(sources: string[]): string {
  const unique: string[] = [];
  const seen = new Set<string>();
  for (const s of sources) {
    const t = (s || '').trim();
    if (!t) continue;
    const k = t.toLowerCase();
    if (seen.has(k)) continue;
    seen.add(k);
    unique.push(t);
  }
  return unique.join(' · ');
}

/** Function words; negations stay, since "not abridged" and "abridged" are opposite senses. */
const STOPWORDS = new Set(
  ('a an the of or and to in on at by for with from as into onto than that which who whom whose this these those ' +
    'it its is are was were be been being has have had do does did such any some one ones ' +
    'especially particularly usually often also etc e g i e').split(' '),
);

const NEGATIONS = new Set(['not', 'no', 'non', 'never', 'without', 'nor', 'neither', 'lacking']);

/** Exact UK/US orthographic pairs that cannot be expressed as a single suffix rule. */
const SPELLING_PAIRS: Record<string, string> = {
  grey: 'gray',
  judgement: 'judgment',
  acknowledgement: 'acknowledgment',
  programme: 'program',
  plough: 'plow',
  cheque: 'check',
  gaol: 'jail',
  tyre: 'tire',
  mould: 'mold',
  sceptic: 'skeptic',
  sceptical: 'skeptical',
  artefact: 'artifact',
  storey: 'story',
  defence: 'defense',
  offence: 'offense',
  pretence: 'pretense',
  licence: 'license',
  practise: 'practice',
  analyse: 'analyze',
  paralyse: 'paralyze',
  catalyse: 'catalyze',
  centre: 'center',
  theatre: 'theater',
  metre: 'meter',
  litre: 'liter',
  fibre: 'fiber',
  sombre: 'somber',
  spectre: 'specter',
  manoeuvre: 'maneuver',
};

/** Narrow curated lexicographic synonyms used across Wiktionary/FreeDict/WordNet/Webster revisions. */
const SYNONYM_CANON: Record<string, string> = {
  permitted: 'allowed',
  permit: 'allow',
  pertaining: 'relating',
  pertain: 'relate',
  employed: 'used',
  utilize: 'use',
  utilized: 'used',
  utilizing: 'using',
  commence: 'begin',
  commencing: 'beginning',
  cease: 'stop',
  construct: 'build',
  constructed: 'built',
  possess: 'have',
  obtain: 'get',
  obtained: 'got',
  acquire: 'get',
  acquired: 'got',
  assist: 'help',
  reside: 'live',
  residing: 'living',
  dwelling: 'house',
  automobile: 'car',
  beverage: 'drink',
  physician: 'doctor',
  attorney: 'lawyer',
  infant: 'baby',
  rapidly: 'quickly',
  frequently: 'often',
  occasionally: 'sometimes',
  approximately: 'about',
  chiefly: 'mainly',
  primarily: 'mainly',
  formerly: 'previously',
  actually: 'really',
  individual: 'person',
  someone: 'person',
  somebody: 'person',
  component: 'part',
  portion: 'part',
  region: 'area',
  location: 'place',
  alter: 'change',
  modify: 'change',
  modified: 'changed',
  comprehend: 'understand',
  perceive: 'see',
  demonstrate: 'show',
  exhibit: 'show',
  indicate: 'show',
  terminate: 'end',
  conclude: 'end',
  purchase: 'buy',
  consume: 'eat',
};

/** Harman's S-stemmer (1991): plurals and third-person -s only, so "shortened" never meets "short". */
function sStem(w: string): string {
  if (w.length > 3 && /ies$/.test(w) && !/[ae]ies$/.test(w)) return w.slice(0, -3) + 'y';
  if (w.length > 3 && /es$/.test(w) && !/[aeo]es$/.test(w)) return w.slice(0, -1);
  if (w.length > 3 && /s$/.test(w) && !/[us]s$/.test(w)) return w.slice(0, -1);
  return w;
}

/** Normalize genuine British/American orthographic variants without false-merging unrelated words like house/horse. */
function spellingKey(word: string): string {
  let w = SPELLING_PAIRS[word] || word;
  if (w.length >= 5) {
    w = w
      .replace(/our$/, 'or')
      .replace(/ising$/, 'izing')
      .replace(/ised$/, 'ized')
      .replace(/isation$/, 'ization')
      .replace(/ise$/, 'ize')
      .replace(/ogue$/, 'og')
      .replace(/lling$/, 'ling')
      .replace(/lled$/, 'led')
      .replace(/ller$/, 'ler')
      .replace(/ae(?=[a-z]{2,})/, 'e')
      .replace(/oe(?=[a-z]{2,})/, 'e');
  }
  return SPELLING_PAIRS[w] || w;
}

function canonicalContentToken(raw: string): string {
  const s = spellingKey(sStem(raw));
  return SYNONYM_CANON[s] || s;
}

function contentWords(normalized: string): Set<string> {
  const out = new Set<string>();
  for (const t of tokenize(normalized)) {
    const w = t.replace(/'s$/, '').replace(/^['-]+|['-]+$/g, '');
    if (w && !STOPWORDS.has(w)) out.add(canonicalContentToken(w));
  }
  return out;
}

/** Narrow subject-domain taxonomy so disjoint domains like (heraldry) vs (mathematics) never merge. */
const DOMAIN_CANON: Record<string, string> = {
  heraldry: 'heraldry', heraldic: 'heraldry',
  mathematics: 'math', math: 'math', mathematical: 'math', algebra: 'math', geometry: 'math', calculus: 'math',
  law: 'law', legal: 'law', jurisprudence: 'law',
  anatomy: 'anatomy', anatomical: 'anatomy',
  architecture: 'architecture', architectural: 'architecture',
  botany: 'botany', botanical: 'botany',
  zoology: 'zoology', zoological: 'zoology', ornithology: 'zoology', ichthyology: 'zoology', entomology: 'zoology',
  chemistry: 'chemistry', chemical: 'chemistry', biochemistry: 'chemistry',
  physics: 'physics', physical: 'physics', optics: 'physics', thermodynamics: 'physics',
  medicine: 'medicine', medical: 'medicine', pathology: 'medicine', pharmacology: 'medicine', surgery: 'medicine',
  computing: 'computing', 'computer science': 'computing', programming: 'computing', software: 'computing',
  nautical: 'nautical', maritime: 'nautical', sailing: 'nautical',
  military: 'military', warfare: 'military',
  music: 'music', musical: 'music',
  grammar: 'grammar', linguistics: 'linguistics', phonetics: 'linguistics',
  geology: 'geology', mineralogy: 'geology',
  astronomy: 'astronomy', astrology: 'astrology',
  finance: 'finance', accounting: 'finance', economics: 'finance', banking: 'finance',
  religion: 'religion', theology: 'religion', ecclesiastical: 'religion', christianity: 'religion', islam: 'religion', judaism: 'religion',
  printing: 'printing', typography: 'printing',
  sports: 'sports', sport: 'sports', cricket: 'sports', baseball: 'sports', chess: 'games', gaming: 'games',
};

function domainSet(def: MergeableDefinition): Set<string> {
  const out = new Set<string>();
  const addFrom = (raw: string) => {
    for (const part of raw.toLowerCase().split(/[,;/]/)) {
      const key = part.trim();
      if (DOMAIN_CANON[key]) out.add(DOMAIN_CANON[key]);
    }
  };
  for (const l of def.labels || []) addFrom(l);
  const lead = /^\s*(?:\(([^)]*)\)\s*)+/.exec(String(def.meaning || '').replace(/<[^>]+>/g, ' '));
  if (lead) {
    for (const m of lead[0].matchAll(/\(([^)]+)\)/g)) addFrom(m[1]);
  }
  return out;
}

function incompatibleDomains(a: MergeableDefinition, b: MergeableDefinition): boolean {
  const da = domainSet(a);
  const db = domainSet(b);
  if (!da.size || !db.size) return false;
  for (const d of da) if (db.has(d)) return false;
  return true;
}

/** Wiktionary and its downstream mirrors (Free Dictionary API snapshot, Datamuse Wiktionary glosses, Kaikki). */
function wiktionaryLineageKind(def: MergeableDefinition): string {
  const blob = `${def.source || ''} ${(def.sources || []).join(' ')}`.toLowerCase();
  if (/free dictionary/.test(blob)) return 'freedict';
  if (/datamuse/.test(blob)) return 'datamuse';
  if (/kaikki/.test(blob)) return 'kaikki';
  if (/wiktionary/.test(blob)) return 'wiktionary';
  return '';
}

function isCrossSourceWiktionaryLineage(a: MergeableDefinition, b: MergeableDefinition): boolean {
  const ka = wiktionaryLineageKind(a);
  const kb = wiktionaryLineageKind(b);
  return !!ka && !!kb && ka !== kb;
}

function hasNegationMismatch(small: Set<string>, big: Set<string>): boolean {
  for (const w of big) if (NEGATIONS.has(w) && !small.has(w)) return true;
  for (const w of small) if (NEGATIONS.has(w) && !big.has(w)) return true;
  return false;
}

/**
 * ELEXIS-inspired sense alignment:
 * 1. Exact/containment match on normalized content tokens (with UK/US spelling + curated synonyms).
 * 2. Same-lineage Wiktionary revision drift (e.g. Wiktionary 2026 vs FreeDict 2021 snapshot):
 *    - Long verbatim leading prefix (≥ 8 words, ≥ 5 content words, ≥ 50% of shorter gloss), as in
 *      probation ("A period of time when a person occupies a position only conditionally and may...").
 *    - Elaborated revision where 100% of shorter's ≥ 6 content words stay in longer (ratio ≥ 0.65),
 *      as in monogram's appended clause.
 * 3. Cross-source high-overlap Dice match (≥ 6 content words, Dice ≥ 0.80, ≥ 5 shared stems, same
 *    negation polarity), keeping genuinely distinct nuances and short contrasting glosses apart.
 */
function sameSenseWords(a: string, b: string, sameLineage = false): boolean {
  const wa = contentWords(a);
  const wb = contentWords(b);
  const [small, big] = wa.size <= wb.size ? [wa, wb] : [wb, wa];
  if (!small.size) return false;

  let shared = 0;
  for (const w of small) if (big.has(w)) shared += 1;

  // 1. Exact / subset match (all content words of shorter present in longer, no polarity flip).
  const minRatio = sameLineage && small.size >= 6 ? 0.65 : 0.8;
  if (shared === small.size && !(small.size < 3 && small.size < big.size) && small.size / big.size >= minRatio) {
    if (!hasNegationMismatch(small, big)) return true;
  }

  // 2. Cross-source Wiktionary <-> FreeDict revision edit sharing a long verbatim opening.
  //    (Tail rewrites like "for poor performance" -> "if certain conditions are not met" legitimately
  //    introduce "not" in the rewritten condition, while any negation flip inside the core clause
  //    already breaks the 8-token shared prefix.)
  if (sameLineage) {
    const ta = tokenize(a);
    const tb = tokenize(b);
    const minToks = Math.min(ta.length, tb.length);
    let prefixToks = 0;
    let prefixContent = 0;
    while (prefixToks < minToks) {
      const ca = ta[prefixToks].replace(/'s$/, '');
      const cb = tb[prefixToks].replace(/'s$/, '');
      if (ca !== cb && canonicalContentToken(ca) !== canonicalContentToken(cb)) break;
      if (!STOPWORDS.has(ca)) prefixContent += 1;
      prefixToks += 1;
    }
    if (prefixToks >= 8 && prefixContent >= 5 && prefixToks / minToks >= 0.5) return true;
  }

  // 3. Cross-source / cross-era high-overlap match on longer glosses (Dice >= 0.80, same polarity).
  if (small.size >= 6 && shared >= 5 && !hasNegationMismatch(small, big)) {
    const dice = (2 * shared) / (small.size + big.size);
    if (dice >= 0.8) return true;
  }

  return false;
}

function areSimilar(a: MergeableDefinition, b: MergeableDefinition): boolean {
  if (!samePos(a.partOfSpeech, b.partOfSpeech)) return false;
  if (incompatibleDomains(a, b)) return false;
  const na = normalizeMeaningForMerge(a.meaning);
  const nb = normalizeMeaningForMerge(b.meaning);
  if (!na || !nb) return false;
  if (na === nb) return true;
  const sameLineage = isCrossSourceWiktionaryLineage(a, b);
  // Compared on words, not characters: "not abridged" holds "abridged", and one letter apart can
  // be another word ("temperature", "pressure" share most of a sentence).
  return (
    sameSenseWords(na, nb, sameLineage) ||
    sameSenseWords(normalizeMeaningForMerge(a.meaning, true), normalizeMeaningForMerge(b.meaning, true), sameLineage)
  );
}

/** Two senses that say the same thing (`areSimilar`), for saved lines that carry no part of speech. */
export function sameSense(a: string, b: string): boolean {
  return areSimilar({ partOfSpeech: '', meaning: a, source: '' }, { partOfSpeech: '', meaning: b, source: '' });
}

/** Drop less-specific grammar codes when a more specific combined code is already present. */
function cleanGrammarList(list: string[]): string[] {
  const low = new Set(list.map((x) => x.toLowerCase()));
  const drop = new Set<string>();
  if (low.has('countable and uncountable')) {
    drop.add('countable');
    drop.add('uncountable');
  }
  if (low.has('usually uncountable')) drop.add('uncountable');
  if (low.has('usually countable')) drop.add('countable');
  if (low.has('not generally comparable')) drop.add('not comparable');
  if (low.has('usually in the plural') || low.has('always in the plural') || low.has('often in the plural')) {
    drop.add('in the plural');
    drop.add('in plural');
  }
  return drop.size ? list.filter((x) => !drop.has(x.toLowerCase())) : list;
}

/** The grammar codes, labels and collocations of two merged senses, each listed once. */
function notesUnion(
  a: MergeableDefinition,
  b: MergeableDefinition,
  extraGrammar: string[] = [],
  extraLabels: string[] = [],
): Pick<MergeableDefinition, 'grammar' | 'labels' | 'collocations'> {
  const out: Pick<MergeableDefinition, 'grammar' | 'labels' | 'collocations'> = {};
  const addUnique = (items: string[]): string[] => {
    const list: string[] = [];
    for (const x of items) {
      const t = String(x || '').trim();
      if (t && !list.some((y) => y.toLowerCase() === t.toLowerCase())) list.push(t);
    }
    return list;
  };
  const grammar = cleanGrammarList(addUnique([...(a.grammar || []), ...(b.grammar || []), ...extraGrammar]));
  if (grammar.length) out.grammar = grammar;
  const labels = addUnique([...(a.labels || []), ...(b.labels || []), ...extraLabels]);
  if (labels.length) out.labels = labels;
  const collocations = addUnique([...(a.collocations || []), ...(b.collocations || [])]);
  if (collocations.length) out.collocations = collocations;
  return out;
}

/**
 * Merge near-duplicate definitions across sources into single senses with multi-cites.
 */
export function mergeSimilarDefinitions(defs: MergeableDefinition[]): MergeableDefinition[] {
  if (!defs || defs.length <= 1) return defs || [];

  const clusters: MergeableDefinition[] = [];

  for (const incoming of defs) {
    let mergedInto = -1;
    for (let i = 0; i < clusters.length; i++) {
      if (areSimilar(clusters[i], incoming)) {
        mergedInto = i;
        break;
      }
    }

    if (mergedInto < 0) {
      const sources = citeList(incoming);
      clusters.push({
        ...incoming,
        partOfSpeech: canonicalPos(incoming.partOfSpeech),
        meaning: (incoming.meaning || '').trim(),
        sources,
        source: formatSourceLabel(sources) || incoming.source || 'Unknown',
      });
      continue;
    }

    const base = clusters[mergedInto];
    // Preserve inline grammar/usage tags from plain-text glosses BEFORE preferMeaning chooses
    // the winning wording (e.g. longer Wiktionary HTML must not drop Datamuse/FreeDict tags).
    const baseInline = extractInlineSenseNotes(base.meaning);
    const incInline = extractInlineSenseNotes(incoming.meaning);
    const sources = [...citeList(base), ...citeList(incoming)];
    const posA = canonicalPos(base.partOfSpeech);
    const posB = canonicalPos(incoming.partOfSpeech);
    const mergedPos =
      posA !== 'unknown' && posA !== 'definition' ? posA
      : posB !== 'unknown' && posB !== 'definition' ? posB
      : posA;
    clusters[mergedInto] = {
      partOfSpeech: mergedPos,
      meaning: preferMeaning(base, incoming),
      examples: unionUnique(base.examples, incoming.examples),
      synonyms: unionUnique(base.synonyms, incoming.synonyms),
      antonyms: unionUnique(base.antonyms, incoming.antonyms),
      sources,
      source: formatSourceLabel(sources),
      senseOrder: Math.min(base.senseOrder ?? DEFAULT_SENSE_ORDER, incoming.senseOrder ?? DEFAULT_SENSE_ORDER),
      ...(base.ownSense || incoming.ownSense ? { ownSense: true } : {}),
      // Keep properNoun only when every merged source marks this sense as proper.
      ...(base.properNoun && incoming.properNoun ? { properNoun: true } : {}),
      ...notesUnion(
        base,
        incoming,
        [...baseInline.grammar, ...incInline.grammar],
        [...baseInline.labels, ...incInline.labels],
      ),
    };
  }

  return clusters.map((c) => ({
    ...c,
    examples: unionUnique(c.examples, []) || undefined,
  }));
}

function sourceRank(def: MergeableDefinition): number {
  const blob = `${def.source || ''} ${(def.sources || []).join(' ')}`.toLowerCase();
  if (blob.includes('oxford')) return 0;
  if (blob.includes('collins')) return 1;
  if (blob.includes('wordsapi')) return 2;
  if (blob.includes('wiktionary')) return 3;
  if (blob.includes('free dictionary')) return 4;
  if (blob.includes('wordnet')) return 5;
  if (blob.includes('webster') || blob.includes('gcide')) return 6;
  if (blob.includes('datamuse')) return 7;
  return 8;
}

/** Common English base verbs ending in -ing/-ed that are NOT inflected participles. */
const BASE_ING_VERBS = new Set([
  'bring', 'cling', 'ding', 'fling', 'hamstring', 'king', 'ping', 'restring', 'ring', 'sing',
  'sling', 'spring', 'sting', 'string', 'swing', 'thing', 'unstring', 'wing', 'wring', 'zing',
]);
const BASE_ED_VERBS = new Set([
  'bed', 'bleed', 'bobsled', 'breastfeed', 'breed', 'creed', 'deed', 'dogsled', 'embed', 'exceed',
  'fed', 'feed', 'greed', 'heed', 'imbed', 'inbreed', 'interbreed', 'led', 'need', 'outbreed',
  'overfeed', 'proceed', 'red', 'reseed', 'seed', 'shed', 'shred', 'sled', 'speed', 'spoonfeed',
  'steed', 'succeed', 'wed', 'weed',
]);
const BASE_ED_SUFFIX_RE = /(?:ceed|breed|feed|seed|sled|shred|embed|imbed|bleed|speed|weed|heed)$/;
const BASE_ING_SUFFIX_RE = /(?:bring|sling|spring|string|swing|wring|fling|cling|sting)$/;

/**
 * Drop lemma senses that leaked onto an inflected query (e.g., verb "run" under "running",
 * or verb/noun "work" under "works"). Works identically on desktop AND mobile (where
 * wink-lemmatizer is absent) by combining wink-lemmatizer, Wiktionary's own form-of glosses
 * already present in `defs`, and safe English -ing/-ed inflection heuristics.
 */
export function stripCrossLemmaSenses<T extends MergeableDefinition>(
  surface: string,
  defs: T[],
  isFormOf: (meaning: string) => boolean = isGrammaticalFormOfGloss,
): T[] {
  const bucketOf = (d: MergeableDefinition): 'noun' | 'verb' | 'adjective' | null => {
    const pos = canonicalPos(d.partOfSpeech);
    const raw = String(d.partOfSpeech || '');
    return pos === 'noun' ? 'noun'
      : pos === 'verb' || /participle|gerund/i.test(raw) ? 'verb'
      : pos === 'adjective' ? 'adjective'
      : null;
  };
  const fromWiktionary = (d: MergeableDefinition) => /wiktionary/i.test(String(d.source || ''));
  const lemmas: { noun?: string; verb?: string; adjective?: string } = { ...latinLemmasByPos(surface) };

  // Ground-truth signal: Wiktionary's own form-of glosses on this page explicitly declare which
  // POS buckets are inflected forms of another lemma (works on Android/iOS without wink-lemmatizer
  // and handles irregulars and words wink-lemmatizer misses).
  for (const d of defs || []) {
    if (!isFormOf(d.meaning) && !isGrammaticalFormOfGloss(d.meaning)) continue;
    const b = bucketOf(d);
    if (b && !lemmas[b]) lemmas[b] = 'form-of';
  }

  // Pure-JS morphological fallback for mobile/offline when Wiktionary has not arrived yet.
  const low = String(surface || '').trim().toLowerCase();
  if (/^[a-z]{4,}$/.test(low)) {
    if (low.endsWith('ing') && !BASE_ING_VERBS.has(low) && !BASE_ING_SUFFIX_RE.test(low) && !lemmas.verb) {
      lemmas.verb = 'inflected';
    }
    if (low.endsWith('ed') && !BASE_ED_VERBS.has(low) && !BASE_ED_SUFFIX_RE.test(low) && !lemmas.verb) {
      lemmas.verb = 'inflected';
    }
  }

  if (!lemmas.noun && !lemmas.verb && !lemmas.adjective) return defs;
  // Parts of speech where Wiktionary's page for the form has a sense of its own.
  const wikiOwn = new Set((defs || []).filter((d) => fromWiktionary(d) && !isFormOf(d.meaning)).map(bucketOf));
  return (defs || []).filter((d) => {
    if (isFormOf(d.meaning) || isGrammaticalFormOfGloss(d.meaning)) return true;
    // Wiktionary's page for the form lists the form's own senses ("glasses": spectacles, "running": noun/adj).
    if (fromWiktionary(d)) return true;
    const bucket = bucketOf(d);
    if (!bucket) return true;
    // Where Wiktionary has only "plural of saving", WordNet's own "savings" sense stays.
    if (d.ownSense && !wikiOwn.has(bucket)) return true;
    return !lemmas[bucket];
  });
}

/**
 * Within each part of speech that has senses of its own, "plural of saving" and other form-of
 * senses come after them, as learner dictionaries give "savings" its money sense first and
 * leave the relation to a note. A part of speech made solely of form-of pointers (such as the
 * "verb: simple past and past participle of paginate" section on "paginated") also moves after
 * parts of speech that carry definitions of their own, while keeping relative order within each tier.
 */
export function formOfSensesLast<T extends MergeableDefinition>(defs: T[], isFormOf: (meaning: string) => boolean): T[] {
  const list = [...(defs || [])];
  const slots = new Map<string, number[]>();
  list.forEach((d, i) => {
    const pos = canonicalPos(d.partOfSpeech);
    if (!slots.has(pos)) slots.set(pos, []);
    slots.get(pos)!.push(i);
  });
  // A Wiktionary sub-heading ("from leave:") is not a sense of its own.
  const heading = (d: T) => /:\s*$/.test(String(d.meaning || '').replace(/<[^>]+>/g, ' ').trim());
  const substantivePos = new Set<string>();
  const out = [...list];
  for (const [pos, at] of slots.entries()) {
    const members = at.map((i) => list[i]);
    const formOf = members.filter((d) => isFormOf(d.meaning));
    const own = members.filter((d) => !isFormOf(d.meaning));
    if (own.some((d) => !heading(d))) substantivePos.add(pos);
    if (!formOf.length || !own.some((d) => !heading(d))) continue;
    const ordered = [...own, ...formOf];
    at.forEach((i, k) => (out[i] = ordered[k]));
  }
  if (!substantivePos.size || substantivePos.size === slots.size) return out;
  return [
    ...out.filter((d) => substantivePos.has(canonicalPos(d.partOfSpeech))),
    ...out.filter((d) => !substantivePos.has(canonicalPos(d.partOfSpeech))),
  ];
}

/** Free Dictionary / Wiktionary native order first (common-reading), then other packs. */
export function sortDefinitionsByReadingOrder(defs: MergeableDefinition[]): MergeableDefinition[] {
  return [...(defs || [])].sort((a, b) => {
    const oa = a.senseOrder ?? DEFAULT_SENSE_ORDER;
    const ob = b.senseOrder ?? DEFAULT_SENSE_ORDER;
    if (oa !== ob) return oa - ob;
    return sourceRank(a) - sourceRank(b);
  });
}
