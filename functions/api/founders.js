/**
 * GET /api/founders — the real Founders counter: { total, taken, left, open }.
 *
 * Reads public.founders_status() (pro-pricing-v2-migration.sql), which counts
 * profiles with pro_plan = 'founders'. Public and read-only: it returns counts
 * only. Cached for a minute at the edge. Before the migration (or on any error)
 * it answers { open: false, unknown: true } so the app simply hides Founders.
 */
import { getSupabasePublicConfig, getSupabaseServiceConfig } from './_security.js';
import { normalizeFounders } from './_founders.js';

export async function onRequestGet(context) {
  const { env } = context;
  const headers = {
    'Content-Type': 'application/json',
    'Access-Control-Allow-Origin': '*',
    'Cache-Control': 'public, max-age=60'
  };
  const cfg = getSupabasePublicConfig(env);
  if (!cfg) return new Response(JSON.stringify(normalizeFounders(null)), { status: 200, headers });
  try {
    const res = await fetch(`${cfg.supabaseUrl}/rest/v1/rpc/founders_status`, {
      method: 'POST',
      headers: { apikey: cfg.supabaseKey, Authorization: `Bearer ${cfg.supabaseKey}`, 'Content-Type': 'application/json' },
      body: '{}'
    });
    const data = res.ok ? await res.json() : null;
    const out = normalizeFounders(data);
    // Signed in: also this user's own Founders number (#1 = the first to buy).
    const auth = context.request.headers.get('Authorization') || '';
    if (auth.startsWith('Bearer ')) {
      headers['Cache-Control'] = 'private, no-store';
      out.mine = await founderNumber(env, cfg, auth).catch(() => null);
    }
    return new Response(JSON.stringify(out), { status: 200, headers });
  } catch (_) {
    return new Response(JSON.stringify(normalizeFounders(null)), { status: 200, headers });
  }
}

// The caller's place among the Founders (1-based), or null if not a Founder.
async function founderNumber(env, cfg, auth) {
  const service = getSupabaseServiceConfig(env);
  if (!service) return null;
  const u = await fetch(`${cfg.supabaseUrl}/auth/v1/user`, { headers: { apikey: cfg.supabaseKey, Authorization: auth } });
  if (!u.ok) return null;
  const user = await u.json();
  if (!user || !user.id) return null;
  const h = { apikey: service.serviceRoleKey, Authorization: `Bearer ${service.serviceRoleKey}` };
  const meRes = await fetch(`${service.supabaseUrl}/rest/v1/profiles?id=eq.${encodeURIComponent(user.id)}&select=pro_plan,premium_purchased_at&limit=1`, { headers: h });
  const me = meRes.ok ? (await meRes.json())[0] : null;
  if (!me || me.pro_plan !== 'founders' || !me.premium_purchased_at) return null;
  const allRes = await fetch(`${service.supabaseUrl}/rest/v1/profiles?pro_plan=eq.founders&premium_purchased_at=lte.${encodeURIComponent(me.premium_purchased_at)}&select=id`, { headers: h });
  const all = allRes.ok ? await allRes.json() : [];
  return Array.isArray(all) && all.length ? all.length : null;
}

// Preflight for the signed-in request (Authorization header).
export async function onRequestOptions() {
  return new Response(null, {
    status: 204,
    headers: {
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Methods': 'GET, OPTIONS',
      'Access-Control-Allow-Headers': 'Authorization, Content-Type',
      'Access-Control-Max-Age': '86400'
    }
  });
}
