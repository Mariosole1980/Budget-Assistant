// Auto-record set-up / stopped cards, the first recorded payment sheet and the
// weekly "did you know" tips (js/growthPromptsService.js).
const test = require('node:test');
const assert = require('node:assert/strict');

const DAY = 86400000;
function storage(init = {}) {
  const m = new Map(Object.entries(init));
  return { getItem: k => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)), removeItem: k => m.delete(k), _m: m };
}
function android({ signed = true, plugin = true } = {}) {
  global.window = {
    state: { lang: 'el', currentUser: signed ? { id: 'u1' } : null, transactions: [] },
    Capacitor: {
      isNativePlatform: () => true, getPlatform: () => 'android',
      Plugins: plugin ? { BankNotification: { configureIngest() {}, getIngestStatus() {}, isNotificationAccessGranted() {} } } : {}
    }
  };
}
const G = require('../js/growthPromptsService.js');

test('first day: card shows for a signed-in Android user who has not turned it on', () => {
  global.localStorage = storage();
  android();
  assert.equal(G._autoRecordCard({ granted: false }), 'onboard');
  android({ signed: false });
  assert.equal(G._autoRecordCard({ granted: false }), null, 'guests cannot auto-record');
  global.window = { state: {} };
  assert.equal(G._autoRecordCard({ granted: false }), null, 'never on iPhone / web');
});

test('first day: "Όχι τώρα" hides it; done users are not nagged about the battery', () => {
  global.localStorage = storage({ ar_onboard_dismissed: '1' });
  android();
  assert.equal(G._autoRecordCard({ granted: false }), null);
  global.localStorage = storage({ bank_notifications_reader_enabled: 'true' });
  assert.equal(G._autoRecordCard({ granted: true }), null, 'already working, not started from the card');
  global.localStorage = storage({ bank_notifications_reader_enabled: 'true', ar_onboard_started: '1' });
  assert.equal(G._autoRecordCard({ granted: true }), 'onboard', 'step 2 still to do');
  global.localStorage = storage({ bank_notifications_reader_enabled: 'true', ar_onboard_started: '1', ar_battery_done: '1' });
  assert.equal(G._autoRecordCard({ granted: true }), null, 'both steps done');
});

test('stopped: only when confirmed, or access was lost after it once worked', () => {
  android();
  global.localStorage = storage({ bank_notifications_reader_enabled: 'true' });
  assert.equal(G._autoRecordCard({ granted: true, confirmedStopped: false }), null);
  assert.equal(G._autoRecordCard({ granted: true, confirmedStopped: true }), 'stopped');
  assert.equal(G._autoRecordCard({ granted: false }), 'onboard', 'never granted yet: set-up, not "stopped"');
  global.localStorage = storage({ bank_notifications_reader_enabled: 'true', ar_access_seen: '1' });
  assert.equal(G._autoRecordCard({ granted: false }), 'no_access');
  global.localStorage = storage({ bank_notifications_reader_enabled: 'true', ar_access_seen: '1', ar_onboard_dismissed: '1' });
  assert.equal(G._autoRecordCard({ granted: true, confirmedStopped: true }), 'stopped', 'dismissing set-up never hides a stopped warning');
});

test('tips: none in the first week unless 20+ transactions', () => {
  const t0 = Date.parse('2026-12-01T10:00:00Z');
  global.window = { state: { transactions: [] }, openCashFlowCalendarModal() {}, openSubscriptionsHubModal() {}, openAdvisorChat() {} };
  global.localStorage = storage({ ba_first_seen_at: String(t0) });
  assert.equal(G._pickTip(window.state, t0 + 3 * DAY), null);
  window.state.transactions = new Array(20).fill({});
  assert.equal(G._pickTip(window.state, t0 + 3 * DAY).id, 'recurring');
});

test('tips: one a week, skipping tools already used or dismissed', () => {
  const t0 = Date.parse('2026-12-01T10:00:00Z');
  global.window = { state: { transactions: [], recurringTemplates: [{ id: 1 }] }, openCashFlowCalendarModal() {}, openSubscriptionsHubModal() {}, openAdvisorChat() {}, openNotesManager() {} };
  global.localStorage = storage({ ba_first_seen_at: String(t0), ba_tip_dismissed_cashflow: '1' });
  const first = G._pickTip(window.state, t0 + 8 * DAY);
  assert.equal(first.id, 'advisor', 'recurring in use, cashflow dismissed');
  assert.equal(G._pickTip(window.state, t0 + 8 * DAY).id, 'advisor', 'stays during the same visit');
  const kept = localStorage._m.get('ba_tip_last_at');
  assert.equal(G._pickTip(window.state, t0 + 10 * DAY), null, 'a day at most, even if the app is never closed');
  localStorage.setItem('ba_tip_last_at', kept);
  G._newVisit();
  assert.equal(G._pickTip(window.state, t0 + 9 * DAY), null, 'gone at the next visit');
  localStorage.setItem('ba_tip_last_at', String(t0 + 9 * DAY));
  assert.equal(G._pickTip(window.state, t0 + 12 * DAY), null, 'not again within the week');
  assert.equal(G._pickTip(window.state, t0 + 17 * DAY).id, 'notes', 'a shown tip never returns');
  G._newVisit();
  G._pickTip(window.state, t0 + 18 * DAY);
  assert.equal(G._pickTip(window.state, t0 + 4000 * DAY), null, 'nothing left to say');
});

test('tips: one left on screen by an older version is retired; none in the demo', () => {
  const t0 = Date.parse('2026-12-01T10:00:00Z');
  G._newVisit();
  global.window = { state: { transactions: [] }, openCashFlowCalendarModal() {} };
  global.localStorage = storage({ ba_first_seen_at: String(t0), ba_tip_current: 'cashflow', ba_tip_last_at: String(t0 + 8 * DAY) });
  assert.equal(G._pickTip(window.state, t0 + 10 * DAY), null);
  assert.equal(localStorage.getItem('ba_tip_dismissed_cashflow'), '1');
  global.localStorage = storage({ ba_first_seen_at: String(t0) });
  window.__baDemo = true;
  assert.equal(G._pickTip(window.state, t0 + 10 * DAY), null);
});

test('next steps: only after the welcome and a first transaction, and gone when done', () => {
  android();
  const st = window.state;
  global.localStorage = storage();
  st.transactions = [{ id: 'a', type: 'expense', date: '2026-01-01' }];
  assert.equal(G._startSteps({ granted: false }, st), null, 'people from before see nothing new');
  global.localStorage = storage({ ba_start_steps: '1' });
  st.transactions = [{ id: 'demo_1' }];
  assert.equal(G._startSteps({ granted: false }, st), null, 'sample data is not a first transaction');
  st.transactions = [{ id: 'a', type: 'expense', date: '2026-01-01' }];
  assert.deepEqual(G._startSteps({ granted: false }, st).map(s => s.id), ['auto', 'limit']);
  st.currentUser = null;
  assert.deepEqual(G._startSteps({ granted: false }, st).map(s => s.id), ['limit'], 'guests cannot auto-record');
  localStorage.setItem('ba_quick_start_profile', '{}');
  assert.equal(G._startSteps({ granted: false }, st), null);
  assert.equal(localStorage.getItem('ba_start_steps'), 'done');
});

test('first recorded payment: sheet once, then toasts', () => {
  const made = [];
  global.localStorage = storage();
  global.window = { state: {}, openModal: (id) => made.push(id) };
  const el = { id: '', className: '', style: {}, innerHTML: '', addEventListener() {} };
  global.document = { getElementById: () => null, createElement: () => el, body: { appendChild() {} } };
  assert.equal(G.maybeShowFirstRecorded({ id: 't1', amount: 23.4, type: 'expense', note: 'LIDL <b>', category: 'Σούπερ Μάρκετ' }), true);
  assert.deepEqual(made, ['first-recorded-modal']);
  assert.match(el.innerHTML, /−23,40 €/);
  assert.ok(!el.innerHTML.includes('<b>LIDL <b>'), 'note is escaped');
  assert.equal(G.maybeShowFirstRecorded({ id: 't2', amount: 5 }), false, 'only the first time');
  assert.equal(G.maybeShowFirstRecorded({ id: 't3', undone: true }), false);
  delete global.document;
});
