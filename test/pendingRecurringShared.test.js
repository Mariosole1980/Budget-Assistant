'use strict';

// Regression: "PS5 18 installments saved as specific_months, only this month shows".
// openEditTransactionModal used to assign a NEW object to the app.js `let`
// binding only, while the Rep/Inst modal and clearRecurringSettings work on
// window._pendingRecurringSettings. After opening any transaction that had a
// template, a NEW transaction was saved with that template's stale settings.
// These tests run the real code fragments inside one VM context, which mimics
// the browser's classic-script globals (a top-level `let` + `window`).

const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const root = path.join(__dirname, '..');
const read = f => fs.readFileSync(path.join(root, f), 'utf8');

function sliceBetween(src, startMarker, endMarker) {
  const a = src.indexOf(startMarker);
  const b = src.indexOf(endMarker, a);
  assert.ok(a >= 0 && b > a, `markers not found: ${startMarker}`);
  return src.slice(a, b + endMarker.length);
}

function makeContext() {
  const ctx = { console };
  ctx.window = ctx;
  ctx.document = {
    getElementById: () => null,
    querySelectorAll: () => []
  };
  ctx.state = { lang: 'el', recurringTemplates: [] };
  vm.createContext(ctx);
  // app.js declaration (classic script → global lexical binding + window alias)
  vm.runInContext(
    "let _pendingRecurringSettings = { isActive: false, days: [], months: [], years: [], preset: 'monthly' };\n" +
    'window._pendingRecurringSettings = _pendingRecurringSettings;', ctx);
  // Real RecurringModalService (UMD → attaches to the global object)
  vm.runInContext(read('js/recurringModalService.js'), ctx);
  return ctx;
}

const tms = read('js/transactionModalService.js');
const editBlock = sliceBetween(tms, 'const sharedPending =', 'window._pendingRecurringSettings = sharedPending;');
const ebs = read('js/eventBindingService.js');
const submitRead = sliceBetween(ebs, 'const pendingRec =', '_pendingRecurringSettings;');

test('edit modal no longer replaces the app.js binding with a detached object', () => {
  const fnSrc = sliceBetween(tms, 'function openEditTransactionModal', 'const isFamilyMember');
  assert.ok(!/_pendingRecurringSettings\s*=\s*\{/.test(fnSrc), 'must not assign a fresh literal');
});

test('new installments transaction after viewing a specific_months one is saved as monthly x18', () => {
  const ctx = makeContext();
  ctx.recTemplate = {
    id: 'old-tpl', preset: 'specific_months', endType: 'date', endDate: '2026-11-16',
    months: [11], days: [], installmentsCount: null
  };
  // 1) user opens the old PS5 transaction (edit modal)
  vm.runInContext(`(function(){ ${editBlock} })();`, ctx);
  // 2) user opens "new transaction" → add modal resets the recurring settings
  vm.runInContext('RecurringModalService.clearRecurringSettings(false);', ctx);
  // 3) Rep modal: "Σε Δόσεις" 18 → what saveRecurringSettings writes
  vm.runInContext(`(function(){
    const p = RecurringModalService.getPendingSettings();
    p.isActive = true; p.endType = 'installments'; p.installmentsCount = 18;
    p.preset = 'monthly'; p.endDate = '2028-04-16';
  })();`, ctx);
  // 4) submit reads the settings
  const pending = vm.runInContext(`(function(){ ${submitRead} return pendingRec; })()`, ctx);
  assert.strictEqual(pending.preset, 'monthly');
  assert.strictEqual(pending.endType, 'installments');
  assert.strictEqual(pending.installmentsCount, 18);
  assert.strictEqual(pending.months.length, 0, 'no stale specific months');
  assert.ok(!('templateId' in pending), 'no stale templateId');
  // every handle points at the same object
  assert.strictEqual(vm.runInContext('_pendingRecurringSettings === window._pendingRecurringSettings', ctx), true);
});

test('editing an installments transaction keeps its count and numbering for the Rep modal', () => {
  const ctx = makeContext();
  ctx.recTemplate = {
    id: 'ps5', preset: 'monthly', endType: 'installments', endDate: '2028-04-16',
    installmentsCount: 18, autoNumber: false, months: [], days: []
  };
  vm.runInContext(`(function(){ ${editBlock} })();`, ctx);
  const p = vm.runInContext('RecurringModalService.getPendingSettings()', ctx);
  assert.strictEqual(p.templateId, 'ps5', 'Rep modal sees the template being edited');
  assert.strictEqual(p.installmentsCount, 18);
  assert.strictEqual(p.autoNumber, false);
  assert.strictEqual(p.endType, 'installments');
});
