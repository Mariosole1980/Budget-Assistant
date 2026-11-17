'use strict';
// Regression tests for the category audit fixes. Every fix changes what the
// app does on a NEW user action only; the "legacy" tests prove that data which
// exists today (old tombstones, existing categories) behaves exactly as before.

const { test, beforeEach } = require('node:test');
const assert = require('node:assert');

// ---------------------------------------------------------------- globals
global.window = global;
const store = {};
global.localStorage = {
  getItem: (k) => (k in store ? store[k] : null),
  setItem: (k, v) => { store[k] = String(v); },
  removeItem: (k) => { delete store[k]; },
  clear: () => { Object.keys(store).forEach(k => delete store[k]); }
};

function el(id) {
  return {
    id, style: {}, children: [], innerHTML: '', textContent: '', value: '',
    classList: { add() {}, remove() {}, contains() { return false; }, toggle() {} },
    setAttribute() {}, getAttribute() { return null; }, removeAttribute() {},
    appendChild(c) { this.children.push(c); }, remove() {}, focus() {},
    querySelector() { return null; }, querySelectorAll() { return []; },
    addEventListener() {}
  };
}
const dom = {};
global.document = {
  getElementById: (id) => (dom[id] = dom[id] || el(id)),
  querySelector: () => el('q'),
  querySelectorAll: () => [],
  createElement: () => el('c')
};

const BAUtils = require('../js/utils.js');
Object.assign(global, BAUtils);
const BAConstants = require('../js/constants.js');
Object.assign(global, BAConstants);
const CategoryHelper = require('../js/categoryHelperService.js');
Object.assign(global, CategoryHelper);

global.TRANSLATIONS = { el: {}, en: {} };
global.openModal = () => {};
global.closeModal = () => {};
global.updateUI = () => {};
global.showSyncToast = () => {};
global.renderCategoryIconHtml = () => '<span>icon</span>';
global.renderEditCategorySubcategories = () => {};
global.updateSubcategorySuggestions = () => {};
global.getCategoryVisual = () => ({ iconClass: 'fa-solid fa-gift', color: '#f00' });
global.saveCategoriesToStorage = () => {};
global.calculateInitialBalances = () => {};
global.promiseTimeout = (p) => p;
global.getSortedSubcategoriesForCategory = () => [];
global.getCustomCategoryOrder = () => [];
global.setCustomCategoryOrder = () => {};
global.updateCategoryDropdowns = () => {};
const alerts = [];
global.showAlert = (msg) => { alerts.push(msg); };
// Node 24 ships a read-only global navigator; replace it for these tests.
Object.defineProperty(global, 'navigator', { value: { onLine: true }, configurable: true, writable: true });

const cloudTombstones = [];
global.writeSyncTombstones = async (table, ids, opts) => {
  ids.forEach(row_id => cloudTombstones.push({ table_name: table, row_id, opts, deleted_at: new Date().toISOString() }));
};

const DI = require('../js/dataIntegrityService.js');
Object.assign(global, DI);
const Sync = require('../js/supabaseRealtimeService.js');
const Picker = require('../js/categoryPickerView.js');
const CategoryManager = require('../js/categoryManager.js');

// ------------------------------------------------------- supabase mock
function makeClient(outcomes = {}) {
  const calls = [];
  const client = {
    calls,
    from(table) {
      const call = { table, ops: [] };
      calls.push(call);
      const builder = {};
      ['update', 'insert', 'upsert', 'delete', 'select', 'eq', 'in', 'or', 'like', 'match'].forEach(op => {
        builder[op] = (...args) => { call.ops.push([op, ...args]); return builder; };
      });
      builder.then = (resolve, reject) => {
        const kind = call.ops[0] && call.ops[0][0];
        const outcome = (outcomes[table] && outcomes[table][kind]) || { error: null, data: [] };
        return Promise.resolve(typeof outcome === 'function' ? outcome(call) : outcome).then(resolve, reject);
      };
      builder.catch = () => builder;
      return builder;
    }
  };
  return client;
}

beforeEach(() => {
  global.localStorage.clear();
  cloudTombstones.length = 0;
  alerts.length = 0;
  global.navigator.onLine = true;
  global.state = {
    lang: 'el',
    currentUser: { id: 'u1' },
    userProfile: { family_id: null, role: 'admin' },
    isSupabaseEnabled: false,
    supabaseClient: null,
    categories: [],
    transactions: [],
    budgets: []
  };
});

// ------------------------------------------------------- tombstones
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const OLD_ID = '11111111-1111-4111-8111-111111111111';

test('category delete writes only UUID row ids (valid in the uuid column) and refreshes deleted_at', () => {
  DI.recordDeletedCategory(OLD_ID, 'Δώρα', 'expense');
  assert.strictEqual(cloudTombstones.length, 2, 'id + name tombstone');
  cloudTombstones.forEach(r => assert.ok(UUID_RE.test(r.row_id), r.row_id));
  assert.ok(cloudTombstones.some(r => r.row_id === OLD_ID));
  assert.ok(cloudTombstones.some(r => r.row_id === DI.getCategoryTombstoneUuid('Δώρα', 'expense')));
  assert.ok(cloudTombstones.every(r => r.opts && r.opts.refreshDeletedAt));
  // A non-UUID local id is simply left out instead of breaking the batch.
  cloudTombstones.length = 0;
  DI.recordDeletedCategory('local_123', 'Άλλα', 'expense');
  assert.deepStrictEqual(cloudTombstones.map(r => r.row_id), [DI.getCategoryTombstoneUuid('Άλλα', 'expense')]);
});

test('name-derived UUID is identical on every device for every spelling of the name', () => {
  const a = DI.getCategoryTombstoneUuid('Δώρα', 'expense');
  assert.strictEqual(a, DI.getCategoryTombstoneUuid('🎁 ΔΩΡΑ', 'expense'));
  assert.notStrictEqual(a, DI.getCategoryTombstoneUuid('Δώρα', 'income'));
  assert.ok(UUID_RE.test(a));
});

test('a name tombstone from another device hides the same type only', () => {
  const row = { table_name: 'categories', row_id: DI.getCategoryTombstoneUuid('Δώρα', 'expense'), deleted_at: new Date().toISOString() };
  Sync.applyCategoryTombstones([row], [{ id: 'e', name: 'Δώρα', type: 'expense' }, { id: 'i', name: 'Δώρα', type: 'income' }]);
  assert.strictEqual(DI.isCategoryDeleted('e', 'Δώρα', 'expense'), true);
  assert.strictEqual(DI.isCategoryDeleted('i', 'Δώρα', 'income'), false);
});

test('re-created Greek/emoji category is NOT hidden again by its old cloud tombstone', () => {
  for (const name of ['Δώρα', '🎁 Δώρα', 'Φαγητό & Ποτό']) {
    global.localStorage.clear();
    cloudTombstones.length = 0;
    DI.recordDeletedCategory(OLD_ID, name, 'expense');               // user deletes it
    const rows = cloudTombstones.map(r => ({ table_name: r.table_name, row_id: r.row_id, deleted_at: '2026-11-17T10:00:00.000000+00:00' }));
    DI.removeDeletedCategoryTombstone(name, 'expense');               // user re-creates it
    Sync.applyCategoryTombstones(rows, [{ id: 'new-id', name, type: 'expense' }]);  // next sync
    assert.strictEqual(DI.isCategoryDeleted('new-id', name, 'expense'), false, name);
  }
});

test('a delete made AFTER the re-creation still hides the category', () => {
  DI.removeDeletedCategoryTombstone('Δώρα', 'expense');               // re-created earlier
  const row = { table_name: 'categories', row_id: DI.getCategoryTombstoneUuid('Δώρα', 'expense'), deleted_at: new Date(Date.now() + 60000).toISOString() };
  Sync.applyCategoryTombstones([row], [{ id: 'x', name: 'Δώρα', type: 'expense' }]);
  assert.strictEqual(DI.isCategoryDeleted('x', 'Δώρα', 'expense'), true);
});

test('new delete of expense "Δώρα" does not hide income "Δώρα"', () => {
  DI.recordDeletedCategory('e1', 'Δώρα', 'expense', { writeCloudTombstone: false });
  assert.strictEqual(DI.isCategoryDeleted('e1', 'Δώρα', 'expense'), true);
  assert.strictEqual(DI.isCategoryDeleted('i1', 'Δώρα', 'income'), false);
});

test('legacy tombstones keep their old cross-type effect (nothing hidden today reappears)', () => {
  // Local item written by an older app version (no strictType flag).
  global.localStorage.setItem('ba_deleted_categories::u1', JSON.stringify([
    { id: 'e1', key: 'expense:::δωρα', name: 'Δώρα', type: 'expense', deleted_at: '2026-01-01T00:00:00Z' }
  ]));
  assert.strictEqual(DI.isCategoryDeleted('i1', 'Δώρα', 'income'), true);
  // Text-key cloud tombstone (only possible with a text row_id column), written
  // before the type-strict release, applied on a fresh device.
  global.localStorage.clear();
  Sync.applyCategoryTombstones([{ table_name: 'categories', row_id: 'expense:::δωρα', deleted_at: '2026-10-01T00:00:00+00:00' }]);
  assert.strictEqual(DI.isCategoryDeleted('i1', 'Δώρα', 'income'), true);
});

test('re-creating the expense "X" does not un-delete the income "X"', () => {
  DI.recordDeletedCategory('i1', 'Δώρα', 'income', { writeCloudTombstone: false });
  DI.removeDeletedCategoryTombstone('Δώρα', 'expense');
  assert.strictEqual(DI.isCategoryDeleted('i1', 'Δώρα', 'income'), true);
});

test('subcategory deletes sync through v2 UUID tombstones; legacy rows are ignored', () => {
  DI.recordDeletedSubcategory('Σούπερ Μάρκετ', 'Κατοικίδια');
  const v2 = cloudTombstones.find(r => r.table_name === 'subcategories_v2');
  assert.ok(v2, 'writes a v2 tombstone');
  assert.ok(UUID_RE.test(v2.row_id), 'row id is a UUID');
  assert.strictEqual(v2.row_id, DI.getSubcategoryTombstoneUuid('🛒 ΣΟΥΠΕΡ ΜΑΡΚΕΤ', 'κατοικίδια'));
  // Another device (knows the default subcategories) applies it:
  global.localStorage.clear();
  assert.strictEqual(DI.applySubcategoryTombstones([{ table_name: v2.table_name, row_id: v2.row_id, deleted_at: new Date().toISOString() }]), 1);
  assert.ok(DI.isSubcategoryDeleted('Σούπερ Μάρκετ', 'Κατοικίδια'));
  // Old-format rows (never read before) are still not applied.
  global.localStorage.clear();
  assert.strictEqual(DI.applySubcategoryTombstones([{ table_name: 'subcategories', row_id: 'σουπερ μαρκετ:::τροφιμα' }]), 0);
  assert.strictEqual(DI.isSubcategoryDeleted('Σούπερ Μάρκετ', 'Τρόφιμα'), false);
});

test('a re-added subcategory is not hidden again by an older v2 tombstone', () => {
  DI.recordDeletedSubcategory('Σούπερ Μάρκετ', 'Κατοικίδια');
  const v2 = cloudTombstones.find(r => r.table_name === 'subcategories_v2');
  const row = { table_name: v2.table_name, row_id: v2.row_id, deleted_at: '2026-11-17T09:00:00+00:00' };
  DI.removeDeletedSubcategoryTombstone('Σούπερ Μάρκετ', 'Κατοικίδια');
  DI.applySubcategoryTombstones([row]);
  assert.strictEqual(DI.isSubcategoryDeleted('Σούπερ Μάρκετ', 'Κατοικίδια'), false);
});

test('writeSyncTombstones sends a fresh deleted_at only when asked', async () => {
  const client = makeClient();
  Object.assign(global.state, { supabaseClient: client });
  await Sync.writeSyncTombstones('categories', [OLD_ID], { refreshDeletedAt: true });
  await Sync.writeSyncTombstones('transactions', [OLD_ID]);
  const [withTs, withoutTs] = client.calls.map(c => c.ops[0][1][0]);
  assert.ok(withTs.deleted_at, 'category tombstone refreshes deleted_at');
  assert.ok(!('deleted_at' in withoutTs), 'transaction tombstones unchanged');
});

test('one-off repair no longer rewrites categories with Chinese/Japanese names', async () => {
  global.state.categories = [{ id: 'c1', name: '日本 旅行', type: 'expense' }, { id: 'c2', name: '茶ΦΟΡΟΙ', type: 'expense' }];
  global.state.transactions = [{ id: 't1', category: '日本 旅行' }, { id: 't2', category: '茶ΦΟΡΟΙ' }];
  global.state.supabaseClient = null;
  await DI.cleanDuplicateCategories();
  assert.strictEqual(global.state.transactions[0].category, '日本 旅行');
  assert.ok(global.state.categories.some(c => c.name === '日本 旅行'));
  // The specific mojibake it was written for is still repaired.
  assert.strictEqual(global.state.transactions[1].category, '🧾ΦΟΡΟΙ/ΛΟΓΙΣΤΗΣ');
});

// ------------------------------------------------------- rename / edit
function setupRename(outcomes) {
  const client = makeClient(outcomes);
  Object.assign(global.state, { isSupabaseEnabled: true, supabaseClient: client });
  global.state.categories = [
    { id: 'cat-exp', name: 'Δώρα', type: 'expense', icon: 'a', color: '#111' },
    { id: 'cat-inc', name: 'Δώρα', type: 'income', icon: 'b', color: '#222' }
  ];
  global.state.transactions = [
    { id: 't1', type: 'expense', category: 'Δώρα' },
    { id: 't2', type: 'income', category: 'Δώρα' }
  ];
  global.state.budgets = [{ id: 'b1', category: 'Δώρα', subcategory: '' }];
  global.state.recurringTemplates = [
    { id: 'r-exp', category: 'Δώρα', type: 'expense', description: 'deleted:2026-12-01', endDate: '2027-01-01' },
    { id: 'r-inc', category: 'Δώρα', type: 'income' }
  ];
  global.localStorage.setItem('custom_category_order_expense', JSON.stringify(['Δώρα', 'Άλλα']));
  Picker.openEditCategoryDialog('Δώρα', 'expense');
  document.getElementById('new-cat-name-input').value = 'Δώρα & Γιορτές';
  return client;
}

test('rename updates only the edited type, budgets and ordering, after the cloud succeeded', async () => {
  const client = setupRename();
  await Picker.saveNewCategoryFromPicker();
  const [exp, inc] = global.state.categories;
  assert.strictEqual(exp.name, 'Δώρα & Γιορτές');
  assert.strictEqual(inc.name, 'Δώρα', 'income category untouched');
  assert.strictEqual(global.state.transactions[0].category, 'Δώρα & Γιορτές');
  assert.strictEqual(global.state.transactions[1].category, 'Δώρα', 'income transaction untouched');
  assert.strictEqual(global.state.budgets[0].category, 'Δώρα & Γιορτές');
  assert.deepStrictEqual(JSON.parse(global.localStorage.getItem('custom_category_order_expense')), ['Δώρα & Γιορτές', 'Άλλα']);
  const txCall = client.calls.find(c => c.table === 'transactions');
  assert.ok(txCall.ops.some(o => o[0] === 'eq' && o[1] === 'type' && o[2] === 'expense'), 'cloud update is type-strict');
  assert.ok(txCall.ops.some(o => o[0] === 'eq' && o[1] === 'user_id' && o[2] === 'u1'));
});

test('rename points the same-type recurring templates at the new name (only the category field)', async () => {
  const client = setupRename();
  await Picker.saveNewCategoryFromPicker();
  const [rExp, rInc] = global.state.recurringTemplates;
  assert.strictEqual(rExp.category, 'Δώρα & Γιορτές');
  assert.strictEqual(rInc.category, 'Δώρα', 'income template untouched');
  assert.strictEqual(rExp.id, 'r-exp');
  assert.strictEqual(rExp.description, 'deleted:2026-12-01', 'deleted-date markers untouched');
  assert.strictEqual(rExp.endDate, '2027-01-01');
  const stored = JSON.parse(global.localStorage.getItem('recurring_templates'));
  assert.strictEqual(stored[0].category, 'Δώρα & Γιορτές', 'localStorage kept in step');
  const tmplCall = client.calls.find(c => c.table === 'recurring_templates');
  assert.deepStrictEqual(tmplCall.ops[0], ['update', { category: 'Δώρα & Γιορτές' }]);
  assert.deepStrictEqual(tmplCall.ops[1], ['in', 'id', ['r-exp']]);
});

test('if the cloud template rename fails, local templates stay as they are', async () => {
  setupRename({ recurring_templates: { update: { error: { message: 'boom' } } } });
  await Picker.saveNewCategoryFromPicker();
  assert.strictEqual(global.state.categories[0].name, 'Δώρα & Γιορτές', 'category rename itself went through');
  assert.strictEqual(global.state.recurringTemplates[0].category, 'Δώρα', 'template left consistent with the cloud');
});

test('family rename covers the user\'s own pre-family transactions too', async () => {
  global.state.userProfile = { family_id: 'fam1', role: 'admin' };
  const client = setupRename();
  await Picker.saveNewCategoryFromPicker();
  const txCall = client.calls.find(c => c.table === 'transactions');
  assert.ok(txCall.ops.some(o => o[0] === 'or' && o[1] === 'family_id.eq.fam1,user_id.eq.u1'));
});

test('failed cloud rename changes nothing locally (no split category)', async () => {
  setupRename({ transactions: { update: { error: { message: 'boom' } } } });
  await Picker.saveNewCategoryFromPicker();
  assert.strictEqual(global.state.categories[0].name, 'Δώρα');
  assert.strictEqual(global.state.transactions[0].category, 'Δώρα');
  assert.strictEqual(global.state.budgets[0].category, 'Δώρα');
  assert.ok(alerts.length > 0, 'user is told');
});

test('offline rename is refused with a message instead of half-applying', async () => {
  const client = setupRename();
  global.navigator.onLine = false;
  await Picker.saveNewCategoryFromPicker();
  assert.strictEqual(global.state.categories[0].name, 'Δώρα');
  assert.strictEqual(client.calls.length, 0);
  assert.ok(alerts.length > 0);
});

test('family member (non-admin) cannot edit or delete a shared family category', async () => {
  global.state.userProfile = { family_id: 'fam1', role: 'member' };
  const client = setupRename();
  global.state.categories[0].family_id = 'fam1';
  await Picker.saveNewCategoryFromPicker();
  assert.strictEqual(global.state.categories[0].name, 'Δώρα');
  assert.strictEqual(client.calls.length, 0);
  assert.ok(alerts.length > 0);
});

test('offline-created category is flagged and uploaded by the next sync', async () => {
  const pendingCat = { id: 'n1', name: 'Νέα', type: 'expense', _pendingUpload: true };
  const client = makeClient();
  Object.assign(global.state, { isSupabaseEnabled: true, supabaseClient: client, categories: [pendingCat] });
  Sync.uploadPendingLocalCategories([pendingCat, { id: 'old', name: 'Παλιά', type: 'expense' }]);
  await new Promise(r => setTimeout(r, 0));
  const upserts = client.calls.filter(c => c.table === 'categories' && c.ops[0][0] === 'upsert');
  assert.strictEqual(upserts.length, 1, 'only the flagged category is uploaded');
  assert.strictEqual(upserts[0].ops[0][1].name, 'Νέα');
  assert.ok(!('_pendingUpload' in upserts[0].ops[0][1]), 'flag never sent to the cloud');
  assert.ok(!('_pendingUpload' in pendingCat), 'flag cleared after upload');
});

// ------------------------------------------------------- escaping
test('category and subcategory names are HTML-escaped in the manager list', () => {
  const html = '<img src=x onerror=alert(1)>';
  global.state.categories = [{ id: 'x', name: html, type: 'expense' }];
  global.getSortedSubcategoriesForCategory = () => [];
  const container = document.getElementById('category-manager-list');
  const created = [];
  const realCreate = document.createElement;
  document.createElement = () => { const e = el('n'); created.push(e); return e; };
  try {
    CategoryManager.renderCategoryManagerList();
  } finally {
    document.createElement = realCreate;
  }
  const headerHtml = created.map(e => e.innerHTML).join('');
  assert.ok(!headerHtml.includes('<img'), 'raw markup is not injected');
  assert.ok(headerHtml.includes('&lt;img'), 'name is shown as text');
  assert.ok(container);
});
