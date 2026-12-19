package com.budgetassistant.app;

import android.app.Notification;
import android.content.ComponentName;
import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.content.SharedPreferences;
import android.os.Bundle;
import android.service.notification.NotificationListenerService;
import android.service.notification.StatusBarNotification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.graphics.Bitmap;
import android.graphics.BitmapFactory;
import android.graphics.Color;
import android.media.RingtoneManager;
import android.net.Uri;
import android.os.Build;
import android.util.Log;
import androidx.core.app.NotificationCompat;
import androidx.core.app.NotificationManagerCompat;
import org.json.JSONArray;
import org.json.JSONObject;
import java.util.Arrays;
import java.util.HashSet;
import java.util.Set;

/**
 * BankNotificationListenerService
 *
 * Background Android NotificationListenerService that captures incoming push notifications
 * from Greek banking apps and Revolut:
 * - Eurobank (gr.eurobank.ebanking)
 * - Piraeus Winbank (com.winbank.mobile)
 * - Alpha Bank (gr.alphabank.mobilebanking)
 * - National Bank of Greece / NBG (gr.nbg.mobilebanking)
 * - Revolut (com.revolut.revolut)
 */
public class BankNotificationListenerService extends NotificationListenerService {

    private static final String TAG = "BA-BankNotifService";

    public static final String ACTION_BANK_NOTIFICATION_RECEIVED = "com.budgetassistant.app.ACTION_BANK_NOTIFICATION_RECEIVED";
    public static final String EXTRA_NOTIFICATION_PAYLOAD = "EXTRA_NOTIFICATION_PAYLOAD";

    public static final String PREFS_NAME = "BankNotificationPrefs";
    public static final String KEY_ENABLED = "bank_notifications_enabled";
    public static final String KEY_PENDING_QUEUE = "pending_bank_notifications_queue";
    public static final String BANK_CHANNEL_ID = "budget_assistant_bank_alerts_channel";
    public static final String KEY_LISTENER_CONNECTED_AT = "listener_connected_at";
    public static final String KEY_LISTENER_DISCONNECTED_AT = "listener_disconnected_at";

    /**
     * Android sometimes unbinds a notification listener (app update, battery
     * saving, low memory) and does not bind it again until access is toggled, so
     * automatic recording silently stops. Ask the system to bind it again; this
     * is a no-op when it is already bound or access was not granted.
     */
    public static void ensureBound(Context context) {
        if (context == null || isConnected()) return;
        recover(context, false);
    }

    // True while this process holds a connected listener (set by the system
    // callbacks). The system can report the listener as "bound" while it is not
    // running at all, so this is the only reliable signal.
    private static volatile boolean sConnected = false;

    public static boolean isConnected() {
        return sConnected;
    }

    /**
     * Brings the listener back when Android stopped delivering to it: disabling
     * and re-enabling the service component drops the stale binding and makes
     * the system bind it again; requestRebind() covers a plain unbind.
     * @param force also when it looks connected (user tapped "reconnect")
     * @return false when notification access is not granted
     */
    public static boolean recover(Context context, boolean force) {
        if (context == null) return false;
        try {
            Set<String> enabled = NotificationManagerCompat.getEnabledListenerPackages(context);
            if (!enabled.contains(context.getPackageName())) return false;
            if (!force && isConnected()) return true;
            ComponentName cn = new ComponentName(context, BankNotificationListenerService.class);
            PackageManager pm = context.getPackageManager();
            pm.setComponentEnabledSetting(cn, PackageManager.COMPONENT_ENABLED_STATE_DISABLED, PackageManager.DONT_KILL_APP);
            pm.setComponentEnabledSetting(cn, PackageManager.COMPONENT_ENABLED_STATE_ENABLED, PackageManager.DONT_KILL_APP);
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.N) requestRebind(cn);
            Log.w(TAG, "listener recover requested (force=" + force + ")");
            return true;
        } catch (Exception e) {
            Log.w(TAG, "listener recover failed", e);
            return false;
        }
    }

    private void stamp(String key) {
        try {
            getApplicationContext().getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
                .edit().putLong(key, System.currentTimeMillis()).apply();
        } catch (Exception ignored) { }
    }

    // Package ids of the banks' CURRENT Android apps (verified on Google Play,
    // Nov 2026). The earlier ids did not match the real apps, so only Revolut
    // notifications were ever captured. Legacy ids are kept for older installs.
    private static final Set<String> SUPPORTED_PACKAGES = new HashSet<>(Arrays.asList(
        "com.EurobankEFG",              // Eurobank Mobile App
        "mbanking.NBG",                 // NBG Mobile Banking
        "gr.nbg.socialpay",             // Next by NBG
        "com.mobileloft.alpha.droid",   // myAlpha Mobile
        "gr.winbank.mobile.redesign",   // Piraeus app
        "com.revolut.revolut",          // Revolut
        "com.paypal.android.p2pmobile", // PayPal (EUR only, see bankNotificationParser.js)
        "com.myklarnamobile",           // Klarna (paid instalments only, see bankNotificationParser.js)
        "coop.up.hellas",               // Up Hellas meal/benefit card (purchases only)
        // legacy ids
        "gr.eurobank.ebanking",
        "com.winbank.mobile",
        "gr.alphabank.mobilebanking",
        "gr.nbg.mobilebanking"
    ));

    @Override
    public void onListenerConnected() {
        super.onListenerConnected();
        sConnected = true;
        stamp(KEY_LISTENER_CONNECTED_AT);
        Log.i(TAG, "BankNotificationListenerService connected and active");
    }

    @Override
    public void onListenerDisconnected() {
        super.onListenerDisconnected();
        sConnected = false;
        stamp(KEY_LISTENER_DISCONNECTED_AT);
        Log.w(TAG, "BankNotificationListenerService disconnected, asking to rebind");
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.N) {
            try {
                requestRebind(new ComponentName(this, BankNotificationListenerService.class));
            } catch (Exception e) {
                Log.w(TAG, "requestRebind after disconnect failed", e);
            }
        }
    }

    @Override
    public void onNotificationPosted(StatusBarNotification sbn) {
        if (sbn == null || sbn.getNotification() == null) {
            return;
        }

        Context context = getApplicationContext();
        SharedPreferences prefs = context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE);
        boolean isEnabled = prefs.getBoolean(KEY_ENABLED, true);
        if (!isEnabled) {
            return;
        }

        String packageName = sbn.getPackageName();
        if (packageName == null) {
            return;
        }

        // Never react to our own notifications: BankNotificationPlugin re-posts the
        // captured bank text with the bank name inside it ("Eurobank", "Revolut"...),
        // so without this guard the listener would capture its own notification and
        // re-post it forever.
        if (packageName.equals(context.getPackageName())) {
            return;
        }

        Notification notification = sbn.getNotification();

        // Group summaries and ongoing/progress notifications duplicate the real
        // notification (and would enqueue the same transaction twice).
        if ((notification.flags & Notification.FLAG_GROUP_SUMMARY) != 0 ||
            (notification.flags & Notification.FLAG_ONGOING_EVENT) != 0) {
            return;
        }

        Bundle extras = notification.extras;
        if (extras == null) {
            return;
        }

        CharSequence titleCs = extras.getCharSequence(Notification.EXTRA_TITLE);
        CharSequence textCs = extras.getCharSequence(Notification.EXTRA_TEXT);
        CharSequence bigTextCs = extras.getCharSequence(Notification.EXTRA_BIG_TEXT);

        String title = titleCs != null ? titleCs.toString() : "";
        String text = textCs != null ? textCs.toString() : "";
        String bigText = bigTextCs != null ? bigTextCs.toString() : "";

        // Several banking apps only expose the transaction details in the expanded
        // InboxStyle lines (EXTRA_TEXT_LINES) and leave EXTRA_BIG_TEXT empty.
        StringBuilder textLines = new StringBuilder();
        CharSequence[] textLinesCs = extras.getCharSequenceArray(Notification.EXTRA_TEXT_LINES);
        if (textLinesCs != null) {
            for (CharSequence line : textLinesCs) {
                if (line == null) continue;
                String value = line.toString().trim();
                if (value.isEmpty()) continue;
                if (textLines.length() > 0) textLines.append(' ');
                textLines.append(value);
            }
        }
        if (bigText.isEmpty() && textLines.length() > 0) {
            bigText = textLines.toString();
        }

        // Only the banks' own apps. A text match ("Εθνική", "Eurobank"...) used to
        // accept notifications from ANY app (news, messengers) and send their text
        // to the server, which then rejected them; they must not leave the phone.
        if (!SUPPORTED_PACKAGES.contains(packageName)) {
            return;
        }

        try {
            JSONObject notifObj = new JSONObject();
            notifObj.put("id", sbn.getId());
            notifObj.put("key", sbn.getKey());
            notifObj.put("packageName", packageName);
            notifObj.put("title", title);
            notifObj.put("text", text);
            notifObj.put("bigText", bigText);
            notifObj.put("postTime", sbn.getPostTime());
            notifObj.put("when", notification.when);
            notifObj.put("timestamp", System.currentTimeMillis());

            Log.i(TAG, "Captured bank notification from [" + packageName + "]");

            // Automatic mode: the app registered this device with the server, so
            // the transaction is recorded right now, even with the app closed.
            // The server ignores balances, OTPs, declines and promotions.
            if (BankNotificationIngest.isConfigured(context)) {
                BankNotificationIngest.submit(context, notifObj);
                return;
            }

            // Fallback (device not registered yet): review flow inside the app.
            // 1. Enqueue in persistent queue (so it's available on startup/resume)
            enqueueNotification(context, notifObj);

            // 2. Broadcast to active activity / plugin
            Intent broadcast = new Intent(ACTION_BANK_NOTIFICATION_RECEIVED);
            broadcast.setPackage(getPackageName());
            broadcast.putExtra(EXTRA_NOTIFICATION_PAYLOAD, notifObj.toString());
            sendBroadcast(broadcast);

            // 3. Post notification so user can tap to record even when app is closed
            showBankTransactionNotification(context, title, text);

        } catch (Exception e) {
            Log.e(TAG, "Failed to process bank notification", e);
        }
    }

    private void showBankTransactionNotification(Context context, String bankTitle, String bankText) {
        try {
            createBankNotificationChannel(context);

            Intent openAppIntent = new Intent(context, MainActivity.class);
            openAppIntent.setFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP | Intent.FLAG_ACTIVITY_CLEAR_TOP);
            openAppIntent.putExtra("from_notification", true);
            openAppIntent.putExtra("notification_type", "bank_transaction");

            int flags = PendingIntent.FLAG_UPDATE_CURRENT;
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
                flags |= PendingIntent.FLAG_IMMUTABLE;
            }

            int notifId = (int) (System.currentTimeMillis() & 0xfffffff);
            PendingIntent pendingIntent = PendingIntent.getActivity(
                    context,
                    notifId,
                    openAppIntent,
                    flags
            );

            int smallIconRes = context.getResources().getIdentifier(
                    "ic_stat_icon_config_sample",
                    "drawable",
                    context.getPackageName()
            );
            if (smallIconRes == 0) {
                smallIconRes = context.getApplicationInfo().icon;
            }

            int largeIconRes = context.getResources().getIdentifier(
                    "ic_notification_large",
                    "drawable",
                    context.getPackageName()
            );
            Bitmap largeIcon = null;
            if (largeIconRes != 0) {
                try {
                    largeIcon = BitmapFactory.decodeResource(context.getResources(), largeIconRes);
                } catch (Exception ignored) {}
            }

            String notifTitle = "Budget Assistant • Νέα Συναλλαγή";
            String notifBody = (bankText != null && !bankText.trim().isEmpty())
                    ? bankText + "\nΠάτησε εδώ για καταγραφή"
                    : "Εντοπίστηκε νέα τραπεζική συναλλαγή. Πάτησε για καταγραφή.";

            Uri soundUri = RingtoneManager.getDefaultUri(RingtoneManager.TYPE_NOTIFICATION);

            NotificationCompat.Builder builder = new NotificationCompat.Builder(context, BANK_CHANNEL_ID)
                    .setSmallIcon(smallIconRes)
                    .setContentTitle(notifTitle)
                    .setContentText(bankText != null ? bankText : "")
                    .setStyle(new NotificationCompat.BigTextStyle().bigText(notifBody))
                    .setPriority(NotificationCompat.PRIORITY_HIGH)
                    .setVisibility(NotificationCompat.VISIBILITY_PUBLIC)
                    .setCategory(NotificationCompat.CATEGORY_STATUS)
                    .setAutoCancel(true)
                    .setSound(soundUri)
                    .setColor(Color.parseColor("#0F1219"))
                    .setContentIntent(pendingIntent)
                    .setDefaults(NotificationCompat.DEFAULT_ALL);

            if (largeIcon != null) {
                builder.setLargeIcon(largeIcon);
            }

            NotificationManagerCompat nm = NotificationManagerCompat.from(context);
            nm.notify(notifId, builder.build());
            Log.i(TAG, "Dispatched user bank review notification (" + notifId + ")");
        } catch (Exception e) {
            Log.e(TAG, "Failed to dispatch bank review notification", e);
        }
    }

    private static void createBankNotificationChannel(Context context) {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            NotificationManager nm = (NotificationManager) context.getSystemService(Context.NOTIFICATION_SERVICE);
            if (nm != null && nm.getNotificationChannel(BANK_CHANNEL_ID) == null) {
                NotificationChannel channel = new NotificationChannel(
                        BANK_CHANNEL_ID,
                        "Αυτόματη Καταγραφή Τραπεζών",
                        NotificationManager.IMPORTANCE_HIGH
                );
                channel.setDescription("Ειδοποιήσεις για άμεση επιβεβαίωση και καταγραφή συναλλαγών από τράπεζες");
                channel.enableLights(true);
                channel.setLightColor(Color.parseColor("#10B981"));
                channel.enableVibration(true);
                channel.setLockscreenVisibility(Notification.VISIBILITY_PUBLIC);
                nm.createNotificationChannel(channel);
            }
        }
    }

    private static synchronized void enqueueNotification(Context context, JSONObject obj) {
        try {
            SharedPreferences prefs = context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE);
            String rawQueue = prefs.getString(KEY_PENDING_QUEUE, "[]");
            JSONArray queue = new JSONArray(rawQueue);

            // Cap queue at 20 items
            if (queue.length() >= 20) {
                JSONArray newQueue = new JSONArray();
                for (int i = 1; i < queue.length(); i++) {
                    newQueue.put(queue.get(i));
                }
                queue = newQueue;
            }

            queue.put(obj);
            prefs.edit().putString(KEY_PENDING_QUEUE, queue.toString()).apply();
        } catch (Exception e) {
            Log.e(TAG, "Failed to enqueue notification", e);
        }
    }
}
