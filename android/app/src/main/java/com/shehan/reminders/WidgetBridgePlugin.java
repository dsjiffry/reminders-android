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

    // Hand over checkbox taps made on widgets since the last call.
    @PluginMethod
    public void getPendingToggles(PluginCall call) {
        JSONArray pending = WidgetStore.takePending(getContext());
        JSObject ret = new JSObject();
        ret.put("pending", pending);
        call.resolve(ret);
    }
}
