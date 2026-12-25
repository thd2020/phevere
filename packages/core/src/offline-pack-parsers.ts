/** Pure parsers for official/open dictionary dumps (no Node/Electron APIs). */

import { canonicalPos } from './definition-merge';

export interface ParsedOfflineEntry {
  headword: string;
  language: string;
  pos?: string;
  definition: string;
  extra?: unknown;
}

const WN_POS: Record<string, string> = {
  n: 'noun',
  v: 'verb',
  a: 'adjective',
  s: 'adjective',
  r: 'adverb',
};

const WN_ADJ_SYNTAX: Record<string, string> = {
  a: 'attributive',
  p: 'predicative',
  ip: 'postpositive',
};

const WN_INTRANSITIVE_FRAMES = new Set([1, 2, 3, 4, 6, 7, 12, 13, 22, 23, 27]);
const WN_TRANSITIVE_FRAMES = new Set([5, 8, 9, 10, 11, 14, 15, 16, 17, 18, 19, 20, 21, 24, 25, 26, 28, 29, 30, 31, 32, 33, 35]);

function pushUnique(list: string[], value: string): void {
  const t = String(value || '').trim();
  if (t && !list.some((x) => x.toLowerCase() === t.toLowerCase())) list.push(t);
}

/** WordNet wndb `data.*` line → one row per lemma in the synset, keeping adj syntax and verb frames. */
export function parseWordNetData(content: string): ParsedOfflineEntry[] {
  const out: ParsedOfflineEntry[] = [];
  const seen = new Set<string>();
  for (const raw of content.split(/\n/)) {
    const line = raw.trimEnd();
    if (!/^\d{8} /.test(line)) continue;
    const bar = line.indexOf('|');
    if (bar < 0) continue;
    const gloss = line.slice(bar + 1).replace(/\s+/g, ' ').trim();
    if (!gloss) continue;
    const meta = line.slice(0, bar).trim().split(/\s+/);
    if (meta.length < 4) continue;
    const rawPos = meta[2];
    const pos = WN_POS[rawPos] || canonicalPos(rawPos) || 'definition';
    const wCnt = parseInt(meta[3], 16);
    if (!Number.isFinite(wCnt) || wCnt < 1) continue;

    // Collect words and any (a)/(p)/(ip) adjective syntactic marker before skipping pointers to read verb frames.
    const wordEntries: Array<{ lemma: string; wordNum: number; adjSyntax?: string }> = [];
    let i = 4;
    for (let w = 0; w < wCnt && i < meta.length; w++) {
      const token = meta[i] || '';
      const marker = rawPos === 'a' || rawPos === 's' ? /\((a|p|ip)\)$/.exec(token)?.[1] : undefined;
      const lemma = token
        .replace(/_/g, ' ')
        .replace(/\([^)]*\)$/, '')
        .trim();
      i += 2;
      if (lemma && lemma.length <= 80) {
        wordEntries.push({ lemma, wordNum: w + 1, adjSyntax: marker ? WN_ADJ_SYNTAX[marker] : undefined });
      }
    }

    const frames: Array<[number, number]> = [];
    if (rawPos === 'v' && i < meta.length) {
      const pCnt = parseInt(meta[i], 10);
      if (Number.isFinite(pCnt) && pCnt >= 0) {
        i += 1 + pCnt * 4;
        if (i < meta.length) {
          const fCnt = parseInt(meta[i], 10);
          i += 1;
          for (let k = 0; k < fCnt && i + 2 < meta.length; k++, i += 3) {
            if (meta[i] !== '+') break;
            frames.push([parseInt(meta[i + 1], 10), parseInt(meta[i + 2], 16)]);
          }
        }
      }
    }

    for (const w of wordEntries) {
      const key = `${w.lemma.toLowerCase()}|${pos}|${gloss}`;
      if (seen.has(key)) continue;
      seen.add(key);
      const grammar: string[] = [];
      if (w.adjSyntax) grammar.push(w.adjSyntax);
      if (rawPos === 'v' && frames.length) {
        let hasT = false;
        let hasI = false;
        for (const [fNum, wNum] of frames) {
          if (wNum !== 0 && wNum !== w.wordNum) continue;
          if (WN_TRANSITIVE_FRAMES.has(fNum)) hasT = true;
          if (WN_INTRANSITIVE_FRAMES.has(fNum)) hasI = true;
        }
        if (hasT) grammar.push('transitive');
        if (hasI) grammar.push('intransitive');
      }
      out.push({
        headword: w.lemma,
        language: 'en',
        pos,
        definition: gloss,
        ...(grammar.length ? { extra: { grammar } } : {}),
      });
    }
  }
  return out;
}

/**
 * GNU GCIDE (Webster 1913) SGML short entities (`<eum/` -> `ë`, `<ae/` -> `æ`,
 * `<ldquo/` -> `“`, `<frac12/` -> `½`, Greek letters, zodiac signs, etc.).
 * These omit the closing `>`, so they must be decoded before `<[^>]+>` tag stripping.
 */
const GCIDE_ENTITIES: Record<string, string> = {
  // Latin ligatures, archaic letters, and diacritics
  ae: 'æ', AE: 'Æ', oe: 'œ', OE: 'Œ',
  edh: 'ð', Edh: 'Ð', yogh: 'ȝ', Yogh: 'Ȝ', thorn: 'þ', Thorn: 'Þ',
  aum: 'ä', Aum: 'Ä', eum: 'ë', Eum: 'Ë', ium: 'ï', Ium: 'Ï',
  oum: 'ö', Oum: 'Ö', uum: 'ü', Uum: 'Ü', yum: 'ÿ',
  aacute: 'á', Aacute: 'Á', eacute: 'é', Eacute: 'É', iacute: 'í', Iacute: 'Í',
  oacute: 'ó', Oacute: 'Ó', uacute: 'ú', Uacute: 'Ú', yacute: 'ý', Yacute: 'Ý',
  aac: 'á', eac: 'é', iac: 'í', oac: 'ó', uac: 'ú',
  agrave: 'à', Agrave: 'À', egrave: 'è', Egrave: 'È', igrave: 'ì', Igrave: 'Ì',
  ograve: 'ò', Ograve: 'Ò', ugrave: 'ù', Ugrave: 'Ù',
  agr: 'à', egr: 'è', igr: 'ì', ogr: 'ò', ugr: 'ù',
  acir: 'â', Acir: 'Â', ecir: 'ê', Ecir: 'Ê', icir: 'î', Icir: 'Î',
  ocir: 'ô', Ocir: 'Ô', ucir: 'û', Ucir: 'Û',
  amac: 'ā', Amac: 'Ā', emac: 'ē', Emac: 'Ē', imac: 'ī', Imac: 'Ī',
  omac: 'ō', Omac: 'Ō', umac: 'ū', Umac: 'Ū',
  acr: 'ă', ecr: 'ĕ', icr: 'ĭ', ocr: 'ŏ', ucr: 'ŭ', cre: '˘',
  ntil: 'ñ', Ntil: 'Ñ', atil: 'ã', otil: 'õ',
  cced: 'ç', Cced: 'Ç',
  ait: 'a',
  // Punctuation, math, music, editorial, and astronomy symbols
  ldquo: '“', rdquo: '”', lsquo: '‘', rsquo: '’',
  mdash: '—', ndash: '–', prime: '′',
  deg: '°', sect: '§', para: '¶', pound: '£',
  divide: '÷', times: '×', plusmn: '±', root: '√',
  flat: '♭', sharp: '♯', natural: '♮',
  dele: '₰', '8star': '✳',
  // Fractions
  frac12: '½', frac14: '¼', frac34: '¾',
  frac13: '⅓', frac23: '⅔',
  frac15: '⅕', frac25: '⅖', frac35: '⅗', frac45: '⅘',
  frac16: '⅙', frac56: '⅚',
  frac18: '⅛', frac38: '⅜', frac58: '⅝', frac78: '⅞',
  // Greek alphabet
  alpha: 'α', ALPHA: 'Α', beta: 'β', BETA: 'Β', gamma: 'γ', GAMMA: 'Γ',
  delta: 'δ', DELTA: 'Δ', epsilon: 'ε', EPSILON: 'Ε', zeta: 'ζ', ZETA: 'Ζ',
  eta: 'η', ETA: 'Η', theta: 'θ', THETA: 'Θ', iota: 'ι', IOTA: 'Ι',
  kappa: 'κ', KAPPA: 'Κ', lambda: 'λ', LAMBDA: 'Λ', mu: 'μ', MU: 'Μ',
  nu: 'ν', NU: 'Ν', xi: 'ξ', XI: 'Ξ', omicron: 'ο', OMICRON: 'Ο',
  pi: 'π', PI: 'Π', rho: 'ρ', RHO: 'Ρ',
  sigma: 'σ', SIGMA: 'Σ', sigmat: 'ς',
  tau: 'τ', TAU: 'Τ', upsilon: 'υ', UPSILON: 'Υ', phi: 'φ', PHI: 'Φ',
  chi: 'χ', CHI: 'Χ', psi: 'ψ', PSI: 'Ψ', omega: 'ω', OMEGA: 'Ω',
  // Zodiac signs
  Aries: '♈', Taurus: '♉', Gemini: '♊', Cancer: '♋',
  Leo: '♌', Virgo: '♍', Libra: '♎', Scorpio: '♏',
  Sagittarius: '♐', Capricorn: '♑', Aquarius: '♒', Pisces: '♓',
};

/** Decode GNU GCIDE `<entity/` short codes into Unicode characters. */
export function decodeGcideEntities(s: string): string {
  if (!s || !s.includes('<')) return s;
  return s.replace(/<([a-zA-Z0-9]+)\//g, (full, code: string) => {
    if (code.toLowerCase() === 'br' || code.toLowerCase() === 'hr') return full;
    const hit = GCIDE_ENTITIES[code];
    if (hit) return hit;
    const fx = /^frac(\d+)x(\d+)$/.exec(code);
    if (fx) return `${fx[1]}/${fx[2]}`;
    const f2 = /^frac(\d)(\d)$/.exec(code);
    if (f2) return `${f2[1]}/${f2[2]}`;
    return full;
  });
}

function decodeLiteEntities(s: string): string {
  return s
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#(\d+);/g, (_, n) => String.fromCharCode(Number(n)))
    .replace(/&#x([0-9a-fA-F]+);/g, (_, h) => String.fromCharCode(parseInt(h, 16)));
}

function stripMarkup(s: string): string {
  return decodeLiteEntities(
    decodeGcideEntities(s)
      .replace(/<br\s*\//gi, ' ')
      .replace(/<[^>]+>/g, ' ')
      .replace(/\s+/g, ' ')
      .trim(),
  );
}

function cleanGcideHeadword(raw: string): string {
  return stripMarkup(raw)
    .replace(/[*`"']/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

const GCIDE_LABEL_MAP: Record<string, string> = {
  obs: 'obsolete',
  'obs. r': 'obsolete',
  'obs. rare': 'obsolete',
  archaic: 'archaic',
  arch: 'archaic',
  rare: 'rare',
  r: 'rare',
  colloq: 'colloquial',
  slang: 'slang',
  poet: 'poetic',
  poetic: 'poetic',
  lit: 'literary',
  fig: 'figurative',
  dial: 'dialectal',
  prov: 'provincial',
  scot: 'Scotland',
  'u. s': 'US',
  'u.s': 'US',
  eng: 'UK',
  bot: 'botany',
  zool: 'zoology',
  med: 'medicine',
  law: 'law',
  naut: 'nautical',
  mil: 'military',
  her: 'heraldry',
  chem: 'chemistry',
  math: 'mathematics',
  mus: 'music',
  geol: 'geology',
  anat: 'anatomy',
  astron: 'astronomy',
  mining: 'mining',
  print: 'printing',
  gram: 'grammar',
  rhet: 'rhetoric',
  eccl: 'ecclesiastical',
  theol: 'theology',
  phys: 'physics',
  elec: 'electricity',
  mech: 'mechanics',
  com: 'commerce',
  fin: 'finance',
  fort: 'fortification',
  fencing: 'fencing',
  paint: 'painting',
  sculp: 'sculpture',
  pharm: 'pharmacy',
  surg: 'surgery',
  pathol: 'pathology',
  physiol: 'physiology',
  opt: 'optics',
  geom: 'geometry',
  alg: 'algebra',
  logic: 'logic',
  myth: 'mythology',
  antiq: 'antiquities',
  bib: 'biblical',
  games: 'games',
  cards: 'card games',
  chess: 'chess',
  humorous: 'humorous',
  jocular: 'humorous',
  vulg: 'vulgar',
  low: 'vulgar',
  cant: 'slang',
};

function normalizeGcideLabel(raw: string, kind: 'fld' | 'mark'): string[] {
  const cleaned = stripMarkup(raw).replace(/^[([\s]+|[)\]\s]+$/g, '').trim();
  if (!cleaned) return [];
  const out: string[] = [];
  for (const part of cleaned.split(/\s*(?:&|;|,)\s*/)) {
    const t = part.trim();
    if (!t) continue;
    const key = t.toLowerCase().replace(/\.$/, '').trim();
    if (kind === 'fld' && key === 'arch') {
      pushUnique(out, 'architecture');
      continue;
    }
    const mapped = GCIDE_LABEL_MAP[key];
    if (mapped) pushUnique(out, mapped);
    else if (t.length <= 32) pushUnique(out, t.replace(/\.$/, ''));
  }
  return out;
}

function gcideGrammarFromPos(posText: string): string[] {
  const out: string[] = [];
  if (/\bv\.\s*(?:t\.\s*(?:&|and)\s*i\.|i\.\s*(?:&|and)\s*t\.)/i.test(posText)) {
    out.push('transitive', 'intransitive');
  } else {
    if (/\bv\.\s*t\.?/i.test(posText)) out.push('transitive');
    if (/\bv\.\s*i\.?/i.test(posText)) out.push('intransitive');
  }
  if (/\b(?:n\.\s*pl|pl\.\s*n)\.?/i.test(posText)) out.push('plural');
  return out;
}

const GCIDE_STUB_RE =
  /^(?:(?:(?:a|n|v|adv|imp|pret|pres|pl|compar|superl|p\.\s*p|p\.\s*pr|pr\.\s*p|vb\.\s*n|3d\s+pers\.?\s+sing\.?(?:\s+pres)?)\.(?:\s*(?:&|and|or|,)\s*(?:a|n|v|adv|imp|pret|pres|pl|compar|superl|p\.\s*p|p\.\s*pr|pr\.\s*p|vb\.\s*n)\.)*)\s+(?:of|from)\s+|(?:Same as|See(?:\s+also)?|Cf\.?)\s+[\p{L}\s',.-]{1,60}\.?$)/iu;

/**
 * GNU GCIDE CIDE.* SGML (almost-XML). Entries are `<p>` blocks with `<ent>`/`<hw>`/`<def>`.
 * Preserves verb transitivity from `<pos>`, domain/status tags from `<fld>` and `<mark>`,
 * and skips pure grammatical cross-reference stubs.
 */
export function parseGcideCide(content: string): ParsedOfflineEntry[] {
  const out: ParsedOfflineEntry[] = [];
  const seen = new Set<string>();
  const blocks = content.split(/<p(?:\s[^>]*)?>/i);
  for (const block of blocks) {
    const body = block.split(/<\/p>/i)[0] || block;
    if (!/<hw[\s>]|<ent[\s>]/i.test(body) || !/<def[\s>]/i.test(body)) continue;
    const ent = (body.match(/<ent>([\s\S]*?)<\/ent>/i) || [])[1];
    const hw = (body.match(/<hw>([\s\S]*?)<\/hw>/i) || [])[1];
    const headword = cleanGcideHeadword(ent || hw || '');
    if (!headword || headword.length > 80) continue;
    const posRaw = (body.match(/<pos>([\s\S]*?)<\/pos>/i) || [])[1];
    const posClean = posRaw ? stripMarkup(posRaw) : '';
    const pos = posClean ? canonicalPos(posClean) : 'definition';
    const grammar = posClean ? gcideGrammarFromPos(posClean) : [];

    // Header-level <fld>/<mark> standing before the first <def> apply to the whole block.
    const firstDefAt = body.search(/<def[\s>]/i);
    const headerPart = firstDefAt > 0 ? body.slice(0, firstDefAt) : '';
    const blockLabels: string[] = [];
    for (const fm of headerPart.matchAll(/<(fld|mark)\b[^>]*>([\s\S]*?)<\/\1>/gi)) {
      for (const lbl of normalizeGcideLabel(fm[2], fm[1].toLowerCase() as 'fld' | 'mark')) {
        pushUnique(blockLabels, lbl);
      }
    }

    const defs: string[] = [];
    const labels = [...blockLabels];
    const defRe = /<def\b[^>]*>([\s\S]*?)<\/def>/gi;
    let m: RegExpExecArray | null;
    while ((m = defRe.exec(body))) {
      const defRaw = m[1];
      const defLabels: string[] = [];
      const withoutTags = defRaw.replace(/<(fld|mark)\b[^>]*>([\s\S]*?)<\/\1>/gi, (_full, tag: string, inner: string) => {
        for (const lbl of normalizeGcideLabel(inner, tag.toLowerCase() as 'fld' | 'mark')) {
          pushUnique(defLabels, lbl);
          pushUnique(labels, lbl);
        }
        return ' ';
      });
      const text = stripMarkup(withoutTags);
      if (!text || GCIDE_STUB_RE.test(text)) continue;
      defs.push(defLabels.length ? `(${defLabels.join(', ')}) ${text}` : text);
    }
    if (!defs.length) continue;

    // Prefix block-level tags (transitivity / header <fld>/<mark>) only if not already prefixed.
    const leadTags = [...grammar, ...blockLabels];
    const joined = defs.join('; ');
    const definition = leadTags.length && !/^\(/.test(joined) ? `(${leadTags.join(', ')}) ${joined}` : joined;
    const key = `${headword.toLowerCase()}|${pos}|${definition.slice(0, 180)}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const extra =
      grammar.length || labels.length
        ? { ...(grammar.length ? { grammar } : {}), ...(labels.length ? { labels } : {}) }
        : undefined;
    out.push({ headword, language: 'en', pos, definition, ...(extra ? { extra } : {}) });
  }
  return out;
}

const TEI_GENDER: Record<string, string> = {
  m: 'masculine',
  masc: 'masculine',
  masculine: 'masculine',
  f: 'feminine',
  fem: 'feminine',
  feminine: 'feminine',
  n: 'neuter',
  neut: 'neuter',
  neuter: 'neuter',
  c: 'common gender',
};

const TEI_SUBC: Record<string, string> = {
  vt: 'transitive',
  tr: 'transitive',
  transitive: 'transitive',
  vi: 'intransitive',
  intr: 'intransitive',
  intransitive: 'intransitive',
  refl: 'reflexive',
  reflexive: 'reflexive',
  pl: 'plural',
  plural: 'plural',
};

/** One FreeDict TEI `<entry>` body: `<orth>` headwords, `<cit type="trans"><quote>` glosses, and grammar/usage tags. */
export function parseFreedictTeiEntry(body: string, language = 'en', seen?: Set<string>): ParsedOfflineEntry[] {
  const out: ParsedOfflineEntry[] = [];
  const orths: string[] = [];
  const orthRe = /<orth\b[^>]*>([\s\S]*?)<\/orth>/gi;
  let om: RegExpExecArray | null;
  while ((om = orthRe.exec(body))) {
    const h = stripMarkup(om[1]);
    if (h && h.length <= 80) orths.push(h);
  }
  if (!orths.length) return out;
  const glosses: string[] = [];
  const quoteRe = /<cit\b[^>]*type="trans"[^>]*>[\s\S]*?<quote\b[^>]*>([\s\S]*?)<\/quote>/gi;
  let qm: RegExpExecArray | null;
  while ((qm = quoteRe.exec(body))) {
    const g = stripMarkup(qm[1]);
    if (g) glosses.push(g);
  }
  if (!glosses.length) {
    const senseRe = /<def\b[^>]*>([\s\S]*?)<\/def>/gi;
    let dm: RegExpExecArray | null;
    while ((dm = senseRe.exec(body))) {
      const g = stripMarkup(dm[1]);
      if (g) glosses.push(g);
    }
  }
  if (!glosses.length) return out;
  const definition = Array.from(new Set(glosses)).join('; ');
  const posRaw = (body.match(/<pos\b[^>]*>([\s\S]*?)<\/pos>/i) || [])[1];
  const posText = posRaw ? stripMarkup(posRaw) : '';
  const pos = posText ? canonicalPos(posText) : 'translation';

  const grammar: string[] = [];
  const labels: string[] = [];
  if (posText) {
    const mappedPosSubc = TEI_SUBC[posText.toLowerCase().replace(/\./g, '').replace(/\s+/g, '')];
    if (mappedPosSubc) pushUnique(grammar, mappedPosSubc);
  }
  for (const gm of body.matchAll(/<gen\b[^>]*>([\s\S]*?)<\/gen>/gi)) {
    const g = TEI_GENDER[stripMarkup(gm[1]).toLowerCase()];
    if (g) pushUnique(grammar, g);
  }
  for (const sm of body.matchAll(/<(?:subc|number)\b[^>]*>([\s\S]*?)<\/(?:subc|number)>/gi)) {
    const v = TEI_SUBC[stripMarkup(sm[1]).toLowerCase().replace(/\./g, '')];
    if (v) pushUnique(grammar, v);
  }
  for (const grm of body.matchAll(/<gram\b[^>]*type="(?:gen|subc|num)"[^>]*>([\s\S]*?)<\/gram>/gi)) {
    const raw = stripMarkup(grm[1]).toLowerCase().replace(/\./g, '');
    const v = TEI_GENDER[raw] || TEI_SUBC[raw];
    if (v) pushUnique(grammar, v);
  }
  for (const um of body.matchAll(/<usg\b[^>]*>([\s\S]*?)<\/usg>/gi)) {
    const u = stripMarkup(um[1]);
    if (u && u.length <= 40) pushUnique(labels, u);
  }
  const extra =
    grammar.length || labels.length
      ? { ...(grammar.length ? { grammar } : {}), ...(labels.length ? { labels } : {}) }
      : undefined;

  for (const headword of Array.from(new Set(orths))) {
    const key = `${headword.toLowerCase()}|${definition}`;
    if (seen) {
      if (seen.has(key)) continue;
      seen.add(key);
    }
    out.push({ headword, language, pos, definition, ...(extra ? { extra } : {}) });
  }
  return out;
}

/**
 * FreeDict TEI in either direction. `language` is the headword language: `en` for
 * eng-zho, `de` for deu-eng, and so on.
 */
export function parseFreedictTei(content: string, language = 'en'): ParsedOfflineEntry[] {
  const out: ParsedOfflineEntry[] = [];
  const seen = new Set<string>();
  const entryRe = /<entry\b[^>]*>([\s\S]*?)<\/entry>/gi;
  let em: RegExpExecArray | null;
  while ((em = entryRe.exec(content))) {
    for (const row of parseFreedictTeiEntry(em[1], language, seen)) out.push(row);
  }
  return out;
}

/**
 * Takes TEI text in pieces (lines from a file stream) and hands out parsed rows as
 * each `</entry>` closes, so the 450 MB German file never sits in memory at once.
 */
export class FreedictTeiStream {
  private buf = '';
  private seen = new Set<string>();
  constructor(private language: string, private onRows: (rows: ParsedOfflineEntry[]) => void) {}

  push(chunk: string): void {
    this.buf += chunk;
    for (;;) {
      const open = this.buf.search(/<entry\b/i);
      if (open < 0) {
        // Keep a tail in case "<entry" is split across chunks.
        if (this.buf.length > 16) this.buf = this.buf.slice(-16);
        return;
      }
      const close = this.buf.indexOf('</entry>', open);
      if (close < 0) {
        if (open > 0) this.buf = this.buf.slice(open);
        return;
      }
      const inner = this.buf.slice(this.buf.indexOf('>', open) + 1, close);
      this.buf = this.buf.slice(close + 8);
      const rows = parseFreedictTeiEntry(inner, this.language, this.seen);
      if (rows.length) this.onRows(rows);
    }
  }
}

/** CC-CEDICT line: `傳統 传统 [chuan2 tong3] /tradition/traditional/`. */
export function parseCedictLine(line: string): ParsedOfflineEntry[] {
  if (!line || line.startsWith('#')) return [];
  const m = line.match(/^(\S+)\s+(\S+)\s+\[([^\]]*)\]\s+\/(.+)\/\s*$/);
  if (!m) return [];
  const [, traditional, simplified, pinyin, body] = m;
  const defs = body
    .split('/')
    .map((d) => d.trim())
    .filter(Boolean);
  const definition = `[${pinyin}] ${defs.join('; ')}`;
  return Array.from(new Set([simplified, traditional])).map((head) => ({
    headword: head,
    language: 'zh',
    definition,
    extra: { traditional, simplified, pinyin },
  }));
}

export function parseCedict(text: string): ParsedOfflineEntry[] {
  const out: ParsedOfflineEntry[] = [];
  for (const line of text.split(/\r?\n/)) for (const row of parseCedictLine(line)) out.push(row);
  return out;
}

const JMDICT_POS: Array<[RegExp, string]> = [
  [/^(v1|v5|v2|v4|vk|vs|vz|vn|vr|vt|vi|v-unspec|aux-v|cop)/, 'verb'],
  [/^adj-/, 'adjective'],
  [/^adv/, 'adverb'],
  [/^pn$/, 'pronoun'],
  [/^n/, 'noun'],
  [/^exp$/, 'phrase'],
  [/^int$/, 'interjection'],
  [/^conj$/, 'conjunction'],
  [/^prt$/, 'particle'],
  [/^ctr$/, 'counter'],
  [/^suf$/, 'suffix'],
  [/^pref$/, 'prefix'],
  [/^num$/, 'numeral'],
  [/^aux/, 'auxiliary'],
];

const JMDICT_MISC: Record<string, string> = {
  arch: 'archaic',
  obs: 'obsolete',
  dated: 'dated',
  rare: 'rare',
  col: 'colloquial',
  sl: 'slang',
  vulg: 'vulgar',
  derog: 'derogatory',
  form: 'formal',
  hum: 'humble',
  hon: 'honorific',
  pol: 'polite',
  joc: 'humorous',
  poet: 'poetic',
  sens: 'sensitive',
  chn: 'childish',
  litf: 'literary',
  hist: 'historical',
  on_mim: 'onomatopoeic',
  'on-mim': 'onomatopoeic',
  fam: 'familiar',
  fem: 'feminine',
  male: 'masculine',
};

const JMDICT_FIELD: Record<string, string> = {
  comp: 'computing',
  law: 'law',
  med: 'medicine',
  math: 'mathematics',
  food: 'food',
  music: 'music',
  ling: 'linguistics',
  bot: 'botany',
  zool: 'zoology',
  chem: 'chemistry',
  physics: 'physics',
  econ: 'economics',
  finc: 'finance',
  bus: 'business',
  mil: 'military',
  sports: 'sports',
  archit: 'architecture',
  astron: 'astronomy',
  geol: 'geology',
  anat: 'anatomy',
  biol: 'biology',
  art: 'art',
  baseb: 'baseball',
  buddh: 'Buddhism',
  shinto: 'Shinto',
  christn: 'Christianity',
  electr: 'electronics',
  engr: 'engineering',
  geogr: 'geography',
  geom: 'geometry',
  gramm: 'grammar',
  internet: 'internet',
  logic: 'logic',
  mahj: 'mahjong',
  manga: 'manga',
  met: 'meteorology',
  pharm: 'pharmacology',
  phil: 'philosophy',
  photo: 'photography',
  print: 'printing',
  psych: 'psychology',
  rail: 'rail',
  shogi: 'shogi',
  stat: 'statistics',
  sumo: 'sumo',
  telec: 'telecommunications',
  vidg: 'video games',
};

const JMDICT_DIALECT: Record<string, string> = {
  ksb: 'Kansai',
  ktb: 'Kyoto',
  osb: 'Osaka',
  kyb: 'Kyoto',
  tsb: 'Tosa',
  thb: 'Tohoku',
  hob: 'Hokkaido',
  kyu: 'Kyushu',
  nab: 'Nagano',
  rkb: 'Ryukyuan',
  tsug: 'Tsugaru',
};

function jmdictPos(codes: unknown): string | null {
  for (const code of Array.isArray(codes) ? codes : []) {
    for (const [re, pos] of JMDICT_POS) if (re.test(String(code))) return pos;
  }
  return null;
}

/**
 * One word object from jmdict-simplified (`jmdict-eng-*.json` holds one word per
 * line inside `"words": [...]`). Senses that share a part of speech become one row
 * per spelling; kanji spellings carry their reading in brackets, as CC-CEDICT rows do.
 * Preserves vt/vi transitivity and JMdict field/misc/dialect metadata in `extra`.
 */
export function parseJmdictWord(word: any): ParsedOfflineEntry[] {
  const kanji: Array<{ text: string }> = Array.isArray(word?.kanji) ? word.kanji : [];
  const kana: Array<{ text: string; appliesToKanji?: string[] }> = Array.isArray(word?.kana) ? word.kana : [];
  const groups: Array<{ pos: string; glosses: string[]; grammar: string[]; labels: string[] }> = [];
  let pos = 'unknown';
  for (const sense of Array.isArray(word?.sense) ? word.sense : []) {
    const posCodes: string[] = Array.isArray(sense?.partOfSpeech) ? sense.partOfSpeech.map(String) : [];
    const p = jmdictPos(posCodes);
    if (p) pos = p;
    const glosses = (Array.isArray(sense?.gloss) ? sense.gloss : [])
      .filter((g: any) => !g?.lang || g.lang === 'eng')
      .map((g: any) => String(g?.text || '').trim())
      .filter(Boolean);
    if (!glosses.length) continue;

    const grammar: string[] = [];
    const labels: string[] = [];
    for (const c of posCodes) {
      if (c === 'vt') pushUnique(grammar, 'transitive');
      else if (c === 'vi') pushUnique(grammar, 'intransitive');
      else if (c === 'aux-v') pushUnique(grammar, 'auxiliary');
    }
    for (const f of Array.isArray(sense?.field) ? sense.field : []) {
      const code = String(f || '').trim().toLowerCase();
      if (code) pushUnique(labels, JMDICT_FIELD[code] || code);
    }
    for (const d of Array.isArray(sense?.dialect) ? sense.dialect : []) {
      const code = String(d || '').trim().toLowerCase();
      if (code) pushUnique(labels, JMDICT_DIALECT[code] || code);
    }
    for (const m of Array.isArray(sense?.misc) ? sense.misc : []) {
      const code = String(m || '').trim().toLowerCase();
      if (code && JMDICT_MISC[code]) pushUnique(labels, JMDICT_MISC[code]);
    }

    const last = groups[groups.length - 1];
    if (last && last.pos === pos) {
      last.glosses.push(...glosses);
      for (const g of grammar) pushUnique(last.grammar, g);
      for (const l of labels) pushUnique(last.labels, l);
    } else {
      groups.push({ pos, glosses, grammar, labels });
    }
  }
  if (!groups.length) return [];
  const out: ParsedOfflineEntry[] = [];
  const readingFor = (k: string) =>
    (kana.find((r) => !r.appliesToKanji || r.appliesToKanji.includes('*') || r.appliesToKanji.includes(k)) || kana[0])?.text;
  for (const g of groups) {
    const gloss = Array.from(new Set(g.glosses)).join('; ');
    const extra =
      g.grammar.length || g.labels.length
        ? { ...(g.grammar.length ? { grammar: g.grammar } : {}), ...(g.labels.length ? { labels: g.labels } : {}) }
        : undefined;
    for (const k of kanji) {
      if (!k?.text) continue;
      const reading = readingFor(k.text);
      out.push({
        headword: k.text,
        language: 'ja',
        pos: g.pos,
        definition: reading ? `[${reading}] ${gloss}` : gloss,
        ...(extra ? { extra } : {}),
      });
    }
    for (const r of kana) {
      if (!r?.text) continue;
      out.push({
        headword: r.text,
        language: 'ja',
        pos: g.pos,
        definition: gloss,
        ...(extra ? { extra } : {}),
      });
    }
  }
  return out;
}

/** A line of the jmdict-simplified JSON; header and footer lines yield nothing. */
export function parseJmdictLine(line: string): ParsedOfflineEntry[] {
  const t = line.trim().replace(/,$/, '');
  if (!t.startsWith('{"id"')) return [];
  try {
    return parseJmdictWord(JSON.parse(t));
  } catch {
    return [];
  }
}

export function parseJmdictJson(text: string): ParsedOfflineEntry[] {
  const out: ParsedOfflineEntry[] = [];
  for (const line of text.split(/\r?\n/)) for (const row of parseJmdictLine(line)) out.push(row);
  return out;
}

/**
 * Kengdic (Korean–English `kengdic.tsv`): id, surface, hanja, gloss, level, created,
 * source. Rows for the same word are joined into one definition.
 */
export class KengdicCollector {
  private byWord = new Map<string, { surface: string; hanja: string; glosses: string[] }>();

  addLine(line: string): void {
    const cols = line.split('\t');
    if (cols.length < 4 || !/^\d+$/.test(cols[0])) return;
    const surface = cols[1].replace(/\s+/g, ' ').trim();
    const hanja = (cols[2] || '').trim();
    const gloss = (cols[3] || '')
      .replace(/\s+/g, ' ')
      .replace(/^\(\s*(?=[^)]*$)/, '')
      .trim();
    if (!surface || !gloss || surface.length > 80) return;
    const key = `${surface}\u0000${hanja}`;
    const hit = this.byWord.get(key);
    if (hit) {
      if (!hit.glosses.some((g) => g.toLowerCase() === gloss.toLowerCase())) hit.glosses.push(gloss);
    } else {
      this.byWord.set(key, { surface, hanja, glosses: [gloss] });
    }
  }

  entries(): ParsedOfflineEntry[] {
    const out: ParsedOfflineEntry[] = [];
    for (const w of this.byWord.values()) {
      const gloss = w.glosses.join('; ');
      out.push({
        headword: w.surface,
        language: 'ko',
        definition: w.hanja ? `[${w.hanja}] ${gloss}` : gloss,
        extra: w.hanja ? { hanja: w.hanja } : undefined,
      });
    }
    return out;
  }
}

export function parseKengdicTsv(text: string): ParsedOfflineEntry[] {
  const c = new KengdicCollector();
  for (const line of text.split(/\r?\n/)) c.addLine(line);
  return c.entries();
}
