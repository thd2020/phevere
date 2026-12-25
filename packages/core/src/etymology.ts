/**
 * Wiktionary etymology extraction.
 *
 * Wiktionary etymologies are written as typed templates ({{inh}}, {{bor}},
 * {{der}}, {{root}}, ...) rather than free prose. Parsing the templates instead
 * of stripping them gives both readable text and a structured ancestry chain,
 * which is what wiktextract's `etymology_templates` field exposes for the bulk
 * dumps: https://github.com/tatuylonen/wiktextract
 */

export type EtymologyRelation =
  | 'inherited'
  | 'borrowed'
  | 'learned borrowing'
  | 'semi-learned borrowing'
  | 'derived'
  | 'calque'
  | 'root'
  | 'cognate'
  | 'affix'
  | 'doublet'
  | 'clipping'
  | 'back-formation'
  | 'blend'
  | 'mention';

export interface EtymologyLink {
  relation: EtymologyRelation;
  languageCode?: string;
  language?: string;
  term?: string;
  gloss?: string;
  /** For affix/blend style templates, the component parts. */
  parts?: string[];
}

export interface ParsedEtymology {
  text: string;
  chain: EtymologyLink[];
}

/**
 * Language codes that appear in etymology templates. Wiktionary uses several
 * thousand; these cover the ancestors that show up for English and CJK entries.
 */
export const LANGUAGE_NAMES: Record<string, string> = {
  // Modern
  en: 'English', fr: 'French', de: 'German', nl: 'Dutch', es: 'Spanish',
  pt: 'Portuguese', it: 'Italian', ro: 'Romanian', ca: 'Catalan', oc: 'Occitan',
  da: 'Danish', sv: 'Swedish', no: 'Norwegian', nb: 'Norwegian Bokmål',
  nn: 'Norwegian Nynorsk', is: 'Icelandic', fi: 'Finnish', et: 'Estonian',
  ru: 'Russian', uk: 'Ukrainian', be: 'Belarusian', pl: 'Polish', cs: 'Czech',
  sk: 'Slovak', sl: 'Slovene', hr: 'Croatian', sr: 'Serbian', bg: 'Bulgarian',
  mk: 'Macedonian', el: 'Greek', tr: 'Turkish', hu: 'Hungarian', lt: 'Lithuanian',
  lv: 'Latvian', ga: 'Irish', gd: 'Scottish Gaelic', cy: 'Welsh', br: 'Breton',
  eu: 'Basque', sq: 'Albanian', hy: 'Armenian', ka: 'Georgian', he: 'Hebrew',
  ar: 'Arabic', fa: 'Persian', ur: 'Urdu', hi: 'Hindi', bn: 'Bengali',
  ta: 'Tamil', te: 'Telugu', ml: 'Malayalam', th: 'Thai', vi: 'Vietnamese',
  id: 'Indonesian', ms: 'Malay', tl: 'Tagalog', sw: 'Swahili', af: 'Afrikaans',
  yi: 'Yiddish', zh: 'Chinese', ja: 'Japanese', ko: 'Korean',

  // Historical stages
  ang: 'Old English', enm: 'Middle English', sco: 'Scots',
  fro: 'Old French', frm: 'Middle French', xno: 'Anglo-Norman', pro: 'Old Occitan',
  la: 'Latin', 'la-cla': 'Classical Latin', 'la-lat': 'Late Latin',
  'la-med': 'Medieval Latin', 'la-new': 'New Latin', 'la-vul': 'Vulgar Latin',
  ML: 'Medieval Latin', LL: 'Late Latin', NL: 'New Latin', VL: 'Vulgar Latin',
  grc: 'Ancient Greek', gkm: 'Byzantine Greek',
  goh: 'Old High German', gmh: 'Middle High German', gml: 'Middle Low German',
  odt: 'Old Dutch', dum: 'Middle Dutch', osx: 'Old Saxon',
  non: 'Old Norse', got: 'Gothic', ofs: 'Old Frisian',
  sa: 'Sanskrit', pi: 'Pali', ae: 'Avestan', peo: 'Old Persian', pal: 'Middle Persian',
  sga: 'Old Irish', mga: 'Middle Irish', owl: 'Old Welsh',
  cu: 'Old Church Slavonic', orv: 'Old East Slavic',
  egy: 'Egyptian', akk: 'Akkadian', sux: 'Sumerian', arc: 'Aramaic', syc: 'Syriac',
  ota: 'Ottoman Turkish', xcl: 'Old Armenian',
  ltc: 'Middle Chinese', och: 'Old Chinese', lzh: 'Literary Chinese',
  ojp: 'Old Japanese', okm: 'Middle Korean',

  // Proto-languages
  'ine-pro': 'Proto-Indo-European',
  'gem-pro': 'Proto-Germanic',
  'gmw-pro': 'Proto-West Germanic',
  'itc-pro': 'Proto-Italic',
  'grk-pro': 'Proto-Hellenic',
  'cel-pro': 'Proto-Celtic',
  'sla-pro': 'Proto-Slavic',
  'bat-pro': 'Proto-Baltic',
  'iir-pro': 'Proto-Indo-Iranian',
  'inc-pro': 'Proto-Indo-Aryan',
  'ira-pro': 'Proto-Iranian',
  'urj-pro': 'Proto-Uralic',
  'trk-pro': 'Proto-Turkic',
  'sem-pro': 'Proto-Semitic',
  'afa-pro': 'Proto-Afroasiatic',
  'sit-pro': 'Proto-Sino-Tibetan',
  'jpx-pro': 'Proto-Japonic',
  'poz-pro': 'Proto-Malayo-Polynesian',
  'map-pro': 'Proto-Austronesian'
};

const RELATION_BY_TEMPLATE: Record<string, EtymologyRelation> = {
  inh: 'inherited', 'inh+': 'inherited', inherited: 'inherited',
  bor: 'borrowed', 'bor+': 'borrowed', borrowed: 'borrowed',
  ubor: 'borrowed', 'ubor+': 'borrowed', obor: 'borrowed', 'obor+': 'borrowed',
  lbor: 'learned borrowing', 'lbor+': 'learned borrowing',
  slbor: 'semi-learned borrowing',
  der: 'derived', 'der+': 'derived', derived: 'derived', uder: 'derived',
  cal: 'calque', calque: 'calque', clq: 'calque',
  root: 'root',
  cog: 'cognate', cognate: 'cognate', noncog: 'cognate', ncog: 'cognate', nc: 'cognate',
  af: 'affix', affix: 'affix', com: 'affix', compound: 'affix',
  suf: 'affix', suffix: 'affix', pre: 'affix', prefix: 'affix',
  con: 'affix', confix: 'affix', surf: 'affix',
  doublet: 'doublet', dbt: 'doublet',
  clipping: 'clipping', clip: 'clipping',
  'back-form': 'back-formation', bf: 'back-formation', 'back-formation': 'back-formation',
  blend: 'blend',
  m: 'mention', 'm+': 'mention', 'm-self': 'mention', 'm-lite': 'mention', mention: 'mention',
  l: 'mention', 'l-lite': 'mention', link: 'mention'
};

/** Templates whose first parameter is the *target* language, not the source. */
const TARGET_FIRST = new Set<EtymologyRelation>([
  'inherited', 'borrowed', 'learned borrowing', 'semi-learned borrowing',
  'derived', 'calque', 'root', 'affix', 'blend'
]);

const RELATION_PREFIX: Partial<Record<EtymologyRelation, string>> = {
  inherited: 'inherited from',
  borrowed: 'borrowed from',
  'learned borrowing': 'learned borrowing from',
  'semi-learned borrowing': 'semi-learned borrowing from',
  derived: 'derived from',
  calque: 'calque of',
  root: 'from the root',
  cognate: 'cognate with',
  doublet: 'doublet of',
  clipping: 'clipping of',
  'back-formation': 'back-formation from',
  blend: 'blend of'
};

export function languageName(code?: string): string | undefined {
  if (!code) return undefined;
  const known = LANGUAGE_NAMES[code];
  if (known) return known;
  // Unknown proto-language codes still render better than the bare code.
  if (code.endsWith('-pro')) {
    return `Proto-${code.slice(0, -4).toUpperCase()}`;
  }
  return code;
}

interface RawTemplate {
  name: string;
  positional: string[];
  named: Record<string, string>;
  source: string;
}

/** Splits on `|` only at brace/bracket depth zero. */
function splitParams(body: string): string[] {
  const parts: string[] = [];
  let depth = 0;
  let current = '';

  for (let i = 0; i < body.length; i++) {
    const ch = body[i];
    const next = body[i + 1];

    if ((ch === '{' && next === '{') || (ch === '[' && next === '[')) {
      depth++;
      current += ch + next;
      i++;
      continue;
    }
    if ((ch === '}' && next === '}') || (ch === ']' && next === ']')) {
      depth--;
      current += ch + next;
      i++;
      continue;
    }
    if (ch === '|' && depth === 0) {
      parts.push(current);
      current = '';
      continue;
    }
    current += ch;
  }
  parts.push(current);
  return parts;
}

/** Extracts top-level `{{...}}` templates, tracking nesting. */
export function scanTemplates(wikitext: string): RawTemplate[] {
  const templates: RawTemplate[] = [];

  for (let i = 0; i < wikitext.length - 1; i++) {
    if (wikitext[i] !== '{' || wikitext[i + 1] !== '{') continue;

    let depth = 1;
    let j = i + 2;
    while (j < wikitext.length - 1 && depth > 0) {
      if (wikitext[j] === '{' && wikitext[j + 1] === '{') {
        depth++;
        j += 2;
      } else if (wikitext[j] === '}' && wikitext[j + 1] === '}') {
        depth--;
        j += 2;
      } else {
        j++;
      }
    }
    if (depth !== 0) break;

    const source = wikitext.slice(i, j);
    const body = wikitext.slice(i + 2, j - 2);
    const params = splitParams(body);
    const name = (params.shift() || '').trim().toLowerCase();

    const positional: string[] = [];
    const named: Record<string, string> = {};
    for (const param of params) {
      const eq = param.indexOf('=');
      // A `=` inside a link is not a named parameter.
      if (eq > 0 && !/[[{]/.test(param.slice(0, eq))) {
        named[param.slice(0, eq).trim()] = param.slice(eq + 1).trim();
      } else {
        positional.push(param.trim());
      }
    }

    templates.push({ name, positional, named, source });
    i = j - 1;
  }

  return templates;
}

function glossOf(t: RawTemplate, fallbackIndex: number): string | undefined {
  const raw = t.named.t || t.named.gloss || t.positional[fallbackIndex];
  if (!raw) return undefined;
  const cleaned = raw
    .replace(/\[\[[^\]|]+\|([^\]]+)\]\]/g, '$1')
    .replace(/\[\[([^\]]+)\]\]/g, '$1')
    .replace(/'''([^']*)'''/g, '$1')
    .replace(/''([^']*)''/g, '$1')
    .trim();
  return cleaned || undefined;
}

const PREFIX_TEMPLATES = new Set(['pre', 'prefix']);
const SUFFIX_TEMPLATES = new Set(['suf', 'suffix']);
const CONFIX_TEMPLATES = new Set(['con', 'confix']);

/**
 * The parts of an affix template, each written as Wiktionary titles it. {{prefix|en|un|happy}},
 * {{suffix|en|assist|ant}} and {{confix|en|neuro|logy}} give the affix without its hyphen
 * ("un", "ant"), which would read as the words "un" and "ant"; inline modifiers
 * ("ob-<t:against>") are dropped.
 */
function affixParts(name: string, raw: string[]): string[] {
  const parts = raw.map((p) => p.replace(/<[^>]*>/g, '').trim()).filter(Boolean);
  const pre = (p: string) => (p.endsWith('-') || p.startsWith('-') || p.startsWith('*') ? p : `${p}-`);
  const suf = (p: string) => (p.startsWith('-') || p.endsWith('-') || p.startsWith('*') ? p : `-${p}`);
  if (PREFIX_TEMPLATES.has(name) && parts.length >= 2) {
    return [...parts.slice(0, -1).map(pre), parts[parts.length - 1]];
  }
  if (SUFFIX_TEMPLATES.has(name) && parts.length >= 2) {
    return [parts[0], ...parts.slice(1).map(suf)];
  }
  if (CONFIX_TEMPLATES.has(name) && parts.length >= 2) {
    return [pre(parts[0]), ...parts.slice(1, -1), suf(parts[parts.length - 1])];
  }
  return parts;
}

export function templateToLink(t: RawTemplate): EtymologyLink | null {
  const relation = RELATION_BY_TEMPLATE[t.name];
  if (!relation) return null;

  if (relation === 'affix' || relation === 'blend') {
    const parts = affixParts(t.name, t.positional.slice(1));
    if (parts.length === 0) return null;
    return { relation, languageCode: t.positional[0], language: languageName(t.positional[0]), parts };
  }

  if (relation === 'doublet') {
    const parts = t.positional
      .slice(1)
      .map((p) => p.replace(/<[^>]*>/g, '').trim())
      .filter((p) => p && p !== '-');
    if (parts.length === 0) return null;
    return {
      relation,
      languageCode: t.positional[0],
      language: languageName(t.positional[0]),
      term: parts[0],
      parts,
    };
  }

  const usesTargetFirst = TARGET_FIRST.has(relation);
  const languageCode = usesTargetFirst ? t.positional[1] : t.positional[0];
  const rawTerm = usesTargetFirst ? t.positional[2] : t.positional[1];
  const altTerm = t.named.alt || (usesTargetFirst ? t.positional[3] : t.positional[2]);
  const stripMod = (s?: string) => (s || '').replace(/<[a-z]+:[^>]*>/gi, '').trim();
  const primary = stripMod(rawTerm);
  const fallback = stripMod(altTerm);
  const term = primary === '-' ? undefined : primary || (fallback && fallback !== '-' ? fallback : undefined);
  const gloss = glossOf(t, usesTargetFirst ? 4 : 3);

  if (!languageCode && !term) return null;

  return {
    relation,
    languageCode,
    language: languageName(languageCode),
    term,
    gloss: gloss || undefined
  };
}

/** Relation keywords inside {{etymon}} and {{ety}} (":bor", ":inh", ":af"). */
const ETYMON_KEYWORD: Record<string, EtymologyRelation> = {
  inh: 'inherited', bor: 'borrowed', ubor: 'borrowed', obor: 'borrowed', lbor: 'learned borrowing',
  slbor: 'semi-learned borrowing', der: 'derived', uder: 'derived', calque: 'calque', cal: 'calque',
  af: 'affix', affix: 'affix', com: 'affix', root: 'root', clip: 'clipping', bf: 'back-formation', blend: 'blend',
};

/**
 * Links from Wiktionary's newer {{etymon|en|:bor|fr:bouquet<t:bundle>}} and {{ety|en|...}}
 * templates: a ":keyword" sets the relation for the "lang:term" items that follow it.
 */
export function etymonTemplateLinks(t: RawTemplate): EtymologyLink[] {
  if (t.name !== 'etymon' && t.name !== 'ety') return [];
  const out: EtymologyLink[] = [];
  let relation: EtymologyRelation = 'derived';
  let affix: EtymologyLink | null = null;
  for (const raw of t.positional.slice(1)) {
    const item = raw.trim();
    if (!item) continue;
    if (item.startsWith(':')) {
      relation = ETYMON_KEYWORD[item.slice(1).replace(/\+$/, '')] || relation;
      affix = null;
      continue;
    }
    // "fr:bouquet<t:bundle>" names its language; a bare "capacity" is in the entry's own.
    const m = item.match(/^(?:([a-z][a-z0-9-]*(?:\.[a-z0-9-]+)?):)?([^<]+)(?:<(.*)>)?$/i);
    if (!m || /=/.test(item)) continue;
    const [, code = t.positional[0], termRaw, mods = ''] = m;
    const term = termRaw.trim();
    const gloss = (mods.match(/(?:^|<)t:([^<>]*)/) || [])[1];
    if (relation === 'affix' || relation === 'blend') {
      if (!affix) {
        affix = { relation, languageCode: code, language: languageName(code), parts: [] };
        out.push(affix);
      }
      affix.parts!.push(term);
      continue;
    }
    out.push({ relation, languageCode: code, language: languageName(code), term, gloss: gloss || undefined });
  }
  return out;
}

function renderLink(link: EtymologyLink, withPrefix: boolean): string {
  if (link.relation === 'affix' || link.relation === 'blend') {
    const joined = (link.parts || []).join(' + ');
    return withPrefix && link.relation === 'blend' ? `blend of ${joined}` : joined;
  }

  if (link.relation === 'doublet') {
    const items = (link.parts && link.parts.length ? link.parts : link.term ? [link.term] : []).filter(Boolean);
    if (!items.length) return '';
    const joined = items.join(', ');
    return withPrefix ? `doublet of ${joined}` : joined;
  }

  const pieces: string[] = [];
  if (withPrefix) {
    const prefix = RELATION_PREFIX[link.relation];
    if (prefix) pieces.push(prefix);
  }
  const sameLangFormation = link.relation === 'clipping' || link.relation === 'back-formation';
  if (link.language && !sameLangFormation) pieces.push(link.language);
  if (link.term) pieces.push(link.term);

  let rendered = pieces.join(' ').trim();
  if (link.gloss) rendered += ` (“${link.gloss}”)`;
  return rendered;
}

/**
 * Isolates a `==Language==` block (next `== … ==` stops it). Empty if missing.
 */
export function extractLanguageSection(wikitext: string, language = 'English'): string {
  if (!wikitext) return '';
  const escaped = language.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const heading = new RegExp(`^==\\s*${escaped}\\s*==\\s*$`, 'im');
  const match = heading.exec(wikitext);
  if (!match) return language.toLowerCase() === 'english' ? wikitext : '';
  const start = match.index;
  const after = wikitext.slice(start + match[0].length);
  const next = after.search(/^==\s*[^=\n]+\s*==\s*$/m);
  return next === -1 ? wikitext.slice(start) : wikitext.slice(start, start + match[0].length + next);
}

function resolveSectionLanguage(language?: string): string {
  const raw = String(language || '').trim();
  if (!raw || raw.toLowerCase() === 'auto') return 'English';
  const low = raw.toLowerCase();
  if (low === 'en' || low === 'english') return 'English';
  return LANGUAGE_NAMES[low] || LANGUAGE_NAMES[low.split('-')[0]] || raw;
}

/**
 * Isolates a language entry (e.g. `==English==`, `==French==`, `==Latin==`), then every
 * Etymology section beneath it (including numbered "Etymology 1" / "Etymology 2" variants).
 */
export function extractLanguageEtymologySections(wikitext: string, language = 'English'): string[] {
  if (!wikitext) return [];
  const sectionName = resolveSectionLanguage(language);
  const scope = extractLanguageSection(wikitext, sectionName);
  if (!scope) return [];

  const sections: string[] = [];
  const heading = /^(={3,})\s*Etymology(?:\s+\d+)?\s*\1\s*$/gim;
  let match: RegExpExecArray | null;

  while ((match = heading.exec(scope)) !== null) {
    const bodyStart = match.index + match[0].length;
    const rest = scope.slice(bodyStart);
    // Stop at the next heading of the same level or higher.
    const nextHeading = rest.search(/^={2,}\s*[^=\n]+\s*={2,}\s*$/m);
    const body = nextHeading === -1 ? rest : rest.slice(0, nextHeading);
    const cleaned = body.trim();
    if (cleaned) sections.push(cleaned);
  }

  return sections;
}

/**
 * Isolates the English entry, then every Etymology section beneath it
 * (including numbered "Etymology 1" / "Etymology 2" variants).
 */
export function extractEnglishEtymologySections(wikitext: string): string[] {
  return extractLanguageEtymologySections(wikitext, 'English');
}

/**
 * Templates that render their own connective wording ("Doublet of x"), as
 * opposed to ones the surrounding prose introduces ("From {{inh|...}}").
 */
const SELF_PREFIXED_TEMPLATES = new Set([
  'doublet', 'dbt', 'clipping', 'clip', 'back-form', 'bf', 'back-formation',
  'blend', 'cal', 'calque', 'clq', 'lbor', 'slbor',
  'bor+', 'inh+', 'der+', 'lbor+'
]);

/** `{{root}}` is a categorization template and renders nothing on the page. */
const INVISIBLE_TEMPLATES = new Set(['root']);

/** Common inline text templates in etymology prose that carry display wording. */
function inlineTemplateText(t: RawTemplate): string {
  const p = t.positional;
  switch (t.name) {
    case 'glossary':
    case 'lg':
      return p[1] || p[0] || '';
    case 'w':
    case 'pedlink':
      return t.named.alt || p[1] || p[0] || '';
    case 'lang':
      return p[1] || '';
    case 'gloss':
    case 'gl':
      return p[0] ? `(“${p[0]}”)` : '';
    case 'lit':
    case 'literally':
      return p[0] ? `literally “${p[0]}”` : ''; // i18n-ignore: Wiktionary English etymology template text
    case 'q':
    case 'qual':
    case 'qualifier':
    case 'i':
    case 'sense':
    case 's': {
      const items = p.filter(Boolean);
      return items.length ? `(${items.join(', ')})` : '';
    }
    case 'etyl':
      return languageName(p[0]) || '';
    case 'cap':
    case 'ucf': {
      const hasLang = p.length >= 2 && (p[0] === 'en' || languageName(p[0]) !== p[0]);
      const term = hasLang ? t.named.alt || p[2] || p[1] || '' : t.named.alt || p[1] || p[0] || '';
      return term ? term.charAt(0).toUpperCase() + term.slice(1) : '';
    }
    case 'vern':
    case 'taxlink':
    case 'taxfmt':
      return t.named.alt || p[0] || '';
    case 'unk':
    case 'unknown':
      return t.named.title || 'unknown origin'; // i18n-ignore: Wiktionary English etymology template text
    case 'onomatopoeic':
    case 'onom':
      return 'onomatopoeic';
    case 'circa':
    case 'c.':
      return p[0] ? `c. ${p[0]}` : 'c.';
    case 'n-g':
    case 'ng':
    case 'non-gloss':
    case 'non-gloss definition':
    case 'smallcaps':
    case 'sc':
    case 'nowrap':
    case 'nobr':
    case 'em':
    case 'strong':
      return p[0] || '';
    default:
      return '';
  }
}

/** Replaces templates and wiki markup with readable inline text. */
function renderSectionText(section: string): string {
  let out = section;

  for (const t of scanTemplates(section)) {
    const link = templateToLink(t);
    let replacement = '';
    if (link && !INVISIBLE_TEMPLATES.has(t.name)) {
      replacement = renderLink(link, SELF_PREFIXED_TEMPLATES.has(t.name));
    } else if (t.name === 'etymon' || t.name === 'ety') {
      const links = etymonTemplateLinks(t).filter((l) => l.relation !== 'root');
      replacement = links.map((l, i) => (i ? 'from ' : 'From ') + renderLink(l, false)).join(', ');
    } else if (!INVISIBLE_TEMPLATES.has(t.name)) {
      replacement = inlineTemplateText(t);
    }
    out = out.split(t.source).join(replacement);
  }

  return out
    .replace(/\{\{[^{}]*\}\}/g, '')
    .replace(/\[\[[^\]|]+\|([^\]]+)\]\]/g, '$1')
    .replace(/\[\[([^\]]+)\]\]/g, '$1')
    .replace(/'''([^']*)'''/g, '$1')
    .replace(/''([^']*)''/g, '$1')
    .replace(/<ref[^>]*>[\s\S]*?<\/ref>/gi, '')
    .replace(/<ref[^>]*\/>/gi, '')
    .replace(/<[^>]+>/g, '')
    .replace(/[ \t]+/g, ' ')
    .replace(/ ([,.;:)])/g, '$1')
    .replace(/\(\s*\)/g, '')
    .replace(/\s+([;,.])/g, '$1')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
    // A section that opened with an invisible template leaves its comma behind.
    .replace(/^[,;:.]\s*/, '')
    // Templates expand to lowercase wording, so re-capitalize sentence starts.
    .replace(/(^|[.!?]\s+)(\p{Ll})/gu, (_m, lead: string, ch: string) => lead + ch.toLocaleUpperCase());
}

/** The subset of relations that form an ancestry line worth drawing. */
const CHAIN_RELATIONS = new Set<EtymologyRelation>([
  'inherited', 'borrowed', 'learned borrowing', 'semi-learned borrowing',
  'derived', 'calque', 'root'
]);

export function buildEtymology(wikitext: string, language?: string): ParsedEtymology | undefined {
  const sections = extractLanguageEtymologySections(wikitext, language || 'English');
  if (sections.length === 0) return undefined;

  const chain: EtymologyLink[] = [];
  const rendered: string[] = [];

  sections.forEach((section, index) => {
    // Numbered Etymology sections describe unrelated origins of homographs;
    // splicing them into one ancestry line would invent a false derivation.
    if (index === 0) {
      for (const t of scanTemplates(section)) {
        const links = t.name === 'etymon' || t.name === 'ety' ? etymonTemplateLinks(t) : [templateToLink(t)];
        for (const link of links) {
          if (link && CHAIN_RELATIONS.has(link.relation) && (link.term || link.language)) chain.push(link);
        }
      }
    }

    const text = renderSectionText(section);
    if (!text) return;
    rendered.push(sections.length > 1 ? `Etymology ${index + 1}: ${text}` : text);
  });

  const body = rendered.join('\n\n').trim();
  if (!body && chain.length === 0) return undefined;

  // {{root}} sits at the top of a section but names the oldest ancestor, so it
  // goes to the far end of the newest-first chain. Deduplicate repeated nodes
  // (e.g. both {{root|en|ine-pro|*teng-}} and {{der|en|ine-pro|*teng-|t=to soak}}).
  const ordered = [...chain.filter((l) => l.relation !== 'root'), ...chain.filter((l) => l.relation === 'root')];
  const deduped: EtymologyLink[] = [];
  const seenNodes = new Map<string, number>();
  for (const link of ordered) {
    const lang = (link.languageCode || link.language || '').toLowerCase().trim();
    const term = (link.term || '').normalize('NFC').toLowerCase().replace(/^[*]+/, '*').trim();
    const key = term ? `${lang}|${term}` : '';
    if (key && seenNodes.has(key)) {
      const idx = seenNodes.get(key)!;
      if (!deduped[idx].gloss && link.gloss) deduped[idx] = { ...deduped[idx], gloss: link.gloss };
      continue;
    }
    if (key) seenNodes.set(key, deduped.length);
    deduped.push(link);
  }
  chain.splice(0, chain.length, ...deduped);

  // The chain is returned structured and drawn oldest-first by the UI, so the
  // prose no longer opens with a reversed "English ← …" line repeating it.
  return { text: body, chain };
}
