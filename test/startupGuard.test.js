'use strict';

// The start-up guard lives inline in index.html: run it here with a fake page.
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const html = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');
const code = html.slice(html.indexOf('// 2. Start-up guard'), html.indexOf('// 3. Secret Developer Tap Handlers'));

function page({ session = {}, onLine = true, native = false, storage = true, local = {}, serverOk = true } = {}) {
  const on = {}, timers = [];
  const p = { sent: [], button: { style: {} }, reloads: 0, screen: null, text: { textContent: '' }, timers, session };
  const add = (n, fn) => { (on[n] = on[n] || []).push(fn); };
  const document = {
    readyState: 'loading', visibilityState: 'visible', addEventListener: add,
    getElementById: (id) => (id === 'opening-screen' ? p.screen : id === 'opening-screen-text' && p.screen ? p.text : id === 'opening-screen-btn' && p.screen ? p.button : null),
    createElement: () => ({ style: {}, setAttribute() {}, remove() { p.screen = null; } }),
    body: { appendChild: (d) => { p.screen = d; } }
  };
  const ctx = {
    document, navigator: { onLine }, performance: { now: () => 1 }, console: { error() {} },
    localStorage: { getItem: (k) => (k in local ? local[k] : null), setItem: (k, v) => { local[k] = v; }, removeItem: (k) => { delete local[k]; } },
    ErrorReporter: { send: (i) => { p.sent.push(i); return Promise.resolve(serverOk); } },
    sessionStorage: {
      getItem: (k) => { if (!storage) throw new Error('blocked'); return k in session ? session[k] : null; },
      setItem: (k, v) => { if (!storage) throw new Error('blocked'); session[k] = v; },
      removeItem: (k) => { delete session[k]; }
    },
    setTimeout: (fn, ms) => { const t = { fn, ms }; timers.push(t); return t; },
    clearTimeout: (t) => { const i = timers.indexOf(t); if (i >= 0) timers.splice(i, 1); },
    location: { reload: () => { p.reloads++; } },
    addEventListener: add, removeEventListener: () => {}
  };
  if (native) ctx.Capacitor = { isNativePlatform: () => true };
  ctx.window = ctx;
  vm.runInNewContext(code, ctx);
  p.win = ctx;
  p.emit = (n, e) => (on[n] || []).slice().forEach((fn) => fn(e || {}));
  p.run = (ms) => timers.splice(0).forEach((t) => (t.ms === ms ? t.fn() : timers.push(t)));
  p.ready = () => { document.readyState = 'complete'; p.emit('DOMContentLoaded'); p.run(0); };
  return p;
}

test('start-up: first failure reloads at once without showing anything', () => {
  const p = page();
  p.emit('error', { message: 'state is not defined' });
  p.ready();
  assert.strictEqual(p.screen, null);
  p.run(0);
  assert.strictEqual(p.reloads, 1);
});

test('start-up: 4 tries, each waiting longer, then it stops: never a loop', () => {
  const session = {};
  [0, 3000, 10000, 30000].forEach((ms) => {
    const p = page({ session });
    p.ready();
    p.win.retryStartup('broken');
    p.win.retryStartup('broken again');
    assert.strictEqual(!!p.screen, ms > 0);
    p.run(ms);
    assert.strictEqual(p.reloads, 1);
  });
  const last = page({ session });
  last.ready();
  last.win.retryStartup('broken');
  last.win.retryStartup('broken again');
  [0, 3000, 10000, 30000].forEach((ms) => last.run(ms));
  assert.strictEqual(last.reloads, 0);
  assert.strictEqual(last.button.style.display, 'block');
  last.button.onclick();
  assert.strictEqual(last.reloads, 1, 'only the user starts it again');
  assert.strictEqual(session.startup_tries, undefined);
});

test('start-up: blocked storage (tries cannot be counted) never reloads by itself', () => {
  const p = page({ storage: false });
  p.ready();
  p.win.retryStartup('broken');
  [0, 3000, 10000, 30000].forEach((ms) => p.run(ms));
  assert.strictEqual(p.reloads, 0);
  assert.strictEqual(p.button.style.display, 'block');
});

test('start-up: failed tries stay in the log until the server has them', async () => {
  const local = {}, session = {};
  const bad = page({ local, session });
  bad.ready();
  bad.win.retryStartup('no file');
  assert.strictEqual(JSON.parse(local.startup_log).length, 1);

  const offline = page({ local, session, serverOk: false });
  offline.win._appLoaded = true;
  offline.win.startupDone();
  offline.run(8000);
  await new Promise(setImmediate);
  assert.strictEqual(offline.sent.length, 1);
  assert.strictEqual(JSON.parse(local.startup_log).length, 1, 'not delivered: kept');

  const good = page({ local, session });
  good.win._appLoaded = true;
  good.win.startupDone();
  good.run(8000);
  await new Promise(setImmediate);
  assert.match(good.sent[0].message, /App did not start: no file/);
  assert.match(good.sent[0].stack, /try=1 /);
  assert.strictEqual(local.startup_log, undefined, 'delivered: removed');
});

test('start-up: the log never grows past 20 entries', () => {
  const local = {};
  for (let i = 0; i < 30; i++) {
    const p = page({ local, serverOk: false });
    p.ready();
    p.win.retryStartup('r' + i);
  }
  const log = JSON.parse(local.startup_log);
  assert.strictEqual(log.length, 20);
  assert.strictEqual(log[19].reason, 'r29');
});

test('start-up: offline on the web waits for the connection; the Android app just retries', () => {
  const web = page({ onLine: false });
  web.ready();
  web.win.retryStartup('x');
  web.run(0);
  assert.strictEqual(web.reloads, 0);
  assert.match(web.text.textContent, /σύνδεση/);
  web.emit('online');
  assert.strictEqual(web.reloads, 1);

  const app = page({ onLine: false, native: true });
  app.ready();
  app.win.retryStartup('x');
  app.run(0);
  assert.strictEqual(app.reloads, 1);
});

test('start-up: an early error does not matter when the app starts anyway', () => {
  const p = page();
  p.emit('error', { message: 'x' });
  p.win._appLoaded = true;
  p.ready();
  p.run(0);
  assert.strictEqual(p.reloads, 0);
  assert.strictEqual(p.screen, null);
});

test('start-up: slow loading gets 45 s, and a late start cancels the retry', () => {
  const p = page();
  p.run(15000);
  p.run(15000);
  assert.strictEqual(p.screen, null);
  p.run(15000);
  assert.ok(p.screen);
  p.win._appLoaded = true;
  p.win.startupDone();
  assert.strictEqual(p.screen, null);
  p.run(30000);
  assert.strictEqual(p.reloads, 0);
  assert.deepStrictEqual(p.session, {});
});

test('start-up: no error text, warning or data-wiping button is left in the page', () => {
  assert.doesNotMatch(html, /Λειτουργία Ανάκτησης|Recovery Mode|recovery-overlay|Καθαρισμός Cache & Επαναφορά/);
  assert.doesNotMatch(code, /localStorage\.clear/);
});
