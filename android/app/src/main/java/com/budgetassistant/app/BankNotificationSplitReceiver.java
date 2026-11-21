package com.budgetassistant.app;

import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import org.json.JSONObject;

/**
 * "Προσωπικό" / "Κοινό" action of the "Καταγράφηκε αυτόματα" notification.
 * Sets the transaction's split override through the server (used by
 * Settle-Up), then re-posts the notification with the new state.
 */
public class BankNotificationSplitReceiver extends BroadcastReceiver {

    public static final String EXTRA_TRANSACTION = "transaction_json";
    public static final String EXTRA_SPLIT = "split";

    @Override
    public void onReceive(Context context, Intent intent) {
        if (intent == null) return;
        final String raw = intent.getStringExtra(EXTRA_TRANSACTION);
        final boolean split = intent.getBooleanExtra(EXTRA_SPLIT, true);
        final Context app = context.getApplicationContext();
        final PendingResult pending = goAsync();

        new Thread(() -> {
            try {
                JSONObject tx = new JSONObject(raw != null ? raw : "{}");
                boolean ok = BankNotificationIngest.setSplit(app, tx.optString("id", ""), split);
                if (ok) tx.put("shared", split);
                BankNotificationIngest.showRecordedNotification(app, tx);
            } catch (Exception ignored) {
            } finally {
                pending.finish();
            }
        }, "BA-BankNotifSplit").start();
    }
}
