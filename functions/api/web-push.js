// POST /api/web-push  { action: 'subscribe', subscription } | { action: 'unsubscribe', endpoint }
// Stores this browser's Web Push subscription for the signed-in user.
import { validateRequest, getSupabasePublicConfig, getSupabaseServiceConfig } from './_security.js';
import { saveSubscription, removeSubscription } from './_webpush.js';

const ALLOWED_ORIGINS = [
  'https://www.budgetassistant.org',
  'https://budgetassistant.org',
  'https://budget-assistant-pwa.pages.dev',
  'capacitor://localhost',
  'http://localhost',
  'https://localhost'
];

export async function onRequestOptions(context) {
  const origin = context.request.headers.get('Origin');
  if (!origin || !ALLOWED_ORIGINS.includes(origin)) return new Response(null, { status: 204 });
  return new Response(null, {
    status: 204,
    headers: {
      'Access-Control-Allow-Origin': origin,
      'Vary': 'Origin',
      'Access-Control-Allow-Methods': 'POST, OPTIONS',
      'Access-Control-Allow-Headers': 'Content-Type, Authorization',
      'Access-Control-Max-Age': '86400'
    }
  });
}

export async function onRequestPost(context) {
  const { request, env } = context;
  const sec = validateRequest(request);
  if (!sec.ok) return new Response(sec.body, { status: sec.status, headers: sec.headers });
  const reply = (status, body) => new Response(JSON.stringify(body), { status, headers: sec.headers });

  const auth = request.headers.get('Authorization') || '';
  if (!auth.startsWith('Bearer ')) return reply(401, { ok: false, reason: 'UNAUTHORIZED' });
  const pub = getSupabasePublicConfig(env);
  const service = getSupabaseServiceConfig(env);
  if (!pub || !service) return reply(500, { ok: false, reason: 'SERVER_CONFIG' });

  try {
    const userRes = await fetch(`${pub.supabaseUrl}/auth/v1/user`, { headers: { apikey: pub.supabaseKey, Authorization: auth } });
    if (!userRes.ok) return reply(401, { ok: false, reason: 'UNAUTHORIZED' });
    const user = await userRes.json();
    if (!user || !user.id) return reply(401, { ok: false, reason: 'UNAUTHORIZED' });

    const body = await request.json().catch(() => ({}));
    const db = { supabaseUrl: service.supabaseUrl, serviceRoleKey: service.serviceRoleKey };
    if (body.action === 'unsubscribe') return reply(200, await removeSubscription(db, user.id, String(body.endpoint || '')));
    const r = await saveSubscription(db, user.id, body.subscription, request.headers.get('User-Agent'));
    return reply(r.ok ? 200 : 400, r);
  } catch (err) {
    return reply(500, { ok: false, reason: 'ERROR' });
  }
}
