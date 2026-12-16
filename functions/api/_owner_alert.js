// Alerts to the app owner: a push on the owner's phone (FCM and web push) and
// an email. Used for every purchase and for every purchase that was paid but
// could not be activated, so a problem is known before a customer reports it.
// Never throws: an alert must not break the request that sends it.
import { sendFcm } from './_push.js';
import { sendToUser, vapidFromEnv } from './_webpush.js';
import { TEST_PURCHASE_OWNERS } from './_play_subscriptions.js';

export const OWNER_EMAIL = TEST_PURCHASE_OWNERS[0];
const DEFAULT_ALERT_EMAIL = 'budgetassistant2026@gmail.com';

function sbHeaders(key) {
  return { apikey: key, Authorization: `Bearer ${key}` };
}

const esc = (s) => String(s == null ? '' : s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

async function ownerProfile(db) {
  const res = await fetch(
    `${db.supabaseUrl}/rest/v1/profiles?email=eq.${encodeURIComponent(OWNER_EMAIL)}&select=id,fcm_token&limit=1`,
    { headers: sbHeaders(db.serviceRoleKey) }
  );
  if (!res.ok) return null;
  const rows = await res.json().catch(() => []);
  return Array.isArray(rows) && rows[0] ? rows[0] : null;
}

async function pushOwner(env, db, title, body) {
  const owner = await ownerProfile(db);
  if (!owner) return { sent: 0 };
  let sent = 0;
  if (owner.fcm_token && env.FIREBASE_SERVICE_ACCOUNT_JSON) {
    try {
      const sa = JSON.parse(env.FIREBASE_SERVICE_ACCOUNT_JSON);
      const r = await sendFcm(sa, owner.fcm_token, { title, body, data: { type: 'owner_alert' } });
      if (r.sent) sent++;
    } catch (_) { /* web push below */ }
  }
  const vapid = vapidFromEnv(env);
  if (vapid) {
    try {
      const r = await sendToUser(db, owner.id, { title, body, data: { type: 'owner_alert' } }, vapid);
      sent += r.sent || 0;
    } catch (_) { /* best effort */ }
  }
  return { sent };
}

async function emailOwner(env, subject, fields) {
  const to = env.OWNER_ALERT_EMAIL || env.FEEDBACK_RECIPIENT_EMAIL || DEFAULT_ALERT_EMAIL;
  const rows = Object.entries(fields || {}).filter(([, v]) => v !== undefined && v !== null && v !== '');
  if (env.RESEND_API_KEY) {
    try {
      const html = `<h2 style="font-family:sans-serif">${esc(subject)}</h2><table style="font-family:sans-serif;font-size:14px;border-collapse:collapse">` +
        rows.map(([k, v]) => `<tr><td style="padding:6px 14px 6px 0;color:#64748b">${esc(k)}</td><td style="padding:6px 0"><b>${esc(v)}</b></td></tr>`).join('') + '</table>';
      const r = await fetch('https://api.resend.com/emails', {
        method: 'POST',
        headers: { Authorization: `Bearer ${env.RESEND_API_KEY}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ from: env.RESEND_FROM_EMAIL || 'Budget Assistant <onboarding@resend.dev>', to: [to], subject, html })
      });
      if (r.ok) return true;
    } catch (_) { /* FormSubmit below */ }
  }
  try {
    const r = await fetch(`https://formsubmit.co/ajax/${to}`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json',
        Origin: 'https://budget-assistant-pwa.pages.dev',
        Referer: 'https://budget-assistant-pwa.pages.dev/'
      },
      body: JSON.stringify(Object.assign({ _subject: subject, _template: 'table' }, Object.fromEntries(rows)))
    });
    return r.ok;
  } catch (_) {
    return false;
  }
}

/** Kept in the Admin Dashboard error list as well (public.client_errors). */
async function recordProblem(db, title, body, userId) {
  try {
    await fetch(`${db.supabaseUrl}/rest/v1/rpc/record_client_error`, {
      method: 'POST',
      headers: { ...sbHeaders(db.serviceRoleKey), 'Content-Type': 'application/json' },
      body: JSON.stringify({
        p_fingerprint: 'purchase:' + String(title).slice(0, 60),
        p_message: `${title}: ${body}`.slice(0, 1000),
        p_source: 'server:play-billing',
        p_stack: '',
        p_app_version: '',
        p_platform: 'server',
        p_user_id: userId || null
      })
    });
  } catch (_) { /* best effort */ }
}

/**
 * kind 'sale' | 'problem'. title/body are the push text; fields go to the email.
 */
export async function notifyOwner(env, db, { kind, title, body, fields, userId }) {
  if (!db || !db.supabaseUrl || !db.serviceRoleKey) return;
  const jobs = [pushOwner(env, db, title, body), emailOwner(env, title, fields || { Μήνυμα: body })];
  if (kind === 'problem') jobs.push(recordProblem(db, title, body, userId));
  await Promise.allSettled(jobs);
}

/** Display name + email of a user, for the owner's alerts. */
export async function customerLabel(db, userId, email) {
  try {
    const res = await fetch(`${db.supabaseUrl}/rest/v1/profiles?id=eq.${encodeURIComponent(userId)}&select=display_name&limit=1`, { headers: sbHeaders(db.serviceRoleKey) });
    const rows = res.ok ? await res.json() : [];
    const name = rows && rows[0] && rows[0].display_name ? String(rows[0].display_name).trim() : '';
    return name ? `${name} (${email || 'χωρίς email'})` : (email || userId);
  } catch (_) {
    return email || userId;
  }
}
