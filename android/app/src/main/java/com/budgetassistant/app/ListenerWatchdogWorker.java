package com.budgetassistant.app;

import android.content.Context;
import android.content.SharedPreferences;
import android.util.Log;
import androidx.annotation.NonNull;
import androidx.work.ExistingPeriodicWorkPolicy;
import androidx.work.PeriodicWorkRequest;
import androidx.work.WorkManager;
import androidx.work.Worker;
import androidx.work.WorkerParameters;
import java.util.concurrent.TimeUnit;

/**
 * Every 15 minutes: if automatic recording is on but the notification listener
 * is not running, bring it back (BankNotificationListenerService.recover).
 *
 * Seen on Samsung (Nov 2026): the system kept a stale "bound" record for the
 * listener while its process was frozen/killed and never restarted it, so bank
 * notifications went unread for days, even with the app open.
 */
public class ListenerWatchdogWorker extends Worker {

    private static final String TAG = "BA-ListenerWatchdog";
    private static final String WORK_NAME = "ba_listener_watchdog";

    public ListenerWatchdogWorker(@NonNull Context context, @NonNull WorkerParameters params) {
        super(context, params);
    }

    public static void schedule(Context context) {
        try {
            PeriodicWorkRequest request = new PeriodicWorkRequest.Builder(ListenerWatchdogWorker.class, 15, TimeUnit.MINUTES).build();
            WorkManager.getInstance(context).enqueueUniquePeriodicWork(WORK_NAME, ExistingPeriodicWorkPolicy.KEEP, request);
        } catch (Exception e) {
            Log.w(TAG, "schedule failed", e);
        }
    }

    public static void cancel(Context context) {
        try {
            WorkManager.getInstance(context).cancelUniqueWork(WORK_NAME);
        } catch (Exception ignored) { }
    }

    @NonNull
    @Override
    public Result doWork() {
        Context context = getApplicationContext();
        SharedPreferences prefs = context.getSharedPreferences(BankNotificationListenerService.PREFS_NAME, Context.MODE_PRIVATE);
        if (!prefs.getBoolean(BankNotificationListenerService.KEY_ENABLED, true)) return Result.success();
        // The process may have just been started for this job: give a live
        // binding a moment to reconnect before treating the listener as dead.
        if (!BankNotificationListenerService.isConnected()) {
            try { Thread.sleep(4000); } catch (InterruptedException ignored) { }
        }
        if (!BankNotificationListenerService.isConnected()) {
            boolean acted = BankNotificationListenerService.recover(context, false);
            Log.w(TAG, "listener not running; recover " + (acted ? "requested" : "skipped (no access)"));
        }
        return Result.success();
    }
}
