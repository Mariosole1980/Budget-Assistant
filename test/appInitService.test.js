'use strict';

const { test } = require('node:test');
const assert = require('node:assert');

// Require the service
const AppInitService = require('../js/appInitService.js');

test('AppInitService: exports expected lifecycle and initialization functions', () => {
  assert.strictEqual(typeof AppInitService, 'object');
  assert.strictEqual(typeof AppInitService.initApp, 'function');
  assert.strictEqual(typeof AppInitService._bootApp, 'function');
  assert.strictEqual(typeof AppInitService.installAntiZoomGuard, 'function');
  assert.strictEqual(typeof AppInitService.installHalfInitWatchdog, 'function');
  assert.strictEqual(typeof AppInitService.autoRecoverTemplatesFromHistory, 'function');
});

test('AppInitService: installAntiZoomGuard runs safely without visualViewport', () => {
  assert.doesNotThrow(() => {
    AppInitService.installAntiZoomGuard();
  });
});

test('AppInitService: installHalfInitWatchdog installs timer safely', () => {
  assert.doesNotThrow(() => {
    AppInitService.installHalfInitWatchdog();
  });
});

test('AppInitService: autoRecoverTemplatesFromHistory sets localStorage flag', () => {
  const storage = {};
  global.localStorage = {
    setItem: (k, v) => { storage[k] = v; },
    getItem: (k) => storage[k] || null
  };

  try {
    AppInitService.autoRecoverTemplatesFromHistory();
    assert.strictEqual(storage['templates_autorecovered'], 'true');
  } finally {
    delete global.localStorage;
  }
});

test('AppInitService: _bootApp handles errors and retries if initApp throws', async () => {
  let recoveryMsg = null;
  global.window = {
    retryStartup: (msg) => { recoveryMsg = msg; }
  };

  // Temporarily override initApp in instance to test _bootApp wrapper
  const origInit = AppInitService.initApp;
  try {
    // Calling _bootApp on the default instance will reject since full DOM is absent, triggering a retry
    await AppInitService._bootApp();
    assert.ok(recoveryMsg !== null, 'A retry was triggered on boot failure');
  } finally {
    delete global.window;
  }
});

test('AppInitService: the watchdog counts only after the page has finished loading', () => {
  const realSetTimeout = global.setTimeout;
  const timers = [];
  let onReady = null;
  let recovery = 0;
  global.setTimeout = (fn, ms) => { timers.push({ fn, ms }); return timers.length; };
  global.window = { _appLoaded: false, retryStartup: () => { recovery++; } };
  global.document = {
    readyState: 'loading',
    addEventListener: (name, fn) => { if (name === 'DOMContentLoaded') onReady = fn; },
    getElementById: () => null,
    querySelector: () => ({ textContent: 'Λογαριασμοί' })
  };
  try {
    AppInitService.installHalfInitWatchdog();
    assert.strictEqual(timers.length, 0, 'no countdown while scripts are still loading');
    onReady();
    assert.strictEqual(timers.length, 1);
    timers[0].fn();
    assert.strictEqual(recovery, 1, 'a start that really broke is retried');
    global.window._appLoaded = true;
    timers[0].fn();
    assert.strictEqual(recovery, 1, 'a finished start is never retried');
  } finally {
    global.setTimeout = realSetTimeout;
    delete global.window;
    delete global.document;
  }
});
