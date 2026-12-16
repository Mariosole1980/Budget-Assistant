// AI Plus subscription: Play response interpretation, activation, ownership, refresh.
const test = require('node:test');
const assert = require('node:assert/strict');

const DB = { supabaseUrl: 'https://sb.test', serviceRoleKey: 'service-role' };
const USER = '11111111-1111-1111-1111-111111111111';
const OTHER = '22222222-2222-2222-2222-222222222222';
const DAY = 86400000;

function res(status, body) {
  return { ok: status >= 200 && status < 300, status, json: async () => body, text: async () => JSON.stringify(body) };
}

function fakeWorld(world) {
  const log = { profiles: [], acks: 0, saved: [] };
  global.fetch = async (url, init = {}) => {
    const u = new URL(url);
    const method = (init.method || 'GET').toUpperCase();
    if (u.host === 'androidpublisher.googleapis.com') {
      if (u.pathname.endsWith(':acknowledge')) { log.acks++; return res(200, {}); }
      const token = decodeURIComponent(u.pathname.split('/tokens/')[1]);
      const sub = world.play[token];
      return sub ? res(200, sub) : res(404, { error: 'not found' });
    }
    assert.equal(u.host, 'sb.test');
    if (u.pathname === '/rest/v1/play_subscriptions' && method === 'GET') {
      const tok = u.searchParams.get('purchase_token');
      const uid = u.searchParams.get('user_id');
      let rows = world.tokens;
      if (tok) rows = rows.filter(r => 'eq.' + r.purchase_token === decodeURIComponent(tok));
      if (uid) rows = rows.filter(r => 'eq.' + r.user_id === uid);
      return res(200, rows.slice().sort((a, b) => (b.expiry_time || '').localeCompare(a.expiry_time || '')));
    }
    if (u.pathname === '/rest/v1/play_subscriptions' && method === 'POST') {
      const row = JSON.parse(init.body);
      world.tokens = world.tokens.filter(r => r.purchase_token !== row.purchase_token).concat([row]);
      log.saved.push(row);
      return res(201, null);
    }
    if (u.pathname === '/rest/v1/profiles' && method === 'PATCH') {
      log.profiles.push(JSON.parse(init.body).ai_plus_until);
      return res(204, null);
    }
    throw new Error('unexpected ' + method + ' ' + url);
  };
  return log;
}

const sub = (state, expiresInDays, extra) => Object.assign({
  subscriptionState: state,
  acknowledgementState: 'ACKNOWLEDGEMENT_STATE_PENDING',
  lineItems: [{ productId: 'ai_plus_monthly', expiryTime: new Date(Date.now() + expiresInDays * DAY).toISOString() }]
}, extra || {});

test('interpretSubscription: active, cancelled-but-paid, expired, on hold', async () => {
  const { interpretSubscription } = await import('../functions/api/_play_subscriptions.js');
  assert.equal(interpretSubscription(sub('SUBSCRIPTION_STATE_ACTIVE', 10)).entitled, true);
  assert.equal(interpretSubscription(sub('SUBSCRIPTION_STATE_CANCELED', 3)).entitled, true, 'paid until expiry');
  assert.equal(interpretSubscription(sub('SUBSCRIPTION_STATE_CANCELED', -1)).entitled, false);
  assert.equal(interpretSubscription(sub('SUBSCRIPTION_STATE_EXPIRED', -1)).entitled, false);
  assert.equal(interpretSubscription(sub('SUBSCRIPTION_STATE_ON_HOLD', 5)).entitled, false, 'payment failed');
  assert.equal(interpretSubscription(sub('SUBSCRIPTION_STATE_IN_GRACE_PERIOD', 2)).entitled, true);
  assert.equal(interpretSubscription({}).entitled, false);
});

test('activateAiPlus grants until expiry, stores and acknowledges the token', async () => {
  const { activateAiPlus } = await import('../functions/api/_play_subscriptions.js');
  const world = { play: { t1: sub('SUBSCRIPTION_STATE_ACTIVE', 30) }, tokens: [] };
  const log = fakeWorld(world);
  const r = await activateAiPlus({ db: DB, accessToken: 'g', packageName: 'com.budgetassistant.app', userId: USER, purchaseToken: 't1' });
  assert.equal(r.ok, true);
  assert.equal(r.ai_plus_until, world.play.t1.lineItems[0].expiryTime);
  assert.deepEqual(log.profiles, [r.ai_plus_until]);
  assert.equal(log.acks, 1);
  assert.equal(world.tokens[0].user_id, USER);
});

test('a token linked to another account is refused', async () => {
  const { activateAiPlus } = await import('../functions/api/_play_subscriptions.js');
  const world = { play: { t1: sub('SUBSCRIPTION_STATE_ACTIVE', 30) }, tokens: [{ purchase_token: 't1', user_id: OTHER }] };
  const log = fakeWorld(world);
  const r = await activateAiPlus({ db: DB, accessToken: 'g', packageName: 'p', userId: USER, purchaseToken: 't1' });
  assert.equal(r.ok, false);
  assert.equal(r.status, 409);
  assert.deepEqual(log.profiles, []);
});

test('refreshAiPlus follows renewal and clears after expiry; no token = nothing', async () => {
  const { refreshAiPlus } = await import('../functions/api/_play_subscriptions.js');
  const world = { play: { t1: sub('SUBSCRIPTION_STATE_ACTIVE', 31) }, tokens: [{ purchase_token: 't1', user_id: USER, expiry_time: '2026-11-01T00:00:00Z' }] };
  let log = fakeWorld(world);
  let r = await refreshAiPlus({ db: DB, accessToken: 'g', packageName: 'p', userId: USER });
  assert.equal(r.ai_plus_until, world.play.t1.lineItems[0].expiryTime, 'renewed');

  world.play.t1 = sub('SUBSCRIPTION_STATE_EXPIRED', -2);
  log = fakeWorld(world);
  r = await refreshAiPlus({ db: DB, accessToken: 'g', packageName: 'p', userId: USER });
  assert.equal(r.ai_plus_until, null);
  assert.deepEqual(log.profiles, [null]);

  world.tokens = [];
  log = fakeWorld(world);
  r = await refreshAiPlus({ db: DB, accessToken: 'g', packageName: 'p', userId: OTHER });
  assert.deepEqual(r, { ok: true, ai_plus_until: null, state: 'NONE' });
  assert.deepEqual(log.profiles, []);
});

// License testers buy for free: only the owner's accounts may turn that into paid features.
test('test purchases unlock nothing unless the account is the owner\'s', async () => {
  const { activateAiPlus, refreshAiPlus, testPurchaseAllowed, interpretSubscription } = await import('../functions/api/_play_subscriptions.js');
  assert.equal(testPurchaseAllowed('marios.ko@hotmail.com'), true);
  assert.equal(testPurchaseAllowed(' Marios.Ko@Hotmail.com '), true);
  assert.equal(testPurchaseAllowed('someone@gmail.com'), false);
  assert.equal(testPurchaseAllowed(''), false);
  assert.equal(interpretSubscription(sub('SUBSCRIPTION_STATE_ACTIVE', 10, { testPurchase: {} })).test, true);
  assert.equal(interpretSubscription(sub('SUBSCRIPTION_STATE_ACTIVE', 10)).test, false);

  const world = { play: { tok: sub('SUBSCRIPTION_STATE_ACTIVE', 10, { testPurchase: {} }) }, tokens: [] };
  let log = fakeWorld(world);
  const refused = await activateAiPlus({ db: DB, accessToken: 'x', packageName: 'p', userId: USER, purchaseToken: 'tok' });
  assert.equal(refused.ok, false);
  assert.equal(refused.status, 403);
  assert.match(refused.error, /TEST_PURCHASE/);
  assert.deepEqual(log.profiles, [], 'nothing granted');

  log = fakeWorld(world);
  const owner = await activateAiPlus({ db: DB, accessToken: 'x', packageName: 'p', userId: USER, purchaseToken: 'tok', allowTest: true });
  assert.equal(owner.ok, true);

  log = fakeWorld(world);
  await refreshAiPlus({ db: DB, accessToken: 'x', packageName: 'p', userId: USER });
  assert.deepEqual(log.profiles, [null], 'a stored test token stops giving access to non-owners');
});
