// Up Hellas meal/benefit card: purchases are recorded, with the shop's name.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const P = require('../js/bankNotificationParser.js');

const up = (text, title = 'Γεια σου KONDO,') => ({ packageName: 'coop.up.hellas', title, text });
const PAID = 'μόλις πλήρωσες -55.01€ στο κατάστημα EKO. 💳';

test('a real Up Hellas purchase is recorded', () => {
  const r = P.classifyForAutoRecord(up(PAID));
  assert.equal(r.ok, true, r.reason);
  assert.equal(r.parsed.amount, 55.01);
  assert.equal(r.parsed.type, 'expense');
  assert.equal(r.parsed.merchant, 'EKO');
  assert.equal(r.parsed.bank, 'Up Hellas');
  assert.equal(r.parsed.suggestedCategory, '🚗 Μεταφορές');
});

test('the name in the greeting never blocks or changes the payment', () => {
  for (const name of ['ΔΩΡΑ', 'PIN', 'LIDL']) {
    const r = P.classifyForAutoRecord(up(PAID, `Γεια σου ${name},`));
    assert.equal(r.ok, true, `${name}: ${r.reason}`);
    assert.equal(r.parsed.merchant, 'EKO');
  }
});

test('top-ups, balances, declines and offers are not recorded', () => {
  for (const t of [
    'μόλις έγινε πίστωση 120.00€ στην κάρτα σου.',
    'Το υπόλοιπο της κάρτας σου είναι 64.99€.',
    'Η πληρωμή 55.01€ στο κατάστημα EKO απορρίφθηκε.',
    'Κέρδισε 10€ με τη νέα προσφορά!'
  ]) assert.equal(P.classifyForAutoRecord(up(t)).ok, false, t);
});

test('it goes to the wallet named after Up, not to one that merely contains "up"', async () => {
  const { resolveAccountName } = await import('../functions/api/_bank_notification_ingest.js');
  const { parsed } = P.classifyForAutoRecord(up(PAID));
  const bank = { name: 'Group Bank', type: 'bank' };
  for (const name of ['Up Hellas', 'Κάρτα Up', 'UpHellas']) {
    assert.equal(resolveAccountName([bank, { name, type: 'card' }], parsed), name);
  }
  assert.equal(resolveAccountName([{ name: 'Μισθοδοσία', type: 'bank' }, { name: 'Group', type: 'cash' }], parsed), 'Μισθοδοσία');
});

test('the phone listens to the Up Hellas app', () => {
  const java = fs.readFileSync(path.join(__dirname, '../android/app/src/main/java/com/budgetassistant/app/BankNotificationListenerService.java'), 'utf8');
  assert.ok(java.includes('"coop.up.hellas"'));
});
