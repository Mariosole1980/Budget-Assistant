// POST /api/device-token  (Authorization: Bearer <Supabase user JWT>)
// Body: { deviceId: "<random id kept by the Android app>" }
// Issues the per-device token the Android notification listener uses to record
// bank-notification transactions while the app is closed (/api/bank-notification).
import { validateRequest, corsHeadersFor, getSupabasePublicConfig, getSupabaseServiceConfig } from './_security.js';
import { issueDeviceToken } from './_bank_notification_ingest.js';

export async function onRequestOptions(context) {
  const corsHeaders = corsHeadersFor(context.request, {
    'Access-Control-Allow-Methods': 'POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type, Authorization',
    'Access-Control-Max-Age': '86400',
  });
  return new Response(null, { status: 204, headers: corsHeaders || undefined });
}

function json(body, status, headers) {
  return new Response(JSON.stringify(body), { status, headers: { ...headers, 'Content-Type': 'application/json' } });
}

export async function onRequestPost(context) {
  const { request, env } = context;
  const sec = validateRequest(request);
  if (!sec.ok) return new Response(sec.body, { status: sec.status, headers: sec.headers });
  const corsHeaders = sec.headers;

  const supabasePublic = getSupabasePublicConfig(env);
  const supabaseService = getSupabaseServiceConfig(env);
  if (!supabasePublic || !supabaseService) return json({ error: 'Server misconfigured' }, 500, corsHeaders);

  const authHeader = request.headers.get('Authorization') || '';
  if (!authHeader.startsWith('Bearer ')) return json({ error: 'Unauthorized' }, 401, corsHeaders);

  try {
    const userRes = await fetch(`${supabasePublic.supabaseUrl}/auth/v1/user`, {
      headers: { 'apikey': supabasePublic.supabaseKey, 'Authorization': authHeader }
    });
    if (!userRes.ok) return json({ error: 'Unauthorized' }, 401, corsHeaders);
    const user = await userRes.json();
    if (!user || !user.id) return json({ error: 'Unauthorized' }, 401, corsHeaders);

    const body = await request.json().catch(() => ({}));
    const deviceId = String((body && body.deviceId) || '').trim();
    if (!/^[A-Za-z0-9_-]{16,80}$/.test(deviceId)) return json({ error: 'Invalid deviceId' }, 400, corsHeaders);

    const token = await issueDeviceToken(
      { supabaseUrl: supabaseService.supabaseUrl, serviceRoleKey: supabaseService.serviceRoleKey },
      user.id,
      deviceId
    );
    return json({ ok: true, token, userId: user.id }, 200, corsHeaders);
  } catch (err) {
    console.error('[device-token] failed:', err);
    return json({ error: 'Could not issue device token' }, 500, corsHeaders);
  }
}
