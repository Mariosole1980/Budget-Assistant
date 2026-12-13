// Website link for signed-in visitors: only in a plain browser tab.
const test = require('node:test');
const assert = require('node:assert/strict');
const SiteLink = require('../js/siteLink.js');

test('only in a browser tab, never in the Android app or the home-screen app', () => {
  assert.equal(SiteLink.isBrowserTab({ native: false, standalone: false }), true);
  assert.equal(SiteLink.isBrowserTab({ native: true, standalone: false }), false);
  assert.equal(SiteLink.isBrowserTab({ native: false, standalone: true }), false);
});

test('the redirect marker in the URL is recognised', () => {
  assert.equal(SiteLink.cameFromSite('?from_site=1'), true);
  assert.equal(SiteLink.cameFromSite('?demo=true&from_site=1'), true);
  assert.equal(SiteLink.cameFromSite('?demo=true'), false);
  assert.equal(SiteLink.cameFromSite(''), false);
});
