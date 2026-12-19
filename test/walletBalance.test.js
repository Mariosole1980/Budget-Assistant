const { test } = require('node:test');
const assert = require('node:assert');

global.window = global;
global.state = { lang: 'el', accounts: [], transactions: [], currentUser: { id: 'u1' } };
global.normalizeString = require('../js/utils.js').normalizeString;
global.getDisplayCurrency = () => 'EUR';
global.CurrencyService = {
  toBase: t => parseFloat(t.amount) || 0,
  displayAmount: t => parseFloat(t.amount) || 0
};
const T = require('../js/transactionScopeService.js');
global.walletsLiquidity = T.walletsLiquidity;
const FHE = require('../js/financialHealthEngine.js');

const local = (y, m, d, h) => new Date(y, m - 1, d, h || 12).toISOString();
const NOW = new Date(2026, 11, 19, 18);
const tx = (date, type, amount, account_from, more) => Object.assign({ id: date + type + amount + account_from, date, type, amount, account_from, category: 'x' }, more);

test('A wallet without a declared balance has no estimate, whatever is stored', () => {
  const card = { id: 'c', name: 'Κάρτα', type: 'card', balance: -36776.92 };
  state.accounts = [card];
  assert.strictEqual(T.walletBalanceEstimate(card, [], NOW), null);
  assert.deepStrictEqual(T.walletsLiquidity([card], [], NOW), { known: false, total: 0, declared: 0 });
});

test('A declared balance follows only what happened after it was declared', () => {
  const bank = { id: 'b', name: 'Τράπεζα', type: 'bank', balance: 1000, balance_set_at: local(2026, 12, 10, 12) };
  const cash = { id: 'm', name: 'Μετρητά', type: 'cash', balance: 0 };
  state.accounts = [bank, cash];
  const txs = [
    tx('2026-12-05', 'expense', 500, 'Τράπεζα'),                                              // before
    tx('2026-12-10', 'expense', 7, 'Τράπεζα', { created_at: local(2026, 12, 10, 9) }),        // same day, already inside
    tx('2026-12-10', 'expense', 30, 'Τράπεζα', { created_at: local(2026, 12, 10, 15) }),      // same day, later
    tx('2026-12-12', 'income', 200, 'Τράπεζα'),
    tx('2026-12-13', 'transfer', 100, 'Τράπεζα', { account_to: 'Μετρητά' }),
    tx('2026-12-14', 'expense', 999, 'Τράπεζα', { status: 'deleted' }),
    tx('2026-12-28', 'expense', 400, 'Τράπεζα')                                               // not yet
  ];
  assert.strictEqual(T.walletBalanceEstimate(bank, txs, NOW), 1070);
  // Moving money to cash keeps it available; only the two real movements count.
  assert.strictEqual(T.walletsLiquidity(state.accounts, txs, NOW).total, 1170);
  // A month earlier: the 500 and the 7 had not been spent yet.
  assert.strictEqual(T.walletsLiquidity(state.accounts, txs, new Date(2026, 11, 1)).total, 1507);
});

test('Card payments lower the available money even when the card has no balance', () => {
  const bank = { id: 'b', name: 'Τράπεζα', type: 'bank', balance: 1000, balance_set_at: local(2026, 12, 10) };
  const card = { id: 'c', name: 'Κάρτα', type: 'card', balance: -36776.92 };
  const inv = { id: 'i', name: 'Μετοχές', type: 'investment', balance: 5000, balance_set_at: local(2026, 12, 10) };
  state.accounts = [bank, card, inv];
  const txs = [tx('2026-12-15', 'expense', 60, 'Κάρτα'), tx('2026-12-16', 'transfer', 100, 'Τράπεζα', { account_to: 'Μετοχές' })];
  assert.strictEqual(T.walletsLiquidity(state.accounts, txs, NOW).total, 840);
  assert.strictEqual(T.walletBalanceEstimate(inv, txs, NOW), 5100);
});

test('Two members with the same wallet name do not share movements', () => {
  const mine = { id: '1', name: 'Μετρητά', type: 'cash', user_id: 'u1', balance: 100, balance_set_at: local(2026, 12, 1) };
  const theirs = { id: '2', name: 'Μετρητά', type: 'cash', user_id: 'u2', balance: 50, balance_set_at: local(2026, 12, 1) };
  state.accounts = [mine, theirs];
  const txs = [tx('2026-12-05', 'expense', 10, 'Μετρητά', { user_id: 'u1' }), tx('2026-12-06', 'expense', 20, 'Μετρητά', { user_id: 'u2' })];
  assert.strictEqual(T.walletBalanceEstimate(mine, txs, NOW), 90);
  assert.strictEqual(T.walletBalanceEstimate(theirs, txs, NOW), 30);
  assert.strictEqual(T.walletsLiquidity(state.accounts, txs, NOW).total, 120);
  assert.strictEqual(T.walletMonthSpending(mine, txs, NOW), 10);
});

test('Month spending leaves out other months, transfers and future rows', () => {
  const bank = { id: 'b', name: 'Τράπεζα', type: 'bank' };
  state.accounts = [bank];
  const txs = [tx('2026-12-02', 'expense', 55.01, 'Τράπεζα'), tx('2026-11-30', 'expense', 10, 'Τράπεζα'), tx('2026-12-30', 'expense', 10, 'Τράπεζα'),
    tx('2026-12-03', 'transfer', 10, 'Τράπεζα', { account_to: 'Μετρητά' }), tx('2026-12-03', 'income', 10, 'Τράπεζα')];
  assert.strictEqual(T.walletMonthSpending(bank, txs, NOW), 55.01);
});

test('Score: without a declared balance it comes from the other two pillars', () => {
  const txs = [];
  ['2026-09', '2026-10', '2026-11'].forEach(m => { txs.push(tx(m + '-01', 'income', 2000, 'Τράπεζα'), tx(m + '-10', 'expense', 1600, 'Τράπεζα')); });
  const bank = { id: 'b', name: 'Τράπεζα', type: 'bank', balance: 0 };
  const unknown = FHE.calculateFinancialHealthScore(txs, [bank], true, NOW);
  assert.strictEqual(unknown.cushionKnown, false);
  // savings 80, stability 100 → (80×0,4 + 100×0,2) ÷ 0,6
  assert.ok(Math.abs(unknown.score - 52 / 0.6) < 1e-6, String(unknown.score));
  const known = FHE.calculateFinancialHealthScore(txs, [Object.assign({}, bank, { balance: 4800, balance_set_at: local(2026, 12, 19) })], true, NOW);
  assert.strictEqual(known.cushionKnown, true);
  assert.ok(Math.abs(known.lifestyleRunway - 3) < 1e-9);
  assert.ok(Math.abs(known.score - (32 + 20 + 20)) < 1e-6, String(known.score));
});
