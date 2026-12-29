package com.shehan.reminders;

import android.app.Activity;
import android.appwidget.AppWidgetManager;
import android.appwidget.AppWidgetProviderInfo;
import android.content.ComponentName;
import android.content.Intent;
import android.os.Bundle;
import android.widget.ArrayAdapter;
import android.widget.ListView;

import androidx.core.graphics.Insets;
import androidx.core.view.ViewCompat;
import androidx.core.view.WindowInsetsCompat;

import org.json.JSONArray;
import org.json.JSONObject;

import java.util.ArrayList;
import java.util.List;

// Shown when a widget is added: pick which note it should display.
public class WidgetConfigActivity extends Activity {
    private int widgetId = AppWidgetManager.INVALID_APPWIDGET_ID;
    private final List<String> noteIds = new ArrayList<>();

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        setResult(RESULT_CANCELED);

        Bundle extras = getIntent().getExtras();
        if (extras != null) {
            widgetId = extras.getInt(AppWidgetManager.EXTRA_APPWIDGET_ID, AppWidgetManager.INVALID_APPWIDGET_ID);
        }
        if (widgetId == AppWidgetManager.INVALID_APPWIDGET_ID) {
            finish();
            return;
        }
        // The id must belong to a widget of this app: a made-up id from another app must not change the mapping.
        AppWidgetProviderInfo info = AppWidgetManager.getInstance(this).getAppWidgetInfo(widgetId);
        if (info == null || !new ComponentName(this, NoteWidgetProvider.class).equals(info.provider)) {
            finish();
            return;
        }

        List<String> titles = new ArrayList<>();
        JSONArray notes = WidgetStore.notes(this);
        for (int i = 0; i < notes.length(); i++) {
            JSONObject n = notes.optJSONObject(i);
            if (n == null || n.optBoolean("archived", false)) continue; // archived notes stay in the snapshot only for widgets that already show them
            noteIds.add(n.optString("id"));
            String t = n.optString("title", "");
            titles.add(t.isEmpty() ? "Untitled note" : t);
        }
        if (titles.isEmpty()) titles.add("Open the app once to load your notes");

        ListView list = new ListView(this);
        list.setAdapter(new ArrayAdapter<>(this, android.R.layout.simple_list_item_1, titles));
        list.setOnItemClickListener((parent, view, position, id) -> {
            if (position >= noteIds.size()) return;
            WidgetStore.setNoteFor(this, widgetId, noteIds.get(position));
            NoteWidgetProvider.updateWidget(this, AppWidgetManager.getInstance(this), widgetId);
            setResult(RESULT_OK, new Intent().putExtra(AppWidgetManager.EXTRA_APPWIDGET_ID, widgetId));
            finish();
        });
        setContentView(list);
        // Android 15 draws edge to edge: keep the first and last notes clear of the status and navigation bars.
        list.setClipToPadding(false);
        ViewCompat.setOnApplyWindowInsetsListener(list, (v, insets) -> {
            Insets bars = insets.getInsets(WindowInsetsCompat.Type.systemBars());
            v.setPadding(0, bars.top, 0, bars.bottom);
            return insets;
        });
    }
}
