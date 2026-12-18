// Automatic transactions from bank-app notifications: strict gate, server
// ingest (device token, idempotency, account/category), undo, and linking with
// the Open Banking import so the same purchase is never counted twice.
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');

const Parser = require('../js/bankNotificationParser.js');

// ---------------------------------------------------------------------------
// 1. Gate: only completed movements of money are recorded
// ---------------------------------------------------------------------------

const RECORD = [
  ['Eurobank', 'Αγορά 15,50 EUR στην επιχείρηση SKLAVENITIS με την κάρτα ...1234'],
  ['winbank', 'Χρέωση κάρτας ...5678 ποσού 23,40 EUR στην επιχείρηση AB VASSILOPOULOS'],
  ['Alpha Bank Alerts', 'Έγκριση συναλλαγής 8,50 EUR στην επιχείρηση GREGORYS'],
  ['Εθνική Τράπεζα', 'Χρέωση 18,90 EUR - EFOOD'],
  ['Revolut', 'Ξοδέψατε 5,20 € στο Coffee Island'],
  ['Revolut', 'You spent €12.50 at Zara'],
  ['Revolut', '€4.50 at Coffee Island'],
  ['Eurobank', 'Κατάθεση ποσού 1.250,00 EUR - Μισθοδοσία'],
  ['Eurobank', 'Αγορά 15,50 EUR στο SKLAVENITIS. Διαθέσιμο υπόλοιπο 1.200,00 EUR']
];

const SKIP = [
  ['Eurobank', 'Το υπόλοιπο του λογαριασμού σας είναι 1.250,00 EUR', 'NOT_A_TRANSACTION'],
  ['Alpha Bank', 'Η συναλλαγή 50,00 EUR στο ZARA απορρίφθηκε', 'DECLINED'],
  ['Revolut', 'Your card payment of €30.00 at Amazon was declined', 'DECLINED'],
  ['Piraeus', 'Κωδικός μίας χρήσης 123456 για αγορά 40,00 EUR', 'SECURITY_CODE'],
  ['Eurobank', 'Εγκρίνετε την αγορά 99,00 EUR στο SKROUTZ', 'NEEDS_APPROVAL'],
  ['Revolut', 'Earn 4% on savings — deposit €100 today', 'PROMOTION'],
  ['NBG', 'Η κάρτα σας θα χρεωθεί 12,00 EUR για συνδρομή', 'FUTURE_OR_REMINDER'],
  ['Revolut', 'Καλώς ήρθατε στο Revolut', 'NO_AMOUNT']
];

test('classifyForAutoRecord records real payments and deposits', () => {
  for (const [title, text] of RECORD) {
    const r = Parser.classifyForAutoRecord({ title, text });
    assert.equal(r.ok, true, `should record: ${text} (got ${r.reason})`);
    assert.ok(r.parsed.amount > 0);
  }
  assert.equal(Parser.classifyForAutoRecord({ title: 'Eurobank', text: RECORD[7][1] }).parsed.type, 'income');
});

test('classifyForAutoRecord never records balances, declines, codes, approvals, promos, reminders', () => {
  for (const [title, text, reason] of SKIP) {
    const r = Parser.classifyForAutoRecord({ title, text });
    assert.equal(r.ok, false, `must not record: ${text}`);
    assert.equal(r.reason, reason, text);
  }
});

// ---------------------------------------------------------------------------
// 2. Server ingest against a fake Supabase
// ---------------------------------------------------------------------------

const DB = { supabaseUrl: 'https://sb.test', serviceRoleKey: 'service-role' };
const USER = '11111111-1111-1111-1111-111111111111';

function res(status, body) {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
    text: async () => (typeof body === 'string' ? body : JSON.stringify(body))
  };
}

function fakeSupabase(world) {
  const log = { inserts: [], patches: [], skips: [], tokenRows: world.tokenRows || [] };
  global.fetch = async (url, init = {}) => {
    const u = new URL(url);
    const method = (init.method || 'GET').toUpperCase();
    assert.equal(u.host, 'sb.test', `unexpected host ${u.host}`);
    assert.equal(init.headers.Authorization, 'Bearer service-role');
    const q = (k) => u.searchParams.get(k);
    switch (`${method} ${u.pathname}`) {
      case 'POST /rest/v1/auto_record_skips': log.skips.push(JSON.parse(init.body)); return res(201, '');
      case 'GET /rest/v1/accounts': return res(200, world.accounts || []);
      case 'GET /rest/v1/categories': return res(200, world.categories || []);
      case 'GET /rest/v1/profiles': {
        const rows = world.profiles || [{ premium_active: true }];
        if (q('premium_active') === 'eq.true') return res(200, rows.filter(r => r.premium_active === true));
        return res(200, rows);
      }
      case 'GET /rest/v1/transactions': {
        const btx = q('bank_transaction_id') || '';
        if (btx.startsWith('eq.')) {
          const id = decodeURIComponent(btx.slice(3));
          return res(200, (world.transactions || []).filter(t => t.bank_transaction_id === id));
        }
        if (btx.startsWith('like.')) {
          return res(200, (world.transactions || []).filter(t => String(t.bank_transaction_id).startsWith('notif:') && t.status === 'active'));
        }
        if (btx.startsWith('in.')) return res(200, []);
        if (btx === 'is.null') return res(200, (world.transactions || []).filter(t => !t.bank_transaction_id && t.status === 'active'));
        return res(200, []);
      }
      case 'POST /rest/v1/transactions': {
        const body = JSON.parse(init.body);
        const rows = Array.isArray(body) ? body : [body];
        for (const r of rows) {
          if ((world.transactions || []).some(t => t.bank_transaction_id === r.bank_transaction_id)) return res(409, 'duplicate');
        }
        const created = rows.map((r, i) => ({ id: `tx-${log.inserts.length + i + 1}`, ...r }));
        log.inserts.push(...created);
        world.transactions = (world.transactions || []).concat(created);
        return res(201, created);
      }
      case 'PATCH /rest/v1/transactions': {
        const id = (q('id') || '').replace('eq.', '');
        const body = JSON.parse(init.body);
        log.patches.push({ id, body, query: u.search });
        const row = (world.transactions || []).find(t => t.id === id);
        if (!row) return res(200, []);
        if ((q('status') === 'eq.active' && row.status !== 'active') ||
            (q('bank_transaction_id') && !String(row.bank_transaction_id).startsWith('notif:'))) return res(200, []);
        Object.assign(row, body);
        return res(200, [row]);
      }
      case 'GET /rest/v1/device_ingest_tokens': {
        const hash = (q('token_hash') || '').replace('eq.', '');
        return res(200, log.tokenRows.filter(r => r.token_hash === hash && !r.revoked_at));
      }
      case 'PATCH /rest/v1/device_ingest_tokens': {
        const body = JSON.parse(init.body);
        const dev = (q('device_id') || '').replace('eq.', '');
        const id = (q('id') || '').replace('eq.', '');
        log.tokenRows.forEach(r => { if ((dev && r.device_id === decodeURIComponent(dev)) || (id && r.id === id)) Object.assign(r, body); });
        return res(204, '');
      }
      case 'POST /rest/v1/device_ingest_tokens': {
        const body = JSON.parse(init.body);
        log.tokenRows.push({ id: `tok-${log.tokenRows.length + 1}`, revoked_at: null, ...body });
        return res(201, '');
      }
      case 'PATCH /rest/v1/bank_accounts': return res(204, '');
      default: throw new Error(`unexpected ${method} ${u.pathname}`);
    }
  };
  return log;
}

const sampleNotification = (over = {}) => ({
  packageName: 'com.EurobankEFG',
  key: '0|com.EurobankEFG|42|null|10123',
  when: Date.parse('2026-11-17T22:30:00Z'), // 00:30 on the 18th in Athens
  title: 'Eurobank',
  text: 'Αγορά 15,50 EUR στην επιχείρηση SKLAVENITIS με την κάρτα ...1234',
  ...over
});

test('ingest records a purchase with the user\'s own account and category', async () => {
  const { ingestBankNotification } = await import('../functions/api/_bank_notification_ingest.js');
  const log = fakeSupabase({
    accounts: [
      { name: 'Μετρητά', type: 'cash', is_active: true },
      { name: 'Eurobank Visa ****1234', type: 'card', is_active: true },
      { name: 'Eurobank Λογαριασμός', type: 'bank', is_active: true }
    ],
    categories: [{ name: '🛒 Σούπερ Μάρκετ', type: 'expense' }, { name: '💼 Μισθός', type: 'income' }]
  });

  const r = await ingestBankNotification(DB, USER, sampleNotification());

  assert.equal(r.recorded, true);
  assert.equal(log.inserts.length, 1);
  const row = log.inserts[0];
  assert.equal(row.user_id, USER);
  assert.equal(row.type, 'expense');
  assert.equal(row.amount, 15.5);
  assert.equal(row.account_from, 'Eurobank Visa ****1234', 'card suffix wins');
  assert.equal(row.category, '🛒 Σούπερ Μάρκετ');
  assert.equal(row.date, '2026-11-18', 'date is the Greek calendar day, not UTC');
  assert.equal(row.status, 'active');
  assert.match(row.bank_transaction_id, /^notif:[0-9a-f]{40}$/);
  assert.equal(r.transaction.note, row.note);
});

test('ingest is idempotent: the same capture delivered twice creates one row', async () => {
  const { ingestBankNotification } = await import('../functions/api/_bank_notification_ingest.js');
  const log = fakeSupabase({ accounts: [{ name: 'Eurobank', type: 'bank' }] });
  const first = await ingestBankNotification(DB, USER, sampleNotification());
  const second = await ingestBankNotification(DB, USER, sampleNotification());
  assert.equal(first.recorded, true);
  assert.equal(second.recorded, false);
  assert.equal(second.reason, 'DUPLICATE');
  assert.equal(log.inserts.length, 1);

  // A different purchase (new notification time) is a new row.
  const third = await ingestBankNotification(DB, USER, sampleNotification({ when: Date.parse('2026-11-18T08:00:00Z') }));
  assert.equal(third.recorded, true);
});

test('ingest ignores non-transactions without touching the database', async () => {
  const { ingestBankNotification } = await import('../functions/api/_bank_notification_ingest.js');
  const log = fakeSupabase({});
  const r = await ingestBankNotification(DB, USER, sampleNotification({ text: 'Κωδικός μίας χρήσης 123456 για αγορά 40,00 EUR' }));
  assert.deepEqual(r, { recorded: false, reason: 'SECURITY_CODE' });
  assert.equal(log.inserts.length, 0);
});

test('ingest uses the phone\'s local date when the app sends it', async () => {
  const { ingestBankNotification } = await import('../functions/api/_bank_notification_ingest.js');
  const log = fakeSupabase({});
  await ingestBankNotification(DB, USER, sampleNotification({ localDate: '2026-11-17' }));
  assert.equal(log.inserts[0].date, '2026-11-17');
  assert.equal(log.inserts[0].account_from, 'Eurobank', 'no accounts at all → bank name');
});

test('account resolution order', async () => {
  const { resolveAccountName } = await import('../functions/api/_bank_notification_ingest.js');
  const p = { bank: 'Alpha Bank', cardSuffix: null };
  assert.equal(resolveAccountName([{ name: 'Μετρητά', type: 'cash' }, { name: 'myAlpha', type: 'bank' }], p), 'myAlpha');
  assert.equal(resolveAccountName([{ name: 'Μετρητά', type: 'cash' }, { name: 'Κάρτα', type: 'card' }], p), 'Κάρτα', 'only bank/card account');
  // Card and bank account, no name match: a card payment goes to the card, other
  // bank notifications to the bank account, never to cash (was: first account).
  const accs = [{ name: 'Cash', type: 'cash' }, { name: 'Bank Account', type: 'bank' }, { name: 'Card', type: 'card' }];
  assert.equal(resolveAccountName(accs, { bank: 'Eurobank', cardSuffix: '0000' }), 'Card', 'card payment → the card account');
  assert.equal(resolveAccountName(accs, { bank: 'Eurobank', cardSuffix: null, rawText: 'Αγορά με κάρτα στο SKLAVENITIS' }), 'Card', 'card in the text → the card account');
  assert.equal(resolveAccountName(accs, { bank: 'Eurobank', cardSuffix: null, rawText: 'Κατάθεση ποσού 100,00 EUR' }), 'Bank Account', 'non-card → the bank account');
  assert.equal(resolveAccountName([{ name: 'Μετρητά', type: 'cash' }, { name: 'A', type: 'bank' }, { name: 'B', type: 'bank' }], p), 'A', 'two banks, no match → a bank, not cash');
  assert.equal(resolveAccountName([{ name: 'Alpha παλιός', type: 'bank', is_active: false }, { name: 'Πορτοφόλι', type: 'cash' }], p), 'Πορτοφόλι', 'inactive accounts are skipped');
});

test('undo moves only a notification-recorded row to the trash', async () => {
  const { undoNotificationTransaction } = await import('../functions/api/_bank_notification_ingest.js');
  const world = {
    transactions: [
      { id: 'n1', user_id: USER, status: 'active', bank_transaction_id: 'notif:abc' },
      { id: 'b1', user_id: USER, status: 'active', bank_transaction_id: 'bank-entry-1' }
    ]
  };
  fakeSupabase(world);
  assert.deepEqual(await undoNotificationTransaction(DB, USER, 'n1'), { undone: true });
  assert.equal(world.transactions[0].status, 'deleted');
  assert.equal(world.transactions[0].deleted_by, USER);
  assert.deepEqual(await undoNotificationTransaction(DB, USER, 'b1'), { undone: false });
  assert.equal(world.transactions[1].status, 'active');
});

test('device tokens: stored hashed, re-issue revokes the old one, verify maps to the user', async () => {
  const { issueDeviceToken, verifyDeviceToken, sha256Hex } = await import('../functions/api/_bank_notification_ingest.js');
  const log = fakeSupabase({});
  const t1 = await issueDeviceToken(DB, USER, 'device-aaaaaaaaaaaaaaaa');
  assert.ok(t1.length >= 40);
  assert.equal(log.tokenRows[0].token_hash, await sha256Hex(t1));
  assert.ok(!JSON.stringify(log.tokenRows).includes(t1), 'raw token is never stored');

  assert.deepEqual((await verifyDeviceToken(DB, t1)).userId, USER);

  const t2 = await issueDeviceToken(DB, 'other-user', 'device-aaaaaaaaaaaaaaaa'); // account switch on same phone
  assert.equal(await verifyDeviceToken(DB, t1), null, 'old token revoked');
  assert.equal((await verifyDeviceToken(DB, t2)).userId, 'other-user');
  assert.equal(await verifyDeviceToken(DB, 'short'), null);
});

test('POST /api/bank-notification rejects a missing or unknown device token', async () => {
  const { onRequestPost } = await import('../functions/api/bank-notification.js');
  fakeSupabase({});
  const env = { SUPABASE_URL: 'https://sb.test', SUPABASE_ANON_KEY: 'anon', SUPABASE_SERVICE_ROLE_KEY: 'service-role' };
  for (const auth of [undefined, 'Device not-a-real-token-xxxxxxxxxxxxxxxx', 'Bearer user-jwt']) {
    const request = new Request('https://www.budgetassistant.org/api/bank-notification', {
      method: 'POST',
      headers: Object.assign({ 'Content-Type': 'application/json' }, auth ? { Authorization: auth } : {}),
      body: JSON.stringify({ action: 'record', notification: sampleNotification() })
    });
    const response = await onRequestPost({ request, env });
    assert.equal(response.status, 401, String(auth));
  }
});

// ---------------------------------------------------------------------------
// 3. Open Banking import links instead of duplicating
// ---------------------------------------------------------------------------

test('Open Banking import attaches the bank id to the notification row (no duplicate)', async () => {
  const { importBankTransactions } = await import('../functions/api/_bank_service.js');
  const world = {
    transactions: [
      // recorded from the notification on the 16th
      { id: 'n-coffee-16', user_id: USER, date: '2026-11-16', type: 'expense', amount: 3.5, status: 'active', bank_transaction_id: 'notif:aaa' },
      { id: 'n-coffee-17', user_id: USER, date: '2026-11-17', type: 'expense', amount: 3.5, status: 'active', bank_transaction_id: 'notif:bbb' },
      { id: 'n-old', user_id: USER, date: '2026-11-01', type: 'expense', amount: 99, status: 'active', bank_transaction_id: 'notif:ccc' }
    ]
  };
  const log = fakeSupabase(world);
  const bankService = {
    getAccountTransactions: async () => [
      { transactionId: 'bank-1', date: '2026-11-18', amount: -3.5, currency: 'EUR', description: 'COFFEE ISLAND' }, // booked 1-2 days later
      { transactionId: 'bank-2', date: '2026-11-18', amount: -42, currency: 'EUR', description: 'SHELL' },
      { transactionId: 'bank-3', date: '2026-11-18', amount: -99, currency: 'EUR', description: 'TOO LATE' }
    ]
  };

  const result = await importBankTransactions({
    supabaseUrl: DB.supabaseUrl,
    serviceRoleKey: DB.serviceRoleKey,
    userId: USER,
    bankService,
    bankAccounts: [{ id: 'ba1', account_uid: 'acc-1', account_name: 'Eurobank' }]
  });

  assert.equal(result.syncedCount, 2, 'SHELL and the 17-day-old 99 € are new');
  assert.deepEqual(log.inserts.map(r => r.bank_transaction_id).sort(), ['bank-2', 'bank-3']);
  const linkPatch = log.patches.find(p => p.body.bank_transaction_id === 'bank-1');
  assert.equal(linkPatch.id, 'n-coffee-17', 'nearest-date notification row wins');
  assert.equal(linkPatch.body.bank_account_uid, 'acc-1');
  assert.equal(result.linkedCount, 1);
  assert.equal(world.transactions.find(t => t.id === 'n-coffee-16').bank_transaction_id, 'notif:aaa', 'the other coffee stays');
});

test('generateDeviceToken is random and url-safe', async () => {
  const { generateDeviceToken } = await import('../functions/api/_bank_notification_ingest.js');
  const a = generateDeviceToken();
  const b = generateDeviceToken();
  assert.notEqual(a, b);
  assert.match(a, /^[A-Za-z0-9_-]{43}$/);
  assert.ok(crypto.timingSafeEqual(Buffer.from(a), Buffer.from(a)));
});

test('a family member auto-recorded transaction is shared with the family', async () => {
  const { ingestBankNotification } = await import('../functions/api/_bank_notification_ingest.js');
  const log = fakeSupabase({
    accounts: [{ name: 'Cash', type: 'cash' }, { name: 'Card', type: 'card' }],
    categories: [],
    profiles: [{ family_id: 'fam-1', premium_active: true }]
  });
  const out = await ingestBankNotification(DB, USER, sampleNotification());
  assert.equal(out.recorded, true);
  assert.equal(log.inserts[0].family_id, 'fam-1');
  assert.equal(out.transaction.family_id, 'fam-1');
});

test('a user without a family records a personal transaction', async () => {
  const { ingestBankNotification } = await import('../functions/api/_bank_notification_ingest.js');
  const log = fakeSupabase({ accounts: [], categories: [], profiles: [{ family_id: null, premium_active: true }] });
  await ingestBankNotification(DB, USER, sampleNotification());
  assert.equal('family_id' in log.inserts[0], false);
});

test('settle-up: shared flag follows family, joint account and category default', async () => {
  const { isSharedForSettleUp } = await import('../functions/api/_bank_notification_ingest.js');
  const accounts = [{ name: 'Card' }, { name: 'Κοινός', is_joint: true }];
  const categories = [{ name: 'Ρούχα', type: 'expense', split_default: false }, { name: 'Σούπερ μάρκετ', type: 'expense' }];
  const base = { familyId: 'fam', accounts, categories, type: 'expense' };
  assert.equal(isSharedForSettleUp({ ...base, account: 'Card', category: 'Σούπερ μάρκετ' }), true);
  assert.equal(isSharedForSettleUp({ ...base, account: 'Card', category: 'ρουχα' }), false);
  assert.equal(isSharedForSettleUp({ ...base, account: 'Κοινός', category: 'Σούπερ μάρκετ' }), null);
  assert.equal(isSharedForSettleUp({ ...base, familyId: null, account: 'Card', category: 'Σούπερ μάρκετ' }), null);
  assert.equal(isSharedForSettleUp({ ...base, type: 'income', account: 'Card', category: 'Μισθός' }), null);
});

test('settle-up: the notification button sets split only on notification rows', async () => {
  const { setNotificationTransactionSplit } = await import('../functions/api/_bank_notification_ingest.js');
  const world = {
    transactions: [
      { id: 'n1', user_id: USER, status: 'active', bank_transaction_id: 'notif:abc' },
      { id: 'b1', user_id: USER, status: 'active', bank_transaction_id: 'bank-entry-1' }
    ]
  };
  fakeSupabase(world);
  assert.deepEqual(await setNotificationTransactionSplit(DB, USER, 'n1', false), { updated: true, split: false });
  assert.equal(world.transactions[0].split, false);
  assert.ok(world.transactions[0].updated_at, 'updated_at bumped so other devices sync it');
  assert.deepEqual(await setNotificationTransactionSplit(DB, USER, 'b1', false), { updated: false, split: false });
  assert.deepEqual(await setNotificationTransactionSplit(DB, USER, 'n1', 'no'), { updated: false });
});

test('settle-up: ingest reports shared, and still works before the migration', async () => {
  const { ingestBankNotification } = await import('../functions/api/_bank_notification_ingest.js');
  const world = {
    accounts: [{ name: 'Eurobank Visa ****1234', type: 'card', is_active: true }],
    categories: [{ name: '🛒 Σούπερ Μάρκετ', type: 'expense', split_default: false }],
    profiles: [{ family_id: 'fam-1', premium_active: true }]
  };
  fakeSupabase(world);
  const r1 = await ingestBankNotification(DB, USER, sampleNotification());
  assert.equal(r1.transaction.shared, false, 'personal category');

  // Columns missing (migration not run): PostgREST answers 400 for the extra select.
  world.transactions = [];
  world.categories = [{ name: '🛒 Σούπερ Μάρκετ', type: 'expense' }];
  const inner = global.fetch;
  const selects = [];
  global.fetch = async (url, init) => {
    const sel = new URL(url).searchParams.get('select') || '';
    if (/is_joint|split_default/.test(sel)) { selects.push(sel); return { ok: false, status: 400, json: async () => ({}), text: async () => 'column does not exist' }; }
    return inner(url, init);
  };
  const r2 = await ingestBankNotification(DB, USER, sampleNotification({ key: 'other-key', when: Date.parse('2026-11-18T10:00:00Z') }));
  assert.equal(selects.length, 2);
  assert.equal(r2.recorded, true);
  assert.equal(r2.transaction.category, '🛒 Σούπερ Μάρκετ', 'category still resolved from the fallback list');
  assert.equal(r2.transaction.shared, true);
});

test('auto-record is free: a user without PRO is recorded', async () => {
  const { ingestBankNotification } = await import('../functions/api/_bank_notification_ingest.js');
  const free = fakeSupabase({ accounts: [{ name: 'Card', type: 'card' }], categories: [], profiles: [{ family_id: null, premium_active: false }] });
  const r1 = await ingestBankNotification(DB, USER, sampleNotification());
  assert.equal(r1.recorded, true);
  assert.equal(free.inserts.length, 1);
});

test('ingest reads categories without the non-existent hidden column', async () => {
  const { ingestBankNotification } = await import('../functions/api/_bank_notification_ingest.js');
  const world = {
    accounts: [{ name: 'Eurobank Visa ****1234', type: 'card', is_active: true }],
    categories: [{ name: '🛒 Σούπερ Μάρκετ', type: 'expense' }],
    profiles: [{ family_id: null, premium_active: true }]
  };
  fakeSupabase(world);
  const inner = global.fetch;
  global.fetch = async (url, init) => {
    const u = new URL(url);
    // Like PostgREST: selecting a column that does not exist is a 400.
    if (u.pathname === '/rest/v1/categories' && /\bhidden\b/.test(u.searchParams.get('select') || '')) {
      return { ok: false, status: 400, json: async () => ({}), text: async () => 'column categories.hidden does not exist' };
    }
    return inner(url, init);
  };
  const r = await ingestBankNotification(DB, USER, sampleNotification({ key: 'hidden-col' }));
  assert.equal(r.recorded, true);
  assert.equal(r.transaction.category, '🛒 Σούπερ Μάρκετ');
});

// ---------------------------------------------------------------------------
// Same payment from two alerts (generic bank alert + card alert) or two phones
// ---------------------------------------------------------------------------

test('near-duplicate rules: generic alert or another phone of the household', async () => {
  const { isGenericNote, isSameRecording } = await import('../functions/api/_bank_notification_ingest.js');
  assert.equal(isGenericNote('Eurobank Συναλλαγή'), true);
  assert.equal(isGenericNote('Τραπεζική Συναλλαγή'), true);
  assert.equal(isGenericNote('EPASS'), false);
  assert.equal(isSameRecording('Eurobank Συναλλαγή', 'EPASS', true), true);
  assert.equal(isSameRecording('EPASS', 'Eurobank Συναλλαγή', true), true);
  assert.equal(isSameRecording('EPASS', 'E-PASS', false), true, 'partner phone, same merchant');
  assert.equal(isSameRecording('EPASS', 'EPASS', true), false, 'same phone, same merchant = second purchase');
  assert.equal(isSameRecording('EPASS', 'SKLAVENITIS', false), false);
});

test('card alert after the generic alert fills in the merchant instead of a second row', async () => {
  const { ingestBankNotification } = await import('../functions/api/_bank_notification_ingest.js');
  const generic = { id: 'tx-generic', user_id: USER, note: 'Eurobank Συναλλαγή', amount: 15.5, type: 'expense', status: 'active', bank_transaction_id: 'notif:generic' };
  const log = fakeSupabase({ transactions: [generic] });
  const r = await ingestBankNotification(DB, USER, sampleNotification());
  assert.equal(r.recorded, false);
  assert.equal(r.reason, 'DUPLICATE_MERGED');
  assert.equal(r.transactionId, 'tx-generic');
  assert.equal(log.inserts.length, 0);
  assert.equal(log.patches[0].id, 'tx-generic');
  assert.match(log.patches[0].body.note, /SKLAVENITIS/);
});

test('generic alert after the card alert is dropped', async () => {
  const { ingestBankNotification } = await import('../functions/api/_bank_notification_ingest.js');
  const card = { id: 'tx-card', user_id: USER, note: 'SKLAVENITIS', amount: 15.5, type: 'expense', status: 'active', bank_transaction_id: 'notif:card' };
  const log = fakeSupabase({ transactions: [card] });
  const r = await ingestBankNotification(DB, USER, sampleNotification({ text: 'Χρέωση λογαριασμού 15,50 EUR' }));
  assert.equal(r.recorded, false);
  assert.equal(r.reason, 'DUPLICATE_SIMILAR');
  assert.equal(log.inserts.length, 0);
  assert.equal(log.patches.length, 0, 'the better row is kept as it is');
});

test('near-duplicate lookup asks for same amount, type, day, household and a 20-minute window', async () => {
  const { findNearDuplicate, NEAR_DUPLICATE_WINDOW_MS } = await import('../functions/api/_bank_notification_ingest.js');
  let seen = '';
  global.fetch = async (url) => { seen = decodeURIComponent(url); return res(200, []); };
  const now = Date.parse('2026-11-22T10:32:12Z');
  await findNearDuplicate(DB, {}, { userId: USER, familyId: 'fam', amount: 15, type: 'expense', date: '2026-11-22' }, now);
  assert.match(seen, /or=\(family_id\.eq\.fam,user_id\.eq\.11111111/);
  assert.match(seen, /amount=eq\.15&type=eq\.expense&date=eq\.2026-11-22/);
  assert.ok(seen.includes('created_at=gte.' + new Date(now - NEAR_DUPLICATE_WINDOW_MS).toISOString()));
  assert.match(seen, /status=eq\.active/);
});

test('same amount on the same phone within 5 minutes is one payment, even with a different merchant text', async () => {
  const { ingestBankNotification } = await import('../functions/api/_bank_notification_ingest.js');
  const first = { id: 'tx-first', user_id: USER, note: 'AB SFR GKYZI GR', amount: 15.5, type: 'expense', status: 'active', bank_transaction_id: 'notif:first', created_at: new Date(Date.now() - 60 * 1000).toISOString() };
  const log = fakeSupabase({ transactions: [first] });
  const r = await ingestBankNotification(DB, USER, sampleNotification());
  assert.equal(r.recorded, false);
  assert.equal(r.reason, 'DUPLICATE_SIMILAR');
  assert.equal(log.inserts.length, 0);
});

test('same merchant and amount on the same phone 15 minutes later is still a second purchase', async () => {
  const { ingestBankNotification } = await import('../functions/api/_bank_notification_ingest.js');
  const first = { id: 'tx-first', user_id: USER, note: 'SKLAVENITIS', amount: 15.5, type: 'expense', status: 'active', bank_transaction_id: 'notif:first', created_at: new Date(Date.now() - 15 * 60 * 1000).toISOString() };
  const log = fakeSupabase({ transactions: [first] });
  const r = await ingestBankNotification(DB, USER, sampleNotification());
  assert.equal(r.recorded, true);
  assert.equal(log.inserts.length, 1);
});

test('a payment the user typed in a little earlier is not recorded again from the notification', async () => {
  const { ingestBankNotification } = await import('../functions/api/_bank_notification_ingest.js');
  const manual = { id: 'tx-manual', user_id: USER, note: 'ΕΝΟΙΚΙΟ', amount: 15.5, type: 'expense', status: 'active', bank_transaction_id: null };
  const log = fakeSupabase({ transactions: [manual] });
  const r = await ingestBankNotification(DB, USER, sampleNotification());
  assert.equal(r.recorded, false);
  assert.equal(r.reason, 'DUPLICATE_MANUAL');
  assert.equal(r.transactionId, 'tx-manual');
  assert.equal(log.inserts.length, 0);
});

test('manual-duplicate lookup: own rows typed by hand, same amount, type and day, last 2 hours', async () => {
  const { findManualDuplicate, MANUAL_DUPLICATE_WINDOW_MS } = await import('../functions/api/_bank_notification_ingest.js');
  let seen = '';
  global.fetch = async (url) => { seen = decodeURIComponent(url); return res(200, []); };
  const now = Date.parse('2026-12-03T15:07:00Z');
  await findManualDuplicate(DB, {}, { userId: USER, amount: 110, type: 'expense', date: '2026-12-03' }, now);
  assert.match(seen, /user_id=eq\.11111111/);
  assert.match(seen, /bank_transaction_id=is\.null&status=eq\.active/);
  assert.match(seen, /amount=eq\.110&type=eq\.expense&date=eq\.2026-12-03/);
  assert.ok(seen.includes('created_at=gte.' + new Date(now - MANUAL_DUPLICATE_WINDOW_MS).toISOString()));
});

// ---------------------------------------------------------------------------
// PayPal app: several languages, euro only, no second row for card-funded payments
// ---------------------------------------------------------------------------

const PAYPAL = 'com.paypal.android.p2pmobile';

test('PayPal: completed payments in six languages are recorded with the payee', () => {
  const cases = [
    ['Πληρώσατε 11,22 € EUR στη Wolt', 'expense', 11.22, 'Wolt'],
    ['You paid €11.22 EUR to Wolt', 'expense', 11.22, 'Wolt'],
    ['Sie haben 11,22 € EUR an Wolt gesendet', 'expense', 11.22, 'Wolt'],
    ['Vous avez envoyé 11,22 € EUR à Wolt.', 'expense', 11.22, 'Wolt'],
    ['Hai inviato 11,22 € EUR a Wolt', 'expense', 11.22, 'Wolt'],
    ['Enviaste 11,22 € EUR a Wolt', 'expense', 11.22, 'Wolt'],
    ['You paid €1,234.56 EUR to IKEA', 'expense', 1234.56, 'IKEA'],
    ['Πληρώσατε 1.234,56 € EUR στην IKEA', 'expense', 1234.56, 'IKEA'],
    ['Λάβατε 20,00 € EUR από Γιώργος Α.', 'income', 20, 'Γιώργος Α'],
    ['Anna Müller sent you €10.00 EUR', 'income', 10, 'Anna Müller'],
    ['You received a refund of €9.99 EUR from Spotify', 'income', 9.99, 'Spotify']
  ];
  for (const [text, type, amount, payee] of cases) {
    const r = Parser.classifyForAutoRecord({ packageName: PAYPAL, title: 'PayPal', text });
    assert.equal(r.ok, true, text);
    assert.equal(r.parsed.bank, 'PayPal', text);
    assert.equal(r.parsed.type, type, text);
    assert.equal(r.parsed.amount, amount, text);
    assert.equal(r.parsed.merchant, payee, text);
  }
});

test('PayPal: other currencies, requests, pending, promotions and logins are skipped', () => {
  const cases = [
    ['You paid $10.00 USD to Steam', 'OTHER_CURRENCY'],
    ['You paid £8.00 GBP to Deliveroo', 'OTHER_CURRENCY'],
    ['Maria requested €15.00 EUR from you', 'NOT_COMPLETED'],
    ['Your payment of €5.00 EUR is pending', 'NOT_COMPLETED'],
    ['Get 5% cashback with PayPal', 'NO_AMOUNT'],
    ['New login to your account', 'NO_AMOUNT'],
    ['Η πληρωμή σας 12,00 € EUR απορρίφθηκε', 'DECLINED']
  ];
  for (const [text, reason] of cases) {
    const r = Parser.classifyForAutoRecord({ packageName: PAYPAL, title: 'PayPal', text });
    assert.equal(r.ok, false, text);
    assert.equal(r.reason, reason, text);
  }
});

test('PayPal: bank line "PAYPAL *WOLT" and PayPal app "Wolt" are one payment', async () => {
  const { isSameRecording, isPayPalBankNote } = await import('../functions/api/_bank_notification_ingest.js');
  assert.equal(isPayPalBankNote('PAYPAL *WOLT'), true);
  assert.equal(isPayPalBankNote('Wolt'), false);
  assert.equal(isSameRecording('PAYPAL WOLT', 'Wolt', true), true);
  assert.equal(isSameRecording('Wolt', 'PAYPAL *WOLT', true), true);
  assert.equal(isSameRecording('PAYPAL', 'Steam', true), true, 'bank line without the merchant');
  assert.equal(isSameRecording('PAYPAL *STEAM', 'Wolt', true), false, 'different merchants stay two rows');
});

test('PayPal after the bank alert: no second row, the cleaner payee replaces "PAYPAL WOLT"', async () => {
  const { ingestBankNotification } = await import('../functions/api/_bank_notification_ingest.js');
  const bankRow = { id: 'tx-bank', user_id: USER, note: 'PAYPAL WOLT', amount: 11.22, type: 'expense', status: 'active', bank_transaction_id: 'notif:bank', created_at: new Date(Date.now() - 8 * 60 * 1000).toISOString() };
  const log = fakeSupabase({ transactions: [bankRow] });
  const r = await ingestBankNotification(DB, USER, sampleNotification({
    packageName: PAYPAL, key: '0|' + PAYPAL + '|7|null|1', title: 'PayPal', text: 'You paid €11.22 EUR to Wolt', when: Date.now()
  }));
  assert.equal(r.recorded, false);
  assert.equal(r.reason, 'DUPLICATE_MERGED');
  assert.equal(log.inserts.length, 0);
  assert.equal(log.patches[0].body.note, 'Wolt');
});

test('PayPal: money received in Greek, with accents and articles, keeps the sender', () => {
  const cases = [
    ['Λάβατε χρήματα', 'Ο Γιώργος Παπαδόπουλος σάς έστειλε 16,00 € EUR.', 'Γιώργος Παπαδόπουλος'],
    ['Έχετε χρήματα!', 'Ο/Η Γιώργος σάς έστειλε 16,00 €', 'Γιώργος'],
    ['PayPal', 'Πήρατε 16,00 € από τον Γιώργο', 'Γιώργο'],
    ['Νέα κίνηση', 'Ο Giorgos σού έστειλε 16,00 €', 'Giorgos'],
    ['Έχετε λάβει 16,00 €', 'Από τον Giorgos', 'Giorgos'],
    ["You've got money", 'Anna sent you €16.00 EUR', 'Anna'],
  ];
  for (const [title, text, who] of cases) {
    const r = Parser.classifyForAutoRecord({ packageName: PAYPAL, title, text, bigText: '' });
    assert.equal(r.ok, true, title + ' / ' + text);
    assert.equal(r.parsed.type, 'income');
    assert.equal(r.parsed.amount, 16);
    assert.equal(r.parsed.merchant, who);
  }
});

// 2026-12-18: an online card payment in dollars ("6,20 USD") was dropped as
// "no amount", because only € / EUR amounts were recognised.
test('a card payment in a foreign currency is recorded in that currency', async () => {
  const usd = 'Κάνατε αγορά/πληρωμή ηλεκτρονικά 6,20 USD με την κάρτα 5458 65** **** 1234 στο CLAUDE.AI SUBSCRIPTION';
  const verdict = Parser.classifyForAutoRecord({ packageName: 'com.EurobankEFG', title: 'Αγορά/Πληρωμή e-commerce', text: usd });
  assert.equal(verdict.ok, true);
  assert.equal(verdict.parsed.amount, 6.2);
  assert.equal(verdict.parsed.currency, 'USD');

  assert.deepEqual(Parser.parseMoney('Payment of $1,250.50 at AMAZON'), { amount: 1250.5, currency: 'USD' });
  assert.deepEqual(Parser.parseMoney('Αγορά £12.99 στο X'), { amount: 12.99, currency: 'GBP' });
  assert.deepEqual(Parser.parseMoney('6,20 USD (5,74 EUR)'), { amount: 5.74, currency: 'EUR' }, 'the euro amount charged wins');
  assert.deepEqual(Parser.parseMoney('Αγορά 15,50 EUR'), { amount: 15.5, currency: 'EUR' });

  const { ingestBankNotification } = await import('../functions/api/_bank_notification_ingest.js');
  const log = fakeSupabase({
    accounts: [{ name: 'Eurobank Visa ****1234', type: 'card', is_active: true }],
    categories: [{ name: '🎬 ΣΥΝΔΡΟΜΕΣ', type: 'expense' }]
  });
  const r = await ingestBankNotification(DB, USER, sampleNotification({ title: 'Αγορά/Πληρωμή e-commerce', text: usd }));
  assert.equal(r.recorded, true);
  assert.equal(log.inserts[0].amount, 6.2);
  assert.equal(log.inserts[0].currency, 'USD');
});

// ---------------------------------------------------------------------------
// Klarna app: paid instalments only, the shop as the note, no second row for
// the bank's "KLARNA*ZALANDO" card line
// ---------------------------------------------------------------------------
const KLARNA = 'com.myklarnamobile';

test('Klarna: the app is in the supported packages', () => {
  assert.equal(Parser.BANK_PACKAGES[KLARNA], 'Klarna');
  const fs = require('node:fs');
  const path = require('node:path');
  const java = fs.readFileSync(path.join(__dirname, '../android/app/src/main/java/com/budgetassistant/app/BankNotificationListenerService.java'), 'utf8');
  assert.match(java, /"com\.myklarnamobile"/, 'the Android listener must pass Klarna notifications on');
});

test('Klarna: paid instalments in Greek and English are recorded as expenses with the shop', () => {
  const cases = [
    ['Klarna', 'Η πληρωμή σου 25,00 € στο Zalando ολοκληρώθηκε', 25, 'Zalando'],
    ['Πληρωμή ολοκληρώθηκε', 'Πλήρωσες 25,00 € στο Zalando.', 25, 'Zalando'],
    ['Klarna', 'Λάβαμε την πληρωμή σου 33,33 € για την αγορά σου από IKEA. Η επόμενη δόση 33,33 € θα χρεωθεί στις 15 Ιαν.', 33.33, 'IKEA'],
    ['Klarna', 'Η δόση 12,50 € για το H&M πληρώθηκε.', 12.5, 'H&M'],
    ['Payment successful', 'You paid €25.00 to Zalando', 25, 'Zalando'],
    ['Klarna', "We've received your payment of €25.00 for Zalando. Your next payment of €25.00 is due on 15 Jan.", 25, 'Zalando'],
    ['Purchase confirmed', 'Your purchase of €100.00 at Zalando is confirmed. Your first payment of €25.00 has been made.', 25, 'Zalando'],
    ['Thanks for your payment!', '€1,250.00 paid to Apple Store', 1250, 'Apple Store']
  ];
  for (const [title, text, amount, shop] of cases) {
    const r = Parser.classifyForAutoRecord({ packageName: KLARNA, title, text });
    assert.equal(r.ok, true, `should record: ${text} (got ${r.reason})`);
    assert.equal(r.parsed.type, 'expense', text);
    assert.equal(r.parsed.amount, amount, text);
    assert.equal(r.parsed.currency, 'EUR', text);
    assert.equal(r.parsed.merchant, shop, text);
    assert.equal(r.parsed.bank, 'Klarna', text);
  }
});

test('Klarna: reminders, upcoming and failed instalments, purchases and refunds are skipped', () => {
  const cases = [
    ['Klarna', 'Η επόμενη δόση 25 € θα χρεωθεί αύριο', 'FUTURE_OR_REMINDER'],
    ['Υπενθύμιση', 'Η δόση σου 25,00 € για το Zalando λήγει σε 3 ημέρες', 'FUTURE_OR_REMINDER'],
    ['Klarna', 'Your next payment of €25.00 to Zalando is due tomorrow', 'FUTURE_OR_REMINDER'],
    ['Klarna', "We'll collect €25.00 for your Zalando purchase on 15 Jan", 'FUTURE_OR_REMINDER'],
    ['Klarna', 'Your payment of €25.00 to Zalando is overdue', 'FUTURE_OR_REMINDER'],
    ['Payment failed', "We couldn't collect your payment of €25.00 for Zalando. Please update your card.", 'DECLINED'],
    ['Klarna', 'Η πληρωμή σου 25,00 € στο Zalando απέτυχε', 'DECLINED'],
    ['Klarna', 'Pay in 4 at Zalando: €100.00, 4 payments of €25.00', 'NOT_A_PAYMENT'],
    ['Klarna', 'Your refund of €25.00 from Zalando has been registered', 'NOT_A_PAYMENT'],
    ['Klarna', 'Get 10% cashback at Zalando this weekend', 'NO_AMOUNT']
  ];
  for (const [title, text, reason] of cases) {
    const r = Parser.classifyForAutoRecord({ packageName: KLARNA, title, text });
    assert.equal(r.ok, false, `must not record: ${text}`);
    assert.equal(r.reason, reason, text);
  }
});

test('Klarna: bank line "KLARNA*ZALANDO" and Klarna app "Zalando" are one payment', async () => {
  const { isSameRecording, isKlarnaBankNote, isWalletBankNote } = await import('../functions/api/_bank_notification_ingest.js');
  assert.equal(isKlarnaBankNote('KLARNA*ZALANDO'), true);
  assert.equal(isKlarnaBankNote('Zalando'), false);
  assert.equal(isWalletBankNote('PAYPAL *WOLT'), true);
  assert.equal(isSameRecording('KLARNA ZALANDO', 'Zalando', true), true);
  assert.equal(isSameRecording('Zalando', 'KLARNA*ZALANDO', true), true);
  assert.equal(isSameRecording('KLARNA BANK AB', 'Zalando', true), true, 'bank line without the shop');
  assert.equal(isSameRecording('KLARNA*ZALANDO', 'Klarna', true), true, 'Klarna alert without the shop');
  assert.equal(isSameRecording('KLARNA*IKEA', 'Zalando', true), false, 'different shops stay two rows');
});

test('Klarna: a card alert "KLARNA*ZALANDO" from the bank parses to that note', () => {
  const r = Parser.classifyForAutoRecord({ packageName: 'com.EurobankEFG', title: 'Eurobank', text: 'Αγορά 25,00 EUR στην επιχείρηση KLARNA*ZALANDO με την κάρτα ...1234' });
  assert.equal(r.ok, true, r.reason);
  assert.equal(r.parsed.merchant, 'KLARNA ZALANDO');
});

test('Klarna after the bank alert: no second row, the shop name replaces "KLARNA ZALANDO"', async () => {
  const { ingestBankNotification } = await import('../functions/api/_bank_notification_ingest.js');
  const bankRow = { id: 'tx-bank', user_id: USER, note: 'KLARNA ZALANDO', amount: 25, type: 'expense', status: 'active', bank_transaction_id: 'notif:bank', created_at: new Date(Date.now() - 8 * 60 * 1000).toISOString() };
  const log = fakeSupabase({ transactions: [bankRow] });
  const r = await ingestBankNotification(DB, USER, sampleNotification({
    packageName: KLARNA, key: '0|' + KLARNA + '|7|null|1', title: 'Klarna', text: 'Η πληρωμή σου 25,00 € στο Zalando ολοκληρώθηκε', when: Date.now()
  }));
  assert.equal(r.recorded, false);
  assert.equal(r.reason, 'DUPLICATE_MERGED');
  assert.equal(log.inserts.length, 0);
  assert.equal(log.patches[0].body.note, 'Zalando');
});

test('Bank alert after Klarna: no second row, the Klarna shop name stays', async () => {
  const { ingestBankNotification } = await import('../functions/api/_bank_notification_ingest.js');
  const appRow = { id: 'tx-klarna', user_id: USER, note: 'Zalando', amount: 25, type: 'expense', status: 'active', bank_transaction_id: 'notif:klarna', created_at: new Date(Date.now() - 8 * 60 * 1000).toISOString() };
  const log = fakeSupabase({ transactions: [appRow] });
  const r = await ingestBankNotification(DB, USER, sampleNotification({
    key: '0|com.EurobankEFG|8|null|2', text: 'Αγορά 25,00 EUR στην επιχείρηση KLARNA*ZALANDO με την κάρτα ...1234', when: Date.now()
  }));
  assert.equal(r.recorded, false);
  assert.equal(r.reason, 'DUPLICATE_SIMILAR');
  assert.equal(log.inserts.length, 0);
  assert.equal(log.patches.length, 0);
});

test('Klarna: a paid instalment with no matching bank row is recorded once', async () => {
  const { ingestBankNotification } = await import('../functions/api/_bank_notification_ingest.js');
  const log = fakeSupabase({ transactions: [] });
  const r = await ingestBankNotification(DB, USER, sampleNotification({
    packageName: KLARNA, key: '0|' + KLARNA + '|9|null|3', title: 'Payment successful', text: 'You paid €25.00 to Zalando', when: Date.now()
  }));
  assert.equal(r.recorded, true, r.reason);
  assert.equal(log.inserts.length, 1);
  assert.equal(log.inserts[0].type, 'expense');
  assert.equal(log.inserts[0].amount, 25);
  assert.equal(log.inserts[0].note, 'Zalando');
});

test('PayPal and Klarna: amount in the title, name in the text (real PayPal layout, 2026-12-16)', () => {
  const PP = 'com.paypal.android.p2pmobile';
  const cases = [
    // As shown on the phone: title "You received €16.00 EUR", text "from Δημήτρης Σταυροπουλος".
    [PP, 'You received €16.00 EUR', 'from Δημήτρης Σταυροπουλος', 'income', 16, 'Δημήτρης Σταυροπουλος'],
    [PP, 'You sent €16.00 EUR', 'to Δημήτρης Σταυροπουλος', 'expense', 16, 'Δημήτρης Σταυροπουλος'],
    [PP, 'You paid €11.22 EUR', 'to Wolt', 'expense', 11.22, 'Wolt'],
    [PP, 'Πληρώσατε 11,22 € EUR', 'στο Wolt', 'expense', 11.22, 'Wolt'],
    [KLARNA, 'You paid €25.00 EUR', 'to Zalando', 'expense', 25, 'Zalando'],
    [KLARNA, 'Πληρώσατε 25,00 € EUR', 'στο Zalando', 'expense', 25, 'Zalando']
  ];
  for (const [packageName, title, text, type, amount, name] of cases) {
    const r = Parser.classifyForAutoRecord({ packageName, title, text });
    assert.equal(r.ok, true, `should record: ${title} / ${text} (got ${r.reason})`);
    assert.equal(r.parsed.type, type, title);
    assert.equal(r.parsed.amount, amount, title);
    assert.equal(r.parsed.merchant, name, title);
  }
  const upcoming = Parser.classifyForAutoRecord({ packageName: KLARNA, title: 'Upcoming payment €25.00 EUR', text: 'to Zalando tomorrow' });
  assert.equal(upcoming.ok, false);
});

// ATM withdrawals: money moves from the bank to the wallet, it is not spent.
test('an ATM withdrawal is recorded as a transfer to the Cash account', async () => {
  const { ingestBankNotification } = await import('../functions/api/_bank_notification_ingest.js');
  const log = fakeSupabase({
    accounts: [
      { name: 'Μετρητά', type: 'cash', is_active: true },
      { name: 'Eurobank Λογαριασμός', type: 'bank', is_active: true }
    ],
    categories: [{ name: '📦 Διάφορα', type: 'expense' }]
  });
  const r = await ingestBankNotification(DB, USER, sampleNotification({
    text: 'Ανάληψη μετρητών ποσού 50,00 EUR από ATM EUROBANK. Διαθέσιμο υπόλοιπο: 1.234,56 EUR'
  }));
  assert.equal(r.recorded, true);
  const row = log.inserts[0];
  assert.equal(row.type, 'transfer');
  assert.equal(row.category, 'ΜΕΤΑΦΟΡΑ');
  assert.equal(row.account_from, 'Eurobank Λογαριασμός');
  assert.equal(row.account_to, 'Μετρητά');
  assert.equal(row.amount, 50);
  assert.equal(r.transaction.account_from, 'Eurobank Λογαριασμός → Μετρητά');
  assert.equal(r.transaction.shared, undefined);
});

test('a withdrawal stays an expense when the user chose so, or has no Cash account', async () => {
  const { ingestBankNotification } = await import('../functions/api/_bank_notification_ingest.js');
  const text = 'Ανάληψη μετρητών ποσού 50,00 EUR από ATM EUROBANK';
  const chose = fakeSupabase({
    accounts: [{ name: 'Μετρητά', type: 'cash' }, { name: 'Eurobank', type: 'bank' }],
    profiles: [{ family_id: null, premium_active: true, auto_record_withdrawals: 'expense' }]
  });
  await ingestBankNotification(DB, USER, sampleNotification({ text }));
  assert.equal(chose.inserts[0].type, 'expense');

  const noCash = fakeSupabase({ accounts: [{ name: 'Eurobank', type: 'bank' }] });
  await ingestBankNotification(DB, USER, sampleNotification({ text }));
  assert.equal(noCash.inserts[0].type, 'expense');
});

test('ordinary card purchases are not taken for withdrawals', async () => {
  const P = require('../js/bankNotificationParser.js');
  const p = (t) => P.parse({ packageName: 'com.EurobankEFG', title: 'Eurobank', text: t });
  assert.equal(p('Ανάληψη 40,00 € από ATM ΠΕΙΡΑΙΩΣ').isCashWithdrawal, true);
  assert.equal(p('Cash withdrawal of €50.00 at Euronet ATM').isCashWithdrawal, true);
  assert.equal(p('Αγορά 15,50 EUR στην επιχείρηση SKLAVENITIS').isCashWithdrawal, false);
  assert.equal(p('Κατάθεση 100,00 € σε ATM').isCashWithdrawal, false, 'a deposit is income');
});

test('"Ήταν έξοδο" turns a recorded withdrawal into an expense', async () => {
  const { ingestBankNotification, convertWithdrawalToExpense } = await import('../functions/api/_bank_notification_ingest.js');
  const log = fakeSupabase({
    accounts: [{ name: 'Μετρητά', type: 'cash' }, { name: 'Eurobank', type: 'bank' }],
    categories: [{ name: '🍔 Φαγητό', type: 'expense' }, { name: '📦 Διάφορα', type: 'expense' }]
  });
  const r = await ingestBankNotification(DB, USER, sampleNotification({ text: 'Ανάληψη μετρητών 50,00 EUR από ATM EUROBANK' }));
  assert.equal(log.inserts[0].type, 'transfer');
  const out = await convertWithdrawalToExpense(DB, USER, r.transaction.id);
  assert.equal(out.converted, true);
  const patch = log.patches[log.patches.length - 1];
  assert.equal(patch.body.type, 'expense');
  assert.equal(patch.body.category, '📦 Διάφορα');
  assert.equal(patch.body.account_to, null);
  assert.match(patch.query, /type=eq\.transfer/);
  assert.equal(out.transaction.account_from, 'Eurobank');
});

test('a skipped notification is logged without its text', async () => {
  const { ingestBankNotification } = await import('../functions/api/_bank_notification_ingest.js');
  const log = fakeSupabase({ accounts: [{ name: 'Eurobank', type: 'bank' }] });
  const text = 'Κωδικός μίας χρήσης 123456 για αγορά 40,00 EUR στο SKLAVENITIS';
  const r = await ingestBankNotification(DB, USER, sampleNotification({ text }));
  assert.equal(r.recorded, false);
  assert.equal(log.skips.length, 1);
  const row = log.skips[0];
  assert.equal(row.reason, 'SECURITY_CODE');
  assert.equal(row.bank, 'Eurobank');
  assert.equal(row.matched, 'κωδικ');
  assert.equal(row.has_amount, true);
  assert.match(row.user_hash, /^[0-9a-f]{12}$/);
  const all = JSON.stringify(row);
  assert.ok(!all.includes('SKLAVENITIS') && !all.includes('123456') && !all.includes(USER), 'no text, codes or user id');
});
