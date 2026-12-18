package com.budgetassistant.app;

import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import org.json.JSONObject;

/**
 * "Ήταν έξοδο" action of the "Καταγράφηκε αυτόματα" notification for an ATM
 * withdrawal recorded as a transfer to Cash. Turns it into an expense through
 * the server, then re-posts the notification as an expense.
 */
public class BankNotificationExpenseReceiver extends BroadcastReceiver {

    public static final String EXTRA_TRANSACTION = "transaction_json";

    @Override
    public void onReceive(Context context, Intent intent) {
        if (intent == null) return;
        final String raw = intent.getStringExtra(EXTRA_TRANSACTION);
        final Context app = context.getApplicationContext();
        final PendingResult pending = goAsync();

        new Thread(() -> {
            try {
                JSONObject tx = new JSONObject(raw != null ? raw : "{}");
                JSONObject updated = BankNotificationIngest.asExpense(app, tx.optString("id", ""));
                BankNotificationIngest.showRecordedNotification(app, updated != null ? updated : tx);
            } catch (Exception ignored) {
            } finally {
                pending.finish();
            }
        }, "BA-BankNotifExpense").start();
    }
}
