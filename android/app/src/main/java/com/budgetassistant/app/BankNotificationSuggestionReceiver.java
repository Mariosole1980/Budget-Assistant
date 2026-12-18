package com.budgetassistant.app;

import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import androidx.core.app.NotificationCompat;
import androidx.core.app.NotificationManagerCompat;
import org.json.JSONObject;

/**
 * "✓ Καταχώριση" / "Απόρριψη" of the "Περιμένει επιβεβαίωση" notification (a
 * payment past the free household's monthly automatic recordings). Accept adds
 * the transaction through the server and shows the usual "Καταγράφηκε"
 * notification; dismiss removes the suggestion.
 */
public class BankNotificationSuggestionReceiver extends BroadcastReceiver {

    public static final String EXTRA_SUGGESTION_ID = "suggestion_id";
    public static final String EXTRA_ACCEPT = "accept";

    @Override
    public void onReceive(Context context, Intent intent) {
        if (intent == null) return;
        final String id = intent.getStringExtra(EXTRA_SUGGESTION_ID);
        final boolean accept = intent.getBooleanExtra(EXTRA_ACCEPT, true);
        final Context app = context.getApplicationContext();
        final int notifId = BankNotificationIngest.suggestionNotificationId(id != null ? id : "");
        final PendingResult pending = goAsync();

        new Thread(() -> {
            try {
                if (accept) {
                    JSONObject tx = BankNotificationIngest.acceptSuggestion(app, id);
                    if (tx != null) {
                        NotificationManagerCompat.from(app).cancel(notifId);
                        BankNotificationIngest.showRecordedNotification(app, tx);
                    } else {
                        showResult(app, notifId, "Δεν καταχωρίστηκε",
                            "Ανοίξτε την εφαρμογή: η πληρωμή περιμένει στις Κινήσεις.");
                    }
                } else {
                    BankNotificationIngest.dismissSuggestion(app, id);
                    NotificationManagerCompat.from(app).cancel(notifId);
                }
            } catch (Exception ignored) {
            } finally {
                pending.finish();
            }
        }, "BA-BankNotifSuggestion").start();
    }

    private static void showResult(Context app, int notifId, String title, String text) {
        try {
            BankNotificationIngest.ensureRecordedChannel(app);
            NotificationCompat.Builder builder = new NotificationCompat.Builder(app, BankNotificationIngest.RECORDED_CHANNEL_ID)
                .setSmallIcon(BankNotificationIngest.smallIcon(app))
                .setColor(BankNotificationIngest.BRAND_COLOR)
                .setContentTitle(title)
                .setContentText(text)
                .setPriority(NotificationCompat.PRIORITY_LOW)
                .setAutoCancel(true)
                .setOnlyAlertOnce(true)
                .setContentIntent(BankNotificationIngest.openAppIntent(app, "AUTO_RECORD_PENDING", notifId ^ 0x44444444));
            android.graphics.Bitmap logo = BankNotificationIngest.largeIcon(app);
            if (logo != null) builder.setLargeIcon(logo);
            NotificationManagerCompat.from(app).notify(notifId, builder.build());
        } catch (SecurityException ignored) {
        } catch (Exception ignored) {
        }
    }
}
