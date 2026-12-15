// Phase 1 monitoring: error reports from phones, auto-record health per phone,
// and the owner-only health report.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

// ---------------------------------------------------------------- reporter
test('error reporter: each distinct error once, at most 10 per app start', () => {
  const sent = [];
  global.fetch = (url, init) => { sent.push({ url, body: JSON.parse(init.body) }); return Promise.resolve({ ok: true }); };
  global.window = { location: { protocol: 'https:', hostname: 'www.budgetassistant.org' }, state: {} };
  const R = require('../js/errorReporter.js');
  R._resetForTests();
  assert.equal(R.report({ message: 'x is undefined', source: 'app.js', line: 3 }), true);
  assert.equal(R.report({ message: 'x is undefined', source: 'app.js', line: 3 }), false, 'same error is sent once');
  for (let i = 0; i < 20; i++) R.report({ message: 'err ' + i, source: 'a.js', line: i });
  assert.equal(sent.length, 10);
  assert.equal(sent[0].url, '/api/client-error');
  assert.equal(sent[0].body.message, 'x is undefined');
  assert.equal(sent[0].body.source, 'app.js');
});

test('error reporter: native app posts to the backend origin with the session token', () => {
  const sent = [];
  global.fetch = (url, init) => { sent.push({ url, init }); return Promise.resolve({ ok: true }); };
  global.window = { location: { protocol: 'capacitor:', hostname: 'localhost' }, state: { session: { access_token: 'tok' } } };
  const R = require('../js/errorReporter.js');
  R._resetForTests();
  R.report({ message: 'boom', source: 'x.js', line: 1 });
  assert.equal(sent[0].url, 'https://budget-assistant-pwa.pages.dev/api/client-error');
  assert.equal(sent[0].init.headers.Authorization, 'Bearer tok');
  assert.equal(sent[0].init.keepalive, true);
});

test('error reporter: reads error events and promise rejections', () => {
  const R = require('../js/errorReporter.js');
  const e = R.fromErrorEvent({ message: 'm', filename: 'f.js', lineno: 7, error: { message: 'real', stack: 's' } });
  assert.deepEqual(e, { message: 'real', source: 'f.js', line: 7, stack: 's' });
  assert.equal(R.fromRejection({ reason: new Error('nope') }).message, 'Unhandled promise: nope');
  assert.equal(R.fromRejection({ reason: undefined }).message, '');
});

// ---------------------------------------------------------------- server
test('client-error: noise is ignored and fingerprints group the same error', async () => {
  const { isIgnoredError, errorFingerprint } = await import('../functions/api/client-error.js');
  assert.equal(isIgnoredError('Script error.', ''), true);
  assert.equal(isIgnoredError('ResizeObserver loop limit exceeded', ''), true);
  assert.equal(isIgnoredError('Failed to fetch', ''), true);
  assert.equal(isIgnoredError("Cannot read properties of undefined (reading 'amount')", 'js/statsView.js:12'), false);
  const a = await errorFingerprint('Row 12 failed for 0b1c2d3e-1111-2222-3333-444455556666', 'https://www.budgetassistant.org/js/a.js?v=1:10');
  const b = await errorFingerprint('Row 99 failed for 9f8e7d6c-aaaa-bbbb-cccc-ddddeeeeffff', 'capacitor://localhost/js/a.js?v=2:10');
  const c = await errorFingerprint('Other', '/js/a.js:10');
  assert.equal(a, b);
  assert.notEqual(a, c);
});

test('client-error: stores through the service-role RPC, signed-in user attached', async () => {
  const { onRequestPost } = await import('../functions/api/client-error.js');
  const calls = [];
  global.fetch = async (url, init = {}) => {
    calls.push({ url, init });
    if (url.endsWith('/auth/v1/user')) return { ok: true, json: async () => ({ id: 'u1' }) };
    return { ok: true, json: async () => ({}) };
  };
  const env = { SUPABASE_URL: 'https://sb.test', SUPABASE_ANON_KEY: 'anon', SUPABASE_SERVICE_ROLE_KEY: 'srv' };
  const request = new Request('https://www.budgetassistant.org/api/client-error', {
    method: 'POST',
    headers: { Origin: 'https://www.budgetassistant.org', 'Content-Type': 'application/json', Authorization: 'Bearer t' },
    body: JSON.stringify({ message: 'x is not a function', source: '/js/a.js', line: 4, appVersion: '1825', platform: 'android' })
  });
  const res = await onRequestPost({ request, env });
  assert.equal(res.status, 200);
  const rpc = calls.find(c => c.url.endsWith('/rest/v1/rpc/record_client_error'));
  assert.ok(rpc, 'RPC called');
  assert.equal(rpc.init.headers.Authorization, 'Bearer srv');
  const body = JSON.parse(rpc.init.body);
  assert.equal(body.p_user_id, 'u1');
  assert.equal(body.p_source, '/js/a.js:4');
  assert.equal(body.p_app_version, '1825');
});

test('device-health: report fields are cleaned before saving', async () => {
  const { healthPatch } = await import('../functions/api/device-health.js');
  const now = new Date('2026-12-15T10:00:00Z');
  assert.deepEqual(healthPatch({ accessGranted: true, listenerConnected: false, queued: 3.4, appVersion: '1825' }, now), {
    health_checked_at: '2026-12-15T10:00:00.000Z', access_granted: true, listener_connected: false, queued_count: 3, app_version: '1825'
  });
  const odd = healthPatch({ accessGranted: 'yes', queued: -1 }, now);
  assert.equal(odd.access_granted, null);
  assert.equal(odd.queued_count, null);
  assert.equal(odd.app_version, null);
});

test('device-health: only the signed-in owner of the phone can update it', async () => {
  const { onRequestPost } = await import('../functions/api/device-health.js');
  const env = { SUPABASE_URL: 'https://sb.test', SUPABASE_ANON_KEY: 'anon', SUPABASE_SERVICE_ROLE_KEY: 'srv' };
  const mk = (auth, body) => new Request('https://www.budgetassistant.org/api/device-health', {
    method: 'POST', headers: { Origin: 'https://www.budgetassistant.org', 'Content-Type': 'application/json', ...(auth ? { Authorization: auth } : {}) },
    body: JSON.stringify(body)
  });
  let patched = null;
  global.fetch = async (url, init = {}) => {
    if (url.endsWith('/auth/v1/user')) return { ok: true, json: async () => ({ id: 'user-1' }) };
    patched = { url, init };
    return { ok: true };
  };
  assert.equal((await onRequestPost({ request: mk(null, { deviceId: 'abcdefghijklmnop' }), env })).status, 401);
  assert.equal((await onRequestPost({ request: mk('Bearer t', { deviceId: 'bad id' }), env })).status, 400);
  const ok = await onRequestPost({ request: mk('Bearer t', { deviceId: 'abcdefghijklmnop', listenerConnected: true }), env });
  assert.equal(ok.status, 200);
  assert.equal(patched.init.method, 'PATCH');
  assert.match(patched.url, /device_id=eq\.abcdefghijklmnop&user_id=eq\.user-1&revoked_at=is\.null/);
});

// ---------------------------------------------------------------- dashboard
test('admin health: phone status and safe rendering', () => {
  global.window = global;
  global.document = { getElementById: () => null, querySelector: () => null };
  global.state = { lang: 'el', currentUser: { email: 'x@y.z' } };
  global.escapeHtml = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  const A = require('../js/adminDashboardService.js');
  const recent = new Date().toISOString();
  assert.equal(A.adminDeviceStatus({ health_checked_at: recent, access_granted: true, listener_connected: true, queued: 0 }), 'ok');
  assert.equal(A.adminDeviceStatus({ health_checked_at: recent, listener_connected: false }), 'stopped');
  assert.equal(A.adminDeviceStatus({ health_checked_at: recent, access_granted: false }), 'no_access');
  assert.equal(A.adminDeviceStatus({ health_checked_at: recent, queued: 2 }), 'queued');
  assert.equal(A.adminDeviceStatus({ health_checked_at: '2026-01-01T00:00:00Z' }), 'silent');
  const html = A.renderAdminHealth({
    errors_24h: 2,
    errors: [{ message: '<img src=x onerror=alert(1)>', count: 2, users: 1 }],
    devices: [{ name: 'Μάριος', device: 'a1b2c3', health_checked_at: recent, listener_connected: false }],
    duplicates: [{ date: '2026-12-03', amount: 110, a_note: 'ΕΝΟΙΚΙΟ', b_note: 'ΕΝΟΙΚΙΟ', a_auto: false, b_auto: true, minutes_apart: 2 }],
    odd: { non_positive_amounts: 0, far_future_dates: 0, missing_category: 3 }
  }, 'el');
  assert.ok(!html.includes('<img'), 'error text is escaped');
  assert.match(html, /Σταμάτησε/);
  assert.match(html, /110\.00 €/);
  assert.match(html, /χειρ\. \+ αυτόμ\./);
});

test('migration: error table closed to phones, report gated to the owner', () => {
  const sql = fs.readFileSync(path.join(__dirname, '..', 'health-monitoring-migration.sql'), 'utf8');
  assert.match(sql, /ALTER TABLE public\.client_errors ENABLE ROW LEVEL SECURITY/);
  assert.match(sql, /REVOKE ALL ON public\.client_errors FROM anon, authenticated/);
  assert.match(sql, /REVOKE EXECUTE ON FUNCTION public\.record_client_error\([^)]*\) FROM PUBLIC, anon, authenticated/);
  assert.match(sql, /admin_get_health[\s\S]*IS DISTINCT FROM 'marios\.ko@hotmail\.com'[\s\S]*'forbidden'/);
  assert.doesNotMatch(sql, /CREATE POLICY[^;]*client_errors/i, 'no policy opens client_errors');
});
