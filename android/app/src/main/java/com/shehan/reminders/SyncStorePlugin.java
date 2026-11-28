package com.shehan.reminders;

import android.content.Context;
import android.content.SharedPreferences;

import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

// JS side: window.Capacitor.Plugins.SyncStore (see js/sync.js).
// Keeps a copy of the sync settings in SharedPreferences, which Android backup
// (Auto Backup and most backup apps) includes, so a restored phone can sync again.
// The sync password is never stored here.
@CapacitorPlugin(name = "SyncStore")
public class SyncStorePlugin extends Plugin {

    private static final String PREFS = "sync_config";
    private static final String KEY = "config_json";

    private SharedPreferences prefs() {
        return getContext().getSharedPreferences(PREFS, Context.MODE_PRIVATE);
    }

    // Resolves { json } with the saved settings, or { json: undefined } when none exist.
    @PluginMethod
    public void get(PluginCall call) {
        JSObject ret = new JSObject();
        ret.put("json", prefs().getString(KEY, null));
        call.resolve(ret);
    }

    @PluginMethod
    public void set(PluginCall call) {
        String json = call.getString("json");
        if (json == null) {
            call.reject("No settings to save");
            return;
        }
        prefs().edit().putString(KEY, json).apply();
        call.resolve();
    }
}
