// POST /api/client-error
// Errors caught on phones and browsers (window "error" / "unhandledrejection").
// Grouped per day by fingerprint in public.client_errors through the
// record_client_error() RPC (service role); the owner reads them in the Admin
// Dashboard. Signing in is optional: with a valid token the user id is kept so
// we can count how many people an error hits. Never fails loudly.
import { validateRequest, corsHeadersFor, getSupabasePublicConfig, getSupabaseServiceConfig } from './_security.js';

export async function onRequestOptions(context) {
  const corsHeaders = corsHeadersFor(context.request, {
    'Access-Control-Allow-Methods': 'POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type, Authorization',
    'Access-Control-Max-Age': '86400',
  });
  return new Response(null, { status: 204, headers: corsHeaders || undefined });
}

// Browser noise that says nothing about our code.
const IGNORED = [
  /^Script error\.?$/i,
  /ResizeObserver loop/i,
  /^Non-Error promise rejection captured/i,
  /chrome-extension:|moz-extension:|safari-extension:/i,
  /^Load failed$/i,
  /^Failed to fetch$/i,
  /NetworkError when attempting to fetch/i,
  /AbortError|The operation was aborted|signal is aborted/i,
];

export function isIgnoredError(message, source) {
  const msg = String(message || '').trim();
  const src = String(source || '').trim();
  return IGNORED.some((re) => re.test(msg) || (src && re.test(src)));
}

const clip = (v, n) => String(v == null ? '' : v).replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, '').slice(0, n);

// Same error = same message (numbers and ids blanked) + same file:line.
export async function errorFingerprint(message, source) {
  const norm = clip(message, 300)
    .replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi, '<id>')
    .replace(/\d+/g, '#');
  const src = clip(source, 300).replace(/\?.*$/, '').replace(/^https?:\/\/[^/]+/, '').replace(/^capacitor:\/\/[^/]+/, '');
  const data = new TextEncoder().encode(`${norm}|${src}`);
  const hash = await crypto.subtle.digest('SHA-256', data);
  return Array.from(new Uint8Array(hash)).slice(0, 16).map((b) => b.toString(16).padStart(2, '0')).join('');
}

export async function onRequestPost(context) {
  const { request, env } = context;
  const sec = validateRequest(request, { maxBodyBytes: 8 * 1024 });
  if (!sec.ok) return new Response(sec.body, { status: sec.status, headers: sec.headers });
  const headers = { ...sec.headers, 'Content-Type': 'application/json' };
  const ok = () => new Response('{"ok":true}', { status: 200, headers });

  try {
    const body = await request.json().catch(() => null);
    if (!body || !body.message) return ok();
    const message = clip(body.message, 500);
    const source = clip(body.source, 300) + (body.line ? `:${Number(body.line) || 0}` : '');
    if (isIgnoredError(message, source)) return ok();

    const service = getSupabaseServiceConfig(env);
    if (!service) return ok();

    let userId = null;
    const auth = request.headers.get('Authorization') || '';
    const pub = getSupabasePublicConfig(env);
    if (auth.startsWith('Bearer ') && pub) {
      try {
        const r = await fetch(`${pub.supabaseUrl}/auth/v1/user`, { headers: { apikey: pub.supabaseKey, Authorization: auth } });
        if (r.ok) { const u = await r.json(); if (u && u.id) userId = u.id; }
      } catch (_) { /* anonymous is fine */ }
    }

    await fetch(`${service.supabaseUrl}/rest/v1/rpc/record_client_error`, {
      method: 'POST',
      headers: { apikey: service.serviceRoleKey, Authorization: `Bearer ${service.serviceRoleKey}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        p_fingerprint: await errorFingerprint(message, source),
        p_message: message,
        p_source: source,
        p_stack: clip(body.stack, 2000),
        p_app_version: clip(body.appVersion, 20),
        p_platform: clip(body.platform, 20),
        p_user_id: userId,
      }),
    });
  } catch (err) {
    console.warn('[client-error] could not store:', err && err.message);
  }
  return ok();
}
