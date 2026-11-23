// Family push notifications through Firebase Cloud Messaging (HTTP v1).
//
// The legacy endpoint (fcm.googleapis.com/fcm/send + FCM_SERVER_KEY) was shut
// down by Google, so pushes are sent with a service account:
//   FIREBASE_SERVICE_ACCOUNT_JSON  (Firebase console → Project settings →
//   Service accounts → Generate new private key), project budget-assistant-595e8.
// Device tokens live in profiles.fcm_token (written by the Android app).
import { getServiceAccountAccessToken } from './_google_auth.js';

const FCM_SCOPE = 'https://www.googleapis.com/auth/firebase.messaging';

function sbHeaders(key) {
  return { apikey: key, Authorization: `Bearer ${key}` };
}

/**
 * Recipient's Android (FCM) token, only when sender and recipient share a
 * family. Returns { ok: true, token } (token may be null: the recipient may
 * only have the web app, reached by Web Push) or { reason }.
 */
export async function resolveFamilyRecipient(db, senderId, recipientId) {
  if (!recipientId || recipientId === senderId) return { reason: 'INVALID_RECIPIENT' };
  const res = await fetch(
    `${db.supabaseUrl}/rest/v1/profiles?id=in.(${encodeURIComponent(senderId)},${encodeURIComponent(recipientId)})&select=id,family_id,fcm_token`,
    { headers: sbHeaders(db.serviceRoleKey) }
  );
  if (!res.ok) return { reason: 'PROFILE_LOOKUP_FAILED' };
  const rows = await res.json();
  const sender = (rows || []).find(r => r.id === senderId);
  const recipient = (rows || []).find(r => r.id === recipientId);
  if (!sender || !recipient || !sender.family_id || sender.family_id !== recipient.family_id) return { reason: 'NOT_SAME_FAMILY' };
  return { ok: true, token: recipient.fcm_token || null };
}

/** FCM v1 message body. data values must be strings. */
export function buildFcmMessage(token, { title, body, data }) {
  const stringData = {};
  Object.entries(data || {}).forEach(([k, v]) => { if (v !== undefined && v !== null) stringData[k] = String(v); });
  return {
    message: {
      token,
      notification: { title: String(title).slice(0, 200), body: String(body).slice(0, 500) },
      data: stringData,
      android: { priority: 'HIGH', notification: { icon: 'ic_stat_icon_config_sample', color: '#0F1219', sound: 'default' } }
    }
  };
}

/**
 * Sends one push. Returns { sent, reason?, staleToken? }.
 * staleToken = the token is no longer valid (app uninstalled) and can be cleared.
 */
export async function sendFcm(serviceAccount, token, payload) {
  const accessToken = await getServiceAccountAccessToken(serviceAccount, FCM_SCOPE);
  const res = await fetch(`https://fcm.googleapis.com/v1/projects/${encodeURIComponent(serviceAccount.project_id)}/messages:send`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${accessToken}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(buildFcmMessage(token, payload))
  });
  if (res.ok) return { sent: true };
  const text = await res.text().catch(() => '');
  const stale = res.status === 404 || /UNREGISTERED|registration-token-not-registered/i.test(text);
  return { sent: false, reason: `FCM ${res.status}`, staleToken: stale };
}

export async function clearToken(db, userId) {
  await fetch(`${db.supabaseUrl}/rest/v1/profiles?id=eq.${encodeURIComponent(userId)}`, {
    method: 'PATCH',
    headers: { ...sbHeaders(db.serviceRoleKey), 'Content-Type': 'application/json', Prefer: 'return=minimal' },
    body: JSON.stringify({ fcm_token: null })
  }).catch(() => {});
}
