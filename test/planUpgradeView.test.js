// Every showLimitSheet('…') used in the app has a sheet, and the PRO features
// in PremiumService all have one too.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const PlanUpgradeView = require('../js/planUpgradeView.js');
const PremiumService = require('../js/PremiumService.js');

test('every limit sheet the app opens is defined', () => {
  const dir = path.join(__dirname, '..', 'js');
  const used = new Set();
  for (const f of fs.readdirSync(dir)) {
    if (!f.endsWith('.js')) continue;
    const src = fs.readFileSync(path.join(dir, f), 'utf8');
    for (const m of src.matchAll(/showLimitSheet\('([a-zA-Z]+)'/g)) used.add(m[1]);
  }
  assert.ok(used.size >= 7, 'found the gates: ' + [...used].join(','));
  for (const kind of used) assert.ok(PlanUpgradeView.SHEETS[kind], 'sheet for ' + kind);
  for (const kind of PremiumService.PRO_FEATURES) assert.ok(PlanUpgradeView.SHEETS[kind], 'sheet for PRO feature ' + kind);
});

test('sheet texts exist in Greek and English', () => {
  for (const [kind, def] of Object.entries(PlanUpgradeView.SHEETS)) {
    const el = def.el(20), en = def.en(20);
    assert.equal(el.length, 2, kind);
    assert.equal(en.length, 2, kind);
    assert.ok(el[0] && el[1] && en[0] && en[1], kind);
  }
});
