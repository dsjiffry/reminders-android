package com.shehan.reminders;

import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

import org.json.JSONArray;

// JS side: window.Capacitor.Plugins.WidgetBridge (see js/widget.js).
@CapacitorPlugin(name = "WidgetBridge")
public class WidgetBridgePlugin extends Plugin {

    // Store the notes the widget can show, then refresh the widgets.
    @PluginMethod
    public void updateNotes(PluginCall call) {
        WidgetStore.saveSnapshot(getContext(), call.getData().toString());
        NoteWidgetProvider.refreshAll(getContext());
        call.resolve();
    }

    // The ids of the notes that have a widget: the snapshot must always include them.
    @PluginMethod
    public void getWidgetNoteIds(PluginCall call) {
        JSObject ret = new JSObject();
        ret.put("ids", WidgetStore.widgetNoteIds(getContext()));
        call.resolve(ret);
    }

    // Hand over checkbox taps made on widgets since the last call.
    @PluginMethod
    public void getPendingToggles(PluginCall call) {
        JSONArray pending = WidgetStore.takePending(getContext());
        JSObject ret = new JSObject();
        ret.put("pending", pending);
        call.resolve(ret);
    }
}
