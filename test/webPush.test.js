// Web Push for the installed web app (iPhone): RFC 8291 encryption, VAPID
// signature, sending/cleanup, and where the app offers it.
const test = require('node:test');
const assert = require('node:assert/strict');
const { webcrypto } = require('node:crypto');
if (!globalThis.crypto) globalThis.crypto = webcrypto;
const subtle = webcrypto.subtle;
const enc = new TextEncoder();

async function hmac(key, data) {
  const k = await subtle.importKey('raw', key, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return new Uint8Array(await subtle.sign('HMAC', k, data));
}
async function hkdf(salt, ikm, info, len) {
  const prk = await hmac(salt, ikm);
  return (await hmac(prk, Buffer.concat([Buffer.from(info), Buffer.from([1])]))).slice(0, len);
}

// What the phone does with the body (user-agent side of RFC 8291).
async function decryptAsBrowser(body, uaKeys, uaPublic, authSecret) {
  const salt = body.slice(0, 16);
  const idlen = body[20];
  const asPublic = body.slice(21, 21 + idlen);
  const cipher = body.slice(21 + idlen);
  const asKey = await subtle.importKey('raw', asPublic, { name: 'ECDH', namedCurve: 'P-256' }, false, []);
  const shared = new Uint8Array(await subtle.deriveBits({ name: 'ECDH', public: asKey }, uaKeys.privateKey, 256));
  const ikm = await hkdf(authSecret, shared, Buffer.concat([enc.encode('WebPush: info\0'), uaPublic, asPublic]), 32);
  const cek = await hkdf(salt, ikm, enc.encode('Content-Encoding: aes128gcm\0'), 16);
  const nonce = await hkdf(salt, ikm, enc.encode('Content-Encoding: nonce\0'), 12);
  const k = await subtle.importKey('raw', cek, { name: 'AES-GCM' }, false, ['decrypt']);
  const plain = new Uint8Array(await subtle.decrypt({ name: 'AES-GCM', iv: nonce }, k, cipher));
  assert.equal(plain[plain.length - 1], 2, 'last-record delimiter');
  return new TextDecoder().decode(plain.slice(0, -1));
}

async function browserSubscription() {
  const uaKeys = await subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits']);
  const uaPublic = new Uint8Array(await subtle.exportKey('raw', uaKeys.publicKey));
  const authSecret = webcrypto.getRandomValues(new Uint8Array(16));
  return {
    uaKeys, uaPublic, authSecret,
    sub: { endpoint: 'https://web.push.apple.com/QGd-abc', p256dh: Buffer.from(uaPublic).toString('base64url'), auth: Buffer.from(authSecret).toString('base64url') }
  };
}

async function vapidKeys() {
  const k = await subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']);
  const jwk = await subtle.exportKey('jwk', k.privateKey);
  const pub = Buffer.from(await subtle.exportKey('raw', k.publicKey)).toString('base64url');
  return { publicKey: pub, privateKey: jwk.d, verifyKey: k.publicKey };
}

test('payload is encrypted so only the subscribed browser can read it (RFC 8291)', async () => {
  const { encryptPayload } = await import('../functions/api/_webpush.js');
  const b = await browserSubscription();
  const msg = JSON.stringify({ title: '👥 Νέο έξοδο από Μάριος', body: 'Καφές — 4,50 €' });
  const body = await encryptPayload(b.sub, msg);
  assert.equal(Buffer.from(body.slice(16, 20)).readUInt32BE(0), 4096, 'record size');
  assert.equal(body[20], 65, 'sender key length');
  assert.equal(await decryptAsBrowser(body, b.uaKeys, b.uaPublic, b.authSecret), msg);
});

test('VAPID header: ES256 JWT for the push service origin, verifiable with the public key', async () => {
  const { vapidAuthorization } = await import('../functions/api/_webpush.js');
  const v = await vapidKeys();
  const now = Date.parse('2026-11-23T12:00:00Z');
  const h = await vapidAuthorization('https://web.push.apple.com/QGd-abc', v, now);
  const m = h.match(/^vapid t=([^.]+)\.([^.]+)\.([^,]+), k=(.+)$/);
  assert.ok(m, h);
  assert.equal(m[4], v.publicKey);
  const claims = JSON.parse(Buffer.from(m[2], 'base64url').toString());
  assert.equal(claims.aud, 'https://web.push.apple.com');
  assert.equal(claims.exp, Math.floor(now / 1000) + 12 * 3600);
  assert.match(claims.sub, /^https:\/\//);
  const ok = await subtle.verify({ name: 'ECDSA', hash: 'SHA-256' }, v.verifyKey, Buffer.from(m[3], 'base64url'), enc.encode(m[1] + '.' + m[2]));
  assert.equal(ok, true);
});

test('sendToUser sends to every subscription and deletes the ones that are gone', async () => {
  const { sendToUser } = await import('../functions/api/_webpush.js');
  const v = await vapidKeys();
  const a = await browserSubscription();
  const b = await browserSubscription();
  const rows = [{ id: 's1', ...a.sub }, { id: 's2', ...b.sub, endpoint: 'https://web.push.apple.com/gone' }];
  const deleted = [];
  global.fetch = async (url, init = {}) => {
    if (url.startsWith('https://sb.test/rest/v1/web_push_subscriptions')) {
      if (init.method === 'DELETE') { deleted.push(new URL(url).searchParams.get('id')); return { ok: true, status: 204, json: async () => [] }; }
      return { ok: true, status: 200, json: async () => rows };
    }
    assert.equal(init.headers['Content-Encoding'], 'aes128gcm');
    assert.match(init.headers.Authorization, /^vapid t=/);
    return { ok: url.endsWith('/QGd-abc'), status: url.endsWith('/gone') ? 410 : 201 };
  };
  const r = await sendToUser({ supabaseUrl: 'https://sb.test', serviceRoleKey: 'k' }, 'u2', { title: 't', body: 'b' }, v);
  assert.deepEqual(r, { sent: 1, total: 2 });
  assert.deepEqual(deleted, ['eq.s2']);
});

test('subscriptions are validated before they are stored', async () => {
  const { saveSubscription } = await import('../functions/api/_webpush.js');
  const db = { supabaseUrl: 'https://sb.test', serviceRoleKey: 'k' };
  assert.deepEqual(await saveSubscription(db, 'u', { endpoint: 'http://insecure', keys: { p256dh: 'a', auth: 'b' } }), { ok: false, reason: 'INVALID_SUBSCRIPTION' });
  let posted = null;
  global.fetch = async (url, init) => { posted = { url, body: JSON.parse(init.body) }; return { ok: true, status: 201 }; };
  assert.deepEqual(await saveSubscription(db, 'u', { endpoint: 'https://web.push.apple.com/x', keys: { p256dh: 'p', auth: 'a' } }, 'iPhone'), { ok: true });
  assert.match(posted.url, /on_conflict=endpoint/);
  assert.equal(posted.body.user_id, 'u');
});

test('the app offers it where it can work', () => {
  const W = require('../js/webPushService.js');
  assert.equal(W.capability({ native: true }), 'native');
  assert.equal(W.capability({ ios: true, standalone: false, hasPush: true, hasSw: true }), 'install');
  assert.equal(W.capability({ ios: true, standalone: true, hasPush: true, hasSw: true }), 'ready');
  assert.equal(W.capability({ ios: false, hasPush: false, hasSw: true }), 'unsupported');
  assert.equal(W.isIos({ userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X)' }), true);
  assert.equal(W.isIos({ userAgent: 'Mozilla/5.0 (Linux; Android 15)' }), false);
});

test('the family-alerts card shows on phone browsers, never on a computer', () => {
  const W = require('../js/webPushService.js');
  assert.equal(W.isDesktop({ userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/131', maxTouchPoints: 0 }), true);
  assert.equal(W.isDesktop({ userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 14_5) Safari/605', maxTouchPoints: 0 }), true);
  assert.equal(W.isDesktop({ userAgent: 'Mozilla/5.0 (Linux; Android 15) Mobile Chrome/131', maxTouchPoints: 5 }), false);
  assert.equal(W.isDesktop({ userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X)', maxTouchPoints: 5 }), false);
  assert.equal(W.shouldShowPrompt('ready', 'default', true), false);
});
