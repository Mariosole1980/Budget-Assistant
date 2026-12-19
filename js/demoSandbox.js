/**
 * DemoSandbox — /app?demo=true is a separate, throw-away copy of the app.
 *
 * Must be the FIRST script of index.html. On a demo page it replaces
 * localStorage with an in-memory one, so the demo never sees the visitor's
 * session or saved data and never writes to them: always sample data, signed in
 * or not. BroadcastChannel is switched off too, because supabase-js uses it to
 * hand the session of one tab to the others.
 *
 * On a normal page it removes what the old demo (before v1890) left behind.
 * Web only; the Android app has no demo link.
 */
(function (root, factory) {
  var api = factory();
  if (typeof module === 'object' && module.exports) { module.exports = api; return; }
  root.DemoSandbox = api;
  api.boot(root);
}(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  // Looks the demo takes over from the visitor.
  var CARRY = ['app_lang', 'app_lang_user_set', 'app_theme'];
  // One-off page-reload guards: must survive the reload, or it would loop.
  var SHARED = ['cacheBusted_v423'];

  function isDemoUrl(search) {
    try {
      var v = new URLSearchParams(search).get('demo');
      return v === 'true' || v === '1';
    } catch (e) { return false; }
  }

  /** A Storage look-alike kept in memory. */
  function memoryStorage(real) {
    var map = new Map();
    function realGet(k) { try { return real ? real.getItem(k) : null; } catch (e) { return null; } }
    CARRY.concat(SHARED).forEach(function (k) {
      var v = realGet(k);
      if (v !== null) map.set(k, v);
    });
    var api = {
      getItem: function (k) { k = String(k); return map.has(k) ? map.get(k) : null; },
      setItem: function (k, v) {
        k = String(k); v = String(v);
        map.set(k, v);
        if (SHARED.indexOf(k) !== -1) { try { real.setItem(k, v); } catch (e) { } }
      },
      removeItem: function (k) { map.delete(String(k)); },
      clear: function () { map.clear(); },
      key: function (i) { var ks = Array.from(map.keys()); return i < ks.length ? ks[i] : null; }
    };
    Object.defineProperty(api, 'length', { get: function () { return map.size; } });
    return api;
  }

  function isDemoRow(t) {
    return !!(t && (t.is_demo || String(t.id || '').indexOf('demo_') === 0 ||
      String(t.recurring_template_id || '').indexOf('demo_tpl_') === 0));
  }

  /** The old demo saved its flags and sample rows in the real storage. */
  function cleanOldDemo(store) {
    if (store.getItem('ba_web_demo_active') !== 'true') return false;
    store.removeItem('ba_web_demo_active');
    if (store.getItem('ba_ftux_status') === 'demo_active') store.removeItem('ba_ftux_status');

    var signedIn = !!store.getItem('cached_current_user');
    for (var i = 0; !signedIn && i < store.length; i++) signedIn = /^sb-.*-auth-token$/.test(store.key(i) || '');
    if (signedIn) { store.removeItem('auth_guest_mode'); return true; }

    // Signed out: drop the sample rows, keep anything the visitor typed.
    var ownRows = 0;
    ['offline_transactions', 'cached_budgets', 'recurring_templates'].forEach(function (k) {
      try {
        var rows = JSON.parse(store.getItem(k) || 'null');
        if (!Array.isArray(rows)) return;
        var own = rows.filter(function (r) { return !isDemoRow(r); });
        ownRows += own.length;
        if (own.length !== rows.length) store.setItem(k, JSON.stringify(own));
      } catch (e) { /* unreadable: leave it as it is */ }
    });
    if (!ownRows) store.removeItem('auth_guest_mode');
    return true;
  }

  function boot(win) {
    try {
      var cap = win.Capacitor;
      if (cap && cap.isNativePlatform && cap.isNativePlatform()) return;
      var real = null;
      try { real = win.localStorage; } catch (e) { }
      if (!isDemoUrl(win.location.search)) { if (real) cleanOldDemo(real); return; }

      var mem = memoryStorage(real);
      Object.defineProperty(win, 'localStorage', { configurable: true, get: function () { return mem; } });
      try { Object.defineProperty(win, 'BroadcastChannel', { configurable: true, writable: true, value: undefined }); } catch (e) { }
      mem.setItem('auth_guest_mode', 'true');
      mem.setItem('ba_ftux_status', 'demo_active');
      // Only now is it really isolated: the rest of the app trusts this flag.
      win.__baDemo = win.localStorage === mem;
    } catch (e) { /* no demo rather than a broken page */ }
  }

  return { isDemoUrl: isDemoUrl, memoryStorage: memoryStorage, cleanOldDemo: cleanOldDemo, boot: boot };
}));
