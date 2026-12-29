package com.shehan.reminders;

import android.content.Intent;
import android.content.pm.PackageInfo;
import android.content.pm.PackageManager;
import android.content.pm.Signature;
import android.net.Uri;
import android.os.Build;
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
import java.util.HashSet;
import java.util.Locale;
import java.util.Set;

// JS side: window.Capacitor.Plugins.AppUpdate (see js/update.js).
// Downloads a release APK into the app cache and opens the system installer.
// Android still asks the user to confirm the install; the signing key must match.
@CapacitorPlugin(name = "AppUpdate")
public class UpdatePlugin extends Plugin {

    private static final String APK_NAME = "update.apk";
    // Releases are served from github.com and redirected to these hosts. Nothing else is downloaded, also after redirects.
    private static final Set<String> DOWNLOAD_HOSTS = new HashSet<>(java.util.Arrays.asList(
        "github.com", "objects.githubusercontent.com", "release-assets.githubusercontent.com"));
    private static final int MAX_REDIRECTS = 6;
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

    private static boolean downloadAllowed(URL u) {
        if (!"https".equals(u.getProtocol())) return false;
        if (u.getPort() != -1 && u.getPort() != 443) return false;
        return DOWNLOAD_HOSTS.contains(u.getHost().toLowerCase(Locale.ROOT));
    }

    // Opens the URL and follows redirects by hand, so every hop is checked against the allowed hosts.
    private static HttpURLConnection openAllowed(String start) throws Exception {
        URL url = new URL(start);
        for (int hop = 0; hop <= MAX_REDIRECTS; hop++) {
            if (!downloadAllowed(url)) throw new Exception("The update link points to a server that is not allowed");
            HttpURLConnection conn = (HttpURLConnection) url.openConnection();
            conn.setInstanceFollowRedirects(false);
            conn.setConnectTimeout(15000);
            conn.setReadTimeout(30000);
            conn.connect();
            int code = conn.getResponseCode();
            if (code == 301 || code == 302 || code == 303 || code == 307 || code == 308) {
                String next = conn.getHeaderField("Location");
                conn.disconnect();
                if (next == null) throw new Exception("Download failed (bad redirect)");
                url = new URL(url, next);
                continue;
            }
            return conn;
        }
        throw new Exception("Download failed (too many redirects)");
    }

    @SuppressWarnings("deprecation")
    private static Set<String> signerSet(PackageInfo info) {
        Set<String> out = new HashSet<>();
        Signature[] sigs = null;
        // On API 28-29 getPackageArchiveInfo may only fill the old signatures field, so fall back to it.
        if (Build.VERSION.SDK_INT >= 28 && info.signingInfo != null) sigs = info.signingInfo.getApkContentsSigners();
        if ((sigs == null || sigs.length == 0)) sigs = info.signatures;
        if (sigs != null) for (Signature s : sigs) out.add(java.util.Arrays.toString(s.toByteArray()));
        return out;
    }

    // Before the installer opens: the file must be this app (same package name), signed with the same certificate,
    // and a higher version than the one installed. Android checks the signature again, this refuses a wrong file early.
    @SuppressWarnings("deprecation")
    private void verifyApk(File apk) throws Exception {
        PackageManager pm = getContext().getPackageManager();
        String pkg = getContext().getPackageName();
        // Both flags on API 28+: the archive of an older Android only returns certificates for GET_SIGNATURES.
        // The installed package is read the same way, so the two sets compare like for like.
        int flags = Build.VERSION.SDK_INT >= 28
                ? (PackageManager.GET_SIGNING_CERTIFICATES | PackageManager.GET_SIGNATURES)
                : PackageManager.GET_SIGNATURES;
        PackageInfo archive = pm.getPackageArchiveInfo(apk.getAbsolutePath(), flags);
        if (archive == null) throw new Exception("The downloaded file is not a valid app");
        if (!pkg.equals(archive.packageName)) throw new Exception("The downloaded file is not this app");
        PackageInfo installed = pm.getPackageInfo(pkg, flags);
        long newCode = Build.VERSION.SDK_INT >= 28 ? archive.getLongVersionCode() : archive.versionCode;
        long oldCode = Build.VERSION.SDK_INT >= 28 ? installed.getLongVersionCode() : installed.versionCode;
        if (newCode <= oldCode) throw new Exception("The downloaded update is not newer than the installed app");
        Set<String> a = signerSet(archive);
        if (a.isEmpty() || !a.equals(signerSet(installed))) throw new Exception("The downloaded update is not signed by the same key");
    }

    // Download the APK in the background. Sends "downloadProgress" events (percent, 0-100).
    @PluginMethod
    public void download(PluginCall call) {
        String url = call.getString("url");
        if (url == null || !url.startsWith("https://")) {
            call.reject("Update link must start with https://");
            return;
        }
        try {
            if (!downloadAllowed(new URL(url))) {
                call.reject("The update link points to a server that is not allowed");
                return;
            }
        } catch (Exception e) {
            call.reject("The update link is not valid");
            return;
        }
        new Thread(() -> {
            HttpURLConnection conn = null;
            try {
                File dir = new File(getContext().getCacheDir(), "updates");
                if (!dir.exists() && !dir.mkdirs()) throw new Exception("Cannot create update folder");
                File out = new File(dir, APK_NAME);
                if (out.exists()) out.delete();

                conn = openAllowed(url);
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
                try {
                    verifyApk(out);
                } catch (Exception bad) {
                    out.delete(); // never leave a file that failed the check where the installer step could find it
                    throw bad;
                }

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
        try {
            verifyApk(apk);
        } catch (Exception e) {
            apk.delete();
            call.reject(e.getMessage() != null ? e.getMessage() : "The downloaded update could not be checked");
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
