package com.shehan.reminders;

import android.content.Context;
import android.content.Intent;
import android.graphics.Color;
import android.text.Spannable;
import android.text.SpannableString;
import android.text.style.StrikethroughSpan;
import android.view.View;
import android.widget.RemoteViews;
import android.widget.RemoteViewsService;

import org.json.JSONArray;
import org.json.JSONObject;

// Feeds the checklist rows into the widget's scrollable ListView.
// Each widget gets its own intent (data URI holds the widget id), so the factories do not mix up.
public class NoteWidgetService extends RemoteViewsService {
    static final String EXTRA_WIDGET_ID = "widgetId";

    @Override
    public RemoteViewsFactory onGetViewFactory(Intent intent) {
        int widgetId = intent.getIntExtra(EXTRA_WIDGET_ID, -1);
        return new Factory(getApplicationContext(), widgetId);
    }

    static class Factory implements RemoteViewsFactory {
        private final Context c;
        private final int widgetId;
        private String noteId;
        private JSONArray items = new JSONArray();

        Factory(Context c, int widgetId) {
            this.c = c;
            this.widgetId = widgetId;
        }

        @Override
        public void onCreate() {
            // Load right away so the list is not empty if no data-changed call follows the bind.
            onDataSetChanged();
        }

        // Runs when the widget asks for fresh data (notifyAppWidgetViewDataChanged).
        @Override
        public void onDataSetChanged() {
            noteId = WidgetStore.noteFor(c, widgetId);
            JSONObject note = noteId == null ? null : WidgetStore.findNote(c, noteId);
            JSONArray list = note == null ? null : note.optJSONArray("items");
            items = list == null ? new JSONArray() : list;
        }

        @Override
        public void onDestroy() {
        }

        @Override
        public int getCount() {
            return items.length();
        }

        @Override
        public RemoteViews getViewAt(int position) {
            RemoteViews rv = new RemoteViews(c.getPackageName(), R.layout.widget_row);
            JSONObject item = items.optJSONObject(position);
            if (item == null) {
                rv.setTextViewText(R.id.row_text, "");
                rv.setViewVisibility(R.id.row_check, View.GONE);
                return rv;
            }

            String text = item.optString("text", "");
            if ("check".equals(item.optString("t"))) {
                boolean checked = item.optBoolean("c", false);
                rv.setViewVisibility(R.id.row_check, View.VISIBLE);
                rv.setTextViewText(R.id.row_check, checked ? "☑" : "☐");
                // Tapping the box sends the note and checklist index to the provider, which flips it.
                Intent fill = new Intent()
                        .putExtra(NoteWidgetProvider.EXTRA_NOTE, noteId)
                        .putExtra(NoteWidgetProvider.EXTRA_IDX, item.optInt("i", -1));
                rv.setOnClickFillInIntent(R.id.row_check, fill);

                SpannableString s = new SpannableString(text);
                if (checked) {
                    s.setSpan(new StrikethroughSpan(), 0, text.length(), Spannable.SPAN_EXCLUSIVE_EXCLUSIVE);
                }
                rv.setTextViewText(R.id.row_text, s);
                rv.setTextColor(R.id.row_text, Color.parseColor("#E8EAED"));
            } else {
                rv.setViewVisibility(R.id.row_check, View.GONE);
                rv.setTextViewText(R.id.row_text, text);
            }
            return rv;
        }

        @Override
        public RemoteViews getLoadingView() {
            return null;
        }

        @Override
        public int getViewTypeCount() {
            return 1;
        }

        @Override
        public long getItemId(int position) {
            return position;
        }

        @Override
        public boolean hasStableIds() {
            return false; // row ids are positions and change with the data
        }
    }
}
