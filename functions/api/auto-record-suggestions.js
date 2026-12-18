// POST /api/auto-record-suggestions  (Authorization: Bearer <Supabase user JWT>)
//   { action: "list" }                   → { pending: [...], usage: {...} }
//   { action: "accept", id }             → { accepted, transaction }
//   { action: "dismiss", id }            → { dismissed }
//   { action: "acceptAll" }              → { accepted: n, transactions: [...] }
// Payments past the free household's monthly allowance, waiting for the user
// to add them with one tap. See _auto_record_limit.js.
import { validateRequest, corsHeadersFor, getSupabasePublicConfig, getSupabaseServiceConfig } from './_security.js';
import { listSuggestions, acceptSuggestion, dismissSuggestion } from './_auto_record_limit.js';

export async function onRequestOptions(context) {
  const corsHeaders = corsHeadersFor(context.request, {
    'Access-Control-Allow-Methods': 'POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type, Authorization',
    'Access-Control-Max-Age': '86400',
  });
  return new Response(null, { status: 204, headers: corsHeaders || undefined });
}

const json = (body, status, headers) => new Response(JSON.stringify(body), { status, headers: { ...headers, 'Content-Type': 'application/json' } });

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

    const db = { supabaseUrl: service.supabaseUrl, serviceRoleKey: service.serviceRoleKey };
    const body = await request.json().catch(() => ({}));
    const action = body && body.action;

    if (action === 'accept') return json({ ok: true, ...(await acceptSuggestion(db, user.id, String(body.id || ''))) }, 200, cors);
    if (action === 'dismiss') return json({ ok: true, ...(await dismissSuggestion(db, user.id, String(body.id || ''))) }, 200, cors);
    if (action === 'acceptAll') {
      const { pending } = await listSuggestions(db, user.id);
      const transactions = [];
      for (const s of pending) {
        const r = await acceptSuggestion(db, user.id, s.id);
        if (r.accepted) transactions.push(r.transaction);
      }
      return json({ ok: true, accepted: transactions.length, transactions }, 200, cors);
    }
    return json({ ok: true, ...(await listSuggestions(db, user.id)) }, 200, cors);
  } catch (err) {
    console.error('[auto-record-suggestions] failed:', err && err.message);
    return json({ error: 'Temporary failure' }, 503, cors);
  }
}
