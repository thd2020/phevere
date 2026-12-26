package com.phevere.app;

import android.content.Context;
import com.k2fsa.sherpa.onnx.GeneratedAudio;
import com.k2fsa.sherpa.onnx.OfflineTts;
import com.k2fsa.sherpa.onnx.OfflineTtsConfig;
import com.k2fsa.sherpa.onnx.OfflineTtsKokoroModelConfig;
import com.k2fsa.sherpa.onnx.OfflineTtsModelConfig;
import java.io.File;
import java.io.FileOutputStream;
import java.util.zip.ZipInputStream;
import java.util.zip.ZipEntry;
import com.reecedunn.espeak.SpeechSynthesis;

/** Embedded mechanical voice by default; Kokoro is an optional model download. */
final class OfflineSpeech {
  private static final String ESPEAK_DIR = "espeak-1.52.0-slim";
  private static final String LEGACY_ESPEAK_DIR = "espeak-1.52.0";

  private final Context context;
  private OfflineTts engine;
  private File engineModel;
  private String engineLang = "";
  private SpeechSynthesis mechanical;
  private final KokoroIpa kokoroIpa = new KokoroIpa();

  OfflineSpeech(Context context) { this.context = context; }

  private static String baseLang(String lang, String text, boolean phonemes) {
    if (!phonemes && text != null) {
      if (text.codePoints().anyMatch(c -> (c >= 0x3040 && c <= 0x30ff))) return "ja";
      if (text.codePoints().anyMatch(c -> (c >= 0xac00 && c <= 0xd7af))) return "ko";
      if (text.codePoints().anyMatch(c -> (c >= 0x3400 && c <= 0x9fff))) {
        return (lang != null && lang.toLowerCase().startsWith("ja")) ? "ja" : "zh";
      }
    }
    if (lang == null || lang.trim().isEmpty()) return "en";
    String l = lang.trim().toLowerCase();
    int sep = Math.max(l.indexOf('-'), l.indexOf('_'));
    return sep > 0 ? l.substring(0, sep) : l;
  }

  /** Native Kokoro speaker ID for languages with a high-quality v1.0 voice, or -1 otherwise. */
  static int kokoroSpeakerFor(String lang, String text) {
    String base = baseLang(lang, text, false);
    if ("en".equals(base)) return "en-GB".equalsIgnoreCase(lang) ? 20 : 0;
    if ("fr".equals(base)) return 30;
    if ("es".equals(base)) return 28;
    if ("it".equals(base)) return 35;
    if ("pt".equals(base)) return 42;
    if ("hi".equals(base)) return 31;
    if ("zh".equals(base) || "cmn".equals(base)) return 47;
    return -1;
  }

  static String kokoroFrontendLang(String lang, String text) {
    String base = baseLang(lang, text, false);
    if ("fr".equals(base) || "es".equals(base) || "it".equals(base) || "pt".equals(base) || "hi".equals(base)) {
      return base;
    }
    return "";
  }

  /** True when Android's system TextToSpeech should be preferred offline ahead of Kokoro/eSpeak. */
  static boolean preferSystemTtsOffline(String lang, String text, boolean phonemes) {
    if (phonemes) return false;
    String base = baseLang(lang, text, false);
    // English uses Kokoro/eSpeak; fr/es/it/pt/hi use Kokoro's native voices when installed.
    // Chinese and other languages (ja, ko, de, ru, da, ...) sound far more natural with Android system TTS.
    if ("en".equals(base)) return false;
    if ("fr".equals(base) || "es".equals(base) || "it".equals(base) || "pt".equals(base) || "hi".equals(base)) {
      return false;
    }
    return true;
  }

  File synthesize(String text, String lang, float rate, int token) throws Exception {
    return synthesize(text, lang, rate, token, false);
  }

  /** An IPA chip with a neural voice: Kokoro reads the chip's phonemes, as on the desktop. */
  File synthesizeKokoroIpa(String phonemes, int speaker, float rate, int token) throws Exception {
    if (!SpeechModels.useNeural(context)) throw new Exception("No neural voice");
    File wave = new File(context.getCacheDir(), "speech-" + token + ".wav");
    kokoroIpa.synthesize(SpeechModels.root(context), SpeechModels.modelFile(context), phonemes, speaker, rate, wave);
    return wave;
  }

  /** phonemes: text is eSpeak phoneme mnemonics from an IPA chip; only eSpeak can voice those. */
  File synthesize(String text, String lang, float rate, int token, boolean phonemes) throws Exception {
    String base = baseLang(lang, text, phonemes);
    boolean chinese = !phonemes && ("zh".equals(base) || "cmn".equals(base));
    File wave = new File(context.getCacheDir(), "speech-" + token + ".wav");
    int speaker = phonemes ? -1 : kokoroSpeakerFor(lang, text);
    if (phonemes || !SpeechModels.useNeural(context) || speaker < 0) {
      if (mechanical == null) {
        File noBackup = context.getNoBackupFilesDir();
        File root = new File(noBackup, ESPEAK_DIR);
        File ready = new File(root, ".ready");
        if (!ready.exists()) {
          root.mkdirs();
          try (ZipInputStream zip = new ZipInputStream(context.getAssets().open("speech/espeak-data.zip"))) {
            ZipEntry entry;
            while ((entry = zip.getNextEntry()) != null) {
              File dest = new File(root, entry.getName());
              if (!dest.getCanonicalPath().startsWith(root.getCanonicalPath() + File.separator))
                throw new Exception("Invalid voice data path");
              if (entry.isDirectory()) { dest.mkdirs(); continue; }
              dest.getParentFile().mkdirs();
              try (FileOutputStream out = new FileOutputStream(dest)) {
                byte[] buffer = new byte[65536];
                int count;
                while ((count = zip.read(buffer)) != -1) out.write(buffer, 0, count);
              }
            }
          }
          try (FileOutputStream out = new FileOutputStream(ready)) { out.write(1); }
        }
        // Reclaim the legacy full ~17.5 MiB all-languages directory on upgraded installs.
        File legacy = new File(noBackup, LEGACY_ESPEAK_DIR);
        if (legacy.exists()) deleteTree(legacy);
        mechanical = new SpeechSynthesis(root.getAbsolutePath());
      }
      mechanical.synthesize(phonemes ? "[[" + text + "]]" : text, chinese ? "cmn" : "en-GB".equalsIgnoreCase(lang) ? "en-gb" : "en-us", rate, wave);
      return wave;
    }
    File modelFile = SpeechModels.modelFile(context);
    String frontendLang = kokoroFrontendLang(lang, text);
    if (engine != null && (!modelFile.equals(engineModel) || !frontendLang.equals(engineLang))) {
      engine.release();  // switched between compact/full or frontend language
      engine = null;
    }
    if (engine == null) {
      File root = SpeechModels.root(context);
      OfflineTtsKokoroModelConfig kokoro = new OfflineTtsKokoroModelConfig();
      kokoro.setModel(modelFile.getAbsolutePath());
      kokoro.setVoices(new File(root, "voices.bin").getAbsolutePath());
      kokoro.setTokens(new File(root, "tokens.txt").getAbsolutePath());
      kokoro.setDataDir(new File(root, "espeak-ng-data").getAbsolutePath());
      if (frontendLang.isEmpty()) {
        kokoro.setLexicon(new File(root, "lexicon-us-en.txt").getAbsolutePath() + ","
            + new File(root, "lexicon-zh.txt").getAbsolutePath());
      } else {
        kokoro.setLexicon("");
        kokoro.setLang(frontendLang);
      }
      OfflineTtsModelConfig model = new OfflineTtsModelConfig();
      model.setKokoro(kokoro);
      model.setNumThreads(2);
      OfflineTtsConfig config = new OfflineTtsConfig();
      config.setModel(model);
      if (frontendLang.isEmpty()) {
        StringBuilder fsts = new StringBuilder();
        for (String name : new String[]{"phone-zh.fst", "date-zh.fst", "number-zh.fst"}) {
          File f = new File(root, name);
          if (f.isFile()) {
            if (fsts.length() > 0) fsts.append(',');
            fsts.append(f.getAbsolutePath());
          }
        }
        if (fsts.length() > 0) config.setRuleFsts(fsts.toString());
      }
      engine = new OfflineTts(null, config);
      engineModel = modelFile;
      engineLang = frontendLang;
    }
    GeneratedAudio audio = engine.generate(text, speaker, rate);
    if (audio.getSamples().length == 0) throw new Exception("No speech generated for this text");
    if (!audio.save(wave.getAbsolutePath())) throw new Exception("Could not prepare speech audio");
    return wave;
  }

  private static void deleteTree(File file) {
    File[] children = file.listFiles();
    if (children != null) {
      for (File child : children) deleteTree(child);
    }
    //noinspection ResultOfMethodCallIgnored
    file.delete();
  }

}
