package com.shehan.reminders;

import android.content.Context;
import android.content.SharedPreferences;

import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

import java.util.Iterator;

// Small storage layer shared by the bridge plugin, widget and config screen.
// Keys: "snapshot" (notes the widget can show), "mapping" (widgetId -> noteId),
// "pending" (checkbox taps waiting to be applied by the web app).
final class WidgetStore {
    private static final String PREFS = "widget_store";

    private WidgetStore() {}

    private static SharedPreferences prefs(Context c) {
        return c.getSharedPreferences(PREFS, Context.MODE_PRIVATE);
    }

    // ----- snapshot -----

    static void saveSnapshot(Context c, String json) {
        prefs(c).edit().putString("snapshot", json).apply();
    }

    static JSONArray notes(Context c) {
        try {
            JSONObject root = new JSONObject(prefs(c).getString("snapshot", "{\"notes\":[]}"));
            JSONArray notes = root.optJSONArray("notes");
            return notes != null ? notes : new JSONArray();
        } catch (JSONException e) {
            return new JSONArray();
        }
    }

    static void saveNotes(Context c, JSONArray notes) {
        JSONObject root = new JSONObject();
        try {
            root.put("notes", notes);
        } catch (JSONException e) {
            return;
        }
        saveSnapshot(c, root.toString());
    }

    static JSONObject findNote(Context c, String id) {
        JSONArray notes = notes(c);
        for (int i = 0; i < notes.length(); i++) {
            JSONObject n = notes.optJSONObject(i);
            if (n != null && id.equals(n.optString("id"))) return n;
        }
        return null;
    }

    // ----- widget -> note mapping -----

    private static JSONObject mapping(Context c) {
        try {
            return new JSONObject(prefs(c).getString("mapping", "{}"));
        } catch (JSONException e) {
            return new JSONObject();
        }
    }

    private static void saveMapping(Context c, JSONObject m) {
        prefs(c).edit().putString("mapping", m.toString()).apply();
    }

    static String noteFor(Context c, int widgetId) {
        String v = mapping(c).optString(String.valueOf(widgetId), "");
        return v.isEmpty() ? null : v;
    }

    static void setNoteFor(Context c, int widgetId, String noteId) {
        JSONObject m = mapping(c);
        try {
            m.put(String.valueOf(widgetId), noteId);
        } catch (JSONException e) {
            return;
        }
        saveMapping(c, m);
    }

    static void removeWidget(Context c, int widgetId) {
        JSONObject m = mapping(c);
        m.remove(String.valueOf(widgetId));
        saveMapping(c, m);
    }

    static JSONObject allMappings(Context c) {
        return mapping(c);
    }

    // The ids of the notes that have a widget on the home screen.
    static JSONArray widgetNoteIds(Context c) {
        JSONArray ids = new JSONArray();
        JSONObject m = mapping(c);
        Iterator<String> keys = m.keys();
        while (keys.hasNext()) {
            String id = m.optString(keys.next(), "");
            if (!id.isEmpty()) ids.put(id);
        }
        return ids;
    }

    // ----- checkbox taps waiting for the web app -----

    // `checked` is the state the tap asked for, so the app sets that state instead of flipping whatever it has now.
    static void addPending(Context c, String noteId, int idx, boolean checked) {
        JSONArray arr = pendingArr(c);
        JSONObject o = new JSONObject();
        try {
            o.put("noteId", noteId);
            o.put("idx", idx);
            o.put("checked", checked);
        } catch (JSONException e) {
            return;
        }
        arr.put(o);
        prefs(c).edit().putString("pending", arr.toString()).apply();
    }

    static JSONArray takePending(Context c) {
        JSONArray arr = pendingArr(c);
        prefs(c).edit().putString("pending", "[]").apply();
        return arr;
    }

    private static JSONArray pendingArr(Context c) {
        try {
            return new JSONArray(prefs(c).getString("pending", "[]"));
        } catch (JSONException e) {
            return new JSONArray();
        }
    }
}
