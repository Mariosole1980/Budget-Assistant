// iPhone Home Screen app: the bottom-bar band fix measures only on iOS in
// standalone mode and portrait; everywhere else (Android, Safari tab) it is 0.
const test = require('node:test');
const assert = require('node:assert/strict');

// Loaded once with no window, so none of the browser start-up guards run here.
const { measureIosHomeScreenGap } = require('../js/appInitService.js');
function load(env) {
  global.window = { navigator: env.navigator, screen: env.screen, innerHeight: env.innerHeight, innerWidth: env.innerWidth };
  global.document = {};
  return measureIosHomeScreenGap;
}
test.after(() => { delete global.window; delete global.document; });

test('iPhone Home Screen app with a short viewport reports the band', () => {
  const measure = load({ navigator: { standalone: true }, screen: { height: 932 }, innerHeight: 873, innerWidth: 430 });
  assert.equal(measure(), 59);
});

test('no band when the viewport is full height', () => {
  const measure = load({ navigator: { standalone: true }, screen: { height: 932 }, innerHeight: 932, innerWidth: 430 });
  assert.equal(measure(), 0);
});

test('Android and Safari tabs are never touched', () => {
  assert.equal(load({ navigator: {}, screen: { height: 800 }, innerHeight: 740, innerWidth: 360 })(), 0);
  assert.equal(load({ navigator: { standalone: false }, screen: { height: 932 }, innerHeight: 800, innerWidth: 430 })(), 0);
});

test('landscape and an open keyboard are ignored', () => {
  assert.equal(load({ navigator: { standalone: true }, screen: { height: 932 }, innerHeight: 400, innerWidth: 932 })(), 0);
  assert.equal(load({ navigator: { standalone: true }, screen: { height: 932 }, innerHeight: 560, innerWidth: 430 })(), 0);
});
