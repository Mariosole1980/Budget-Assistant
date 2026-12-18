const test = require('node:test');
const assert = require('node:assert/strict');
const W = require('../js/searchWebView.js');

test('the typed word is highlighted, accents and case ignored, text escaped', () => {
  assert.equal(W.highlight('ΦΑΡΜΑΚΕΙΟ', 'φαρμακ'), '<mark>ΦΑΡΜΑΚ</mark>ΕΙΟ');
  assert.equal(W.highlight('Καφές <b>', 'καφεσ'), '<mark>Καφές</mark> &lt;b&gt;');
  assert.equal(W.highlight('ΕΝΟΙΚΙΟ ΠΑΡΚΙΝΓΚ', 'παρκ'), 'ΕΝΟΙΚΙΟ <mark>ΠΑΡΚ</mark>ΙΝΓΚ');
  assert.equal(W.highlight('ΤΕΣΤ ΩΩΡΗΞΙΑΣ', 'φαρμακ'), 'ΤΕΣΤ ΩΩΡΗΞΙΑΣ');
  assert.equal(W.highlight('abc', ''), 'abc');
});

test('done first (newest first) with totals; future apart (nearest first); deleted left out', () => {
  const list = [
    { id: 1, date: '2026-11-16', type: 'expense', amount: 39.1 },
    { id: 2, date: '2028-04-16', type: 'expense', amount: 39.1 },
    { id: 3, date: '2026-12-16', type: 'expense', amount: 39.1 },
    { id: 4, date: '2027-01-16', type: 'expense', amount: 39.1 },
    { id: 5, date: '2026-12-03', type: 'income', amount: 288.36 },
    { id: 6, date: '2026-12-01', type: 'expense', amount: 5, status: 'deleted' }
  ];
  const m = W.buildModel(list, '2026-12-18');
  assert.deepEqual(m.done.map(t => t.id), [3, 5, 1]);
  assert.deepEqual(m.future.map(t => t.id), [4, 2]);
  assert.equal(Math.round(m.expense * 100), 7820);
  assert.equal(Math.round(m.income * 100), 28836);
});

test('grouped by month with income and expense per month', () => {
  const m = W.buildModel([
    { id: 1, date: '2026-12-16', type: 'expense', amount: 110 },
    { id: 2, date: '2026-12-03', type: 'income', amount: 288.36 },
    { id: 3, date: '2026-11-01', type: 'expense', amount: 110 }
  ], '2026-12-18');
  const g = W.byMonth(m.done);
  assert.deepEqual(g.map(x => x.key), ['2026-12', '2026-11']);
  assert.equal(g[0].income, 288.36);
  assert.equal(g[0].expense, 110);
  assert.equal(g[1].items.length, 1);
});

test('periods: this month, last month (across the year), year, custom', () => {
  const now = new Date(2027, 0, 10);
  assert.deepEqual(W.periodRange('month', now), { start: '2027-01-01', end: '2027-01-31' });
  assert.deepEqual(W.periodRange('prev', now), { start: '2026-12-01', end: '2026-12-31' });
  assert.deepEqual(W.periodRange('year', now), { start: '2027-01-01', end: '2027-12-31' });
  assert.deepEqual(W.periodRange('custom', now, '2026-05-01', ''), { start: '2026-05-01', end: '' });
  assert.deepEqual(W.periodRange('all', now), { start: '', end: '' });
});

test('recent searches: newest first, no duplicates (accents ignored), at most 6, short ones skipped', () => {
  let r = [];
  ['playstation', 'φαρμακείο', 'a', 'ΦΑΡΜΑΚΕΙΟ', 'x1', 'x2', 'x3', 'x4', 'x5'].forEach(q => { r = W.addRecent(r, q); });
  assert.deepEqual(r, ['x5', 'x4', 'x3', 'x2', 'x1', 'ΦΑΡΜΑΚΕΙΟ']);
});

test('nothing is listed until you type or pick a filter', () => {
  const base = { period: 'all', type: '', cat: '', acc: '', member: '', photo: '', min: '', max: '' };
  assert.equal(W.hasFilters(base), false);
  assert.equal(W.hasFilters({ ...base, period: 'month' }), true);
  assert.equal(W.hasFilters({ ...base, min: '100' }), true);
});

test('only wide web screens use it: the phone app keeps the old search', () => {
  assert.equal(W.shouldUse(), false); // no window in Node
  const src = require('node:fs').readFileSync(require('node:path').join(__dirname, '../js/searchWebView.js'), 'utf8');
  assert.match(src, /isNativePlatform\(\)\) return false/);
  assert.match(src, /web-mode'\) && window\.innerWidth >= 900/);
});
