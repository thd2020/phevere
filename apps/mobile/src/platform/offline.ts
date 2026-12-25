import {
  catalogFor,
  dictionaryService,
  extractTar,
  FreedictTeiStream,
  getCatalogItem,
  getHttp,
  isXz,
  KengdicCollector,
  parseCedict,
  parseCedictLine,
  parseFreedictTei,
  parseGcideCide,
  parseJmdictJson,
  parseJmdictLine,
  parseWordNetData,
  wantsArchiveMember,
  xzDecompress,
  type OfflineCatalogItem,
  type OfflineHit,
  type ParsedOfflineEntry,
  t,
} from '@phevere/core';
import type { Database } from 'sql.js';
import { hasNativeBridge, nativeCall } from './native';
import { loadPrefs } from './prefs';
import { flushNotebook, sqlJsVocabDb, writeDirect } from './sqljs-vocab-db';

export type { OfflineCatalogItem };

/** Packs the phone can unpack and hold; the 450 MB German TEI and full JMdict stay on desktop. */
export const OFFLINE_CATALOG: OfflineCatalogItem[] = catalogFor('phone');

export type CatalogStatus = OfflineCatalogItem & { installed: boolean; entryCount: number; createdAt?: number };

const INSERT_SQL =
  'INSERT INTO offline_entries (headword, language, pos, definition, pack_id, extra) VALUES (?, ?, ?, ?, ?, ?)';
const NATIVE_BATCH_ROWS = 1500;
const CHUNK_BYTES = 512 * 1024;

/** Null until probed; false in browser dev or against an older native shell without OfflineDb. */
let nativeOfflineSupported: boolean | null = null;

/** Serializes pack install/import/remove operations so concurrent calls cannot sweep each other's rows. */
let offlineOpChain: Promise<void> = Promise.resolve();

function serializeOfflineOp<T>(fn: () => Promise<T>): Promise<T> {
  const run = offlineOpChain.then(fn, fn);
  offlineOpChain = run.then(
    () => undefined,
    () => undefined,
  );
  return run;
}

function isUnknownMethod(err: unknown): boolean {
  return err instanceof Error && /Unknown method/i.test(err.message);
}

function canTryNativeOffline(): boolean {
  return hasNativeBridge() && nativeOfflineSupported !== false;
}

async function callNativeOffline<T>(method: string, params: unknown = {}, timeoutMs = 120_000): Promise<T | null> {
  if (!canTryNativeOffline()) return null;
  try {
    const out = await nativeCall<T>(method, params, timeoutMs);
    nativeOfflineSupported = true;
    return out;
  } catch (err) {
    if (isUnknownMethod(err)) {
      nativeOfflineSupported = false;
      return null;
    }
    throw err;
  }
}

function mapOfflineRows(rows: Array<Record<string, unknown>>): OfflineHit[] {
  return rows.map((r) => {
    let extra: { grammar?: string[]; labels?: string[] } | undefined;
    if (r.extra) {
      try {
        const parsed = typeof r.extra === 'string' ? JSON.parse(r.extra) : r.extra;
        if (parsed && typeof parsed === 'object') {
          const grammar = Array.isArray(parsed.grammar) ? parsed.grammar.map(String).filter(Boolean) : undefined;
          const labels = Array.isArray(parsed.labels) ? parsed.labels.map(String).filter(Boolean) : undefined;
          if (grammar?.length || labels?.length) {
            extra = { ...(grammar?.length ? { grammar } : {}), ...(labels?.length ? { labels } : {}) };
          }
        }
      } catch {
        /* ignore malformed extra JSON */
      }
    }
    return {
      headword: String(r.headword),
      language: String(r.language),
      pos: r.pos ? String(r.pos) : undefined,
      definition: String(r.definition),
      packId: String(r.pack_id),
      packName: r.pack_name ? String(r.pack_name) : undefined,
      ...(extra ? { extra } : {}),
    };
  });
}

async function listInstalledPackRows(): Promise<Array<Record<string, unknown>>> {
  const native = await callNativeOffline<{ packs?: Array<Record<string, unknown>> }>('offlineListPacks', {});
  if (native) return native.packs || [];
  await sqlJsVocabDb.ready();
  return sqlJsVocabDb.queryAll(`SELECT * FROM offline_packs ORDER BY created_at DESC`);
}

export async function lookupOfflineHits(
  headword: string,
  language?: string,
  limit = 20,
  extraForms: string[] = [],
): Promise<OfflineHit[]> {
  const q = (headword || '').trim();
  if (!q) return [];
  const forms = Array.from(
    new Set([q, ...extraForms].map((f) => (f || '').trim()).filter((f) => f && f.length <= 80)),
  );
  if (!forms.length) return [];

  const native = await callNativeOffline<{ rows?: Array<Record<string, unknown>> }>('offlineLookup', {
    forms,
    language: language || null,
    limit,
  });
  if (native) return mapOfflineRows(native.rows || []);

  await sqlJsVocabDb.ready();
  const matchSql = forms.map(() => 'e.headword = ? COLLATE NOCASE').join(' OR ');
  const rows = language
    ? await sqlJsVocabDb.queryAll(
        `SELECT e.*, p.name AS pack_name FROM offline_entries e
         LEFT JOIN offline_packs p ON p.id = e.pack_id
         WHERE (${matchSql}) AND e.language = ? LIMIT ?`,
        [...forms, language, limit],
      )
    : await sqlJsVocabDb.queryAll(
        `SELECT e.*, p.name AS pack_name FROM offline_entries e
         LEFT JOIN offline_packs p ON p.id = e.pack_id
         WHERE (${matchSql}) LIMIT ?`,
        [...forms, limit],
      );
  return mapOfflineRows(rows);
}

export async function listCatalogStatus(): Promise<CatalogStatus[]> {
  const rows = await listInstalledPackRows();
  const byId = new Map(rows.map((r) => [String(r.id), r]));
  return OFFLINE_CATALOG.map((c) => {
    const hit = byId.get(c.id);
    return {
      ...c,
      installed: Boolean(hit),
      entryCount: hit ? Number(hit.entry_count) || 0 : 0,
      createdAt: hit ? Number(hit.created_at) || undefined : undefined,
    };
  });
}

/** Settings → Offline inspector: bytes the pack's rows hold in the local database. */
export async function packStorageBytes(packId: string): Promise<number> {
  const native = await callNativeOffline<{ bytes?: number }>('offlinePackBytes', { packId });
  if (native) return Number(native.bytes) || 0;
  await sqlJsVocabDb.ready();
  const row = await sqlJsVocabDb.queryOne(
    `SELECT SUM(LENGTH(CAST(headword AS BLOB)) + LENGTH(CAST(definition AS BLOB)) +
            IFNULL(LENGTH(CAST(pos AS BLOB)), 0) + IFNULL(LENGTH(CAST(extra AS BLOB)), 0)) AS bytes
     FROM offline_entries WHERE pack_id = ?`,
    [packId],
  );
  return Number(row?.bytes) || 0;
}

export async function removePack(packId: string): Promise<void> {
  return serializeOfflineOp(async () => {
    const native = await callNativeOffline<{ ok?: boolean }>('offlineRemovePack', { packId });
    if (!native) {
      await sqlJsVocabDb.ready();
      await sqlJsVocabDb.runWrite(`DELETE FROM offline_entries WHERE pack_id = ?`, [packId]);
      await sqlJsVocabDb.runWrite(`DELETE FROM offline_packs WHERE id = ?`, [packId]);
      await flushNotebook();
    }
    await markInstalledPacksOnCore();
  });
}

type NativeRowTuple = [string, string, string | null, string, string | null];

function toNativeTuple(r: ParsedOfflineEntry): NativeRowTuple {
  return [
    r.headword,
    r.language,
    r.pos || null,
    r.definition,
    r.extra != null ? JSON.stringify(r.extra) : null,
  ];
}

/** Last index of a `<p>` or `<p ...>` opening tag (never matching `<pos>` or `<pr>`). */
function lastGcideParagraphStart(text: string): number {
  const re = /<p(?:\s[^>]*)?>/gi;
  let last = -1;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text))) last = m.index;
  return last;
}

interface ChunkParser {
  push(chunk: string): ParsedOfflineEntry[];
  finish(): ParsedOfflineEntry[];
}

function createChunkParser(item: OfflineCatalogItem): ChunkParser {
  if (item.format === 'freedict-tei') {
    let pending: ParsedOfflineEntry[] = [];
    const stream = new FreedictTeiStream(item.language, (rows) => {
      for (const r of rows) pending.push(r);
    });
    return {
      push(chunk: string) {
        stream.push(chunk);
        if (!pending.length) return [];
        const out = pending;
        pending = [];
        return out;
      },
      finish() {
        return [];
      },
    };
  }

  if (item.format === 'gcide') {
    let carry = '';
    return {
      push(chunk: string) {
        carry += chunk;
        const cut = lastGcideParagraphStart(carry);
        if (cut <= 0) return [];
        const ready = carry.slice(0, cut);
        carry = carry.slice(cut);
        return parseGcideCide(ready);
      },
      finish() {
        if (!carry.trim()) return [];
        const ready = carry;
        carry = '';
        return parseGcideCide(ready);
      },
    };
  }

  if (item.format === 'kengdic') {
    let carry = '';
    const collector = new KengdicCollector();
    return {
      push(chunk: string) {
        const merged = carry + chunk;
        const lastNl = merged.lastIndexOf('\n');
        if (lastNl < 0) {
          carry = merged;
          return [];
        }
        carry = merged.slice(lastNl + 1);
        for (const line of merged.slice(0, lastNl).split(/\r?\n/)) collector.addLine(line);
        return [];
      },
      finish() {
        if (carry) collector.addLine(carry);
        carry = '';
        return collector.entries();
      },
    };
  }

  // Line-oriented formats: cedict, jmdict, wordnet.
  let carry = '';
  const parseBlock = (block: string): ParsedOfflineEntry[] => {
    if (!block) return [];
    if (item.format === 'wordnet') return parseWordNetData(block);
    const out: ParsedOfflineEntry[] = [];
    const parseLine = item.format === 'jmdict' ? parseJmdictLine : parseCedictLine;
    for (const line of block.split(/\r?\n/)) {
      for (const row of parseLine(line)) out.push(row);
    }
    return out;
  };
  return {
    push(chunk: string) {
      const merged = carry + chunk;
      const lastNl = merged.lastIndexOf('\n');
      if (lastNl < 0) {
        carry = merged;
        return [];
      }
      carry = merged.slice(lastNl + 1);
      return parseBlock(merged.slice(0, lastNl));
    },
    finish() {
      const ready = carry;
      carry = '';
      return parseBlock(ready);
    },
  };
}

/**
 * Streams parsed dictionary rows directly into native on-disk `offline.sqlite` in small batches,
 * keeping peak JS and Java memory to a few megabytes regardless of pack size.
 */
async function importStreamsNative(
  item: OfflineCatalogItem,
  source: string,
  feed: (emit: (chunk: string, progressFraction: number) => Promise<void>, nextFile: () => Promise<void>) => Promise<void>,
  onProgress?: (done: number, total: number) => void,
): Promise<{ packId: string; count: number } | null> {
  const began = await callNativeOffline<{ ok?: boolean }>('offlineBeginPack', { id: item.id });
  if (!began) return null;

  let parser = createChunkParser(item);
  let batch: NativeRowTuple[] = [];
  let inserted = 0;
  let lastFraction = 0;

  const estimateTotal = (): number => {
    if (lastFraction >= 0.995) return Math.max(inserted, item.entries || inserted);
    if (lastFraction > 0.02 && inserted > 0) {
      return Math.max(inserted, Math.round(inserted / lastFraction));
    }
    return Math.max(inserted, item.entries || inserted || 1);
  };

  const flushBatch = async (force = false): Promise<void> => {
    while (batch.length >= NATIVE_BATCH_ROWS || (force && batch.length > 0)) {
      const slice = batch.length > NATIVE_BATCH_ROWS ? batch.splice(0, NATIVE_BATCH_ROWS) : batch.splice(0, batch.length);
      await nativeCall('offlineInsertBatch', { packId: item.id, rows: slice });
      inserted += slice.length;
      onProgress?.(inserted, estimateTotal());
      // Let Settings repaint smoothly during long imports.
      await new Promise((r) => setTimeout(r, 0));
    }
  };

  const enqueue = async (rows: ParsedOfflineEntry[]): Promise<void> => {
    for (const r of rows) batch.push(toNativeTuple(r));
    if (batch.length >= NATIVE_BATCH_ROWS) await flushBatch(false);
  };

  try {
    await feed(
      async (chunk, fraction) => {
        lastFraction = Math.max(lastFraction, Math.min(1, fraction));
        await enqueue(parser.push(chunk));
      },
      async () => {
        await enqueue(parser.finish());
        parser = createChunkParser(item);
      },
    );
    await enqueue(parser.finish());
    await flushBatch(true);
    if (inserted === 0) throw new Error(t('mobile.offline.error.noEntries', { name: item.name }));
    await nativeCall('offlineFinishPack', {
      id: item.id,
      name: item.name,
      language: item.language,
      source,
      count: inserted,
    });
    await markInstalledPacksOnCore();
    onProgress?.(inserted, inserted);
    return { packId: item.id, count: inserted };
  } catch (err) {
    await nativeCall('offlineAbortPack', { packId: item.id }).catch(() => undefined);
    throw err;
  }
}

/** Browser-dev fallback: puts a pack's rows into sql.js when no native bridge is present. */
async function fillPackSqlJs(
  database: Database,
  meta: { id: string; name: string; language: string; source?: string },
  entries: ParsedOfflineEntry[],
  onProgress?: (done: number, total: number) => void,
): Promise<void> {
  database.run(`DELETE FROM offline_entries WHERE pack_id = ?`, [meta.id]);
  database.run(`DELETE FROM offline_packs WHERE id = ?`, [meta.id]);
  database.run(
    `INSERT INTO offline_packs (id, name, language, source, entry_count, created_at) VALUES (?, ?, ?, ?, 0, ?)`,
    [meta.id, meta.name, meta.language, meta.source || null, Date.now()],
  );

  const stmt = database.prepare(INSERT_SQL);
  const chunk = 800;
  try {
    database.run('BEGIN');
    for (let i = 0; i < entries.length; i++) {
      const r = entries[i];
      stmt.bind([
        r.headword,
        r.language,
        r.pos || null,
        r.definition,
        meta.id,
        r.extra != null ? JSON.stringify(r.extra) : null,
      ]);
      stmt.step();
      stmt.reset();
      if (i > 0 && i % chunk === 0) {
        database.run('COMMIT');
        onProgress?.(i, entries.length);
        if (i % (chunk * 8) === 0) await new Promise((r) => setTimeout(r, 0));
        database.run('BEGIN');
      }
    }
    database.run('COMMIT');
  } catch (err) {
    try {
      database.run('ROLLBACK');
    } catch {
      /* ignore */
    }
    database.run(`DELETE FROM offline_entries WHERE pack_id = ?`, [meta.id]);
    database.run(`DELETE FROM offline_packs WHERE id = ?`, [meta.id]);
    throw err;
  } finally {
    stmt.free();
  }
  database.run(`UPDATE offline_packs SET entry_count = ? WHERE id = ?`, [entries.length, meta.id]);
}

async function writePackSqlJs(
  meta: { id: string; name: string; language: string; source?: string },
  entries: ParsedOfflineEntry[],
  onProgress?: (done: number, total: number) => void,
): Promise<{ packId: string; count: number }> {
  if (!entries.length) throw new Error(t('mobile.offline.error.noEntries', { name: meta.name }));
  await writeDirect(
    (database) => fillPackSqlJs(database, meta, entries, onProgress),
    (database) => fillPackSqlJs(database, meta, entries),
  );
  await flushNotebook();
  await markInstalledPacksOnCore();
  onProgress?.(entries.length, entries.length);
  return { packId: meta.id, count: entries.length };
}

async function gunzip(bytes: Uint8Array): Promise<Uint8Array> {
  if (typeof DecompressionStream === 'undefined') {
    throw new Error(t('mobile.offline.error.cannotInstall'));
  }
  const stream = new Blob([bytes as BlobPart]).stream().pipeThrough(new DecompressionStream('gzip'));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

async function downloadFirst(urls: string[]): Promise<Uint8Array> {
  const http = getHttp();
  let last = 'no URLs';
  for (const url of urls) {
    try {
      const res = await http.requestBytes(url, { timeoutMs: 120_000 });
      if (!res.ok) {
        last = `HTTP ${res.status} (${url})`;
        continue;
      }
      return res.bytes;
    } catch (err) {
      last = `${url}: ${err instanceof Error ? err.message : String(err)}`;
    }
  }
  throw new Error(t('mobile.offline.error.downloadFailed', { detail: last }));
}

function parsePack(item: OfflineCatalogItem, text: string): ParsedOfflineEntry[] {
  switch (item.format) {
    case 'cedict':
      return parseCedict(text);
    case 'wordnet':
      return parseWordNetData(text);
    case 'gcide':
      return parseGcideCide(text);
    case 'jmdict':
      return parseJmdictJson(text);
    case 'kengdic': {
      const c = new KengdicCollector();
      for (const line of text.split(/\r?\n/)) c.addLine(line);
      return c.entries();
    }
    default:
      return parseFreedictTei(text, item.language);
  }
}

async function importTextPackImpl(
  item: OfflineCatalogItem,
  text: string,
  onProgress?: (done: number, total: number) => void,
): Promise<{ packId: string; count: number }> {
  if (canTryNativeOffline()) {
    const out = await importStreamsNative(
      item,
      'import',
      async (emit) => {
        const total = Math.max(1, text.length);
        for (let pos = 0; pos < text.length; pos += CHUNK_BYTES) {
          const end = Math.min(text.length, pos + CHUNK_BYTES);
          await emit(text.slice(pos, end), end / total);
        }
      },
      onProgress,
    );
    if (out) return out;
  }
  return writePackSqlJs(
    { id: item.id, name: item.name, language: item.language, source: 'import' },
    parsePack(item, text),
    onProgress,
  );
}

export async function importTextPack(
  item: OfflineCatalogItem,
  text: string,
  onProgress?: (done: number, total: number) => void,
): Promise<{ packId: string; count: number }> {
  return serializeOfflineOp(() => importTextPackImpl(item, text, onProgress));
}

/** A step of a catalogue install; the caller words it in the interface language. */
export type PackStep = { step: 'download' } | { step: 'unpack' } | { step: 'import'; done: number; total: number };

interface NativeFetchResult {
  sessionId: string;
  totalBytes: number;
  files: Array<{ index: number; size: number }>;
}

async function tryNativeStreamingInstall(
  item: OfflineCatalogItem,
  onProgress?: (step: PackStep) => void,
): Promise<{ packId: string; count: number } | null> {
  if (!canTryNativeOffline() || item.archive === 'tar.xz') return null;
  let fetched: NativeFetchResult;
  try {
    fetched = await nativeCall<NativeFetchResult>(
      'offlineFetchPack',
      { urls: item.urls, archive: item.archive, format: item.format },
      300_000,
    );
  } catch (err) {
    if (isUnknownMethod(err)) return null;
    throw new Error(t('mobile.offline.error.downloadFailed', { detail: err instanceof Error ? err.message : String(err) }));
  }

  const progress = (done: number, total: number) => onProgress?.({ step: 'import', done, total });
  try {
    const totalBytes = Math.max(1, Number(fetched.totalBytes) || 1);
    const files = fetched.files || [];
    if (!files.length) throw new Error(t('mobile.offline.error.emptyArchive'));
    onProgress?.({ step: 'import', done: 0, total: item.entries || 1 });
    const out = await importStreamsNative(
      item,
      'catalog',
      async (emit, nextFile) => {
        let readSoFar = 0;
        for (let fi = 0; fi < files.length; fi++) {
          const f = files[fi];
          let offset = 0;
          let eof = false;
          while (!eof) {
            const res = await nativeCall<{ text?: string; nextOffset?: number; eof?: boolean }>('offlineReadChunk', {
              sessionId: fetched.sessionId,
              fileIndex: f.index,
              offset,
              maxBytes: CHUNK_BYTES,
            });
            const nextOffset = Number(res.nextOffset) || offset;
            readSoFar += Math.max(0, nextOffset - offset);
            offset = nextOffset;
            eof = Boolean(res.eof);
            if (res.text) await emit(res.text, readSoFar / totalBytes);
          }
          if (fi + 1 < files.length) await nextFile();
        }
      },
      progress,
    );
    return out;
  } finally {
    await nativeCall('offlineCloseSession', { sessionId: fetched.sessionId }).catch(() => undefined);
  }
}

async function downloadCatalogPackImpl(
  packId: string,
  onProgress?: (step: PackStep) => void,
): Promise<{ packId: string; count: number }> {
  const item = OFFLINE_CATALOG.find((c) => c.id === packId);
  if (!item) throw new Error(t('mobile.offline.error.unknownPack', { id: packId }));
  onProgress?.({ step: 'download' });

  // Android streams tar.gz/gz/plain archives straight to disk and feeds 512 KB chunks to JS.
  const streamed = await tryNativeStreamingInstall(item, onProgress);
  if (streamed) return streamed;

  const bytes = await downloadFirst(item.urls);
  const decoder = new TextDecoder('utf-8');
  const progress = (done: number, total: number) => onProgress?.({ step: 'import', done, total });
  if (item.archive === 'plain') {
    return importTextPackImpl(item, decoder.decode(bytes), progress);
  }
  onProgress?.({ step: 'unpack' });
  if (item.archive === 'gz') {
    return importTextPackImpl(item, decoder.decode(await gunzip(bytes)), progress);
  }
  const tar = item.archive === 'tar.xz' || isXz(bytes) ? xzDecompress(bytes) : await gunzip(bytes);
  const files = extractTar(tar, (name) => wantsArchiveMember(item.format, name));
  if (!files.length) throw new Error(t('mobile.offline.error.emptyArchive'));

  // Stream each tar member in 512 KB slices directly into native offline.sqlite without joining them.
  if (canTryNativeOffline()) {
    const totalBytes = Math.max(1, files.reduce((sum, f) => sum + f.bytes.length, 0));
    const out = await importStreamsNative(
      item,
      'catalog',
      async (emit, nextFile) => {
        let doneBytes = 0;
        for (let fi = 0; fi < files.length; fi++) {
          const text = decoder.decode(files[fi].bytes);
          const fileBytes = files[fi].bytes.length;
          const totalLen = Math.max(1, text.length);
          for (let pos = 0; pos < text.length; pos += CHUNK_BYTES) {
            const end = Math.min(text.length, pos + CHUNK_BYTES);
            const frac = (doneBytes + (fileBytes * end) / totalLen) / totalBytes;
            await emit(text.slice(pos, end), frac);
          }
          doneBytes += fileBytes;
          if (fi + 1 < files.length) await nextFile();
        }
      },
      progress,
    );
    if (out) return out;
  }

  const joined = files.map((f) => decoder.decode(f.bytes)).join('\n');
  return importTextPackImpl(item, joined, progress);
}

export async function downloadCatalogPack(
  packId: string,
  onProgress?: (step: PackStep) => void,
): Promise<{ packId: string; count: number }> {
  return serializeOfflineOp(() => downloadCatalogPackImpl(packId, onProgress));
}

const ISO3_TO_1: Record<string, string> = {
  eng: 'en',
  zho: 'zh',
  cmn: 'zh',
  jpn: 'ja',
  kor: 'ko',
  deu: 'de',
  fra: 'fr',
  fre: 'fr',
  spa: 'es',
  ita: 'it',
  por: 'pt',
  rus: 'ru',
  ukr: 'uk',
  nld: 'nl',
  dut: 'nl',
  pol: 'pl',
  ces: 'cs',
  cze: 'cs',
  swe: 'sv',
  dan: 'da',
  nob: 'nb',
  nor: 'no',
  fin: 'fi',
  hun: 'hu',
  ell: 'el',
  gre: 'el',
  tur: 'tr',
  ara: 'ar',
  heb: 'he',
  fas: 'fa',
  per: 'fa',
  hin: 'hi',
  tha: 'th',
  vie: 'vi',
  ind: 'id',
  cat: 'ca',
  ron: 'ro',
  rum: 'ro',
  hrv: 'hr',
  lat: 'la',
  epo: 'eo',
};

function teiSourceLanguage(pair: string | undefined, text: string): string {
  if (pair) {
    const src3 = pair.split('-')[0];
    if (ISO3_TO_1[src3]) return ISO3_TO_1[src3];
  }
  const header = text.slice(0, 4096);
  const xmlLang =
    header.match(/<text\b[^>]*\bxml:lang=["']([a-z]{2,3})(?:-[a-z0-9]+)?["']/i)?.[1] ||
    header.match(/<language\b[^>]*\bident=["']([a-z]{2,3})(?:-[a-z0-9]+)?["']/i)?.[1] ||
    header.match(/<orth\b[^>]*\bxml:lang=["']([a-z]{2,3})(?:-[a-z0-9]+)?["']/i)?.[1];
  if (xmlLang) {
    const lower = xmlLang.toLowerCase();
    return ISO3_TO_1[lower] || (lower.length === 2 ? lower : 'en');
  }
  if (pair) return pair.split('-')[0];
  return 'en';
}

function teiPackTitle(name: string, pair: string | undefined, text: string): string {
  const rawTitle = text.slice(0, 4096).match(/<title\b[^>]*>([^<]{2,80})<\/title>/i)?.[1]?.replace(/\s+/g, ' ').trim();
  if (rawTitle) return rawTitle;
  if (pair) return `FreeDict ${pair}`;
  const stem = name.replace(/^.*[\\/]/, '').replace(/\.tei$/i, '').trim();
  return stem || 'FreeDict TEI';
}

/** Which catalog pack a picked file belongs to, by its name and first bytes. */
export function packForFile(name: string, text: string, kind?: 'cedict'): OfflineCatalogItem {
  const lower = name.toLowerCase();
  const byId = (id: string) => OFFLINE_CATALOG.find((c) => c.id === id)!;
  if (kind === 'cedict' || lower.includes('cedict') || /\.u8$/.test(lower)) return byId('cc-cedict');
  if (lower.endsWith('.tei')) {
    const pair = (lower.match(/(?:^|[^a-z])([a-z]{3}-[a-z]{3})(?:[^a-z]|$)/) || [])[1];
    if (pair) {
      const hit = OFFLINE_CATALOG.find((c) => c.id === `freedict-${pair}`) || getCatalogItem?.(`freedict-${pair}`);
      if (hit) return hit;
    }
    const stem =
      lower
        .replace(/^.*[\\/]/, '')
        .replace(/\.tei$/i, '')
        .replace(/[^a-z0-9-]+/g, '-')
        .replace(/^-+|-+$/g, '') || 'custom';
    return {
      id: pair ? `freedict-${pair}` : `import-tei-${stem}`,
      name: teiPackTitle(name, pair, text),
      language: teiSourceLanguage(pair, text),
      license: '',
      sizeHint: '',
      consent: '',
      urls: [],
      format: 'freedict-tei',
      archive: 'plain',
      platforms: ['phone'],
      description: '',
      homepage: '',
    };
  }
  if (lower.endsWith('.json') && text.includes('"words"')) return byId('jmdict-eng-common');
  if (lower.endsWith('.tsv') || lower.includes('kengdic')) return byId('kengdic');
  if (/cide/i.test(lower)) return byId('webster-1913');
  if (/\.txt$/.test(lower)) return byId('cc-cedict');
  return byId('wordnet-3.1');
}

export async function importUserFile(
  name: string,
  text: string,
  kind?: 'cedict',
): Promise<{ packId: string; count: number }> {
  return importTextPack(packForFile(name, text, kind), text);
}

/** Tells lookups which packs are installed, so a word cached before a pack arrived is looked up again. */
export async function markInstalledPacksOnCore(sourcePrefs?: Record<string, boolean>): Promise<void> {
  const rows = await listInstalledPackRows().catch(() => []);
  const byId = new Map(rows.map((r) => [String(r.id), r]));
  const list = OFFLINE_CATALOG.map((c) => ({ ...c, installed: byId.has(c.id) }));
  let prefSources = sourcePrefs;
  if (!prefSources) {
    try {
      prefSources = loadPrefs().sources;
    } catch {
      prefSources = {};
    }
  }
  const installedIds = rows.map((r) => String(r.id)).filter(Boolean);
  dictionaryService.setOfflinePacks(installedIds);
  for (const pack of list) {
    const sourceName = pack.id === 'cc-cedict' ? 'CC-CEDICT' : pack.name;
    if (pack.installed) {
      dictionaryService.markOfflinePackAvailable(sourceName, prefSources[sourceName] !== false);
    } else {
      dictionaryService.setSourceEnabled?.(sourceName, false);
      const src = dictionaryService.getSourceStats?.()?.sources?.find((s) => s.name === sourceName);
      if (src) src.isAvailable = false;
    }
  }
}
