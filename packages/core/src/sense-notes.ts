/**
 * What a learner's dictionary prints around a gloss, read from Wiktionary's wikitext,
 * Kaikki.org JSONL, and inline plain-text glosses (Datamuse, Free Dictionary, GCIDE):
 * grammar codes ("countable", "transitive", "with on or upon"), usage labels ("informal",
 * "chiefly UK", "law"), synonyms and opposites under a sense, and collocations.
 *
 * Oxford Learner's, Longman and Cambridge print grammar in square brackets and usage labels
 * in round ones, both before the definition; Wiktionary writes both in one {{lb}} template,
 * so each label is sorted into one or the other here.
 */
import { extractLanguageSection, scanTemplates } from './etymology';
import { exampleKey } from './example-text';
import { objectUsageText, wikiInline } from './morpheme-wiki';
import { normalizeMeaningForMerge } from './definition-merge';
import { stripSisterProjects } from './lookup-policy';

/** The notes of one sense. Every list holds display text. */
export interface SenseNotes {
  /** "countable", "usually uncountable", "transitive", "with on or upon". */
  grammar?: string[];
  /** "informal", "chiefly UK", "law", "of a person". */
  labels?: string[];
  synonyms?: string[];
  antonyms?: string[];
  /** "make a proposition", "a tempting proposition". */
  collocations?: string[];
}

/**
 * Words {{lb}} joins to the next label with a space instead of a comma ("usually uncountable",
 * "chiefly UK", "not comparable"), as Wiktionary's Module:labels does.
 */
const QUALIFIERS = new Set([
  'almost', 'also', 'always', 'broadly', 'by', 'chiefly', 'commonly', 'especially', 'except',
  'excluding', 'extremely', 'formerly', 'frequently', 'generally', 'in', 'including', 'loosely',
  'mainly', 'many', 'markedly', 'mildly', 'mostly', 'never', 'normally', 'not', 'now',
  'occasionally', 'of', 'often', 'only', 'originally', 'possibly', 'predominantly', 'primarily',
  'principally', 'properly', 'rarely', 'slightly', 'sometimes', 'somewhat', 'specifically',
  'strictly', 'strongly', 'than', 'then', 'typically', 'usually', 'very',
]);

/** Leading modifiers stripped when checking whether a compound phrase is a grammar code. */
const GRAMMAR_QUALIFIERS = new Set([...QUALIFIERS, 'figuratively', 'literally']);

/**
 * Short and alternative names {{lb}} and Kaikki tags accept, as Wiktionary displays them.
 * Wiktionary keeps some near names apart: "figurative" and "figuratively", "dialect" and
 * "dialectal" are labels of their own, and "trans" means transgender, not transitive.
 */
const ALIASES: Record<string, string> = {
  c: 'countable',
  count: 'countable',
  uc: 'uncountable',
  uncount: 'uncountable',
  'not countable': 'uncountable',
  'no-plural': 'uncountable',
  t: 'transitive',
  tr: 'transitive',
  vt: 'transitive',
  'v. t.': 'transitive',
  'v.t.': 'transitive',
  i: 'intransitive',
  vi: 'intransitive',
  'v. i.': 'intransitive',
  'v.i.': 'intransitive',
  intr: 'intransitive',
  intrans: 'intransitive',
  ditrans: 'ditransitive',
  refl: 'reflexive',
  attr: 'attributive',
  attrib: 'attributive',
  attributively: 'attributive',
  pred: 'predicative',
  predicatively: 'predicative',
  postpositional: 'postpositive',
  nc: 'not comparable',
  'not-comparable': 'not comparable',
  uncomparable: 'not comparable',
  comparable: 'comparable',
  'not-generally-comparable': 'not generally comparable',
  'pl-only': 'plural only',
  'plural-only': 'plural only',
  pluralonly: 'plural only',
  'plurale tantum': 'plural only',
  'pluralia tantum': 'plural only',
  pl: 'plural',
  sg: 'singular',
  'in-plural': 'in the plural',
  'in plural': 'in the plural',
  'in the plural': 'in the plural',
  'in-singular': 'in the singular',
  'in singular': 'in the singular',
  'in the singular': 'in the singular',
  'sg-only': 'singular only',
  'singular-only': 'singular only',
  'singulare tantum': 'singular only',
  inf: 'informal',
  fml: 'formal',
  colloq: 'colloquial',
  'colloq.': 'colloquial',
  obs: 'obsolete',
  'obs.': 'obsolete',
  arch: 'archaic',
  'arch.': 'archaic',
  hist: 'historical',
  'hist.': 'historical',
  dated: 'dated',
  derog: 'derogatory',
  vulg: 'vulgar',
  'vulg.': 'vulgar',
  fig: 'figurative',
  'fig.': 'figurative',
  metaph: 'figurative',
  transf: 'figurative',
  lit: 'literally',
  pejorative: 'derogatory',
  euphemism: 'euphemistic',
  jocular: 'humorous',
  british: 'UK',
  britain: 'UK',
  uk: 'UK',
  us: 'US',
  'u.s.': 'US',
  'u. s.': 'US',
  american: 'US',
  america: 'US',
  au: 'Australia',
  aus: 'Australia',
  australian: 'Australia',
  nz: 'New Zealand',
  ca: 'Canada',
  canadian: 'Canada',
  ie: 'Ireland',
  irish: 'Ireland',
  safr: 'South Africa',
  scottish: 'Scotland',
  'scot.': 'Scotland',
  indian: 'India',
  'dial.': 'dialectal',
  'prov.': 'provincial',
  'poet.': 'poetic',
  'bot.': 'botany',
  'zool.': 'zoology',
  'med.': 'medicine',
  'naut.': 'nautical',
  'mil.': 'military',
  'her.': 'heraldry',
  'chem.': 'chemistry',
  'math.': 'mathematics',
  'mus.': 'music',
  'geol.': 'geology',
  'anat.': 'anatomy',
  'astron.': 'astronomy',
  'print.': 'printing',
  'gram.': 'grammar',
  'rhet.': 'rhetoric',
  'eccl.': 'ecclesiastical',
  'theol.': 'theology',
  'phys.': 'physics',
  'elec.': 'electricity',
  'mech.': 'mechanics',
  'com.': 'commerce',
  'fin.': 'finance',
  'fort.': 'fortification',
  'paint.': 'painting',
  'sculp.': 'sculpture',
  'pharm.': 'pharmacy',
  'surg.': 'surgery',
  'pathol.': 'pathology',
  'physiol.': 'physiology',
  'opt.': 'optics',
  'geom.': 'geometry',
  'alg.': 'algebra',
  'myth.': 'mythology',
  'antiq.': 'antiquities',
  'bib.': 'biblical',
};

/** Labels about how the word is built into a sentence; the rest say where and how it is used. */
const GRAMMAR = new Set([
  'countable', 'uncountable', 'transitive', 'intransitive', 'ditransitive', 'ambitransitive', 'reflexive',
  'reciprocal', 'ergative', 'impersonal', 'stative', 'copulative', 'auxiliary', 'modal', 'causative',
  'catenative', 'attributive', 'predicative', 'postpositive', 'not comparable', 'comparable', 'uncomparable',
  'not generally comparable', 'generally not comparable', 'gradable', 'ungradable',
  'plural only', 'singular only', 'plural', 'singular', 'collective',
  'in the plural', 'in plural', 'in the singular', 'in singular',
  'usually in the plural', 'usually in plural', 'commonly in plural', 'often in plural', 'always in the plural',
  'passive', 'in the passive', 'mass noun', 'count noun', 'in the negative', 'in negative constructions',
  'in combination', 'used in the plural', 'with a plural verb', 'with a singular verb',
  'object-oriented', 'phrasal', 'perfective', 'imperfective',
  'masculine', 'feminine', 'neuter', 'common gender', 'animate', 'inanimate', 'dual', 'indeclinable', 'invariable',
]);

/** A label that names a pattern: "with on or upon", "+ to-infinitive", "followed by of", "auxiliary sein". */
const PATTERN = /^(?:with|\+|followed by|construed with|used with|takes?|auxiliary\s+\S|in (?:the )?(?:plural|singular|passive|negative)|in negative)\b/i;

/** Sister-project boxes and anchors that stand at the start of a sense line; they are not labels. */
const SKIPPED_LEAD = /^(?:wp|wikipedia|pedia|slim-wikipedia|wiki|commons|commonscat|wikispecies|specieslite|wikiquote|wikisource|wikibooks|wikiversity|wikivoyage|wikinews|wikidata|senseid|sid|anchor|tcx|rfclarify|rfdef|rfv-sense|rfd-sense|attention|defdate|c|topics|top|cln|catlangname)$/i;

/** Plain text of a wikitext fragment, with the character references wikiInline leaves ("&emsp;"). */
function plain(raw: string): string {
  return wikiInline(raw)
    .replace(/&#(\d+);/g, (_m, n: string) => String.fromCodePoint(Number(n)))
    .replace(/&#x([0-9a-f]+);/gi, (_m, n: string) => String.fromCodePoint(parseInt(n, 16)))
    .replace(/&(?:emsp|ensp|thinsp|nbsp);/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function display(raw: string): string {
  const text = plain(raw).replace(/_/g, ' ').replace(/\s+/g, ' ').trim();
  return ALIASES[text.toLowerCase()] || text;
}

/**
 * {{lb|en|heading}} marks a line that only heads its sub-senses ("Senses relating to
 * grasping"); it says nothing about how the word is used, and the sub-senses do not take it.
 */
const STRUCTURAL = new Set(['heading']);

const UMBRELLA_RELATING_RE =
  /^(?:(?:other|various|general|miscellaneous|specific|literal|figurative|extended|transferred|broad|narrow|modern|archaic|obsolete|historical)\s+)?(?:senses?|meanings?|uses?)\s+(?:relating|related|pertaining|referring)\s+to\b/i;
const UMBRELLA_TRAILING_SENSES_RE = /\b(?:senses|meanings)\s*[.:]?\s*$/i;
const REAL_DEF_LEAD_RE =
  /^(?:a|an|the|to|of|in|on|by|for|with|from|as|at|having|being|characterized|relating|pertaining|referring|used|one|someone|somebody|something|that|which|able|capable|lacking|without|deprived|perceived|perceiving|appealing|affecting|expressing|conveying|bearing|carrying|possessing|showing|involving|suggesting|loss|state|act|faculty)\b/i;
const LITERAL_SENSES_PHRASE_RE =
  /\b(?:the|one's|their|his|her|its|our|your|five|six|human|bodily|all|both|two|three|right|keen|sharp|dull|normal|multiple|different|several|many|hidden|double|dual|opposite|contrary)\s+(?:[a-z]+\s+)?(?:senses|meanings)\b/i;
const FINITE_VERB_RE = /\b(?:is|are|was|were|be|been|has|have|had|can|could|may|might|will|would|shall|should|does|do|did)\b/i;

/**
 * Structural Wiktionary umbrella/group headings that organize sub-senses rather than define
 * a meaning ("Scientific and alchemical senses.", "Senses relating to colour or pigment.").
 * Real definitions that mention "the senses" ("To perceive through the senses.") return false.
 */
export function isUmbrellaHeadingGloss(rawMeaning: string): boolean {
  const plainText = stripSisterProjects(String(rawMeaning || ''))
    .replace(/<(style|script)\b[^>]*>[\s\S]*?<\/\1>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/gi, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!plainText) return false;
  if (UMBRELLA_RELATING_RE.test(plainText)) return true;
  return (
    plainText.length <= 80 &&
    !plainText.includes(';') &&
    UMBRELLA_TRAILING_SENSES_RE.test(plainText) &&
    plainText.split(/\s+/).length <= 10 &&
    !REAL_DEF_LEAD_RE.test(plainText) &&
    !LITERAL_SENSES_PHRASE_RE.test(plainText) &&
    !FINITE_VERB_RE.test(plainText)
  );
}

function normCollocationKey(raw: string): string {
  const decoded = String(raw || '')
    .replace(/&#(\d+);/g, (_m, n: string) => String.fromCodePoint(Number(n)))
    .replace(/&#x([0-9a-f]+);/gi, (_m, n: string) => String.fromCodePoint(parseInt(n, 16)))
    .replace(/&(?:emsp|ensp|thinsp|nbsp);/gi, ' ');
  return exampleKey(decoded);
}

/**
 * True when an example string is entirely covered by a sense's collocations (either an exact
 * match or a semicolon/middle-dot-joined list of collocations, such as Wiktionary's
 * "tincture of iodine; tincture of cannabis; tincture of opium").
 */
export function isExampleCoveredByCollocations(
  example: string,
  collocations: readonly string[] | undefined,
): boolean {
  if (!collocations?.length) return false;
  const collSet = new Set(collocations.map(normCollocationKey).filter(Boolean));
  if (!collSet.size) return false;
  const decoded = String(example || '')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&#(\d+);/g, (_m, n: string) => String.fromCodePoint(Number(n)))
    .replace(/&#x([0-9a-f]+);/gi, (_m, n: string) => String.fromCodePoint(parseInt(n, 16)))
    .replace(/&(?:emsp|ensp|thinsp|nbsp);/gi, ' ');
  const whole = normCollocationKey(decoded);
  if (!whole) return false;
  if (collSet.has(whole)) return true;
  const parts = decoded.split(/\s*[;·\n]\s*/).map(normCollocationKey).filter(Boolean);
  return parts.length > 0 && parts.every((p) => collSet.has(p));
}

export function stripCollocationExamples(
  examples: readonly string[] | undefined,
  collocations: readonly string[] | undefined,
): string[] | undefined {
  if (!examples?.length) return undefined;
  if (!collocations?.length) return [...examples];
  const filtered = examples.filter((ex) => !isExampleCoveredByCollocations(ex, collocations));
  return filtered.length ? filtered : undefined;
}

/** Whether a label (or a joined one, "usually uncountable") belongs with the grammar codes. */
export function isGrammarLabel(label: string): boolean {
  const words = String(label || '').toLowerCase().trim();
  if (!words) return false;
  // "countable and uncountable", "transitive or intransitive".
  const joined = words.split(/\s+(?:and|or)\s+/);
  if (joined.length > 1 && joined.every((w) => isGrammarLabel(w))) return true;
  if (PATTERN.test(words)) return true;
  if (GRAMMAR.has(words) || GRAMMAR.has(ALIASES[words] || '')) return true;
  // "usually uncountable", "chiefly transitive", "often in the plural", "chiefly with of": check each suffix after a qualifier.
  const parts = words.split(/\s+/);
  for (let at = 0; at < parts.length - 1 && GRAMMAR_QUALIFIERS.has(parts[at]); at += 1) {
    const rest = parts.slice(at + 1).join(' ');
    if (GRAMMAR.has(rest) || GRAMMAR.has(ALIASES[rest] || '') || PATTERN.test(rest)) return true;
  }
  return false;
}

/** The labels of one {{lb|lang|…}}, joined as Wiktionary joins them and sorted into grammar and usage. */
export function labelTemplateNotes(params: string[]): { grammar: string[]; labels: string[] } {
  const phrases: string[][] = [];
  let glue = false;
  for (const raw of params) {
    const p = String(raw || '').trim();
    if (!p) continue;
    if (p === '_') {
      glue = true;
      continue;
    }
    const key = p.toLowerCase();
    if (key === 'and' || key === 'or' || (key === 'except' && phrases.length > 0)) {
      if (phrases.length) {
        phrases[phrases.length - 1].push(key);
        glue = true;
      }
      continue;
    }
    if (STRUCTURAL.has(key)) continue;
    // "ambitransitive" is printed as both.
    const texts = key === 'ambitransitive' || key === 'ambi' || key === 'ambitrans' ? ['transitive', 'intransitive'] : [display(p)];
    for (const text of texts) {
      if (!text) continue;
      if (glue && phrases.length) phrases[phrases.length - 1].push(text);
      else phrases.push([text]);
      glue = QUALIFIERS.has(text.toLowerCase());
    }
  }
  const grammar: string[] = [];
  const labels: string[] = [];
  for (const words of phrases) {
    const text = words.join(' ');
    (isGrammarLabel(text) ? grammar : labels).push(text);
  }
  return { grammar, labels };
}

/** A term from a {{syn}} or {{ant}} parameter: inline modifiers, #POS anchors, lang prefixes and Thesaurus pages dropped. */
function nymTerm(raw: string): string {
  let t = String(raw || '').replace(/<[a-z]+:[^>]*>/gi, '').trim();
  if (!t || /^(?:Thesaurus|Appendix|Wikisaurus):/i.test(t) || t === ';') return '';
  t = wikiInline(t);
  t = t.replace(/^(?:mul|[a-z]{2,3}):/i, '').replace(/#.*$/, '').trim();
  return t;
}

function pushUnique(list: string[], items: string[]): void {
  for (const i of items) if (i && !list.some((x) => x.toLowerCase() === i.toLowerCase())) list.push(i);
}

export interface WikiSense {
  /** The gloss as plain text, for matching to the definitions API. */
  text: string;
  notes: SenseNotes;
  /** Whether the line has an {{lb}} of its own (not one taken from the sense above it). */
  labelled?: boolean;
  /** Whether the line is a structural heading ({{lb|...|heading}}), not a real definition. */
  heading?: boolean;
}

export interface WikiPosSection {
  /** The heading as written: "Noun", "Verb", "Proper noun". */
  heading: string;
  /** Grammar from the headword line: ["countable"], ["uncountable"], ["not comparable"], ["transitive"], etc. */
  head: string[];
  /** Usage/status labels from the headword line (e.g. {{tlb|en|obsolete}}). */
  headLabels?: string[];
  senses: WikiSense[];
}

const GENDER_NOUN_TEMPLATES = new Set([
  'fr-noun', 'es-noun', 'it-noun', 'pt-noun', 'ca-noun', 'ro-noun', 'de-noun', 'nl-noun',
  'sv-noun', 'da-noun', 'nb-noun', 'nn-noun', 'pl-noun', 'cs-noun', 'sk-noun', 'hr-noun', 'sh-noun',
]);

const ASPECT_VERB_TEMPLATES = new Set([
  'ru-verb', 'uk-verb', 'be-verb', 'pl-verb', 'cs-verb', 'sk-verb', 'bg-verb',
]);

function genderCodesFromSpec(raw: string): string[] {
  const out: string[] = [];
  const head = String(raw || '').split(',')[0].trim().toLowerCase();
  if (!head) return out;
  if (head === 'mf' || head === 'm-f') {
    out.push('masculine', 'feminine');
    return out;
  }
  const base = head.split('-')[0];
  if (base === 'm') out.push('masculine');
  else if (base === 'f') out.push('feminine');
  else if (base === 'n') out.push('neuter');
  else if (base === 'c') out.push('common gender');
  if (head === 'p' || head.endsWith('-p')) out.push('plural');
  return out;
}

function headNotesFromTemplate(name: string, positional: string[], named: Record<string, string>): { grammar: string[]; labels: string[] } {
  const grammar: string[] = [];
  const labels: string[] = [];
  const n = name.toLowerCase();
  const first = (positional[0] || '').trim();

  if (n === 'en-plural noun' || n === 'en-plural-noun') {
    pushUnique(grammar, ['plural only']);
  } else if (n === 'en-noun') {
    if (first === '-') {
      pushUnique(grammar, positional.length > 1 ? ['usually uncountable'] : ['uncountable']);
    } else if (first === '~') {
      pushUnique(grammar, ['countable', 'uncountable']);
    } else if (first === '!' || first === '?') {
      // unattested or uncertain
    } else if (positional.slice(1).some((p) => p.trim() === '-')) {
      pushUnique(grammar, ['usually countable']);
    } else {
      pushUnique(grammar, ['countable']);
    }
  } else if (n === 'en-adj' || n === 'en-adv') {
    if (first === '-' && positional.length === 1) {
      pushUnique(grammar, ['not comparable']);
    } else if ((first === '-' && positional.length > 1) || /^-,/.test(first)) {
      pushUnique(grammar, ['not generally comparable']);
    }
  } else if (n === 'tlb' || n === 'term-label' || n === 'lb' || n === 'lbl' || n === 'label') {
    const res = labelTemplateNotes(positional.slice(1));
    pushUnique(grammar, res.grammar);
    pushUnique(labels, res.labels);
  } else if (GENDER_NOUN_TEMPLATES.has(n)) {
    const spec = named.g || named.g1 || first;
    pushUnique(grammar, genderCodesFromSpec(spec));
    if (named.g2) pushUnique(grammar, genderCodesFromSpec(named.g2));
  } else if (n === 'head' || n === 'la-noun' || n === 'ru-noun' || n === 'ru-noun+') {
    for (const k of ['g', 'g1', 'g2', 'g3']) {
      if (named[k]) pushUnique(grammar, genderCodesFromSpec(named[k]));
    }
    if (n === 'ru-noun' || n === 'ru-noun+') {
      for (const p of positional) {
        if (/^(?:m|f|n)(?:-(?:in|an))?$/i.test(p.trim())) pushUnique(grammar, genderCodesFromSpec(p));
      }
    }
  } else if (ASPECT_VERB_TEMPLATES.has(n)) {
    const cand = [named.a, ...positional].filter(Boolean).map((x) => x.trim().toLowerCase());
    for (const c of cand) {
      if (c === 'pf') pushUnique(grammar, ['perfective']);
      else if (c === 'impf') pushUnique(grammar, ['imperfective']);
      else if (c === 'both') pushUnique(grammar, ['imperfective', 'perfective']);
    }
  }
  return { grammar, labels };
}

/**
 * Grammar codes and usage labels from a Wiktionary POS section's headword line:
 * {{en-noun}}, {{en-plural noun}}, {{en-adj}}, {{en-adv}}, {{tlb}}/{{term-label}}/{{lb}},
 * and non-English gender/aspect headword templates.
 */
export function headNotes(body: string): { grammar: string[]; labels: string[] } {
  const firstSense = body.search(/^#/m);
  const headLines = firstSense < 0 ? body : body.slice(0, firstSense);
  const grammar: string[] = [];
  const labels: string[] = [];
  for (const t of scanTemplates(headLines)) {
    const res = headNotesFromTemplate(t.name, t.positional, t.named);
    pushUnique(grammar, res.grammar);
    pushUnique(labels, res.labels);
  }
  return { grammar, labels };
}

/** Grammar codes that the headword line gives the whole part of speech. */
export function headGrammar(body: string): string[] {
  return headNotes(body).grammar;
}

function senseLine(line: string): WikiSense {
  const notes: SenseNotes = {};
  let labelled = false;
  let heading = false;
  let rest = line.trim();
  // Only the templates in front of the gloss label it; one later in the line ("…; {{lb|en|logic}}
  // a predicate…") labels a clause, not the sense.
  for (let guard = 0; guard < 12 && rest.startsWith('{{'); guard += 1) {
    const t = scanTemplates(rest)[0];
    if (!t || !rest.startsWith(t.source)) break;
    const name = t.name;
    if (name === 'lb' || name === 'lbl' || name === 'label' || name === 'tlb' || name === 'term-label') {
      const params = t.positional.slice(1);
      if (params.some((p) => STRUCTURAL.has(String(p || '').trim().toLowerCase()))) heading = true;
      const { grammar, labels } = labelTemplateNotes(params);
      if (grammar.length) pushUnique((notes.grammar ||= []), grammar);
      if (labels.length) pushUnique((notes.labels ||= []), labels);
      labelled = true;
    } else if (name === 'context' || name === 'cx' || name === 'tcx') {
      // Legacy Wiktionary context templates: drop positional[0] only when it is a language code
      // (and no explicit lang= parameter was given), so {{context|obsolete}} preserves "obsolete".
      const p0 = String(t.positional[0] || '').trim();
      const hasLangLead = !t.named.lang && /^[a-z]{2,3}(?:-[a-z0-9]+)*$/i.test(p0) && t.positional.length > 1;
      const params = hasLangLead ? t.positional.slice(1) : t.positional;
      if (params.some((p) => STRUCTURAL.has(String(p || '').trim().toLowerCase()))) heading = true;
      const { grammar, labels } = labelTemplateNotes(params);
      if (grammar.length) pushUnique((notes.grammar ||= []), grammar);
      if (labels.length) pushUnique((notes.labels ||= []), labels);
      labelled = true;
    } else if (name === 'sense') {
      const text = t.positional.map(display).filter(Boolean).join(', ');
      if (text) pushUnique((notes.labels ||= []), [text]);
    } else if (name === 'indtr') {
      pushUnique((notes.grammar ||= []), ['intransitive']);
    } else if (name === '+obj' || name === '+preo' || name === '+aux') {
      const pattern = objectUsageText(name, t.positional, t.named);
      if (pattern) pushUnique((notes.grammar ||= []), [pattern]);
    } else if (name === 'q' || name === 'qual' || name === 'qualifier' || name === 'i' || name === 'qf') {
      for (const p of t.positional) {
        const text = display(p);
        if (!text) continue;
        if (isGrammarLabel(text)) pushUnique((notes.grammar ||= []), [text]);
        else pushUnique((notes.labels ||= []), [text]);
      }
    } else if (!SKIPPED_LEAD.test(name)) {
      break;
    }
    rest = rest.slice(t.source.length).trimStart();
  }

  // Scan trailing valency/auxiliary templates ({{+obj}}, {{+preo}}, {{+aux}}) and strip {{defdate}}
  // so they land in structured grammar notes without disturbing gloss alignment.
  for (const t of scanTemplates(rest)) {
    if (t.name === '+obj' || t.name === '+preo' || t.name === '+aux') {
      const pattern = objectUsageText(t.name, t.positional, t.named);
      if (pattern) pushUnique((notes.grammar ||= []), [pattern]);
      rest = rest.split(t.source).join(' ').trim();
    } else if (t.name === 'defdate') {
      rest = rest.split(t.source).join(' ').trim();
    }
  }

  return { text: wikiInline(rest), notes, ...(labelled ? { labelled } : {}), ...(heading ? { heading } : {}) };
}

function subLine(line: string, sense: WikiSense): void {
  for (const t of scanTemplates(line)) {
    const n = t.name;
    if (n === 'syn' || n === 'synonyms' || n === 'syn-lite') {
      pushUnique((sense.notes.synonyms ||= []), t.positional.slice(1).map(nymTerm));
    } else if (n === 'ant' || n === 'antonyms' || n === 'ant-lite') {
      pushUnique((sense.notes.antonyms ||= []), t.positional.slice(1).map(nymTerm));
    } else if (n === 'co' || n === 'coi' || n === 'collocation') {
      // One {{co}} may hold several, set apart by semicolons ("walking about;&emsp; rushing about").
      const texts = plain(t.positional[1] || '').split(/\s*;\s*/).filter((x) => x && x.length <= 80);
      if (texts.length) pushUnique((sense.notes.collocations ||= []), texts);
    }
  }
}

/**
 * Every part-of-speech section of one language on a Wiktionary page, in page order, with its
 * headword grammar/labels and its senses' notes. `language` is the section's name ("English").
 */
export function wikiSenseSections(wikitext: string, language = 'English'): WikiPosSection[] {
  const scope = extractLanguageSection(String(wikitext || ''), language);
  if (!scope) return [];
  const heads = [...scope.matchAll(/^(={3,6})\s*([^=\n]+?)\s*\1\s*$/gm)];
  const out: WikiPosSection[] = [];
  heads.forEach((h, i) => {
    const start = (h.index ?? 0) + h[0].length;
    const end = i + 1 < heads.length ? heads[i + 1].index ?? scope.length : scope.length;
    const body = scope.slice(start, end);
    if (!/^#[^:*]/m.test(body)) return;
    const hn = headNotes(body);
    const section: WikiPosSection = {
      heading: h[2].replace(/\s+\d+$/, '').trim(),
      head: hn.grammar,
      ...(hn.labels.length ? { headLabels: hn.labels } : {}),
      senses: [],
    };
    // The sense each "#:" line belongs to, by depth: "##:" goes with the last "##" sense.
    const byDepth: WikiSense[] = [];
    for (const line of body.split('\n')) {
      const m = /^(#+)(.*)$/.exec(line);
      if (!m) continue;
      const depth = m[1].length;
      const mark = m[2].charAt(0);
      if (mark === '*') continue;
      if (mark === ':') {
        const owner = byDepth[depth - 1] || section.senses[section.senses.length - 1];
        if (owner) subLine(m[2].slice(1), owner);
        continue;
      }
      const sense = senseLine(m[2]);
      // A sub-sense ("##") is read under its sense's labels: "ditransitive" on "To move,
      // provide…" holds for "To make a present of" below it, and parent status labels
      // ("obsolete", "archaic", "historical", "dated", "rare") still apply when the sub-sense
      // adds its own domain label ("alchemy", "chemistry").
      const parent = depth > 1 ? byDepth[depth - 2] : undefined;
      if (parent) {
        if (!sense.notes.grammar && parent.notes.grammar) sense.notes.grammar = [...parent.notes.grammar];
        if (parent.notes.labels?.length) {
          if (!sense.notes.labels?.length) {
            sense.notes.labels = [...parent.notes.labels];
          } else {
            const statusLabels = parent.notes.labels.filter((l) => /\b(?:obsolete|archaic|historical|dated|rare)\b/i.test(l));
            if (statusLabels.length) {
              const merged = [...statusLabels];
              pushUnique(merged, sense.notes.labels);
              sense.notes.labels = merged;
            }
          }
        }
      }
      // Head-level usage labels (e.g. {{tlb|en|obsolete}} on an obsolete POS) apply to every
      // sense in the section without setting `labelled` (the API only emits usage-label-sense
      // for inline {{lb}} on the sense line).
      if (hn.labels.length) pushUnique((sense.notes.labels ||= []), hn.labels);
      section.senses.push(sense);
      byDepth[depth - 1] = sense;
      byDepth.length = depth;
    }
    out.push(section);
  });
  return out;
}

/* ------------------------------------------- Inline Plain-Text Sense Notes */

const INLINE_PROSE_RE =
  /^(?:a|an|the|someone|somebody|something|one|one's|e\.g\.|i\.e\.|such as|as in|for example|especially of|chiefly of|usually of|often of|of an?|of the|used of|used especially of|said of|applied to|referring to|relating to|pertaining to|with reference to|in reference to)\b|\b(?:someone|somebody|something)\b/i;

const KNOWN_INLINE_LABELS = new Set([
  // Status / register / tone
  'obsolete', 'archaic', 'historical', 'dated', 'rare', 'extinct', 'proscribed', 'nonstandard',
  'non-standard', 'substandard', 'slang', 'vulgar', 'offensive', 'derogatory', 'pejorative',
  'taboo', 'informal', 'formal', 'colloquial', 'literary', 'poetic', 'humorous', 'jocular',
  'facetious', 'euphemistic', 'figurative', 'figuratively', 'literal', 'literally',
  'by extension', 'eye dialect', 'eye-dialect', 'nonce', 'nonce-word', 'hypercorrect',
  'childish', 'ironic', 'sarcastic', 'polite', 'honorific', 'humble', 'sensitive', 'cant',
  'old-fashioned', 'antiquated', 'obsolescent', 'uncommon', 'reclaimed',
  // Regions & dialects
  'us', 'uk', 'british', 'american', 'canada', 'canadian', 'australia', 'australian',
  'new zealand', 'south africa', 'india', 'indian', 'ireland', 'irish', 'scotland', 'scottish',
  'scots', 'wales', 'welsh', 'cornwall', 'cornish', 'northern england', 'yorkshire', 'lancashire',
  'midlands', 'devon', 'sussex', 'cumbria', 'east anglia', 'ulster', 'cockney', 'geordie',
  'appalachia', 'appalachian', 'northumbria', 'west country', 'newfoundland', 'england', 'eng.',
  'dialect', 'dialectal', 'regional', 'local', 'provincial', 'commonwealth',
  // Domains & fields
  'law', 'legal', 'medicine', 'medical', 'anatomy', 'biology', 'botany', 'zoology', 'chemistry',
  'physics', 'mathematics', 'math', 'geometry', 'algebra', 'astronomy', 'geology', 'mineralogy',
  'computing', 'computer science', 'programming', 'internet', 'finance', 'economics', 'business',
  'commerce', 'accounting', 'banking', 'investments', 'politics', 'government', 'military',
  'nautical', 'naval', 'aviation', 'rail', 'architecture', 'engineering', 'electronics',
  'electricity', 'mechanics', 'optics', 'acoustics', 'music', 'art', 'painting', 'sculpture',
  'literature', 'rhetoric', 'grammar', 'linguistics', 'phonetics', 'phonology', 'prosody',
  'logic', 'philosophy', 'psychology', 'sociology', 'theology', 'religion', 'ecclesiastical',
  'christianity', 'judaism', 'islam', 'biblical', 'biblical criticism', 'mythology', 'folklore',
  'heraldry', 'alchemy', 'astrology', 'occult', 'tarot', 'falconry', 'archery', 'fencing',
  'hunting', 'angling', 'mining', 'horology', 'numismatics', 'philately', 'vexillology',
  'typography', 'printing', 'typesetting', 'bookbinding', 'publishing', 'journalism',
  'photography', 'film', 'cinema', 'television', 'theatre', 'theater', 'drama', 'dance',
  'sports', 'baseball', 'basketball', 'football', 'soccer', 'cricket', 'rugby', 'golf',
  'tennis', 'boxing', 'chess', 'poker', 'bridge', 'cribbage', 'whist', 'cards', 'card games',
  'gambling', 'games', 'gaming', 'video games', 'cooking', 'culinary', 'gastronomy', 'food',
  'fashion', 'textiles', 'weaving', 'sewing', 'carpentry', 'masonry', 'metallurgy', 'agriculture',
  'horticulture', 'forestry', 'viticulture', 'equestrianism', 'fortification', 'artillery',
  'pharmacology', 'pharmacy', 'surgery', 'pathology', 'physiology', 'psychiatry', 'ecology',
  'entomology', 'ornithology', 'ichthyology', 'mycology', 'paleontology', 'archaeology',
  'anthropology', 'geography', 'meteorology', 'oceanography', 'histology', 'genetics',
  'biochemistry', 'microbiology', 'immunology', 'neurology', 'cardiology', 'dermatology',
  'ophthalmology', 'orthopedics', 'pediatrics', 'dentistry', 'veterinary', 'statistics',
  'cryptography', 'cybernetics', 'robotics', 'telecommunications', 'education', 'academia',
  'history', 'antiquities', 'canon law', 'liturgy', 'versification', 'metrics',
  'law enforcement', 'prison', 'motor racing', 'horse racing', 'rowing', 'sailing', 'climbing',
  'bowling', 'billiards', 'snooker', 'tincture',
]);

function normalizeInlineToken(raw: string): string {
  const trimmed = String(raw || '').replace(/\s+/g, ' ').trim();
  if (!trimmed) return '';
  const low = trimmed.toLowerCase();
  if (ALIASES[low]) return ALIASES[low];
  // Check trailing dot alias like "Obs." or "Law."
  const noDot = low.replace(/\.$/, '');
  if (ALIASES[noDot] && trimmed.endsWith('.')) return ALIASES[noDot];
  if (KNOWN_INLINE_LABELS.has(noDot) && trimmed.endsWith('.')) return noDot;
  return trimmed;
}

function isInlineLabelSegment(seg: string): boolean {
  const s = String(seg || '').replace(/\s+/g, ' ').trim();
  if (!s || s.length > 64) return false;
  if (INLINE_PROSE_RE.test(s)) return false;
  if (isGrammarLabel(s)) return true;
  const norm = normalizeInlineToken(s);
  const low = norm.toLowerCase();
  if (isGrammarLabel(low) || KNOWN_INLINE_LABELS.has(low)) return true;
  // Qualified label phrases: "chiefly UK", "now archaic", "obsolete except UK", "originally nautical".
  const words = low.split(/\s+/);
  if (words.length > 5) return false;
  if (words.length >= 2) {
    // Strip leading qualifiers ("chiefly", "now", "formerly", "originally", "usually", ...).
    let at = 0;
    while (at < words.length - 1 && GRAMMAR_QUALIFIERS.has(words[at])) at += 1;
    const rest = words.slice(at).join(' ');
    if (at > 0 && (KNOWN_INLINE_LABELS.has(rest) || isGrammarLabel(rest) || KNOWN_INLINE_LABELS.has(ALIASES[rest]?.toLowerCase() || ''))) {
      return true;
    }
    // "X except Y", "X or Y", "X and Y" where the head token is a known label ("obsolete except UK").
    if (KNOWN_INLINE_LABELS.has(words[0]) && /^(?:except|or|and|in|of|especially|chiefly)$/.test(words[1])) {
      return true;
    }
    // Compound "<region> <slang|dialect>" ("Australian slang", "US dialect", "prison slang").
    if (KNOWN_INLINE_LABELS.has(words[words.length - 1]) && KNOWN_INLINE_LABELS.has(words[0])) {
      return true;
    }
  }
  return false;
}

const TRAILING_VALENCY_RE =
  /\s*\[\s*((?:\([^)]+\)\s*)?(?:(?:chiefly|usually|often|especially|mostly|typically|commonly|rarely|formerly|now|also)\s+)?(?:with|\+|followed by|construed with|used with|takes?|auxiliary)\b[^[\]]{1,60})\s*\]\s*(\.?)\s*$/i;

const TRAILING_STATUS_BRACKET_RE = /\s*\[\s*([^[\]]{1,24})\s*\]\s*(\.?)\s*$/;

/**
 * Extracts structured grammar codes and usage labels embedded inline in plain-text
 * glosses (Datamuse, Free Dictionary, GCIDE, Wiktionary plain text):
 * - Up to 3 leading parenthetical label groups: `(transitive, law) (archaic) ...`
 * - Trailing bracket valency: `[(chiefly) with of]`, `[with from or of]`
 * - Short trailing status brackets: `[Obs.]`, `[Archaic]`, `[Rare]`
 *
 * Prose parentheticals like `(someone or something)` or `(especially of a person)` are left
 * intact in `meaning`.
 */
export function extractInlineSenseNotes(rawMeaning: string): { meaning: string; grammar: string[]; labels: string[] } {
  const raw = String(rawMeaning || '').trim();
  const grammar: string[] = [];
  const labels: string[] = [];
  if (!raw) return { meaning: '', grammar, labels };

  let rest = raw;
  const isHtml = /^\s*</.test(rest);

  // 1. Leading parenthetical label groups (up to 3), only on plain-text leads (never inside HTML).
  //    Parsed before trailing valency so grammar codes come in natural order ("[transitive; with of]").
  if (!isHtml) {
    for (let guard = 0; guard < 3; guard += 1) {
      const m = /^\s*\(([^()<]{1,90})\)\s*/.exec(rest);
      if (!m) break;
      const after = rest.slice(m[0].length).trimStart();
      if (!after) break;
      const inner = m[1].trim();
      if (PATTERN.test(inner)) {
        pushUnique(grammar, [inner]);
        rest = after;
        continue;
      }
      const segs = inner.split(/\s*[,;]\s*/).filter(Boolean);
      if (!segs.length || !segs.every((s) => isInlineLabelSegment(s))) break;
      for (const seg of segs) {
        const lower = seg.toLowerCase();
        if (lower === 'ambitransitive' || lower === 'ambi' || lower === 'ambitrans') {
          pushUnique(grammar, ['transitive', 'intransitive']);
          continue;
        }
        if (/^v\.\s*t\.\s*(?:&|and)\s*i\.?$/i.test(seg) || /^v\.\s*i\.\s*(?:&|and)\s*t\.?$/i.test(seg)) {
          pushUnique(grammar, ['transitive', 'intransitive']);
          continue;
        }
        const norm = normalizeInlineToken(seg);
        if (!norm) continue;
        if (isGrammarLabel(norm)) pushUnique(grammar, [norm]);
        else pushUnique(labels, [norm]);
      }
      rest = after;
    }
  }

  // 2. Trailing bracket valency ("[(chiefly) with of]", "[with of]") and short status ("[Obs.]").
  const valMatch = TRAILING_VALENCY_RE.exec(rest);
  if (valMatch) {
    const cleaned = valMatch[1].replace(/\(([^)]+)\)/g, '$1').replace(/\s+/g, ' ').trim();
    if (cleaned) pushUnique(grammar, [cleaned]);
    const tailDot = valMatch[2] || '';
    const before = rest.slice(0, valMatch.index).trimEnd();
    rest = tailDot && !/[.!?]$/.test(before) ? `${before}${tailDot}` : before;
  } else {
    const stMatch = TRAILING_STATUS_BRACKET_RE.exec(rest);
    if (stMatch && !isHtml) {
      const inner = stMatch[1].trim();
      const segs = inner.split(/\s*[,;]\s*/).filter(Boolean);
      if (segs.length && segs.every((s) => isInlineLabelSegment(s))) {
        for (const seg of segs) {
          const norm = normalizeInlineToken(seg);
          if (!norm) continue;
          if (isGrammarLabel(norm)) pushUnique(grammar, [norm]);
          else pushUnique(labels, [norm]);
        }
        const tailDot = stMatch[2] || '';
        const before = rest.slice(0, stMatch.index).trimEnd();
        rest = tailDot && !/[.!?]$/.test(before) ? `${before}${tailDot}` : before;
      }
    }
  }

  return { meaning: rest.trim(), grammar, labels };
}

/* ------------------------------------------- Kaikki.org Structured Sense Notes */

const KAIKKI_SKIP_TAGS = new Set([
  'no-gloss', 'form-of', 'alt-of', 'table-tags', 'inflection-template', 'canonical', 'romanization',
  'error-unrecognized-form', 'class', 'strong', 'weak', 'mixed', 'regular', 'irregular',
  'simplified-chinese', 'traditional-chinese', 'standard', 'initialism', 'abbreviation',
  'acronym', 'clipping', 'ellipsis', 'contraction', 'alternative', 'misspelling', 'person',
  'first-person', 'second-person', 'third-person', 'indicative', 'subjunctive', 'imperative',
  'participle', 'present', 'past', 'future', 'nominative', 'genitive', 'dative', 'accusative',
  'instrumental', 'prepositional', 'locative', 'ablative', 'vocative', 'definite', 'indefinite',
]);

/** Bare qualifier words that Wiktextract strips from order by sorting `sense.tags` alphabetically. */
const KAIKKI_ORPHAN_QUALIFIERS = new Set([
  'chiefly', 'usually', 'often', 'sometimes', 'especially', 'mostly', 'mainly', 'rarely', 'now',
  'also', 'formerly', 'originally', 'generally', 'commonly', 'typically', 'normally', 'strictly',
  'loosely', 'broadly', 'slightly', 'mildly', 'very', 'extremely', 'primarily', 'principally',
  'predominantly', 'occasionally', 'frequently', 'almost', 'always', 'never', 'only',
]);

const KAIKKI_UMBRELLA_TOPICS = new Set([
  'sciences', 'human-sciences', 'natural-sciences', 'social-sciences', 'physical-sciences',
  'lifestyle', 'business', 'hobbies', 'humanities', 'arts',
]);

const KAIKKI_HEADING: Record<string, string> = {
  noun: 'Noun',
  verb: 'Verb',
  adj: 'Adjective',
  adv: 'Adverb',
  name: 'Proper noun',
  pron: 'Pronoun',
  prep: 'Preposition',
  postp: 'Postposition',
  conj: 'Conjunction',
  intj: 'Interjection',
  num: 'Numeral',
  det: 'Determiner',
  article: 'Article',
  particle: 'Particle',
  phrase: 'Phrase',
  prep_phrase: 'Phrase',
  proverb: 'Phrase',
};

function classifyKaikkiTag(raw: string, grammar: string[], labels: string[]): void {
  const trimmed = String(raw || '').replace(/\s+/g, ' ').trim();
  if (!trimmed || trimmed.length > 60) return;
  const low = trimmed.toLowerCase();
  if (KAIKKI_SKIP_TAGS.has(low) || KAIKKI_ORPHAN_QUALIFIERS.has(low)) return;
  if (low === 'ambitransitive' || low === 'ambi' || low === 'ambitrans') {
    pushUnique(grammar, ['transitive', 'intransitive']);
    return;
  }
  const normalized = ALIASES[low] || trimmed.replace(/-/g, ' ');
  const final = ALIASES[normalized.toLowerCase()] || (ALIASES[low] ? normalized : trimmed);
  if (isGrammarLabel(final)) pushUnique(grammar, [final]);
  else if (isGrammarLabel(normalized)) pushUnique(grammar, [normalized]);
  else pushUnique(labels, [final]);
}

/** Extract structured SenseNotes from one Kaikki.org sense object. */
export function extractKaikkiSense(sense: any): SenseNotes {
  const grammar: string[] = [];
  const labels: string[] = [];
  const synonyms: string[] = [];
  const antonyms: string[] = [];
  const collocations: string[] = [];

  for (const tag of Array.isArray(sense?.tags) ? sense.tags : []) {
    classifyKaikkiTag(String(tag || ''), grammar, labels);
  }

  const topics: string[] = (Array.isArray(sense?.topics) ? sense.topics : [])
    .map((x: unknown) => String(x || '').replace(/-/g, ' ').trim())
    .filter(Boolean);
  const specificTopics = topics.filter((t) => !KAIKKI_UMBRELLA_TOPICS.has(t.toLowerCase().replace(/\s+/g, '-')));
  for (const topic of specificTopics.length ? specificTopics : topics) {
    if (isGrammarLabel(topic)) pushUnique(grammar, [topic]);
    else pushUnique(labels, [topic]);
  }

  for (const rawTag of Array.isArray(sense?.raw_tags) ? sense.raw_tags : []) {
    const s = String(rawTag || '').trim();
    if (!s || s.length > 60 || /^by-personal-gender$/i.test(s)) continue;
    const norm = ALIASES[s.toLowerCase()] || s;
    if (isGrammarLabel(norm)) pushUnique(grammar, [norm]);
    else pushUnique(labels, [norm]);
  }

  if (typeof sense?.qualifier === 'string' && sense.qualifier.trim()) {
    const q = sense.qualifier.trim();
    if (q.length <= 60) {
      if (isGrammarLabel(q)) pushUnique(grammar, [q]);
      else pushUnique(labels, [q]);
    }
  }

  // Catch trailing valency brackets ("[with of]", "[(chiefly) with of]") in raw_glosses.
  for (const rg of Array.isArray(sense?.raw_glosses) ? sense.raw_glosses : []) {
    const valMatch = TRAILING_VALENCY_RE.exec(String(rg || ''));
    if (valMatch) {
      const cleaned = valMatch[1].replace(/\(([^)]+)\)/g, '$1').replace(/\s+/g, ' ').trim();
      if (cleaned) pushUnique(grammar, [cleaned]);
    }
  }

  for (const syn of Array.isArray(sense?.synonyms) ? sense.synonyms : []) {
    const w = String(syn?.word || '').trim();
    if (w) pushUnique(synonyms, [w]);
  }
  for (const ant of Array.isArray(sense?.antonyms) ? sense.antonyms : []) {
    const w = String(ant?.word || '').trim();
    if (w) pushUnique(antonyms, [w]);
  }
  for (const ex of Array.isArray(sense?.examples) ? sense.examples : []) {
    const exTags: string[] = Array.isArray(ex?.tags) ? ex.tags.map((t: unknown) => String(t || '').toLowerCase()) : [];
    const isColl = exTags.includes('collocation') || String(ex?.type || '').toLowerCase() === 'collocation';
    if (!isColl) continue;
    const raw = String(ex?.text || '').replace(/\s+/g, ' ').trim();
    if (!raw) continue;
    const parts = raw.split(/\s*;\s*/).map((x) => x.trim()).filter((x) => x && x.length <= 80);
    if (parts.length) pushUnique(collocations, parts);
  }

  return notesFields({ grammar, labels, synonyms, antonyms, collocations });
}

/** Extract POS-level head grammar and head labels from a Kaikki entry's `head_templates`. */
export function extractKaikkiHeadNotes(entry: any): { grammar: string[]; labels: string[] } {
  const grammar: string[] = [];
  const labels: string[] = [];
  for (const ht of Array.isArray(entry?.head_templates) ? entry.head_templates : []) {
    const name = String(ht?.name || '').trim();
    if (!name) continue;
    const args = ht?.args && typeof ht.args === 'object' ? (ht.args as Record<string, string>) : {};
    const positional: string[] = [];
    const named: Record<string, string> = {};
    for (const [k, v] of Object.entries(args)) {
      if (/^\d+$/.test(k)) {
        const idx = parseInt(k, 10) - 1;
        if (idx >= 0 && idx < 32) positional[idx] = String(v ?? '');
      } else {
        named[k] = String(v ?? '');
      }
    }
    const densePositional = Array.from({ length: positional.length }, (_, i) => positional[i] ?? '');
    const res = headNotesFromTemplate(name, densePositional, named);
    pushUnique(grammar, res.grammar);
    pushUnique(labels, res.labels);
  }
  return { grammar, labels };
}

/**
 * Converts Kaikki.org entries (parsed objects or raw JSONL text) into the exact same
 * `WikiPosSection[]` shape as `wikiSenseSections()`, so callers can align and merge
 * Kaikki grammar codes, usage labels, synonyms, antonyms, and headword grammar with zero
 * extra network requests.
 */
export function kaikkiSenseNotes(entries: any[] | string, language?: string): WikiPosSection[] {
  const list: any[] = [];
  if (typeof entries === 'string') {
    for (const line of entries.split(/\r?\n/)) {
      const t = line.trim();
      if (!t.startsWith('{')) continue;
      try {
        list.push(JSON.parse(t));
      } catch {
        /* skip malformed line */
      }
    }
  } else if (Array.isArray(entries)) {
    list.push(...entries);
  }

  const langFilter = language ? String(language).trim().toLowerCase() : '';
  const out: WikiPosSection[] = [];

  for (const entry of list) {
    if (!entry || typeof entry !== 'object') continue;
    if (langFilter) {
      const code = String(entry.lang_code || '').toLowerCase();
      const name = String(entry.lang || '').toLowerCase();
      if (code !== langFilter && name !== langFilter) continue;
    }
    const rawPos = String(entry.pos || '').toLowerCase().trim();
    const heading = KAIKKI_HEADING[rawPos] || (rawPos ? rawPos[0].toUpperCase() + rawPos.slice(1) : 'Unknown');
    const hn = extractKaikkiHeadNotes(entry);
    const senses: WikiSense[] = [];
    for (const s of Array.isArray(entry.senses) ? entry.senses : []) {
      const tags: string[] = Array.isArray(s?.tags) ? s.tags : [];
      if (tags.includes('no-gloss')) continue;
      const glosses: string[] = Array.isArray(s?.glosses) ? s.glosses : [];
      const text = String(glosses[glosses.length - 1] || '').replace(/\s+/g, ' ').trim();
      if (!text) continue;
      const notes = extractKaikkiSense(s);
      if (hn.labels.length) pushUnique((notes.labels ||= []), hn.labels);
      const labelled = !!(notes.grammar?.length || notes.labels?.length);
      senses.push({ text, notes, ...(labelled ? { labelled } : {}) });
    }
    if (!senses.length) continue;

    // When trimmed Kaikki entries omit head_templates, infer uniform POS-level countability or
    // comparability if every sense shares the same code.
    const head = [...hn.grammar];
    if (!head.length && senses.length) {
      const shared = (code: string) => senses.every((s) => (s.notes.grammar || []).some((g) => g.toLowerCase() === code));
      if (heading === 'Noun') {
        if (shared('countable') && shared('uncountable')) head.push('countable', 'uncountable');
        else if (shared('uncountable')) head.push('uncountable');
        else if (shared('countable')) head.push('countable');
      } else if (heading === 'Adjective' || heading === 'Adverb') {
        if (shared('not comparable')) head.push('not comparable');
      }
    }

    out.push({
      heading,
      head,
      ...(hn.labels.length ? { headLabels: hn.labels } : {}),
      senses,
    });
  }

  return out;
}

/* ------------------------------------------- Wiktionary REST API Alignment */

function tokens(text: string): string[] {
  return normalizeMeaningForMerge(text).split(/\s+/).filter((t) => t.length > 1);
}

function likeness(a: string[], b: string[]): number {
  if (!a.length || !b.length) return 0;
  const sb = new Set(b);
  const shared = new Set(a.filter((t) => sb.has(t))).size;
  return shared / Math.max(new Set(a).size, sb.size);
}

/**
 * A definitions-API gloss without the sub-senses it carries as a nested list: "To be
 * authoritative, accepted, or valid:" and not the "Of an opinion…" under it, whose words would
 * otherwise match the sub-sense's line and give the sense its labels.
 */
export function glossOwnHtml(html: string): string {
  const s = String(html || '');
  const at = s.search(/<(?:ol|ul|dl)\b/i);
  return at < 0 ? s : s.slice(0, at);
}

/**
 * Whether a definitions-API gloss had an {{lb}} label. The API either drops the label's text
 * leaving an empty `usage-label-sense` span or keeps a non-empty `usage-label-sense` span at
 * the start of the gloss. Leading `<style>...</style>` blocks, `<link>` elements and empty
 * wrappers before it are skipped.
 */
export function glossLabelMark(html: string): boolean {
  let s = stripSisterProjects(glossOwnHtml(html));
  for (let guard = 0; guard < 16; guard += 1) {
    s = s.trimStart();
    if (/^<style\b[^>]*>[\s\S]*?<\/style>/i.test(s)) {
      s = s.replace(/^<style\b[^>]*>[\s\S]*?<\/style>/i, '');
      continue;
    }
    if (/^<span\b[^>]*\busage-label-sense\b/i.test(s)) return true;
    const m = /^(?:<link\b[^>]*>|<(span|a|sup|div|b|i)\b[^>]*>(?:\s*<link\b[^>]*>)*\s*<\/\1>)/i.exec(s);
    if (!m) return false;
    if (/\busage-label-sense\b/.test(m[0])) return true;
    s = s.slice(m[0].length);
  }
  return false;
}

/**
 * The notes for each gloss of one part of speech from the definitions API, matched in order
 * to the sense lines of the same section by their words: the closest line within the next few
 * wins. `glosses` are plain text without their sub-senses (glossOwnHtml). `marks` (glossLabelMark)
 * say which glosses had a label; moderate matches (< 0.85) that disagree with the mark are
 * discarded, while very strong matches (>= 0.85) are kept since the API sometimes omits or wraps
 * the empty span.
 */
export function alignWikiSenses(senses: WikiSense[], glosses: string[], marks?: Array<boolean | undefined>): Array<WikiSense | undefined> {
  const wiki = senses.map((s) => tokens(s.text));
  let from = 0;
  return glosses.map((gloss, gi) => {
    const g = tokens(gloss);
    if (!g.length) return undefined;
    const mark = marks?.[gi];
    let best = -1;
    let bestScore = 0.6;
    let bestMarkMatch = false;
    for (let i = from; i < Math.min(senses.length, from + 8); i += 1) {
      const score = likeness(g, wiki[i]);
      const markMatches = mark === undefined || mark === !!senses[i].labelled;
      if (
        score > bestScore ||
        (best < 0 && score >= bestScore) ||
        (best >= 0 && score === bestScore && markMatches && !bestMarkMatch)
      ) {
        best = i;
        bestScore = score;
        bestMarkMatch = markMatches;
      }
      if (score === 1 && markMatches) break;
    }
    if (best < 0) return undefined;
    if (mark !== undefined && mark !== !!senses[best].labelled && bestScore < 0.85) return undefined;
    from = best + 1;
    return senses[best];
  });
}

export function alignSenseNotes(senses: WikiSense[], glosses: string[], marks?: Array<boolean | undefined>): Array<SenseNotes | undefined> {
  return alignWikiSenses(senses, glosses, marks).map((s) => s?.notes);
}

/** The fields of a sense the notes fill; empty lists are left out. */
export function notesFields(notes: SenseNotes | undefined): SenseNotes {
  const out: SenseNotes = {};
  if (!notes) return out;
  for (const k of ['grammar', 'labels', 'synonyms', 'antonyms', 'collocations'] as const) {
    const list = (notes[k] || []).filter(Boolean);
    if (list.length) out[k] = list;
  }
  return out;
}
