/**
 * Shared, XSS-safe etymology source splitter, rich body formatter, and ancestry
 * chain renderer used by both desktop (`src/popup-new.html`) and mobile
 * (`apps/mobile/src/views.ts`).
 *
 * Preserves real paragraph boundaries (`\n\n`), entry/section headings (`### `),
 * blockquotes (`> `), cognate lists (`- `, collapsing long lists in `<details>`),
 * and safe inline spans (`<i>`, `<b>`, `<a data-ref="...">`) without ever
 * splitting on abbreviation periods (`c.`, `masc.`, `adj.`) or feeding raw HTML
 * to `innerHTML`.
 */

import { languageName, type EtymologyLink } from './etymology';
import { linkHtml } from './text-links';

export type EtymologyLinkMode = 'lookup' | 'act';

export interface SplitEtymologySource {
  id: string;
  label: string;
  body: string;
}

export interface EtymologyBodyOptions {
  entryLang?: string;
  linkMode?: EtymologyLinkMode;
  contentLangAttr?: string;
  /** Label for collapsed cognate/related-form lists (receives count). */
  cognatesSummary?: (count: number) => string;
}

export interface EtymologyChainOptions {
  /** Label for a relation step (e.g. 'inherited', 'borrowed', 'derived', 'root'). */
  relationLabel?: (relation: string) => string;
  /** Accessible `aria-label` for the ancestry chain list. */
  ariaLabel?: string;
  linkMode?: EtymologyLinkMode;
}

function esc(s: unknown): string {
  return String(s == null ? '' : s)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function langAttr(code?: string): string {
  const c = String(code || '').trim();
  if (!c || c === 'auto' || !/^[a-z]{2,3}(?:-[a-z0-9]+)*$/i.test(c)) return '';
  return ` lang="${esc(c)}"`;
}

/**
 * Split a serialized multi-source etymology string into tab entries while
 * preserving paragraph breaks, headings, blockquotes, and lists.
 */
export function splitEtymologySources(
  etymologyText: string,
  labels?: { primary?: string; alternative?: (n: number) => string },
): SplitEtymologySource[] {
  if (!etymologyText) return [];
  const primaryLabel = labels?.primary || 'Primary';
  const altLabel = labels?.alternative || ((n: number) => `Source ${n}`);
  const chunks = String(etymologyText).split(/\n\n--- Alternative etymology ---\n\n/);
  const out: SplitEtymologySource[] = [];
  chunks.forEach((sourceText, i) => {
    let body = sourceText.trim();
    const labelMatch = body.match(/^\[([^\]]+)\]\s*\n([\s\S]*)$/);
    let label = i === 0 ? primaryLabel : altLabel(i + 1);
    if (labelMatch) {
      label = labelMatch[1].trim() || label;
      body = labelMatch[2].trim();
    }
    // Older cached Wiktionary text opens with the reversed "English ← …" line the chain now shows.
    body = body.replace(/^English ← [^\n]*(\n\n|$)/, '').trim();
    if (!body) return;
    if (/go-to source|internet'?s go-to|quick and reliable accounts of the origin/i.test(body)) return;
    out.push({ id: `ety-${i}`, label, body });
  });
  return out;
}

/** Language names highlighted inline inside etymology prose (longest-first, strictly case-sensitive). */
const LANGUAGE_HIGHLIGHT_RE = new RegExp(
  '\\b(?:' +
    [
      'Proto-Malayo-Polynesian', 'Proto-Balto-Slavic', 'Proto-Indo-European', 'Proto-Indo-Iranian',
      'Proto-Indo-Aryan', 'Proto-Sino-Tibetan', 'Proto-West Germanic', 'Proto-Central Semitic',
      'Proto-West Semitic', 'Proto-Austronesian', 'Proto-Afroasiatic', 'Proto-Germanic',
      'Proto-Hellenic', 'Proto-Italic', 'Proto-Celtic', 'Proto-Slavic', 'Proto-Baltic',
      'Proto-Iranian', 'Proto-Semitic', 'Proto-Uralic', 'Proto-Turkic', 'Proto-Japonic',
      'Early Modern English', 'Old Church Slavonic', 'Old Northern French', 'Old East Slavic',
      'Old High German', 'Middle High German', 'Middle Low German', 'German Low German',
      'Dutch Low Saxon', 'Classical Syriac', 'Classical Latin', 'Ecclesiastical Latin',
      'Renaissance Latin', 'Medieval Latin', 'Vulgar Latin', 'Late Latin', 'New Latin', 'Old Latin',
      'Ancient Greek', 'Byzantine Greek', 'Koine Greek', 'Attic Greek', 'Ionic Greek', 'Doric Greek',
      'Biblical Hebrew', 'Literary Chinese', 'Middle Chinese', 'Old Chinese',
      'Middle English', 'Old English', 'Middle French', 'Old French', 'Anglo-Norman', 'Anglo-Saxon',
      'Middle Dutch', 'Old Dutch', 'Old Saxon', 'Old Frisian', 'West Frisian', 'Low German',
      'Old Norse', 'Old Danish', 'Old Swedish', 'Old Italian', 'Old Spanish', 'Old Occitan',
      'Old Provençal', 'Old Irish', 'Middle Irish', 'Old Welsh', 'Middle Welsh', 'Old Persian',
      'Middle Persian', 'Old Armenian', 'Old Japanese', 'Middle Korean', 'Ottoman Turkish',
      'Scottish Gaelic', 'Serbo-Croatian', 'Norwegian Bokmål', 'Norwegian Nynorsk',
      'Lombardic', 'Frankish', 'Gothic', 'Scots', 'Latin', 'Greek', 'French', 'German',
      'Italian', 'Spanish', 'Portuguese', 'Dutch', 'Arabic', 'Hebrew', 'Aramaic', 'Syriac',
      'Akkadian', 'Sumerian', 'Egyptian', 'Coptic', 'Phoenician', 'Persian', 'Sanskrit', 'Pali',
      'Avestan', 'Hittite', 'Gaulish', 'Etruscan', 'Irish', 'Welsh', 'Breton', 'Basque',
      'Russian', 'Polish', 'Czech', 'Ukrainian', 'Bulgarian', 'Serbian', 'Croatian',
      'Danish', 'Swedish', 'Norwegian', 'Icelandic', 'Faroese', 'Finnish', 'Hungarian',
      'Turkish', 'Armenian', 'Georgian', 'Albanian', 'Lithuanian', 'Latvian',
      'Chinese', 'Japanese', 'Korean', 'Hindi', 'Urdu', 'Bengali', 'Tamil', 'Malay', 'Indonesian',
      'PIE',
    ]
      .map((s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
      .join('|') +
    ')\\b',
  'g',
);

const ENGLISH_KEYWORD_RE =
  /\b(?:[Rr]oot|[Oo]rigin|[Cc]ognate with|[Dd]oublet of|[Ll]earned borrowing from|[Ss]emi-learned borrowing from|[Bb]orrowed from|[Ii]nherited from|[Dd]erived from|[Cc]alque of|[Pp]artial calque of|[Ss]emantic loan from|[Cc]lipping of|[Bb]ack-formation from|[Bb]lend of|[Uu]niverbation of|[Aa]cronym of|[Ii]nitialism of|[Aa]bbreviation of|[Cc]oined by|[Cc]ompare|[Ss]ee also)\b/g;
const CJK_KEYWORD_RE = /(?:来自|源自|引申自|引申|词源|同源词|同源|演变自)/g;
const RECONSTRUCTED_RE = /\*[\p{L}\p{M}\u02b0-\u02ff\u2080-\u2089'-]+/gu;
const DATE_RE =
  /\b(?:(?:[Ee]arly|[Mm]id|[Ll]ate)[ -])?(?:\d{1,2}(?:st|nd|rd|th)\s+[Cc]entury\b|\d{1,2}c\.|[Cc]\.\s*\d{3,4}s?\b|\d{4}s\b|(?:BCE?|CE|AD|BC)\b)/g;
const QUOTED_GLOSS_RE = /(?:“[^”\n]{1,120}”|"[^"\n]{1,120}")/g;

function highlightPlainSegment(text: string, linkMode: EtymologyLinkMode): string {
  // Single-pass token preservation: inner patterns use strictly non-capturing `(?:...)` groups
  // so group indices 1..6 map 1-to-1 to gloss, reconstructed, language, enKeyword, cjkKeyword, date.
  const combined = new RegExp(
    `(${QUOTED_GLOSS_RE.source})|(${RECONSTRUCTED_RE.source})|(${LANGUAGE_HIGHLIGHT_RE.source})|(${ENGLISH_KEYWORD_RE.source})|(${CJK_KEYWORD_RE.source})|(${DATE_RE.source})`,
    'gu',
  );
  let out = '';
  let last = 0;
  let m: RegExpExecArray | null;
  while ((m = combined.exec(text)) !== null) {
    if (m.index > last) {
      out += linkHtml(esc(text.slice(last, m.index)), linkMode);
    }
    const raw = m[0];
    if (m[1]) {
      out += `<span class="etymology-gloss">${linkHtml(esc(raw), linkMode)}</span>`;
    } else if (m[2]) {
      // Reconstructed PIE/Proto root is clickable to open the morpheme/PIE view.
      const lookupAttr = linkMode === 'act'
        ? `data-act="lookup" data-q="${esc(raw)}"`
        : `data-lookup="${esc(raw)}"`;
      out += `<span class="etymology-reconstructed lx-w" role="link" tabindex="0" ${lookupAttr}>${esc(raw)}</span>`;
    } else if (m[3]) {
      out += `<span class="etymology-language">${esc(raw)}</span>`;
    } else if (m[4] || m[5]) {
      out += `<span class="etymology-keyword">${esc(raw)}</span>`;
    } else if (m[6]) {
      out += `<span class="etymology-date">${esc(raw)}</span>`;
    } else {
      out += linkHtml(esc(raw), linkMode);
    }
    last = m.index + raw.length;
  }
  if (last < text.length) {
    out += linkHtml(esc(text.slice(last)), linkMode);
  }
  return out;
}

/**
 * XSS-safe allowlist inline tokenizer for structured etymology text.
 * Recognizes ONLY `<i>...</i>` (foreign/cited terms), `<b>...</b>` (bold emphasis),
 * and `<a data-ref="target">label</a>` (Etymonline cross-references). All other `<`/`>`
 * characters (including linguistic derivation arrows like `<` and `>`) are escaped safely.
 */
function renderInlineMarkup(raw: string, linkMode: EtymologyLinkMode): string {
  const tokenRe = /<(i|b)>([\s\S]*?)<\/\1>|<a\s+data-ref="([^"]+)">([\s\S]*?)<\/a>/g;
  let out = '';
  let last = 0;
  let m: RegExpExecArray | null;
  while ((m = tokenRe.exec(raw)) !== null) {
    if (m.index > last) {
      out += highlightPlainSegment(raw.slice(last, m.index), linkMode);
    }
    if (m[1] === 'i') {
      const inner = m[2];
      if (inner.startsWith('*')) {
        const lookupAttr = linkMode === 'act'
          ? `data-act="lookup" data-q="${esc(inner)}"`
          : `data-lookup="${esc(inner)}"`;
        out += `<span class="etymology-reconstructed lx-w" role="link" tabindex="0" ${lookupAttr}>${esc(inner)}</span>`;
      } else {
        out += `<em class="etymology-foreign">${linkHtml(esc(inner), linkMode)}</em>`;
      }
    } else if (m[1] === 'b') {
      out += `<strong class="etymology-strong">${linkHtml(esc(m[2]), linkMode)}</strong>`;
    } else if (m[3] !== undefined) {
      const target = m[3].trim();
      const label = m[4];
      const lookupAttr = linkMode === 'act'
        ? `data-act="lookup" data-q="${esc(target)}"`
        : `data-lookup="${esc(target)}"`;
      out += `<span class="etymology-xref lx-w" role="link" tabindex="0" ${lookupAttr}>${esc(label)}</span>`;
    }
    last = m.index + m[0].length;
  }
  if (last < raw.length) {
    out += highlightPlainSegment(raw.slice(last), linkMode);
  }
  return out;
}

/** Render an entry/sub-section heading such as `ascetic (adj.) · 1640s`, `Solomon`, or `Etymology 1`. */
function renderEntryHeading(rawHeading: string): string {
  const trimmed = rawHeading.trim();
  // Split optional trailing " · <date>" first, then optional "(pos)" tag.
  let main = trimmed;
  let date = '';
  const dotIdx = main.indexOf(' · ');
  if (dotIdx > 0) {
    date = main.slice(dotIdx + 3).trim();
    main = main.slice(0, dotIdx).trim();
  }
  let pos = '';
  const posMatch = /^(.*?)\s*(\([^()]{1,24}\))$/.exec(main);
  if (posMatch && posMatch[1].trim()) {
    main = posMatch[1].trim();
    pos = posMatch[2].trim();
  }
  const isSection = /^Etymology\s+\d+$/i.test(main);
  return `<div class="etymology-entry-head${isSection ? ' is-section' : ''}">` +
    `<span class="etymology-entry-title">${esc(main)}</span>` +
    (pos ? `<span class="etymology-entry-pos">${esc(pos)}</span>` : '') +
    (date ? `<span class="etymology-entry-date">${esc(date)}</span>` : '') +
    `</div>`;
}

/**
 * Format one etymology source's body into structured HTML paragraphs, headings,
 * blockquotes, and (collapsible) cognate lists. Never splits on abbreviation periods.
 */
export function formatEtymologyBody(body: string, opts: EtymologyBodyOptions = {}): string {
  const linkMode: EtymologyLinkMode = opts.linkMode || 'lookup';
  const raw = String(body || '').replace(/\r\n?/g, '\n').trim();
  if (!raw) return '';

  const blocks = raw.split(/\n{2,}/).map((b) => b.trim()).filter(Boolean);
  const parts: string[] = [];
  let entryCount = 0;

  for (const block of blocks) {
    // Explicit heading block: `### Heading` (optionally followed by body lines in same block).
    if (block.startsWith('### ')) {
      const nl = block.indexOf('\n');
      const headLine = (nl >= 0 ? block.slice(4, nl) : block.slice(4)).trim();
      const rest = nl >= 0 ? block.slice(nl + 1).trim() : '';
      if (entryCount > 0) parts.push('<hr class="etymology-entry-rule" />');
      entryCount++;
      parts.push(renderEntryHeading(headLine));
      if (rest) {
        parts.push(`<p class="etymology-para">${renderInlineMarkup(rest.replace(/\n+/g, ' '), linkMode)}</p>`);
      }
      continue;
    }

    // Legacy cached heading prefixes: `Etymology 1: ...` or `word (adj.): ...`
    const legacySection = /^(Etymology\s+\d+)\s*:\s*([\s\S]+)$/i.exec(block);
    if (legacySection) {
      if (entryCount > 0) parts.push('<hr class="etymology-entry-rule" />');
      entryCount++;
      parts.push(renderEntryHeading(legacySection[1]));
      parts.push(`<p class="etymology-para">${renderInlineMarkup(legacySection[2].trim(), linkMode)}</p>`);
      continue;
    }
    const legacyEntry = /^([^\s:()]{1,40}(?:\s+\([^()]{1,18}\))?)\s*:\s+([\s\S]{16,})$/.exec(block);
    if (legacyEntry && /\([^)]+\)/.test(legacyEntry[1])) {
      if (entryCount > 0) parts.push('<hr class="etymology-entry-rule" />');
      entryCount++;
      parts.push(renderEntryHeading(legacyEntry[1]));
      parts.push(`<p class="etymology-para">${renderInlineMarkup(legacyEntry[2].trim(), linkMode)}</p>`);
      continue;
    }

    const lines = block.split('\n').map((l) => l.trim()).filter(Boolean);

    // Blockquote block (`> ...`).
    if (lines.every((l) => l.startsWith('>'))) {
      const quoteText = lines.map((l) => l.replace(/^>\s*/, '')).join(' ');
      parts.push(`<blockquote class="etymology-quote">${renderInlineMarkup(quoteText, linkMode)}</blockquote>`);
      continue;
    }

    // Bulleted list block (`- ...`). Long cognate lists (4+ items) fold neatly into `<details>`.
    if (lines.every((l) => l.startsWith('- '))) {
      const itemsHtml = lines
        .map((l) => `<li class="etymology-list__item">${renderInlineMarkup(l.slice(2).trim(), linkMode)}</li>`)
        .join('');
      if (lines.length >= 4) {
        const label = opts.cognatesSummary
          ? opts.cognatesSummary(lines.length)
          : `Related forms & cognates (${lines.length})`;
        parts.push(
          `<details class="etymology-details"><summary class="etymology-details__sum">${esc(label)}</summary><ul class="etymology-list">${itemsHtml}</ul></details>`,
        );
      } else {
        parts.push(`<ul class="etymology-list">${itemsHtml}</ul>`);
      }
      continue;
    }

    // Multi-line prose block (e.g. Youdao sub-lines separated by single `\n`): preserve soft breaks
    // when lines look like distinct entries, otherwise join cleanly as one flowing paragraph.
    if (lines.length > 1 && lines.every((l) => l.length < 180)) {
      const htmlLines = lines.map((l) => renderInlineMarkup(l, linkMode)).join('<br />');
      parts.push(`<p class="etymology-para">${htmlLines}</p>`);
    } else {
      parts.push(`<p class="etymology-para">${renderInlineMarkup(lines.join(' '), linkMode)}</p>`);
    }
  }

  const attr = opts.contentLangAttr || '';
  return `<div class="etymology-text"${attr}>${parts.join('')}</div>`;
}

/** Truncate long glosses cleanly with `…` instead of dropping them completely. */
function shortGloss(gloss?: string): string {
  const first = String(gloss || '').split(/[,;]/)[0].trim();
  if (!first) return '';
  return first.length > 32 ? `${first.slice(0, 31).trimEnd()}…` : first;
}

/**
 * Render an oldest-first ancestry chain ending at the headword:
 * PIE `*mend-` → Latin `mendīcō` → Latin `mendīcāns` → Middle English `mendicant` → English `mendicant`.
 * Preserves the oldest PIE/root node even on chains longer than 8 steps, renders transliteration
 * for non-Latin scripts, and attaches language hints on clickable ancestor terms.
 */
export function formatEtymologyChain(
  chain: EtymologyLink[] | undefined,
  headword: string,
  entryLang = '',
  opts: EtymologyChainOptions = {},
): string {
  if (!Array.isArray(chain) || chain.length === 0) return '';
  const valid = chain.filter((l) => l && (l.term || l.language || l.languageCode));
  if (!valid.length) return '';

  // Keep roots at the far end (oldest), and if more than 8 nodes exist preserve the root instead of clipping it off.
  const nonRoots = valid.filter((l) => l.relation !== 'root');
  const roots = valid.filter((l) => l.relation === 'root');
  const keptRoots = roots.slice(0, 2);
  const capped = keptRoots.length && nonRoots.length + keptRoots.length > 8
    ? [...nonRoots.slice(0, Math.max(1, 8 - keptRoots.length)), ...keptRoots]
    : [...nonRoots, ...roots].slice(0, 8);

  const linkMode: EtymologyLinkMode = opts.linkMode || 'lookup';
  const relLabel = opts.relationLabel || ((r: string) => r);

  const renderNode = (
    lang: string,
    term: string,
    tr: string,
    gloss: string,
    isHead: boolean,
    termLang: string,
  ): string => {
    const tAttr = langAttr(termLang);
    const canLookupLang = !!termLang && !term.startsWith('*') && !termLang.endsWith('-pro');
    const clickAttrs = linkMode === 'act'
      ? `data-act="lookup" data-q="${esc(term)}"${canLookupLang ? ` data-lang="${esc(termLang)}"` : ''}`
      : `data-lookup="${esc(term)}"${canLookupLang ? ` data-term-lang="${esc(termLang)}"` : ''}`;
    const termHtml = term
      ? isHead
        ? `<span class="etymology-chain__term"${tAttr}>${esc(term)}</span>`
        : `<span class="etymology-chain__term lx-w" role="link" tabindex="0"${tAttr} ${clickAttrs}>${esc(term)}</span>`
      : '';
    return `<span class="etymology-chain__node${isHead ? ' is-head' : ''}" role="listitem">` +
      `<span class="etymology-chain__lang" lang="en">${esc(lang)}</span>` +
      termHtml +
      (tr ? `<span class="etymology-chain__tr" lang="en">${esc(tr)}</span>` : '') +
      (gloss ? `<span class="etymology-chain__gloss" lang="en">“${esc(gloss)}”</span>` : '') +
      `</span>`;
  };

  const renderStep = (rel: string): string => {
    const label = relLabel(rel);
    return `<span class="etymology-chain__step" aria-hidden="true">` +
      (label ? `<span class="etymology-chain__rel">${esc(label)}</span>` : '') +
      `<span class="etymology-chain__arrow">→</span></span>`;
  };

  const parts: string[] = [];
  for (let i = capped.length - 1; i >= 0; i--) {
    const l = capped[i];
    parts.push(
      renderNode(
        l.language || languageName(l.languageCode) || l.languageCode || '',
        l.term || '',
        l.transliteration || '',
        shortGloss(l.gloss),
        false,
        l.languageCode || '',
      ),
    );
    parts.push(renderStep(l.relation));
  }

  const headLang = entryLang && entryLang !== 'auto' ? entryLang : 'en';
  const headBase = headLang.toLowerCase().split('-')[0] || 'en';
  const headLangLabel = languageName(headBase) || headLang;
  parts.push(renderNode(headLangLabel, headword || '', '', '', true, headLang));

  const aria = opts.ariaLabel || 'Word origin chain';
  return `<div class="etymology-chain" role="list" aria-label="${esc(aria)}">${parts.join('')}</div>`;
}
