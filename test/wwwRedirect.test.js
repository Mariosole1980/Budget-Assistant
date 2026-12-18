const test = require('node:test');
const assert = require('node:assert/strict');

test('budgetassistant.org pages go to www; api, www and other hosts stay', async () => {
  const { wwwRedirect } = await import('../functions/_middleware.js');
  const r = wwwRedirect(new Request('https://budgetassistant.org/app?x=1'));
  assert.equal(r.status, 301);
  assert.equal(r.headers.get('location'), 'https://www.budgetassistant.org/app?x=1');
  assert.equal(wwwRedirect(new Request('https://budgetassistant.org/')).headers.get('location'), 'https://www.budgetassistant.org/');
  assert.equal(wwwRedirect(new Request('https://budgetassistant.org/api/founders')), null);
  assert.equal(wwwRedirect(new Request('https://budgetassistant.org/app', { method: 'POST' })), null);
  assert.equal(wwwRedirect(new Request('https://www.budgetassistant.org/app')), null);
  assert.equal(wwwRedirect(new Request('https://budget-assistant-pwa.pages.dev/app')), null);
});

test('visitor language comes from the country: Greek for GR/CY, English abroad', async () => {
  const { geoLang, geoScript } = await import('../functions/_middleware.js');
  assert.equal(geoLang('GR'), 'el');
  assert.equal(geoLang('cy'), 'el');
  assert.equal(geoLang('DE'), 'en');
  assert.equal(geoLang('US'), 'en');
  assert.equal(geoLang(''), 'el');
  assert.equal(geoLang('XX1'), 'el');
  assert.equal(geoScript('DE'), '<script>window.__BA_GEO={country:"DE",lang:"en"};</script>');
  assert.equal(geoScript('"><img>'), '<script>window.__BA_GEO={country:"",lang:"el"};</script>');
});
