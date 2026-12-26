import type { DictionaryResult, Definition } from './dictionary';
import { isGrammaticalFormOfGloss, isStubOrCrossRefGloss, stripGlossText } from './lookup-policy';
import { inferVocabGlossLang } from './vocab-lang';
import { splitByGlossLanguage } from './lexicon-parts';
import { tidySenseText } from './sense-text';
import type { VocabAddInput } from './vocab-store';

/** Obsolete or archaic sense markers from Wiktionary "(obsolete)"/"(archaic)" and GCIDE "[Obs.]"/"Obs.". */
const OBSOLETE_OR_ARCHAIC =
  /(?:^|\s)\([^)]*\b(?:obsolete|archaic)\b[^)]*\)|\[[^\]]*\b(?:obs\.?|obsolete|archaic)\b[^\]]*\]|(?:^|[.;]\s*)obs\.(?:\s|$)/i;
/** GCIDE / Webster 1913 specific obsolete tags never emitted by modern online dictionaries. */
const GCIDE_OBS_MARKER = /\[[^\]]*\bobs\.?\b[^\]]*\]|(?:^|[.;]\s*)obs\.(?:\s|$)/i;
/** Leading "(obsolete)" / "(archaic)" tag at the start of a gloss. */
const LEADING_OBSOLETE = /^\([^)]*\b(?:obsolete|archaic)\b[^)]*\)/i;
/** Non-dictionary auxiliary sources whose failure must never block refreshing saved definitions. */
const AUXILIARY_STATUS_KEYS = /^(?:translation|tatoeba|etymology|ety[-_]|cmu|phraseFrequency)$/i;
/** Sources belonging exclusively to the 1913 Webster / GCIDE offline pack. */
const GCIDE_ONLY_SOURCE = /webster|gcide/i;

function sensePlainText(d: { meaning?: string; definition?: string }): string {
  return stripGlossText(d.meaning || d.definition || '');
}

/**
 * The senses a saved word keeps, in the order its lookup shows them: senses glossed in English
 * first, then the first gloss in another language (Chinese Wiktionary's 老态龙钟的 for "decrepit"),
 * `max` in all. Grammatical stubs and cross-references are dropped unless nothing else remains, and
 * non-obsolete modern senses are preferred over `(obsolete)`/`(archaic)`/`[Obs.]` ones.
 */
export function savedSenses<T extends { source?: string; sources?: string[]; meaning?: string; definition?: string; labels?: string[] }>(defs: T[], max = 4): T[] {
  const nonStub = defs.filter((d) => !isStubOrCrossRefGloss(sensePlainText(d)));
  const usable = nonStub.length ? nonStub : defs;
  const isObsoleteOrArchaic = (d: T): boolean =>
    OBSOLETE_OR_ARCHAIC.test(sensePlainText(d)) ||
    (Array.isArray(d.labels) && d.labels.some((l) => /\b(?:obsolete|archaic|extinct)\b/i.test(String(l || '')) && !/\bexcept\b/i.test(String(l || ''))));
  const pickModern = (list: T[]): T[] => {
    const modern = list.filter((d) => !isObsoleteOrArchaic(d));
    return modern.length ? modern : list;
  };
  const { main, other } = splitByGlossLanguage(usable);
  const mainPicked = pickModern(main);
  const foreignPicked = pickModern(other.flatMap((o) => o.defs));
  if (!foreignPicked.length) return mainPicked.slice(0, max);
  return mainPicked.length >= max ? [...mainPicked.slice(0, max - 1), foreignPicked[0]] : [...mainPicked, ...foreignPicked].slice(0, max);
}

function usableVocabDef(d: Definition): boolean {
  if (!d || d.source === 'Fallback' || d.source === 'Timeout') return false;
  const m = stripGlossText(d.meaning || '');
  if (!m || m === 'No definition available.') return false;
  return !/lookup timed out/i.test(m);
}

/**
 * Whether a stored notebook or book-word definition is empty, contaminated by a stub/cross-ref/
 * form-of/placeholder or GCIDE `[Obs.]` gloss, or backed solely by Webster 1913 (GCIDE) so that
 * online modern dictionaries should upgrade it.
 */
export function isCorruptedVocabDefinition(entry: {
  definition?: string | null;
  sources?: string[] | null;
  partOfSpeech?: string | null;
}): boolean {
  const raw = String(entry?.definition || '').trim();
  if (!raw) return true;
  const lines = raw
    .split('\n')
    .map((l) => stripGlossText(l))
    .filter(Boolean);
  if (!lines.length) return true;
  const first = lines[0];
  if (first === 'No definition available.' || /lookup timed out/i.test(first)) return true;
  if (isStubOrCrossRefGloss(first)) return true;
  if (isGrammaticalFormOfGloss(first) && first.length <= 64 && !/\[[^\]]{16,}\]/.test(first)) return true;
  if (GCIDE_OBS_MARKER.test(first)) return true;
  // Stale rows where a verb sense like "(transitive) To mark ..." was saved under POS "noun".
  if (/^n(?:oun)?\.?$/i.test(String(entry?.partOfSpeech || '').trim()) && /^\((?:in|ambi)?transitive\b/i.test(first)) {
    return true;
  }
  const srcs = (entry?.sources || []).map((s) => String(s || '').trim()).filter(Boolean);
  if (srcs.length > 0 && srcs.every((s) => GCIDE_ONLY_SOURCE.test(s))) return true;
  if (LEADING_OBSOLETE.test(first) && (!srcs.length || lines.slice(1).some((l) => !OBSOLETE_OR_ARCHAIC.test(l)))) {
    return true;
  }
  return false;
}

/**
 * Whether a lookup is finished enough to replace a saved word's definition (`refreshFromLookup`):
 * it has dictionary senses, not only a translation, and every dictionary definition source it
 * waited for (`expectedSources`) answered without failing. Auxiliary non-dictionary sources
 * (`translation`, `tatoeba`, `etymology`, `cmu`) are ignored so a failed Google Translate or
 * Tatoeba request never blocks refreshing saved definitions.
 */
export function lookupSettled(result: DictionaryResult | null | undefined): boolean {
  const usable = (result?.definitions || []).some((d) => d.source !== 'Fallback' && d.source !== 'Timeout' && String(d.meaning || '').trim());
  const meta = (result?.metadata || {}) as {
    sourceStatus?: Record<string, string>;
    expectedSources?: string[];
    pendingSenseNotes?: boolean;
  };
  const status = meta.sourceStatus;
  if (!usable || !status || typeof status !== 'object' || meta.pendingSenseNotes) return false;
  const expected = (meta.expectedSources || []).filter((k) => k && !AUXILIARY_STATUS_KEYS.test(k));
  if (expected.length) {
    return expected.every((k) => !!status[k] && status[k] !== 'fail');
  }
  return !Object.entries(status).some(([k, v]) => !AUXILIARY_STATUS_KEYS.test(k) && v === 'fail');
}

function vocabReading(result: DictionaryResult): string | undefined {
  const list = result.pronunciations || [];
  if (list.length) {
    const parts: string[] = [];
    const used = new Set<string>();
    const push = (label: string, ipa: string | undefined) => {
      const clean = String(ipa || '').replace(/^\/+|\/+$/g, '');
      if (!clean || used.has(clean)) return;
      used.add(clean);
      parts.push(label ? `${label} /${clean}/` : `/${clean}/`);
    };
    const us = list.find((p) => p.accent === 'us');
    const uk = list.find((p) => p.accent === 'uk');
    if (us && uk && us.ipa === uk.ipa) push('', us.ipa);
    else {
      if (uk) push('UK', uk.ipa);
      if (us) push('US', us.ipa);
    }
    for (const p of list) {
      if (p === us || p === uk) continue;
      push(p.accent === 'us' ? 'US' : p.accent === 'uk' ? 'UK' : '', p.ipa);
    }
    if (parts.length) return parts.join('  ·  ');
  }
  return result.pronunciation || undefined;
}

/**
 * A saved word's definition: one line per sense, as plain text. An English word's senses are
 * tidied as the lookup tidies them (tidySenseText), since a sense the lookup leaves as its source
 * wrote it ("Diminutive of bro , a smaller…") must not be saved that way.
 */
export function savedDefinition(defs: Array<{ meaning?: string }>, sourceLang?: string): string {
  const english = !sourceLang || sourceLang === 'auto' || /^en(?:-|$)/i.test(sourceLang);
  return defs
    .map((d) => stripGlossText(d.meaning || ''))
    .map((m) => (english && m ? tidySenseText(m) : m))
    .filter(Boolean)
    .join('\n');
}

/**
 * Notebook card from a lookup, as the desktop pop-up saves it: real senses before
 * "plural of X" forms, up to four joined, the first translation when no sense is usable.
 */
export function vocabPayloadFromResult(result: DictionaryResult | null, lemma: string): VocabAddInput {
  const defs = (result?.definitions || []).filter(usableVocabDef);
  const nonStub = defs.filter((d) => !isStubOrCrossRefGloss(stripGlossText(d.meaning || '')));
  const pool = nonStub.length ? nonStub : defs;
  const substantive = pool.filter((d) => {
    const m = stripGlossText(d.meaning || '');
    return !isGrammaticalFormOfGloss(m) || m.length > 64;
  });
  const useDefs = savedSenses(substantive.length ? substantive : pool);
  const defJoined = savedDefinition(useDefs, result?.detectedLanguage);
  const tx = (result?.translations || [])[0];
  const sourceList: string[] = [];
  for (const d of useDefs.slice(0, 6)) {
    if (Array.isArray(d.sources)) d.sources.forEach((s) => s && sourceList.push(s));
    else if (d.source) String(d.source).split(/\s*·\s*/).forEach((s) => s && sourceList.push(s));
  }
  const sources = Array.from(new Set(sourceList)).slice(0, 6);
  const usedTxFallback = !defJoined && !!tx?.text;
  const sourceLang = result?.detectedLanguage;
  const targetLang = usedTxFallback
    ? tx?.language || result?.language
    : inferVocabGlossLang({
        sourceLang,
        targetLang: result?.language,
        definition: defJoined || (tx?.text ? String(tx.text) : ''),
        sources,
      }) || sourceLang;
  return {
    lemma,
    reading: result ? vocabReading(result) : undefined,
    definition: defJoined || (tx?.text ? String(tx.text) : undefined),
    partOfSpeech: useDefs[0]?.partOfSpeech,
    sources: sources.length ? sources : tx?.source ? [tx.source] : result?.sources || [],
    sourceLang,
    targetLang,
  };
}

/**
 * Whether the word shown can go into a word book. A book holds plain spellings, with no language,
 * and studies each as its plain lookup opens it. So an entry opened in another language through the
 * language switch, when the same spelling has an English entry (Danish "give"), is not offered: its
 * spelling in a book would stand for the English word. Its heart saves it to My words, which keeps
 * the language.
 */
export function canAddToWordBook(result: DictionaryResult | null | undefined): boolean {
  if (!result) return false;
  const langs = Array.isArray(result.languages) ? result.languages : [];
  const shown = langs.find((l) => l.current)?.code || String(result.detectedLanguage || '').toLowerCase().split('-')[0];
  return !(shown && shown !== 'en' && langs.some((l) => l.code === 'en'));
}

/** Example sentences from a lookup, for the quiz's gap-fill questions: plain text, each once, at most eight. */
/**
 * Synonyms for a "closest in meaning" question, senses first: those listed under the entry's first
 * part of speech in dictionary order, then the entry's own list (Datamuse), up to sixteen single words
 * so common words are available alongside rare ones.
 */
export function synonymsFromResult(result: DictionaryResult | null): string[] {
  const defs = result?.definitions || [];
  const pos = defs[0]?.partOfSpeech;
  const out: string[] = [];
  const add = (raw: unknown) => {
    const w = stripGlossText(String(raw || '')).trim();
    if (w && !/\s/.test(w) && !out.some((x) => x.toLowerCase() === w.toLowerCase())) out.push(w);
  };
  for (const d of defs) if (d.partOfSpeech === pos) for (const w of d.synonyms || []) add(w);
  for (const w of result?.synonyms || []) add(w);
  return out.slice(0, 16);
}

/** Antonyms for an "opposite in meaning" question, found the way `synonymsFromResult` finds synonyms. */
export function antonymsFromResult(result: DictionaryResult | null): string[] {
  const defs = result?.definitions || [];
  const pos = defs[0]?.partOfSpeech;
  const out: string[] = [];
  const add = (raw: unknown) => {
    const w = stripGlossText(String(raw || '')).trim();
    if (w && !/\s/.test(w) && !out.some((x) => x.toLowerCase() === w.toLowerCase())) out.push(w);
  };
  for (const d of defs) if (d.partOfSpeech === pos) for (const w of d.antonyms || []) add(w);
  for (const w of result?.antonyms || []) add(w);
  return out.slice(0, 16);
}

/**
 * Single words of the entry's family (derived words, the base, related forms), for word-formation
 * questions: derived and related words only with a recorded use in print, so a quiz never prints
 * a coinage such as "errandy" in capitals. A lookup that has no frequencies yet gives none of them.
 */
export function familyFromResult(result: DictionaryResult | null): string[] {
  const out: string[] = [];
  for (const g of result?.wordFamily || []) {
    if (g.relation !== 'derived' && g.relation !== 'lemma' && g.relation !== 'related') continue;
    for (const item of g.items || []) {
      const w = String(item.word || '').trim();
      // The base of a form is a real word; derived and related words need a recorded use.
      if (w && (g.relation === 'lemma' || item.common) && /^\p{L}+$/u.test(w) && !out.includes(w)) out.push(w);
    }
  }
  return out.slice(0, 20);
}

export function examplesFromResult(result: DictionaryResult | null): string[] {
  const out: string[] = [];
  for (const d of result?.definitions || []) {
    for (const raw of d.examples || []) {
      const t = stripGlossText(String(raw || '')).replace(/^[“"]|[”"]$/g, '').trim();
      if (t.length >= 12 && t.length <= 220 && !out.includes(t)) out.push(t);
      if (out.length >= 8) return out;
    }
  }
  return out;
}
