// Web Push (RFC 8030 / 8291 / 8292) for the installed web app, mainly iPhone
// (iOS 16.4+ home-screen apps), where Firebase does not reach.
//
//   VAPID_PUBLIC_KEY   base64url, uncompressed P-256 point (65 bytes). Also in
//                      js/webPushService.js (the browser needs it to subscribe).
//   VAPID_PRIVATE_KEY  base64url, the private scalar d (32 bytes). Cloudflare
//                      secret only.
// Subscriptions live in public.web_push_subscriptions (service role only).

const enc = new TextEncoder();

export function b64urlToBytes(s) {
  const b64 = String(s).replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((String(s).length + 3) % 4);
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

export function bytesToB64url(bytes) {
  let bin = '';
  const b = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  for (let i = 0; i < b.length; i++) bin += String.fromCharCode(b[i]);
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function concat(...parts) {
  const len = parts.reduce((n, p) => n + p.length, 0);
  const out = new Uint8Array(len);
  let o = 0;
  for (const p of parts) { out.set(p, o); o += p.length; }
  return out;
}

async function hmac(key, data) {
  const k = await crypto.subtle.importKey('raw', key, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return new Uint8Array(await crypto.subtle.sign('HMAC', k, data));
}

// HKDF with a single output block (all lengths here are <= 32 bytes).
async function hkdf(salt, ikm, info, length) {
  const prk = await hmac(salt, ikm);
  const okm = await hmac(prk, concat(info, new Uint8Array([1])));
  return okm.slice(0, length);
}

/**
 * aes128gcm body for one subscription (RFC 8291). Returns Uint8Array.
 * `serverKeys` / `salt` are injectable for tests.
 */
export async function encryptPayload(subscription, plaintext, serverKeys, salt) {
  const uaPublic = b64urlToBytes(subscription.p256dh);
  const authSecret = b64urlToBytes(subscription.auth);
  const keys = serverKeys || await crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits']);
  const asPublic = new Uint8Array(await crypto.subtle.exportKey('raw', keys.publicKey));
  const uaKey = await crypto.subtle.importKey('raw', uaPublic, { name: 'ECDH', namedCurve: 'P-256' }, false, []);
  const shared = new Uint8Array(await crypto.subtle.deriveBits({ name: 'ECDH', public: uaKey }, keys.privateKey, 256));

  const keyInfo = concat(enc.encode('WebPush: info\0'), uaPublic, asPublic);
  const ikm = await hkdf(authSecret, shared, keyInfo, 32);
  const s = salt || crypto.getRandomValues(new Uint8Array(16));
  const cek = await hkdf(s, ikm, enc.encode('Content-Encoding: aes128gcm\0'), 16);
  const nonce = await hkdf(s, ikm, enc.encode('Content-Encoding: nonce\0'), 12);

  const data = typeof plaintext === 'string' ? enc.encode(plaintext) : plaintext;
  const padded = concat(data, new Uint8Array([2])); // last (only) record
  const aesKey = await crypto.subtle.importKey('raw', cek, { name: 'AES-GCM' }, false, ['encrypt']);
  const cipher = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv: nonce }, aesKey, padded));

  const rs = new Uint8Array([0, 0, 0x10, 0]); // 4096
  return concat(s, rs, new Uint8Array([asPublic.length]), asPublic, cipher);
}

/** VAPID Authorization header value for the push service of `endpoint`. */
export async function vapidAuthorization(endpoint, vapid, now = Date.now()) {
  const pub = b64urlToBytes(vapid.publicKey);
  const jwk = {
    kty: 'EC', crv: 'P-256', ext: true,
    x: bytesToB64url(pub.slice(1, 33)),
    y: bytesToB64url(pub.slice(33, 65)),
    d: vapid.privateKey
  };
  const key = await crypto.subtle.importKey('jwk', jwk, { name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign']);
  const header = bytesToB64url(enc.encode(JSON.stringify({ typ: 'JWT', alg: 'ES256' })));
  const claims = bytesToB64url(enc.encode(JSON.stringify({
    aud: new URL(endpoint).origin,
    exp: Math.floor(now / 1000) + 12 * 3600,
    sub: vapid.subject || 'https://www.budgetassistant.org'
  })));
  const sig = new Uint8Array(await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, key, enc.encode(header + '.' + claims)));
  return `vapid t=${header}.${claims}.${bytesToB64url(sig)}, k=${vapid.publicKey}`;
}

/**
 * Sends one notification. Returns { sent, gone? } — gone: the subscription no
 * longer exists (app removed / permission revoked) and should be deleted.
 */
export async function sendWebPush(subscription, payload, vapid) {
  const body = await encryptPayload(subscription, JSON.stringify(payload));
  const res = await fetch(subscription.endpoint, {
    method: 'POST',
    headers: {
      Authorization: await vapidAuthorization(subscription.endpoint, vapid),
      'Content-Encoding': 'aes128gcm',
      'Content-Type': 'application/octet-stream',
      TTL: '86400',
      Urgency: 'high'
    },
    body
  });
  if (res.status === 201 || res.ok) return { sent: true };
  return { sent: false, gone: res.status === 404 || res.status === 410, status: res.status };
}

// Public half of the app's VAPID key (not secret; the browser subscribes with it).
export const VAPID_PUBLIC_KEY = 'BFbIsrfdQsgYYXM8xFOF85tz6lhV-Jtlm6keK0j-KqEzofQGkjLsL5wegVfZkVXP5jVEy9X0G12woVJg_bWHl-g';

export function vapidFromEnv(env) {
  if (!env || !env.VAPID_PRIVATE_KEY) return null;
  return { publicKey: env.VAPID_PUBLIC_KEY || VAPID_PUBLIC_KEY, privateKey: env.VAPID_PRIVATE_KEY, subject: env.VAPID_SUBJECT };
}

function sbHeaders(key, extra) {
  return Object.assign({ apikey: key, Authorization: `Bearer ${key}` }, extra || {});
}

export async function listSubscriptions(db, userId) {
  const res = await fetch(`${db.supabaseUrl}/rest/v1/web_push_subscriptions?user_id=eq.${encodeURIComponent(userId)}&select=id,endpoint,p256dh,auth`, { headers: sbHeaders(db.serviceRoleKey) });
  if (!res.ok) return [];
  const rows = await res.json().catch(() => []);
  return Array.isArray(rows) ? rows : [];
}

export async function deleteSubscription(db, id) {
  await fetch(`${db.supabaseUrl}/rest/v1/web_push_subscriptions?id=eq.${encodeURIComponent(id)}`, { method: 'DELETE', headers: sbHeaders(db.serviceRoleKey) }).catch(() => null);
}

/** This device's subscription now belongs to `userId` (one row per endpoint). */
export async function saveSubscription(db, userId, sub, userAgent) {
  if (!sub || !/^https:\/\//.test(String(sub.endpoint || '')) || !sub.keys || !sub.keys.p256dh || !sub.keys.auth) return { ok: false, reason: 'INVALID_SUBSCRIPTION' };
  const res = await fetch(`${db.supabaseUrl}/rest/v1/web_push_subscriptions?on_conflict=endpoint`, {
    method: 'POST',
    headers: sbHeaders(db.serviceRoleKey, { 'Content-Type': 'application/json', Prefer: 'resolution=merge-duplicates,return=minimal' }),
    body: JSON.stringify({
      user_id: userId,
      endpoint: String(sub.endpoint).slice(0, 1000),
      p256dh: String(sub.keys.p256dh).slice(0, 200),
      auth: String(sub.keys.auth).slice(0, 100),
      user_agent: String(userAgent || '').slice(0, 300),
      last_used_at: new Date().toISOString()
    })
  });
  return res.ok ? { ok: true } : { ok: false, reason: res.status === 404 ? 'NOT_MIGRATED' : 'SAVE_FAILED' };
}

export async function removeSubscription(db, userId, endpoint) {
  await fetch(`${db.supabaseUrl}/rest/v1/web_push_subscriptions?user_id=eq.${encodeURIComponent(userId)}&endpoint=eq.${encodeURIComponent(endpoint)}`, {
    method: 'DELETE', headers: sbHeaders(db.serviceRoleKey)
  }).catch(() => null);
  return { ok: true };
}

/** Sends to every web subscription of `userId`; deletes the ones that are gone. */
export async function sendToUser(db, userId, payload, vapid) {
  const subs = await listSubscriptions(db, userId);
  let sent = 0;
  for (const s of subs) {
    try {
      const r = await sendWebPush(s, payload, vapid);
      if (r.sent) sent++;
      else if (r.gone) await deleteSubscription(db, s.id);
    } catch (_) { /* next */ }
  }
  return { sent, total: subs.length };
}
