// App side of automatic recording: device registration, refresh on the native
// "recorded" event, sign-out, and the fallback to the review flow.
const test = require('node:test');
const assert = require('node:assert/strict');

const store = {};
global.localStorage = {
  getItem(k) { return Object.prototype.hasOwnProperty.call(store, k) ? store[k] : null; },
  setItem(k, v) { store[k] = String(v); },
  removeItem(k) { delete store[k]; }
};
global.state = { lang: 'el', currentUser: null, session: null };
global.document = { readyState: 'loading', addEventListener() {}, getElementById: () => null };

const calls = [];
let ingestStatus = { configured: false, queued: 0, deviceId: 'dev-0123456789abcdef' };
let pendingDrained = 0;
const plugin = {
  isNotificationAccessGranted: async () => ({ granted: true }),
  getPendingBankNotifications: async () => { pendingDrained += 1; return { notifications: [] }; },
  setBankNotificationEnabled: async () => ({}),
  addListener: (name, fn) => { calls.push(['addListener', name]); plugin._listeners[name] = fn; },
  _listeners: {},
  getIngestStatus: async () => ingestStatus,
  configureIngest: async (opts) => { calls.push(['configureIngest', opts]); ingestStatus = { ...ingestStatus, configured: true }; return { configured: true }; },
  clearIngest: async () => { calls.push(['clearIngest']); ingestStatus = { ...ingestStatus, configured: false }; return {}; },
  flushIngestQueue: async () => { calls.push(['flush']); }
};

global.window = global;
window.Capacitor = {
  isNativePlatform: () => true,
  getPlatform: () => 'android',
  Plugins: { BankNotification: plugin }
};

let fetchResponse = { status: 200, body: { ok: true, token: 'device-token-xyz' } };
const fetchCalls = [];
global.fetch = async (url, init) => {
  fetchCalls.push({ url, init });
  return { ok: fetchResponse.status === 200, status: fetchResponse.status, json: async () => fetchResponse.body };
};

global.BankNotificationParser = require('../js/bankNotificationParser.js');
const Service = require('../js/bankNotificationService.js');

test('registers the phone once the user is signed in and hands the token to Android', async () => {
  store.bank_notifications_reader_enabled = 'true';
  state.currentUser = { id: 'user-1' };
  state.session = { access_token: 'jwt-user-1' };

  const ok = await Service.ensureAutoRecordRegistered();

  assert.equal(ok, true);
  assert.equal(fetchCalls.length, 1);
  assert.equal(fetchCalls[0].url, 'https://www.budgetassistant.org/api/device-token');
  assert.equal(fetchCalls[0].init.headers.Authorization, 'Bearer jwt-user-1');
  assert.deepEqual(JSON.parse(fetchCalls[0].init.body), { deviceId: 'dev-0123456789abcdef' });
  assert.deepEqual(calls.find(c => c[0] === 'configureIngest')[1], { token: 'device-token-xyz', baseUrl: 'https://www.budgetassistant.org' });
  assert.equal(store.bank_autorecord_user, 'user-1');
  assert.ok(calls.some(c => c[0] === 'addListener' && c[1] === 'bankNotificationRecorded'));
});

test('already registered for this user → no new token, just flush the queue', async () => {
  fetchCalls.length = 0;
  calls.length = 0;
  const ok = await Service.ensureAutoRecordRegistered();
  assert.equal(ok, true);
  assert.equal(fetchCalls.length, 0);
  assert.ok(calls.some(c => c[0] === 'flush'));
});

test('another account on the same phone starts with it off; the first one finds it on', async () => {
  fetchCalls.length = 0;
  calls.length = 0;
  state.currentUser = { id: 'user-9' };
  state.session = { access_token: 'jwt-user-9' };
  assert.equal(await Service.ensureAutoRecordRegistered(), false, 'never asked for it');
  assert.equal(fetchCalls.length, 0);
  assert.ok(calls.some(c => c[0] === 'clearIngest'), 'the token of the first account is dropped');
  assert.equal(store.bank_notifications_reader_enabled, undefined);

  state.currentUser = { id: 'user-1' };
  state.session = { access_token: 'jwt-user-1' };
  assert.equal(await Service.ensureAutoRecordRegistered(), true);
  assert.equal(store.bank_notifications_reader_enabled, 'true');

  Service.onLogout();
  assert.equal(store.bank_notifications_reader_enabled, undefined, 'off while signed out');
  state.currentUser = { id: 'user-9' };
  Service.applyAccount();
  assert.equal(store.bank_notifications_reader_enabled, undefined);
  state.currentUser = { id: 'user-1' };
  Service.applyAccount();
  assert.equal(store.bank_notifications_reader_enabled, 'true');
  await new Promise(r => setTimeout(r, 20));
});

test('a different signed-in user who turned it on gets a fresh token', async () => {
  store['bank_notif_choice_user-2'] = 'true';
  fetchCalls.length = 0;
  state.currentUser = { id: 'user-2' };
  state.session = { access_token: 'jwt-user-2' };
  assert.equal(await Service.ensureAutoRecordRegistered(), true);
  assert.equal(fetchCalls.length, 1);
  assert.equal(store.bank_autorecord_user, 'user-2');
});

test('recorded event refreshes transactions and shows a toast; undo only refreshes', () => {
  const synced = [];
  const toasts = [];
  window.syncCloudTransactions = (force) => synced.push(force);
  window.showSyncToast = (msg) => toasts.push(msg);
  global.showSyncToast = window.showSyncToast;

  plugin._listeners.bankNotificationRecorded({ id: 'tx-1', type: 'expense', amount: 15.5, note: 'SKLAVENITIS' });
  assert.deepEqual(synced, [true]);
  assert.equal(toasts[0], '✓ Καταγράφηκε αυτόματα: −15,50 € · SKLAVENITIS');

  Service.handleRecordedEvent({ id: 'tx-1', undone: true });
  assert.deepEqual(synced, [true, true]);
  assert.equal(toasts.length, 1);
});

test('sign-out clears the token on the phone', () => {
  calls.length = 0;
  Service.onLogout();
  assert.ok(calls.some(c => c[0] === 'clearIngest'));
  assert.equal(store.bank_autorecord_user, undefined);
});

test('server not ready (e.g. migration missing) → registration fails, review flow stays', async () => {
  fetchResponse = { status: 500, body: { error: 'x' } };
  ingestStatus = { ...ingestStatus, configured: false };
  assert.equal(await Service.ensureAutoRecordRegistered(), false);

  // Toggle on: falls back to draining the captured queue for review.
  pendingDrained = 0;
  Service.handleToggle(true);
  await new Promise(r => setTimeout(r, 20));
  assert.ok(pendingDrained >= 1);
});

test('older APK without configureIngest keeps the review flow', async () => {
  const saved = plugin.configureIngest;
  delete plugin.configureIngest;
  try {
    assert.equal(await Service.ensureAutoRecordRegistered(), false);
  } finally {
    plugin.configureIngest = saved;
  }
});

test('disabled toggle → never registers', async () => {
  store.bank_notifications_reader_enabled = 'false';
  fetchCalls.length = 0;
  fetchResponse = { status: 200, body: { ok: true, token: 't' } };
  assert.equal(await Service.ensureAutoRecordRegistered(), false);
  assert.equal(fetchCalls.length, 0);
});

// Live status under the settings toggle.
function fakeStatusDom() {
  const el = (id) => ({ id, hidden: true, className: '', textContent: '' });
  const nodes = {
    'bank-notif-status': el('bank-notif-status'),
    'bank-notif-status-pill': el('bank-notif-status-pill'),
    'bank-notif-status-meta': el('bank-notif-status-meta'),
    'bank-notif-enable-btn': el('bank-notif-enable-btn')
  };
  global.document.getElementById = (id) => nodes[id] || null;
  return nodes;
}
const tick = () => new Promise(r => setTimeout(r, 0));

test('status shows "active" and the last recorded transaction when access is granted', async () => {
  const nodes = fakeStatusDom();
  store.bank_notifications_reader_enabled = 'true';
  plugin.isNotificationAccessGranted = async () => ({ granted: true });
  Service.handleRecordedEvent({ amount: 12.5, type: 'expense', note: 'SKLAVENITIS' });
  await tick(); await tick();
  assert.equal(nodes['bank-notif-status'].hidden, false);
  assert.match(nodes['bank-notif-status-pill'].className, /is-ok/);
  assert.match(nodes['bank-notif-status-pill'].textContent, /Ενεργή/);
  assert.match(nodes['bank-notif-status-meta'].textContent, /σήμερα \d\d:\d\d · −12,50 € · SKLAVENITIS/);
  assert.equal(nodes['bank-notif-enable-btn'].hidden, true);
});

test('status warns and offers the permission when Android access is missing', async () => {
  const nodes = fakeStatusDom();
  store.bank_notifications_reader_enabled = 'true';
  plugin.isNotificationAccessGranted = async () => ({ granted: false });
  Service.refreshBankNotificationStatus();
  await tick(); await tick();
  assert.equal(nodes['bank-notif-status'].hidden, false);
  assert.match(nodes['bank-notif-status-pill'].className, /is-warn/);
  assert.match(nodes['bank-notif-status-pill'].textContent, /Λείπει η άδεια/);
  assert.equal(nodes['bank-notif-enable-btn'].hidden, false);

  let opened = 0;
  plugin.requestNotificationAccess = async () => { opened += 1; return { opened: true }; };
  Service.openBankNotificationAccess();
  assert.equal(opened, 1);
});

test('status is hidden while the toggle is off', async () => {
  const nodes = fakeStatusDom();
  store.bank_notifications_reader_enabled = 'false';
  nodes['bank-notif-status'].hidden = false;
  Service.refreshBankNotificationStatus();
  await tick();
  assert.equal(nodes['bank-notif-status'].hidden, true);
  plugin.isNotificationAccessGranted = async () => ({ granted: true });
});
