import { validateRequest, getSupabasePublicConfig, getSupabaseServiceConfig } from './_security.js';
import { resolveFamilyRecipient, sendFcm, clearToken } from './_push.js';
import { sendToUser, vapidFromEnv } from './_webpush.js';

export async function onRequestOptions(context) {
  const { request } = context;
  const origin = request.headers.get('Origin');
  const allowedOrigins = [
    'https://www.budgetassistant.org',
    'https://budgetassistant.org',
    'https://budget-assistant-pwa.pages.dev',
    'capacitor://localhost',
    'http://localhost',
    'https://localhost'
  ];
  if (!origin || !allowedOrigins.includes(origin)) {
    return new Response(null, { status: 204 });
  }
  return new Response(null, {
    status: 204,
    headers: {
      'Access-Control-Allow-Origin': origin,
      'Vary': 'Origin',
      'Access-Control-Allow-Methods': 'POST, OPTIONS',
      'Access-Control-Allow-Headers': 'Content-Type, Authorization',
      'Access-Control-Max-Age': '86400',
    }
  });
}

export async function onRequestPost(context) {
  const { request, env } = context;

  const sec = validateRequest(request);
  if (!sec.ok) {
    return new Response(sec.body, { status: sec.status, headers: sec.headers });
  }
  const corsHeaders = sec.headers;

  const authHeader = request.headers.get('Authorization') || '';
  if (!authHeader.startsWith('Bearer ')) {
    return new Response(JSON.stringify({ error: 'Unauthorized: missing session token' }), {
      status: 401,
      headers: corsHeaders
    });
  }

  const token = authHeader.substring(7);
  const supabase = getSupabasePublicConfig(env);
  if (!supabase) {
    return new Response(JSON.stringify({ error: 'Server configuration error' }), {
      status: 500,
      headers: corsHeaders
    });
  }

  const { supabaseUrl, supabaseKey } = supabase;

  try {
    const userRes = await fetch(`${supabaseUrl}/auth/v1/user`, {
      method: 'GET',
      headers: {
        'apikey': supabaseKey,
        'Authorization': `Bearer ${token}`
      }
    });

    if (!userRes.ok) {
      return new Response(JSON.stringify({ error: 'Unauthorized: invalid session token' }), {
        status: 401,
        headers: corsHeaders
      });
    }

    const senderUser = await userRes.json();
    const senderId = senderUser.id;

    const payload = await request.json();
    const { recipient_user_id, body, data } = payload || {};
    let title = payload ? payload.title : undefined;

    if (!recipient_user_id || !title || !body) {
      return new Response(JSON.stringify({ error: 'Missing recipient_user_id, title or body' }), {
        status: 400,
        headers: corsHeaders
      });
    }

    // Only family members can notify each other; the token is read with the
    // service role (RLS hides other users' profiles from the sender's token).
    const service = getSupabaseServiceConfig(env);
    if (!service) {
      return new Response(JSON.stringify({ success: false, message: 'Server configuration error' }), { status: 500, headers: corsHeaders });
    }
    const db = { supabaseUrl: service.supabaseUrl, serviceRoleKey: service.serviceRoleKey };
    const target = await resolveFamilyRecipient(db, senderId, recipient_user_id);
    if (!target.ok) {
      const status = target.reason === 'NOT_SAME_FAMILY' || target.reason === 'INVALID_RECIPIENT' ? 403 : 200;
      return new Response(JSON.stringify({ success: false, message: target.reason }), { status, headers: corsHeaders });
    }
    // Older app versions send "👥 Νέο …" on every save, edits included. Decide
    // here from the row itself so every recipient sees "✏️ Διόρθωση …" for an
    // edit, whatever version the sender's app is on.
    const label = await labelPartnerPush(db, { title, data });
    title = label.title;
    const payloadData = { ...(data || {}), ...(label.type ? { type: label.type } : {}), sender_id: senderId };
    const outcome = { android: 'NO_TOKEN', web: 0 };

    // Android app (Firebase Cloud Messaging)
    if (target.token) {
      let serviceAccount = null;
      try { serviceAccount = JSON.parse(env.FIREBASE_SERVICE_ACCOUNT_JSON || 'null'); } catch (_) { serviceAccount = null; }
      if (!serviceAccount || !serviceAccount.client_email || !serviceAccount.private_key || !serviceAccount.project_id) {
        outcome.android = 'NOT_CONFIGURED';
      } else {
        const result = await sendFcm(serviceAccount, target.token, { title, body, data: payloadData });
        if (!result.sent && result.staleToken) await clearToken(db, recipient_user_id);
        outcome.android = result.sent ? 'sent' : (result.reason || 'failed');
      }
    }

    // Installed web app, e.g. iPhone (Web Push)
    const vapid = vapidFromEnv(env);
    if (vapid) {
      try {
        const web = await sendToUser(db, recipient_user_id, { title, body, data: payloadData }, vapid);
        outcome.web = web.sent;
      } catch (_) { /* Web Push is best effort */ }
    }

    const success = outcome.android === 'sent' || outcome.web > 0;
    return new Response(JSON.stringify({ success, message: success ? 'sent' : outcome.android, ...outcome }), { status: 200, headers: corsHeaders });
  } catch (err) {
    return new Response(JSON.stringify({ error: err.message }), {
      status: 500,
      headers: corsHeaders
    });
  }
}

// A saved row whose last change came more than this long after it was created
// is an edit. Rows made offline and synced later keep equal stamps, so they
// still count as new.
export const EDIT_GAP_MS = 60 * 1000;

/**
 * Turns "👥 Νέο έξοδο από X" into "✏️ Διόρθωση εξόδου από X" when the row was
 * edited (and the English equivalent). Anything else is passed through.
 */
export async function labelPartnerPush(db, { title, data }) {
  const keep = { title, type: null };
  if (!data || data.type !== 'partner_transaction' || !data.transaction_id) return keep;
  const el = /^👥 Νέο (έξοδο|έσοδο) από (.+)$/.exec(String(title || ''));
  const en = /^👥 New (expense|income) from (.+)$/.exec(String(title || ''));
  if (!el && !en) return keep;
  try {
    const res = await fetch(
      `${db.supabaseUrl}/rest/v1/transactions?id=eq.${encodeURIComponent(data.transaction_id)}&select=created_at,updated_at&limit=1`,
      { headers: { apikey: db.serviceRoleKey, Authorization: `Bearer ${db.serviceRoleKey}` } }
    );
    if (!res.ok) return keep;
    const rows = await res.json();
    const row = Array.isArray(rows) ? rows[0] : null;
    if (!row) return keep;
    const created = Date.parse(row.created_at);
    const updated = Date.parse(row.updated_at);
    if (isNaN(created) || isNaN(updated) || updated - created <= EDIT_GAP_MS) return keep;
    if (el) return { title: `✏️ Διόρθωση ${el[1] === 'έσοδο' ? 'εσόδου' : 'εξόδου'} από ${el[2]}`, type: 'partner_transaction_edited' };
    return { title: `✏️ ${en[2]} edited an ${en[1]}`, type: 'partner_transaction_edited' };
  } catch (_) {
    return keep;
  }
}
