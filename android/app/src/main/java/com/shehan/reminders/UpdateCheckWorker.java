package com.shehan.reminders;

import android.Manifest;
import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.PackageInfo;
import android.content.pm.PackageManager;
import android.os.Build;

import androidx.annotation.NonNull;
import androidx.core.app.ActivityCompat;
import androidx.core.app.NotificationCompat;
import androidx.core.app.NotificationManagerCompat;
import androidx.work.Constraints;
import androidx.work.ExistingPeriodicWorkPolicy;
import androidx.work.NetworkType;
import androidx.work.PeriodicWorkRequest;
import androidx.work.WorkManager;
import androidx.work.Worker;
import androidx.work.WorkerParameters;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.ByteArrayOutputStream;
import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.util.concurrent.TimeUnit;

// Once a day, when the phone is online, ask GitHub for the newest release. If it is newer
// than the installed version, post one notification on the "Sync and updates" channel.
// WorkManager runs this even when the app is closed; the NETWORK_CONNECTED constraint means
// it waits until the phone is online.
public class UpdateCheckWorker extends Worker {

    static final String WORK_NAME = "daily-update-check";
    static final String CHANNEL_ID = "sync";                 // same id as js/app.js CHANNELS
    private static final String REPO = "dsjiffry/reminders-android";
    private static final int NOTIFICATION_ID = 4101;
    private static final String PREFS = "update_check";
    private static final String KEY_NOTIFIED = "notifiedVersion";

    public UpdateCheckWorker(@NonNull Context context, @NonNull WorkerParameters params) {
        super(context, params);
    }

    // Called once from MainActivity. KEEP leaves an existing schedule alone.
    static void schedule(Context context) {
        Constraints online = new Constraints.Builder()
                .setRequiredNetworkType(NetworkType.CONNECTED)
                .build();
        PeriodicWorkRequest request = new PeriodicWorkRequest.Builder(UpdateCheckWorker.class, 1, TimeUnit.DAYS)
                .setConstraints(online)
                .build();
        WorkManager.getInstance(context).enqueueUniquePeriodicWork(
                WORK_NAME, ExistingPeriodicWorkPolicy.KEEP, request);
    }

    @NonNull
    @Override
    public Result doWork() {
        Context context = getApplicationContext();
        try {
            String current = installedVersion(context);
            String latest = fetchLatestTag();
            if (latest == null || current == null) return Result.success();
            if (!isNewer(latest, current)) return Result.success();

            SharedPreferences prefs = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE);
            // Notify once per release, not every day until the user updates.
            if (latest.equals(prefs.getString(KEY_NOTIFIED, null))) return Result.success();
            if (notify(context, latest)) prefs.edit().putString(KEY_NOTIFIED, latest).apply();
            return Result.success();
        } catch (Exception e) {
            // Offline or GitHub unavailable: try again at the next scheduled run.
            return Result.success();
        }
    }

    private static String installedVersion(Context context) throws PackageManager.NameNotFoundException {
        PackageInfo info = context.getPackageManager().getPackageInfo(context.getPackageName(), 0);
        return info.versionName;
    }

    // Returns the tag name (e.g. "v1.0.1") of the newest release that has an APK, or null.
    private String fetchLatestTag() throws Exception {
        HttpURLConnection conn = (HttpURLConnection) new URL(
                "https://api.github.com/repos/" + REPO + "/releases/latest").openConnection();
        conn.setConnectTimeout(15000);
        conn.setReadTimeout(15000);
        conn.setRequestProperty("Accept", "application/vnd.github+json");
        try {
            if (conn.getResponseCode() != 200) return null; // includes 404 when no release exists
            String body;
            try (InputStream in = conn.getInputStream();
                 ByteArrayOutputStream out = new ByteArrayOutputStream()) {
                // readAllBytes() needs API 33, and minSdk is 24, so copy by hand.
                byte[] buf = new byte[8192];
                int n;
                while ((n = in.read(buf)) != -1) out.write(buf, 0, n);
                body = new String(out.toByteArray(), StandardCharsets.UTF_8);
            }
            JSONObject rel = new JSONObject(body);
            JSONArray assets = rel.optJSONArray("assets");
            if (assets == null) return null;
            for (int i = 0; i < assets.length(); i++) {
                String name = assets.getJSONObject(i).optString("name", "").toLowerCase();
                if (name.endsWith(".apk")) return rel.optString("tag_name", null);
            }
            return null;
        } finally {
            conn.disconnect();
        }
    }

    // "v1.2.3" or "1.2.3" compared numerically, part by part.
    static boolean isNewer(String latest, String current) {
        int[] a = parse(latest);
        int[] b = parse(current);
        if (a == null || b == null) return false;
        for (int i = 0; i < 3; i++) {
            if (a[i] != b[i]) return a[i] > b[i];
        }
        return false;
    }

    private static int[] parse(String text) {
        if (text == null) return null;
        String t = text.trim().replaceFirst("^v", "");
        String[] parts = t.split("\\.");
        if (parts.length != 3) return null;
        try {
            return new int[]{Integer.parseInt(parts[0]), Integer.parseInt(parts[1]), Integer.parseInt(parts[2])};
        } catch (NumberFormatException e) {
            return null;
        }
    }

    // Returns true when the notification was posted.
    private static boolean notify(Context context, String tag) {
        if (Build.VERSION.SDK_INT >= 33
                && ActivityCompat.checkSelfPermission(context, Manifest.permission.POST_NOTIFICATIONS)
                    != PackageManager.PERMISSION_GRANTED) {
            return false; // the user has not allowed notifications yet
        }
        NotificationManager nm = (NotificationManager) context.getSystemService(Context.NOTIFICATION_SERVICE);
        if (Build.VERSION.SDK_INT >= 26) {
            NotificationChannel channel = new NotificationChannel(
                    CHANNEL_ID, "Sync and updates", NotificationManager.IMPORTANCE_LOW);
            channel.setDescription("Sync problems and new app versions");
            nm.createNotificationChannel(channel); // no-op if it already exists
        }

        Intent open = new Intent(context, MainActivity.class);
        open.setFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_CLEAR_TOP);
        PendingIntent tap = PendingIntent.getActivity(context, 0, open,
                PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);

        Notification n = new NotificationCompat.Builder(context, CHANNEL_ID)
                .setSmallIcon(android.R.drawable.stat_sys_download_done)
                .setContentTitle("Update available")
                .setContentText("Version " + tag.replaceFirst("^v", "") + " is ready. Open the app to install it.")
                .setContentIntent(tap)
                .setAutoCancel(true)
                .build();
        NotificationManagerCompat.from(context).notify(NOTIFICATION_ID, n);
        return true;
    }
}
