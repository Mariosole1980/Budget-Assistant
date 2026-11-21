// Settle-Up engine: only shared expenses, payer, ratio, carry-over, settlements.
const test = require('node:test');
const assert = require('node:assert/strict');
const { computeSettleUp, minimalTransfers } = require('../js/settleUpService.js');

const A = 'user-a', B = 'user-b';
const members = [{ id: A, name: 'Εσύ' }, { id: B, name: 'Σύντροφος' }];
const exp = (o) => Object.assign({ type: 'expense', category: 'Σούπερ μάρκετ', account_from: 'Card' }, o);
const base = (extra) => Object.assign({ members, year: 2026, month0: 10, startDate: '2026-11-01' }, extra);

test('equal split: payer is owed half', () => {
  const r = computeSettleUp(base({ transactions: [exp({ id: 1, user_id: A, amount: 100, date: '2026-11-05' })] }));
  assert.equal(r.month.total, 100);
  assert.deepEqual(r.transfers, [{ from: B, to: A, amount: 50 }]);
});

test('personal categories and transaction overrides are excluded and counted', () => {
  const r = computeSettleUp(base({
    categories: [{ name: 'Ρούχα', type: 'expense', split_default: false }],
    transactions: [
      exp({ id: 1, user_id: A, amount: 100, date: '2026-11-05' }),
      exp({ id: 2, user_id: A, amount: 80, date: '2026-11-06', category: 'ρουχα' }),
      exp({ id: 3, user_id: B, amount: 40, date: '2026-11-07', split: false }),
      exp({ id: 4, user_id: B, amount: 20, date: '2026-11-08', category: 'Ρούχα', split: true })
    ]
  }));
  assert.equal(r.month.total, 120);
  assert.equal(r.month.personalCount, 2);
  assert.deepEqual(r.transfers, [{ from: B, to: A, amount: 40 }]);
});

test('joint-account payments create no debt', () => {
  const r = computeSettleUp(base({
    accounts: [{ name: 'Κοινός', is_joint: true }],
    transactions: [
      exp({ id: 1, user_id: A, amount: 300, date: '2026-11-05', account_from: 'Κοινός' }),
      exp({ id: 2, user_id: B, amount: 60, date: '2026-11-05' })
    ]
  }));
  assert.equal(r.month.jointCount, 1);
  assert.deepEqual(r.transfers, [{ from: A, to: B, amount: 30 }]);
});

test('paid_by overrides the recorder and the ratio is applied', () => {
  const r = computeSettleUp(base({
    ratio: { [A]: 0.6, [B]: 0.4 },
    transactions: [exp({ id: 1, user_id: A, paid_by: B, amount: 100, date: '2026-11-05' })]
  }));
  assert.deepEqual(r.transfers, [{ from: A, to: B, amount: 60 }]);
  assert.equal(r.members[0].share_pct, 60);
});

test('incomplete ratio falls back to equal shares', () => {
  const r = computeSettleUp(base({ ratio: { [A]: 0.7 }, transactions: [exp({ user_id: A, amount: 10, date: '2026-11-02' })] }));
  assert.equal(r.members[0].share_pct, 50);
});

test('unpaid balance carries over and settlements reduce it', () => {
  const tx = [
    exp({ id: 1, user_id: A, amount: 200, date: '2026-10-10' }),
    exp({ id: 2, user_id: A, amount: 100, date: '2026-11-03' })
  ];
  const r = computeSettleUp(base({ startDate: '2026-10-01', transactions: tx }));
  assert.equal(r.members[1].carryOver, -100);
  assert.deepEqual(r.transfers, [{ from: B, to: A, amount: 150 }]);

  const settled = computeSettleUp(base({ startDate: '2026-10-01', transactions: tx, settlements: [{ id: 's', from_user: B, to_user: A, amount: 150, date: '2026-11-10' }] }));
  assert.deepEqual(settled.transfers, []);
  assert.equal(settled.month.settlements.length, 1);
});

test('history before the start date and future months are ignored', () => {
  const r = computeSettleUp(base({
    transactions: [
      exp({ user_id: A, amount: 500, date: '2026-09-30' }),
      exp({ user_id: A, amount: 500, date: '2026-12-01' }),
      exp({ user_id: A, amount: 10, date: '2026-11-30' })
    ]
  }));
  assert.equal(r.month.total, 10);
});

test('non-expenses, deleted, demo and non-member rows are ignored', () => {
  const r = computeSettleUp(base({
    transactions: [
      { type: 'income', user_id: A, amount: 1000, date: '2026-11-02' },
      exp({ user_id: A, amount: 50, date: '2026-11-02', status: 'deleted' }),
      exp({ user_id: A, amount: 50, date: '2026-11-02', is_demo: true }),
      exp({ user_id: 'stranger', amount: 50, date: '2026-11-02' })
    ]
  }));
  assert.equal(r.month.total, 0);
  assert.deepEqual(r.transfers, []);
});

test('amounts are converted with toBase', () => {
  const r = computeSettleUp(base({
    toBase: (t) => t.amount * 2,
    transactions: [exp({ user_id: A, amount: 50, currency: 'USD', date: '2026-11-02' })]
  }));
  assert.equal(r.month.total, 100);
});

test('three members get pairwise transfers', () => {
  const C = 'user-c';
  const r = computeSettleUp(base({
    members: members.concat([{ id: C, name: 'Τρίτος' }]),
    transactions: [exp({ user_id: A, amount: 90, date: '2026-11-02' })]
  }));
  assert.deepEqual(r.transfers.map((t) => [t.from, t.to, t.amount]).sort(), [[B, A, 30], [C, A, 30]].sort());
});

test('minimalTransfers ignores sub-cent balances', () => {
  assert.deepEqual(minimalTransfers(members, { [A]: 0.004, [B]: -0.004 }), []);
});

test('only participants share; expenses of other members (children) are not counted', () => {
  const r = computeSettleUp(base({
    otherMemberIds: ['kid-1', A],
    transactions: [
      exp({ user_id: A, amount: 100, date: '2026-11-05' }),
      exp({ user_id: 'kid-1', amount: 30, date: '2026-11-06' }),
      exp({ user_id: 'kid-1', amount: 30, date: '2026-10-06' })
    ]
  }));
  assert.equal(r.month.total, 100);
  assert.equal(r.month.otherCount, 1);
  assert.deepEqual(r.transfers, [{ from: B, to: A, amount: 50 }]);
  assert.equal(r.members.length, 2);
});
