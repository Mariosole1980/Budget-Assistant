// PRO pricing v2: Founders (first 50, 14,99 €), yearly (12,99 €/year, Play
// subscription → profiles.pro_until) and for ever (34,99 €).
const test = require('node:test');
const assert = require('node:assert/strict');
const PremiumService = require('../js/PremiumService.js');

const DAY = 86400000;
const NOW = Date.parse('2026-12-20T10:00:00Z');
const DB = { supabaseUrl: 'https://sb.test', serviceRoleKey: 'service-role' };
const USER = '11111111-1111-1111-1111-111111111111';

function res(status, body) {
  return { ok: status >= 200 && status < 300, status, json: async () => body, text: async () => JSON.stringify(body) };
}

test('plans and prices', () => {
  const P = PremiumService.PRO_PLANS;
  assert.deepEqual(Object.keys(P), ['founders', 'yearly', 'lifetime']);
  assert.equal(P.founders.price, 14.99);
  assert.equal(P.founders.productId, 'premium_lifetime');
  assert.equal(P.yearly.price, 12.99);
  assert.equal(P.yearly.productId, 'pro_yearly');
  assert.equal(P.yearly.type, 'SUBS');
  assert.equal(P.lifetime.price, 34.99);
  assert.equal(P.lifetime.productId, 'pro_lifetime');
  assert.equal(PremiumService.FOUNDERS_TOTAL, 50);
});

test('a running yearly period is PRO in the app and on the server; an ended one is not', async () => {
  const { aiTierForProfile } = await import('../functions/api/_plan_limits.js');
  const running = { premium_active: false, pro_until: new Date(Date.now() + 30 * DAY).toISOString() };
  const ended = { premium_active: false, pro_until: new Date(Date.now() - DAY).toISOString() };
  assert.equal(PremiumService.hasProYearly(running), true);
  assert.equal(PremiumService.isPremium(running), true);
  assert.equal(PremiumService.hasProYearly(ended), false);
  assert.equal(PremiumService.isPremium(ended), false);
  assert.equal(aiTierForProfile(running), 'pro');
  assert.equal(aiTierForProfile(ended), 'free');
  assert.equal(PremiumService.getAiTier(running, true), 'pro');
});

test('household PRO filter includes the yearly period', async () => {
  const { householdProFilter } = await import('../functions/api/_plan_limits.js');
  assert.equal(decodeURIComponent(householdProFilter(NOW)), '(premium_active.eq.true,pro_until.gt.2026-12-20T10:00:00.000Z,pro_trial_until.gt.2026-12-20T10:00:00.000Z)');
  assert.equal(decodeURIComponent(householdProFilter(NOW, false)), '(premium_active.eq.true,pro_trial_until.gt.2026-12-20T10:00:00.000Z)');
});

test('the trial is refused while the household pays yearly', async () => {
  const { startProTrial } = await import('../functions/api/_pro_trial.js');
  global.fetch = async (url) => {
    if (String(url).includes('id=eq.')) return res(200, [{ id: USER, family_id: null, premium_active: false, pro_until: new Date(NOW + 100 * DAY).toISOString() }]);
    throw new Error('unexpected ' + url);
  };
  assert.deepEqual(await startProTrial(DB, USER, NOW), { ok: false, reason: 'ALREADY_PRO' });
});

test('Founders counter: real numbers, closed when full, closed when unknown', async () => {
  const { normalizeFounders } = await import('../functions/api/_founders.js');
  assert.deepEqual(normalizeFounders({ total: 50, taken: 13 }), { total: 50, taken: 13, left: 37, open: true });
  assert.deepEqual(normalizeFounders({ total: 50, taken: 50 }), { total: 50, taken: 50, left: 0, open: false });
  assert.deepEqual(normalizeFounders({ total: 50, taken: 53 }), { total: 50, taken: 53, left: 0, open: false });
  assert.equal(normalizeFounders(null).open, false);
  assert.equal(normalizeFounders(null).unknown, true);
  assert.equal(normalizeFounders({ message: 'function does not exist' }).open, false);
});

test('web plans: Founders only while places are left; for ever always', async () => {
  const { resolveWebPlan, planFromMetadata, WEB_PLANS } = await import('../functions/api/_pro_web_plans.js');
  const open = { open: true }, full = { open: false };
  assert.equal(resolveWebPlan('founders', open).plan.amount, 14.99);
  assert.equal(resolveWebPlan(undefined, open).plan.key, 'founders', 'older app = Founders');
  assert.deepEqual(resolveWebPlan('founders', full), { ok: false, status: 409, error: 'FOUNDERS_FULL' });
  assert.deepEqual(resolveWebPlan(undefined, full), { ok: false, status: 409, error: 'FOUNDERS_FULL' });
  assert.equal(resolveWebPlan('lifetime', full).plan.amount, 34.99);
  assert.equal(resolveWebPlan('yearly', open).ok, false, 'yearly is not sold on the web');
  assert.equal(planFromMetadata({ plan: 'lifetime' }), 'lifetime');
  assert.equal(planFromMetadata({}), null, 'older checkouts are not counted as Founders');
  assert.equal(WEB_PLANS.founders.amount, PremiumService.PRO_PLANS.founders.price);
  assert.equal(WEB_PLANS.lifetime.amount, PremiumService.PRO_PLANS.lifetime.price);
});

function playWorld(world) {
  const log = { patches: [] };
  global.fetch = async (url, init = {}) => {
    const u = new URL(url);
    const method = (init.method || 'GET').toUpperCase();
    if (u.host === 'androidpublisher.googleapis.com') {
      if (u.pathname.endsWith(':acknowledge')) { log.ack = u.pathname; return res(200, {}); }
      const token = decodeURIComponent(u.pathname.split('/tokens/')[1]);
      return world.play[token] ? res(200, world.play[token]) : res(404, {});
    }
    if (u.pathname === '/rest/v1/play_subscriptions' && method === 'GET') {
      log.lastQuery = decodeURIComponent(u.search);
      const tok = u.searchParams.get('purchase_token');
      const prod = u.searchParams.get('product_id');
      let rows = world.tokens;
      if (tok) rows = rows.filter(r => 'eq.' + r.purchase_token === tok);
      if (prod) rows = rows.filter(r => 'eq.' + r.product_id === prod);
      return res(200, rows);
    }
    if (u.pathname === '/rest/v1/play_subscriptions' && method === 'POST') {
      const row = JSON.parse(init.body);
      world.tokens = world.tokens.filter(r => r.purchase_token !== row.purchase_token).concat([row]);
      return res(201, null);
    }
    if (u.pathname === '/rest/v1/profiles' && method === 'PATCH') {
      log.patches.push({ query: decodeURIComponent(u.search), body: JSON.parse(init.body) });
      return res(204, null);
    }
    throw new Error('unexpected ' + method + ' ' + url);
  };
  return log;
}

const yearly = (state, days) => ({
  subscriptionState: state,
  acknowledgementState: 'ACKNOWLEDGEMENT_STATE_PENDING',
  lineItems: [{ productId: 'pro_yearly', expiryTime: new Date(Date.now() + days * DAY).toISOString() }]
});

test('PRO yearly purchase sets pro_until and the plan, and acknowledges', async () => {
  const { activateSubscription } = await import('../functions/api/_play_subscriptions.js');
  const world = { play: { y1: yearly('SUBSCRIPTION_STATE_ACTIVE', 365) }, tokens: [] };
  const log = playWorld(world);
  const r = await activateSubscription({ db: DB, accessToken: 'g', packageName: 'p', userId: USER, purchaseToken: 'y1', productId: 'pro_yearly' });
  assert.equal(r.ok, true);
  assert.ok(r.pro_until);
  assert.equal(world.tokens[0].product_id, 'pro_yearly');
  assert.match(log.ack, /subscriptions\/pro_yearly\/tokens\/y1:acknowledge/);
  assert.deepEqual(log.patches[0].body, { pro_until: r.pro_until });
  assert.deepEqual(log.patches[1].body, { pro_plan: 'yearly' });
  assert.match(log.patches[1].query, /or=\(pro_plan\.is\.null,pro_plan\.eq\.yearly\)/, 'never overwrites Founders / for ever');
  assert.equal(log.patches.some(p => 'ai_plus_until' in p.body || 'premium_active' in p.body), false);
});

test('an AI Plus token cannot activate PRO yearly', async () => {
  const { activateSubscription } = await import('../functions/api/_play_subscriptions.js');
  const ai = yearly('SUBSCRIPTION_STATE_ACTIVE', 30);
  ai.lineItems[0].productId = 'ai_plus_monthly';
  playWorld({ play: { a1: ai }, tokens: [] });
  const r = await activateSubscription({ db: DB, accessToken: 'g', packageName: 'p', userId: USER, purchaseToken: 'a1', productId: 'pro_yearly' });
  assert.equal(r.ok, false);
  assert.equal(r.status, 400);
});

test('refresh reads only the token of that product and clears pro_until after expiry', async () => {
  const { refreshSubscription } = await import('../functions/api/_play_subscriptions.js');
  const world = {
    play: { y1: yearly('SUBSCRIPTION_STATE_EXPIRED', -2), a1: yearly('SUBSCRIPTION_STATE_ACTIVE', 20) },
    tokens: [
      { purchase_token: 'y1', user_id: USER, product_id: 'pro_yearly', expiry_time: '2026-01-01' },
      { purchase_token: 'a1', user_id: USER, product_id: 'ai_plus_monthly', expiry_time: '2027-01-01' }
    ]
  };
  const log = playWorld(world);
  const r = await refreshSubscription({ db: DB, accessToken: 'g', packageName: 'p', userId: USER, productId: 'pro_yearly' });
  assert.match(log.lastQuery, /product_id=eq\.pro_yearly/);
  assert.equal(r.pro_until, null);
  assert.deepEqual(log.patches[0].body, { pro_until: null });
});

function planList(opts) {
  delete require.cache[require.resolve('../js/planUpgradeView.js')];
  global.window = {
    PremiumService,
    Capacitor: opts.native ? { isNativePlatform: () => true } : undefined,
    getFoundersStatus: () => opts.founders,
    getSelectedProPlan: () => (opts.selected ? PremiumService.PRO_PLANS[opts.selected] : null)
  };
  global.state = { lang: 'el' };
  try {
    return require('../js/planUpgradeView.js').plansHtml();
  } finally {
    delete global.window;
    delete global.state;
  }
}

test('plan list: Founders open on Android — three plans, Founders first and chosen, real counter', () => {
  const html = planList({ native: true, founders: { total: 50, taken: 13, left: 37, open: true } });
  const order = [...html.matchAll(/data-plan="(\w+)"/g)].map(m => m[1]);
  assert.deepEqual(order, ['founders', 'yearly', 'lifetime']);
  assert.match(html, /class="pm-plan sel" data-plan="founders"/);
  assert.match(html, /Απομένουν 37 θέσεις/);
  assert.doesNotMatch(html, /από 50|pm-plan-bar/, 'never show how many are taken');
  assert.match(html, /Για πάντα/);
  assert.doesNotMatch(html, /Ισόβιο/);
  assert.doesNotMatch(html, /ΠΡΟΤΕΙΝΟΜΕΝΟ/);
});

test('plan list: Founders full — yearly recommended and chosen, Founders shown as taken', () => {
  const html = planList({ native: true, founders: { total: 50, taken: 50, left: 0, open: false } });
  const order = [...html.matchAll(/data-plan="(\w+)"/g)].map(m => m[1]);
  assert.deepEqual(order, ['yearly', 'lifetime']);
  assert.match(html, /class="pm-plan sel" data-plan="yearly"/);
  assert.match(html, /ΠΡΟΤΕΙΝΟΜΕΝΟ/);
  assert.match(html, /Περίπου 1,08 € τον μήνα/);
  assert.match(html, /Οι θέσεις εξαντλήθηκαν/);
});

test('plan list: on the web the yearly plan is not offered and the note says where to get it', () => {
  const html = planList({ native: false, founders: { total: 50, taken: 2, left: 48, open: true }, selected: 'lifetime' });
  const order = [...html.matchAll(/data-plan="(\w+)"/g)].map(m => m[1]);
  assert.deepEqual(order, ['founders', 'lifetime']);
  assert.match(html, /class="pm-plan sel" data-plan="lifetime"/);
  assert.match(html, /αγοράζεται από την εφαρμογή Android/);
});

test('plan list: counter unknown (before the migration) — no Founders at all', () => {
  const html = planList({ native: true, founders: { total: 50, taken: null, left: null, open: false, unknown: true } });
  assert.doesNotMatch(html, /Founders/);
});

test('the PRO screens no longer use the gold colours', () => {
  const fs = require('fs');
  const path = require('path');
  const root = path.join(__dirname, '..');
  for (const f of ['js/planUpgradeView.js', 'js/proTrialService.js']) {
    const src = fs.readFileSync(path.join(root, f), 'utf8');
    assert.doesNotMatch(src, /#fbbf24|#f59e0b|#ffc107|#d97706/i, f);
  }
  const css = fs.readFileSync(path.join(root, 'style.css'), 'utf8');
  for (const rule of ['.pm-btn-gold{', '.ptr-gold{', '.pm-price{', '.pm-status{']) {
    const line = css.slice(css.indexOf(rule), css.indexOf('}', css.indexOf(rule)));
    assert.doesNotMatch(line, /#fbbf24|#f59e0b|#ffc107|245,158,11/i, rule);
  }
});
