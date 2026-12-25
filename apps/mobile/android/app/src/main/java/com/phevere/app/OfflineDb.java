package com.phevere.app;

import android.content.Context;
import android.content.SharedPreferences;
import android.database.Cursor;
import android.database.sqlite.SQLiteDatabase;
import android.database.sqlite.SQLiteStatement;
import android.util.Log;

import androidx.annotation.Nullable;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.File;
import java.util.ArrayList;
import java.util.List;

/**
 * Dedicated on-disk SQLite store for offline dictionary packs, stored in the no-backup directory.
 *
 * Keeping offline dictionaries separate from the in-memory sql.js notebook (`phevere.sqlite`)
 * prevents 50-150 MB dictionary packs from being held in WebView WASM memory or serialized as
 * Base64 JSON across the bridge on startup and on every word save. All pages in this process
 * (MainActivity, StripActivity, OverlayService) query this single on-disk database directly.
 */
final class OfflineDb {
  private static final String TAG = "OfflineDb";
  private static final String FILE = "offline.sqlite";
  private static final String PREFS = "offline_db";
  private static final String KEY_MIGRATED = "migrated_v1";
  private static final long NOTEBOOK_CHECK_BYTES = 4L * 1024 * 1024;
  private static final String INSERT_SQL =
      "INSERT INTO offline_entries (headword, language, pos, definition, pack_id, extra) VALUES (?, ?, ?, ?, ?, ?)";

  private static SQLiteDatabase db;
  private static volatile boolean migrationChecked;
  private static volatile long lastCheckedLen = -1;
  private static volatile long lastCheckedMtime = -1;

  private OfflineDb() {}

  static File dbFile(Context ctx) {
    return new File(ctx.getNoBackupFilesDir(), FILE);
  }

  /** Reset in-memory migration fast-path cache for instrumented tests. */
  static void resetMigrationCheckForTest() {
    synchronized (Notebook.class) {
      migrationChecked = false;
      lastCheckedLen = -1;
      lastCheckedMtime = -1;
    }
  }

  /** Execute a PRAGMA that may return a result row (rawQuery avoids Android execSQL quirks). */
  private static void pragma(SQLiteDatabase target, String sql) {
    try (Cursor c = target.rawQuery(sql, null)) {
      c.moveToFirst();
    } catch (Exception e) {
      Log.w(TAG, "PRAGMA failed: " + sql, e);
    }
  }

  private static long queryLong(SQLiteDatabase target, String sql, @Nullable String[] args) {
    try (Cursor c = target.rawQuery(sql, args)) {
      return c.moveToFirst() ? c.getLong(0) : 0L;
    }
  }

  private static boolean hasTable(SQLiteDatabase target, String name) {
    return queryLong(
        target,
        "SELECT COUNT(*) FROM sqlite_master WHERE type='table' AND name=?",
        new String[] {name}) > 0;
  }

  static synchronized SQLiteDatabase open(Context ctx) {
    if (db != null && db.isOpen()) return db;
    File file = dbFile(ctx);
    File parent = file.getParentFile();
    if (parent != null && !parent.exists()) parent.mkdirs();
    boolean fresh = !file.exists() || file.length() == 0;
    // NO_LOCALIZED_COLLATORS stops AOSP from creating android_metadata before openDatabase returns,
    // so PRAGMA auto_vacuum=INCREMENTAL takes effect on page 0 for new databases.
    SQLiteDatabase target = SQLiteDatabase.openDatabase(
        file.getPath(),
        null,
        SQLiteDatabase.OPEN_READWRITE | SQLiteDatabase.CREATE_IF_NECESSARY | SQLiteDatabase.NO_LOCALIZED_COLLATORS);
    if (fresh) pragma(target, "PRAGMA auto_vacuum=INCREMENTAL");
    pragma(target, "PRAGMA journal_mode=WAL");
    pragma(target, "PRAGMA synchronous=NORMAL");
    target.execSQL(
        "CREATE TABLE IF NOT EXISTS offline_packs ("
            + "id TEXT PRIMARY KEY, "
            + "name TEXT NOT NULL, "
            + "language TEXT NOT NULL, "
            + "source TEXT, "
            + "entry_count INTEGER NOT NULL DEFAULT 0, "
            + "created_at INTEGER NOT NULL)");
    target.execSQL(
        "CREATE TABLE IF NOT EXISTS offline_entries ("
            + "id INTEGER PRIMARY KEY AUTOINCREMENT, "
            + "headword TEXT NOT NULL, "
            + "language TEXT NOT NULL, "
            + "pos TEXT, "
            + "definition TEXT NOT NULL, "
            + "pack_id TEXT NOT NULL, "
            + "extra TEXT)");
    target.execSQL(
        "CREATE INDEX IF NOT EXISTS idx_offline_head_lang "
            + "ON offline_entries(headword COLLATE NOCASE, language)");
    target.execSQL(
        "CREATE INDEX IF NOT EXISTS idx_offline_pack ON offline_entries(pack_id)");
    db = target;
    return db;
  }

  /**
   * Moves any legacy offline packs out of `phevere.sqlite` into `offline.sqlite` directly on disk
   * and shrinks `phevere.sqlite` with VACUUM before Notebook.read allocates any memory for it.
   * Safe to call repeatedly: tracks (size, mtime) so even large (>4 MB) personal notebooks are
   * checked at most once per file modification.
   *
   * Lock ordering: always acquires Notebook.class before OfflineDb.class (matching Notebook.read)
   * so concurrent startup calls never deadlock.
   */
  static void migrateFromNotebookIfNeeded(Context ctx, File notebookFile) {
    if (notebookFile == null || !notebookFile.isFile()) return;
    long len = notebookFile.length();
    if (len == 0) return;
    long mtime = notebookFile.lastModified();
    if (migrationChecked && (len < NOTEBOOK_CHECK_BYTES || (len == lastCheckedLen && mtime == lastCheckedMtime))) {
      return;
    }
    synchronized (Notebook.class) {
      migrateLocked(ctx, notebookFile);
    }
  }

  private static void migrateLocked(Context ctx, File notebookFile) {
    if (!notebookFile.isFile()) return;
    long len = notebookFile.length();
    if (len == 0) return;
    long mtime = notebookFile.lastModified();
    if (migrationChecked && (len < NOTEBOOK_CHECK_BYTES || (len == lastCheckedLen && mtime == lastCheckedMtime))) {
      return;
    }
    SharedPreferences prefs = ctx.getSharedPreferences(PREFS, Context.MODE_PRIVATE);
    if (prefs.getBoolean(KEY_MIGRATED, false) && len < NOTEBOOK_CHECK_BYTES) {
      lastCheckedLen = len;
      lastCheckedMtime = mtime;
      migrationChecked = true;
      return;
    }

    boolean hasPacks = false;
    boolean hasEntries = false;
    long packCount = 0;
    long entryCount = 0;
    long freelist = 0;

    try {
      SQLiteDatabase probe = SQLiteDatabase.openDatabase(
          notebookFile.getPath(), null, SQLiteDatabase.OPEN_READONLY | SQLiteDatabase.NO_LOCALIZED_COLLATORS);
      try {
        hasPacks = hasTable(probe, "offline_packs");
        hasEntries = hasTable(probe, "offline_entries");
        if (hasPacks) packCount = queryLong(probe, "SELECT COUNT(*) FROM offline_packs", null);
        if (hasEntries) entryCount = queryLong(probe, "SELECT COUNT(*) FROM offline_entries", null);
        freelist = queryLong(probe, "PRAGMA freelist_count", null);
      } finally {
        probe.close();
      }

      if (packCount > 0 && hasEntries) {
        synchronized (OfflineDb.class) {
          SQLiteDatabase target = open(ctx);
          target.execSQL("ATTACH DATABASE ? AS legacy", new Object[] {notebookFile.getPath()});
          try {
            // Query packs missing entries before INSERT so SQLite never re-checks the table
            // while inserting into it (avoids the Halloween problem).
            List<String> packsToCopy = new ArrayList<>();
            try (Cursor c = target.rawQuery(
                "SELECT p.id FROM legacy.offline_packs p "
                    + "WHERE NOT EXISTS (SELECT 1 FROM main.offline_entries m WHERE m.pack_id = p.id LIMIT 1)",
                null)) {
              while (c.moveToNext()) packsToCopy.add(c.getString(0));
            }
            target.beginTransaction();
            try {
              target.execSQL(
                  "INSERT OR IGNORE INTO main.offline_packs (id, name, language, source, entry_count, created_at) "
                      + "SELECT id, name, language, source, entry_count, created_at FROM legacy.offline_packs");
              for (String packId : packsToCopy) {
                target.execSQL(
                    "INSERT INTO main.offline_entries (headword, language, pos, definition, pack_id, extra) "
                        + "SELECT headword, language, pos, definition, pack_id, extra "
                        + "FROM legacy.offline_entries WHERE pack_id = ?",
                    new Object[] {packId});
              }
              target.setTransactionSuccessful();
            } finally {
              target.endTransaction();
            }
          } finally {
            try {
              target.execSQL("DETACH DATABASE legacy");
            } catch (Exception e) {
              Log.w(TAG, "Failed to detach legacy notebook", e);
            }
          }
          pragma(target, "PRAGMA wal_checkpoint(PASSIVE)");
        }
      }

      if (packCount > 0 || entryCount > 0 || freelist > 256) {
        SQLiteDatabase legacy = SQLiteDatabase.openDatabase(
            notebookFile.getPath(), null, SQLiteDatabase.OPEN_READWRITE | SQLiteDatabase.NO_LOCALIZED_COLLATORS);
        try {
          if (hasEntries && entryCount > 0) legacy.execSQL("DELETE FROM offline_entries");
          if (hasPacks && packCount > 0) legacy.execSQL("DELETE FROM offline_packs");
          legacy.execSQL("VACUUM");
          // sql.js reads the single phevere.sqlite file, so leave no WAL/SHM sidecars behind.
          pragma(legacy, "PRAGMA journal_mode=DELETE");
        } finally {
          legacy.close();
        }
      }

      prefs.edit().putBoolean(KEY_MIGRATED, true).apply();
      lastCheckedLen = notebookFile.length();
      lastCheckedMtime = notebookFile.lastModified();
      migrationChecked = true;
    } catch (Throwable t) {
      Log.w(TAG, "Legacy offline migration failed", t);
    }
  }

  private static void ensureMigrated(Context ctx) {
    migrateFromNotebookIfNeeded(ctx, new File(ctx.getFilesDir(), Notebook.FILE));
  }

  static JSONObject lookup(Context ctx, JSONObject p) throws Exception {
    ensureMigrated(ctx);
    return lookupLocked(ctx, p);
  }

  private static synchronized JSONObject lookupLocked(Context ctx, JSONObject p) throws Exception {
    JSONArray formsArr = p.optJSONArray("forms");
    List<String> forms = new ArrayList<>();
    if (formsArr != null) {
      for (int i = 0; i < formsArr.length(); i++) {
        if (formsArr.isNull(i)) continue;
        String f = formsArr.optString(i, "").trim();
        if (!f.isEmpty() && f.length() <= 80 && !forms.contains(f)) forms.add(f);
      }
    }
    JSONArray outRows = new JSONArray();
    if (forms.isEmpty()) return new JSONObject().put("rows", outRows);

    String language = p.isNull("language") ? null : p.optString("language", "").trim();
    if (language != null && language.isEmpty()) language = null;
    int limit = Math.max(1, Math.min(200, p.optInt("limit", 20)));

    StringBuilder match = new StringBuilder();
    List<String> args = new ArrayList<>();
    for (int i = 0; i < forms.size(); i++) {
      if (i > 0) match.append(" OR ");
      match.append("e.headword = ? COLLATE NOCASE");
      args.add(forms.get(i));
    }
    String sql;
    if (language != null) {
      sql =
          "SELECT e.headword, e.language, e.pos, e.definition, e.pack_id, e.extra, p.name AS pack_name "
              + "FROM offline_entries e LEFT JOIN offline_packs p ON p.id = e.pack_id "
              + "WHERE (" + match + ") AND e.language = ? LIMIT ?";
      args.add(language);
    } else {
      sql =
          "SELECT e.headword, e.language, e.pos, e.definition, e.pack_id, e.extra, p.name AS pack_name "
              + "FROM offline_entries e LEFT JOIN offline_packs p ON p.id = e.pack_id "
              + "WHERE (" + match + ") LIMIT ?";
    }
    args.add(String.valueOf(limit));

    SQLiteDatabase target = open(ctx);
    try (Cursor c = target.rawQuery(sql, args.toArray(new String[0]))) {
      while (c.moveToNext()) {
        JSONObject row = new JSONObject();
        row.put("headword", c.getString(0));
        row.put("language", c.getString(1));
        if (!c.isNull(2)) row.put("pos", c.getString(2));
        row.put("definition", c.getString(3));
        row.put("pack_id", c.getString(4));
        if (!c.isNull(5)) row.put("extra", c.getString(5));
        if (!c.isNull(6)) row.put("pack_name", c.getString(6));
        outRows.put(row);
      }
    }
    return new JSONObject().put("rows", outRows);
  }

  static JSONObject listPacks(Context ctx) throws Exception {
    ensureMigrated(ctx);
    return listPacksLocked(ctx);
  }

  private static synchronized JSONObject listPacksLocked(Context ctx) throws Exception {
    SQLiteDatabase target = open(ctx);
    JSONArray packs = new JSONArray();
    try (Cursor c = target.rawQuery(
        "SELECT id, name, language, source, entry_count, created_at FROM offline_packs ORDER BY created_at DESC",
        null)) {
      while (c.moveToNext()) {
        JSONObject row = new JSONObject();
        row.put("id", c.getString(0));
        row.put("name", c.getString(1));
        row.put("language", c.getString(2));
        if (!c.isNull(3)) row.put("source", c.getString(3));
        row.put("entry_count", c.getLong(4));
        row.put("created_at", c.getLong(5));
        packs.put(row);
      }
    }
    return new JSONObject().put("packs", packs);
  }

  static synchronized JSONObject packBytes(Context ctx, String packId) throws Exception {
    SQLiteDatabase target = open(ctx);
    long bytes = queryLong(
        target,
        "SELECT SUM(LENGTH(CAST(headword AS BLOB)) + LENGTH(CAST(definition AS BLOB)) + "
            + "IFNULL(LENGTH(CAST(pos AS BLOB)), 0) + IFNULL(LENGTH(CAST(extra AS BLOB)), 0)) "
            + "FROM offline_entries WHERE pack_id = ?",
        new String[] {packId});
    return new JSONObject().put("bytes", bytes);
  }

  static synchronized JSONObject removePack(Context ctx, String packId) throws Exception {
    SQLiteDatabase target = open(ctx);
    target.beginTransaction();
    try {
      target.delete("offline_entries", "pack_id = ?", new String[] {packId});
      target.delete("offline_packs", "id = ?", new String[] {packId});
      target.setTransactionSuccessful();
    } finally {
      target.endTransaction();
    }
    pragma(target, "PRAGMA incremental_vacuum(4000)");
    pragma(target, "PRAGMA wal_checkpoint(TRUNCATE)");
    return new JSONObject().put("ok", true);
  }

  static synchronized JSONObject beginPack(Context ctx, String packId) throws Exception {
    SQLiteDatabase target = open(ctx);
    target.beginTransaction();
    try {
      // Sweep any partial entries left over from an interrupted previous import.
      target.execSQL("DELETE FROM offline_entries WHERE pack_id NOT IN (SELECT id FROM offline_packs)");
      target.delete("offline_entries", "pack_id = ?", new String[] {packId});
      target.delete("offline_packs", "id = ?", new String[] {packId});
      target.setTransactionSuccessful();
    } finally {
      target.endTransaction();
    }
    return new JSONObject().put("ok", true);
  }

  static synchronized JSONObject insertBatch(Context ctx, String packId, JSONArray rows) throws Exception {
    if (rows == null || rows.length() == 0) return new JSONObject().put("ok", true).put("count", 0);
    SQLiteDatabase target = open(ctx);
    SQLiteStatement stmt = target.compileStatement(INSERT_SQL);
    target.beginTransaction();
    try {
      for (int i = 0; i < rows.length(); i++) {
        JSONArray r = rows.optJSONArray(i);
        if (r == null || r.length() < 4) continue;
        String headword = r.optString(0, "");
        String language = r.optString(1, "");
        String pos = r.isNull(2) ? null : r.optString(2, null);
        String definition = r.optString(3, "");
        String extra = r.length() > 4 && !r.isNull(4) ? r.optString(4, null) : null;
        if (headword.isEmpty() || definition.isEmpty()) continue;

        stmt.clearBindings();
        stmt.bindString(1, headword);
        stmt.bindString(2, language);
        if (pos != null && !pos.isEmpty()) stmt.bindString(3, pos);
        else stmt.bindNull(3);
        stmt.bindString(4, definition);
        stmt.bindString(5, packId);
        if (extra != null && !extra.isEmpty()) stmt.bindString(6, extra);
        else stmt.bindNull(6);
        stmt.executeInsert();
      }
      target.setTransactionSuccessful();
    } finally {
      target.endTransaction();
      stmt.close();
    }
    return new JSONObject().put("ok", true).put("count", rows.length());
  }

  static synchronized JSONObject finishPack(
      Context ctx, String id, String name, String language, @Nullable String source, int count) throws Exception {
    SQLiteDatabase target = open(ctx);
    target.beginTransaction();
    try {
      target.execSQL(
          "INSERT OR REPLACE INTO offline_packs (id, name, language, source, entry_count, created_at) "
              + "VALUES (?, ?, ?, ?, ?, ?)",
          new Object[] {id, name, language, source, count, System.currentTimeMillis()});
      target.setTransactionSuccessful();
    } finally {
      target.endTransaction();
    }
    pragma(target, "PRAGMA wal_checkpoint(PASSIVE)");
    return new JSONObject().put("ok", true);
  }

  static synchronized JSONObject abortPack(Context ctx, String packId) throws Exception {
    SQLiteDatabase target = open(ctx);
    target.beginTransaction();
    try {
      target.delete("offline_entries", "pack_id = ?", new String[] {packId});
      target.delete("offline_packs", "id = ?", new String[] {packId});
      target.setTransactionSuccessful();
    } finally {
      target.endTransaction();
    }
    pragma(target, "PRAGMA incremental_vacuum(2000)");
    return new JSONObject().put("ok", true);
  }
}
