/**
 * Builds packages/core/src/sense-frequency-data.ts from Princeton WordNet 3.1.
 *
 * WordNet's index.sense carries, for every sense, the number of times it was
 * tagged in the SemCor semantic concordance (tag_cnt). That count is what
 * orders WordNet's own sense numbers. This script keeps:
 *   - Every polysemous single-word lemma (even with 0 SemCor tags, preserving
 *     WordNet's lexicographer sense-number order) plus multi-word lemmas with
 *     at least MIN_TAGS SemCor tags, with gloss tokens and per-synset verb
 *     transitivity / adjective syntax markers.
 *   - SENSE_FREQUENCY_MONO_POS: single-word monosemous lemmas grouped by POS.
 *   - SENSE_FREQUENCY_VERB_GRAMMAR: single-word verb transitivity from data.verb
 *     official 35 verb.Framestext frames (t / i / b).
 *   - SENSE_FREQUENCY_ADJ_GRAMMAR: single-word adjectives with uniform data.adj
 *     (a) attributive / (p) predicative / (ip) postpositive syntax markers.
 *
 * Run:
 *   node scripts/build-sense-frequency.js                      # downloads wn3.1.dict.tar.gz
 *   node scripts/build-sense-frequency.js --archive <tar.gz>   # a local wn3.1.dict.tar.gz archive
 *   node scripts/build-sense-frequency.js --dict <dir>         # an unpacked WordNet 3.1 dict/ folder
 *
 * Licence of the data: WordNet 3.1 licence (Princeton University), which
 * permits use, copying and distribution with the copyright notice kept; the
 * notice is written into the generated file.
 */
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const https = require('https');
const ts = require('typescript');

const ROOT = path.join(__dirname, '..');
const OUT = path.join(ROOT, 'packages', 'core', 'src', 'sense-frequency-data.ts');
const WORDNET_URL = 'https://wordnetcode.princeton.edu/wn3.1.dict.tar.gz';
const maxTokensArg = process.argv.indexOf('--max-tokens');
/** Tokens kept per synset; the gloss comes first, so the cap trims hypernym words. */
const MAX_TOKENS = maxTokensArg >= 0 ? parseInt(process.argv[maxTokensArg + 1], 10) : 14;
const minTagsArg = process.argv.indexOf('--min-tags');
/** A multi-word lemma needs this many SemCor tags in total before its counts are kept. */
const MIN_TAGS = minTagsArg >= 0 ? parseInt(process.argv[minTagsArg + 1], 10) : 1;

function loadGlossTokens() {
  const src = fs.readFileSync(path.join(ROOT, 'packages', 'core', 'src', 'sense-gloss-tokens.ts'), 'utf8');
  const js = ts.transpileModule(src, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2019 },
  }).outputText;
  const mod = { exports: {} };
  new Function('module', 'exports', js)(mod, mod.exports);
  return mod.exports.glossTokens;
}

function download(url) {
  return new Promise((resolve, reject) => {
    https
      .get(url, (res) => {
        if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
          res.resume();
          resolve(download(res.headers.location));
          return;
        }
        if (res.statusCode !== 200) {
          reject(new Error(`HTTP ${res.statusCode} for ${url}`));
          return;
        }
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => resolve(Buffer.concat(chunks)));
        res.on('error', reject);
      })
      .on('error', reject);
  });
}

/** Minimal ustar reader: returns { name: Buffer } for the top-level dict/ files we need. */
function untar(buf, wanted) {
  const files = {};
  let off = 0;
  while (off + 512 <= buf.length) {
    const header = buf.subarray(off, off + 512);
    const name = header.toString('utf8', 0, 100).replace(/\0.*$/s, '');
    if (!name) break;
    const size = parseInt(header.toString('utf8', 124, 136).replace(/\0.*$/s, '').trim() || '0', 8);
    const base = name.split('/').pop();
    if (!name.includes('/dbfiles/') && wanted.has(base)) files[base] = buf.subarray(off + 512, off + 512 + size);
    off += 512 + Math.ceil(size / 512) * 512;
  }
  return files;
}

const NEEDED = ['index.sense', 'data.noun', 'data.verb', 'data.adj', 'data.adv'];

async function readDict(argv) {
  const dictAt = argv.indexOf('--dict');
  if (dictAt >= 0 && argv[dictAt + 1]) {
    const dir = argv[dictAt + 1];
    return Object.fromEntries(NEEDED.map((f) => [f, fs.readFileSync(path.join(dir, f), 'utf8')]));
  }
  const archAt = argv.indexOf('--archive');
  let gz;
  if (archAt >= 0 && argv[archAt + 1]) {
    gz = fs.readFileSync(argv[archAt + 1]);
  } else {
    console.log(`Downloading ${WORDNET_URL}`);
    gz = await download(WORDNET_URL);
  }
  const files = untar(zlib.gunzipSync(gz), new Set(NEEDED));
  for (const f of NEEDED) if (!files[f]) throw new Error(`${f} missing from the WordNet archive`);
  return Object.fromEntries(NEEDED.map((f) => [f, files[f].toString('utf8')]));
}

const SS_TYPE_POS = { 1: 'n', 2: 'v', 3: 'a', 4: 'r', 5: 'a' };
const DATA_POS = { 'data.noun': 'n', 'data.verb': 'v', 'data.adj': 'a', 'data.adv': 'r' };
const PTR_POS = { n: 'n', v: 'v', a: 'a', s: 'a', r: 'r' };

/** Official WordNet 3.1 verb.Framestext frame numbers classified by transitivity. */
const INTRANSITIVE_FRAMES = new Set([1, 2, 3, 4, 6, 7, 12, 13, 22, 23, 27]);
const TRANSITIVE_FRAMES = new Set([5, 8, 9, 10, 11, 14, 15, 16, 17, 18, 19, 20, 21, 24, 25, 26, 28, 29, 30, 31, 32, 33, 35]);

function classifyFrames(frameNums) {
  let hasT = false;
  let hasI = false;
  for (const f of frameNums) {
    if (TRANSITIVE_FRAMES.has(f)) hasT = true;
    if (INTRANSITIVE_FRAMES.has(f)) hasI = true;
  }
  if (hasT && hasI) return 'b';
  if (hasT) return 't';
  if (hasI) return 'i';
  return '';
}

function parseData(files) {
  const synsets = new Map();
  for (const [file, pos] of Object.entries(DATA_POS)) {
    for (const line of files[file].split('\n')) {
      if (!/^\d{8} /.test(line)) continue;
      const bar = line.indexOf(' | ');
      const meta = (bar >= 0 ? line.slice(0, bar) : line).trim().split(/\s+/);
      const rawGloss = bar >= 0 ? line.slice(bar + 3).trim() : '';
      // Strip quoted example sentences (e.g. `; "what is the date today?"`) so random example words
      // do not pollute synset vectors or evict synonyms/hypernyms under MAX_TOKENS.
      const gloss = rawGloss.replace(/(?:\s*;\s*)?"[^"]*"/g, '').replace(/;\s*$/g, '').trim() || rawGloss;
      const wCnt = parseInt(meta[3], 16);
      const words = [];
      const adjMarkers = new Map();
      let i = 4;
      for (let w = 0; w < wCnt; w++, i += 2) {
        const raw = meta[i] || '';
        const marker = pos === 'a' ? /\((a|p|ip)\)$/.exec(raw)?.[1] || '' : '';
        const clean = raw.replace(/\([^)]*\)$/, '').replace(/_/g, ' ');
        words.push(clean);
        if (marker) adjMarkers.set(clean.toLowerCase(), marker);
      }
      const pCnt = parseInt(meta[i], 10);
      i += 1;
      const hypernyms = [];
      let isInstance = false;
      for (let p = 0; p < pCnt; p++, i += 4) {
        const sym = meta[i];
        if (sym === '@i') isInstance = true;
        // Hypernyms, and for an adjective satellite its head ("similar to"). A head
        // adjective's own "similar to" list fans out to dozens of satellites, so skip it.
        const satelliteHead = sym === '&' && meta[2] === 's';
        if (sym === '@' || sym === '@i' || satelliteHead) hypernyms.push(`${PTR_POS[meta[i + 2]]}${meta[i + 1]}`);
      }
      const frames = [];
      if (pos === 'v' && i < meta.length) {
        const fCnt = parseInt(meta[i], 10);
        i += 1;
        for (let k = 0; k < fCnt && i + 2 < meta.length; k++, i += 3) {
          if (meta[i] !== '+') break;
          frames.push([parseInt(meta[i + 1], 10), parseInt(meta[i + 2], 16)]);
        }
      }
      synsets.set(`${pos}${meta[0]}`, { words, gloss, hypernyms, frames, adjMarkers, isInstance });
    }
  }
  return synsets;
}

/** Transitivity ('t' | 'i' | 'b' | '') of `lemma` in verb synset `ss`. */
function verbTransitivityInSynset(ss, lemma) {
  if (!ss || !ss.frames.length) return '';
  const target = lemma.toLowerCase();
  const wordIdx = ss.words.findIndex((w) => w.toLowerCase() === target) + 1; // 1-based, 0 if not found
  const applicable = [];
  for (const [fNum, wNum] of ss.frames) {
    if (wNum === 0 || (wordIdx > 0 && wNum === wordIdx)) applicable.push(fNum);
  }
  return classifyFrames(applicable);
}

/** Adjective syntax marker ('a' | 'p' | 'ip' | '') of `lemma` in adj synset `ss`. */
function adjMarkerInSynset(ss, lemma) {
  if (!ss || !ss.adjMarkers.size) return '';
  return ss.adjMarkers.get(lemma.toLowerCase()) || '';
}

/** True when a WordNet noun synset is a proper noun (instance hypernym or capitalised lemma). */
function isProperNounSynset(ss, lemma) {
  if (!ss) return false;
  if (ss.isInstance) return true;
  const target = lemma.toLowerCase();
  const match = ss.words.find((w) => w.toLowerCase() === target);
  return !!match && /^[A-Z]/.test(match);
}

function parseIndexSense(text) {
  const lemmas = new Map();
  for (const line of text.split('\n')) {
    const parts = line.trim().split(' ');
    if (parts.length < 4) continue;
    const [key, offset, senseNo, tagCnt] = parts;
    const pct = key.indexOf('%');
    const lemma = key.slice(0, pct).replace(/_/g, ' ');
    const pos = SS_TYPE_POS[key[pct + 1]];
    if (!pos) continue;
    let entry = lemmas.get(lemma);
    if (!entry) lemmas.set(lemma, (entry = {}));
    (entry[pos] = entry[pos] || [])[parseInt(senseNo, 10) - 1] = {
      synset: `${pos}${offset}`,
      count: parseInt(tagCnt, 10) || 0,
    };
  }
  return lemmas;
}

async function main() {
  const glossTokens = loadGlossTokens();
  const files = await readDict(process.argv.slice(2));
  const synsets = parseData(files);
  const lemmas = parseIndexSense(files['index.sense']);

  const synsetIds = new Map();
  const synsetLines = [];
  const featuresFor = (key) => {
    if (synsetIds.has(key)) return synsetIds.get(key);
    const ss = synsets.get(key);
    const text = ss
      ? [ss.gloss, ss.words.join(' '), ...ss.hypernyms.map((h) => (synsets.get(h)?.words || []).join(' '))].join(' ; ')
      : '';
    const id = synsetLines.length;
    synsetLines.push(glossTokens(text).slice(0, MAX_TOKENS));
    synsetIds.set(key, id);
    return id;
  };
  /** Token ids in base 36, most frequent token first so common ids stay short. */
  const encodeSynsets = () => {
    const freq = new Map();
    for (const toks of synsetLines) for (const t of toks) freq.set(t, (freq.get(t) || 0) + 1);
    const vocab = [...freq.entries()].sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1)).map((e) => e[0]);
    const ids = new Map(vocab.map((t, i) => [t, i.toString(36)]));
    return { vocab, lines: synsetLines.map((toks) => toks.map((t) => ids.get(t)).sort().join(' ')) };
  };

  const wordLines = [];
  const monoPos = { n: [], v: [], a: [], r: [] };
  const verbGram = { t: [], i: [], b: [] };
  const adjGram = { a: [], p: [], ip: [] };
  let kept = 0;
  let senses = 0;
  let adjAnyMarked = 0;

  for (const lemma of [...lemmas.keys()].sort()) {
    const rawEntry = lemmas.get(lemma);
    const singleWord = !lemma.includes(' ');
    const entry = {};
    for (const p of Object.keys(rawEntry)) {
      const list = rawEntry[p].filter(Boolean);
      const clean = p === 'n' ? list.filter((s) => !isProperNounSynset(synsets.get(s.synset), lemma)) : list;
      if (clean.length) entry[p] = clean;
    }
    const posKeys = Object.keys(entry);
    const all = posKeys.flatMap((p) => entry[p]);
    if (!all.length) continue;
    const total = all.reduce((n, s) => n + s.count, 0);

    // Aggregate verb transitivity for every single-word verb (both monosemous and polysemous).
    if (singleWord && entry.v) {
      let hasT = false;
      let hasI = false;
      for (const s of entry.v.filter(Boolean)) {
        const g = verbTransitivityInSynset(synsets.get(s.synset), lemma);
        if (g === 't' || g === 'b') hasT = true;
        if (g === 'i' || g === 'b') hasI = true;
      }
      if (hasT && hasI) verbGram.b.push(lemma);
      else if (hasT) verbGram.t.push(lemma);
      else if (hasI) verbGram.i.push(lemma);
    }

    // Adjective syntax markers for single-word adjectives: uniform POS-level marker goes into
    // SENSE_FREQUENCY_ADJ_GRAMMAR; sense-specific markers also sit per-synset in SENSE_FREQUENCY_WORDS.
    if (singleWord && entry.a) {
      const adjList = entry.a.filter(Boolean);
      const markers = adjList.map((s) => adjMarkerInSynset(synsets.get(s.synset), lemma));
      const nonEmpty = markers.filter(Boolean);
      if (nonEmpty.length) {
        adjAnyMarked += 1;
        if (nonEmpty.length === adjList.length && new Set(nonEmpty).size === 1) {
          adjGram[nonEmpty[0]].push(lemma);
        }
      }
    }

    // Single-word monosemous lemma: record its sole modern WordNet POS.
    if (singleWord && all.length === 1) {
      monoPos[posKeys[0]].push(lemma);
      continue;
    }

    // Keep every single-word polysemous lemma (even when SemCor count is 0, keeping WordNet's
    // sense-number order) plus multi-word polysemous lemmas with at least MIN_TAGS SemCor tags.
    if (all.length < 2 || (!singleWord && total < MIN_TAGS)) continue;
    kept += 1;
    senses += all.length;
    const fields = ['n', 'v', 'a', 'r']
      .filter((p) => entry[p])
      .map((p) => {
        const cells = entry[p].filter(Boolean).map((s) => {
          const syn36 = featuresFor(s.synset).toString(36);
          const ss = synsets.get(s.synset);
          const gram = p === 'v' ? verbTransitivityInSynset(ss, lemma) : p === 'a' ? adjMarkerInSynset(ss, lemma) : '';
          return gram ? `${s.count}.${syn36}.${gram}` : `${s.count}.${syn36}`;
        });
        return `${p}:${cells.join(',')}`;
      });
    wordLines.push(`${lemma}\t${fields.join(';')}`);
  }

  const monoPosStr = ['n', 'v', 'a', 'r'].map((p) => `${p}:${monoPos[p].join(' ')}`).join('\n');
  const verbGramStr = ['t', 'i', 'b'].map((g) => `${g}:${verbGram[g].join(' ')}`).join('\n');
  const adjGramStr = ['a', 'p', 'ip'].map((g) => `${g}:${adjGram[g].join(' ')}`).join('\n');
  const monoCount = monoPos.n.length + monoPos.v.length + monoPos.a.length + monoPos.r.length;
  const verbCount = verbGram.t.length + verbGram.i.length + verbGram.b.length;
  const adjUniformCount = adjGram.a.length + adjGram.p.length + adjGram.ip.length;

  const header = `/**
 * GENERATED by scripts/build-sense-frequency.js. Do not edit by hand.
 *
 * SemCor sense tag counts, gloss tokens, primary POS and grammar frames from
 * Princeton WordNet 3.1 (${kept} polysemous lemmas, ${senses} senses,
 * ${synsetLines.length} synsets, ${monoCount} monosemous lemmas,
 * ${verbCount} verbs, ${adjAnyMarked} marked adjectives [${adjUniformCount} uniform]).
 *
 * WordNet 3.1 Copyright 2011 by Princeton University. All rights reserved.
 * Permission to use, copy, modify and distribute this software and database
 * and its documentation for any purpose and without fee or royalty is hereby
 * granted, provided that you agree to comply with the following copyright
 * notice and statements, including the disclaimer, and that the same appear
 * on ALL copies of the software, database and documentation, including
 * modifications that you make for internal use or for distribution.
 * THIS SOFTWARE AND DATABASE IS PROVIDED "AS IS" AND PRINCETON UNIVERSITY
 * MAKES NO REPRESENTATIONS OR WARRANTIES, EXPRESS OR IMPLIED. The name of
 * Princeton University or Princeton may not be used in advertising or
 * publicity pertaining to distribution of the software and/or database.
 *
 * words: one line per lemma, "lemma<TAB>pos:count.synset[.gram],...;pos:...",
 *   senses in WordNet sense-number order, synset index in base 36, optional
 *   per-synset grammar code (v: t/i/b; a: a/p/ip).
 * vocab: space-separated gloss tokens (see sense-gloss-tokens.ts), most frequent first.
 * synsets: one line per synset, space-separated base-36 indexes into vocab.
 * monoPos: "pos:word1 word2 ..." for single-word monosemous WordNet lemmas.
 * verbGrammar: "t|i|b:word1 word2 ..." for single-word WordNet verb transitivity.
 * adjGrammar: "a|p|ip:word1 word2 ..." for uniform single-word WordNet adjective syntax.
 */
`;
  const encoded = encodeSynsets();
  const body =
    `${header}export const SENSE_FREQUENCY_WORDS = ${JSON.stringify(wordLines.join('\n'))};\n\n` +
    `export const SENSE_FREQUENCY_VOCAB = ${JSON.stringify(encoded.vocab.join(' '))};\n\n` +
    `export const SENSE_FREQUENCY_SYNSETS = ${JSON.stringify(encoded.lines.join('\n'))};\n\n` +
    `export const SENSE_FREQUENCY_MONO_POS = ${JSON.stringify(monoPosStr)};\n\n` +
    `export const SENSE_FREQUENCY_VERB_GRAMMAR = ${JSON.stringify(verbGramStr)};\n\n` +
    `export const SENSE_FREQUENCY_ADJ_GRAMMAR = ${JSON.stringify(adjGramStr)};\n`;
  fs.writeFileSync(OUT, body);
  const gz = zlib.gzipSync(body, { level: 9 }).length;
  console.log(
    `Wrote ${path.relative(ROOT, OUT)}: ${kept} polysemous lemmas, ${senses} senses, ${synsetLines.length} synsets, ` +
      `${monoCount} monoPos, ${verbCount} verbs (t=${verbGram.t.length}, i=${verbGram.i.length}, b=${verbGram.b.length}), ` +
      `${adjAnyMarked} marked adj (${adjUniformCount} uniform: a=${adjGram.a.length}, p=${adjGram.p.length}, ip=${adjGram.ip.length}), ` +
      `${(body.length / 1024).toFixed(0)} KB raw, ${(gz / 1024).toFixed(0)} KB gzipped`,
  );
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
