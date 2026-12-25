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

const IPA_LETTER = /[ˈˌəɚɝɨʉɪɛæɑɒɔʊʌɐɜɵɘʔθðʃʒŋː‿.ᵻᵿãẽĩõũɡɹɾɫ]/;

export function cleanIpa(raw?: string): string {
  if (!raw) return '';
  let s = String(raw).normalize('NFC').trim();
  // Wiktionary inline modifiers: `/ˈsʌnɪt/<q:obsolete><ref:{{R:…}}>` keeps only the IPA.
  s = s.replace(/<[\s\S]*$/, '').replace(/\{\{[\s\S]*$/, '').trim();
  s = s.replace(/\\/g, '/');
  s = s.replace(/^[/[\s]+/, '').replace(/[/\]\s]+$/, '');
  s = s.replace(/\s+/g, ' ').trim();
  if (s.length < 2) return '';
  // Usage notes sometimes land in IPA slots ("This word is often pronounced …").
  if (s.length > 48 || /[=☞<>{}|]/.test(s) || s.split(' ').length > 4) return '';
  if (!IPA_LETTER.test(s) && !/[ˈˌ]/.test(s)) return '';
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

function isEnglishIpaTemplate(args: string[]): boolean {
  if (args.some((a) => a === 'en' || /^lang\s*=\s*en$/i.test(a))) return true;
  // `{{IPA|/foo/}}` inside ==English== with no lang is usually English.
  return args.length > 0 && (args[0].startsWith('/') || args[0].startsWith('['));
}

function commonsFileUrl(fileName: string): string {
  const f = String(fileName || '')
    .replace(/^File:/i, '')
    .trim()
    .replace(/ /g, '_');
  if (!f) return '';
  return `https://commons.wikimedia.org/wiki/Special:FilePath/${encodeURIComponent(f)}`;
}

function parseWikiAudioTemplate(argsRaw: string): { url: string; accents: AccentTag[] } | null {
  const args = String(argsRaw || '')
    .split('|')
    .map((s) => s.trim())
    .filter(Boolean);
  let file = '';
  let hint = '';
  for (const arg of args) {
    if (/^(en|lang\s*=\s*en)$/i.test(arg)) continue;
    if (/^(a|aa|q|qq|text|ipa|lang)\s*=/i.test(arg)) {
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
  const fromName = file.replace(/[-_./]/g, ' ');
  let accents = accentsFromHint(`${hint} ${fromName}`);
  if (accents.length === 1 && accents[0] === 'other') {
    accents = accentsFromHint(fromName);
  }
  return { url, accents };
}

/** Pull {{IPA|en|/…/|a=GA}} (and nearby {{a|RP}}) from English Pronunciation. */
export function extractIpaFromWikitext(wikitext: string): Pronunciation[] {
  if (!wikitext) return [];
  const startMatch = /^==\s*English\s*==\s*$/m.exec(wikitext);
  let english = wikitext;
  if (startMatch) {
    const after = wikitext.slice(startMatch.index + startMatch[0].length);
    const nextLang = after.search(/^==\s*[^=\n]+\s*==\s*$/m);
    english = nextLang >= 0 ? after.slice(0, nextLang) : after;
  }
  const pronBlocks: string[] = [];
  const pronRe = /^(={3,4})\s*Pronunciation(?:\s+\d+)?\s*\1\s*$/gim;
  let pm: RegExpExecArray | null;
  while ((pm = pronRe.exec(english))) {
    const level = pm[1].length;
    const bodyStart = pm.index + pm[0].length;
    const rest = english.slice(bodyStart);
    const nextHeading = new RegExp(`^={2,${level}}[^=\\n]`, 'm').exec(rest);
    pronBlocks.push(nextHeading ? rest.slice(0, nextHeading.index) : rest);
  }
  const block = pronBlocks.length ? pronBlocks.join('\n') : english.slice(0, 4000);
  const lines = block.split('\n');
  const out: Pronunciation[] = [];
  const seen = new Set<string>();

  const audioByAccent = new Map<AccentTag, string>();
  let lineAccents: AccentTag[] = ['other'];
  for (const line of lines) {
    // {{a|UK}} labels only the bullet it sits on; nested "**" lines inherit it.
    if (!/^\s*\*\*/.test(line)) lineAccents = ['other'];
    const aLabel = line.match(/\{\{\s*a\s*\|([^}]+)\}\}/i);
    if (aLabel) lineAccents = accentsFromHint(aLabel[1]);

    const audioHint = line.match(/\{\{\s*audio\s*\|[^}]*\b(a|accent)\s*=\s*([^|}]+)/i);
    if (audioHint) lineAccents = accentsFromHint(audioHint[2]);

    const audioRe = /\{\{\s*audio(?:-IPA)?\s*\|([^}]+)\}\}/gi;
    let am: RegExpExecArray | null;
    while ((am = audioRe.exec(line))) {
      const parsed = parseWikiAudioTemplate(am[1]);
      if (!parsed) continue;
      for (const accent of parsed.accents) {
        if (!audioByAccent.has(accent)) audioByAccent.set(accent, parsed.url);
      }
    }

    const re = /\{\{\s*IPA\s*\|([^}]+)\}\}/gi;
    let m: RegExpExecArray | null;
    while ((m = re.exec(line))) {
      const args = m[1].split('|').map((x) => x.trim()).filter(Boolean);
      if (!isEnglishIpaTemplate(args)) continue;
      let accents = lineAccents;
      const ipas: string[] = [];
      for (const arg of args) {
        if (arg === 'en') continue;
        if (/^(a|qual|lang|audio)\s*=/i.test(arg)) {
          const v = arg.split('=').slice(1).join('=');
          if (/^lang\s*=/i.test(arg)) continue;
          const tagged = accentsFromHint(v);
          if (!(tagged.length === 1 && tagged[0] === 'other')) accents = tagged;
        } else if (arg.includes('=')) {
          continue; // other named params (passage=, ref=, nocount=…) are prose, not IPA
        } else if (arg.startsWith('[')) {
          continue; // narrow phonetic; users want phonemic /…/
        } else if (arg.startsWith('/') || IPA_LETTER.test(arg)) {
          ipas.push(arg);
        }
      }
      for (const raw of ipas) {
        const ipa = cleanIpa(raw);
        if (!ipa) continue;
        for (const accent of accents) {
          const key = `${accent}:${ipa}`;
          if (seen.has(key)) continue;
          seen.add(key);
          out.push({ ipa, accent, source: 'Wiktionary' });
        }
      }
    }
  }
  for (const p of out) {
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
    if (out.some((p) => p.audioUrl === url)) continue;
    out.push({ ipa: '', accent, source: 'Wiktionary', audioUrl: url });
  }
  return out;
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
  const all = list || [];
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
  if (!list || !list.length) return '';
  const parts: string[] = [];
  const used = new Set<string>();
  const push = (label: string, ipa: string) => {
    if (used.has(ipa) && label === '') return;
    used.add(ipa);
    parts.push(label ? `${label} /${ipa}/` : `/${ipa}/`);
  };
  const us = list.find((p) => p.accent === 'us' && p.ipa);
  const uk = list.find((p) => p.accent === 'uk' && p.ipa);
  if (us && uk && us.ipa === uk.ipa) {
    push('', us.ipa);
  } else {
    if (uk) push('UK', uk.ipa);
    if (us) push('US', us.ipa);
  }
  for (const p of list) {
    if (!p.ipa) continue;
    if (p === us || p === uk) continue;
    if (used.has(p.ipa)) continue;
    push(p.accent === 'us' ? 'US' : p.accent === 'uk' ? 'UK' : '', p.ipa);
  }
  return parts.join('  ·  ');
}
