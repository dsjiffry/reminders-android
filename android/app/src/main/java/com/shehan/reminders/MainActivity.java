package com.shehan.reminders;

import android.os.Bundle;
import android.view.View;

import androidx.core.graphics.Insets;
import androidx.core.view.ViewCompat;
import androidx.core.view.WindowInsetsCompat;

import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {
    @Override
    public void onCreate(Bundle savedInstanceState) {
        // Register the widget bridge before the web view starts.
        registerPlugin(WidgetBridgePlugin.class);
        registerPlugin(UpdatePlugin.class);
        registerPlugin(SystemBarsPlugin.class);
        registerPlugin(SyncStorePlugin.class);
        registerPlugin(SyncSecretPlugin.class);
        super.onCreate(savedInstanceState);

        // Daily check for a newer release, run by WorkManager only while the phone is online.
        UpdateCheckWorker.schedule(this);

        // Android 15 (targetSdk 35) draws edge-to-edge: the web view would sit under the
        // status and navigation bars. Pad the content so the app starts below the status
        // bar and ends above the navigation bar. The padding shows the window background,
        // which SystemBarsPlugin colours to match the app theme.
        View content = findViewById(android.R.id.content);
        ViewCompat.setOnApplyWindowInsetsListener(content, (v, windowInsets) -> {
            Insets bars = windowInsets.getInsets(WindowInsetsCompat.Type.systemBars());
            v.setPadding(bars.left, bars.top, bars.right, bars.bottom);
            return WindowInsetsCompat.CONSUMED;
        });
    }
}
