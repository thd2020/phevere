package com.phevere.app;

import android.content.Context;

import org.apache.commons.compress.archivers.tar.TarArchiveEntry;
import org.apache.commons.compress.archivers.tar.TarArchiveInputStream;
import org.json.JSONArray;
import org.json.JSONObject;

import java.io.BufferedInputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.io.RandomAccessFile;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.List;
import java.util.Locale;
import java.util.UUID;
import java.util.regex.Pattern;
import java.util.zip.GZIPInputStream;

import okhttp3.OkHttpClient;
import okhttp3.Request;
import okhttp3.Response;
import okhttp3.ResponseBody;

/**
 * Streams large offline dictionary archives (tar.gz, gz, plain) directly to disk and unpacks
 * matching dictionary files into cache so JS can parse them in small UTF-8 chunks without
 * loading multi-megabyte archives or decoded strings into Java heap or WebView memory.
 */
final class OfflineFetch {
  private static final String PREFIX = "offline-pack-";
  private static final long MAX_DOWNLOAD_BYTES = 250L * 1024 * 1024;
  private static final long MAX_UNPACKED_BYTES = 400L * 1024 * 1024;
  private static final long STALE_MS = 60L * 60 * 1000;
  private static final int MAX_CHUNK_BYTES = 1024 * 1024;

  private static final Pattern WORDNET_MEMBER = Pattern.compile("^data\\.(noun|verb|adj|adv)$", Pattern.CASE_INSENSITIVE);
  private static final Pattern GCIDE_MEMBER = Pattern.compile("^CIDE\\.[A-Z]$", Pattern.CASE_INSENSITIVE);
  private static final Pattern TEI_MEMBER = Pattern.compile("\\.tei$", Pattern.CASE_INSENSITIVE);
  private static final Pattern JSON_MEMBER = Pattern.compile("\\.json$", Pattern.CASE_INSENSITIVE);

  private OfflineFetch() {}

  private static boolean wantsMember(String format, String entryName) {
    if (entryName == null) return false;
    int slash = Math.max(entryName.lastIndexOf('/'), entryName.lastIndexOf('\\'));
    String base = slash >= 0 ? entryName.substring(slash + 1) : entryName;
    if (base.isEmpty()) return false;
    switch (format) {
      case "wordnet":
        return WORDNET_MEMBER.matcher(base).matches();
      case "gcide":
        return GCIDE_MEMBER.matcher(base).matches();
      case "freedict-tei":
        return TEI_MEMBER.matcher(base).find();
      case "jmdict":
        return JSON_MEMBER.matcher(base).find();
      default:
        return true;
    }
  }

  private static void sweepStale(File cacheDir) {
    File[] children = cacheDir.listFiles();
    if (children == null) return;
    long cutoff = System.currentTimeMillis() - STALE_MS;
    for (File child : children) {
      if (child.getName().startsWith(PREFIX) && child.lastModified() < cutoff) deleteRec(child);
    }
  }

  private static void deleteRec(File f) {
    if (f == null || !f.exists()) return;
    File[] children = f.listFiles();
    if (children != null) for (File c : children) deleteRec(c);
    f.delete();
  }

  private static File sessionDir(Context ctx, String sessionId) throws IOException {
    if (sessionId == null || !sessionId.matches("^[a-zA-Z0-9_-]{8,64}$")) {
      throw new IOException("Invalid session id");
    }
    return new File(ctx.getCacheDir(), PREFIX + sessionId);
  }

  static JSONObject fetchPack(Context ctx, JSONObject p) throws Exception {
    JSONArray urls = p.optJSONArray("urls");
    String archive = p.optString("archive", "plain").toLowerCase(Locale.ROOT);
    String format = p.optString("format", "").toLowerCase(Locale.ROOT);
    if (urls == null || urls.length() == 0) throw new IOException("No download URLs");
    if (!"tar.gz".equals(archive) && !"gz".equals(archive) && !"plain".equals(archive)) {
      throw new IOException("Unsupported streaming archive: " + archive);
    }

    sweepStale(ctx.getCacheDir());
    String sessionId = UUID.randomUUID().toString().replace("-", "");
    File dir = sessionDir(ctx, sessionId);
    if (!dir.mkdirs() && !dir.isDirectory()) throw new IOException("Could not create cache folder");
    File raw = new File(dir, "archive.tmp");

    try {
      downloadFirst(urls, raw);
      List<File> extracted = new ArrayList<>();
      if ("plain".equals(archive)) {
        File out = new File(dir, "0.txt");
        if (!raw.renameTo(out)) throw new IOException("Could not prepare downloaded file");
        extracted.add(out);
      } else if ("gz".equals(archive)) {
        File out = new File(dir, "0.txt");
        unpackGzip(raw, out);
        raw.delete();
        extracted.add(out);
      } else {
        unpackTarGz(raw, dir, format, extracted);
        raw.delete();
      }
      if (extracted.isEmpty()) throw new IOException("Archive contained no dictionary files");

      long totalBytes = 0;
      JSONArray filesJson = new JSONArray();
      for (int i = 0; i < extracted.size(); i++) {
        long sz = extracted.get(i).length();
        totalBytes += sz;
        filesJson.put(new JSONObject().put("index", i).put("size", sz));
      }
      return new JSONObject()
          .put("sessionId", sessionId)
          .put("totalBytes", totalBytes)
          .put("files", filesJson);
    } catch (Exception e) {
      deleteRec(dir);
      throw e;
    }
  }

  private static void downloadFirst(JSONArray urls, File dest) throws IOException {
    // Unlimited overall callTimeout (with 60s stall readTimeout) so slow-but-steady 18 MB
    // downloads finish instead of aborting mid-stream.
    OkHttpClient client = NativeIo.streamingClient(60_000);
    String lastErr = "no URLs";
    for (int i = 0; i < urls.length(); i++) {
      String url = urls.optString(i, "").trim();
      if (url.isEmpty()) continue;
      try {
        Request req = new Request.Builder().url(url).build();
        try (Response res = client.newCall(req).execute()) {
          if (!res.isSuccessful()) {
            lastErr = "HTTP " + res.code() + " (" + url + ")";
            continue;
          }
          ResponseBody body = res.body();
          if (body == null) {
            lastErr = "Empty response (" + url + ")";
            continue;
          }
          long written = 0;
          try (InputStream in = body.byteStream(); OutputStream out = new FileOutputStream(dest)) {
            byte[] buf = new byte[65536];
            int n;
            while ((n = in.read(buf)) != -1) {
              written += n;
              if (written > MAX_DOWNLOAD_BYTES) throw new IOException("Download exceeds size limit");
              out.write(buf, 0, n);
            }
          }
          return;
        }
      } catch (Exception e) {
        dest.delete();
        lastErr = url + ": " + e.getMessage();
      }
    }
    throw new IOException(lastErr);
  }

  private static void unpackGzip(File src, File dest) throws IOException {
    long total = 0;
    try (InputStream in = new GZIPInputStream(new BufferedInputStream(new FileInputStream(src), 65536));
         OutputStream out = new FileOutputStream(dest)) {
      byte[] buf = new byte[65536];
      int n;
      while ((n = in.read(buf)) != -1) {
        total += n;
        if (total > MAX_UNPACKED_BYTES) throw new IOException("Unpacked dictionary exceeds size limit");
        out.write(buf, 0, n);
      }
    }
  }

  private static void unpackTarGz(File src, File dir, String format, List<File> outFiles) throws IOException {
    long total = 0;
    try (TarArchiveInputStream tar = new TarArchiveInputStream(
        new GZIPInputStream(new BufferedInputStream(new FileInputStream(src), 65536)))) {
      TarArchiveEntry entry;
      byte[] buf = new byte[65536];
      while ((entry = tar.getNextEntry()) != null) {
        if (!entry.isFile()) continue;
        if (!wantsMember(format, entry.getName())) continue;
        File out = new File(dir, outFiles.size() + ".txt");
        try (OutputStream fos = new FileOutputStream(out)) {
          int n;
          while ((n = tar.read(buf)) != -1) {
            total += n;
            if (total > MAX_UNPACKED_BYTES) throw new IOException("Unpacked dictionary exceeds size limit");
            fos.write(buf, 0, n);
          }
        }
        outFiles.add(out);
      }
    }
  }

  /**
   * Reads up to `maxBytes` starting at `offset`, trimming any trailing partial multi-byte UTF-8
   * sequence so every returned chunk decodes cleanly without corrupting CJK/Unicode characters.
   */
  static JSONObject readChunk(Context ctx, JSONObject p) throws Exception {
    String sessionId = p.optString("sessionId", "");
    int fileIndex = p.optInt("fileIndex", 0);
    long offset = Math.max(0L, p.optLong("offset", 0L));
    int maxBytes = Math.max(4096, Math.min(MAX_CHUNK_BYTES, p.optInt("maxBytes", 512 * 1024)));
    File file = new File(sessionDir(ctx, sessionId), fileIndex + ".txt");
    if (!file.isFile()) throw new IOException("Session file not found");

    long fileLen = file.length();
    if (offset >= fileLen) {
      return new JSONObject().put("text", "").put("nextOffset", fileLen).put("eof", true);
    }
    int toRead = (int) Math.min(maxBytes, fileLen - offset);
    byte[] buf = new byte[toRead];
    int got = 0;
    try (RandomAccessFile raf = new RandomAccessFile(file, "r")) {
      raf.seek(offset);
      while (got < toRead) {
        int n = raf.read(buf, got, toRead - got);
        if (n < 0) break;
        got += n;
      }
    }
    int usable = (offset + got < fileLen) ? trimIncompleteUtf8Tail(buf, got) : got;
    if (usable == 0 && got > 0) usable = got;
    String text = new String(buf, 0, usable, StandardCharsets.UTF_8);
    long nextOffset = offset + usable;
    return new JSONObject()
        .put("text", text)
        .put("nextOffset", nextOffset)
        .put("eof", got == 0 || nextOffset >= fileLen);
  }

  static int trimIncompleteUtf8Tail(byte[] buf, int len) {
    if (len <= 0) return 0;
    int start = len - 1;
    int minStart = Math.max(0, len - 4);
    while (start > minStart && (buf[start] & 0xC0) == 0x80) start--;
    int b = buf[start] & 0xFF;
    int expected;
    if ((b & 0x80) == 0) expected = 1;
    else if ((b & 0xE0) == 0xC0) expected = 2;
    else if ((b & 0xF0) == 0xE0) expected = 3;
    else if ((b & 0xF8) == 0xF0) expected = 4;
    else return len;
    return (start + expected > len) ? start : len;
  }

  static JSONObject closeSession(Context ctx, String sessionId) throws Exception {
    if (sessionId != null && sessionId.matches("^[a-zA-Z0-9_-]{8,64}$")) {
      deleteRec(sessionDir(ctx, sessionId));
    }
    return new JSONObject().put("ok", true);
  }
}
