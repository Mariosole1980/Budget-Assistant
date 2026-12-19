// The one-time screen about automatic recording (js/autoRecordIntro.js).
const test = require('node:test');
const assert = require('node:assert/strict');
const I = require('../js/autoRecordIntro.js');
const G = require('../js/growthPromptsService.js');
const DAY = 86400000;

function setup(init = {}, over = {}) {
  const m = new Map(Object.entries(init));
  global.localStorage = { getItem: k => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)), removeItem: k => m.delete(k) };
  global.document = { getElementById: () => ({ classList: { add() {}, remove() {} } }) };
  global.window = {
    state: { lang: 'el', currentUser: { id: 'u1' }, transactions: [{ id: 'a' }], ...over },
    Capacitor: {
      isNativePlatform: () => true, getPlatform: () => 'android',
      Plugins: { BankNotification: { configureIngest() {}, getIngestStatus() {}, isNotificationAccessGranted: async () => ({ granted: false }) } }
    }
  };
}

test('shown to a signed-in Android user with a transaction who never chose', () => {
  setup();
  assert.equal(I._isDue(), true);
  setup({}, { transactions: [{ id: 'demo_1' }] });
  assert.equal(I._isDue(), false, 'before the first own transaction');
  setup({}, { currentUser: null });
  assert.equal(I._isDue(), false);
  setup();
  delete window.Capacitor;
  assert.equal(I._isDue(), false, 'iPhone / web');
});

test('never to someone who has it on, turned it off, or said "Όχι τώρα" before', () => {
  for (const s of [{ bank_notifications_reader_enabled: 'true' }, { bank_notifications_reader_enabled: 'false' }, { ar_onboard_dismissed: '1' }]) {
    setup(s);
    assert.equal(I._isDue(), false, JSON.stringify(s));
  }
});

test('being shown is enough: closing the app never brings it back', () => {
  setup();
  I._show();
  assert.equal(I._isDue(Date.now() + 4000 * DAY), false);
});

test('"Όχι τώρα" is for ever, and the cards stay quiet too', () => {
  setup({ ba_start_steps: '1' });
  I._show();
  I.dismiss();
  assert.equal(I._isDue(Date.now() + 4000 * DAY), false);
  assert.equal(G._autoRecordCard({ granted: false }), null);
  assert.deepEqual(G._startSteps({ granted: false }, window.state).map(s => s.id), ['limit']);
});

test('"Υπενθύμιση αργότερα" returns after 7 days; closed then, it is over', () => {
  setup();
  I._show();
  I.remindLater();
  assert.equal(I._isDue(Date.now() + 6 * DAY), false);
  assert.equal(I._isDue(Date.now() + 7 * DAY + 1000), true);
  assert.equal(G._autoRecordCard({ granted: false }), null, 'no card in the meantime');
  I._show();
  assert.equal(I._isDue(Date.now() + 8 * DAY), false);
});
