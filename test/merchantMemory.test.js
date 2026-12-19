// The app remembers the category and subcategory the user gave a shop, even
// after they renamed the first payment.
const test = require('node:test');
const assert = require('node:assert/strict');

const DB = { supabaseUrl: 'https://sb.test', serviceRoleKey: 'k' };
const USER = '11111111-1111-1111-1111-111111111111';
const CATS = [{ name: 'ΔΙΑΦΟΡΑ', type: 'expense' }, { name: '🛒 ΔΙΑΤΡΟΦΗ', type: 'expense' }];
const res = (status, body) => ({ ok: status < 300, status, json: async () => body, text: async () => '' });

function world(rows) {
  const w = { rows, historyUrls: [] };
  global.fetch = async (url, init = {}) => {
    const u = new URL(url); const method = init.method || 'GET';
    if (u.pathname.endsWith('/categories')) return res(200, CATS);
    if (u.pathname.endsWith('/transactions')) {
      if (method === 'POST') { const r = { id: `tx-${w.rows.length + 1}`, ...JSON.parse(init.body) }; w.rows.push(r); return res(201, [r]); }
      if ((u.searchParams.get('select') || '') === 'category,subcategory') {
        const or = u.searchParams.get('or') || ''; w.historyUrls.push(or);
        const key = (or.match(/auto_merchant\.eq\.([^,]+),/) || [])[1];
        return res(200, w.rows.filter(r => r.status === 'active' && ((key && r.auto_merchant === key) || or.includes(`"${r.note}"`)))
          .sort((a, b) => (b.updated || 0) - (a.updated || 0)));
      }
      return res(200, []);
    }
    return res(200, []);
  };
  return w;
}
const pay = (n, shop) => ({
  packageName: 'com.EurobankEFG', key: `k${n}`, when: Date.parse('2026-12-01T10:00:00Z') + n * 86400000,
  title: 'Eurobank', text: `Αγορά ${10 + n},50 EUR στην επιχείρηση ${shop} με την κάρτα ...1234`
});

test('a corrected payment teaches the category and subcategory of that shop', async () => {
  const { ingestBankNotification } = await import('../functions/api/_bank_notification_ingest.js');
  const w = world([]);
  await ingestBankNotification(DB, USER, pay(1, 'XQZ TRADE OE'));
  assert.equal(w.rows[0].category, 'ΔΙΑΦΟΡΑ');
  assert.equal(w.rows[0].subcategory, undefined);
  assert.ok(w.rows[0].auto_merchant);

  // The user fixes it: category, subcategory and a readable title.
  Object.assign(w.rows[0], { category: '🛒 ΔΙΑΤΡΟΦΗ', subcategory: 'Χασάπης', note: 'Κρέας', updated: 2 });

  await ingestBankNotification(DB, USER, pay(2, 'XQZ TRADE OE'));
  assert.equal(w.rows[1].category, '🛒 ΔΙΑΤΡΟΦΗ');
  assert.equal(w.rows[1].subcategory, 'Χασάπης');

  // Another shop learns nothing from it.
  await ingestBankNotification(DB, USER, pay(3, 'WKV STORE'));
  assert.equal(w.rows[2].category, 'ΔΙΑΦΟΡΑ');
  assert.equal(w.rows[2].subcategory, undefined);
});

test('payments recorded before the shop key existed are still found by title', async () => {
  const { ingestBankNotification } = await import('../functions/api/_bank_notification_ingest.js');
  const w = world([{ id: 'old', status: 'active', type: 'expense', note: 'XQZ TRADE OE', category: '🛒 ΔΙΑΤΡΟΦΗ', subcategory: 'Φούρνος', updated: 1 }]);
  await ingestBankNotification(DB, USER, pay(1, 'XQZ TRADE OE'));
  assert.equal(w.rows[1].category, '🛒 ΔΙΑΤΡΟΦΗ');
  assert.equal(w.rows[1].subcategory, 'Φούρνος');
});

test('merchantKey ignores case, punctuation and terminal numbers, and skips nameless alerts', async () => {
  const { merchantKey, rememberedSubcategory } = await import('../functions/api/_bank_notification_ingest.js');
  assert.equal(merchantKey('SUMUP *KAFE 00123'), merchantKey('SumUp Kafe 00456'));
  assert.equal(merchantKey('Καφές'), 'ΚΑΦΕΣ');
  assert.notEqual(merchantKey('XQZ A'), merchantKey('XQZ B'));
  assert.equal(merchantKey('PAYPAL'), null);
  assert.equal(merchantKey('Eurobank Συναλλαγή'), null);
  assert.equal(rememberedSubcategory([{ category: 'A', subcategory: 'x' }], 'B'), null);
  assert.equal(rememberedSubcategory([{ category: 'A', subcategory: '' }], 'A'), null);
});
