// Regressions from the bug report of 2026-12-18 (v1855): foreign-currency
// conversion, bank-notification amounts and types, the currency field of the
// transaction form, guest transactions after a reload, the rates address, the
// daily allowance and the duplicate checks of the auto-record.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const read = (f) => fs.readFileSync(path.join(ROOT, f), 'utf8');

// ---------------------------------------------------------------------------
// 1. Foreign currency is converted in the right direction
// ---------------------------------------------------------------------------
const CurrencyService = require('../js/CurrencyService.js');
const DAY = '2026-12-18';
CurrencyService._ingestRates('EUR', DAY, { USD: 1.085, JPY: 160, GBP: 0.855 }, 'api');

test('6,20 USD is about 5,71 € (not 6,70 €)', () => {
  assert.equal(CurrencyService.computeAmountBase(6.2, 'USD', 'EUR', DAY), CurrencyService.round(6.2 / 1.085, 4));
  assert.ok(CurrencyService.computeAmountBase(6.2, 'USD', 'EUR', DAY) < 6.2);
});

test('1.000 JPY is a few euros (not 160.000 €)', () => {
  assert.equal(CurrencyService.computeAmountBase(1000, 'JPY', 'EUR', DAY), 6.25);
});

test('a row without amount_base (bank auto-record) is shown converted the same way', () => {
  const tx = { amount: 6.2, currency: 'USD', base_currency: 'EUR', date: DAY };
  assert.equal(CurrencyService.toBase(tx), CurrencyService.round(6.2 / 1.085, 4));
  assert.equal(CurrencyService.displayAmount(tx, 'EUR'), CurrencyService.round(6.2 / 1.085, 4));
  // and agrees with the plain converter
  assert.ok(Math.abs(CurrencyService.toBase(tx) - CurrencyService.convert(6.2, 'USD', 'EUR', DAY)) < 0.001);
});

test('a user whose main currency is GBP: 10 € is 8,55 £', () => {
  assert.equal(CurrencyService.computeAmountBase(10, 'EUR', 'GBP', DAY), 8.55);
});

test('the app.js fallback converter uses the same rate direction', () => {
  assert.match(read('app.js'), /rateToBaseActual : this\.getRate\(baseCurrency, currency, date\)/);
});

test('form preview, saved fields and account balances use the same rate direction', () => {
  const fmt = read('js/currencyFormattingService.js');
  assert.match(fmt, /const baseAmount = CurrencyService\.round\(amount \* rate, 2\)/);
  assert.match(fmt, /return CurrencyService\.round\(balance \* rate, 2\)/);
  assert.match(read('js/highExpenseAlertService.js'), /CurrencyService\.getRate\(baseCurrency, txCurrency, t\.date\)/);
  assert.match(read('js/currencyPickerView.js'), /CurrencyService\.getRate\(baseCurrency, tx\.currency, tx\.date\)/);
});

// ---------------------------------------------------------------------------
// 2, 4, 9, 10. Bank notifications
// ---------------------------------------------------------------------------
const Parser = require('../js/bankNotificationParser.js');
const classify = (text, packageName = 'com.EurobankEFG', title = 'Eurobank') =>
  Parser.classifyForAutoRecord({ packageName, title, text });

test('amounts with thousands are read whole', () => {
  assert.deepEqual(Parser.parseMoney('Μεταφορά 1.500 € προς ΙΩΑΝΝΗ'), { amount: 1500, currency: 'EUR' });
  assert.deepEqual(Parser.parseMoney('You spent €1,250.50 at Apple Store'), { amount: 1250.5, currency: 'EUR' });
  assert.deepEqual(Parser.parseMoney('You spent €1,250 at Apple Store'), { amount: 1250, currency: 'EUR' });
  assert.deepEqual(Parser.parseMoney('15.000 €'), { amount: 15000, currency: 'EUR' });
  assert.deepEqual(Parser.parseMoney('$1250 at X'), { amount: 1250, currency: 'USD' });
  assert.deepEqual(Parser.parseMoney('Αγορά 1.250,50 € στο Χ'), { amount: 1250.5, currency: 'EUR' });
});

test('the account balance is never taken as the payment', () => {
  assert.deepEqual(Parser.parseMoney('Αγορά 6,20 USD στο AMAZON. Διαθέσιμο υπόλοιπο 1.234,56 EUR'), { amount: 6.2, currency: 'USD' });
  assert.deepEqual(Parser.parseMoney('Υπόλοιπο 300,00 €. Αγορά 15,50 € στο Χ'), { amount: 15.5, currency: 'EUR' });
  assert.deepEqual(Parser.parseMoney('6,20 USD (5,74 EUR)'), { amount: 5.74, currency: 'EUR' }, 'the euro charged still wins');
});

test('money in is income, a card payment is an expense', () => {
  assert.equal(classify('Λάβατε 20,00 € από Γιώργος', 'com.revolut.revolut', 'Revolut').parsed.type, 'income');
  assert.equal(classify('Εισερχόμενη μεταφορά 300,00 € από ΠΑΠΑΔΟΠΟΥΛΟΣ').parsed.type, 'income');
  assert.equal(classify('Μεταφορά 300,00 € από ΠΑΠΑΔΟΠΟΥΛΟΣ').parsed.type, 'income');
  assert.equal(classify('Μεταφορά από τον λογαριασμό σας 300,00 € προς ΙΩΑΝΝΗ').parsed.type, 'expense');
  assert.equal(classify('You spent €10.00 at Zara with your credit card', 'com.revolut.revolut', 'Revolut').parsed.type, 'expense');
  assert.equal(classify('Your account was credited with €50.00', 'com.revolut.revolut', 'Revolut').parsed.type, 'income');
});

test('the shop name keeps its letters', () => {
  const merchant = (text) => classify(text).parsed.merchant;
  assert.equal(merchant('Αγορά 12,00 € στο ΑΥΤΟΚΙΝΗΤΟ ΚΕΝΤΡΟ με την κάρτα 1234'), 'ΑΥΤΟΚΙΝΗΤΟ ΚΕΝΤΡΟ');
  assert.equal(merchant('Αγορά 12,00 € στο ΦΟΥΡΝΟΣ ΤΗΣ ΓΕΙΤΟΝΙΑΣ με την κάρτα 1234'), 'ΦΟΥΡΝΟΣ ΤΗΣ ΓΕΙΤΟΝΙΑΣ');
  assert.equal(merchant('Χρέωση κάρτας 15,50 € στο ΣΚΛΑΒΕΝΙΤΗΣ. Υπόλοιπο 300,00 €'), 'ΣΚΛΑΒΕΝΙΤΗΣ');
  assert.equal(merchant('Αγορά 6,20 USD στο AMAZON. Διαθέσιμο υπόλοιπο 1.234,56 EUR'), 'AMAZON');
  assert.equal(merchant('Αγορά 9,99 € στο NETFLIX.COM'), 'NETFLIX.COM');
  assert.equal(classify('You spent €10.00 at Zara with your credit card', 'com.revolut.revolut', 'Revolut').parsed.merchant, 'Zara');
});

test('ordinary purchases are not mistaken for codes or promotions', () => {
  assert.equal(classify('Αγορά με PIN 30,00 € στο LIDL').ok, true);
  assert.equal(classify('Ανάληψη μετρητών €50,00 από ATM ALPHA BANK με χρήση PIN.').ok, true);
  assert.equal(classify('Ανάληψη 40,00 € μέσω PIN από ATM').ok, true);
  assert.equal(classify('Αγορά 25,00 € στο ΔΩΡΟΘΕΟΣ ΚΑΒΑ').ok, true);
  // the real ones are still skipped
  assert.equal(classify('Ο κωδικός PIN της κάρτας σας άλλαξε. Χρέωση 0,00 €').ok, false);
  assert.equal(classify('Ο νέος σας PIN είναι έτοιμος, ποσό 5,00 €').reason, 'SECURITY_CODE');
  assert.equal(classify('Κέρδισε δώρο 50 € με την κάρτα σου').reason, 'PROMOTION');
  assert.equal(classify('Αγόρασε με την κάρτα σου και πάρε 10% επιστροφή έως 20 €').reason, 'PROMOTION');
});

// ---------------------------------------------------------------------------
// 3. The transaction form can hold a currency again
// ---------------------------------------------------------------------------
test('the transaction form has the hidden currency field the picker writes to', () => {
  const html = read('index.html');
  const form = html.slice(html.indexOf('id="transaction-form"'), html.indexOf('</form>', html.indexOf('id="transaction-form"')));
  assert.match(form, /<input type="hidden" id="trans-currency">/);
});

test('app.js passes the currency and the transaction through to the picker module', () => {
  const app = read('app.js');
  assert.match(app, /function initTransactionCurrency\(explicitCurrency\) \{ return CurrencyPickerView\.initTransactionCurrency\(explicitCurrency\); \}/);
  assert.match(app, /function applyActualAmountCorrection\(t\) \{ return CurrencyPickerView\.applyActualAmountCorrection\(t\); \}/);
});

// ---------------------------------------------------------------------------
// 5. Guest transactions survive a reload / language change
// ---------------------------------------------------------------------------
test('guest mode loads the guest\'s own transactions with the demo ones', () => {
  global.window = global;
  Object.assign(global, require('../js/dataIntegrityService.js'));
  const DataLoaderService = require('../js/dataLoaderService.js');
  const storage = new Map([
    ['offline_transactions', JSON.stringify([{ id: 'acct-tx', user_id: 'someone' }, { id: 'demo_1', is_demo: true }])]
  ]);
  global.localStorage = {
    getItem: (k) => (storage.has(k) ? storage.get(k) : null),
    setItem: (k, v) => storage.set(k, String(v)),
    removeItem: (k) => storage.delete(k)
  };
  global.DEFAULT_ACCOUNTS = [{ id: 'acc1', name: 'Cash' }];
  global.DEFAULT_CATEGORIES = [{ id: 'cat1', name: 'Food' }];
  global.getOfflineGuestTransactions = () => [
    { id: 'g1', note: 'Test cafe', amount: 12.5, user_id: null },
    { id: 'demo_1', is_demo: true },
    { id: 'other', user_id: 'someone' }
  ];
  global.state = { guestMode: true, transactions: [], budgets: [], accounts: [], categories: [] };

  DataLoaderService.loadOfflineData();

  const ids = global.state.transactions.map(t => t.id).sort();
  assert.deepEqual(ids, ['demo_1', 'g1'], 'demo + the guest\'s own, never an account\'s rows, no doubles');
  delete global.getOfflineGuestTransactions;
});

// ---------------------------------------------------------------------------
// 6. Exchange rates come from the current Frankfurter address
// ---------------------------------------------------------------------------
test('rates are fetched from api.frankfurter.dev (the .app address answers 301 without CORS)', () => {
  const src = read('js/CurrencyService.js');
  assert.match(src, /https:\/\/api\.frankfurter\.dev\/v1\/latest\?from=/);
  assert.doesNotMatch(src, /api\.frankfurter\.app/);
});

// ---------------------------------------------------------------------------
// 8. Daily allowance counts foreign payments converted
// ---------------------------------------------------------------------------
test('the daily allowance converts amounts in another currency', () => {
  const src = read('js/safeToSpendView.js');
  assert.match(src, /function txAmountInDisplay\(t\)/);
  assert.doesNotMatch(src.replace(/function txAmountInDisplay[\s\S]*?\n}\n/, ''), /return sum \+ \(parseFloat\(t\.amount\) \|\| 0\)/);
});

// ---------------------------------------------------------------------------
// 11. Auto-record duplicate checks
// ---------------------------------------------------------------------------
const DB = { supabaseUrl: 'https://sb.test', serviceRoleKey: 'service-role' };
const USER = '11111111-1111-1111-1111-111111111111';
const res = (status, body) => ({ ok: status >= 200 && status < 300, status, json: async () => body, text: async () => JSON.stringify(body) });

test('near-duplicate rows: every candidate is checked, and only in the same currency', async () => {
  const { findNearDuplicates } = await import('../functions/api/_bank_notification_ingest.js');
  global.fetch = async () => res(200, [
    { id: 'a', note: 'X', currency: 'USD', user_id: USER },
    { id: 'b', note: 'Y', currency: 'EUR', user_id: USER },
    { id: 'c', note: 'Z', currency: null, user_id: USER }
  ]);
  const eur = await findNearDuplicates(DB, {}, { userId: USER, amount: 6.2, type: 'expense', date: DAY, currency: 'EUR' });
  assert.deepEqual(eur.map(r => r.id), ['b', 'c'], 'no currency = euro');
  const usd = await findNearDuplicates(DB, {}, { userId: USER, amount: 6.2, type: 'expense', date: DAY, currency: 'USD' });
  assert.deepEqual(usd.map(r => r.id), ['a']);
});

test('a hand-entered 6,20 € does not hide an auto-recorded 6,20 USD', async () => {
  const { findManualDuplicate } = await import('../functions/api/_bank_notification_ingest.js');
  global.fetch = async () => res(200, [{ id: 'm', note: 'cafe', currency: 'EUR' }]);
  assert.equal(await findManualDuplicate(DB, {}, { userId: USER, amount: 6.2, type: 'expense', date: DAY, currency: 'USD' }), null);
  assert.equal((await findManualDuplicate(DB, {}, { userId: USER, amount: 6.2, type: 'expense', date: DAY, currency: 'EUR' })).id, 'm');
});

test('"με την κάρτα που λήγει σε 1234" is a card, not an expiry reminder', () => {
  const P = require('../js/bankNotificationParser.js');
  const c = (text) => P.classifyForAutoRecord({ packageName: 'com.EurobankEFG', title: 'Eurobank', text });
  assert.equal(c('Ανάληψη 50,00 EUR στο ATM με την κάρτα σου που λήγει σε 1234').ok, true);
  assert.equal(c('Η δόση 120,00 € λήγει σε 3 ημέρες').reason, 'FUTURE_OR_REMINDER');
});
