// After the update that stops deleted rows coming back, every device runs ONE
// full sync, so deletions it missed before (now behind the incremental cursor)
// are dropped at once instead of waiting for the daily reconcile.
const { test } = require('node:test');
const assert = require('node:assert/strict');

const store = {};
global.localStorage = {
  getItem: (k) => (k in store ? store[k] : null),
  setItem: (k, v) => { store[k] = String(v); },
  removeItem: (k) => { delete store[k]; },
  clear: () => { Object.keys(store).forEach(k => delete store[k]); }
};
global.window = global;
global.state = { transactions: [{ id: 't1' }] };
const Service = require('../js/supabaseRealtimeService.js');

test('a device with a recent full sync still runs one full reconcile, then goes back to incremental', () => {
  localStorage.clear();
  localStorage.setItem('offline_transactions', '[{"id":"t1"}]');
  Service.saveSyncCursors({ transactions: { ts: '2026-12-16T10:00:00Z', id: 'x' } });
  localStorage.setItem('sync_last_full_ts', String(Date.now()));
  assert.equal(Service.shouldFullSync(), true, 'first run after the update is a full sync');
  Service.markFullSyncDone();
  assert.equal(Service.shouldFullSync(), false, 'afterwards incremental again');
});
