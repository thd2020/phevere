package com.phevere.app;

import android.content.Context;
import android.database.Cursor;
import android.database.sqlite.SQLiteDatabase;
import android.util.Base64;

import androidx.test.ext.junit.runners.AndroidJUnit4;
import androidx.test.platform.app.InstrumentationRegistry;

import org.json.JSONArray;
import org.json.JSONObject;
import org.junit.Test;
import org.junit.runner.RunWith;

import java.io.File;
import java.io.FileOutputStream;
import java.nio.charset.StandardCharsets;

import static org.junit.Assert.*;

@RunWith(AndroidJUnit4.class)
public class OfflineDbTest {

  @Test
  public void insertLookupRemoveAndAbortWorkOnDisk() throws Exception {
    Context ctx = InstrumentationRegistry.getInstrumentation().getTargetContext();
    String packId = "test-pack-en";

    OfflineDb.beginPack(ctx, packId);
    // Fresh offline.sqlite must have auto_vacuum=INCREMENTAL (2) so removePack reclaims space.
    try (Cursor c = OfflineDb.open(ctx).rawQuery("PRAGMA auto_vacuum", null)) {
      assertTrue(c.moveToFirst());
      assertEquals(2, c.getInt(0));
    }

    JSONArray rows = new JSONArray();
    rows.put(new JSONArray().put("Friar").put("en").put("noun").put("A member of a mendicant order.").put("{\"labels\":[\"religion\"]}"));
    rows.put(new JSONArray().put("传统").put("zh").put(JSONObject.NULL).put("[chuan2 tong3] tradition").put(JSONObject.NULL));
    OfflineDb.insertBatch(ctx, packId, rows);
    OfflineDb.finishPack(ctx, packId, "Test Pack", "en", "test", 2);

    // Case-insensitive lookup and language filter.
    JSONObject hit = OfflineDb.lookup(ctx, new JSONObject()
        .put("forms", new JSONArray().put("friar"))
        .put("language", "en")
        .put("limit", 10));
    assertEquals(1, hit.getJSONArray("rows").length());
    assertEquals("Friar", hit.getJSONArray("rows").getJSONObject(0).getString("headword"));
    assertEquals("Test Pack", hit.getJSONArray("rows").getJSONObject(0).getString("pack_name"));

    JSONObject wrongLang = OfflineDb.lookup(ctx, new JSONObject()
        .put("forms", new JSONArray().put("friar"))
        .put("language", "zh")
        .put("limit", 10));
    assertEquals(0, wrongLang.getJSONArray("rows").length());

    assertTrue(OfflineDb.packBytes(ctx, packId).getLong("bytes") > 30);

    // Abort cleans partial entries without registering the pack.
    String abortId = "test-pack-abort";
    OfflineDb.beginPack(ctx, abortId);
    OfflineDb.insertBatch(ctx, abortId, new JSONArray()
        .put(new JSONArray().put("phantom").put("en").put("noun").put("Should vanish.").put(JSONObject.NULL)));
    OfflineDb.abortPack(ctx, abortId);
    JSONObject phantom = OfflineDb.lookup(ctx, new JSONObject()
        .put("forms", new JSONArray().put("phantom"))
        .put("limit", 5));
    assertEquals(0, phantom.getJSONArray("rows").length());

    OfflineDb.removePack(ctx, packId);
    JSONObject afterRemove = OfflineDb.lookup(ctx, new JSONObject()
        .put("forms", new JSONArray().put("friar"))
        .put("limit", 5));
    assertEquals(0, afterRemove.getJSONArray("rows").length());
  }

  @Test
  public void notebookReadMigratesLegacyOfflinePacksAndShrinksFile() throws Exception {
    Context ctx = InstrumentationRegistry.getInstrumentation().getTargetContext();
    File notebook = new File(ctx.getFilesDir(), Notebook.FILE);
    String legacyPackId = "legacy-cedict";
    OfflineDb.removePack(ctx, legacyPackId);
    ctx.getSharedPreferences("offline_db", Context.MODE_PRIVATE).edit().clear().commit();
    OfflineDb.resetMigrationCheckForTest();
    notebook.delete();

    // Seed a legacy phevere.sqlite containing both a personal vocab row and 2,500 offline rows.
    SQLiteDatabase db = SQLiteDatabase.openOrCreateDatabase(notebook, null);
    try {
      db.execSQL("CREATE TABLE vocab (id TEXT PRIMARY KEY, word TEXT NOT NULL, definition TEXT NOT NULL)");
      db.execSQL("CREATE TABLE offline_packs (id TEXT PRIMARY KEY, name TEXT NOT NULL, language TEXT NOT NULL, source TEXT, entry_count INTEGER NOT NULL, created_at INTEGER NOT NULL)");
      db.execSQL("CREATE TABLE offline_entries (id INTEGER PRIMARY KEY AUTOINCREMENT, headword TEXT NOT NULL, language TEXT NOT NULL, pos TEXT, definition TEXT NOT NULL, pack_id TEXT NOT NULL, extra TEXT)");
      db.beginTransaction();
      try {
        db.execSQL("INSERT INTO vocab (id, word, definition) VALUES ('v1', 'sufi', 'A mystic Muslim.')");
        db.execSQL("INSERT INTO offline_packs (id, name, language, source, entry_count, created_at) VALUES (?, 'CC-CEDICT', 'zh', 'catalog', 2500, 1700000000000)",
            new Object[] {legacyPackId});
        for (int i = 0; i < 2500; i++) {
          db.execSQL(
              "INSERT INTO offline_entries (headword, language, pos, definition, pack_id, extra) VALUES (?, 'zh', NULL, ?, ?, NULL)",
              new Object[] {"词" + i, "[ci2] definition number " + i + " with extra padding text to grow file size", legacyPackId});
        }
        db.setTransactionSuccessful();
      } finally {
        db.endTransaction();
      }
    } finally {
      db.close();
    }

    long sizeBefore = notebook.length();
    assertTrue("Legacy notebook should exceed 150 KB, was " + sizeBefore, sizeBefore > 150_000);

    // Notebook.read migrates offline tables to offline.sqlite and VACUUMs phevere.sqlite before reading.
    JSONObject read = Notebook.read(ctx);
    long sizeAfter = notebook.length();
    assertTrue("Notebook should shrink dramatically after migration (" + sizeBefore + " -> " + sizeAfter + ")",
        sizeAfter < sizeBefore / 3);

    // Returned notebook bytes still hold the user's saved word and zero offline rows.
    byte[] decoded = Base64.decode(read.getString("b64"), Base64.DEFAULT);
    File verifyFile = new File(ctx.getCacheDir(), "verify-migrated-notebook.sqlite");
    try (FileOutputStream fos = new FileOutputStream(verifyFile)) {
      fos.write(decoded);
    }
    SQLiteDatabase check = SQLiteDatabase.openDatabase(verifyFile.getPath(), null, SQLiteDatabase.OPEN_READONLY);
    try {
      try (Cursor c = check.rawQuery("SELECT word FROM vocab WHERE id = 'v1'", null)) {
        assertTrue(c.moveToFirst());
        assertEquals("sufi", c.getString(0));
      }
      try (Cursor c = check.rawQuery("SELECT COUNT(*) FROM offline_entries", null)) {
        assertTrue(c.moveToFirst());
        assertEquals(0, c.getInt(0));
      }
    } finally {
      check.close();
      verifyFile.delete();
    }

    // All migrated entries are now queryable in native offline.sqlite (and not duplicated).
    JSONObject hitFirst = OfflineDb.lookup(ctx, new JSONObject()
        .put("forms", new JSONArray().put("词0"))
        .put("language", "zh")
        .put("limit", 10));
    assertEquals(1, hitFirst.getJSONArray("rows").length());
    JSONObject hitLast = OfflineDb.lookup(ctx, new JSONObject()
        .put("forms", new JSONArray().put("词2499"))
        .put("language", "zh")
        .put("limit", 10));
    assertEquals(1, hitLast.getJSONArray("rows").length());

    // Idempotent second read.
    Notebook.read(ctx);
    JSONObject hitAgain = OfflineDb.lookup(ctx, new JSONObject()
        .put("forms", new JSONArray().put("词0"))
        .put("language", "zh")
        .put("limit", 10));
    assertEquals(1, hitAgain.getJSONArray("rows").length());

    OfflineDb.removePack(ctx, legacyPackId);
    notebook.delete();
  }

  @Test
  public void utf8BoundaryTrimNeverSplitsMultibyteCharacters() {
    String sample = "傳統 传统 [chuan2 tong3] /tradition/ 😀 café";
    byte[] raw = sample.getBytes(StandardCharsets.UTF_8);
    // Reconstruct the string using tiny slices of length 5 to force splits inside 2-, 3-, and 4-byte chars.
    StringBuilder rebuilt = new StringBuilder();
    int offset = 0;
    while (offset < raw.length) {
      int take = Math.min(5, raw.length - offset);
      byte[] slice = new byte[take];
      System.arraycopy(raw, offset, slice, 0, take);
      int usable = (offset + take < raw.length) ? OfflineFetch.trimIncompleteUtf8Tail(slice, take) : take;
      assertTrue("Must advance at least 1 byte", usable > 0);
      rebuilt.append(new String(slice, 0, usable, StandardCharsets.UTF_8));
      offset += usable;
    }
    assertEquals(sample, rebuilt.toString());
  }
}
