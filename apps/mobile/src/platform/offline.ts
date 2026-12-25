import {
  catalogFor,
  dictionaryService,
  extractTar,
  getCatalogItem,
  getHttp,
  isXz,
  KengdicCollector,
  parseCedict,
  parseFreedictTei,
  parseGcideCide,
  parseJmdictJson,
  parseWordNetData,
  wantsArchiveMember,
  xzDecompress,
  type OfflineCatalogItem,
  type OfflineHit,
  type ParsedOfflineEntry,
  t,
} from '@phevere/core';
import type { Database } from 'sql.js';
import { loadPrefs } from './prefs';
import { flushNotebook, sqlJsVocabDb, writeDirect } from './sqljs-vocab-db';

export type { OfflineCatalogItem };

/** Packs the phone can unpack and hold; the 450 MB German TEI and full JMdict stay on desktop. */
export const OFFLINE_CATALOG: OfflineCatalogItem[] = catalogFor('phone');

export type CatalogStatus = OfflineCatalogItem & { installed: boolean; entryCount: number; createdAt?: number };

const INSERT_SQL =
  'INSERT INTO offline_entries (headword, language, pos, definition, pack_id, extra) VALUES (?, ?, ?, ?, ?, ?)';

export async function lookupOfflineHits(
  headword: string,
  language?: string,
  limit = 20,
  extraForms: string[] = [],
): Promise<OfflineHit[]> {
  await sqlJsVocabDb.ready();
  const q = (headword || '').trim();
  if (!q) return [];
  const forms = Array.from(
    new Set([q, ...extraForms].map((f) => (f || '').trim()).filter((f) => f && f.length <= 80)),
  );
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
  return rows.map((r) => {
    let extra: { grammar?: string[]; labels?: string[] } | undefined;
    if (r.extra) {
      try {
        const parsed = typeof r.extra === 'string' ? JSON.parse(r.extra) : r.extra;
        if (parsed && typeof parsed === 'object') {
          const grammar = Array.isArray(parsed.grammar) ? parsed.grammar.map(String).filter(Boolean) : undefined;
          const labels = Array.isArray(parsed.labels) ? parsed.labels.map(String).filter(Boolean) : undefined;
          if (grammar?.length || labels?.length) extra = { ...(grammar?.length ? { grammar } : {}), ...(labels?.length ? { labels } : {}) };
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

export async function listCatalogStatus(): Promise<CatalogStatus[]> {
  await sqlJsVocabDb.ready();
  const rows = await sqlJsVocabDb.queryAll(`SELECT * FROM offline_packs ORDER BY created_at DESC`);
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
  await sqlJsVocabDb.ready();
  await sqlJsVocabDb.runWrite(`DELETE FROM offline_entries WHERE pack_id = ?`, [packId]);
  await sqlJsVocabDb.runWrite(`DELETE FROM offline_packs WHERE id = ?`, [packId]);
  await flushNotebook();
  await markInstalledPacksOnCore();
}

/** Puts a pack's rows in the notebook, replacing an older copy of the pack. */
async function fillPack(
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
        // Let the page repaint so Settings can show the import moving.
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

async function writePack(
  meta: { id: string; name: string; language: string; source?: string },
  entries: ParsedOfflineEntry[],
  onProgress?: (done: number, total: number) => void,
): Promise<{ packId: string; count: number }> {
  if (!entries.length) throw new Error(t('mobile.offline.error.noEntries', { name: meta.name }));
  // A word the pop-up saves during the install is in the newer file: the pack goes in again there.
  await writeDirect(
    (database) => fillPack(database, meta, entries, onProgress),
    (database) => fillPack(database, meta, entries),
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

export async function importTextPack(
  item: OfflineCatalogItem,
  text: string,
  onProgress?: (done: number, total: number) => void,
): Promise<{ packId: string; count: number }> {
  return writePack(
    { id: item.id, name: item.name, language: item.language, source: 'import' },
    parsePack(item, text),
    onProgress,
  );
}

/** A step of a catalogue install; the caller words it in the interface language. */
export type PackStep = { step: 'download' } | { step: 'unpack' } | { step: 'import'; done: number; total: number };

export async function downloadCatalogPack(
  packId: string,
  onProgress?: (step: PackStep) => void,
): Promise<{ packId: string; count: number }> {
  const item = OFFLINE_CATALOG.find((c) => c.id === packId);
  if (!item) throw new Error(t('mobile.offline.error.unknownPack', { id: packId }));
  onProgress?.({ step: 'download' });
  const bytes = await downloadFirst(item.urls);
  const decoder = new TextDecoder('utf-8');
  const progress = (done: number, total: number) => onProgress?.({ step: 'import', done, total });
  if (item.archive === 'plain') {
    return importTextPack(item, decoder.decode(bytes), progress);
  }
  onProgress?.({ step: 'unpack' });
  if (item.archive === 'gz') {
    return importTextPack(item, decoder.decode(await gunzip(bytes)), progress);
  }
  const tar = item.archive === 'tar.xz' || isXz(bytes) ? xzDecompress(bytes) : await gunzip(bytes);
  const files = extractTar(tar, (name) => wantsArchiveMember(item.format, name));
  if (!files.length) throw new Error(t('mobile.offline.error.emptyArchive'));
  const joined = files.map((f) => decoder.decode(f.bytes)).join('\n');
  return importTextPack(item, joined, progress);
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
  return stem || 'Imported TEI';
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
  const list = await listCatalogStatus();
  let prefSources = sourcePrefs;
  if (!prefSources) {
    try {
      prefSources = loadPrefs().sources;
    } catch {
      prefSources = {};
    }
  }
  const installedRows = await sqlJsVocabDb.queryAll(`SELECT id FROM offline_packs`).catch(() => []);
  const installedIds = installedRows.length
    ? installedRows.map((r) => String(r.id)).filter(Boolean)
    : list.filter((p) => p.installed).map((p) => p.id);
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
