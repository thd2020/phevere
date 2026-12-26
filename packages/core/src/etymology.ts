/**
 * Wiktionary etymology extraction.
 *
 * Wiktionary etymologies are written as typed templates ({{inh}}, {{bor}},
 * {{der}}, {{root}}, ...) rather than free prose. Parsing the templates instead
 * of stripping them gives both readable structured text (paragraphs, section
 * headings, quotes, cognate lists) and a clean ancestry chain.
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
  transliteration?: string;
  gloss?: string;
  /** For affix/blend/doublet style templates, the component parts. */
  parts?: string[];
}

export interface ParsedEtymology {
  text: string;
  chain: EtymologyLink[];
}

/**
 * Language codes that appear in etymology templates. Covers modern languages,
 * historical stages, classical/biblical languages, and proto-languages.
 */
export const LANGUAGE_NAMES: Record<string, string> = {
  // Modern
  en: 'English', fr: 'French', de: 'German', nl: 'Dutch', es: 'Spanish',
  pt: 'Portuguese', it: 'Italian', ro: 'Romanian', ca: 'Catalan', oc: 'Occitan',
  da: 'Danish', sv: 'Swedish', no: 'Norwegian', nb: 'Norwegian Bokmål',
  nn: 'Norwegian Nynorsk', is: 'Icelandic', fo: 'Faroese', fi: 'Finnish', et: 'Estonian',
  fy: 'West Frisian', stq: 'Saterland Frisian', frr: 'North Frisian',
  nds: 'Low German', 'nds-de': 'German Low German', 'nds-nl': 'Dutch Low Saxon',
  lb: 'Luxembourgish', gsw: 'Alemannic German', bar: 'Bavarian', lim: 'Limburgish',
  ru: 'Russian', uk: 'Ukrainian', be: 'Belarusian', pl: 'Polish', cs: 'Czech',
  sk: 'Slovak', sl: 'Slovene', hr: 'Croatian', sr: 'Serbian', sh: 'Serbo-Croatian',
  bg: 'Bulgarian', mk: 'Macedonian', el: 'Greek', tr: 'Turkish', az: 'Azerbaijani',
  hu: 'Hungarian', lt: 'Lithuanian', lv: 'Latvian', prg: 'Old Prussian',
  ga: 'Irish', gd: 'Scottish Gaelic', gv: 'Manx', cy: 'Welsh', br: 'Breton', kw: 'Cornish',
  eu: 'Basque', sq: 'Albanian', hy: 'Armenian', ka: 'Georgian',
  he: 'Hebrew', ar: 'Arabic', mt: 'Maltese', am: 'Amharic',
  fa: 'Persian', ku: 'Kurdish', ps: 'Pashto', ur: 'Urdu', hi: 'Hindi', bn: 'Bengali',
  pa: 'Punjabi', gu: 'Gujarati', mr: 'Marathi', si: 'Sinhala',
  ta: 'Tamil', te: 'Telugu', kn: 'Kannada', ml: 'Malayalam',
  th: 'Thai', lo: 'Lao', km: 'Khmer', my: 'Burmese', bo: 'Tibetan', vi: 'Vietnamese',
  id: 'Indonesian', ms: 'Malay', jv: 'Javanese', tl: 'Tagalog', mg: 'Malagasy',
  mi: 'Māori', haw: 'Hawaiian', sm: 'Samoan', to: 'Tongan',
  sw: 'Swahili', af: 'Afrikaans', yi: 'Yiddish',
  zh: 'Chinese', cmn: 'Mandarin', yue: 'Cantonese', nan: 'Min Nan', wuu: 'Wu',
  ja: 'Japanese', ko: 'Korean', mn: 'Mongolian',
  gl: 'Galician', ast: 'Asturian', an: 'Aragonese', sc: 'Sardinian', co: 'Corsican',
  vec: 'Venetian', lmo: 'Lombard', nap: 'Neapolitan', scn: 'Sicilian', pms: 'Piedmontese',
  wa: 'Walloon', pcd: 'Picard', nrf: 'Norman', rm: 'Romansh', fur: 'Friulian',
  nah: 'Nahuatl', qu: 'Quechua', gn: 'Guaraní',

  // Historical stages
  ang: 'Old English', enm: 'Middle English', 'en-ear': 'Early Modern English', sco: 'Scots',
  fro: 'Old French', frm: 'Middle French', 'fro-nor': 'Old Northern French',
  'fro-pic': 'Old Picard', xno: 'Anglo-Norman', pro: 'Old Occitan',
  osp: 'Old Spanish', 'roa-opt': 'Old Galician-Portuguese', 'roa-oit': 'Old Italian',
  la: 'Latin', 'la-cla': 'Classical Latin', 'la-lat': 'Late Latin',
  'la-med': 'Medieval Latin', 'la-new': 'New Latin', 'la-vul': 'Vulgar Latin',
  'la-ecc': 'Ecclesiastical Latin', 'la-ren': 'Renaissance Latin', 'la-ear': 'Old Latin',
  CL: 'Classical Latin', ML: 'Medieval Latin', LL: 'Late Latin', NL: 'New Latin',
  VL: 'Vulgar Latin', EL: 'Ecclesiastical Latin', RL: 'Renaissance Latin', OL: 'Old Latin',
  grc: 'Ancient Greek', 'grc-koi': 'Koine Greek', 'grc-att': 'Attic Greek',
  'grc-ion': 'Ionic Greek', 'grc-dor': 'Doric Greek', 'grc-aeo': 'Aeolic Greek',
  gkm: 'Byzantine Greek',
  goh: 'Old High German', gmh: 'Middle High German', gml: 'Middle Low German',
  odt: 'Old Dutch', dum: 'Middle Dutch', osx: 'Old Saxon', ofs: 'Old Frisian',
  non: 'Old Norse', 'gmq-oda': 'Old Danish', 'gmq-osw': 'Old Swedish',
  got: 'Gothic', lng: 'Lombardic', frk: 'Frankish',
  sa: 'Sanskrit', pi: 'Pali', pra: 'Prakrit', 'inc-ash': 'Ashokan Prakrit',
  ae: 'Avestan', peo: 'Old Persian', pal: 'Middle Persian', xpr: 'Parthian', sog: 'Sogdian',
  sga: 'Old Irish', mga: 'Middle Irish', owl: 'Old Welsh', wlm: 'Middle Welsh',
  'cel-gau': 'Gaulish',
  cu: 'Old Church Slavonic', orv: 'Old East Slavic', zlw: 'West Slavic',
  'zlw-opl': 'Old Polish', 'zlw-ocs': 'Old Czech',
  hit: 'Hittite', xlu: 'Luwian', xto: 'Tocharian A', txb: 'Tocharian B',
  osc: 'Oscan', umb: 'Umbrian', ett: 'Etruscan', xpg: 'Phrygian',
  hbo: 'Biblical Hebrew', phn: 'Phoenician', uga: 'Ugaritic',
  egy: 'Egyptian', cop: 'Coptic', akk: 'Akkadian', sux: 'Sumerian',
  arc: 'Aramaic', syc: 'Classical Syriac', gez: 'Geʽez',
  ota: 'Ottoman Turkish', xcl: 'Old Armenian', axm: 'Middle Armenian', oge: 'Old Georgian',
  ltc: 'Middle Chinese', och: 'Old Chinese', lzh: 'Literary Chinese',
  ojp: 'Old Japanese', okm: 'Middle Korean',

  // Proto-languages
  'ine-pro': 'Proto-Indo-European',
  'gem-pro': 'Proto-Germanic',
  'gmw-pro': 'Proto-West Germanic',
  'gmq-pro': 'Proto-Norse',
  'itc-pro': 'Proto-Italic',
  'grk-pro': 'Proto-Hellenic',
  'cel-pro': 'Proto-Celtic',
  'cel-bry-pro': 'Proto-Brythonic',
  'sla-pro': 'Proto-Slavic',
  'bat-pro': 'Proto-Baltic',
  'ine-bsl-pro': 'Proto-Balto-Slavic',
  'iir-pro': 'Proto-Indo-Iranian',
  'inc-pro': 'Proto-Indo-Aryan',
  'ira-pro': 'Proto-Iranian',
  'sqj-pro': 'Proto-Albanian',
  'hyx-pro': 'Proto-Armenian',
  'urj-pro': 'Proto-Uralic',
  'fiu-fin-pro': 'Proto-Finnic',
  'trk-pro': 'Proto-Turkic',
  'sem-pro': 'Proto-Semitic',
  'sem-wes-pro': 'Proto-West Semitic',
  'sem-cen-pro': 'Proto-Central Semitic',
  'afa-pro': 'Proto-Afroasiatic',
  'ber-pro': 'Proto-Berber',
  'sit-pro': 'Proto-Sino-Tibetan',
  'jpx-pro': 'Proto-Japonic',
  'poz-pro': 'Proto-Malayo-Polynesian',
  'map-pro': 'Proto-Austronesian',
  'dra-pro': 'Proto-Dravidian',
};

const RELATION_BY_TEMPLATE: Record<string, EtymologyRelation> = {
  inh: 'inherited', 'inh+': 'inherited', inherited: 'inherited',
  bor: 'borrowed', 'bor+': 'borrowed', borrowed: 'borrowed',
  ubor: 'borrowed', 'ubor+': 'borrowed', obor: 'borrowed', 'obor+': 'borrowed',
  lbor: 'learned borrowing', 'lbor+': 'learned borrowing',
  slbor: 'semi-learned borrowing', 'slbor+': 'semi-learned borrowing',
  der: 'derived', 'der+': 'derived', derived: 'derived', uder: 'derived', 'uder+': 'derived',
  cal: 'calque', calque: 'calque', clq: 'calque',
  pcal: 'calque', 'partial calque': 'calque',
  sl: 'borrowed', 'semantic loan': 'borrowed',
  root: 'root',
  cog: 'cognate', 'cog+': 'cognate', cognate: 'cognate',
  noncog: 'cognate', ncog: 'cognate', 'ncog+': 'cognate', nc: 'cognate',
  af: 'affix', 'af+': 'affix', affix: 'affix',
  com: 'affix', 'com+': 'affix', compound: 'affix',
  suf: 'affix', 'suf+': 'affix', suffix: 'affix',
  pre: 'affix', 'pre+': 'affix', prefix: 'affix',
  con: 'affix', 'con+': 'affix', confix: 'affix',
  surf: 'affix', univ: 'affix', univerbation: 'affix',
  doublet: 'doublet', dbt: 'doublet',
  clipping: 'clipping', clip: 'clipping',
  'back-form': 'back-formation', bf: 'back-formation', 'back-formation': 'back-formation',
  blend: 'blend', 'blend+': 'blend',
  m: 'mention', 'm+': 'mention', 'm-self': 'mention', 'm-lite': 'mention', mention: 'mention',
  l: 'mention', 'l-lite': 'mention', link: 'mention',
};

/** Templates whose first parameter is the *target* language, not the source. */
const TARGET_FIRST = new Set<EtymologyRelation>([
  'inherited', 'borrowed', 'learned borrowing', 'semi-learned borrowing',
  'derived', 'calque', 'root', 'affix', 'blend',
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
  blend: 'blend of',
};

export function languageName(code?: string): string | undefined {
  if (!code) return undefined;
  const trimmed = code.trim();
  if (!trimmed) return undefined;
  const known = LANGUAGE_NAMES[trimmed] || LANGUAGE_NAMES[trimmed.toLowerCase()];
  if (known) return known;
  if (trimmed.endsWith('-pro')) {
    return `Proto-${trimmed.slice(0, -4).toUpperCase()}`;
  }
  return trimmed;
}

interface RawTemplate {
  name: string;
  positional: string[];
  named: Record<string, string>;
  source: string;
  start: number;
  end: number;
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

/** Extracts top-level `{{...}}` templates, tracking nesting and offsets. */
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
      // A `=` inside a link or template is not a named parameter.
      if (eq > 0 && !/[[{<]/.test(param.slice(0, eq))) {
        named[param.slice(0, eq).trim()] = param.slice(eq + 1).trim();
      } else {
        positional.push(param.trim());
      }
    }

    templates.push({ name, positional, named, source, start: i, end: j });
    i = j - 1;
  }

  return templates;
}

function cleanWikiInline(raw: string): string {
  let s = raw;
  // Unwrap simple nested display templates inside parameter values (e.g. {{glossary|suffix}}, {{w|Page|Label}}).
  for (let pass = 0; pass < 3 && s.includes('{{'); pass++) {
    const next = s.replace(
      /\{\{\s*(?:glossary|lg|w|pedlink|m|l|lang|nowrap|nobr|em|strong|smallcaps|sc|sup|sub)\s*\|([^{}]*)\}\}/gi,
      (_full, body: string) => {
        const parts = body
          .split('|')
          .filter((x) => !x.includes('='))
          .map((x) => x.trim())
          .filter(Boolean);
        return parts[parts.length - 1] || '';
      },
    );
    if (next === s) break;
    s = next;
  }
  return s
    .replace(/\[\[[^\]|]+\|([^\]]+)\]\]/g, '$1')
    .replace(/\[\[([^\]]+)\]\]/g, '$1')
    .replace(/'''([^']*)'''/g, '$1')
    .replace(/''([^']*)''/g, '$1')
    .trim();
}

function glossOf(t: RawTemplate, fallbackIndex: number): string | undefined {
  const raw = t.named.t || t.named.gloss || t.positional[fallbackIndex];
  if (!raw) return undefined;
  const cleaned = cleanWikiInline(raw);
  return cleaned || undefined;
}

/** Strip balanced `<key:...>` inline modifiers (including nested `<ety:der<grc:...>>`). */
function stripInlineModifiers(src: string): string {
  let out = '';
  let i = 0;
  while (i < src.length) {
    if (src[i] === '<' && /^[a-z0-9_]+:/i.test(src.slice(i + 1))) {
      let depth = 1;
      i += 1;
      while (i < src.length && depth > 0) {
        if (src[i] === '<') depth += 1;
        else if (src[i] === '>') depth -= 1;
        i += 1;
      }
      continue;
    }
    out += src[i++];
  }
  return out.trim();
}

/** Parse inline modifiers such as `term<alt:display><tr:roman><t:gloss><lit:literal>`. */
function parseInlineModifiers(raw?: string): {
  term: string;
  alt?: string;
  tr?: string;
  t?: string;
  lit?: string;
} {
  const src = String(raw || '').trim();
  const base = stripInlineModifiers(src);
  const pick = (key: string) => {
    const m = new RegExp(`<${key}:([^<>]*)>`, 'i').exec(src);
    return m ? cleanWikiInline(m[1]) || undefined : undefined;
  };
  return {
    term: base,
    alt: pick('alt'),
    tr: pick('tr'),
    t: pick('t') || pick('gloss'),
    lit: pick('lit'),
  };
}

const PREFIX_TEMPLATES = new Set(['pre', 'pre+', 'prefix']);
const SUFFIX_TEMPLATES = new Set(['suf', 'suf+', 'suffix']);
const CONFIX_TEMPLATES = new Set(['con', 'con+', 'confix']);

/**
 * The parts of an affix template, preserving per-part glosses (`t1`, `t2`, `<t:...>`)
 * when rendering prose while keeping clean part names on `link.parts`.
 */
function affixParts(name: string, raw: string[]): string[] {
  const parts = raw.map((p) => parseInlineModifiers(p).term).filter(Boolean);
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

function renderAffixProse(t: RawTemplate, parts: string[], withPrefix: boolean): string {
  const rawParts = t.positional.slice(1).filter((p) => p.trim());
  const formatted = parts.map((p, idx) => {
    const mod = parseInlineModifiers(rawParts[idx] || '');
    const g = t.named[`t${idx + 1}`] || t.named[`gloss${idx + 1}`] || mod.t;
    const tr = t.named[`tr${idx + 1}`] || mod.tr;
    const meta: string[] = [];
    if (tr) meta.push(tr);
    if (g) meta.push(`“${cleanWikiInline(g)}”`);
    return meta.length ? `${p} (${meta.join(', ')})` : p;
  });
  const joined = formatted.join(' + ');
  if (withPrefix) {
    if (t.name === 'blend' || t.name === 'blend+') return `blend of ${joined}`;
    if (t.name === 'univ' || t.name === 'univerbation') return `univerbation of ${joined}`;
  }
  return joined;
}

/**
 * Extract one or more EtymologyLinks from a single Wiktionary template.
 * Handles multi-root `{{root|en|ine-pro|*bʰer-|*ǵʰwer-}}` and comma-separated
 * multi-language / multi-term `{{cog|da,fo,nb|bjørn}}`.
 */
export function templateToLinks(t: RawTemplate): EtymologyLink[] {
  const relation = RELATION_BY_TEMPLATE[t.name];
  if (!relation) return [];

  if (relation === 'root') {
    const languageCode = t.positional[1];
    const roots = t.positional
      .slice(2)
      .map((r) => parseInlineModifiers(r))
      .filter((r) => r.term && r.term !== '-');
    if (!languageCode && !roots.length) return [];
    if (!roots.length) {
      return [{ relation: 'root', languageCode, language: languageName(languageCode) }];
    }
    return roots.map((r) => ({
      relation: 'root',
      languageCode,
      language: languageName(languageCode),
      term: r.alt || r.term,
      transliteration: r.tr || (roots.length === 1 ? t.named.tr : undefined),
      gloss: r.t || (roots.length === 1 ? t.named.t || t.named.gloss : undefined),
    }));
  }

  if (relation === 'affix' || relation === 'blend') {
    const parts = affixParts(t.name, t.positional.slice(1));
    if (parts.length === 0) return [];
    return [{ relation, languageCode: t.positional[0], language: languageName(t.positional[0]), parts }];
  }

  if (relation === 'doublet') {
    const parts = t.positional
      .slice(1)
      .map((p) => parseInlineModifiers(p).term)
      .filter((p) => p && p !== '-');
    if (parts.length === 0) return [];
    return [{
      relation,
      languageCode: t.positional[0],
      language: languageName(t.positional[0]),
      term: parts[0],
      parts,
    }];
  }

  const usesTargetFirst = TARGET_FIRST.has(relation);
  const rawLang = usesTargetFirst ? t.positional[1] : t.positional[0];
  const rawTerm = usesTargetFirst ? t.positional[2] : t.positional[1];
  const rawAltPos = usesTargetFirst ? t.positional[3] : t.positional[2];
  const langCodes = (rawLang || '').split(',').map((s) => s.trim()).filter(Boolean);
  const mod = parseInlineModifiers(rawTerm);
  const altMod = parseInlineModifiers(t.named.alt || rawAltPos);

  const primary = mod.term;
  const displayAlt = (t.named.alt ? parseInlineModifiers(t.named.alt).term : mod.alt) || (altMod.term && altMod.term !== '-' ? altMod.term : '');
  const term = primary === '-'
    ? undefined
    : displayAlt || primary || undefined;
  const transliteration = t.named.tr || mod.tr || undefined;
  const gloss = mod.t || glossOf(t, usesTargetFirst ? 4 : 3);

  if (!langCodes.length && !term) return [];
  if (langCodes.length > 1) {
    return langCodes.map((code) => ({
      relation,
      languageCode: code,
      language: languageName(code),
      term,
      transliteration,
      gloss: gloss || undefined,
    }));
  }

  const languageCode = langCodes[0];
  return [{
    relation,
    languageCode,
    language: languageName(languageCode),
    term,
    transliteration,
    gloss: gloss || undefined,
  }];
}

export function templateToLink(t: RawTemplate): EtymologyLink | null {
  return templateToLinks(t)[0] || null;
}

/** Relation keywords inside {{etymon}} and {{ety}} (":bor", ":inh", ":af"). */
const ETYMON_KEYWORD: Record<string, EtymologyRelation> = {
  inh: 'inherited', bor: 'borrowed', ubor: 'borrowed', obor: 'borrowed', lbor: 'learned borrowing',
  slbor: 'semi-learned borrowing', der: 'derived', uder: 'derived', calque: 'calque', cal: 'calque',
  pcal: 'calque', sl: 'borrowed', af: 'affix', affix: 'affix', com: 'affix', root: 'root',
  clip: 'clipping', bf: 'back-formation', blend: 'blend',
};

/**
 * Links from Wiktionary's newer {{etymon|en|:bor|fr:bouquet<t:bundle>}} and {{ety|en|...}}
 * templates. Starts with no active relation (`null`) and resets on unknown keywords
 * (`:from`, `:influence`, `:conf`) so non-ancestry items (`radar`, `goodbye`) never
 * fabricate bogus derived chains.
 */
export function etymonTemplateLinks(t: RawTemplate): EtymologyLink[] {
  if (t.name !== 'etymon' && t.name !== 'ety') return [];
  const out: EtymologyLink[] = [];
  let relation: EtymologyRelation | null = null;
  let affix: EtymologyLink | null = null;

  const parseNestedEty = (mods: string) => {
    // Handle inline nested etymology like `<ety:der<grc:ἀσκητῐκός>>` or `<ety:der<grc:ἀσκητῐκός<t:ascetic>>>`.
    const nested = /ety:([a-z+]+)<([a-z][a-z0-9-]*):([^<>]+)/i.exec(mods);
    if (!nested) return;
    const rel = ETYMON_KEYWORD[nested[1].replace(/\+$/, '').toLowerCase()];
    if (!rel) return;
    const code = nested[2].trim();
    const term = nested[3].trim();
    if (term) out.push({ relation: rel, languageCode: code, language: languageName(code), term });
  };

  for (const raw of t.positional.slice(1)) {
    const item = raw.trim();
    if (!item) continue;
    if (item.startsWith(':')) {
      const kw = item.slice(1).replace(/<[^>]*>$/, '').replace(/\+$/, '').toLowerCase();
      relation = ETYMON_KEYWORD[kw] || null;
      affix = null;
      continue;
    }
    if (!relation) continue;
    // "fr:bouquet<t:bundle>" names its language; a bare "capacity" is in the entry's own.
    const m = item.match(/^(?:([a-z][a-z0-9-]*(?:\.[a-z0-9-]+)?):)?([^<]+)(?:<(.*)>)?$/i);
    if (!m || /=/.test(m[2])) continue;
    const [, code = t.positional[0], termRaw, mods = ''] = m;
    const term = termRaw.trim();
    if (!term || term === '-') continue;
    const gloss = (mods.match(/(?:^|<)t:([^<>]*)/) || [])[1];
    const tr = (mods.match(/(?:^|<)tr:([^<>]*)/) || [])[1];
    if (relation === 'affix' || relation === 'blend') {
      if (!affix) {
        affix = { relation, languageCode: code, language: languageName(code), parts: [] };
        out.push(affix);
      }
      affix.parts!.push(term);
      continue;
    }
    out.push({
      relation,
      languageCode: code,
      language: languageName(code),
      term,
      transliteration: tr || undefined,
      gloss: gloss || undefined,
    });
    if (mods) parseNestedEty(mods);
  }
  return out;
}

function renderLink(
  link: EtymologyLink,
  withPrefix: boolean,
  lit?: string,
  templateName?: string,
  sectionLangCode?: string,
  suppressLang?: boolean,
  posNote?: string,
): string {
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
    let prefix = RELATION_PREFIX[link.relation];
    if (templateName === 'pcal' || templateName === 'partial calque') prefix = 'partial calque of';
    else if (templateName === 'sl' || templateName === 'semantic loan') prefix = 'semantic loan from';
    if (prefix) pieces.push(prefix);
  }
  const sameLangFormation = link.relation === 'clipping' || link.relation === 'back-formation';
  const sameLangMention =
    link.relation === 'mention' &&
    (suppressLang ||
      (!!sectionLangCode &&
        !!link.languageCode &&
        link.languageCode.toLowerCase() === sectionLangCode.toLowerCase()));
  if (link.language && !sameLangFormation && !sameLangMention) pieces.push(link.language);
  if (link.term) pieces.push(link.term);

  let rendered = pieces.join(' ').trim();
  const parens: string[] = [];
  if (link.transliteration) parens.push(link.transliteration);
  if (link.gloss) parens.push(`“${link.gloss}”`);
  if (lit) parens.push(`literally “${cleanWikiInline(lit)}”`);
  const cleanPos = posNote ? cleanWikiInline(posNote) : '';
  if (cleanPos && !link.gloss) parens.push(cleanPos);
  if (parens.length) rendered += ` (${parens.join(', ')})`;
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

export interface NumberedEtymologySection {
  /** Original heading number if numbered ("Etymology 2" -> 2), else undefined. */
  number?: number;
  body: string;
}

function extractNumberedEtymologySections(wikitext: string, language = 'English'): NumberedEtymologySection[] {
  if (!wikitext) return [];
  const sectionName = resolveSectionLanguage(language);
  const scope = extractLanguageSection(wikitext, sectionName);
  if (!scope) return [];

  const sections: NumberedEtymologySection[] = [];
  const heading = /^(={3,})\s*Etymology(?:\s+(\d+))?\s*\1\s*$/gim;
  let match: RegExpExecArray | null;

  while ((match = heading.exec(scope)) !== null) {
    const num = match[2] ? parseInt(match[2], 10) : undefined;
    const bodyStart = match.index + match[0].length;
    const rest = scope.slice(bodyStart);
    const nextHeading = rest.search(/^={2,}\s*[^=\n]+\s*={2,}\s*$/m);
    const body = nextHeading === -1 ? rest : rest.slice(0, nextHeading);
    const cleaned = body.trim();
    if (cleaned) sections.push({ number: num, body: cleaned });
  }

  return sections;
}

/**
 * Isolates a language entry (e.g. `==English==`, `==French==`, `==Latin==`), then every
 * Etymology section beneath it (including numbered "Etymology 1" / "Etymology 2" variants).
 */
export function extractLanguageEtymologySections(wikitext: string, language = 'English'): string[] {
  return extractNumberedEtymologySections(wikitext, language).map((s) => s.body);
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
  'blend', 'blend+', 'cal', 'calque', 'clq', 'pcal', 'partial calque',
  'sl', 'semantic loan', 'lbor', 'lbor+', 'slbor', 'slbor+',
  'bor+', 'inh+', 'der+', 'ubor+', 'obor+', 'uder+', 'cog+', 'ncog+',
  'univ', 'univerbation',
]);

/** Categorization/maintenance/layout-wrapper templates that render nothing in prose. */
const INVISIBLE_TEMPLATES = new Set([
  'root', 'pie word', 'rfe', 'rfv-etym', 'wikipedia', 'wp', 'slim-wikipedia', 'commons',
  'commonscat', 'wikisource', 'anchor', 'zh-see', 'ja-see', 'was wotd', 'wotd',
  'audio', 'col-top', 'col-bottom', 'rel-top', 'rel-bottom', 'top2', 'top3', 'top4',
  'mid2', 'mid3', 'mid4', 'bottom', 'c', 'topics', 'top', 'catlangname', 'cln',
]);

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
      return p[0] ? `(“${cleanWikiInline(p[0])}”)` : '';
    case 'lit':
    case 'literally':
      return p[0] ? `literally “${cleanWikiInline(p[0])}”` : ''; // i18n-ignore: Wiktionary English etymology template text
    case 'q':
    case 'qual':
    case 'qualifier':
    case 'i':
    case 'sense':
    case 's': {
      const items = p.filter(Boolean).map(cleanWikiInline);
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
    case 'defdate':
      return p[0] ? `(${p[0]})` : '';
    case 'bce':
    case 'b.c.e.':
      return p[0] ? `${p[0]} BCE` : 'BCE'; // i18n-ignore: Wiktionary English etymology template text
    case 'ce':
    case 'c.e.':
      return p[0] ? `${p[0]} CE` : 'CE'; // i18n-ignore: Wiktionary English etymology template text
    case 'bc':
    case 'b.c.':
      return p[0] ? `${p[0]} BC` : 'BC'; // i18n-ignore: Wiktionary English etymology template text
    case 'ad':
    case 'a.d.':
      return p[0] ? `AD ${p[0]}` : 'AD'; // i18n-ignore: Wiktionary English etymology template text
    case 'coin':
    case 'coined': {
      // {{coin|en|Horace Walpole|in=1754}}
      const author = cleanWikiInline(p[1] || '');
      const date = t.named.in || p[2] || '';
      if (!author && !date) return 'coined';
      const parts = ['coined'];
      if (author) parts.push(`by ${author}`);
      if (date) parts.push(`in ${date}`);
      return parts.join(' ');
    }
    case 'acronym':
    case 'acronym of':
    case 'initialism':
    case 'initialism of':
    case 'abbr':
    case 'abbreviation':
    case 'abbreviation of':
    case 'short for':
    case 'ellipsis':
    case 'ellipsis of':
    case 'contraction':
    case 'contraction of': {
      const term = cleanWikiInline(t.named.alt || p[2] || p[1] || '');
      const gloss = t.named.t || t.named.gloss || p[3] || '';
      if (!term) return '';
      const label = t.name.startsWith('acronym')
        ? 'acronym of'
        : t.name.startsWith('initialism')
          ? 'initialism of'
          : t.name.startsWith('abbr')
            ? 'abbreviation of'
            : t.name === 'short for'
              ? 'short for'
              : t.name.startsWith('ellipsis')
                ? 'ellipsis of'
                : 'contraction of';
      return gloss ? `${label} ${term} (“${cleanWikiInline(gloss)}”)` : `${label} ${term}`;
    }
    case 'redup':
    case 'reduplication': {
      const term = cleanWikiInline(p[1] || '');
      return term ? `reduplication of ${term}` : 'reduplication'; // i18n-ignore: Wiktionary English etymology template text
    }
    case 'named-after': {
      const who = cleanWikiInline(p[1] || t.named.wplink || '');
      return who ? `named after ${who}` : ''; // i18n-ignore: Wiktionary English etymology template text
    }
    case 'eponym': {
      const who = cleanWikiInline(p[1] || '');
      return who ? `from ${who}` : '';
    }
    case 'alt':
    case 'alter': {
      const forms = p.slice(1).map((x) => parseInlineModifiers(x).term).filter((x) => x && x !== '-');
      return forms.join(', ');
    }
    case 'col':
    case 'col2':
    case 'col3':
    case 'col4':
    case 'col-auto': {
      const items = p
        .slice(1)
        .map((x) => parseInlineModifiers(x).term)
        .filter((x) => x && x !== '-' && !/^\d+$/.test(x));
      if (!items.length) return '';
      return '\n' + items.map((item) => `- ${item}`).join('\n') + '\n';
    }
    case 'quote-book':
    case 'quote-journal':
    case 'quote-text':
    case 'quote-web':
    case 'quote': {
      const passage = cleanWikiInline(t.named.passage || t.named.text || '');
      if (!passage) return '';
      const cite = [t.named.year, t.named.author, t.named.title].filter(Boolean).map(cleanWikiInline).join(', ');
      return cite ? `\n\n> ${passage} — ${cite}\n\n` : `\n\n> ${passage}\n\n`;
    }
    case 'nb...':
    case '...': {
      // On Wiktionary, {{nb...}} and {{...}} render a bracketed ellipsis or "[and other forms]";
      // positional parameter 1 is only the hover tooltip text (e.g. a long list of Middle English
      // spelling variants) and must NOT be dumped inline into the prose.
      const noSpace = /^(?:1|yes|true)$/i.test(t.named.nospace || '');
      const otherForms = /^(?:1|yes|true)$/i.test(t.named.otherforms || '');
      const label = otherForms
        ? 'and other forms' // i18n-ignore: Wiktionary English etymology template text
        : t.named.text
          ? cleanWikiInline(t.named.text)
          : '…';
      const lead = noSpace ? '' : ' ';
      const trail = t.name === '...' ? ' ' : '';
      return `${lead}[${label}]${trail}`;
    }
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
      return cleanWikiInline(p[0] || '');
    default:
      return '';
  }
}

/** Strip balanced `[[File:...]]`, `[[Image:...]]`, and `[[Category:...]]` blocks (which may hold nested `[[links]]`). */
function stripWikiMediaBlocks(text: string): string {
  const re = /\[\[\s*(?:File|Image|Category)\s*:/gi;
  let out = '';
  let pos = 0;
  let match: RegExpExecArray | null;
  while ((match = re.exec(text)) !== null) {
    out += text.slice(pos, match.index);
    let depth = 1;
    let j = match.index + 2;
    while (j < text.length - 1 && depth > 0) {
      if (text[j] === '[' && text[j + 1] === '[') {
        depth++;
        j += 2;
      } else if (text[j] === ']' && text[j + 1] === ']') {
        depth--;
        j += 2;
      } else {
        j++;
      }
    }
    pos = j;
    re.lastIndex = pos;
  }
  return out + text.slice(pos);
}

/** Abbreviations whose trailing period does NOT end a sentence. */
const ABBREV_DOT_RE =
  /(?:^|[\s(])(?:c|ca|cf|e\.g|i\.e|v|n|adj|adv|prep|conj|pron|interj|masc|fem|neut|pl|sing|sg|lit|fig|obs|arch|dial|colloq|sl|esp|orig|prob|perh|poss|usu|etc|et\s+al|st|mr|mrs|ms|dr|prof|p|pp|vol|no|ch|cent|c\.e|b\.c|b\.c\.e|a\.d|o\.e|m\.e|o\.f|o\.n|o\.h\.g|m\.h\.g|m\.l|l\.l|n\.l|v\.l)$/i;

function recapitalizeSentences(text: string): string {
  // Capitalize start of text and start of each paragraph/list line, plus after genuine sentence stops.
  return text.replace(
    /(^|\n(?:- |>\s*)?|[.!?]\s+)(\p{Ll})/gu,
    (full, lead: string, ch: string, offset: number, src: string) => {
      if (lead.startsWith('.')) {
        const before = src.slice(Math.max(0, offset - 20), offset);
        if (ABBREV_DOT_RE.test(before)) return full;
      }
      return lead + ch.toLocaleUpperCase();
    },
  );
}

/** Replaces templates and wiki markup with readable structured text (paragraphs, `- ` lists, `> ` quotes). */
function renderSectionText(section: string, sectionLangCode?: string): string {
  let out = stripWikiMediaBlocks(section);
  const templates = scanTemplates(out);

  // Check whether the section has any substantive prose outside {{etymon}}/{{ety}} and invisible templates.
  let probe = out;
  for (const t of templates) {
    if (t.name === 'etymon' || t.name === 'ety' || INVISIBLE_TEMPLATES.has(t.name)) {
      probe = probe.split(t.source).join('');
    }
  }
  const hasProseOutsideEtymon = probe.replace(/<ref[^>]*>[\s\S]*?<\/ref>|<ref[^>]*\/>|<[^>]+>/gi, '').trim().length >= 8;

  let built = '';
  let cursor = 0;
  let lastLangCode: string | undefined;

  for (const t of templates) {
    const gap = out.slice(cursor, t.start);
    built += gap;
    cursor = t.end;

    // Reset sentence language context across paragraph breaks, bullets, or real sentence stops.
    const cleanGap = gap.replace(/<ref[^>]*>[\s\S]*?<\/ref>|<ref[^>]*\/>/gi, '');
    if (/\n\s*\n|\n[*#]/.test(cleanGap) || /[.!?]\s+$/.test(cleanGap) && !ABBREV_DOT_RE.test(cleanGap.replace(/[.!?]\s+$/, ''))) {
      lastLangCode = undefined;
    }

    const links = templateToLinks(t);
    let replacement = '';
    if (links.length && !INVISIBLE_TEMPLATES.has(t.name)) {
      const withPrefix = SELF_PREFIXED_TEMPLATES.has(t.name);
      if (links[0].relation === 'affix' || links[0].relation === 'blend') {
        replacement = renderAffixProse(t, links[0].parts || [], withPrefix);
      } else {
        const prevTrimmed = built.trimEnd();
        replacement = links
          .map((l, idx) => {
            const code = l.languageCode?.toLowerCase();
            const langAlreadyBefore =
              l.relation === 'mention' &&
              !!l.language &&
              new RegExp(`\\b${l.language.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`, 'i').test(prevTrimmed);
            const suppressLang =
              l.relation === 'mention' &&
              ((!!code && code === lastLangCode) || langAlreadyBefore);
            return renderLink(
              l,
              idx === 0 && withPrefix,
              idx === links.length - 1 ? t.named.lit : undefined,
              t.name,
              sectionLangCode,
              suppressLang,
              idx === links.length - 1 ? t.named.pos : undefined,
            );
          })
          .filter(Boolean)
          .join(', ');
      }
      const lastCode = links[links.length - 1]?.languageCode?.toLowerCase();
      if (lastCode) lastLangCode = lastCode;
    } else if (t.name === 'etymon' || t.name === 'ety') {
      // On Wiktionary, {{etymon|...|tree=1}} only renders prose when text=+ / text=++ is set.
      const wantsProse = t.named.text === '+' || t.named.text === '++' || !hasProseOutsideEtymon;
      if (wantsProse) {
        const etyLinks = etymonTemplateLinks(t).filter((l) => l.relation !== 'root');
        replacement = etyLinks.map((l, i) => (i ? 'from ' : 'From ') + renderLink(l, false)).join(', ');
      }
    } else if (!INVISIBLE_TEMPLATES.has(t.name)) {
      replacement = inlineTemplateText(t);
      if (t.name === 'etyl' && t.positional[0]) {
        lastLangCode = t.positional[0].trim().toLowerCase();
      }
    }
    built += replacement;
  }
  out = built + out.slice(cursor);

  out = out
    .replace(/\{\{[^{}]*\}\}/g, '')
    .replace(/<ref[^>]*>[\s\S]*?<\/ref>/gi, '')
    .replace(/<ref[^>]*\/>/gi, '')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/\[\[[^\]|]+\|([^\]]+)\]\]/g, '$1')
    .replace(/\[\[([^\]]+)\]\]/g, '$1')
    .replace(/'''([^']*)'''/g, '$1')
    .replace(/''([^']*)''/g, '$1')
    // Strip actual HTML tags only, preserving linguistic derivation arrows (`<` and `>`).
    .replace(/<\/?[a-z][a-z0-9-]*(?:\s[^<>]*)?\/?>/gi, '');

  // Normalize line by line so bullet lists (`* ...`) and blockquotes (`> ...`) stay structured.
  const rawLines = out.replace(/\r\n?/g, '\n').split('\n');
  const blocks: string[] = [];
  let para: string[] = [];
  let list: string[] = [];

  const flushPara = () => {
    if (!para.length) return;
    const joined = para
      .join(' ')
      .replace(/[ \t]+/g, ' ')
      .replace(/ ([,.;:)])/g, '$1')
      .replace(/\(\s*\)/g, '')
      .replace(/\s+([;,.])/g, '$1')
      .replace(/^[,;:.]\s*/, '')
      .trim();
    if (joined) blocks.push(joined);
    para = [];
  };
  const flushList = () => {
    if (!list.length) return;
    blocks.push(list.join('\n'));
    list = [];
  };

  for (const rawLine of rawLines) {
    const trimmed = rawLine.trim();
    if (!trimmed) {
      flushPara();
      flushList();
      continue;
    }
    if (/^[*#]+/.test(trimmed) || /^-\s+/.test(trimmed)) {
      flushPara();
      const item = trimmed
        .replace(/^[*#-]+\s*/, '')
        .replace(/[ \t]+/g, ' ')
        .replace(/ ([,.;:)])/g, '$1')
        .replace(/\(\s*\)/g, '')
        .trim();
      if (item) list.push(`- ${item}`);
      continue;
    }
    if (/^>\s*/.test(trimmed)) {
      flushPara();
      flushList();
      const quote = trimmed.replace(/^>\s*/, '').replace(/[ \t]+/g, ' ').trim();
      if (quote) blocks.push(`> ${quote}`);
      continue;
    }
    flushList();
    para.push(trimmed);
  }
  flushPara();
  flushList();

  return recapitalizeSentences(blocks.join('\n\n').trim());
}

/** The subset of relations that form an ancestry line worth drawing. */
const CHAIN_RELATIONS = new Set<EtymologyRelation>([
  'inherited', 'borrowed', 'learned borrowing', 'semi-learned borrowing',
  'derived', 'calque', 'root',
]);

/** Patterns right before `{{m|...}}` that continue the direct etymology chain. */
const INLINE_CHAIN_MENTION_RE =
  /(?:from|of|participle\s+of|infinitive\s+of|diminutive\s+of|frequentative\s+of|variant\s+of|feminine\s+of|masculine\s+of|neuter\s+of|plural\s+of|genitive\s+of|accusative\s+of|stem\s+of)\s*$/i;

/** Sentence/clause openers that introduce non-linear side notes or competing theories. */
const CHAIN_STOP_CLAUSE_RE =
  /\b(?:compare|cognate|doublet|see\s+also|alternatively|displaced|unrelated\s+to|akin\s+to|or\s+from|either\s+from|perhaps\s+from|possibly\s+from)\b/i;

/** Extract chronological ancestry links from the first substantive prose paragraph of section 1. */
function extractSectionChain(section: string): EtymologyLink[] {
  const cleaned = stripWikiMediaBlocks(section)
    .replace(/<ref[^>]*>[\s\S]*?<\/ref>/gi, '')
    .replace(/<ref[^>]*\/>/gi, '');

  const allTemplates = scanTemplates(cleaned);
  const rootLinks: EtymologyLink[] = [];
  const etymonFallbackLinks: EtymologyLink[] = [];

  for (const t of allTemplates) {
    if (t.name === 'root') {
      rootLinks.push(...templateToLinks(t));
    } else if (t.name === 'etymon' || t.name === 'ety') {
      etymonFallbackLinks.push(...etymonTemplateLinks(t).filter((l) => CHAIN_RELATIONS.has(l.relation) && (l.term || l.language)));
    }
  }

  // Pick the first paragraph that contains real prose (skipping leading {{root}} / {{etymon}} / {{rfe}} lines).
  const paragraphs = cleaned.split(/\n\s*\n/).map((p) => p.trim()).filter(Boolean);
  let prosePara = '';
  for (const p of paragraphs) {
    if (/^[*#]/.test(p)) break; // bullet list (cognates/descendants), never primary chain
    let withoutMeta = p;
    for (const t of scanTemplates(p)) {
      if (t.name === 'etymon' || t.name === 'ety' || INVISIBLE_TEMPLATES.has(t.name)) {
        withoutMeta = withoutMeta.split(t.source).join('');
      }
    }
    if (withoutMeta.trim().length >= 6) {
      prosePara = p;
      break;
    }
  }

  const proseLinks: EtymologyLink[] = [];
  if (prosePara) {
    // Only take the first sentence / derivation chain before side notes or competing "either...or" theories.
    const templates = scanTemplates(prosePara);
    let parenDepth = 0;
    let cursor = 0;
    for (const t of templates) {
      const gap = prosePara.slice(cursor, t.start);
      // Stop if a new sentence or competing theory clause started in the gap after we already have links.
      if (proseLinks.length > 0) {
        if (/(?:^|[.;!?]\s+)(?:Compare|Cognate|Doublet|See also|Alternatively|Or from|Perhaps|Possibly|Displaced|Related|Not to be|Used|First|Attested|Influenced)\b/i.test(gap)) {
          break;
        }
        if (/\bor\s+(?:from|derived\s+from|borrowed\s+from)\b/i.test(gap)) {
          break;
        }
      }
      for (const ch of gap) {
        if (ch === '(') parenDepth++;
        else if (ch === ')' && parenDepth > 0) parenDepth--;
      }
      cursor = t.end;

      if (t.name === 'root' || t.name === 'etymon' || t.name === 'ety') continue;
      if (parenDepth > 0) continue; // Parenthetical variants like "(variant of {{m|la|Salomon}})" stay out of the main chain.

      const links = templateToLinks(t);
      for (const link of links) {
        if (CHAIN_RELATIONS.has(link.relation) && (link.term || link.language)) {
          proseLinks.push(link);
        } else if (
          link.relation === 'mention' &&
          link.term &&
          proseLinks.length > 0 &&
          INLINE_CHAIN_MENTION_RE.test(gap) &&
          !CHAIN_STOP_CLAUSE_RE.test(gap)
        ) {
          proseLinks.push({ ...link, relation: 'derived' });
        }
      }
    }
  }

  // Prefer prose templates in chronological order; fall back to {{etymon}}/{{ety}} when prose had none.
  const mainLinks = proseLinks.length > 0 ? proseLinks : etymonFallbackLinks;
  return [...mainLinks.filter((l) => l.relation !== 'root'), ...mainLinks.filter((l) => l.relation === 'root'), ...rootLinks];
}

export function buildEtymology(wikitext: string, language?: string): ParsedEtymology | undefined {
  const sections = extractNumberedEtymologySections(wikitext, language || 'English');
  if (sections.length === 0) return undefined;

  const chain: EtymologyLink[] = [];
  const rendered: string[] = [];

  const rawLang = String(language || 'en').trim().toLowerCase();
  const sectionLangCode = !rawLang || rawLang === 'auto' || rawLang === 'english' ? 'en' : rawLang.split('-')[0];

  sections.forEach((section, index) => {
    // Numbered Etymology sections describe unrelated origins of homographs;
    // splicing them into one ancestry line would invent a false derivation.
    if (index === 0) {
      chain.push(...extractSectionChain(section.body));
    }

    const text = renderSectionText(section.body, sectionLangCode);
    if (!text) return;
    if (sections.length > 1) {
      const num = section.number ?? (index + 1);
      rendered.push(`### Etymology ${num}\n\n${text}`);
    } else {
      rendered.push(text);
    }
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
      const prev = deduped[idx];
      deduped[idx] = {
        ...prev,
        gloss: prev.gloss || link.gloss,
        transliteration: prev.transliteration || link.transliteration,
      };
      continue;
    }
    if (key) seenNodes.set(key, deduped.length);
    deduped.push(link);
  }
  chain.splice(0, chain.length, ...deduped);

  return { text: body, chain };
}
