const { test } = require('node:test');
const assert = require('node:assert');

const TabNavigationService = require('../js/tabNavigationService.js');

test('TabNavigationService exports all expected functions', () => {
  assert.strictEqual(typeof TabNavigationService.resetAllTabScreenStyles, 'function');
  assert.strictEqual(typeof TabNavigationService.switchTab, 'function');
  assert.strictEqual(typeof TabNavigationService.toggleStatsType, 'function');
});

test('TabNavigationService.switchTab updates state and triggers render', () => {
  let flushUICalled = false;
  let historyPushedCalled = false;
  global.state = {
    activeTab: 'trans',
    expandedStatsCategories: new Set(['food'])
  };
  global.localStorage = {
    _data: {},
    setItem: function (k, v) { this._data[k] = v; },
    getItem: function (k) { return this._data[k]; }
  };
  global.window = {
    flushUI: () => { flushUICalled = true; },
    ensureHistoryPushed: () => { historyPushedCalled = true; },
    updateNoteShortcutVisibility: () => {},
    location: { pathname: '/', search: '' }
  };
  global.document = {
    querySelectorAll: () => [],
    getElementById: () => null,
    body: {
      classList: {
        toggle: () => {}
      }
    }
  };

  TabNavigationService.switchTab('stats', true);

  assert.strictEqual(global.state.activeTab, 'stats');
  assert.strictEqual(global.localStorage.getItem('active_tab'), 'stats');
  assert.strictEqual(global.state.expandedStatsCategories.size, 0);
  assert.strictEqual(flushUICalled, true);
});

test('TabNavigationService.toggleStatsType updates type and calls render', () => {
  let renderCalled = false;
  global.state = {
    statsType: 'expense',
    expandedStatsCategories: new Set(['rent'])
  };
  global.window.renderStatsTab = () => { renderCalled = true; };

  TabNavigationService.toggleStatsType('income');

  assert.strictEqual(global.state.statsType, 'income');
  assert.strictEqual(global.state.expandedStatsCategories.size, 0);
  assert.strictEqual(renderCalled, true);
});

test('TabNavigationService.resetAllTabScreenStyles runs safely', () => {
  assert.doesNotThrow(() => {
    TabNavigationService.resetAllTabScreenStyles();
  });
});

test('TabNavigationService.switchTab skips the recurring pass only when the viewed period is unchanged', () => {
  const flushCalls = [];
  const today = new Date();
  global.localStorage = { _data: {}, setItem(k, v) { this._data[k] = v; }, getItem(k) { return this._data[k]; } };
  global.window = {
    flushUI: (opts) => { flushCalls.push(opts); },
    ensureHistoryPushed: () => {},
    updateNoteShortcutVisibility: () => {},
    location: { pathname: '/', search: '' }
  };
  global.document = { querySelectorAll: () => [], getElementById: () => null, body: { classList: { toggle: () => {} } } };

  // Pure tab switch to Stats: no data or period change.
  global.state = { activeTab: 'trans', selectedMonth: today.getMonth(), selectedYear: today.getFullYear() };
  TabNavigationService.switchTab('stats', true);
  assert.deepStrictEqual(flushCalls.pop(), { skipRecurring: true });

  // Back to Transactions while already on the current month: still a pure switch.
  TabNavigationService.switchTab('trans', true);
  assert.deepStrictEqual(flushCalls.pop(), { skipRecurring: true });

  // Back to Transactions from another year: the period resets to today, so the
  // generator must run.
  global.state = { activeTab: 'stats', selectedMonth: 0, selectedYear: today.getFullYear() - 1 };
  TabNavigationService.switchTab('trans', true);
  assert.deepStrictEqual(flushCalls.pop(), { skipRecurring: false });
  assert.strictEqual(global.state.selectedYear, today.getFullYear());
});

test('TabNavigationService.switchTab never vibrates', () => {
  let hapticCount = 0;
  const today = new Date();
  global.triggerHaptic = () => { hapticCount++; };
  global.localStorage = { _data: {}, setItem(k, v) { this._data[k] = v; }, getItem(k) { return this._data[k]; } };
  global.window = {
    triggerHaptic: () => { hapticCount++; },
    flushUI: () => {},
    ensureHistoryPushed: () => {},
    updateNoteShortcutVisibility: () => {},
    location: { pathname: '/', search: '' }
  };
  global.document = { querySelectorAll: () => [], querySelector: () => null, getElementById: () => null, body: { classList: { toggle: () => {} } } };
  global.state = { activeTab: 'trans', selectedMonth: today.getMonth(), selectedYear: today.getFullYear() };
  try {
    TabNavigationService.switchTab('stats', true);
    TabNavigationService.switchTab('stats', true); // re-tap
    TabNavigationService.switchTab('accounts', true);
    assert.strictEqual(hapticCount, 0);
  } finally {
    delete global.triggerHaptic;
  }
});
