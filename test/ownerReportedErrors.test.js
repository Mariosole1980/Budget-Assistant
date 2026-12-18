const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const utils = require('../js/utils.js');

test('formatISODateLocal accepts a Date, YYYY-MM-DD text or a timestamp', () => {
  assert.strictEqual(utils.formatISODateLocal(new Date(2026, 11, 5)), '2026-12-05');
  assert.strictEqual(utils.formatISODateLocal('2026-12-05'), '2026-12-05');
  assert.strictEqual(utils.formatISODateLocal('2026-12-05T23:30:00Z'), '2026-12-05');
  assert.strictEqual(utils.formatISODateLocal(new Date(2026, 0, 2).getTime()), '2026-01-02');
  assert.match(utils.formatISODateLocal('not a date'), /^\d{4}-\d{2}-\d{2}$/);
});

test('app.js defines the global showToast used by the Stats budgets', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'app.js'), 'utf8');
  assert.match(src, /function showToast\(message, type\)/);
  assert.match(src, /window\.showToast = showToast;/);
});
