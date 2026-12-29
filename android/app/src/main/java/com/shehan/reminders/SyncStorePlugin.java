package com.shehan.reminders;

import android.content.Context;
import android.content.SharedPreferences;

import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

import org.json.JSONObject;

// JS side: window.Capacitor.Plugins.SyncStore (see js/sync.js).
// Keeps a copy of the non-secret sync settings (provider, owner, repo, branch, path) in SharedPreferences.
// The sync password and the GitHub token are never stored here: they live in SyncSecretPlugin (Android Keystore).
// This prefs file is also excluded from backups (res/xml/backup_rules.xml, data_extraction_rules.xml).
@CapacitorPlugin(name = "SyncStore")
public class SyncStorePlugin extends Plugin {

    private static final String PREFS = "sync_config";
    private static final String KEY = "config_json";

    private SharedPreferences prefs() {
        return getContext().getSharedPreferences(PREFS, Context.MODE_PRIVATE);
    }

    // Resolves { json } with the saved settings, or { json: undefined } when none exist.
    // Settings saved by versions before 1.1.17 may still hold the token here; the app moves it
    // into the Keystore on its first start and then rewrites this entry without it (see js/sync.js).
    @PluginMethod
    public void get(PluginCall call) {
        JSObject ret = new JSObject();
        ret.put("json", prefs().getString(KEY, null));
        call.resolve(ret);
    }

    // Saves the settings. Whatever the caller passes, a token never reaches the prefs file.
    @PluginMethod
    public void set(PluginCall call) {
        String json = call.getString("json");
        if (json == null) {
            call.reject("No settings to save");
            return;
        }
        try {
            JSONObject cfg = new JSONObject(json);
            JSONObject github = cfg.optJSONObject("github");
            if (github != null) github.remove("token");
            json = cfg.toString();
        } catch (Exception e) {
            call.reject("The settings are not valid JSON");
            return;
        }
        // commit(), not apply(): the caller deletes older copies only after this succeeds.
        if (!prefs().edit().putString(KEY, json).commit()) {
            call.reject("The settings could not be written");
            return;
        }
        call.resolve();
    }
}
