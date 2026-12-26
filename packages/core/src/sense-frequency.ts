/**
 * Universal 5-layer ordering of English senses, plus WordNet grammar baseline.
 *
 * Layer 1 — Status / register / scope tiering (`senseStatusTier`): runs on every
 *   word (even before WordNet loads or for words outside WordNet), demoting
 *   niche/dialect/slang/dated (Tier 1), rare/archaic/historical (Tier 2), and
 *   obsolete/extinct/stub (Tier 3) senses and dead POS sections behind live
 *   modern senses (Tier 0).
 * Layer 2 — No blind neighbor inheritance: unaligned senses never copy a high
 *   frequency band backwards from a following sense, and Tier 1–3 senses never
 *   inherit a neighbor's band.
 * Layer 3 — Expanded Princeton WordNet 3.1 (24,930 polysemous lemmas + 59,120
 *   monosemous primary POS + UK↔US spelling fallback + WordNet sense-number
 *   rank prior for zero-SemCor polysemous words).
 * Layer 4 — External frequency-ranked hints (`preferredPosOrder`, `rankedHints`,
 *   e.g. from Datamuse `md=dpr`) and cross-source consensus tie-breaking.
 * Layer 5 — Stable preservation of source reading order on ties.
 *
 * Also exposes `wordnetGrammarFor` for universal offline verb transitivity and
 * adjective syntax markers (`attributive` / `predicative` / `postpositive`).
 */

import { canonicalPos, normalizeMeaningForMerge, type MergeableDefinition } from './definition-merge';
import { glossTokens } from './sense-gloss-tokens';
import { isUmbrellaHeadingGloss } from './sense-notes';

export interface SenseFrequencyData {
  /** Lines "lemma\tpos:count.synset[.gram],...;pos:...". */
  words: string;
  /** Space-separated gloss tokens; synset lines index into it. */
  vocab: string;
  /** One line per synset: space-separated base-36 vocab indexes. */
  synsets: string;
  /** Optional lines "pos:word1 word2 ..." for single-word monosemous lemmas. */
  monoPos?: string;
  /** Optional lines "t|i|b:word1 word2 ..." for single-word verb transitivity. */
  verbGrammar?: string;
  /** Optional lines "a|p|ip:word1 word2 ..." for uniform single-word adj syntax. */
  adjGrammar?: string;
}

export interface SenseOrderOptions {
  /** Preferred POS order from a frequency-ranked source (e.g. Datamuse `md=dpr` `tags`). */
  preferredPosOrder?: string[];
  /** Externally ranked glosses (e.g. Datamuse `defs`), used as modern usage-frequency hints. */
  rankedHints?: Array<{ partOfSpeech: string; meaning: string }>;
  /** Non-English entries: apply Layer 1 status/register tiering only, skipping English WordNet. */
  statusOnly?: boolean;
}

export interface WordNetGrammarBaseline {
  /** Per-definition grammar tags (aligned with `defs`), only where explicit tags are absent. */
  senses: Array<string[] | undefined>;
  /** POS-level uniform grammar tags where WordNet gives one code across the POS. */
  head: Record<string, string[]>;
}

type WnPos = 'n' | 'v' | 'a' | 'r';
type VerbCode = 't' | 'i' | 'b';
type AdjCode = 'a' | 'p' | 'ip';

interface Table {
  words: Map<string, string>;
  vocab: string[];
  synsets: string[];
  monoPos: Map<string, WnPos>;
  verbGrammar: Map<string, VerbCode>;
  adjGrammar: Map<string, AdjCode>;
}

interface WordNetSense {
  count: number;
  tokens: string[];
  gram?: VerbCode | AdjCode;
}

type WordNetEntry = Partial<Record<WnPos, WordNetSense[]>>;

let table: Table | null = null;
let loading: Promise<void> | null = null;

function parseBucketMap<V extends string>(raw: string | undefined, allowed: Set<V>): Map<string, V> {
  const map = new Map<string, V>();
  if (!raw) return map;
  for (const line of raw.split('\n')) {
    const colon = line.indexOf(':');
    if (colon <= 0) continue;
    const code = line.slice(0, colon) as V;
    if (!allowed.has(code)) continue;
    const rest = line.slice(colon + 1);
    if (!rest) continue;
    for (const w of rest.split(' ')) {
      if (w) map.set(w, code);
    }
  }
  return map;
}

/** Parse the generated strings once; lines are split, tokens decoded on demand. */
export function primeSenseFrequency(data: SenseFrequencyData): void {
  const words = new Map<string, string>();
  for (const line of data.words.split('\n')) {
    const tab = line.indexOf('\t');
    if (tab > 0) words.set(line.slice(0, tab), line.slice(tab + 1));
  }
  table = {
    words,
    vocab: data.vocab.split(' '),
    synsets: data.synsets.split('\n'),
    monoPos: parseBucketMap<WnPos>(data.monoPos, new Set(['n', 'v', 'a', 'r'])),
    verbGrammar: parseBucketMap<VerbCode>(data.verbGrammar, new Set(['t', 'i', 'b'])),
    adjGrammar: parseBucketMap<AdjCode>(data.adjGrammar, new Set(['a', 'p', 'ip'])),
  };
}

/** Start loading the dataset (a separate chunk) so it is ready by the first paint. */
export function warmSenseFrequency(): Promise<void> {
  if (table) return Promise.resolve();
  if (!loading) {
    loading = import('./sense-frequency-data')
      .then((m) =>
        primeSenseFrequency({
          words: m.SENSE_FREQUENCY_WORDS,
          vocab: m.SENSE_FREQUENCY_VOCAB,
          synsets: m.SENSE_FREQUENCY_SYNSETS,
          monoPos: m.SENSE_FREQUENCY_MONO_POS,
          verbGrammar: m.SENSE_FREQUENCY_VERB_GRAMMAR,
          adjGrammar: m.SENSE_FREQUENCY_ADJ_GRAMMAR,
        }),
      )
      .catch(() => {
        loading = null;
      });
  }
  return loading;
}

export function senseFrequencyReady(): boolean {
  return table !== null;
}

/** Whether `word` is an attested English lemma in WordNet 3.1 (~70k lemmas, instant once loaded). */
export function isWordnetWord(word: string): boolean {
  if (!table) return false;
  const key = normalizeHeadwordKey(word);
  if (!key) return false;
  return table.words.has(key) || table.monoPos.has(key);
}

const WN_POS: Record<string, WnPos> = {
  noun: 'n',
  verb: 'v',
  adjective: 'a',
  adverb: 'r',
};

/** Function-word classes WordNet does not cover; when present they are the common use. */
const CLOSED_CLASS = new Set([
  'preposition',
  'postposition',
  'pronoun',
  'determiner',
  'article',
  'conjunction',
  'numeral',
  'particle',
]);

/* ------------------------------------------- Layer 1: Status / Register Tiering */

const STUB_GLOSS_RE =
  /^(?:this term needs a definition\b|\{\{rfdef\}\}|(?:senses|meanings)\s+relating\s+to\b|(?:see(?:\s+also)?|same as|cf\.?|compare)\s+[\p{L}\s',.-]{1,45}\.?$|(?:obsolete|archaic)\s+(?:spelling|form)\s+of\b|(?:(?:a|n|v|adv|imp|pret|pres|pl|compar|superl|p\.\s*p|p\.\s*pr|pr\.\s*p|vb\.\s*n|3d\s+pers\.?\s+sing\.?(?:\s+pres\.?)?)\.(?:\s*(?:&|and|or|,)\s*(?:a|n|v|adv|imp|pret|pres|pl|compar|superl|p\.\s*p|p\.\s*pr|pr\.\s*p|vb\.\s*n)\.)*)\s+(?:of|from)\s+)/iu;

const TIER3_LABEL_RE = /(?:^|[\s,;/(-])(?:obsolete|extinct|obs\.)(?=$|[\s,;)/-])|\b(?:obsolete|extinct)\b/i;
/** "obsolete except US", "obsolete in UK" — still live in a major variety, so do not mark dead. */
const OBSOLETE_QUALIFIED_LIVE_RE = /\bobsolete\s+(?:except|outside|in\s+(?:uk|us|britain|america|england|australia|canada))\b/i;

const TIER2_LABEL_RE =
  /(?:^|[\s,;/(-])(?:arch\.|hist\.)(?=$|[\s,;)/-])|\b(?:rare|uncommon|archaic|historical|proscribed|eye[- ]dialect|nonce[- ]word|nonce|pronunciation[- ]spelling|misconstruction|obsolescent|antiquated|outdated|disused)\b/i;
/** "rare in the singular", "rarely countable" — grammar note, not a rare sense. */
const RARE_GRAMMAR_NOTE_RE = /\brare\s+(?:in\s+(?:the\s+)?(?:singular|plural)|as\s+(?:a|an)\b)/i;

const TIER1_DOMAIN_RE =
  /(?:^|[\s,;/(-])(?:her\.|naut\.)(?=$|[\s,;)/-])|\b(?:heraldry|heraldic charge|alchemy|falconry|tincture|mineralogy|nautical|mining|archery|horology|prosody|biblical criticism|astrology|numismatics|philately|vexillology|fencing|hunting|angling|weaving|bookbinding|fortification|ecclesiastical|canon law|liturgy|occult|tarot|rhetoric|versification|cribbage|whist|farriery|cooperage|masonry|metallurgy|shipbuilding|equestrianism|card games|bowling|bowls|billiards|snooker)\b/i;

const TIER1_STYLE_RE =
  /(?:^|[\s,;/(-])(?:vulg\.|poet\.)(?=$|[\s,;)/-])|\b(?:slang|vulgar|offensive|derogatory|pejorative|taboo|slur|profanity|impolite|rude|literary|poetic|bookish|humorous|jocular|facetious|ironic|sarcastic|dated|old[- ]fashioned|non[- ]?standard|substandard|hypercorrect|euphemistic|euphemism|childish|baby talk|thieves'? cant|cant|jargon|formerly)\b/i;
const FORMERLY_ALSO_RE = /\bformerly\s+also\b/i;

const TIER1_REGION_RE =
  /(?:^|[\s,;/(-])(?:dial\.|prov\.|scot\.)(?=$|[\s,;)/-])|\b(?:dialect|dialectal|regional|provincial|scotland|scottish|scots|northern england|yorkshire|ireland|irish|hiberno-english|appalachia|appalachian|cornwall|cornish|wales|welsh|geordie|lancashire|midlands|devon|sussex|cumbria|east anglia|ulster|cockney|northumbria|west country|somerset|dorset|norfolk|suffolk|kent|cheshire|shropshire|newfoundland|scouse|brummie|mancunian)\b/i;
const STANDALONE_LOCAL_RE = /(?:^|[,;/]\s*)local(?:\s*[,;/]|$)/i;

const INLINE_TIER3_PROSE_RE = /^obsolete\s+(?:term|word|form|spelling|unit|sense|variant)\b/i;
const INLINE_TIER2_PROSE_RE = /^(?:(?:archaic|rare|historical|uncommon|outdated)\s+(?:term|word|form|spelling|unit|sense|variant)\b|alternative\s+(?:form|spelling)\s+of\b)/i;
const INLINE_TIER1_PROSE_RE = /^slang\s+(?:for|term)\b/i;

/** Proper-noun, place-name, personal-name, and case-mismatched acronym glosses on lowercase lookups. */
const LOWERCASE_PROPER_GLOSS_RE =
  /^(?:(?:a|an)\s+(?:(?:male|female|unisex|gender[- ]neutral)\s+given\s+name|surname|family\s+name|patronymic)\b|(?:a|an)\s+(?:unincorporated\s+community|barangay|municipality|census[- ]designated\s+place|civil\s+parish|township|ghost\s+town|hamlet|suburb|borough|village|town|city|county|river|lake|mountain|island|district|commune|prefecture|province)\s+(?:in|of)\b|(?:a|an)\s+city,\s+the\s+(?:county\s+seat|parish\s+seat|capital)\s+of\b|alternative\s+letter[- ]case\s+form\s+of\b|(?:\([^()]{1,60}\)\s*)*(?:acronym|initialism|abbreviation)\s+of\b)/i;

/** Sub-headings ("Mentally simple, particularly:") and dangling back-references ("in this way", "Such fish..."). */
const DANGLING_SENSE_RE = /:\s*$|\b(?:in this way|in that way|in such a (?:way|manner))\b|^Such\s+(?:a|an|\p{L}+)\b/iu;

function plainGloss(raw: string): string {
  return String(raw || '')
    .replace(/<(style|script)\b[^>]*>[\s\S]*?<\/\1>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/\s+/g, ' ')
    .trim();
}

function labelTier(text: string): number {
  const s = String(text || '').trim();
  if (!s) return 0;
  if (TIER3_LABEL_RE.test(s) && !OBSOLETE_QUALIFIED_LIVE_RE.test(s)) return 3;
  if (TIER2_LABEL_RE.test(s) && !RARE_GRAMMAR_NOTE_RE.test(s)) return 2;
  if (TIER1_DOMAIN_RE.test(s)) return 1;
  if (TIER1_STYLE_RE.test(s) && !FORMERLY_ALSO_RE.test(s)) return 1;
  if (TIER1_REGION_RE.test(s) || STANDALONE_LOCAL_RE.test(s)) return 1;
  return 0;
}

/**
 * Universal status/register/scope tier for any definition:
 * - 0: core modern / unlabelled / standard-register / grammar-only
 * - 1: specialized niche domain, slang, vulgar, literary, poetic, humorous, dated, nonstandard, narrow dialect/regional
 * - 2: rare, uncommon, archaic, historical, proscribed, eye dialect, nonce-word, alternative form, or proper-noun/acronym on a lowercase query
 * - 3: obsolete, extinct, or stub/heading/circular cross-reference gloss
 */
export function senseStatusTier(def: MergeableDefinition, headword = ''): number {
  const plain = plainGloss(def?.meaning || '');
  if (!plain || STUB_GLOSS_RE.test(plain) || INLINE_TIER3_PROSE_RE.test(plain) || isUmbrellaHeadingGloss(plain)) return 3;

  let tier = 0;
  for (const lbl of def.labels || []) {
    const t = labelTier(lbl);
    if (t > tier) tier = t;
    if (tier === 3) return 3;
  }

  // Inspect up to 3 adjacent leading parenthetical or square-bracket label groups in the meaning.
  let rest = plain;
  for (let i = 0; i < 3; i += 1) {
    const m = /^(?:\(([^()]{1,140})\)|\[([^[\]]{1,36})\])\s*/.exec(rest);
    if (!m) break;
    const t = labelTier(m[1] || m[2]);
    if (t > tier) tier = t;
    if (tier === 3) return 3;
    rest = rest.slice(m[0].length);
  }

  // Also check short trailing status tags such as "[Obs.]", "[Archaic]", "[Rare]".
  const trail = /\[([^[\]]{1,36})\]\s*\.?\s*$/.exec(plain);
  if (trail) {
    const t = labelTier(trail[1]);
    if (t > tier) tier = t;
    if (tier === 3) return 3;
  }

  if (INLINE_TIER2_PROSE_RE.test(rest) && tier < 2) tier = 2;
  else if (INLINE_TIER1_PROSE_RE.test(rest) && tier < 1) tier = 1;

  // On a lowercase query (e.g. "wasp", "kern", "crux", "nerf", "snug", "friar"), demote
  // proper-noun, toponym, surname/given-name, and case-mismatched acronym glosses below common senses.
  const hw = String(headword || '').trim();
  const isLowerQuery = !!hw && hw === hw.toLowerCase() && /\p{Ll}/u.test(hw);
  if (isLowerQuery && tier < 2) {
    if (def.properNoun || LOWERCASE_PROPER_GLOSS_RE.test(plain) || LOWERCASE_PROPER_GLOSS_RE.test(rest)) {
      tier = 2;
    }
  }

  return tier;
}

/** Generic filler words stripped when checking whether a sense circularly defines the word via itself. */
const CIRCULAR_FILLERS = new Set(
  ('a an the of or and to in on at by for with from as into onto that this those these one ones ' +
    'some something someone person thing be is are was were being been have has had having ' +
    'do does did make made making mark marked marking form forming cause causing apply applying ' +
    'furnish furnishing provide providing equip equipping give giving add adding put putting use using ' +
    'relating pertaining belonging characterized consisting like such about through over under').split(' '),
);

/**
 * Whether a sense circularly defines the word purely in terms of itself — e.g.
 * "(transitive) To mark something with a monogram.", "To form or cause to form a helix.",
 * "Of or relating to ascetics." Such a sense cannot introduce the word ahead of its main meaning.
 */
function isCircularSense(def: MergeableDefinition, headword: string): boolean {
  const hw = String(headword || '').trim().toLowerCase();
  if (!hw || hw.length < 3 || !/^[a-z'-]+$/.test(hw)) return false;
  const plain = plainGloss(def?.meaning || '').replace(/^\s*(?:\([^()]*\)\s*)+/, '').trim();
  if (!plain) return false;
  const stem = hw.length > 4 && hw.endsWith('e') ? hw.slice(0, -1) : hw;
  const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const hwRe = new RegExp(`\\b(?:${esc(hw)}(?:s|es|ed|ing|'s)?|${esc(stem)}(?:s|es|ed|ing|ic|ics)?)\\b`, 'gi');
  if (!hwRe.test(plain)) return false;
  const rest = plain
    .replace(hwRe, ' ')
    .replace(/\([^)]*\)/g, ' ')
    .replace(/[^a-z\s]/gi, ' ')
    .toLowerCase()
    .split(/\s+/)
    .filter((w) => w.length >= 3 && !CIRCULAR_FILLERS.has(w));
  return rest.length <= 1;
}

function isDanglingSense(def: MergeableDefinition): boolean {
  const plain = plainGloss(def?.meaning || '');
  return !!plain && DANGLING_SENSE_RE.test(plain);
}

/**
 * Compute per-sense dangling flags for a POS group, keeping colon-heading parents
 * ("One of the symbols used in either the I Ching divination...:") bundled with their
 * immediate semicolon/lowercase child sub-senses ("the unbroken line ⚊ for Heaven;") so
 * child fragments never detach and jump to position #2 right under the main sense.
 */
function computeDanglingFlags<T extends MergeableDefinition>(members: T[]): boolean[] {
  const flags = members.map((m) => isDanglingSense(m));
  let inColonChildren = false;
  let seenSemicolonChild = false;
  for (let i = 0; i < members.length; i++) {
    const plain = plainGloss(members[i]?.meaning || '');
    if (/:\s*$/.test(plain)) {
      flags[i] = true;
      inColonChildren = true;
      seenSemicolonChild = false;
      continue;
    }
    if (inColonChildren) {
      const endsSemi = /;\s*$/.test(plain);
      const startsLower = /^[a-z]/.test(plain);
      if (endsSemi) {
        flags[i] = true;
        seenSemicolonChild = true;
      } else if (startsLower || seenSemicolonChild) {
        // Either a lowercase continuation or the final period-terminated item closing a `;` list
        // (Wiktionary often capitalizes "The twice-broken line..." after ";"-ended siblings).
        flags[i] = true;
        inColonChildren = false;
        seenSemicolonChild = false;
      } else {
        inColonChildren = false;
        seenSemicolonChild = false;
      }
    }
  }
  return flags;
}

function isModalVerbSense(def: MergeableDefinition): boolean {
  if (canonicalPos(def.partOfSpeech) !== 'verb') return false;
  if ((def.grammar || []).some((g) => /\b(?:modal|auxiliary)\b/i.test(g))) return true;
  if ((def.labels || []).some((l) => /\b(?:modal|auxiliary)\b/i.test(l))) return true;
  const plain = plainGloss(def.meaning || '');
  return /^\([^()]{1,60}\b(?:modal|auxiliary)\b[^()]*\)/i.test(plain);
}

/* ------------------------------------------- Layer 3: UK <-> US Spelling Fallback */

const SPELLING_PAIRS: ReadonlyArray<[string, string]> = [
  ['catalogue', 'catalog'],
  ['dialogue', 'dialog'],
  ['analogue', 'analog'],
  ['prologue', 'prolog'],
  ['monologue', 'monolog'],
  ['programme', 'program'],
  ['grey', 'gray'],
  ['judgement', 'judgment'],
  ['acknowledgement', 'acknowledgment'],
  ['mould', 'mold'],
  ['moult', 'molt'],
  ['plough', 'plow'],
  ['sulphur', 'sulfur'],
  ['tyre', 'tire'],
  ['cheque', 'check'],
  ['gaol', 'jail'],
  ['kerb', 'curb'],
  ['pyjamas', 'pajamas'],
  ['draught', 'draft'],
  ['sceptic', 'skeptic'],
  ['sceptical', 'skeptical'],
  ['scepticism', 'skepticism'],
  ['aluminium', 'aluminum'],
  ['artefact', 'artifact'],
  ['manoeuvre', 'maneuver'],
  ['foetus', 'fetus'],
  ['oestrogen', 'estrogen'],
  ['paediatric', 'pediatric'],
  ['anaemia', 'anemia'],
  ['anaesthesia', 'anesthesia'],
  ['diarrhoea', 'diarrhea'],
  ['oesophagus', 'esophagus'],
  ['encyclopaedia', 'encyclopedia'],
  ['mediaeval', 'medieval'],
  ['storey', 'story'],
  ['woollen', 'woolen'],
  ['jewellery', 'jewelry'],
  ['cosy', 'cozy'],
  ['whisky', 'whiskey'],
  ['ageing', 'aging'],
  ['axe', 'ax'],
  ['smoulder', 'smolder'],
  ['licence', 'license'],
  ['practise', 'practice'],
];

const SPELLING_MAP = new Map<string, string>();
for (const [uk, us] of SPELLING_PAIRS) {
  SPELLING_MAP.set(uk, us);
  if (!SPELLING_MAP.has(us)) SPELLING_MAP.set(us, uk);
}

function normalizeHeadwordKey(headword: string): string {
  return String(headword || '')
    .trim()
    .toLowerCase()
    .replace(/[‘’]/g, "'")
    .replace(/[_\s]+/g, ' ');
}

function spellingCandidates(key: string): string[] {
  const out: string[] = [key];
  const push = (w: string) => {
    if (w && w !== key && !out.includes(w)) out.push(w);
  };
  const direct = SPELLING_MAP.get(key);
  if (direct) push(direct);

  if (key.length >= 5) {
    if (/our(?:s|ed|ing|able|ful|less|ite|hood|er|y)?$/.test(key)) {
      push(key.replace(/our(s|ed|ing|able|ful|less|ite|hood|er|y)?$/, 'or$1'));
    }
    if (/[bcdfghjklmnpqrstvwxz]re$/.test(key)) {
      push(key.replace(/([bcdfghjklmnpqrstvwxz])re$/, '$1er'));
    }
    if (/is(?:e|es|ed|ing|ation|ations|er|ers)$/.test(key)) {
      push(key.replace(/is(e|es|ed|ing|ation|ations|er|ers)$/, 'iz$1'));
    }
    if (/ys(?:e|es|ed|ing|er|ers)$/.test(key)) {
      push(key.replace(/ys(e|es|ed|ing|er|ers)$/, 'yz$1'));
    }
    if (/ence$/.test(key)) push(key.replace(/ence$/, 'ense'));
    if (/ense$/.test(key)) push(key.replace(/ense$/, 'ence'));
    if (/ll(?:ed|ing|er|ers|or|ors|ous)$/.test(key)) {
      push(key.replace(/ll(ed|ing|er|ers|or|ors|ous)$/, 'l$1'));
    }
    if (/[a-z]lful$/.test(key)) push(key.replace(/lful$/, 'llful'));
    if (/[aeiou]l$/.test(key)) push(`${key}l`);
    if (/ogue$/.test(key)) push(key.replace(/ogue$/, 'og'));
    if (key.length >= 7 && /ae/.test(key)) push(key.replace(/ae/g, 'e'));
    if (key.length >= 7 && /oe/.test(key) && !/oer?s?$/.test(key)) push(key.replace(/oe/g, 'e'));
  }
  return out;
}

function parseEntryLine(line: string): WordNetEntry {
  const { vocab, synsets } = table!;
  const entry: WordNetEntry = {};
  for (const field of line.split(';')) {
    const pos = field[0] as WnPos;
    entry[pos] = field
      .slice(2)
      .split(',')
      .map((cell) => {
        const parts = cell.split('.');
        const ids = synsets[parseInt(parts[1], 36)] || '';
        const gram = parts[2] as VerbCode | AdjCode | undefined;
        return {
          count: parseInt(parts[0], 10) || 0,
          tokens: ids ? ids.split(' ').map((id) => vocab[parseInt(id, 36)]).filter(Boolean) : [],
          ...(gram ? { gram } : {}),
        };
      });
  }
  return entry;
}

function entryTotalCount(entry: WordNetEntry): number {
  let sum = 0;
  for (const senses of Object.values(entry)) {
    if (!senses) continue;
    for (const s of senses) sum += s.count;
  }
  return sum;
}

function lookupEntry(headword: string): { entry: WordNetEntry; matchedKey: string } | null {
  if (!table) return null;
  const key = normalizeHeadwordKey(headword);
  if (!key) return null;
  const cands = spellingCandidates(key);
  const directLine = table.words.get(key);
  if (directLine) {
    const direct = parseEntryLine(directLine);
    const directTotal = entryTotalCount(direct);
    // SemCor is an American corpus: UK spellings like "colour", "centre", "programme",
    // "judgement", "grey" exist in WordNet with 0 SemCor tags while their US spelling
    // carries full SemCor counts. When the direct hit has < 3 tags, adopt the better-tagged
    // spelling variant's senses for the POSes the direct entry already has.
    if (directTotal < 3 && cands.length > 1) {
      let bestCand: { entry: WordNetEntry; matchedKey: string; total: number } | null = null;
      for (let i = 1; i < cands.length; i += 1) {
        const line = table.words.get(cands[i]);
        if (!line) continue;
        const parsed = parseEntryLine(line);
        const total = entryTotalCount(parsed);
        if (total > Math.max(directTotal * 3, 2) && (!bestCand || total > bestCand.total)) {
          bestCand = { entry: parsed, matchedKey: cands[i], total };
        }
      }
      if (bestCand) {
        const merged: WordNetEntry = {};
        for (const pos of Object.keys(direct) as WnPos[]) {
          merged[pos] = bestCand.entry[pos]?.length ? bestCand.entry[pos] : direct[pos];
        }
        return { entry: merged, matchedKey: bestCand.matchedKey };
      }
    }
    return { entry: direct, matchedKey: key };
  }
  for (let i = 1; i < cands.length; i += 1) {
    const line = table.words.get(cands[i]);
    if (line) return { entry: parseEntryLine(line), matchedKey: cands[i] };
  }
  return null;
}

function lookupMonoPos(headword: string): { pos: WnPos; matchedKey: string } | null {
  if (!table) return null;
  const key = normalizeHeadwordKey(headword);
  if (!key) return null;
  for (const cand of spellingCandidates(key)) {
    const pos = table.monoPos.get(cand);
    if (pos) return { pos, matchedKey: cand };
  }
  return null;
}

function lookupVerbGrammar(headword: string): VerbCode | null {
  if (!table) return null;
  const key = normalizeHeadwordKey(headword);
  if (!key) return null;
  for (const cand of spellingCandidates(key)) {
    const code = table.verbGrammar.get(cand);
    if (code) return code;
  }
  return null;
}

function lookupAdjGrammar(headword: string): AdjCode | null {
  if (!table) return null;
  const key = normalizeHeadwordKey(headword);
  if (!key) return null;
  for (const cand of spellingCandidates(key)) {
    const code = table.adjGrammar.get(cand);
    if (code) return code;
  }
  return null;
}

/** Frequency band: one step per doubling of the tag count (0, 1, 2–3, 4–7, …). */
export function frequencyBand(count: number): number {
  return Math.floor(Math.log2(Math.max(0, count) + 1));
}

/** Share of the definition's weighted tokens a WordNet sense must contain to count as a match. */
const MIN_COVERAGE = 0.3;
/** Senses within this fraction of the best coverage count as a tie; the more common one wins. */
const NEAR_TIE = 0.85;
/** A definition token no sense of the lemma uses still dilutes the match, at half the top weight. */
const UNSEEN_TOKEN_SHARE = 0.5;
/** A definition keeps its match only if its normalized coverage is this close to the best claimant. */
const RIVAL_SHARE = 0.55;
/**
 * Minimum SemCor count treated as reliable corpus evidence. SemCor is a 226k-word 1961 corpus,
 * so 1–3 hits (e.g. vinyl=radical c=1, affinity=antibody c=1, squint=strabismus c=3) are noise.
 */
const MIN_STRONG_SEMCOR = 4;

/** Strong frequency band: 0 for weak/noise SemCor counts (< 4), else log2(count) doubling bands (2, 3, 4, …). */
function strongBand(count: number): number {
  return count >= MIN_STRONG_SEMCOR ? Math.floor(Math.log2(count)) : 0;
}

function lemmaWeights(senses: WordNetSense[]): Map<string, number> {
  const df = new Map<string, number>();
  for (const s of senses) for (const t of new Set(s.tokens)) df.set(t, (df.get(t) || 0) + 1);
  const weight = new Map<string, number>();
  for (const [t, n] of df) weight.set(t, Math.log(1 + senses.length / n));
  return weight;
}

/**
 * Weighted overlap of one definition with each WordNet sense, or null when
 * the definition has no token any sense uses.
 * Synonyms boost matches when present in a sense without diluting the denominator with unseen words.
 */
function overlapRow(
  def: MergeableDefinition,
  senses: WordNetSense[],
  weight: Map<string, number>,
  skip: Set<string>,
): { coverage: number[]; hits: number[]; matches: number[]; tokenCount: number } | null {
  const all = glossTokens(def.meaning || '').filter((t) => !skip.has(t));
  const synTokens = glossTokens((def.synonyms || []).slice(0, 6).join(' ; ')).filter((t) => !skip.has(t) && !all.includes(t) && weight.has(t));
  const known = all.filter((t) => weight.has(t));
  if (!known.length && !synTokens.length) return null;
  const unseen = Math.log(1 + senses.length) * UNSEEN_TOKEN_SHARE;
  let total = 0;
  for (const t of all) total += (weight.get(t) ?? unseen) ** 2;
  if (total <= 0) {
    for (const t of synTokens) total += weight.get(t)! ** 2;
  }
  const hits: number[] = [];
  const matches: number[] = [];
  const coverage: number[] = [];
  for (const sense of senses) {
    const own = new Set(sense.tokens);
    let hit = 0;
    let m = 0;
    for (const t of known) {
      if (own.has(t)) {
        hit += weight.get(t)! ** 2;
        m += 1;
      }
    }
    for (const t of synTokens) {
      if (own.has(t)) {
        hit += (weight.get(t)! ** 2) * 0.6;
        m += 1;
      }
    }
    hits.push(hit);
    matches.push(m);
    coverage.push(Math.min(1, hit / total));
  }
  return { coverage, hits, matches, tokenCount: all.length };
}

/**
 * Align the definitions of one part of speech to that part of speech's
 * WordNet senses; -1 marks no confident match.
 *
 * Simplified Lesk with anti-hijack guards:
 * - Long glosses (>= 4 content tokens) need >= 2 matched tokens so one incidental word
 *   ("vertical", "control", "dish") never hijacks an unrelated high-count sense.
 * - Short glosses (<= 3 tokens) matching 1 token need high coverage (>= 0.45).
 * - Rival pruning compares normalized coverage (not raw hit sum), so verbose glosses
 *   never strip matches from concise #1 definitions, and falls back to the second-best sense.
 */
function alignGroup(defs: MergeableDefinition[], senses: WordNetSense[], skip: Set<string>): number[] {
  if (!senses.length) return defs.map(() => -1);
  const weight = lemmaWeights(senses);
  const rows = defs.map((d) => overlapRow(d, senses, weight, skip));

  const validAt = (row: NonNullable<(typeof rows)[number]>, i: number): boolean => {
    const cov = row.coverage[i];
    if (cov < MIN_COVERAGE) return false;
    if (row.tokenCount >= 5 && row.matches[i] < 2) return false;
    if (row.matches[i] === 1 && cov < 0.35) return false;
    return true;
  };

  const bestFor = (row: (typeof rows)[number], blocked?: Set<number>): number => {
    if (!row) return -1;
    let top = 0;
    for (let i = 0; i < senses.length; i += 1) {
      if (blocked?.has(i) || !validAt(row, i)) continue;
      if (row.coverage[i] > top) top = row.coverage[i];
    }
    if (top < MIN_COVERAGE) return -1;
    let best = -1;
    let tiedTopZero = 0;
    for (let i = 0; i < senses.length; i += 1) {
      if (blocked?.has(i) || !validAt(row, i)) continue;
      if (row.coverage[i] < top * NEAR_TIE) continue;
      if (senses[i].count === 0 && row.coverage[i] >= top * 0.99) tiedTopZero += 1;
      if (best < 0 || senses[i].count > senses[best].count) best = i;
    }
    // A single-token match that ties identically across multiple zero-count synsets
    // cannot distinguish which synset it belongs to; do not falsely assign it rank #1.
    if (best >= 0 && senses[best].count === 0 && row.matches[best] === 1 && tiedTopZero >= 2) {
      return -1;
    }
    return best;
  };

  const picks = rows.map((row) => bestFor(row));
  const strongestCov = senses.map(() => 0);
  picks.forEach((at, d) => {
    if (at >= 0) strongestCov[at] = Math.max(strongestCov[at], rows[d]!.coverage[at]);
  });
  return picks.map((at, d) => {
    if (at < 0) return -1;
    if (rows[d]!.coverage[at] >= strongestCov[at] * RIVAL_SHARE) return at;
    // Try falling back to another synset this definition covers well (e.g. "Not occupied; empty" -> vacant#2).
    const alt = bestFor(rows[d], new Set([at]));
    return alt >= 0 && rows[d]!.coverage[alt] >= strongestCov[alt] * RIVAL_SHARE ? alt : -1;
  });
}

/**
 * Align definitions in one POS to Datamuse's modern ranked glosses (`rankedHints`):
 * exact / normalized gloss matches take priority (since Datamuse glosses come directly from
 * Wiktionary/WordNet), falling back to weighted token overlap for reworded glosses.
 */
function alignToRankedHints(
  defs: MergeableDefinition[],
  rawHints: Array<{ meaning: string; tokens: string[] }>,
  skip: Set<string>,
): number[] {
  if (!rawHints.length) return defs.map(() => -1);
  const normHints = rawHints.map((h) => normalizeMeaningForMerge(h.meaning));
  const exactPicks = defs.map((d) => {
    const nd = normalizeMeaningForMerge(d.meaning);
    if (!nd) return -1;
    const exact = normHints.indexOf(nd);
    if (exact >= 0) return exact;
    // Prefix/containment match for slightly trimmed or expanded glosses of the same sense.
    if (nd.length >= 16) {
      for (let i = 0; i < normHints.length; i += 1) {
        const nh = normHints[i];
        if (!nh || nh.length < 16) continue;
        const [short, long] = nd.length <= nh.length ? [nd, nh] : [nh, nd];
        if (long.includes(short) && short.length / long.length >= 0.72) return i;
      }
    }
    return -1;
  });

  const hintSenses: WordNetSense[] = rawHints.map((h) => ({ count: 0, tokens: h.tokens }));
  const leskPicks = alignGroup(defs, hintSenses, skip);
  return exactPicks.map((ex, i) => (ex >= 0 ? ex : leskPicks[i]));
}

/**
 * The WordNet sense each definition aligns to: its 1-based WordNet sense
 * number within its part of speech and its SemCor count, or null when nothing
 * matches confidently (or the dataset is not loaded or lacks the word).
 */
export function alignToWordNet(
  headword: string,
  defs: MergeableDefinition[],
): Array<{ sense: number; count: number } | null> {
  const out: Array<{ sense: number; count: number } | null> = defs.map((): null => null);
  const hit = lookupEntry(headword);
  if (!hit) return out;
  const skip = new Set([...glossTokens(headword), ...glossTokens(hit.matchedKey)]);
  const byPos = new Map<WnPos, number[]>();
  defs.forEach((d, i) => {
    const wn = WN_POS[canonicalPos(d.partOfSpeech)];
    if (!wn || !hit.entry[wn]?.length) return;
    if (!byPos.has(wn)) byPos.set(wn, []);
    byPos.get(wn)!.push(i);
  });
  for (const [wn, idx] of byPos) {
    const senses = hit.entry[wn]!;
    alignGroup(
      idx.map((i) => defs[i]),
      senses,
      skip,
    ).forEach((at, k) => {
      if (at >= 0) out[idx[k]] = { sense: at + 1, count: senses[at].count };
    });
  }
  return out;
}

/* ------------------------------------------- Layer 4: Cross-Source Consensus */

/** Collapse Wiktionary and its mirrors (Free Dictionary API, Datamuse, Kaikki) into one source family. */
function sourceFamily(name: string): string {
  const s = String(name || '').trim().toLowerCase();
  if (!s) return '';
  if (/wiktionary|free dictionary|datamuse|kaikki/.test(s)) return 'wiktionary-family';
  if (/webster|gcide/.test(s)) return 'webster-1913';
  if (/wordnet/.test(s)) return 'wordnet';
  if (/oxford/.test(s)) return 'oxford';
  if (/collins/.test(s)) return 'collins';
  if (/wordsapi/.test(s)) return 'wordsapi';
  return s;
}

function sourceConsensusScore(def: MergeableDefinition): number {
  const list = def.sources && def.sources.length ? def.sources : def.source ? [def.source] : [];
  const distinct = new Set(list.map(sourceFamily).filter(Boolean));
  if (distinct.size >= 2) return 2;
  const sole = [...distinct][0] || '';
  if (sole === 'webster-1913') return 0;
  return 1;
}

function hasTierInversion<T extends MergeableDefinition>(defs: T[], headword = '', checkDangling = true): boolean {
  const posGroups = new Map<string, T[]>();
  for (const d of defs) {
    const pos = canonicalPos(d.partOfSpeech);
    let arr = posGroups.get(pos);
    if (!arr) posGroups.set(pos, (arr = []));
    arr.push(d);
  }
  let maxBest = 0;
  let seenAllCircular = false;
  for (const members of posGroups.values()) {
    const tiers = members.map((m) => senseStatusTier(m, headword));
    const dangling = checkDangling ? computeDanglingFlags(members) : members.map(() => false);
    const circular = checkDangling ? members.map((m) => isCircularSense(m, headword)) : members.map(() => false);
    for (let i = 1; i < members.length; i++) {
      if (tiers[i - 1] > tiers[i]) return true;
      if (checkDangling && tiers[i - 1] === tiers[i]) {
        if (dangling[i - 1] && !dangling[i]) return true;
        if (!dangling[i - 1] && !dangling[i] && circular[i - 1] && !circular[i]) return true;
      }
    }
    const best = Math.min(...tiers);
    if (best < maxBest) return true;
    if (best > maxBest) maxBest = best;
    if (checkDangling) {
      const allCirc = members.every((_m, i) => tiers[i] > 0 || circular[i]);
      if (best === 0 && !allCirc && seenAllCircular) return true;
      if (best === 0 && allCirc) seenAllCircular = true;
    }
  }
  return false;
}

/**
 * Reorder merged senses using status tiering + modern Datamuse ranking + cleaned WordNet 3.1:
 * 1. Status/register/proper-noun tiering (runs for every language and even before WordNet loads)
 * 2. Dangling sub-headings / back-references never jump ahead of standalone senses
 * 3. Modern frequency-ranked hints (Datamuse `md=dpr`) when available
 * 4. Strong WordNet 3.1 SemCor frequency bands (count >= 4, proper nouns & example sentences stripped)
 *    plus safe offline sense-number ordering when all Tier-0 senses align to WordNet
 * 5. Cross-source consensus & stable original reading order on ties
 */
export function orderSensesByFrequency<T extends MergeableDefinition>(
  headword: string,
  defs: T[],
  opts?: SenseOrderOptions,
): T[] {
  if (!defs || defs.length < 2) return defs || [];

  const statusOnly = !!opts?.statusOnly;
  const hasOpts = !statusOnly && !!(opts?.preferredPosOrder?.length || opts?.rankedHints?.length);
  if (!statusOnly && !table) {
    void warmSenseFrequency();
    if (!hasOpts && !hasTierInversion(defs, headword)) return defs;
  }
  if (statusOnly && !hasTierInversion(defs, headword, false)) return defs;

  const wnHit = !statusOnly && table ? lookupEntry(headword) : null;
  const monoHit = !statusOnly && !wnHit && table ? lookupMonoPos(headword) : null;

  // When nothing has evidence (not in WordNet, no external hints, no tier inversion,
  // and all senses share the same consensus score), return the input reference untouched.
  if (!wnHit && !monoHit && !hasOpts && !hasTierInversion(defs, headword)) {
    const c0 = sourceConsensusScore(defs[0]);
    if (defs.every((d) => sourceConsensusScore(d) === c0)) return defs;
  }

  const skip = new Set([
    ...glossTokens(headword),
    ...(wnHit ? glossTokens(wnHit.matchedKey) : []),
    ...(monoHit ? glossTokens(monoHit.matchedKey) : []),
  ]);

  const preferredPos = statusOnly ? [] : (opts?.preferredPosOrder || []).map((p) => canonicalPos(p));
  const hintsByPos = new Map<string, Array<{ meaning: string; tokens: string[] }>>();
  if (!statusOnly) {
    for (const h of opts?.rankedHints || []) {
      const pos = canonicalPos(h.partOfSpeech);
      const toks = glossTokens(h.meaning);
      if (!toks.length && !normalizeMeaningForMerge(h.meaning)) continue;
      if (!hintsByPos.has(pos)) hintsByPos.set(pos, []);
      hintsByPos.get(pos)!.push({ meaning: h.meaning, tokens: toks });
    }
  }

  const groups = new Map<string, T[]>();
  for (const d of defs) {
    const pos = canonicalPos(d.partOfSpeech);
    if (!groups.has(pos)) groups.set(pos, []);
    groups.get(pos)!.push(d);
  }

  interface RankedGroup {
    pos: string;
    members: T[];
    deadTier: number;
    bestTier: number;
    allCircular: boolean;
    modalLead: boolean;
    closedClass: boolean;
    interjection: boolean;
    wnPosScore: number;
    wnStrongTotal: number;
    prefRank: number;
    wnSenseCount: number;
    origIndex: number;
  }

  const firstHintPos = !statusOnly && opts?.rankedHints?.length ? canonicalPos(opts.rankedHints[0].partOfSpeech) : '';
  let anyFrequencyAdded = false;
  const rankedGroups: RankedGroup[] = [];
  let groupIndex = 0;

  for (const [pos, rawMembers] of groups) {
    const members = rawMembers.slice();
    const tiers = members.map((m) => senseStatusTier(m, headword));
    const danglingFlags = statusOnly ? members.map(() => false) : computeDanglingFlags(members);
    const circularFlags = statusOnly ? members.map(() => false) : members.map((m) => isCircularSense(m, headword));
    const bestTier = Math.min(...tiers);
    const deadTier = bestTier >= 2 ? bestTier : 0;
    const allCircular = !statusOnly && bestTier === 0 && members.every((_m, i) => tiers[i] > 0 || circularFlags[i]);
    const wn = statusOnly ? undefined : WN_POS[pos];
    const wnSenses = wn && wnHit ? wnHit.entry[wn] || [] : [];

    // Align senses within this POS to WordNet (if present) and external rankedHints (if present).
    const wnAligned = wnSenses.length ? alignGroup(members, wnSenses, skip) : members.map(() => -1);
    const hints = hintsByPos.get(pos) || [];
    const hintAligned = hints.length ? alignToRankedHints(members, hints, skip) : members.map(() => -1);

    const scored = members.map((def, i) => {
      const at = wnAligned[i];
      let item = def;
      let sBand = 0;
      let wnRank = Number.POSITIVE_INFINITY;
      if (at >= 0) {
        const count = wnSenses[at].count;
        item = { ...def, frequency: count };
        anyFrequencyAdded = true;
        sBand = strongBand(count);
        wnRank = at + 1;
      }
      const hAt = hintAligned[i];
      const hintRank = hAt >= 0 ? hAt + 1 : Number.POSITIVE_INFINITY;
      return {
        item,
        i,
        tier: tiers[i],
        dangling: danglingFlags[i],
        circular: circularFlags[i],
        sBand,
        wnRank,
        hintRank,
        consensus: sourceConsensusScore(def),
      };
    });

    // Offline WordNet sense-number ordering (when Datamuse hints are absent): activate whenever at
    // least 2 Tier-0 standalone senses aligned to WordNet AND Wiktionary's own first non-circular
    // Tier-0 sense is also WordNet-aligned (so a modern #1 neologism WordNet 3.1 lacks is never demoted,
    // while niche appended Wiktionary senses like playboating on "helix" do not disable WordNet rank).
    const tier0Standalone = scored.filter((s) => s.tier === 0 && !s.dangling && !s.circular);
    const anyHintMatched = scored.some((s) => s.hintRank < Number.POSITIVE_INFINITY);
    const wnAlignedTier0 = tier0Standalone.filter((s) => s.wnRank < Number.POSITIVE_INFINITY);
    const useOfflineWnRank =
      !statusOnly &&
      !anyHintMatched &&
      tier0Standalone.length >= 2 &&
      wnAlignedTier0.length >= 2 &&
      tier0Standalone[0].wnRank < Number.POSITIVE_INFINITY;

    scored.sort((a, b) => {
      // 1. Status/register/proper-noun tier (0 < 1 < 2 < 3) ALWAYS comes first.
      if (a.tier !== b.tier) return a.tier - b.tier;
      // 2. Standalone senses precede dangling sub-headings / bundled child fragments within the same tier.
      if (a.dangling !== b.dangling) return a.dangling ? 1 : -1;
      // 3. Non-circular substantive senses introduce the POS ahead of circular self-referential glosses.
      if (!statusOnly && a.circular !== b.circular) return a.circular ? 1 : -1;
      if (!statusOnly) {
        // 4. Modern frequency-ranked hints (Datamuse) take precedence over 1961 SemCor when present.
        if (a.hintRank !== b.hintRank) return a.hintRank - b.hintRank;
        // 5. Strong WordNet SemCor doubling band (count >= 4; noise counts 0–3 stay at 0).
        if (a.sBand !== b.sBand) return b.sBand - a.sBand;
        // 6. Offline zero-SemCor WordNet curated sense-number order.
        if (useOfflineWnRank && a.sBand === 0 && a.wnRank !== b.wnRank) return a.wnRank - b.wnRank;
      }
      // 7. True independent cross-source consensus (Wiktionary/FreeDict/Datamuse count as one family).
      if (a.consensus !== b.consensus) return b.consensus - a.consensus;
      // 8. Stable tie-break by original order.
      return a.i - b.i;
    });

    // POS-level score (English only; statusOnly keeps original POS order after tiering).
    let wnPosScore = 0;
    let wnStrongTotal = 0;
    if (!statusOnly) {
      if (!wn) {
        // Legitimate leading closed-class function words are promoted by `closedLead` below;
        // do not give minor preposition/conjunction senses an unconditional 1000 score.
        wnPosScore = pos === 'interjection' ? 50 : CLOSED_CLASS.has(pos) ? 0 : -1;
      } else if (wnHit) {
        if (wnSenses.length) {
          const total = wnSenses.reduce((n, s) => n + s.count, 0);
          wnStrongTotal = total;
          // Only counts >= MIN_STRONG_SEMCOR (4) earn the strong corpus bonus; 1–3 hits stay at
          // attested baseline 50 so a single 1961 hit never crushes another attested POS.
          wnPosScore = total >= MIN_STRONG_SEMCOR ? 100 + Math.floor(Math.log2(total)) : 50;
        } else {
          wnPosScore = 0;
        }
      } else if (monoHit) {
        wnPosScore = wn === monoHit.pos ? 50 : 0;
      }
    }

    const prefIdx = preferredPos.indexOf(pos);
    const hasModal = pos === 'verb' && members.some((m, i) => tiers[i] === 0 && isModalVerbSense(m));
    const modalLead = hasModal && (firstHintPos === 'verb' || (!firstHintPos && bestTier === 0));
    rankedGroups.push({
      pos,
      members: scored.map((s) => s.item),
      deadTier,
      bestTier,
      allCircular,
      modalLead,
      closedClass: CLOSED_CLASS.has(pos),
      interjection: pos === 'interjection',
      wnPosScore,
      wnStrongTotal,
      prefRank: prefIdx >= 0 ? prefIdx : Number.POSITIVE_INFINITY,
      wnSenseCount: wnSenses.length,
      origIndex: groupIndex++,
    });
  }

  // Only treat a closed-class POS (preposition, conjunction, pronoun, determiner, ...) as leading
  // when it already led Wiktionary/FreeDict reading order (origIndex === 0) OR no open-class POS
  // has strong corpus evidence. This keeps "and", "in", "of", "like" first while stopping minor
  // preposition entries on "come", "bar", "save", "pace", "vice", "post", "round" from hijacking.
  const anyStrongOpen = rankedGroups.some(
    (g) => !g.closedClass && g.bestTier === 0 && (g.wnStrongTotal >= MIN_STRONG_SEMCOR || g.prefRank === 0),
  );
  const closedLead = (g: RankedGroup) =>
    !statusOnly && g.closedClass && g.bestTier === 0 && (g.origIndex === 0 || !anyStrongOpen);
  // Keep a primary interjection ("hello", "hi", "oh", "bravo", "bye") ahead of unattested or
  // low-SemCor noun homographs when it led Wiktionary reading order.
  const interjLead = (g: RankedGroup) =>
    !statusOnly && g.interjection && g.bestTier === 0 && g.origIndex === 0 && !rankedGroups.some((o) => !o.interjection && o.wnStrongTotal >= MIN_STRONG_SEMCOR);

  const hasPreferredPos = !statusOnly && rankedGroups.some((g) => g.prefRank < Number.POSITIVE_INFINITY);
  // Precompute a unary, strictly transitive POS priority band (0: substantive/leading, 1: circular
  // open-class yielding to substantive, 2: non-leading interjection/closed-class) so TimSort never cycles.
  const isQualifyingSubst = (g: RankedGroup): boolean =>
    g.deadTier === 0 &&
    g.bestTier === 0 &&
    !g.allCircular &&
    (!g.interjection || interjLead(g)) &&
    (!g.closedClass || closedLead(g));
  const substGroups = rankedGroups.filter(isQualifyingSubst);
  const maxSubstStrong = substGroups.reduce((m, g) => Math.max(m, g.wnStrongTotal), -1);
  const circularBand = (g: RankedGroup): number => {
    if (statusOnly) return 0;
    if ((g.interjection && !interjLead(g)) || (g.closedClass && !closedLead(g))) {
      return substGroups.length > 0 && !g.wnStrongTotal ? 2 : 0;
    }
    if (
      g.allCircular &&
      substGroups.length > 0 &&
      (g.wnStrongTotal < MIN_STRONG_SEMCOR || g.wnStrongTotal <= maxSubstStrong)
    ) {
      return 1;
    }
    return 0;
  };

  rankedGroups.sort((a, b) => {
    // 1. Dead/all-archaic/all-obsolete/all-proper-noun POS sections always follow live POS sections.
    if (a.deadTier !== b.deadTier) return a.deadTier - b.deadTier;
    // 2. Live Tier 0 POS beats Tier 1 slang/dated/dialect-only POS (e.g. "vice" noun > dated prep).
    if (a.bestTier !== b.bestTier) return a.bestTier - b.bestTier;
    if (!statusOnly) {
      // 2b. Unary circular-yield band: substantive POS (0) < circular denominative POS (1) <
      //     unattested non-leading interjection/closed-class (2).
      const aBand = circularBand(a);
      const bBand = circularBand(b);
      if (aBand !== bBand) return aBand - bBand;
      // 3. Modal auxiliary verbs ("can", "may", "might", "will", "must") lead noun homographs.
      if (a.modalLead !== b.modalLead) return a.modalLead ? -1 : 1;
      // 4. Primary closed-class function words and primary interjections stay first.
      const aClosed = closedLead(a);
      const bClosed = closedLead(b);
      if (aClosed !== bClosed) return aClosed ? -1 : 1;
      const aIntj = interjLead(a);
      const bIntj = interjLead(b);
      if (aIntj !== bIntj) return aIntj ? -1 : 1;
      // 5. Modern Datamuse POS frequency (`preferredPosOrder`) when available, ahead of 1961 SemCor.
      if (hasPreferredPos && a.prefRank !== b.prefRank) return a.prefRank - b.prefRank;
      // 6. WordNet strong POS corpus band / WordNet attestation / monoPos.
      if (a.wnPosScore !== b.wnPosScore) return b.wnPosScore - a.wnPosScore;
      // 7. More WordNet senses when both are attested POSes (e.g. sanguine adj 2 vs noun 1, crane n 2 vs v 1).
      if (a.wnSenseCount !== b.wnSenseCount) return b.wnSenseCount - a.wnSenseCount;
      // 8. Raw SemCor count tie-breaker when sense counts also tie (e.g. ephemeral adj 1 vs noun 0).
      if (a.wnStrongTotal !== b.wnStrongTotal) return b.wnStrongTotal - a.wnStrongTotal;
    }
    // 9. Stable original POS order.
    return a.origIndex - b.origIndex;
  });

  const out = rankedGroups.flatMap((g) => g.members);
  if (!anyFrequencyAdded && out.length === defs.length && out.every((d, i) => d === defs[i])) {
    return defs;
  }
  return out;
}

/* ------------------------------------------- Universal WordNet Grammar Baseline */

const EXPLICIT_VERB_GRAMMAR_RE =
  /\b(?:transitive|intransitive|ditransitive|ambitransitive|ergative|reflexive|copulative|impersonal|auxiliary|modal|v\.\s*[ti]\.?)\b/i;

const EXPLICIT_ADJ_SYNTAX_RE = /\b(?:attributive|predicative|postpositive|postpositional)\b/i;

/** Glosses that explicitly name a direct object (e.g. "(things)", "someone", "something") must not get WordNet's fallback 'i'. */
const DIRECT_OBJECT_GLOSS_RE =
  /\((?:someone|somebody|something|one|things?|them|him|her|it|people|objects?|persons?)\)|\b(?:someone|somebody|something|one's)\b/i;

function hasExplicitTag(def: MergeableDefinition, re: RegExp): boolean {
  if ((def.grammar || []).some((g) => re.test(g))) return true;
  if ((def.labels || []).some((l) => re.test(l))) return true;
  const plain = plainGloss(def.meaning || '');
  let rest = plain;
  for (let i = 0; i < 3; i += 1) {
    const m = /^\(([^()]{1,80})\)\s*/.exec(rest);
    if (!m) break;
    if (re.test(m[1])) return true;
    rest = rest.slice(m[0].length);
  }
  return false;
}

function verbCodeToTags(code: VerbCode | undefined | null): string[] | undefined {
  if (code === 't') return ['transitive'];
  if (code === 'i') return ['intransitive'];
  if (code === 'b') return ['transitive', 'intransitive'];
  return undefined;
}

function adjCodeToTags(code: AdjCode | undefined | null): string[] | undefined {
  if (code === 'a') return ['attributive'];
  if (code === 'p') return ['predicative'];
  if (code === 'ip') return ['postpositive'];
  return undefined;
}

/**
 * Universal offline WordNet 3.1 grammar baseline for an English headword's definitions:
 * fills per-sense verb transitivity (`transitive` / `intransitive`) and adjective syntax
 * markers (`attributive` / `predicative` / `postpositive`) ONLY for senses that lack
 * explicit transitivity/syntax tags from Wiktionary, Kaikki, Datamuse, or GCIDE.
 */
export function wordnetGrammarFor(headword: string, defs: MergeableDefinition[]): WordNetGrammarBaseline {
  const senses: Array<string[] | undefined> = (defs || []).map((): string[] | undefined => undefined);
  const head: Record<string, string[]> = {};
  if (!table || !defs?.length) return { senses, head };

  const wnHit = lookupEntry(headword);
  const verbFallback = lookupVerbGrammar(headword);
  const adjUniform = lookupAdjGrammar(headword);
  const skip = new Set([...glossTokens(headword), ...(wnHit ? glossTokens(wnHit.matchedKey) : [])]);

  // Verbs
  const verbIndices: number[] = [];
  defs.forEach((d, i) => {
    if (canonicalPos(d.partOfSpeech) === 'verb') verbIndices.push(i);
  });
  if (verbIndices.length && (wnHit?.entry.v?.length || verbFallback)) {
    const wnVerbs = wnHit?.entry.v || [];
    const aligned = wnVerbs.length
      ? alignGroup(
          verbIndices.map((i) => defs[i]),
          wnVerbs,
          skip,
        )
      : verbIndices.map(() => -1);
    let filledCount = 0;
    let skippedObjectGloss = false;
    verbIndices.forEach((defIdx, k) => {
      if (hasExplicitTag(defs[defIdx], EXPLICIT_VERB_GRAMMAR_RE)) return;
      const at = aligned[k];
      const code = (at >= 0 ? (wnVerbs[at].gram as VerbCode | undefined) : undefined) || verbFallback;
      if (code === 'i' && DIRECT_OBJECT_GLOSS_RE.test(plainGloss(defs[defIdx].meaning || ''))) {
        skippedObjectGloss = true;
        return;
      }
      const tags = verbCodeToTags(code);
      if (tags) {
        senses[defIdx] = tags;
        filledCount += 1;
      }
    });
    if (filledCount > 0 && !skippedObjectGloss && (verbFallback === 't' || verbFallback === 'i')) {
      const uniform = verbCodeToTags(verbFallback);
      if (uniform) head.verb = uniform;
    }
  }

  // Adjectives
  const adjIndices: number[] = [];
  defs.forEach((d, i) => {
    if (canonicalPos(d.partOfSpeech) === 'adjective') adjIndices.push(i);
  });
  if (adjIndices.length && (wnHit?.entry.a?.length || adjUniform)) {
    const wnAdjs = wnHit?.entry.a || [];
    const aligned = wnAdjs.length
      ? alignGroup(
          adjIndices.map((i) => defs[i]),
          wnAdjs,
          skip,
        )
      : adjIndices.map(() => -1);
    let anyFilled = false;
    adjIndices.forEach((defIdx, k) => {
      if (hasExplicitTag(defs[defIdx], EXPLICIT_ADJ_SYNTAX_RE)) return;
      const at = aligned[k];
      const code = (at >= 0 ? (wnAdjs[at].gram as AdjCode | undefined) : undefined) || adjUniform;
      const tags = adjCodeToTags(code);
      if (tags) {
        senses[defIdx] = tags;
        anyFilled = true;
      }
    });
    if (anyFilled && adjUniform) {
      const uniform = adjCodeToTags(adjUniform);
      if (uniform) head.adjective = uniform;
    }
  }

  return { senses, head };
}
