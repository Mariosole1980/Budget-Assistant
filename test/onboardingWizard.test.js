const test = require('node:test');
const assert = require('node:assert/strict');

// Global storage mock
const storage = {};
global.localStorage = {
  getItem: (k) => storage[k] || null,
  setItem: (k, v) => { storage[k] = String(v); },
  removeItem: (k) => { delete storage[k]; },
  clear: () => { for (const k of Object.keys(storage)) delete storage[k]; }
};

global.window = global;
global.document = {
  getElementById: () => ({ style: {}, classList: { add: () => {}, remove: () => {} }, innerHTML: '', value: '' }),
  querySelector: () => null,
  querySelectorAll: () => []
};

// Import onboardingWizard in CommonJS Node environment
const onboardingWizard = require('../js/onboardingWizard.js');

test('onboardingWizard Module Tests', async (t) => {

  await t.test('1. exports all expected functions and draft objects', () => {
    const expectedFns = [
      'getQuickStartProfile',
      'openQuickStartModal',
      'closeQuickStartModal',
      'setQsIncomeChip',
      'onQsIncomeInputChange',
      'nextQsStepFromIncome',
      'updateQsFixedTotal',
      'nextQsStepFromFixed',
      'renderQuickStartStep',
      'applyQuickStartProfile',
      'hasDemoData',
      'updateHeaderDemoBadge',
      'handleHeaderDemoClick',
      'onboardingAddDemoData',
      'onboardingCreateTransaction',
      'onboardingShowGuide',
      'onboardingClearDemoData',
      'onSubscreenShow_sync'
    ];

    expectedFns.forEach(fn => {
      assert.strictEqual(typeof onboardingWizard[fn], 'function', `Expected ${fn} to be a function`);
    });

    assert.ok(onboardingWizard._qsDraft, 'Draft profile object exists');
    assert.strictEqual(typeof onboardingWizard._qsDraft.monthly_income, 'number');
  });

  await t.test('2. getQuickStartProfile loads and parses stored profiles', () => {
    localStorage.clear();
    assert.strictEqual(onboardingWizard.getQuickStartProfile(), null);

    const sampleProfile = {
      monthly_income: 1800,
      is_household: false,
      target_savings: 300
    };
    localStorage.setItem('ba_quick_start_profile', JSON.stringify(sampleProfile));

    const loaded = onboardingWizard.getQuickStartProfile();
    assert.ok(loaded);
    assert.strictEqual(loaded.monthly_income, 1800);
    assert.strictEqual(loaded.target_savings, 300);
  });

  await t.test('3. hasDemoData correctly distinguishes real from sample/demo data', () => {
    global.state = {
      transactions: [],
      budgets: []
    };

    assert.strictEqual(onboardingWizard.hasDemoData(), false);

    // Add regular transaction
    global.state.transactions = [{ id: 'tx-100', amount: 50, is_demo: false }];
    assert.strictEqual(onboardingWizard.hasDemoData(), false);

    // Add demo transaction
    global.state.transactions = [{ id: 'demo_123', amount: 50 }];
    assert.strictEqual(onboardingWizard.hasDemoData(), true);

    // Add is_demo flag
    global.state.transactions = [{ id: 'tx-200', is_demo: true }];
    assert.strictEqual(onboardingWizard.hasDemoData(), true);

    // Clear tx and add demo budget
    global.state.transactions = [{ id: 'tx-100' }];
    global.state.budgets = [{ id: 'demo_budget_1' }];
    assert.strictEqual(onboardingWizard.hasDemoData(), true);
  });

  await t.test('4. setQsIncomeChip updates draft income', () => {
    onboardingWizard.setQsIncomeChip(2400);
    assert.strictEqual(onboardingWizard._qsDraft.monthly_income, 2400);
  });

  await t.test('5. nothing is filled in for the person', () => {
    const src = require('fs').readFileSync(require.resolve('../js/onboardingWizard.js'), 'utf8');
    assert.match(src, /monthly_income: 0,[\s\S]{0,80}rent: 0,/);
    assert.ok(!src.includes('|| 1200'));
  });

  await t.test('6. first transaction: picks a category the account has, or none', () => {
    const { FIRST_TX_CHOICES, firstTxCategory } = onboardingWizard;
    const by = id => FIRST_TX_CHOICES.find(c => c.id === id);
    const cats = ['🛒 Σούπερ Μάρκετ', '🍔 Τρόφιμα', '🏠 Σπίτι', '🚗 Μεταφορές'].map(name => ({ name, type: 'expense' }));
    assert.strictEqual(firstTxCategory(by('market'), cats), '🛒 Σούπερ Μάρκετ');
    assert.strictEqual(firstTxCategory(by('coffee'), cats), '🍔 Τρόφιμα');
    assert.strictEqual(firstTxCategory(by('eatout'), cats), '🍔 Τρόφιμα');
    assert.strictEqual(firstTxCategory(by('fuel'), cats), '🚗 Μεταφορές');
    assert.strictEqual(firstTxCategory(by('bill'), cats), '🏠 Σπίτι');
    assert.strictEqual(firstTxCategory(by('coffee'), [...cats, { name: 'Καφές', type: 'expense' }]), 'Καφές');
    assert.strictEqual(firstTxCategory(by('other'), cats), '');
    assert.strictEqual(firstTxCategory(by('fuel'), []), '');
  });

});
