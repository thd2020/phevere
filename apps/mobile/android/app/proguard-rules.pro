# Project-specific R8 / ProGuard rules for Phevere Android release builds.

# Preserve stack-trace line numbers, runtime annotations, generics, and JS bridge metadata.
-keepattributes *Annotation*,Signature,InnerClasses,EnclosingMethod,SourceFile,LineNumberTable,JavascriptInterface

# WebView JS bridge (@JavascriptInterface methods are invoked from WebView JavaScript).
-keepclassmembers class * {
    @android.webkit.JavascriptInterface <methods>;
}
-keepclassmembers class com.phevere.app.NativeBridge {
    public *;
}

# eSpeak NG JNI uses this exact class, native methods, and nativeSynthCallback([B)V callback.
-keep class com.reecedunn.espeak.SpeechSynthesis { *; }

# sherpa-onnx JNI looks up config, model, and audio classes/fields by name.
-keep class com.k2fsa.sherpa.onnx.** { *; }
-keep interface com.k2fsa.sherpa.onnx.** { *; }

# ONNX Runtime Android JNI bindings (used by KokoroIpa).
-keep class ai.onnxruntime.** { *; }
-keep interface ai.onnxruntime.** { *; }

# Google ML Kit bundled OCR (Latin + Chinese).
-keep class com.google.mlkit.vision.text.** { *; }
-keep class com.google.mlkit.vision.common.** { *; }
-dontwarn com.google.mlkit.**
-dontwarn com.google.android.gms.**

# LSPosed / Xposed module entries (loaded by exact class name via assets/xposed_init
# and META-INF/xposed/java_init.list) plus libxposed remote preferences service.
-keep class com.phevere.app.SelectionToolbarHook { *; }
-keep class com.phevere.app.ModernSelectionHook { *; }
-keep class com.phevere.app.SelectionBar { *; }
-keep class com.phevere.app.SelectionBar$* { *; }
-keep class com.phevere.app.LsposedPrefs { *; }
-keep class com.phevere.app.LsposedPrefs$* { *; }
-keep class io.github.libxposed.service.** { *; }
-dontwarn de.robv.android.xposed.**
-dontwarn io.github.libxposed.**

# Speech and in-app updater classes (keep names/members intact for JNI, callbacks, diagnostics).
-keep class com.phevere.app.OfflineSpeech { *; }
-keep class com.phevere.app.KokoroIpa { *; }
-keep class com.phevere.app.SpeechModels { *; }
-keep class com.phevere.app.SpeechModels$* { *; }
-keep class com.phevere.app.AppUpdate { *; }
-keep class com.phevere.app.AppUpdate$* { *; }

# Apache Commons Compress: allow R8 to shrink unused archive/codec classes (only Tar + BZip2
# are used by SpeechModels) while suppressing missing-class errors for optional JVM/compressor deps.
-dontwarn org.apache.commons.compress.**
-dontwarn org.apache.commons.io.**
-dontwarn org.apache.commons.codec.**
-dontwarn org.tukaani.xz.**
-dontwarn com.github.luben.**
-dontwarn org.brotli.**
-dontwarn org.objectweb.asm.**
-dontwarn org.osgi.**
-dontwarn java.lang.management.**
-dontwarn javax.naming.**
-dontwarn javax.annotation.**

# Optional TLS platform providers referenced dynamically by OkHttp.
-dontwarn okhttp3.internal.platform.**
-dontwarn org.conscrypt.**
-dontwarn org.bouncycastle.**
-dontwarn org.openjsse.**
