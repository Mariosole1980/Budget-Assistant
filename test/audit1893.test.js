const { test } = require('node:test');
const assert = require('node:assert');

test('a category is found by its name before its emoji', () => {
  const C = require('../js/constants.js');
  Object.keys(C).forEach(k => { global[k] = C[k]; });
  global.window = global;
  global.normalizeString = (s) => String(s || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
  global.state = { lang: 'el', categories: [{ name: '🧩ΔΙΑΦΟΡΑ ΕΞΟΔΑ', type: 'expense', icon: 'x' }, { name: '📦 Πωλήσεις', type: 'income', icon: 'y' }] };
  const H = require('../js/categoryHelperService.js');
  assert.strictEqual(H.stripLeadingEmoji(H.getCategoryInfo('📦 Διάφορα', 'expense').name).trim(), 'Διάφορα');
  assert.strictEqual(H.getCategoryInfo('📦 Πωλήσεις', 'income').name, '📦 Πωλήσεις');
  assert.notStrictEqual(H.resolveCategoryInfo('📦 Διάφορα', 'expense').type, 'income');
  global.state.categories.push({ name: '🚗 ΑΥΤΟΚΙΝΗΤΟ', type: 'expense', icon: 'z' });
  assert.strictEqual(H.getCategoryInfo('Αυτοκίνητο', 'expense').icon, 'z');
});

test('shop names lose the bank\'s tail, real names stay', () => {
  const P = require('../js/bankNotificationParser.js');
  const t = P.tidyMerchant;
  assert.strictEqual(t('efood NL//'), 'efood');
  assert.strictEqual(t('OASA ETICKET POS GR με'), 'OASA ETICKET POS');
  assert.strictEqual(t('KREOPOLEIO TA TRIKAL GR'), 'KREOPOLEIO TA TRIKAL');
  assert.strictEqual(t('ANTHROPIC CLAUDE SUB IE//'), 'ANTHROPIC CLAUDE SUB');
  ['ΣΚΛΑΒΕΝΙΤΗΣ', 'JUMBO AG', 'Coffee Island', 'ZARA'].forEach(n => assert.strictEqual(t(n), n));
  assert.strictEqual(P.predictCategory('KREOPOLEIO TA TRIKAL', ''), '🍔 Τρόφιμα');
});

test('the user\'s last choice for a shop wins, also under its old spelling', async () => {
  const { resolveCategoryName, noteSpellings } = await import('../functions/api/_bank_notification_ingest.js');
  const cats = [{ name: '🍔 Τρόφιμα', type: 'expense' }, { name: '🛒 ΔΙΑΤΡΟΦΗ', type: 'expense' }];
  const p = { merchant: 'efood', suggestedCategory: '🍔 Τρόφιμα', type: 'expense' };
  assert.strictEqual(resolveCategoryName(cats, p, { historyCategories: ['🛒 ΔΙΑΤΡΟΦΗ'] }), '🛒 ΔΙΑΤΡΟΦΗ');
  assert.strictEqual(resolveCategoryName(cats, p), '🍔 Τρόφιμα');
  assert.ok(noteSpellings('efood').includes('"efood NL//"'));
  assert.ok(noteSpellings('a"b').includes('"a\\"b"'));
});

test('default categories are never seeded on an unconfirmed empty answer', async () => {
  const { isReallyEmptyInCloud } = require('../js/dataLoaderService.js');
  const client = (rows) => ({ from: (t) => ({ select: () => ({ eq: () => ({ range: async () => rows[t] }) }) }) });
  const none = { data: [], error: null }, one = { data: [{ id: 1 }], error: null };
  assert.strictEqual(await isReallyEmptyInCloud(client({ categories: none, profiles: one }), 'u', 'categories'), true);
  assert.strictEqual(await isReallyEmptyInCloud(client({ categories: none, profiles: none }), 'u', 'categories'), false, 'session not ready');
  assert.strictEqual(await isReallyEmptyInCloud(client({ categories: one, profiles: one }), 'u', 'categories'), false);
  assert.strictEqual(await isReallyEmptyInCloud(client({ categories: { data: null, error: {} }, profiles: one }), 'u', 'categories'), false);
});

test('a sync that replaces the wallets computes their opening balances at once', () => {
  const src = require('fs').readFileSync(require('path').join(__dirname, '..', 'js', 'supabaseRealtimeService.js'), 'utf8');
  const after = src.slice(src.indexOf('state.accounts = accsRes.data;')).split('\n').slice(0, 5).join('\n');
  assert.match(after, /calculateInitialBalances\(\)/);
});
