/**
 * BankNotificationService - Front-End Coordinator for Bank Push Notifications
 *
 * Coordinates:
 * - Native listener bridge with BankNotification Capacitor plugin
 * - Notification processing via BankNotificationParser
 * - Review modal presentation (#bank-tx-review-modal)
 * - Settings toggle integration with Android permission helper
 */
(function (root, factory) {
  if (typeof define === 'function' && define.amd) {
    define([], factory);
  } else if (typeof module === 'object' && module.exports) {
    module.exports = factory();
  } else {
    var exports = factory();
    Object.assign(root, exports);
    root.BankNotificationService = exports;
  }
}(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  var _pendingBankQueue = [];
  var _currentReviewItem = null;
  var _isInitialized = false;
  var _nativeListenersAttached = false;
  var _visibilityBound = false;

  function isNativeAndroid() {
    return typeof window !== 'undefined' &&
      window.Capacitor &&
      typeof window.Capacitor.isNativePlatform === 'function' &&
      window.Capacitor.isNativePlatform() &&
      window.Capacitor.getPlatform() === 'android';
  }

  function getPlugin() {
    if (typeof window !== 'undefined' && window.Capacitor && window.Capacitor.Plugins) {
      var plugin = window.Capacitor.Plugins.BankNotification;
      // A proxy is also created for unknown plugin names in some Capacitor
      // versions, so validate that the native methods really exist.
      if (plugin && typeof plugin.isNotificationAccessGranted === 'function' &&
          typeof plugin.getPendingBankNotifications === 'function') {
        return plugin;
      }
      return null;
    }
    return null;
  }

  function isGreekUi() {
    try {
      if (typeof state === 'undefined' || !state) return true;
      return state.lang !== 'en';
    } catch (e) {
      return true;
    }
  }

  /**
   * Registers the live 'bankNotificationReceived' listener on the native plugin.
   * Idempotent: safe to call on startup and again when the user enables the switch.
   */
  function attachNativeListeners() {
    if (_nativeListenersAttached || !isNativeAndroid()) return;
    var plugin = getPlugin();
    if (!plugin || typeof plugin.addListener !== 'function') return;

    try {
      plugin.addListener('bankNotificationReceived', function (notif) {
        handleRawBankNotification(notif);
      });
      _nativeListenersAttached = true;
    } catch (e) {
      console.warn('[BankNotificationService] Failed to add listener:', e);
    }
  }

  // ---------------------------------------------------------------------------
  // Automatic recording (no user action)
  //
  // Newer APKs expose configureIngest(): the phone gets a device token from
  // /api/device-token and the native listener then records every real bank
  // transaction server-side, even while the app is closed. The review sheet
  // below stays as the fallback for older APKs or when registration fails.
  // ---------------------------------------------------------------------------
  var AUTO_RECORD_USER_KEY = 'bank_autorecord_user';
  var API_ORIGIN = 'https://www.budgetassistant.org';
  var REGISTER_RETRY_MS = 5000;
  var REGISTER_MAX_WAIT_ATTEMPTS = 24; // ~2 minutes waiting for sign-in
  var _registerInFlight = null;
  var _registerWaitTimer = null;
  var _recordedListenerAttached = false;

  // The switch belongs to the account that turned it on. Another account signing
  // in on the same phone starts with it off; the first one finds it as they left it.
  var ENABLED_KEY = 'bank_notifications_reader_enabled';
  var OWNER_KEY = 'bank_notif_owner'; // account id, or 'guest' when signed out
  var CHOICE_KEY = 'bank_notif_choice_';

  function lsGet(k) { try { return localStorage.getItem(k); } catch (e) { return null; } }
  function lsSet(k, v) {
    try { if (v === null) localStorage.removeItem(k); else localStorage.setItem(k, v); } catch (e) {}
  }

  function currentAccountId() {
    var user = getSignedInUser();
    if (user && user.id) return user.id === 'offline-user' ? null : user.id;
    try { return (JSON.parse(localStorage.getItem('cached_current_user')) || {}).id || null; } catch (e) { return null; }
  }

  /** Makes the switch follow the signed-in account. True when the account changed. */
  function applyAccount() {
    var uid = currentAccountId();
    var owner = lsGet(OWNER_KEY);
    if (!owner) {
      // First run with owners: the switch is of the registered or signed-in account.
      owner = readMarker() || uid;
      if (!owner) {
        lsSet(ENABLED_KEY, null);
        return false;
      }
      lsSet(OWNER_KEY, owner);
      if (lsGet(ENABLED_KEY) !== null) lsSet(CHOICE_KEY + owner, lsGet(ENABLED_KEY));
    }
    if (!uid || uid === owner) return false;

    var was = lsGet(ENABLED_KEY);
    if (owner === 'guest' && was !== null) lsSet(CHOICE_KEY + uid, was);
    var choice = lsGet(CHOICE_KEY + uid);
    lsSet(OWNER_KEY, uid);
    lsSet(ENABLED_KEY, choice);
    var marker = readMarker();
    if (marker && marker !== uid) disableAutoRecord();
    syncNativeEnabledState(choice === 'true');
    refreshAutoRecordStatus();
    if (choice === 'true') setTimeout(startCapture, 0);
    return true;
  }

  function onLogout() {
    applyAccount();
    lsSet(OWNER_KEY, 'guest');
    lsSet(ENABLED_KEY, null);
    syncNativeEnabledState(false);
    disableAutoRecord();
    refreshAutoRecordStatus();
  }

  function supportsAutoRecord(plugin) {
    return !!(plugin && typeof plugin.configureIngest === 'function' && typeof plugin.getIngestStatus === 'function');
  }

  function getAppState() {
    try {
      if (typeof state !== 'undefined' && state) return state;
    } catch (e) {}
    return (typeof window !== 'undefined' && window.state) ? window.state : null;
  }

  function getSignedInUser() {
    var st = getAppState();
    return st ? (st.currentUser || st.user || null) : null;
  }

  async function getAccessToken() {
    try {
      var st = getAppState();
      if (st && st.session && st.session.access_token) return st.session.access_token;
      var client = st && st.supabaseClient;
      if (client && client.auth && typeof client.auth.getSession === 'function') {
        var res = await client.auth.getSession();
        return res && res.data && res.data.session ? res.data.session.access_token : null;
      }
    } catch (e) {}
    return null;
  }

  function apiUrl(path) {
    if (typeof window !== 'undefined' && typeof window.getBackendApiUrl === 'function') {
      return window.getBackendApiUrl(path);
    }
    return API_ORIGIN + path;
  }

  function readMarker() {
    try { return localStorage.getItem(AUTO_RECORD_USER_KEY); } catch (e) { return null; }
  }

  function writeMarker(value) {
    try {
      if (value) localStorage.setItem(AUTO_RECORD_USER_KEY, value);
      else localStorage.removeItem(AUTO_RECORD_USER_KEY);
    } catch (e) {}
  }

  function refreshTransactionsFromCloud() {
    var g = typeof window !== 'undefined' ? window : {};
    try {
      // Just the new transaction (light, not blocked by the full sync).
      if (typeof g.catchUpTransactions === 'function') return g.catchUpTransactions('auto-record');
      if (typeof g.syncCloudTransactions === 'function') return g.syncCloudTransactions(true);
      if (typeof g.forceSyncNow === 'function') return g.forceSyncNow(true);
    } catch (e) {
      console.warn('[BankNotificationService] cloud refresh failed:', e);
    }
    return null;
  }

  function formatRecordedLine(tx) {
    var amount = Math.abs(Number(tx.amount) || 0).toFixed(2).replace('.', ',');
    var sign = tx.type === 'income' ? '+' : (tx.type === 'transfer' ? '' : '−');
    var unit = (!tx.currency || tx.currency === 'EUR') ? '€' : String(tx.currency).toUpperCase();
    return sign + amount + ' ' + unit + (tx.note ? ' · ' + tx.note : '');
  }

  var LAST_RECORDED_KEY = 'bank_notif_last_recorded';

  function rememberLastRecorded(payload) {
    try {
      localStorage.setItem(LAST_RECORDED_KEY, JSON.stringify({
        at: Date.now(),
        amount: payload.amount,
        type: payload.type,
        note: payload.note || ''
      }));
    } catch (e) { /* storage unavailable */ }
  }

  function readLastRecorded() {
    try {
      var raw = localStorage.getItem(LAST_RECORDED_KEY);
      var v = raw ? JSON.parse(raw) : null;
      return v && v.at ? v : null;
    } catch (e) { return null; }
  }

  function formatWhen(ms, isEl) {
    var d = new Date(ms);
    var now = new Date();
    var time = (d.getHours() < 10 ? '0' : '') + d.getHours() + ':' + (d.getMinutes() < 10 ? '0' : '') + d.getMinutes();
    var startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
    if (ms >= startOfToday) return (isEl ? 'σήμερα ' : 'today ') + time;
    if (ms >= startOfToday - 86400000) return (isEl ? 'χθες ' : 'yesterday ') + time;
    return d.getDate() + '/' + (d.getMonth() + 1) + ' ' + time;
  }

  /**
   * Live status under the settings toggle (Android only): "✓ Active" with the
   * last recorded transaction, or "⚠ Notification access missing" with a button
   * that opens the Android permission. Enabling needs BOTH the toggle and the
   * Android permission, and a missing permission used to fail silently.
   */
  function refreshAutoRecordStatus() {
    if (typeof document === 'undefined') return;
    var page = typeof window !== 'undefined' ? window.AutoRecordIntro : null;
    if (page && typeof page.refresh === 'function') page.refresh();
    var box = document.getElementById('bank-notif-status');
    if (!box) return;
    var pill = document.getElementById('bank-notif-status-pill');
    var meta = document.getElementById('bank-notif-status-meta');
    var btn = document.getElementById('bank-notif-enable-btn');
    var plugin = getPlugin();
    if (!isNativeAndroid() || !isBankNotificationEnabled() || !plugin ||
        typeof plugin.isNotificationAccessGranted !== 'function') {
      box.hidden = true;
      return;
    }
    var isEl = isGreekUi();
    if (btn) btn.onclick = null;
    Promise.resolve(plugin.isNotificationAccessGranted()).then(function (res) {
      var granted = !!(res && res.granted);
      if (granted) {
        pill.className = 'bank-notif-pill is-ok';
        pill.textContent = isEl ? '✓ Ενεργή' : '✓ Active';
        var last = readLastRecorded();
        meta.textContent = last
          ? (isEl ? 'Τελευταία: ' : 'Last: ') + formatWhen(last.at, isEl) + ' · ' + formatRecordedLine(last)
          : (isEl ? 'Περιμένει την πρώτη κίνηση' : 'Waiting for the first transaction');
        btn.hidden = true;
        showListenerHealth(plugin, pill, meta, btn, isEl);
        if (typeof window !== 'undefined' && window.AutoRecordLimitService) {
          try { window.AutoRecordLimitService.refresh(); } catch (e) { /* ignore */ }
        }
      } else {
        pill.className = 'bank-notif-pill is-warn';
        pill.textContent = isEl ? '⚠ Λείπει η άδεια ειδοποιήσεων' : '⚠ Notification access missing';
        meta.textContent = '';
        btn.textContent = isEl ? 'Ενεργοποίηση' : 'Enable';
        // The inline onclick was cleared above (btn.onclick = null); set it again.
        btn.onclick = openBankNotificationAccess;
        btn.hidden = false;
      }
      box.hidden = false;
    }).catch(function () { box.hidden = true; });
  }

  /**
   * Access granted but Android is not running the listener (it can say
   * "bound" while the service is frozen or dead): say so and offer to fix it.
   * Older native builds do not report listenerConnected, so nothing changes.
   */
  function showListenerHealth(plugin, pill, meta, btn, isEl) {
    if (!plugin || typeof plugin.getIngestStatus !== 'function') return;
    // Give a just-started process a moment to reconnect before warning.
    setTimeout(function () {
      Promise.resolve(plugin.getIngestStatus()).then(function (st) {
        if (!st || st.listenerConnected !== false) return;
        pill.className = 'bank-notif-pill is-warn';
        pill.textContent = isEl ? '⚠ Δεν λαμβάνει ειδοποιήσεις' : '⚠ Not receiving notifications';
        meta.textContent = isEl
          ? 'Το Android σταμάτησε την καταγραφή. Πάτα Επανασύνδεση και βάλε την εφαρμογή «Χωρίς περιορισμούς» στη μπαταρία.'
          : 'Android stopped the recording. Tap Reconnect and set the app to "Unrestricted" battery use.';
        btn.textContent = isEl ? 'Επανασύνδεση' : 'Reconnect';
        btn.hidden = false;
        btn.onclick = function () {
          var r = typeof plugin.reconnectListener === 'function' ? plugin.reconnectListener() : null;
          Promise.resolve(r).then(function () {
            if (typeof plugin.openBatterySettings === 'function') plugin.openBatterySettings();
            setTimeout(refreshAutoRecordStatus, 3000);
          });
        };
      }).catch(function () {});
    }, 5000);
  }

  /** Opens Android's notification-access setting for this app. */
  function openBankNotificationAccess() {
    var plugin = getPlugin();
    if (plugin && typeof plugin.requestNotificationAccess === 'function') {
      try {
        var r = plugin.requestNotificationAccess();
        if (r && typeof r.catch === 'function') r.catch(function () {});
      } catch (e) { /* ignore */ }
    }
  }

  /** Native event: the listener recorded (or undid) a transaction server-side. */
  function handleRecordedEvent(payload) {
    var limits = typeof window !== 'undefined' ? window.AutoRecordLimitService : null;
    if (limits && typeof limits.onNativeEvent === 'function') {
      try { limits.onNativeEvent(payload); } catch (e) { /* ignore */ }
    }
    // A payment past the free monthly allowance: waiting for "Καταχώριση", not recorded.
    if (payload && (payload.suggested || payload.suggestionDismissed)) return;
    refreshTransactionsFromCloud();
    if (!payload || payload.undone || payload.splitChanged) return;
    rememberLastRecorded(payload);
    refreshAutoRecordStatus();
    var isEl = isGreekUi();
    // The very first one gets a small "it works" sheet instead of a toast.
    var gp = typeof window !== 'undefined' ? window.GrowthPrompts : null;
    if (gp && typeof gp.maybeShowFirstRecorded === 'function' && gp.maybeShowFirstRecorded(payload)) return;
    if (typeof showSyncToast === 'function') {
      showSyncToast((isEl ? '✓ Καταγράφηκε αυτόματα: ' : '✓ Recorded automatically: ') + formatRecordedLine(payload), 3000);
    }
  }

  function attachRecordedListener(plugin) {
    if (_recordedListenerAttached || !plugin || typeof plugin.addListener !== 'function') return;
    try {
      plugin.addListener('bankNotificationRecorded', handleRecordedEvent);
      _recordedListenerAttached = true;
    } catch (e) {
      console.warn('[BankNotificationService] Failed to add recorded listener:', e);
    }
  }

  /**
   * Make sure this phone can record bank notifications without the app.
   * Resolves true when automatic mode is active, false when the caller should
   * fall back to the in-app review flow (old APK, signed out, server error).
   */
  function ensureAutoRecordRegistered(attempt) {
    if (_registerInFlight) return _registerInFlight;
    applyAccount();
    attempt = attempt || 1;

    _registerInFlight = (async function () {
      if (!isNativeAndroid() || !isBankNotificationEnabled()) return false;
      var plugin = getPlugin();
      if (!supportsAutoRecord(plugin)) return false;
      attachRecordedListener(plugin);

      var user = getSignedInUser();
      if (!user || !user.id) {
        // Cold start: the Supabase session is restored a moment later.
        if (attempt < REGISTER_MAX_WAIT_ATTEMPTS && typeof setTimeout === 'function') {
          if (_registerWaitTimer) clearTimeout(_registerWaitTimer);
          _registerWaitTimer = setTimeout(function () {
            _registerWaitTimer = null;
            startCapture(attempt + 1);
          }, REGISTER_RETRY_MS);
        }
        return false;
      }

      var status = await plugin.getIngestStatus();
      if (status && status.configured && readMarker() === user.id) {
        if (typeof plugin.flushIngestQueue === 'function') plugin.flushIngestQueue();
        return true;
      }

      var accessToken = await getAccessToken();
      if (!accessToken || !status || !status.deviceId) return false;

      var res = await fetch(apiUrl('/api/device-token'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'Authorization': 'Bearer ' + accessToken },
        body: JSON.stringify({ deviceId: status.deviceId })
      });
      if (!res.ok) {
        console.warn('[BankNotificationService] device registration failed: HTTP ' + res.status);
        return false;
      }
      var data = await res.json();
      if (!data || !data.token) return false;

      await plugin.configureIngest({ token: data.token, baseUrl: API_ORIGIN });
      writeMarker(user.id);
      return true;
    })().catch(function (err) {
      console.warn('[BankNotificationService] auto-record registration error:', err);
      return false;
    }).then(function (ok) {
      _registerInFlight = null;
      return ok;
    });

    return _registerInFlight;
  }

  /** Start automatic mode; if it cannot run, keep the review flow working. */
  function startCapture(attempt) {
    attachNativeListeners();
    var plugin = getPlugin();
    if (!supportsAutoRecord(plugin)) {
      checkPendingBankNotifications();
      return Promise.resolve(false);
    }
    return ensureAutoRecordRegistered(attempt).then(function (ok) {
      // Signed in but registration failed (e.g. server not updated yet):
      // show captured notifications for review as before.
      if (!ok && getSignedInUser()) checkPendingBankNotifications();
      // Give a just-started listener a moment to connect before reporting.
      if (ok) setTimeout(sendHealthReport, 8000);
      return ok;
    });
  }

  /**
   * Tells the server, at most every 6 hours, whether this phone's listener is
   * allowed and running, so the owner can see in the Admin Dashboard which
   * phones stopped recording. Fire-and-forget; never throws.
   */
  var HEALTH_KEY = 'bank_notif_health_sent_at';
  var HEALTH_EVERY_MS = 6 * 60 * 60 * 1000;
  function sendHealthReport(force) {
    try {
      if (!isNativeAndroid() || !isBankNotificationEnabled()) return Promise.resolve(false);
      var plugin = getPlugin();
      if (!plugin || typeof plugin.getIngestStatus !== 'function') return Promise.resolve(false);
      var last = 0;
      try { last = Number(localStorage.getItem(HEALTH_KEY)) || 0; } catch (e) {}
      if (!force && Date.now() - last < HEALTH_EVERY_MS) return Promise.resolve(false);
      var access = typeof plugin.isNotificationAccessGranted === 'function'
        ? Promise.resolve(plugin.isNotificationAccessGranted()).catch(function () { return null; })
        : Promise.resolve(null);
      return Promise.all([Promise.resolve(plugin.getIngestStatus()).catch(function () { return null; }), access, getAccessToken()])
        .then(function (r) {
          var st = r[0], acc = r[1], token = r[2];
          if (!st || !st.deviceId || !token) return false;
          var build = '';
          try { /* global CURRENT_BUILD */ if (typeof CURRENT_BUILD !== 'undefined') build = String(CURRENT_BUILD); } catch (e) {}
          return fetch(apiUrl('/api/device-health'), {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + token },
            body: JSON.stringify({
              deviceId: st.deviceId,
              accessGranted: acc ? !!acc.granted : null,
              listenerConnected: typeof st.listenerConnected === 'boolean' ? st.listenerConnected : null,
              queued: typeof st.queued === 'number' ? st.queued : null,
              appVersion: build
            })
          }).then(function (res) {
            if (res && res.ok) { try { localStorage.setItem(HEALTH_KEY, String(Date.now())); } catch (e) {} }
            return !!(res && res.ok);
          });
        }).catch(function () { return false; });
    } catch (e) {
      return Promise.resolve(false);
    }
  }

  /** Sign-out / account switch: stop recording into the previous account. */
  function disableAutoRecord() {
    writeMarker(null);
    var plugin = getPlugin();
    if (plugin && typeof plugin.clearIngest === 'function') {
      try {
        var r = plugin.clearIngest();
        if (r && typeof r.catch === 'function') r.catch(function () {});
      } catch (e) {}
    }
  }

  /**
   * Mirrors the JS preference into the native SharedPreferences flag read by
   * BankNotificationListenerService. Fire-and-forget, never throws.
   */
  function syncNativeEnabledState(enabled) {
    if (!isNativeAndroid()) return;
    var plugin = getPlugin();
    if (!plugin || typeof plugin.setBankNotificationEnabled !== 'function') return;

    try {
      var result = plugin.setBankNotificationEnabled({ enabled: !!enabled });
      if (result && typeof result.catch === 'function') {
        result.catch(function (err) {
          console.warn('[BankNotificationService] setBankNotificationEnabled failed:', err);
        });
      }
    } catch (e) {
      console.warn('[BankNotificationService] setBankNotificationEnabled threw:', e);
    }
  }

  /**
   * Initializes bank notification listeners and checks pending queue on app startup.
   */
  function initBankNotificationService() {
    if (_isInitialized) return;
    _isInitialized = true;

    applyAccount();
    var enabled = isBankNotificationEnabled();

    if (isNativeAndroid()) {
      if (!getPlugin()) {
        console.error('[BankNotificationService] Native plugin "BankNotification" is not available in this build. ' +
          'Auto-capture cannot work — a rebuild/reinstall of the app is required.');
      }
      // Keep the native flag in sync with the stored preference on every launch.
      syncNativeEnabledState(enabled);
    }

    if (enabled) {
      startCapture();
    }
    refreshAutoRecordStatus();

    // Re-check whenever the app comes back to the foreground (e.g. the user just
    // granted Notification Access in Android Settings).
    if (typeof document !== 'undefined' && !_visibilityBound) {
      _visibilityBound = true;
      document.addEventListener('visibilitychange', function () {
        if (document.hidden) return;
        applyAccount();
        refreshAutoRecordStatus();
        if (!isBankNotificationEnabled()) return;
        syncNativeEnabledState(true);
        startCapture();
      });
    }
  }

  function isBankNotificationEnabled() {
    if (typeof localStorage === 'undefined') return false;
    return localStorage.getItem('bank_notifications_reader_enabled') === 'true';
  }

  /**
   * Polls native plugin for pending bank notifications captured in the background.
   */
  function checkPendingBankNotifications() {
    if (!isNativeAndroid()) return;
    var plugin = getPlugin();
    if (!plugin || typeof plugin.getPendingBankNotifications !== 'function') return;

    plugin.getPendingBankNotifications().then(function (res) {
      if (res && Array.isArray(res.notifications) && res.notifications.length > 0) {
        res.notifications.forEach(function (notif) {
          handleRawBankNotification(notif);
        });
      }
    }).catch(function (err) {
      console.warn('[BankNotificationService] getPendingBankNotifications error:', err);
    });
  }

  var HANDLED_STORAGE_KEY = 'bank_notifications_handled_fingerprints';
  var MAX_HANDLED_FINGERPRINTS = 100;
  var _handledFingerprints = null;

  function getHandledFingerprints() {
    if (_handledFingerprints) return _handledFingerprints;
    _handledFingerprints = [];
    if (typeof localStorage === 'undefined') return _handledFingerprints;

    try {
      var raw = localStorage.getItem(HANDLED_STORAGE_KEY);
      var arr = raw ? JSON.parse(raw) : null;
      if (Array.isArray(arr)) {
        _handledFingerprints = arr.filter(function (item) {
          return typeof item === 'string' && item.length > 0;
        });
      }
    } catch (e) {
      _handledFingerprints = [];
    }
    return _handledFingerprints;
  }

  /**
   * Stable identity for a captured notification. The live broadcast and the
   * persistent queue deliver the same capture with the same timestamp, so this
   * fingerprint is used to drop the duplicate.
   */
  function fingerprintNotification(rawNotif) {
    if (!rawNotif) return '';
    return [
      rawNotif.packageName || '',
      rawNotif.title || '',
      rawNotif.text || '',
      rawNotif.bigText || '',
      String(rawNotif.timestamp || rawNotif.postTime || '')
    ].join('|');
  }

  function isNotificationHandled(fingerprint) {
    if (!fingerprint) return false;
    return getHandledFingerprints().indexOf(fingerprint) !== -1;
  }

  function isFingerprintQueued(fingerprint) {
    if (!fingerprint) return false;
    if (_currentReviewItem && _currentReviewItem.fingerprint === fingerprint) return true;
    for (var i = 0; i < _pendingBankQueue.length; i++) {
      if (_pendingBankQueue[i] && _pendingBankQueue[i].fingerprint === fingerprint) return true;
    }
    return false;
  }

  /**
   * Remembers the transaction the user already accepted/dismissed, so a queued
   * copy of the same capture cannot prompt again (even after an app restart).
   */
  function markTransactionHandled(item) {
    if (!item || !item.fingerprint) return;
    var handled = getHandledFingerprints();
    if (handled.indexOf(item.fingerprint) !== -1) return;

    handled.push(item.fingerprint);
    while (handled.length > MAX_HANDLED_FINGERPRINTS) {
      handled.shift();
    }

    if (typeof localStorage === 'undefined') return;
    try {
      localStorage.setItem(HANDLED_STORAGE_KEY, JSON.stringify(handled));
    } catch (e) {
      // Storage unavailable/full — the in-memory list still prevents duplicates
      // for the current session.
    }
  }

  /**
   * Processes a raw notification object, parses it, and queues for user review.
   */
  function handleRawBankNotification(rawNotif) {
    if (!rawNotif) return;
    var parser = (typeof BankNotificationParser !== 'undefined')
      ? BankNotificationParser
      : (typeof window !== 'undefined' ? window.BankNotificationParser : null);

    if (!parser || typeof parser.parse !== 'function') {
      console.warn('[BankNotificationService] BankNotificationParser not available');
      return;
    }

    // The native side delivers each capture twice: once through the live
    // broadcast and once through the persistent queue (drained on resume).
    // Drop the duplicate instead of prompting the user twice.
    var fingerprint = fingerprintNotification(rawNotif);
    if (fingerprint && (isNotificationHandled(fingerprint) || isFingerprintQueued(fingerprint))) {
      return;
    }

    var parsed = parser.parse(rawNotif);
    if (!parsed || !parsed.isValid || !parsed.amount) {
      return;
    }

    parsed.fingerprint = fingerprint;
    _pendingBankQueue.push(parsed);

    // If no modal currently open, prompt the next transaction
    if (!_currentReviewItem) {
      showNextPendingBankNotification();
    }
  }

  /**
   * Pops the next transaction from queue and displays the review sheet.
   */
  function showNextPendingBankNotification() {
    if (_pendingBankQueue.length === 0) {
      _currentReviewItem = null;
      return;
    }

    _currentReviewItem = _pendingBankQueue.shift();
    renderBankTransactionReview(_currentReviewItem);
  }

  /**
   * Renders and opens the review modal for the detected bank transaction.
   */
  function renderBankTransactionReview(item) {
    if (!item) return;

    var modal = document.getElementById('bank-tx-review-modal');
    if (!modal) {
      // Safety net: never leave _currentReviewItem set, otherwise every later
      // notification would be swallowed because a review is "already open".
      console.warn('[BankNotificationService] Review modal #bank-tx-review-modal not found — skipping review sheet');
      _currentReviewItem = null;
      if (_pendingBankQueue.length > 0) {
        setTimeout(showNextPendingBankNotification, 300);
      }
      return;
    }

    var bankEl = document.getElementById('bank-tx-review-bank');
    var amountEl = document.getElementById('bank-tx-review-amount');
    var merchantEl = document.getElementById('bank-tx-review-merchant');
    var catEl = document.getElementById('bank-tx-review-category');
    var cardEl = document.getElementById('bank-tx-review-card');

    var currSym = (item.currency && item.currency !== 'EUR')
      ? String(item.currency).toUpperCase()
      : ((typeof getCurrencySymbol === 'function') ? getCurrencySymbol() : '€');
    var formattedAmt = (typeof formatDisplayAmount === 'function') ? formatDisplayAmount(item.amount) : item.amount.toFixed(2);

    if (bankEl) bankEl.textContent = item.bank || (isGreekUi() ? 'Τράπεζα' : 'Bank');
    if (amountEl) {
      amountEl.textContent = (item.type === 'income' ? '+ ' : '- ') + currSym + ' ' + formattedAmt;
      amountEl.style.color = item.type === 'income' ? '#10b981' : '#f87171';
    }
    if (merchantEl) merchantEl.textContent = item.merchant || (isGreekUi() ? 'Συναλλαγή' : 'Transaction');
    if (catEl) catEl.textContent = item.suggestedCategory || (isGreekUi() ? '📦 Διάφορα' : '📦 Other');
    if (cardEl) {
      if (item.cardSuffix) {
        cardEl.textContent = (isGreekUi() ? 'Κάρτα: ' : 'Card: ') + item.cardSuffix;
        cardEl.style.display = 'inline-block';
      } else {
        cardEl.style.display = 'none';
      }
    }

    if (typeof openModal === 'function') {
      openModal('bank-tx-review-modal');
    }
  }

  /**
   * Normalizes a category name for fuzzy matching (strips emoji, accents, case).
   */
  function normalizeCategoryKey(value) {
    if (!value) return '';
    var str = String(value);
    try {
      str = str.normalize('NFD').replace(/[\u0300-\u036f]/g, '');
    } catch (e) {
      // String.normalize unavailable — fall back to plain lowercase comparison
    }
    return str
      .toLowerCase()
      .replace(/[^0-9a-z\u0370-\u03ff\u1f00-\u1fff]+/g, ' ')
      .trim();
  }

  /**
   * Resolves a detected category against the user's real category list so it can
   * be auto-selected in the Add Transaction modal.
   */
  function findMatchingCategory(suggested, transType) {
    var normalizedTarget = normalizeCategoryKey(suggested);
    if (!normalizedTarget) return null;

    var categories = [];
    try {
      if (typeof state !== 'undefined' && state && Array.isArray(state.categories)) {
        categories = state.categories;
      }
    } catch (e) {
      categories = [];
    }
    if (!categories.length) return null;

    var sameType = categories.filter(function (c) {
      return c && c.name && (!transType || !c.type || c.type === transType);
    });
    var pool = sameType.length ? sameType : categories;

    // Exact (normalized) match first, then partial match
    var i;
    for (i = 0; i < pool.length; i++) {
      if (pool[i] && pool[i].name && normalizeCategoryKey(pool[i].name) === normalizedTarget) {
        return pool[i].name;
      }
    }
    for (i = 0; i < pool.length; i++) {
      var key = pool[i] && pool[i].name ? normalizeCategoryKey(pool[i].name) : '';
      if (key && (key.indexOf(normalizedTarget) !== -1 || normalizedTarget.indexOf(key) !== -1)) {
        return pool[i].name;
      }
    }
    return null;
  }

  /**
   * Action: User accepts detected bank transaction.
   * Pre-fills the standard transaction modal with detected details.
   */
  function acceptBankTransaction() {
    if (!_currentReviewItem) return;
    var tx = _currentReviewItem;
    markTransactionHandled(tx);
    _currentReviewItem = null;

    if (typeof closeModal === 'function') {
      closeModal('bank-tx-review-modal');
    }

    var txType = tx.type === 'income' ? 'income' : 'expense';

    // Open standard Add Transaction modal (it always resets to "expense", so the
    // type has to be applied afterwards).
    if (typeof openAddTransactionModal === 'function') {
      openAddTransactionModal(txType);
    }
    if (typeof setTransactionFormType === 'function') {
      setTransactionFormType(txType);
    }

    // Populate pre-filled values into the transaction form. The ids below belong
    // to the real Add Transaction modal (#trans-*), and legacy (#modal-trans-*).
    setTimeout(function () {
      try {
        var val = (typeof formatCalcDisplay === 'function')
          ? formatCalcDisplay(String(tx.amount))
          : tx.amount;
        var amtInput = document.getElementById('trans-amount');
        var amtModalInput = document.getElementById('modal-trans-amount');
        if (amtInput) amtInput.value = val;
        if (amtModalInput) amtModalInput.value = val;

        // A payment in another currency (6,20 USD) is entered in that currency.
        if (tx.currency && tx.currency !== 'EUR' && typeof setTransactionCurrency === 'function') {
          setTransactionCurrency(tx.currency);
        }

        var noteInput = document.getElementById('trans-note');
        var noteModalInput = document.getElementById('modal-trans-note');
        if (noteInput) noteInput.value = tx.merchant || '';
        if (noteModalInput) noteModalInput.value = tx.merchant || '';

        // Auto-select the suggested category when it exists in the user's list
        var matchedCategory = findMatchingCategory(tx.suggestedCategory, txType);
        if (matchedCategory && typeof selectCategory === 'function') {
          selectCategory(matchedCategory);
        }

        // Haptic feedback
        if (typeof triggerHaptic === 'function') {
          triggerHaptic('success');
        }

        if (typeof showToast === 'function') {
          showToast(isGreekUi()
            ? '✓ Προσυμπληρώθηκαν στοιχεία από ' + (tx.bank || 'την τράπεζα')
            : '✓ Details pre-filled from ' + (tx.bank || 'your bank'));
        }
      } catch (e) {
        console.warn('[BankNotificationService] Failed to populate transaction modal:', e);
      }

      // Check if there are more pending notifications in queue
      if (_pendingBankQueue.length > 0) {
        setTimeout(showNextPendingBankNotification, 600);
      }
    }, 150);
  }

  /**
   * Action: User dismisses detected bank transaction.
   */
  function dismissBankTransaction() {
    markTransactionHandled(_currentReviewItem);
    _currentReviewItem = null;
    if (typeof closeModal === 'function') {
      closeModal('bank-tx-review-modal');
    }

    // Process next item in queue if available
    if (_pendingBankQueue.length > 0) {
      setTimeout(showNextPendingBankNotification, 300);
    }
  }

  /**
   * Settings toggle handler with Android Notification Access permission check.
   */
  function handleToggleBankNotifications(checked) {
    // Automatic recording is free (30 a month per free household, then one-tap suggestions).
    if (typeof localStorage !== 'undefined') {
      applyAccount();
      var uid = currentAccountId();
      lsSet(ENABLED_KEY, checked ? 'true' : 'false');
      lsSet(OWNER_KEY, uid || 'guest');
      if (uid) lsSet(CHOICE_KEY + uid, checked ? 'true' : 'false');
    }

    var isEl = isGreekUi();

    refreshAutoRecordStatus();

    if (!checked) {
      syncNativeEnabledState(false);
      disableAutoRecord();
      if (typeof showSyncToast === 'function') {
        showSyncToast(isEl ? '✕ Αυτόματη καταγραφή απενεργοποιήθηκε' : '✕ Bank notifications auto-capture disabled', 2000);
      }
      return;
    }

    if (!isNativeAndroid()) {
      // Web preview: nothing can be captured, but keep the preference.
      if (typeof showSyncToast === 'function') {
        showSyncToast(isEl ? '✓ Αυτόματη καταγραφή ενεργοποιήθηκε' : '✓ Bank notifications auto-capture enabled', 2000);
      }
      return;
    }

    var plugin = getPlugin();
    if (!plugin) {
      // Never report success here: without the registered native plugin there is
      // no Notification Access prompt and no notification can ever be captured.
      console.error('[BankNotificationService] Cannot enable auto-capture: native plugin "BankNotification" is not registered in the running build. Rebuild/reinstall the app.');
      if (typeof showSyncToast === 'function') {
        showSyncToast(isEl
          ? '✕ Απαιτείται ενημέρωση της εφαρμογής (νέα έκδοση) για την αυτόματη καταγραφή'
          : '✕ An app update (new build) is required for auto-capture', 4500);
      }
      return;
    }

    plugin.isNotificationAccessGranted().then(function (res) {
      // Keep the native flag on regardless, so notifications captured from now on
      // are queued; the JS side will drain the queue once access is granted.
      syncNativeEnabledState(true);
      attachNativeListeners();

      if (res && res.granted) {
        startCapture().then(function (auto) {
          if (typeof showSyncToast !== 'function') return;
          if (auto) {
            showSyncToast(isEl
              ? '✓ Οι κινήσεις από ειδοποιήσεις τράπεζας θα καταγράφονται αυτόματα'
              : '✓ Bank notification transactions will be recorded automatically', 3000);
          } else {
            showSyncToast(isEl ? '✓ Αυτόματη καταγραφή τραπεζών ενεργή' : '✓ Bank notification auto-capture active', 2000);
          }
        });
      } else {
        // Permission not yet granted in Android Settings
        promptNotificationAccessPermission();
      }
    }).catch(function (err) {
      console.warn('[BankNotificationService] isNotificationAccessGranted failed:', err);
      promptNotificationAccessPermission();
    });
  }

  /**
   * Guides user to Android Notification Access settings.
   */
  function promptNotificationAccessPermission() {
    var isEl = isGreekUi();
    if (typeof showCustomDialog === 'function') {
      showCustomDialog({
        title: isEl ? '🔒 Απαιτείται Άδεια Ειδοποιήσεων' : '🔒 Notification Access Required',
        icon: '🏦',
        message: isEl
          ? '<div style="text-align:left; font-size:13px; line-height:1.5; color:var(--text-secondary);">' +
            '<p style="margin-bottom:8px;">Για να αναγνωρίζει αυτόματα τις πληρωμές από <b>Eurobank, Πειραιώς, Alpha, Εθνική, Revolut, PayPal, Klarna και Up Hellas</b>, το Android απαιτεί ενεργοποίηση της επιλογής <b>«Πρόσβαση σε ειδοποιήσεις»</b>.</p>' +
            '<p style="margin:0; font-size:12px; color:var(--text-muted);">Πατήστε παρακάτω για να μεταβείτε απευθείας στη σχετική ρύθμιση του κινητού σας.</p>' +
            '</div>'
          : '<div style="text-align:left; font-size:13px; line-height:1.5; color:var(--text-secondary);">' +
            '<p style="margin-bottom:8px;">To automatically capture transactions from your bank notifications, Android requires <b>Notification Access</b> permission.</p>' +
            '<p style="margin:0; font-size:12px; color:var(--text-muted);">Tap below to open Android Settings and enable Budget Assistant.</p>' +
            '</div>',
        showCancel: true,
        confirmBtnText: isEl ? '⚙️ Άνοιγμα Ρυθμίσεων' : '⚙️ Open Settings',
        cancelBtnText: isEl ? 'Αργότερα' : 'Later'
      }).then(function (confirmed) {
        if (confirmed) openBankNotificationAccess();
      });
    }
  }

  // Auto-init on script load if window is defined
  if (typeof window !== 'undefined') {
    if (document.readyState === 'loading') {
      document.addEventListener('DOMContentLoaded', initBankNotificationService);
    } else {
      setTimeout(initBankNotificationService, 200);
    }
  }

  return {
    sendHealthReport: sendHealthReport,
    init: initBankNotificationService,
    checkPending: checkPendingBankNotifications,
    handleRawNotification: handleRawBankNotification,
    acceptTransaction: acceptBankTransaction,
    dismissTransaction: dismissBankTransaction,
    handleToggle: handleToggleBankNotifications,
    ensureAutoRecordRegistered: ensureAutoRecordRegistered,
    handleRecordedEvent: handleRecordedEvent,
    refreshBankNotificationStatus: refreshAutoRecordStatus,
    openBankNotificationAccess: openBankNotificationAccess,
    applyAccount: applyAccount,
    onLogout: onLogout
  };
}));
