package com.phevere.app;

import android.app.Service;
import android.content.Context;
import android.content.Intent;
import android.graphics.PixelFormat;
import android.net.Uri;
import android.os.Build;
import android.os.IBinder;
import android.provider.Settings;
import android.util.DisplayMetrics;
import android.view.LayoutInflater;
import android.view.View;
import android.view.WindowManager;
import android.webkit.WebView;

import androidx.annotation.Nullable;
import androidx.core.content.ContextCompat;

import org.json.JSONObject;

import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

public class OverlayService extends Service implements NativeBridge.Target, BridgeRouter.Host {
  private final ExecutorService io = Executors.newCachedThreadPool();
  private final BridgeRouter router = new BridgeRouter(this);
  private WindowManager wm;
  private View root;
  private WebView web;
  private String pendingText;
  private String pendingOrigin = "process-text";
  private String lastText;
  private long lastAt;
  private String pendingJsId;
  private String pendingSaveText;
  private boolean pageReady;
  private boolean pinned;
  private final NotebookClose closer = new NotebookClose();

  public static void show(Context ctx, String text) {
    show(ctx, text, null);
  }

  public static void show(Context ctx, String text, android.graphics.Rect anchor) {
    Intent i = new Intent(ctx, OverlayService.class);
    i.putExtra(CapturePrefs.EXTRA_QUERY, text);
    SelectionAnchor.put(i, anchor);
    try {
      if (Build.VERSION.SDK_INT >= 26) ContextCompat.startForegroundService(ctx, i);
      else ctx.startService(i);
    } catch (Exception e) {
      ctx.startService(i);
    }
  }

  public static void hide(Context ctx) {
    ctx.stopService(new Intent(ctx, OverlayService.class));
  }

  @Override
  public int onStartCommand(Intent intent, int flags, int startId) {
    String text = intent != null ? intent.getStringExtra(CapturePrefs.EXTRA_QUERY) : null;
    // The selection bar and the accessibility fallback can both report one selection.
    boolean repeat = root != null && text != null && text.equals(lastText)
        && android.os.SystemClock.uptimeMillis() - lastAt < 3000;
    if (text != null && !text.isEmpty() && !repeat) {
      lastText = text;
      lastAt = android.os.SystemClock.uptimeMillis();
      pendingText = text;
      pendingOrigin = "process-text";
    }
    try {
      Notify.startForeground(this, overlayRouteJson(lastText));
    } catch (Exception ignored) {
    }
    android.graphics.Rect anchor = repeat ? null : SelectionAnchor.from(intent);
    if (root == null) attach(anchor);
    else {
      if (closer.waiting() && text != null && !text.isEmpty()) {
        // A new selection while the last pop-up finished saving: keep this one open.
        closer.cancel();
        showWindow(true);
      }
      if (anchor != null && !pinned) {
        // Like desktop: each new selection brings the pop-up next to that word unless pinned.
        WindowManager.LayoutParams lp = (WindowManager.LayoutParams) root.getLayoutParams();
        PopupLayout.place(lp, this, anchor);
        wm.updateViewLayout(root, lp);
      }
      if (pageReady && pendingText != null) injectIncoming();
    }
    return START_NOT_STICKY;
  }

  private static String overlayRouteJson(String word) {
    try {
      JSONObject route = new JSONObject().put("kind", "incoming");
      if (word != null && !word.trim().isEmpty()) route.put("word", word.trim());
      return route.toString();
    } catch (Exception e) {
      return null;
    }
  }

  private void attach(android.graphics.Rect anchor) {
    wm = (WindowManager) getSystemService(WINDOW_SERVICE);
    root = LayoutInflater.from(this).inflate(R.layout.overlay_strip, null);
    web = root.findViewById(R.id.webview);
    web.setBackgroundColor(android.graphics.Color.TRANSPARENT);
    DisplayMetrics dm = getResources().getDisplayMetrics();
    WindowManager.LayoutParams lp = new WindowManager.LayoutParams(
        WindowManager.LayoutParams.MATCH_PARENT,
        (int) (dm.heightPixels * 0.62f),
        WindowManager.LayoutParams.TYPE_APPLICATION_OVERLAY,
        WindowManager.LayoutParams.FLAG_NOT_TOUCH_MODAL
            | WindowManager.LayoutParams.FLAG_WATCH_OUTSIDE_TOUCH
            | WindowManager.LayoutParams.FLAG_LAYOUT_IN_SCREEN,
        PixelFormat.TRANSLUCENT
    );
    PopupLayout.place(lp, this, anchor);
    lp.softInputMode = WindowManager.LayoutParams.SOFT_INPUT_ADJUST_RESIZE;
    WebViews.bind(web, WebViews.assets(this), this, true, () -> {
      // Incoming text stays pending until JS explicitly calls getPendingText.
    });
    Notebook.register(this);
    try {
      wm.addView(root, lp);
      PopupLayout.draggable(root.findViewById(R.id.popup_handle), this,
          () -> (WindowManager.LayoutParams) root.getLayoutParams(), next -> wm.updateViewLayout(root, next));
      PopupLayout.resizable(root, this,
          () -> (WindowManager.LayoutParams) root.getLayoutParams(), next -> wm.updateViewLayout(root, next));
      // Like desktop: a tap anywhere outside closes the popup (the tap still reaches that app).
      // The keyboard is also "outside", so keep the popup while typing in it or while pinned.
      root.setOnTouchListener((view, event) -> {
        if (event.getActionMasked() != android.view.MotionEvent.ACTION_OUTSIDE) return false;
        if (pinned) return false;
        androidx.core.view.WindowInsetsCompat insets = androidx.core.view.ViewCompat.getRootWindowInsets(view);
        if (insets != null && insets.isVisible(androidx.core.view.WindowInsetsCompat.Type.ime())) return false;
        closeStrip();
        return true;
      });
    } catch (Exception e) {
      Intent i = new Intent(this, StripActivity.class);
      if (pendingText != null) i.putExtra(CapturePrefs.EXTRA_QUERY, pendingText);
      i.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
      startActivity(i);
      stopSelf();
    }
  }

  private void injectIncoming() {
    if (web == null || pendingText == null) return;
    String js = "window.__pvIncoming && window.__pvIncoming("
        + JSONObject.quote(pendingText) + "," + JSONObject.quote(pendingOrigin) + ")";
    web.evaluateJavascript(js, null);
    pendingText = null;
  }

  @Override
  public void handleJs(String method, String id, String paramsJson) {
    router.handle(method, id, paramsJson);
  }

  @Override
  public Context context() {
    return getApplicationContext();
  }

  @Nullable
  @Override
  public android.app.Activity activity() {
    return null;
  }

  @Override
  public WebView web() {
    return web;
  }

  @Override
  public ExecutorService io() {
    return io;
  }

  @Override
  public void runUi(Runnable r) {
    if (web != null) web.post(r);
    else r.run();
  }

  @Override
  public String takePendingText() {
    pageReady = true;
    String t = pendingText;
    pendingText = null;
    return t;
  }

  @Override
  public String takePendingOrigin() {
    String o = pendingOrigin;
    pendingOrigin = null;
    return o;
  }

  @Override
  public void setPendingJsId(String id) {
    pendingJsId = id;
  }

  @Override
  public String pendingJsId() {
    return pendingJsId;
  }

  @Override
  public void setPendingSaveText(String text) {
    pendingSaveText = text;
  }

  @Override
  public String pendingSaveText() {
    return pendingSaveText;
  }

  @Override
  public void chooseOcr() {
    router.fail(pendingJsId, "Open Phevere to scan");
  }

  @Override
  public void launchPickFile() {
    router.fail(pendingJsId, "Open Phevere to import");
  }

  @Override
  public void launchSaveFile(String name) {
    router.fail(pendingJsId, "Open Phevere to export");
  }

  @Override
  public boolean canPinPopup() {
    return true;
  }

  @Override
  public void setPopupPinned(boolean pinned) {
    this.pinned = pinned;
  }

  @Override
  public void closeStrip() {
    pinned = false;
    closer.run(web, () -> showWindow(false), this::stopSelf);
  }

  @Override
  public void expandToFullApp(String query) {
    pinned = false;
    Intent i = new Intent(this, MainActivity.class);
    if (query != null && !query.isEmpty()) i.putExtra(CapturePrefs.EXTRA_QUERY, query);
    i.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_CLEAR_TOP);
    startActivity(i);
    closer.run(web, () -> showWindow(false), this::stopSelf);
  }

  @Override
  public void notebookFlushed() {
    closer.flushed();
  }

  /** Hidden while a closing pop-up finishes saving: out of sight, and taps pass through. */
  private void showWindow(boolean on) {
    if (root == null || wm == null) return;
    WindowManager.LayoutParams lp = (WindowManager.LayoutParams) root.getLayoutParams();
    if (on) lp.flags &= ~WindowManager.LayoutParams.FLAG_NOT_TOUCHABLE;
    else lp.flags |= WindowManager.LayoutParams.FLAG_NOT_TOUCHABLE;
    root.setVisibility(on ? View.VISIBLE : View.INVISIBLE);
    try {
      wm.updateViewLayout(root, lp);
    } catch (Exception ignored) {
    }
  }

  @Override
  public void requestOverlayPermission() {
    Intent i = new Intent(
        Settings.ACTION_MANAGE_OVERLAY_PERMISSION,
        Uri.parse("package:" + getPackageName())
    );
    i.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
    startActivity(i);
  }

  @Override
  public void requestNotifications() {
    Notify.openSettings(this);
  }

  @Override
  public void openNotificationSettings() {
    Notify.openSettings(this);
  }

  @Nullable
  @Override
  public IBinder onBind(Intent intent) {
    return null;
  }

  @Override
  public void onDestroy() {
    pinned = false;
    closer.cancel();
    Notebook.unregister(this);
    if (wm != null && root != null) {
      try {
        wm.removeView(root);
      } catch (Exception ignored) {
      }
    }
    io.shutdownNow();
    super.onDestroy();
  }
}
