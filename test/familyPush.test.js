// Family push notifications: only family members, FCM HTTP v1 message, stale tokens.
const test = require('node:test');
const assert = require('node:assert/strict');
const { webcrypto } = require('node:crypto');

const DB = { supabaseUrl: 'https://sb.test', serviceRoleKey: 'service-role' };
const A = 'aaaaaaaa-0000-4000-8000-000000000001';
const B = 'bbbbbbbb-0000-4000-8000-000000000002';
const C = 'cccccccc-0000-4000-8000-000000000003';

function res(status, body) {
  return { ok: status >= 200 && status < 300, status, json: async () => body, text: async () => (typeof body === 'string' ? body : JSON.stringify(body)) };
}

test('recipient must be in the sender family and have a token', async () => {
  const { resolveFamilyRecipient } = await import('../functions/api/_push.js');
  const profiles = [
    { id: A, family_id: 'fam', fcm_token: 'tok-a' },
    { id: B, family_id: 'fam', fcm_token: 'tok-b' },
    { id: C, family_id: 'other', fcm_token: 'tok-c' }
  ];
  global.fetch = async (url, init) => {
    assert.equal(init.headers.Authorization, 'Bearer service-role', 'service role, not the anon key');
    const ids = decodeURIComponent(new URL(url).searchParams.get('id')).replace(/^in\.\(|\)$/g, '').split(',');
    return res(200, profiles.filter(p => ids.includes(p.id)));
  };
  assert.deepEqual(await resolveFamilyRecipient(DB, A, B), { ok: true, token: 'tok-b' });
  assert.deepEqual(await resolveFamilyRecipient(DB, A, C), { reason: 'NOT_SAME_FAMILY' });
  assert.deepEqual(await resolveFamilyRecipient(DB, A, A), { reason: 'INVALID_RECIPIENT' });
  profiles[1].fcm_token = null;
  assert.deepEqual(await resolveFamilyRecipient(DB, A, B), { ok: true, token: null }, 'web-only member: still a valid recipient');
});

test('FCM v1 message: notification + string data, high priority', async () => {
  const { buildFcmMessage } = await import('../functions/api/_push.js');
  const m = buildFcmMessage('tok', { title: '👥 Νέο έξοδο', body: '6,00 €', data: { amount: 6, transaction_id: 't1', skip: null } });
  assert.equal(m.message.token, 'tok');
  assert.equal(m.message.notification.title, '👥 Νέο έξοδο');
  assert.deepEqual(m.message.data, { amount: '6', transaction_id: 't1' });
  assert.equal(m.message.android.priority, 'HIGH');
});

test('sendFcm signs a service-account token and flags unregistered tokens', async () => {
  if (!globalThis.crypto) globalThis.crypto = webcrypto;
  const { sendFcm } = await import('../functions/api/_push.js');
  const keys = await webcrypto.subtle.generateKey({ name: 'RSASSA-PKCS1-v1_5', modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: 'SHA-256' }, true, ['sign', 'verify']);
  const pkcs8 = Buffer.from(await webcrypto.subtle.exportKey('pkcs8', keys.privateKey)).toString('base64');
  const sa = { client_email: 'push@budget-assistant-595e8.iam.gserviceaccount.com', private_key: `-----BEGIN PRIVATE KEY-----\n${pkcs8}\n-----END PRIVATE KEY-----\n`, project_id: 'budget-assistant-595e8' };
  const seen = [];
  let fcmStatus = 200, fcmBody = { name: 'projects/x/messages/1' };
  global.fetch = async (url, init) => {
    seen.push(url);
    if (url.startsWith('https://oauth2.googleapis.com/token')) {
      const assertion = new URLSearchParams(init.body).get('assertion');
      const claims = JSON.parse(Buffer.from(assertion.split('.')[1], 'base64url').toString());
      assert.equal(claims.scope, 'https://www.googleapis.com/auth/firebase.messaging');
      return res(200, { access_token: 'ya29.test' });
    }
    assert.equal(url, 'https://fcm.googleapis.com/v1/projects/budget-assistant-595e8/messages:send');
    assert.equal(init.headers.Authorization, 'Bearer ya29.test');
    return res(fcmStatus, fcmBody);
  };
  assert.deepEqual(await sendFcm(sa, 'tok', { title: 't', body: 'b' }), { sent: true });
  fcmStatus = 404; fcmBody = { error: { status: 'NOT_FOUND', details: [{ errorCode: 'UNREGISTERED' }] } };
  const r = await sendFcm(sa, 'tok', { title: 't', body: 'b' });
  assert.equal(r.sent, false);
  assert.equal(r.staleToken, true);
});
