// POST /api/admin-play-order  { orderId, acknowledge? }
//
// Owner only. Looks up a Google Play order by its id (GPA.xxxx), shows the
// state of its purchase, and can acknowledge it so Google does not refund it
// after 3 days. For a purchase that was paid but never reached the server
// (the app was closed during payment, or the payment completed later).
import { validateRequest, corsHeadersFor, getSupabasePublicConfig } from './_security.js';
import { getServiceAccountAccessToken } from './_google_auth.js';
import { testPurchaseAllowed } from './_play_subscriptions.js';
import { acknowledgeProduct } from './_play_products.js';

const PLAY_API_BASE = 'https://androidpublisher.googleapis.com/androidpublisher/v3';
const SCOPE = 'https://www.googleapis.com/auth/androidpublisher';

export async function onRequestOptions(context) {
  const corsHeaders = corsHeadersFor(context.request, {
    'Access-Control-Allow-Methods': 'POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type, Authorization',
    'Access-Control-Max-Age': '86400'
  });
  return new Response(null, { status: 204, headers: corsHeaders || undefined });
}

export async function onRequestPost(context) {
  const { request, env } = context;
  const sec = validateRequest(request);
  if (!sec.ok) return new Response(sec.body, { status: sec.status, headers: sec.headers });
  const headers = sec.headers;
  const reply = (status, body) => new Response(JSON.stringify(body), { status, headers });

  const pub = getSupabasePublicConfig(env);
  const auth = request.headers.get('Authorization') || '';
  if (!pub || !auth.startsWith('Bearer ')) return reply(401, { error: 'unauthorized' });
  const u = await fetch(`${pub.supabaseUrl}/auth/v1/user`, { headers: { apikey: pub.supabaseKey, Authorization: auth } });
  const user = u.ok ? await u.json() : null;
  if (!user || !testPurchaseAllowed(user.email)) return reply(403, { error: 'forbidden' });

  let body = {};
  try { body = await request.json(); } catch (_) { /* empty */ }
  const orderId = String(body.orderId || '').trim();
  if (!/^GPA\.[0-9-]+(\.\.\d+)?$/.test(orderId)) return reply(400, { error: 'orderId must look like GPA.1234-5678-9012-34567' });

  const packageName = env.PLAY_PACKAGE_NAME;
  let sa;
  try { sa = JSON.parse(env.GOOGLE_SERVICE_ACCOUNT_JSON || 'null'); } catch (_) { sa = null; }
  if (!sa || !packageName) return reply(500, { error: 'Play service account not configured' });

  let accessToken;
  try { accessToken = await getServiceAccountAccessToken(sa, SCOPE); } catch (e) { return reply(200, { ok: false, step: 'google_auth', error: e.message }); }
  const g = { Authorization: `Bearer ${accessToken}` };

  const oRes = await fetch(`${PLAY_API_BASE}/applications/${encodeURIComponent(packageName)}/orders/${encodeURIComponent(orderId)}`, { headers: g });
  const oText = await oRes.text();
  if (!oRes.ok) return reply(200, { ok: false, step: 'orders.get', status: oRes.status, serviceAccount: sa.client_email, error: oText.slice(0, 500) });
  let order = {};
  try { order = JSON.parse(oText); } catch (_) { /* keep empty */ }
  const token = order.purchaseToken;
  const line = Array.isArray(order.lineItems) && order.lineItems[0] ? order.lineItems[0] : {};
  const productId = line.productId || body.productId;
  if (!token || !productId) return reply(200, { orderId, state: order.state, note: 'no purchase token or product in the order', lineItem: line });

  const pRes = await fetch(`${PLAY_API_BASE}/applications/${encodeURIComponent(packageName)}/purchases/products/${encodeURIComponent(productId)}/tokens/${encodeURIComponent(token)}`, { headers: g });
  const pText = await pRes.text();
  if (!pRes.ok) return reply(200, { ok: false, serviceAccount: sa.client_email, step: 'purchases.products.get', status: pRes.status, error: pText.slice(0, 500), orderState: order.state, productId });
  const p = JSON.parse(pText);

  let acknowledged = p.acknowledgementState === 1;
  let ackNow = false;
  if (body.acknowledge === true && !acknowledged && p.purchaseState === 0) {
    ackNow = await acknowledgeProduct(accessToken, packageName, productId, token).catch(() => false);
    acknowledged = acknowledged || ackNow;
  }

  return reply(200, {
    orderId,
    orderState: order.state,
    productId,
    purchaseState: p.purchaseState, // 0 purchased, 1 canceled, 2 pending
    acknowledged,
    acknowledgedNow: ackNow,
    test: p.purchaseType === 0,
    purchaseTime: p.purchaseTimeMillis ? new Date(Number(p.purchaseTimeMillis)).toISOString() : null
  });
}
