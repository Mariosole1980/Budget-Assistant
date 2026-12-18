package com.budgetassistant.app;

import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.graphics.Bitmap;
import android.graphics.BitmapFactory;
import android.graphics.Color;
import android.os.Build;
import android.util.Log;
import androidx.core.app.NotificationCompat;
import androidx.core.app.NotificationManagerCompat;
import androidx.work.BackoffPolicy;
import androidx.work.Constraints;
import androidx.work.ExistingWorkPolicy;
import androidx.work.NetworkType;
import androidx.work.OneTimeWorkRequest;
import androidx.work.WorkManager;
import org.json.JSONArray;
import org.json.JSONObject;
import java.io.ByteArrayOutputStream;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.text.SimpleDateFormat;
import java.util.Date;
import java.util.Locale;
import java.util.UUID;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.TimeUnit;

/**
 * Records bank-app notifications as transactions WITHOUT the app being open.
 *
 * The listener service hands every captured bank notification to submit(). It
 * is queued in SharedPreferences and POSTed to /api/bank-notification with the
 * per-device token (issued by /api/device-token while the user was signed in).
 * The server decides whether it is a real completed transaction and creates it.
 * On success we post a quiet "Καταγράφηκε" notification with an "Αναίρεση"
 * action. No network → WorkManager retries when the phone is back online.
 *
 * A free household past its 30 automatic recordings of the month gets a
 * suggestion instead ("Περιμένει επιβεβαίωση" with "Καταχώριση"): we say so
 * with caps: ["suggestions"], older builds keep recording everything.
 */
public final class BankNotificationIngest {

    private static final String TAG = "BA-BankNotifIngest";

    public static final String KEY_TOKEN = "ingest_device_token";
    public static final String KEY_BASE_URL = "ingest_base_url";
    public static final String KEY_DEVICE_ID = "ingest_device_id";
    public static final String KEY_QUEUE = "ingest_queue";

    public static final String ACTION_RECORDED = "com.budgetassistant.app.ACTION_BANK_NOTIFICATION_RECORDED";
    public static final String EXTRA_RECORDED_PAYLOAD = "EXTRA_RECORDED_PAYLOAD";

    public static final String RECORDED_CHANNEL_ID = "budget_assistant_bank_recorded_channel";
    private static final String WORK_NAME = "bank_notification_ingest";
    private static final int MAX_QUEUE = 50;

    private static final ExecutorService EXECUTOR = Executors.newSingleThreadExecutor();
    private static final Object QUEUE_LOCK = new Object();
    private static final Object FLUSH_LOCK = new Object();

    private BankNotificationIngest() {}

    private static SharedPreferences prefs(Context context) {
        return context.getSharedPreferences(BankNotificationListenerService.PREFS_NAME, Context.MODE_PRIVATE);
    }

    public static boolean isConfigured(Context context) {
        SharedPreferences p = prefs(context);
        return !p.getString(KEY_TOKEN, "").isEmpty() && !p.getString(KEY_BASE_URL, "").isEmpty();
    }

    /** Stable random id of this install, sent when asking for a token. */
    public static String getDeviceId(Context context) {
        SharedPreferences p = prefs(context);
        String id = p.getString(KEY_DEVICE_ID, "");
        if (id.isEmpty()) {
            id = UUID.randomUUID().toString().replace("-", "");
            p.edit().putString(KEY_DEVICE_ID, id).apply();
        }
        return id;
    }

    /**
     * Store the token and move notifications captured before configuration
     * (old review queue) into the ingest queue, then send them.
     */
    public static void configure(Context context, String token, String baseUrl) {
        prefs(context).edit()
            .putString(KEY_TOKEN, token)
            .putString(KEY_BASE_URL, baseUrl.replaceAll("/+$", ""))
            .apply();
        synchronized (QUEUE_LOCK) {
            try {
                SharedPreferences p = prefs(context);
                JSONArray legacy = new JSONArray(p.getString(BankNotificationListenerService.KEY_PENDING_QUEUE, "[]"));
                if (legacy.length() > 0) {
                    JSONArray queue = new JSONArray(p.getString(KEY_QUEUE, "[]"));
                    for (int i = 0; i < legacy.length(); i++) {
                        JSONObject item = legacy.getJSONObject(i);
                        if (!item.has("qid")) item.put("qid", UUID.randomUUID().toString());
                        queue.put(item);
                    }
                    p.edit()
                        .putString(KEY_QUEUE, trim(queue).toString())
                        .putString(BankNotificationListenerService.KEY_PENDING_QUEUE, "[]")
                        .apply();
                }
            } catch (Exception e) {
                Log.w(TAG, "Could not migrate legacy queue", e);
            }
        }
        flushAsync(context);
    }

    /** Forget the token (sign-out / account switch). Queued items stay for the next account setup. */
    public static void clear(Context context) {
        prefs(context).edit().remove(KEY_TOKEN).apply();
        try {
            WorkManager.getInstance(context).cancelUniqueWork(WORK_NAME);
        } catch (Exception ignored) {}
    }

    public static int queuedCount(Context context) {
        try {
            return new JSONArray(prefs(context).getString(KEY_QUEUE, "[]")).length();
        } catch (Exception e) {
            return 0;
        }
    }

    /** Called by the listener for every captured bank notification. */
    public static void submit(Context context, JSONObject notification) {
        try {
            notification.put("qid", UUID.randomUUID().toString());
            long when = notification.optLong("when", 0L);
            if (when <= 0L) when = notification.optLong("postTime", System.currentTimeMillis());
            notification.put("localDate", new SimpleDateFormat("yyyy-MM-dd", Locale.US).format(new Date(when)));
        } catch (Exception ignored) {}
        synchronized (QUEUE_LOCK) {
            try {
                SharedPreferences p = prefs(context);
                JSONArray queue = new JSONArray(p.getString(KEY_QUEUE, "[]"));
                queue.put(notification);
                p.edit().putString(KEY_QUEUE, trim(queue).toString()).apply();
            } catch (Exception e) {
                Log.e(TAG, "Failed to queue notification", e);
                return;
            }
        }
        flushAsync(context);
    }

    public static void flushAsync(Context context) {
        final Context app = context.getApplicationContext();
        EXECUTOR.execute(() -> {
            if (flushSync(app)) scheduleRetry(app);
        });
    }

    /**
     * Send everything queued. Blocking; never call on the main thread.
     * @return true when a temporary failure (offline, 5xx, 429) left items queued.
     */
    public static boolean flushSync(Context context) {
        synchronized (FLUSH_LOCK) {
            SharedPreferences p = prefs(context);
            JSONArray snapshot;
            synchronized (QUEUE_LOCK) {
                try {
                    snapshot = new JSONArray(p.getString(KEY_QUEUE, "[]"));
                } catch (Exception e) {
                    p.edit().putString(KEY_QUEUE, "[]").apply();
                    return false;
                }
            }
            for (int i = 0; i < snapshot.length(); i++) {
                String token = p.getString(KEY_TOKEN, "");
                String baseUrl = p.getString(KEY_BASE_URL, "");
                if (token.isEmpty() || baseUrl.isEmpty()) return false;

                JSONObject item = snapshot.optJSONObject(i);
                if (item == null) continue;
                String qid = item.optString("qid", "");
                try {
                    JSONObject body = new JSONObject();
                    body.put("action", "record");
                    body.put("notification", item);
                    body.put("caps", new JSONArray().put("suggestions"));
                    HttpResult res = post(baseUrl + "/api/bank-notification", token, body);

                    if (res.status == 200) {
                        removeFromQueue(context, qid);
                        JSONObject json = res.json();
                        if (json != null && json.optBoolean("recorded", false)) {
                            JSONObject tx = json.optJSONObject("transaction");
                            if (tx != null) {
                                JSONObject usage = json.optJSONObject("usage");
                                if (usage != null) tx.put("usage", usage);
                                showRecordedNotification(context, tx);
                                broadcastRecorded(context, tx);
                            }
                        } else if (json != null && json.optBoolean("suggested", false)) {
                            JSONObject suggestion = json.optJSONObject("suggestion");
                            if (suggestion != null) {
                                JSONObject usage = json.optJSONObject("usage");
                                if (usage != null) suggestion.put("usage", usage);
                                showSuggestionNotification(context, suggestion);
                                JSONObject payload = new JSONObject();
                                payload.put("suggested", true);
                                payload.put("suggestion", suggestion);
                                broadcastRecorded(context, payload);
                            }
                        }
                    } else if (res.status == 401) {
                        // Token revoked / account switched: keep the items, the app
                        // asks for a new token next time it is opened.
                        Log.w(TAG, "Device token rejected; waiting for the app to re-register");
                        clear(context);
                        return false;
                    } else if (res.status == 400 || res.status == 413 || res.status == 422) {
                        removeFromQueue(context, qid); // malformed, would never succeed
                    } else {
                        return true; // 429 / 5xx
                    }
                } catch (Exception e) {
                    Log.w(TAG, "Ingest request failed (will retry): " + e.getMessage());
                    return true;
                }
            }
            return false;
        }
    }

    public static void scheduleRetry(Context context) {
        try {
            OneTimeWorkRequest request = new OneTimeWorkRequest.Builder(BankNotificationIngestWorker.class)
                .setConstraints(new Constraints.Builder().setRequiredNetworkType(NetworkType.CONNECTED).build())
                .setBackoffCriteria(BackoffPolicy.EXPONENTIAL, 1, TimeUnit.MINUTES)
                .build();
            WorkManager.getInstance(context).enqueueUniqueWork(WORK_NAME, ExistingWorkPolicy.KEEP, request);
        } catch (Exception e) {
            Log.e(TAG, "Failed to schedule retry", e);
        }
    }

    /** Mark an auto-recorded expense personal (false) or shared (true) for Settle-Up. Blocking. */
    public static boolean setSplit(Context context, String transactionId, boolean split) {
        SharedPreferences p = prefs(context);
        String token = p.getString(KEY_TOKEN, "");
        String baseUrl = p.getString(KEY_BASE_URL, "");
        if (token.isEmpty() || baseUrl.isEmpty() || transactionId == null || transactionId.isEmpty()) return false;
        try {
            JSONObject body = new JSONObject();
            body.put("action", "split");
            body.put("transactionId", transactionId);
            body.put("split", split);
            HttpResult res = post(baseUrl + "/api/bank-notification", token, body);
            JSONObject json = res.json();
            boolean ok = res.status == 200 && json != null && json.optBoolean("updated", false);
            if (ok) {
                JSONObject payload = new JSONObject();
                payload.put("id", transactionId);
                payload.put("splitChanged", true);
                payload.put("split", split);
                broadcastRecorded(context, payload);
            }
            return ok;
        } catch (Exception e) {
            Log.w(TAG, "Split update failed: " + e.getMessage());
            return false;
        }
    }

    /**
     * "Ήταν έξοδο": turn an ATM withdrawal recorded as a transfer to Cash into
     * an expense. Returns the updated transaction, or null. Blocking.
     */
    public static JSONObject asExpense(Context context, String transactionId) {
        SharedPreferences p = prefs(context);
        String token = p.getString(KEY_TOKEN, "");
        String baseUrl = p.getString(KEY_BASE_URL, "");
        if (token.isEmpty() || baseUrl.isEmpty() || transactionId == null || transactionId.isEmpty()) return null;
        try {
            JSONObject body = new JSONObject();
            body.put("action", "as_expense");
            body.put("transactionId", transactionId);
            HttpResult res = post(baseUrl + "/api/bank-notification", token, body);
            JSONObject json = res.json();
            if (res.status != 200 || json == null || !json.optBoolean("converted", false)) return null;
            JSONObject tx = json.optJSONObject("transaction");
            JSONObject payload = new JSONObject();
            payload.put("id", transactionId);
            payload.put("splitChanged", true);
            broadcastRecorded(context, payload);
            return tx;
        } catch (Exception e) {
            Log.w(TAG, "As-expense failed: " + e.getMessage());
            return null;
        }
    }

    /** Undo an auto-recorded transaction (moves it to the app's trash). Blocking. */
    public static boolean undo(Context context, String transactionId) {
        SharedPreferences p = prefs(context);
        String token = p.getString(KEY_TOKEN, "");
        String baseUrl = p.getString(KEY_BASE_URL, "");
        if (token.isEmpty() || baseUrl.isEmpty() || transactionId == null || transactionId.isEmpty()) return false;
        try {
            JSONObject body = new JSONObject();
            body.put("action", "undo");
            body.put("transactionId", transactionId);
            HttpResult res = post(baseUrl + "/api/bank-notification", token, body);
            JSONObject json = res.json();
            boolean ok = res.status == 200 && json != null && json.optBoolean("undone", false);
            if (ok) {
                JSONObject payload = new JSONObject();
                payload.put("id", transactionId);
                payload.put("undone", true);
                broadcastRecorded(context, payload);
            }
            return ok;
        } catch (Exception e) {
            Log.w(TAG, "Undo failed: " + e.getMessage());
            return false;
        }
    }

    /**
     * "Καταχώριση" of a suggestion: the server adds the transaction.
     * @return the transaction, or null when it could not be added. Blocking.
     */
    public static JSONObject acceptSuggestion(Context context, String suggestionId) {
        SharedPreferences p = prefs(context);
        String token = p.getString(KEY_TOKEN, "");
        String baseUrl = p.getString(KEY_BASE_URL, "");
        if (token.isEmpty() || baseUrl.isEmpty() || suggestionId == null || suggestionId.isEmpty()) return null;
        try {
            JSONObject body = new JSONObject();
            body.put("action", "accept");
            body.put("suggestionId", suggestionId);
            HttpResult res = post(baseUrl + "/api/bank-notification", token, body);
            JSONObject json = res.json();
            if (res.status != 200 || json == null || !json.optBoolean("accepted", false)) return null;
            JSONObject tx = json.optJSONObject("transaction");
            if (tx != null) broadcastRecorded(context, tx);
            return tx;
        } catch (Exception e) {
            Log.w(TAG, "Accept failed: " + e.getMessage());
            return null;
        }
    }

    /** "Απόρριψη" of a suggestion. Blocking. */
    public static boolean dismissSuggestion(Context context, String suggestionId) {
        SharedPreferences p = prefs(context);
        String token = p.getString(KEY_TOKEN, "");
        String baseUrl = p.getString(KEY_BASE_URL, "");
        if (token.isEmpty() || baseUrl.isEmpty() || suggestionId == null || suggestionId.isEmpty()) return false;
        try {
            JSONObject body = new JSONObject();
            body.put("action", "dismiss");
            body.put("suggestionId", suggestionId);
            HttpResult res = post(baseUrl + "/api/bank-notification", token, body);
            JSONObject json = res.json();
            boolean ok = res.status == 200 && json != null && json.optBoolean("dismissed", false);
            if (ok) {
                JSONObject payload = new JSONObject();
                payload.put("suggestionDismissed", true);
                payload.put("id", suggestionId);
                broadcastRecorded(context, payload);
            }
            return ok;
        } catch (Exception e) {
            Log.w(TAG, "Dismiss failed: " + e.getMessage());
            return false;
        }
    }

    // ---------------------------------------------------------------------

    private static JSONArray trim(JSONArray queue) {
        if (queue.length() <= MAX_QUEUE) return queue;
        JSONArray out = new JSONArray();
        for (int i = queue.length() - MAX_QUEUE; i < queue.length(); i++) out.put(queue.opt(i));
        return out;
    }

    private static void removeFromQueue(Context context, String qid) {
        synchronized (QUEUE_LOCK) {
            try {
                SharedPreferences p = prefs(context);
                JSONArray queue = new JSONArray(p.getString(KEY_QUEUE, "[]"));
                JSONArray out = new JSONArray();
                for (int i = 0; i < queue.length(); i++) {
                    JSONObject item = queue.optJSONObject(i);
                    if (item != null && qid.equals(item.optString("qid", ""))) continue;
                    out.put(item);
                }
                p.edit().putString(KEY_QUEUE, out.toString()).commit();
            } catch (Exception e) {
                Log.e(TAG, "Failed to update queue", e);
            }
        }
    }

    private static final class HttpResult {
        final int status;
        final String body;
        HttpResult(int status, String body) { this.status = status; this.body = body; }
        JSONObject json() {
            try { return new JSONObject(body); } catch (Exception e) { return null; }
        }
    }

    private static HttpResult post(String url, String token, JSONObject body) throws Exception {
        HttpURLConnection conn = (HttpURLConnection) new URL(url).openConnection();
        try {
            conn.setRequestMethod("POST");
            conn.setConnectTimeout(15000);
            conn.setReadTimeout(20000);
            conn.setDoOutput(true);
            conn.setRequestProperty("Content-Type", "application/json");
            conn.setRequestProperty("Authorization", "Device " + token);
            byte[] bytes = body.toString().getBytes(StandardCharsets.UTF_8);
            try (OutputStream os = conn.getOutputStream()) {
                os.write(bytes);
            }
            int status = conn.getResponseCode();
            InputStream is = status >= 400 ? conn.getErrorStream() : conn.getInputStream();
            String text = "";
            if (is != null) {
                try (InputStream in = is; ByteArrayOutputStream out = new ByteArrayOutputStream()) {
                    byte[] buf = new byte[4096];
                    int n;
                    while ((n = in.read(buf)) != -1) out.write(buf, 0, n);
                    text = out.toString("UTF-8");
                }
            }
            return new HttpResult(status, text);
        } finally {
            conn.disconnect();
        }
    }

    private static void broadcastRecorded(Context context, JSONObject payload) {
        try {
            Intent intent = new Intent(ACTION_RECORDED);
            intent.setPackage(context.getPackageName());
            intent.putExtra(EXTRA_RECORDED_PAYLOAD, payload.toString());
            context.sendBroadcast(intent);
        } catch (Exception ignored) {}
    }

    static String formatAmount(JSONObject tx) {
        double amount = Math.abs(tx.optDouble("amount", 0));
        String type = tx.optString("type");
        String sign = "income".equals(type) ? "+" : ("transfer".equals(type) ? "" : "−");
        String currency = tx.optString("currency", "EUR");
        String unit = (currency.isEmpty() || "EUR".equalsIgnoreCase(currency)) ? "€" : currency.toUpperCase(Locale.ROOT);
        return sign + String.format(Locale.GERMANY, "%.2f", amount) + " " + unit;
    }

    // Same look as the app's other notifications: dark accent, the real logo as
    // the large icon (the status-bar icon is the logo's white silhouette).
    static final int BRAND_COLOR = Color.parseColor("#0F1219");

    static Bitmap largeIcon(Context context) {
        try {
            int res = context.getResources().getIdentifier("ic_notification_large", "drawable", context.getPackageName());
            return res != 0 ? BitmapFactory.decodeResource(context.getResources(), res) : null;
        } catch (Exception e) {
            return null;
        }
    }

    static int smallIcon(Context context) {
        int res = context.getResources().getIdentifier("ic_stat_icon_config_sample", "drawable", context.getPackageName());
        return res != 0 ? res : context.getApplicationInfo().icon;
    }

    static void ensureRecordedChannel(Context context) {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            NotificationManager nm = (NotificationManager) context.getSystemService(Context.NOTIFICATION_SERVICE);
            if (nm != null && nm.getNotificationChannel(RECORDED_CHANNEL_ID) == null) {
                NotificationChannel channel = new NotificationChannel(
                    RECORDED_CHANNEL_ID,
                    "Αυτόματες καταγραφές τραπεζών",
                    NotificationManager.IMPORTANCE_LOW
                );
                channel.setDescription("Επιβεβαίωση κινήσεων που καταγράφηκαν αυτόματα από ειδοποιήσεις τραπεζών");
                channel.setShowBadge(false);
                nm.createNotificationChannel(channel);
            }
        }
    }

    static void showRecordedNotification(Context context, JSONObject tx) {
        try {
            ensureRecordedChannel(context);
            String txId = tx.optString("id", "");
            int notifId = (txId.isEmpty() ? String.valueOf(System.nanoTime()) : txId).hashCode() & 0x7fffffff;

            int flags = PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE;

            Intent open = new Intent(context, MainActivity.class);
            open.setFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP | Intent.FLAG_ACTIVITY_CLEAR_TOP);
            open.putExtra("from_notification", true);
            open.putExtra("notification_type", "bank_transaction_recorded");
            PendingIntent openPi = PendingIntent.getActivity(context, notifId, open, flags);

            Intent undo = new Intent(context, BankNotificationUndoReceiver.class);
            undo.putExtra(BankNotificationUndoReceiver.EXTRA_TRANSACTION_ID, txId);
            undo.putExtra(BankNotificationUndoReceiver.EXTRA_NOTIFICATION_ID, notifId);
            PendingIntent undoPi = PendingIntent.getBroadcast(context, notifId, undo, flags);

            String note = tx.optString("note", "");
            String account = tx.optString("account_from", "");
            String category = tx.optString("category", "");
            String line = formatAmount(tx) + (note.isEmpty() ? "" : " · " + note);
            // shared: true / false for family members (Settle-Up), absent otherwise.
            boolean hasSplit = tx.has("shared") && !tx.isNull("shared");
            boolean shared = tx.optBoolean("shared", true);
            String details = line
                + (category.isEmpty() ? "" : "\nΚατηγορία: " + category)
                + (account.isEmpty() ? "" : "\nΛογαριασμός: " + account)
                + (hasSplit ? (shared ? "\nΚοινό έξοδο · μετράει στο «Ποιος χρωστάει»" : "\nΠροσωπικό · δεν μετράει στο «Ποιος χρωστάει»") : "")
                + usageLine(tx.optJSONObject("usage"));

            NotificationCompat.Builder builder = new NotificationCompat.Builder(context, RECORDED_CHANNEL_ID)
                .setSmallIcon(smallIcon(context))
                .setContentTitle("✓ Καταγράφηκε αυτόματα")
                .setContentText(line)
                .setStyle(new NotificationCompat.BigTextStyle().bigText(details))
                .setPriority(NotificationCompat.PRIORITY_LOW)
                .setCategory(NotificationCompat.CATEGORY_STATUS)
                .setColor(BRAND_COLOR)
                .setAutoCancel(true)
                .setOnlyAlertOnce(true)
                .setContentIntent(openPi);
            Bitmap logo = largeIcon(context);
            if (logo != null) builder.setLargeIcon(logo);
            if (!txId.isEmpty() && hasSplit) {
                Intent toggle = new Intent(context, BankNotificationSplitReceiver.class);
                toggle.putExtra(BankNotificationSplitReceiver.EXTRA_TRANSACTION, tx.toString());
                toggle.putExtra(BankNotificationSplitReceiver.EXTRA_SPLIT, !shared);
                PendingIntent togglePi = PendingIntent.getBroadcast(context, notifId ^ 0x5a5a5a5a, toggle, flags);
                builder.addAction(0, shared ? "Προσωπικό" : "Κοινό", togglePi);
            }
            // ATM withdrawal recorded as a transfer to Cash: one tap makes it an expense.
            if (!txId.isEmpty() && "transfer".equals(tx.optString("type"))) {
                Intent asExpense = new Intent(context, BankNotificationExpenseReceiver.class);
                asExpense.putExtra(BankNotificationExpenseReceiver.EXTRA_TRANSACTION, tx.toString());
                PendingIntent asExpensePi = PendingIntent.getBroadcast(context, notifId ^ 0x3c3c3c3c, asExpense, flags);
                builder.addAction(0, "Ήταν έξοδο", asExpensePi);
            }
            if (!txId.isEmpty()) {
                builder.addAction(0, "Αναίρεση", undoPi);
            }
            NotificationManagerCompat.from(context).notify(notifId, builder.build());
        } catch (SecurityException se) {
            Log.w(TAG, "POST_NOTIFICATIONS not granted; transaction recorded silently");
        } catch (Exception e) {
            Log.e(TAG, "Failed to show recorded notification", e);
        }
    }

    /** Free households only, from the 25th of the month's 30: "25 από 30 δωρεάν…". */
    static String usageLine(JSONObject usage) {
        if (usage == null || usage.optBoolean("unlimited", false)) return "";
        int count = usage.optInt("count", 0);
        int limit = usage.optInt("limit", 30);
        if (limit <= 0 || count < limit - 5) return "";
        return "\n" + Math.min(count, limit) + " από " + limit + " δωρεάν αυτόματες αυτόν τον μήνα";
    }

    static int suggestionNotificationId(String suggestionId) {
        return ("suggestion:" + suggestionId).hashCode() & 0x7fffffff;
    }

    /** Opens the app on the waiting payments ("AUTO_RECORD_PENDING") or on PRO ("AUTO_RECORD_PRO"). */
    static PendingIntent openAppIntent(Context context, String quickAction, int requestCode) {
        Intent open = new Intent(context, MainActivity.class);
        open.setFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP | Intent.FLAG_ACTIVITY_CLEAR_TOP);
        open.putExtra("from_notification", true);
        open.putExtra("notification_type", "auto_record_suggestion");
        open.putExtra(QuickAddNotificationPlugin.EXTRA_QUICK_ACTION, quickAction);
        return PendingIntent.getActivity(context, requestCode, open, PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
    }

    /**
     * "⏳ Περιμένει επιβεβαίωση": a payment past the free monthly allowance,
     * with "Καταχώριση", "Απόρριψη" and "Δες το PRO".
     */
    static void showSuggestionNotification(Context context, JSONObject suggestion) {
        try {
            ensureRecordedChannel(context);
            String id = suggestion.optString("id", "");
            if (id.isEmpty()) return;
            int notifId = suggestionNotificationId(id);
            int flags = PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE;

            Intent accept = new Intent(context, BankNotificationSuggestionReceiver.class);
            accept.putExtra(BankNotificationSuggestionReceiver.EXTRA_SUGGESTION_ID, id);
            accept.putExtra(BankNotificationSuggestionReceiver.EXTRA_ACCEPT, true);
            PendingIntent acceptPi = PendingIntent.getBroadcast(context, notifId, accept, flags);

            Intent dismiss = new Intent(context, BankNotificationSuggestionReceiver.class);
            dismiss.putExtra(BankNotificationSuggestionReceiver.EXTRA_SUGGESTION_ID, id);
            dismiss.putExtra(BankNotificationSuggestionReceiver.EXTRA_ACCEPT, false);
            PendingIntent dismissPi = PendingIntent.getBroadcast(context, notifId ^ 0x11111111, dismiss, flags);

            String note = suggestion.optString("note", "");
            String category = suggestion.optString("category", "");
            String account = suggestion.optString("account_from", "");
            String line = formatAmount(suggestion) + (note.isEmpty() ? "" : " · " + note);
            JSONObject usage = suggestion.optJSONObject("usage");
            int limit = usage != null ? usage.optInt("limit", 30) : 30;
            String details = line
                + ((category.isEmpty() && account.isEmpty()) ? "" : "\n" + category + (category.isEmpty() || account.isEmpty() ? "" : " · ") + account)
                + "\nΧρησιμοποιήσατε τις " + limit + " δωρεάν αυτόματες καταγραφές του μήνα. Πατήστε Καταχώριση για να μπει.";

            NotificationCompat.Builder builder = new NotificationCompat.Builder(context, RECORDED_CHANNEL_ID)
                .setSmallIcon(smallIcon(context))
                .setContentTitle("⏳ Περιμένει επιβεβαίωση")
                .setContentText(line)
                .setStyle(new NotificationCompat.BigTextStyle().bigText(details))
                .setPriority(NotificationCompat.PRIORITY_LOW)
                .setCategory(NotificationCompat.CATEGORY_STATUS)
                .setColor(BRAND_COLOR)
                .setAutoCancel(true)
                .setOnlyAlertOnce(true)
                .setContentIntent(openAppIntent(context, "AUTO_RECORD_PENDING", notifId ^ 0x22222222))
                .addAction(0, "✓ Καταχώριση", acceptPi)
                .addAction(0, "Απόρριψη", dismissPi)
                .addAction(0, "Δες το PRO", openAppIntent(context, "AUTO_RECORD_PRO", notifId ^ 0x33333333));
            Bitmap logo = largeIcon(context);
            if (logo != null) builder.setLargeIcon(logo);
            NotificationManagerCompat.from(context).notify(notifId, builder.build());
        } catch (SecurityException se) {
            Log.w(TAG, "POST_NOTIFICATIONS not granted; suggestion waits in the app");
        } catch (Exception e) {
            Log.e(TAG, "Failed to show suggestion notification", e);
        }
    }
}
