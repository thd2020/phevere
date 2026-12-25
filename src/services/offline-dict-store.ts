/**
 * Offline dictionary packs stored in local SQLite (sql.js).
 * Import via user file upload or consent download from the shared catalog
 * (`packages/core/src/offline-catalog.ts`).
 *
 * Big dumps are read line by line from disk and written in batches, so the
 * 450 MB FreeDict German TEI or the 118 MB JMdict JSON never sit in memory whole.
 */

import { net } from 'electron';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { execFile } from 'child_process';
import { promisify } from 'util';
import * as readline from 'readline';
import { createReadStream } from 'fs';
import { getLocalDb, isLocalDbReady, localDbPath, markDirty, queryAll, queryOne, runBatch, runWrite } from './local-db';
import { formatNumber, t } from '@phevere/core/i18n/runtime';
import { wrapConsole } from '../logger';
import { getCatalogItem, OFFLINE_CATALOG, type OfflineCatalogItem } from './offline-catalog';
import {
  FreedictTeiStream,
  KengdicCollector,
  parseCedictLine,
  parseGcideCide,
  parseJmdictLine,
  parseWordNetData,
  wantsArchiveMember,
  type ParsedOfflineEntry,
} from '@phevere/core';

const console = wrapConsole('offline-dict');
const execFileAsync = promisify(execFile);
const UA = 'Phevere/1.0 (offline dictionary import; https://github.com/thd2020/phevere)';

const INSERT_ENTRY_SQL =
  'INSERT INTO offline_entries (headword, language, pos, definition, pack_id, extra) VALUES (?, ?, ?, ?, ?, ?)';
const INSERT_CHUNK = 1200;

export interface OfflinePack {
  id: string;
  name: string;
  language: string;
  source?: string;
  entryCount: number;
  createdAt: number;
}

import type { OfflineHit } from '@phevere/core';
export type { OfflineHit };

export type CatalogStatusItem = OfflineCatalogItem & {
  installed: boolean;
  entryCount: number;
};

export async function ensureOfflineReady(): Promise<void> {
  await getLocalDb();
}

export async function listPacks(): Promise<OfflinePack[]> {
  await ensureOfflineReady();
  const rows = await queryAll(`SELECT * FROM offline_packs ORDER BY created_at DESC`);
  return rows.map((r) => ({
    id: String(r.id),
    name: String(r.name),
    language: String(r.language),
    source: r.source ? String(r.source) : undefined,
    entryCount: Number(r.entry_count) || 0,
    createdAt: Number(r.created_at) || 0,
  }));
}

export async function listCatalogStatus(): Promise<CatalogStatusItem[]> {
  let installed: OfflinePack[] = [];
  try {
    installed = await listPacks();
  } catch {
    installed = [];
  }
  const byId = new Map(installed.map((p) => [p.id, p]));
  return OFFLINE_CATALOG.map((c) => ({
    ...c,
    installed: byId.has(c.id),
    entryCount: byId.get(c.id)?.entryCount || 0,
  }));
}

/** Settings → Offline inspector: bytes the pack's rows hold, and the database file they live in. */
export async function packDetails(packId: string): Promise<{ installedBytes: number; storedAt: string } | null> {
  await ensureOfflineReady();
  const row = await queryOne(
    `SELECT SUM(LENGTH(CAST(headword AS BLOB)) + LENGTH(CAST(definition AS BLOB)) +
            IFNULL(LENGTH(CAST(pos AS BLOB)), 0) + IFNULL(LENGTH(CAST(extra AS BLOB)), 0)) AS bytes
     FROM offline_entries WHERE pack_id = ?`,
    [packId],
  );
  return { installedBytes: Number(row?.bytes) || 0, storedAt: localDbPath() };
}

export async function removePack(packId: string): Promise<void> {
  await ensureOfflineReady();
  await runWrite(`DELETE FROM offline_entries WHERE pack_id = ?`, [packId]);
  await runWrite(`DELETE FROM offline_packs WHERE id = ?`, [packId]);
  try {
    await runWrite('VACUUM');
  } catch (err) {
    console.warn('VACUUM after removePack failed', err);
  }
}

export async function lookupOffline(
  headword: string,
  language?: string,
  limit = 20,
  extraForms: string[] = [],
): Promise<OfflineHit[]> {
  if (!isLocalDbReady()) return [];
  const q = (headword || '').trim();
  if (!q) return [];
  const forms = Array.from(
    new Set(
      [q, ...extraForms]
        .map((f) => (f || '').trim())
        .filter((f) => f && f.length <= 80),
    ),
  );
  const matchSql = forms.map(() => 'e.headword = ? COLLATE NOCASE').join(' OR ');
  const rows = language
    ? await queryAll(
        `SELECT e.*, p.name AS pack_name FROM offline_entries e
         LEFT JOIN offline_packs p ON p.id = e.pack_id
         WHERE (${matchSql}) AND e.language = ? LIMIT ?`,
        [...forms, language, limit],
      )
    : await queryAll(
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

type PackMeta = { id: string; name: string; language: string; source?: string };

/** Download and import progress for Settings → Offline; fraction is null while a step has no known size. */
export type PackProgressFn = (p: { fraction: number | null; label: string }) => void;

/** Replaces a pack's rows in batches; a failed import removes what it wrote. */
class PackWriter {
  private pending: ParsedOfflineEntry[] = [];
  private count = 0;

  private constructor(
    private meta: PackMeta,
    private onFlush?: (count: number) => void,
  ) {}

  static async begin(meta: PackMeta, onFlush?: (count: number) => void): Promise<PackWriter> {
    await ensureOfflineReady();
    const existing = await queryOne(`SELECT id FROM offline_packs WHERE id = ?`, [meta.id]);
    if (existing) {
      await runWrite(`DELETE FROM offline_entries WHERE pack_id = ?`, [meta.id]);
      await runWrite(`DELETE FROM offline_packs WHERE id = ?`, [meta.id]);
    }
    await runWrite(
      `INSERT INTO offline_packs (id, name, language, source, entry_count, created_at) VALUES (?, ?, ?, ?, 0, ?)`,
      [meta.id, meta.name, meta.language, meta.source || null, Date.now()],
    );
    return new PackWriter(meta, onFlush);
  }

  add(rows: ParsedOfflineEntry[]): void {
    for (const r of rows) this.pending.push(r);
  }

  get full(): boolean {
    return this.pending.length >= INSERT_CHUNK;
  }

  async flush(): Promise<void> {
    while (this.pending.length) {
      const slice = this.pending.splice(0, INSERT_CHUNK);
      await runBatch(
        INSERT_ENTRY_SQL,
        slice.map((r) => [
          r.headword,
          r.language,
          r.pos || null,
          r.definition,
          this.meta.id,
          r.extra != null ? JSON.stringify(r.extra) : null,
        ]),
      );
      this.count += slice.length;
      this.onFlush?.(this.count);
    }
  }

  async finish(): Promise<{ packId: string; count: number }> {
    await this.flush();
    if (!this.count) {
      await removePack(this.meta.id);
      throw new Error(`No entries parsed for ${this.meta.name}`);
    }
    await runWrite(`UPDATE offline_packs SET entry_count = ? WHERE id = ?`, [this.count, this.meta.id]);
    markDirty();
    console.log('Imported pack', { packId: this.meta.id, count: this.count });
    return { packId: this.meta.id, count: this.count };
  }

  async abort(): Promise<void> {
    this.pending = [];
    try {
      await removePack(this.meta.id);
    } catch {
      /* ignore */
    }
  }
}

async function writePack(meta: PackMeta, entries: ParsedOfflineEntry[]): Promise<{ packId: string; count: number }> {
  if (!entries.length) throw new Error(`No entries parsed for ${meta.name}`);
  const writer = await PackWriter.begin(meta);
  try {
    writer.add(entries);
    return await writer.finish();
  } catch (e) {
    await writer.abort();
    throw e;
  }
}

/** Read a UTF-8 file line by line, flushing the writer between lines when it fills up. */
async function eachLine(file: string, writer: PackWriter, onLine: (line: string) => void): Promise<void> {
  const rl = readline.createInterface({
    input: createReadStream(file, { encoding: 'utf8' }),
    crlfDelay: Infinity,
  });
  for await (const line of rl) {
    onLine(line);
    if (writer.full) await writer.flush();
  }
}

/** Bytes as megabytes with one decimal, in the interface language's digits. */
function mb(n: number): string {
  return formatNumber(n / (1024 * 1024), { minimumFractionDigits: 1, maximumFractionDigits: 1 });
}

const DOWNLOAD_TIMEOUT_MS = 25_000;

async function downloadBuffer(urls: string[], onProgress?: PackProgressFn): Promise<Buffer> {
  let last = 'no URLs';
  for (const url of urls) {
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout> | null = null;
    const bumpTimeout = () => {
      if (timer) clearTimeout(timer);
      timer = setTimeout(() => controller.abort(), DOWNLOAD_TIMEOUT_MS);
      timer.unref?.();
    };
    try {
      console.log('Downloading', url);
      bumpTimeout();
      const response = await net.fetch(url, { headers: { 'User-Agent': UA }, signal: controller.signal });
      if (!response.ok) {
        last = `HTTP ${response.status} (${url})`;
        continue;
      }
      const total = Number(response.headers.get('content-length')) || 0;
      if (!onProgress || !response.body) {
        bumpTimeout();
        return Buffer.from(await response.arrayBuffer());
      }
      // Read the body in chunks so Settings can show how far the download has got.
      const reader = response.body.getReader();
      const chunks: Uint8Array[] = [];
      let done = 0;
      let lastSent = 0;
      onProgress({ fraction: total ? 0 : null, label: t('main.offline.progress.downloading') });
      try {
        for (;;) {
          bumpTimeout();
          const { done: end, value } = await reader.read();
          if (end) break;
          if (!value) continue;
          chunks.push(value);
          done += value.length;
          const now = Date.now();
          if (now - lastSent > 120) {
            lastSent = now;
            onProgress({
              fraction: total ? Math.min(1, done / total) : null,
              label: total
                ? t('main.offline.progress.downloadingOf', { done: mb(done), total: mb(total) })
                : t('main.offline.progress.downloadingSize', { done: mb(done) }),
            });
          }
        }
      } finally {
        await reader.cancel().catch((): undefined => undefined);
        reader.releaseLock();
      }
      return Buffer.concat(chunks.map((c) => Buffer.from(c.buffer, c.byteOffset, c.byteLength)));
    } catch (e) {
      last = `${url}: ${e instanceof Error ? e.message : String(e)}`;
    } finally {
      if (timer) clearTimeout(timer);
    }
  }
  throw new Error(t('main.offline.downloadFailed', { reason: last }));
}

function mkWork(label: string): string {
  const dir = path.join(os.tmpdir(), `phevere-${label}-${Date.now()}`);
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

function rmWork(dir: string): void {
  try {
    fs.rmSync(dir, { recursive: true, force: true });
  } catch {
    /* ignore */
  }
}

function walkFiles(root: string, pred: (name: string) => boolean): string[] {
  const out: string[] = [];
  const stack = [root];
  while (stack.length) {
    const dir = stack.pop()!;
    let ents: fs.Dirent[];
    try {
      ents = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const e of ents) {
      const full = path.join(dir, e.name);
      if (e.isDirectory()) stack.push(full);
      else if (pred(e.name)) out.push(full);
    }
  }
  return out.sort();
}

/** bsdtar (Windows, macOS) and GNU tar both read .tar.gz and .tar.xz. */
async function extractArchive(archivePath: string, destDir: string): Promise<void> {
  fs.mkdirSync(destDir, { recursive: true });
  await execFileAsync('tar', ['-xf', archivePath, '-C', destDir], {
    windowsHide: true,
    maxBuffer: 16 * 1024 * 1024,
  });
}

/**
 * Import a JSONL / JSON array file:
 * { "headword": "...", "definition": "...", "pos"?: "...", "language"?: "en" }
 */
export async function importJsonFile(
  filePath: string,
  opts?: { packId?: string; name?: string; language?: string },
): Promise<{ packId: string; count: number }> {
  const raw = fs.readFileSync(filePath, 'utf8');
  let items: any[] = [];
  const trimmed = raw.trim();
  if (trimmed.startsWith('[')) {
    items = JSON.parse(trimmed);
  } else {
    items = trimmed
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter(Boolean)
      .map((l) => JSON.parse(l));
  }

  const packId = opts?.packId || `json-${Date.now()}`;
  const language = opts?.language || 'en';
  const entries: ParsedOfflineEntry[] = [];
  for (const item of items) {
    const headword = String(item.headword || item.word || item.lemma || '').trim();
    const definition = String(item.definition || item.meaning || item.gloss || '').trim();
    if (!headword || !definition) continue;
    entries.push({
      headword,
      language: String(item.language || language),
      pos: item.pos || item.partOfSpeech || undefined,
      definition,
    });
  }
  return writePack(
    {
      id: packId,
      name: opts?.name || path.basename(filePath),
      language,
      source: 'user-upload',
    },
    entries,
  );
}

/** Import uncompressed CC-CEDICT text (UTF-8). */
export async function importCedictTextFile(
  filePath: string,
  packId = 'cc-cedict',
): Promise<{ packId: string; count: number }> {
  return importFiles({ id: packId, name: 'CC-CEDICT', language: 'zh', source: filePath }, 'cedict', [filePath]);
}

/** Parse the unpacked files of one pack format into the pack's rows. */
async function importFiles(
  meta: PackMeta,
  format: OfflineCatalogItem['format'],
  files: string[],
  onProgress?: PackProgressFn,
): Promise<{ packId: string; count: number }> {
  onProgress?.({ fraction: null, label: t('main.offline.progress.importing') });
  const writer = await PackWriter.begin(
    meta,
    onProgress ? (n) => onProgress({ fraction: null, label: t('main.offline.progress.importingCount', { count: n }) }) : undefined,
  );
  try {
    for (const file of files) {
      switch (format) {
        case 'wordnet':
          writer.add(parseWordNetData(fs.readFileSync(file, 'utf8')));
          break;
        case 'gcide':
          writer.add(parseGcideCide(fs.readFileSync(file, 'utf8')));
          break;
        case 'cedict':
          await eachLine(file, writer, (line) => writer.add(parseCedictLine(line)));
          break;
        case 'jmdict':
          await eachLine(file, writer, (line) => writer.add(parseJmdictLine(line)));
          break;
        case 'freedict-tei': {
          const tei = new FreedictTeiStream(meta.language, (rows) => writer.add(rows));
          await eachLine(file, writer, (line) => tei.push(`${line}\n`));
          break;
        }
        case 'kengdic': {
          const collector = new KengdicCollector();
          await eachLine(file, writer, (line) => collector.addLine(line));
          writer.add(collector.entries());
          break;
        }
        default:
          throw new Error(`No importer for ${format}`);
      }
      await writer.flush();
    }
    return await writer.finish();
  } catch (e) {
    await writer.abort();
    throw e;
  }
}

const inFlightDownloads = new Map<
  string,
  { promise: Promise<{ packId: string; count: number }>; listeners: Set<PackProgressFn> }
>();

/** Download a catalog pack, unpack it to a temp folder and import it. Call only after the user agreed. */
export async function downloadCatalogPack(
  packId: string,
  onProgress?: PackProgressFn,
): Promise<{ packId: string; count: number }> {
  const item = getCatalogItem(packId);
  if (!item) throw new Error(`Unknown catalog pack: ${packId}`);
  const active = inFlightDownloads.get(item.id);
  if (active) {
    if (onProgress) active.listeners.add(onProgress);
    return active.promise;
  }
  const listeners = new Set<PackProgressFn>(onProgress ? [onProgress] : []);
  const emitProgress: PackProgressFn = (p) => {
    for (const fn of listeners) {
      try {
        fn(p);
      } catch {
        /* a closed window must not stop the import */
      }
    }
  };
  const promise = (async () => {
    const work = mkWork(item.id);
    try {
      const buf = await downloadBuffer(item.urls, emitProgress);
      emitProgress({ fraction: null, label: t('main.offline.progress.unpacking') });
      let files: string[];
      if (item.archive === 'plain' || item.archive === 'gz') {
        const file = path.join(work, 'pack.txt');
        if (item.archive === 'gz') {
          const zlib = await import('zlib');
          fs.writeFileSync(file, await promisify(zlib.gunzip)(buf));
        } else {
          fs.writeFileSync(file, buf);
        }
        files = [file];
      } else {
        const archive = path.join(work, `pack.${item.archive}`);
        fs.writeFileSync(archive, buf);
        const dest = path.join(work, 'out');
        await extractArchive(archive, dest);
        files = walkFiles(dest, (n) => wantsArchiveMember(item.format, n));
      }
      if (!files.length) throw new Error(`${item.name}: the download had no dictionary files`);
      return await importFiles(
        { id: item.id, name: item.name, language: item.language, source: item.urls[0] },
        item.format,
        files,
        emitProgress,
      );
    } finally {
      rmWork(work);
    }
  })().finally(() => {
    inFlightDownloads.delete(item.id);
  });
  inFlightDownloads.set(item.id, { promise, listeners });
  return promise;
}

/** Kept for the `offline-download-cedict` IPC channel. */
export async function downloadAndImportCedict(): Promise<{ packId: string; count: number }> {
  return downloadCatalogPack('cc-cedict');
}
