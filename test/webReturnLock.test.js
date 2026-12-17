const test = require('node:test');
const assert = require('node:assert');
const W = require('../js/webReturnLock.js');

const base = { signedIn: true, native: false, guest: false, delay: '5', reload: false, now: 1_000_000_000 };
const away = (ms, extra) => Object.assign({}, base, { leftAt: base.now - ms }, extra || {});

test('locks after 5 minutes away by default', () => {
  assert.strictEqual(W.shouldLock(away(5 * 60000)), true);
  assert.strictEqual(W.shouldLock(away(4 * 60000)), false);
  assert.strictEqual(W.shouldLock(away(10 * 60000, { delay: undefined })), true);
});

test('never locks on a refresh, the Android app, guests, signed-out or when off', () => {
  assert.strictEqual(W.shouldLock(away(60 * 60000, { reload: true })), false);
  assert.strictEqual(W.shouldLock(away(60 * 60000, { native: true })), false);
  assert.strictEqual(W.shouldLock(away(60 * 60000, { guest: true })), false);
  assert.strictEqual(W.shouldLock(away(60 * 60000, { signedIn: false })), false);
  assert.strictEqual(W.shouldLock(away(60 * 60000, { delay: 'off' })), false);
});

test('first open on a browser (never left) does not lock', () => {
  assert.strictEqual(W.shouldLock(Object.assign({}, base, { leftAt: 0 })), false);
});

test('immediately, 1 and 15 minutes', () => {
  assert.strictEqual(W.shouldLock(away(3000, { delay: 'immediate' })), true);
  assert.strictEqual(W.shouldLock(away(500, { delay: 'immediate' })), false);
  assert.strictEqual(W.shouldLock(away(61000, { delay: '1' })), true);
  assert.strictEqual(W.shouldLock(away(14 * 60000, { delay: '15' })), false);
  assert.strictEqual(W.shouldLock(away(15 * 60000, { delay: '15' })), true);
});

test('quick sign-in button names the device method', () => {
  assert.match(W.quickLabel('Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)', true), /Touch ID/);
  assert.match(W.quickLabel('Mozilla/5.0 (Windows NT 10.0; Win64; x64)', true), /Windows Hello/);
  assert.match(W.quickLabel('Mozilla/5.0 (iPhone; CPU iPhone OS 17_0)', true), /Face ID/);
  assert.match(W.quickLabel('Mozilla/5.0 (Linux; Android 14)', true), /δαχτυλικό/);
  assert.match(W.quickLabel('Mozilla/5.0 (X11; Linux x86_64)', false), /device unlock/);
});

test('email is shown half hidden, initials from the name', () => {
  assert.strictEqual(W.maskEmail('mario@example.com'), 'ma•••@example.com');
  assert.strictEqual(W.initials('Mario Kon', 'x@y.z'), 'MK');
  assert.strictEqual(W.initials('', 'mario@x.y'), 'M');
});
