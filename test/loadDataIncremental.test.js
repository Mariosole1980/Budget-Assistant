// loadData() fetches only changed transactions when a local baseline exists,
// and falls back to the full fetch otherwise (egress per app open).
const test = require('node:test');
const assert = require('node:assert/strict');

function setup({ owner = 'u1', full = false, capable = true, fail = false } = {}) {
  const mem = { offline_transactions_owner: owner };
  global.localStorage = { getItem: k => (k in mem ? mem[k] : null), setItem: (k, v) => { mem[k] = String(v); }, removeItem: k => { delete mem[k]; } };
  const calls = { applied: null, saved: null };
  let cursors = { transactions: { ts: '2026-11-22T10:00:00Z', id: 'a' } };
  global.SupabaseRealtimeService = {
    ensureIncrementalSyncCapability: async () => capable,
    shouldFullSync: () => full,
    getSyncCursors: () => cursors,
    saveSyncCursors: (c) => { cursors = c; calls.saved = c; },
    getTableCursor: (c, t) => c[t] || null,
    fetchIncrementalTransactions: async () => { if (fail) throw new Error('net'); return { rows: [{ id: 'n1' }], nextCursor: { ts: '2026-11-23T08:00:00Z', id: 'n1' } }; },
    fetchIncrementalTombstones: async () => ({ rows: [], nextCursor: null }),
    applyIncrementalTransactions: (rows, tombs) => { calls.applied = { rows, tombs }; }
  };
  globalThis.SupabaseRealtimeService = global.SupabaseRealtimeService;
  delete require.cache[require.resolve('../js/dataLoaderService.js')];
  return { svc: require('../js/dataLoaderService.js'), calls };
}

test('changed rows only when this user owns the local copy and no full sync is due', async () => {
  const { svc, calls } = setup();
  assert.equal(await svc.loadChangedTransactionsOnly('u1'), true);
  assert.deepEqual(calls.applied.rows, [{ id: 'n1' }]);
  assert.deepEqual(calls.saved.transactions, { ts: '2026-11-23T08:00:00Z', id: 'n1' });
});

test('full fetch when the cache is another account, a full sync is due, unsupported, or on error', async () => {
  assert.equal(await setup({ owner: 'someone-else' }).svc.loadChangedTransactionsOnly('u1'), false);
  assert.equal(await setup({ owner: null }).svc.loadChangedTransactionsOnly('u1'), false);
  assert.equal(await setup({ full: true }).svc.loadChangedTransactionsOnly('u1'), false);
  assert.equal(await setup({ capable: false }).svc.loadChangedTransactionsOnly('u1'), false);
  const failing = setup({ fail: true });
  assert.equal(await failing.svc.loadChangedTransactionsOnly('u1'), false);
  assert.equal(failing.calls.applied, null);
});
