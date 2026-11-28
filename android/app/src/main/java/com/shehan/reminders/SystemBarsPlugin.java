package com.shehan.reminders;

import android.graphics.drawable.ColorDrawable;
import android.os.Build;
import android.view.View;
import android.view.Window;
import android.view.WindowInsetsController;

import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

// JS side: window.Capacitor.Plugins.SystemBars.setTheme({ dark }) (see js/app.js).
// Colours the status bar and navigation bar to match the app's light or dark theme.
// The notification shade is drawn by Android itself and follows the phone's
// system dark setting, so an app cannot change it.
@CapacitorPlugin(name = "SystemBars")
public class SystemBarsPlugin extends Plugin {

    private static final int DARK_BG = 0xFF202124;  // matches --bg in css/styles.css (dark)
    private static final int LIGHT_BG = 0xFFF8F9FA; // matches --bg in css/styles.css (light)

    @PluginMethod
    public void setTheme(PluginCall call) {
        boolean dark = call.getBoolean("dark", false);
        getActivity().runOnUiThread(() -> {
            Window w = getActivity().getWindow();
            int bg = dark ? DARK_BG : LIGHT_BG;
            // Edge-to-edge draws the bars over the window background, so set that too.
            w.setBackgroundDrawable(new ColorDrawable(bg));
            w.setStatusBarColor(bg);
            w.setNavigationBarColor(bg);

            if (Build.VERSION.SDK_INT >= 30) {
                WindowInsetsController c = w.getInsetsController();
                if (c != null) {
                    int light = WindowInsetsController.APPEARANCE_LIGHT_STATUS_BARS
                            | WindowInsetsController.APPEARANCE_LIGHT_NAVIGATION_BARS;
                    // Light icons on a dark background, dark icons on a light one.
                    c.setSystemBarsAppearance(dark ? 0 : light, light);
                }
            } else {
                View decor = w.getDecorView();
                int flags = decor.getSystemUiVisibility();
                int light = View.SYSTEM_UI_FLAG_LIGHT_STATUS_BAR | View.SYSTEM_UI_FLAG_LIGHT_NAVIGATION_BAR;
                flags = dark ? (flags & ~light) : (flags | light);
                decor.setSystemUiVisibility(flags);
            }
            call.resolve();
        });
    }
}
