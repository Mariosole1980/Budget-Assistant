// AI Plus — Google Play auto-renewing subscription (server side).
//
//   product  ai_plus_monthly (one base plan, monthly, auto-renewing)
//   entitlement  profiles.ai_plus_until = the subscription's current expiry
//   tokens   public.play_subscriptions (service role only): which purchase token
//            belongs to which user, so renewals can be re-checked and a token
//            cannot be reused by another account.
//
// Renewal: Play keeps the same purchase token while the subscription renews, so
// re-verifying it returns the new expiry. The app calls action 'refresh_ai_plus'
// on start when ai_plus_until is close to (or past) its end.

export const AI_PLUS_PRODUCT_ID = 'ai_plus_monthly';

const PLAY_API_BASE = 'https://androidpublisher.googleapis.com/androidpublisher/v3';

// subscriptionsv2 states that still give access until expiryTime.
const ENTITLED_STATES = new Set([
  'SUBSCRIPTION_STATE_ACTIVE',
  'SUBSCRIPTION_STATE_IN_GRACE_PERIOD',
  'SUBSCRIPTION_STATE_CANCELED' // cancelled: no renewal, but paid until expiry
]);

function sbHeaders(serviceRoleKey, extra) {
  return Object.assign({ apikey: serviceRoleKey, Authorization: `Bearer ${serviceRoleKey}` }, extra || {});
}

/**
 * Reads a subscription purchase from the Play Developer API (subscriptionsv2).
 * Returns { state, expiryTime (ISO|null), productId, acknowledged, entitled }.
 */
export async function fetchSubscription(accessToken, packageName, purchaseToken) {
  const url = `${PLAY_API_BASE}/applications/${encodeURIComponent(packageName)}/purchases/subscriptionsv2/tokens/${encodeURIComponent(purchaseToken)}`;
  const res = await fetch(url, { headers: { Authorization: `Bearer ${accessToken}` } });
  if (!res.ok) {
    const text = await res.text().catch(() => '');
    throw new Error(`Google Play API ${res.status}: ${(text || 'no details').slice(0, 300)}`);
  }
  const data = await res.json();
  return interpretSubscription(data);
}

/** Pure: Play subscriptionsv2 response → what the app needs. */
export function interpretSubscription(data, now = Date.now()) {
  const items = Array.isArray(data && data.lineItems) ? data.lineItems : [];
  // The latest expiry across line items (there is one for a single base plan).
  let expiry = null, productId = null;
  for (const li of items) {
    const t = li && li.expiryTime ? Date.parse(li.expiryTime) : NaN;
    if (!isNaN(t) && (expiry === null || t > expiry)) { expiry = t; productId = li.productId || null; }
  }
  const state = (data && data.subscriptionState) || 'SUBSCRIPTION_STATE_UNSPECIFIED';
  const entitled = ENTITLED_STATES.has(state) && expiry !== null && expiry > now;
  return {
    state,
    productId,
    expiryTime: expiry !== null ? new Date(expiry).toISOString() : null,
    acknowledged: (data && data.acknowledgementState) === 'ACKNOWLEDGEMENT_STATE_ACKNOWLEDGED',
    entitled
  };
}

/** Acknowledge a subscription purchase (Play refunds unacknowledged ones after 3 days). */
export async function acknowledgeSubscription(accessToken, packageName, productId, purchaseToken) {
  const url = `${PLAY_API_BASE}/applications/${encodeURIComponent(packageName)}/purchases/subscriptions/${encodeURIComponent(productId)}/tokens/${encodeURIComponent(purchaseToken)}:acknowledge`;
  const res = await fetch(url, {
    method: 'POST',
    headers: { Authorization: `Bearer ${accessToken}`, 'Content-Type': 'application/json' },
    body: '{}'
  });
  return res.ok;
}

/** Owner of a stored token, or null. */
export async function tokenOwner(db, purchaseToken) {
  const res = await fetch(
    `${db.supabaseUrl}/rest/v1/play_subscriptions?purchase_token=eq.${encodeURIComponent(purchaseToken)}&select=user_id&limit=1`,
    { headers: sbHeaders(db.serviceRoleKey) }
  );
  if (!res.ok) throw new Error(`play_subscriptions read failed (${res.status})`);
  const rows = await res.json();
  return Array.isArray(rows) && rows[0] ? rows[0].user_id : null;
}

export async function saveToken(db, userId, purchaseToken, info) {
  const res = await fetch(`${db.supabaseUrl}/rest/v1/play_subscriptions?on_conflict=purchase_token`, {
    method: 'POST',
    headers: sbHeaders(db.serviceRoleKey, { 'Content-Type': 'application/json', Prefer: 'resolution=merge-duplicates,return=minimal' }),
    body: JSON.stringify({
      purchase_token: purchaseToken,
      user_id: userId,
      product_id: info.productId || AI_PLUS_PRODUCT_ID,
      state: info.state,
      expiry_time: info.expiryTime,
      updated_at: new Date().toISOString()
    })
  });
  if (!res.ok) throw new Error(`play_subscriptions write failed (${res.status})`);
}

/** The user's most recent stored token (latest expiry), or null. */
export async function latestToken(db, userId) {
  const res = await fetch(
    `${db.supabaseUrl}/rest/v1/play_subscriptions?user_id=eq.${encodeURIComponent(userId)}&select=purchase_token,product_id&order=expiry_time.desc.nullslast&limit=1`,
    { headers: sbHeaders(db.serviceRoleKey) }
  );
  if (!res.ok) return null;
  const rows = await res.json();
  return Array.isArray(rows) && rows[0] ? rows[0] : null;
}

/** Sets profiles.ai_plus_until (null clears it). Service role only. */
export async function setAiPlusUntil(db, userId, untilIso) {
  const res = await fetch(`${db.supabaseUrl}/rest/v1/profiles?id=eq.${encodeURIComponent(userId)}`, {
    method: 'PATCH',
    headers: sbHeaders(db.serviceRoleKey, { 'Content-Type': 'application/json', Prefer: 'return=minimal' }),
    body: JSON.stringify({ ai_plus_until: untilIso })
  });
  if (!res.ok) throw new Error(`profile update failed (${res.status})`);
}

/**
 * Verify a new AI Plus purchase for userId: token must be a valid subscription
 * of ai_plus_monthly and not belong to another account. Grants until expiry.
 * Returns { ok, ai_plus_until, error? }.
 */
export async function activateAiPlus({ db, accessToken, packageName, userId, purchaseToken }) {
  const owner = await tokenOwner(db, purchaseToken);
  if (owner && owner !== userId) return { ok: false, status: 409, error: 'This subscription belongs to another account.' };
  const info = await fetchSubscription(accessToken, packageName, purchaseToken);
  if (info.productId && info.productId !== AI_PLUS_PRODUCT_ID) return { ok: false, status: 400, error: 'Not an AI Plus subscription.' };
  await saveToken(db, userId, purchaseToken, info);
  if (!info.acknowledged && info.entitled) {
    await acknowledgeSubscription(accessToken, packageName, AI_PLUS_PRODUCT_ID, purchaseToken).catch(() => false);
  }
  await setAiPlusUntil(db, userId, info.entitled ? info.expiryTime : null);
  return { ok: info.entitled, ai_plus_until: info.entitled ? info.expiryTime : null, state: info.state, error: info.entitled ? null : `Subscription is ${info.state}` };
}

/** Re-check the user's stored subscription (renewal, cancellation, refund). */
export async function refreshAiPlus({ db, accessToken, packageName, userId }) {
  const row = await latestToken(db, userId);
  if (!row) return { ok: true, ai_plus_until: null, state: 'NONE' };
  const info = await fetchSubscription(accessToken, packageName, row.purchase_token);
  await saveToken(db, userId, row.purchase_token, info);
  await setAiPlusUntil(db, userId, info.entitled ? info.expiryTime : null);
  return { ok: true, ai_plus_until: info.entitled ? info.expiryTime : null, state: info.state };
}
