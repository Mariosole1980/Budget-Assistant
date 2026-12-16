// 7-day PRO trial: server start rules, server PRO checks, client entitlement,
// nudge counting, welcome first-run rule.
const test = require('node:test');
const assert = require('node:assert/strict');

const DB = { supabaseUrl: 'https://sb.test', serviceRoleKey: 'service-role' };
const NOW = Date.parse('2026-11-23T10:00:00Z');
const DAY = 86400000;

function res(status, body) {
  return { ok: status >= 200 && status < 300, status, json: async () => body, text: async () => JSON.stringify(body) };
}

function fakeProfiles(profiles, log) {
  return async (url, init) => {
    const u = new URL(url);
    (log || []).push({ method: (init && init.method) || 'GET', url, body: init && init.body });
    assert.equal(init.headers.Authorization, 'Bearer service-role');
    if (init && init.method === 'PATCH') {
      const id = u.searchParams.get('id').replace('eq.', '');
      Object.assign(profiles.find(p => p.id === id), JSON.parse(init.body));
      return res(204, null);
    }
    const id = u.searchParams.get('id');
    const fam = u.searchParams.get('family_id');
    if (id) return res(200, profiles.filter(p => 'eq.' + p.id === id));
    if (fam) return res(200, profiles.filter(p => 'eq.' + p.family_id === fam));
    return res(200, []);
  };
}

test('startProTrial: 7 days, once per household, not for PRO owners', async () => {
  const { startProTrial, TRIAL_DAYS } = await import('../functions/api/_pro_trial.js');
  assert.equal(TRIAL_DAYS, 7);
  const profiles = [
    { id: 'a', family_id: 'f', premium_active: false, pro_trial_started_at: null, pro_trial_until: null },
    { id: 'b', family_id: 'f', premium_active: false, pro_trial_started_at: null, pro_trial_until: null }
  ];
  global.fetch = fakeProfiles(profiles);
  const r = await startProTrial(DB, 'a', NOW);
  assert.equal(r.ok, true);
  assert.equal(Date.parse(r.pro_trial_until) - NOW, 7 * DAY);
  assert.equal(profiles[0].pro_trial_until, r.pro_trial_until);

  // partner during the running trial: same trial, nothing written
  const again = await startProTrial(DB, 'b', NOW + DAY);
  assert.equal(again.ok, true);
  assert.equal(again.already, true);
  assert.equal(profiles[1].pro_trial_until, null);

  // after it ended: no second trial in the household
  const later = await startProTrial(DB, 'b', NOW + 8 * DAY);
  assert.deepEqual(later, { ok: false, reason: 'TRIAL_USED' });

  const owners = [{ id: 'c', family_id: 'g', premium_active: false }, { id: 'd', family_id: 'g', premium_active: true }];
  global.fetch = fakeProfiles(owners);
  assert.deepEqual(await startProTrial(DB, 'c', NOW), { ok: false, reason: 'ALREADY_PRO' });
});

test('startProTrial reports NOT_MIGRATED before the columns exist', async () => {
  const { startProTrial } = await import('../functions/api/_pro_trial.js');
  global.fetch = async () => res(400, { message: 'column profiles.pro_trial_started_at does not exist' });
  assert.deepEqual(await startProTrial(DB, 'a', NOW), { ok: false, reason: 'NOT_MIGRATED' });
});

test('auto-record PRO check honours a running household trial', async () => {
  const { isHouseholdPro } = await import('../functions/api/_bank_notification_ingest.js');
  const headers = { apikey: 'k', Authorization: 'Bearer service-role' };
  assert.equal(await isHouseholdPro(DB, headers, { premium_active: false, pro_trial_until: new Date(NOW + DAY).toISOString() }, NOW), true);
  assert.equal(await isHouseholdPro(DB, headers, { premium_active: false, pro_trial_until: new Date(NOW - DAY).toISOString() }, NOW), false);

  const seen = [];
  global.fetch = async (url) => { seen.push(decodeURIComponent(url)); return res(200, [{ id: 'partner' }]); };
  assert.equal(await isHouseholdPro(DB, headers, { family_id: 'f', premium_active: false }, NOW), true);
  assert.match(seen[0], /or=\(premium_active\.eq\.true,pro_until\.gt\.2026-11-23T10:00:00\.000Z,pro_trial_until\.gt\.2026-11-23T10:00:00\.000Z\)/);

  // before the pro-pricing-v2 migration: the trial filter, then before the trial migration: PRO only
  const calls = [];
  global.fetch = async (url) => { calls.push(decodeURIComponent(url)); return calls.length < 3 ? res(400, {}) : res(200, []); };
  assert.equal(await isHouseholdPro(DB, headers, { family_id: 'f', premium_active: false }, NOW), false);
  assert.match(calls[1], /or=\(premium_active\.eq\.true,pro_trial_until\.gt\./);
  assert.match(calls[2], /premium_active=eq\.true/);
});

test('AI allowance: a running trial gets the PRO tier', async () => {
  const { aiTierForProfile } = await import('../functions/api/_plan_limits.js');
  assert.equal(aiTierForProfile({ premium_active: false, pro_trial_until: new Date(NOW + DAY).toISOString() }, NOW), 'pro');
  assert.equal(aiTierForProfile({ premium_active: false, pro_trial_until: new Date(NOW - DAY).toISOString() }, NOW), 'free');
});

function withState(st, fn) {
  const prevState = global.state, prevWindow = global.window, prevLS = global.localStorage;
  const mem = {};
  global.localStorage = { getItem: k => (k in mem ? mem[k] : null), setItem: (k, v) => { mem[k] = String(v); }, removeItem: k => { delete mem[k]; } };
  global.state = st;
  try { return fn(mem); } finally { global.state = prevState; global.window = prevWindow; global.localStorage = prevLS; }
}

test('client: trial counts as PRO for features but not as a purchase', () => {
  delete require.cache[require.resolve('../js/premiumEntitlementService.js')];
  const svc = require('../js/premiumEntitlementService.js');
  withState({ currentUser: { id: 'a' }, userProfile: { id: 'a', premium_active: false, pro_trial_started_at: new Date(NOW - DAY).toISOString(), pro_trial_until: new Date(NOW + 6 * DAY).toISOString() }, familyProfiles: [] }, () => {
    const i = svc.getProTrialInfo(NOW);
    assert.equal(i.active, true);
    assert.equal(i.daysLeft, 6);
    assert.equal(i.eligible, false);
    assert.equal(svc.hasPurchasedPro(), false);
  });
  withState({ currentUser: { id: 'a' }, userProfile: { id: 'a', premium_active: false }, familyProfiles: [{ id: 'b', pro_trial_started_at: '2026-10-01T00:00:00Z', pro_trial_until: '2026-10-08T00:00:00Z' }] }, () => {
    const i = svc.getProTrialInfo(NOW);
    assert.equal(i.active, false);
    assert.equal(i.used, true);
    assert.equal(i.eligible, false);
  });
  withState({ currentUser: { id: 'a' }, userProfile: { id: 'a', premium_active: false }, familyProfiles: [] }, () => {
    assert.equal(svc.getProTrialInfo(NOW).eligible, true);
    assert.equal(svc.isPremium(), false);
  });
});

test('nudge: counts only hand-typed transactions of this month', () => {
  const P = require('../js/proTrialService.js');
  const now = new Date('2026-11-23T10:00:00Z');
  const tx = [];
  for (let i = 0; i < 9; i++) tx.push({ id: 'm' + i, date: '2026-11-0' + (i + 1), type: 'expense', user_id: 'a' });
  tx.push({ id: 'bank', date: '2026-11-10', bank_transaction_id: 'x', user_id: 'a' });
  tx.push({ id: 'rec', date: '2026-11-10', templateId: 't', user_id: 'a' });
  tx.push({ id: 'demo_1', date: '2026-11-10', user_id: 'a' });
  tx.push({ id: 'old', date: '2026-10-30', user_id: 'a' });
  tx.push({ id: 'partner', date: '2026-11-11', user_id: 'b' });
  tx.push({ id: 'del', date: '2026-11-11', user_id: 'a', status: 'deleted' });
  assert.equal(P.countManualThisMonth(tx, now, 'a'), 9);
  tx.push({ id: 'm10', date: '2026-11-22', user_id: 'a' });
  assert.equal(P.countManualThisMonth(tx, now, 'a'), P.NUDGE_AFTER);
});

test('reminder stats: bank-recorded transactions since the trial started', () => {
  const P = require('../js/proTrialService.js');
  const list = P.autoRecordedSince([
    { id: 1, date: '2026-11-20', bank_transaction_id: 'a' },
    { id: 2, date: '2026-11-14', bank_transaction_id: 'b' },
    { id: 3, date: '2026-11-21' },
    { id: 4, date: '2026-11-22', bank_transaction_id: 'c' }
  ], Date.parse('2026-11-16T09:00:00Z'));
  assert.deepEqual(list.map(t => t.id), [4, 1]);
});

test('welcome shows only on a device that never signed in', () => {
  const W = require('../js/welcomeIntro.js');
  assert.equal(W.shouldShowWelcome({}), true);
  assert.equal(W.shouldShowWelcome({ seen: true }), false);
  assert.equal(W.shouldShowWelcome({ hasCachedUser: true }), false);
  assert.equal(W.shouldShowWelcome({ guest: true }), false);
  assert.equal(W.shouldShowWelcome({ isRedirect: true }), false);
});
