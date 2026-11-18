// Add-transaction redesign: readable repeat summary, the three-option repeat
// sheet (Μία φορά / Επανάληψη / Δόσεις) and the category search.
const test = require('node:test');
const assert = require('node:assert/strict');

function makeEl(id, extra = {}) {
  const classes = new Set();
  const attrs = {};
  return Object.assign({
    id,
    value: '',
    textContent: '',
    innerHTML: '',
    checked: true,
    style: {},
    classList: {
      add: (c) => classes.add(c),
      remove: (c) => classes.delete(c),
      toggle: (c, on) => { const v = on === undefined ? !classes.has(c) : !!on; if (v) classes.add(c); else classes.delete(c); return v; },
      contains: (c) => classes.has(c)
    },
    setAttribute: (k, v) => { attrs[k] = String(v); },
    getAttribute: (k) => (k in attrs ? attrs[k] : null),
    querySelector: () => null,
    querySelectorAll: () => []
  }, extra);
}

const els = {};
const getEl = (id) => (els[id] = els[id] || makeEl(id));
global.window = global;
global.document = {
  getElementById: getEl,
  querySelector: () => null,
  querySelectorAll: () => [],
  createElement: () => makeEl('created')
};
global.state = { lang: 'el', recurringTemplates: [] };
global.closeModal = () => {};
global.openModal = () => {};

const Rec = require('../js/recurringModalService.js');

test('repeat summary reads like a sentence', () => {
  const f = Rec.formatRecurringSummaryLabel;
  assert.equal(f({ isActive: false }, '', 'el'), 'Μία φορά');
  assert.equal(f({ isActive: false }, '', 'en'), 'Once');
  assert.equal(f({ isActive: true, preset: 'monthly', endType: 'perpetual' }, '2026-11-17T14:28', 'el'), 'Κάθε μήνα στις 17');
  assert.equal(f({ isActive: true, preset: 'weekly', endType: 'date', endDate: '2026-12-31' }, '2026-11-17', 'el'), 'Κάθε εβδομάδα (Τρίτη) έως 31/12/26');
  assert.equal(f({ isActive: true, preset: 'yearly', endType: 'perpetual' }, '2026-11-17', 'el'), 'Κάθε χρόνο στις 17/11');
  assert.equal(f({ isActive: true, endType: 'installments', installmentsCount: 18, endDate: '2028-04-17' }, '2026-11-17', 'el'), '18 δόσεις έως 17/04/28');
  assert.equal(f({ isActive: true, preset: 'specific_months', months: [12, 3], endType: 'perpetual' }, '', 'el'), 'Μαρ, Δεκ');
  assert.equal(f({ isActive: true, preset: 'daily', endType: 'perpetual' }, '', 'en'), 'Every day');
});

test('form card shows the summary and marks it active', () => {
  getEl('trans-date').value = '2026-11-17T10:00';
  window._pendingRecurringSettings = { isActive: true, preset: 'monthly', endType: 'perpetual' };
  Rec.updateRepInstSummary();
  assert.equal(getEl('btn-rep-inst').textContent, 'Κάθε μήνα στις 17');
  assert.equal(getEl('btn-rep-inst').classList.contains('is-active'), true);

  Rec.resetRepInstButton();
  assert.equal(getEl('btn-rep-inst').textContent, 'Μία φορά');
  assert.equal(getEl('btn-rep-inst').classList.contains('is-active'), false);
});

test('sheet: installments → saves the same settings as before (monthly, end date)', () => {
  window._pendingRecurringSettings = { isActive: false, preset: 'monthly', endType: 'perpetual', months: [], days: [], years: [] };
  getEl('trans-date').value = '2026-11-17T10:00';
  getEl('recurring-installments-input').value = '18';
  Rec.selectRecurringMode('installments');
  assert.equal(getEl('recurring-picker-modal').getAttribute('data-rec-mode'), 'installments');
  Rec.applyRecurringSheet();
  const p = window._pendingRecurringSettings;
  assert.equal(p.isActive, true);
  assert.equal(p.endType, 'installments');
  assert.equal(p.preset, 'monthly');
  assert.equal(p.installmentsCount, 18);
  assert.equal(p.endDate, '2028-04-17');
  assert.equal(getEl('btn-rep-inst').textContent, '18 δόσεις έως 17/04/28');
});

test('sheet: repeat after installments switches back to "forever"', () => {
  Rec.selectRecurringMode('repeat');
  Rec.applyRecurringSheet();
  const p = window._pendingRecurringSettings;
  assert.equal(p.isActive, true);
  assert.equal(p.endType, 'perpetual');
  assert.equal(p.endDate, null);
});

test('sheet: once clears the settings; hidden for an existing series', () => {
  Rec.selectRecurringMode('once');
  Rec.applyRecurringSheet();
  assert.equal(window._pendingRecurringSettings.isActive, false);
  assert.equal(getEl('btn-rep-inst').textContent, 'Μία φορά');

  // A transaction that belongs to a series: "once" is not offered and cannot detach it.
  const onceCard = makeEl('once-card');
  document.querySelector = (sel) => (sel.includes('data-mode="once"') ? onceCard : null);
  window._pendingRecurringSettings = { isActive: true, templateId: 't1', preset: 'monthly', endType: 'perpetual' };
  Rec.syncRecurringSheetUI('repeat');
  assert.equal(onceCard.style.display, 'none');
  Rec.selectRecurringMode('once');
  window._pendingRecurringSettings.isActive = true;
  // apply in "once" mode with a template must NOT clear it
  Rec.applyRecurringSheet();
  assert.equal(window._pendingRecurringSettings.templateId, 't1');
  assert.equal(window._pendingRecurringSettings.isActive, true);
  document.querySelector = () => null;
});

test('category search hides non-matching tiles (accent and case insensitive)', () => {
  const tiles = ['Σούπερ Μάρκετ', 'Συνδρομές', 'Αυτοκίνητο'].map(name => {
    const t = makeEl('tile-' + name);
    t.classList.add('category-picker-item');
    t.setAttribute('data-category-name', name);
    t.querySelector = () => ({ textContent: name });
    return t;
  });
  const add = makeEl('add');
  add.classList.add('category-picker-add');
  els['category-picker-grid'] = makeEl('category-picker-grid', { children: [...tiles, add] });

  // categoryPickerView expects a few app globals
  global.TRANSLATIONS = { el: {}, en: {} };
  global.updateCategoryDropdowns = () => {};
  require('../js/categoryPickerView.js');
  window.filterCategoryPicker('ΣΥΝΔΡΟΜΕΣ');
  assert.deepEqual(tiles.map(t => t.classList.contains('txv2-hidden-by-search')), [true, false, true]);
  window.filterCategoryPicker('σουπερ');
  assert.deepEqual(tiles.map(t => t.classList.contains('txv2-hidden-by-search')), [false, true, true]);
  window.filterCategoryPicker('');
  assert.deepEqual(tiles.map(t => t.classList.contains('txv2-hidden-by-search')), [false, false, false]);
  assert.equal(add.classList.contains('txv2-hidden-by-search'), false, '"new category" tile always visible');
});
