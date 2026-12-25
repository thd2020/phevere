import Foundation
import SQLite3

private let SQLITE_TRANSIENT = unsafeBitCast(-1, to: sqlite3_destructor_type.self)

/**
 * Dedicated on-disk SQLite store for offline dictionary packs, stored under
 * Application Support/offline (excluded from iCloud backups).
 *
 * Keeps multi-megabyte dictionary packs out of the in-memory sql.js notebook
 * (`phevere.sqlite`) so neither the main app nor the pop-up strip duplicates
 * them in WKWebView WASM memory or serializes them over the JS bridge.
 *
 * Lock ordering: callers always enter `NotebookStore.queue` before calling
 * `migrateFromNotebookIfNeeded(notebookUrl:)`, which enters `OfflineDb.queue`.
 * `OfflineDb` never calls back into `NotebookStore`, so startup migration and
 * notebook saves are strictly serialized without deadlock risk.
 */
final class OfflineDb {
  static let shared = OfflineDb()

  private let queue = DispatchQueue(label: "com.phevere.offline-db")
  private var db: OpaquePointer?
  private var migrationChecked = false
  private var lastCheckedSize: Int64 = -1
  private var lastCheckedMtime: TimeInterval = -1
  private let migratedKey = "offline_db_migrated_v1"
  private let notebookCheckBytes: Int64 = 4 * 1024 * 1024

  private init() {}

  private static func dbURL() -> URL {
    let fm = FileManager.default
    var dir = fm.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0]
      .appendingPathComponent("offline", isDirectory: true)
    try? fm.createDirectory(at: dir, withIntermediateDirectories: true)
    var values = URLResourceValues()
    values.isExcludedFromBackup = true
    try? dir.setResourceValues(values)
    return dir.appendingPathComponent("offline.sqlite")
  }

  private func sqliteError(_ handle: OpaquePointer?, code: Int32, fallback: String = "sqlite error") -> NSError {
    let cStr: UnsafePointer<CChar>? = handle.flatMap { sqlite3_errmsg($0) }
    let msg = cStr.map { String(cString: $0) } ?? "\(fallback) (\(code))"
    return NSError(domain: "OfflineDb", code: Int(code), userInfo: [NSLocalizedDescriptionKey: msg])
  }

  private func colText(_ stmt: OpaquePointer, _ idx: Int32) -> String {
    guard let ptr = sqlite3_column_text(stmt, idx) else { return "" }
    return String(cString: ptr)
  }

  private func colOptionalText(_ stmt: OpaquePointer, _ idx: Int32) -> String? {
    guard let ptr = sqlite3_column_text(stmt, idx) else { return nil }
    return String(cString: ptr)
  }

  private func openLocked() throws -> OpaquePointer {
    if let existing = db { return existing }
    let fm = FileManager.default
    let url = Self.dbURL()
    let existingSize = ((try? fm.attributesOfItem(atPath: url.path)[.size]) as? NSNumber)?.int64Value ?? 0
    let fresh = !fm.fileExists(atPath: url.path) || existingSize == 0
    var handle: OpaquePointer?
    let rc = sqlite3_open_v2(url.path, &handle, SQLITE_OPEN_READWRITE | SQLITE_OPEN_CREATE | SQLITE_OPEN_FULLMUTEX, nil)
    guard rc == SQLITE_OK, let opened = handle else {
      let err = sqliteError(handle, code: rc, fallback: "sqlite open failed")
      if let h = handle { sqlite3_close(h) }
      throw err
    }
    if fresh { try? exec(opened, "PRAGMA auto_vacuum=INCREMENTAL;") }
    try? exec(opened, "PRAGMA journal_mode=WAL;")
    try? exec(opened, "PRAGMA synchronous=NORMAL;")
    do {
      try exec(opened, """
        CREATE TABLE IF NOT EXISTS offline_packs (
          id TEXT PRIMARY KEY,
          name TEXT NOT NULL,
          language TEXT NOT NULL,
          source TEXT,
          entry_count INTEGER NOT NULL DEFAULT 0,
          created_at INTEGER NOT NULL
        );
        CREATE TABLE IF NOT EXISTS offline_entries (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          headword TEXT NOT NULL,
          language TEXT NOT NULL,
          pos TEXT,
          definition TEXT NOT NULL,
          pack_id TEXT NOT NULL,
          extra TEXT
        );
        CREATE INDEX IF NOT EXISTS idx_offline_head_lang ON offline_entries(headword COLLATE NOCASE, language);
        CREATE INDEX IF NOT EXISTS idx_offline_pack ON offline_entries(pack_id);
        """)
    } catch {
      sqlite3_close(opened)
      throw error
    }
    db = opened
    return opened
  }

  private func exec(_ handle: OpaquePointer, _ sql: String) throws {
    var errPtr: UnsafeMutablePointer<CChar>?
    let rc = sqlite3_exec(handle, sql, nil, nil, &errPtr)
    if rc != SQLITE_OK {
      let fallbackCStr: UnsafePointer<CChar>? = sqlite3_errmsg(handle)
      let msg = errPtr.map { String(cString: $0) }
        ?? fallbackCStr.map { String(cString: $0) }
        ?? "sqlite exec failed (\(rc))"
      if let e = errPtr { sqlite3_free(e) }
      throw NSError(domain: "OfflineDb", code: Int(rc), userInfo: [NSLocalizedDescriptionKey: msg])
    }
  }

  private func queryInt64(_ handle: OpaquePointer, _ sql: String, _ binds: [String] = []) -> Int64 {
    var stmt: OpaquePointer?
    guard sqlite3_prepare_v2(handle, sql, -1, &stmt, nil) == SQLITE_OK, let s = stmt else { return 0 }
    defer { sqlite3_finalize(s) }
    for (idx, val) in binds.enumerated() {
      sqlite3_bind_text(s, Int32(idx + 1), val, -1, SQLITE_TRANSIENT)
    }
    return sqlite3_step(s) == SQLITE_ROW ? sqlite3_column_int64(s, 0) : 0
  }

  private func hasTable(_ handle: OpaquePointer, _ name: String) -> Bool {
    queryInt64(handle, "SELECT COUNT(*) FROM sqlite_master WHERE type='table' AND name=?", [name]) > 0
  }

  /**
   * Moves legacy offline packs out of Documents/phevere.sqlite into offline.sqlite on disk
   * and VACUUMs phevere.sqlite before NotebookStore.read allocates memory for it.
   * Must be called on `NotebookStore.queue` so it is strictly serialized with notebook writes.
   */
  func migrateFromNotebookIfNeeded(notebookUrl: URL) {
    queue.sync { migrateLocked(notebookUrl) }
  }

  private func migrateLocked(_ url: URL) {
    let fm = FileManager.default
    guard fm.fileExists(atPath: url.path),
          let attrs = try? fm.attributesOfItem(atPath: url.path),
          let size = (attrs[.size] as? NSNumber)?.int64Value, size > 0 else { return }
    let mtime = (attrs[.modificationDate] as? Date)?.timeIntervalSince1970 ?? 0
    if migrationChecked && (size < notebookCheckBytes || (size == lastCheckedSize && mtime == lastCheckedMtime)) {
      return
    }
    let defaults = UserDefaults.standard
    if defaults.bool(forKey: migratedKey) && size < notebookCheckBytes {
      migrationChecked = true
      lastCheckedSize = size
      lastCheckedMtime = mtime
      return
    }

    do {
      var probe: OpaquePointer?
      let probeRc = sqlite3_open_v2(url.path, &probe, SQLITE_OPEN_READONLY, nil)
      guard probeRc == SQLITE_OK, let p = probe else {
        let err = sqliteError(probe, code: probeRc, fallback: "probe open failed")
        if let h = probe { sqlite3_close(h) }
        throw err
      }
      let hasPacks: Bool
      let hasEntries: Bool
      let packCount: Int64
      let entryCount: Int64
      let freelist: Int64
      do {
        defer { sqlite3_close(p) }
        hasPacks = hasTable(p, "offline_packs")
        hasEntries = hasTable(p, "offline_entries")
        packCount = hasPacks ? queryInt64(p, "SELECT COUNT(*) FROM offline_packs") : 0
        entryCount = hasEntries ? queryInt64(p, "SELECT COUNT(*) FROM offline_entries") : 0
        freelist = queryInt64(p, "PRAGMA freelist_count")
      }

      if packCount > 0 && hasEntries {
        let target = try openLocked()
        var attachStmt: OpaquePointer?
        let prepRc = sqlite3_prepare_v2(target, "ATTACH DATABASE ? AS legacy", -1, &attachStmt, nil)
        guard prepRc == SQLITE_OK, let a = attachStmt else {
          throw sqliteError(target, code: prepRc, fallback: "ATTACH prepare failed")
        }
        sqlite3_bind_text(a, 1, url.path, -1, SQLITE_TRANSIENT)
        let attachRc = sqlite3_step(a)
        sqlite3_finalize(a)
        guard attachRc == SQLITE_DONE else {
          throw sqliteError(target, code: attachRc, fallback: "ATTACH step failed")
        }
        defer { try? exec(target, "DETACH DATABASE legacy;") }

        // Read pack ids needing migration before inserting into main.offline_entries.
        var packsToCopy: [String] = []
        var packStmt: OpaquePointer?
        let packSql = "SELECT p.id FROM legacy.offline_packs p WHERE NOT EXISTS (SELECT 1 FROM main.offline_entries m WHERE m.pack_id = p.id LIMIT 1)"
        let packPrepRc = sqlite3_prepare_v2(target, packSql, -1, &packStmt, nil)
        guard packPrepRc == SQLITE_OK, let ps = packStmt else {
          throw sqliteError(target, code: packPrepRc, fallback: "legacy pack query prepare failed")
        }
        do {
          defer { sqlite3_finalize(ps) }
          while true {
            let stepRc = sqlite3_step(ps)
            if stepRc == SQLITE_ROW {
              let id = colText(ps, 0)
              if !id.isEmpty { packsToCopy.append(id) }
            } else if stepRc == SQLITE_DONE {
              break
            } else {
              throw sqliteError(target, code: stepRc, fallback: "legacy pack query failed")
            }
          }
        }

        try exec(target, "BEGIN;")
        do {
          try exec(target, """
            INSERT OR IGNORE INTO main.offline_packs (id, name, language, source, entry_count, created_at)
            SELECT id, name, language, source, entry_count, created_at FROM legacy.offline_packs;
            """)
          for packId in packsToCopy {
            var copyStmt: OpaquePointer?
            let copySql = """
              INSERT INTO main.offline_entries (headword, language, pos, definition, pack_id, extra)
              SELECT headword, language, pos, definition, pack_id, extra
              FROM legacy.offline_entries WHERE pack_id = ?
              """
            let copyPrepRc = sqlite3_prepare_v2(target, copySql, -1, &copyStmt, nil)
            guard copyPrepRc == SQLITE_OK, let cs = copyStmt else {
              throw sqliteError(target, code: copyPrepRc, fallback: "copy prepare failed")
            }
            defer { sqlite3_finalize(cs) }
            sqlite3_bind_text(cs, 1, packId, -1, SQLITE_TRANSIENT)
            let copyStepRc = sqlite3_step(cs)
            if copyStepRc != SQLITE_DONE {
              throw sqliteError(target, code: copyStepRc, fallback: "copy step failed")
            }
          }
          try exec(target, "COMMIT;")
        } catch {
          try? exec(target, "ROLLBACK;")
          throw error
        }
        try? exec(target, "PRAGMA wal_checkpoint(PASSIVE);")
      }

      if packCount > 0 || entryCount > 0 || freelist > 256 {
        var legacy: OpaquePointer?
        let legacyRc = sqlite3_open_v2(url.path, &legacy, SQLITE_OPEN_READWRITE, nil)
        guard legacyRc == SQLITE_OK, let l = legacy else {
          let err = sqliteError(legacy, code: legacyRc, fallback: "legacy open rw failed")
          if let h = legacy { sqlite3_close(h) }
          throw err
        }
        defer { sqlite3_close(l) }
        if hasEntries && entryCount > 0 { try exec(l, "DELETE FROM offline_entries;") }
        if hasPacks && packCount > 0 { try exec(l, "DELETE FROM offline_packs;") }
        try exec(l, "VACUUM;")
        try? exec(l, "PRAGMA journal_mode=DELETE;")
      }

      defaults.set(true, forKey: migratedKey)
      migrationChecked = true
      if let postAttrs = try? fm.attributesOfItem(atPath: url.path) {
        lastCheckedSize = (postAttrs[.size] as? NSNumber)?.int64Value ?? size
        lastCheckedMtime = (postAttrs[.modificationDate] as? Date)?.timeIntervalSince1970 ?? mtime
      } else {
        lastCheckedSize = size
        lastCheckedMtime = mtime
      }
    } catch {
      // Leave notebook untouched if migration fails so user words and packs remain safe.
    }
  }

  func runAsync(_ work: @escaping () throws -> [String: Any], done: @escaping (Result<[String: Any], Error>) -> Void) {
    queue.async {
      do {
        done(.success(try work()))
      } catch {
        done(.failure(error))
      }
    }
  }

  func lookup(_ params: [String: Any], done: @escaping (Result<[String: Any], Error>) -> Void) {
    runAsync({
      let rawForms = (params["forms"] as? [Any] ?? []).compactMap { $0 as? String }
        .map { $0.trimmingCharacters(in: .whitespacesAndNewlines) }
        .filter { !$0.isEmpty && $0.count <= 80 }
      var forms: [String] = []
      for f in rawForms where !forms.contains(f) { forms.append(f) }
      if forms.isEmpty { return ["rows": []] }

      let lang = (params["language"] as? String)?.trimmingCharacters(in: .whitespacesAndNewlines)
      let useLang = (lang?.isEmpty == false) ? lang : nil
      let limit = max(1, min(200, (params["limit"] as? Int) ?? 20))
      let matchSql = forms.map { _ in "e.headword = ? COLLATE NOCASE" }.joined(separator: " OR ")
      let sql = useLang != nil
        ? "SELECT e.headword, e.language, e.pos, e.definition, e.pack_id, e.extra, p.name AS pack_name FROM offline_entries e LEFT JOIN offline_packs p ON p.id = e.pack_id WHERE (\(matchSql)) AND e.language = ? LIMIT ?"
        : "SELECT e.headword, e.language, e.pos, e.definition, e.pack_id, e.extra, p.name AS pack_name FROM offline_entries e LEFT JOIN offline_packs p ON p.id = e.pack_id WHERE (\(matchSql)) LIMIT ?"

      let handle = try self.openLocked()
      var stmt: OpaquePointer?
      let prepRc = sqlite3_prepare_v2(handle, sql, -1, &stmt, nil)
      guard prepRc == SQLITE_OK, let s = stmt else {
        throw self.sqliteError(handle, code: prepRc, fallback: "lookup prepare failed")
      }
      defer { sqlite3_finalize(s) }
      var bindIdx: Int32 = 1
      for f in forms {
        sqlite3_bind_text(s, bindIdx, f, -1, SQLITE_TRANSIENT)
        bindIdx += 1
      }
      if let l = useLang {
        sqlite3_bind_text(s, bindIdx, l, -1, SQLITE_TRANSIENT)
        bindIdx += 1
      }
      sqlite3_bind_int(s, bindIdx, Int32(limit))

      var rows: [[String: Any]] = []
      while sqlite3_step(s) == SQLITE_ROW {
        var row: [String: Any] = [
          "headword": self.colText(s, 0),
          "language": self.colText(s, 1),
          "definition": self.colText(s, 3),
          "pack_id": self.colText(s, 4),
        ]
        if let pos = self.colOptionalText(s, 2) { row["pos"] = pos }
        if let extra = self.colOptionalText(s, 5) { row["extra"] = extra }
        if let packName = self.colOptionalText(s, 6) { row["pack_name"] = packName }
        rows.append(row)
      }
      return ["rows": rows]
    }, done: done)
  }

  func listPacks(done: @escaping (Result<[String: Any], Error>) -> Void) {
    runAsync({
      let handle = try self.openLocked()
      var stmt: OpaquePointer?
      let sql = "SELECT id, name, language, source, entry_count, created_at FROM offline_packs ORDER BY created_at DESC"
      let prepRc = sqlite3_prepare_v2(handle, sql, -1, &stmt, nil)
      guard prepRc == SQLITE_OK, let s = stmt else {
        throw self.sqliteError(handle, code: prepRc, fallback: "listPacks prepare failed")
      }
      defer { sqlite3_finalize(s) }
      var packs: [[String: Any]] = []
      while sqlite3_step(s) == SQLITE_ROW {
        var row: [String: Any] = [
          "id": self.colText(s, 0),
          "name": self.colText(s, 1),
          "language": self.colText(s, 2),
          "entry_count": sqlite3_column_int64(s, 4),
          "created_at": sqlite3_column_int64(s, 5),
        ]
        if let source = self.colOptionalText(s, 3) { row["source"] = source }
        packs.append(row)
      }
      return ["packs": packs]
    }, done: done)
  }

  func packBytes(_ packId: String, done: @escaping (Result<[String: Any], Error>) -> Void) {
    runAsync({
      let handle = try self.openLocked()
      let bytes = self.queryInt64(
        handle,
        "SELECT SUM(LENGTH(CAST(headword AS BLOB)) + LENGTH(CAST(definition AS BLOB)) + IFNULL(LENGTH(CAST(pos AS BLOB)), 0) + IFNULL(LENGTH(CAST(extra AS BLOB)), 0)) FROM offline_entries WHERE pack_id = ?",
        [packId]
      )
      return ["bytes": bytes]
    }, done: done)
  }

  func removePack(_ packId: String, done: @escaping (Result<[String: Any], Error>) -> Void) {
    runAsync({
      let handle = try self.openLocked()
      try self.deletePackLocked(handle, packId, sweepOrphans: false)
      try? self.exec(handle, "PRAGMA incremental_vacuum(4000); PRAGMA wal_checkpoint(TRUNCATE);")
      return ["ok": true]
    }, done: done)
  }

  func beginPack(_ packId: String, done: @escaping (Result<[String: Any], Error>) -> Void) {
    runAsync({
      let handle = try self.openLocked()
      try self.deletePackLocked(handle, packId, sweepOrphans: true)
      return ["ok": true]
    }, done: done)
  }

  func abortPack(_ packId: String, done: @escaping (Result<[String: Any], Error>) -> Void) {
    runAsync({
      let handle = try self.openLocked()
      try self.deletePackLocked(handle, packId, sweepOrphans: false)
      try? self.exec(handle, "PRAGMA incremental_vacuum(2000);")
      return ["ok": true]
    }, done: done)
  }

  private func deletePackLocked(_ handle: OpaquePointer, _ packId: String, sweepOrphans: Bool) throws {
    try exec(handle, "BEGIN;")
    do {
      if sweepOrphans {
        try exec(handle, "DELETE FROM offline_entries WHERE pack_id NOT IN (SELECT id FROM offline_packs);")
      }
      for sql in ["DELETE FROM offline_entries WHERE pack_id = ?", "DELETE FROM offline_packs WHERE id = ?"] {
        var stmt: OpaquePointer?
        let prepRc = sqlite3_prepare_v2(handle, sql, -1, &stmt, nil)
        guard prepRc == SQLITE_OK, let s = stmt else {
          throw sqliteError(handle, code: prepRc, fallback: "delete prepare failed")
        }
        defer { sqlite3_finalize(s) }
        sqlite3_bind_text(s, 1, packId, -1, SQLITE_TRANSIENT)
        let stepRc = sqlite3_step(s)
        if stepRc != SQLITE_DONE {
          throw sqliteError(handle, code: stepRc, fallback: "delete step failed")
        }
      }
      try exec(handle, "COMMIT;")
    } catch {
      try? exec(handle, "ROLLBACK;")
      throw error
    }
  }

  func insertBatch(packId: String, rows: [[Any]], done: @escaping (Result<[String: Any], Error>) -> Void) {
    runAsync({
      if rows.isEmpty { return ["ok": true, "count": 0] }
      let handle = try self.openLocked()
      let sql = "INSERT INTO offline_entries (headword, language, pos, definition, pack_id, extra) VALUES (?, ?, ?, ?, ?, ?)"
      var stmt: OpaquePointer?
      let prepRc = sqlite3_prepare_v2(handle, sql, -1, &stmt, nil)
      guard prepRc == SQLITE_OK, let s = stmt else {
        throw self.sqliteError(handle, code: prepRc, fallback: "insert prepare failed")
      }
      defer { sqlite3_finalize(s) }
      try self.exec(handle, "BEGIN;")
      do {
        for r in rows {
          guard r.count >= 4,
                let headword = r[0] as? String, !headword.isEmpty,
                let language = r[1] as? String,
                let definition = r[3] as? String, !definition.isEmpty else { continue }
          sqlite3_reset(s)
          sqlite3_clear_bindings(s)
          sqlite3_bind_text(s, 1, headword, -1, SQLITE_TRANSIENT)
          sqlite3_bind_text(s, 2, language, -1, SQLITE_TRANSIENT)
          if let pos = r[2] as? String, !pos.isEmpty {
            sqlite3_bind_text(s, 3, pos, -1, SQLITE_TRANSIENT)
          } else {
            sqlite3_bind_null(s, 3)
          }
          sqlite3_bind_text(s, 4, definition, -1, SQLITE_TRANSIENT)
          sqlite3_bind_text(s, 5, packId, -1, SQLITE_TRANSIENT)
          if r.count > 4, let extra = r[4] as? String, !extra.isEmpty {
            sqlite3_bind_text(s, 6, extra, -1, SQLITE_TRANSIENT)
          } else {
            sqlite3_bind_null(s, 6)
          }
          let stepRc = sqlite3_step(s)
          if stepRc != SQLITE_DONE {
            throw self.sqliteError(handle, code: stepRc, fallback: "insert step failed")
          }
        }
        try self.exec(handle, "COMMIT;")
      } catch {
        try? self.exec(handle, "ROLLBACK;")
        throw error
      }
      return ["ok": true, "count": rows.count]
    }, done: done)
  }

  func finishPack(id: String, name: String, language: String, source: String?, count: Int, done: @escaping (Result<[String: Any], Error>) -> Void) {
    runAsync({
      let handle = try self.openLocked()
      let sql = "INSERT OR REPLACE INTO offline_packs (id, name, language, source, entry_count, created_at) VALUES (?, ?, ?, ?, ?, ?)"
      var stmt: OpaquePointer?
      let prepRc = sqlite3_prepare_v2(handle, sql, -1, &stmt, nil)
      guard prepRc == SQLITE_OK, let s = stmt else {
        throw self.sqliteError(handle, code: prepRc, fallback: "finishPack prepare failed")
      }
      defer { sqlite3_finalize(s) }
      sqlite3_bind_text(s, 1, id, -1, SQLITE_TRANSIENT)
      sqlite3_bind_text(s, 2, name, -1, SQLITE_TRANSIENT)
      sqlite3_bind_text(s, 3, language, -1, SQLITE_TRANSIENT)
      if let src = source, !src.isEmpty { sqlite3_bind_text(s, 4, src, -1, SQLITE_TRANSIENT) } else { sqlite3_bind_null(s, 4) }
      sqlite3_bind_int64(s, 5, Int64(count))
      sqlite3_bind_int64(s, 6, Int64(Date().timeIntervalSince1970 * 1000))
      let stepRc = sqlite3_step(s)
      if stepRc != SQLITE_DONE {
        throw self.sqliteError(handle, code: stepRc, fallback: "finishPack step failed")
      }
      try? self.exec(handle, "PRAGMA wal_checkpoint(PASSIVE);")
      return ["ok": true]
    }, done: done)
  }
}
