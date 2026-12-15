// POST /api/device-health  (Authorization: Bearer <Supabase user JWT>)
// Body: { deviceId, accessGranted, listenerConnected, queued, appVersion }
// The Android app reports, at most every few hours, whether its bank-notification
// listener is allowed and running. Stored on the phone's device_ingest_tokens row
// so the owner can see in the Admin Dashboard which phones stopped recording.
import { validateRequest, corsHeadersFor, getSupabasePublicConfig, getSupabaseServiceConfig } from './_security.js';

export async function onRequestOptions(context) {
  const corsHeaders = corsHeadersFor(context.request, {
    'Access-Control-Allow-Methods': 'POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type, Authorization',
    'Access-Control-Max-Age': '86400',
  });
  return new Response(null, { status: 204, headers: corsHeaders || undefined });
}

const json = (body, status, headers) => new Response(JSON.stringify(body), { status, headers: { ...headers, 'Content-Type': 'application/json' } });
const bool = (v) => (v === true ? true : v === false ? false : null);

export function healthPatch(body, now = new Date()) {
  const queued = Number(body && body.queued);
  return {
    health_checked_at: now.toISOString(),
    access_granted: bool(body && body.accessGranted),
    listener_connected: bool(body && body.listenerConnected),
    queued_count: Number.isFinite(queued) && queued >= 0 ? Math.min(Math.round(queued), 100000) : null,
    app_version: String((body && body.appVersion) || '').slice(0, 20) || null,
  };
}

export async function onRequestPost(context) {
  const { request, env } = context;
  const sec = validateRequest(request, { maxBodyBytes: 4 * 1024 });
  if (!sec.ok) return new Response(sec.body, { status: sec.status, headers: sec.headers });
  const cors = sec.headers;

  const pub = getSupabasePublicConfig(env);
  const service = getSupabaseServiceConfig(env);
  if (!pub || !service) return json({ error: 'Server misconfigured' }, 500, cors);

  const auth = request.headers.get('Authorization') || '';
  if (!auth.startsWith('Bearer ')) return json({ error: 'Unauthorized' }, 401, cors);

  try {
    const userRes = await fetch(`${pub.supabaseUrl}/auth/v1/user`, { headers: { apikey: pub.supabaseKey, Authorization: auth } });
    if (!userRes.ok) return json({ error: 'Unauthorized' }, 401, cors);
    const user = await userRes.json();
    if (!user || !user.id) return json({ error: 'Unauthorized' }, 401, cors);

    const body = await request.json().catch(() => ({}));
    const deviceId = String((body && body.deviceId) || '').trim();
    if (!/^[A-Za-z0-9_-]{16,80}$/.test(deviceId)) return json({ error: 'Invalid deviceId' }, 400, cors);

    const res = await fetch(
      `${service.supabaseUrl}/rest/v1/device_ingest_tokens?device_id=eq.${encodeURIComponent(deviceId)}&user_id=eq.${user.id}&revoked_at=is.null`,
      {
        method: 'PATCH',
        headers: { apikey: service.serviceRoleKey, Authorization: `Bearer ${service.serviceRoleKey}`, 'Content-Type': 'application/json', Prefer: 'return=minimal' },
        body: JSON.stringify(healthPatch(body)),
      }
    );
    return json({ ok: res.ok }, 200, cors);
  } catch (err) {
    console.warn('[device-health] failed:', err && err.message);
    return json({ ok: false }, 200, cors);
  }
}
