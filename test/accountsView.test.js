const { test } = require('node:test');
const assert = require('node:assert');

// Mock browser globals
global.window = global;
global.document = {
  _elements: {},
  getElementById(id) {
    if (!this._elements[id]) {
      this._elements[id] = {
        id,
        innerHTML: '',
        value: '',
        style: {},
        classList: { contains: () => false, add: () => {}, remove: () => {}, toggle: () => {} },
        appendChild: () => {},
        matches: () => false
      };
    }
    return this._elements[id];
  },
  querySelector() {
    return { style: {}, classList: { contains: () => false, add: () => {}, remove: () => {}, toggle: () => {} } };
  },
  querySelectorAll() {
    return [];
  },
  createElement(tag) {
    return {
      tag,
      style: {},
      className: '',
      classList: { contains: () => false, add: () => {}, remove: () => {}, toggle: () => {} },
      setAttribute: () => {},
      appendChild: () => {},
      addEventListener: () => {}
    };
  }
};

global.state = {
  lang: 'el',
  accounts: [
    { id: 'acc-1', name: 'Alpha Bank', balance: 1500, type: 'bank' }
  ],
  transactions: []
};

global.TRANSLATIONS = require('../js/translations.js');
global.localStorage = { getItem: () => null, setItem: () => {} };
// In December the year-end review formats amounts with the app's global formatter.
global.formatCurrency = global.formatCurrency || ((v) => Number(v || 0).toFixed(2));
global.getActiveTransactions = () => [];
global.getDisplayCurrency = () => 'EUR';
global.getCurrencySymbol = () => '€';
global.formatDisplayAmount = (v) => String(v);
global.updateSafeToSpendUI = () => {};
global.getTransactionsBaseCurrency = () => 'EUR';
global.getAccountBalanceInBase = (acc) => acc ? (acc.balance || 0) : 0;
global.computeNetWorth = () => 1500;
global.renderIconGlyph = () => '🏦';
global.isTransferTransaction = () => false;
global.CurrencyService = {
  toBase: (t) => typeof t === 'object' ? (t.amount || 0) : (t || 0),
  displayAmount: (t) => typeof t === 'object' ? (t.amount || 0) : (t || 0),
  convert: (a) => a
};
global.displayAmountInDisplayCurrency = (amount) => amount;
global.getAccountDisplayName = (acc) => (acc ? acc.name : '');

global.walletsLiquidity = require('../js/transactionScopeService.js').walletsLiquidity;
const FHE = require('../js/financialHealthEngine.js');
global.calculateFinancialHealthScore = FHE.calculateFinancialHealthScore;
global.calculateForecasting = FHE.calculateForecasting;
global.classifyCategory = FHE.classifyCategory;

const AccountsView = require('../js/accountsView.js');

test('AccountsView exports renderAccountsTab function', () => {
  assert.strictEqual(typeof AccountsView.renderAccountsTab, 'function');
});

test('AccountsView.renderAccountsTab executes without throwing', () => {
  assert.doesNotThrow(() => {
    AccountsView.renderAccountsTab();
  });
});

test('Savings goal: December still shows what is missing, as one month left', () => {
  const g = AccountsView.computeSavingsGoal({ saved: 17575.34, target: 20000, avgMonthly: 1464.61, month: 11 });
  assert.strictEqual(g.pct, 88);
  assert.ok(Math.abs(g.requiredMonthly - 2424.66) < 0.01);
  assert.ok(Math.abs(g.monthsNeeded - 1.655) < 0.01);
  assert.strictEqual(g.achieved, false);
});

test('Savings goal: other months, reached goal, deficit and no 100% before the end', () => {
  const sep = AccountsView.computeSavingsGoal({ saved: 14000, target: 20000, avgMonthly: 1500, month: 8 });
  assert.strictEqual(sep.requiredMonthly, 2000);
  assert.strictEqual(sep.monthsNeeded, 4);
  const done = AccountsView.computeSavingsGoal({ saved: 21000, target: 20000, avgMonthly: 1500, month: 11 });
  assert.deepStrictEqual([done.pct, done.requiredMonthly, done.achieved], [100, 0, true]);
  const minus = AccountsView.computeSavingsGoal({ saved: -300, target: 1000, avgMonthly: -25, month: 5 });
  assert.deepStrictEqual([minus.pct, minus.monthsNeeded], [0, null]);
  assert.strictEqual(AccountsView.computeSavingsGoal({ saved: 9990, target: 10000, avgMonthly: 800, month: 11 }).pct, 99);
});
