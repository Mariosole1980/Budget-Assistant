// Family push: "new" only for new rows, "Διόρθωση" for edits.
// Weekly digest: totals come from the database rows (own + family).
const test = require('node:test');
const assert = require('node:assert/strict');

global.window = global;
global.localStorage = (() => { const m = new Map(); return { getItem: k => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)), removeItem: k => m.delete(k) }; })();
global.document = { getElementById: () => null, querySelector: () => null, querySelectorAll: () => [], addEventListener: () => {}, createElement: () => ({ style: {}, classList: { add() {}, remove() {} }, appendChild() {} }), body: { appendChild() {} } };

test('family push title: new vs edited', async () => {
  const { sendPartnerPushNotification } = require('../js/notificationCenter.js');
  const sent = [];
  global.fetch = async (url, init) => { sent.push(JSON.parse(init.body)); return { ok: true }; };
  global.state = {
    lang: 'el',
    userProfile: { full_name: 'Βασιλική' },
    supabaseClient: { auth: { getSession: async () => ({ data: { session: { access_token: 't' } } }) } }
  };
  const tx = { id: 'tx1', type: 'expense', amount: 53, category: '🧩ΔΙΑΦΟΡΑ ΕΞΟΔΑ' };
  await sendPartnerPushNotification(tx, 'partner');
  await sendPartnerPushNotification(tx, 'partner', { edited: true });
  assert.match(sent[0].title, /^👥 Νέο έξοδο από Βασιλική/);
  assert.equal(sent[0].data.type, 'partner_transaction');
  assert.match(sent[1].title, /^✏️ Διόρθωση εξόδου από Βασιλική/);
  assert.equal(sent[1].data.type, 'partner_transaction_edited');
});

test('weekly digest counts the family rows read from the database', async () => {
  const hub = require('../js/notificationHub.js');
  const notes = [];
  global.addInAppNotification = (title, body) => notes.push(body);
  global.CurrencyService = { toBase: t => Number(t.amount) || 0 };
  global.formatCurrency = v => Number(v).toFixed(2) + ' €';
  global.isTransferTransaction = require('../js/transactionScopeService.js').isTransferTransaction;
  const now = new Date(2026, 11, 13, 23, 8);
  const rows = [
    { date: '2026-12-07', type: 'expense', amount: 167 },              // family member
    { date: '2026-12-10', type: 'expense', amount: 12, category: '🚗 Μεταφορές' }, // own, transport
    { date: '2026-12-10', type: 'income', amount: 413.35 },
    { date: '2026-12-01', type: 'expense', amount: 100 }                 // previous week
  ];
  hub.sendWeeklyDigest(rows, { now, sevenDaysAgo: new Date(now - 7 * 864e5), fourteenDaysAgo: new Date(now - 14 * 864e5), weekKey: 'wk', isEl: true });
  assert.equal(notes.length, 1);
  assert.match(notes[0], /Έξοδα 179\.00 €/);
  assert.match(notes[0], /\(\+79%\)/);
});

test('digest query reads own and family rows since the start of the window', async () => {
  const hub = require('../js/notificationHub.js');
  const calls = [];
  const chain = (table) => {
    const q = { table, ops: [] };
    const self = new Proxy(q, { get: (o, k) => {
      if (k === 'then') return (res) => res(table === 'profiles' ? { data: [{ family_id: 'fam1' }] } : { data: [{ id: 'r1' }] });
      return (...args) => { q.ops.push([k, ...args]); return self; };
    } });
    calls.push(q);
    return self;
  };
  global.state = { currentUser: { id: 'me' }, supabaseClient: { from: chain } };
  const rows = await hub.fetchDigestTransactions('2026-11-29');
  assert.deepEqual(rows, [{ id: 'r1' }]);
  const tx = calls.find(c => c.table === 'transactions');
  assert.ok(tx.ops.some(o => o[0] === 'gte' && o[1] === 'date' && o[2] === '2026-11-29'));
  assert.ok(tx.ops.some(o => o[0] === 'or' && o[1] === 'family_id.eq.fam1,user_id.eq.me'));
  assert.ok(tx.ops.some(o => o[0] === 'neq' && o[1] === 'status' && o[2] === 'deleted'));
});

test('server relabels an edit from an older app as «✏️ Διόρθωση»', async () => {
  const { labelPartnerPush } = await import('../functions/api/push-notify.js');
  const db = { supabaseUrl: 'https://sb.test', serviceRoleKey: 'srv' };
  const rowAt = (created, updated) => { global.fetch = async () => ({ ok: true, json: async () => [{ created_at: created, updated_at: updated }] }); };
  const data = { type: 'partner_transaction', transaction_id: 'tx1' };

  rowAt('2026-12-10T16:12:48Z', '2026-12-10T16:20:01Z'); // edited 7 minutes later
  let r = await labelPartnerPush(db, { title: '👥 Νέο έξοδο από Βασιλική', data });
  assert.equal(r.title, '✏️ Διόρθωση εξόδου από Βασιλική');
  assert.equal(r.type, 'partner_transaction_edited');

  r = await labelPartnerPush(db, { title: '👥 Νέο έσοδο από Βασιλική', data });
  assert.equal(r.title, '✏️ Διόρθωση εσόδου από Βασιλική');

  r = await labelPartnerPush(db, { title: '👥 New expense from Vasiliki', data });
  assert.equal(r.title, '✏️ Vasiliki edited an expense');

  rowAt('2026-12-10T16:12:48Z', '2026-12-10T16:12:48Z'); // just created (or synced from offline)
  r = await labelPartnerPush(db, { title: '👥 Νέο έξοδο από Βασιλική', data });
  assert.equal(r.title, '👥 Νέο έξοδο από Βασιλική');
  assert.equal(r.type, null);
});

test('server leaves other pushes and failed lookups unchanged', async () => {
  const { labelPartnerPush } = await import('../functions/api/push-notify.js');
  const db = { supabaseUrl: 'https://sb.test', serviceRoleKey: 'srv' };
  let calls = 0;
  global.fetch = async () => { calls++; return { ok: false, json: async () => ({}) }; };
  let r = await labelPartnerPush(db, { title: '✏️ Διόρθωση εξόδου από Β', data: { type: 'partner_transaction_edited', transaction_id: 't' } });
  assert.equal(r.title, '✏️ Διόρθωση εξόδου από Β');
  r = await labelPartnerPush(db, { title: 'Settle-Up', data: { type: 'settle_up' } });
  assert.equal(r.title, 'Settle-Up');
  assert.equal(calls, 0);
  r = await labelPartnerPush(db, { title: '👥 Νέο έξοδο από Β', data: { type: 'partner_transaction', transaction_id: 't' } });
  assert.equal(r.title, '👥 Νέο έξοδο από Β');
});
