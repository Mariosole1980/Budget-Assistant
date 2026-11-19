/**
 * BOOT TIMING (diagnostic)
 * ============================================================
 * Collects the named startup marks (window.__bootMark, defined at the top of
 * index.html) and the long tasks of the first seconds after a page load, and
 * writes them to the app's own files folder on Android:
 *   /sdcard/Android/data/com.budgetassistant.app/files/boot-timing.json
 * (last 5 runs). It records only timings, counts and storage key sizes — no
 * transaction data, names or amounts — and sends nothing anywhere.
 * Used to find what makes the cold start slow on a real device.
 * ============================================================
 */
(function () {
  'use strict';
  if (typeof window === 'undefined' || typeof document === 'undefined') return;

  var FILE = 'boot-timing.json';
  var DELAY_MS = 12000;
  var KEEP = 5;

  function isNativeAndroid() {
    try {
      return !!(window.Capacitor && window.Capacitor.isNativePlatform && window.Capacitor.isNativePlatform() &&
        window.Capacitor.getPlatform && window.Capacitor.getPlatform() === 'android');
    } catch (e) { return false; }
  }

  function storageStats() {
    var total = 0, keys = [];
    try {
      for (var i = 0; i < localStorage.length; i++) {
        var k = localStorage.key(i);
        var v = localStorage.getItem(k) || '';
        total += k.length + v.length;
        keys.push([k, v.length]);
      }
    } catch (e) { /* ignore */ }
    keys.sort(function (a, b) { return b[1] - a[1]; });
    return { totalChars: total, keyCount: keys.length, largest: keys.slice(0, 12) };
  }

  function ownership(list) {
    var s = window.state || {}, me = s.currentUser && s.currentUser.id, out = { own: 0, other: 0, noUser: 0, family: 0 };
    (list || []).forEach(function (t) {
      if (!t) return;
      if (!t.user_id) out.noUser++; else if (t.user_id === me) out.own++; else out.other++;
      if (t.family_id) out.family++;
    });
    return out;
  }

  function counts() {
    var s = window.state || {};
    function len(x) { return Array.isArray(x) ? x.length : null; }
    var cached = null;
    try { cached = JSON.parse(localStorage.getItem('offline_transactions') || '[]'); } catch (e) { cached = null; }
    return {
      cachedTransactions: Array.isArray(cached) ? cached.length : null,
      cachedOwnership: Array.isArray(cached) ? ownership(cached) : null,
      stateOwnership: ownership(s.transactions),
      bootCachedCount: window.__bootCachedCount,
      transactions: len(s.transactions),
      recurringTemplates: len(s.recurringTemplates),
      categories: len(s.categories),
      accounts: len(s.accounts),
      familyProfiles: len(s.familyProfiles),
      hasPartner: !!s.partnerProfile,
      loggedIn: !!s.currentUser,
      guest: !!s.guestMode
    };
  }

  function collect() {
    var nav = null;
    try {
      var n = performance.getEntriesByType('navigation')[0];
      if (n) nav = { domInteractive: Math.round(n.domInteractive), dcl: Math.round(n.domContentLoadedEventEnd), load: Math.round(n.loadEventEnd) };
    } catch (e) { /* ignore */ }
    return {
      at: new Date().toISOString(),
      timeOrigin: Math.round(performance.timeOrigin || window._pageLoadTimestamp || 0),
      build: (typeof CURRENT_BUILD !== 'undefined') ? CURRENT_BUILD : null, // eslint-disable-line no-undef
      coldStart: !!window.__bootColdStart,
      nav: nav,
      marks: (window.__bootMarks || []).slice(),
      longTasks: (window.__bootLongTasks || []).slice(),
      cacheWrites: (window.__bootCacheWrites || []).slice(),
      counts: counts(),
      storage: storageStats()
    };
  }

  async function writeRun() {
    var fs = window.Capacitor && window.Capacitor.Plugins && window.Capacitor.Plugins.Filesystem;
    if (!fs || typeof fs.writeFile !== 'function') return;
    var runs = [];
    try {
      var prev = await fs.readFile({ path: FILE, directory: 'EXTERNAL', encoding: 'utf8' });
      var parsed = JSON.parse(prev && prev.data ? prev.data : '[]');
      if (Array.isArray(parsed)) runs = parsed;
    } catch (e) { /* first run */ }
    runs.push(collect());
    runs = runs.slice(-KEEP);
    try {
      await fs.writeFile({ path: FILE, directory: 'EXTERNAL', encoding: 'utf8', data: JSON.stringify(runs) });
    } catch (e) { /* storage not available: skip */ }
  }

  try {
    // Runs in <head>, before the WARM-BOOT GUARD in <body> sets this key, so the key
    // is absent exactly on a real cold start.
    window.__bootColdStart = sessionStorage.getItem('ba_webview_booted_v1') !== '1';
  } catch (e) { /* ignore */ }

  try {
    // How many transactions the cold start begins with (before any cloud sync).
    var c0 = JSON.parse(localStorage.getItem('offline_transactions') || '[]');
    window.__bootCachedCount = Array.isArray(c0) ? c0.length : null;
  } catch (e) { window.__bootCachedCount = null; }

  if (!isNativeAndroid()) return;
  setTimeout(function () { writeRun(); }, DELAY_MS);
  // Second snapshot after the background syncs have settled.
  setTimeout(function () { writeRun(); }, 60000);

  window.BootTimingService = { collect: collect };
}());
