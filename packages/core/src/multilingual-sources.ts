/**
 * Keyless online dictionaries for non-English headwords, each with English glosses:
 *
 * - Jisho (jisho.org): Japanese, built on JMdict (EDRDG, CC BY-SA 4.0).
 * - OpenRussian (openrussian.org): Russian, CC BY-SA 4.0.
 * - kaikki.org: per-word JSON extracted from English Wiktionary by wiktextract
 *   (CC BY-SA 4.0 / GFDL), one file per word and language.
 *
 * URL builders and parsers are pure so the tests can run them on saved payloads.
 */

import { DictionaryError } from './base';
import type { HttpClient } from './http';
import { commonsFileUrl, normalizePronunciationAudioUrl, type Pronunciation } from './pronunciation';
import { extractKaikkiHeadNotes, extractKaikkiSense, isGrammarLabel, isUmbrellaHeadingGloss } from './sense-notes';
import { LANGUAGE_NAMES } from './source-languages';

export interface SourceSense {
  partOfSpeech: string;
  meaning: string;
  examples?: string[];
  source: string;
  senseOrder?: number;
  grammar?: string[];
  labels?: string[];
  synonyms?: string[];
  antonyms?: string[];
  collocations?: string[];
}

export interface SourceSenses {
  definitions: SourceSense[];
  examples: string[];
  pronunciations?: Pronunciation[];
  headGrammar?: Record<string, string[]>;
  languages?: Array<{ code: string; name: string }>;
}

const EMPTY = (): SourceSenses => ({ definitions: [], examples: [] });
const MAX_SENSES = 24;
/**
 * Non-overlapping reading-order bands aligned with dictionary.ts and definition-merge.ts:
 * dedicated bilingual dicts (1000) < edition Wiktionaries (2000) < Wiktionary (3000+) <
 * Free Dictionary (4000+) < Kaikki (5000) < Datamuse (6000+) < offline packs / default (7000).
 */
const ORDER_DEDICATED = 1000;
const ORDER_EDITION = 2000;
const ORDER_KAIKKI = 5000;

const HIRAGANA_ONLY = /^[぀-ゟー]+$/;
const ENDS_IN_KANA = /[぀-ゟ]$/;

function clean(s: unknown): string {
  return String(s ?? '').replace(/\s+/g, ' ').trim();
}

// ---------------------------------------------------------------- Jisho

export function jishoUrl(word: string): string {
  return `https://jisho.org/api/v1/search/words?keyword=${encodeURIComponent(word.trim())}`;
}

function jishoPos(list: unknown): string | null {
  for (const raw of Array.isArray(list) ? list : []) {
    const p = String(raw || '').toLowerCase();
    if (!p) continue;
    if (p.includes('wikipedia')) return 'skip';
    if (/^(place|full name|surname|given name|female given name|male given name|company|organization|product|work of art)/.test(p)) {
      return 'proper noun';
    }
    if (p.includes('adjective') || p.includes('adjectival')) return 'adjective';
    if (p.includes('adverb')) return 'adverb';
    if (p.includes('pronoun')) return 'pronoun';
    if (p.includes('noun')) return 'noun';
    if (p.includes('verb')) return 'verb';
    if (p.includes('expression')) return 'phrase';
    if (p.includes('particle')) return 'particle';
    if (p.includes('conjunction')) return 'conjunction';
    if (p.includes('interjection')) return 'interjection';
    if (p.includes('counter')) return 'counter';
    if (p.includes('suffix')) return 'suffix';
    if (p.includes('prefix')) return 'prefix';
    if (p.includes('numeric')) return 'numeral';
  }
  return null;
}

/** Exact spelling or reading, or the dictionary form Jisho returned for a conjugated query. */
function jishoMatch(entry: any, q: string): 'exact' | 'lemma' | null {
  const forms: Array<{ word?: string; reading?: string }> = Array.isArray(entry?.japanese) ? entry.japanese : [];
  if (forms.some((f) => f.word === q || f.reading === q)) return 'exact';
  for (const f of forms) {
    for (const form of [f.word, f.reading]) {
      if (!form || !ENDS_IN_KANA.test(form)) continue;
      const stem = form.slice(0, -1);
      if (!stem || !q.startsWith(stem) || q.length <= stem.length) continue;
      if (HIRAGANA_ONLY.test(q.slice(stem.length))) return 'lemma';
    }
  }
  return null;
}

function pushUnique(list: string[], value: string): void {
  const t = clean(value);
  if (t && !list.some((x) => x.toLowerCase() === t.toLowerCase())) list.push(t);
}

const JISHO_TAG_MAP: Array<[RegExp, string]> = [
  [/^colloquial(?:ism)?$/i, 'colloquial'],
  [/^archa(?:ic|ism)$/i, 'archaic'],
  [/^obsolete(?:\s+term)?$/i, 'obsolete'],
  [/^dated(?:\s+term)?$/i, 'dated'],
  [/^rare(?:\s+term)?$/i, 'rare'],
  [/^slang$/i, 'slang'],
  [/^vulgar\b/i, 'vulgar'],
  [/^derogatory$/i, 'derogatory'],
  [/^formal or literary(?:\s+term)?$/i, 'literary'],
  [/^humorous(?:\s+term)?$/i, 'humorous'],
  [/^jocular\b/i, 'humorous'],
  [/^poetic(?:al)?(?:\s+term)?$/i, 'poetic'],
  [/^historical(?:\s+term)?$/i, 'historical'],
  [/^polite\b/i, 'polite'],
  [/^honorific\b/i, 'honorific'],
  [/^humble\b/i, 'humble'],
  [/^sensitive$/i, 'sensitive'],
  [/^children'?s language$/i, 'childish'],
  [/^food,\s*cooking$/i, 'cooking'],
  [/^onomatopoeic\b/i, 'onomatopoeic'],
  [/^historical term$/i, 'historical'],
  [/^([A-Za-z]+)-ben$/i, '$1'],
];

function extractJishoNotes(sense: any): { grammar: string[]; labels: string[]; antonyms: string[] } {
  const grammar: string[] = [];
  const labels: string[] = [];
  const antonyms: string[] = [];

  for (const raw of Array.isArray(sense?.parts_of_speech) ? sense.parts_of_speech : []) {
    const p = clean(raw).toLowerCase();
    if (!p) continue;
    if (p.includes('intransitive')) pushUnique(grammar, 'intransitive');
    else if (p.includes('transitive')) pushUnique(grammar, 'transitive');
    if (p.includes('auxiliary')) pushUnique(grammar, 'auxiliary');
  }

  for (const raw of Array.isArray(sense?.tags) ? sense.tags : []) {
    const s = clean(raw);
    if (!s || /^usually written using kana alone$/i.test(s)) continue;
    let mapped = s;
    for (const [re, rep] of JISHO_TAG_MAP) {
      if (re.test(s)) {
        mapped = s.replace(re, rep);
        break;
      }
    }
    if (!mapped) continue;
    if (isGrammarLabel(mapped)) pushUnique(grammar, mapped);
    else pushUnique(labels, mapped.length <= 40 ? mapped.toLowerCase() === mapped ? mapped : /^[A-Z][a-z]+$/.test(mapped) ? mapped.toLowerCase() : mapped : mapped);
  }

  for (const ant of Array.isArray(sense?.antonyms) ? sense.antonyms : []) {
    pushUnique(antonyms, String(ant || ''));
  }

  return { grammar, labels, antonyms };
}

/**
 * Jisho also returns words that merely contain the query. Keep exact matches; when
 * there are none, keep the first result only if it is the query's dictionary form
 * (たべました → 食べる).
 */
export function parseJisho(payload: any, query: string): SourceSenses {
  const q = clean(query);
  const data: any[] = Array.isArray(payload?.data) ? payload.data : [];
  let picked = data.filter((e) => jishoMatch(e, q) === 'exact');
  if (!picked.length) {
    const lemma = data.slice(0, 3).find((e) => jishoMatch(e, q) === 'lemma');
    if (lemma) picked = [lemma];
  }
  const out = EMPTY();
  for (const entry of picked) {
    let pos = 'unknown';
    for (const sense of Array.isArray(entry?.senses) ? entry.senses : []) {
      const p = jishoPos(sense?.parts_of_speech);
      if (p === 'skip') continue;
      if (p) pos = p;
      const glosses = (Array.isArray(sense?.english_definitions) ? sense.english_definitions : [])
        .map(clean)
        .filter(Boolean);
      if (!glosses.length) continue;
      const notes = extractJishoNotes(sense);
      out.definitions.push({
        partOfSpeech: pos,
        meaning: glosses.join('; '),
        source: 'Jisho',
        senseOrder: ORDER_DEDICATED + out.definitions.length,
        ...(notes.grammar.length ? { grammar: notes.grammar } : {}),
        ...(notes.labels.length ? { labels: notes.labels } : {}),
        ...(notes.antonyms.length ? { antonyms: notes.antonyms } : {}),
      });
      if (out.definitions.length >= MAX_SENSES) return out;
    }
  }
  return out;
}

// ---------------------------------------------------------- OpenRussian

export function openRussianUrl(word: string): string {
  return `https://api.openrussian.org/suggestions?q=${encodeURIComponent(word.trim())}&lang=en`;
}

/** OpenRussian marks stress with an apostrophe or U+0301; ё and е are interchangeable in print. */
function foldRussian(s: string): string {
  return clean(s).replace(/['́]/g, '').toLowerCase().replace(/ё/g, 'е');
}

const RU_POS: Record<string, string> = {
  noun: 'noun',
  verb: 'verb',
  adjective: 'adjective',
  adverb: 'adverb',
  pronoun: 'pronoun',
  preposition: 'preposition',
  conjunction: 'conjunction',
  particle: 'particle',
  interjection: 'interjection',
  numeral: 'numeral',
  expression: 'phrase',
};

const RU_GENDER: Record<string, string[]> = {
  m: ['masculine'],
  f: ['feminine'],
  n: ['neuter'],
  pl: ['plural only'],
  both: ['masculine', 'feminine'],
};

const RU_ASPECT: Record<string, string[]> = {
  impf: ['imperfective'],
  imperfective: ['imperfective'],
  pf: ['perfective'],
  perfective: ['perfective'],
  both: ['imperfective', 'perfective'],
};

/** Suggestions match prefixes too; keep the words whose lemma or an inflected form is the query. */
export function parseOpenRussian(payload: any, query: string): SourceSenses {
  const q = foldRussian(query);
  const words: any[] = Array.isArray(payload?.result?.words) ? payload.result.words : [];
  const out = EMPTY();
  const headGrammar: Record<string, string[]> = {};
  for (const item of words) {
    const w = item?.word;
    if (!w) continue;
    const forms: any[] = Array.isArray(item?.forms) ? item.forms : [];
    const hit = foldRussian(w.ru) === q || forms.some((f) => foldRussian(f?.ru) === q);
    if (!hit) continue;
    const pos = RU_POS[String(w.type || '').toLowerCase()] || clean(w.type) || 'unknown';
    const wordGrammar: string[] = [];
    const genderKey = clean(w?.noun?.gender).toLowerCase();
    if (RU_GENDER[genderKey]) for (const g of RU_GENDER[genderKey]) pushUnique(wordGrammar, g);
    const aspectKey = clean(w?.verb?.aspect).toLowerCase();
    if (RU_ASPECT[aspectKey]) for (const g of RU_ASPECT[aspectKey]) pushUnique(wordGrammar, g);
    if (wordGrammar.length) {
      const hg = (headGrammar[pos] ||= []);
      for (const g of wordGrammar) pushUnique(hg, g);
    }
    const wordTags = (Array.isArray(w.tags) ? w.tags : []).map(clean).filter(Boolean);
    const senses: any[] = Array.isArray(w.tls2) && w.tls2.length
      ? w.tls2
      : (Array.isArray(w.tls) ? w.tls : []).map((t: unknown) => ({ translation: t }));
    for (const s of senses) {
      const glosses = (Array.isArray(s?.translation) ? s.translation : []).map(clean).filter(Boolean);
      if (!glosses.length) continue;
      const domain = clean(s?.domain);
      const senseGrammar = [...wordGrammar];
      const senseLabels: string[] = [];
      if (domain) pushUnique(senseLabels, domain);
      for (const tag of [...wordTags, ...(Array.isArray(s?.tags) ? s.tags : []).map(clean)]) {
        if (!tag) continue;
        if (isGrammarLabel(tag)) pushUnique(senseGrammar, tag);
        else pushUnique(senseLabels, tag);
      }
      const examples = (Array.isArray(s?.examples) ? s.examples : [])
        .map((e: any) => {
          const ru = clean(e?.native).replace(/['́]/g, '');
          const en = clean(e?.translated);
          return ru && en ? `${ru} — ${en}` : '';
        })
        .filter(Boolean)
        .slice(0, 2);
      out.definitions.push({
        partOfSpeech: pos,
        meaning: domain ? `(${domain}) ${glosses.join('; ')}` : glosses.join('; '),
        examples: examples.length ? examples : undefined,
        source: 'OpenRussian',
        senseOrder: ORDER_DEDICATED + out.definitions.length,
        ...(senseGrammar.length ? { grammar: senseGrammar } : {}),
        ...(senseLabels.length ? { labels: senseLabels } : {}),
      });
      out.examples.push(...examples);
      if (out.definitions.length >= MAX_SENSES) {
        if (Object.keys(headGrammar).length) out.headGrammar = headGrammar;
        return out;
      }
    }
  }
  if (Object.keys(headGrammar).length) out.headGrammar = headGrammar;
  return out;
}

// --------------------------------------------------------------- kaikki

export const KAIKKI_ALL_LANGUAGES = 'All languages combined';

/** kaikki.org directory for a language code, or null when it has none we use. */
export function kaikkiLanguage(code: string): string | null {
  const c = (code || '').toLowerCase().split('-')[0];
  if (!c || c === 'en' || c === 'auto') return null;
  return LANGUAGE_NAMES[c] || null;
}

/** kaikki.org/<edition>/<Language>/meaning/<1st char>/<first two chars>/<word>.jsonl */
export function kaikkiUrl(word: string, language: string, edition = 'dictionary'): string {
  const w = word.trim();
  const chars = Array.from(w);
  const seg = (s: string) => encodeURIComponent(s);
  return (
    `https://kaikki.org/${edition}/${seg(language)}/meaning/` +
    `${seg(chars[0] || '')}/${seg(chars.slice(0, 2).join(''))}/${seg(w)}.jsonl`
  );
}

const KAIKKI_POS: Record<string, string> = {
  noun: 'noun',
  verb: 'verb',
  adj: 'adjective',
  adv: 'adverb',
  name: 'proper noun',
  pron: 'pronoun',
  prep: 'preposition',
  postp: 'postposition',
  conj: 'conjunction',
  intj: 'interjection',
  num: 'numeral',
  det: 'determiner',
  article: 'article',
  particle: 'particle',
  phrase: 'phrase',
  prep_phrase: 'phrase',
  proverb: 'phrase',
  suffix: 'suffix',
  prefix: 'prefix',
  counter: 'counter',
  classifier: 'counter',
};

export interface KaikkiOptions {
  /** Keep only these language codes. */
  languages?: Set<string>;
  /** Drop these language codes (English, when filling in for an English lookup). */
  exclude?: Set<string>;
  /** The name on each sense; 'Kaikki' by default. */
  source?: string;
  /** Where the senses sort among other sources' senses. */
  order?: number;
  /** A label put in front of a sense that carries this tag ('literary' → '〈书〉'). */
  tagLabels?: Record<string, string>;
}

/** One JSON object per line; a 404 page or blank body yields nothing. */
export function parseKaikki(jsonl: string, opts: KaikkiOptions = {}): SourceSenses {
  const out = EMPTY();
  const ipas = new Set<string>();
  const audioUrls = new Set<string>();
  const headGrammar: Record<string, string[]> = {};
  const langSeen = new Map<string, string>();
  for (const line of (jsonl || '').split(/\r?\n/)) {
    const t = line.trim();
    if (!t.startsWith('{')) continue;
    let entry: any;
    try {
      entry = JSON.parse(t);
    } catch {
      continue;
    }
    const lang = String(entry?.lang_code || '');
    if (opts.languages && !opts.languages.has(lang)) continue;
    if (opts.exclude && opts.exclude.has(lang)) continue;
    const pos = KAIKKI_POS[String(entry?.pos || '')] || clean(entry?.pos) || 'unknown';
    const hn = extractKaikkiHeadNotes(entry);
    if (hn.grammar.length) {
      const hg = (headGrammar[pos] ||= []);
      for (const g of hn.grammar) pushUnique(hg, g);
    }
    const defsBefore = out.definitions.length;
    for (const sense of Array.isArray(entry?.senses) ? entry.senses : []) {
      const tags: string[] = Array.isArray(sense?.tags) ? sense.tags : [];
      if (tags.includes('no-gloss') || tags.includes('heading')) continue;
      const glosses: string[] = Array.isArray(sense?.glosses) ? sense.glosses : [];
      const gloss = clean(glosses[glosses.length - 1]);
      if (!gloss || isUmbrellaHeadingGloss(gloss)) continue;
      const label = opts.tagLabels ? tags.map((tg) => opts.tagLabels![tg]).find(Boolean) : '';
      const meaning = label ? `${label}${gloss}` : gloss;
      const notes = extractKaikkiSense(sense);
      const senseLabels = [...(notes.labels || [])];
      for (const hl of hn.labels) pushUnique(senseLabels, hl);
      // The Chinese edition gives each Chinese example twice, in traditional and in simplified
      // characters, with the same translation and source; keep the simplified one.
      // Collocation-tagged examples live in `notes.collocations` rather than `examples`.
      const tagsOf = (e: any): string[] => (Array.isArray(e?.tags) ? e.tags : []);
      const isCollocationExample = (e: any): boolean =>
        tagsOf(e).some((tg) => String(tg || '').toLowerCase() === 'collocation') ||
        String(e?.type || '').toLowerCase() === 'collocation';
      const rawExamples: any[] = (Array.isArray(sense?.examples) ? sense.examples : []).filter((e: any) => !isCollocationExample(e));
      const pairKey = (e: any) => `${clean(e?.translation || e?.english)}|${clean(e?.roman)}|${clean(e?.ref)}`;
      const simplified = new Set(rawExamples.filter((e) => tagsOf(e).includes('Simplified-Chinese')).map(pairKey));
      const examples = rawExamples
        .filter((e) => !(tagsOf(e).includes('Traditional-Chinese') && simplified.has(pairKey(e))))
        .map((e: any) => {
          const text = clean(e?.text);
          const en = clean(e?.english || e?.translation);
          if (!text) return '';
          return en && en !== text ? `${text} — ${en}` : text;
        })
        .filter(Boolean)
        .slice(0, 2);
      out.definitions.push({
        partOfSpeech: pos,
        meaning,
        examples: examples.length ? examples : undefined,
        source: opts.source || 'Kaikki',
        senseOrder: (opts.order ?? ORDER_KAIKKI) + out.definitions.length,
        ...(notes.grammar?.length ? { grammar: notes.grammar } : {}),
        ...(senseLabels.length ? { labels: senseLabels } : {}),
        ...(notes.synonyms?.length ? { synonyms: notes.synonyms } : {}),
        ...(notes.antonyms?.length ? { antonyms: notes.antonyms } : {}),
        ...(notes.collocations?.length ? { collocations: notes.collocations } : {}),
      });
      out.examples.push(...examples);
      if (out.definitions.length >= MAX_SENSES) break;
    }
    if (out.definitions.length > defsBefore && lang && /^[a-z]{2,3}(?:-[a-z]{2,3})?$/i.test(lang) && !langSeen.has(lang)) {
      langSeen.set(lang, clean(entry?.lang) || LANGUAGE_NAMES[lang] || lang);
    }
    for (const s of Array.isArray(entry?.sounds) ? entry.sounds : []) {
      const ipa = clean(s?.ipa);
      if (ipa && ipas.size < 3) ipas.add(ipa);
      const url =
        normalizePronunciationAudioUrl(s?.mp3_url) ||
        normalizePronunciationAudioUrl(s?.ogg_url) ||
        (typeof s?.audio === 'string' && s.audio.trim() ? commonsFileUrl(s.audio) : '');
      if (url && audioUrls.size < 3) audioUrls.add(url);
    }
    if (out.definitions.length >= MAX_SENSES) break;
  }
  if (ipas.size || audioUrls.size) {
    const audioList = Array.from(audioUrls);
    const prons: Pronunciation[] = Array.from(ipas).map((ipa, idx) => ({
      ipa,
      accent: 'other',
      source: opts.source || 'Kaikki',
      ...(idx === 0 && audioList[0] ? { audioUrl: audioList[0] } : {}),
    }));
    for (const url of audioList.slice(prons.length ? 1 : 0)) {
      prons.push({ ipa: '', accent: 'other', source: opts.source || 'Kaikki', audioUrl: url });
    }
    out.pronunciations = prons;
  }
  if (Object.keys(headGrammar).length) out.headGrammar = headGrammar;
  if (langSeen.size) {
    out.languages = Array.from(langSeen.entries()).map(([code, name]) => ({ code, name }));
  }
  return out;
}

/** Languages worth showing when kaikki fills in for an English lookup that found nothing. */
export const KAIKKI_FALLBACK_LANGUAGES = new Set(Object.keys(LANGUAGE_NAMES).filter((c) => c !== 'en'));

/** Wiktionary glosses that only say the word is a name (Haus: "A surname", bonjour: "A surname from French."). The REST API sends HTML. */
export function isNameOnlyGloss(meaning: string): boolean {
  const text = clean(String(meaning || '').replace(/<[^>]+>/g, ' ')).replace(/^(?:\([^)]*\)\s*)+/, '');
  return /^(an? )?((male|female|unisex) )?(surname|given name|placename|place name|toponym|municipality|(small )?(town|city|village|river|commune) in\b)/i.test(
    text,
  );
}

// ---------------------------------------------------------------- fetch

async function getJson(http: HttpClient, url: string, timeoutMs: number, headers?: Record<string, string>): Promise<any | null> {
  const res = await http.requestText(url, { timeoutMs, headers });
  if (res.status === 404) return null;
  if (!res.ok) {
    throw new DictionaryError(`HTTP ${res.status}`, `HTTP_${res.status}`, res.status === 429 || res.status >= 500);
  }
  try {
    return JSON.parse(res.text);
  } catch {
    return null;
  }
}

export async function fetchJisho(http: HttpClient, word: string, timeoutMs = 4500): Promise<SourceSenses> {
  const json = await getJson(http, jishoUrl(word), timeoutMs);
  return json ? parseJisho(json, word) : EMPTY();
}

export async function fetchOpenRussian(http: HttpClient, word: string, timeoutMs = 4500): Promise<SourceSenses> {
  const json = await getJson(http, openRussianUrl(word), timeoutMs);
  return json ? parseOpenRussian(json, word) : EMPTY();
}

const kaikkiPages = new Map<string, Promise<string>>();

/**
 * One kaikki.org page, shared for a minute by everything that reads it (senses and forms
 * both parse the same page). A missing page is an empty string.
 */
export function fetchKaikkiPage(http: HttpClient, word: string, language: string, timeoutMs = 5000, edition = 'dictionary'): Promise<string> {
  const url = kaikkiUrl(word, language, edition);
  const hit = kaikkiPages.get(url);
  if (hit) return hit;
  const p = http.requestText(url, { timeoutMs }).then((res) => {
    if (res.status === 404) return '';
    if (!res.ok) {
      throw new DictionaryError(`HTTP ${res.status}`, `HTTP_${res.status}`, res.status === 429 || res.status >= 500);
    }
    return res.text;
  });
  kaikkiPages.set(url, p);
  if (kaikkiPages.size > 40) kaikkiPages.delete(kaikkiPages.keys().next().value as string);
  p.catch(() => kaikkiPages.delete(url));
  setTimeout(() => kaikkiPages.delete(url), 60_000);
  return p;
}

export async function fetchKaikki(
  http: HttpClient,
  word: string,
  language: string,
  opts: KaikkiOptions = {},
  timeoutMs = 5000,
): Promise<SourceSenses> {
  const page = await fetchKaikkiPage(http, word, language, timeoutMs);
  const senses = parseKaikki(page, opts);
  if (senses.definitions.length) return senses;
  // Follow one soft redirect (e.g. Simplified Chinese "猫" -> Traditional "貓").
  const to = kaikkiRedirect(page, opts.languages);
  if (!to || to === word) return senses;
  return parseKaikki(await fetchKaikkiPage(http, to, language, timeoutMs), opts);
}

/** kaikki.org directory for any language code, English included. */
export function kaikkiDirectory(code: string): string | null {
  const c = (code || '').toLowerCase().split('-')[0];
  return c === 'en' ? 'English' : kaikkiLanguage(c);
}

/* ---------------------------------------- Wiktionary editions in other languages */

/**
 * Wiktionary editions written in a language other than English, as kaikki.org extracts them.
 * The Chinese edition defines words of every language in Chinese, so it covers Chinese to
 * Chinese and other languages to Chinese; the Russian and Japanese editions are used for their
 * own language only (Russian to Russian, Japanese to Japanese). Each is off until switched on.
 */
export type WiktionaryEdition = 'zh' | 'ru' | 'ja';

export interface WiktionaryEditionInfo {
  /** kaikki.org directory of the edition. */
  dir: string;
  /** Name in Sources and on each sense. */
  source: string;
  /** Headword languages it is used for; null for any. */
  languages: string[] | null;
  /** The language its definitions are written in. */
  definitionLanguage: string;
  tagLabels?: Record<string, string>;
}

export const WIKTIONARY_EDITIONS: Record<WiktionaryEdition, WiktionaryEditionInfo> = {
  // 书面语 and Classical senses carry 'literary'; 〈书〉 is the label 现代汉语词典 uses for them.
  zh: { dir: 'zhwiktionary', source: 'Chinese Wiktionary', languages: null, definitionLanguage: 'zh', tagLabels: { literary: '〈书〉' } },
  ru: { dir: 'ruwiktionary', source: 'Russian Wiktionary', languages: ['ru'], definitionLanguage: 'ru' },
  ja: { dir: 'jawiktionary', source: 'Japanese Wiktionary', languages: ['ja'], definitionLanguage: 'ja' },
};

/** Whether an edition is used for a word in `lang`. */
export function editionServes(edition: WiktionaryEdition, lang: string): boolean {
  const langs = WIKTIONARY_EDITIONS[edition].languages;
  return !langs || langs.includes((lang || '').toLowerCase().split('-')[0]);
}

/** The page a simplified form points to ("学生" → "學生", "猫" → "貓"), when the page is only that pointer. */
export function kaikkiRedirect(jsonl: string, languages?: Set<string>): string {
  for (const line of (jsonl || '').split(/\r?\n/)) {
    const t = line.trim();
    if (!t.startsWith('{')) continue;
    try {
      const entry = JSON.parse(t);
      if (languages && !languages.has(String(entry?.lang_code || ''))) continue;
      const to = Array.isArray(entry?.redirects) ? clean(entry.redirects[0]) : '';
      if (to) return to;
    } catch {
      /* skip the line */
    }
  }
  return '';
}

/** Senses for `word` (a word in `lang`) from one edition, following one soft redirect. */
export async function fetchWiktionaryEdition(
  http: HttpClient,
  word: string,
  edition: WiktionaryEdition,
  lang: string,
  timeoutMs = 5000,
): Promise<SourceSenses> {
  const info = WIKTIONARY_EDITIONS[edition];
  const code = (lang || '').toLowerCase().split('-')[0];
  // Chinese entries may sit under Classical Chinese as well as Chinese.
  const languages = new Set(code === 'zh' ? ['zh', 'lzh'] : [code]);
  const opts: KaikkiOptions = { languages, source: info.source, order: ORDER_EDITION, tagLabels: info.tagLabels };
  const page = await fetchKaikkiPage(http, word, KAIKKI_ALL_LANGUAGES, timeoutMs, info.dir);
  const senses = parseKaikki(page, opts);
  if (senses.definitions.length) return senses;
  const to = kaikkiRedirect(page, languages);
  if (!to || to === word) return senses;
  return parseKaikki(await fetchKaikkiPage(http, to, KAIKKI_ALL_LANGUAGES, timeoutMs, info.dir), opts);
}
