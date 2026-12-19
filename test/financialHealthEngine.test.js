const { test } = require('node:test');
const assert = require('node:assert');

// Mock dependencies
const BAUtils = require('../js/utils.js');
global.normalizeString = BAUtils.normalizeString;

global.state = {
  lang: 'el'
};

global.CurrencyService = {
  toBase(t) {
    return parseFloat(t.amount) || 0;
  }
};

global.isTransferTransaction = function (t) {
  return t && (t.type === 'transfer' || !!t.transfer_id);
};

global.formatCurrency = function (val) {
  return Number(val).toFixed(2);
};

global.walletsLiquidity = require('../js/transactionScopeService.js').walletsLiquidity;
const FinancialHealthEngine = require('../js/financialHealthEngine.js');

test('FinancialHealthEngine exports all expected functions', () => {
  assert.strictEqual(typeof FinancialHealthEngine.classifyCategory, 'function');
  assert.strictEqual(typeof FinancialHealthEngine.calculateFinancialHealthScore, 'function');
  assert.strictEqual(typeof FinancialHealthEngine.calculateForecasting, 'function');
});

test('FinancialHealthEngine.classifyCategory distinguishes essential vs lifestyle categories', () => {
  const c1 = FinancialHealthEngine.classifyCategory('Σπίτι / Ενοίκιο');
  assert.strictEqual(c1.isEssential, true);
  assert.strictEqual(c1.isLifestyle, false);

  const c2 = FinancialHealthEngine.classifyCategory('Supermarket & Τρόφιμα');
  assert.strictEqual(c2.isEssential, true);

  const c3 = FinancialHealthEngine.classifyCategory('Διασκέδαση & Bar');
  assert.strictEqual(c3.isEssential, false);
  assert.strictEqual(c3.isLifestyle, true);

  const c4 = FinancialHealthEngine.classifyCategory('Shopping / Ρούχα');
  assert.strictEqual(c4.isEssential, false);
  assert.strictEqual(c4.isLifestyle, true);
});

test('FinancialHealthEngine.calculateFinancialHealthScore handles empty transactions gracefully', () => {
  const res = FinancialHealthEngine.calculateFinancialHealthScore([], [], false);
  assert.strictEqual(res.score, null);
  assert.strictEqual(res.isNoData, true);
  assert.strictEqual(res.displayScore, '--');
});

test('FinancialHealthEngine.calculateFinancialHealthScore calculates score for active finances', () => {
  const now = new Date();
  const year = now.getFullYear();
  const monthStr = String(now.getMonth() + 1).padStart(2, '0');

  const transactions = [
    { id: '1', date: `${year}-${monthStr}-01`, type: 'income', amount: 3000, category: 'Μισθός' },
    { id: '2', date: `${year}-${monthStr}-05`, type: 'expense', amount: 800, category: 'Ενοίκιο' },
    { id: '3', date: `${year}-${monthStr}-10`, type: 'expense', amount: 400, category: 'Supermarket' }
  ];

  const res = FinancialHealthEngine.calculateFinancialHealthScore(transactions, [], false);
  assert.ok(res.score >= 70, `Expected score >= 70, got ${res.score}`);
  assert.ok(res.savingsRate > 0.5);
  assert.strictEqual(typeof res.label, 'string');
});

test('FinancialHealthEngine.calculateForecasting computes run-rate projections', () => {
  const now = new Date();
  const year = now.getFullYear();
  const monthStr = String(now.getMonth() + 1).padStart(2, '0');

  const transactions = [
    { id: '1', date: `${year}-${monthStr}-01`, type: 'income', amount: 2000 },
    { id: '2', date: `${year}-${monthStr}-05`, type: 'expense', amount: 1000 }
  ];

  const forecast = FinancialHealthEngine.calculateForecasting(transactions, false);
  assert.strictEqual(typeof forecast, 'object');
  if (now.getMonth() === 11) {
    // December: year-end review instead of a run-rate projection.
    assert.strictEqual(forecast.isYearEnd, true);
    assert.ok(forecast.actualSavings >= 1000);
    return;
  }
  assert.ok(forecast.currentYearSavings >= 1000);
  assert.ok(forecast.projectedSavings >= forecast.currentYearSavings);
  assert.ok(forecast.bestCaseSavings >= forecast.projectedSavings);
  assert.ok(forecast.worstCaseSavings <= forecast.projectedSavings);
});

// --- v2 rules (Dec 2026): complete months, all-time cushion, month-vs-months stability ---
function ym(ref, back) {
  const d = new Date(ref.getFullYear(), ref.getMonth() - back, 1);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
}

test('FHS v2: the running month does not inflate the savings rate', () => {
  const ref = new Date(2026, 11, 18, 12);
  const tx = [];
  // Three complete months: 2000 in, 1600 out (20% kept).
  [1, 2, 3].forEach(b => {
    tx.push({ date: `${ym(ref, b)}-01`, type: 'income', amount: 2000, category: 'Μισθός' });
    tx.push({ date: `${ym(ref, b)}-10`, type: 'expense', amount: 1600, category: 'Σπίτι' });
  });
  // Running month: salary in, almost nothing spent yet.
  tx.push({ date: `${ym(ref, 0)}-01`, type: 'income', amount: 2000, category: 'Μισθός' });
  tx.push({ date: `${ym(ref, 0)}-05`, type: 'expense', amount: 100, category: 'Καφές' });
  const r = FinancialHealthEngine.calculateFinancialHealthScore(tx, [], true, ref);
  assert.ok(Math.abs(r.savingsRate - 0.2) < 1e-9, `rate ${r.savingsRate}`);
  assert.ok(Math.abs(r.savingsRateScore - 80) < 1e-9);
  assert.strictEqual(r.details.provisional, false);
  assert.strictEqual(r.details.basisKeys.length, 3);
});

test('FHS v2: the cushion is the declared balance moved by what came after, across years', () => {
  const ref = new Date(2027, 0, 10, 12); // 10 January: a new year has just started
  const tx = [];
  for (let b = 1; b <= 6; b++) {
    tx.push({ date: `${ym(ref, b)}-01`, type: 'income', amount: 3000, category: 'Μισθός' });
    tx.push({ date: `${ym(ref, b)}-03`, type: 'expense', amount: 1000, category: 'Ενοίκιο' });
  }
  const accounts = [{ name: 'Bank', type: 'bank', balance: 1000, balance_set_at: new Date(2026, 5, 15).toISOString() }, { name: 'Stocks', type: 'investment', balance: 50000, balance_set_at: new Date(2026, 5, 15).toISOString() }];
  const r = FinancialHealthEngine.calculateFinancialHealthScore(tx, accounts, true, ref);
  // 6 × 2000 saved + 1000 declared (investments left out) = 13000; spending 1000/month.
  assert.strictEqual(r.liquidBalance, 13000);
  assert.ok(Math.abs(r.lifestyleRunway - 13) < 1e-9);
  assert.strictEqual(r.emergencyFundScore, 100);
});

test('FHS v2: stability compares the last complete month with the months before it', () => {
  const ref = new Date(2026, 11, 18, 12);
  const tx = [];
  [2, 3, 4].forEach(b => tx.push({ date: `${ym(ref, b)}-10`, type: 'expense', amount: 1000, category: 'Σπίτι' }));
  tx.push({ date: `${ym(ref, 1)}-10`, type: 'expense', amount: 1250, category: 'Σπίτι' }); // +25%
  tx.push({ date: `${ym(ref, 0)}-02`, type: 'expense', amount: 10, category: 'Σπίτι' });
  const r = FinancialHealthEngine.calculateFinancialHealthScore(tx, [], true, ref);
  assert.strictEqual(r.details.stabilityProvisional, false);
  assert.ok(Math.abs(r.details.expenseDeviation - 0.25) < 1e-9);
  assert.ok(Math.abs(r.expenseTrendScore - 60) < 1e-6, `stability ${r.expenseTrendScore}`);
});

test('FHS v2: future-dated entries do not count yet', () => {
  const ref = new Date(2026, 11, 18, 12);
  const tx = [
    { date: `${ym(ref, 1)}-01`, type: 'income', amount: 1000, category: 'Μισθός' },
    { date: `${ym(ref, 1)}-02`, type: 'expense', amount: 500, category: 'Σπίτι' },
    { date: `${ym(ref, 0)}-28`, type: 'expense', amount: 99999, category: 'Σπίτι' }
  ];
  const bank = { name: 'Bank', type: 'bank', balance: 0, balance_set_at: new Date(2026, 9, 1).toISOString() };
  const r = FinancialHealthEngine.calculateFinancialHealthScore(tx, [bank], true, ref);
  assert.strictEqual(r.liquidBalance, 500);
});

test('FHS v2: classifyCategory treats bills, groceries and transport as essential', () => {
  ['ΛΟΓΑΡΙΑΣΜΟΙ', '🍔 Τρόφιμα', 'ΜΕΤΑΦΟΡΕΣ', 'Βενζίνη', 'ΔΟΣΗ ΔΑΝΕΙΟΥ', 'ΕΝΦΙΑ'].forEach(c =>
    assert.strictEqual(FinancialHealthEngine.classifyCategory(c).isEssential, true, c));
  assert.strictEqual(FinancialHealthEngine.classifyCategory('Διασκέδαση').isEssential, false);
});
