// «Ποιος χρωστάει» in the transaction form: who paid, shared with some, the
// form's preview line, what is saved, and the list badge.
const test = require('node:test');
const assert = require('node:assert/strict');
const SU = require('../js/settleUpService.js');
const { computeSettleUp, previewExpense, sharesFor } = SU;

const N = 'nikos', E = 'eleni', G = 'giorgos', M = 'marios', V = 'vaso';
const exp = (o) => Object.assign({ type: 'expense', category: 'Φαγητό έξω', account_from: 'Card' }, o);
const run = (members, transactions, extra) => computeSettleUp(Object.assign({ members, transactions, year: 2026, month0: 11, startDate: '2026-12-01' }, extra));

test('paid_by: Βάσω records 60 € that Μάριος paid → Βάσω owes Μάριος 30 €', () => {
  const r = run([{ id: M, name: 'Μάριος' }, { id: V, name: 'Βάσω' }],
    [exp({ id: 1, user_id: V, paid_by: M, amount: 60, date: '2026-12-18' })]);
  assert.deepEqual(r.transfers, [{ from: V, to: M, amount: 30 }]);
  assert.equal(r.members.find(m => m.id === M).paid, 60);
});

test('paid_by of someone not taking part falls back to who recorded it', () => {
  const r = run([{ id: M, name: 'Μάριος' }, { id: V, name: 'Βάσω' }],
    [exp({ id: 1, user_id: V, paid_by: 'child', amount: 60, date: '2026-12-18' })]);
  assert.deepEqual(r.transfers, [{ from: M, to: V, amount: 30 }]);
});

test('split_with: 40 € dinner for Νίκος and Ελένη only, Γιώργος not charged', () => {
  const three = [{ id: N, name: 'Νίκος' }, { id: E, name: 'Ελένη' }, { id: G, name: 'Γιώργος' }];
  const r = run(three, [exp({ id: 1, user_id: N, amount: 40, date: '2026-12-18', split_with: [N, E] })]);
  assert.deepEqual(r.transfers, [{ from: E, to: N, amount: 20 }]);
  assert.equal(r.members.find(m => m.id === G).share, 0);
  assert.deepEqual(r.month.items[0].withIds, [N, E]);
});

test('split_with naming everyone (or nobody known) is the normal split', () => {
  const three = [{ id: N, name: 'Νίκος' }, { id: E, name: 'Ελένη' }, { id: G, name: 'Γιώργος' }];
  const all = run(three, [exp({ id: 1, user_id: N, amount: 90, date: '2026-12-18', split_with: [N, E, G] })]);
  const none = run(three, [exp({ id: 1, user_id: N, amount: 90, date: '2026-12-18', split_with: ['someone-else'] })]);
  const plain = run(three, [exp({ id: 1, user_id: N, amount: 90, date: '2026-12-18' })]);
  assert.deepEqual(all.transfers, plain.transfers);
  assert.deepEqual(none.transfers, plain.transfers);
  assert.equal(plain.transfers.length, 2);
});

test('split_with keeps the family ratio between the people sharing it', () => {
  const three = [{ id: N, name: 'Νίκος' }, { id: E, name: 'Ελένη' }, { id: G, name: 'Γιώργος' }];
  const shares = sharesFor({ split_with: [N, E] }, three, { [N]: 0.5, [E]: 0.25, [G]: 0.25 });
  assert.ok(Math.abs(shares[N] - 2 / 3) < 1e-9);
  assert.ok(Math.abs(shares[E] - 1 / 3) < 1e-9);
  assert.equal(shares[G], 0);
});

test('previewExpense: the line under the form', () => {
  const ctx = { members: [{ id: M, name: 'Μάριος' }, { id: V, name: 'Βάσω' }], myId: M, ratio: { [M]: 0.5, [V]: 0.5 } };
  assert.deepEqual(previewExpense(45, M, null, ctx), [{ from: V, to: M, amount: 22.5 }]);
  const ctx3 = { members: [{ id: N, name: 'Ν' }, { id: E, name: 'Ε' }, { id: G, name: 'Γ' }], myId: N, ratio: { [N]: 1 / 3, [E]: 1 / 3, [G]: 1 / 3 } };
  assert.deepEqual(previewExpense(40, N, [N, E], ctx3), [{ from: E, to: N, amount: 20 }]);
  assert.deepEqual(previewExpense(40, N, [N], ctx3), []);
  assert.deepEqual(previewExpense(0, N, null, ctx3), []);
});

test('form amount parsing', () => {
  const F = require('../js/settleUpFormView.js');
  assert.equal(F._parseAmount('80,00'), 80);
  assert.equal(F._parseAmount('1.234,50'), 1234.5);
  assert.equal(F._parseAmount('80.5'), 80.5);
  assert.equal(F._parseAmount(''), 0);
});

test('the form saves nothing when Settle-Up is off or the block is hidden', () => {
  const F = require('../js/settleUpFormView.js');
  assert.deepEqual(F.read(), {});
});

test('db mapping sends split / paid_by / split_with only when present', () => {
  global.state = { currentUser: { id: '11111111-1111-4111-8111-111111111111' }, userProfile: null };
  const P = require('../js/premiumEntitlementService.js');
  const uid = '22222222-2222-4222-8222-222222222222';
  const plain = P.mapTransactionToDb({ id: '33333333-3333-4333-8333-333333333333', type: 'expense', amount: 5 });
  assert.equal('split' in plain, false);
  assert.equal('paid_by' in plain, false);
  assert.equal('split_with' in plain, false);
  const full = P.mapTransactionToDb({ type: 'expense', amount: 5, split: false, paid_by: uid, split_with: [uid, 'bad'] });
  assert.equal(full.split, false);
  assert.equal(full.paid_by, uid);
  assert.deepEqual(full.split_with, [uid]);
  const cleared = P.mapTransactionToDb({ type: 'expense', amount: 5, paid_by: null, split_with: [] });
  assert.equal(cleared.paid_by, null);
  assert.equal(cleared.split_with, null);
  delete global.state;
});
