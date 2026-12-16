// Google Play auto-renewing subscriptions (server side).
//
//   ai_plus_monthly  AI Plus, monthly   → profiles.ai_plus_until
//   pro_yearly       PRO, yearly        → profiles.pro_until (+ pro_plan 'yearly')
//   entitlement  the column holds the subscription's current expiry
//   tokens   public.play_subscriptions (service role only): which purchase token
//            belongs to which user, so renewals can be re-checked and a token
//            cannot be reused by another account.
//
// Renewal: Play keeps the same purchase token while the subscription renews, so
// re-verifying it returns the new expiry. The app calls action 'refresh_ai_plus'
// on start when ai_plus_until is close to (or past) its end.

export const AI_PLUS_PRODUCT_ID = 'ai_plus_monthly';
export const PRO_YEARLY_PRODUCT_ID = 'pro_yearly';

// Which profile column each subscription product keeps up to date.
export const SUBSCRIPTION_PRODUCTS = Object.freeze({
  [AI_PLUS_PRODUCT_ID]: { column: 'ai_plus_until', label: 'AI Plus' },
  [PRO_YEARLY_PRODUCT_ID]: { column: 'pro_until', label: 'PRO', plan: 'yearly' }
});

export function isSubscriptionProduct(productId) {
  return Object.prototype.hasOwnProperty.call(SUBSCRIPTION_PRODUCTS, productId);
}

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
    entitled,
    // License testers buy for free; see testPurchaseAllowed().
    test: !!(data && data.testPurchase)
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

/** The user's most recent stored token for a product (latest expiry), or null. */
export async function latestToken(db, userId, productId = AI_PLUS_PRODUCT_ID) {
  const res = await fetch(
    `${db.supabaseUrl}/rest/v1/play_subscriptions?user_id=eq.${encodeURIComponent(userId)}&product_id=eq.${encodeURIComponent(productId)}&select=purchase_token,product_id&order=expiry_time.desc.nullslast&limit=1`,
    { headers: sbHeaders(db.serviceRoleKey) }
  );
  if (!res.ok) return null;
  const rows = await res.json();
  return Array.isArray(rows) && rows[0] ? rows[0] : null;
}

/** Sets a subscription column on the profile (null clears it). Service role only. */
export async function setUntil(db, userId, column, untilIso) {
  const res = await fetch(`${db.supabaseUrl}/rest/v1/profiles?id=eq.${encodeURIComponent(userId)}`, {
    method: 'PATCH',
    headers: sbHeaders(db.serviceRoleKey, { 'Content-Type': 'application/json', Prefer: 'return=minimal' }),
    body: JSON.stringify({ [column]: untilIso })
  });
  if (!res.ok) throw new Error(`profile update failed (${res.status})`);
}

/** Sets profiles.ai_plus_until (null clears it). Service role only. */
export async function setAiPlusUntil(db, userId, untilIso) {
  return setUntil(db, userId, 'ai_plus_until', untilIso);
}

/** Records the plan a user bought, without overwriting a one-time plan. */
export async function setProPlan(db, userId, plan) {
  const keep = plan === 'yearly' ? '&or=(pro_plan.is.null,pro_plan.eq.yearly)' : '';
  const res = await fetch(`${db.supabaseUrl}/rest/v1/profiles?id=eq.${encodeURIComponent(userId)}${keep}`, {
    method: 'PATCH',
    headers: sbHeaders(db.serviceRoleKey, { 'Content-Type': 'application/json', Prefer: 'return=minimal' }),
    body: JSON.stringify({ pro_plan: plan })
  });
  return res.ok;
}

/**
 * Verify a new subscription purchase for userId: the token must be a valid
 * subscription of productId and not belong to another account. Grants until
 * expiry. Returns { ok, <column>, state, error? }.
 */
// Play Console license testers get every purchase for free. Only the owner's
// own accounts may turn such a purchase into PRO / AI Plus (to test the flow);
// anyone else on the list must not get paid features or a Founders place free.
export const TEST_PURCHASE_OWNERS = ['marios.ko@hotmail.com'];

export function testPurchaseAllowed(email) {
  return TEST_PURCHASE_OWNERS.includes(String(email || '').trim().toLowerCase());
}

export const TEST_PURCHASE_ERROR = 'TEST_PURCHASE: test purchases from license testers do not unlock paid features.';

export async function activateSubscription({ db, accessToken, packageName, userId, purchaseToken, productId, allowTest = false }) {
  const cfg = SUBSCRIPTION_PRODUCTS[productId];
  if (!cfg) return { ok: false, status: 400, error: 'Unknown subscription.' };
  const owner = await tokenOwner(db, purchaseToken);
  if (owner && owner !== userId) return { ok: false, status: 409, error: 'This subscription belongs to another account.' };
  const info = await fetchSubscription(accessToken, packageName, purchaseToken);
  if (info.productId && info.productId !== productId) return { ok: false, status: 400, error: `Not a ${cfg.label} subscription.` };
  if (info.test && !allowTest) return { ok: false, status: 403, error: TEST_PURCHASE_ERROR };
  await saveToken(db, userId, purchaseToken, Object.assign({}, info, { productId }));
  if (!info.acknowledged && info.entitled) {
    await acknowledgeSubscription(accessToken, packageName, productId, purchaseToken).catch(() => false);
  }
  const until = info.entitled ? info.expiryTime : null;
  await setUntil(db, userId, cfg.column, until);
  if (cfg.plan && info.entitled) await setProPlan(db, userId, cfg.plan).catch(() => false);
  return { ok: info.entitled, [cfg.column]: until, state: info.state, error: info.entitled ? null : `Subscription is ${info.state}` };
}

/** Re-check the user's stored subscription of productId (renewal, cancellation, refund). */
export async function refreshSubscription({ db, accessToken, packageName, userId, productId, allowTest = false }) {
  const cfg = SUBSCRIPTION_PRODUCTS[productId];
  if (!cfg) return { ok: false, status: 400, error: 'Unknown subscription.' };
  const row = await latestToken(db, userId, productId);
  if (!row) return { ok: true, [cfg.column]: null, state: 'NONE' };
  const info = await fetchSubscription(accessToken, packageName, row.purchase_token);
  await saveToken(db, userId, row.purchase_token, Object.assign({}, info, { productId }));
  const until = info.entitled && (!info.test || allowTest) ? info.expiryTime : null;
  await setUntil(db, userId, cfg.column, until);
  return { ok: true, [cfg.column]: until, state: info.state };
}

export async function activateAiPlus(args) {
  return activateSubscription(Object.assign({}, args, { productId: AI_PLUS_PRODUCT_ID }));
}

export async function refreshAiPlus(args) {
  return refreshSubscription(Object.assign({}, args, { productId: AI_PLUS_PRODUCT_ID }));
}
