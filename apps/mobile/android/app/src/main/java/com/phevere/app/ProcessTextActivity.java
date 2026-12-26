package com.phevere.app;

import android.app.Activity;
import android.content.Intent;
import android.os.Bundle;

/** Selection-tray Phevere: popup over the other app, never the full dictionary. */
public class ProcessTextActivity extends Activity {
  @Override
  protected void onCreate(Bundle savedInstanceState) {
    super.onCreate(savedInstanceState);
    CharSequence extra = getIntent() != null ? getIntent().getCharSequenceExtra(Intent.EXTRA_PROCESS_TEXT) : null;
    if (extra == null && getIntent() != null) extra = getIntent().getCharSequenceExtra(Intent.EXTRA_TEXT);
    String text = extra == null ? "" : extra.toString().trim();
    if (getIntent() != null && getIntent().getBooleanExtra(SelectionBar.EXTRA_VIA_HOOK, false)) {
      CapturePrefs.markModuleSeen(this);
    } else if (getIntent() != null && Intent.ACTION_PROCESS_TEXT.equals(getIntent().getAction())) {
      // A selection bar the module did not reach: offer to add the app that drew it.
      LsposedPrefs.offerScope(this, launchingPackage());
    }
    if (!text.isEmpty()) {
      SourceHint.set(text, source(text));
      // The LSPosed module passes where the selection is; otherwise use what is known.
      openPopup(this, text, SelectionAnchor.from(getIntent()));
      overridePendingTransition(0, 0);
    }
    finish();
  }

  /**
   * Where the selection was: the launching app's name and package (falling back to LSPosed extras
   * when getReferrer() is null), plus page title, URL, and surrounding sentence when available.
   * Null for a lookup from inside Phevere.
   */
  private org.json.JSONObject source(String lookupText) {
    android.content.Intent in = getIntent();
    String pkg = launchingPackage();
    if ((pkg == null || pkg.isEmpty()) && in != null) {
      pkg = in.getStringExtra(SelectionBar.EXTRA_SOURCE_PKG);
    }
    if (getPackageName().equals(pkg)) return null;
    String app = in != null ? in.getStringExtra(SelectionBar.EXTRA_SOURCE_APP) : null;
    if ((app == null || app.trim().isEmpty()) && pkg != null && !pkg.isEmpty()) {
      try {
        android.content.pm.PackageManager pm = getPackageManager();
        app = pm.getApplicationLabel(pm.getApplicationInfo(pkg, 0)).toString();
      } catch (Exception e) {
        app = pkg;
      }
    }
    if (app == null || app.trim().isEmpty()) return null;
    try {
      String title = in != null ? in.getStringExtra(SelectionBar.EXTRA_SOURCE_TITLE) : null;
      String url = in != null ? in.getStringExtra(SelectionBar.EXTRA_SOURCE_URL) : null;
      // Do not record private/incognito browsing sessions on Android either.
      if (title != null && title.matches("(?i).*(\\(incognito\\)|\\bincognito\\b|inprivate|private browsing|\\(private\\)|无痕|隐身|隐私浏览|私密浏览).*")) {
        return null;
      }
      org.json.JSONObject out = new org.json.JSONObject().put("app", app.trim());
      if (pkg != null && !pkg.isEmpty()) out.put("appId", pkg);
      String sentence = in != null ? in.getStringExtra(SelectionBar.EXTRA_SOURCE_SENTENCE) : null;
      if (sentence == null || sentence.trim().isEmpty()) {
        sentence = SelectionAccessibilityService.recentParagraphFor(lookupText, pkg);
      }
      if (title != null && !title.trim().isEmpty() && !title.trim().equals(app.trim())) out.put("title", title.trim());
      if (url != null && (url.startsWith("https://") || url.startsWith("http://"))) out.put("url", url);
      if (sentence != null && !sentence.trim().isEmpty()) {
        String clean = sentence.replaceAll("\\s+", " ").trim();
        if (clean.length() > lookupText.length()) {
          if (clean.length() > 600) {
            int cut = clean.lastIndexOf(' ', 599);
            clean = clean.substring(0, cut > 300 ? cut : 599).trim();
          }
          out.put("sentence", clean);
        }
      }
      return out;
    } catch (Exception e) {
      return null;
    }
  }

  /** The app that started this lookup, from the referrer Android records for the launch. */
  private String launchingPackage() {
    android.net.Uri referrer = getReferrer();
    if (referrer == null || !"android-app".equals(referrer.getScheme())) return null;
    return referrer.getHost();
  }

  /** The one pop-up path: selection tray in other apps and selections inside Phevere. */
  static void openPopup(android.content.Context ctx, String text) {
    openPopup(ctx, text, null);
  }

  /** anchor: the selection in screen pixels when known; else a recent accessibility position. */
  static void openPopup(android.content.Context ctx, String text, android.graphics.Rect anchor) {
    if (anchor == null) anchor = SelectionAnchor.recent();
    if (CapturePrefs.floatingStrip(ctx) && CapturePrefs.canDrawOverlays(ctx)) {
      OverlayService.show(ctx, text, anchor);
      return;
    }
    Intent i = new Intent(ctx, StripActivity.class);
    i.putExtra(CapturePrefs.EXTRA_QUERY, text);
    SelectionAnchor.put(i, anchor);
    i.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_CLEAR_TOP | Intent.FLAG_ACTIVITY_NO_ANIMATION);
    ctx.startActivity(i);
  }
}
