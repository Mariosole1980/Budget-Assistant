const test = require('node:test');
const assert = require('node:assert');

// Load recurringModalService and recurringTemplateModalService
const { computeInstallmentEndDate } = require('../js/recurringModalService.js');
const { regenerateRecurringTemplateTransactions, formatInstallmentNote } = require('../js/recurringTemplateModalService.js');

test('Installments Scenario: End date calculation for 18 installments from 16/11/2026', () => {
  const endDate = computeInstallmentEndDate('2026-11-16', 18);
  assert.strictEqual(endDate, '2028-04-16', '18 installments starting Nov 16 2026 should end on Apr 16 2028');
});

test('Installments Scenario: Format installment notes with (X/N)', () => {
  assert.strictEqual(formatInstallmentNote('PlayStation 5', 1, 18), 'PlayStation 5 (1/18)');
  assert.strictEqual(formatInstallmentNote('PlayStation 5', 18, 18), 'PlayStation 5 (18/18)');
  assert.strictEqual(formatInstallmentNote('', 5, 12), 'Δόση 5/12');
  assert.strictEqual(formatInstallmentNote('PS5 (1/18)', 2, 18), 'PS5 (2/18)');
});

test('Installments Scenario: PS5 18 installments of 39.10 EUR across multi-year period', () => {
  const mockState = {
    transactions: [],
    categories: [],
    currentUser: { id: 'test-user-id' },
    isSupabaseEnabled: false
  };

  global.getState = () => mockState;
  global.state = mockState;
  global.window = {
    getState: () => mockState,
    state: mockState,
    saveTransactionOffline: (tx) => {
      const idx = mockState.transactions.findIndex(t => t.id === tx.id);
      if (idx !== -1) mockState.transactions[idx] = tx;
      else mockState.transactions.push(tx);
    },
    generateDeterministicUUID: (id, dt) => `${id}_${dt}`,
    computeCurrencyFields: () => {}
  };

  const ps5Template = {
    id: 'tmpl-ps5-18-inst',
    type: 'expense',
    amount: 39.10,
    currency: 'EUR',
    category: 'Shopping',
    note: 'PlayStation 5',
    preset: 'monthly',
    startDate: '2026-11-16',
    startYear: 2026,
    startMonth: 11,
    endType: 'installments',
    installmentsCount: 18,
    endDate: '2028-04-16',
    autoNumber: true
  };

  // 1. Generate all installments
  const createdCount = regenerateRecurringTemplateTransactions(ps5Template);
  assert.strictEqual(createdCount, 18, 'Should generate all 18 installments');
  assert.strictEqual(mockState.transactions.length, 18, '18 transactions stored in state');

  // Verify first installment
  const first = mockState.transactions[0];
  assert.strictEqual(first.date, '2026-11-16');
  assert.strictEqual(first.amount, 39.10);
  assert.strictEqual(first.note, 'PlayStation 5 (1/18)');

  // Verify 12th installment (Oct 2027)
  const twelfth = mockState.transactions[11];
  assert.strictEqual(twelfth.date, '2027-10-16');
  assert.strictEqual(twelfth.note, 'PlayStation 5 (12/18)');

  // Verify 18th installment (Apr 2028)
  const last = mockState.transactions[17];
  assert.strictEqual(last.date, '2028-04-16');
  assert.strictEqual(last.note, 'PlayStation 5 (18/18)');

  // Total sum of installments
  const totalAmount = mockState.transactions.reduce((sum, t) => sum + t.amount, 0);
  assert.strictEqual(Math.round(totalAmount * 100) / 100, 703.80, 'Total of 18 * 39.10 should be 703.80');

  // 2. Idempotency: regenerating again does not create duplicate transactions
  const createdAgain = regenerateRecurringTemplateTransactions(ps5Template);
  assert.strictEqual(createdAgain, 0, 'Should not duplicate already existing installments');
  assert.strictEqual(mockState.transactions.length, 18, 'Still 18 transactions in total');
});

test('Installments Scenario: Initial transaction exists before setting recurrence', () => {
  const initialTx = {
    id: 'tx-manual-initial',
    date: '2026-11-16',
    type: 'expense',
    amount: 39.10,
    currency: 'EUR',
    category: 'Shopping',
    note: 'PlayStation 5'
  };

  const mockState = {
    transactions: [initialTx],
    categories: [],
    currentUser: { id: 'test-user-id' },
    isSupabaseEnabled: false
  };

  global.getState = () => mockState;
  global.state = mockState;
  global.window = {
    getState: () => mockState,
    state: mockState,
    saveTransactionOffline: (tx) => {
      const idx = mockState.transactions.findIndex(t => t.id === tx.id);
      if (idx !== -1) mockState.transactions[idx] = tx;
      else mockState.transactions.push(tx);
    },
    generateDeterministicUUID: (id, dt) => `${id}_${dt}`,
    computeCurrencyFields: () => {}
  };

  const ps5Template = {
    id: 'tmpl-ps5-attach',
    type: 'expense',
    amount: 39.10,
    currency: 'EUR',
    category: 'Shopping',
    note: 'PlayStation 5',
    preset: 'monthly',
    startDate: '2026-11-16',
    startYear: 2026,
    startMonth: 11,
    endType: 'installments',
    installmentsCount: 18,
    endDate: '2028-04-16',
    autoNumber: true
  };

  regenerateRecurringTemplateTransactions(ps5Template);

  // Still exactly 18 transactions
  assert.strictEqual(mockState.transactions.length, 18);

  // Initial transaction was updated with recurring link and auto-numbered note
  const novTx = mockState.transactions.find(t => t.date === '2026-11-16');
  assert.ok(novTx);
  assert.strictEqual(novTx.recurring_template_id, 'tmpl-ps5-attach');
  assert.strictEqual(novTx.note, 'PlayStation 5 (1/18)');
});
