package com.budgetassistant.app;

import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import androidx.core.app.NotificationCompat;
import androidx.core.app.NotificationManagerCompat;

/**
 * "Αναίρεση" action of the "Καταγράφηκε αυτόματα" notification. Moves the
 * auto-recorded transaction to the app's trash through the server.
 */
public class BankNotificationUndoReceiver extends BroadcastReceiver {

    public static final String EXTRA_TRANSACTION_ID = "transaction_id";
    public static final String EXTRA_NOTIFICATION_ID = "notification_id";

    @Override
    public void onReceive(Context context, Intent intent) {
        if (intent == null) return;
        final String txId = intent.getStringExtra(EXTRA_TRANSACTION_ID);
        final int notifId = intent.getIntExtra(EXTRA_NOTIFICATION_ID, 0);
        final Context app = context.getApplicationContext();
        final PendingResult pending = goAsync();

        new Thread(() -> {
            try {
                boolean ok = BankNotificationIngest.undo(app, txId);
                BankNotificationIngest.ensureRecordedChannel(app);
                NotificationCompat.Builder builder = new NotificationCompat.Builder(app, BankNotificationIngest.RECORDED_CHANNEL_ID)
                    .setSmallIcon(BankNotificationIngest.smallIcon(app))
                    .setColor(BankNotificationIngest.BRAND_COLOR)
                    .setContentTitle(ok ? "Η κίνηση αναιρέθηκε" : "Δεν έγινε αναίρεση")
                    .setContentText(ok
                        ? "Μεταφέρθηκε στον κάδο της εφαρμογής."
                        : "Ανοίξτε την εφαρμογή και διαγράψτε την κίνηση από εκεί.")
                    .setPriority(NotificationCompat.PRIORITY_LOW)
                    .setAutoCancel(true)
                    .setOnlyAlertOnce(true);
                android.graphics.Bitmap logo = BankNotificationIngest.largeIcon(app);
                if (logo != null) builder.setLargeIcon(logo);
                if (ok) builder.setTimeoutAfter(5000);
                try {
                    NotificationManagerCompat.from(app).notify(notifId, builder.build());
                } catch (SecurityException ignored) {}
            } finally {
                pending.finish();
            }
        }, "BA-BankNotifUndo").start();
    }
}
