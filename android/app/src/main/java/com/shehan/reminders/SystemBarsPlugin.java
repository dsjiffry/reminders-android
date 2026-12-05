package com.shehan.reminders;

import android.graphics.Color;
import android.graphics.drawable.ColorDrawable;
import android.os.Build;
import android.view.View;
import android.view.Window;
import android.view.WindowInsetsController;

import androidx.core.graphics.ColorUtils;

import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

// JS side: window.Capacitor.Plugins.SystemBars.setTheme({ dark, color? }) (see js/app.js).
// Colours the status bar and navigation bar to match the app theme, or a note's colour
// while a coloured note is open. The notification shade is drawn by Android itself and
// follows the phone's system dark setting, so an app cannot change it.
@CapacitorPlugin(name = "SystemBars")
public class SystemBarsPlugin extends Plugin {

    private static final int DARK_BG = 0xFF202124;  // matches --bg in css/styles.css (dark)
    private static final int LIGHT_BG = 0xFFF8F9FA; // matches --bg in css/styles.css (light)

    @PluginMethod
    public void setTheme(PluginCall call) {
        boolean dark = call.getBoolean("dark", false);
        String colour = call.getString("color", null); // a note's colour, e.g. "#cbf0f8"
        getActivity().runOnUiThread(() -> {
            int bg = dark ? DARK_BG : LIGHT_BG;
            if (colour != null) {
                try {
                    bg = Color.parseColor(colour);
                } catch (IllegalArgumentException e) {
                    // Not a valid colour: keep the theme colour.
                }
            }
            // Icons must contrast with the bar colour, so choose them from its brightness.
            boolean lightIcons = ColorUtils.calculateLuminance(bg) < 0.5;

            Window w = getActivity().getWindow();
            // Edge-to-edge draws the bars over the window background, so set that too.
            w.setBackgroundDrawable(new ColorDrawable(bg));
            // A new window background can wipe the padding that keeps the app clear of the system
            // bars. Ask for the insets again so it is put back, with or without the keyboard.
            w.getDecorView().requestApplyInsets();
            w.setStatusBarColor(bg);
            w.setNavigationBarColor(bg);

            if (Build.VERSION.SDK_INT >= 30) {
                WindowInsetsController c = w.getInsetsController();
                if (c != null) {
                    int light = WindowInsetsController.APPEARANCE_LIGHT_STATUS_BARS
                            | WindowInsetsController.APPEARANCE_LIGHT_NAVIGATION_BARS;
                    // Dark icons on a light bar, light icons on a dark bar.
                    c.setSystemBarsAppearance(lightIcons ? 0 : light, light);
                }
            } else {
                View decor = w.getDecorView();
                int flags = decor.getSystemUiVisibility();
                int light = View.SYSTEM_UI_FLAG_LIGHT_STATUS_BAR | View.SYSTEM_UI_FLAG_LIGHT_NAVIGATION_BAR;
                flags = lightIcons ? (flags & ~light) : (flags | light);
                decor.setSystemUiVisibility(flags);
            }
            call.resolve();
        });
    }
}
