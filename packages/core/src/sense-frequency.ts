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

import { canonicalPos, type MergeableDefinition } from './definition-merge';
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
  /** Externally ranked glosses (e.g. Datamuse `defs`), used when WordNet lacks SemCor counts. */
  rankedHints?: Array<{ partOfSpeech: string; meaning: string }>;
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

/** Whether `word` is an attested English lemma in WordNet 3.1 (~84k lemmas, instant once loaded). */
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
  /^(?:this term needs a definition\b|\{\{rfdef\}\}|(?:senses|meanings)\s+relating\s+to\b|(?:see(?:\s+also)?|same as|cf\.?|compare)\s+[\p{L}\s',.-]{1,45}\.?$|(?:(?:a|n|v|adv|imp|pret|pres|pl|compar|superl|p\.\s*p|p\.\s*pr|pr\.\s*p|vb\.\s*n|3d\s+pers\.?\s+sing\.?(?:\s+pres\.?)?)\.(?:\s*(?:&|and|or|,)\s*(?:a|n|v|adv|imp|pret|pres|pl|compar|superl|p\.\s*p|p\.\s*pr|pr\.\s*p|vb\.\s*n)\.)*)\s+(?:of|from)\s+)/iu;

const TIER3_LABEL_RE = /(?:^|[\s,;/(-])(?:obsolete|extinct|obs\.)(?=$|[\s,;)/-])|\b(?:obsolete|extinct)\b/i;

const TIER2_LABEL_RE =
  /(?:^|[\s,;/(-])(?:arch\.|hist\.)(?=$|[\s,;)/-])|\b(?:rare|archaic|historical|proscribed|eye[- ]dialect|nonce[- ]word|nonce|pronunciation[- ]spelling|misconstruction|obsolescent|antiquated)\b/i;

const TIER1_DOMAIN_RE =
  /(?:^|[\s,;/(-])(?:her\.|naut\.)(?=$|[\s,;)/-])|\b(?:heraldry|alchemy|falconry|tincture|mineralogy|nautical|mining|archery|horology|prosody|biblical criticism|astrology|numismatics|philately|vexillology|fencing|hunting|angling|weaving|printing|typesetting|bookbinding|fortification|ecclesiastical|canon law|liturgy|occult|tarot|rhetoric|versification|cribbage|whist|farriery|cooperage|masonry|metallurgy|shipbuilding|equestrianism|card games|bowling|billiards|snooker)\b/i;

const TIER1_STYLE_RE =
  /(?:^|[\s,;/(-])(?:vulg\.|poet\.)(?=$|[\s,;)/-])|\b(?:slang|vulgar|offensive|derogatory|pejorative|taboo|literary|poetic|humorous|jocular|facetious|dated|old[- ]fashioned|non[- ]?standard|substandard|hypercorrect|euphemistic|childish|baby talk|thieves'? cant|formerly)\b/i;

const TIER1_REGION_RE =
  /(?:^|[\s,;/(-])(?:dial\.|prov\.|scot\.)(?=$|[\s,;)/-])|\b(?:dialect|dialectal|regional|local|provincial|scotland|scottish|scots|northern england|yorkshire|ireland|irish|hiberno-english|appalachia|appalachian|cornwall|cornish|wales|welsh|geordie|lancashire|midlands|devon|sussex|cumbria|east anglia|ulster|cockney|northumbria|west country|somerset|dorset|norfolk|suffolk|kent|cheshire|shropshire|newfoundland|scouse|brummie|mancunian)\b/i;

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
  if (TIER3_LABEL_RE.test(s)) return 3;
  if (TIER2_LABEL_RE.test(s)) return 2;
  if (TIER1_DOMAIN_RE.test(s) || TIER1_STYLE_RE.test(s) || TIER1_REGION_RE.test(s)) return 1;
  return 0;
}

/**
 * Universal status/register/scope tier for any definition:
 * - 0: core modern / unlabelled / standard-register / grammar-only
 * - 1: specialized niche domain, slang, vulgar, literary, poetic, humorous, dated, nonstandard, narrow dialect/regional
 * - 2: rare, archaic, historical, proscribed, eye dialect, nonce-word
 * - 3: obsolete, extinct, or stub/heading/circular cross-reference gloss
 */
export function senseStatusTier(def: MergeableDefinition): number {
  const plain = plainGloss(def?.meaning || '');
  if (!plain || STUB_GLOSS_RE.test(plain) || isUmbrellaHeadingGloss(plain)) return 3;

  let tier = 0;
  for (const lbl of def.labels || []) {
    const t = labelTier(lbl);
    if (t > tier) tier = t;
    if (tier === 3) return 3;
  }

  // Inspect up to 3 adjacent leading parenthetical label groups in the meaning.
  let rest = plain;
  for (let i = 0; i < 3; i += 1) {
    const m = /^\(([^()]{1,90})\)\s*/.exec(rest);
    if (!m) break;
    const t = labelTier(m[1]);
    if (t > tier) tier = t;
    if (tier === 3) return 3;
    rest = rest.slice(m[0].length);
  }

  // Also check short trailing status tags such as "[Obs.]", "[Archaic]", "[Rare]".
  const trail = /\[([^[\]]{1,24})\]\s*\.?\s*$/.exec(plain);
  if (trail) {
    const t = labelTier(trail[1]);
    if (t > tier) tier = t;
  }

  return tier;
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
const NEAR_TIE = 0.75;
/** A definition token no sense of the lemma uses still dilutes the match, at half the top weight. */
const UNSEEN_TOKEN_SHARE = 0.5;
/** A definition keeps its match only if it covers the sense this well relative to the best claimant. */
const RIVAL_SHARE = 0.6;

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
 */
function overlapRow(
  def: MergeableDefinition,
  senses: WordNetSense[],
  weight: Map<string, number>,
  skip: Set<string>,
): { coverage: number[]; hits: number[] } | null {
  const text = [def.meaning, ...(def.synonyms || []).slice(0, 8)].join(' ; ');
  const all = glossTokens(text).filter((t) => !skip.has(t));
  const known = all.filter((t) => weight.has(t));
  if (!known.length) return null;
  const unseen = Math.log(1 + senses.length) * UNSEEN_TOKEN_SHARE;
  let total = 0;
  for (const t of all) total += (weight.get(t) ?? unseen) ** 2;
  const hits = senses.map((sense) => {
    const own = new Set(sense.tokens);
    let hit = 0;
    for (const t of known) if (own.has(t)) hit += weight.get(t)! ** 2;
    return hit;
  });
  return { coverage: hits.map((h) => h / total), hits };
}

/**
 * Align the definitions of one part of speech to that part of speech's
 * WordNet senses; -1 marks no confident match.
 *
 * Simplified Lesk with a most-frequent-sense prior (and earliest sense-number
 * prior when SemCor counts are tied at 0).
 */
function alignGroup(defs: MergeableDefinition[], senses: WordNetSense[], skip: Set<string>): number[] {
  if (!senses.length) return defs.map(() => -1);
  const weight = lemmaWeights(senses);
  const rows = defs.map((d) => overlapRow(d, senses, weight, skip));
  const picks = rows.map((row) => {
    if (!row) return -1;
    const top = Math.max(...row.coverage);
    if (top < MIN_COVERAGE) return -1;
    let best = -1;
    for (let i = 0; i < senses.length; i++) {
      if (row.coverage[i] < top * NEAR_TIE) continue;
      if (best < 0 || senses[i].count > senses[best].count) best = i;
    }
    return best;
  });
  const strongest = senses.map(() => 0);
  picks.forEach((at, d) => {
    if (at >= 0) strongest[at] = Math.max(strongest[at], rows[d]!.hits[at]);
  });
  return picks.map((at, d) => (at >= 0 && rows[d]!.hits[at] >= strongest[at] * RIVAL_SHARE ? at : -1));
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

function sourceConsensusScore(def: MergeableDefinition): number {
  const list = def.sources && def.sources.length ? def.sources : def.source ? [def.source] : [];
  const distinct = new Set(list.map((s) => String(s || '').trim().toLowerCase()).filter(Boolean));
  if (distinct.size >= 2) return 2;
  const sole = [...distinct][0] || '';
  if (sole.includes('webster') || sole.includes('gcide')) return 0;
  return 1;
}

function hasTierInversion<T extends MergeableDefinition>(defs: T[]): boolean {
  const posTiers = new Map<string, number[]>();
  for (const d of defs) {
    const pos = canonicalPos(d.partOfSpeech);
    const t = senseStatusTier(d);
    let arr = posTiers.get(pos);
    if (!arr) posTiers.set(pos, (arr = []));
    // Within a POS, a higher-tier (more obscure/obsolete) sense preceding a lower-tier sense.
    if (arr.length && arr[arr.length - 1] > t) return true;
    arr.push(t);
  }
  // Across POSes, a dead/demoted POS (best tier > 0) preceding a live POS with lower best tier.
  let maxBest = 0;
  for (const arr of posTiers.values()) {
    const best = Math.min(...arr);
    if (best < maxBest) return true;
    if (best > maxBest) maxBest = best;
  }
  return false;
}

/**
 * Reorder merged English senses using all 5 layers:
 * 1. Status/register/scope tiering (runs even before WordNet loads or for unknown words)
 * 2. No backward neighbor band copying; Tier 1–3 never inherit a neighbor's band
 * 3. Expanded WordNet 3.1 (polysemous SemCor counts + sense-number rank prior + monoPos + UK↔US fallback)
 * 4. External ranked hints (`preferredPosOrder`, `rankedHints`) & cross-source consensus
 * 5. Stable tie-breaking by original order
 */
export function orderSensesByFrequency<T extends MergeableDefinition>(
  headword: string,
  defs: T[],
  opts?: SenseOrderOptions,
): T[] {
  if (!defs || defs.length < 2) return defs || [];

  const hasOpts = !!(opts?.preferredPosOrder?.length || opts?.rankedHints?.length);
  if (!table) {
    void warmSenseFrequency();
    if (!hasOpts && !hasTierInversion(defs)) return defs;
  }

  const wnHit = table ? lookupEntry(headword) : null;
  const monoHit = !wnHit && table ? lookupMonoPos(headword) : null;

  // When nothing has evidence (not in WordNet, no external hints, no tier inversion,
  // and all senses share the same consensus score), return the input reference untouched.
  if (!wnHit && !monoHit && !hasOpts && !hasTierInversion(defs)) {
    const c0 = sourceConsensusScore(defs[0]);
    if (defs.every((d) => sourceConsensusScore(d) === c0)) return defs;
  }

  const skip = new Set([
    ...glossTokens(headword),
    ...(wnHit ? glossTokens(wnHit.matchedKey) : []),
    ...(monoHit ? glossTokens(monoHit.matchedKey) : []),
  ]);

  const preferredPos = (opts?.preferredPosOrder || []).map((p) => canonicalPos(p));
  const hintsByPos = new Map<string, WordNetSense[]>();
  for (const h of opts?.rankedHints || []) {
    const pos = canonicalPos(h.partOfSpeech);
    const toks = glossTokens(h.meaning);
    if (!toks.length) continue;
    if (!hintsByPos.has(pos)) hintsByPos.set(pos, []);
    hintsByPos.get(pos)!.push({ count: 0, tokens: toks });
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
    closedClass: boolean;
    wnPosScore: number;
    bestTier: number;
    prefRank: number;
    wnSenseCount: number;
    origIndex: number;
  }

  let anyFrequencyAdded = false;
  const rankedGroups: RankedGroup[] = [];
  let groupIndex = 0;

  for (const [pos, rawMembers] of groups) {
    const members = rawMembers.slice();
    const tiers = members.map((m) => senseStatusTier(m));
    const bestTier = Math.min(...tiers);
    const deadTier = bestTier >= 2 ? bestTier : 0;
    const wn = WN_POS[pos];
    const wnSenses = wn && wnHit ? wnHit.entry[wn] || [] : [];

    // Align senses within this POS to WordNet (if present) and external rankedHints (if present).
    const wnAligned = wnSenses.length ? alignGroup(members, wnSenses, skip) : members.map(() => -1);
    const hints = hintsByPos.get(pos) || [];
    const hintAligned = hints.length ? alignGroup(members, hints, skip) : members.map(() => -1);

    const scored = members.map((def, i) => {
      const at = wnAligned[i];
      let item = def;
      let band = -1;
      let wnRank = Number.POSITIVE_INFINITY;
      if (at >= 0) {
        const count = wnSenses[at].count;
        item = { ...def, frequency: count };
        anyFrequencyAdded = true;
        band = frequencyBand(count);
        wnRank = at + 1;
      }
      const hAt = hintAligned[i];
      const hintRank = hAt >= 0 ? hAt + 1 : Number.POSITIVE_INFINITY;
      return {
        item,
        i,
        tier: tiers[i],
        band,
        wnRank,
        hintRank,
        consensus: sourceConsensusScore(def),
      };
    });

    scored.sort((a, b) => {
      // 1. Status/register tier (0 < 1 < 2 < 3) ALWAYS comes first.
      if (a.tier !== b.tier) return a.tier - b.tier;
      // 2. SemCor frequency band (higher wins; aligned count=0 is band 0 > unaligned -1).
      if (a.band !== b.band) return b.band - a.band;
      // 3. When both align to zero-count WordNet senses (band === 0), use WordNet's
      //    lexicographer sense-number order (sense 1 > sense 2 > ...).
      //    When band >= 1 (same non-zero SemCor doubling band, e.g. bank 20 vs 25),
      //    preserve source order rather than overriding by sense number.
      if (a.band === 0 && a.wnRank !== b.wnRank) return a.wnRank - b.wnRank;
      // 4. External ranked hints (e.g. Datamuse) when WordNet didn't align either sense.
      if (a.band < 0 && a.hintRank !== b.hintRank) return a.hintRank - b.hintRank;
      // 5. Cross-source consensus within same tier and band.
      if (a.consensus !== b.consensus) return b.consensus - a.consensus;
      // 6. Stable tie-break by original order.
      return a.i - b.i;
    });

    // POS-level score.
    let wnPosScore = 0;
    if (!wn) {
      wnPosScore = CLOSED_CLASS.has(pos) ? 1000 : -1;
    } else if (wnHit) {
      if (wnSenses.length) {
        const total = wnSenses.reduce((n, s) => n + s.count, 0);
        wnPosScore = total > 0 ? 100 + frequencyBand(total) : 50;
      } else {
        wnPosScore = 0;
      }
    } else if (monoHit) {
      wnPosScore = wn === monoHit.pos ? 50 : 0;
    }

    const prefIdx = preferredPos.indexOf(pos);
    rankedGroups.push({
      pos,
      members: scored.map((s) => s.item),
      deadTier,
      closedClass: CLOSED_CLASS.has(pos),
      wnPosScore,
      bestTier,
      prefRank: prefIdx >= 0 ? prefIdx : Number.POSITIVE_INFINITY,
      wnSenseCount: wnSenses.length,
      origIndex: groupIndex++,
    });
  }

  rankedGroups.sort((a, b) => {
    // 1. Dead/all-archaic/all-obsolete POS sections always follow live POS sections.
    if (a.deadTier !== b.deadTier) return a.deadTier - b.deadTier;
    // 2. Closed-class function words lead open-class POSes when live.
    if (a.closedClass !== b.closedClass) return a.closedClass ? -1 : 1;
    // 3. WordNet POS corpus band / WordNet POS attestation / monoPos.
    if (a.wnPosScore !== b.wnPosScore) return b.wnPosScore - a.wnPosScore;
    // 4. Live Tier 0 POS beats Tier 1 niche/slang/dialect-only POS when WordNet ties.
    if (a.bestTier !== b.bestTier) return a.bestTier - b.bestTier;
    // 5. External preferredPosOrder (e.g. Datamuse md=dpr tags).
    if (a.prefRank !== b.prefRank) return a.prefRank - b.prefRank;
    // 6. More WordNet senses when both are zero-count attested POSes (e.g. sanguine adj 2 vs noun 1).
    if (a.wnSenseCount !== b.wnSenseCount) return b.wnSenseCount - a.wnSenseCount;
    // 7. Stable original POS order.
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
