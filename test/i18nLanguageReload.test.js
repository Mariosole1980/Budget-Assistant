'use strict';

// A language change while the app is running reloads the page once, so modules
// that draw their HTML only once (and kept the old language) are redrawn.
// The tab / settings page the user was on is restored after the reload.

const { test, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert');

function memoryStorage() {
  const m = new Map();
  return {
    getItem: k => (m.has(k) ? m.get(k) : null),
    setItem: (k, v) => m.set(k, String(v)),
    removeItem: k => m.delete(k),
    clear: () => m.clear(),
  };
}

let reloads;
let calls;
const timers = [];

beforeEach(() => {
  reloads = 0;
  calls = [];
  global.state = { lang: 'el', activeTab: 'more' };
  global.localStorage = memoryStorage();
  global.sessionStorage = memoryStorage();
  global.document = {
    querySelectorAll: () => [],
    getElementById: id => (id === 'settings-subscreen-modal'
      ? { classList: { contains: c => c === 'active' }, style: {} }
      : null),
  };
  global.window = global;
  global.location = { reload: () => { reloads++; } };
  global._appLoaded = true;
  global._currentSettingsSubscreenId = 'preferences';
  global._currentSettingsSubscreenTitleKey = 'settings_pref_title';
  global.switchTab = (tab, instant) => calls.push(['switchTab', tab, instant]);
  global.openSettingsSubscreen = (id, key, skip) => calls.push(['openSettingsSubscreen', id, key, skip]);
  global.showSyncToast = msg => calls.push(['toast', msg]);
  global.setTimeout = (fn) => { timers.push(fn); return timers.length; };
  global.clearTimeout = () => {};
  delete require.cache[require.resolve('../js/i18nService.js')];
});

afterEach(() => {
  ['state', 'document', 'location', '_appLoaded', '_currentSettingsSubscreenId', '_currentSettingsSubscreenTitleKey',
    'switchTab', 'openSettingsSubscreen', 'showSyncToast', '_langReloadTimer', 'sessionStorage', 'localStorage']
    .forEach(k => { delete global[k]; });
  global.setTimeout = realSetTimeout;
  global.clearTimeout = realClearTimeout;
  timers.length = 0;
});

const realSetTimeout = setTimeout;
const realClearTimeout = clearTimeout;
const runTimers = () => { while (timers.length) timers.shift()(); };

test('switching language after boot reloads once and saves where the user was', () => {
  const I18n = require('../js/i18nService.js');
  I18n.applyLanguage('en', { toast: 'Switched' });
  runTimers();
  assert.strictEqual(reloads, 1);
  assert.strictEqual(global.localStorage.getItem('app_lang'), 'en');
  const saved = JSON.parse(global.sessionStorage.getItem('i18n_lang_reload_restore'));
  assert.deepStrictEqual(saved, { lang: 'en', tab: 'more', subscreen: 'preferences', titleKey: 'settings_pref_title', toast: 'Switched' });
});

test('no reload for the same language, before boot, or when asked not to', () => {
  const I18n = require('../js/i18nService.js');
  I18n.applyLanguage('el');
  global._appLoaded = false;
  I18n.applyLanguage('en');
  global._appLoaded = true;
  I18n.applyLanguage('el', { noReload: true });
  runTimers();
  assert.strictEqual(reloads, 0);
  assert.strictEqual(global.sessionStorage.getItem('i18n_lang_reload_restore'), null);
});

test('after the reload the tab, settings page and toast come back (once)', () => {
  global.state.lang = 'en';
  global.sessionStorage.setItem('i18n_lang_reload_restore', JSON.stringify({
    lang: 'en', tab: 'more', subscreen: 'preferences', titleKey: 'settings_pref_title', toast: 'Switched'
  }));
  const I18n = require('../js/i18nService.js');
  I18n.restoreAfterLanguageReload();
  runTimers();
  assert.deepStrictEqual(calls, [
    ['switchTab', 'more', true],
    ['openSettingsSubscreen', 'preferences', 'settings_pref_title', true],
    ['toast', 'Switched'],
  ]);
  calls = [];
  I18n.restoreAfterLanguageReload();
  runTimers();
  assert.deepStrictEqual(calls, [], 'restore runs only once');
});
