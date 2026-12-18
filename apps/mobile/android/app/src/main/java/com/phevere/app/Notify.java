package com.phevere.app;

import android.Manifest;
import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.content.pm.ServiceInfo;
import android.net.Uri;
import android.os.Build;
import android.provider.Settings;

import androidx.core.app.NotificationCompat;
import androidx.core.content.ContextCompat;

import java.util.concurrent.atomic.AtomicInteger;

final class Notify {
  static final String CHANNEL_STRIP = "strip";
  static final String CHANNEL_EVENTS = "events";
  static final int ID_STRIP = 7;
  static final String EXTRA_NOTIFY_ROUTE = "com.phevere.app.NOTIFY_ROUTE";
  private static final AtomicInteger NEXT_ID =
      new AtomicInteger((int) Math.abs(System.currentTimeMillis() % 100000) + 100);

  private Notify() {}

  private static int nextId() {
    int id = NEXT_ID.getAndIncrement();
    if (id < 100 || id > 1_000_000_000) {
      NEXT_ID.set(100);
      return 100;
    }
    return id;
  }

  static void ensureChannels(Context ctx) {
    if (Build.VERSION.SDK_INT < 26) return;
    NotificationManager nm = ctx.getSystemService(NotificationManager.class);
    if (nm == null) return;
    NotificationChannel strip = new NotificationChannel(
        CHANNEL_STRIP,
        "Floating pop-up",
        NotificationManager.IMPORTANCE_LOW
    );
    strip.setDescription("Shown while the pop-up is open over other apps");
    strip.setShowBadge(false);
    nm.createNotificationChannel(strip);
    NotificationChannel events = new NotificationChannel(
        CHANNEL_EVENTS,
        "Activity",
        NotificationManager.IMPORTANCE_DEFAULT
    );
    events.setDescription("Incoming lookups, notebook saves and scans");
    nm.createNotificationChannel(events);
  }

  static void post(Context ctx, String title, String body) {
    post(ctx, title, body, null);
  }

  static void post(Context ctx, String title, String body, String routeJson) {
    ensureChannels(ctx);
    if (!granted(ctx)) return;
    int id = nextId();
    Intent open = new Intent(ctx, MainActivity.class);
    open.addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP | Intent.FLAG_ACTIVITY_CLEAR_TOP);
    if (routeJson != null && !routeJson.isEmpty()) {
      open.putExtra(EXTRA_NOTIFY_ROUTE, routeJson);
    }
    int flags = PendingIntent.FLAG_UPDATE_CURRENT;
    if (Build.VERSION.SDK_INT >= 23) flags |= PendingIntent.FLAG_IMMUTABLE;
    PendingIntent pi = PendingIntent.getActivity(ctx, id, open, flags);
    String text = body == null ? "" : body;
    Notification n = new NotificationCompat.Builder(ctx, CHANNEL_EVENTS)
        .setSmallIcon(R.drawable.ic_stat_phevere)
        .setContentTitle(title == null || title.isEmpty() ? "Phevere" : title)
        .setContentText(text)
        .setStyle(new NotificationCompat.BigTextStyle().bigText(text))
        .setAutoCancel(true)
        .setColor(ContextCompat.getColor(ctx, R.color.ember))
        .setContentIntent(pi)
        .build();
    NotificationManager nm = ctx.getSystemService(NotificationManager.class);
    if (nm != null) nm.notify(id, n);
  }

  static boolean granted(Context ctx) {
    if (Build.VERSION.SDK_INT < 33) return true;
    return ContextCompat.checkSelfPermission(ctx, Manifest.permission.POST_NOTIFICATIONS)
        == PackageManager.PERMISSION_GRANTED;
  }

  static void startForeground(Service svc) {
    startForeground(svc, null);
  }

  static void startForeground(Service svc, String routeJson) {
    ensureChannels(svc);
    Intent open = new Intent(svc, MainActivity.class);
    open.addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP | Intent.FLAG_ACTIVITY_CLEAR_TOP);
    if (routeJson != null && !routeJson.isEmpty()) {
      open.putExtra(EXTRA_NOTIFY_ROUTE, routeJson);
    }
    int flags = PendingIntent.FLAG_UPDATE_CURRENT;
    if (Build.VERSION.SDK_INT >= 23) flags |= PendingIntent.FLAG_IMMUTABLE;
    PendingIntent pi = PendingIntent.getActivity(svc, ID_STRIP, open, flags);
    Notification n = new NotificationCompat.Builder(svc, CHANNEL_STRIP)
        .setSmallIcon(R.drawable.ic_stat_phevere)
        .setContentTitle("Floating pop-up")
        .setContentText("Pop-up is open")
        .setOngoing(true)
        .setSilent(true)
        .setColor(ContextCompat.getColor(svc, R.color.ember))
        .setContentIntent(pi)
        .setForegroundServiceBehavior(NotificationCompat.FOREGROUND_SERVICE_IMMEDIATE)
        .build();
    if (Build.VERSION.SDK_INT >= 34) {
      svc.startForeground(ID_STRIP, n, ServiceInfo.FOREGROUND_SERVICE_TYPE_SPECIAL_USE);
    } else {
      svc.startForeground(ID_STRIP, n);
    }
  }

  static void openSettings(Context ctx) {
    Intent i;
    if (Build.VERSION.SDK_INT >= 26) {
      i = new Intent(Settings.ACTION_APP_NOTIFICATION_SETTINGS)
          .putExtra(Settings.EXTRA_APP_PACKAGE, ctx.getPackageName());
    } else {
      i = new Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, Uri.parse("package:" + ctx.getPackageName()));
    }
    i.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
    ctx.startActivity(i);
  }
}
