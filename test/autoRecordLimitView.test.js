// The app side of the free auto-recording limit: the waiting payments sheet.
const test = require('node:test');
const assert = require('node:assert/strict');

const View = require('../js/autoRecordLimitService.js');

const pending = [
  { id: 'sg-1', type: 'expense', amount: 18.4, currency: 'EUR', note: 'SKLAVENITIS', category: 'Σούπερ μάρκετ', created_at: new Date().toISOString() },
  { id: 'sg-2', type: 'expense', amount: 14.9, currency: 'EUR', note: 'WOLT <b>', category: 'Φαγητό', created_at: new Date().toISOString() }
];

test('sheet lists every waiting payment with ✓ and ✕, add-all and PRO', () => {
  global.state = { lang: 'el' };
  View._setData({ pending, usage: { count: 30, limit: 30, unlimited: false, month: '2027-01' } });
  const html = View._sheetHtml();
  assert.match(html, /2 πληρωμές περιμένουν/);
  assert.match(html, /τις 30 δωρεάν αυτόματες καταγραφές του Ιανουαρίου/);
  assert.match(html, /Νέες 30 την 1η Φεβρουαρίου/);
  assert.equal((html.match(/AutoRecordLimitService\.accept\('/g) || []).length, 2);
  assert.equal((html.match(/AutoRecordLimitService\.dismiss\('/g) || []).length, 2);
  assert.match(html, /Καταχώριση όλων/);
  assert.match(html, /Χωρίς όριο με PRO/);
  assert.match(html, /WOLT &lt;b&gt;/, 'merchant text is escaped');
  assert.match(html, /−18,40 €/);
});

test('sheet in a PRO household (partner left suggestions before buying) has no PRO button', () => {
  global.state = { lang: 'en' };
  View._setData({ pending: pending.slice(0, 1), usage: { count: 3, limit: 30, unlimited: true, month: '2027-02' } });
  const html = View._sheetHtml();
  assert.match(html, /1 payment is waiting/);
  assert.doesNotMatch(html, /No limit with PRO/);
  assert.doesNotMatch(html, /Add all/);
});

test('limit numbers match the server', async () => {
  const L = await import('../functions/api/_auto_record_limit.js');
  const P = require('../js/PremiumService.js');
  assert.equal(View.LIMIT, L.FREE_AUTO_RECORD_LIMIT);
  assert.equal(View.FROM, L.FREE_AUTO_RECORD_FROM);
  assert.equal(P.LIMITS.autoRecordFree, L.FREE_AUTO_RECORD_LIMIT);
});
