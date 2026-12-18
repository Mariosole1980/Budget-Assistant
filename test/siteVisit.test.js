// Anonymous website visit counter (functions/api/visit.js): only page names,
// the referring site and device type are kept; never query strings, ids or IPs.
const test = require('node:test');
const assert = require('node:assert/strict');

test('page names are cleaned, ids and query strings dropped', async () => {
  const { cleanPath } = await import('../functions/api/visit.js');
  assert.equal(cleanPath('/pricing.html?ref=abc'), '/pricing');
  assert.equal(cleanPath('/'), '/');
  assert.equal(cleanPath('/app'), '/app');
  assert.equal(cleanPath('event:play_click'), 'event:play_click');
  assert.equal(cleanPath('/x/<script>'), '/other');
  assert.equal(cleanPath('/Tools/'), '/tools');
});

test('referrer keeps only the site name, never our own site', async () => {
  const { referrerHost } = await import('../functions/api/visit.js');
  assert.equal(referrerHost('https://www.facebook.com/some/post?id=123'), 'facebook.com');
  assert.equal(referrerHost('https://l.instagram.com/?u=x'), 'instagram.com');
  assert.equal(referrerHost('https://www.budgetassistant.org/pricing'), null);
  assert.equal(referrerHost(''), null);
});

test('device type from the browser', async () => {
  const { deviceType } = await import('../functions/api/visit.js');
  assert.equal(deviceType('Mozilla/5.0 (iPhone; CPU iPhone OS 17_0)'), 'mobile');
  assert.equal(deviceType('Mozilla/5.0 (Linux; Android 14; SM-S911B) Mobile'), 'mobile');
  assert.equal(deviceType('Mozilla/5.0 (Linux; Android 14; SM-X710)'), 'tablet');
  assert.equal(deviceType('Mozilla/5.0 (Windows NT 10.0; Win64; x64)'), 'desktop');
});

test('stores no IP and no user id', async () => {
  const { onRequestPost } = await import('../functions/api/visit.js');
  let sent = null;
  global.fetch = async (url, init) => { sent = { url, body: JSON.parse(init.body) }; return { ok: true, status: 201 }; };
  const req = new Request('https://www.budgetassistant.org/api/visit', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Origin: 'https://www.budgetassistant.org', 'User-Agent': 'Mozilla/5.0 (iPhone)', 'CF-Connecting-IP': '203.0.113.9' },
    body: JSON.stringify({ path: '/pricing', ref: 'https://www.google.com/', utm_source: 'facebook', utm_campaign: 'xmas' })
  });
  await onRequestPost({ request: req, env: { SUPABASE_URL: 'https://sb.test', SUPABASE_ANON_KEY: 'anon', SUPABASE_SERVICE_ROLE_KEY: 'service-role-secret-key' } });
  assert.ok(sent, 'a row was sent');
  assert.match(sent.url, /\/rest\/v1\/site_visits$/);
  assert.equal(sent.body.path, '/pricing');
  assert.equal(sent.body.referrer_host, 'google.com');
  assert.equal(sent.body.utm_campaign, 'xmas');
  assert.equal(sent.body.device, 'mobile');
  assert.match(sent.body.visitor_hash, /^[0-9a-f]{16}$/);
  assert.ok(!JSON.stringify(sent.body).includes('203.0.113.9'), 'no IP stored');
});

test('bots are not counted', async () => {
  const { onRequestPost } = await import('../functions/api/visit.js');
  let called = false;
  global.fetch = async () => { called = true; return { ok: true }; };
  const req = new Request('https://www.budgetassistant.org/api/visit', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Origin: 'https://www.budgetassistant.org', 'User-Agent': 'Googlebot/2.1' },
    body: JSON.stringify({ path: '/' })
  });
  await onRequestPost({ request: req, env: { SUPABASE_URL: 'https://sb.test', SUPABASE_ANON_KEY: 'anon', SUPABASE_SERVICE_ROLE_KEY: 'k' } });
  assert.equal(called, false);
});
