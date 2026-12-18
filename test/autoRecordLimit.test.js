// Free automatic recording: 30 a month per household, then suggestions the
// user adds with one tap. Against a fake Supabase.
const test = require('node:test');
const assert = require('node:assert/strict');

const DB = { supabaseUrl: 'https://sb.test', serviceRoleKey: 'service-role' };
const ME = '11111111-1111-1111-1111-111111111111';
const PARTNER = '22222222-2222-2222-2222-222222222222';
const FAMILY = 'ffffffff-ffff-ffff-ffff-ffffffffffff';
const JAN = Date.parse('2027-01-21T12:00:00Z');

function res(status, body) {
  return { ok: status >= 200 && status < 300, status, json: async () => body, text: async () => JSON.stringify(body) };
}

function stripOp(v) { return decodeURIComponent(String(v || '')).replace(/^[a-z]+\./, ''); }

/**
 * world: { profiles, transactions, suggestions, noSuggestionsTable }.
 * Profiles have id, family_id and plan columns.
 */
function fakeSupabase(world) {
  world.transactions = world.transactions || [];
  world.suggestions = world.suggestions || [];
  const log = { inserts: [], suggestionInserts: [], queries: [] };
  let seq = 0;
  global.fetch = async (url, init = {}) => {
    const u = new URL(url);
    const method = (init.method || 'GET').toUpperCase();
    const q = (k) => u.searchParams.get(k);
    log.queries.push(`${method} ${u.pathname}?${u.searchParams.toString()}`);
    switch (`${method} ${u.pathname}`) {
      case 'GET /rest/v1/accounts': return res(200, [{ name: 'Eurobank Visa ****1234', type: 'card', is_active: true }]);
      case 'GET /rest/v1/categories': return res(200, [{ name: 'Σούπερ μάρκετ', type: 'expense' }]);
      case 'GET /rest/v1/profiles': {
        const all = world.profiles || [];
        const id = q('id');
        const or = q('or');
        let rows = all;
        if (id) rows = all.filter(p => p.id === stripOp(id));
        else if (or) {
          const m = /id\.eq\.([^,]+),family_id\.eq\.([^)]+)/.exec(decodeURIComponent(or));
          rows = all.filter(p => p.id === m[1] || p.family_id === m[2]);
        }
        const cols = (q('select') || '').split(',');
        return res(200, rows.map(p => Object.fromEntries(cols.filter(c => c in p).map(c => [c, p[c]]))));
      }
      case 'GET /rest/v1/transactions': {
        if (q('amount')) return res(200, []); // near-duplicate and typed-by-hand lookups
        const btx = q('bank_transaction_id') || '';
        if (btx.startsWith('eq.')) return res(200, world.transactions.filter(t => t.bank_transaction_id === stripOp(btx)));
        const users = q('user_id') || '';
        if (users.startsWith('in.')) {
          const ids = decodeURIComponent(users).slice(4, -1).split(',');
          const dates = u.searchParams.getAll('date');
          const from = stripOp(dates.find(d => d.startsWith('gte.')));
          const to = stripOp(dates.find(d => d.startsWith('lt.')));
          const rows = world.transactions.filter(t => ids.includes(t.user_id) && String(t.bank_transaction_id).startsWith('notif:') &&
            t.status === 'active' && t.date >= from && t.date < to);
          return res(200, rows.slice(0, Number(q('limit') || 1000)).map(t => ({ id: t.id })));
        }
        return res(200, []);
      }
      case 'POST /rest/v1/transactions': {
        const row = JSON.parse(init.body);
        if (world.transactions.some(t => t.bank_transaction_id === row.bank_transaction_id)) return res(409, 'duplicate');
        const created = { id: `tx-${++seq}`, ...row };
        world.transactions.push(created);
        log.inserts.push(created);
        return res(201, [created]);
      }
      case 'GET /rest/v1/auto_record_suggestions': {
        if (world.noSuggestionsTable) return res(404, { message: 'relation does not exist' });
        let rows = world.suggestions;
        if (q('id')) rows = rows.filter(s => s.id === stripOp(q('id')));
        if (q('fingerprint')) rows = rows.filter(s => s.fingerprint === stripOp(q('fingerprint')));
        if (q('status')) rows = rows.filter(s => s.status === stripOp(q('status')));
        if (q('user_id')) rows = rows.filter(s => s.user_id === stripOp(q('user_id')));
        if (q('or')) {
          const m = /user_id\.eq\.([^,]+),family_id\.eq\.([^)]+)/.exec(decodeURIComponent(q('or')));
          rows = rows.filter(s => s.user_id === m[1] || s.family_id === m[2]);
        }
        return res(200, rows);
      }
      case 'POST /rest/v1/auto_record_suggestions': {
        if (world.noSuggestionsTable) return res(404, { message: 'relation does not exist' });
        const body = JSON.parse(init.body);
        if (world.suggestions.some(s => s.fingerprint === body.fingerprint)) return res(409, 'duplicate');
        const s = { id: `sg-${++seq}`, status: 'pending', created_at: new Date(JAN).toISOString(), ...body };
        world.suggestions.push(s);
        log.suggestionInserts.push(s);
        return res(201, [s]);
      }
      case 'PATCH /rest/v1/auto_record_suggestions': {
        const body = JSON.parse(init.body);
        const rows = world.suggestions.filter(s => s.id === stripOp(q('id')) && (!q('status') || s.status === stripOp(q('status'))));
        rows.forEach(s => Object.assign(s, body));
        return res(200, rows);
      }
      default: throw new Error(`unexpected ${method} ${u.pathname}`);
    }
  };
  return log;
}

const note = (over = {}) => ({
  packageName: 'com.EurobankEFG',
  key: `0|com.EurobankEFG|${Math.random()}`,
  when: JAN,
  localDate: '2027-01-21',
  title: 'Eurobank',
  text: 'Αγορά 18,40 EUR στην επιχείρηση SKLAVENITIS με την κάρτα ...1234',
  ...over
});

/** n active auto-recorded rows this month, spread over the given users. */
function recorded(n, users, date = '2027-01-10') {
  return Array.from({ length: n }, (_, i) => ({
    id: `old-${i}`, user_id: users[i % users.length], bank_transaction_id: `notif:old${i}`, status: 'active', date
  }));
}

const CAPS = { caps: ['suggestions'] };

test('limit helpers: month range, start month, unlimited plans', async () => {
  const L = await import('../functions/api/_auto_record_limit.js');
  assert.equal(L.FREE_AUTO_RECORD_LIMIT, 30);
  assert.deepEqual(L.monthRange('2027-12-05'), { month: '2027-12', from: '2027-12-01', to: '2028-01-01' });
  assert.equal(L.limitAppliesTo('2026-12'), false);
  assert.equal(L.limitAppliesTo('2027-01'), true);
  const now = JAN;
  assert.equal(L.isUnlimitedProfile({ premium_active: true }, now), true, 'PRO bought / legacy');
  assert.equal(L.isUnlimitedProfile({ pro_until: '2027-06-01T00:00:00Z' }, now), true, 'PRO yearly');
  assert.equal(L.isUnlimitedProfile({ pro_trial_until: '2027-01-25T00:00:00Z' }, now), true, 'trial');
  assert.equal(L.isUnlimitedProfile({ ai_plus_until: '2027-02-01T00:00:00Z' }, now), true, 'AI Plus');
  assert.equal(L.isUnlimitedProfile({ pro_trial_until: '2027-01-01T00:00:00Z', premium_active: false }, now), false, 'trial ended');
});

test('free household under the limit: recorded, with the counter', async () => {
  const { ingestBankNotification } = await import('../functions/api/_bank_notification_ingest.js');
  const log = fakeSupabase({ profiles: [{ id: ME, family_id: null, premium_active: false }], transactions: recorded(24, [ME]) });
  const r = await ingestBankNotification(DB, ME, note(), CAPS);
  assert.equal(r.recorded, true);
  assert.equal(log.inserts.length, 1);
  assert.deepEqual(r.usage, { count: 25, limit: 30, unlimited: false });
});

test('free household at 30: a suggestion, no transaction', async () => {
  const { ingestBankNotification } = await import('../functions/api/_bank_notification_ingest.js');
  const log = fakeSupabase({ profiles: [{ id: ME, family_id: null, premium_active: false }], transactions: recorded(30, [ME]) });
  const r = await ingestBankNotification(DB, ME, note(), CAPS);
  assert.equal(r.recorded, false);
  assert.equal(r.reason, 'FREE_LIMIT');
  assert.equal(r.suggested, true);
  assert.equal(log.inserts.length, 0, 'nothing written to transactions');
  assert.equal(log.suggestionInserts.length, 1);
  assert.equal(r.suggestion.amount, 18.4);
  assert.equal(r.suggestion.category, 'Σούπερ μάρκετ', 'prepared like an automatic recording');
  assert.equal(r.suggestion.account_from, 'Eurobank Visa ****1234');
  assert.match(log.suggestionInserts[0].fingerprint, /^notif:/);
});

test('the 30 are shared by the household: partner\'s recordings count', async () => {
  const { ingestBankNotification } = await import('../functions/api/_bank_notification_ingest.js');
  const log = fakeSupabase({
    profiles: [{ id: ME, family_id: FAMILY, premium_active: false }, { id: PARTNER, family_id: FAMILY, premium_active: false }],
    transactions: recorded(30, [ME, PARTNER])
  });
  const r = await ingestBankNotification(DB, ME, note(), CAPS);
  assert.equal(r.reason, 'FREE_LIMIT');
  assert.equal(log.suggestionInserts[0].family_id, FAMILY);
});

test('a member alone in their household has their own 30', async () => {
  const { ingestBankNotification } = await import('../functions/api/_bank_notification_ingest.js');
  fakeSupabase({
    profiles: [{ id: ME, family_id: null, premium_active: false }, { id: PARTNER, family_id: null, premium_active: false }],
    transactions: recorded(40, [PARTNER]).concat(recorded(3, [ME]).map(t => ({ ...t, id: 'me-' + t.id, bank_transaction_id: 'notif:me' + t.id })))
  });
  const r = await ingestBankNotification(DB, ME, note(), CAPS);
  assert.equal(r.recorded, true);
  assert.equal(r.usage.count, 4);
});

test('PRO, legacy, yearly, trial or AI Plus anywhere in the household: no limit', async () => {
  const { ingestBankNotification } = await import('../functions/api/_bank_notification_ingest.js');
  const plans = [
    { premium_active: true, premium_purchased_at: '2026-10-01T00:00:00Z' },
    { premium_active: true, premium_purchased_at: '2026-12-01T00:00:00Z' },
    { premium_active: false, pro_until: '2027-12-01T00:00:00Z' },
    { premium_active: false, pro_trial_until: '2027-01-25T00:00:00Z' },
    { premium_active: false, ai_plus_until: '2027-02-10T00:00:00Z' }
  ];
  for (const plan of plans) {
    const log = fakeSupabase({
      profiles: [{ id: ME, family_id: FAMILY, premium_active: false }, { id: PARTNER, family_id: FAMILY, ...plan }],
      transactions: recorded(80, [ME, PARTNER])
    });
    const r = await ingestBankNotification(DB, ME, note(), CAPS);
    assert.equal(r.recorded, true, JSON.stringify(plan));
    assert.equal(log.suggestionInserts.length, 0);
    assert.equal(r.usage.unlimited, true);
  }
});

test('older phones (no caps) and months before 2027-01 are never limited', async () => {
  const { ingestBankNotification } = await import('../functions/api/_bank_notification_ingest.js');
  let log = fakeSupabase({ profiles: [{ id: ME, family_id: null, premium_active: false }], transactions: recorded(60, [ME]) });
  let r = await ingestBankNotification(DB, ME, note());
  assert.equal(r.recorded, true, 'old APK keeps recording');
  assert.equal(r.usage, undefined);

  log = fakeSupabase({ profiles: [{ id: ME, family_id: null, premium_active: false }], transactions: recorded(60, [ME], '2026-12-10') });
  r = await ingestBankNotification(DB, ME, note({ localDate: '2026-12-20', when: Date.parse('2026-12-20T10:00:00Z') }), CAPS);
  assert.equal(r.recorded, true, 'December 2026 is before the limit');
  assert.equal(log.suggestionInserts.length, 0);
});

test('a new month starts the count again', async () => {
  const { ingestBankNotification } = await import('../functions/api/_bank_notification_ingest.js');
  fakeSupabase({ profiles: [{ id: ME, family_id: null, premium_active: false }], transactions: recorded(30, [ME], '2027-01-15') });
  const r = await ingestBankNotification(DB, ME, note({ localDate: '2027-02-01', when: Date.parse('2027-02-01T08:00:00Z') }), CAPS);
  assert.equal(r.recorded, true, 'February starts again');
  assert.equal(r.usage.count, 1);
});

test('undone (trashed) rows free their place', async () => {
  const { ingestBankNotification } = await import('../functions/api/_bank_notification_ingest.js');
  const rows = recorded(30, [ME]);
  rows[0].status = 'deleted';
  fakeSupabase({ profiles: [{ id: ME, family_id: null, premium_active: false }], transactions: rows });
  const r = await ingestBankNotification(DB, ME, note(), CAPS);
  assert.equal(r.recorded, true);
});

test('before the migration (no suggestions table) the payment is recorded, never lost', async () => {
  const { ingestBankNotification } = await import('../functions/api/_bank_notification_ingest.js');
  const log = fakeSupabase({ profiles: [{ id: ME, family_id: null, premium_active: false }], transactions: recorded(30, [ME]), noSuggestionsTable: true });
  const r = await ingestBankNotification(DB, ME, note(), CAPS);
  assert.equal(r.recorded, true);
  assert.equal(log.inserts.length, 1);
});

test('the same notification delivered twice gives one suggestion', async () => {
  const { ingestBankNotification } = await import('../functions/api/_bank_notification_ingest.js');
  const log = fakeSupabase({ profiles: [{ id: ME, family_id: null, premium_active: false }], transactions: recorded(30, [ME]) });
  const n = note({ key: 'same-key' });
  const a = await ingestBankNotification(DB, ME, n, CAPS);
  const b = await ingestBankNotification(DB, ME, n, CAPS);
  assert.equal(log.suggestionInserts.length, 1);
  assert.equal(a.suggestion.id, b.suggestion.id);
});

test('the partner\'s phone catching the same payment does not add a second suggestion', async () => {
  const { ingestBankNotification } = await import('../functions/api/_bank_notification_ingest.js');
  const log = fakeSupabase({
    profiles: [{ id: ME, family_id: FAMILY, premium_active: false }, { id: PARTNER, family_id: FAMILY, premium_active: false }],
    transactions: recorded(30, [ME, PARTNER])
  });
  // created_at of the fake rows is JAN; Date.now() in the test is "now", so put the first one now.
  const a = await ingestBankNotification(DB, ME, note(), CAPS);
  log.suggestionInserts[0].created_at = new Date().toISOString();
  const b = await ingestBankNotification(DB, PARTNER, note(), CAPS);
  assert.equal(log.suggestionInserts.length, 1);
  assert.equal(b.suggestion.id, a.suggestion.id);
});

test('accept adds the transaction once; a second tap does nothing', async () => {
  const { ingestBankNotification } = await import('../functions/api/_bank_notification_ingest.js');
  const { acceptSuggestion } = await import('../functions/api/_auto_record_limit.js');
  const log = fakeSupabase({ profiles: [{ id: ME, family_id: null, premium_active: false }], transactions: recorded(30, [ME]) });
  const s = await ingestBankNotification(DB, ME, note(), CAPS);
  const first = await acceptSuggestion(DB, ME, s.suggestion.id);
  assert.equal(first.accepted, true);
  assert.equal(log.inserts.length, 1);
  assert.equal(log.inserts[0].bank_transaction_id, s.fingerprint);
  assert.equal(log.inserts[0].amount, 18.4);
  assert.equal(first.transaction.category, 'Σούπερ μάρκετ');
  const again = await acceptSuggestion(DB, ME, s.suggestion.id);
  assert.equal(again.accepted, false);
  assert.equal(log.inserts.length, 1);
});

test('a household member can accept; a stranger cannot', async () => {
  const { ingestBankNotification } = await import('../functions/api/_bank_notification_ingest.js');
  const { acceptSuggestion, dismissSuggestion } = await import('../functions/api/_auto_record_limit.js');
  const STRANGER = '33333333-3333-3333-3333-333333333333';
  const log = fakeSupabase({
    profiles: [
      { id: ME, family_id: FAMILY, premium_active: false },
      { id: PARTNER, family_id: FAMILY, premium_active: false },
      { id: STRANGER, family_id: null, premium_active: false }
    ],
    transactions: recorded(30, [ME])
  });
  const s = await ingestBankNotification(DB, ME, note(), CAPS);
  assert.equal((await acceptSuggestion(DB, STRANGER, s.suggestion.id)).accepted, false);
  assert.equal((await dismissSuggestion(DB, STRANGER, s.suggestion.id)).dismissed, false);
  assert.equal(log.inserts.length, 0);
  assert.equal((await acceptSuggestion(DB, PARTNER, s.suggestion.id)).accepted, true);
  assert.equal(log.inserts[0].user_id, ME, 'the row stays the phone owner\'s');
});

test('dismiss hides the suggestion; the same notification again is not suggested again', async () => {
  const { ingestBankNotification } = await import('../functions/api/_bank_notification_ingest.js');
  const { dismissSuggestion, listSuggestions } = await import('../functions/api/_auto_record_limit.js');
  const log = fakeSupabase({ profiles: [{ id: ME, family_id: null, premium_active: false }], transactions: recorded(30, [ME]) });
  const n = note({ key: 'dismiss-me' });
  const s = await ingestBankNotification(DB, ME, n, CAPS);
  assert.equal((await dismissSuggestion(DB, ME, s.suggestion.id)).dismissed, true);
  const again = await ingestBankNotification(DB, ME, n, CAPS);
  assert.equal(again.reason, 'SUGGESTION_DISMISSED');
  assert.equal(log.inserts.length, 0);
  const list = await listSuggestions(DB, ME, JAN);
  assert.equal(list.pending.length, 0);
});

test('list: pending suggestions of the household and the exact counter', async () => {
  const { ingestBankNotification } = await import('../functions/api/_bank_notification_ingest.js');
  const { listSuggestions } = await import('../functions/api/_auto_record_limit.js');
  fakeSupabase({
    profiles: [{ id: ME, family_id: FAMILY, premium_active: false }, { id: PARTNER, family_id: FAMILY, premium_active: false }],
    transactions: recorded(33, [ME, PARTNER])
  });
  await ingestBankNotification(DB, PARTNER, note({ text: 'Αγορά 14,90 EUR στην επιχείρηση WOLT με την κάρτα ...1234' }), CAPS);
  const list = await listSuggestions(DB, ME, JAN);
  assert.equal(list.pending.length, 1, 'the partner\'s suggestion shows on my phone too');
  assert.equal(list.pending[0].amount, 14.9);
  assert.equal(list.usage.count, 33);
  assert.equal(list.usage.limit, 30);
  assert.equal(list.usage.overLimit, true);
});

test('POST /api/bank-notification passes caps and handles accept / dismiss', async () => {
  const src = require('node:fs').readFileSync(require('node:path').join(__dirname, '../functions/api/bank-notification.js'), 'utf8');
  assert.match(src, /action === 'accept'/);
  assert.match(src, /action === 'dismiss'/);
  assert.match(src, /ingestBankNotification\(db, device\.userId, body\.notification, \{ caps \}\)/);
});
