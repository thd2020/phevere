/**
 * IPA helpers: clean glyphs, split US/UK from Free Dictionary + Wiktionary.
 */

export type AccentTag = 'us' | 'uk' | 'other';

export interface Pronunciation {
  ipa: string;
  accent?: AccentTag;
  source?: string;
  /** Recorded clip when the source sent one (Free Dictionary Google MP3s). */
  audioUrl?: string;
}

export interface PronunciationVariant {
  /** Varying portion rendered inside the interactive inline switcher (e.g. "sən", "zən"). */
  segment: string;
  /** Full expanded IPA spoken when this variant is selected (e.g. "baɪˈpɑɹ.tə.sən"). */
  ipa: string;
  audioUrl?: string;
}

export interface PronunciationChip {
  accent: AccentTag;
  /** Default full IPA shown and spoken initially. */
  ipa: string;
  /** Static shared stem before the variant slot (empty for plain chips). */
  prefix: string;
  /** Static shared stem after the variant slot (empty for plain chips). */
  suffix: string;
  /** 1 entry for a plain chip; 2+ entries for a dynamic inline variant switcher chip. */
  variants: PronunciationVariant[];
}

const IPA_LETTER = /[ˈˌəɚɝɨʉɪɛæɑɒɔʊʌɐɜɵɘʔθðʃʒŋː‿.ᵻᵿãẽĩõũɡɹɾɫʁʏœøɲɥçχβɣʎʋʐʂɕʑʲʰʷ͡¹²³⁴⁵˥˦˧˨˩]/;

const PARTIAL_HYPHEN_RE = /^[-–‑]|[-–‑]$/;

export function isPartialIpa(ipa?: string): boolean {
  const s = String(ipa || '').trim();
  return s.length >= 2 && PARTIAL_HYPHEN_RE.test(s);
}

interface IpaToken {
  raw: string;
  start: number;
  end: number;
  kind: 'C' | 'V' | 'S' | 'B' | 'O';
  norm: string;
}

const IPA_VOWEL_CHAR = /[aeiouyæɑɒɔəɚɛɜɝɪʊʌɐɜɵɘʉɨøœɤɯᵻᵿ]/;
const IPA_TOKEN_RE =
  /\([^)]+\)|\.|[ˈˌ]|t[͡‿]?ʃ|d[͡‿]?ʒ|t[͡‿]?s|d[͡‿]?z|.\u0361.|(?:aɪ|aʊ|eɪ|oʊ|ɔɪ|əʊ|ɪə|ɛə|ʊə|əɹ|ɜɹ)[ːˑ]?|[aeiouyæɑɒɔəɚɛɜɝɪʊʌɐɜɵɘʉɨøœɤɯᵻᵿ][ːˑ̯̃]*|[^\s.ˈˌ()ːˑ][ʰʷʲ̩̯̃ːˑ]?/gu;

function normalizeIpaPhone(raw: string): string {
  return raw
    .replace(/[ːˑ̯̃ʰʷʲ̩͡‿]/g, '')
    .replace(/r/g, 'ɹ')
    .replace(/g/g, 'ɡ')
    .replace(/əɹ/g, 'ɚ')
    .replace(/ɜɹ/g, 'ɝ');
}

function tokenizeIpa(ipa: string): IpaToken[] {
  const out: IpaToken[] = [];
  IPA_TOKEN_RE.lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = IPA_TOKEN_RE.exec(ipa))) {
    const raw = m[0];
    let kind: IpaToken['kind'] = 'C';
    if (raw.startsWith('(')) kind = 'O';
    else if (raw === '.') kind = 'B';
    else if (raw === 'ˈ' || raw === 'ˌ') kind = 'S';
    else if (IPA_VOWEL_CHAR.test(raw[0])) kind = 'V';
    out.push({ raw, start: m.index, end: m.index + raw.length, kind, norm: normalizeIpaPhone(raw) });
  }
  return out;
}

const VOICING_GROUPS = ['sz', 'tdɾ', 'pb', 'kɡ', 'fv', 'θð', 'ʃʒ'];
const MANNER_GROUPS = ['mnŋ', 'lɫɹrɾ', 'jwh'];

function phoneSimilarity(a: IpaToken, b: IpaToken): number {
  if (a.kind === 'O' && b.kind === 'O') return a.norm === b.norm ? 4 : 2;
  if (a.kind === 'O' || b.kind === 'O') return 0;
  if (a.kind !== b.kind) return -5;
  if (a.norm === b.norm) return 4;
  if (a.kind === 'V') return 2.5;
  if ((a.norm === 'tʃ' && b.norm === 'dʒ') || (a.norm === 'dʒ' && b.norm === 'tʃ')) return 3;
  if ((a.norm === 'ts' && b.norm === 'dz') || (a.norm === 'dz' && b.norm === 'ts')) return 3;
  if (a.norm.length === 1 && b.norm.length === 1) {
    if (VOICING_GROUPS.some((g) => g.includes(a.norm) && g.includes(b.norm))) return 3;
    if (MANNER_GROUPS.some((g) => g.includes(a.norm) && g.includes(b.norm))) return 1;
  }
  return -1;
}

function alignPhoneticScore(a: IpaToken[], b: IpaToken[]): number {
  const n = a.length;
  const m = b.length;
  const dp: number[][] = Array.from({ length: n + 1 }, () => new Array<number>(m + 1).fill(0));
  for (let i = 1; i <= n; i++) dp[i][0] = dp[i - 1][0] + (a[i - 1].kind === 'O' ? -0.5 : -2);
  for (let j = 1; j <= m; j++) dp[0][j] = dp[0][j - 1] + (b[j - 1].kind === 'O' ? -0.5 : -2);
  for (let i = 1; i <= n; i++) {
    for (let j = 1; j <= m; j++) {
      const sub = dp[i - 1][j - 1] + phoneSimilarity(a[i - 1], b[j - 1]);
      const del = dp[i - 1][j] + (a[i - 1].kind === 'O' ? -0.5 : -2);
      const ins = dp[i][j - 1] + (b[j - 1].kind === 'O' ? -0.5 : -2);
      dp[i][j] = Math.max(sub, del, ins);
    }
  }
  return dp[n][m];
}

function phoneticOnly(tokens: IpaToken[]): IpaToken[] {
  return tokens.filter((t) => t.kind === 'C' || t.kind === 'V' || t.kind === 'O');
}

/**
 * Expand a Wiktionary partial IPA shorthand (`-zən`, `-məl`, `ˌɛ-`, `ˈpɹɛs-`, `-ma-`) against the
 * full IPA it modifies (`baɪˈpɑɹ.tə.sən` + `-zən` → `baɪˈpɑɹ.tə.zən`). Returns null if the partial
 * cannot be aligned reliably onto `base`.
 */
export function expandPartialIpa(base: string, partial: string): string | null {
  const b = String(base || '').trim();
  const p = String(partial || '').trim();
  if (!b || !p || isPartialIpa(b)) return null;
  const lead = /^[-–‑]/.test(p);
  const trail = /[-–‑]$/.test(p);
  if (!lead && !trail) return null;
  const frag = p.replace(/^[-–‑]+|[-–‑]+$/g, '').trim();
  if (!frag) return null;

  const baseToks = tokenizeIpa(b);
  const fragToks = tokenizeIpa(frag);
  const fragPhon = phoneticOnly(fragToks);
  const basePhon = phoneticOnly(baseToks);
  if (!fragPhon.length || !basePhon.length) return null;

  const joinClean = (left: string, mid: string, right: string): string =>
    `${left}${mid}${right}`.replace(/\.{2,}/g, '.').replace(/^\.+|\.+$/g, '').trim();

  // Trailing shorthand: `-zən` replaces the tail of `base`.
  if (lead && !trail) {
    let bestScore = -Infinity;
    let bestCut = -1;
    for (let i = 1; i < baseToks.length; i++) {
      if (baseToks[i].kind === 'B') continue;
      // Avoid leaving a dangling stress mark right before the cut.
      const leftStr = b.slice(0, baseToks[i].start);
      if (/[ˈˌ]$/.test(leftStr)) continue;
      const leftPhon = phoneticOnly(baseToks.slice(0, i));
      const rightPhon = phoneticOnly(baseToks.slice(i));
      if (!leftPhon.length || !rightPhon.length) continue;
      if (Math.abs(rightPhon.length - fragPhon.length) > 2) continue;
      const raw = alignPhoneticScore(rightPhon, fragPhon);
      const prev = baseToks[i - 1];
      const cur = baseToks[i];
      let bonus = 0;
      if (prev.kind === 'B' || cur.kind === 'S') bonus += 1.5;
      else if (cur.kind === 'C' && i + 1 < baseToks.length && baseToks[i + 1].kind === 'V') bonus += 0.6;
      // Extra preference when the fragment begins with the same stress class as the replaced span.
      if (fragToks[0]?.kind === 'S' && cur.kind === 'S') bonus += 1;
      const score = raw + bonus;
      if (score > bestScore) {
        bestScore = score;
        bestCut = baseToks[i].start;
      }
    }
    if (bestCut < 0 || bestScore < fragPhon.length * 1.2) return null;
    const candidate = joinClean(b.slice(0, bestCut), frag, '');
    return candidate && ipaKey(candidate) !== ipaKey(b) ? candidate : null;
  }

  // Leading shorthand: `ˌɛ-` or `ˈpɹɛs-` replaces the head of `base`.
  if (trail && !lead) {
    let bestScore = -Infinity;
    let bestCut = -1;
    for (let i = 1; i < baseToks.length; i++) {
      if (baseToks[i - 1].kind === 'B' || baseToks[i - 1].kind === 'S') continue;
      const leftPhon = phoneticOnly(baseToks.slice(0, i));
      const rightPhon = phoneticOnly(baseToks.slice(i));
      if (!leftPhon.length || !rightPhon.length) continue;
      if (Math.abs(leftPhon.length - fragPhon.length) > 2) continue;
      const raw = alignPhoneticScore(leftPhon, fragPhon);
      const cur = baseToks[i];
      let bonus = 0;
      if (cur.kind === 'B' || cur.kind === 'S') bonus += 1.5;
      else if (cur.kind === 'C' && i + 1 < baseToks.length && baseToks[i + 1].kind === 'V') bonus += 0.6;
      if (fragToks[0]?.kind === 'S' && baseToks[0]?.kind === 'S') bonus += 1;
      const score = raw + bonus;
      if (score > bestScore) {
        bestScore = score;
        bestCut = baseToks[i].start;
      }
    }
    if (bestCut < 0 || bestScore < fragPhon.length * 1.2) return null;
    const candidate = joinClean('', frag, b.slice(bestCut));
    return candidate && ipaKey(candidate) !== ipaKey(b) ? candidate : null;
  }

  // Medial shorthand: `-ma-` replaces an internal span of `base`.
  let bestScore = -Infinity;
  let bestStart = -1;
  let bestEnd = -1;
  for (let i = 1; i < baseToks.length - 1; i++) {
    if (baseToks[i].kind === 'B' || /[ˈˌ]$/.test(b.slice(0, baseToks[i].start))) continue;
    for (let j = i + 1; j < baseToks.length; j++) {
      if (baseToks[j - 1].kind === 'B' || baseToks[j - 1].kind === 'S') continue;
      const midPhon = phoneticOnly(baseToks.slice(i, j));
      if (!midPhon.length || Math.abs(midPhon.length - fragPhon.length) > 2) continue;
      const raw = alignPhoneticScore(midPhon, fragPhon);
      const bonus =
        (baseToks[i - 1].kind === 'B' || baseToks[i].kind === 'S' ? 1.5 : 0) +
        (baseToks[j].kind === 'B' || baseToks[j].kind === 'S' ? 1.5 : 0);
      if (raw + bonus > bestScore) {
        bestScore = raw + bonus;
        bestStart = baseToks[i].start;
        bestEnd = baseToks[j].start;
      }
    }
  }
  if (bestStart < 0 || bestScore < fragPhon.length * 1.5) return null;
  const candidate = joinClean(b.slice(0, bestStart), frag, b.slice(bestEnd));
  return candidate && ipaKey(candidate) !== ipaKey(b) ? candidate : null;
}

/** Expand cached or raw partial shorthands against full entries of the same accent (or any full entry). */
function resolvePartialPronunciations(list: Pronunciation[]): Pronunciation[] {
  const hasAnyFull = list.some((p) => p.ipa && !isPartialIpa(p.ipa));
  if (!hasAnyFull) return list; // Affix headword (e.g. "-ism"): keep its legitimate partial IPA.
  const lastFullByAccent = new Map<AccentTag, string>();
  let lastFullAny = '';
  const out: Pronunciation[] = [];
  for (const p of list) {
    if (!p.ipa) {
      out.push(p);
      continue;
    }
    const accent: AccentTag = p.accent === 'us' || p.accent === 'uk' ? p.accent : 'other';
    if (!isPartialIpa(p.ipa)) {
      lastFullByAccent.set(accent, p.ipa);
      lastFullAny = p.ipa;
      out.push(p);
      continue;
    }
    const base =
      lastFullByAccent.get(accent) ||
      list.find((x) => x.ipa && !isPartialIpa(x.ipa) && (x.accent || 'other') === accent)?.ipa ||
      lastFullAny ||
      list.find((x) => x.ipa && !isPartialIpa(x.ipa))?.ipa ||
      '';
    const expanded = base ? expandPartialIpa(base, p.ipa) : null;
    if (expanded) out.push({ ...p, ipa: expanded });
    // Drop unexpandable malformed partials when a full IPA already exists for this entry.
  }
  return out;
}

export function cleanIpa(raw?: string, trusted = false): string {
  if (!raw) return '';
  let s = String(raw).normalize('NFC').trim();
  // Wiktionary inline modifiers: `/ˈsʌnɪt/<q:obsolete><ref:{{R:…}}>` keeps only the IPA.
  s = s.replace(/<[\s\S]*$/, '').replace(/\{\{[\s\S]*$/, '').trim();
  s = s.replace(/\\/g, '/');
  const delimited = (s.startsWith('/') && s.endsWith('/')) || (s.startsWith('[') && s.endsWith(']'));
  s = s.replace(/^[/[\s]+/, '').replace(/[/\]\s]+$/, '');
  s = s.replace(/\s+/g, ' ').trim();
  if (s.length < 2) return '';
  // Usage notes sometimes land in IPA slots ("This word is often pronounced …").
  if (s.length > 48 || /[=☞<>{}|]/.test(s) || s.split(' ').length > 4) return '';
  if (!IPA_LETTER.test(s) && !/[ˈˌ]/.test(s)) {
    // Plain-Latin monosyllables (French /plas/, /tabl/, /lyn/, /bo/, Spanish /sol/, /pan/) carry
    // no stress marks or special IPA letters; accept them when explicitly delimited or from an IPA template.
    if ((delimited || trusted) && /^[a-z]{2,16}$/.test(s)) return s;
    return '';
  }
  return s;
}

function hintHasUs(h: string): boolean {
  return (
    /\b(us|ga|genam|america|general american|new england|new york|california|texas|midwest|mid-atlantic|inland north|pacific northwest|southern us|northern us)\b/.test(h) ||
    /[-_/]us[-_./]/.test(h) ||
    /(?:^|[-_/\s])us[-_.]/.test(h)
  );
}

function hintHasUk(h: string): boolean {
  const cleaned = h.replace(/\bnew\s+(?:england|south\s+wales)\b/g, '');
  return (
    /\b(uk|gb|rp|brit|received|england|scotland|scottish|wales|welsh|london|yorkshire|lancashire|northern ireland|ulster|manchester|liverpool|cockney|estuary)\b/.test(cleaned) ||
    /[-_/]uk[-_./]/.test(h) ||
    /[-_/]gb[-_./]/.test(h) ||
    /(?:^|[-_/\s])(?:uk|gb)[-_.]/.test(h)
  );
}

/** One IPA line may be tagged `a=RP,GA` — keep both, do not pick the first match. */
export function accentsFromHint(hint?: string): AccentTag[] {
  const h = (hint || '').toLowerCase();
  const out: AccentTag[] = [];
  if (hintHasUs(h)) out.push('us');
  if (hintHasUk(h)) out.push('uk');
  return out.length ? out : ['other'];
}

/** Protocol-relative `//ssl.gstatic.com/…` → https. Empty if not an http(s) URL. */
export function normalizePronunciationAudioUrl(raw?: string): string {
  if (!raw) return '';
  let s = String(raw).trim();
  if (!s) return '';
  if (s.startsWith('//')) s = `https:${s}`;
  if (!/^https?:\/\//i.test(s)) return '';
  return s;
}

export function parseFreeDictionaryPhonetics(data: {
  phonetic?: string;
  phonetics?: Array<{ text?: string; audio?: string }>;
}): Pronunciation[] {
  const out: Pronunciation[] = [];
  const seen = new Set<string>();
  const add = (text: string | undefined, hint: string, source = 'Free Dictionary API', audioUrl?: string) => {
    const ipa = cleanIpa(text);
    if (!ipa) return;
    for (const accent of accentsFromHint(hint)) {
      const key = `${accent}:${ipa}`;
      if (seen.has(key)) continue;
      seen.add(key);
      out.push({ ipa, accent, source, ...(audioUrl ? { audioUrl } : {}) });
    }
  };

  if (Array.isArray(data?.phonetics)) {
    for (const p of data.phonetics) {
      add(p?.text, `${p?.audio || ''} ${p?.text || ''}`, 'Free Dictionary API', normalizePronunciationAudioUrl(p?.audio));
    }
  }
  add(data?.phonetic, data?.phonetic || '');
  return out;
}

const WIKI_LANG_NAMES: Record<string, string[]> = {
  en: ['English'],
  fr: ['French'],
  it: ['Italian'],
  de: ['German'],
  es: ['Spanish'],
  pt: ['Portuguese'],
  ru: ['Russian'],
  ja: ['Japanese'],
  zh: ['Chinese', 'Mandarin'],
  ko: ['Korean'],
  nl: ['Dutch'],
  sv: ['Swedish'],
  da: ['Danish'],
  nb: ['Norwegian Bokmål', 'Norwegian'],
  nn: ['Norwegian Nynorsk', 'Norwegian'],
  no: ['Norwegian', 'Norwegian Bokmål'],
  fi: ['Finnish'],
  pl: ['Polish'],
  cs: ['Czech'],
  hu: ['Hungarian'],
  el: ['Greek'],
  tr: ['Turkish'],
  ar: ['Arabic'],
  he: ['Hebrew'],
  fa: ['Persian'],
  hi: ['Hindi'],
  th: ['Thai'],
  vi: ['Vietnamese'],
  id: ['Indonesian'],
  ms: ['Malay'],
  ca: ['Catalan'],
  ro: ['Romanian'],
  uk: ['Ukrainian'],
  bg: ['Bulgarian'],
  hr: ['Serbo-Croatian', 'Croatian'],
  sr: ['Serbo-Croatian', 'Serbian'],
  sh: ['Serbo-Croatian'],
  sl: ['Slovene', 'Slovenian'],
  sk: ['Slovak'],
  la: ['Latin'],
  eo: ['Esperanto'],
  mt: ['Maltese'],
  sw: ['Swahili'],
  ga: ['Irish'],
  cy: ['Welsh'],
  gl: ['Galician'],
  tl: ['Tagalog'],
  af: ['Afrikaans'],
  is: ['Icelandic'],
  et: ['Estonian'],
  lv: ['Latvian'],
  lt: ['Lithuanian'],
  sq: ['Albanian'],
};

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function sliceLanguageSection(wikitext: string, langCode: string, langName?: string): string | null {
  if (!wikitext) return null;
  const code = String(langCode || 'en').toLowerCase().split(/[-_]/)[0];
  const candidates: string[] = [];
  if (langName && langName.trim()) candidates.push(langName.trim());
  for (const n of WIKI_LANG_NAMES[code] || []) {
    if (!candidates.some((c) => c.toLowerCase() === n.toLowerCase())) candidates.push(n);
  }
  const hasTopLevelLang = /^==\s*[^=\n]+\s*==\s*$/m.test(wikitext);
  for (const name of candidates) {
    const m = new RegExp(`^==\\s*${escapeRegExp(name)}\\s*==\\s*$`, 'mi').exec(wikitext);
    if (m) {
      const after = wikitext.slice(m.index + m[0].length);
      const nextLang = after.search(/^==\s*[^=\n]+\s*==\s*$/m);
      return nextLang >= 0 ? after.slice(0, nextLang) : after;
    }
  }
  // French Wiktionary uses `== {{langue|fr}} ==` headings.
  const frHeading = new RegExp(`^==\\s*\\{\\{\\s*langue\\s*\\|\\s*${escapeRegExp(code)}\\s*\\}\\}\\s*==\\s*$`, 'mi').exec(wikitext);
  if (frHeading) {
    const after = wikitext.slice(frHeading.index + frHeading[0].length);
    const nextLang = after.search(/^==\s*[^=\n]+\s*==\s*$/m);
    return nextLang >= 0 ? after.slice(0, nextLang) : after;
  }
  // Pre-sliced English snippets (e.g. morpheme.ts) have no `==...==` wrapper; non-English pages
  // with `==...==` sections must not bleed another language's pronunciation.
  if (!hasTopLevelLang) return wikitext;
  return code === 'en' ? wikitext : null;
}

function extractPronBlocks(section: string): string[] {
  const pronBlocks: string[] = [];
  const pronRe = /^(={3,4})\s*Pronunciation(?:\s+\d+)?\s*\1\s*$/gim;
  let pm: RegExpExecArray | null;
  while ((pm = pronRe.exec(section))) {
    const level = pm[1].length;
    const bodyStart = pm.index + pm[0].length;
    const rest = section.slice(bodyStart);
    const nextHeading = new RegExp(`^={2,${level}}[^=\\n]`, 'm').exec(rest);
    pronBlocks.push(nextHeading ? rest.slice(0, nextHeading.index) : rest);
  }
  return pronBlocks;
}

function isLangIpaTemplate(args: string[], langCode: string): boolean {
  const code = String(langCode || 'en').toLowerCase().split(/[-_]/)[0];
  if (args.some((a) => a.toLowerCase() === code || new RegExp(`^lang\\s*=\\s*${escapeRegExp(code)}$`, 'i').test(a))) {
    return true;
  }
  // `{{IPA|/foo/}}` inside a language section with no explicit lang code belongs to that section.
  return args.length > 0 && (args[0].startsWith('/') || args[0].startsWith('['));
}

export function commonsFileUrl(fileName: string): string {
  const f = String(fileName || '')
    .replace(/^File:/i, '')
    .trim()
    .replace(/ /g, '_');
  if (!f) return '';
  return `https://commons.wikimedia.org/wiki/Special:FilePath/${encodeURIComponent(f)}`;
}

function parseWikiAudioTemplate(argsRaw: string, isEnglish = true): { url: string; accents: AccentTag[] } | null {
  const args = String(argsRaw || '')
    .split('|')
    .map((s) => s.trim())
    .filter(Boolean);
  let file = '';
  let hint = '';
  for (let idx = 0; idx < args.length; idx++) {
    const arg = args[idx];
    if (idx === 0 && /^[a-z]{2,3}(?:-[a-z0-9]{2,4})?$/i.test(arg)) continue;
    if (/^lang\s*=/i.test(arg)) continue;
    if (/^(a|aa|q|qq|text|ipa)\s*=/i.test(arg)) {
      hint += ` ${arg.split('=').slice(1).join('=')}`;
      continue;
    }
    if (/\.(ogg|oga|mp3|wav|flac|opus|webm)$/i.test(arg) || /^File:/i.test(arg)) {
      file = arg.replace(/^File:/i, '');
      continue;
    }
    hint += ` ${arg}`;
  }
  if (!file) return null;
  const url = commonsFileUrl(file);
  if (!url) return null;
  if (!isEnglish) return { url, accents: ['other'] };
  const fromName = file.replace(/[-_./]/g, ' ');
  let accents = accentsFromHint(`${hint} ${fromName}`);
  if (accents.length === 1 && accents[0] === 'other') {
    accents = accentsFromHint(fromName);
  }
  return { url, accents };
}

/** Pull {{IPA|…}} and {{audio|…}} from a language's Wiktionary Pronunciation section (defaults to English). */
export function extractIpaFromWikitext(wikitext: string, langCode = 'en', langName?: string): Pronunciation[] {
  if (!wikitext) return [];
  const code = String(langCode || 'en').toLowerCase().split(/[-_]/)[0];
  const isEnglish = code === 'en';
  const section = sliceLanguageSection(wikitext, code, langName);
  if (!section) return [];
  const pronBlocks = extractPronBlocks(section);
  const block = pronBlocks.length ? pronBlocks.join('\n') : section.slice(0, 4000);
  const lines = block.split('\n');
  const out: Pronunciation[] = [];
  const narrowOut: Pronunciation[] = [];
  const seen = new Set<string>();
  const narrowSeen = new Set<string>();

  const audioByAccent = new Map<AccentTag, string>();
  const recordAudio = (url: string, accents: AccentTag[]) => {
    if (!url) return;
    for (const accent of accents) {
      if (!audioByAccent.has(accent)) audioByAccent.set(accent, url);
    }
  };
  let lineAccents: AccentTag[] = ['other'];
  for (const line of lines) {
    // {{a|UK}} labels only the bullet it sits on; nested "**" lines inherit it.
    if (!/^\s*\*\*/.test(line)) lineAccents = ['other'];
    if (isEnglish) {
      const aLabel = line.match(/\{\{\s*a\s*\|([^}]+)\}\}/i);
      if (aLabel) lineAccents = accentsFromHint(aLabel[1]);
      const audioHint = line.match(/\{\{\s*audio\s*\|[^}]*\b(a|accent)\s*=\s*([^|}]+)/i);
      if (audioHint) lineAccents = accentsFromHint(audioHint[2]);
    }

    const audioRe = /\{\{\s*audio(?:-IPA)?\s*\|([^}]+)\}\}/gi;
    let am: RegExpExecArray | null;
    while ((am = audioRe.exec(line))) {
      const parsed = parseWikiAudioTemplate(am[1], isEnglish);
      if (parsed) recordAudio(parsed.url, parsed.accents);
    }
    // Inline `<audio:FILE.wav>` inside {{es-pr|...}} / {{it-pr|...}} and {{zh-pron|ma=FILE.ogg}}.
    if (!isEnglish) {
      const inlineAudioRe = /<audio:([^><|]+?\.(?:ogg|oga|mp3|wav|flac|opus|webm))/gi;
      let iam: RegExpExecArray | null;
      while ((iam = inlineAudioRe.exec(line))) {
        recordAudio(commonsFileUrl(iam[1]), ['other']);
      }
      const zhAudio = line.match(/\|\s*ma\s*=\s*([^|}\n]+?\.(?:ogg|oga|mp3|wav|flac|opus|webm))/i);
      if (zhAudio) recordAudio(commonsFileUrl(zhAudio[1]), ['other']);
    }

    const re = /\{\{\s*IPA\s*\|([^}]+)\}\}/gi;
    let m: RegExpExecArray | null;
    while ((m = re.exec(line))) {
      const args = m[1].split('|').map((x) => x.trim()).filter(Boolean);
      if (!isLangIpaTemplate(args, code)) continue;
      let accents: AccentTag[] = isEnglish ? lineAccents : ['other'];
      const ipas: Array<{ raw: string; narrow: boolean }> = [];
      for (let idx = 0; idx < args.length; idx++) {
        const arg = args[idx];
        if (arg.toLowerCase() === code) continue;
        if (/^(a|aa|qual|lang|audio)\s*=/i.test(arg)) {
          if (!isEnglish || /^lang\s*=/i.test(arg)) continue;
          const v = arg.split('=').slice(1).join('=');
          const tagged = accentsFromHint(v);
          if (!(tagged.length === 1 && tagged[0] === 'other')) accents = tagged;
        } else if (arg.includes('=')) {
          continue; // other named params (passage=, ref=, nocount=…) are prose, not IPA
        } else if (arg.startsWith('[')) {
          // English wants phonemic /…/; non-English sections (e.g. Danish [ˈsufi], Russian [prʲiˈvʲet])
          // often only provide narrow […] transcriptions, so keep them as a fallback when no /…/ exists.
          if (!isEnglish) ipas.push({ raw: arg, narrow: true });
        } else if (arg.startsWith('/') || IPA_LETTER.test(arg)) {
          ipas.push({ raw: arg, narrow: false });
        }
      }
      let lastFull = '';
      for (const { raw, narrow } of ipas) {
        let ipa = cleanIpa(raw);
        if (!ipa) continue;
        if (isPartialIpa(ipa)) {
          if (lastFull) {
            const expanded = expandPartialIpa(lastFull, ipa);
            if (!expanded) continue;
            ipa = expanded;
          }
        } else {
          lastFull = ipa;
        }
        const target = narrow ? narrowOut : out;
        const targetSeen = narrow ? narrowSeen : seen;
        for (const accent of accents) {
          const key = `${accent}:${ipa}`;
          if (targetSeen.has(key)) continue;
          targetSeen.add(key);
          target.push({ ipa, accent, source: 'Wiktionary' });
        }
      }
    }
  }
  const ipasOut = out.length ? out : narrowOut;
  // Non-English stubs sometimes cite their pronunciation inline in Etymology/Usage notes
  // (e.g. Italian bipartisan: `(though commonly pronounced: /biˈpar.ti.zan/)`).
  if (!isEnglish && !ipasOut.length) {
    const inlineM = section.match(/\bpronounced(?:\s+as)?\s*:?\s*\/([^/\n]{2,40})\//i);
    if (inlineM) {
      const ipa = cleanIpa(inlineM[1]);
      if (ipa) ipasOut.push({ ipa, accent: 'other', source: 'Wiktionary' });
    }
  }
  for (const p of ipasOut) {
    if (p.audioUrl) continue;
    // Never stamp an unlabelled ('other') audio clip onto an explicit US or UK transcription
    // (e.g. a Southern England / Australian WAV would otherwise land on the US chip too).
    const u =
      p.accent === 'uk' || p.accent === 'us'
        ? audioByAccent.get(p.accent)
        : audioByAccent.get('other');
    if (u) p.audioUrl = u;
  }
  for (const [accent, url] of audioByAccent) {
    if (ipasOut.some((p) => p.audioUrl === url)) continue;
    ipasOut.push({ ipa: '', accent, source: 'Wiktionary', audioUrl: url });
  }
  return ipasOut;
}

const AUTO_PRON_TEMPLATE_RE =
  /\{\{\s*(?:fr-IPA|it-pr|it-IPA|es-pr|es-IPA|pt-IPA|ru-IPA|de-IPA|ca-IPA|pl-pr|pl-IPA|nl-IPA|sv-IPA|da-IPA|ja-pron|ko-IPA|zh-pron|bg-pr|uk-IPA|cs-IPA|el-IPA|la-IPA|fi-p|tl-pr|ceb-IPA|bcl-IPA|cbk-IPA|gl-pr|ro-pron|hu-IPA|tr-IPA|vi-IPA|ar-IPA|he-IPA|hi-IPA|th-pron|eo-IPA|sl-IPA|sh-IPA|hr-IPA|sr-IPA|sk-IPA|lt-IPA|lv-IPA|et-IPA|is-IPA|no-IPA|nb-IPA|nn-IPA|ga-IPA|cy-IPA|gd-IPA|mt-IPA|sw-IPA|id-IPA|ms-IPA)\b/i;

/**
 * Find the first auto-generating Wiktionary pronunciation template (`{{it-pr|sùfi}}`, `{{fr-IPA}}`,
 * `{{es-pr}}`, `{{ru-IPA|приве́т}}`, `{{zh-pron|...}}`, etc.) in a non-English section so the caller
 * can expand just that template via MediaWiki `action=expandtemplates`.
 */
export function extractPronTemplateFromWikitext(wikitext: string, langCode: string, langName?: string): string | null {
  if (!wikitext) return null;
  const section = sliceLanguageSection(wikitext, langCode, langName);
  if (!section) return null;
  const blocks = extractPronBlocks(section);
  const scope = blocks.length ? blocks.join('\n') : section.slice(0, 3000);
  const m = AUTO_PRON_TEMPLATE_RE.exec(scope);
  if (!m) return null;
  // Walk balanced `{{ ... }}` so nested templates/params stay intact.
  let depth = 0;
  let i = m.index;
  while (i < scope.length - 1) {
    if (scope[i] === '{' && scope[i + 1] === '{') {
      depth += 1;
      i += 2;
      continue;
    }
    if (scope[i] === '}' && scope[i + 1] === '}') {
      depth -= 1;
      i += 2;
      if (depth === 0) return scope.slice(m.index, i).trim();
      continue;
    }
    i += 1;
  }
  return null;
}

/** Extract IPAs from the MediaWiki `action=expandtemplates` output of a pronunciation template. */
export function extractIpaFromExpandedWikitext(expanded: string): Pronunciation[] {
  if (!expanded) return [];
  const phonemic: Pronunciation[] = [];
  const narrow: Pronunciation[] = [];
  const seen = new Set<string>();
  const narrowSeen = new Set<string>();
  for (const line of String(expanded).split(/\r?\n/)) {
    // Skip Rhymes / Hyphenation / Homophones lines (`* Rhymes: -ufi`).
    if (/^\s*\*+\s*(?:rhymes|hyphenation|syllabification|homophones?)\b/i.test(line)) continue;
    const re = /<span\b[^>]*class="[^"]*\bIPA\b[^"]*"[^>]*>([\s\S]*?)<\/span>/gi;
    let m: RegExpExecArray | null;
    while ((m = re.exec(line))) {
      const text = m[1]
        .replace(/<[^>]+>/g, '')
        .replace(/&nbsp;|&#160;|&#32;/g, ' ')
        .replace(/&amp;/g, '&')
        .trim();
      if (!text) continue;
      // A single span can occasionally hold comma-separated variants `/foo/, /-bar/`.
      for (const piece of text.split(/\s*,\s*/)) {
        const trimmed = piece.trim();
        if (!trimmed) continue;
        const isNarrow = trimmed.startsWith('[');
        const ipa = cleanIpa(trimmed);
        if (!ipa || isPartialIpa(ipa)) continue;
        const target = isNarrow ? narrow : phonemic;
        const targetSeen = isNarrow ? narrowSeen : seen;
        if (targetSeen.has(ipa)) continue;
        targetSeen.add(ipa);
        target.push({ ipa, accent: 'other', source: 'Wiktionary' });
      }
    }
  }
  const chosen = phonemic.length ? phonemic : narrow;
  return chosen.slice(0, 3);
}

const NATIVE_EDITION_HEADING_RE: Record<string, RegExp> = {
  fr: /^==\s*\{\{\s*langue\s*\|\s*fr\s*\}\}\s*==\s*$/im,
  de: /^==\s*[^\n]*\{\{\s*Sprache\s*\|\s*Deutsch\s*\}\}[^\n]*==\s*$/im,
  it: /^==\s*\{\{\s*-it-\s*\}\}\s*==\s*$/im,
  es: /^==\s*\{\{\s*lengua\s*\|\s*es\s*\}\}\s*==\s*$/im,
  ru: /^=\s*\{\{\s*-ru-\s*\}\}\s*=\s*$/im,
  pt: /^=\s*\{\{\s*-pt-\s*\}\}\s*=\s*$/im,
  nl: /^==\s*\{\{\s*=nld=\s*\}\}\s*==\s*$/im,
  pl: /^==\s*[^\n]*\{\{\s*język polski\s*\}\}[^\n]*==\s*$/im,
};

function sliceNativeEditionSection(wikitext: string, code: string): string | null {
  const fromEnglish = sliceLanguageSection(wikitext, code);
  if (fromEnglish) return fromEnglish;
  const re = NATIVE_EDITION_HEADING_RE[code];
  if (re) {
    const m = re.exec(wikitext);
    if (m) {
      const after = wikitext.slice(m.index + m[0].length);
      const sep = /^={1,2}\s*[^=\n]+\s*={1,2}\s*$/m;
      const next = sep.exec(after);
      return next ? after.slice(0, next.index) : after;
    }
  }
  // If the page explicitly marks top-level language sections and none matched `code`,
  // never fall back to scanning an unrelated language section (e.g. `== {{langue|en}} ==`).
  if (/^==\s*\{\{\s*(?:langue|lengua|-?[a-z]{2,3}-?)\b/im.test(wikitext)) return null;
  if (/^==\s*[^\n]*\{\{\s*Sprache\s*\|/im.test(wikitext)) return null;
  return wikitext.slice(0, 6000);
}

/**
 * Extract IPA and audio recordings from native Wiktionary edition wikitext
 * (e.g. `fr.wiktionary.org` `{{pron|bi.paʁ.ti.zɑ̃|fr}}`, `de.wiktionary.org` `{{Lautschrift|...}}`,
 * `it`/`es`/`ru` Wiktionary `{{IPA|...}}` / `{{transcription|...}}`).
 */
export function extractNativeEditionIpa(wikitext: string, langCode: string): Pronunciation[] {
  if (!wikitext) return [];
  const code = String(langCode || '').toLowerCase().split(/[-_]/)[0];
  const section = sliceNativeEditionSection(wikitext, code);
  if (!section) return [];
  const out: Pronunciation[] = [];
  const seen = new Set<string>();
  const audioUrls: string[] = [];
  const pushIpa = (raw?: string, trusted = true) => {
    const ipa = cleanIpa(raw, trusted);
    if (!ipa || isPartialIpa(ipa) || seen.has(ipa)) return;
    seen.add(ipa);
    out.push({ ipa, accent: 'other', source: 'Wiktionary' });
  };
  // French Wiktionary: `{{pron|bi.paʁ.ti.zɑ̃|fr}}` (require positional lang param to match `code`).
  for (const m of section.matchAll(/\{\{\s*pron\s*\|([^|}]+)(?:\|([^}]+))?\}\}/gi)) {
    const positionalLang = (m[2] || '')
      .split('|')
      .map((p) => p.trim())
      .find((p) => p && !p.includes('='));
    if (positionalLang && positionalLang.toLowerCase() !== code) continue;
    pushIpa(m[1], true);
  }
  // German Wiktionary: `{{Lautschrift|...}}`
  for (const m of section.matchAll(/\{\{\s*Lautschrift\s*\|([^|}]+)/gi)) {
    pushIpa(m[1], true);
  }
  // Russian Wiktionary: `{{transcription|...}}`
  for (const m of section.matchAll(/\{\{\s*transcription(?:s)?\s*\|([^|}]+)/gi)) {
    pushIpa(m[1], true);
  }
  // Generic `{{IPA|...}}` on native editions (reject templates explicitly tagged for another language).
  for (const m of section.matchAll(/\{\{\s*IPA\s*\|([^}]+)\}\}/gi)) {
    const args = m[1].split('|').map((x) => x.trim()).filter(Boolean);
    const explicitLang = args.find((a) => /^[a-z]{2,3}$/i.test(a) && !a.startsWith('/') && !a.startsWith('['));
    if (explicitLang && explicitLang.toLowerCase() !== code) continue;
    for (const arg of args) {
      if (arg.toLowerCase() === code || arg.includes('=')) continue;
      if (arg.startsWith('/') || arg.startsWith('[') || IPA_LETTER.test(arg)) pushIpa(arg, true);
    }
  }
  // Audio templates (`{{audio|...}}`, `{{écouter|...|audio=...}}`) — skip templates tagged for another language.
  for (const m of section.matchAll(/\{\{\s*(?:audio(?:-IPA)?|écouter)\s*\|([^}]+)\}\}/gi)) {
    const raw = m[1];
    const parts = raw.split('|').map((s) => s.trim()).filter(Boolean);
    const langNamed = parts.find((p) => /^lang\s*=/i.test(p))?.split('=').slice(1).join('=').trim().toLowerCase();
    if (langNamed && langNamed !== code) continue;
    const firstLang = parts[0] && /^[a-z]{2,3}$/i.test(parts[0]) ? parts[0].toLowerCase() : '';
    if (firstLang && firstLang !== code) continue;
    const named = raw.match(/\baudio\s*=\s*([^|}\n]+?\.(?:ogg|oga|mp3|wav|flac|opus|webm))/i);
    if (named) {
      const u = commonsFileUrl(named[1]);
      if (u && !audioUrls.includes(u)) audioUrls.push(u);
      continue;
    }
    const parsed = parseWikiAudioTemplate(raw, false);
    if (parsed && !audioUrls.includes(parsed.url)) audioUrls.push(parsed.url);
  }
  if (audioUrls.length) {
    if (out.length) out[0].audioUrl = audioUrls[0];
    else out.push({ ipa: '', accent: 'other', source: 'Wiktionary', audioUrl: audioUrls[0] });
  }
  return out.slice(0, 3);
}

/**
 * When the surface form has no IPA (intensionality), try the derivational stem
 * (intensional). Inflection (plurals) is handled by wink lemmas elsewhere.
 */
export function derivationalStems(word: string): string[] {
  const w = (word || '').trim().toLocaleLowerCase();
  if (!w || w.length < 6) return [];
  const suffixes = [
    'ization',
    'isation',
    'ionality',
    'ability',
    'ibility',
    'ational',
    'ality',
    'ility',
    'ivity',
    'ation',
    'ness',
    'ment',
    'ity',
    'ily',
    'ally',
    'ly',
  ];
  const out: string[] = [];
  const seen = new Set<string>([w]);
  for (const suf of suffixes) {
    if (!w.endsWith(suf) || w.length - suf.length < 4) continue;
    const stem = w.slice(0, -suf.length);
    if (seen.has(stem)) continue;
    seen.add(stem);
    out.push(stem);
  }
  return out.slice(0, 3);
}

export function mergePronunciations(...lists: Array<Pronunciation[] | undefined>): Pronunciation[] {
  const byKey = new Map<string, Pronunciation>();
  const extraAudio: Pronunciation[] = [];
  for (const list of lists) {
    for (const p of list || []) {
      const ipa = cleanIpa(p.ipa);
      const accent = p.accent || 'other';
      const audioUrl = p.audioUrl ? normalizePronunciationAudioUrl(p.audioUrl) : '';
      if (!ipa) {
        if (audioUrl) extraAudio.push({ ipa: '', accent, source: p.source, audioUrl });
        continue;
      }
      const key = `${accent}:${ipa}`;
      const existing = byKey.get(key);
      if (existing) {
        if (!existing.audioUrl && audioUrl) existing.audioUrl = audioUrl;
        continue;
      }
      byKey.set(key, { ipa, accent, source: p.source, ...(audioUrl ? { audioUrl } : {}) });
    }
  }
  for (const a of extraAudio) {
    let attached = false;
    for (const p of byKey.values()) {
      if (p.accent === a.accent && !p.audioUrl) {
        p.audioUrl = a.audioUrl;
        attached = true;
      }
    }
    if (!attached && a.audioUrl) {
      byKey.set(`audio:${a.accent}:${a.audioUrl}`, a);
    }
  }
  const out = [...byKey.values()];
  const us = out.filter((p) => p.accent === 'us');
  const uk = out.filter((p) => p.accent === 'uk');
  const other = out.filter((p) => p.accent !== 'us' && p.accent !== 'uk');
  const ordered = [...us, ...uk, ...other];
  const ipaOnce = new Set<string>();
  const deduped: Pronunciation[] = [];
  for (const p of ordered) {
    if (p.accent === 'other' && ipaOnce.has(p.ipa) && (us.some((x) => x.ipa === p.ipa) || uk.some((x) => x.ipa === p.ipa))) {
      continue;
    }
    ipaOnce.add(p.ipa);
    deduped.push(p);
  }
  return deduped.slice(0, 6);
}

const VOWELS = 'aeiouyæɑɒɔəɚɛɜɝɪʊʌɐɵɘʉɨøœɤɯ';
/** An r closing a syllable: after a vowel, before a consonant, a space or the end ("ˈkɑɹd", "ˈfɔɹ"). */
const CODA_R = new RegExp(`[${VOWELS}ː][ɹr](?=$|\\s|[^${VOWELS}ː.\\s])`);

/**
 * The accent an unlabelled English transcription is written in, from the sounds that tell them
 * apart: ɒ, əʊ and an optional (r) are British; ɚ, ɝ, oʊ, the flap ɾ and an r closing a syllable
 * are American. Null when it has neither or both.
 */
export function inferAccent(ipa: string): 'us' | 'uk' | null {
  const s = ipa.replace(/[ˈˌ]/g, '');
  const uk = /ɒ|əʊ|\((ɹ|r)\)/.test(s);
  const us = /[ɚɝɾ]|oʊ/.test(s) || CODA_R.test(s);
  return uk === us ? null : uk ? 'uk' : 'us';
}

/**
 * What two transcriptions of one pronunciation share: no syllable dots, ties, brackets or secondary
 * stress, r and g in one form, ɚ as əɹ, and the unstressed "happy" vowel as i, so /ˌmɒ.ɹəˈtɔː.ɹi.əm/
 * and /mɒrəˈtɔːrɪəm/ count as one.
 */
export function ipaKey(ipa: string): string {
  return String(ipa || '')
    .replace(/[.‿͡()ˌ\s]/g, '')
    .replace(/r/g, 'ɹ')
    .replace(/g/g, 'ɡ')
    .replace(/ɚ/g, 'əɹ')
    .replace(/ɝ/g, 'ɜɹ')
    .replace(/ɪ(?=ə|$)/g, 'i');
}

/**
 * The pronunciations a reader sees, the way learner's dictionaries (Cambridge, Oxford, Longman)
 * show them: British first, then American, one each, and at most one more variant. Each accent's
 * main one is the transcription most sources agree on, the earlier source on a tie, so a rare
 * variant listed first by one source does not lead. An unlabelled English transcription is filed
 * under the accent its sounds show (`inferAccent`), and one that only repeats a shown one in other
 * notation is dropped. Other languages keep up to two. Entries with only a recording stay last for
 * the speaker.
 */
export function tidyPronunciations(list: Pronunciation[] | undefined, lang?: string): Pronunciation[] {
  const all = resolvePartialPronunciations(list || []);
  const english = !lang || lang === 'auto' || /^en(?:$|[-_])/i.test(lang);
  const groups = new Map<string, { p: Pronunciation; count: number; first: number; accent: AccentTag }>();
  all.forEach((p, i) => {
    if (!p.ipa) return;
    const accent: AccentTag = p.accent === 'us' || p.accent === 'uk' ? p.accent : english ? inferAccent(p.ipa) || 'other' : 'other';
    const id = `${accent}:${ipaKey(p.ipa)}`;
    const g = groups.get(id);
    if (g) {
      g.count += 1;
      if (!g.p.audioUrl && p.audioUrl) g.p = { ...g.p, audioUrl: p.audioUrl };
    } else {
      groups.set(id, { p: { ...p, accent }, count: 1, first: i, accent });
    }
  });
  const ranked = (accent: AccentTag) =>
    [...groups.values()].filter((g) => g.accent === accent).sort((a, b) => b.count - a.count || a.first - b.first);
  const uk = ranked('uk');
  const us = ranked('us');
  const other = ranked('other');
  const shown: Pronunciation[] = [];
  // A variant is new only if it sounds different with length marks set aside: Wiktionary's American
  // transcriptions often leave out the ː its British ones write.
  const loose = (ipa: string) => ipaKey(ipa).replace(/ː/g, '');
  const keys = new Set<string>();
  const show = (g?: { p: Pronunciation }) => {
    if (!g) return;
    shown.push(g.p);
    keys.add(loose(g.p.ipa));
  };
  const samePrimary = uk[0] && us[0] && ipaKey(uk[0].p.ipa) === ipaKey(us[0].p.ipa);
  const distinctAudio = !!(uk[0]?.p.audioUrl && us[0]?.p.audioUrl && uk[0].p.audioUrl !== us[0].p.audioUrl);
  if (samePrimary && !distinctAudio) {
    if (uk[0].p.audioUrl && !us[0].p.audioUrl) show(uk[0]);
    else if (us[0].p.audioUrl && !uk[0].p.audioUrl) show(us[0]);
    else show({ p: { ...uk[0].p, accent: 'other' } });
  } else {
    show(uk[0]);
    show(us[0]);
  }
  const labelled = !!(uk[0] || us[0]);
  // Then the best-supported remaining transcription that sounds different from those shown.
  const rest = [...uk.slice(1), ...us.slice(1), ...other].sort((a, b) => b.count - a.count || a.first - b.first);
  let more = labelled ? 1 : 2;
  for (const g of rest) {
    if (more <= 0) break;
    if (keys.has(loose(g.p.ipa))) continue;
    show(g);
    more -= 1;
  }
  // Keep accents grouped cleanly (all UK chips adjacent, then US, then unlabelled) — never UK | US | UK.
  const ACCENT_ORDER: Record<AccentTag, number> = { uk: 0, us: 1, other: 2 };
  shown.sort((a, b) => ACCENT_ORDER[a.accent || 'other'] - ACCENT_ORDER[b.accent || 'other']);
  const audioOnly = all.filter((p) => !p.ipa && p.audioUrl);
  return [...shown, ...audioOnly];
}

/** Pure-JS UTF-8 MD5 hex digest (RFC 1321), usable on both desktop and mobile without Node crypto. */
const MD5_K: number[] = Array.from({ length: 64 }, (_, i) => Math.floor(Math.abs(Math.sin(i + 1)) * 0x100000000) >>> 0);
const MD5_S: number[] = [
  7, 12, 17, 22, 7, 12, 17, 22, 7, 12, 17, 22, 7, 12, 17, 22,
  5, 9, 14, 20, 5, 9, 14, 20, 5, 9, 14, 20, 5, 9, 14, 20,
  4, 11, 16, 23, 4, 11, 16, 23, 4, 11, 16, 23, 4, 11, 16, 23,
  6, 10, 15, 21, 6, 10, 15, 21, 6, 10, 15, 21, 6, 10, 15, 21,
];

function utf8Bytes(str: string): number[] {
  const bytes: number[] = [];
  for (let i = 0; i < str.length; i++) {
    let cp = str.charCodeAt(i);
    if (cp >= 0xd800 && cp <= 0xdbff && i + 1 < str.length) {
      const next = str.charCodeAt(i + 1);
      if (next >= 0xdc00 && next <= 0xdfff) {
        cp = ((cp - 0xd800) << 10) + (next - 0xdc00) + 0x10000;
        i += 1;
      }
    }
    if (cp < 0x80) bytes.push(cp);
    else if (cp < 0x800) bytes.push(0xc0 | (cp >> 6), 0x80 | (cp & 0x3f));
    else if (cp < 0x10000) bytes.push(0xe0 | (cp >> 12), 0x80 | ((cp >> 6) & 0x3f), 0x80 | (cp & 0x3f));
    else bytes.push(0xf0 | (cp >> 18), 0x80 | ((cp >> 12) & 0x3f), 0x80 | ((cp >> 6) & 0x3f), 0x80 | (cp & 0x3f));
  }
  return bytes;
}

function md5Hex(input: string): string {
  const bytes = utf8Bytes(input);
  const len = bytes.length;
  bytes.push(0x80);
  while (bytes.length % 64 !== 56) bytes.push(0);
  const bitLow = (len * 8) >>> 0;
  const bitHigh = Math.floor(len / 0x20000000) >>> 0;
  for (let i = 0; i < 4; i++) bytes.push((bitLow >>> (i * 8)) & 0xff);
  for (let i = 0; i < 4; i++) bytes.push((bitHigh >>> (i * 8)) & 0xff);

  let a0 = 0x67452301;
  let b0 = 0xefcdab89;
  let c0 = 0x98badcfe;
  let d0 = 0x10325476;
  const M = new Int32Array(16);
  for (let off = 0; off < bytes.length; off += 64) {
    for (let j = 0; j < 16; j++) {
      const k = off + j * 4;
      M[j] = bytes[k] | (bytes[k + 1] << 8) | (bytes[k + 2] << 16) | (bytes[k + 3] << 24);
    }
    let A = a0;
    let B = b0;
    let C = c0;
    let D = d0;
    for (let i = 0; i < 64; i++) {
      let F: number;
      let g: number;
      if (i < 16) {
        F = (B & C) | (~B & D);
        g = i;
      } else if (i < 32) {
        F = (D & B) | (~D & C);
        g = (5 * i + 1) & 15;
      } else if (i < 48) {
        F = B ^ C ^ D;
        g = (3 * i + 5) & 15;
      } else {
        F = C ^ (B | ~D);
        g = (7 * i) & 15;
      }
      const sum = (F + A + MD5_K[i] + M[g]) | 0;
      A = D;
      D = C;
      C = B;
      const s = MD5_S[i];
      B = (B + ((sum << s) | (sum >>> (32 - s)))) | 0;
    }
    a0 = (a0 + A) | 0;
    b0 = (b0 + B) | 0;
    c0 = (c0 + C) | 0;
    d0 = (d0 + D) | 0;
  }
  const toHex = (n: number) => {
    let out = '';
    for (let i = 0; i < 4; i++) out += ((n >>> (i * 8)) & 0xff).toString(16).padStart(2, '0');
    return out;
  };
  return toHex(a0) + toHex(b0) + toHex(c0) + toHex(d0);
}

/**
 * Resolves a Wikimedia Commons `Special:FilePath/<File>` (or `Special:Redirect/file/<File>`) URL
 * directly to `https://upload.wikimedia.org/wikipedia/commons/<a>/<ab>/<File>` so clients skip the
 * extra 302 redirect round trip. Returns null for non-matching URLs.
 */
export function commonsDirectUploadUrl(url: string): string | null {
  const norm = normalizePronunciationAudioUrl(url);
  if (!norm) return null;
  const m = norm.match(/^https?:\/\/commons\.wikimedia\.org\/wiki\/(?:Special:FilePath|Special:Redirect\/file)\/([^?#]+)/i);
  if (!m) return null;
  let raw = m[1];
  try {
    raw = decodeURIComponent(raw);
  } catch {
    /* keep raw */
  }
  const trimmed = raw.replace(/^(?:File|Image):/i, '').trim().replace(/ /g, '_');
  if (!trimmed) return null;
  // Commons titles always capitalize the first character under $wgCapitalLinks.
  const canonical = trimmed.charAt(0).toUpperCase() + trimmed.slice(1);
  const hash = md5Hex(canonical);
  return `https://upload.wikimedia.org/wikipedia/commons/${hash[0]}/${hash.slice(0, 2)}/${encodeURIComponent(canonical)}`;
}

/** Prefer fast/reliable audio hosts ahead of slow/blocked ones when accents are equal. */
function audioHostRank(url: string): number {
  const m = url.match(/^https?:\/\/([^/?#]+)/i);
  const host = m ? m[1].toLowerCase() : '';
  if (host === 'api.dictionaryapi.dev') return 0;
  if (host === 'upload.wikimedia.org') return 1;
  if (host === 'commons.wikimedia.org') return 2;
  if (host === 'gstatic.com' || host.endsWith('.gstatic.com')) return 4;
  return 3;
}

function collectOrderedUrls(items: Pronunciation[]): string[] {
  const ranked: Array<{ url: string; rank: number; idx: number }> = [];
  const seen = new Set<string>();
  items.forEach((p, idx) => {
    const u = p.audioUrl ? normalizePronunciationAudioUrl(p.audioUrl) : '';
    if (!u || seen.has(u)) return;
    seen.add(u);
    ranked.push({ url: u, rank: audioHostRank(u), idx });
  });
  ranked.sort((a, b) => a.rank - b.rank || a.idx - b.idx);
  return ranked.map((r) => r.url);
}

/** Recorded clip URLs, US then UK then other (fastest/most reliable host first within each accent). */
export function recordedPronunciationUrls(list?: Pronunciation[]): string[] {
  const all = list || [];
  const us = collectOrderedUrls(all.filter((p) => p.accent === 'us'));
  const uk = collectOrderedUrls(all.filter((p) => p.accent === 'uk'));
  const other = collectOrderedUrls(all.filter((p) => p.accent !== 'us' && p.accent !== 'uk'));
  const out: string[] = [];
  const seen = new Set<string>();
  for (const u of [...us, ...uk, ...other]) {
    if (seen.has(u)) continue;
    seen.add(u);
    out.push(u);
  }
  return out;
}

/**
 * Recorded clip URLs matching a specific IPA chip accent ('us' or 'uk'), fastest host first.
 * Never mixes US clips into a UK chip or vice versa; unlabelled/'other' falls back to all clips.
 */
export function recordedPronunciationUrlsForAccent(list?: Pronunciation[], accent?: AccentTag | string): string[] {
  const all = list || [];
  const target = String(accent || '').toLowerCase();
  if (target === 'us') return collectOrderedUrls(all.filter((p) => p.accent === 'us'));
  if (target === 'uk') return collectOrderedUrls(all.filter((p) => p.accent === 'uk'));
  const other = collectOrderedUrls(all.filter((p) => p.accent !== 'us' && p.accent !== 'uk'));
  return other.length ? other : recordedPronunciationUrls(all);
}

export function formatPronunciationLine(list?: Pronunciation[]): string {
  const resolved = resolvePartialPronunciations(list || []);
  if (!resolved.length) return '';
  const parts: string[] = [];
  const used = new Set<string>();
  const push = (label: string, ipa: string) => {
    if (used.has(ipa) && label === '') return;
    used.add(ipa);
    parts.push(label ? `${label} /${ipa}/` : `/${ipa}/`);
  };
  const us = resolved.find((p) => p.accent === 'us' && p.ipa);
  const uk = resolved.find((p) => p.accent === 'uk' && p.ipa);
  if (us && uk && us.ipa === uk.ipa) {
    push('', us.ipa);
  } else {
    if (uk) push('UK', uk.ipa);
    if (us) push('US', us.ipa);
  }
  for (const p of resolved) {
    if (!p.ipa) continue;
    if (p === us || p === uk) continue;
    if (used.has(p.ipa)) continue;
    push(p.accent === 'us' ? 'US' : p.accent === 'uk' ? 'UK' : '', p.ipa);
  }
  return parts.join('  ·  ');
}

/**
 * Split two or more full same-accent IPAs into `{ prefix, segments, suffix }` when they share a
 * substantial phonological stem (≥3 phonetic segments and ≥55% of the shorter IPA), snapping cuts
 * to syllable/stress/affricate boundaries so every segment reads naturally (e.g. `baɪˈpɑɹ.tə.` +
 * `sən` / `zən`, `ˈtɪŋk.` + `tʃə` / `tjə`, `ˈkæɹə` + `ˌmɛl` / `məl`, `ˌiː` / `ˌɛ` + `kəˈnɒmɪk`).
 * Returns null if the pronunciations are too short or diverge too much to share one chip.
 */
function splitSharedStem(ipas: string[]): { prefix: string; segments: string[]; suffix: string } | null {
  if (ipas.length < 2) return null;
  const tokLists = ipas.map(tokenizeIpa);
  const minToks = Math.min(...tokLists.map((t) => t.length));
  const minPhon = Math.min(...tokLists.map((t) => phoneticOnly(t).length));
  if (minPhon < 3) return null;

  // Common token prefix and suffix (token-level prevents splitting affricates, diphthongs, (ɹ), length marks).
  let preTok = 0;
  while (preTok < minToks && tokLists.every((t) => t[preTok].raw === tokLists[0][preTok].raw)) {
    preTok += 1;
  }
  let sufTok = 0;
  while (
    sufTok < minToks - preTok &&
    tokLists.every((t) => t[t.length - 1 - sufTok].raw === tokLists[0][tokLists[0].length - 1 - sufTok].raw)
  ) {
    sufTok += 1;
  }

  // Never leave a bare stress mark dangling at the end of the shared prefix (e.g. `ˈ` before `[iː|ɛ]`).
  while (preTok > 0 && tokLists[0][preTok - 1].kind === 'S') preTok -= 1;

  // If the difference is in the final syllable and only a short coda (≤2 phonetic tokens, no dot/stress)
  // follows it, fold that coda into the varying tail so `baɪˈpɑɹ.tə.[s|z]ən` becomes `baɪˈpɑɹ.tə.[sən|zən]`
  // and `ˈkæɹə[ˌmɛ|mə]l` becomes `ˈkæɹə[ˌmɛl|məl]`.
  const sufSlice = sufTok > 0 ? tokLists[0].slice(tokLists[0].length - sufTok) : [];
  const preSlice = tokLists[0].slice(0, preTok);
  const prePhonCount = phoneticOnly(preSlice).length;
  const sufPhonCount = phoneticOnly(sufSlice).length;
  if (sufTok > 0 && prePhonCount >= 3 && sufPhonCount <= 2 && !sufSlice.some((t) => t.kind === 'B' || t.kind === 'S')) {
    sufTok = 0;
  }
  // If we cut right after a single onset consonant following a syllable dot (e.g. `ˈdaɪ.ə.s` + `[ɪs|iz]`),
  // pull back to the dot so the whole final syllable (`sɪs` / `siz`) sits cleanly in the switcher.
  if (
    sufTok === 0 &&
    preTok >= 2 &&
    tokLists[0][preTok - 1].kind === 'C' &&
    tokLists[0][preTok - 2].kind === 'B' &&
    phoneticOnly(tokLists[0].slice(0, preTok - 1)).length >= 3
  ) {
    preTok -= 1;
  }

  // Symmetric cleanup for leading variations: if prefix is tiny (≤1 non-syllable token) and suffix is the
  // real shared stem (≥3 phonetic tokens), fold the tiny prefix into the leading switcher.
  if (preTok > 0 && phoneticOnly(tokLists[0].slice(0, preTok)).length <= 1 && phoneticOnly(tokLists[0].slice(tokLists[0].length - sufTok)).length >= 3) {
    preTok = 0;
  }

  const sharedPhon =
    phoneticOnly(tokLists[0].slice(0, preTok)).length +
    phoneticOnly(tokLists[0].slice(tokLists[0].length - sufTok)).length;
  if (sharedPhon < 3 || sharedPhon / minPhon < 0.55) return null;

  const prefix = preTok > 0 ? ipas[0].slice(0, tokLists[0][preTok - 1].end) : '';
  const suffix = sufTok > 0 ? ipas[0].slice(tokLists[0][tokLists[0].length - sufTok].start) : '';
  const segments = ipas.map((ipa) => ipa.slice(prefix.length, suffix ? ipa.length - suffix.length : ipa.length));
  if (segments.some((s) => !s)) return null;
  if (new Set(segments).size < 2) return null;
  // Exact round-trip safety check.
  if (!ipas.every((ipa, idx) => `${prefix}${segments[idx]}${suffix}` === ipa)) return null;
  return { prefix, segments, suffix };
}

/**
 * Group pronunciation entries into display chips, collapsing close same-accent stem variants
 * (such as US `/baɪˈpɑɹ.tə.sən/` and `/baɪˈpɑɹ.tə.zən/`) into a single interactive chip while
 * healing any cached partial shorthands (`/-zən/`) on the fly.
 */
export function groupPronunciationChips(list?: Pronunciation[]): PronunciationChip[] {
  const cleaned: Pronunciation[] = [];
  for (const p of list || []) {
    const raw = String(p?.ipa || '')
      .replace(/<[\s\S]*$/, '')
      .replace(/\{\{[\s\S]*$/, '')
      .trim()
      .replace(/^\/+|\/+$/g, '')
      .trim();
    if (!raw || /[<>{}|=]/.test(raw)) continue;
    const accent: AccentTag = p?.accent === 'us' || p?.accent === 'uk' ? p.accent : 'other';
    cleaned.push({ ...p, ipa: raw, accent });
  }
  const resolved = resolvePartialPronunciations(cleaned);
  const unique: Pronunciation[] = [];
  const seen = new Set<string>();
  for (const p of resolved) {
    const accent: AccentTag = p.accent === 'us' || p.accent === 'uk' ? p.accent : 'other';
    const key = `${accent}:${p.ipa}`;
    if (seen.has(key)) continue;
    seen.add(key);
    unique.push({ ...p, accent });
  }

  const chips: PronunciationChip[] = [];
  let i = 0;
  while (i < unique.length) {
    const accent: AccentTag = unique[i].accent === 'us' || unique[i].accent === 'uk' ? unique[i].accent! : 'other';
    let j = i + 1;
    while (j < unique.length && (unique[j].accent || 'other') === accent && j - i < 3) {
      j += 1;
    }
    const run = unique.slice(i, j);
    if (run.length >= 2) {
      const split = splitSharedStem(run.map((p) => p.ipa));
      if (split) {
        chips.push({
          accent,
          ipa: run[0].ipa,
          prefix: split.prefix,
          suffix: split.suffix,
          variants: run.map((p, idx) => ({
            segment: split.segments[idx],
            ipa: p.ipa,
            ...(p.audioUrl ? { audioUrl: p.audioUrl } : {}),
          })),
        });
        i = j;
        continue;
      }
      // If 3 entries didn't all share one stem, try pairing the first 2.
      if (run.length === 3) {
        const pair = splitSharedStem([run[0].ipa, run[1].ipa]);
        if (pair) {
          chips.push({
            accent,
            ipa: run[0].ipa,
            prefix: pair.prefix,
            suffix: pair.suffix,
            variants: [0, 1].map((idx) => ({
              segment: pair.segments[idx],
              ipa: run[idx].ipa,
              ...(run[idx].audioUrl ? { audioUrl: run[idx].audioUrl } : {}),
            })),
          });
          i += 2;
          continue;
        }
      }
    }
    chips.push({
      accent,
      ipa: unique[i].ipa,
      prefix: '',
      suffix: '',
      variants: [
        {
          segment: unique[i].ipa,
          ipa: unique[i].ipa,
          ...(unique[i].audioUrl ? { audioUrl: unique[i].audioUrl } : {}),
        },
      ],
    });
    i += 1;
  }
  return chips;
}
