// Live updates: catchUpTransactions() brings in rows a partner or auto-record
// wrote while realtime was not connected, re-renders, and raises the
// "X added a transaction" notification — without a manual refresh.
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
global.navigator = { onLine: true };
global.state = { currentUser: null, supabaseClient: null, lang: 'el' };
Object.assign(global, require('../js/utils.js'));
Object.assign(global, require('../js/dataIntegrityService.js'));
global.promiseTimeout = (p) => p;
global.compareTransactions = (a, b) => String(b.date || '').localeCompare(String(a.date || ''));
const Service = require('../js/supabaseRealtimeService.js');

const ME = 'aaaaaaaa-0000-4000-8000-000000000001';
const PARTNER = 'bbbbbbbb-0000-4000-8000-000000000002';
const FAMILY = 'ffffffff-0000-4000-8000-000000000003';

// Minimal PostgREST-like client: table → rows returned for any query.
function fakeClient(tables) {
  const calls = [];
  return {
    calls,
    from(table) {
      const q = { table, filters: [] };
      const api = {
        select() { return api; }, eq() { return api; }, in() { return api; }, order() { return api; },
        limit() { return api; }, or(f) { q.filters.push(f); return api; }, gt() { return api; },
        then(res, rej) {
          calls.push(q);
          const data = typeof tables[table] === 'function' ? tables[table](q) : (tables[table] || []);
          return Promise.resolve({ data, error: null }).then(res, rej);
        }
      };
      return api;
    }
  };
}

function setup(rows) {
  localStorage.clear();
  const existing = [{ id: 't-old', user_id: ME, amount: 5, type: 'expense', date: '2026-11-20', status: 'active', updated_at: '2026-11-20T10:00:00Z' }];
  state.transactions = existing.slice();
  localStorage.setItem('offline_transactions', JSON.stringify(existing));
  localStorage.setItem('sync_last_full_ts', String(Date.now()));
  localStorage.setItem('sync_deleted_reconcile_v1841', '1'); // one-time reconcile already done
  Service.setIncrementalSyncEnabled(true);
  Service.saveSyncCursors({ transactions: { ts: '2026-11-20T10:00:00Z', id: 't-old' }, transactions_tombstones: { ts: '2026-11-20T10:00:00Z', id: 'x' } });
  state.currentUser = { id: ME };
  state.userProfile = { family_id: FAMILY };
  state.partnerProfile = { id: PARTNER };
  let served = false;
  state.supabaseClient = fakeClient({
    // Only the incremental query (it carries an or-filter) gets the rows; the
    // schema probe (select updated_at limit 1) gets nothing.
    transactions: (q) => { if (!q.filters.length || served) return []; served = true; return rows; },
    sync_tombstones: []
  });
  const seen = { renders: 0, notified: [] };
  global.updateUI = () => { seen.renders++; };
  global.calculateInitialBalances = () => {};
  global.notifyPartnerTransaction = (tx) => { seen.notified.push(tx.id); };
  return seen;
}

test('a partner transaction appears and notifies without a refresh', async () => {
  const now = new Date().toISOString();
  const seen = setup([{ id: 't-new', user_id: PARTNER, family_id: FAMILY, amount: 6, type: 'expense', date: '2026-11-21', status: 'active', created_at: now, updated_at: now }]);
  const changed = await Service.catchUpTransactions('test');
  assert.equal(changed, true);
  assert.ok(state.transactions.some(t => t.id === 't-new'), 'row applied to state');
  assert.equal(seen.renders, 1, 're-rendered once');
  assert.deepEqual(seen.notified, ['t-new'], 'partner notification raised');
  assert.equal(Service.getSyncCursors().transactions.id, 't-new', 'cursor advanced');
});

test('an auto-recorded (own) transaction appears without notifying', async () => {
  const now = new Date().toISOString();
  const seen = setup([{ id: 't-auto', user_id: ME, amount: 6.9, type: 'expense', date: '2026-11-21', status: 'active', bank_transaction_id: 'notif:abc', created_at: now, updated_at: now }]);
  assert.equal(await Service.catchUpTransactions('auto-record'), true);
  assert.ok(state.transactions.some(t => t.id === 't-auto'));
  assert.equal(seen.renders, 1);
  assert.deepEqual(seen.notified, []);
});

test('nothing new: no re-render, still cheap', async () => {
  const seen = setup([]);
  assert.equal(await Service.catchUpTransactions('poll'), false);
  assert.equal(seen.renders, 0);
  const txCalls = state.supabaseClient.calls.filter(c => c.table === 'transactions');
  assert.equal(txCalls.length, 1, 'a single small request');
});

test('concurrent calls share one request', async () => {
  const now = new Date().toISOString();
  setup([{ id: 't-x', user_id: PARTNER, family_id: FAMILY, amount: 1, type: 'expense', date: '2026-11-21', status: 'active', created_at: now, updated_at: now }]);
  const [a, b] = await Promise.all([Service.catchUpTransactions('resume'), Service.catchUpTransactions('subscribed')]);
  assert.equal(a, b);
  assert.equal(state.supabaseClient.calls.filter(c => c.table === 'transactions').length, 1);
});
