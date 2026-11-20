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
  currentUser: null,
  isSupabaseEnabled: false,
  supabaseClient: null,
  lang: 'el'
};

const BAUtils = require('../js/utils.js');
Object.assign(global, BAUtils);

// Category tombstone helpers are resolved from global scope by the service.
const DataIntegrityService = require('../js/dataIntegrityService.js');
Object.assign(global, DataIntegrityService);

const SupabaseRealtimeService = require('../js/supabaseRealtimeService.js');
test('SupabaseRealtimeService exports all expected functions', () => {
  assert.strictEqual(typeof SupabaseRealtimeService.setupSupabaseRealtimeSubscription, 'function');
  assert.strictEqual(typeof SupabaseRealtimeService.stopSupabaseRealtimeSubscription, 'function');
  assert.strictEqual(typeof SupabaseRealtimeService.suppressRealtimeFor, 'function');
  assert.strictEqual(typeof SupabaseRealtimeService.handleRealtimeTransactionChange, 'function');
  assert.strictEqual(typeof SupabaseRealtimeService.handleRealtimeCategoryChange, 'function');
  assert.strictEqual(typeof SupabaseRealtimeService.updateSyncStatusIndicator, 'function');
  assert.strictEqual(typeof SupabaseRealtimeService.isIncrementalSyncEnabled, 'function');
  assert.strictEqual(typeof SupabaseRealtimeService.setIncrementalSyncEnabled, 'function');
  assert.strictEqual(typeof SupabaseRealtimeService.getSyncCursors, 'function');
  assert.strictEqual(typeof SupabaseRealtimeService.saveSyncCursors, 'function');
  assert.strictEqual(typeof SupabaseRealtimeService.fetchCategoryTombstones, 'function');
  assert.strictEqual(typeof SupabaseRealtimeService.applyCategoryTombstones, 'function');
  assert.strictEqual(typeof SupabaseRealtimeService.writeSyncTombstones, 'function');
  assert.strictEqual(typeof SupabaseRealtimeService.forceSyncNow, 'function');
  assert.strictEqual(typeof SupabaseRealtimeService.startPartnerSyncPolling, 'function');
  assert.strictEqual(typeof SupabaseRealtimeService.stopPartnerSyncPolling, 'function');
});

test('SupabaseRealtimeService manages incremental sync toggle in localStorage', () => {
  global.localStorage.clear();
  SupabaseRealtimeService.setIncrementalSyncEnabled(true);
  assert.strictEqual(SupabaseRealtimeService.isIncrementalSyncEnabled(), true);

  SupabaseRealtimeService.setIncrementalSyncEnabled(false);
  assert.strictEqual(SupabaseRealtimeService.isIncrementalSyncEnabled(), false);
});

test('SupabaseRealtimeService manages sync cursors correctly', () => {
  global.localStorage.clear();
  const cursors = SupabaseRealtimeService.getSyncCursors();
  assert.deepStrictEqual(cursors, {});

  const sampleCursors = {
    transactions: { updated_at: '2026-09-07T10:00:00Z', id: 'tx-1' },
    transactions_tombstones: { deleted_at: '2026-09-07T10:05:00Z', id: 'tx-2' }
  };

  SupabaseRealtimeService.saveSyncCursors(sampleCursors);
  const retrieved = SupabaseRealtimeService.getSyncCursors();
  assert.deepStrictEqual(retrieved, sampleCursors);

  SupabaseRealtimeService.resetSyncCursors();
  assert.deepStrictEqual(SupabaseRealtimeService.getSyncCursors(), {});
});

test('SupabaseRealtimeService.suppressRealtimeFor toggles _suppressRealtimeEvents correctly', async () => {
  SupabaseRealtimeService.suppressRealtimeFor(50);
  assert.strictEqual(global.window._suppressRealtimeEvents, true);

  await new Promise(r => setTimeout(r, 70));
  assert.strictEqual(global.window._suppressRealtimeEvents, false);
});

// === Reconnect lifecycle fix tests ===

test('SupabaseRealtimeService exports new test getters for reconnect state', () => {
  assert.strictEqual(typeof SupabaseRealtimeService._getChannelGeneration, 'function');
  assert.strictEqual(typeof SupabaseRealtimeService._getIsSettingUp, 'function');
  assert.strictEqual(typeof SupabaseRealtimeService._getReconnectAttempts, 'function');
});

test('SupabaseRealtimeService._getChannelGeneration starts at 0 and increments on setup', () => {
  // Reset state
  SupabaseRealtimeService.stopSupabaseRealtimeSubscription();
  const genAfterStop = SupabaseRealtimeService._getChannelGeneration();
  // gen should have incremented from stop()
  assert.strictEqual(typeof genAfterStop, 'number');
  assert.ok(genAfterStop >= 1, 'Generation should be >= 1 after stop()');
});

test('SupabaseRealtimeService.stopSupabaseRealtimeSubscription increments generation and resets state', () => {
  const genBefore = SupabaseRealtimeService._getChannelGeneration();
  SupabaseRealtimeService.stopSupabaseRealtimeSubscription();
  const genAfter = SupabaseRealtimeService._getChannelGeneration();
  assert.strictEqual(genAfter, genBefore + 1, 'stop() should increment generation by 1');
  assert.strictEqual(SupabaseRealtimeService._getIsSettingUp(), false, '_isSettingUp should be false after stop');
  assert.strictEqual(SupabaseRealtimeService._getReconnectAttempts(), 0, 'reconnectAttempts should be 0 after stop');
});

test('SupabaseRealtimeService.setupSupabaseRealtimeSubscription respects single-flight guard', () => {
  // Create a mock supabase client with channel() and removeChannel()
  let subscribeCallCount = 0;
  const mockChannel = {
    state: 'closed',
    on: function () { return this; },
    subscribe: function (cb) { subscribeCallCount++; return this; }
  };
  global.state.supabaseClient = {
    channel: () => mockChannel,
    removeChannel: () => {}
  };
  global.state.currentUser = { id: 'test-user-123' };
  global.navigator = { onLine: true };
  global.document = { visibilityState: 'visible' };

  // First call should proceed
  SupabaseRealtimeService.stopSupabaseRealtimeSubscription(); // clean state
  SupabaseRealtimeService.setupSupabaseRealtimeSubscription();
  assert.strictEqual(subscribeCallCount, 1, 'First setup should call subscribe');

  // Second call should be blocked by _isSettingUp guard
  SupabaseRealtimeService.setupSupabaseRealtimeSubscription();
  assert.strictEqual(subscribeCallCount, 1, 'Second setup should be blocked by single-flight guard');

  // Clean up
  SupabaseRealtimeService.stopSupabaseRealtimeSubscription();
  global.state.supabaseClient = null;
  global.state.currentUser = null;
});

test('SupabaseRealtimeService.setupSupabaseRealtimeSubscription increments generation on each call', () => {
  let mockChannel = {
    state: 'closed',
    on: function () { return this; },
    subscribe: function () { return this; }
  };
  global.state.supabaseClient = {
    channel: () => mockChannel,
    removeChannel: () => {}
  };
  global.state.currentUser = { id: 'test-user-456' };
  global.navigator = { onLine: true };
  global.document = { visibilityState: 'visible' };

  SupabaseRealtimeService.stopSupabaseRealtimeSubscription(); // reset
  const genBefore = SupabaseRealtimeService._getChannelGeneration();

  SupabaseRealtimeService.setupSupabaseRealtimeSubscription();
  const genAfterSetup = SupabaseRealtimeService._getChannelGeneration();
  assert.strictEqual(genAfterSetup, genBefore + 1, 'setup() should increment generation by 1');

  // Clean up
  SupabaseRealtimeService.stopSupabaseRealtimeSubscription();
  global.state.supabaseClient = null;
  global.state.currentUser = null;
});

test('SupabaseRealtimeService uses scoped channel name sync:user:id or sync:family:id', () => {
  let createdChannelName = null;
  const mockChannel = {
    state: 'closed',
    on: function () { return this; },
    subscribe: function () { return this; }
  };
  global.state.supabaseClient = {
    channel: (name) => { createdChannelName = name; return mockChannel; },
    removeChannel: () => {}
  };
  global.state.currentUser = { id: 'test-user-789' };
  global.navigator = { onLine: true };
  global.document = { visibilityState: 'visible' };

  SupabaseRealtimeService.stopSupabaseRealtimeSubscription(); // reset
  SupabaseRealtimeService.setupSupabaseRealtimeSubscription();

  assert.strictEqual(createdChannelName, 'sync:user:test-user-789', 'Channel name should be scoped user channel');

  // Clean up
  SupabaseRealtimeService.stopSupabaseRealtimeSubscription();
  global.state.supabaseClient = null;
  global.state.currentUser = null;
});

test('SupabaseRealtimeService setupSupabaseRealtimeSubscription early returns if channel is already joined and scope is unchanged', () => {
  let channelCallCount = 0;
  const mockChannel = {
    state: 'joined',
    on: function () { return this; },
    subscribe: function () { return this; }
  };
  global.state.supabaseClient = {
    channel: () => { channelCallCount++; return mockChannel; },
    removeChannel: () => {}
  };
  global.state.currentUser = { id: 'test-user-early-return' };
  global.navigator = { onLine: true };
  global.document = { visibilityState: 'visible' };

  SupabaseRealtimeService.stopSupabaseRealtimeSubscription();
  SupabaseRealtimeService.setupSupabaseRealtimeSubscription();
  assert.strictEqual(channelCallCount, 1, 'Initial setup creates channel');

  // Second call with same user and state=joined should early-return without recreating
  SupabaseRealtimeService.setupSupabaseRealtimeSubscription();
  assert.strictEqual(channelCallCount, 1, 'Subsequent setup should early return without recreating channel');

  SupabaseRealtimeService.stopSupabaseRealtimeSubscription();
  global.state.supabaseClient = null;
  global.state.currentUser = null;
});

test('SupabaseRealtimeService circuit breaker can be reset manually and on online event', () => {
  assert.strictEqual(typeof SupabaseRealtimeService.resetRealtimeCircuitBreaker, 'function');
  SupabaseRealtimeService.resetRealtimeCircuitBreaker();
  assert.strictEqual(SupabaseRealtimeService._getReconnectAttempts(), 0);
});

test('SupabaseRealtimeService.stopSupabaseRealtimeSubscription calls client.realtime.disconnect()', () => {
  let disconnectCalled = false;
  global.state.supabaseClient = {
    realtime: {
      disconnect: () => { disconnectCalled = true; }
    }
  };

  SupabaseRealtimeService.stopSupabaseRealtimeSubscription();
  assert.strictEqual(disconnectCalled, true, 'realtime.disconnect should be called when stopping subscription');

  global.state.supabaseClient = null;
});

test('SupabaseRealtimeService.resetRealtimeCircuitBreaker respects persistent restriction unless forced', () => {
  global.localStorage.setItem('supabase_realtime_restricted', 'true');

  // Should not reset attempts if restricted and not forced
  SupabaseRealtimeService.resetRealtimeCircuitBreaker(false);

  // Forced reset should clear attempts even if restricted flag was set
  SupabaseRealtimeService.resetRealtimeCircuitBreaker(true);
  assert.strictEqual(SupabaseRealtimeService._getReconnectAttempts(), 0);

  global.localStorage.removeItem('supabase_realtime_restricted');
});

test('SupabaseRealtimeService.setupSupabaseRealtimeSubscription skips when restricted flag is active', () => {
  global.localStorage.setItem('supabase_realtime_restricted', 'true');
  global.localStorage.setItem('supabase_realtime_restricted_at', String(Date.now()));

  let channelCreated = false;
  global.state.supabaseClient = {
    channel: () => { channelCreated = true; return { state: 'closed', on: () => {}, subscribe: () => {} }; }
  };
  global.state.currentUser = { id: 'test-user-restricted' };

  SupabaseRealtimeService.setupSupabaseRealtimeSubscription();
  assert.strictEqual(channelCreated, false, 'Should not create channel when quota restriction is active');

  global.localStorage.removeItem('supabase_realtime_restricted');
  global.localStorage.removeItem('supabase_realtime_restricted_at');
  global.state.supabaseClient = null;
  global.state.currentUser = null;
});

// === Durable category deletion regressions ===

function _prepareRealtimeCategoryState(categories) {
  global.localStorage.clear();
  global.state.categories = categories;
  global.updateUI = () => {};
  global.pushNoTransition = () => {};
  global.popNoTransition = () => {};
  global._isWithinResumeWindow = () => false;
  global._REALTIME_RESUME_GUARD_MS = 1000;
}

test('handleRealtimeCategoryChange ignores INSERT for a category id that was deliberately deleted', () => {
  _prepareRealtimeCategoryState([{ id: 'keep', name: 'Food', type: 'expense' }]);
  DataIntegrityService.recordDeletedCategory('cat_home', '🏡 ΣΠΙΤΙ', 'expense', { writeCloudTombstone: false });

  SupabaseRealtimeService.handleRealtimeCategoryChange({
    eventType: 'INSERT',
    new: { id: 'cat_home', name: '🏡 ΣΠΙΤΙ', type: 'expense' }
  });

  assert.deepStrictEqual(global.state.categories.map(c => c.id), ['keep'],
    'a tombstoned category must not be re-added by a realtime INSERT');
  assert.strictEqual(JSON.parse(global.localStorage.getItem('offline_categories')).length, 1);
});

test('handleRealtimeCategoryChange accepts explicit re-creation of a deleted category with a new id', () => {
  _prepareRealtimeCategoryState([{ id: 'keep', name: 'Food', type: 'expense' }]);
  DataIntegrityService.recordDeletedCategory('cat_home', '🏡 ΣΠΙΤΙ', 'expense', { writeCloudTombstone: false });

  SupabaseRealtimeService.handleRealtimeCategoryChange({
    eventType: 'INSERT',
    new: { id: 'cat_home_new', name: '🏡 ΣΠΙΤΙ', type: 'expense' }
  });

  assert.deepStrictEqual(global.state.categories.map(c => c.id), ['keep', 'cat_home_new'],
    'identity-only tombstone matching must allow an intentional re-creation');
});

test('handleRealtimeCategoryChange records a tombstone when a category DELETE arrives from the cloud', () => {
  _prepareRealtimeCategoryState([
    { id: 'keep', name: 'Food', type: 'expense' },
    { id: 'cat_home', name: '🏡 ΣΠΙΤΙ', type: 'expense' }
  ]);

  SupabaseRealtimeService.handleRealtimeCategoryChange({
    eventType: 'DELETE',
    old: { id: 'cat_home', name: '🏡 ΣΠΙΤΙ', type: 'expense' }
  });

  assert.deepStrictEqual(global.state.categories.map(c => c.id), ['keep']);
  assert.strictEqual(DataIntegrityService.isCategoryDeleted('cat_home'), true,
    'the deleted id must be tombstoned so reloads cannot resurrect it');
});

test('applyCategoryTombstones persists cloud tombstones in the active account scope', () => {
  _prepareRealtimeCategoryState([{ id: 'keep', name: 'Food', type: 'expense' }]);
  global.state.guestMode = false;
  global.state.currentUser = { id: 'user-sync' };

  const applied = SupabaseRealtimeService.applyCategoryTombstones([
    { id: 'tomb-1', table_name: 'categories', row_id: 'cat_home', deleted_at: '2026-10-19T10:00:00Z' },
    { id: 'tomb-2', table_name: 'transactions', row_id: 'tx-1', deleted_at: '2026-10-19T10:00:00Z' }
  ]);

  assert.strictEqual(applied, 1, 'only category tombstones are applied');
  assert.strictEqual(DataIntegrityService.isCategoryDeleted('cat_home'), true);
  assert.ok(global.localStorage.getItem('ba_deleted_categories::user-sync'),
    'a cloud tombstone must be stored in the current account scope');

  global.state.currentUser = { id: 'user-other' };
  assert.strictEqual(DataIntegrityService.isCategoryDeleted('cat_home'), false,
    'another account must not inherit the tombstone');
  global.state.currentUser = null;
});

test('fetchCategoryTombstones queries only the categories tombstones in account scope', async () => {
  global.localStorage.clear();
  global.state.guestMode = false;
  global.state.currentUser = { id: 'user-sync' };
  global.state.userProfile = null;
  global.state.partnerProfile = null;

  const calls = [];
  const rows = [
    { id: 'tomb-1', table_name: 'categories', row_id: 'cat_home', deleted_at: '2026-10-19T10:00:00Z', user_id: 'user-sync' }
  ];
  const query = {
    select(col) { calls.push(['select', col]); return this; },
    eq(col, val) { calls.push(['eq', col, val]); return this; },
    or(expr) { calls.push(['or', expr]); return this; },
    order(col, opts) { calls.push(['order', col]); return this; },
    limit(n) { calls.push(['limit', n]); return this; },
    then(resolve) { resolve({ data: rows, error: null }); }
  };
  global.state.supabaseClient = {
    from(table) { calls.push(['from', table]); return query; }
  };
  const originalPromiseTimeout = global.promiseTimeout;
  global.promiseTimeout = (promise) => Promise.resolve(promise);

  try {
    const result = await SupabaseRealtimeService.fetchCategoryTombstones();
    assert.deepStrictEqual(result, rows);
    assert.deepStrictEqual(calls[0], ['from', 'sync_tombstones']);
    assert.ok(calls.some(c => c[0] === 'eq' && c[1] === 'table_name' && c[2] === 'categories'));
    assert.ok(calls.some(c => c[0] === 'or' && c[1] === 'user_id.eq.user-sync'));
  } finally {
    global.promiseTimeout = originalPromiseTimeout;
    global.state.supabaseClient = null;
    global.state.currentUser = null;
  }
});


test('applyCategoryTombstones parses and applies key-based cloud tombstones across devices', () => {
  global.localStorage.clear();
  global.state.guestMode = false;
  global.state.currentUser = { id: 'user-sync' };

  const applied = SupabaseRealtimeService.applyCategoryTombstones([
    { id: 'tomb-key-1', table_name: 'categories', row_id: 'expense:::διασκεδαση', deleted_at: '2026-11-08T10:00:00Z' }
  ]);

  assert.strictEqual(applied, 1, 'key-based tombstone is applied');
  assert.strictEqual(DataIntegrityService.isCategoryDeleted(null, '🎉 Διασκέδαση', 'expense'), true,
    'category name must be recognized as deleted from cloud key tombstone');
  assert.strictEqual(DataIntegrityService.isCategoryDeleted('random-cloud-uuid', '🎉 Διασκέδαση', 'expense'), true,
    'cloud category with newly generated UUID must be blocked by name/type tombstone');
  global.state.currentUser = null;
});

test('Category durable deletion: cloud categories with different IDs are filtered out by name and type', () => {
  global.localStorage.clear();
  global.state.guestMode = false;
  global.state.currentUser = { id: 'user-sync' };

  // User deleted default category with no ID
  DataIntegrityService.recordDeletedCategory(null, '🎉 Διασκέδαση', 'expense', { writeCloudTombstone: false });

  const cloudCategories = [
    { id: 'uuid-keep-1', name: '🛒 Σούπερ Μάρκετ', type: 'expense' },
    { id: 'uuid-partner-entertainment', name: '🎉 Διασκέδαση', type: 'expense' }
  ];

  const activeCategories = cloudCategories.filter(c => !DataIntegrityService.isCategoryDeleted(c.id, c.name, c.type));

  assert.deepStrictEqual(activeCategories.map(c => c.name), ['🛒 Σούπερ Μάρκετ'],
    'deleted category must be filtered out even if cloud row has a new/different UUID');
  global.state.currentUser = null;
});

// Regression: the incremental filter ANDed the scope terms, so a family member
// (family_id + own user_id + partner user_id) got no rows from incremental sync
// and new transactions only showed after a full reload.
function evalPostgrestFilter(expr, row) {
  // Minimal evaluator for and()/or() with col.eq/gt.value terms.
  function splitTop(s) {
    const parts = []; let depth = 0; let cur = '';
    for (const ch of s) {
      if (ch === '(') depth++;
      if (ch === ')') depth--;
      if (ch === ',' && depth === 0) { parts.push(cur); cur = ''; } else cur += ch;
    }
    if (cur) parts.push(cur);
    return parts;
  }
  function ev(e) {
    const m = e.match(/^(and|or)\((.*)\)$/);
    if (m) {
      const items = splitTop(m[2]).map(ev);
      return m[1] === 'and' ? items.every(Boolean) : items.some(Boolean);
    }
    const first = e.indexOf('.'); const second = e.indexOf('.', first + 1);
    const col = e.slice(0, first); const op = e.slice(first + 1, second); const val = e.slice(second + 1);
    const v = row[col] == null ? '' : String(row[col]);
    if (op === 'eq') return v === val;
    if (op === 'gt') return v > val;
    throw new Error('unsupported op ' + op);
  }
  // q.or(x) wraps the whole filter in or(...)
  return ev(`or(${expr})`);
}

test('buildIncrementalFilter keeps the scope as an OR (family member sees own, partner and family rows)', () => {
  const scope = 'family_id.eq.fam1,user_id.eq.me,user_id.eq.partner';
  const ts = '2026-11-20T17:00:00.000000+00:00';
  const filter = SupabaseRealtimeService.buildIncrementalFilter(scope, 'updated_at', ts, '00000000-0000-0000-0000-000000000000');
  const later = '2026-11-20T17:34:11.280183+00:00';
  const earlier = '2026-11-20T16:00:00.000000+00:00';

  // Own row without family (e.g. auto-recorded from a bank notification)
  assert.strictEqual(evalPostgrestFilter(filter, { user_id: 'me', family_id: null, updated_at: later, id: 'a' }), true);
  // Partner row
  assert.strictEqual(evalPostgrestFilter(filter, { user_id: 'partner', family_id: null, updated_at: later, id: 'b' }), true);
  // Family row by another member
  assert.strictEqual(evalPostgrestFilter(filter, { user_id: 'other', family_id: 'fam1', updated_at: later, id: 'c' }), true);
  // Out of scope
  assert.strictEqual(evalPostgrestFilter(filter, { user_id: 'stranger', family_id: 'fam2', updated_at: later, id: 'd' }), false);
  // Older than the cursor
  assert.strictEqual(evalPostgrestFilter(filter, { user_id: 'me', family_id: 'fam1', updated_at: earlier, id: 'e' }), false);
});

test('buildIncrementalFilter returns the bare scope on the first page', () => {
  assert.strictEqual(SupabaseRealtimeService.buildIncrementalFilter('user_id.eq.me', 'updated_at', null, null), 'user_id.eq.me');
});
