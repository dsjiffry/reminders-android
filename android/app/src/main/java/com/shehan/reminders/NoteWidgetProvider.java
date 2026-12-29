package com.shehan.reminders;

import android.app.PendingIntent;
import android.appwidget.AppWidgetManager;
import android.appwidget.AppWidgetProvider;
import android.content.ComponentName;
import android.content.Context;
import android.content.Intent;
import android.graphics.Color;
import android.net.Uri;
import android.os.Build;
import android.util.TypedValue;
import android.view.View;
import android.widget.RemoteViews;

import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

import java.util.Iterator;

// Home-screen note widget. Shows a note's title and a scrollable checklist.
// Only the round open button opens the note. Checkbox taps toggle the item; the change is queued for the app.
public class NoteWidgetProvider extends AppWidgetProvider {
    static final String ACTION_TOGGLE = "com.shehan.reminders.WIDGET_TOGGLE";
    static final String EXTRA_NOTE = "noteId";
    static final String EXTRA_IDX = "idx";

    @Override
    public void onUpdate(Context context, AppWidgetManager mgr, int[] ids) {
        for (int id : ids) updateWidget(context, mgr, id);
    }

    @Override
    public void onDeleted(Context context, int[] ids) {
        for (int id : ids) WidgetStore.removeWidget(context, id);
    }

    @Override
    public void onReceive(Context context, Intent intent) {
        super.onReceive(context, intent);
        if (!ACTION_TOGGLE.equals(intent.getAction())) return;
        String noteId = intent.getStringExtra(EXTRA_NOTE);
        int idx = intent.getIntExtra(EXTRA_IDX, -1);
        if (noteId != null && idx >= 0) toggle(context, noteId, idx);
    }

    // Flip the checklist item in the snapshot, queue the tap, and redraw.
    private static void toggle(Context c, String noteId, int idx) {
        JSONArray notes = WidgetStore.notes(c);
        for (int i = 0; i < notes.length(); i++) {
            JSONObject note = notes.optJSONObject(i);
            if (note == null || !noteId.equals(note.optString("id"))) continue;
            JSONArray items = note.optJSONArray("items");
            if (items == null) return;
            boolean matched = false;
            boolean wanted = false; // the tick state this tap asks for
            for (int j = 0; j < items.length(); j++) {
                JSONObject item = items.optJSONObject(j);
                if (item == null || !"check".equals(item.optString("t")) || item.optInt("i", -1) != idx) continue;
                try {
                    wanted = !item.optBoolean("c", false);
                    item.put("c", wanted);
                    matched = true;
                } catch (JSONException e) {
                    return;
                }
            }
            if (!matched) return; // stale index: nothing to flip, nothing to queue
            WidgetStore.saveNotes(c, notes);
            WidgetStore.addPending(c, noteId, idx, wanted);
            refreshNote(c, noteId);
            return;
        }
    }

    // Redraw every widget that shows this note.
    private static void refreshNote(Context c, String noteId) {
        AppWidgetManager mgr = AppWidgetManager.getInstance(c);
        JSONObject mapping = WidgetStore.allMappings(c);
        Iterator<String> keys = mapping.keys();
        while (keys.hasNext()) {
            String key = keys.next();
            if (!noteId.equals(mapping.optString(key))) continue;
            try {
                updateWidget(c, mgr, Integer.parseInt(key));
            } catch (NumberFormatException e) {
                // Corrupt widget mapping: skip this entry rather than crash the broadcast.
            }
        }
    }

    // Redraw all widgets, e.g. after the app pushed a new snapshot.
    static void refreshAll(Context c) {
        AppWidgetManager mgr = AppWidgetManager.getInstance(c);
        int[] ids = mgr.getAppWidgetIds(new ComponentName(c, NoteWidgetProvider.class));
        for (int id : ids) updateWidget(c, mgr, id);
    }

    static void updateWidget(Context c, AppWidgetManager mgr, int widgetId) {
        RemoteViews views = new RemoteViews(c.getPackageName(), R.layout.widget_note);
        String noteId = WidgetStore.noteFor(c, widgetId);
        JSONObject note = noteId == null ? null : WidgetStore.findNote(c, noteId);

        // Only the round open button opens the note. The rest of the widget scrolls and toggles checkboxes.
        views.setOnClickPendingIntent(R.id.widget_open, openNoteIntent(c, widgetId, noteId));
        // Round the corners like the other Android 12+ widgets do.
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
            views.setViewOutlinePreferredRadius(R.id.widget_root, 16, TypedValue.COMPLEX_UNIT_DIP);
        }

        if (note == null) {
            views.setTextViewText(R.id.widget_title, noteId == null ? "Tap to choose a note" : "Note not found");
            views.setInt(R.id.widget_root, "setBackgroundColor", bgColor("default"));
            views.setViewVisibility(R.id.widget_list, View.GONE);
            mgr.updateAppWidget(widgetId, views);
            return;
        }

        String title = note.optString("title", "");
        views.setTextViewText(R.id.widget_title, title.isEmpty() ? "Untitled" : title);
        views.setInt(R.id.widget_root, "setBackgroundColor", bgColor(note.optString("color", "default")));

        // The list is filled by NoteWidgetService. Each widget gets its own intent so the data stays separate.
        Intent serviceIntent = new Intent(c, NoteWidgetService.class)
                .setData(Uri.parse("reminders://widget/" + widgetId))
                .putExtra(NoteWidgetService.EXTRA_WIDGET_ID, widgetId);
        views.setRemoteAdapter(R.id.widget_list, serviceIntent);
        views.setPendingIntentTemplate(R.id.widget_list, toggleTemplate(c, widgetId));
        views.setViewVisibility(R.id.widget_list, View.VISIBLE);
        mgr.updateAppWidget(widgetId, views);
        mgr.notifyAppWidgetViewDataChanged(widgetId, R.id.widget_list);
    }

    private static int bgColor(String name) {
        switch (name) {
            case "red": return Color.parseColor("#77172E");
            case "orange": return Color.parseColor("#692B17");
            case "yellow": return Color.parseColor("#7C4A03");
            case "green": return Color.parseColor("#264D3B");
            case "teal": return Color.parseColor("#0C625D");
            case "blue": return Color.parseColor("#256377");
            case "purple": return Color.parseColor("#472E5B");
            case "pink": return Color.parseColor("#6C394F");
            default: return Color.parseColor("#2D2E30");
        }
    }

    // Template for checkbox taps in the list. Each row adds its own note id and index as fill-in extras.
    // On Android 12+ a fill-in template must be mutable.
    private static PendingIntent toggleTemplate(Context c, int widgetId) {
        Intent i = new Intent(c, NoteWidgetProvider.class).setAction(ACTION_TOGGLE);
        int flags = PendingIntent.FLAG_UPDATE_CURRENT;
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) flags |= PendingIntent.FLAG_MUTABLE;
        return PendingIntent.getBroadcast(c, widgetId * 100 + 97, i, flags);
    }

    // Opens the app on this note (reminders://note/<id>, handled in js/app.js). Without a note, just opens the app.
    private static PendingIntent openNoteIntent(Context c, int widgetId, String noteId) {
        if (noteId == null) return openAppIntent(c, widgetId);
        Intent i = new Intent(Intent.ACTION_VIEW, Uri.parse("reminders://note/" + Uri.encode(noteId)))
                .setClass(c, MainActivity.class);
        return PendingIntent.getActivity(c, widgetId * 100 + 98, i,
                PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
    }

    private static PendingIntent openAppIntent(Context c, int widgetId) {
        Intent launch = c.getPackageManager().getLaunchIntentForPackage(c.getPackageName());
        if (launch == null) launch = new Intent();
        return PendingIntent.getActivity(c, widgetId * 100 + 99, launch,
                PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
    }
}
