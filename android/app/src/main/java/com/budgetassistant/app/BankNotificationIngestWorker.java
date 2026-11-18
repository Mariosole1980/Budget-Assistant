package com.budgetassistant.app;

import android.content.Context;
import androidx.annotation.NonNull;
import androidx.work.Worker;
import androidx.work.WorkerParameters;

/**
 * Retries sending captured bank notifications once the phone is online again
 * (scheduled by BankNotificationIngest when a send failed temporarily).
 */
public class BankNotificationIngestWorker extends Worker {

    public BankNotificationIngestWorker(@NonNull Context context, @NonNull WorkerParameters params) {
        super(context, params);
    }

    @NonNull
    @Override
    public Result doWork() {
        Context context = getApplicationContext();
        if (!BankNotificationIngest.isConfigured(context)) return Result.success();
        boolean temporaryFailure = BankNotificationIngest.flushSync(context);
        if (temporaryFailure && getRunAttemptCount() < 20) return Result.retry();
        return Result.success();
    }
}
