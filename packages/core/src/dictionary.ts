export interface DictionaryResult {
  word: string;
  pronunciation?: string;
  pronunciations?: Pronunciation[];
  definitions: Definition[];
  translations: Translation[];
  examples: string[];
  synonyms?: string[];
  antonyms?: string[];
  etymology?: string;
  /** Structured ancestry parsed from Wiktionary etymology templates. */
  etymologyChain?: EtymologyLink[];
  /** Derivatives, related words, phrases and affixes: links, not extra senses. */
  wordFamily?: WordFamilyGroup[];
  /** Tenses, participles, plural, possessive, cases and degrees; "plural of mouse" for a form. */
  inflections?: WordInflections;
  language?: string;
  detectedLanguage?: string;
  /** Countability a part of speech has as a whole ("noun": ["uncountable"]), from Wiktionary's headword line. */
  headGrammar?: Record<string, string[]>;
  /** The languages Wiktionary has an entry for this word in, English first; `current` is the one shown. */
  languages?: EntryLanguage[];
  sources: string[]; // Track which APIs were used
  metadata?: {
    isSentence?: boolean;
    sourceLanguage?: string;
    targetLanguage?: string;
    originalTargetLanguage?: string;
    etymologyUnavailable?: EtymologyUnavailable[];
    [key: string]: any;
  };
}

export interface EntryLanguage {
  code: string;
  name: string;
  current?: boolean;
}

export interface EtymologyUnavailable {
  source: 'Etymonline';
  status: 'blocked' | 'unavailable';
  url: string;
  code: string;
}

type EtymonlineResult = { text?: string; unavailable?: EtymologyUnavailable };
type EtymologyResult = { text?: string; chain?: EtymologyLink[]; unavailable?: EtymologyUnavailable[] };

function etymonlineUnavailable(word: string, code: string): EtymonlineResult {
  return { unavailable: {
    source: 'Etymonline',
    status: code === 'HTTP_403' || code === 'HTTP_429' ? 'blocked' : 'unavailable',
    url: `https://www.etymonline.com/word/${encodeURIComponent(word)}`,
    code,
  } };
}

function etymologyErrorCode(error: unknown): string {
  if (error instanceof DictionaryError) return error.code;
  return /timeout|timed out|abort/i.test(error instanceof Error ? error.message : String(error)) ? 'TIMEOUT' : 'NETWORK_ERROR';
}

export interface Definition {
  partOfSpeech: string;
  meaning: string;
  synonyms?: string[];
  antonyms?: string[];
  examples?: string[];
  /** Primary display label; may list multiple cites joined with " · ". */
  source: string;
  /** All citing sources after intelligent merge. */
  sources?: string[];
  /** Lower = earlier in Free Dictionary / Wiktionary (common-reading order). */
  senseOrder?: number;
  /** SemCor tag count of the WordNet sense this sense aligns to (English only; see sense-frequency.ts). */
  frequency?: number;
  /** The looked-up form's own sense from a source that usually gives its lemma's (definition-merge.ts). */
  ownSense?: boolean;
  /** Grammar codes printed in square brackets: "countable", "transitive", "with on or upon" (sense-notes.ts). */
  grammar?: string[];
  /** Usage labels printed in round brackets: "informal", "chiefly UK", "law". */
  labels?: string[];
  /** Phrases the word is usually found in under this sense: "make a proposition". */
  collocations?: string[];
  /** True when the source explicitly tagged this sense as a Proper noun (Wiktionary Proper noun, Datamuse N). */
  properNoun?: boolean;
}

import { BaseService, DictionaryError, withBudget, withTimeout } from './base';
import { budgetMs, cancelledError, connectionSilent, hostSilent, isCancelled, networkEpoch, onNetChange, WIKIMEDIA_USER_AGENT } from './net';
import { registerWiktionaryWikitextSource } from './sense-images';
import { checkApiKey, type ApiKeyCheck, type ApiProviderId } from './api-key-check';
import { detectLanguageLocal, englishCandidateWords, isAmbiguousHan, remoteFitsScript } from './lang-detect';
import { isCmuWord } from './cmu-ipa';
import { fetchInflections, hasInflections, selectInflections, type WordInflections } from './inflections';
import { closestSpelling } from './vocab-lemma';
import { capitalBelongsByWiktionary, caseVerdict, hasProperNoun } from './translation-case';
import { wrapConsole } from './log';
import { getHttp, getLookupCache, getLookupOffline, getSha256Hex, isCoreConfigured, type OfflineHit } from './runtime';
import { registerHeadwordResolver } from './vocab-store';
import { normalizeQuery, cacheKeyFor, trimEdges, sanitize, NormalizedQuery, foldLatinHeadword, foldLookupKey, exactQuery, exactLookupKey, hasEdgePunctuation } from './text-normalize';
import { isGrammaticalFormOfGloss, splitSurfaceAndLemma, sameLookupFold, stripGlossText, stripSisterProjects } from './lookup-policy';
import { alignSenseNotes, alignWikiSenses, extractInlineSenseNotes, glossLabelMark, glossOwnHtml, isExampleCoveredByCollocations, isUmbrellaHeadingGloss, kaikkiSenseNotes, notesFields, stripCollocationExamples, wikiSenseSections, type WikiPosSection } from './sense-notes';
import { datamuseEntry, datamusePosOrder, formLine, formOfGlossLemma, formOfLemmaFromGlosses, hasOwnFormEntry, isCitationGloss, isOwnNounGloss, isRegularInflection, resolveFormOf } from './form-of';
import { buildEtymology, extractLanguageSection, EtymologyLink } from './etymology';
import { lookupMorpheme, morphemeOffers, parseMorphemeQuery } from './morpheme';
import { groupYoudaoEtymologies, sameHeadword, serializeEtymologySources, filterSerializedYoudaoEtymologies } from './etymology-sources';
import { languageDisplayName, t } from './i18n/runtime';
import { mergeSimilarDefinitions, dedupeExamples, exampleKey, tidyExample, canonicalPos, sortDefinitionsByReadingOrder, stripCrossLemmaSenses, formOfSensesLast } from './definition-merge';
import { tidySenseHtml } from './sense-text';
import { isWordnetWord, orderSensesByFrequency, warmSenseFrequency, wordnetGrammarFor } from './sense-frequency';
import { decodeGcideEntities } from './offline-pack-parsers';
import { LANGUAGE_NAMES } from './source-languages';
import {
  Pronunciation,
  parseFreeDictionaryPhonetics,
  extractIpaFromWikitext,
  extractPronTemplateFromWikitext,
  extractIpaFromExpandedWikitext,
  extractNativeEditionIpa,
  mergePronunciations,
  tidyPronunciations,
  formatPronunciationLine,
  cleanIpa,
} from './pronunciation';
import { arpabetToIpa, cmuIpaFor } from './cmu-ipa';
import {
  buildWordFamily,
  mergeWordFamilyGroups,
  mergeWordFamilyGroupsFor,
  familyFromEtymologyChain,
  familyFromKaikki,
  fetchFamilyFrequencies,
  fetchPhraseFrequencies,
  familyStem,
  rankFamilyByFrequency,
  type FamilyFrequencies,
  type PhraseFrequencies,
  type WordFamilyGroup,
} from './word-family';
import {
  fetchJisho,
  fetchKaikki,
  fetchKaikkiPage,
  kaikkiDirectory,
  fetchOpenRussian,
  fetchWiktionaryEdition,
  editionServes,
  isNameOnlyGloss,
  kaikkiLanguage,
  KAIKKI_ALL_LANGUAGES,
  KAIKKI_FALLBACK_LANGUAGES,
  WIKTIONARY_EDITIONS,
  type SourceSenses,
  type WiktionaryEdition,
} from './multilingual-sources';

const console = wrapConsole('dictionary');
/**
 * The budgets below are set for a normal network. Each one that waits for a host goes through
 * budgetMs (net.ts), which stretches it to the host's observed round trip when the host is
 * slower, so a slow connection gets the same answers later instead of different answers.
 */
const WIKTIONARY = 'en.wiktionary.org';
const FREE_DICTIONARY = 'api.dictionaryapi.dev';
const KAIKKI = 'kaikki.org';
const DATAMUSE = 'api.datamuse.com';
/** Hard ceiling so renderer IPC never waits forever (etymology / hung hosts). */
const LOOKUP_DEADLINE_MS = 12000;
const IPA_BUDGET_MS = 1500;
const OFFLINE_BUDGET_MS = 2000;
/** Coalesce window so a fast FreeDict hit rides with Webster instead of a second paint. */
const CORE_WAIT_WITH_LOCAL_MS = 450;
/** Longest wait for network defs when local packs missed. Normally the first primary hit ends it. */
const CORE_WAIT_WITHOUT_LOCAL_MS = 2500;
/** After Free Dictionary or Wiktionary returns senses, how long the others get to join the first paint. */
const FIRST_PAINT_GRACE_MS = 200;
/** Late pieces (translation, IPA, etymology) that land together go out as one update. */
const UPDATE_COALESCE_MS = 120;
/** Persistent fetched source entries are kept this long. */
const PERSISTED_CACHE_TTL_MS = 14 * 24 * 60 * 60 * 1000;
/** Longest wait for the tagged page that says whether a word is a form of another. */
const FORM_CHECK_MS = 3500;
/** Longest a result that may be a form is held back while that page is on its way. */
const FORM_HOLD_MS = 1200;
/** Hard ceiling on holding an offline-pack paint or online paint while waiting for a form check. */
const MAX_FORM_HOLD_LOCAL_MS = 1800;
const MAX_FORM_HOLD_MS = 4500;
/**
 * Longest wait on a normal network for whether Wiktionary has a page titled exactly as typed
 * ("etc.", "C++"); withBudget stretches it to two of Wiktionary's round trips when that is longer.
 */
const EXACT_TITLE_MS = 1500;
/**
 * Quick translation starts the next engine when the one before it has not answered in this long,
 * or in its host's round trip when that is longer (getBestTranslation).
 */
const TRANSLATION_STAGGER_MS = 1000;
/** A sentence's translation shows once one engine answers; the others get this long to join it. */
const SENTENCE_GRACE_MS = 300;
/**
 * Longest wait on a normal network for Wiktionary to say whether a short translation's capital
 * belongs to the word ("Beijing") or only starts it ("Apple" for 苹果); withBudget stretches it on
 * a slow connection. Without an answer the translation starts in lower case, as its source does.
 */
const TRANSLATION_CASE_MS = 800;
/**
 * How long the exact-title check runs alone before the bare word's lookup starts beside it, when no
 * round trip to Wiktionary has been measured yet; a measured round trip replaces it.
 */
const EXACT_TITLE_HEAD_START_MS = 500;
/** Whether Wiktionary has a page titled exactly as typed ("etc.") is kept this long. */
const EXACT_TITLE_TTL_MS = 30 * 24 * 60 * 60 * 1000;

interface CachedSourceEntry {
  status: 'ok' | 'empty';
  data?: unknown;
  ts: number;
}

interface WordSourceBucket {
  v: 3;
  sources: Record<string, CachedSourceEntry>;
}

class EtymologyUnavailableError extends Error {
  constructor(public readonly info: EtymologyUnavailable) {
    super(info.code || info.status);
  }
}

type LookupHolder = { current?: DictionaryResult };
export type TranslationProvider = 'auto' | 'youdao' | 'deepl' | 'google' | 'mymemory';

type LookupOpts = {
  skipEtymology?: boolean;
  onUpdate?: (result: DictionaryResult) => void;
  originalSelection?: string;
  /** Translation tab: try this engine first (`auto` = Google then MyMemory, then keyed APIs). */
  translationProvider?: TranslationProvider;
  /** When set (and not `auto`), skip detection and translate from this language. */
  sourceLanguage?: string;
  /** Set on the second lookup after a spelling correction, so it cannot correct again. */
  noCorrection?: boolean;
  /** Set on the lookup of the word a form stands for, so it cannot redirect again. */
  noFormRedirect?: boolean;
  /** Number of form-of redirects taken so far (max 2, so spelling -> lemma chains finish cleanly). */
  formRedirectDepth?: number;
  /** Original surface form that initiated a multi-hop form-of redirect. */
  formFrom?: string;
  /**
   * The source language was detected, not chosen, and may be wrong for a word Wiktionary also
   * has in English ("i.e.", detected as Italian): its Wiktionary step shows the English entry
   * when the page has one (englishFirst).
   */
  preferEnglishEntry?: boolean;
};

/** "plural of saving", "past tense of go": a sense that only points at another word. */
function isFormOfSense(meaning: string): boolean {
  const text = stripGlossText(String(meaning || '').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim());
  // A parent sub-heading ending in ":" ("inflection of assimilare:") introduces the sub-senses below it.
  if (/:\s*$/.test(text)) return false;
  // "Misspelling of accommodate" stays where it is: misspellingTarget reads it from the top.
  if (/^(?:a\s+)?(?:common\s+|rare\s+|nonstandard\s+)?misspelling of\s/i.test(text)) return false;
  return !!formOfGlossLemma(text) || isGrammaticalFormOfGloss(text);
}

/** The characters trimming took off the edges of `sanitized` to leave `trimmed` ("etc." gives "."). */
function edgeMarks(sanitized: string, trimmed: string): string[] {
  const at = trimmed ? sanitized.indexOf(trimmed) : -1;
  if (at < 0) return Array.from(sanitized);
  return Array.from(sanitized.slice(0, at) + sanitized.slice(at + trimmed.length));
}

/** The definitions of one language section of a Wiktionary REST definition page. */
function sectionSenses(page: any, lang: string): Array<{ definition?: string }> {
  const section = page && typeof page === 'object' ? page[lang] : null;
  if (!Array.isArray(section)) return [];
  return section.flatMap((e: any) => (Array.isArray(e?.definitions) ? e.definitions : [])).filter((d: any) => d && d.definition);
}

/** Whether a REST definition links to the page `title` ("Alternative form of etc." links to etc.). */
function linksToTitle(def: { definition?: string }, title: string): boolean {
  for (const m of String(def?.definition || '').matchAll(/href="\/wiki\/([^"#?]+)/g)) {
    let target = m[1];
    try {
      target = decodeURIComponent(target);
    } catch {
      /* keep the raw path */
    }
    if (target.replace(/_/g, ' ') === title) return true;
  }
  return false;
}

/** Wiktionary's senses of the looked-up word with POS; other sources answer a form with the base word's senses. */
function wiktionaryDefSenses(result: DictionaryResult | null | undefined): Array<{ meaning: string; partOfSpeech: string }> {
  return (result?.definitions || []).filter((d) => {
    if (!d || !/wiktionary/i.test(String(d.source || ''))) return false;
    const m = (d.meaning || '').trim();
    return !!m && m !== 'No definition available.' && !isTimeoutMeaning(m) && !isCitationGloss(m);
  });
}

function wiktionarySenses(result: DictionaryResult | null | undefined): string[] {
  return wiktionaryDefSenses(result).map((d) => d.meaning);
}

/**
 * Whether the result may be a form of another word: one of Wiktionary's senses reads "plural of",
 * "simple past of", "alternative spelling of" and so on. Only then is the word's page read.
 */
export function mayBeFormOf(result: DictionaryResult | null | undefined): boolean {
  return wiktionarySenses(result).some((m) => !!formOfGlossLemma(m) || isGrammaticalFormOfGloss(m));
}

/**
 * The word to show and save instead, judged from Wiktionary's senses as text: every sense is a
 * form of one word ("acronyms", "gleaned", "idiosyncracy"). Datamuse and the Free Dictionary do
 * not count. A form with senses of its own ("bacteria" is also a type or strain of bacterium,
 * "glasses" are spectacles, "savings" has a Datamuse noun sense of its own) stays itself.
 */
export function formOfTextTarget(result: DictionaryResult | null | undefined): string | null {
  const word = String(result?.word || '');
  const target = formOfLemmaFromGlosses(wiktionaryDefSenses(result), word);
  if (!target) return null;
  if (isRegularInflection(word, target) && (result?.definitions || []).some((d) => d?.ownSense)) {
    return null;
  }
  return target;
}

/**
 * "Misspelling of receive." as the first sense and at least half of all senses → "receive".
 * ("accomodate" also has a Scots sense, so "every sense" would miss it.)
 */
function misspellingTarget(result: DictionaryResult | null | undefined): string | null {
  const defs = (result?.definitions || []).filter((d) => d && d.source !== 'Fallback' && d.source !== 'Timeout');
  if (!defs.length) return null;
  const targets = defs.map((d) => {
    const text = String(d.meaning || '').replace(/<[^>]+>/g, '').trim();
    // Datamuse adds the target's own sense after it: "Misspelling of receive. [To be given…]".
    const m = /^(?:a\s+)?(?:common\s+|rare\s+|nonstandard\s+)?misspelling of\s+["“]?([\p{L}'’-]+(?: [\p{L}'’-]+){0,2})/iu.exec(text);
    return m ? m[1].trim() : null;
  });
  const hits = targets.filter(Boolean).length;
  return targets[0] && hits * 2 >= defs.length ? targets[0] : null;
}

function isTimeoutMeaning(meaning?: string): boolean {
  return /lookup timed out/i.test(meaning || '');
}

/** Result `type` of a language-specific source → its name in Sources and on senses. */
const LANGUAGE_SOURCE_LABELS: Record<string, string> = {
  jisho: 'Jisho',
  openRussian: 'OpenRussian',
  kaikki: 'Kaikki',
  'wikt-zh': WIKTIONARY_EDITIONS.zh.source,
  'wikt-ru': WIKTIONARY_EDITIONS.ru.source,
  'wikt-ja': WIKTIONARY_EDITIONS.ja.source,
};

const EDITIONS = Object.keys(WIKTIONARY_EDITIONS) as WiktionaryEdition[];

/** The order a lookup folds its sources' answers in, whatever order they arrive in. */
const SOURCE_ORDER = [
  'oxford', 'collins', 'wordsApi', 'youdao', 'freeDictionary', 'wiktionary', 'jisho', 'openRussian',
  'wikt-zh', 'wikt-ru', 'wikt-ja', 'kaikki', 'offlineFallback', 'datamuse', 'cmu', 'tatoeba', 'translation',
];

/**
 * Sources that translate a word of another language rather than define an English one: their
 * glosses ("house, building", "dog") stay lowercase with no stop, as bilingual dictionaries print them.
 */
function isGlossSource(d: Definition): boolean {
  const names = d.sources?.length ? d.sources : [d.source];
  return names.some((n) => Object.values(LANGUAGE_SOURCE_LABELS).includes(String(n)) || /cedict|freedict|jmdict|kengdic/i.test(String(n || '')));
}

function isLocalPackSource(source?: string): boolean {
  const k = (source || '').toLowerCase();
  return /wordnet|webster|gcide|cedict|freedict|jmdict|kengdic|^offline$/.test(k);
}

export interface Translation {
  language: string;
  text: string;
  pronunciation?: string;
  confidence?: number;
  source?: string; // Track which API was used
  detectedSourceLanguage?: string; // Detected source language from translation API
}

export interface DictionarySource {
  name: string;
  priority: number;
  isAvailable: boolean; // Whether the source is technically available (keys, data loaded)
  enabled: boolean;     // User preference toggle
}

export class DictionaryService extends BaseService {
  // Wikimedia throttles unidentified clients to 10 req/min; a descriptive
  // User-Agent with contact info raises that to 200 req/min.
  // https://foundation.wikimedia.org/wiki/Policy:Wikimedia_Foundation_User-Agent_Policy
  private static readonly WIKIMEDIA_USER_AGENT = WIKIMEDIA_USER_AGENT;

  /**
   * Lookups still filling in (translation, etymology, IPA pending). A second request for
   * the same key gets the latest partial result and joins the remaining updates.
   */
  private inflight = new Map<string, { latest?: DictionaryResult; listeners: Set<(r: DictionaryResult) => void> }>();
  private remoteDetectMemo = new Map<string, string>();
  /** Unified per-word cache bucket storing only fetched source results (`ok` or confirmed `empty`). */
  private wordBuckets = new Map<string, WordSourceBucket>();
  private bucketLoads = new Map<string, Promise<WordSourceBucket>>();
  private bucketSaveChains = new Map<string, Promise<void>>();
  private dirtyBuckets = new Set<string>();
  private bucketFlushScheduled = false;
  private sourceEmptyTtlMs = 6 * 60 * 60 * 1000;
  private apiKey: string | null = null;
  private deeplApiKey: string | null = null;
  // Premium/aggregator/specialized credentials
  private oxfordAppId: string | null = null;
  private oxfordAppKey: string | null = null;
  private wordsApiKey: string | null = null;
  private wordsApiHost: string = 'wordsapiv1.p.rapidapi.com';
  private collinsApiKey: string | null = null;
  private collinsApiHost: string | null = null;
  private youdaoAppKey: string | null = null;
  private youdaoAppSecret: string | null = null;

  // CC-CEDICT optional in-memory index
  private ccCedictData = new Map<string, string>();
  private ccCedictLoaded = false;
  /** Installed offline packs, in the cache key: a word looked up before Webster 1913 was installed is looked up again. */
  private offlinePacks = '';
  private sources: DictionarySource[] = [
    { name: 'Free Dictionary API', priority: 1, isAvailable: true,  enabled: true },
    { name: 'DeepL API',           priority: 2, isAvailable: false, enabled: false },
    { name: 'Google Translate API',priority: 3, isAvailable: false, enabled: false },
    { name: 'Wiktionary',          priority: 4, isAvailable: true,  enabled: true },
    { name: 'Oxford Dictionary API', priority: 0, isAvailable: false, enabled: false },
    { name: 'Collins Dictionary API', priority: 1, isAvailable: false, enabled: false },
    { name: 'WordsAPI',            priority: 5, isAvailable: false, enabled: false },
    { name: 'Youdao API',          priority: 0, isAvailable: false, enabled: false },
    { name: 'CC-CEDICT',           priority: 2, isAvailable: false, enabled: false },
    { name: 'Datamuse',            priority: 6, isAvailable: true,  enabled: true },
    { name: 'Tatoeba',             priority: 7, isAvailable: true,  enabled: true },
    // Non-English headwords with English glosses; each runs only for its language.
    { name: 'Jisho',               priority: 3, isAvailable: true,  enabled: true },
    { name: 'OpenRussian',         priority: 3, isAvailable: true,  enabled: true },
    { name: 'Kaikki',              priority: 5, isAvailable: true,  enabled: true },
    // Definitions written in Chinese, Russian or Japanese; off until switched on in Sources.
    { name: 'Chinese Wiktionary',  priority: 5, isAvailable: true,  enabled: false },
    { name: 'Russian Wiktionary',  priority: 5, isAvailable: true,  enabled: false },
    { name: 'Japanese Wiktionary', priority: 5, isAvailable: true,  enabled: false }
  ];

  constructor(apiKey?: string, deeplApiKey?: string) {
    super();
    this.apiKey = apiKey || null;
    this.deeplApiKey = deeplApiKey || null;
    this.updateSourceAvailability();
    // Sense pictures read the same Wiktionary page the lookup already fetched and cached.
    registerWiktionaryWikitextSource((word) => this.getWiktionaryWikitext(word));
  }

  /**
   * Set Google Translate API key
   */
  setApiKey(apiKey: string): void {
    this.apiKey = apiKey;
    this.updateSourceAvailability();
  }

  /**
   * Set DeepL API key
   */
  setDeepLApiKey(deeplApiKey: string): void {
    this.deeplApiKey = deeplApiKey;
    this.updateSourceAvailability();
  }

  /** Set Oxford API credentials */
  setOxfordCredentials(appId: string, appKey: string): void {
    this.oxfordAppId = appId || null;
    this.oxfordAppKey = appKey || null;
    this.updateSourceAvailability();
  }

  /** Set Youdao API credentials */
  setYoudaoCredentials(appKey: string, appSecret: string): void {
    this.youdaoAppKey = appKey || null;
    this.youdaoAppSecret = appSecret || null;
    this.updateSourceAvailability();
  }

  /** Set WordsAPI (RapidAPI) credentials */
  setWordsApiCredentials(rapidApiKey: string, rapidApiHost?: string): void {
    this.wordsApiKey = rapidApiKey || null;
    if (rapidApiHost) this.wordsApiHost = rapidApiHost;
    this.updateSourceAvailability();
  }

  /** Set Collins Dictionary (RapidAPI) credentials */
  setCollinsApiCredentials(rapidApiKey: string, rapidApiHost: string): void {
    this.collinsApiKey = rapidApiKey || null;
    this.collinsApiHost = rapidApiHost || null;
    this.updateSourceAvailability();
  }

  /**
   * Set or clear one credential field by its Settings name (googleKey, youdaoSecret, …),
   * leaving the provider's other fields as they are.
   */
  setApiCredential(field: string, value: string): void {
    const v = String(value ?? '').trim() || null;
    switch (field) {
      case 'googleKey': this.apiKey = v; break;
      case 'deeplKey': this.deeplApiKey = v; break;
      case 'youdaoKey': this.youdaoAppKey = v; break;
      case 'youdaoSecret': this.youdaoAppSecret = v; break;
      case 'oxfordId': this.oxfordAppId = v; break;
      case 'oxfordKey': this.oxfordAppKey = v; break;
      case 'wordsKey': this.wordsApiKey = v; break;
      case 'collinsKey': this.collinsApiKey = v; break;
      case 'collinsHost': this.collinsApiHost = v; break;
      default: return;
    }
    this.updateSourceAvailability();
  }

  /** Which providers have credentials saved, without exposing them (Settings → API keys). */
  getApiKeyPresence(): Record<ApiProviderId, boolean> {
    return {
      google: !!this.apiKey,
      deepl: !!this.deeplApiKey,
      youdao: !!this.youdaoAppKey && !!this.youdaoAppSecret,
      oxford: !!this.oxfordAppId && !!this.oxfordAppKey,
      wordsapi: !!this.wordsApiKey,
      collins: !!this.collinsApiKey && !!this.collinsApiHost,
    };
  }

  /** Test the saved credentials for one provider with a minimal real request. */
  async verifyApiKey(provider: ApiProviderId): Promise<ApiKeyCheck> {
    let sha: ((s: string) => string | Promise<string>) | undefined;
    try {
      sha = getSha256Hex();
    } catch {
      sha = undefined;
    }
    return checkApiKey(
      getHttp(),
      provider,
      {
        googleKey: this.apiKey,
        deeplKey: this.deeplApiKey,
        youdaoKey: this.youdaoAppKey,
        youdaoSecret: this.youdaoAppSecret,
        oxfordId: this.oxfordAppId,
        oxfordKey: this.oxfordAppKey,
        wordsKey: this.wordsApiKey,
        wordsHost: this.wordsApiHost,
        collinsKey: this.collinsApiKey,
        collinsHost: this.collinsApiHost,
      },
      sha,
    );
  }

  /** Load CC-CEDICT data from URL (optional) */
  async loadCcCedictFromUrl(url: string): Promise<boolean> {
    try {
      return await this.loadCcCedictViaNodeFetch(url);
    } catch (_err) {
      return false;
    }
  }

  private async loadCcCedictViaNodeFetch(url: string): Promise<boolean> {
    try {
      const res = await getHttp().requestText(url);
      if (!res.ok) return false;
      const text = res.text;
      let count = 0;
      text.split('\n').forEach((line: string) => {
        if (line.startsWith('#')) return;
        const match = line.match(/^(\S+)\s(\S+)\s\[(.*?)\]\s\/(.*)\//);
        if (match) {
          const [, traditional, simplified, pinyin, definition] = match;
          const entry = `${pinyin} / ${definition}`;
          this.ccCedictData.set(simplified, entry);
          this.ccCedictData.set(traditional, entry);
          count++;
        }
      });
      this.ccCedictLoaded = count > 0;
      this.updateSourceAvailability();
      return this.ccCedictLoaded;
    } catch (e) {
      console.warn('Failed to load CC-CEDICT:', e);
      return false;
    }
  }

  /**
   * Update source availability based on API keys
   */
  private updateSourceAvailability(): void {
    this.sources = this.sources.map(source => {
      if (source.name === 'Google Translate API') {
        return { ...source, isAvailable: !!this.apiKey };
      }
      if (source.name === 'DeepL API') {
        return { ...source, isAvailable: !!this.deeplApiKey };
      }
      if (source.name === 'Oxford Dictionary API') {
        return { ...source, isAvailable: !!this.oxfordAppId && !!this.oxfordAppKey };
      }
      if (source.name === 'WordsAPI') {
        return { ...source, isAvailable: !!this.wordsApiKey };
      }
      if (source.name === 'Collins Dictionary API') {
        return { ...source, isAvailable: !!this.collinsApiKey && !!this.collinsApiHost };
      }
      if (source.name === 'Youdao API') {
        return { ...source, isAvailable: !!this.youdaoAppKey && !!this.youdaoAppSecret };
      }
      if (source.name === 'CC-CEDICT') {
        return { ...source, isAvailable: this.ccCedictLoaded };
      }
      return source;
    });
  }

  /**
   * Get translation from public Google Translate endpoints (no API key).
   * gtx is often 429 after a burst; dict-chrome-ex is a second free path.
   */
  private isoLang(code: string): string {
    const c = (code || 'en').toLowerCase().replace(/_/g, '-');
    if (c === 'zh' || c.startsWith('zh-')) return 'zh-CN';
    return c.split('-')[0] || 'en';
  }

  private parseGoogleTranslatePayload(response: any, targetLanguage: string): Translation | null {
    if (Array.isArray(response) && Array.isArray(response[0]) && Array.isArray(response[0][0])) {
      let translated = '';
      try {
        translated = response[0].map((seg: any) => (Array.isArray(seg) ? seg[0] : '')).join('');
      } catch {
        translated = '';
      }
      const detected =
        typeof response[2] === 'string' ? response[2] : (response[8] && response[8][0] && response[8][0][0]) || undefined;
      if (translated) {
        const cleaned = translated
          .replace(/&quot;/g, '"')
          .replace(/[“”]/g, '"')
          .replace(/[‘’]/g, "'")
          .trim();
        if (cleaned) {
          return {
            language: targetLanguage,
            text: cleaned,
            confidence: 0.85,
            source: 'Google Translate (Unofficial)',
            detectedSourceLanguage: detected,
          };
        }
      }
    }
    if (Array.isArray(response) && typeof response[0] === 'string' && response[0].trim()) {
      return {
        language: targetLanguage,
        text: response[0].trim(),
        confidence: 0.8,
        source: 'Google Translate (Unofficial)',
      };
    }
    if (
      Array.isArray(response) &&
      Array.isArray(response[0]) &&
      typeof response[0][0] === 'string' &&
      response[0][0].trim()
    ) {
      return {
        language: targetLanguage,
        text: response[0][0].trim(),
        confidence: 0.8,
        source: 'Google Translate (Unofficial)',
      };
    }
    return null;
  }

  private async getGoogleTranslateUnofficial(text: string, targetLanguage: string, sourceLanguage: string): Promise<Translation | null> {
    try {
      let normalized = text.replace(/[\u200B-\u200D\uFEFF]/g, '').trim();
      const MAX_TRANSLATE_LENGTH = 4500;
      if (normalized.length > MAX_TRANSLATE_LENGTH) {
        normalized = normalized.substring(0, MAX_TRANSLATE_LENGTH);
      }

      const sl = sourceLanguage && sourceLanguage !== 'auto' ? this.isoLang(sourceLanguage) : 'auto';
      const tl = this.isoLang(targetLanguage);
      const q = encodeURIComponent(normalized);
      const urls = [
        `https://translate.googleapis.com/translate_a/single?client=gtx&sl=${encodeURIComponent(sl)}&tl=${encodeURIComponent(tl)}&dt=t&q=${q}`,
        `https://translate.googleapis.com/translate_a/t?client=dict-chrome-ex&sl=${encodeURIComponent(sl)}&tl=${encodeURIComponent(tl)}&q=${q}`,
      ];

      console.log(`Unofficial translate`, { to: tl, from: sl, chars: normalized.length, paths: urls.length });

      for (const url of urls) {
        try {
          const response = await this.request<any>(url, { timeoutMs: 5000 });
          const hit = this.parseGoogleTranslatePayload(response, targetLanguage);
          if (hit) return hit;
        } catch (error) {
          const code = error instanceof DictionaryError ? error.code : '';
          if (code === 'HTTP_429') {
            console.warn('Google Translate rate-limited; failing over immediately');
            return null;
          }
          console.warn('Unofficial Google Translate path failed', { url: url.slice(0, 64), error });
          // No answer at all (blocked, timed out): the other path is on the same host, so asking it
          // too would only double the wait before the next engine is tried.
          if (!/^HTTP_\d{3}$/.test(code)) {
            return null;
          }
        }
      }
      return null;
    } catch (error) {
      console.warn('Unofficial Google Translate error:', error);
      return null;
    }
  }

  private async getMyMemoryTranslation(text: string, targetLanguage: string, sourceLanguage: string): Promise<Translation | null> {
    try {
      let normalized = text.replace(/[\u200B-\u200D\uFEFF]/g, '').trim();
      if (!normalized) return null;
      if (normalized.length > 450) normalized = normalized.slice(0, 450);
      const sl = sourceLanguage && sourceLanguage !== 'auto' ? this.isoLang(sourceLanguage) : 'en';
      const tl = this.isoLang(targetLanguage);
      const url = `https://api.mymemory.translated.net/get?q=${encodeURIComponent(normalized)}&langpair=${encodeURIComponent(`${sl}|${tl}`)}`;
      const response = await this.request<{
        responseStatus?: number;
        responseData?: { translatedText?: string };
      }>(url, { timeoutMs: 8000 });
      const translated = (response?.responseData?.translatedText || '').trim();
      if (Number(response?.responseStatus) !== 200 || !translated) return null;
      if (/MYMEMORY WARNING/i.test(translated)) return null;
      if (translated.toLowerCase() === normalized.toLowerCase()) return null;
      return {
        language: targetLanguage,
        text: translated,
        confidence: 0.7,
        source: 'MyMemory',
      };
    } catch (error) {
      console.warn('MyMemory translation failed:', error);
      return null;
    }
  }

  /**
   * Main lookup. A word part ("ob-", "-ant", "-fac-", "*bʰeh₂-") opens its morpheme page; a
   * word or phrase goes through the sources (lookupWord).
   */
  async lookup(text: string, targetLanguage: string = 'auto', enabledSources?: string[], opts?: LookupOpts): Promise<DictionaryResult> {
    const part = parseMorphemeQuery(text);
    if (part) return lookupMorpheme(part);
    return this.lookupWordOrPart(text, targetLanguage, enabledSources, opts);
  }

  /**
   * A root of Phevere's tables that is no common English word ("fac", "spect") opens the root's
   * page; "con" or "form" open the word, whose page links to the part.
   */
  private async lookupWordOrPart(text: string, targetLanguage: string, enabledSources?: string[], opts?: LookupOpts): Promise<DictionaryResult> {
    const plain = String(text || '').trim().toLowerCase();
    const root = /^[a-z]{2,8}$/.test(plain) ? morphemeOffers(plain).find((o) => o.kind === 'root') : undefined;
    if (root && (await isCmuWord(plain).catch((): null => null)) === false) {
      const page = await lookupMorpheme(root);
      if (page.definitions.length) return page;
    }
    return this.lookupWord(text, targetLanguage, enabledSources, opts);
  }

  /**
   * Word lookup - aggregates data from multiple sources with parallel processing
   */
  private async lookupWord(text: string, targetLanguage: string = 'auto', enabledSources?: string[], opts?: LookupOpts): Promise<DictionaryResult> {
    const startTime = Date.now();

    let query = normalizeQuery(text);

    if (!query.trimmed) {
      return {
        word: (text || '').trim(),
        definitions: [],
        translations: [],
        examples: [],
        sources: [],
        metadata: { isSentence: false, empty: true }
      };
    }

    if (!isCoreConfigured()) {
      throw new Error('@phevere/core: configureCore() must run before dictionary lookup');
    }

    if (foldLookupKey(query.trimmed) === 'phevere') {
      return this.lookupPhevereEasterEgg(query.trimmed, targetLanguage);
    }

    try {
      const hintedSource = (opts?.sourceLanguage || '').toLowerCase().split('-')[0];
      const detectedLanguage =
        hintedSource && hintedSource !== 'auto' ? hintedSource : await this.detectSourceLanguage(query.trimmed);
      const known = await this.knownTitle(query, detectedLanguage);
      if (known) return await this.lookupAs(known, detectedLanguage, targetLanguage, enabledSources, opts, startTime);
      return await this.lookupBesideTitleCheck(query, detectedLanguage, targetLanguage, enabledSources, opts, startTime);
    } catch (error) {
      console.error('❌ Dictionary lookup error:', error);
      this.handleError(error);
    }
  }

  private lookupPhevereEasterEgg(text: string, targetLanguage: string): DictionaryResult {
    const resolvedTarget = this.resolveTargetLanguage('en', targetLanguage);
    const baseTarget = resolvedTarget.toLowerCase().split('-')[0];
    const pronunciations: Pronunciation[] = [
      { ipa: '/ˈfiːvər/', accent: 'us', source: 'Phevere' },
      { ipa: '/ˈfiːvə/', accent: 'uk', source: 'Phevere' },
    ];
    return {
      word: 'Phevere',
      pronunciation: 'US /ˈfiːvər/ · UK /ˈfiːvə/',
      pronunciations,
      definitions: [
        {
          partOfSpeech: 'noun',
          meaning: 'The dictionary app currently looking itself up for you.',
          examples: ['You hovered a word on a stubborn image and let Phevere figure out the pixels.'],
          source: 'Phevere',
        },
        {
          partOfSpeech: 'noun',
          meaning: 'A mild, incurable fever for chasing unfamiliar words and their etymologies across every corner of the screen.',
          examples: ['One quick lookup turned into a midnight case of phevere.'],
          source: 'Phevere',
        },
      ],
      translations: baseTarget === 'zh' ? [{ language: 'zh', text: '词热（你正在用的这本词典）', source: 'Phevere' }] : [],
      examples: [
        'You hovered a word on a stubborn image and let Phevere figure out the pixels.',
        'One quick lookup turned into a midnight case of phevere.',
      ],
      etymology:
        'Coined from English fever with a scholarly ph- dressing — half lexicon, half obsession with knowing where every word came from.',
      language: resolvedTarget,
      detectedLanguage: 'en',
      sources: ['Phevere'],
      metadata: {
        isSentence: false,
        sourceLanguage: 'en',
        targetLanguage: resolvedTarget,
        originalTargetLanguage: targetLanguage,
        queriedAs: text,
        originalSelection: text,
        pendingEtymology: false,
        pendingTranslation: false,
        pendingPronunciation: false,
        easterEgg: true,
      },
    };
  }

  /**
   * A word with a mark at its edge whose exact title is not known yet ("hello," from a sentence,
   * "etc."): when the check for a page titled as typed has not decided within a round trip, the
   * bare word's lookup starts beside it instead of after it. Before, every such lookup waited for
   * the check first, and on a connection that answers nothing for the check's whole budget,
   * before anything showed.
   *
   * The bare word's result and updates are held until the check decides. When the bare word
   * already has senses to show, it waits for the check only as long as the round trips measured
   * so far say the check needs (a connection that has not answered yet, slow or dead, does not
   * keep an offline pack's senses back); a check that decides later for the typed title moves the
   * lookup there then, the way a form moves to its lemma. With nothing to show, the bare word
   * waits for the check's own budget. When the check says the typed title is the word ("etc."),
   * the bare word's updates are dropped and the typed title is looked up.
   */
  private async lookupBesideTitleCheck(
    query: NormalizedQuery,
    detectedLanguage: string,
    targetLanguage: string,
    enabledSources: string[] | undefined,
    opts: LookupOpts | undefined,
    startTime: number,
  ): Promise<DictionaryResult> {
    let decided: NormalizedQuery | null = null;
    const check = this.askTitle(query, detectedLanguage).then(
      (q) => (decided = q),
      (): NormalizedQuery => (decided = query),
    );
    // How long senses already in hand wait for the check, counted from the start like the check.
    const checkForShowable = withBudget(check, EXACT_TITLE_MS, WIKTIONARY, 1, 'exact-title', true).catch((): null => null);
    const typed = (q: NormalizedQuery | null) => !!q && q.trimmed !== query.trimmed;

    let gateOpen = false;
    let dropped = false;
    let held: DictionaryResult | null = null;
    const bareOpts: LookupOpts = {
      ...opts,
      onUpdate: (r) => {
        if (dropped) return;
        if (gateOpen) opts?.onUpdate?.(r);
        else held = r;
      },
    };
    // The check gets a head start of one measured round trip to Wiktionary (EXACT_TITLE_HEAD_START_MS
    // before anything is measured), as Happy Eyeballs gives the preferred address one: on a working
    // network it has usually decided by then, and the bare word is not looked up for nothing.
    await Promise.race([check, new Promise((r) => setTimeout(r, budgetMs(EXACT_TITLE_HEAD_START_MS, WIKTIONARY, 1, true)))]);
    if (decided) return this.lookupAs(decided, detectedLanguage, targetLanguage, enabledSources, opts, startTime);
    const bare = this.lookupAs(query, detectedLanguage, targetLanguage, enabledSources, bareOpts, startTime);
    const bareSettled = bare.then(
      (r) => r,
      (): null => null,
    );

    const first = await Promise.race([check.then(() => 'check' as const), bareSettled.then(() => 'bare' as const)]);
    if (first === 'bare' && !decided) {
      const r = await bareSettled;
      if (r && this.hasRealDefinitions(r)) await checkForShowable;
      else await check;
    }
    if (typed(decided)) {
      dropped = true;
      return this.lookupAs(decided!, detectedLanguage, targetLanguage, enabledSources, opts, startTime);
    }
    if (!decided) {
      // Shown as the bare word for now; a typed title found later takes over, as a form does.
      void check.then((q) => {
        if (!typed(q) || dropped) return;
        dropped = true;
        void this.lookupAs(q, detectedLanguage, targetLanguage, enabledSources, opts, Date.now())
          .then((r) => {
            if (this.hasRealDefinitions(r)) opts?.onUpdate?.(r);
          })
          .catch((): undefined => undefined);
      });
    }
    const result = await bare;
    gateOpen = true;
    // An update held back meanwhile is newer than the first result.
    return held || result;
  }

  /**
   * The lookup of a query whose title is decided (lookupWord). The language is decided here too,
   * for the title it is given: a detected language gives way to the word's English entry
   * (englishFirst), and a language the reader chose is kept.
   */
  private async lookupAs(
    query: NormalizedQuery,
    detectedLanguage: string,
    targetLanguage: string,
    enabledSources: string[] | undefined,
    opts: LookupOpts | undefined,
    startTime: number,
  ): Promise<DictionaryResult> {
    {
      const hintedSource = (opts?.sourceLanguage || '').toLowerCase().split('-')[0];
      const hinted = !!hintedSource && hintedSource !== 'auto';
      let preferEnglishEntry = false;
      if (!hinted && query.kind !== 'sentence') {
        const english = await this.englishFirst(query.trimmed, detectedLanguage);
        if (english === true) detectedLanguage = 'en';
        else if (english === undefined) preferEnglishEntry = true;
      }

      // Auto pairing is zh↔en (and ja/ko→en). An explicit Translation-tab target is honoured.
      const resolvedTarget = this.resolveTargetLanguage(detectedLanguage, targetLanguage);
      const txProvider = opts?.translationProvider || 'auto';
      const editionsOn = EDITIONS.filter((ed) => this.isNamedSourceOn(WIKTIONARY_EDITIONS[ed].source, enabledSources)).join(',');
      const flightKey = cacheKeyFor(query, `${detectedLanguage}->${resolvedTarget}|tx:${txProvider}|ety:${opts?.skipEtymology ? 'skip' : 'full'}${editionsOn ? `|wikt:${editionsOn}` : ''}${this.offlinePacks ? `|packs:${this.offlinePacks}` : ''}${preferEnglishEntry ? '|en-first' : ''}${hinted ? '|chosen' : ''}`);

      // Same word already loading: hand back what it has and send this caller the rest.
      const running = this.inflight.get(flightKey);
      if (running) {
        if (opts?.onUpdate) running.listeners.add(opts.onUpdate);
        if (running.latest && this.hasRealDefinitions(running.latest)) {
          console.log(`Joined in-flight lookup (${Date.now() - startTime}ms)`);
          return running.latest;
        }
      }
      const flight = running || { listeners: new Set<(r: DictionaryResult) => void>() };
      if (!running) {
        if (opts?.onUpdate) flight.listeners.add(opts.onUpdate);
        this.inflight.set(flightKey, flight);
        // Safety net: a background step that never settles must not pin the entry.
        setTimeout(() => {
          if (this.inflight.get(flightKey) === flight) this.inflight.delete(flightKey);
        }, LOOKUP_DEADLINE_MS * 2);
      }
      const decorate = (r: DictionaryResult): DictionaryResult => {
        // A detected language that gave way to the page's English entry (englishFirst) is English;
        // conversely, a guessed 'en' lookup whose Wiktionary/Kaikki/offline entry resolved to a
        // non-English language (e.g. French "maison", Spanish "hablar") carries that real language.
        const activeEntryLang = r.languages?.find((l) => l.current)?.code;
        const shown =
          !hinted && activeEntryLang
            ? activeEntryLang
            : !hinted && r.detectedLanguage && r.detectedLanguage !== 'en' && detectedLanguage === 'en'
              ? r.detectedLanguage
              : preferEnglishEntry && (r.detectedLanguage === 'en' || r.languages?.some((l) => l.current && l.code === 'en'))
                ? 'en'
                : detectedLanguage;
        r.detectedLanguage = shown;
        r.metadata = {
          ...(r.metadata || {}),
          sourceLanguage: shown,
          targetLanguage: resolvedTarget,
          originalTargetLanguage: targetLanguage,
          autoPaired: !targetLanguage || targetLanguage === 'auto' || targetLanguage === detectedLanguage,
        };
        return r;
      };

      let result: DictionaryResult;
      const holder: LookupHolder = {};
      const mergedOpts: LookupOpts = {
        ...opts,
        ...(preferEnglishEntry ? { preferEnglishEntry: true } : {}),
        // An explicit language choice (e.g. clicking Interlingua/Italian/Latin on "assimilate")
        // must keep that headword and its language bar instead of redirecting to another word.
        ...(hinted ? { noFormRedirect: true } : {}),
        originalSelection: query.raw,
        onUpdate: (r) => {
          decorate(r);
          flight.latest = r;
          if (!this.isStillFilling(r) && this.inflight.get(flightKey) === flight) this.inflight.delete(flightKey);
          for (const listener of flight.listeners) {
            try {
              listener(r);
            } catch (e) {
              console.warn('lookup update listener failed', e);
            }
          }
        },
      };

      const coreLookup =
        query.kind === 'sentence'
          ? this.handleSentenceTranslationOptimized(
              query.trimmed,
              resolvedTarget,
              detectedLanguage,
              mergedOpts,
            )
          : this.lookupWithCandidates(query, resolvedTarget, detectedLanguage, enabledSources, holder, mergedOpts);

      try {
        // A lookup is a few round trips in a row (title check, dictionaries, form check).
        result = await withBudget(coreLookup, LOOKUP_DEADLINE_MS, [WIKTIONARY, FREE_DICTIONARY], 6, 'dictionary.lookup');
      } catch (deadlineErr) {
        console.warn('Lookup hit deadline; returning best-effort fallback', deadlineErr);
        if (holder.current && this.hasRealDefinitions(holder.current)) {
          result = {
            ...holder.current,
            metadata: { ...(holder.current.metadata || {}), timedOut: true },
          };
        } else {
          result = {
            word: query.trimmed,
            definitions: [
              {
                partOfSpeech: 'unknown',
                // i18n-ignore: a sentinel other code matches; lookupNoticeText() shows it translated
                meaning: 'Lookup timed out. Check your network or try again.',
                source: 'Timeout',
              },
            ],
            translations: holder.current?.translations || [],
            examples: [],
            sources: ['Timeout'],
            metadata: { timedOut: true, isSentence: query.kind === 'sentence' },
          };
        }
      }

      decorate(result);
      if (this.hasRealDefinitions(result) && (!flight.latest || !this.hasRealDefinitions(flight.latest))) {
        flight.latest = result;
      }
      if (!this.isStillFilling(result) && this.inflight.get(flightKey) === flight) this.inflight.delete(flightKey);
      return result;
    }
  }

  /**
   * Default pairing when the UI asks for `auto`: CJK → English; English → Chinese.
   * An explicit target (including same-language) is left as-is.
   */
  resolveTargetLanguage(sourceLanguage: string, requestedTarget: string = 'auto'): string {
    const source = (sourceLanguage || 'en').toLowerCase().split('-')[0];
    const requested = (requestedTarget || 'auto').toLowerCase().split('-')[0];

    if (!requested || requested === 'auto') {
      return this.defaultTargetForSource(source);
    }

    return requested;
  }

  defaultTargetForSource(sourceLanguage: string): string {
    const source = (sourceLanguage || 'en').toLowerCase().split('-')[0];
    if (source === 'zh' || source === 'ja' || source === 'ko') return 'en';
    if (source === 'en') return 'zh';
    return 'en';
  }

  /**
   * Exact form first (punctuation variants only). Inflected lemmas such as
   * tantalizing → tantalize are tried only when every source had zero senses
   * for that form — never mixed into a card that already has definitions.
   */
  private async lookupCandidateList(
    candidates: string[],
    query: NormalizedQuery,
    targetLanguage: string,
    detectedLanguage: string,
    enabledSources: string[] | undefined,
    holder: LookupHolder | undefined,
    opts: LookupOpts | undefined,
    lemmaFallback: boolean,
    guardOut?: { mute: () => void },
  ): Promise<DictionaryResult | null> {
    let acc: DictionaryResult | null = null;
    let matchedCandidate = '';
    let activeGuard: { active: boolean } | null = null;
    if (guardOut) {
      guardOut.mute = () => {
        if (activeGuard) activeGuard.active = false;
      };
    }

    for (const candidate of candidates) {
      if (acc && this.hasRealDefinitions(acc) && sameLookupFold(matchedCandidate || acc.word, candidate)) {
        continue;
      }

      if (activeGuard) activeGuard.active = false;
      const candGuard = { active: true };
      activeGuard = candGuard;
      const candOpts: LookupOpts | undefined = opts?.onUpdate
        ? {
            ...opts,
            onUpdate: (r) => {
              if (!candGuard.active) return;
              if (this.hasRealDefinitions(r)) {
                this.decorateMatchedResult(r, query, candidate, lemmaFallback);
              }
              opts.onUpdate!(r);
            },
          }
        : opts;

      const result = await this.aggregateDictionaryDataParallel(
        candidate,
        targetLanguage,
        detectedLanguage,
        enabledSources,
        holder,
        candOpts,
      );

      if (!this.hasRealDefinitions(result)) {
        acc = acc ? this.mergeLookupResults(acc, this.withoutFallbackDefinitions(result)) : result;
        if (holder) holder.current = acc;
        continue;
      }

      const merged = acc && !this.hasRealDefinitions(acc)
        ? this.mergeLookupResults(this.withoutFallbackDefinitions(acc), result)
        : result;
      if (holder) holder.current = merged;
      return this.decorateMatchedResult(merged, query, candidate, lemmaFallback);
    }

    if (acc && this.hasRealDefinitions(acc)) {
      return this.decorateMatchedResult(acc, query, matchedCandidate || query.trimmed, lemmaFallback);
    }
    return acc;
  }

  /**
   * A form of another word ("gleaned", "paparazzi", "idiosyncracy") and a word whose senses are
   * mostly "Misspelling of X" ("recieve", "definately") are shown and saved as that other word,
   * like a typo with no entry at all.
   */
  private async lookupWithCandidates(
    query: NormalizedQuery,
    targetLanguage: string,
    detectedLanguage: string,
    enabledSources?: string[],
    holder?: LookupHolder,
    opts?: LookupOpts,
  ): Promise<DictionaryResult> {
    // Once the lookup moves to another word, updates still coming for this one are dropped.
    let movedOn = false;
    /** The lookup of `word` instead, its updates labelled as `word` and marked by `mark`. */
    const instead = async (word: string, extra: LookupOpts, mark: Record<string, unknown>): Promise<DictionaryResult | null> => {
      movedOn = true;
      const label = (r: DictionaryResult) => {
        r.metadata = { ...(r.metadata || {}), ...mark, originalSelection: query.raw };
        return r;
      };
      // The word comes from the dictionary's own data, so its spelling is kept as it is ("etc.").
      const exact = normalizeQuery(word);
      if (hasEdgePunctuation(exact)) this.typedTitles.add(exact.sanitized);
      const next = await this.lookupWithCandidates(exactQuery(exact), targetLanguage, detectedLanguage, enabledSources, holder, {
        ...(opts || {}),
        ...extra,
        originalSelection: word,
        onUpdate: opts?.onUpdate ? (r) => opts.onUpdate!(label(r)) : undefined,
      }).catch((): null => null);
      if (next && this.hasRealDefinitions(next)) return label(next);
      movedOn = false;
      return null;
    };
    // A form ("gleaned", "paparazzi", "idiosyncracy") is shown and saved as the word it is a form
    // of; that word's Forms list it. The tagged page is asked for at once, beside the other
    // sources, so the answer is usually in before the first paint; a result that may be a form is
    // held back meanwhile (at most FORM_HOLD_MS), so the form does not flash before its lemma.
    const started = Date.now();
    const lang = (detectedLanguage || 'en').toLowerCase().split('-')[0];
    const headword = foldLatinHeadword(query.trimmed) || query.trimmed;
    const decisionKey = exactLookupKey(query.trimmed);
    const kaikkiOn =
      lang === 'en' && isCoreConfigured() && query.kind === 'word' && !/\s/.test(headword) && this.isNamedSourceOn('Kaikki', enabledSources);
    // "Paris" typed with its capital is the city, not the plural of pari.
    const formOrProper = async (): Promise<string | null> => {
      const caps = headword !== headword.toLowerCase() && /^\p{Lu}{2,6}$/u.test(headword);
      const properPromise = this.isProperNoun(query.trimmed);
      let lemma: string | null = null;
      try {
        lemma = await resolveFormOf(getHttp(), headword, 'en');
      } catch (err) {
        if (!caps) {
          await properPromise.catch((): boolean => false);
          throw err;
        }
        // All-caps words (WALKS vs AIDS): foldLatinHeadword preserves caps for acronyms;
        // if Kaikki has no page under the caps spelling, fall back to the lowercase word.
        const capsPage = await fetchKaikkiPage(getHttp(), headword, kaikkiDirectory('en') || 'dictionary', 2500).catch((): string => '');
        if (capsPage.trim()) throw err;
        lemma = await resolveFormOf(getHttp(), headword.toLowerCase(), 'en');
      }
      if (await properPromise) return null;
      if (lemma) return lemma;
      if (caps) {
        const capsPage = await fetchKaikkiPage(getHttp(), headword, kaikkiDirectory('en') || 'dictionary', 2500).catch((): string => '');
        if (!capsPage.trim()) return resolveFormOf(getHttp(), headword.toLowerCase(), 'en');
      }
      return null;
    };
    const depth = opts?.formRedirectDepth || 0;
    const originWord = opts?.formFrom || query.trimmed;
    const early: Promise<string | null> | null =
      !opts?.noFormRedirect && depth < 2 && kaikkiOn
        ? this.cachedSource(
            'formOf',
            `v2:${lang}:${headword}`,
            async () => ({
              lemma: await withBudget(formOrProper(), FORM_CHECK_MS, [KAIKKI, WIKTIONARY], 2, 'form-of'),
            }),
            () => true,
            query.trimmed,
          ).then((r) => {
            if (r.error) throw r.error;
            return (r.data as { lemma: string | null }).lemma;
          })
        : null;
    // Senses from an offline pack are there to show at once. They wait for the tagged page only as
    // long as the round trips measured so far say it needs (FORM_HOLD_MS on a normal network), not
    // as long as a connection that has not answered yet might take: dead or slow, it looks the same.
    const earlyForLocal = early
      ? withTimeout(
          withBudget(early, FORM_HOLD_MS, [KAIKKI, WIKTIONARY], 1, 'form-of', true),
          MAX_FORM_HOLD_LOCAL_MS,
          'form-of.local',
        )
      : null;
    earlyForLocal?.catch((): undefined => undefined);
    const hasLocal = (r: DictionaryResult) => (r.definitions || []).some((d) => isLocalPackSource(d.source));
    let earlyAnswer: { lemma: string | null } | undefined;
    /** Set when the page check failed (its budget ran out, the connection refused): there is nothing left to wait for. */
    let earlyFailed = false;
    if (early) {
      early.then((lemma) => (earlyAnswer = { lemma }), (): void => void (earlyFailed = true));
      this.noteFormDecision(decisionKey, early);
    }
    let formCheck: Promise<DictionaryResult | null> | null = null;
    /** Set once the tagged page said the word is a word in its own right, so its cached result is not checked again. */
    let notAForm = false;
    let emitted = 0;
    // Endings a form usually has; -er, -en and -a are left out, as most such words are lemmas (kitchen).
    const mayBeInflected = /(?:s|ed|ing|est|i|ae)$/i.test(headword);
    // Irregular English inflections (ran, was, mice, oxen, went, brought, thought, children) are short;
    // longer non-inflected lemmas that already have real definitions should never stall on Kaikki.
    const mayBeIrregularForm = !mayBeInflected && headword.length <= 8;
    const alreadyRedirected = (r: DictionaryResult): boolean =>
      Boolean(
        r.metadata?.formFrom ||
          (r.metadata?.matchedQuery && exactLookupKey(String(r.metadata.matchedQuery)) !== exactLookupKey(query.trimmed)),
      );
    /** `final`: the lookup's last result, which waits for the page's answer when one was asked for. */
    const checkForm = (r: DictionaryResult, final = false): Promise<DictionaryResult | null> | null => {
      if (formCheck || opts?.noFormRedirect || depth >= 2 || alreadyRedirected(r)) return formCheck;
      if (earlyAnswer && !earlyAnswer.lemma) {
        notAForm = true;
        return null;
      }
      // The last result waits for the page only when Wiktionary has not ruled the word out.
      // When no dictionary found any definitions at all, do not block "Did you mean …" on an
      // unsettled Kaikki check (keep instant redirects if Kaikki already answered or is very fast).
      // When we already have real definitions and no form-of clue, never stall a non-inflected lemma
      // on a slow Kaikki request; bound speculative Kaikki waits for short/inflected words too.
      const unruled = !wiktionarySenses(r).length;
      const hasDefs = this.hasRealDefinitions(r);
      const datamuseForm =
        unruled &&
        !!r.metadata?.datamuseHeadword &&
        isRegularInflection(r.word, r.metadata.datamuseHeadword) &&
        !(r.definitions || []).some((d) => d?.ownSense);
      const speculativeCheck =
        final &&
        !!early &&
        unruled &&
        !earlyFailed &&
        ((hasDefs && (mayBeInflected || mayBeIrregularForm)) || (!hasDefs && Date.now() - started < 300));
      if (!mayBeFormOf(r) && !earlyAnswer?.lemma && !datamuseForm && !speculativeCheck) return null;
      let formEarly = hasLocal(r) ? earlyForLocal : early;
      if (speculativeCheck && !mayBeFormOf(r) && !earlyAnswer?.lemma && !datamuseForm && formEarly) {
        const capMs = hasDefs ? (mayBeInflected ? 900 : 750) : 300;
        const left = Math.max(0, capMs - (Date.now() - started));
        formEarly = left === 0 ? null : withTimeout(formEarly, left, 'form-of.speculative');
      }
      const decision = this.decideForm(r, formEarly);
      if (!early) this.noteFormDecision(decisionKey, decision.then((d) => d.lemma));
      const promise = decision.then(({ lemma, sure }) => {
        if (lemma && exactLookupKey(lemma) !== exactLookupKey(query.trimmed)) {
          // An irregular form spelled unlike its lemma ("ran", "was", "mice") says what it is above
          // the entry, as learner dictionaries give it a short entry of its own.
          const line = hasOwnFormEntry(originWord, lemma) ? formLine(headword, 'en') : null;
          return instead(
            lemma,
            { formRedirectDepth: depth + 1, noFormRedirect: depth + 1 >= 2, formFrom: originWord },
            { formFrom: originWord, formLineChecked: true, ...(line ? { formLine: line } : {}) },
          );
        }
        if (sure) notAForm = true;
        else if (!final && formCheck === promise) formCheck = null;
        return null;
      });
      formCheck = promise;
      return formCheck;
    };
    const stamp = (r: DictionaryResult): DictionaryResult => {
      if (notAForm) r.metadata = { ...(r.metadata || {}), formChecked: true };
      return r;
    };
    let held: DictionaryResult | null = null;
    let releasing = false;
    let waitingCheck = false;
    let checkDone = false;
    const handle = (r: DictionaryResult): void => {
      if (movedOn || !opts?.onUpdate) return;
      if (alreadyRedirected(r)) {
        emitted += 1;
        opts.onUpdate!(stamp(r));
        return;
      }
      // Wiktionary calling the word a form keeps it back until the page answers; a word that may be
      // inflected, or a short unruled word while Wiktionary is still in flight, waits a short cap
      // (without stretching to Kaikki's slow RTO on non-form lookups).
      const formLike = mayBeFormOf(r);
      const local = hasLocal(r);
      const rawLimit = formLike
        ? budgetMs(FORM_CHECK_MS, [KAIKKI, WIKTIONARY], 2, local)
        : budgetMs(FORM_HOLD_MS, [WIKTIONARY], 1, local);
      const speculativeCap = local ? MAX_FORM_HOLD_LOCAL_MS : mayBeInflected ? 1200 : 750;
      const limit = Math.min(rawLimit, formLike ? (local ? MAX_FORM_HOLD_LOCAL_MS : MAX_FORM_HOLD_MS) : speculativeCap);
      const unsure = formLike || mayBeInflected || (!local && !wiktionarySenses(r).length && mayBeIrregularForm);
      if (!formCheck && early && !earlyAnswer && !earlyFailed && Date.now() - started < limit && unsure) {
        held = r;
        if (!releasing) {
          releasing = true;
          const release = () => {
            const h = held;
            held = null;
            releasing = false;
            if (h && !movedOn) handle(h);
          };
          void Promise.race([early.catch((): null => null), new Promise((res) => setTimeout(res, Math.max(0, limit - (Date.now() - started))))]).then(release);
        }
        return;
      }
      const pending = formCheck || checkForm(r);
      if (pending && !checkDone) {
        // The decision is on its way: keep the newest result until it says this word stays.
        held = r;
        if (!waitingCheck) {
          waitingCheck = true;
          void pending.then((next) => {
            waitingCheck = false;
            if (next || notAForm) checkDone = true;
            const h = held;
            held = null;
            if (next) opts.onUpdate!(next);
            else if (h && !movedOn) {
              emitted += 1;
              opts.onUpdate!(stamp(h));
            }
          });
        }
        return;
      }
      emitted += 1;
      opts.onUpdate!(stamp(r));
    };
    const own = opts?.onUpdate ? { ...opts, onUpdate: handle } : opts;
    const result = await this.lookupWithCandidatesOnce(query, targetLanguage, detectedLanguage, enabledSources, holder, own);
    const formOf = await checkForm(result, true);
    if (formOf) return formOf;
    stamp(result);
    const target = opts?.noCorrection ? null : misspellingTarget(result);
    if (!target || exactLookupKey(target) === exactLookupKey(query.trimmed)) return result;
    const fixed = await instead(target, { noCorrection: true }, { correctedFrom: result.metadata?.correctedFrom || query.trimmed });
    if (!fixed || misspellingTarget(fixed)) return result;
    return fixed;
  }

  /**
   * The word a result is a form of, or null. `sure` is set only when the tagged page answered
   * (form-of.ts); the senses' text, used when the page cannot be had or the Kaikki source is off,
   * decides this lookup but is not remembered with the cached result.
   */
  private async decideForm(result: DictionaryResult, early: Promise<string | null> | null): Promise<{ lemma: string | null; sure: boolean }> {
    if (early) {
      try {
        return { lemma: await early, sure: true };
      } catch {
        /* fall back to the text of the senses */
      }
    }
    const textTarget = formOfTextTarget(result);
    if (textTarget) return { lemma: textTarget, sure: false };
    const dmHead = !wiktionarySenses(result).length ? result.metadata?.datamuseHeadword : undefined;
    if (
      typeof dmHead === 'string' &&
      dmHead &&
      isRegularInflection(result.word, dmHead) &&
      !(result.definitions || []).some((d) => d?.ownSense)
    ) {
      return { lemma: dmHead, sure: false };
    }
    return { lemma: null, sure: false };
  }

  /** Form decisions of recent lookups, by folded word, for a save that comes before the page turns. */
  private formDecisions = new Map<string, Promise<string | null>>();

  private noteFormDecision(key: string, decision: Promise<string | null>): void {
    if (!key) return;
    const safe = decision.catch((): null => null);
    this.formDecisions.set(key, safe);
    setTimeout(() => {
      if (this.formDecisions.get(key) === safe) this.formDecisions.delete(key);
    }, 5 * 60_000);
  }

  /**
   * The word a save of `word` should store: the lemma its lookup opens ("goose" for "geese"). It
   * waits for that lookup's pending decision, or asks the tagged page itself when there was none.
   */
  async settledHeadword(word: string, language = 'en'): Promise<string> {
    const w = String(word || '').trim();
    const pending = this.formDecisions.get(exactLookupKey(w));
    try {
      if (pending) return (await withBudget(pending, FORM_CHECK_MS + 1000, [KAIKKI, WIKTIONARY], 2, 'form-of')) || w;
      const lang = (language || 'en').toLowerCase().split('-')[0];
      if (lang === 'en' && isCoreConfigured() && !/\s/.test(w) && this.isNamedSourceOn('Kaikki')) {
        if (await this.isProperNoun(w).catch(() => false)) return w;
        return (await withBudget(resolveFormOf(getHttp(), foldLatinHeadword(w) || w, 'en'), FORM_CHECK_MS, [KAIKKI, WIKTIONARY], 2, 'form-of')) || w;
      }
    } catch {
      /* saved as it is; the fold after the save and the background check catch it later */
    }
    return w;
  }

  private async lookupWithCandidatesOnce(
    query: NormalizedQuery,
    targetLanguage: string,
    detectedLanguage: string,
    enabledSources?: string[],
    holder?: LookupHolder,
    opts?: LookupOpts,
  ): Promise<DictionaryResult> {
    const { surface, lemma } = splitSurfaceAndLemma(query);
    // Translation and IPA keep arriving after the lookup found no entry; each of those updates
    // carries the "Did you mean …" suggestions too, or the line would vanish with the next one.
    let noEntry: Record<string, unknown> | null = null;
    const own: LookupOpts | undefined = opts?.onUpdate
      ? {
          ...opts,
          onUpdate: (r) => {
            if (noEntry && !this.hasRealDefinitions(r)) r.metadata = { ...(r.metadata || {}), ...noEntry };
            opts.onUpdate!(r);
          },
        }
      : opts;

    const surfaceGuard = { mute: () => {} };
    const surfaceHit = await this.lookupCandidateList(
      surface,
      query,
      targetLanguage,
      detectedLanguage,
      enabledSources,
      holder,
      own,
      false,
      surfaceGuard,
    );
    if (surfaceHit && this.hasRealDefinitions(surfaceHit)) {
      return surfaceHit;
    }
    if (lemma.length) surfaceGuard.mute();

    const lemmaGuard = { mute: () => {} };
    const lemmaHit = await this.lookupCandidateList(
      lemma,
      query,
      targetLanguage,
      detectedLanguage,
      enabledSources,
      holder,
      own,
      true,
      lemmaGuard,
    );
    if (lemmaHit && this.hasRealDefinitions(lemmaHit)) {
      return lemmaHit;
    }

    // Start spelling suggestions as soon as surface + lemma miss (overlapping diacritic fallback
    // without stealing Wiktionary slots from inflected lemma lookups like "reconciles" -> "reconcile").
    const suggestionsPromise = connectionSilent()
      ? Promise.resolve([] as string[])
      : this.fetchSpellingSuggestions(query.trimmed).catch((): string[] => []);

    // Automatic diacritic/macron fallback (e.g. Latin "tīnctūra" -> "tinctura", phrases with macrons)
    // when neither surface nor lemma candidates produced real definitions.
    const stripped = stripDiacritics(query.trimmed);
    const strippedLower = foldLatinHeadword(stripped);
    const alreadyTried = new Set([...surface, ...lemma]);
    const diacriticFallbacks = [stripped, strippedLower].filter((c, i, arr) => c && c !== query.trimmed && arr.indexOf(c) === i && !alreadyTried.has(c));
    let diacriticHit: DictionaryResult | null = null;
    if (diacriticFallbacks.length) {
      surfaceGuard.mute();
      lemmaGuard.mute();
      diacriticHit = await this.lookupCandidateList(
        diacriticFallbacks,
        query,
        targetLanguage,
        detectedLanguage,
        enabledSources,
        holder,
        own,
        true,
      );
      if (diacriticHit && this.hasRealDefinitions(diacriticHit)) {
        return diacriticHit;
      }
    }

    const firstResult = surfaceHit || lemmaHit || diacriticHit;

    // Nothing resolved. Keep the translation we already have and attach
    // spelling suggestions so the popup can offer a way forward.
    const fallback = firstResult ?? {
      word: query.trimmed,
      definitions: [],
      translations: [],
      examples: [],
      sources: []
    };

    // Nothing answers while the connection is silent (net.ts), so suggestions are not waited for.
    const found = await suggestionsPromise;
    // A word with no entry is not swapped for a guess ("coverness" for governess): the page
    // says "Did you mean …?" with the closest spelling first, as Oxford and Merriam-Webster do.
    // Misspellings Wiktionary records ("idiosyncracy") still open their word (misspellingTarget).
    const closest = detectedLanguage === 'en' ? closestSpelling(query.trimmed, found) : null;
    const suggestions = closest ? [closest, ...found.filter((w) => w !== closest)] : found;
    noEntry = {
      isSentence: false,
      queryKind: query.kind,
      originalSelection: query.raw,
      matchedQuery: null,
      // Clear pendingDefinitions so the popup renders "Did you mean …" immediately instead of
      // holding a loading spinner while slow post-miss fallbacks (e.g. Kaikki) time out.
      pendingDefinitions: false,
      suggestions: suggestions.length > 0 ? suggestions : undefined
    };
    fallback.metadata = { ...(fallback.metadata || {}), ...noEntry };

    return fallback;
  }

  private hasRealDefinitions(result: DictionaryResult): boolean {
    return (result.definitions || []).some((d) => {
      if (!d || d.source === 'Fallback' || d.source === 'Timeout') return false;
      const m = (d.meaning || '').trim();
      if (!m || m === 'No definition available.' || isTimeoutMeaning(m)) return false;
      return true;
    });
  }

  private withoutFallbackDefinitions(result: DictionaryResult): DictionaryResult {
    const definitions = (result.definitions || []).filter((d) => {
      if (!d || d.source === 'Fallback' || d.source === 'Timeout') return false;
      const m = (d.meaning || '').trim();
      return !!(m && m !== 'No definition available.' && !isTimeoutMeaning(m));
    });
    return { ...result, definitions };
  }

  /** Translation, etymology, pronunciation or primary definitions still on the way; the result will be updated. */
  private isStillFilling(result?: DictionaryResult): boolean {
    return !!(
      result?.metadata?.pendingDefinitions ||
      result?.metadata?.pendingEtymology ||
      result?.metadata?.pendingTranslation ||
      result?.metadata?.pendingPronunciation
    );
  }

  private decorateMatchedResult(
    acc: DictionaryResult,
    query: NormalizedQuery,
    candidate: string,
    lemmaFallback = false,
  ): DictionaryResult {
    const redirectedRegular = lemmaFallback && !sameLookupFold(candidate, query.trimmed) && isRegularInflection(query.trimmed, candidate);
    const display = redirectedRegular ? this.displayHeadword(candidate) : this.displayHeadword(query.trimmed);
    acc.word = display;
    acc.metadata = {
      ...(acc.metadata || {}),
      isSentence: false,
      queryKind: query.kind,
      originalSelection: query.raw,
      matchedQuery: candidate,
      queriedAs: query.trimmed,
      formFrom: redirectedRegular ? acc.metadata?.formFrom || query.trimmed : acc.metadata?.formFrom,
      formLineChecked: redirectedRegular ? true : acc.metadata?.formLineChecked,
      lemma: !redirectedRegular && lemmaFallback && !sameLookupFold(candidate, query.trimmed) ? candidate : undefined,
      lemmaFallback: !redirectedRegular && lemmaFallback && !sameLookupFold(candidate, query.trimmed) ? true : undefined,
      normalizedFrom: candidate === query.sanitized ? undefined : query.sanitized,
    };
    return acc;
  }

  private mergeLookupResults(base: DictionaryResult, extra: DictionaryResult): DictionaryResult {
    const targetWord = extra.word || base.word;
    const lang = extra.detectedLanguage || base.detectedLanguage;
    const combinedDefs = [...(base.definitions || []), ...(extra.definitions || [])];
    const stripped =
      !lang || lang === 'en' || lang === 'auto'
        ? stripCrossLemmaSenses(targetWord, combinedDefs, isFormOfSense)
        : combinedDefs;
    const sorted = sortDefinitionsByReadingOrder(
      mergeSimilarDefinitions(stripped) as Definition[],
    ) as Definition[];
    const orderOpts = (extra.metadata as any)?.orderOpts || (base.metadata as any)?.orderOpts;
    const definitions = formOfSensesLast(
      lang === 'en' ? orderSensesByFrequency(targetWord, sorted, orderOpts) : sorted,
      isFormOfSense,
    );
    const pronunciations = tidyPronunciations(
      mergePronunciations(base.pronunciations, extra.pronunciations),
      extra.detectedLanguage || base.detectedLanguage,
    );
    const sourceStatus: Record<string, string> = {};
    const rank = (s?: string) => (s === 'ok' ? 3 : s === 'empty' ? 2 : s === 'skip' ? 1 : 0);
    const bump = (st?: Record<string, string>) => {
      for (const [k, v] of Object.entries(st || {})) {
        if (rank(v) >= rank(sourceStatus[k])) sourceStatus[k] = v;
      }
    };
    bump(base.metadata?.sourceStatus as Record<string, string> | undefined);
    bump(extra.metadata?.sourceStatus as Record<string, string> | undefined);
    const expectedSources = Array.from(
      new Set([
        ...((base.metadata?.expectedSources as string[]) || []),
        ...((extra.metadata?.expectedSources as string[]) || []),
      ]),
    );
    const sources = Array.from(new Set([...(base.sources || []), ...(extra.sources || [])]));
    return {
      ...extra,
      word: extra.word || base.word,
      definitions,
      translations: extra.translations?.length ? extra.translations : base.translations,
      examples: Array.from(new Set([...(base.examples || []), ...(extra.examples || [])])),
      synonyms: Array.from(new Set([...(base.synonyms || []), ...(extra.synonyms || [])])),
      antonyms: Array.from(new Set([...(base.antonyms || []), ...(extra.antonyms || [])])),
      pronunciations,
      pronunciation: formatPronunciationLine(pronunciations) || extra.pronunciation || base.pronunciation,
      etymology: extra.etymology || base.etymology,
      etymologyChain: extra.etymologyChain || base.etymologyChain,
      wordFamily: mergeWordFamilyGroups(base.wordFamily, extra.wordFamily),
      inflections: extra.inflections || base.inflections,
      detectedLanguage: extra.detectedLanguage || base.detectedLanguage,
      ...(extra.headGrammar || base.headGrammar ? { headGrammar: mergeHeadGrammar(base.headGrammar, extra.headGrammar) } : {}),
      ...(extra.languages || base.languages ? { languages: extra.languages || base.languages } : {}),
      sources,
      metadata: { ...(base.metadata || {}), ...(extra.metadata || {}), sourceStatus, expectedSources },
    };
  }

  /**
   * First paint: as soon as Free Dictionary or Wiktionary brings senses, give the rest
   * FIRST_PAINT_GRACE_MS and go. If both come back empty or failed, go after the grace
   * as well. `capMs` bounds the whole wait; `minMs` keeps the local-pack coalesce window.
   * A cap given as a function is a budget that follows the network: it is worked out again when
   * the connection is found silent or answers again (net.ts), so a wait stretched for a slow
   * connection that has since died ends at its normal length.
   */
  private waitForFirstPaint(
    all: Promise<any>[],
    primaries: Promise<any>[],
    minMs: number,
    capMs: number | (() => number),
  ): Promise<void> {
    return new Promise<void>((resolve) => {
      const started = Date.now();
      let done = false;
      let graceTimer: ReturnType<typeof setTimeout> | null = null;
      const cap = () => (typeof capMs === 'function' ? capMs() : capMs);
      let capTimer: ReturnType<typeof setTimeout> = setTimeout(() => finish(), cap());
      const off = typeof capMs === 'function'
        ? onNetChange(() => {
            clearTimeout(capTimer);
            capTimer = setTimeout(() => finish(), Math.max(0, cap() - (Date.now() - started)));
          })
        : (): void => undefined;
      let quietDone: () => void = () => undefined;
      const finish = () => {
        if (done) return;
        done = true;
        off();
        quietDone();
        if (graceTimer) clearTimeout(graceTimer);
        clearTimeout(capTimer);
        resolve();
      };
      const graceThenFinish = () => {
        if (done || graceTimer) return;
        const wait = Math.max(FIRST_PAINT_GRACE_MS, minMs - (Date.now() - started));
        graceTimer = setTimeout(finish, wait);
      };
      void Promise.all(all).then(() => {
        const left = minMs - (Date.now() - started);
        if (left > 0) setTimeout(finish, left);
        else finish();
      });
      // A primary whose host has stopped answering while others answer (hostSilent in net.ts)
      // counts as settled; what it brings later still arrives as an update.
      const pending = new Set(primaries);
      const quiet = () =>
        Array.from(pending).every((p) => {
          const host = this.primaryHosts.get(p);
          // '' marks a fallback that waits for the other sources, so it is as quiet as they are.
          return host === '' || (!!host && hostSilent(host));
        });
      const offQuiet = primaries.length ? onNetChange(() => {
        if (quiet()) graceThenFinish();
      }) : (): void => undefined;
      void new Promise<void>((r) => {
        quietDone = r;
      }).then(offQuiet);
      for (const p of primaries) {
        void p.then((r: any) => {
          pending.delete(p);
          const senses = r?.status === 'ok' && (r?.data?.definitions?.length || 0) > 0;
          if (senses || quiet()) graceThenFinish();
        });
      }
      if (primaries.length && quiet()) graceThenFinish();
    });
  }

  /** Which host each first-paint source asks, for waitForFirstPaint. */
  private primaryHosts = new WeakMap<Promise<any>, string>();

  private onHost<T>(p: Promise<T>, host: string): Promise<T> {
    this.primaryHosts.set(p, host);
    return p;
  }

  /** Cheap fingerprint so identical background updates are not re-sent. */
  private updateSignature(r: DictionaryResult): string {
    return [
      (r.definitions || []).length,
      (r.definitions || [])
        .map(
          (d) =>
            `${d.partOfSpeech}:${(d.meaning || '').slice(0, 28)}:${(d.grammar || []).join(',')}:${(d.labels || []).join(',')}:${(d.synonyms || []).join(',')}:${(d.antonyms || []).join(',')}:${(d.collocations || []).join(',')}:${(d.examples || []).map((e) => e.slice(0, 20)).join('|')}`,
        )
        .join(';'),
      JSON.stringify(r.headGrammar || {}),
      (r.languages || []).map((l) => `${l.code}:${l.current ? 1 : 0}`).join(','),
      r.detectedLanguage || '',
      // A recording can arrive for IPA already shown, so the clips count as well.
      (r.pronunciations || []).map((p) => `${p.accent}:${p.ipa}:${p.audioUrl || ''}`).join(','),
      (r.translations || []).map((t) => t.text).join('|'),
      (r.examples || []).length,
      (r.synonyms || []).length,
      (r.antonyms || []).length,
      (r.etymology || '').length,
      (r.etymologyChain || []).length,
      JSON.stringify(r.metadata?.etymologyUnavailable || []),
      // A later family source or the frequencies can add words or reorder them in the same groups.
      (r.wordFamily || []).map((g) => `${g.relation}:${g.items.length}:${g.items.slice(0, 3).map((i) => i.word).join(',')}`).join('|'),
      hasInflections(r.inflections) ? (r.inflections!.tables.length + r.inflections!.formOf.length) : 0,
      r.metadata?.pendingDefinitions ? 1 : 0,
      r.metadata?.pendingSenseNotes ? 1 : 0,
      r.metadata?.pendingTranslation ? 1 : 0,
      r.metadata?.pendingEtymology ? 1 : 0,
      r.metadata?.pendingPronunciation ? 1 : 0,
    ].join('#');
  }

  private sourceBucketKey(word: string): string {
    const k = foldLookupKey(word) || String(word || '').trim().toLowerCase();
    return `src-bucket:v2:${k}`;
  }

  private sourceEntryKey(source: string, word: string): string {
    return `${source}:${isCapitalised(word) ? word.trim() : foldLatinHeadword(word)}`;
  }

  private async loadWordBucket(bucketKey: string): Promise<WordSourceBucket> {
    const mem = this.wordBuckets.get(bucketKey);
    if (mem) return mem;
    const loading = this.bucketLoads.get(bucketKey);
    if (loading) return loading;
    const p = (async (): Promise<WordSourceBucket> => {
      const store = getLookupCache();
      if (store) {
        try {
          const saved = await store.get(bucketKey);
          const val = saved?.value as WordSourceBucket | undefined;
          if (val && val.v === 3 && val.sources && typeof val.sources === 'object') {
            this.wordBuckets.set(bucketKey, val);
            return val;
          }
        } catch {
          /* persistence optional */
        }
      }
      const fresh: WordSourceBucket = { v: 3, sources: {} };
      if (!this.wordBuckets.has(bucketKey)) this.wordBuckets.set(bucketKey, fresh);
      return this.wordBuckets.get(bucketKey)!;
    })().finally(() => {
      this.bucketLoads.delete(bucketKey);
    });
    this.bucketLoads.set(bucketKey, p);
    return p;
  }

  private persistWordBucket(bucketKey: string): void {
    const store = getLookupCache();
    if (!store) return;
    this.dirtyBuckets.add(bucketKey);
    if (this.bucketFlushScheduled) return;
    this.bucketFlushScheduled = true;
    const scheduleFlush = typeof queueMicrotask === 'function' ? queueMicrotask : (fn: () => void): void => void Promise.resolve().then(fn);
    scheduleFlush(() => {
      this.bucketFlushScheduled = false;
      const keys = Array.from(this.dirtyBuckets);
      this.dirtyBuckets.clear();
      for (const k of keys) {
        const bucket = this.wordBuckets.get(k);
        if (!bucket) continue;
        const snapshot: WordSourceBucket = { v: 3, sources: { ...bucket.sources } };
        const prev = this.bucketSaveChains.get(k) || Promise.resolve();
        const next = prev
          .then(() => Promise.resolve(store.set(k, snapshot, Date.now())))
          .catch((): undefined => undefined)
          .finally(() => {
            if (this.bucketSaveChains.get(k) === next) this.bucketSaveChains.delete(k);
          });
        this.bucketSaveChains.set(k, next);
      }
    });
  }

  private hasFreshSource(source: string, slotKey: string, bucketWord?: string, now = Date.now()): boolean {
    const bKey = this.sourceBucketKey(bucketWord || slotKey);
    const bucket = this.wordBuckets.get(bKey);
    if (!bucket) return false;
    const hit = bucket.sources[this.sourceEntryKey(source, slotKey)];
    if (!hit) return false;
    if (hit.status === 'ok') return now - hit.ts < PERSISTED_CACHE_TTL_MS;
    if (hit.status === 'empty') return now - hit.ts < this.sourceEmptyTtlMs;
    return false;
  }

  private async cachedSource<T>(
    source: string,
    word: string,
    fn: () => Promise<T>,
    useful: (data: T) => boolean,
    bucketWord?: string,
    onMiss?: () => void,
    fresh?: (data: T) => boolean,
  ): Promise<{ type: string; data?: T; error?: unknown; status: 'ok' | 'empty' | 'fail' | 'skip'; fromCache?: boolean }> {
    const bKey = this.sourceBucketKey(bucketWord || word);
    const key = this.sourceEntryKey(source, word);
    const bucket = this.wordBuckets.get(bKey) || await this.loadWordBucket(bKey);
    const now = Date.now();
    const hit = bucket.sources[key];
    if (hit) {
      if (hit.status === 'ok' && now - hit.ts < PERSISTED_CACHE_TTL_MS && (!fresh || fresh(hit.data as T))) {
        return { type: source, data: hit.data as T, status: 'ok', fromCache: true };
      }
      if (hit.status === 'empty' && now - hit.ts < this.sourceEmptyTtlMs) {
        return { type: source, data: hit.data as T, status: 'empty', fromCache: true };
      }
    }
    onMiss?.();
    try {
      const data = await fn();
      const status: 'ok' | 'empty' = useful(data) ? 'ok' : 'empty';
      if (!(data && typeof data === 'object' && (data as Record<string, unknown>)._noCache)) {
        bucket.sources[key] = { status, data, ts: Date.now() };
        this.persistWordBucket(bKey);
      }
      return { type: source, data, status };
    } catch (error) {
      // Never store failures in the cache so the next lookup retries immediately.
      return { type: source, error, status: 'fail' };
    }
  }

  /**
   * Dictionaries for one language with English glosses: Jisho (Japanese), OpenRussian
   * (Russian) and kaikki.org (any language it covers). Jisho and OpenRussian count as
   * primaries for the first paint; kaikki repeats Wiktionary and lands in a later update.
   *
   * An English lookup that English sources answer with nothing, or only with a surname
   * (Haus, Häuser), falls back to kaikki's all-language page and to the installed packs
   * of other languages once the English primaries have settled.
   */
  private queueLanguageSources(
    text: string,
    lang: string,
    ctx: {
      isSourceEnabled: (name: string) => boolean;
      primaryPromises: Promise<any>[];
      expectedSources: string[];
      pushCore: (p: Promise<any>) => Promise<any>;
      offlineReady: Promise<void>;
      hasLocalHits: () => boolean;
      bucketWord?: string;
      onMiss?: () => void;
    },
  ): void {
    const word = text.replace(/[\u200B-\u200D\uFEFF]/g, '').trim();
    if (!word || word.length > 48) return;
    const http = getHttp();
    const hasSenses = (d: SourceSenses) => d.definitions.length > 0;
    // The source cache folds case; kaikki pages do not (Haus and haus differ).
    const caseKey = word.replace(/\p{Lu}/gu, (c) => `^${c}`);
    const queue = (type: string, key: string, fn: () => Promise<SourceSenses>, primary: boolean) => {
      ctx.expectedSources.push(type);
      const p = ctx.pushCore(
        this.cachedSource(type, key, fn, hasSenses, ctx.bucketWord, ctx.onMiss).then((r) => ({ ...r, type })),
      );
      if (primary) ctx.primaryPromises.push(p);
    };

    for (const ed of EDITIONS) {
      if (!editionServes(ed, lang) || !ctx.isSourceEnabled(WIKTIONARY_EDITIONS[ed].source)) continue;
      // An English lookup has its own dictionaries; the Chinese senses join without holding them up.
      queue(`wikt-${ed}`, `${caseKey}@${lang}`, () => fetchWiktionaryEdition(http, word, ed, lang), lang !== 'en');
    }
    if (lang === 'ja' && ctx.isSourceEnabled('Jisho')) {
      queue('jisho', word, () => fetchJisho(http, word), true);
    }
    if (lang === 'ru' && ctx.isSourceEnabled('OpenRussian')) {
      queue('openRussian', word, () => fetchOpenRussian(http, word), true);
    }
    const kaikkiDir = kaikkiLanguage(lang);
    if (kaikkiDir) {
      if (ctx.isSourceEnabled('Kaikki')) {
        // Chinese entries on Kaikki may use zh, cmn (Mandarin), or lzh (Literary Chinese).
        const kaikkiLangs = lang === 'zh' ? new Set(['zh', 'cmn', 'lzh']) : new Set([lang]);
        queue('kaikki', `${caseKey}@${lang}`, () => fetchKaikki(http, word, kaikkiDir, { languages: kaikkiLangs }), false);
      }
      return;
    }
    if (lang !== 'en') return;

    const englishMiss = Promise.all([ctx.offlineReady, ...ctx.primaryPromises]).then(
      ([, ...results]) =>
        !ctx.hasLocalHits() &&
        !results.some(
          (r: any) =>
            r?.status === 'ok' &&
            (!r.data?.actualLanguage || r.data.actualLanguage === 'en') &&
            (r.data?.definitions || []).some((d: Definition) => !isNameOnlyGloss(d.meaning)),
        ),
    );
    // The fallbacks join the primaries: when English sources come back empty they are the
    // answer, so the first paint waits for them (within the usual cap). Otherwise they
    // settle at once and change nothing.
    const fallbacks: Promise<any>[] = [
      ctx.pushCore(
        englishMiss.then(async (miss) => {
          if (!miss) return { type: 'offlineFallback', data: [] as OfflineHit[] };
          const hits = await withTimeout(getLookupOffline()(word, undefined, 16), OFFLINE_BUDGET_MS, 'offline.lookup.any').catch(
            (): OfflineHit[] => [],
          );
          return { type: 'offlineFallback', data: hits.filter((h) => h.language !== 'en') };
        }),
      ),
    ];
    if (ctx.isSourceEnabled('Kaikki')) {
      fallbacks.push(
        ctx.pushCore(
          englishMiss.then((miss) =>
            miss
              ? this.cachedSource(
                  'kaikki',
                  `${caseKey}@*`,
                  () => fetchKaikki(http, word, KAIKKI_ALL_LANGUAGES, { languages: KAIKKI_FALLBACK_LANGUAGES }),
                  hasSenses,
                  ctx.bucketWord,
                  ctx.onMiss,
                ).then((r) => ({ ...r, type: 'kaikki' }))
              : { type: 'kaikki', status: 'skip' as const },
          ),
        ),
      );
    }
    ctx.primaryPromises.push(...fallbacks.map((p) => this.onHost(p, '')));
  }

  private absorbOfflineHits(
    definitions: Definition[],
    sources: string[],
    hits: OfflineHit[],
    cjk: boolean,
  ): void {
    for (const hit of hits) {
      const label =
        cjk && (hit.packId === 'cc-cedict' || /cedict/i.test(hit.packName || ''))
          ? 'CC-CEDICT'
          : hit.packName || 'Offline';
      // Decode legacy GCIDE `<entity/` short codes on read as well, so already-imported
      // Webster 1913 rows render cleanly without requiring a re-import.
      const decoded = decodeGcideEntities(hit.definition || '');
      const inline = extractInlineSenseNotes(decoded);
      const grammar = Array.from(new Set([...(hit.extra?.grammar || []), ...inline.grammar].filter(Boolean)));
      const labels = Array.from(new Set([...(hit.extra?.labels || []), ...inline.labels].filter(Boolean)));
      definitions.push({
        partOfSpeech: canonicalPos(hit.pos || 'definition'),
        meaning: inline.meaning || decoded,
        ...(grammar.length ? { grammar } : {}),
        ...(labels.length ? { labels } : {}),
        source: label,
        sources: [label],
      });
      if (!sources.includes(label)) sources.push(label);
    }
  }

  /**
   * Handle sentence translation with intelligent language detection and multiple translations
   */
  private async handleSentenceTranslationOptimized(
    text: string,
    targetLanguage: string,
    sourceLanguage: string,
    opts?: LookupOpts,
  ): Promise<DictionaryResult> {
    const sources: string[] = [];
    const translations: Translation[] = [];
    
    let actualTargetLanguage = this.resolveTargetLanguage(sourceLanguage, targetLanguage);
    const provider = opts?.translationProvider || 'auto';

    const translationPromises: Array<Promise<Translation | null>> = [];

    if (provider === 'auto') {
      translationPromises.push(this.translateWithProvider('google', text, actualTargetLanguage, sourceLanguage));
      translationPromises.push(this.translateWithProvider('mymemory', text, actualTargetLanguage, sourceLanguage));
      if (this.youdaoAppKey && this.youdaoAppSecret) {
        translationPromises.push(this.translateWithProvider('youdao', text, actualTargetLanguage, sourceLanguage));
      }
      if (this.deeplApiKey) {
        translationPromises.push(this.translateWithProvider('deepl', text, actualTargetLanguage, sourceLanguage));
      }
    } else {
      translationPromises.push(this.translateWithProvider(provider, text, actualTargetLanguage, sourceLanguage));
    }

    // The first engine to answer shows; the others get SENTENCE_GRACE_MS to join it, and any that
    // answer later arrive as an update. Before, the page waited for every engine, so one that never
    // answers (Google blocked) held the translation for its whole budget.
    const answers: Array<Translation | null | undefined> = translationPromises.map((): undefined => undefined);
    const settled = translationPromises.map((p, i) =>
      withBudget(p, 5500, [], 1, 'translation')
        .catch((): null => null)
        .then((v) => {
          answers[i] = v;
          return v;
        }),
    );
    await new Promise<void>((resolve) => {
      let left = settled.length;
      let grace: ReturnType<typeof setTimeout> | undefined;
      if (!left) resolve();
      for (const p of settled) {
        void p.then((v) => {
          left -= 1;
          if (!left) {
            clearTimeout(grace);
            resolve();
          } else if (v && !grace) grace = setTimeout(resolve, SENTENCE_GRACE_MS);
        });
      }
    });
    const collect = () => {
      translations.length = 0;
      sources.length = 0;
      for (const t of answers) {
        if (!t) continue;
        translations.push(t);
        sources.push(t.source || 'Translation API');
      }
    };
    collect();
    const late = answers.some((a) => a === undefined);

    if (!translations.length && provider !== 'auto') {
      const fallback = await this.getBestTranslation(text, actualTargetLanguage, sourceLanguage, 'auto');
      if (fallback) {
        translations.push(fallback);
        sources.push(fallback.source || 'Translation API');
      }
    }

    const result: DictionaryResult = {
      word: text,
      definitions: [{
        partOfSpeech: 'sentence',
        // i18n-ignore: saved as a sentence's definition in the notebook, and matched there
        meaning: `Translation from ${sourceLanguage.toUpperCase()} to ${actualTargetLanguage.toUpperCase()}`,
        source: 'Sentence'
      }],
      translations,
      examples: [],
      language: actualTargetLanguage,
      detectedLanguage: sourceLanguage,
      sources,
      metadata: {
        isSentence: true,
        sourceLanguage,
        targetLanguage: actualTargetLanguage,
        originalTargetLanguage: targetLanguage,
        translationProvider: provider,
      }
    };

    if (late && opts?.onUpdate) {
      void Promise.all(settled).then(() => {
        const more = answers.filter((t): t is Translation => !!t);
        if (more.length <= result.translations.length) return;
        opts.onUpdate!({ ...result, translations: more, sources: more.map((t) => t.source || 'Translation API') });
      });
    }
    return result;
  }

  /**
   * Aggregate data from multiple dictionary sources with parallel processing
   */
  private async aggregateDictionaryDataParallel(
    text: string,
    targetLanguage: string,
    sourceLanguage: string,
    enabledSources?: string[],
    holder?: LookupHolder,
    opts?: LookupOpts,
  ): Promise<DictionaryResult> {
    const sources: string[] = [];
    const definitions: Definition[] = [];
    let translations: Translation[] = [];
    let examples: string[] = [];
    let synonyms: string[] = [];
    let antonyms: string[] = [];
    let pronunciation: string | undefined;
    let pronunciations: Pronunciation[] = [];
    const sourceStatus: Record<string, string> = {};
    const expectedSources: string[] = [];
    const skipEtymology = !!opts?.skipEtymology;
    let etymology: string | undefined;
    let etymologyChain: EtymologyLink[] | undefined;
    let etymologyUnavailableSources: EtymologyUnavailable[] | undefined;
    let wikiFamily: WordFamilyGroup[] | undefined;
    let headGrammar: Record<string, string[]> | undefined;
    let entryLangs: EntryLanguage[] | undefined;
    let wikiActualLang = '';
    let freeDictActualLang = '';
    let offlineActualLang = '';
    let fallbackLang = '';
    let pendingEtymology = !skipEtymology;
    let pendingTranslation = true;
    // Only Free Dictionary and Wiktionary carry recordings; pendingPronunciation clears as soon as they settle.
    let pendingPronunciation = true;
    let pendingSenseNotes = false;
    const pronPromises: Promise<any>[] = [];

    // For Chinese/Japanese/Korean or mixed CJK+ASCII, prioritize translation over dictionary lookup
    const hasCJK = /[\u4e00-\u9fff\u3040-\u309f\u30a0-\u30ff\uac00-\ud7af]/.test(text);
    const isAsianLanguage = ['zh', 'ja', 'ko'].includes(sourceLanguage) || hasCJK;
    const corePromises: Promise<any>[] = [];
    const auxPromises: Promise<any>[] = [];
    const finished: any[] = [];
    const track = (p: Promise<any>) => {
      const wrapped = p.catch((error: unknown) => ({ type: 'timeout', error }));
      void wrapped.then((v) => {
        finished.push(v);
      });
      return wrapped;
    };
    const pushCore = (p: Promise<any>) => {
      const t = track(p);
      corePromises.push(t);
      return t;
    };
    const pushAux = (p: Promise<any>) => {
      const t = track(p);
      auxPromises.push(t);
      return t;
    };
    /** Free Dictionary and Wiktionary carry senses and IPA; the first paint waits for one of them. */
    const primaryPromises: Promise<any>[] = [];
    const bucketWord = text;
    await this.loadWordBucket(this.sourceBucketKey(bucketWord));
    let missCount = 0;
    const markMiss = () => {
      missCount += 1;
    };

    // Translation / Tatoeba must not hold the first paint (Google gtx often sits until timeout).
    const txProvider = opts?.translationProvider || 'auto';
    const txCaseKey = text.replace(/\p{Lu}/gu, (c) => `^${c}`);
    const translationPromise = pushAux(
      this.cachedSource(
        'translation',
        `${txProvider}:${sourceLanguage}->${targetLanguage}:${txCaseKey}`,
        async () => {
          const hit = await this.getBestTranslation(text, targetLanguage, sourceLanguage, txProvider);
          if (!hit) throw new DictionaryError('Translation failed', 'TRANSLATION_FAILED', true);
          return hit;
        },
        (d) => !!(d && d.text && d.text.trim()),
        bucketWord,
        markMiss,
      ).then((r) => {
        pendingTranslation = false;
        return { type: 'translation', data: r.data || null, error: r.error, status: r.status };
      }),
    );
    
    // Smart routing by script / language (minimize user config thrash):
    // - CJK/Asian: prefer Youdao + CC-CEDICT (+ translation); skip EN-only FreeDict/Datamuse
    // - Latin/English: Free Dictionary + Wiktionary + Datamuse; skip Chinese-only sources
    // Wiktionary still runs for CJK when enabled (etymology / bilingual lemmas).
    const isChinese = sourceLanguage === 'zh' || hasCJK;
    const preferCjkSources = isAsianLanguage || isChinese;
    const preferLatinSources = !preferCjkSources;
    // Sense frequencies load in parallel with the network sources.
    const usageOrder = sourceLanguage === 'en';
    const frequencyReady = usageOrder ? warmSenseFrequency() : null;

    // Offline packs (SQLite) overlap network APIs — do not wait 2s before FreeDict/Wiktionary.
    // Packs for the word's language answer first. A CJK word no pack of its language
    // knows falls through to the other CJK packs (学生 in JMdict when CC-CEDICT lacks it).
    // When a Latin guess is unconfirmed (preferEnglishEntry), also consult English packs if the
    // guessed language has no local pack hit so local Webster/WordNet senses are not missed.
    const offlineLang = preferCjkSources
      ? (['zh', 'ja', 'ko'].includes(sourceLanguage) ? sourceLanguage : 'zh')
      : sourceLanguage || 'en';
    const offlinePromise = (async () => {
      try {
        let offlineHits = await withTimeout(
          getLookupOffline()(text, offlineLang, 16),
          OFFLINE_BUDGET_MS,
          `offline.lookup.${offlineLang}`,
        );
        if (!offlineHits.length && preferCjkSources) {
          offlineHits = await withTimeout(getLookupOffline()(text, undefined, 16), OFFLINE_BUDGET_MS, 'offline.lookup');
        } else if (!offlineHits.length && opts?.preferEnglishEntry && offlineLang !== 'en') {
          offlineHits = await withTimeout(getLookupOffline()(text, 'en', 16), OFFLINE_BUDGET_MS, 'offline.lookup.en');
          if (offlineHits.length) offlineActualLang = 'en';
        }
        this.absorbOfflineHits(definitions, sources, offlineHits, preferCjkSources);
      } catch {
        /* offline optional */
      }
    })();

    if (preferCjkSources && (!enabledSources || enabledSources.includes('Youdao API') || enabledSources.includes('CC-CEDICT'))) {
      // Auto-use Youdao when credentials exist — don't require the toggle for CJK queries.
      const youdaoToggleOk = !enabledSources || enabledSources.includes('Youdao API');
      const youdaoSource = this.sources.find((s) => s.name === 'Youdao API');
      const youdaoAuto = !!(this.youdaoAppKey && this.youdaoAppSecret);
      if (youdaoToggleOk && youdaoAuto && (youdaoSource?.enabled !== false || !enabledSources)) {
        pushCore(
          this.cachedSource(
            'youdao',
            text,
            () => this.getYoudaoData(text, this.youdaoLang(sourceLanguage, 'auto'), 'en'),
            (d) => !!(d && (d.definitions?.length || d.translations?.length)),
            bucketWord,
            markMiss,
          ).then((r) => ({ ...r, type: 'youdao' })),
        );
      }

      // Optional in-memory CEDICT Map (legacy path)
      if (!enabledSources || enabledSources.includes('CC-CEDICT')) {
        const cedictDefs = this.getCcCedictData(text);
        if (cedictDefs.length > 0) {
          definitions.push(...cedictDefs);
          if (!sources.includes('CC-CEDICT')) sources.push('CC-CEDICT');
        }
      }
    }

    const langForDict = sourceLanguage || 'en';
    // A language the reader chose (the entry's language switch, or a set source language) gets
    // that language's senses and pronunciation only; the English dictionaries would mix in the
    // English word's.
    const chosenOther = !!opts?.sourceLanguage && opts.sourceLanguage !== 'auto' && langForDict !== 'en';
    const isSourceEnabled = (sourceName: string) => {
      if (enabledSources) return enabledSources.includes(sourceName);
      const s = this.sources.find(s => s.name === sourceName);
      return s ? s.enabled && s.isAvailable : false;
    };

    const lookupWord = preferLatinSources ? foldLatinHeadword(text) : text;

    // Local US IPA from CMUdict, used only when no online source has a transcription, and
    // Datamuse's pronunciation of a word CMUdict lacks, used only when CMUdict has nothing.
    let cmuIpa = '';
    let datamuseIpa = '';
    let datamuseHeadword = '';
    let datamusePos: string[] = [];
    let datamuseHints: Array<{ partOfSpeech: string; meaning: string }> = [];
    if (preferLatinSources && !hasCJK && !chosenOther) {
      pushCore(cmuIpaFor(lookupWord).then((ipa) => ({ type: 'cmu', data: ipa })));
    }

    // Free Dictionary + Datamuse: Latin/English path (CJK lemmas rarely have useful entries)
    if (preferLatinSources && !chosenOther && isSourceEnabled('Free Dictionary API')) {
      expectedSources.push('freeDictionary');
      const freeDictP = this.onHost(pushCore(
        this.cachedSource(
          'freeDictionary',
          lookupWord,
          () => this.getFreeDictionaryData(lookupWord, langForDict),
          (data) => (data.definitions?.length || 0) > 0 || !!(data.pronunciations && data.pronunciations.length) || !!data.pronunciation,
          bucketWord,
          markMiss,
        ).then((r) => ({ ...r, type: 'freeDictionary' })),
      ), FREE_DICTIONARY);
      primaryPromises.push(freeDictP);
      pronPromises.push(freeDictP);
    }

    // Late wikitext enrichment hook wired once `schedule` is created below.
    let applyLateWiktionary: ((enriched: any) => void) | null = null;
    let pendingLateWiktionary: any = null;

    // Wiktionary: always useful (defs + etymology). For CJK, still query when enabled.
    if (isSourceEnabled('Wiktionary')) {
      expectedSources.push('wiktionary');
      // en.wiktionary keys its answer by language: собака lives under `ru`, not `en`.
      const wikiLang = langForDict === 'auto' ? 'en' : langForDict;
      // A capitalised word goes as typed, so Wiktionary can put "May" the month before "may".
      // So does a title found as typed ("U.K.": Wiktionary has no "u.k.").
      const wikiWord = wikiLang === 'en' && !isCapitalised(text) && !this.typedTitles.has(text) ? lookupWord : text;
      const preferEnglish = !!opts?.preferEnglishEntry && wikiLang !== 'en';
      const wiktSlotKey =
        wikiLang === 'en' ? wikiWord : `${wikiWord}@${wikiLang}${preferEnglish ? '+en' : ''}${chosenOther ? '!' : ''}`;
      const wiktBucketKey = this.sourceBucketKey(bucketWord);
      const wiktEntryKey = this.sourceEntryKey('wiktionary', wiktSlotKey);
      const onWiktEnriched = (enriched: any) => {
        const bucket = this.wordBuckets.get(wiktBucketKey);
        if (bucket && enriched && !enriched._noCache) {
          bucket.sources[wiktEntryKey] = { status: 'ok', data: enriched, ts: Date.now() };
          this.persistWordBucket(wiktBucketKey);
        }
        if (applyLateWiktionary) applyLateWiktionary(enriched);
        else pendingLateWiktionary = enriched;
      };
      const wiktP = this.onHost(pushCore(
        this.cachedSource(
          'wiktionary',
          // One page answers every language, each from its own section: "i.e." in Italian is not
          // the English entry kept from a moment ago.
          wiktSlotKey,
          // A language picked on the language switch is shown as it is, never swapped for English.
          () => this.getWiktionaryData(wikiWord, wikiLang, preferEnglish, chosenOther, onWiktEnriched),
          (data) =>
            (data.definitions?.length || 0) > 0
            || !!data.pronunciation
            || !!(data.pronunciations && data.pronunciations.length)
            || !!(data.wordFamily && data.wordFamily.length),
          bucketWord,
          markMiss,
          // Self-heal pre-fix cached entries:
          // 1) lowercase words that fell back to a foreign language without checking capitalised Wiktionary (`sufi` -> `Sufi`)
          // 2) non-English entries cached before non-English IPA/audio extraction was added
          (data) => {
            if (data.actualLanguage && data.actualLanguage !== 'en' && !data.pronChecked && !(data.pronunciations && data.pronunciations.some((p: Pronunciation) => p.ipa))) {
              return false;
            }
            if (isCapitalised(wikiWord) || !/^\p{Ll}/u.test(wikiWord)) return true;
            if (data.capChecked) return true;
            if (data.actualLanguage && data.actualLanguage !== 'en' && !(data.languages || []).some((l) => l.code === 'en')) {
              return false;
            }
            return true;
          },
        ).then((r) => ({ ...r, type: 'wiktionary' })),
      ), WIKTIONARY);
      primaryPromises.push(wiktP);
      pronPromises.push(wiktP);
    }

    // kaikki.org paths are case-sensitive (Haus is German, haus is not): keep the
    // selection's spelling when this candidate is only its folded form.
    const selection = this.typedForm(opts?.originalSelection || '');
    const languageWord = selection && foldLookupKey(selection) === foldLookupKey(text) ? selection : text;
    this.queueLanguageSources(languageWord, langForDict, {
      isSourceEnabled,
      primaryPromises,
      expectedSources,
      pushCore,
      offlineReady: offlinePromise,
      hasLocalHits: () => definitions.some((d) => isLocalPackSource(d.source)),
      bucketWord,
      onMiss: markMiss,
    });

    // Grammatical forms arrive after the first paint; the page is shared with kaikki senses.
    let rawInflections: WordInflections | undefined;
    if (isSourceEnabled('Kaikki') && !/\s/.test(languageWord.trim())) {
      const formsKey = `${languageWord.replace(/\p{Lu}/gu, (c) => `^${c}`)}@${langForDict}`;
      auxPromises.push(
        this.cachedSource('inflections', formsKey, () => fetchInflections(getHttp(), languageWord, langForDict), (d) => !!d, bucketWord, markMiss)
          .then((r) => {
            if (r.data) rawInflections = r.data as WordInflections;
          })
          .catch((): undefined => undefined),
      );
    }
    // Derived and related words (plus structured sense notes for English) from the same
    // already-fetched Kaikki page (shared in-memory by fetchKaikkiPage, zero extra network calls).
    let kaikkiFamily: WordFamilyGroup[] | undefined;
    let kaikkiNotes: WikiPosSection[] | undefined;
    const kaikkiDir = kaikkiDirectory(langForDict);
    if (kaikkiDir && isSourceEnabled('Kaikki') && !/\s/.test(languageWord.trim())) {
      const familyKey = `${languageWord.replace(/\p{Lu}/gu, (c) => `^${c}`)}@${langForDict}`;
      auxPromises.push(
        this.cachedSource(
          'kaikkiFamily',
          familyKey,
          async () => familyFromKaikki(await fetchKaikkiPage(getHttp(), languageWord, kaikkiDir), languageWord, langForDict),
          (d) => Array.isArray(d) && d.length > 0,
          bucketWord,
          markMiss,
        )
          .then((r) => {
            if (Array.isArray(r.data) && r.data.length) kaikkiFamily = r.data as WordFamilyGroup[];
          })
          .catch((): undefined => undefined),
      );
      if (langForDict === 'en') {
        auxPromises.push(
          this.cachedSource(
            'kaikkiNotes',
            familyKey,
            async () => kaikkiSenseNotes(await fetchKaikkiPage(getHttp(), languageWord, kaikkiDir), 'en'),
            (d) => Array.isArray(d) && d.length > 0,
            bucketWord,
            markMiss,
          )
            .then((r) => {
              if (Array.isArray(r.data) && r.data.length) kaikkiNotes = r.data as WikiPosSection[];
            })
            .catch((): undefined => undefined),
        );
      }
    }
    // How common each derived and related word is, so "redundancy" leads and "redundantant" waits
    // under All: one Datamuse query for every word containing the stem.
    let familyFrequencies: FamilyFrequencies | null = null;
    const stem = langForDict === 'en' && isSourceEnabled('Datamuse') ? familyStem(languageWord) : '';
    if (stem) {
      auxPromises.push(
        this.cachedSource(
          'familyFrequency',
          stem,
          async () => {
            try {
              return await fetchFamilyFrequencies(getHttp(), languageWord);
            } catch (err) {
              if (err instanceof DictionaryError && err.code === 'HTTP_404') return null;
              throw err;
            }
          },
          (d) => !!d,
          undefined,
          markMiss,
        )
          .then((r) => {
            if (r.data) familyFrequencies = r.data as FamilyFrequencies;
          })
          .catch((): undefined => undefined),
      );
    }
    // How common each phrase with the word is, so "give up" leads and "give dap" waits under All.
    let phraseFrequencies: PhraseFrequencies | null = null;
    if (stem && !/\s/.test(languageWord.trim())) {
      auxPromises.push(
        this.cachedSource('phraseFrequency', languageWord, () => fetchPhraseFrequencies(getHttp(), languageWord), (d) => !!d, bucketWord, markMiss)
          .then((r) => {
            if (r.data) phraseFrequencies = r.data as PhraseFrequencies;
          })
          .catch((): undefined => undefined),
      );
    }

    if (preferLatinSources && !hasCJK && !chosenOther && isSourceEnabled('Datamuse')) {
      expectedSources.push('datamuse');
      pushCore(
        this.cachedSource(
          'datamuse',
          lookupWord,
          () => this.getDatamuseData(lookupWord),
          (data) => (data.definitions?.length || 0) > 0 || (data.synonyms?.length || 0) > 0 || !!data.ipa,
          bucketWord,
          markMiss,
        ).then((r) => ({ ...r, type: 'datamuse' })),
      );
    }

    if (isSourceEnabled('Tatoeba')) {
      // Examples pair with the reader's native side (en→zh), not the Translation tab's
      // "To" pick — otherwise a one-off Japanese translation leaks into every lexicon.
      const tatoebaTarget = this.defaultTargetForSource(sourceLanguage);
      pushAux(
        this.cachedSource(
          'tatoeba',
          `${text}@${sourceLanguage}->${tatoebaTarget}`,
          () => this.getTatoebaExamples(text, sourceLanguage, tatoebaTarget),
          (d) => Array.isArray(d) && d.length > 0,
          bucketWord,
          markMiss,
        ).then((r) => ({ ...r, type: 'tatoeba' })),
      );
    }

    // English-centric premium APIs
    const allowEnglishPremium = preferLatinSources || sourceLanguage === 'en';
    if (allowEnglishPremium) {
      if (isSourceEnabled('Oxford Dictionary API') && this.oxfordAppId && this.oxfordAppKey) {
        pushCore(
          this.cachedSource(
            'oxford',
            text,
            () => this.getOxfordData(text),
            (d) => !!(d && d.definitions?.length),
            bucketWord,
            markMiss,
          ).then((r) => ({ ...r, type: 'oxford' })),
        );
      }

      if (isSourceEnabled('WordsAPI') && this.wordsApiKey) {
        pushCore(
          this.cachedSource(
            'wordsApi',
            text,
            () => this.getWordsApiData(text),
            (d) => !!(d && d.definitions?.length),
            bucketWord,
            markMiss,
          ).then((r) => ({ ...r, type: 'wordsApi' })),
        );
      }

      if (isSourceEnabled('Collins Dictionary API') && this.collinsApiKey && this.collinsApiHost) {
        pushCore(
          this.cachedSource(
            'collins',
            text,
            () => this.getCollinsData(text),
            (d) => !!(d && d.definitions?.length),
            bucketWord,
            markMiss,
          ).then((r) => ({ ...r, type: 'collins' })),
        );
      }
    }

    await offlinePromise;
    // What the dictionaries the first paint waits for have brought so far (anySenses below).
    const primaryResults: any[] = [];
    let remainingPrimary = primaryPromises.length;
    let remainingRealPrimary = primaryPromises.filter((p) => this.primaryHosts.get(p) !== '').length;
    let onAllPrimariesSettled: (() => void) | null = null;
    for (const p of primaryPromises) {
      const isReal = this.primaryHosts.get(p) !== '';
      void p
        .then((v) => primaryResults.push(v))
        .finally(() => {
          remainingPrimary -= 1;
          if (isReal) remainingRealPrimary -= 1;
          if (remainingPrimary === 0) onAllPrimariesSettled?.();
        });
    }
    const hasLocal = definitions.some((d) => isLocalPackSource(d.source));
    const coreWait = () => (hasLocal ? CORE_WAIT_WITH_LOCAL_MS : budgetMs(CORE_WAIT_WITHOUT_LOCAL_MS, [FREE_DICTIONARY, WIKTIONARY]));
    if (corePromises.length) {
      await this.waitForFirstPaint(corePromises, primaryPromises, hasLocal ? CORE_WAIT_WITH_LOCAL_MS : 0, coreWait);
    }
    // A first paint without a single sense reads as "no definitions", and the lookup then moves on
    // to the lemma and to spelling suggestions. While the dictionaries have not answered (a slow
    // connection), there is nothing to paint yet: wait for them, two more of their round trips
    // (a hung request's backup goes out after one). A dictionary host that answers nothing at all
    // must not hold a word it does not know until the lookup's deadline: with Wiktionary down,
    // "qwzxv" would end as "Lookup timed out" after twelve seconds instead of no definitions.
    // Only the dictionaries' senses count. Datamuse often answers before them on a slow
    // connection, and its WordNet glosses painted alone open the word without the dictionaries'
    // senses, which then come only as an update (a test's "cat" opened as "A spiteful woman
    // gossip."). So does a Wiktionary edition in another language, which joins an English
    // lookup without holding it up.
    const anySenses = () =>
      definitions.length > 0 ||
      primaryResults.some((v: any) => v && !v.error && ((v.data?.definitions?.length || 0) > 0 || (v.type === 'offlineFallback' && v.data?.length > 0)));
    if (!hasLocal && remainingRealPrimary > 0 && !anySenses() && !connectionSilent()) {
      // It ends at once when the connection turns out to be silent: nothing it waits for is coming.
      await this.waitForFirstPaint(primaryPromises, primaryPromises, 0, () => (connectionSilent() ? 0 : budgetMs(CORE_WAIT_WITHOUT_LOCAL_MS, [FREE_DICTIONARY, WIKTIONARY], 2)));
    }
    if (frequencyReady && anySenses()) {
      await withTimeout(frequencyReady, 1200, 'sense-frequency').catch((): undefined => undefined);
    }

    const absorbed = new Set<unknown>();

    const ingest = (item: any) => {
      if (!item) return;
      if (item.status) sourceStatus[item.type] = item.status;
      if (item.error && !item.data) return;
      const { type, data } = item;
      switch (type) {
        case 'translation':
          if (data) {
            translations.push(data);
            sources.push(data.source || 'Translation API');
          }
          break;
        case 'freeDictionary':
          if (typeof data?.actualLanguage === 'string' && data.actualLanguage) {
            freeDictActualLang = data.actualLanguage;
          }
          if (data?.pronunciations?.length) {
            pronunciations = mergePronunciations(pronunciations, data.pronunciations);
          }
          if (data?.definitions?.length > 0) {
            definitions.push(
              ...data.definitions.map((d: Definition, i: number) => ({ ...d, senseOrder: 4000 + i })),
            );
            examples.push(...(data.examples || []));
            synonyms.push(...(data.synonyms || []));
            antonyms.push(...(data.antonyms || []));
            sources.push('Free Dictionary API');
          }
          pronunciation = formatPronunciationLine(pronunciations) || pronunciation || data?.pronunciation;
          break;
        case 'wiktionary':
          pendingSenseNotes = Boolean(data?._wikitextPending);
          if (data?.pronunciations?.length) {
            pronunciations = mergePronunciations(pronunciations, data.pronunciations);
          }
          if (data?.wordFamily?.length) {
            wikiFamily = mergeWordFamilyGroups(wikiFamily, data.wordFamily);
          }
          if (data?.headGrammar) headGrammar = mergeHeadGrammar(headGrammar, data.headGrammar);
          if (data?.languages) entryLangs = data.languages;
          if (typeof data?.actualLanguage === 'string' && data.actualLanguage) wikiActualLang = data.actualLanguage;
          if (data && data.definitions && data.definitions.length > 0) {
            // Do NOT pre-filter identical meanings against Free Dictionary: mergeSimilarDefinitions
            // deduplicates them while preserving Wiktionary's grammar/labels/collocations.
            const newDefinitions = data.definitions.map((d: Definition, i: number) => ({ ...d, source: 'Wiktionary', senseOrder: 3000 + i }));
            definitions.push(...newDefinitions);
            try {
              const exampleSnippets: string[] = [];
              for (const def of data.definitions) {
                if (Array.isArray(def.examples)) exampleSnippets.push(...def.examples);
              }
              if (exampleSnippets.length > 0) examples.push(...exampleSnippets);
            } catch { /* ignore */ }
            // Multi-source etymology (Wiktionary wikitext, Etymonline, Youdao)
            // replaces this. Keep the gloss snippet only when that pass is skipped.
            if (data.etymology && skipEtymology) etymology = data.etymology;
            sources.push('Wiktionary');
          }
          pronunciation = formatPronunciationLine(pronunciations) || pronunciation || data?.pronunciation;
          break;
        case 'datamuse': {
          if (typeof data?.ipa === 'string') datamuseIpa = data.ipa;
          const dmDiffLemma =
            typeof data?.defHeadword === 'string' &&
            !!data.defHeadword.trim() &&
            data.defHeadword.trim().toLocaleLowerCase() !== text.toLocaleLowerCase();
          if (dmDiffLemma && !datamuseHeadword) datamuseHeadword = data.defHeadword;
          if (!dmDiffLemma) {
            if (Array.isArray(data?.posOrder) && data.posOrder.length) datamusePos = data.posOrder;
            if (Array.isArray(data?.rankedHints) && data.rankedHints.length) {
              datamuseHints = data.rankedHints;
            } else if (Array.isArray(data?.definitions) && data.definitions.length) {
              // Backfill rankedHints from older cached Datamuse entries that predate the field.
              datamuseHints = data.definitions
                .filter((d: Definition) => !d.properNoun && d.meaning)
                .map((d: Definition) => ({ partOfSpeech: d.partOfSpeech, meaning: d.meaning }));
            }
            if (data && data.definitions?.length > 0) {
              definitions.push(
                ...data.definitions.map((d: Definition, i: number) => ({ ...d, senseOrder: 6000 + i })),
              );
            }
          }
          if (data && data.synonyms?.length > 0) {
            synonyms.push(...data.synonyms);
          }
          if (data && ((!dmDiffLemma && data.definitions?.length > 0) || data.synonyms?.length > 0)) {
            sources.push('Datamuse');
          }
          break;
        }
        case 'cmu':
          if (typeof data === 'string') cmuIpa = data;
          break;
        case 'jisho':
        case 'openRussian':
        case 'kaikki':
        case 'wikt-zh':
        case 'wikt-ru':
        case 'wikt-ja': {
          const senses = data as SourceSenses | undefined;
          if (senses?.pronunciations?.length) {
            pronunciations = mergePronunciations(pronunciations, senses.pronunciations);
          }
          if (senses?.headGrammar) headGrammar = mergeHeadGrammar(headGrammar, senses.headGrammar);
          if (senses?.definitions?.length) {
            definitions.push(...(senses.definitions as Definition[]));
            examples.push(...senses.examples);
            sources.push(LANGUAGE_SOURCE_LABELS[type]);
            if (type === 'kaikki' && senses.languages?.length) {
              const normLang = (l: { code: string; name: string }) =>
                l.code === 'cmn' ? { code: 'zh', name: 'Chinese' } : l;
              const normalized = senses.languages.map(normLang);
              const firstLang = normalized[0];
              if (!fallbackLang && firstLang.code !== 'en') fallbackLang = firstLang.code;
              if (!entryLangs) {
                entryLangs = normalized.map((l, idx) => ({ code: l.code, name: l.name, ...(idx === 0 ? { current: true } : {}) }));
              } else {
                for (const l of normalized) {
                  if (!entryLangs.some((e) => e.code === l.code)) {
                    entryLangs = [...entryLangs, { code: l.code, name: l.name }];
                  }
                }
              }
            }
          }
          break;
        }
        case 'offlineFallback':
          if (Array.isArray(data) && data.length) {
            this.absorbOfflineHits(definitions, sources, data, false);
            if (!fallbackLang) {
              const lang = String((data as OfflineHit[]).find((h) => h.language && h.language !== 'en')?.language || '');
              if (lang) fallbackLang = lang;
            }
          }
          break;
        case 'tatoeba':
          if (data && data.length > 0) {
            examples.push(...data);
            sources.push('Tatoeba');
          }
          break;
        case 'oxford':
          if (data) {
            if (data.definitions?.length) {
              definitions.unshift(...data.definitions.map((d: Definition, i: number) => ({ ...d, senseOrder: 100 + i })));
            }
            if (!pronunciation && data.pronunciation) pronunciation = data.pronunciation;
            if (!etymology && data.etymology && skipEtymology) etymology = data.etymology;
            sources.push('Oxford Dictionary API');
          }
          break;
        case 'youdao':
          if (data) {
            if (data.definitions?.length) definitions.push(...data.definitions);
            if (data.translations?.length) translations.push(...data.translations);
            if (!pronunciation && data.pronunciation) pronunciation = data.pronunciation;
            sources.push('Youdao API');
          }
          break;
        case 'wordsApi':
          if (data) {
            if (data.definitions?.length) {
              definitions.push(...data.definitions.map((d: Definition, i: number) => ({ ...d, senseOrder: 500 + i })));
            }
            if (data.synonyms?.length) synonyms.push(...data.synonyms);
            if (data.antonyms?.length) antonyms.push(...data.antonyms);
            if (!pronunciation && data.pronunciation) pronunciation = data.pronunciation;
            sources.push('WordsAPI');
          }
          break;
        case 'collins':
          if (data) {
            if (data.definitions?.length) {
              definitions.push(...data.definitions.map((d: Definition, i: number) => ({ ...d, senseOrder: 300 + i })));
            }
            if (data.examples?.length) examples.push(...data.examples);
            sources.push('Collins Dictionary API');
          }
          break;
        default:
          break;
      }
    };

    // What the local packs gave before any source answered; every rebuild starts from it.
    let base: { definitions: Definition[]; sources: string[] } | null = null;
    const ingested: any[] = [];
    let ipaTopUp: Pronunciation[] = [];
    /**
     * Folds in the answers that came in since the last call. The entry is rebuilt from every
     * answer in a fixed order of sources, not in the order they arrived: which senses survive the
     * merge of near-duplicates depends on that order, and a slow connection reorders the arrivals.
     */
    const drain = () => {
      if (!base) base = { definitions: [...definitions], sources: [...sources] };
      const fresh = finished.filter((item) => !absorbed.has(item));
      if (!fresh.length) return;
      for (const item of fresh) {
        absorbed.add(item);
        ingested.push(item);
      }
      definitions.length = 0;
      definitions.push(...base.definitions);
      sources.length = 0;
      sources.push(...base.sources);
      translations = [];
      examples = [];
      synonyms = [];
      antonyms = [];
      pronunciation = undefined;
      pronunciations = [];
      for (const k of Object.keys(sourceStatus)) delete sourceStatus[k];
      wikiFamily = undefined;
      headGrammar = undefined;
      entryLangs = undefined;
      wikiActualLang = '';
      freeDictActualLang = '';
      fallbackLang = '';
      cmuIpa = '';
      datamuseIpa = '';
      datamuseHeadword = '';
      datamusePos = [];
      datamuseHints = [];
      if (skipEtymology) etymology = undefined;
      const rank = (item: any) => {
        const at = SOURCE_ORDER.indexOf(String(item?.type || ''));
        return at < 0 ? SOURCE_ORDER.length : at;
      };
      ingested
        .map((item, i) => ({ item, i }))
        .sort((a, b) => rank(a.item) - rank(b.item) || a.i - b.i)
        .forEach(({ item }) => ingest(item));
      if (ipaTopUp.length) pronunciations = mergePronunciations(pronunciations, ipaTopUp);
    };

    const buildResult = (): DictionaryResult => {
      const defSeen = new Set<string>();
      const uniqueDefinitions: Definition[] = [];
      // The entry shown (the language row's current one, "Haus" in German), else the resolved/detected language.
      // When an unconfirmed foreign guess (preferEnglishEntry) only has English-source senses so far
      // (Free Dictionary / Datamuse / English offline pack) before Wiktionary answers, treat the
      // interim entry as English so we never flash a bogus single-language chip like "Romanian".
      const englishOnlyInterim =
        !!opts?.preferEnglishEntry &&
        !entryLangs?.length &&
        !wikiActualLang &&
        !fallbackLang &&
        definitions.length > 0 &&
        (freeDictActualLang === 'en' ||
          offlineActualLang === 'en' ||
          definitions.some((d) => d.source === 'Datamuse' || d.source === 'Free Dictionary API'));
      const entryCode =
        entryLangs?.find((l) => l.current)?.code ||
        wikiActualLang ||
        fallbackLang ||
        (englishOnlyInterim ? 'en' : '') ||
        (entryLangs?.length === 1 ? entryLangs[0].code : sourceLanguage);
      const englishEntry = !entryCode || /^en(?:-|$)/i.test(entryCode);
      for (const d of definitions) {
        // Wiktionary's group headings ("Meanings relating to a wind instrument.",
        // "Scientific and alchemical senses.") are structural headings, not definitions.
        if (isUmbrellaHeadingGloss(d.meaning || '')) continue;
        // An English word's senses in one style, whichever dictionary wrote them (sense-text.ts).
        // A foreign word's English glosses stay as written ("dog"), as bilingual dictionaries print them.
        // A Chinese Wiktionary page still waiting for a definition says so in place of one.
        if (/\{\{rfdef\}\}|需要翻[譯译]為?[漢汉]語|需要翻译为汉语/.test(String(d.meaning || ''))) continue;
        // Chinese and Japanese glosses only lose the space after full-width punctuation.
        const tidy = (englishEntry && !isGlossSource(d)) || /[぀-ヿ㐀-鿿]/.test(String(d.meaning || ''));
        const meaning = tidy ? tidySenseHtml(d.meaning || '') : d.meaning || '';
        const key = `${(d.partOfSpeech || '').toLowerCase()}|${meaning.toLowerCase()}|${(d.source || '').toLowerCase()}`;
        if (!defSeen.has(key)) {
          defSeen.add(key);
          uniqueDefinitions.push(meaning === d.meaning ? d : { ...d, meaning });
        }
      }
      // Strip leaked base-lemma senses BEFORE cross-source merge so FreeDict's base-lemma glosses
      // cannot fuse into Wiktionary/Datamuse rows or steal ownSense provenance.
      const strippedDefs = englishEntry
        ? stripCrossLemmaSenses(text, uniqueDefinitions, isFormOfSense)
        : uniqueDefinitions;
      const readingOrder = sortDefinitionsByReadingOrder(
        mergeSimilarDefinitions(strippedDefs) as Definition[],
      ) as Definition[];
      // Apply Kaikki structured notes BEFORE frequency ordering so alignSenseNotes runs in
      // page order and senseStatusTier sees Kaikki's archaic/obsolete/slang/domain tags.
      let effectiveHeadGrammar = headGrammar ? cloneHeadGrammar(headGrammar) : undefined;
      let notedDefinitions = readingOrder;
      if (englishEntry && notedDefinitions.length && kaikkiNotes?.length) {
        const applied = applyKaikkiNotesToDefs(notedDefinitions, kaikkiNotes, effectiveHeadGrammar);
        notedDefinitions = applied.definitions;
        effectiveHeadGrammar = applied.headGrammar;
      }
      const orderOpts = englishEntry
        ? (datamusePos.length || datamuseHints.length
            ? { preferredPosOrder: datamusePos, rankedHints: datamuseHints }
            : undefined)
        : { statusOnly: true };
      const ordered = formOfSensesLast(
        orderSensesByFrequency(text, notedDefinitions, orderOpts),
        isFormOfSense,
      );
      // Enrich English senses with the universal offline WordNet 3.1 grammar baseline.
      let enrichedDefinitions = ordered;
      if (englishEntry && enrichedDefinitions.length) {
        const wnGram = wordnetGrammarFor(text, enrichedDefinitions);
        enrichedDefinitions = enrichedDefinitions.map((d, idx) => {
          const add = wnGram.senses[idx];
          if (!add?.length) return d;
          const merged = [...(d.grammar || [])];
          for (const g of add) {
            if (!merged.some((x) => x.toLowerCase() === g.toLowerCase())) merged.push(g);
          }
          return { ...d, grammar: merged };
        });
        for (const [pos, codes] of Object.entries(wnGram.head)) {
          if (!codes.length) continue;
          if (!effectiveHeadGrammar) effectiveHeadGrammar = {};
          if (!effectiveHeadGrammar[pos]?.length) effectiveHeadGrammar[pos] = [...codes];
        }
      }
      // An example sentence shows once, under the first sense that has it ("A burst pipe flooded
      // my bathroom." came with both the sense and its sub-sense), and examples already shown as
      // collocations on that sense are stripped so they never render twice.
      const shownExamples = new Set<string>();
      const mergedDefinitions = enrichedDefinitions.map((d) => {
        if (!d.examples?.length) return d;
        const withoutColl = stripCollocationExamples(d.examples, d.collocations) || [];
        const deduped = (dedupeExamples(withoutColl) || []).filter((e) => {
          const k = exampleKey(e);
          if (!k || shownExamples.has(k)) return false;
          shownExamples.add(k);
          return true;
        });
        const same = deduped.length === d.examples.length && deduped.every((e, idx) => e === d.examples![idx]);
        return same ? d : { ...d, examples: deduped.length ? deduped : undefined };
      });
      const allCollocations = mergedDefinitions.flatMap((d) => d.collocations || []);

      const transMap = new Map<string, Translation>();
      for (const t of translations) {
        if (!t) continue;
        const src = (t.source || 'translation api').trim().toLowerCase();
        const key = `${src}|${(t.text || '').trim()}`;
        if (!transMap.has(key)) transMap.set(key, t);
      }
      const uniqueTranslations = Array.from(transMap.values());

      const normalizeExample = (s: string) => (s || '')
        .replace(/[“”]/g, '"')
        .replace(/[‘’]/g, "'")
        .replace(/^"|"$/g, '')
        .trim();
      const exSet = new Set<string>();
      const uniqueExamples: string[] = [];
      for (const ex of examples) {
        if (allCollocations.length && isExampleCoveredByCollocations(ex, allCollocations)) continue;
        const n = tidyExample(normalizeExample(ex));
        const k = exampleKey(n);
        if (n && k && !exSet.has(k)) { exSet.add(k); uniqueExamples.push(n); }
      }

      const uniqueSynonyms = Array.from(new Set(synonyms.map((s) => (s || '').trim()).filter(Boolean)));
      const uniqueAntonyms = Array.from(new Set(antonyms.map((s) => (s || '').trim()).filter(Boolean)));
      const uniqueSources = Array.from(new Set(sources.map((s) => (s || '').trim())));
      const surfaceForm = this.displayHeadword(this.typedForm(opts?.originalSelection || text)) || text;
      const headword = surfaceForm;
      const fallbackIpa =
        entryCode !== 'en' || pronunciations.some((p) => p.ipa)
          ? undefined
          : cmuIpa
            ? [{ ipa: cmuIpa, accent: 'us' as const, source: 'CMUdict' }]
            : datamuseIpa
              ? [{ ipa: datamuseIpa, accent: 'us' as const, source: 'Datamuse' }]
              : undefined;
      const ipaList = tidyPronunciations(mergePronunciations(pronunciations, fallbackIpa), entryCode);
      const ipaLine = formatPronunciationLine(ipaList) || pronunciation;
      const wordFamily = rankFamilyByFrequency(mergeWordFamilyGroupsFor(
        headword,
        wikiFamily,
        kaikkiFamily,
        familyFromEtymologyChain(etymologyChain, headword),
        buildWordFamily({
          surface: headword,
          language: entryCode,
          definitions: mergedDefinitions,
        }),
      ), familyFrequencies, phraseFrequencies);
      return {
        word: headword,
        pronunciation: ipaLine,
        pronunciations: ipaList.length ? ipaList : undefined,
        definitions: mergedDefinitions.length > 0 ? mergedDefinitions : [{
          partOfSpeech: 'unknown',
          // i18n-ignore: a sentinel other code matches; lookupNoticeText() shows it translated
          meaning: 'No definition available.',
          source: 'Fallback',
        }],
        translations: uniqueTranslations,
        examples: uniqueExamples,
        synonyms: uniqueSynonyms.length > 0 ? uniqueSynonyms : undefined,
        antonyms: uniqueAntonyms.length > 0 ? uniqueAntonyms : undefined,
        etymology,
        etymologyChain,
        wordFamily: wordFamily.length ? wordFamily : undefined,
        inflections: selectInflections(
          rawInflections,
          mergedDefinitions.filter((d) => d.source !== 'Fallback').map((d) => canonicalPos(d.partOfSpeech)),
        ),
        language: targetLanguage,
        detectedLanguage: entryCode || sourceLanguage,
        ...(effectiveHeadGrammar && Object.keys(effectiveHeadGrammar).length ? { headGrammar: effectiveHeadGrammar } : {}),
        ...(entryLanguagesShown(entryLangs, entryCode || sourceLanguage, mergedDefinitions.length > 0)
          ? { languages: entryLanguagesShown(entryLangs, entryCode || sourceLanguage, true) }
          : {}),
        sources: uniqueSources,
        metadata: {
          queriedAs: opts?.originalSelection || text,
          originalSelection: opts?.originalSelection || text,
          sourceStatus: { ...sourceStatus },
          expectedSources: [...expectedSources],
          pendingDefinitions: remainingPrimary > 0 && mergedDefinitions.length === 0,
          ...(pendingSenseNotes ? { pendingSenseNotes: true } : {}),
          ...(englishEntry && (datamusePos.length || datamuseHints.length)
            ? { orderOpts: { preferredPosOrder: datamusePos, rankedHints: datamuseHints } }
            : {}),
          pendingEtymology,
          etymologyUnavailable: etymologyUnavailableSources,
          pendingTranslation,
          pendingPronunciation,
          ...(datamuseHeadword ? { datamuseHeadword } : {}),
          translationProvider: opts?.translationProvider || 'auto',
        },
      };
    };

    drain();
    const result = buildResult();
    if (holder) holder.current = result;

    // Everything that lands after the first paint goes out as it arrives, coalesced,
    // instead of waiting for the slowest piece (translation engines, etymology hosts).
    const hasInitialDefs = this.hasRealDefinitions(result);
    if (!skipEtymology && !hasInitialDefs && remainingRealPrimary === 0) {
      pendingEtymology = false;
      result.metadata = { ...(result.metadata || {}), pendingEtymology: false };
    }
    let lastSent = this.updateSignature(result);
    let flushTimer: ReturnType<typeof setTimeout> | null = null;
    let etymologyStarted = false;
    let startEtymology: (() => Promise<void>) | null = null;
    const flush = () => {
      if (flushTimer) {
        clearTimeout(flushTimer);
        flushTimer = null;
      }
      drain();
      const next = buildResult();
      // Never flash a Fallback "No definition available." update while primary sources are still in flight.
      if (remainingPrimary > 0 && !this.hasRealDefinitions(next)) return;
      if (!skipEtymology && !etymologyStarted && this.hasRealDefinitions(next) && startEtymology) {
        pendingEtymology = true;
        next.metadata = { ...(next.metadata || {}), pendingEtymology: true };
        void startEtymology();
      }
      const sig = this.updateSignature(next);
      if (sig === lastSent) return;
      lastSent = sig;
      if (holder) holder.current = next;
      opts?.onUpdate?.(next);
    };
    const schedule = () => {
      if (!flushTimer) flushTimer = setTimeout(() => flush(), UPDATE_COALESCE_MS);
    };
    if (frequencyReady) void frequencyReady.then(() => schedule()).catch((): undefined => undefined);
    onAllPrimariesSettled = () => {
      if (!this.hasRealDefinitions(holder?.current || result)) schedule();
    };
    applyLateWiktionary = (enriched: any) => {
      for (let i = finished.length - 1; i >= 0; i--) {
        if (finished[i]?.type === 'wiktionary') finished.splice(i, 1);
      }
      for (let i = ingested.length - 1; i >= 0; i--) {
        if (ingested[i]?.type === 'wiktionary') ingested.splice(i, 1);
      }
      finished.push({ type: 'wiktionary', data: enriched, status: 'ok' });
      schedule();
    };
    if (pendingLateWiktionary) {
      const ready = pendingLateWiktionary;
      pendingLateWiktionary = null;
      applyLateWiktionary(ready);
    }

    // Decouple pronunciation readiness from slow non-audio sources (Datamuse, Tatoeba, Kaikki) and
    // from the secondary IPA top-up round: once Free Dictionary and Wiktionary have answered,
    // any human recording for this word is already known (unless a distinct folded headword needs checking).
    const pronDone = Promise.allSettled(pronPromises)
      .then(async () => {
        drain();
        const hasAudio = pronunciations.some((p) => !!p.audioUrl);
        const ipaWord = foldLatinHeadword(text);
        if (!hasAudio && preferLatinSources && !chosenOther && ipaWord && ipaWord !== lookupWord) {
          const lemmaPhon = await this.cachedSource(
            'freeDictionary',
            ipaWord,
            () => this.getFreeDictionaryData(ipaWord, 'en'),
            () => true,
            bucketWord,
            markMiss,
          )
            .then((r) => (r.data || {}) as { pronunciations?: Pronunciation[]; pronunciation?: string })
            .catch((): { pronunciations?: Pronunciation[]; pronunciation?: string } => ({}));
          if (lemmaPhon.pronunciations?.length) {
            ipaTopUp = mergePronunciations(ipaTopUp, lemmaPhon.pronunciations);
            pronunciations = mergePronunciations(pronunciations, ipaTopUp);
          }
        }
      })
      .catch((): undefined => undefined)
      .finally(() => {
        pendingPronunciation = false;
        schedule();
      });

    const coreDone = Promise.allSettled(corePromises).then(async () => {
      drain();
      if (!preferLatinSources || chosenOther) return;
      const ipaWord = foldLatinHeadword(text);
      const haveUsUk =
        pronunciations.some((p) => p.accent === 'us' && p.ipa) && pronunciations.some((p) => p.accent === 'uk' && p.ipa);
      if (!ipaWord || haveUsUk) return;
      // US/UK IPA top-up for forms whose entry lacks an accent label; never delays playback.
      const [lemmaPhon, wikiIpa] = await Promise.all([
        ipaWord !== lookupWord
          ? this.cachedSource('freeDictionary', ipaWord, () => this.getFreeDictionaryData(ipaWord, 'en'), () => true, bucketWord, markMiss)
              .then((r) => (r.data || {}) as { pronunciations?: Pronunciation[]; pronunciation?: string })
          : Promise.resolve({} as { pronunciations?: Pronunciation[]; pronunciation?: string }),
        withBudget(this.getWiktionaryIpa(ipaWord), IPA_BUDGET_MS * 2, WIKTIONARY, 1, 'wiki.ipa').catch((): Pronunciation[] => []),
      ]);
      ipaTopUp = mergePronunciations(
        ipaTopUp,
        lemmaPhon.pronunciations,
        !lemmaPhon.pronunciations?.length && lemmaPhon.pronunciation && !/US\s|UK\s/.test(lemmaPhon.pronunciation)
          ? [{ ipa: lemmaPhon.pronunciation, accent: 'other', source: 'Free Dictionary API' }]
          : undefined,
        wikiIpa,
      );
      pronunciations = mergePronunciations(pronunciations, ipaTopUp);
    }).catch((): undefined => undefined);

    for (const p of corePromises) void p.then(schedule);
    void pronDone;
    void coreDone.then(() => {
      pendingPronunciation = false;
      schedule();
    });
    const translationDone = translationPromise.then(() => {
      pendingTranslation = false;
      schedule();
    });
    for (const p of auxPromises) void p.then(schedule);
    const etyLang =
      entryLangs?.find((l) => l.current)?.code ||
      wikiActualLang ||
      fallbackLang ||
      sourceLanguage;
    startEtymology = () => {
      if (etymologyStarted) return Promise.resolve();
      etymologyStarted = true;
      return this.fetchEtymologyFromMultipleSources(
        text,
        bucketWord,
        markMiss,
        etyLang,
        (partial) => {
          if (partial.text) etymology = partial.text;
          if (partial.chain) etymologyChain = partial.chain;
          if (partial.unavailable) etymologyUnavailableSources = partial.unavailable;
          schedule();
        },
      )
        .catch((error: unknown): undefined => {
          console.warn('[ETY] multi-source etymology skipped', error);
          return undefined;
        })
        .then((fetched) => {
          pendingEtymology = false;
          etymologyUnavailableSources = fetched?.unavailable;
          if (fetched?.text) {
            etymology = fetched.text;
            if (fetched.chain) etymologyChain = fetched.chain;
          }
          schedule();
        });
    };
    const etymologyDone =
      skipEtymology || (!hasInitialDefs && remainingRealPrimary === 0)
        ? Promise.resolve()
        : startEtymology();

    const cleanEty = this.cleanWordForEtymology(text);
    const etyLangCode = (etyLang || '').toLowerCase().split('-')[0];
    const wiktEtyKey = etyLangCode && etyLangCode !== 'en' && etyLangCode !== 'auto' ? `${cleanEty}@${etyLangCode}` : cleanEty;
    const oxfordEtyOn = !!(this.oxfordAppId && this.oxfordAppKey);
    const allEtyCached =
      skipEtymology ||
      !cleanEty ||
      (this.hasFreshSource('ety-wiktionary', wiktEtyKey, bucketWord) &&
        this.hasFreshSource('ety-etymonline', cleanEty, bucketWord) &&
        this.hasFreshSource('ety-youdao', cleanEty, bucketWord) &&
        (!oxfordEtyOn || this.hasFreshSource('ety-oxford', cleanEty, bucketWord)));
    const ipaWordCheck = foldLatinHeadword(text);
    const haveUsUkNow =
      pronunciations.some((p) => p.accent === 'us' && p.ipa) && pronunciations.some((p) => p.accent === 'uk' && p.ipa);
    const ipaTopUpCached =
      !preferLatinSources ||
      chosenOther ||
      !ipaWordCheck ||
      haveUsUkNow ||
      (this.hasFreshSource('freeDictionary', ipaWordCheck, bucketWord) &&
        this.hasFreshSource('wiktionaryWikitext', ipaWordCheck));

    if (!missCount && allEtyCached && ipaTopUpCached) {
      await Promise.allSettled([coreDone, translationDone, etymologyDone, ...auxPromises]);
      if (flushTimer) {
        clearTimeout(flushTimer);
        flushTimer = null;
      }
      drain();
      const settled = buildResult();
      lastSent = this.updateSignature(settled);
      if (holder) holder.current = settled;
      return settled;
    }

    void Promise.allSettled([coreDone, translationDone, etymologyDone, ...auxPromises])
      .then(() => flush())
      .catch((err) => console.warn('Background lookup enrich failed', err));

    return result;
  }

  /**
   * Aggregate data from multiple dictionary sources (legacy method)
   */

  private async aggregateDictionaryData(text: string, targetLanguage: string, sourceLanguage: string): Promise<DictionaryResult> {
    const sources: string[] = [];
    const definitions: Definition[] = [];
    const translations: Translation[] = [];
    const examples: string[] = [];
    const synonyms: string[] = [];
    const antonyms: string[] = [];
    let pronunciation: string | undefined;
    let etymology: string | undefined;

    // For Chinese/Japanese/Korean text, prioritize translation over dictionary lookup
    const isAsianLanguage = ['zh', 'ja', 'ko'].includes(sourceLanguage);
    
    // Always get translation first
    try {
      const translation = await this.getBestTranslation(text, targetLanguage, sourceLanguage, 'auto');
      if (translation) {
        translations.push(translation);
        sources.push(translation.source || 'Translation API');
      }
    } catch (error) {
      console.warn('Translation failed:', error);
    }
    
    // Dictionary APIs for all languages (same as parallel path — do not skip CJK)
    try {
      const freeDictData = await this.getFreeDictionaryData(text, sourceLanguage);
      if (freeDictData.definitions.length > 0) {
        definitions.push(...freeDictData.definitions);
        examples.push(...freeDictData.examples);
        synonyms.push(...freeDictData.synonyms);
        antonyms.push(...freeDictData.antonyms);
        pronunciation = freeDictData.pronunciation;
        sources.push('Free Dictionary API');
      }
    } catch (error) {
      console.warn('Free Dictionary API failed:', error);
    }

    try {
      const wikiData = await this.getWiktionaryData(text, sourceLanguage);
      if (wikiData.definitions.length > 0) {
        const existingMeanings = new Set(definitions.map(d => d.meaning));
        const newDefinitions = wikiData.definitions.filter(d => !existingMeanings.has(d.meaning));
        definitions.push(...newDefinitions);

        if (wikiData.etymology) etymology = wikiData.etymology;
        if (!pronunciation && wikiData.pronunciation) pronunciation = wikiData.pronunciation;
        sources.push('Wiktionary');
      }
    } catch (error) {
      console.warn('Wiktionary API failed:', error);
    }

    // Create final result
    const result: DictionaryResult = {
      word: text,
      pronunciation,
      definitions: definitions.length > 0 ? definitions : [{
        partOfSpeech: 'unknown',
        // i18n-ignore: a sentinel other code matches; lookupNoticeText() shows it translated
        meaning: 'No definition available.',
        source: 'Fallback'
      }],
      translations,
      examples,
      synonyms: synonyms.length > 0 ? synonyms : undefined,
      antonyms: antonyms.length > 0 ? antonyms : undefined,
      etymology,
      language: targetLanguage,
      detectedLanguage: sourceLanguage,
      sources
    };

    return result;
  }

  /**
   * Get data from Free Dictionary API
   */
  private async getFreeDictionaryData(text: string, language: string): Promise<{
    definitions: Definition[];
    pronunciation?: string;
    pronunciations?: Pronunciation[];
    examples: string[];
    synonyms: string[];
    antonyms: string[];
    word?: string;
    actualLanguage?: string;
  }> {
    const empty = { definitions: [] as Definition[], examples: [] as string[], synonyms: [] as string[], antonyms: [] as string[] };
    try {
      const query = /[A-Z]{2,}/.test(text) && text === text.toUpperCase() && text.length <= 6
        ? text
        : foldLatinHeadword(text);
      // Map language codes to Free Dictionary API supported languages
      const languageMap: Record<string, string> = {
        'zh': 'zh', // Chinese (if supported)
        'ja': 'ja', // Japanese (if supported)
        'ko': 'ko', // Korean (if supported)
        'es': 'es', // Spanish
        'fr': 'fr', // French
        'de': 'de', // German
        'it': 'it', // Italian
        'pt': 'pt', // Portuguese
        'ru': 'ru', // Russian
        'ar': 'ar', // Arabic
        'hi': 'hi', // Hindi
        'th': 'th', // Thai
        'en': 'en'  // English (default)
      };
      
      const apiLanguage = languageMap[language] || 'en';
      let usedLanguage = apiLanguage;
      
      // Try the detected language first
      let url = `https://api.dictionaryapi.dev/api/v2/entries/${apiLanguage}/${encodeURIComponent(query)}`;
      let response: any[] | null = null;
      try {
        response = await this.request<any[]>(url);
      } catch (err) {
        if (apiLanguage === 'en' || !(err instanceof DictionaryError && err.code === 'HTTP_404')) throw err;
      }
      
      // If no results and language is not English, try English as fallback
      if ((!response || response.length === 0) && apiLanguage !== 'en') {
        console.log(`No results for text of length ${text.length} in ${apiLanguage}, trying English fallback`);
        usedLanguage = 'en';
        url = `https://api.dictionaryapi.dev/api/v2/entries/en/${encodeURIComponent(query)}`;
        response = await this.request<any[]>(url);
      }

      if (!response || response.length === 0) {
        return empty;
      }

      const matchingEntries = response.filter((entry: any) => {
        if (!entry || typeof entry !== 'object') return false;
        const apiWord = typeof entry.word === 'string' ? entry.word.trim() : '';
        return !apiWord || foldLookupKey(apiWord) === foldLookupKey(query);
      });
      if (!matchingEntries.length) {
        return empty;
      }
      const data = matchingEntries[0];
      const definitions: Definition[] = [];
      const examples: string[] = [];
      const synonyms: string[] = [];
      const antonyms: string[] = [];
      let pronunciations: Pronunciation[] = [];

      for (const entry of matchingEntries) {
        pronunciations = mergePronunciations(pronunciations, parseFreeDictionaryPhonetics(entry));
        if (entry.meanings) {
          for (const meaning of entry.meanings) {
            for (const def of meaning.definitions || []) {
              const inline = extractInlineSenseNotes(String(def.definition || ''));
              definitions.push({
                partOfSpeech: this.normalizePartOfSpeech(meaning.partOfSpeech),
                meaning: inline.meaning || def.definition,
                ...(inline.grammar.length ? { grammar: inline.grammar } : {}),
                ...(inline.labels.length ? { labels: inline.labels } : {}),
                synonyms: def.synonyms || [],
                antonyms: def.antonyms || [],
                examples: def.example ? [def.example] : [],
                source: 'Free Dictionary API'
              });

              // Collect examples
              if (def.example) {
                examples.push(def.example);
              }
            }

            // Collect synonyms and antonyms from meaning level
            if (meaning.synonyms) {
              synonyms.push(...meaning.synonyms);
            }
            if (meaning.antonyms) {
              antonyms.push(...meaning.antonyms);
            }
          }
        }
      }
      const pronunciation = formatPronunciationLine(pronunciations) || pronunciations[0]?.ipa;

      return {
        definitions,
        pronunciation,
        pronunciations,
        examples,
        synonyms: [...new Set(synonyms)], // Remove duplicates
        antonyms: [...new Set(antonyms)],  // Remove duplicates
        word: typeof data.word === 'string' ? data.word.trim() : undefined,
        actualLanguage: usedLanguage,
      };

    } catch (error) {
      if (error instanceof DictionaryError && error.code === 'HTTP_404') {
        return empty;
      }
      console.warn(`Free Dictionary API failed for "${text}":`, error);
      throw error;
    }
  }

  private readonly wiktionaryPages = new Map<string, Promise<any | null>>();
  /** Capitalised words Wiktionary has as proper nouns this session; their headword keeps its capital. */
  private readonly properNouns = new Set<string>();

  /** Titles looked up as typed, punctuation and capitals included ("etc.", "U.S.", "C++"). */
  private readonly typedTitles = new Set<string>();

  /** Titles whose definitions page failed to load (not a 404), so the page's absence says nothing. */
  private readonly unansweredTitles = new Set<string>();

  /** The headword a result shows: "Paris" as typed when it is a proper noun, otherwise folded. */
  private displayHeadword(typed: string): string {
    const t = String(typed || '').trim();
    return this.properNouns.has(t) || this.typedTitles.has(t) ? t : foldLatinHeadword(t) || t;
  }

  /** A selection as the lookup took it: whole when it is a typed title ("etc."), else edge-trimmed. */
  private typedForm(selection: string): string {
    const t = sanitize(selection || '');
    return this.typedTitles.has(t) ? t : trimEdges(t);
  }

  /**
   * The query as typed when its edge punctuation may belong to the word and Wiktionary has a page
   * with that exact title in the query's language: "etc." and "C++" open as typed, while "hello,"
   * has no page and is looked up as "hello". The dictionary decides, not a list of abbreviations.
   *
   * A full stop, comma, quote or bracket may also just be the sentence around a word, so then the
   * bare word comes first: "no." and "in." are no and in at the end of a sentence, though
   * Wiktionary also has "no." (number) and "in." (inch). The typed title comes first only when
   * a third or more of the bare word's senses point to it ("etc" and "vs" are another form of
   * "etc." and "vs.", while two of the 24 senses of "no" point to "no.") or
   * when the same mark is also inside the word ("e.g.", "U.S.").
   *
   * knownTitle gives the decision when it needs no request (no mark at the edge, or a saved
   * answer), and null otherwise; askTitle asks Wiktionary (lookupBesideTitleCheck runs it).
   */
  private async knownTitle(query: NormalizedQuery, language: string): Promise<NormalizedQuery | null> {
    if (!hasEdgePunctuation(query) || !isCoreConfigured()) return query;
    if (this.typedTitles.has(query.sanitized)) return exactQuery(query);
    const store = getLookupCache();
    try {
      const saved = store ? await store.get(this.exactTitleKey(query, language)) : null;
      if (saved && Date.now() - saved.savedAt < EXACT_TITLE_TTL_MS && typeof (saved.value as any)?.typed === 'boolean') {
        return (saved.value as any).typed ? this.typedTitle(query) : query;
      }
    } catch {
      /* asked below */
    }
    return null;
  }

  private exactTitleKey(query: NormalizedQuery, language: string): string {
    // Detection is unsure of short tokens ("e.g" comes back as Italian), so English counts too.
    const detected = (language || 'en').toLowerCase().split('-')[0] || 'en';
    return `exact-title:v1:${detected}:${query.sanitized}`;
  }

  /** The exact-title check's requests (see knownTitle); its answer is saved. */
  private async askTitle(query: NormalizedQuery, language: string): Promise<NormalizedQuery> {
    const detected = (language || 'en').toLowerCase().split('-')[0] || 'en';
    const exact = query.sanitized;
    const dropped = Array.from(new Set(edgeMarks(exact, query.trimmed)));
    // An apostrophe is as often part of the word ("'em", "dogs'") as a quote, so it is left to
    // the dictionary like "+" in "C++".
    const sentenceMarks =
      dropped.length > 0 &&
      dropped.every((c) => c !== "'" && c !== '’' && /[\p{Terminal_Punctuation}\p{Quotation_Mark}\p{Ps}\p{Pe}\p{Pi}\p{Pf}]/u.test(c)) &&
      !dropped.some((c) => query.trimmed.includes(c));
    // The answer is saved (knownTitle reads it), so the next lookup of "etc." needs no request.
    const key = this.exactTitleKey(query, language);
    const store = getLookupCache();
    // The wait follows Wiktionary's round trip (withBudget), so a slow connection still gets the
    // answer, a hung request included (its backup goes out a round trip later). A Wiktionary that
    // answers nothing at all must not hold a lookup with nothing else to show for the requests'
    // whole timeouts. A check that ran out decides nothing and is not saved.
    let timedOut = false;
    const [page, bare] = await withBudget(
      Promise.all([
        this.wiktionaryDefinitions(exact),
        sentenceMarks ? this.wiktionaryDefinitions(query.trimmed) : Promise.resolve(null),
      ]),
      EXACT_TITLE_MS,
      WIKTIONARY,
      1,
      'exact-title',
    ).catch((): [null, null] => {
      timedOut = true;
      return [null, null];
    });
    const unanswered = timedOut || this.unansweredTitles.has(exact) || (sentenceMarks && this.unansweredTitles.has(query.trimmed));
    const decide = (typed: boolean): NormalizedQuery => {
      if (!unanswered && store) {
        void Promise.resolve(store.set(key, { typed }, Date.now())).catch((): undefined => undefined);
      }
      return typed ? this.typedTitle(query) : query;
    };
    const lang = [detected, 'en'].find((l) => sectionSenses(page, l).length);
    if (!lang) return decide(false);
    if (sentenceMarks) {
      const own = sectionSenses(bare, lang);
      const pointing = own.filter((d) => linksToTitle(d, exact)).length;
      // No answer for the bare word (it failed, or has no page) leaves the usual order, which still
      // tries the typed title after the bare word: "do." must not open "ditto" because "do" failed.
      if (!own.length || pointing * 3 < own.length) return decide(false);
    }
    return decide(true);
  }

  /**
   * A word Wiktionary has an English entry for opens in English, whatever language its letters
   * suggest: "i.e." is detected as Italian, but its reader means the English abbreviation. The
   * entry's other languages stay one tap away in its language switch. A language the reader chose
   * is never overridden (the caller passes only detected languages).
   *
   * Nothing waits for the network here. A saved answer decides at once (true: open in English;
   * false: keep the detected language). Without one the answer is undefined, and the lookup's
   * Wiktionary step shows the English entry when the page it reads anyway has one, then saves
   * the answer (rememberEnglishEntry), so a slow or dead connection costs no extra round trip.
   */
  private async englishFirst(title: string, detected: string): Promise<boolean | undefined> {
    const lang = (detected || 'en').toLowerCase().split('-')[0];
    if (lang === 'en' || !/\p{Script=Latin}/u.test(title) || !isCoreConfigured()) return false;
    const store = getLookupCache();
    try {
      const saved = store ? await store.get(englishEntryKey(title, lang)) : null;
      if (saved && Date.now() - saved.savedAt < EXACT_TITLE_TTL_MS && typeof (saved.value as any)?.english === 'boolean') {
        return (saved.value as any).english;
      }
    } catch {
      /* the Wiktionary step decides */
    }
    return undefined;
  }

  /** Saves whether a word detected as `lang` has an English entry (englishFirst). */
  private rememberEnglishEntry(title: string, lang: string, english: boolean): void {
    const store = getLookupCache();
    if (!store) return;
    void Promise.resolve(store.set(englishEntryKey(title, lang), { english }, Date.now())).catch((): undefined => undefined);
  }

  /** The query as typed, remembered so the sources ask for that title ("etc.", not "etc"). */
  private typedTitle(query: NormalizedQuery): NormalizedQuery {
    this.typedTitles.add(query.sanitized);
    if (this.typedTitles.size > 400) this.typedTitles.delete(this.typedTitles.values().next().value as string);
    return exactQuery(query);
  }

  /** Wiktionary's definitions page for an exact title ("Paris" and "paris" differ), or null. */
  private wiktionaryDefinitions(title: string): Promise<any | null> {
    let page = this.wiktionaryPages.get(title);
    if (!page) {
      this.unansweredTitles.delete(title);
      page = this.request<any>(`https://en.wiktionary.org/api/rest_v1/page/definition/${encodeURIComponent(title)}`, {
        headers: { 'User-Agent': DictionaryService.WIKIMEDIA_USER_AGENT },
      }).catch((error: unknown): null => {
        // A 404 says there is no such page; anything else leaves the question open.
        if (!(error instanceof DictionaryError && error.code === 'HTTP_404')) this.unansweredTitles.add(title);
        return null;
      });
      this.wiktionaryPages.set(title, page);
      void page.then((r) => {
        if (!r) this.wiktionaryPages.delete(title);
      });
      if (this.wiktionaryPages.size > 120) this.wiktionaryPages.delete(this.wiktionaryPages.keys().next().value as string);
    }
    return page;
  }

  /** Whether `word`, typed with a capital, is a proper noun in its own right ("Paris", "May"). */
  private async isProperNoun(word: string): Promise<boolean> {
    if (!/^\p{Lu}/u.test(word) || word === foldLatinHeadword(word)) return false;
    const [own, lower] = await Promise.all([this.wiktionaryDefinitions(word), this.wiktionaryDefinitions(foldLatinHeadword(word))]);
    const proper = hasProperNoun(own) || capitalIsSpelling(own, lower);
    if (proper) this.properNouns.add(word);
    return proper;
  }

  /**
   * Get data from Wiktionary API with a focus on definitions and etymology.
   */
  /**
   * `chosen`: the reader picked `language` (the language switch), so its section is shown even when
   * its senses only repeat the word, as a Romanian "decrepit" glossed "decrepit" does; detected
   * languages still give way to the English section then.
   */
  private async getWiktionaryData(
    text: string,
    language: string,
    preferEnglish = false,
    chosen = false,
    onWikitextEnriched?: (enriched: {
      definitions: Definition[];
      pronunciation?: string;
      pronunciations?: Pronunciation[];
      etymology?: string;
      wordFamily?: WordFamilyGroup[];
      headGrammar?: Record<string, string[]>;
      languages?: EntryLanguage[];
      actualLanguage?: string;
      capChecked?: boolean;
      _noCache?: boolean;
    }) => void,
  ): Promise<{
    definitions: Definition[];
    pronunciation?: string;
    pronunciations?: Pronunciation[];
    etymology?: string;
    wordFamily?: WordFamilyGroup[];
    headGrammar?: Record<string, string[]>;
    languages?: EntryLanguage[];
    actualLanguage?: string;
    capChecked?: boolean;
    pronChecked?: boolean;
    _noCache?: boolean;
    _wikitextPending?: boolean;
  }> {
    const term = language === 'en' ? foldLatinHeadword(text) : text.replace(/[\u200B-\u200D\uFEFF]/g, '').trim();
    const fetchWikitext = (title: string): Promise<{ text: string; timedOut: boolean }> =>
      this.withTimeout(
        withBudget(this.getWiktionaryWikitextWithStatus(title), 2200, WIKTIONARY, 1, 'wiki.wikitext')
          .then((r) => ({ text: r.text, timedOut: r.failed }))
          .catch(() => ({ text: '', timedOut: true })),
        4500,
        { text: '', timedOut: true },
      );
    const typed = text.replace(/[\u200B-\u200D\uFEFF]/g, '').trim();
    const capitalised = term.charAt(0).toLocaleUpperCase() + term.slice(1);
    const hasCapitalProbe = language === 'en' && typed !== term && /^\p{Lu}/u.test(typed);
    // Enqueue the fast REST definition request(s) BEFORE wikitext so wikitext never steals the
    // last MAX_PER_HOST slot on en.wiktionary.org ahead of first-paint definitions.
    const restPairPromise = hasCapitalProbe
      ? Promise.all([this.wiktionaryDefinitions(typed), this.wiktionaryDefinitions(term)])
      : null;
    const restSinglePromise = hasCapitalProbe ? null : this.wiktionaryDefinitions(term);
    const wikiTextPromise = fetchWikitext(term);
    const ipaPromise =
      language === 'en'
        ? wikiTextPromise.then((wt) => extractIpaFromWikitext(wt.text)).catch((): Pronunciation[] => [])
        : Promise.resolve([] as Pronunciation[]);
    try {
      // Lower case finds "marionette" for "Marionette". A capitalised word is also asked for as
      // typed, and its page comes first: "Paris" is the city before "paris", the plural of pari.
      // A page Wiktionary keeps only capitalised (the taxon "Whippomorpha", typed in lower case)
      // is asked for capitalised when the lower-case page does not exist.
      let response: any = null;
      let wikiPageTitle = term;
      if (restPairPromise) {
        const [own, lower] = await restPairPromise;
        if (hasProperNoun(own)) {
          this.properNouns.add(typed);
          // The lower-case word's "plural of pari" says nothing about the city.
          response = mergeWiktionaryPages(own, withoutFormOf(lower));
          wikiPageTitle = typed;
        } else if (capitalIsSpelling(own, lower)) {
          // "Mr" is spelt with its capital; "mr" is only Marathi's language code and millirem.
          this.properNouns.add(typed);
          response = own;
          wikiPageTitle = typed;
        } else {
          // "Went" as a surname or a Yorkshire river comes after went, the past of go.
          response = mergeWiktionaryPages(lower, own);
        }
      } else {
        response = await restSinglePromise!;
        if (!response && (language === 'en' || language === 'de') && capitalised !== term) {
          response = await this.wiktionaryDefinitions(capitalised);
          if (response) wikiPageTitle = capitalised;
        } else if (response && capitalised !== term && /^\p{Ll}/u.test(term)) {
          // A lowercase Wiktionary page may exist only in foreign languages (e.g. "sufi" has
          // da/fr/it/mt/sw) while English lives on the capitalised title ("Sufi": Noun, Adjective).
          // Merge the capitalised English section when it carries common English senses (not just
          // a surname/proper noun like "Maison") — including when viewing another language tab or
          // after a stale foreign-only cache so the English chip stays in the row.
          const hasReal = (page: any, code: string) =>
            sectionSenses(page, code).some((d) => !isCitationGloss(String(d.definition || '')));
          const wantEn = !hasReal(response, 'en') && (language === 'en' || preferEnglish || chosen || /^[a-z][a-z'-]*$/.test(term));
          const wantDe = language === 'de' && !hasReal(response, 'de');
          if (wantEn || wantDe) {
            const cap = await this.wiktionaryDefinitions(capitalised);
            if (cap) {
              if (wantEn && capitalIsSpelling(cap, response)) {
                response = mergeWiktionaryPages({ en: cap.en }, response);
                if (!chosen || language === 'en') wikiPageTitle = capitalised;
              }
              if (wantDe && hasReal(cap, 'de')) {
                response = mergeWiktionaryPages({ de: cap.de }, response);
                if (language === 'de') wikiPageTitle = capitalised;
              }
            }
          }
        }
        if (!response) {
          // Latin/Old English headwords with macrons (e.g. "tīnctūra") live on Wiktionary without macrons ("tinctura").
          const stripped = stripDiacritics(term);
          if (stripped && stripped !== term) {
            response = await this.wiktionaryDefinitions(stripped);
            if (response) wikiPageTitle = stripped;
          }
        }
      }
      // A word Wiktionary has no page for (a 404) is an answer, not an outage: it must not count
      // towards skipping Wiktionary, or a stray non-word leaves every lookup without it for minutes.
      if (!response) {
        const unanswered = this.unansweredTitles.has(term);
        throw new DictionaryError(`no Wiktionary page for ${term}`, unanswered ? 'NETWORK' : 'NOT_FOUND', unanswered);
      }
      // Removed verbose API response logging to prevent HTML floods

      // Surface Mandarin/Chinese entries that Wiktionary REST places under `other`, and resolve
      // Simplified Chinese {{zh-see|TRAD}} soft redirects (e.g. "猫" -> "貓") so Chinese/Mandarin
      // senses appear alongside Japanese when available.
      if (!Array.isArray(response?.zh) || !response.zh.length) {
        const otherZh = Array.isArray(response?.other)
          ? response.other.filter((e: any) => /^(?:chinese|mandarin)$/i.test(String(e?.language || '').trim()))
          : [];
        if (otherZh.length) {
          response = { ...response, zh: otherZh };
        } else if (language === 'zh' || isAmbiguousHan(term)) {
          const wtEarly = (wikiPageTitle !== term ? await fetchWikitext(wikiPageTitle) : await wikiTextPromise).text;
          const zhBlock = wtEarly ? extractLanguageSection(wtEarly, 'Chinese') : '';
          const zhSee = /\{\{\s*zh-see\s*\|\s*([^|}\n]+)/i.exec(zhBlock)?.[1]?.trim();
          if (zhSee && zhSee !== term) {
            const tradPage = await this.wiktionaryDefinitions(zhSee);
            if (Array.isArray(tradPage?.zh) && tradPage.zh.length) {
              response = { ...response, zh: tradPage.zh };
            }
          }
        }
      }

      // Prioritize the language detected or specified. A word English borrowed ("paparazzo",
      // detected as Italian) has senses there that only repeat the word as its English
      // translation; the English section is the one with meanings. Conversely, an English
      // name-only stub ("bonjour": "A surname from French.") must not override the real French entry.
      const echoesWord = (list: any[]) =>
        Array.isArray(list) &&
        list.every((e) =>
          (e?.definitions || []).every((d: any) => foldLookupKey(stripGlossText(String(d?.definition || '')).replace(/\(.*\)/g, '')) === foldLookupKey(term)),
        );
      const hasSubstantiveSenses = (code: string) =>
        sectionSenses(response, code).some(
          (d) => !isCitationGloss(String(d.definition || '')) && !isNameOnlyGloss(String(d.definition || '')),
        );
      const own = response ? response[language] : null;
      // A detected language gives way to the page's English entry (englishFirst), unless the English
      // section is only a surname/place-name stub while the detected language has real senses.
      const englishEntry =
        preferEnglish &&
        language !== 'en' &&
        (hasSubstantiveSenses('en') ||
          (!hasSubstantiveSenses(language) &&
            sectionSenses(response, 'en').some((d) => !isCitationGloss(String(d.definition || '')))));
      if (preferEnglish && language !== 'en') this.rememberEnglishEntry(text, language, englishEntry);
      let shownKey = chosen && own ? language : englishEntry || !(own && !(language !== 'en' && response.en && echoesWord(own))) ? 'en' : language;
      let langData = response ? response[shownKey] : null;
      let languages = entryLanguages(response, shownKey);

      // If the requested/guessed section (often 'en') is absent, empty, or only a surname stub while
      // another language has real non-name senses (e.g. French "bonjour", German "Haus"), display
      // that real language section when the user didn't explicitly pick a language.
      const shownSubstantive = Array.isArray(langData) && langData.length > 0 && hasSubstantiveSenses(shownKey);
      const otherHasSubstantive = !chosen && !!languages?.some((l) => l.code !== shownKey && hasSubstantiveSenses(l.code));
      const hasRealShown =
        shownSubstantive ||
        (!otherHasSubstantive &&
          Array.isArray(langData) &&
          langData.length > 0 &&
          sectionSenses(response, shownKey).some((d) => !isCitationGloss(String(d.definition || ''))));
      if (!chosen && !hasRealShown && languages?.length) {
        const localHint = detectLanguageLocal(text).lang;
        const substantiveCount = (code: string) =>
          sectionSenses(response, code).filter(
            (d) => !isCitationGloss(String(d.definition || '')) && !isNameOnlyGloss(String(d.definition || '')),
          ).length;
        const senseCount = (code: string) =>
          sectionSenses(response, code).filter((d) => !isCitationGloss(String(d.definition || ''))).length;
        const pick =
          languages.find((l) => l.code === language && substantiveCount(l.code) > 0) ||
          languages.find((l) => l.code === localHint && l.code !== 'en' && substantiveCount(l.code) > 0) ||
          [...languages]
            .filter((l) => l.code !== 'en' && substantiveCount(l.code) > 0)
            .sort((a, b) => {
              const aMajor = LANGUAGE_NAMES[a.code] ? 1 : 0;
              const bMajor = LANGUAGE_NAMES[b.code] ? 1 : 0;
              if (aMajor !== bMajor) return bMajor - aMajor;
              return substantiveCount(b.code) - substantiveCount(a.code);
            })[0] ||
          languages.find((l) => l.code === language && senseCount(l.code) > 0) ||
          languages.find((l) => l.code === localHint && l.code !== 'en' && senseCount(l.code) > 0) ||
          [...languages]
            .filter((l) => l.code !== 'en' && senseCount(l.code) > 0)
            .sort((a, b) => {
              const aMajor = LANGUAGE_NAMES[a.code] ? 1 : 0;
              const bMajor = LANGUAGE_NAMES[b.code] ? 1 : 0;
              if (aMajor !== bMajor) return bMajor - aMajor;
              return senseCount(b.code) - senseCount(a.code);
            })[0] ||
          languages[0];
        if (pick && Array.isArray(response?.[pick.code]) && response[pick.code].length) {
          shownKey = pick.code;
          langData = response[shownKey];
          languages = entryLanguages(response, shownKey);
        }
      }

      if (langData && Array.isArray(langData) && langData.length > 0) {
        const definitions: Definition[] = [];
        let pronunciation: string | undefined;
        let etymology: string | undefined;
        // Each part of speech's glosses as the API gave them, so the wikitext's labels can be
        // matched to them once the page's wikitext is in.
        const glossed: GlossedPart[] = [];

        for (const entry of langData) {
          if (entry.definitions && Array.isArray(entry.definitions)) {
            const all: any[] = entry.definitions;
            const part: GlossedPart = {
              language: String(entry.language || ''),
              pos: String(entry.partOfSpeech || ''),
              glosses: all.map((d: any) => String(d?.definition || '')),
              senses: [],
            };
            glossed.push(part);
            all.forEach((def: any, i: number) => {
              // The page's References section comes back as more senses ("in Dictionary.com Unabridged").
              if (!def?.definition || isCitationGloss(def.definition)) return;
              // "English Wikipedia has an article on: ..." is a box beside the sense, not its text.
              let meaning = stripSisterProjects(String(def.definition));
              let examples: string[] = def.examples || [];
              // A sense carries its sub-senses as a nested list ("A rigid tube … A water pipe."),
              // and the sub-senses follow as definitions of their own with their examples; keep
              // the sense's own text and examples only.
              const nested = /<(?:ol|ul)[\s>]/i.exec(meaning);
              if (nested) {
                meaning = meaning.slice(0, nested.index);
                const later = new Set(all.slice(i + 1).flatMap((d: any) => (d?.examples || []).map((e: string) => exampleKey(e))));
                examples = examples.filter((e) => !later.has(exampleKey(e)));
              }
              // Drop structural umbrella headings ("Senses relating to...", "Scientific and alchemical senses.").
              if (isUmbrellaHeadingGloss(meaning)) return;
              if (!meaning.replace(/<[^>]+>/g, '').trim()) return;
              const sense: Definition = {
                partOfSpeech: this.normalizePartOfSpeech(entry.partOfSpeech),
                meaning,
                examples,
                source: 'Wiktionary',
                ...(/proper\s+noun/i.test(String(entry.partOfSpeech || '')) ? { properNoun: true } : {}),
              };
              part.senses[i] = sense;
              definitions.push(sense);
            });
          }
          if (!pronunciation && entry.pronunciations?.text) {
            const raw = Array.isArray(entry.pronunciations.text)
              ? entry.pronunciations.text.join(' ')
              : String(entry.pronunciations.text);
            const cleaned = cleanIpa(raw);
            if (cleaned) pronunciation = cleaned;
          }
          if (!etymology && entry.etymology) {
            etymology = entry.etymology;
          }
        }

        const shownLangName = String(langData[0]?.language || '').trim() || undefined;
        const buildWithWikitext = (
          wtRes: { text: string; timedOut: boolean },
          cloneDefs: boolean,
          extraProns?: Pronunciation[],
          pronChecked?: boolean,
        ) => {
          const wikitext = wtRes.text;
          const ety = etymology || (wikitext ? this.extractEtymologyFromWikitext(wikitext, shownKey) : undefined);
          const wtIpa = wikitext ? extractIpaFromWikitext(wikitext, shownKey, shownLangName) : [];
          const pronunciations = mergePronunciations(
            extraProns,
            wtIpa,
            pronunciation && !/US\s|UK\s/.test(pronunciation)
              ? [{ ipa: pronunciation, accent: 'other', source: 'Wiktionary' }]
              : undefined,
          );
          let defsOut = definitions;
          let glossedOut = glossed;
          if (cloneDefs) {
            const map = new Map<Definition, Definition>();
            defsOut = definitions.map((d) => {
              const copy: Definition = {
                ...d,
                ...(d.examples ? { examples: [...d.examples] } : {}),
                ...(d.labels ? { labels: [...d.labels] } : {}),
                ...(d.grammar ? { grammar: [...d.grammar] } : {}),
                ...(d.synonyms ? { synonyms: [...d.synonyms] } : {}),
                ...(d.antonyms ? { antonyms: [...d.antonyms] } : {}),
                ...(d.collocations ? { collocations: [...d.collocations] } : {}),
              };
              map.set(d, copy);
              return copy;
            });
            glossedOut = glossed.map((part) => ({
              ...part,
              senses: part.senses.map((s) => (s ? map.get(s) : undefined)),
            }));
          }
          const { headGrammar, headingSenses } = attachSenseNotes(wikitext, glossedOut, (pos) => this.normalizePartOfSpeech(pos));
          const filteredDefinitions = headingSenses.size
            ? defsOut.filter((d) => !headingSenses.has(d))
            : defsOut;
          const wordFamily = buildWordFamily({
            surface: term,
            wikitext,
            language: shownKey,
            definitions: filteredDefinitions,
          });
          return {
            definitions: filteredDefinitions,
            pronunciation: formatPronunciationLine(pronunciations) || pronunciation,
            pronunciations,
            etymology: ety,
            wordFamily: wordFamily.length ? wordFamily : undefined,
            headGrammar,
            languages,
            actualLanguage: shownKey,
            capChecked: true,
            ...(pronChecked ? { pronChecked: true } : {}),
            // Avoid pinning a tagless result for 14 days when wikitext timed out or errored.
            ...(definitions.length > 0 && !wikitext && wtRes.timedOut ? { _noCache: true } : {}),
          };
        };

        const fetchExtraNonEnglishPron = async (
          wtRes: { text: string; timedOut: boolean },
        ): Promise<{ prons: Pronunciation[]; failed: boolean }> => {
          if (shownKey === 'en' || !wtRes.text) return { prons: [], failed: false };
          const direct = extractIpaFromWikitext(wtRes.text, shownKey, shownLangName);
          const tpl = extractPronTemplateFromWikitext(wtRes.text, shownKey, shownLangName);
          let failed = false;
          if (tpl) {
            const expanded = await this.expandWiktionaryPronTemplate(wikiPageTitle, shownKey, tpl);
            if (expanded.prons.some((p) => p.ipa)) return { prons: expanded.prons, failed: false };
            if (expanded.failed) failed = true;
          }
          if (direct.some((p) => p.ipa)) return { prons: [], failed };
          const nativeRes = await this.fetchNativeWiktionaryPron(wikiPageTitle, shownKey);
          return { prons: nativeRes.prons, failed: failed || nativeRes.failed };
        };

        const targetWtPromise = wikiPageTitle !== term ? fetchWikitext(wikiPageTitle) : wikiTextPromise;
        // Never hold up REST definitions & language chips behind slow wikitext: when a caller
        // accepts progressive enrichment (`onWikitextEnriched`), give wikitext a brief 40ms
        // grace (it already started in parallel with REST, so REST lands comfortably inside
        // FIRST_PAINT_GRACE_MS and avoids unnecessary form checks), then stream wikitext
        // labels/IPA/etymology as soon as it lands.
        const wtGraceMs = onWikitextEnriched ? 40 : 650;
        let graceTimer: ReturnType<typeof setTimeout> | undefined;
        const settledWt = await Promise.race([
          targetWtPromise.then((r) => {
            if (graceTimer) clearTimeout(graceTimer);
            return r;
          }),
          new Promise<null>((resolve) => {
            graceTimer = setTimeout(() => resolve(null), wtGraceMs);
          }),
        ]);
        if (settledWt) {
          const direct = settledWt.text ? extractIpaFromWikitext(settledWt.text, shownKey, shownLangName) : [];
          const hasPronTpl = shownKey !== 'en' && !!settledWt.text && !!extractPronTemplateFromWikitext(settledWt.text, shownKey, shownLangName);
          const needsNonEnExtra = shownKey !== 'en' && !!settledWt.text && (hasPronTpl || !direct.some((p) => p.ipa));
          if (needsNonEnExtra) {
            // Give fast template expansion / native Wiktionary check a short budget; if slower, paint now & enrich in background.
            const extraPromise = fetchExtraNonEnglishPron(settledWt);
            let extraTimer: ReturnType<typeof setTimeout> | undefined;
            const settledExtra = await Promise.race([
              extraPromise.then((r) => {
                if (extraTimer) clearTimeout(extraTimer);
                return r;
              }),
              new Promise<null>((resolve) => {
                extraTimer = setTimeout(() => resolve(null), onWikitextEnriched ? 350 : 2500);
              }),
            ]);
            if (settledExtra !== null) {
              const hasIpa = settledExtra.prons.some((p) => p.ipa) || direct.some((p) => p.ipa);
              const built = buildWithWikitext(settledWt, false, settledExtra.prons, !settledExtra.failed || hasIpa);
              return settledExtra.failed && !hasIpa ? { ...built, _noCache: true } : built;
            }
            if (onWikitextEnriched) {
              void extraPromise
                .then((lateExtra) => {
                  const hasIpa = lateExtra.prons.some((p) => p.ipa) || direct.some((p) => p.ipa);
                  const built = buildWithWikitext(settledWt, true, lateExtra.prons, !lateExtra.failed || hasIpa);
                  onWikitextEnriched(lateExtra.failed && !hasIpa ? { ...built, _noCache: true } : built);
                })
                .catch((): undefined => undefined);
            }
            return { ...buildWithWikitext(settledWt, false, undefined, false), _noCache: true };
          }
          return buildWithWikitext(settledWt, false, undefined, true);
        }
        const restProns: Pronunciation[] | undefined =
          pronunciation && !/US\s|UK\s/.test(pronunciation)
            ? [{ ipa: pronunciation, accent: 'other', source: 'Wiktionary' }]
            : undefined;
        if (onWikitextEnriched) {
          void targetWtPromise
            .then(async (lateWt) => {
              if (!lateWt.text) {
                onWikitextEnriched({
                  definitions,
                  pronunciation: formatPronunciationLine(restProns) || pronunciation,
                  pronunciations: restProns,
                  etymology,
                  languages,
                  actualLanguage: shownKey,
                  capChecked: true,
                  _noCache: true,
                });
                return;
              }
              const extra = await fetchExtraNonEnglishPron(lateWt);
              const hasIpa = extra.prons.some((p) => p.ipa) || extractIpaFromWikitext(lateWt.text, shownKey, shownLangName).some((p) => p.ipa);
              const built = buildWithWikitext(lateWt, true, extra.prons, !extra.failed || hasIpa);
              onWikitextEnriched(extra.failed && !hasIpa ? { ...built, _noCache: true } : built);
            })
            .catch((): undefined => undefined);
        }
        return {
          definitions,
          pronunciation: formatPronunciationLine(restProns) || pronunciation,
          pronunciations: restProns,
          etymology,
          languages,
          actualLanguage: shownKey,
          capChecked: true,
          _noCache: true,
          ...(onWikitextEnriched ? { _wikitextPending: true } : {}),
        };
      } else {
        const pronunciations = await ipaPromise;
        const wtRes = await wikiTextPromise;
        const wordFamily = buildWordFamily({ surface: term, wikitext: wtRes.text, language, definitions: [] });
        return {
          definitions: [],
          pronunciations: pronunciations.length ? pronunciations : undefined,
          pronunciation: pronunciations.length ? formatPronunciationLine(pronunciations) : undefined,
          wordFamily: wordFamily.length ? wordFamily : undefined,
          ...(languages?.length ? { languages } : {}),
        };
      }

    } catch (error) {
      if (error instanceof DictionaryError && error.code === 'HTTP_404') {
        const pronunciations = await ipaPromise;
        const wtRes = await wikiTextPromise;
        const wordFamily = buildWordFamily({ surface: term, wikitext: wtRes.text, language, definitions: [] });
        return {
          definitions: [],
          pronunciations: pronunciations.length ? pronunciations : undefined,
          pronunciation: pronunciations.length ? formatPronunciationLine(pronunciations) : undefined,
          wordFamily: wordFamily.length ? wordFamily : undefined,
        };
      }
      console.warn(`Wiktionary API failed for "${text}":`, error);
      throw error;
    }
  }

  /** Wiktionary pages being fetched, so the lookup, its IPA and its pictures share one request. */
  private wikitextInFlight = new Map<string, Promise<{ text: string; failed: boolean }>>();
  /** In-memory wikitext cache parallel to wiktionaryPages so language-chip switches are instant. */
  private wikitextCache = new Map<string, string>();

  private getWiktionaryWikitextWithStatus(word: string): Promise<{ text: string; failed: boolean }> {
    const trimmed = word.trim();
    const head = isCapitalised(trimmed) ? trimmed : foldLatinHeadword(trimmed) || trimmed;
    if (!head) return Promise.resolve({ text: '', failed: false });
    const cached = this.wikitextCache.get(head);
    if (cached !== undefined) return Promise.resolve({ text: cached, failed: false });
    const pending = this.wikitextInFlight.get(head);
    if (pending) return pending;
    const p = this.fetchWiktionaryWikitextWithStatus(head)
      .then((res) => {
        if (res.text && !res.failed) {
          this.wikitextCache.set(head, res.text);
          if (this.wikitextCache.size > 120) this.wikitextCache.delete(this.wikitextCache.keys().next().value as string);
        }
        return res;
      })
      .finally(() => this.wikitextInFlight.delete(head));
    this.wikitextInFlight.set(head, p);
    return p;
  }

  private getWiktionaryWikitext(word: string): Promise<string> {
    return this.getWiktionaryWikitextWithStatus(word).then((r) => r.text);
  }

  private async fetchWiktionaryWikitextWithStatus(head: string): Promise<{ text: string; failed: boolean }> {
    const wrapped = await this.cachedSource(
      'wiktionaryWikitext',
      head,
      async () => {
        const parseUrl = `https://en.wiktionary.org/w/api.php?action=parse&page=${encodeURIComponent(head)}&prop=wikitext&format=json&origin=*`;
        try {
          const response = await this.request<{
            parse?: { wikitext?: { '*': string } };
            error?: { code?: string };
          }>(parseUrl, {
            headers: { 'User-Agent': DictionaryService.WIKIMEDIA_USER_AGENT },
            // Run in the 'first' lane so primary /page/definition/ ('now') always takes priority
            // when en.wiktionary.org is at MAX_PER_HOST, while still staying ahead of images ('later').
            slot: 'first',
          });
          if (response?.error) return '';
          return response?.parse?.wikitext?.['*'] || '';
        } catch (error) {
          if (error instanceof DictionaryError && (error.code === 'HTTP_404' || error.code === 'HTTP_400')) {
            return '';
          }
          throw error;
        }
      },
      (data) => data.length > 0,
    );
    return { text: wrapped.data || '', failed: wrapped.status === 'fail' };
  }

  private async expandWiktionaryPronTemplate(
    title: string,
    langCode: string,
    template: string,
  ): Promise<{ prons: Pronunciation[]; failed: boolean }> {
    const key = `${title}@${langCode}`;
    const wrapped = await this.cachedSource(
      'wiktionaryPronExpand',
      key,
      async () => {
        const url =
          `https://en.wiktionary.org/w/api.php?action=expandtemplates&title=${encodeURIComponent(title)}` +
          `&text=${encodeURIComponent(template)}&prop=wikitext&format=json&origin=*`;
        try {
          const response = await withBudget(
            this.request<{ expandtemplates?: { wikitext?: string }; error?: { code?: string } }>(url, {
              headers: { 'User-Agent': DictionaryService.WIKIMEDIA_USER_AGENT },
            }),
            2000,
            WIKTIONARY,
            1,
            'wiki.expandPron',
          );
          if (response?.error) return [];
          const expanded = response?.expandtemplates?.wikitext || '';
          return expanded ? extractIpaFromExpandedWikitext(expanded) : [];
        } catch (error) {
          if (error instanceof DictionaryError && (error.code === 'HTTP_404' || error.code === 'HTTP_400')) {
            return [];
          }
          throw error;
        }
      },
      (data) => Array.isArray(data) && data.length > 0,
    );
    return { prons: Array.isArray(wrapped.data) ? wrapped.data : [], failed: wrapped.status === 'fail' };
  }

  private static readonly NATIVE_WIKTIONARY_SUBDOMAINS = new Set([
    'fr', 'de', 'es', 'it', 'pt', 'ru', 'ja', 'zh', 'nl', 'sv', 'da', 'pl',
    'ko', 'ar', 'tr', 'vi', 'fi', 'no', 'cs', 'el', 'he', 'hu', 'ro', 'uk', 'id', 'ca',
  ]);

  private async fetchNativeWiktionaryPron(
    title: string,
    langCode: string,
  ): Promise<{ prons: Pronunciation[]; failed: boolean }> {
    const code = String(langCode || '').toLowerCase().split(/[-_]/)[0];
    if (!DictionaryService.NATIVE_WIKTIONARY_SUBDOMAINS.has(code)) return { prons: [], failed: false };
    const key = `${title}@${code}`;
    const wrapped = await this.cachedSource(
      'nativeWiktionaryPron',
      key,
      async () => {
        const url = `https://${code}.wiktionary.org/w/api.php?action=parse&page=${encodeURIComponent(title)}&prop=wikitext&format=json&origin=*`;
        try {
          const response = await withBudget(
            this.request<{ parse?: { wikitext?: { '*': string } }; error?: { code?: string } }>(url, {
              headers: { 'User-Agent': DictionaryService.WIKIMEDIA_USER_AGENT },
            }),
            2000,
            WIKTIONARY,
            1,
            `wiki.${code}.pron`,
          );
          if (response?.error) return [];
          const wt = response?.parse?.wikitext?.['*'] || '';
          return wt ? extractNativeEditionIpa(wt, code) : [];
        } catch (error) {
          if (error instanceof DictionaryError && (error.code === 'HTTP_404' || error.code === 'HTTP_400')) {
            return [];
          }
          throw error;
        }
      },
      (data) => Array.isArray(data) && data.length > 0,
    );
    return { prons: Array.isArray(wrapped.data) ? wrapped.data : [], failed: wrapped.status === 'fail' };
  }

  private async fetchWiktionaryIpaPage(word: string): Promise<Pronunciation[]> {
    const wikitext = await this.getWiktionaryWikitext(word);
    return wikitext ? extractIpaFromWikitext(wikitext) : [];
  }

  private async getWiktionaryIpa(text: string): Promise<Pronunciation[]> {
    const head = foldLatinHeadword(text);
    if (!head) return [];
    return this.fetchWiktionaryIpaPage(head);
  }

  /**
   * Oxford Dictionary API
   */
  private async getOxfordData(text: string): Promise<{
    word: string;
    pronunciation?: string;
    definitions: Definition[];
    etymology?: string;
  } | null> {
    if (!this.oxfordAppId || !this.oxfordAppKey) return null;
    try {
      const url = `https://od-api.oxforddictionaries.com/api/v2/entries/en-gb/${encodeURIComponent(text.toLowerCase())}`;
      const response = await this.request<any>(url, {
        headers: {
          'app_id': this.oxfordAppId,
          'app_key': this.oxfordAppKey
        }
      });

      const results = response?.results || [];
      if (!Array.isArray(results) || results.length === 0) return null;

      const lexicalEntries = results[0]?.lexicalEntries || [];
      if (!Array.isArray(lexicalEntries) || lexicalEntries.length === 0) return null;

      let pronunciation: string | undefined;
      let etymology: string | undefined;
      const definitions: Definition[] = [];
      const textItems = (arr: unknown): string[] =>
        Array.isArray(arr) ? arr.map((x: any) => String(x?.text || x?.id || '').trim()).filter(Boolean) : [];
      for (const lex of lexicalEntries) {
        const pos = this.normalizePartOfSpeech(lex?.lexicalCategory?.id || '');
        for (const ent of Array.isArray(lex?.entries) ? lex.entries : []) {
          if (!pronunciation) pronunciation = ent?.pronunciations?.find((p: any) => p?.phoneticSpelling)?.phoneticSpelling;
          if (!etymology && Array.isArray(ent?.etymologies)) etymology = ent.etymologies[0];
          const entGrammar = textItems(ent?.grammaticalFeatures);
          for (const s of Array.isArray(ent?.senses) ? ent.senses : []) {
            if (s?.definitions && s.definitions[0]) {
              const grammar = [...new Set([...entGrammar, ...textItems(s.grammaticalFeatures)])];
              const labels = [...new Set([...textItems(s.registers), ...textItems(s.domains), ...textItems(s.regions)])];
              definitions.push({
                partOfSpeech: pos,
                meaning: s.definitions[0],
                ...(grammar.length ? { grammar } : {}),
                ...(labels.length ? { labels } : {}),
                examples: Array.isArray(s.examples) ? s.examples.map((ex: any) => ex?.text).filter(Boolean) : [],
                synonyms: Array.isArray(s.synonyms) ? s.synonyms.map((syn: any) => syn?.text).filter(Boolean) : [],
                antonyms: Array.isArray(s.antonyms) ? s.antonyms.map((ant: any) => ant?.text).filter(Boolean) : [],
                source: 'Oxford Dictionary API'
              });
            }
          }
        }
      }

      return {
        word: response?.word || text,
        pronunciation,
        definitions,
        etymology
      };
    } catch (error) {
      if (error instanceof DictionaryError && error.code === 'HTTP_404') return null;
      console.warn(`Oxford Dictionary API failed for "${text}":`, error);
      throw error;
    }
  }

  /**
   * WordsAPI via RapidAPI
   */
  private async getWordsApiData(text: string): Promise<{
    word: string;
    pronunciation?: string;
    definitions: Definition[];
    synonyms?: string[];
    antonyms?: string[];
  } | null> {
    if (!this.wordsApiKey) return null;
    try {
      const url = `https://${this.wordsApiHost}/words/${encodeURIComponent(text.toLowerCase())}`;
      const response = await this.request<any>(url, {
        headers: {
          'X-RapidAPI-Key': this.wordsApiKey,
          'X-RapidAPI-Host': this.wordsApiHost
        }
      });

      const results = response?.results || [];
      const definitions: Definition[] = [];
      const synonyms: string[] = [];
      const antonyms: string[] = [];
      const pronunciation = (response?.pronunciation && (response.pronunciation.all || response.pronunciation)) || undefined;

      for (const r of results) {
        if (r?.definition) {
          const inline = extractInlineSenseNotes(String(r.definition));
          const extraLabels = [
            ...(Array.isArray(r.inCategory) ? r.inCategory : []),
            ...(Array.isArray(r.usageOf) ? r.usageOf : []),
            ...(Array.isArray(r.regionOf) ? r.regionOf : []),
          ]
            .map((x: unknown) => String(x || '').trim())
            .filter(Boolean);
          const labels = [...new Set([...inline.labels, ...extraLabels])];
          definitions.push({
            partOfSpeech: this.normalizePartOfSpeech(r.partOfSpeech || ''),
            meaning: inline.meaning || r.definition,
            ...(inline.grammar.length ? { grammar: inline.grammar } : {}),
            ...(labels.length ? { labels } : {}),
            examples: Array.isArray(r.examples) ? r.examples : [],
            synonyms: Array.isArray(r.synonyms) ? r.synonyms : [],
            antonyms: Array.isArray(r.antonyms) ? r.antonyms : [],
            source: 'WordsAPI'
          });
        }
        if (Array.isArray(r?.synonyms)) synonyms.push(...r.synonyms);
        if (Array.isArray(r?.antonyms)) antonyms.push(...r.antonyms);
      }

      return {
        word: response?.word || text,
        pronunciation,
        definitions,
        synonyms: [...new Set(synonyms)],
        antonyms: [...new Set(antonyms)]
      };
    } catch (error) {
      if (error instanceof DictionaryError && error.code === 'HTTP_404') return null;
      console.warn(`WordsAPI failed for "${text}":`, error);
      throw error;
    }
  }

  /**
   * Collins Dictionary via RapidAPI (defensive parsing due to varied shapes)
   */
  private async getCollinsData(text: string): Promise<{
    word: string;
    definitions: Definition[];
    examples: string[];
  } | null> {
    if (!this.collinsApiKey || !this.collinsApiHost) return null;
    try {
      const url = `https://${this.collinsApiHost}/api/v1/dictionaries/english/entries/${encodeURIComponent(text.toLowerCase())}`;
      const response = await this.request<any>(url, {
        headers: {
          'X-RapidAPI-Key': this.collinsApiKey,
          'X-RapidAPI-Host': this.collinsApiHost
        }
      });

      const definitions: Definition[] = [];
      const examples: string[] = [];

      const entries = response?.entries || response || [];
      const arr = Array.isArray(entries) ? entries : [];
      for (const e of arr) {
        const senses = e?.senses || e?.sensesList || e?.entryContent || [];
        const senseArr = Array.isArray(senses) ? senses : [];
        for (const s of senseArr) {
          const def = s?.definition || s?.def || s?.sense || s?.text;
          if (typeof def === 'string' && def.trim()) {
            const exs = Array.isArray(s?.examples) ? s.examples.map((x: any) => (x?.text || x)).filter(Boolean) : [];
            definitions.push({
              partOfSpeech: this.normalizePartOfSpeech(s?.pos || s?.partOfSpeech || ''),
              meaning: def,
              examples: exs,
              source: 'Collins Dictionary API'
            });
            examples.push(...exs);
          }
        }
      }

      return { word: text, definitions, examples };
    } catch (error) {
      if (error instanceof DictionaryError && error.code === 'HTTP_404') return null;
      console.warn(`Collins API failed for "${text}":`, error);
      throw error;
    }
  }

  /**
   * Youdao (Zh-EN) signed request
   */
  private async getYoudaoData(text: string, from: string, to: string): Promise<{
    word: string;
    pronunciation?: string;
    definitions: Definition[];
    translations: Translation[];
  } | null> {
    if (!this.youdaoAppKey || !this.youdaoAppSecret) return null;

    const salt = Date.now().toString();
    const curtime = Math.round(Date.now() / 1000).toString();
    const input = text.length > 20 ? `${text.substring(0, 10)}${text.length}${text.substring(text.length - 10)}` : text;
    const str1 = `${this.youdaoAppKey}${input}${salt}${curtime}${this.youdaoAppSecret}`;
    const sign = await Promise.resolve(getSha256Hex()(str1));

    const params = new URLSearchParams({
      q: text,
      from,
      to,
      appKey: this.youdaoAppKey,
      salt,
      sign,
      signType: 'v3',
      curtime,
    });

    try {
      const response = await this.request<any>('https://openapi.youdao.com/api', {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: params.toString()
      });

      if (!response) throw new DictionaryError('Empty Youdao response', 'NETWORK', true);
      if (response.errorCode !== '0') {
        throw new DictionaryError(`Youdao API error ${response.errorCode}`, `YOUDAO_${response.errorCode}`, true);
      }

      const defs: Definition[] = [];
      if (response.basic && response.basic.explains) {
        for (const ex of response.basic.explains as string[]) {
          defs.push({ partOfSpeech: 'definition', meaning: ex, source: 'Youdao API' });
        }
      }

      if (Array.isArray(response.web)) {
        for (const w of response.web as Array<{ key: string; value: string[] }>) {
          if (w && w.key && Array.isArray(w.value)) {
            defs.push({ partOfSpeech: 'web-translation', meaning: `${w.key}: ${w.value.join(', ')}` , source: 'Youdao API' });
          }
        }
      }

      const translations: Translation[] = Array.isArray(response.translation)
        ? (response.translation as string[]).map((t: string) => ({ language: to, text: t, source: 'Youdao API' }))
        : [];

      return {
        word: text,
        pronunciation: response.basic?.phonetic,
        definitions: defs,
        translations
      };
    } catch (error) {
      console.warn(`Youdao API failed for "${text}":`, error);
      throw error;
    }
  }

  /** CC-CEDICT lookup */
  private getCcCedictData(text: string): Definition[] {
    const entry = this.ccCedictData.get(text);
    if (!entry) return [];
    return [{ partOfSpeech: 'definition', meaning: entry, source: 'CC-CEDICT' }];
  }

  /** Caps a slow source so it cannot hold up the whole aggregation; the cap follows the network (withBudget). */
  private withTimeout<T>(promise: Promise<T>, ms: number, fallback: T): Promise<T> {
    return withBudget(promise, ms, [], 1, 'source').catch(() => fallback);
  }

  private static readonly DATAMUSE_POS: Record<string, string> = {
    n: 'noun',
    N: 'noun',
    v: 'verb',
    adj: 'adjective',
    adv: 'adverb',
    u: 'unknown'
  };

  /**
   * Datamuse: keyless English lexical API. Supplies WordNet-derived glosses and
   * synonyms, and (`md=r`) an ARPAbet pronunciation for words CMUdict lacks, such as
   * "holon" and "operon", which becomes the US IPA when no other source transcribes the word.
   * Free for non-commercial use; an API key becomes mandatory in 2027.
   * https://www.datamuse.com/api/
   */
  private async getDatamuseData(text: string): Promise<{
    definitions: Definition[];
    synonyms: string[];
    ipa?: string;
    defHeadword?: string;
    posOrder?: string[];
    rankedHints?: Array<{ partOfSpeech: string; meaning: string }>;
  }> {
    const empty = { definitions: [] as Definition[], synonyms: [] as string[] };
    const word = text.toLocaleLowerCase();
    if (!/^[\p{L}][\p{L}'\- ]{0,40}$/u.test(word)) return empty;

    const encoded = encodeURIComponent(word);
    const [entries, related] = await Promise.all([
      // Shared with pluralHasOwnSense, which reads the same entry.
      withBudget(
        datamuseEntry(getHttp(), word).then((hit): any[] => (hit ? [hit] : [])),
        2500,
        DATAMUSE,
        1,
        'datamuse.sp',
      ),
      withBudget(
        this.request<any[]>(`https://api.datamuse.com/words?rel_syn=${encoded}&max=8`),
        2500,
        DATAMUSE,
        1,
        'datamuse.syn',
      ).catch((): any[] => []),
    ]);

    const definitions: Definition[] = [];
    const rankedHints: Array<{ partOfSpeech: string; meaning: string }> = [];
    const top = Array.isArray(entries) ? entries[0] : null;
    // `sp=` is a wildcard match, so confirm we got the word we asked for.
    const exact = !!top && typeof top.word === 'string' && top.word.toLocaleLowerCase() === word;
    const rawHeadword = exact && typeof top?.defHeadword === 'string' ? top.defHeadword.trim() : '';
    const defHeadword = rawHeadword && rawHeadword.toLocaleLowerCase() !== word ? rawHeadword : '';
    // When Datamuse substitutes a different base lemma (e.g. "reads" -> "read", "running" -> "run"),
    // its defs, posOrder, and rankedHints belong to the base lemma, NOT the inflected form. Keep only
    // IPA and defHeadword metadata so base-lemma senses never mix onto an inflected form's page.
    const posOrder = exact && !defHeadword ? datamusePosOrder(top) : [];
    const caseOnlyProper = !!rawHeadword && !defHeadword && rawHeadword !== word && text === word && /[A-Z]/.test(rawHeadword);
    // "pron:HH AA1 L AH0 N " (ARPAbet, as in CMUdict). One word only: a phrase's tag
    // runs its words together with no break.
    const pronTag = exact && !/\s/.test(word) && Array.isArray(top.tags)
      ? top.tags.find((t: unknown) => typeof t === 'string' && t.startsWith('pron:'))
      : undefined;
    const ipa = pronTag ? arpabetToIpa(String(pronTag).slice(5)) : '';
    if (exact && !defHeadword && Array.isArray(top.defs)) {
      for (const raw of top.defs.slice(0, 12)) {
        const [pos, ...rest] = String(raw).split('\t');
        const rawMeaning = rest.join('\t').trim();
        if (!rawMeaning) continue;
        const partOfSpeech = DictionaryService.DATAMUSE_POS[pos] || pos || 'unknown';
        const isProper = pos === 'N' || caseOnlyProper;
        const inline = extractInlineSenseNotes(rawMeaning);
        const meaning = inline.meaning || rawMeaning;
        definitions.push({
          partOfSpeech,
          meaning,
          ...(inline.grammar.length ? { grammar: inline.grammar } : {}),
          ...(inline.labels.length ? { labels: inline.labels } : {}),
          ...(isProper ? { properNoun: true } : {}),
          source: 'Datamuse',
          // No defHeadword: WordNet defines this very form ("savings": a fund of money), as
          // pluralHasOwnSense judges it, rather than lending it its lemma's senses.
          ...(!top.defHeadword && !caseOnlyProper && isOwnNounGloss(String(raw)) ? { ownSense: true } : {}),
        });
        if (!isProper) rankedHints.push({ partOfSpeech, meaning });
      }
    }

    const synonyms = Array.isArray(related)
      ? related.map((r: any) => r?.word).filter((w: any): w is string => typeof w === 'string' && w.length > 0)
      : [];

    return {
      definitions,
      synonyms,
      ...(ipa ? { ipa } : {}),
      ...(defHeadword ? { defHeadword } : {}),
      ...(posOrder.length ? { posOrder } : {}),
      ...(rankedHints.length ? { rankedHints } : {}),
    };
  }

  /**
   * Tatoeba: CC-BY corpus of human-written example sentences with translations.
   * Uses the public search endpoint; the bulk export is the offline alternative.
   */
  private async getTatoebaExamples(text: string, sourceLanguage: string, targetLanguage: string): Promise<string[]> {
    const term = text.trim();
    if (!term || term.length > 40) return [];

    const iso3: Record<string, string> = {
      en: 'eng', zh: 'cmn', ja: 'jpn', ko: 'kor', fr: 'fra',
      de: 'deu', es: 'spa', it: 'ita', ru: 'rus', pt: 'por'
    };
    const from = iso3[sourceLanguage] || 'eng';
    const to = iso3[targetLanguage] || 'cmn';
    if (from === to) return [];

    let failed = false;
    const search = (pair: string) =>
      withBudget(
        this.request<any>(
          `https://tatoeba.org/en/api_v0/search?from=${from}${pair}&query=${encodeURIComponent(term)}&sort=relevance`,
        ),
        2500,
        [],
        1,
        'tatoeba',
      ).catch((): null => {
        failed = true;
        return null;
      });
    // `to=` keeps only sentences translated into that language; many words have none,
    // so fall back to untranslated source sentences rather than showing nothing.
    let results = (await search(`&to=${to}`))?.results;
    if (!Array.isArray(results) || results.length === 0) results = (await search(''))?.results;
    if (!Array.isArray(results)) {
      if (failed) throw new DictionaryError('Tatoeba request failed', 'NETWORK', true);
      return [];
    }

    const examples: string[] = [];
    for (const item of results.slice(0, 4)) {
      const original = typeof item?.text === 'string' ? item.text.trim() : '';
      if (!original) continue;

      let rendered = original;
      const groups = Array.isArray(item?.translations) ? item.translations.flat() : [];
      const match = groups.find((t: any) => t && t.lang === to && typeof t.text === 'string');
      if (match) rendered = `${original} — ${match.text.trim()}`;

      examples.push(rendered);
    }

    return examples;
  }

  /**
   * Did-you-mean list for selections that resolved to nothing. Both endpoints
   * tolerate punctuation and typos, which makes them a good last resort.
   */
  private async fetchSpellingSuggestions(text: string): Promise<string[]> {
    const term = text.trim();
    if (!term || term.length > 40) return [];
    const encoded = encodeURIComponent(term);

    const dmP = this.withTimeout(
      this.request<any[]>(`https://api.datamuse.com/sug?s=${encoded}&max=6`).catch((): any[] => []),
      2000,
      [] as any[],
    );
    const wkP = this.withTimeout(
      this.request<any[]>(
        `https://en.wiktionary.org/w/api.php?action=opensearch&format=json&limit=6&search=${encoded}`,
        {
          headers: { 'User-Agent': DictionaryService.WIKIMEDIA_USER_AGENT },
          slot: 'later',
          hedge: false,
          timeoutMs: 2500,
        },
      ).catch((): any[] => []),
      2000,
      [] as any[],
    );

    // Once either endpoint returns suggestions, give the other a short 250ms grace window
    // instead of holding "Did you mean …" for the full 2s timeout of a slow straggler.
    let datamuse: any[] = [];
    let wiktionary: any[] = [];
    await new Promise<void>((resolve) => {
      let remaining = 2;
      let grace: ReturnType<typeof setTimeout> | null = null;
      const done = () => {
        if (grace) {
          clearTimeout(grace);
          grace = null;
        }
        resolve();
      };
      const onHit = (nonEmpty: boolean) => {
        remaining -= 1;
        if (remaining <= 0) return done();
        if (nonEmpty && !grace) grace = setTimeout(done, 250);
      };
      void dmP.then((r) => {
        datamuse = Array.isArray(r) ? r : [];
        onHit(datamuse.length > 0);
      });
      void wkP.then((r) => {
        wiktionary = Array.isArray(r) ? r : [];
        onHit(Array.isArray(wiktionary[1]) && wiktionary[1].length > 0);
      });
    });

    const out: string[] = [];
    const seen = new Set<string>([term.toLocaleLowerCase()]);

    const add = (word: unknown) => {
      if (typeof word !== 'string') return;
      const key = word.toLocaleLowerCase();
      if (!key || seen.has(key) || out.length >= 6) return;
      seen.add(key);
      out.push(word);
    };

    if (Array.isArray(datamuse)) datamuse.forEach((d: any) => add(d?.word));
    // opensearch returns [query, [titles], [descriptions], [urls]]
    if (Array.isArray(wiktionary) && Array.isArray(wiktionary[1])) wiktionary[1].forEach(add);

    return out;
  }

  /**
   * Fetches etymology from multiple sources for comprehensive coverage
   */
  private async fetchEtymologyFromMultipleSources(
    text: string,
    bucketWord?: string,
    onMiss?: () => void,
    language?: string,
    onPartial?: (partial: EtymologyResult) => void,
  ): Promise<EtymologyResult | undefined> {
    const cleanWord = this.cleanWordForEtymology(text);
    const cacheKey = cleanWord || text;
    const langCode = (language || '').toLowerCase().split('-')[0];
    const wiktKey = langCode && langCode !== 'en' && langCode !== 'auto' ? `${cacheKey}@${langCode}` : cacheKey;
    const bucket = bucketWord || cacheKey;

    let wiktionaryEtymology: { text: string; chain?: EtymologyLink[] } | undefined;
    let etymonlineEtymology: EtymonlineResult | undefined;
    let youdaoEtymology: string | undefined;
    let oxfordEtymology: string | undefined;

    const assemble = (): EtymologyResult | undefined => {
      const labeled: string[] = [];
      let chain: EtymologyLink[] | undefined;
      const filteredYoudao = filterSerializedYoudaoEtymologies(youdaoEtymology, {
        hasWiktionary: !!wiktionaryEtymology?.text,
        hasEtymonline: !!etymonlineEtymology?.text,
      });
      if (wiktionaryEtymology?.text) {
        labeled.push(`[Wiktionary]\n${wiktionaryEtymology.text}`);
        chain = wiktionaryEtymology.chain;
      }
      if (etymonlineEtymology?.text) {
        labeled.push(`[Etymonline]\n${etymonlineEtymology.text}`);
      }
      if (filteredYoudao) {
        labeled.push(filteredYoudao);
      }
      if (oxfordEtymology) {
        labeled.push(`[Oxford]\n${oxfordEtymology}`);
      }
      const unavailable = etymonlineEtymology?.unavailable ? [etymonlineEtymology.unavailable] : undefined;
      if (labeled.length === 0 && !unavailable?.length) return undefined;
      return {
        text: labeled.length ? labeled.join('\n\n--- Alternative etymology ---\n\n') : undefined,
        chain,
        unavailable,
      };
    };

    const emitPartial = () => {
      if (!onPartial) return;
      const partial = assemble();
      if (partial?.text) onPartial(partial);
    };

    // Per-source budgets: a 502 on Etymonline must not discard Wiktionary/Youdao.
    // Stream each source as it lands so fast Wiktionary/Youdao etymologies render immediately
    // while slower Etymonline finishes in the background.
    await Promise.all([
      this.cachedSource(
        'ety-wiktionary',
        wiktKey,
        () => withBudget(this.fetchEtymologyFromWikitext(text, language), 4500, [], 1, 'ety.wiktionary'),
        (d) => !!(d && d.text),
        bucket,
        onMiss,
      ).then((w) => {
        wiktionaryEtymology = w.data;
        if (wiktionaryEtymology?.text) emitPartial();
      }),
      this.cachedSource(
        'ety-etymonline',
        cacheKey,
        async () => {
          const res = await withBudget(this.fetchEtymologyFromEtymonline(text), 10000, 'www.etymonline.com', 1, 'ety.etymonline');
          if (res?.unavailable) throw new EtymologyUnavailableError(res.unavailable);
          return res;
        },
        (d) => !!(d && d.text),
        bucket,
        onMiss,
      ).then((w) => {
        etymonlineEtymology =
          w.status === 'fail'
            ? w.error instanceof EtymologyUnavailableError
              ? { unavailable: w.error.info }
              : etymonlineUnavailable(cleanWord, etymologyErrorCode(w.error))
            : w.data;
        if (etymonlineEtymology?.text) emitPartial();
      }),
      this.cachedSource(
        'ety-youdao',
        cacheKey,
        () => withBudget(this.fetchEtymologyFromYoudao(text), 12000, [], 1, 'ety.youdao'),
        (d) => typeof d === 'string' && d.length > 0,
        bucket,
        onMiss,
      ).then((w) => {
        youdaoEtymology = w.data;
        if (youdaoEtymology) emitPartial();
      }),
      this.oxfordAppId && this.oxfordAppKey
        ? this.cachedSource(
            'ety-oxford',
            cacheKey,
            () => withBudget(this.fetchEtymologyFromOxford(text), 3500, [], 1, 'ety.oxford'),
            (d) => typeof d === 'string' && d.length > 0,
            bucket,
            onMiss,
          ).then((w) => {
            oxfordEtymology = w.data;
            if (oxfordEtymology) emitPartial();
          })
        : Promise.resolve(),
    ]);

    return assemble();
  }

  /**
     * Helper utility to extract clean word tokens for external web endpoints
     */
  private cleanWordForEtymology(text: string): string {
    if (!text) return '';
    // `\w` is ASCII-only in JavaScript, so the previous edge-strip destroyed
    // accented Latin ("café" -> "caf") and emptied every CJK query.
    return trimEdges(sanitize(text)).toLocaleLowerCase();
  }

  /**
   * Fetches etymology from Etymonline safely without crashing on HTML
   */
  private async fetchEtymologyFromEtymonline(text: string): Promise<EtymonlineResult | undefined> {
    const cleanWord = this.cleanWordForEtymology(text);
    if (!cleanWord) return undefined;

    // The site's own JSON endpoint answers without the Cloudflare page challenge
    // that guards /word/ pages, so it comes first and the HTML scrape is the fallback.
    try {
      const fromApi = await this.fetchEtymonlineApi(cleanWord);
      if (fromApi !== undefined) return fromApi.text ? fromApi : undefined;
    } catch (error) {
      console.warn(`Etymonline API failed for "${cleanWord}", trying the page:`, error);
    }

    try {
      const url = `https://www.etymonline.com/word/${encodeURIComponent(cleanWord)}`;
      const headers = {
        'User-Agent':
          'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/132.0.0.0 Safari/537.36',
        Accept: 'text/html,application/xhtml+xml',
        'Accept-Language': 'en-US,en;q=0.9',
        Referer: 'https://www.etymonline.com/',
      };
      let html = '';
      for (let attempt = 0; attempt < 2; attempt++) {
        const response = await getHttp().requestText(url, { headers, timeoutMs: 8000 });
        if (response.ok) {
          html = response.text;
          break;
        }
        const retryable = [429, 502, 503, 504].includes(response.status);
        console.warn(`Etymonline returned HTTP ${response.status} for ${cleanWord}${retryable && attempt === 0 ? ', retrying' : ''}`);
        if (!retryable || attempt === 1) {
          return response.status === 404 ? undefined : etymonlineUnavailable(cleanWord, `HTTP_${response.status}`);
        }
        await new Promise((r) => setTimeout(r, 450));
      }
      if (!html) return undefined;
      // A page about another word (a redirect followed from "coverness" to "cover") is a miss.
      // Its canonical address names the word it is about.
      const pageWord =
        /<link[^>]+rel=["']canonical["'][^>]+href=["'][^"']*\/word\/([^"'?#/]+)/i.exec(html)?.[1] ||
        /property=["']og:url["'][^>]+content=["'][^"']*\/word\/([^"'?#/]+)/i.exec(html)?.[1];
      if (pageWord && !sameHeadword(safeDecode(pageWord), cleanWord)) return undefined;
      let raw = '';

      const proseBlocks = Array.from(html.matchAll(/<section[^>]*class="[^"]*prose-lg[^"]*"[^>]*>([\s\S]{0,16000}?)<\/section>/gi));
      if (proseBlocks.length) {
        const sections = proseBlocks
          .map((m) => this.etymonlineHtmlToStructured(m[1]))
          .filter((p) => p.length > 24 && !/go-to source|internet'?s go-to/i.test(p));
        if (sections.length) raw = sections.slice(0, 8).join('\n\n');
      }

      if (!raw) {
        const og =
          html.match(/property=["']og:description["']\s+content=["']([^"']+)["']/i) ||
          html.match(/content=["']([^"']+)["']\s+property=["']og:description["']/i) ||
          html.match(/name=["']description["']\s+content=["']([^"']+)["']/i);
        if (og?.[1]) raw = this.etymonlineHtmlToStructured(og[1]);
      }

      if (!raw) {
        const jsonLd = html.match(
          /"@type"\s*:\s*"DefinedTerm"[\s\S]{0,400}?"description"\s*:\s*"((?:\\.|[^"\\])*)"/i,
        );
        if (jsonLd?.[1]) raw = this.etymonlineHtmlToStructured(jsonLd[1]);
      }

      if (!raw) {
        const legacy =
          html.match(/<dd[^>]*>([\s\S]*?)<\/dd>/i) ||
          html.match(/<section[^>]*class="[^"]*word__defination[^"]*"[^>]*>([\s\S]*?)<\/section>/i);
        if (legacy?.[1]) raw = this.etymonlineHtmlToStructured(legacy[1]);
      }

      if (!raw) return undefined;

      const etymology = raw.replace(/\u2026/g, '...').trim();

      // Site-wide marketing / miss-page meta — not a word etymology.
      if (
        /go-to source|internet'?s go-to|the online etymology dictionary\s*\(/i.test(etymology) ||
        /quick and reliable accounts of the origin/i.test(etymology)
      ) {
        return undefined;
      }

      if (etymology.length > 20) {
        return { text: etymology };
      }
    } catch (error) {
      console.warn(`Etymonline fetch failed for "${cleanWord}":`, error);
      return etymonlineUnavailable(cleanWord, etymologyErrorCode(error));
    }

    return undefined;
  }

  /**
   * Convert Etymonline semantic HTML (`<p>`, `<blockquote>`, `<span class="foreign">`,
   * `<strong>`, `<a href="/word/...">`) into our structured plain-text representation
   * without collapsing paragraph breaks, breaking adjacent inline spans, or using
   * lossy `String.fromCharCode` on astral code points.
   */
  private etymonlineHtmlToStructured(html: string): string {
    if (!html) return '';
    // Decode &amp; LAST so &amp;lt; never double-decodes into a real tag.
    const decodeEntities = (s: string) =>
      s
        .replace(/&nbsp;/gi, ' ')
        .replace(/&quot;/gi, '"')
        .replace(/&#39;|&apos;/gi, "'")
        .replace(/&mdash;/gi, '—')
        .replace(/&ndash;/gi, '–')
        .replace(/&lt;/gi, '<')
        .replace(/&gt;/gi, '>')
        .replace(/&#x([0-9a-f]+);/gi, (_: string, h: string) => {
          const cp = parseInt(h, 16);
          return Number.isFinite(cp) && cp >= 0 && cp <= 0x10ffff ? String.fromCodePoint(cp) : '';
        })
        .replace(/&#(\d+);/g, (_: string, n: string) => {
          const cp = parseInt(n, 10);
          return Number.isFinite(cp) && cp >= 0 && cp <= 0x10ffff ? String.fromCodePoint(cp) : '';
        })
        .replace(/&amp;/gi, '&');

    const cleanInline = (fragment: string): string => {
      // Preserve only our flat safe inline subset (<i>, <b>, <a data-ref="...">).
      // Any nested tags inside an already-matched span (e.g. <span class="foreign"><a ...>)
      // are flattened cleanly so private-use placeholders can never nest or leak.
      const tokens: string[] = [];
      const stash = (tag: string) => {
        const id = `\uE000${tokens.length}\uE001`;
        tokens.push(tag);
        return id;
      };
      const hasPlaceholder = (inner: string) => /\uE000\d+\uE001/.test(inner);

      let s = fragment
        .replace(/<br\s*\/?>/gi, ' ')
        .replace(
          /<a\b[^>]*href=["'](?:https?:\/\/(?:www\.)?etymonline\.com)?\/word\/([^"'?#]+)[^"']*["'][^>]*>([\s\S]*?)<\/a>/gi,
          (_m, rawTarget: string, inner: string) => {
            const target = safeDecode(rawTarget).replace(/_/g, ' ').trim();
            const label = decodeEntities(inner.replace(/<[^>]+>/g, '')).replace(/\s+/g, ' ').trim();
            if (!target || !label) return label;
            return stash(`<a data-ref="${target.replace(/"/g, '')}">${label}</a>`);
          },
        )
        .replace(
          /<span\b[^>]*class=["'][^"']*\bforeign\b[^"']*["'][^>]*>([\s\S]*?)<\/span>/gi,
          (_m, inner: string) => {
            if (hasPlaceholder(inner)) return inner;
            const text = decodeEntities(inner.replace(/<[^>]+>/g, '')).replace(/\s+/g, ' ').trim();
            return text ? stash(`<i>${text}</i>`) : '';
          },
        )
        .replace(/<(?:em|i)\b[^>]*>([\s\S]*?)<\/(?:em|i)>/gi, (_m, inner: string) => {
          if (hasPlaceholder(inner)) return inner;
          const text = decodeEntities(inner.replace(/<[^>]+>/g, '')).replace(/\s+/g, ' ').trim();
          return text ? stash(`<i>${text}</i>`) : '';
        })
        .replace(/<(?:strong|b)\b[^>]*>([\s\S]*?)<\/(?:strong|b)>/gi, (_m, inner: string) => {
          if (hasPlaceholder(inner)) return inner;
          const text = decodeEntities(inner.replace(/<[^>]+>/g, '')).replace(/\s+/g, ' ').trim();
          return text ? stash(`<b>${text}</b>`) : '';
        });

      // Strip remaining tags WITHOUT inserting stray spaces between adjacent inline spans.
      s = decodeEntities(s.replace(/<[^>]+>/g, ''))
        .replace(/[ \t\r\n]+/g, ' ')
        .replace(/\s*See origin and meaning of .+$/i, '')
        .trim();

      return s.replace(/\uE000(\d+)\uE001/g, (_m, idx: string) => tokens[Number(idx)] || '');
    };

    const hasBlocks = /<(?:p|blockquote)\b/i.test(html);
    if (!hasBlocks) return cleanInline(html);

    const blocks: string[] = [];
    // Walk top-level <blockquote ...>...</blockquote> and <p ...>...</p> in document order.
    const blockRe = /<blockquote\b[^>]*>([\s\S]*?)<\/blockquote>|<p\b[^>]*>([\s\S]*?)<\/p>/gi;
    let m: RegExpExecArray | null;
    while ((m = blockRe.exec(html)) !== null) {
      if (m[1] !== undefined) {
        const inner = cleanInline(m[1].replace(/<\/?p\b[^>]*>/gi, ' '));
        if (inner) blocks.push(`> ${inner}`);
      } else if (m[2] !== undefined) {
        const inner = cleanInline(m[2]);
        if (inner) blocks.push(inner);
      }
    }
    return blocks.length ? blocks.join('\n\n') : cleanInline(html);
  }

  /**
   * Etymonline's `/api/etymology?word=` JSON. Returns `{}` for a confirmed miss,
   * `undefined` when the response is not usable so the caller can try the page.
   */
  private async fetchEtymonlineApi(word: string, redirected = false): Promise<EtymonlineResult | undefined> {
    const response = await getHttp().requestText(
      `https://www.etymonline.com/api/etymology?word=${encodeURIComponent(word)}`,
      { headers: { Accept: 'application/json' }, timeoutMs: 8000 },
    );
    if (!response.ok) return undefined;
    let payload: {
      code?: number;
      data?: {
        items?: Array<{
          replaced?: string;
          vocabularies?: Array<{
            word?: string;
            property?: string;
            first_recorded?: string;
            etymology?: string;
            etymology_plain?: string;
          }>;
        }>;
      };
    };
    try {
      payload = JSON.parse(response.text);
    } catch {
      return undefined;
    }
    // 10001 is the API's "Resource does not exist".
    if (payload.code === 10001) return {};
    if (payload.code !== 200 || !Array.isArray(payload.data?.items)) return undefined;

    const entries: string[] = [];
    let replaced: string | undefined;
    for (const item of payload.data.items) {
      if (typeof item.replaced === 'string' && item.replaced) replaced = item.replaced;
      for (const v of item.vocabularies || []) {
        if (v.word && !sameHeadword(v.word, word)) continue;
        const body = v.etymology
          ? this.etymonlineHtmlToStructured(v.etymology)
          : String(v.etymology_plain || '').replace(/\s+/g, ' ').trim();
        if (body.length < 12) continue;
        const baseHead = [v.word, v.property].filter(Boolean).join(' ').trim();
        const recorded = String(v.first_recorded || '').trim();
        const head = baseHead && recorded ? `${baseHead} · ${recorded}` : baseHead;
        entries.push(head ? `### ${head}\n\n${body}` : body);
        if (entries.length >= 8) break;
      }
      if (entries.length >= 8) break;
    }
    if (entries.length) return { text: entries.join('\n\n') };
    // "café" comes back as { replaced: "cafe" } with no entries. Etymonline also "replaces" a word
    // it lacks with a different one ("coverness" with "cover"); that is a miss, not the word.
    if (replaced && !redirected && replaced !== word && sameHeadword(replaced, word)) return this.fetchEtymonlineApi(replaced, true);
    return {};
  }

  /**
   * Youdao mobile jsonapi — includes Chinese etymology snippets (童理民 and others).
   * No API key required for this public endpoint.
   */
  private async fetchEtymologyFromYoudao(text: string): Promise<string | undefined> {
    const cleanWord = this.cleanWordForEtymology(text);
    if (!cleanWord || cleanWord.length > 48) return undefined;

    const q = encodeURIComponent(cleanWord);
    const dicts = encodeURIComponent('{"count":1,"dicts":[["etym"]]}');
    const urls = [
      `https://dict.youdao.com/jsonapi?jsonversion=2&client=mobile&le=en&q=${q}&dicts=${dicts}`,
      `https://dict.youdao.com/jsonapi?jsonversion=2&client=mobile&le=en&q=${q}`,
      `http://dict.youdao.com/jsonapi?jsonversion=2&client=mobile&le=en&q=${q}&dicts=${dicts}`,
    ];
    const headers = {
      'User-Agent':
        'Mozilla/5.0 (Linux; Android 12) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Mobile Safari/537.36',
      Accept: 'application/json,text/plain,*/*',
    };
    let etyms: any;
    let anyOkOr404 = false;
    let lastError: unknown;
    for (const url of urls) {
      try {
        const response = await getHttp().requestText(url, { headers, timeoutMs: 5000 });
        if (response.status === 404) {
          anyOkOr404 = true;
          continue;
        }
        if (!response.ok || !response.text) {
          lastError = new DictionaryError(`Youdao etymology HTTP ${response.status}`, `HTTP_${response.status}`, true);
          continue;
        }
        anyOkOr404 = true;
        try {
          const data = JSON.parse(response.text) as { etym?: { etyms?: any; word?: string } };
          if (data?.etym?.etyms && typeof data.etym.etyms === 'object') {
            // The block names its word; a block about another word is not this word's history.
            const named = typeof data.etym.word === 'string' ? data.etym.word.trim() : '';
            if (named && !sameHeadword(named, cleanWord)) return undefined;
            etyms = data.etym.etyms;
            break;
          }
        } catch {
          /* next url */
        }
      } catch (err) {
        lastError = err;
      }
    }

    if (!etyms) {
      if (!anyOkOr404) {
        throw lastError || new DictionaryError(`Youdao etymology failed for "${cleanWord}"`, 'NETWORK', true);
      }
      return undefined;
    }

    return serializeEtymologySources(groupYoudaoEtymologies(etyms, cleanWord));
  }

  /**
   * Fetches etymology from Oxford Dictionary API
   */
  private async fetchEtymologyFromOxford(text: string): Promise<string | undefined> {
    if (!this.oxfordAppId || !this.oxfordAppKey) return undefined;

    try {
      const url = `https://od-api.oxforddictionaries.com/api/v2/entries/en-gb/${encodeURIComponent(text.toLowerCase())}`;
      const response = await this.request<any>(url, {
        headers: {
          'app_id': this.oxfordAppId,
          'app_key': this.oxfordAppKey
        }
      });

      const results = response?.results || [];
      if (Array.isArray(results) && results.length > 0) {
        const lexicalEntries = results[0]?.lexicalEntries || [];
        if (Array.isArray(lexicalEntries) && lexicalEntries.length > 0) {
          const entries = lexicalEntries[0]?.entries || [];
          if (Array.isArray(entries) && entries.length > 0) {
            const etymology = entries[0]?.etymologies;
            if (Array.isArray(etymology) && etymology.length > 0) {
              return `From Oxford Dictionary: ${etymology[0]}`;
            }
          }
        }
      }
    } catch (error) {
      if (error instanceof DictionaryError && error.code === 'HTTP_404') return undefined;
      console.warn(`Oxford etymology fetch failed:`, error);
      throw error;
    }

    return undefined;
  }

  /**
   * Fetches and parses raw Wiktionary wikitext for etymology.
   * Preserves original casing and tries Title-case fallback so capitalized Wiktionary
   * entries (proper names like "Solomon", "Bible", or German nouns) find their page
   * even when the user looked up "solomon".
   */
  private async fetchEtymologyFromWikitext(
    text: string,
    language?: string,
  ): Promise<{ text: string; chain?: EtymologyLink[] } | undefined> {
    const exact = trimEdges(sanitize(text));
    const lower = exact.toLocaleLowerCase();
    if (!lower) return undefined;

    const candidates: string[] = [];
    const add = (w: string) => {
      if (w && !candidates.includes(w)) candidates.push(w);
    };
    add(exact);
    add(lower);
    const titleCase = lower.charAt(0).toLocaleUpperCase() + lower.slice(1);
    add(titleCase);
    const stripped = stripDiacritics(lower);
    add(stripped);
    if (stripped) add(stripped.charAt(0).toLocaleUpperCase() + stripped.slice(1));

    for (const candidate of candidates) {
      const { text: wikitext, failed } = await this.getWiktionaryWikitextWithStatus(candidate);
      if (failed) {
        throw new DictionaryError(`Wiktionary wikitext failed for "${candidate}"`, 'NETWORK', true);
      }
      if (!wikitext) continue;
      const parsed = this.parseEtymology(wikitext, language);
      if (parsed) return parsed;
    }
    return undefined;
  }

  private extractEtymologyFromWikitext(wikitext: string, language?: string): string | undefined {
    return this.parseEtymology(wikitext, language)?.text;
  }

  /**
   * Structured template-aware Wiktionary etymology parser.
   */
  private parseEtymology(wikitext: string, language?: string): { text: string; chain?: EtymologyLink[] } | undefined {
    try {
      const parsed = buildEtymology(wikitext, language);
      if (parsed && (parsed.text.length >= 10 || parsed.chain.length > 0)) {
        return { text: parsed.text, chain: parsed.chain.length > 0 ? parsed.chain : undefined };
      }
    } catch (error) {
      console.warn('Structured etymology parse failed:', error);
    }
    return undefined;
  }

  /**
   * Attempt to extract example sentences from Wiktionary wikitext for the term
   */
  private async fetchExamplesFromWikitext(text: string): Promise<string[]> {
    try {
      const parseUrl = `https://en.wiktionary.org/w/api.php?action=parse&page=${encodeURIComponent(text)}&prop=wikitext&format=json&origin=*`;
      const response = await this.request<{ parse?: { wikitext?: { '*': string } } }>(parseUrl);
      const wikitext = response?.parse?.wikitext?.['*'] || '';
      if (!wikitext) return [];
      // Grab lines starting with #* (citations/examples) within the English section
      const englishSectionMatch = wikitext.match(/==\s*English\s*==([\s\S]*?)(?=\n==|$)/);
      const english = englishSectionMatch ? englishSectionMatch[1] : wikitext;
      const lines = english.split('\n');
      const examples: string[] = [];
      for (const line of lines) {
        if (/^#\*/.test(line.trim())) {
          let cleaned = line.replace(/^#\*\s*/, '');
          cleaned = cleaned
            .replace(/\{\{[^}]+\}\}/g, '')
            .replace(/\[\[(?:[^|\]]+\|)?([^\]]+)\]\]/g, '$1')
            .replace(/'''|''/g, '')
            .replace(/<ref[^>]*>.*?<\/ref>/g, '')
            .trim();
          if (cleaned) examples.push(cleaned);
          if (examples.length >= 5) break;
        }
      }
      return examples;
    } catch (_e) {
      return [];
    }
  }

  /**
   * Basic etymology pattern analysis (fallback only)
   */
  private getBasicEtymologyPattern(text: string): string | undefined {
    if (text.length <= 2) return undefined;

    // Very basic pattern analysis as a last resort
    if (text.endsWith('tion')) {
      return `Contains Latin suffix "-tion" (action or result). Etymology available through detailed lookup.`;
    }
    if (text.endsWith('ness')) {
      return `Contains Old English suffix "-ness" (state or condition). Etymology available through detailed lookup.`;
    }
    if (text.endsWith('ment')) {
      return `Contains Latin suffix "-ment" (means or result of action). Etymology available through detailed lookup.`;
    }
    if (text.startsWith('un')) {
      return `Contains prefix "un-" (not, reverse of). Etymology available through detailed lookup.`;
    }
    if (text.startsWith('re')) {
      return `Contains prefix "re-" (again, back). Etymology available through detailed lookup.`;
    }
    
    return undefined;
  }

  private youdaoLang(code?: string, fallback = 'auto'): string {
    const raw = String(code || '').trim().toLowerCase().replace(/_/g, '-');
    if (!raw || raw === 'auto') return fallback;
    if (raw === 'zh-tw' || raw === 'zh-hk' || raw === 'zh-hant' || raw === 'zh-cht') return 'zh-CHT';
    if (raw === 'zh' || raw.startsWith('zh-')) return 'zh-CHS';
    return raw.split('-')[0];
  }

  private deeplHost(): string {
    return this.deeplApiKey && !this.deeplApiKey.trim().endsWith(':fx')
      ? 'api.deepl.com'
      : 'api-free.deepl.com';
  }

  private deeplTargetLang(code: string): string {
    const raw = String(code || 'en').trim().toLowerCase().replace(/_/g, '-');
    if (!raw || raw === 'auto') return 'EN-US';
    if (raw === 'en' || raw === 'en-us') return 'EN-US';
    if (raw === 'en-gb' || raw === 'en-uk') return 'EN-GB';
    if (raw === 'pt' || raw === 'pt-br') return 'PT-BR';
    if (raw === 'pt-pt') return 'PT-PT';
    if (raw === 'zh-tw' || raw === 'zh-hk' || raw === 'zh-hant' || raw === 'zh-cht') return 'ZH-HANT';
    if (raw === 'zh' || raw.startsWith('zh-')) return 'ZH';
    return raw.split('-')[0].toUpperCase();
  }

  private deeplSourceLang(code?: string): string | undefined {
    const raw = String(code || '').trim().toLowerCase().replace(/_/g, '-');
    if (!raw || raw === 'auto') return undefined;
    if (raw.startsWith('zh')) return 'ZH';
    return raw.split('-')[0].toUpperCase();
  }

  /**
   * Get best available translation
   */
  private async translateWithProvider(
    provider: Exclude<TranslationProvider, 'auto'>,
    text: string,
    targetLanguage: string,
    sourceLanguage: string,
  ): Promise<Translation | null> {
    if (provider === 'youdao') {
      if (!this.youdaoAppKey || !this.youdaoAppSecret) return null;
      try {
        const from = this.youdaoLang(sourceLanguage, 'auto');
        const to = this.youdaoLang(targetLanguage, 'en');
        const youdao = await this.getYoudaoData(text, from, to);
        const t = youdao?.translations?.[0];
        if (t?.text) return { ...t, source: 'Youdao API' };
      } catch (error) {
        console.warn('Youdao translation failed:', error);
      }
      return null;
    }

    if (provider === 'deepl') {
      if (!this.deeplApiKey) return null;
      try {
        const deeplTranslation = await this.getDeepLTranslation(text, targetLanguage, sourceLanguage);
        if (deeplTranslation) return { ...deeplTranslation, source: 'DeepL API' };
      } catch (error) {
        console.warn('DeepL translation failed:', error);
      }
      return null;
    }

    if (provider === 'google') {
      try {
        const unofficial = await this.getGoogleTranslateUnofficial(text, targetLanguage, sourceLanguage);
        if (unofficial) return unofficial;
      } catch (error) {
        console.warn('Unofficial Google translation failed:', error);
      }
      if (this.apiKey) {
        try {
          const googleTranslation = await this.getGoogleTranslation(text, targetLanguage, sourceLanguage);
          if (googleTranslation) return { ...googleTranslation, source: 'Google Translate API' };
        } catch (error) {
          console.warn('Google Translate failed:', error);
        }
      }
      return null;
    }

    try {
      return await this.getMyMemoryTranslation(text, targetLanguage, sourceLanguage);
    } catch (error) {
      console.warn('MyMemory translation failed:', error);
      return null;
    }
  }

  /** Whether a source is on for this lookup: the lookup's own list when it passes one. */
  private isNamedSourceOn(name: string, enabledSources?: string[]): boolean {
    if (enabledSources) return enabledSources.includes(name);
    const src = this.sources.find((x) => x.name === name);
    return !!src && src.enabled && src.isAvailable;
  }

  /** Engines that can translate now: Google and MyMemory always, DeepL and Youdao with a key. */
  availableTranslationProviders(): Array<Exclude<TranslationProvider, 'auto'>> {
    const out: Array<Exclude<TranslationProvider, 'auto'>> = ['google', 'mymemory'];
    if (this.deeplApiKey) out.push('deepl');
    if (this.youdaoAppKey && this.youdaoAppSecret) out.push('youdao');
    return out;
  }

  /**
   * Translate a passage with one engine, or with the first that answers for `auto`. A source of
   * `auto` is detected first, and a target of `auto` follows the usual pairing (English to
   * Chinese, everything else to English). Quick translation calls this.
   */
  async translateText(
    text: string,
    targetLanguage = 'auto',
    sourceLanguage = 'auto',
    provider: TranslationProvider = 'auto',
    opts: { background?: boolean; wanted?: () => boolean } = {},
  ): Promise<Translation | null> {
    const input = String(text || '').trim();
    if (!input) return null;
    // A scan's paragraph (`background`) waits while a lookup is translating; a lookup never waits.
    if (opts.background) await this.foregroundIdle(opts.wanted);
    else this.foreground += 1;
    try {
      return await this.translateTextNow(input, targetLanguage, sourceLanguage, provider);
    } finally {
      if (!opts.background) this.leaveForeground();
    }
  }

  private async translateTextNow(input: string, targetLanguage: string, sourceLanguage: string, provider: TranslationProvider): Promise<Translation | null> {
    const source = !sourceLanguage || sourceLanguage === 'auto' ? await this.detectSourceLanguage(input) : sourceLanguage;
    let target = this.resolveTargetLanguage(source, targetLanguage);
    // Text already in the target language goes the other way (Chinese with a Chinese target → English).
    if (target === source.toLowerCase().split('-')[0]) target = this.defaultTargetForSource(source);
    // The chosen engine first; when it cannot answer, the others, so a translation comes back
    // whenever any engine can give one (getBestTranslation starts with the preferred engine).
    const hit = await this.getBestTranslation(input, target, source, provider);
    return hit ? { ...hit, language: hit.language || target, detectedSourceLanguage: hit.detectedSourceLanguage || source } : null;
  }

  /** Lookups' translations running now. A scan's requests wait until there are none. */
  private foreground = 0;
  private foregroundWaiters: (() => void)[] = [];

  private foregroundIdle(wanted?: () => boolean): Promise<void> {
    if (wanted && !wanted()) return Promise.reject(cancelledError());
    if (!this.foreground) return Promise.resolve();
    return new Promise((resolve, reject) => this.foregroundWaiters.push(() => (wanted && !wanted() ? reject(cancelledError()) : resolve())));
  }

  private leaveForeground(): void {
    this.foreground = Math.max(0, this.foreground - 1);
    if (!this.foreground) for (const go of this.foregroundWaiters.splice(0)) go();
  }

  /**
   * Several passages into one language in one request, as browser page translators send a page:
   * Google's Chrome-extension endpoint takes one `q` per passage, as the Cloud API takes a `q`
   * array and DeepL a `text` list, and each answers one translation per passage, in order, with
   * the language it read. One entry per passage, or null when the chosen engine takes no lists
   * or the answer does not line up with the passages, and the caller then asks one at a time.
   *
   * A scan calls this. Its requests wait while a lookup is translating, queue behind the other
   * requests to the host, and are dropped unsent once `wanted` says no (the page was closed, its
   * translation turned off, or the language changed); a dropped batch rejects with a cancellation.
   */
  async translateBatch(
    texts: string[],
    targetLanguage: string,
    opts: { provider?: TranslationProvider; wanted?: () => boolean } = {},
  ): Promise<Array<{ text: string; from: string }> | null> {
    const items = texts.map((t) => String(t || '').replace(/[​-‍﻿]/g, '').trim());
    if (!items.length || items.some((t) => !t)) return null;
    const provider = opts.provider || 'auto';
    // MyMemory and Youdao take one passage a request.
    if (provider === 'mymemory' || provider === 'youdao') return null;
    await this.foregroundIdle(opts.wanted);
    const net = { slot: 'later' as const, wanted: opts.wanted, hedge: false, timeoutMs: 10000 };
    const form = { 'Content-Type': 'application/x-www-form-urlencoded' };
    const lined = (out: Array<{ text: string; from: string }> | null) => (out && out.length === items.length && out.every((o) => o.text) ? out : null);
    // A word or short label keeps the source's case, as single translations do (withSourceCase).
    const cased = (out: Array<{ text: string; from: string }> | null) =>
      out
        ? Promise.all(out.map(async (o, i) => ({ ...o, text: (await this.withSourceCase({ text: o.text } as Translation, items[i], o.from || 'auto', targetLanguage)).text })))
        : null;
    if (provider === 'deepl') {
      if (!this.deeplApiKey) return null;
      try {
        const target = this.deeplTargetLang(targetLanguage);
        const body = `${items.map((t) => `text=${encodeURIComponent(t)}`).join('&')}&target_lang=${encodeURIComponent(target)}`;
        const r = await this.request<{ translations?: { text: string; detected_source_language?: string }[] }>(`https://${this.deeplHost()}/v2/translate`, {
          method: 'POST',
          headers: { ...form, Authorization: `DeepL-Auth-Key ${this.deeplApiKey}` },
          body,
          ...net,
        });
        return cased(lined((r.translations || []).map((t) => ({ text: String(t.text || '').trim(), from: String(t.detected_source_language || '').toLowerCase() }))));
      } catch (error) {
        if (isCancelled(error)) throw error;
        return null;
      }
    }
    const tl = this.isoLang(targetLanguage);
    try {
      const r = await this.request<unknown>(`https://translate.googleapis.com/translate_a/t?client=dict-chrome-ex&sl=auto&tl=${encodeURIComponent(tl)}`, {
        method: 'POST',
        headers: form,
        body: items.map((t) => `q=${encodeURIComponent(t)}`).join('&'),
        ...net,
      });
      const out = lined(parseGoogleBatch(r));
      if (out) return cased(out);
    } catch (error) {
      if (isCancelled(error)) throw error;
    }
    if (this.apiKey) {
      try {
        const r = await this.request<{ data?: { translations?: { translatedText: string; detectedSourceLanguage?: string }[] } }>(
          `https://translation.googleapis.com/language/translate/v2?key=${this.apiKey}`,
          { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ q: items, target: targetLanguage, format: 'text' }), ...net },
        );
        return cased(lined((r.data?.translations || []).map((t) => ({ text: String(t.translatedText || '').trim(), from: String(t.detectedSourceLanguage || '') }))));
      } catch (error) {
        if (isCancelled(error)) throw error;
      }
    }
    return null;
  }

  /** The host each engine asks, for its round trip (net.ts). */
  private static readonly TRANSLATION_HOSTS: Record<Exclude<TranslationProvider, 'auto'>, string> = {
    google: 'translate.googleapis.com',
    mymemory: 'api.mymemory.translated.net',
    youdao: 'openapi.youdao.com',
    deepl: 'api-free.deepl.com',
  };

  /**
   * The first translation any engine gives, the preferred engine first, in the source's case
   * (withSourceCase). The engines are started one after another the way Happy Eyeballs (RFC 8305) starts connection attempts: the next
   * engine starts as soon as the one before it fails, or when it has not answered within its
   * host's round trip (at least TRANSLATION_STAGGER_MS), or when its host stops answering while
   * others answer. The first answer wins.
   */
  private async getBestTranslation(
    text: string,
    targetLanguage: string,
    sourceLanguage: string,
    preferred: TranslationProvider = 'auto',
  ): Promise<Translation | null> {
    const hit = await this.firstTranslation(text, targetLanguage, sourceLanguage, preferred);
    return hit ? this.withSourceCase(hit, text, sourceLanguage, hit.language || targetLanguage) : null;
  }

  /**
   * A translation of a word or short phrase in the source's case (translation-case.ts): "apple"
   * for 苹果 and "cat" for "chat", where engines answer "Apple" and "Cat", while "Beijing",
   * "English", "NASA" and sentences keep the engine's capitals.
   */
  private async withSourceCase(hit: Translation, source: string, sourceLanguage: string, targetLanguage: string): Promise<Translation> {
    const verdict = caseVerdict(source, hit.text, sourceLanguage, targetLanguage);
    if (verdict.kind === 'keep') return hit;
    const belongs = await this.capitalBelongs(verdict.word, source, sourceLanguage, targetLanguage);
    return belongs ? hit : { ...hit, text: verdict.lowered };
  }

  /** Answers of capitalBelongs this session, so a repeated translation needs no request. */
  private readonly translationCapitals = new Map<string, boolean>();

  /**
   * Whether the capital of a translation's first word belongs to it, from Wiktionary
   * (capitalBelongsByWiktionary). The answer is saved, and the wait is short: without an answer
   * (offline, Wiktionary slow or down) the translation follows the source and starts in lower case.
   */
  private async capitalBelongs(word: string, source: string, sourceLanguage: string, targetLanguage: string): Promise<boolean> {
    const lang = (l: string) => (l || '').toLowerCase().split('-')[0];
    const typed = trimEdges(sanitize(source));
    const key = `translation-case:v1:${lang(sourceLanguage)}:${lang(targetLanguage)}:${typed}:${word}`;
    const known = this.translationCapitals.get(key);
    if (known !== undefined) return known;
    const store = getLookupCache();
    try {
      const saved = store ? await store.get(key) : null;
      if (saved && Date.now() - saved.savedAt < EXACT_TITLE_TTL_MS && typeof (saved.value as any)?.capital === 'boolean') {
        this.translationCapitals.set(key, (saved.value as any).capital);
        return (saved.value as any).capital;
      }
    } catch {
      /* asked below */
    }
    if (!isCoreConfigured()) return false;
    const lowerWord = word.charAt(0).toLocaleLowerCase(lang(targetLanguage) || undefined) + word.slice(1);
    // Glosses of the source are asked for only when they are in the target language (English).
    const titles = [lang(targetLanguage) === 'en' ? typed : '', word, lowerWord];
    const pages = await this.withTimeout(
      withBudget(
        Promise.all(titles.map((t) => (t ? this.wiktionaryDefinitions(t) : Promise.resolve(undefined)))),
        TRANSLATION_CASE_MS,
        WIKTIONARY,
        1,
        'translation-case',
      ).catch((): null => null),
      1800,
      null,
    );
    if (!pages) return false;
    // A page that failed to load says nothing; one Wiktionary does not have (404) is null.
    const [sourcePage, ownPage, lowerPage] = pages.map((p, i) => (titles[i] && this.unansweredTitles.has(titles[i]) ? undefined : p));
    const answer = capitalBelongsByWiktionary(word, targetLanguage, sourceLanguage, { sourcePage, ownPage, lowerPage });
    if (answer === undefined) return false;
    this.translationCapitals.set(key, answer);
    if (this.translationCapitals.size > 400) this.translationCapitals.delete(this.translationCapitals.keys().next().value as string);
    if (store) void Promise.resolve(store.set(key, { capital: answer }, Date.now())).catch((): undefined => undefined);
    return answer;
  }

  /** The first translation any engine gives (getBestTranslation), in the engine's own case. */
  private async firstTranslation(
    text: string,
    targetLanguage: string,
    sourceLanguage: string,
    preferred: TranslationProvider = 'auto',
  ): Promise<Translation | null> {
    const freeFirst: Array<Exclude<TranslationProvider, 'auto'>> = ['google', 'mymemory', 'youdao', 'deepl'];
    const preferredOrder = preferred === 'auto' ? freeFirst : [preferred, ...freeFirst.filter((p) => p !== preferred)];
    const usable = preferredOrder.filter((p) => this.canTranslateWith(p));
    const order = usable;
    if (!order.length) return null;

    return new Promise<Translation | null>((resolve) => {
      let next = 0;
      let running = 0;
      let done = false;
      let timer: ReturnType<typeof setTimeout> | undefined;
      let waitingOn = '';
      const finish = (hit: Translation | null) => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        off();
        resolve(hit);
      };
      const startNext = () => {
        if (done) return;
        clearTimeout(timer);
        if (next >= order.length) {
          if (!running) finish(null);
          return;
        }
        const p = order[next++];
        running += 1;
        waitingOn = p === 'deepl' ? this.deeplHost() : DictionaryService.TRANSLATION_HOSTS[p];
        void this.translateWithProvider(p, text, targetLanguage, sourceLanguage)
          .catch((): null => null)
          .then((hit) => {
            running -= 1;
            if (hit) finish(hit);
            else startNext();
          });
        if (next < order.length) {
          // Worked out again when it runs out, as withBudget does: before the host has answered,
          // its round trip is a guess that grows with the wait, so a slow connection does not
          // send every translation to two engines.
          const host = waitingOn;
          const sentAt = Date.now();
          const staggerMs = () => Math.min(2500, budgetMs(TRANSLATION_STAGGER_MS, host));
          const check = () => {
            const left = staggerMs() - (Date.now() - sentAt);
            if (left > 0) timer = setTimeout(check, left);
            else startNext();
          };
          timer = setTimeout(check, staggerMs());
        }
      };
      const off = onNetChange(() => {
        if (waitingOn && hostSilent(waitingOn)) startNext();
      });
      startNext();
    });
  }

  /** Whether the engine can be asked at all (DeepL and Youdao need their keys). */
  private canTranslateWith(provider: Exclude<TranslationProvider, 'auto'>): boolean {
    if (provider === 'deepl') return !!this.deeplApiKey;
    if (provider === 'youdao') return !!(this.youdaoAppKey && this.youdaoAppSecret);
    return true;
  }

  /**
   * Get translation from DeepL API
   */
  private async getDeepLTranslation(text: string, targetLanguage: string, sourceLanguage: string): Promise<Translation | null> {
    try {
      const url = `https://${this.deeplHost()}/v2/translate`;
      const target = this.deeplTargetLang(targetLanguage);
      const source = this.deeplSourceLang(sourceLanguage);
      const params = [`text=${encodeURIComponent(text)}`, `target_lang=${encodeURIComponent(target)}`];
      if (source) params.push(`source_lang=${encodeURIComponent(source)}`);
      const response = await this.request<{ translations: { text: string; detected_source_language?: string }[] }>(url, {
        method: 'POST',
        headers: {
          'Authorization': `DeepL-Auth-Key ${this.deeplApiKey}`,
          'Content-Type': 'application/x-www-form-urlencoded'
        },
        body: params.join('&')
      });

      if (response.translations && response.translations.length > 0) {
        const detected = response.translations[0].detected_source_language?.toLowerCase();
        return {
          language: targetLanguage,
          text: response.translations[0].text,
          confidence: 0.95,
          ...(detected ? { detectedSourceLanguage: detected } : {}),
        };
      }

      return null;
    } catch (error) {
      console.error('DeepL translation error:', error);
      const response = (error as { response?: { data?: unknown } }).response;
      if (response) {
        console.error('DeepL response:', response.data);
      }
      return null;
    }
  }

  /**
   * Get translation from Google Translate API
   */
  private async getGoogleTranslation(text: string, targetLanguage: string, sourceLanguage: string): Promise<Translation | null> {
    try {
      const url = `https://translation.googleapis.com/language/translate/v2?key=${this.apiKey}`;
      const response = await this.request<{ data: { translations: { translatedText: string; detectedSourceLanguage?: string }[] } }>(url, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          q: text,
          target: targetLanguage,
          source: sourceLanguage === 'auto' ? undefined : sourceLanguage,
          format: 'text'
        })
      });

      if (response.data?.translations && response.data.translations.length > 0) {
        const translation = response.data.translations[0];
        return {
          language: targetLanguage,
          text: translation.translatedText,
          confidence: 0.9,
          detectedSourceLanguage: translation.detectedSourceLanguage
        };
      }

      return null;
    } catch (error) {
      console.error('Google Translate error:', error);
      const response = (error as { response?: { data?: unknown } }).response;
      if (response) {
        console.error('Google Translate response:', response.data);
      }
      return null;
    }
  }

  /**
   * Mock translation for development/testing
   */
  private getMockTranslation(text: string, targetLanguage: string, sourceLanguage: string): Translation | null {
    const mockTranslations: Record<string, Record<string, string>> = {
      'hello': {
        'zh': '你好',
        'es': 'hola',
        'fr': 'bonjour',
        'de': 'hallo',
        'ja': 'こんにちは',
        'ko': '안녕하세요',
        'ar': 'مرحبا',
        'ru': 'привет'
      },
      'world': {
        'zh': '世界',
        'es': 'mundo',
        'fr': 'monde',
        'de': 'welt',
        'ja': '世界',
        'ko': '세계',
        'ar': 'عالم',
        'ru': 'мир'
      },
      'goodbye': {
        'zh': '再见',
        'es': 'adiós',
        'fr': 'au revoir',
        'de': 'auf wiedersehen',
        'ja': 'さようなら',
        'ko': '안녕히 가세요',
        'ar': 'وداعا',
        'ru': 'до свидания'
      },
      'test': {
        'zh': '测试',
        'es': 'prueba',
        'fr': 'test',
        'de': 'test',
        'ja': 'テスト',
        'ko': '테스트',
        'ar': 'اختبار',
        'ru': 'тест'
      },
      'computer': {
        'zh': '计算机',
        'es': 'computadora',
        'fr': 'ordinateur',
        'de': 'computer',
        'ja': 'コンピューター',
        'ko': '컴퓨터',
        'ar': 'كمبيوتر',
        'ru': 'компьютер'
      }
    };

    // Handle Chinese input
    if (sourceLanguage === 'zh') {
      const chineseToEnglish: Record<string, string> = {
        '你好': 'hello',
        '世界': 'world',
        '再见': 'goodbye',
        '测试': 'test',
        '计算机': 'computer',
        '学习': 'study',
        '工作': 'work',
        '朋友': 'friend',
        '家庭': 'family',
        '时间': 'time'
      };
      
      if (chineseToEnglish[text]) {
        return {
          language: targetLanguage,
          text: chineseToEnglish[text],
          confidence: 0.8
        };
      }
    }

    // Handle numbers
    if (/^\d+$/.test(text)) {
      const numberTranslations: Record<string, string> = {
        '1': 'one',
        '2': 'two',
        '3': 'three',
        '4': 'four',
        '5': 'five',
        '10': 'ten',
        '100': 'hundred',
        '1000': 'thousand'
      };
      
      if (numberTranslations[text]) {
        return {
          language: targetLanguage,
          text: numberTranslations[text],
          confidence: 0.9
        };
      }
    }

    const lowerText = text.toLowerCase();
    if (mockTranslations[lowerText] && mockTranslations[lowerText][targetLanguage]) {
      const result = {
        language: targetLanguage,
        text: mockTranslations[lowerText][targetLanguage],
        confidence: 0.5,
        source: 'Mock Translation'
      };
      return result;
    }

    // For unknown words, provide a basic translation pattern
    if (targetLanguage === 'zh') {
      const zhResult = {
        language: targetLanguage,
        text: `[中文翻译] ${text}`,
        confidence: 0.1,
        source: 'Mock Translation'
      };
      return zhResult;
    } else if (targetLanguage === 'ja') {
      const jaResult = {
        language: targetLanguage,
        text: `[日本語翻訳] ${text}`,
        confidence: 0.1,
        source: 'Mock Translation'
      };
      return jaResult;
    } else if (targetLanguage === 'ko') {
      const koResult = {
        language: targetLanguage,
        text: `[한국어 번역] ${text}`,
        confidence: 0.1,
        source: 'Mock Translation'
      };
      return koResult;
    }

    const fallbackResult = {
      language: targetLanguage,
      text: `[${targetLanguage.toUpperCase()}] ${text}`,
      confidence: 0.1,
      source: 'Mock Translation'
    };
    return fallbackResult;
  }

  /**
   * Detect the language of the input text: the script and letters first, then a plain word
   * list for single ASCII words, then a remote detector for what is still ambiguous.
   */
  async detectLanguage(text: string): Promise<string> {
    return this.detectSourceLanguage(text);
  }

  private async detectSourceLanguage(text: string): Promise<string> {
    const local = detectLanguageLocal(text);
    // Han text with nothing telling stays Chinese: a remote guess on two characters is no
    // better, and waiting for it slowed every such lookup where Google is unreachable.
    if (isAmbiguousHan(text)) return local.lang;
    // Confident local scripts/letters (Straße, mañana, œuvre, forêt, Cyrillic, Kana) settle the
    // language before consulting an English wordlist so accented French/Spanish words are not
    // misclassified as English.
    if (local.confident) return local.lang;
    // Plain ASCII words in CMUdict or WordNet (~84k English lemmas) are English without waiting
    // for a remote detector (avoiding both 900ms stalls and false foreign guesses like paginate -> ro).
    // Accented Latin words (grâce, français, côte, corazón) skip wordlist checks; genuine English
    // loanwords (café, naïve, résumé) still open English via Wiktionary's English section (englishFirst).
    const hasNonAscii = /[^\u0000-\u007F]/.test(text);
    const words = !hasNonAscii ? englishCandidateWords(text) : null;
    if (words) {
      const known = await Promise.race([
        Promise.all(words.map((w) => isCmuWord(w))),
        new Promise<null>((r) => setTimeout(() => r(null), 600)),
      ]);
      if (known === null || known.some((k) => k === null)) return local.lang;
      if (known.every(Boolean)) return 'en';
      await withTimeout(warmSenseFrequency(), 250, 'sense-frequency.detect').catch((): undefined => undefined);
      if (words.every((w, i) => known[i] || isWordnetWord(w))) return 'en';
    }
    const remote = await Promise.race([
      this.remoteDetectLanguage(text),
      new Promise<string>((r) => setTimeout(() => r(''), budgetMs(900, 'translate.googleapis.com'))),
    ]);
    return remote && remoteFitsScript(text, remote) ? remote : local.lang;
  }

  private async remoteDetectLanguage(text: string): Promise<string> {
    const key = text.slice(0, 200);
    const memo = this.remoteDetectMemo.get(key);
    if (memo !== undefined) return memo;
    let lang = '';
    try {
      if (this.apiKey) {
        const url = `https://translation.googleapis.com/language/translate/v2/detect?key=${this.apiKey}`;
        const response = await this.request<{ data: { detections: Array<Array<{ language: string }>> } }>(url, {
          method: 'POST',
          body: JSON.stringify({ q: key }),
          timeoutMs: 1500,
        });
        lang = response.data.detections[0][0].language || '';
      } else {
        const url = `https://translate.googleapis.com/translate_a/single?client=gtx&sl=auto&tl=en&dt=t&q=${encodeURIComponent(key)}`;
        const response = await this.request<any>(url, { timeoutMs: 1500 });
        lang = Array.isArray(response) && typeof response[2] === 'string' ? response[2] : '';
      }
    } catch {
      return '';
    }
    const norm = ({ iw: 'he', jw: 'jv', 'zh-cn': 'zh', 'zh-tw': 'zh' } as Record<string, string>)[lang.toLowerCase()] || lang.toLowerCase().split('-')[0];
    if (this.remoteDetectMemo.size > 500) this.remoteDetectMemo.clear();
    this.remoteDetectMemo.set(key, norm);
    return norm;
  }



  /**
   * Get available sources
   */
  getAvailableSources(): DictionarySource[] {
    return this.sources.filter(source => source.isAvailable);
  }

  /**
   * Get source statistics
   */
  getSourceStats(): { total: number; available: number; sources: DictionarySource[] } {
    return {
      total: this.sources.length,
      available: this.sources.filter(s => s.isAvailable).length,
      sources: this.sources
    };
  }


  /**
   * Clear the cache
   */
  clearCache(): void {
    this.wordBuckets.clear();
    this.bucketLoads.clear();
    this.remoteDetectMemo.clear();
    this.translationCapitals.clear();
    this.typedTitles.clear();
    this.properNouns.clear();
    this.wiktionaryPages.clear();
    this.wikitextCache.clear();
    this.formDecisions.clear();
  }

  /**
   * Get cache statistics
   */
  getCacheStats(): { size: number; entries: string[] } {
    return {
      size: this.wordBuckets.size,
      entries: Array.from(this.wordBuckets.keys())
    };
  }

  /**
   * Get enabled dictionary sources
   */
  getEnabledSources(): string[] {
    return this.sources.filter(s => s.enabled).map(s => s.name);
  }

  /**
   * Set dictionary source enabled/disabled state
   */
  setSourceEnabled(sourceName: string, enabled: boolean): void {
    this.sources = this.sources.map(source => {
      if (source.name === sourceName) {
        return { ...source, enabled };
      }
      return source;
    });
  }

  /** The offline packs installed now; call again after one is installed or removed. */
  setOfflinePacks(ids: string[]): void {
    this.offlinePacks = [...new Set(ids.filter(Boolean))].sort().join(',');
  }

  /** Mark SQLite CC-CEDICT (or any offline pack) as available in the Sources UI. */
  markOfflinePackAvailable(sourceName = 'CC-CEDICT', enabled = true): void {
    this.ccCedictLoaded = true;
    this.sources = this.sources.map((source) => {
      if (source.name === sourceName) {
        return { ...source, isAvailable: true, enabled };
      }
      return source;
    });
  }

  /**
   * Languages to look up from and translate into, named in the interface language (Intl's names);
   * `nativeName` is each language's name for itself.
   */
  getSupportedLanguages(): { code: string; name: string; nativeName: string }[] {
    const native: Array<[string, string]> = [
      ['en', 'English'],
      ['zh', '中文'],
      ['ja', '日本語'],
      ['ko', '한국어'],
      ['es', 'Español'],
      ['fr', 'Français'],
      ['de', 'Deutsch'],
      ['it', 'Italiano'],
      ['pt', 'Português'],
      ['ru', 'Русский'],
      ['ar', 'العربية'],
      ['hi', 'हिन्दी'],
      ['th', 'ไทย'],
    ];
    const auto = t('lexicon.languages.autoDetect');
    return [{ code: 'auto', name: auto, nativeName: auto }, ...native.map(([code, nativeName]) => ({ code, name: languageDisplayName(code), nativeName }))];
  }

  /**
   * Normalize part of speech strings
   */
  private normalizePartOfSpeech(pos: string): string {
    return canonicalPos(pos);
  }
}

// Export singleton instance
export const dictionaryService = new DictionaryService();

// A word saved from a lookup is saved as the word the lookup opens ("geese" as goose).
registerHeadwordResolver((word, lang) => dictionaryService.settledHeadword(word, lang)); 

/** Where englishFirst's answer for a word detected as `lang` is saved. */
function englishEntryKey(title: string, lang: string): string {
  return `english-entry:v2:${lang}:${foldLatinHeadword(String(title || '').trim())}`;
}

/**
 * The languages a Wiktionary definitions page has entries in, English first and the rest in the
 * page's order, with the one shown marked. "other" (several small languages together) and
 * Translingual are left out: neither is a language a lookup can be asked in.
 */
/**
 * The language row a result carries: every language when there are several; the one language
 * when it is not English, so the entry says which language its senses are in; none for English
 * alone. A word with senses but no Wiktionary entry is labelled with the language it was looked
 * up in, when that is not English.
 */
export function entryLanguagesShown(list: EntryLanguage[] | undefined, detected: string | undefined, hasSenses: boolean): EntryLanguage[] | undefined {
  if (list && list.length > 1) {
    if (list.some((l) => l.current)) return list;
    const code = String(detected || '').toLowerCase().split('-')[0];
    const idx = list.findIndex((l) => l.code === code);
    const active = idx >= 0 ? idx : 0;
    return list.map((l, i) => (i === active ? { ...l, current: true } : l));
  }
  if (list && list.length === 1) return list[0].code === 'en' ? undefined : [{ ...list[0], current: true }];
  const code = String(detected || '').toLowerCase().split('-')[0];
  if (!hasSenses || !/^[a-z]{2,3}$/.test(code) || code === 'en' || code === 'auto' || code === 'und') return undefined;
  return [{ code, name: languageDisplayName(code) || code, current: true }];
}

export function entryLanguages(page: any, shown: string): EntryLanguage[] | undefined {
  if (!page || typeof page !== 'object') return undefined;
  const list: EntryLanguage[] = [];
  for (const code of Object.keys(page)) {
    if (!/^[a-z]{2,3}(?:-[a-z]{2,3})?$/.test(code) || code === 'mul' || code === 'other') continue;
    const entries = Array.isArray(page[code]) ? page[code] : [];
    const real = entries.some((e: any) => (e?.definitions || []).some((d: any) => d?.definition && !isCitationGloss(d.definition)));
    if (!real) continue;
    // The English key also holds Translingual entries ("run" as a symbol); the language most of
    // its entries have names it.
    const counts = new Map<string, number>();
    for (const e of entries) if (e?.language) counts.set(String(e.language), (counts.get(String(e.language)) || 0) + 1);
    const name = [...counts.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] || code;
    list.push({ code, name, ...(code === shown ? { current: true } : {}) });
  }
  list.sort((a, b) => (a.code === 'en' ? -1 : b.code === 'en' ? 1 : 0));
  return list.length ? list : undefined;
}

/** One part of speech of a definitions page: its glosses as given, and the senses made of them. */
type GlossedPart = { language: string; pos: string; glosses: string[]; senses: Array<Definition | undefined> };

/**
 * Puts the labels, grammar codes, synonyms and collocations of the page's wikitext on the senses
 * the definitions API gave (sense-notes.ts), and returns each part of speech's countability.
 */
function attachSenseNotes(
  wikitext: string,
  glossed: GlossedPart[],
  canonical: (pos: string) => string,
): { headGrammar?: Record<string, string[]>; headingSenses: Set<Definition> } {
  const headingSenses = new Set<Definition>();
  if (!wikitext || !glossed.length) return { headingSenses };
  const byLanguage = new Map<string, { sections: ReturnType<typeof wikiSenseSections>; next: number }>();
  const head: Record<string, string[]> = {};
  for (const part of glossed) {
    if (!part.language) continue;
    let lang = byLanguage.get(part.language);
    if (!lang) byLanguage.set(part.language, (lang = { sections: wikiSenseSections(wikitext, part.language), next: 0 }));
    const sections = lang.sections;
    // The API's entries follow each language's part-of-speech headings in order.
    const from = lang.next;
    const at = sections.findIndex((s, i) => i >= from && s.heading.toLowerCase() === part.pos.toLowerCase());
    if (at < 0) continue;
    lang.next = at + 1;
    const section = sections[at];
    const matched = alignWikiSenses(
      section.senses,
      part.glosses.map((g) => stripGlossText(glossOwnHtml(g))),
      part.glosses.map((g) => glossLabelMark(g)),
    );
    matched.forEach((m, i) => {
      const sense = part.senses[i];
      if (!sense || !m) return;
      if (m.heading) headingSenses.add(sense);
      Object.assign(sense, notesFields(m.notes));
      if (sense.collocations?.length && sense.examples?.length) {
        const cleaned = stripCollocationExamples(sense.examples, sense.collocations);
        sense.examples = cleaned || [];
      }
    });
    if (section.headLabels?.length) {
      for (const sense of part.senses) {
        if (!sense) continue;
        const labels = [...(sense.labels || [])];
        for (const hl of section.headLabels) {
          if (!labels.some((x) => x.toLowerCase() === hl.toLowerCase())) labels.push(hl);
        }
        if (labels.length) sense.labels = labels;
      }
    }
    if (section.head.length) {
      const key = canonical(part.pos);
      const list = head[key] || (head[key] = []);
      for (const g of section.head) if (!list.includes(g)) list.push(g);
    }
  }
  return { headGrammar: Object.keys(head).length ? head : undefined, headingSenses };
}

function mergeHeadGrammar(
  base: Record<string, string[]> | undefined,
  extra: Record<string, string[]> | undefined,
): Record<string, string[]> | undefined {
  if (!extra) return base;
  const out = base ? cloneHeadGrammar(base) : {};
  for (const [pos, codes] of Object.entries(extra)) {
    const key = canonicalPos(pos);
    const list = out[key] || (out[key] = []);
    for (const c of codes || []) {
      if (c && !list.some((x) => x.toLowerCase() === c.toLowerCase())) list.push(c);
    }
  }
  return Object.keys(out).length ? out : undefined;
}

function cloneHeadGrammar(src: Record<string, string[]>): Record<string, string[]> {
  const out: Record<string, string[]> = {};
  for (const [k, v] of Object.entries(src)) out[k] = [...v];
  return out;
}

function mergeListCi(base: string[] | undefined, extra: string[] | undefined): string[] | undefined {
  if (!extra?.length) return base;
  const out = [...(base || [])];
  for (const item of extra) {
    if (item && !out.some((x) => x.toLowerCase() === item.toLowerCase())) out.push(item);
  }
  return out.length ? out : undefined;
}

/**
 * Enriches English definitions with structured grammar/labels/synonyms/antonyms and headGrammar
 * from the already-fetched Kaikki page without replacing existing Wiktionary notes.
 */
function applyKaikkiNotesToDefs(
  defs: Definition[],
  sections: WikiPosSection[],
  head: Record<string, string[]> | undefined,
): { definitions: Definition[]; headGrammar: Record<string, string[]> | undefined } {
  let nextHead = head ? cloneHeadGrammar(head) : undefined;
  const byPos = new Map<string, number[]>();
  defs.forEach((d, idx) => {
    const pos = canonicalPos(d.partOfSpeech);
    const list = byPos.get(pos) || [];
    list.push(idx);
    byPos.set(pos, list);
  });
  const out = defs.slice();
  for (const [pos, indices] of byPos) {
    const matching = sections.filter((s) => canonicalPos(s.heading) === pos);
    if (!matching.length) continue;
    const allSenses = matching.flatMap((s) => s.senses);
    const glosses = indices.map((i) => stripGlossText(out[i].meaning || ''));
    const aligned = alignSenseNotes(allSenses, glosses);
    aligned.forEach((n, k) => {
      if (!n) return;
      const idx = indices[k];
      const cur = out[idx];
      const grammar = mergeListCi(cur.grammar, n.grammar);
      const labels = mergeListCi(cur.labels, n.labels);
      const synonyms = mergeListCi(cur.synonyms, n.synonyms);
      const antonyms = mergeListCi(cur.antonyms, n.antonyms);
      const collocations = mergeListCi(cur.collocations, n.collocations);
      if (
        grammar !== cur.grammar ||
        labels !== cur.labels ||
        synonyms !== cur.synonyms ||
        antonyms !== cur.antonyms ||
        collocations !== cur.collocations
      ) {
        out[idx] = {
          ...cur,
          ...(grammar ? { grammar } : {}),
          ...(labels ? { labels } : {}),
          ...(synonyms ? { synonyms } : {}),
          ...(antonyms ? { antonyms } : {}),
          ...(collocations ? { collocations } : {}),
        };
      }
    });
    for (const s of matching) {
      if (s.head.length) {
        if (!nextHead) nextHead = {};
        if (!nextHead[pos]?.length) nextHead[pos] = [...s.head];
      }
    }
  }
  return { definitions: out, headGrammar: nextHead };
}

/** Two Wiktionary definition pages as one, the first page's entries first in each language. */
function mergeWiktionaryPages(first: any, second: any): any {
  if (!first) return second || null;
  if (!second) return first;
  const out: Record<string, unknown[]> = {};
  for (const key of new Set([...Object.keys(first), ...Object.keys(second)])) {
    out[key] = [...(Array.isArray(first[key]) ? first[key] : []), ...(Array.isArray(second[key]) ? second[key] : [])];
  }
  return out;
}

/**
 * Whether a capitalised word is spelt with its capital, as "Mr" and "Dr" are: its own page has
 * English senses that are not proper nouns, and the lower-case page has no English sense of its
 * own, only symbols (the language code "mr") and form-of senses ("Abbreviation of millirem").
 * "State" and "Will" at the start of a sentence fold, because "state" and "will" are words.
 */
function capitalIsSpelling(own: any, lower: any): boolean {
  const text = (d: any) => String(d?.definition || '').replace(/<[^>]+>/g, ' ').trim();
  const english = (page: any) => (Array.isArray(page?.en) ? page.en : []) as any[];
  const common = english(own).filter((e) => !/proper noun/i.test(String(e?.partOfSpeech || '')) && (e?.definitions || []).some((d: any) => text(d)));
  if (!common.length) return false;
  return english(lower).every(
    (e) =>
      /symbol/i.test(String(e?.partOfSpeech || '')) ||
      (e?.definitions || []).every((d: any) => !text(d) || /form-of-definition/.test(String(d?.definition || ''))),
  );
}

/** A Wiktionary definitions page without its "plural of …" and other form-of senses. */
function withoutFormOf(page: any): any {
  if (!page) return page;
  const out: Record<string, unknown[]> = {};
  for (const [lang, list] of Object.entries(page)) {
    if (!Array.isArray(list)) continue;
    out[lang] = list
      .map((e: any) => ({
        ...e,
        definitions: (e?.definitions || []).filter(
          (d: any) => !formOfGlossLemma(stripGlossText(String(d?.definition || '').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim())),
        ),
      }))
      .filter((e: any) => e.definitions.length);
  }
  return out;
}

/** Strip combining diacritics/macrons ("tīnctūra" -> "tinctura") for Wiktionary page fallback. */
function stripDiacritics(word: string): string {
  return String(word || '').normalize('NFD').replace(/\p{M}/gu, '').normalize('NFC');
}

/** "Paris", "May": a word typed with a capital, not an acronym ("USA") or a word in capitals. */
function isCapitalised(word: string): boolean {
  const w = String(word || '').trim();
  return /^\p{Lu}\p{Ll}/u.test(w) && w !== w.toLocaleLowerCase();
}

/** A URL path segment as text; left as it is when it is not valid percent-encoding. */
function safeDecode(segment: string): string {
  try {
    return decodeURIComponent(segment.replace(/\+/g, ' '));
  } catch {
    return segment;
  }
}

/**
 * The Chrome-extension endpoint's answer to several `q`: one `[translation, language]` per passage
 * when the source is auto, or one string each when it is given. Entities it escapes come back as
 * the characters they stand for.
 */
export function parseGoogleBatch(r: unknown): Array<{ text: string; from: string }> | null {
  if (!Array.isArray(r)) return null;
  const unescape = (t: string) =>
    t.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, '&').trim();
  const out: Array<{ text: string; from: string }> = [];
  for (const item of r) {
    if (typeof item === 'string') out.push({ text: unescape(item), from: '' });
    else if (Array.isArray(item) && typeof item[0] === 'string') out.push({ text: unescape(item[0]), from: typeof item[1] === 'string' ? item[1] : '' });
    else return null;
  }
  return out;
}
