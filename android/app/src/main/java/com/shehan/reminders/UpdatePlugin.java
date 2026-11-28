package com.shehan.reminders;

import android.content.Intent;
import android.content.pm.PackageInfo;
import android.net.Uri;
import android.os.Handler;
import android.os.Looper;
import android.provider.Settings;

import androidx.core.content.FileProvider;

import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

import java.io.File;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;

// JS side: window.Capacitor.Plugins.AppUpdate (see js/update.js).
// Downloads a release APK into the app cache and opens the system installer.
// Android still asks the user to confirm the install; the signing key must match.
@CapacitorPlugin(name = "AppUpdate")
public class UpdatePlugin extends Plugin {

    private static final String APK_NAME = "update.apk";
    private final Handler main = new Handler(Looper.getMainLooper());

    // Installed version name, e.g. "1.0.0".
    @PluginMethod
    public void getVersion(PluginCall call) {
        try {
            PackageInfo info = getContext().getPackageManager()
                .getPackageInfo(getContext().getPackageName(), 0);
            JSObject ret = new JSObject();
            ret.put("version", info.versionName);
            call.resolve(ret);
        } catch (Exception e) {
            call.reject("Could not read app version: " + e.getMessage());
        }
    }

    // GET a GitHub API URL from native code (the WebView's cross-origin rules do not apply).
    // Resolves { status, body } for any HTTP answer; rejects only when the network fails.
    @PluginMethod
    public void fetchJson(PluginCall call) {
        String url = call.getString("url");
        if (url == null || !url.startsWith("https://api.github.com/")) {
            call.reject("Only GitHub API links are allowed");
            return;
        }
        new Thread(() -> {
            HttpURLConnection conn = null;
            try {
                conn = (HttpURLConnection) new URL(url).openConnection();
                conn.setConnectTimeout(15000);
                conn.setReadTimeout(20000);
                conn.setRequestProperty("Accept", "application/vnd.github+json");
                conn.setRequestProperty("User-Agent", "reminders-android-updater");
                int code = conn.getResponseCode();
                InputStream in = code >= 400 ? conn.getErrorStream() : conn.getInputStream();
                StringBuilder sb = new StringBuilder();
                if (in != null) {
                    try (java.io.BufferedReader r = new java.io.BufferedReader(
                            new java.io.InputStreamReader(in, java.nio.charset.StandardCharsets.UTF_8))) {
                        String line;
                        while ((line = r.readLine()) != null) sb.append(line).append('\n');
                    }
                }
                JSObject ret = new JSObject();
                ret.put("status", code);
                ret.put("body", sb.toString());
                main.post(() -> call.resolve(ret));
            } catch (Exception e) {
                String msg = "Network error: " + (e.getMessage() != null ? e.getMessage() : e.getClass().getSimpleName());
                main.post(() -> call.reject(msg));
            } finally {
                if (conn != null) conn.disconnect();
            }
        }).start();
    }

    // Download the APK in the background. Sends "downloadProgress" events (percent, 0-100).
    @PluginMethod
    public void download(PluginCall call) {
        String url = call.getString("url");
        if (url == null || !url.startsWith("https://")) {
            call.reject("Update link must start with https://");
            return;
        }
        new Thread(() -> {
            HttpURLConnection conn = null;
            try {
                File dir = new File(getContext().getCacheDir(), "updates");
                if (!dir.exists() && !dir.mkdirs()) throw new Exception("Cannot create update folder");
                File out = new File(dir, APK_NAME);
                if (out.exists()) out.delete();

                conn = (HttpURLConnection) new URL(url).openConnection();
                conn.setInstanceFollowRedirects(true);
                conn.setConnectTimeout(15000);
                conn.setReadTimeout(30000);
                conn.connect();
                if (conn.getResponseCode() != 200) throw new Exception("Download failed (HTTP " + conn.getResponseCode() + ")");

                long total = conn.getContentLengthLong();
                long done = 0;
                int lastPercent = -1;
                try (InputStream in = conn.getInputStream(); OutputStream os = new FileOutputStream(out)) {
                    byte[] buf = new byte[64 * 1024];
                    int n;
                    while ((n = in.read(buf)) > 0) {
                        os.write(buf, 0, n);
                        done += n;
                        if (total > 0) {
                            int percent = (int) (done * 100 / total);
                            if (percent != lastPercent) {
                                lastPercent = percent;
                                JSObject p = new JSObject();
                                p.put("percent", percent);
                                main.post(() -> notifyListeners("downloadProgress", p));
                            }
                        }
                    }
                }
                if (total > 0 && done != total) throw new Exception("Download was cut short");

                JSObject ret = new JSObject();
                ret.put("path", out.getAbsolutePath());
                main.post(() -> call.resolve(ret));
            } catch (Exception e) {
                String msg = e.getMessage() != null ? e.getMessage() : "Download failed";
                main.post(() -> call.reject(msg));
            } finally {
                if (conn != null) conn.disconnect();
            }
        }).start();
    }

    // Open the installer for a downloaded APK. If the app may not install packages yet,
    // opens that settings page instead and resolves { needsPermission: true }.
    @PluginMethod
    public void install(PluginCall call) {
        File apk = new File(getContext().getCacheDir(), "updates/" + APK_NAME);
        if (!apk.exists()) {
            call.reject("Download the update first");
            return;
        }
        if (!getContext().getPackageManager().canRequestPackageInstalls()) {
            Intent settings = new Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES,
                Uri.parse("package:" + getContext().getPackageName()));
            settings.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            getContext().startActivity(settings);
            JSObject ret = new JSObject();
            ret.put("needsPermission", true);
            call.resolve(ret);
            return;
        }
        Uri uri = FileProvider.getUriForFile(getContext(), getContext().getPackageName() + ".fileprovider", apk);
        Intent intent = new Intent(Intent.ACTION_VIEW);
        intent.setDataAndType(uri, "application/vnd.android.package-archive");
        intent.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_ACTIVITY_NEW_TASK);
        getContext().startActivity(intent);
        JSObject ret = new JSObject();
        ret.put("needsPermission", false);
        call.resolve(ret);
    }
}
