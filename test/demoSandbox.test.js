// Reported 2026-12-19: opening the live demo while signed in showed the visitor's
// real account under a "LIVE DEMO" bar. The demo must never reach real storage.
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const D = require('../js/demoSandbox.js');
const read = (f) => fs.readFileSync(path.join(__dirname, '..', f), 'utf8');

function store(init) {
  const m = new Map(Object.entries(init || {}));
  return {
    getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => { m.set(k, String(v)); },
    removeItem: (k) => { m.delete(k); }, key: (i) => [...m.keys()][i] ?? null,
    get length() { return m.size; }, dump: () => Object.fromEntries(m)
  };
}
const SIGNED_IN = {
  cached_current_user: '{"id":"u1"}', 'sb-x-auth-token': 'secret', app_lang: 'en', app_theme: 'ocean',
  offline_transactions: '[{"id":"real1"}]', cacheBusted_v423: 'true'
};
const win = (search, real, cap) => ({ location: { search }, localStorage: real, Capacitor: cap, BroadcastChannel: function () { } });

test('demo while signed in: no session, no real data, nothing written back', () => {
  const real = store(SIGNED_IN);
  const w = win('?demo=true', real);
  D.boot(w);
  assert.equal(w.__baDemo, true);
  assert.equal(w.BroadcastChannel, undefined);
  for (const k of ['cached_current_user', 'sb-x-auth-token', 'offline_transactions']) assert.equal(w.localStorage.getItem(k), null);
  assert.equal(w.localStorage.getItem('app_lang'), 'en');
  assert.equal(w.localStorage.getItem('app_theme'), 'ocean');
  assert.equal(w.localStorage.getItem('auth_guest_mode'), 'true');
  w.localStorage.setItem('offline_transactions', '[{"id":"demo_1"}]');
  w.localStorage.clear();
  assert.deepEqual(real.dump(), SIGNED_IN);
});

test('normal page and Android app keep the real storage', () => {
  for (const w of [win('', store(SIGNED_IN)), win('?demo=true', store(SIGNED_IN), { isNativePlatform: () => true })]) {
    const before = w.localStorage;
    D.boot(w);
    assert.equal(w.localStorage, before);
    assert.equal(w.__baDemo, undefined);
    assert.deepEqual(before.dump(), SIGNED_IN);
  }
});

test('left-overs of the old demo: a signed-in user loses only the flags', () => {
  const s = store({ ...SIGNED_IN, ba_web_demo_active: 'true', auth_guest_mode: 'true', ba_ftux_status: 'demo_active' });
  D.cleanOldDemo(s);
  assert.deepEqual(s.dump(), SIGNED_IN);
});

test('left-overs of the old demo: signed out, samples go and own rows stay', () => {
  const s = store({ ba_web_demo_active: 'true', auth_guest_mode: 'true', offline_transactions: '[{"id":"demo_1"},{"id":"mine"}]' });
  D.cleanOldDemo(s);
  assert.deepEqual(s.dump(), { auth_guest_mode: 'true', offline_transactions: '[{"id":"mine"}]' });
  const g = store({ auth_guest_mode: 'true', offline_transactions: '[{"id":"demo_1"}]' });
  assert.equal(D.cleanOldDemo(g), false, 'a guest who never opened the web demo is left alone');
});

test('index.html loads it before every other script; app trusts only its flag', () => {
  const html = read('index.html');
  assert.match(html.match(/<script[^>]*>/)[0], /js\/demoSandbox\.js/);
  assert.ok(!html.includes('ba_web_demo_active'));
  assert.match(read('js/appInitService.js'), /const isDemo = window\.__baDemo === true;/);
});

test('an app update during the demo reloads into the demo, not into the account', () => {
  const html = read('index.html');
  for (const k of ['_sw', '_new', '_ctrl']) assert.ok(html.includes(`(window.__baDemo ? '?demo=true&' : '?') + '${k}='`), k);
});
