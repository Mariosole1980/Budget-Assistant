const { test } = require('node:test');
const assert = require('node:assert');

// Mock localStorage
const mockStorage = {};
global.localStorage = {
  getItem: (key) => (key in mockStorage ? mockStorage[key] : null),
  setItem: (key, val) => { mockStorage[key] = String(val); },
  removeItem: (key) => { delete mockStorage[key]; },
  clear: () => { Object.keys(mockStorage).forEach(k => delete mockStorage[k]); }
};

// Mock window and state
global.window = global;
global.state = {
  currentUser: { id: 'test-user-123', email: 'test@example.com' },
  lang: 'el',
  supabaseClient: null
};

const OfflineImportService = require('../js/offlineImportService.js');

test('OfflineImportService exports all expected functions', () => {
  assert.strictEqual(typeof OfflineImportService.getOfflineGuestTransactions, 'function');
  assert.strictEqual(typeof OfflineImportService.saveOfflineGuestTransactions, 'function');
  assert.strictEqual(typeof OfflineImportService.updateOfflineImportSettingsRow, 'function');
  assert.strictEqual(typeof OfflineImportService.ensureOfflineImportModal, 'function');
  assert.strictEqual(typeof OfflineImportService.showOfflineImportPrompt, 'function');
  assert.strictEqual(typeof OfflineImportService.triggerManualOfflineImport, 'function');
  assert.strictEqual(typeof OfflineImportService.transferOfflineDataToAccount, 'function');
  assert.strictEqual(typeof OfflineImportService.syncLocalTransactionsToCloud, 'function');
});

test('OfflineImportService saves and retrieves guest transactions excluding demo ones', () => {
  global.localStorage.clear();
  assert.deepStrictEqual(OfflineImportService.getOfflineGuestTransactions(), []);

  const sample = [
    { id: 'guest-1', amount: 42, is_demo: false },
    { id: 'demo_123', amount: 10, is_demo: true },
    { id: 'guest-2', amount: 84 }
  ];

  OfflineImportService.saveOfflineGuestTransactions(sample);
  const retrieved = OfflineImportService.getOfflineGuestTransactions();
  assert.strictEqual(retrieved.length, 2);
  assert.strictEqual(retrieved[0].id, 'guest-1');
  assert.strictEqual(retrieved[1].id, 'guest-2');

  // Saving empty array removes the item
  OfflineImportService.saveOfflineGuestTransactions([]);
  assert.deepStrictEqual(OfflineImportService.getOfflineGuestTransactions(), []);
});

test('OfflineImportService.showOfflineImportPrompt returns null when count is zero', async () => {
  global.localStorage.clear();
  const res = await OfflineImportService.showOfflineImportPrompt('user-1', 'test@test.com', false);
  assert.strictEqual(res, null);
});

test('OfflineImportService.syncLocalTransactionsToCloud handles empty cache gracefully', async () => {
  global.localStorage.clear();
  await assert.doesNotReject(async () => {
    await OfflineImportService.syncLocalTransactionsToCloud('user-1');
  });
});

// Regression (v1797 on-device diagnostics): the user's own cloud transactions were
// treated as "local", so every start re-uploaded the whole history and then removed
// it from offline_transactions, leaving only the partner's items in the cache.
function mockUpsertClient(calls) {
  return {
    from: () => ({
      upsert: (batch) => { calls.push(batch.map(r => r.id)); return Promise.resolve({ error: null }); }
    })
  };
}

test('syncLocalTransactionsToCloud leaves own cloud transactions in the cache and does not re-upload them', async () => {
  global.localStorage.clear();
  const me = 'test-user-123';
  const own = Array.from({ length: 30 }, (_, i) => ({
    id: `0000000${i % 10}-aaaa-4aaa-8aaa-${String(100000000000 + i)}`, user_id: me, amount: 5 + i, date: '2026-11-01'
  }));
  const partner = [{ id: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', user_id: 'partner-1', amount: 9, date: '2026-11-02' }];
  localStorage.setItem('offline_transactions', JSON.stringify([...own, ...partner]));
  const calls = [];
  global.state.supabaseClient = mockUpsertClient(calls);

  await OfflineImportService.syncLocalTransactionsToCloud(me, { silent: true });

  assert.strictEqual(calls.length, 0, 'nothing should be uploaded');
  const cache = JSON.parse(localStorage.getItem('offline_transactions'));
  assert.strictEqual(cache.length, 31, 'cache keeps every transaction');
});

test('syncLocalTransactionsToCloud still uploads and clears genuinely local items', async () => {
  global.localStorage.clear();
  const me = 'test-user-123';
  const cloudOwn = { id: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc', user_id: me, amount: 12, date: '2026-11-03' };
  const localItem = { id: 'local_1700000000000', user_id: me, amount: 7, date: '2026-11-04' };
  const guestItem = { id: 'dddddddd-dddd-4ddd-8ddd-dddddddddddd', user_id: null, amount: 3, date: '2026-11-05' };
  localStorage.setItem('offline_transactions', JSON.stringify([cloudOwn, localItem, guestItem]));
  const calls = [];
  global.state.supabaseClient = mockUpsertClient(calls);

  await OfflineImportService.syncLocalTransactionsToCloud(me, { silent: true });

  assert.deepStrictEqual(calls.flat().sort(), [guestItem.id, localItem.id].sort());
  const cache = JSON.parse(localStorage.getItem('offline_transactions'));
  assert.deepStrictEqual(cache.map(t => t.id), [cloudOwn.id]);
});
