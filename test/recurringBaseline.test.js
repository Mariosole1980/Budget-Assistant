// After a fresh sign-in the local copy is empty until the cloud load ends.
// Recurring occurrences must not be generated then (they were re-created in
// the cloud as duplicates on 17/12/2026).
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');

const src = fs.readFileSync(path.join(__dirname, '..', 'app.js'), 'utf8');
const fnSrc = src.match(/function recurringBaselineReady\(\) \{[\s\S]*?\n\}/)[0];

function make(env) {
  const store = Object.assign({}, env.ls || {});
  const localStorage = { getItem: (k) => (k in store ? store[k] : null) };
  const window = { _initialDataLoaded: env.loaded };
  const state = env.state;
  // eslint-disable-next-line no-new-func
  return new Function('window', 'localStorage', 'state', fnSrc + '\nreturn recurringBaselineReady();')(window, localStorage, state);
}

const user = { id: 'u1' };

test('blocked right after sign-in: nothing loaded, no local copy', () => {
  assert.strictEqual(make({ loaded: false, ls: {}, state: { currentUser: user, transactions: [] } }), false);
});

test('blocked when the local copy is from another account or never fully synced', () => {
  assert.strictEqual(make({ loaded: false, ls: { offline_transactions_owner: 'u2', sync_last_full_ts: '5' }, state: { currentUser: user, transactions: [{}] } }), false);
  assert.strictEqual(make({ loaded: false, ls: { offline_transactions_owner: 'u1' }, state: { currentUser: user, transactions: [{}] } }), false);
});

test('allowed once this session loaded from the cloud', () => {
  assert.strictEqual(make({ loaded: true, ls: {}, state: { currentUser: user, transactions: [] } }), true);
});

test('allowed offline from a complete local copy of this user', () => {
  assert.strictEqual(make({ loaded: false, ls: { offline_transactions_owner: 'u1', sync_last_full_ts: '1797519984042' }, state: { currentUser: user, transactions: [{ id: 1 }] } }), true);
});

test('processRecurringTemplates checks the baseline before generating', () => {
  const head = src.match(/function processRecurringTemplates\(\) \{[\s\S]{0,300}/)[0];
  assert.match(head, /recurringBaselineReady\(\)/);
});
