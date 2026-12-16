// One-time Play products: names for the owner's alerts, and acknowledgement.

const PLAY_API_BASE = 'https://androidpublisher.googleapis.com/androidpublisher/v3';

// What the owner's alerts call each product.
export const PRODUCT_LABELS = Object.freeze({
    premium_lifetime: 'Founders 14,99 €',
    pro_lifetime: 'PRO για πάντα 34,99 €',
    pro_yearly: 'PRO ετήσιο 12,99 €',
    ai_plus_monthly: 'AI Plus 1,99 €/μήνα'
});

// Acknowledge a one-time purchase. Google refunds and revokes a purchase that
// is not acknowledged within 3 days, so the server does it as soon as PRO is
// granted (the app no longer acknowledges before the server has granted).
export async function acknowledgeProduct(accessToken, packageName, productId, purchaseToken) {
    const url = `${PLAY_API_BASE}/applications/${encodeURIComponent(packageName)}/purchases/products/${encodeURIComponent(productId)}/tokens/${encodeURIComponent(purchaseToken)}:acknowledge`;
    const res = await fetch(url, {
        method: 'POST',
        headers: { 'Authorization': `Bearer ${accessToken}`, 'Content-Type': 'application/json' },
        body: '{}'
    });
    return res.ok;
}

