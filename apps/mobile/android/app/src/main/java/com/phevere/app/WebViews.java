package com.phevere.app;

import android.app.Activity;
import android.content.Context;
import android.content.ContextWrapper;
import android.content.Intent;
import android.net.Uri;
import android.os.Build;
import android.os.SystemClock;
import android.util.Log;
import android.view.ViewGroup;
import android.view.ViewParent;
import android.webkit.JsResult;
import android.webkit.RenderProcessGoneDetail;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;

import androidx.annotation.Nullable;
import androidx.appcompat.app.AlertDialog;
import androidx.webkit.WebViewAssetLoader;

import java.util.concurrent.atomic.AtomicBoolean;

final class WebViews {
  static final String INDEX = "https://appassets.androidplatform.net/assets/www/index.html";
  private static long lastRecreateAt;
  private static int recentRecreates;

  private WebViews() {}

  @Nullable
  private static Activity findActivity(Context ctx) {
    Context cur = ctx;
    while (cur instanceof ContextWrapper) {
      if (cur instanceof Activity) return (Activity) cur;
      cur = ((ContextWrapper) cur).getBaseContext();
    }
    return null;
  }

  static WebViewAssetLoader assets(Context ctx) {
    return new WebViewAssetLoader.Builder()
        .addPathHandler("/assets/", new WebViewAssetLoader.AssetsPathHandler(ctx))
        .build();
  }

  static void bind(
      WebView web,
      WebViewAssetLoader assets,
      NativeBridge.Target target,
      boolean strip,
      Runnable onReady
  ) {
    WebSettings s = web.getSettings();
    s.setJavaScriptEnabled(true);
    s.setDomStorageEnabled(true);
    s.setAllowFileAccess(false);
    s.setMediaPlaybackRequiresUserGesture(false);
    if (Build.VERSION.SDK_INT >= 21) {
      s.setMixedContentMode(WebSettings.MIXED_CONTENT_COMPATIBILITY_MODE);
    }
    web.addJavascriptInterface(new NativeBridge(target), "PhevereBridge");
    web.setWebChromeClient(new WebChromeClient() {
      @Override
      public boolean onJsConfirm(WebView view, String url, String message, JsResult result) {
        Activity activity = findActivity(view.getContext());
        if (activity == null || activity.isFinishing() || activity.isDestroyed()) {
          result.cancel();
          return true;
        }
        AtomicBoolean settled = new AtomicBoolean(false);
        Runnable confirm = () -> {
          if (settled.compareAndSet(false, true)) result.confirm();
        };
        Runnable cancel = () -> {
          if (settled.compareAndSet(false, true)) result.cancel();
        };
        try {
          new AlertDialog.Builder(activity)
              .setMessage(message)
              .setPositiveButton(android.R.string.ok, (d, w) -> confirm.run())
              .setNegativeButton(android.R.string.cancel, (d, w) -> cancel.run())
              .setOnCancelListener(d -> cancel.run())
              .setOnDismissListener(d -> cancel.run())
              .show();
        } catch (Exception e) {
          cancel.run();
        }
        return true;
      }
    });
    web.setWebViewClient(new WebViewClient() {
      @Nullable
      @Override
      public WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest request) {
        return assets.shouldInterceptRequest(request.getUrl());
      }

      @Override
      public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
        Uri u = request.getUrl();
        if (u != null && "appassets.androidplatform.net".equals(u.getHost())) return false;
        if (u != null) {
          Context ctx = view.getContext();
          Intent i = new Intent(Intent.ACTION_VIEW, u);
          if (!(ctx instanceof android.app.Activity)) i.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
          ctx.startActivity(i);
          return true;
        }
        return false;
      }

      @Override
      public void onPageFinished(WebView view, String url) {
        onReady.run();
      }

      @Override
      public boolean onRenderProcessGone(WebView view, RenderProcessGoneDetail detail) {
        Log.w("WebViews", "WebView renderer gone (didCrash="
            + (Build.VERSION.SDK_INT >= 26 && detail != null && detail.didCrash()) + ")");
        Context rawCtx = view.getContext();
        // Android requires detaching and destroying the dead WebView before returning true.
        ViewParent parent = view.getParent();
        if (parent instanceof ViewGroup) ((ViewGroup) parent).removeView(view);
        try {
          view.destroy();
        } catch (Exception ignored) {
        }
        Activity activity = findActivity(rawCtx);
        if (activity instanceof StripActivity) {
          if (!activity.isFinishing() && !activity.isDestroyed()) activity.finish();
          return true;
        }
        if (activity != null) {
          long now = SystemClock.uptimeMillis();
          if (now - lastRecreateAt > 30_000L) recentRecreates = 0;
          lastRecreateAt = now;
          if (++recentRecreates <= 2 && !activity.isFinishing() && !activity.isDestroyed()) {
            activity.recreate();
          }
          return true;
        }
        Context cur = rawCtx;
        while (cur instanceof ContextWrapper) {
          if (cur instanceof OverlayService) {
            ((OverlayService) cur).stopSelf();
            break;
          }
          cur = ((ContextWrapper) cur).getBaseContext();
        }
        return true;
      }
    });
    web.loadUrl(strip ? INDEX + "?mode=strip" : INDEX);
  }
}
