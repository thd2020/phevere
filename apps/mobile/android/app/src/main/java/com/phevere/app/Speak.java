package com.phevere.app;

import android.content.Context;
import android.media.AudioAttributes;
import android.media.MediaPlayer;
import android.media.audiofx.LoudnessEnhancer;
import android.os.Build;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.os.SystemClock;
import android.speech.tts.TextToSpeech;
import android.speech.tts.UtteranceProgressListener;

import java.io.File;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.security.MessageDigest;
import java.util.Locale;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.concurrent.atomic.AtomicLong;

/** Bundled offline speech and recorded pronunciation clips. No system TTS dependency. */
final class Speak {
  private static Speak inst;
  private final OfflineSpeech offline;
  private final ExecutorService synthesis = Executors.newSingleThreadExecutor();
  /** Dedicated executor for user-initiated clip downloads so background prefetch never blocks playUrl. */
  private final ExecutorService playExecutor = Executors.newSingleThreadExecutor();
  private final ExecutorService prefetcher = Executors.newFixedThreadPool(2);
  private final Context context;
  private final Handler main = new Handler(Looper.getMainLooper());
  private File speechFile;
  interface Completion { void finish(String error); }
  private Completion pendingDone;
  /**
   * Monotonic playback sequence incremented on every stop(), playUrl(), speak(), and speakIpa().
   * Every async step verifies seq == playSeq.get() before synthesizing or starting MediaPlayer,
   * preventing races or mechanical+human voice overlap across BridgeRouter's thread pool.
   */
  private final AtomicLong playSeq = new AtomicLong(0);
  private MediaPlayer player;
  private volatile TextToSpeech systemTts;
  private final Object systemTtsLock = new Object();
  private final AtomicBoolean systemTtsReady = new AtomicBoolean(false);
  private final CountDownLatch systemTtsLatch = new CountDownLatch(1);
  private boolean systemTtsInitStarted = false;
  /**
   * When the current player started making sound (uptime milliseconds), or 0 before it starts. A
   * clip that fails after playing HEARD_MS has been heard, so it ends as done rather than as an
   * error; an error would make the page try the next clip or the synthetic voice, and the learner
   * would hear the word twice. One that fails sooner was not heard, and the page falls back.
   */
  private long startedAt;
  private static final long HEARD_MS = 300;
  private LoudnessEnhancer boost;
  /**
   * Settings → Audio → Playback volume as a gain, 0–2: the slider's middle (50%) is the
   * player's full level, and the upper half boosts quiet clips and speech.
   */
  private volatile float volume = 1f;

  void setVolume(float value) { volume = Math.max(0f, Math.min(2f, value)); }

  static synchronized Speak get(Context ctx) {
    if (inst == null) inst = new Speak(ctx.getApplicationContext());
    return inst;
  }

  private Speak(Context ctx) {
    context = ctx;
    offline = new OfflineSpeech(ctx);
  }

  void speak(String text, String lang, float rate, Completion done) {
    speak(text, lang, rate, false, done);
  }

  private synchronized TextToSpeech ensureSystemTts() {
    if (!systemTtsInitStarted) {
      systemTtsInitStarted = true;
      systemTts = new TextToSpeech(context, status -> {
        systemTtsReady.set(status == TextToSpeech.SUCCESS);
        systemTtsLatch.countDown();
      });
    }
    try {
      systemTtsLatch.await(2500, TimeUnit.MILLISECONDS);
    } catch (InterruptedException ignored) {
      Thread.currentThread().interrupt();
    }
    return systemTtsReady.get() ? systemTts : null;
  }

  private static Locale localeForSystemTts(String lang, String text) {
    String raw = lang != null ? lang.trim().replace('_', '-') : "";
    String base = OfflineSpeech.baseLang(lang, text, false);
    if ("zh".equals(base) || "cmn".equals(base)) {
      String lower = raw.toLowerCase(Locale.ROOT);
      if (lower.startsWith("zh-tw") || lower.startsWith("zh-hant") || lower.startsWith("zh-hk")) {
        return Locale.forLanguageTag("zh-TW");
      }
      return Locale.forLanguageTag("zh-CN");
    }
    if (!raw.isEmpty() && raw.toLowerCase(Locale.ROOT).startsWith(base)) {
      return Locale.forLanguageTag(raw);
    }
    return Locale.forLanguageTag(base);
  }

  private boolean speakWithSystemTts(String text, String lang, float rate, long seq) {
    TextToSpeech tts = ensureSystemTts();
    if (tts == null || seq != playSeq.get()) return false;
    Locale locale = localeForSystemTts(lang, text);
    synchronized (systemTtsLock) {
      if (seq != playSeq.get()) return false;
      int avail = tts.isLanguageAvailable(locale);
      if (avail < TextToSpeech.LANG_AVAILABLE) return false;
      int setRes = tts.setLanguage(locale);
      if (setRes < TextToSpeech.LANG_AVAILABLE) return false;
      tts.setSpeechRate(clampRate(rate));
      String uttId = "pv-" + seq;
      tts.setOnUtteranceProgressListener(new UtteranceProgressListener() {
        @Override public void onStart(String utteranceId) {}
        @Override public void onDone(String utteranceId) {
          if (uttId.equals(utteranceId)) main.post(() -> { if (seq == playSeq.get()) fireDone(); });
        }
        @Override public void onError(String utteranceId) {
          if (uttId.equals(utteranceId)) main.post(() -> { if (seq == playSeq.get()) finish("Could not play pronunciation."); });
        }
      });
      Bundle params = new Bundle();
      params.putFloat(TextToSpeech.Engine.KEY_PARAM_VOLUME, Math.min(1f, volume));
      int rc = tts.speak(text, TextToSpeech.QUEUE_FLUSH, params, uttId);
      return rc == TextToSpeech.SUCCESS;
    }
  }

  void speak(String text, String lang, float rate, boolean phonemes, Completion done) {
    final long seq = playSeq.incrementAndGet();
    interrupt();
    pendingDone = done;
    if (text == null || text.trim().isEmpty()) { fireDone(); return; }
    final int fileTag = (int) (seq & 0x7fffffff);
    synthesis.execute(() -> {
      if (seq != playSeq.get()) return;
      boolean wantSystem = OfflineSpeech.preferSystemTtsOffline(lang, text, phonemes)
          || (!phonemes && !SpeechModels.useNeural(context) && lang != null && !lang.toLowerCase().startsWith("en"));
      if (wantSystem && speakWithSystemTts(text, lang, rate, seq)) return;
      if (seq != playSeq.get()) return;
      try {
        File wave = offline.synthesize(text, lang, clampRate(rate), fileTag, phonemes);
        if (seq != playSeq.get()) { wave.delete(); return; }
        main.post(() -> {
          if (seq != playSeq.get()) { wave.delete(); return; }
          speechFile = wave;
          startPlayer(wave.getAbsolutePath(), 1f, seq);
        });
      } catch (Exception | LinkageError error) {
        if (seq == playSeq.get() && !phonemes && speakWithSystemTts(text, lang, rate, seq)) return;
        main.post(() -> {
          if (seq == playSeq.get()) finish("Could not play pronunciation.");
        });
      }
    });
  }

  /**
   * An IPA chip with a neural voice: Kokoro reads `kokoro` (its phonemes) with `speaker`. When
   * that fails, eSpeak reads `espeak` (the same IPA as eSpeak mnemonics), so each chip still
   * sounds like its own pronunciation.
   */
  void speakIpa(String kokoro, int speaker, String espeak, String lang, float rate, Completion done) {
    final long seq = playSeq.incrementAndGet();
    interrupt();
    pendingDone = done;
    final int fileTag = (int) (seq & 0x7fffffff);
    synthesis.execute(() -> {
      if (seq != playSeq.get()) return;
      File wave;
      try {
        wave = offline.synthesizeKokoroIpa(kokoro, speaker, clampRate(rate), fileTag);
      } catch (Exception | LinkageError neuralError) {
        if (seq != playSeq.get()) return;
        try {
          wave = offline.synthesize(espeak, lang, clampRate(rate), fileTag, true);
        } catch (Exception | LinkageError error) {
          main.post(() -> {
            if (seq == playSeq.get()) finish("Could not play pronunciation.");
          });
          return;
        }
      }
      final File ready = wave;
      if (seq != playSeq.get()) { ready.delete(); return; }
      main.post(() -> {
        if (seq != playSeq.get()) { ready.delete(); return; }
        speechFile = ready;
        startPlayer(ready.getAbsolutePath(), 1f, seq);
      });
    });
  }

  /** Recorded clips are kept in the cache folder by URL, so a word plays at once the second time. */
  /** True when the recording at `url` is already kept on the phone. */
  boolean hasClip(String url) {
    File f = clipFile(url);
    return f != null && f.isFile() && f.length() > 0;
  }

  private File clipFile(String url) {
    try {
      byte[] h = MessageDigest.getInstance("SHA-1").digest(url.getBytes("UTF-8"));
      StringBuilder sb = new StringBuilder();
      for (byte b : h) sb.append(String.format("%02x", b));
      String ext = url.replaceAll("[?#].*$", "").replaceAll("^.*\\.", "");
      if (!ext.matches("[A-Za-z0-9]{2,4}")) ext = "mp3";
      File dir = new File(context.getCacheDir(), "pronunciations");
      dir.mkdirs();
      return new File(dir, sb + "." + ext);
    } catch (Exception e) {
      return null;
    }
  }

  /** Download a clip into the cache; returns the file, or null when it could not be fetched. */
  private File fetchClip(String url) {
    File dest = clipFile(url);
    if (dest == null) return null;
    if (dest.isFile() && dest.length() > 0) return dest;
    File tmp = new File(dest.getPath() + "." + Thread.currentThread().getId() + "." + System.nanoTime() + ".part");
    HttpURLConnection conn = null;
    try {
      conn = (HttpURLConnection) new URL(url).openConnection();
      conn.setConnectTimeout(3500);
      conn.setReadTimeout(5000);
      conn.setInstanceFollowRedirects(true);
      conn.setRequestProperty("User-Agent", "Phevere/4 (https://github.com/thd2020/phevere)");
      if (conn.getResponseCode() != 200) return null;
      try (InputStream in = conn.getInputStream(); FileOutputStream out = new FileOutputStream(tmp)) {
        byte[] buf = new byte[32768];
        int n;
        while ((n = in.read(buf)) != -1) out.write(buf, 0, n);
      }
      if (tmp.length() == 0) { tmp.delete(); return null; }
      if (dest.isFile() && dest.length() > 0) { tmp.delete(); return dest; }
      if (!tmp.renameTo(dest)) { tmp.delete(); return dest.isFile() && dest.length() > 0 ? dest : null; }
      return dest;
    } catch (Exception e) {
      tmp.delete();
      return null;
    } finally {
      if (conn != null) conn.disconnect();
    }
  }

  /** Fetch clips ahead of a press (after a lookup) on the background prefetcher pool. */
  void prefetch(java.util.List<String> urls) {
    for (String url : urls) {
      if (url == null || !url.startsWith("http")) continue;
      prefetcher.execute(() -> fetchClip(url));
    }
  }

  void playUrl(String url, float rate, Completion done) {
    final long seq = playSeq.incrementAndGet();
    interrupt();
    pendingDone = done;
    if (url == null || url.isEmpty()) {
      finish("No recording available.");
      return;
    }
    File cached = clipFile(url);
    if (cached != null && cached.isFile() && cached.length() > 0) {
      startPlayer(cached.getAbsolutePath(), rate, seq);
      return;
    }
    // Not cached yet: download on dedicated playExecutor so prefetch never blocks playback.
    // Reject immediately if download fails rather than passing a dead URL into a 20 s MediaPlayer timeout.
    playExecutor.execute(() -> {
      if (seq != playSeq.get()) return;
      File file = fetchClip(url);
      if (seq != playSeq.get()) return;
      main.post(() -> {
        if (seq != playSeq.get()) return;
        if (file == null || !file.isFile() || file.length() == 0) {
          finish("Could not download pronunciation recording.");
          return;
        }
        startPlayer(file.getAbsolutePath(), rate, seq);
      });
    });
  }

  private void startPlayer(String path, float rate, long seq) {
    if (seq != playSeq.get()) return;
    try {
      startedAt = 0;
      player = new MediaPlayer();
      player.setAudioAttributes(new AudioAttributes.Builder()
          .setUsage(AudioAttributes.USAGE_MEDIA)
          .setContentType(AudioAttributes.CONTENT_TYPE_SPEECH)
          .build());
      player.setDataSource(path);
      player.setOnPreparedListener(mp -> {
        if (seq != playSeq.get()) {
          try { mp.release(); } catch (Exception ignored) {}
          return;
        }
        try {
          if (Build.VERSION.SDK_INT >= 23) {
            mp.setPlaybackParams(mp.getPlaybackParams().setSpeed(clampRate(rate)));
          }
        } catch (Exception ignored) {
        }
        float level = Math.min(1f, volume);
        mp.setVolume(level, level);
        applyBoost(mp);
        try { mp.start(); startedAt = SystemClock.uptimeMillis(); }
        catch (Exception e) { stopMedia(); finish("Could not start pronunciation recording."); }
      });
      player.setOnCompletionListener(mp -> {
        if (seq == playSeq.get()) { stopMedia(); fireDone(); }
      });
      player.setOnErrorListener((mp, what, extra) -> {
        if (seq != playSeq.get()) return true;
        boolean heard = heard();
        stopMedia();
        if (heard) fireDone();
        else finish("Could not play pronunciation recording.");
        return true;
      });
      player.prepareAsync();
      final MediaPlayer preparing = player;
      main.postDelayed(() -> {
        if (seq != playSeq.get() || player != preparing || pendingDone == null || player.isPlaying()) return;
        boolean heard = heard();
        stopMedia();
        if (heard) fireDone();
        else finish("Pronunciation recording timed out.");
      }, 8000);
    } catch (Exception e) {
      stopMedia();
      finish("Could not load pronunciation recording.");
    }
  }

  private boolean heard() {
    return startedAt > 0 && SystemClock.uptimeMillis() - startedAt >= HEARD_MS;
  }

  void stop() {
    final long seq = playSeq.incrementAndGet();
    if (Looper.myLooper() == Looper.getMainLooper()) {
      interrupt();
    } else {
      main.post(() -> {
        if (seq == playSeq.get()) interrupt();
      });
    }
  }

  private void interrupt() {
    TextToSpeech tts = systemTts;
    if (tts != null && systemTtsReady.get()) {
      synchronized (systemTtsLock) {
        try { tts.stop(); } catch (Exception ignored) {}
      }
    }
    stopMedia();
    fireDone();
  }

  /** Gain above 1 goes through LoudnessEnhancer, in millibels: 20·log10(gain)·100. */
  private void applyBoost(MediaPlayer mp) {
    releaseBoost();
    if (volume <= 1.01f) return;
    try {
      boost = new LoudnessEnhancer(mp.getAudioSessionId());
      boost.setTargetGain(Math.round((float) (2000 * Math.log10(volume))));
      boost.setEnabled(true);
    } catch (RuntimeException ignored) {
      releaseBoost();  // no effect on this device: play at full level
    }
  }

  private void releaseBoost() {
    if (boost == null) return;
    try { boost.release(); } catch (RuntimeException ignored) {}
    boost = null;
  }

  private void stopMedia() {
    releaseBoost();
    if (player == null) return;
    try {
      player.stop();
    } catch (Exception ignored) {
    }
    try {
      player.release();
    } catch (Exception ignored) {
    }
    player = null;
    if (speechFile != null) { speechFile.delete(); speechFile = null; }
  }

  private void fireDone() {
    finish(null);
  }

  private void finish(String error) {
    Completion d = pendingDone;
    pendingDone = null;
    if (d != null) d.finish(error);
  }

  private static float clampRate(float rate) {
    if (rate < 0.5f) return 0.5f;
    if (rate > 2f) return 2f;
    return rate;
  }

}
