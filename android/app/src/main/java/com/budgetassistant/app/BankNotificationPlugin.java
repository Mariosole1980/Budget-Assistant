package com.budgetassistant.app;

import android.content.BroadcastReceiver;
import android.content.ComponentName;
import android.content.Context;
import android.content.Intent;
import android.content.IntentFilter;
import android.content.SharedPreferences;
import android.os.Build;
import android.os.Handler;
import android.os.Looper;
import android.net.Uri;
import android.provider.Settings;
import android.util.Log;
import androidx.core.app.NotificationManagerCompat;
import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import org.json.JSONArray;
import org.json.JSONObject;
import java.util.Set;

@CapacitorPlugin(name = "BankNotification")
public class BankNotificationPlugin extends Plugin {

    private static final String TAG = "BA-BankNotifPlugin";

    private BroadcastReceiver liveReceiver;

    @Override
    public void load() {
        super.load();
        registerLiveBroadcastReceiver();
        ListenerWatchdogWorker.schedule(getContext());
        checkListenerSoon();
    }

    // A live binding reconnects within a moment of the process starting; only
    // a listener still missing after that is treated as stuck.
    private void checkListenerSoon() {
        final Context ctx = getContext().getApplicationContext();
        new Handler(Looper.getMainLooper()).postDelayed(() -> {
            SharedPreferences prefs = ctx.getSharedPreferences(BankNotificationListenerService.PREFS_NAME, Context.MODE_PRIVATE);
            if (prefs.getBoolean(BankNotificationListenerService.KEY_ENABLED, true)) {
                BankNotificationListenerService.ensureBound(ctx);
            }
        }, 4000);
    }

    @Override
    protected void handleOnResume() {
        super.handleOnResume();
        // Re-bind the listener whenever the app comes to the front, so automatic
        // recording recovers on its own after Android dropped it.
        checkListenerSoon();
    }

    private void registerLiveBroadcastReceiver() {
        try {
            liveReceiver = new BroadcastReceiver() {
                @Override
                public void onReceive(Context context, Intent intent) {
                    if (intent != null && BankNotificationIngest.ACTION_RECORDED.equals(intent.getAction())) {
                        try {
                            String payload = intent.getStringExtra(BankNotificationIngest.EXTRA_RECORDED_PAYLOAD);
                            notifyListeners("bankNotificationRecorded", new JSObject(payload != null ? payload : "{}"));
                        } catch (Exception e) {
                            Log.e(TAG, "Failed to forward recorded payload", e);
                        }
                        return;
                    }
                    if (intent == null || !BankNotificationListenerService.ACTION_BANK_NOTIFICATION_RECEIVED.equals(intent.getAction())) {
                        return;
                    }
                    String raw = intent.getStringExtra(BankNotificationListenerService.EXTRA_NOTIFICATION_PAYLOAD);
                    if (raw == null || raw.isEmpty()) {
                        return;
                    }
                    try {
                        JSONObject json = new JSONObject(raw);
                        JSObject jsObj = new JSObject();
                        jsObj.put("packageName", json.optString("packageName", ""));
                        jsObj.put("title", json.optString("title", ""));
                        jsObj.put("text", json.optString("text", ""));
                        jsObj.put("bigText", json.optString("bigText", ""));
                        jsObj.put("timestamp", json.optLong("timestamp", System.currentTimeMillis()));

                        Log.i(TAG, "Notifying JS listeners of new bank notification");
                        notifyListeners("bankNotificationReceived", jsObj);
                    } catch (Exception e) {
                        Log.e(TAG, "Failed to parse broadcast payload", e);
                    }
                }
            };

            IntentFilter filter = new IntentFilter(BankNotificationListenerService.ACTION_BANK_NOTIFICATION_RECEIVED);
            filter.addAction(BankNotificationIngest.ACTION_RECORDED);
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
                getContext().registerReceiver(liveReceiver, filter, Context.RECEIVER_NOT_EXPORTED);
            } else {
                getContext().registerReceiver(liveReceiver, filter);
            }
        } catch (Exception e) {
            Log.e(TAG, "Failed to register live broadcast receiver", e);
        }
    }

    @Override
    protected void handleOnDestroy() {
        super.handleOnDestroy();
        if (liveReceiver != null) {
            try {
                getContext().unregisterReceiver(liveReceiver);
            } catch (Exception e) {
                // Ignore
            }
            liveReceiver = null;
        }
    }

    @PluginMethod
    public void isNotificationAccessGranted(PluginCall call) {
        try {
            Context context = getContext();
            Set<String> packageNames = NotificationManagerCompat.getEnabledListenerPackages(context);
            boolean isGranted = packageNames.contains(context.getPackageName());
            JSObject ret = new JSObject();
            ret.put("granted", isGranted);
            call.resolve(ret);
        } catch (Exception e) {
            call.reject("Failed to check notification access", e);
        }
    }

    @PluginMethod
    public void requestNotificationAccess(PluginCall call) {
        try {
            Context context = getContext();
            // Android 11+: open this app's own notification-access switch instead of
            // the list of every app (users enabled the wrong one or gave up).
            boolean opened = false;
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
                try {
                    Intent detail = new Intent(Settings.ACTION_NOTIFICATION_LISTENER_DETAIL_SETTINGS);
                    detail.putExtra(Settings.EXTRA_NOTIFICATION_LISTENER_COMPONENT_NAME,
                        new ComponentName(context, BankNotificationListenerService.class).flattenToString());
                    detail.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                    context.startActivity(detail);
                    opened = true;
                } catch (Exception e) {
                    Log.w(TAG, "Detail notification-access screen unavailable, opening the list", e);
                }
            }
            if (!opened) {
                Intent intent = new Intent(Settings.ACTION_NOTIFICATION_LISTENER_SETTINGS);
                intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                context.startActivity(intent);
            }

            JSObject ret = new JSObject();
            ret.put("opened", true);
            call.resolve(ret);
        } catch (Exception e) {
            call.reject("Failed to open notification settings", e);
        }
    }

    @PluginMethod
    public void getPendingBankNotifications(PluginCall call) {
        try {
            Context context = getContext();
            SharedPreferences prefs = context.getSharedPreferences(BankNotificationListenerService.PREFS_NAME, Context.MODE_PRIVATE);
            String raw = prefs.getString(BankNotificationListenerService.KEY_PENDING_QUEUE, "[]");

            JSONArray arr = new JSONArray(raw);
            JSArray jsArr = new JSArray();
            for (int i = 0; i < arr.length(); i++) {
                JSONObject item = arr.getJSONObject(i);
                JSObject obj = new JSObject();
                obj.put("packageName", item.optString("packageName", ""));
                obj.put("title", item.optString("title", ""));
                obj.put("text", item.optString("text", ""));
                obj.put("bigText", item.optString("bigText", ""));
                obj.put("timestamp", item.optLong("timestamp", System.currentTimeMillis()));
                jsArr.put(obj);
            }

            // Clear pending queue after retrieving
            prefs.edit().putString(BankNotificationListenerService.KEY_PENDING_QUEUE, "[]").apply();

            JSObject ret = new JSObject();
            ret.put("notifications", jsArr);
            call.resolve(ret);
        } catch (Exception e) {
            call.reject("Failed to get pending notifications", e);
        }
    }

    @PluginMethod
    public void clearPendingBankNotifications(PluginCall call) {
        try {
            Context context = getContext();
            SharedPreferences prefs = context.getSharedPreferences(BankNotificationListenerService.PREFS_NAME, Context.MODE_PRIVATE);
            prefs.edit().putString(BankNotificationListenerService.KEY_PENDING_QUEUE, "[]").apply();

            JSObject ret = new JSObject();
            ret.put("cleared", true);
            call.resolve(ret);
        } catch (Exception e) {
            call.reject("Failed to clear pending notifications", e);
        }
    }

    @PluginMethod
    public void setBankNotificationEnabled(PluginCall call) {
        try {
            boolean enabled = call.getBoolean("enabled", true);
            Context context = getContext();
            SharedPreferences prefs = context.getSharedPreferences(BankNotificationListenerService.PREFS_NAME, Context.MODE_PRIVATE);
            prefs.edit().putBoolean(BankNotificationListenerService.KEY_ENABLED, enabled).apply();
            if (enabled) {
                ListenerWatchdogWorker.schedule(context);
                BankNotificationListenerService.ensureBound(context);
            } else {
                ListenerWatchdogWorker.cancel(context);
            }

            JSObject ret = new JSObject();
            ret.put("enabled", enabled);
            call.resolve(ret);
        } catch (Exception e) {
            call.reject("Failed to set bank notification enabled", e);
        }
    }

    @PluginMethod
    public void isBankNotificationEnabled(PluginCall call) {
        try {
            Context context = getContext();
            SharedPreferences prefs = context.getSharedPreferences(BankNotificationListenerService.PREFS_NAME, Context.MODE_PRIVATE);
            boolean enabled = prefs.getBoolean(BankNotificationListenerService.KEY_ENABLED, true);

            JSObject ret = new JSObject();
            ret.put("enabled", enabled);
            call.resolve(ret);
        } catch (Exception e) {
            call.reject("Failed to check bank notification enabled", e);
        }
    }

    // ---- Automatic recording (device registered with /api/device-token) ----

    @PluginMethod
    public void getIngestStatus(PluginCall call) {
        Context context = getContext();
        JSObject ret = new JSObject();
        ret.put("configured", BankNotificationIngest.isConfigured(context));
        ret.put("queued", BankNotificationIngest.queuedCount(context));
        ret.put("deviceId", BankNotificationIngest.getDeviceId(context));
        SharedPreferences prefs = context.getSharedPreferences(BankNotificationListenerService.PREFS_NAME, Context.MODE_PRIVATE);
        ret.put("listenerConnected", BankNotificationListenerService.isConnected());
        ret.put("listenerConnectedAt", prefs.getLong(BankNotificationListenerService.KEY_LISTENER_CONNECTED_AT, 0));
        ret.put("listenerDisconnectedAt", prefs.getLong(BankNotificationListenerService.KEY_LISTENER_DISCONNECTED_AT, 0));
        call.resolve(ret);
    }

    /** "Επανασύνδεση": drop a stuck listener binding and bind again. */
    @PluginMethod
    public void reconnectListener(PluginCall call) {
        boolean ok = BankNotificationListenerService.recover(getContext(), true);
        JSObject ret = new JSObject();
        ret.put("requested", ok);
        call.resolve(ret);
    }

    /** Opens the battery-optimisation list (Samsung freezes optimised apps). */
    @PluginMethod
    public void openBatterySettings(PluginCall call) {
        Context context = getContext();
        try {
            Intent i = new Intent(Settings.ACTION_IGNORE_BATTERY_OPTIMIZATION_SETTINGS);
            i.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            context.startActivity(i);
        } catch (Exception e) {
            try {
                Intent d = new Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, Uri.parse("package:" + context.getPackageName()));
                d.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                context.startActivity(d);
            } catch (Exception ignored) { }
        }
        call.resolve();
    }

    @PluginMethod
    public void configureIngest(PluginCall call) {
        String token = call.getString("token", "");
        String baseUrl = call.getString("baseUrl", "");
        if (token == null || token.isEmpty() || baseUrl == null || !baseUrl.startsWith("https://")) {
            call.reject("token and https baseUrl are required");
            return;
        }
        BankNotificationIngest.configure(getContext(), token, baseUrl);
        JSObject ret = new JSObject();
        ret.put("configured", true);
        call.resolve(ret);
    }

    @PluginMethod
    public void clearIngest(PluginCall call) {
        BankNotificationIngest.clear(getContext());
        JSObject ret = new JSObject();
        ret.put("configured", false);
        call.resolve(ret);
    }

    @PluginMethod
    public void flushIngestQueue(PluginCall call) {
        BankNotificationIngest.flushAsync(getContext());
        call.resolve();
    }
}
