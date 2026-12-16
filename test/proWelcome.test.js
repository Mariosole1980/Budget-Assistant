// PRO welcome screen (js/proWelcomeView.js), purchase recovery in the app
// (js/billingService.js) and the server side of a purchase (play-billing.js).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const W = require('../js/proWelcomeView.js');

const DAY = 86400000;
const root = path.join(__dirname, '..');
const read = (f) => fs.readFileSync(path.join(root, f), 'utf8');

test('Greek first names are greeted in the vocative', () => {
  const cases = {
    'Γιώργος': 'Γιώργο', 'Νίκος': 'Νίκο', 'Παύλος': 'Παύλο', 'Χρήστος': 'Χρήστο',
    'Αλέξανδρος': 'Αλέξανδρε', 'Νικόλαος': 'Νικόλαε', 'Μάριος': 'Μάριε', 'Γεώργιος': 'Γεώργιε',
    'Γιάννης': 'Γιάννη', 'Ηλίας': 'Ηλία', 'Κατερίνα': 'Κατερίνα', 'George': 'George'
  };
  for (const [n, v] of Object.entries(cases)) assert.equal(W.vocative(n), v, n);
});

test('the name comes from the profile, never from the email', () => {
  assert.equal(W.firstName({ display_name: 'Γιώργος Αθανασίου' }, 'g@x.gr'), 'Γιώργος');
  assert.equal(W.firstName({ display_name: 'ΓΙΏΡΓΟΣ' }, 'g@x.gr'), 'Γιώργος');
  assert.equal(W.firstName({ display_name: 'g13ath' }, 'g13ath@gmail.com'), '');
  assert.equal(W.firstName({ display_name: 'user_123' }, 'a@b.c'), '');
  assert.equal(W.firstName({}, 'a@b.c'), '');
});

test('a new Founder is shown the welcome once', () => {
  const now = Date.parse('2026-12-16T18:00:00Z');
  const me = { id: 'g', premium_active: true, pro_plan: 'founders', premium_purchased_at: '2026-12-16T16:30:00Z' };
  const src = W.proSource(me, [], now);
  assert.equal(src.kind, 'founders');
  assert.equal(src.own, true);
  assert.equal(W.decide(src, null, now), 'show');
  assert.equal(W.decide(src, W.signature(src), now), 'none');
});

test('people who were PRO long ago are not shown it after the update', () => {
  const now = Date.parse('2026-12-16T18:00:00Z');
  const old = { id: 'm', premium_active: true, pro_plan: 'lifetime', premium_purchased_at: '2026-06-01T10:00:00Z' };
  assert.equal(W.decide(W.proSource(old, [], now), null, now), 'skip');
  const legacy = { id: 'l', premium_active: true, pro_plan: null, premium_purchased_at: '2026-12-15T10:00:00Z' };
  assert.equal(W.decide(W.proSource(legacy, [], now), null, now), 'skip');
  assert.equal(W.decide(W.proSource({ id: 'f' }, [], now), null, now), 'none');
});

test('a household member sees that the household became PRO', () => {
  const now = Date.parse('2026-12-16T18:00:00Z');
  const me = { id: 'k', premium_active: true, premium_purchased_at: '2026-12-16T16:31:00Z', pro_plan: null };
  const buyer = { id: 'g', display_name: 'Γιώργος', premium_active: true, pro_plan: 'founders', premium_purchased_at: '2026-12-16T16:30:00Z' };
  const src = W.proSource(me, [buyer], now);
  assert.equal(src.own, false);
  assert.equal(src.kind, 'founders');
  assert.equal(W.decide(src, null, now), 'show');
});

test('PRO yearly counts from the start of the paid year', () => {
  const now = Date.parse('2026-12-16T18:00:00Z');
  const me = { id: 'y', pro_plan: 'yearly', pro_until: new Date(now + 364 * DAY).toISOString() };
  const src = W.proSource(me, [], now);
  assert.equal(src.kind, 'yearly');
  assert.equal(W.decide(src, null, now), 'show');
  const later = { id: 'y', pro_plan: 'yearly', pro_until: new Date(now + 200 * DAY).toISOString() };
  assert.equal(W.decide(W.proSource(later, [], now), null, now), 'skip');
});

test('the welcome texts exist in Greek and English, without «Ισόβιο»', () => {
  global.state = { lang: 'el', userProfile: { display_name: 'Γιώργος' }, currentUser: { email: 'g@x.gr' } };
  const el = W.texts({ kind: 'founders', own: true }, { founderNo: 1 });
  assert.match(el.title, /Καλώς ήρθες στο <b>PRO<\/b>, Γιώργο!/);
  assert.equal(el.chip, 'Founder #1 από 50');
  assert.equal(el.items.length, 4);
  global.state.lang = 'en';
  const en = W.texts({ kind: 'lifetime', own: true }, {});
  assert.match(en.title, /Welcome to <b>PRO<\/b>, Γιώργος!/);
  for (const t of [el, en]) assert.ok(!/Ισόβι/i.test(JSON.stringify(t)));
  delete global.state;
});

test('the app keeps a paid purchase until the server confirms it, and checks Google Play at start', () => {
  const src = read('js/billingService.js');
  assert.match(src, /async function finishPlayPurchase/);
  assert.match(src, /async function recoverPlayStorePurchases/);
  // The token is stored before the server is asked, not only after a failure.
  const fin = src.slice(src.indexOf('async function finishPlayPurchase'), src.indexOf('// At app start (Android)'));
  assert.ok(fin.indexOf('localStorage.setItem(key') < fin.indexOf('verifyPlayWithRetry('), 'stored before verify');
  // No acknowledgement before the server has granted PRO.
  assert.ok(fin.indexOf('sendAck') > fin.indexOf('if (ver.ok)'), 'ack only after success');
  assert.match(read('js/authService.js'), /recoverPlayStorePurchases\(\)/);
  assert.match(read('index.html'), /js\/proWelcomeView\.js/);
  assert.match(read('sw.js'), /'js\/proWelcomeView\.js'/);
});

test('the native plugin that lists Google Play purchases is registered', () => {
  const main = read('android/app/src/main/java/com/budgetassistant/app/MainActivity.java');
  assert.match(main, /registerPlugin\(PlayPurchasesPlugin\.class\)/);
  const plugin = read('android/app/src/main/java/com/budgetassistant/app/PlayPurchasesPlugin.java');
  assert.match(plugin, /@CapacitorPlugin\(name = "PlayPurchases"\)/);
  assert.match(plugin, /queryPurchasesAsync/);
});

test('the server acknowledges one-time purchases and alerts the owner', () => {
  const src = read('functions/api/play-billing.js');
  assert.match(src, /acknowledgeProduct\(accessToken, packageName, productId, purchaseToken\)/);
  assert.match(src, /title: '⚠️ Πληρωμή χωρίς ενεργοποίηση'/);
  assert.match(src, /'🎉 Νέος Founder: 14,99 €'/);
  // A repeated token does not move the purchase date (Founders order).
  assert.match(src, /alreadyGranted \? \{ ok: true \} : await grantHouseholdPremium/);
});
