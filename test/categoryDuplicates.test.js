// Duplicate categories: one identity rule, no personal categories pushed to
// every account, delete checks that cannot hide a user's own category, default
// subcategories only on built-in categories, bank auto-record into the user's
// own categories, and household-only twin handling.
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

global.window = global;
global.localStorage = {
  store: {},
  getItem(k) { return this.store[k] !== undefined ? this.store[k] : null; },
  setItem(k, v) { this.store[k] = String(v); },
  removeItem(k) { delete this.store[k]; },
  clear() { this.store = {}; }
};
global.document = {
  getElementById() { return { style: {}, classList: { contains: () => false }, querySelectorAll: () => [], appendChild: () => {}, setAttribute: () => {} }; },
  querySelector() { return { style: {} }; },
  querySelectorAll() { return []; },
  createElement() { return { style: {}, setAttribute: () => {}, appendChild: () => {}, querySelector: () => null, querySelectorAll: () => [], addEventListener: () => {} }; },
  body: { appendChild: () => {} }
};

const BAConstants = require('../js/constants.js');
const BAUtils = require('../js/utils.js');
Object.assign(global, BAConstants);
Object.assign(global, BAUtils);
global.DEFAULT_CATEGORIES = BAConstants.DEFAULT_CATEGORIES;
global.DEFAULT_SUBCATEGORIES_MAP = BAConstants.DEFAULT_SUBCATEGORIES_MAP;
global.state = { lang: 'el', categories: [], transactions: [], currentUser: { id: 'u1' } };
global.updateUI = () => {};
global.saveCategoriesToStorage = () => {};
global.getCategoryDisplayName = (n) => n;
global.getCustomSubcategoryOrder = () => [];
// The app's own helper strips BMP emoji such as '❤️' too.
global.stripLeadingEmoji = (str) => String(str || '').replace(/^[\p{Extended_Pictographic}\p{Emoji_Component}\uFE0F\u200D\s]+/u, '');

const DataIntegrityService = require('../js/dataIntegrityService.js');
Object.assign(global, DataIntegrityService);
const CategoryManager = require('../js/categoryManager.js');
const DataLoaderService = require('../js/dataLoaderService.js');
const SubcategoryManager = require('../js/subcategoryManager.js');

test('no personal category list ships with the app, and nothing re-creates it', () => {
  assert.strictEqual(BAConstants.CANONICAL_USER_CATEGORIES, undefined);
  assert.strictEqual(DataLoaderService.autoHealUserCategories, undefined);
  const src = ['constants.js', 'dataLoaderService.js', 'dataIntegrityService.js', 'subcategoryManager.js', 'categoryManager.js']
    .map(f => fs.readFileSync(path.join(__dirname, '..', 'js', f), 'utf8')).join('\n');
  assert.ok(!src.includes('ΜΙΣΘΟΣ ΜΑΡΙΟΣ'), 'no personal subcategory names in the app code');
  assert.ok(!src.includes('Σούτσου'), 'no personal address in the app code');
});

test('categoryIdentityKey ignores emoji, accents, case and punctuation but not the type', () => {
  const k = CategoryManager.categoryIdentityKey;
  assert.strictEqual(k('❤️ ΥΓΕΙΑ', 'expense'), k('ΥΓΕΙΑ', 'expense'));
  assert.strictEqual(k('❤️ Υγεία', 'expense'), k('❤️ ΥΓΕΙΑ', 'expense'));
  assert.strictEqual(k('🎬 ΣΥΝΔΡΟΜΕΣ', 'expense'), k('ΣΥΝΔΡΟΜΕΣ', 'expense'));
  assert.notStrictEqual(k('🏛️ΜΕΡΙΔΙΟ ΔΟΣΗΣ ΔΑΝΕΙΟΥ (ΓΟΝΕΙΣ)', 'income'), k('🏛️ΜΕΡΙΔΙΟ ΔΟΣΗΣ ΔΑΝΕΙΟΥ (ΓΟΝΕΙΣ)', 'expense'));
  assert.notStrictEqual(k('🛒 ΔΙΑΤΡΟΦΗ', 'expense'), k('🛒 Σούπερ Μάρκετ', 'expense'));
});

test('the account seen on 2026-12-18 shows each category once, keeping the emoji spelling', () => {
  global.state.categories = [
    { id: 'a', name: '❤️ ΥΓΕΙΑ', type: 'expense', subcategories: ['Φάρμακα'] },
    { id: 'b', name: '🎬 ΣΥΝΔΡΟΜΕΣ', type: 'expense' },
    { id: 'c', name: '🏛️ΜΕΡΙΔΙΟ ΔΟΣΗΣ ΔΑΝΕΙΟΥ (ΓΟΝΕΙΣ)', type: 'income' },
    { id: 'd', name: 'ΥΓΕΙΑ', type: 'expense', subcategories: ['Γιατρός', 'φάρμακα'] },
    { id: 'e', name: 'ΣΥΝΔΡΟΜΕΣ', type: 'expense' },
    { id: 'f', name: '🏛️ΜΕΡΙΔΙΟ ΔΟΣΗΣ ΔΑΝΕΙΟΥ (ΓΟΝΕΙΣ)', type: 'expense' }
  ];
  CategoryManager.deduplicateCategories();
  const names = global.state.categories.map(c => `${c.type}|${c.name}`);
  assert.deepStrictEqual(names, [
    'expense|❤️ ΥΓΕΙΑ',
    'expense|🎬 ΣΥΝΔΡΟΜΕΣ',
    'income|🏛️ΜΕΡΙΔΙΟ ΔΟΣΗΣ ΔΑΝΕΙΟΥ (ΓΟΝΕΙΣ)',
    'expense|🏛️ΜΕΡΙΔΙΟ ΔΟΣΗΣ ΔΑΝΕΙΟΥ (ΓΟΝΕΙΣ)'
  ]);
  assert.deepStrictEqual(global.state.categories[0].subcategories, ['Φάρμακα', 'Γιατρός']);
});

test('the user\'s own category wins over a built-in default with the same identity', () => {
  global.state.categories = [
    { id: 'def', name: '❤️ Υγεία', type: 'expense' },
    { id: 'own', name: '❤️ ΥΓΕΙΑ', type: 'expense' }
  ];
  CategoryManager.deduplicateCategories();
  assert.deepStrictEqual(global.state.categories.map(c => c.id), ['own']);
});

test('deleting a built-in default never hides a user category that only looks like it', () => {
  global.localStorage.clear();
  DataIntegrityService.recordDeletedCategory('def-home', '🏠 Σπίτι', 'expense', { writeCloudTombstone: false });
  DataIntegrityService.recordDeletedCategory('def-health', '❤️ Υγεία', 'expense', { writeCloudTombstone: false });
  assert.strictEqual(DataIntegrityService.isCategoryDeleted('def-home', '🏠 Σπίτι', 'expense'), true);
  assert.strictEqual(DataIntegrityService.isCategoryDeleted('own-home', '🏡 ΣΠΙΤΙ', 'expense'), false);
  assert.strictEqual(DataIntegrityService.isCategoryDeleted('own-health', '❤️ ΥΓΕΙΑ', 'expense'), false);
  // An old key-only tombstone that a default delete could have written.
  global.localStorage.clear();
  global.localStorage.setItem('ba_deleted_categories::u1', JSON.stringify(['expense:::σπιτι']));
  assert.strictEqual(DataIntegrityService.isCategoryDeleted('own-home', '🏡 ΣΠΙΤΙ', 'expense'), false);
});

test('a user category the user deleted stays deleted', () => {
  global.localStorage.clear();
  DataIntegrityService.recordDeletedCategory('own-gym', '🏋️ΓΥΜΝΑΣΤΗΡΙΟ', 'expense', { writeCloudTombstone: false });
  assert.strictEqual(DataIntegrityService.isCategoryDeleted('another-id', '🏋️ΓΥΜΝΑΣΤΗΡΙΟ', 'expense'), true);
  assert.strictEqual(DataIntegrityService.isCategoryDeleted('another-id', '🏋️ΓΥΜΝΑΣΤΗΡΙΟ', 'income'), false);
});

test('a cloud name tombstone shared by two spellings is left to the id tombstone', () => {
  const index = DataIntegrityService.buildCategoryTombstoneUuidIndex([
    [{ name: '❤️ ΥΓΕΙΑ', type: 'expense' }, { name: 'ΥΓΕΙΑ', type: 'expense' }],
    [{ name: '🏋️ΓΥΜΝΑΣΤΗΡΙΟ', type: 'expense' }]
  ]);
  const shared = index.get(DataIntegrityService.getCategoryTombstoneUuid('ΥΓΕΙΑ', 'expense'));
  const single = index.get(DataIntegrityService.getCategoryTombstoneUuid('🏋️ΓΥΜΝΑΣΤΗΡΙΟ', 'expense'));
  assert.strictEqual(shared.ambiguous, true);
  assert.ok(!single.ambiguous);
});

test('a sync keeps the subcategories this device has for a category', () => {
  const cloud = [{ id: 'x1', name: '💼 ΜΙΣΘΟΣ', type: 'income' }, { id: 'x2', name: '🛒 ΔΙΑΤΡΟΦΗ', type: 'expense' }];
  const local = [
    { id: 'x1', name: '💼 ΜΙΣΘΟΣ', type: 'income', subcategories: ['Α', 'Β'], deleted_subcategories: ['Γ'] },
    { id: 'other', name: '🛒 ΔΙΑΤΡΟΦΗ', type: 'expense', subcategories: ['Λαϊκή'] }
  ];
  DataLoaderService.carryOverLocalCategoryFields(cloud, local);
  assert.deepStrictEqual(cloud[0].subcategories, ['Α', 'Β']);
  assert.deepStrictEqual(cloud[0].deleted_subcategories, ['Γ']);
  assert.deepStrictEqual(cloud[1].subcategories, ['Λαϊκή'], 'matched by type and exact name');
});

test('suggested subcategories appear only on built-in categories, one spelling each', () => {
  global.state = {
    lang: 'el',
    categories: [
      { id: 'own', name: '❤️ ΥΓΕΙΑ', type: 'expense', subcategories: ['Φάρμακα', 'Γιατρός'] },
      { id: 'def', name: '❤️ Υγεία', type: 'expense', subcategories: [] }
    ],
    transactions: [
      { category: '❤️ ΥΓΕΙΑ', subcategory: 'ΔΕΗ', type: 'expense', date: '2026-01-01' },
      { category: '❤️ ΥΓΕΙΑ', subcategory: 'Δεη', type: 'expense', date: '2026-01-02' }
    ],
    currentUser: { id: 'u1' }
  };
  const own = SubcategoryManager.getSortedSubcategoriesForCategory('❤️ ΥΓΕΙΑ');
  assert.ok(!own.includes('Φαρμακείο'), 'no suggested subcategory on the user\'s own category');
  assert.ok(own.includes('Φάρμακα') && own.includes('Γιατρός'));
  assert.strictEqual(own.filter(s => s.toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '') === 'δεη').length, 1);
  const def = SubcategoryManager.getSortedSubcategoriesForCategory('❤️ Υγεία');
  assert.ok(def.includes('Φαρμακείο'), 'the built-in category keeps its suggestions');
});

test('bank auto-record puts payments in the user\'s own categories', async () => {
  const { resolveCategoryName } = await import('../functions/api/_bank_notification_ingest.js');
  const cats = [
    { name: '🛒 ΔΙΑΤΡΟΦΗ', type: 'expense' }, { name: '🚇 ΜΕΤΑΚΙΝΗΣΗ', type: 'expense' },
    { name: '🚗 ΑΥΤΟΚΙΝΗΤΟ', type: 'expense' }, { name: '👕 ΠΡΟΣΩΠΙΚΗ ΦΡΟΝΤΙΔΑ', type: 'expense' },
    { name: '🧩ΔΙΑΦΟΡΑ ΕΞΟΔΑ', type: 'expense' }, { name: '🎬 ΣΥΝΔΡΟΜΕΣ', type: 'expense' },
    { name: '💼 ΜΙΣΘΟΣ', type: 'income' }, { name: '🤑 ΕΞΤΡΑ ΕΙΣΟΔΗΜΑΤΑ', type: 'income' }
  ];
  const r = (merchant, suggestedCategory, type = 'expense', opts) => resolveCategoryName(cats, { merchant, suggestedCategory, type }, opts);
  assert.strictEqual(r('MARKET IN GKYZI MGR', '🛒 Σούπερ Μάρκετ'), '🛒 ΔΙΑΤΡΟΦΗ');
  assert.strictEqual(r('efood NL', '🍔 Τρόφιμα'), '🛒 ΔΙΑΤΡΟΦΗ');
  assert.strictEqual(r('OASA ETICKET POS GR', '🚗 Μεταφορές'), '🚇 ΜΕΤΑΚΙΝΗΣΗ');
  assert.strictEqual(r('JUMBO AG', '👕 Αγορές'), '👕 ΠΡΟΣΩΠΙΚΗ ΦΡΟΝΤΙΔΑ');
  assert.strictEqual(r('Αγορά', 'Άλλα Έσοδα', 'income'), '🤑 ΕΞΤΡΑ ΕΙΣΟΔΗΜΑΤΑ');
  assert.strictEqual(r('Unknown shop', ''), '🧩ΔΙΑΦΟΡΑ ΕΞΟΔΑ');
  // What the user chose last time for the same note wins over the guess.
  assert.strictEqual(r('PAYPAL UBERPAYMENT DE//', '🚗 Μεταφορές', 'expense', { historyCategories: ['🚗 Μεταφορές', '🚗 ΑΥΤΟΚΙΝΗΤΟ'] }), '🚗 ΑΥΤΟΚΙΝΗΤΟ');
  // A user who has the default categories keeps getting them.
  assert.strictEqual(resolveCategoryName([{ name: '🛒 Σούπερ Μάρκετ', type: 'expense' }], { merchant: 'lidl', suggestedCategory: '🛒 Σούπερ Μάρκετ', type: 'expense' }), '🛒 Σούπερ Μάρκετ');
});

test('rename/delete twins: only other spellings, only own and family rows', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'js', 'categoryPickerView.js'), 'utf8');
  const fn = src.slice(src.indexOf('async function _householdTwinRows'), src.indexOf('function _deleteTwinRows'));
  assert.ok(fn.includes("q.or(`family_id.eq.${fid},user_id.eq.${uid}`)") && fn.includes("q.eq('user_id', uid)"), 'household scope only');
  assert.ok(fn.includes('r.name !== cat.name'), 'a same-name copy (e.g. a partner\'s) is never a twin');
  const del = src.slice(src.indexOf('let nameDeleteQuery'), src.indexOf('nameDeleteQuery.then'));
  assert.ok(del.includes('user_id.eq.${delUid}'), 'delete by name is limited to the household');
});
