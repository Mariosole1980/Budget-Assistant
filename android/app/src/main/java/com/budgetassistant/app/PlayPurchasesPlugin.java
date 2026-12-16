package com.budgetassistant.app;

import com.android.billingclient.api.BillingClient;
import com.android.billingclient.api.BillingClientStateListener;
import com.android.billingclient.api.BillingResult;
import com.android.billingclient.api.PendingPurchasesParams;
import com.android.billingclient.api.Purchase;
import com.android.billingclient.api.QueryPurchasesParams;
import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.util.List;
import java.util.concurrent.atomic.AtomicBoolean;

/**
 * Lists the purchases Google Play holds for this phone's Play account.
 *
 * The purchase sheet (capacitor-billing) reports a purchase only while the app
 * waits for it. When the payment completes later (a pending payment) or the
 * phone closes the app during payment, the app never hears of it and the
 * customer pays without getting PRO. At start the app asks Google Play here
 * and sends any purchase that is not yet acknowledged to the server, which
 * grants PRO and acknowledges it (Google refunds unacknowledged ones in 3 days).
 */
@CapacitorPlugin(name = "PlayPurchases")
public class PlayPurchasesPlugin extends Plugin {

    @PluginMethod
    public void queryPurchases(final PluginCall call) {
        final String type = "SUBS".equals(call.getString("type", "INAPP")) ? BillingClient.ProductType.SUBS : BillingClient.ProductType.INAPP;
        final AtomicBoolean done = new AtomicBoolean(false);
        final BillingClient client = BillingClient.newBuilder(getContext())
                .setListener((result, purchases) -> { /* not used: only queries */ })
                .enablePendingPurchases(PendingPurchasesParams.newBuilder().enableOneTimeProducts().build())
                .build();

        client.startConnection(new BillingClientStateListener() {
            @Override
            public void onBillingSetupFinished(BillingResult setup) {
                if (setup.getResponseCode() != BillingClient.BillingResponseCode.OK) {
                    if (done.compareAndSet(false, true)) call.reject("Billing not available: " + setup.getDebugMessage());
                    client.endConnection();
                    return;
                }
                client.queryPurchasesAsync(
                        QueryPurchasesParams.newBuilder().setProductType(type).build(),
                        (result, purchases) -> {
                            if (!done.compareAndSet(false, true)) return;
                            if (result.getResponseCode() != BillingClient.BillingResponseCode.OK) {
                                call.reject("Query failed: " + result.getDebugMessage());
                            } else {
                                call.resolve(toJs(purchases));
                            }
                            client.endConnection();
                        });
            }

            @Override
            public void onBillingServiceDisconnected() {
                if (done.compareAndSet(false, true)) call.reject("Billing service disconnected");
            }
        });
    }

    private static JSObject toJs(List<Purchase> purchases) {
        JSArray list = new JSArray();
        if (purchases != null) {
            for (Purchase p : purchases) {
                JSObject o = new JSObject();
                o.put("purchaseToken", p.getPurchaseToken());
                o.put("orderId", p.getOrderId());
                o.put("acknowledged", p.isAcknowledged());
                o.put("purchased", p.getPurchaseState() == Purchase.PurchaseState.PURCHASED);
                o.put("pending", p.getPurchaseState() == Purchase.PurchaseState.PENDING);
                o.put("purchaseTime", p.getPurchaseTime());
                JSArray products = new JSArray();
                for (String id : p.getProducts()) products.put(id);
                o.put("products", products);
                list.put(o);
            }
        }
        JSObject ret = new JSObject();
        ret.put("purchases", list);
        return ret;
    }
}
