package com.phevere.app;

import android.content.Context;
import android.util.Base64;

import org.json.JSONObject;

import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.nio.charset.Charset;
import java.nio.charset.StandardCharsets;
import java.util.Iterator;
import java.util.concurrent.TimeUnit;

import okhttp3.MediaType;
import okhttp3.OkHttpClient;
import okhttp3.Request;
import okhttp3.RequestBody;
import okhttp3.Response;
import okhttp3.ResponseBody;

final class NativeIo {
  static final int MAX_BYTES = 24 * 1024 * 1024;

  /**
   * One client for every request, so DNS, TCP and TLS setup is paid once per host.
   * newBuilder() below shares its connection pool and dispatcher.
   */
  private static final OkHttpClient SHARED = new OkHttpClient();

  private NativeIo() {}

  /** Shared connection-pooled client with caller-specified per-call timeout. */
  static OkHttpClient client(int timeoutMs) {
    return SHARED.newBuilder()
        .connectTimeout(timeoutMs, TimeUnit.MILLISECONDS)
        .readTimeout(timeoutMs, TimeUnit.MILLISECONDS)
        .callTimeout(timeoutMs + 2000L, TimeUnit.MILLISECONDS)
        .build();
  }

  /** Streaming client with stall timeouts but no total wall-clock cap (for multi-MB archives). */
  static OkHttpClient streamingClient(int readTimeoutMs) {
    return SHARED.newBuilder()
        .connectTimeout(30_000L, TimeUnit.MILLISECONDS)
        .readTimeout(readTimeoutMs, TimeUnit.MILLISECONDS)
        .callTimeout(0L, TimeUnit.MILLISECONDS)
        .build();
  }

  static JSONObject http(JSONObject p) throws Exception {
    String url = p.getString("url");
    String method = p.optString("method", "GET");
    int timeout = p.optInt("timeoutMs", 8000);
    String as = p.optString("responseType", "text");
    OkHttpClient client = client(timeout);
    Request.Builder b = new Request.Builder().url(url);
    JSONObject headers = p.optJSONObject("headers");
    // Header names are case-insensitive; fetch() callers send them lowercased.
    String requestType = "application/json";
    if (headers != null) {
      Iterator<String> keys = headers.keys();
      while (keys.hasNext()) {
        String k = keys.next();
        if ("content-type".equalsIgnoreCase(k)) requestType = headers.optString(k, requestType);
        else b.header(k, headers.optString(k));
      }
    }
    String body = p.optString("body", null);
    if (body != null && !"null".equals(body) && !body.isEmpty() && !"GET".equalsIgnoreCase(method)) {
      b.method(method, RequestBody.create(body, MediaType.parse(requestType)));
    } else {
      b.method(method, null);
    }
    try (Response res = client.newCall(b.build()).execute()) {
      JSONObject out = new JSONObject();
      out.put("status", res.code());
      ResponseBody rb = res.body();
      String ct = rb != null && rb.contentType() != null ? rb.contentType().toString() : "";
      out.put("contentType", ct);
      if (rb == null) {
        out.put("text", "");
        return out;
      }
      byte[] bytes = rb.bytes();
      if (bytes.length > MAX_BYTES) throw new Exception("Response too large");
      if ("bytes".equals(as)) out.put("b64", Base64.encodeToString(bytes, Base64.NO_WRAP));
      else out.put("text", new String(bytes, charset(rb.contentType())));
      return out;
    }
  }

  /** The charset the server declared (GBK, Latin-1…); UTF-8 when it names none. */
  private static Charset charset(MediaType type) {
    Charset declared = type == null ? null : type.charset(null);
    return declared != null ? declared : StandardCharsets.UTF_8;
  }

  static JSONObject readFile(Context ctx, String name) throws Exception {
    File f = new File(ctx.getFilesDir(), safeName(name));
    JSONObject out = new JSONObject();
    if (!f.exists()) {
      out.put("b64", JSONObject.NULL);
      return out;
    }
    FileInputStream in = new FileInputStream(f);
    byte[] bytes = readAll(in);
    in.close();
    out.put("b64", Base64.encodeToString(bytes, Base64.NO_WRAP));
    return out;
  }

  static void writeFile(Context ctx, String name, String b64) throws Exception {
    File f = new File(ctx.getFilesDir(), safeName(name));
    byte[] bytes = Base64.decode(b64, Base64.DEFAULT);
    FileOutputStream out = new FileOutputStream(f);
    out.write(bytes);
    out.close();
  }

  static String safeName(String name) {
    String n = name == null ? "file" : name.replace("\\", "_").replace("/", "_");
    if (n.contains("..")) n = "file";
    return n;
  }

  static byte[] readAll(InputStream in) throws Exception {
    ByteArrayOutputStream bos = new ByteArrayOutputStream();
    byte[] buf = new byte[8192];
    int n;
    int total = 0;
    while ((n = in.read(buf)) > 0) {
      total += n;
      if (total > MAX_BYTES) throw new Exception("File too large");
      bos.write(buf, 0, n);
    }
    in.close();
    return bos.toByteArray();
  }
}
