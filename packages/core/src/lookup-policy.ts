/**
 * One place for “what is this lookup, and what may attach to the card.”
 *
 * Surface (the queried form) owns definitions, IPA, and the notebook key.
 * Inflected lemmas are a fallback ladder only when the exact form has no senses.
 * Related forms belong in Word family links — never mixed into definitions.
 */

import {
  NormalizedQuery,
  foldLookupKey,
  latinLemmaForms,
} from './text-normalize';

/** Inflection glosses (“plural of cat”), not English “a form of roleplaying”. */
export const GRAMMATICAL_FORM_OF =
  /^(?:the\s+)?(?:plural|past(?:\s+tense)?|simple\s+past(?:\s+and\s+past\s+participle)?|present(?:\s+participle(?:\s+and\s+gerund)?)?|gerund|verbal\s+noun|(?:past|present)\s+participle(?:\s+and\s+gerund)?|third-person\s+singular(?:\s+simple\s+present(?:\s+indicative)?)?|(?:comparative|superlative)(?:\s+(?:degree|form))?|alternative\s+(?:form|spelling)|(?:common\s+)?misspelling|obsolete\s+(?:form|spelling)|archaic\s+(?:form|spelling)|inflection|conjugated\s+form)\s+of\b/i;

/** Same prefixes, for turning “participle of X” into a link (capture phrase + lemma). */
export const GRAMMATICAL_FORM_OF_LINK =
  /\b((?:the\s+)?(?:plural|past(?:\s+tense)?|simple\s+past(?:\s+and\s+past\s+participle)?|present(?:\s+participle(?:\s+and\s+gerund)?)?|gerund|verbal\s+noun|(?:past|present)\s+participle(?:\s+and\s+gerund)?|third-person\s+singular(?:\s+simple\s+present(?:\s+indicative)?)?|(?:comparative|superlative)(?:\s+(?:degree|form))?|alternative\s+(?:form|spelling)|(?:common\s+)?misspelling|obsolete\s+(?:form|spelling)|archaic\s+(?:form|spelling)|inflection|conjugated\s+form)\s+of)\s+([A-Za-z\u00C0-\u024F][A-Za-z\u00C0-\u024F'-]*)/gi;

/** An element whose class marks a box pointing to a sister project (Wikipedia, Commons, Wikispecies…). */
const SISTER_CLASS = /\bclass\s*=\s*["'][^"']*\b(?:sister-project|interproject-box|interProject|sister-[a-z]+)\b/i;
const VOID_TAGS = /^(?:area|base|br|col|embed|hr|img|input|link|meta|source|track|wbr)$/i;

/**
 * Removes Wiktionary's sister-project boxes ("English Wikipedia has an article on: proposition")
 * from a gloss. {{wp}}, {{commons}}, {{wikispecies}} and the like put them in front of a sense;
 * they are marked by their class, whatever their words. A box whose end is missing leaves the
 * gloss as it was.
 */
export function stripSisterProjects(html: string): string {
  const s = String(html || '');
  if (!/sister-|interproject/i.test(s)) return s;
  const tags = /<(\/)?([a-z][a-z0-9]*)\b([^>]*?)(\/)?>/gi;
  let out = '';
  let from = 0;
  let skip = '';
  let depth = 0;
  let m: RegExpExecArray | null;
  while ((m = tags.exec(s))) {
    const closing = !!m[1];
    const name = m[2].toLowerCase();
    const empty = !!m[4] || VOID_TAGS.test(name);
    if (depth) {
      if (name === skip && !empty) depth += closing ? -1 : 1;
      if (!depth) from = m.index + m[0].length;
      continue;
    }
    if (closing || !SISTER_CLASS.test(m[3])) continue;
    out += s.slice(from, m.index);
    if (empty) {
      from = m.index + m[0].length;
    } else {
      skip = name;
      depth = 1;
    }
  }
  if (depth) return s;
  return (out + s.slice(from)).replace(/^\s+/, '');
}

export function stripGlossText(meaning: string): string {
  return stripSisterProjects(String(meaning || ''))
    // Wiktionary inlines <style> blocks (.mw-parser-output .defdate{…}); their text is not a gloss.
    .replace(/<(style|script)\b[^>]*>[\s\S]*?<\/\1>/gi, ' ')
    // Inline tags join their text as a browser shows it: "(<span>“</span>and" is "(“and", not "( “ and".
    .replace(/<\/?(?:a|abbr|b|bdi|bdo|cite|code|dfn|em|i|kbd|mark|q|s|samp|small|span|strong|sub|sup|time|u|var)\b[^>]*>/gi, '')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/gi, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

const PLAIN_FORM_OF = /^(?:the\s+)?(plural|third-person\s+singular(?:\s+simple\s+present)?(?:\s+indicative)?)(?:\s+form)?\s+of\s+["“]?([\p{L}'’-]+)/iu;

/**
 * The singular when every one of `senses` says "plural of X", or for an -s form that is also a
 * verb "third-person singular of X", with at least one plural: "acronyms" gives "acronym".
 */
export function plainPluralOf(senses: string[]): string | null {
  const list = senses.map(stripGlossText).filter(Boolean);
  if (!list.length) return null;
  let target = '';
  let plural = false;
  for (const s of list) {
    const m = PLAIN_FORM_OF.exec(s);
    if (!m) return null;
    if (target && m[2].toLowerCase() !== target.toLowerCase()) return null;
    target = m[2];
    if (/^plural$/i.test(m[1])) plural = true;
  }
  return plural ? target : null;
}

export function isGrammaticalFormOfGloss(meaning: string): boolean {
  return GRAMMATICAL_FORM_OF.test(stripGlossText(meaning));
}

/**
 * Leading register/usage brackets like "(obsolete)", "[Obs.]" that may precede a stub or cross-ref.
 */
const LEADING_REGISTER_TAGS = /^(?:\([^)]{1,60}\)\s*|\[[^\]]{1,40}\]\s*)+/;

/** GCIDE / Webster 1913 grammatical abbreviations: "a. & n. from ...", "imp. & p. p. of ...", "p. pr. & vb. n. of ...". */
const GCIDE_TOKEN =
  '(?:(?:1st|2d|3d)\\s+|(?:a|adj|adv|n|v|t|i|imp|pret|pres|ind|subj|p|pp|pr|pl|sing|vb|superl|compar|comp|dim|fem|masc|contr|obs|arch|var|alt|pers|pass|act|refl)\\.)';
const GCIDE_STUB = new RegExp(
  `^${GCIDE_TOKEN}(?:\\s*(?:&|and|or|,)\\s*${GCIDE_TOKEN}|\\s+${GCIDE_TOKEN}){0,8}\\s+(?:from|of)\\s+`,
  'i',
);

/** Bare cross-references that carry no definition of their own ("Same as Indorse.", "See Squint.", "Cf. ..."). */
const BARE_SAME_AS = /^same\s+as\s+/i;
const BARE_SEE = /^see\s+(?:also\s+|under\s+|notes?\s+under\s+)?(?!(?:to|that|if|whether|how|what|why|when|where|through)\b)/i;
const BARE_COMPARE = /^(?:compare(?:\s+with)?|cf\.)\s+/i;
const BARE_SYNONYM = /^synonyms?\s+of\s+/i;
const PLACEHOLDER_NEED_DEF = /^this\s+term\s+needs\s+a\s+definition\b/i;
const PLACEHOLDER_TRANSLATION = /^translation\s+from\s+[a-z-]{2,}\s+to\s+[a-z-]{2,}\.?$/i;

/** A substantive bracketed gloss attached to a cross-ref ("[Torn-up paper mixed with paste.]"), not a register tag ("[Obs.]"). */
function hasSubstantiveBracketGloss(text: string): boolean {
  const m = /\[([^\]]{16,})\]/.exec(text);
  if (!m) return false;
  const inner = m[1].trim();
  if (/^(?:obs|archaic|rare|colloq|prov|dial|scot|fig|lit|slang|cant|low|vulgar)\b/i.test(inner)) return false;
  return inner.split(/\s+/).length >= 3;
}

/**
 * True when a gloss IS a grammatical stub, bare cross-reference, or placeholder rather than a real
 * definition:
 * - GCIDE / Webster 1913 stubs ("a. & n. from Squint, v.", "imp. of May .", "p. pr. & vb. n. of ...")
 * - Bare cross-references ("Same as Indorse.", "See Squint.", "Compare ...", "Cf. ...", "Var. of ...", "Alt. of ...")
 * - Bare synonym / placeholder stubs ("Synonym of ...", "This term needs a definition.", "Translation from XX to YY")
 *
 * A real definition that merely mentions "See also ..." at the end returns false.
 */
export function isStubOrCrossRefGloss(text: string): boolean {
  const raw = stripGlossText(text).replace(/\s+([,.;:!?])/g, '$1').trim();
  if (!raw) return false;
  const core = raw.replace(LEADING_REGISTER_TAGS, '').trim();
  if (!core) return true;
  if (PLACEHOLDER_NEED_DEF.test(core) || PLACEHOLDER_TRANSLATION.test(core)) return true;
  if (hasSubstantiveBracketGloss(core)) return false;
  if (GCIDE_STUB.test(core) && core.length <= 100) return true;
  if (BARE_SAME_AS.test(core) && core.length <= 90 && !/,\s*(?:except|but)\b/i.test(core)) return true;
  if (BARE_SEE.test(core) && core.length <= 100) return true;
  if (BARE_COMPARE.test(core) && core.length <= 100) return true;
  if (BARE_SYNONYM.test(core) && core.length <= 90 && !/:\s*\S.{14,}/.test(core)) return true;
  return false;
}

export function sameLookupFold(a: string, b: string): boolean {
  const fa = foldLookupKey(a);
  return fa.length > 0 && fa === foldLookupKey(b);
}

/**
 * Punctuation/script variants that are the same folded form vs wink lemmas
 * (and diacritic / possessive strips whose fold key differs).
 */
export function splitSurfaceAndLemma(query: NormalizedQuery): { surface: string[]; lemma: string[] } {
  const all = query.candidates.length > 0 ? query.candidates : [query.trimmed];
  const surfaceKey = foldLookupKey(query.trimmed);
  const surface: string[] = [];
  const lemma: string[] = [];
  const seen = new Set<string>();
  const push = (list: string[], value: string) => {
    const v = (value || '').trim();
    if (!v || seen.has(v)) return;
    seen.add(v);
    list.push(v);
  };
  for (const c of all) {
    if (foldLookupKey(c) === surfaceKey) push(surface, c);
    else push(lemma, c);
  }
  if (!query.isCJK && query.kind === 'word') {
    for (const f of latinLemmaForms(query.trimmed)) push(lemma, f);
  }
  return { surface, lemma };
}

/** Notebook / heart key: the form the user asked for, not a pivoted lemma. */
export function saveLemma(
  result?: { word?: string; metadata?: Record<string, unknown> } | null,
  selection?: string,
): string {
  const queried = result?.metadata && typeof result.metadata.queriedAs === 'string'
    ? result.metadata.queriedAs.trim()
    : '';
  return String(selection || queried || result?.word || '').trim();
}
