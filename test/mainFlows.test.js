// Main flows, end to end through saveTransaction with a fake cloud:
// add → edit the same row (one row, same id, upsert twice, push "new" then
// "edited"), and a family save reaching every other member.
const test = require('node:test');
const assert = require('node:assert/strict');

function world({ familyProfiles = [], family = 'fam-1' } = {}) {
  const storage = new Map();
  global.localStorage = { getItem: k => (storage.has(k) ? storage.get(k) : null), setItem: (k, v) => storage.set(k, String(v)), removeItem: k => storage.delete(k) };
  const upserts = [];
  const pushes = [];
  global.promiseTimeout = (p) => p;
  global.mapTransactionToDb = (tx) => ({ ...tx });
  global.enqueueSyncMutation = () => {};
  global.dequeueSyncMutation = () => {};
  global.sendPartnerPushNotification = (tx, to, opts) => pushes.push({ id: tx.id, to, edited: !!(opts && opts.edited) });
  let n = 0;
  global.generateUUID = () => `tx-${++n}`;
  global.state = {
    transactions: [],
    currentUser: { id: 'me' },
    userProfile: { family_id: family },
    familyProfiles: [{ id: 'me' }, ...familyProfiles],
    activeAccountMode: 'family',
    isSupabaseEnabled: true,
    supabaseClient: { from: () => ({ upsert: (rows) => { upserts.push(rows[0]); return Promise.resolve({ error: null }); } }) }
  };
  global.window = { state: global.state, calculateInitialBalances() {}, updateUI() {}, updateHeaderSyncIcon() {}, _markRecentlySaved() {} };
  return { upserts, pushes };
}

const settle = () => new Promise(r => setTimeout(r, 20));

test('add then edit: one row, same id, family hears "new" then "edited"', async () => {
  const M = require('../js/transactionMutationService.js');
  const { upserts, pushes } = world({ familyProfiles: [{ id: 'partner' }] });

  const tx = { amount: '53', type: 'expense', category: '🧩ΔΙΑΦΟΡΑ ΕΞΟΔΑ', date: '2026-12-10', note: 'ΠΑΝΗΓΥΡΙ' };
  await M.saveTransaction(tx);
  await settle();
  assert.equal(state.transactions.length, 1);
  const id = state.transactions[0].id;
  assert.equal(upserts[0].family_id, 'fam-1');
  assert.equal(upserts[0].user_id, 'me');

  const edited = { ...state.transactions[0], amount: '68', note: 'ΠΑΝΗΓΥΡΙ ΚΑΡΔΙΤΣΑ' };
  await M.saveTransaction(edited);
  await settle();
  assert.equal(state.transactions.length, 1, 'an edit never adds a second row');
  assert.equal(state.transactions[0].id, id);
  assert.equal(state.transactions[0].amount, 68);
  assert.equal(upserts.length, 2);
  assert.equal(upserts[1].id, id, 'the edit updates the same cloud row');
  assert.deepEqual(pushes.map(p => [p.to, p.edited]), [['partner', false], ['partner', true]]);
});

test('family save reaches every other member, never the sender', async () => {
  const M = require('../js/transactionMutationService.js');
  const { pushes } = world({ familyProfiles: [{ id: 'partner' }, { id: 'teen' }] });
  await M.saveTransaction({ amount: 12, type: 'expense', category: '🚗 Μεταφορές', date: '2026-12-10' });
  await settle();
  assert.deepEqual(pushes.map(p => p.to).sort(), ['partner', 'teen']);
});

test('personal mode: no family id, no family push', async () => {
  const M = require('../js/transactionMutationService.js');
  const { upserts, pushes } = world({ familyProfiles: [{ id: 'partner' }] });
  state.activeAccountMode = 'personal';
  await M.saveTransaction({ amount: 9.31, type: 'expense', category: 'Καφές', date: '2026-12-10' });
  await settle();
  assert.equal(upserts[0].family_id, null);
  assert.equal(pushes.length, 0);
});
