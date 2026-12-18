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
