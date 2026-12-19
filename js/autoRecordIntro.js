/**
 * autoRecordIntro.js
 *
 * Automatic recording (Android) is off until the person turns it on. This file
 * makes sure they know it exists:
 *   - one full screen that explains it, shown once after the person has a
 *     transaction: «Ενεργοποίηση», «Υπενθύμιση αργότερα» (back in 7 days) or
 *     «Όχι τώρα» (never again). Leaving it any other way counts as «Όχι τώρα».
 *   - its own row in Περισσότερα with its state, and its own page.
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory();
  } else {
    root.AutoRecordIntro = factory();
  }
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  var DAY = 86400000;
  var REMIND_AFTER = 7 * DAY;
  var KEY = 'ar_intro'; // 'done' | 'later:<ms>'
  var FLAG = 'bank_notifications_reader_enabled';
  var MODAL = 'auto-record-intro-modal';
  var FREE = 30;

  function get(k) { try { return localStorage.getItem(k); } catch (e) { return null; } }
  function set(k, v) { try { localStorage.setItem(k, v); } catch (e) {} }
  function W() { return typeof window !== 'undefined' ? window : {}; }
  function S() { var w = W(); return w.state || (typeof state !== 'undefined' ? state : {}) || {}; } // eslint-disable-line no-undef
  function L(el, en) { return (S().lang || 'el') !== 'en' ? el : en; }
  function byId(id) { return document.getElementById(id); }

  function plugin() {
    var c = W().Capacitor;
    if (!c || typeof c.isNativePlatform !== 'function' || !c.isNativePlatform() || !c.getPlatform || c.getPlatform() !== 'android') return null;
    var p = c.Plugins && c.Plugins.BankNotification;
    return p && typeof p.configureIngest === 'function' && typeof p.isNotificationAccessGranted === 'function' ? p : null;
  }
  function isOn() { return get(FLAG) === 'true'; }
  function hasOwnTransaction(st) {
    return (st.transactions || []).some(function (t) { return t && !t.is_demo && String(t.id || '').indexOf('demo_') !== 0; });
  }

  // ------------------------------------------------------------ the one-time screen
  function isDue(now) {
    var st = S();
    if (!plugin() || W().__baDemo || !st.currentUser || !st.currentUser.id) return false;
    // On, or turned off by hand: the person already knows it.
    if (get(FLAG) !== null) return false;
    if (get('ar_onboard_dismissed') === '1') return false;
    if (!hasOwnTransaction(st)) return false;
    var answer = get(KEY);
    if (!answer) return true;
    var later = /^later:(\d+)$/.exec(answer);
    return !!later && (now || Date.now()) >= Number(later[1]);
  }

  /** The Κινήσεις list is what the person is looking at: nothing open above it. */
  function screenIsFree() {
    if (document.hidden) return false;
    var tab = byId('trans-screen');
    if (!tab || !tab.classList.contains('active')) return false;
    if (document.querySelector('.modal-overlay.active, .tx-modal-overlay.active, .profile-sheet-overlay.active, #auth-overlay.active, #pro-trial-sheet')) return false;
    // Catches the lock screen, the splash and anything else drawn on top.
    var top = document.elementFromPoint(W().innerWidth / 2, W().innerHeight / 2);
    return !!top && tab.contains(top);
  }

  var _timer = null;
  function schedule() {
    if (typeof document === 'undefined' || _timer || !isDue()) return;
    var tries = 0;
    (function wait() {
      _timer = setTimeout(function () {
        _timer = null;
        if (!isDue()) return;
        if (screenIsFree()) { show(); return; }
        if (++tries < 20) wait();
      }, tries ? 3000 : 2500);
    })();
  }

  function show() {
    // Saved before it appears, so closing the app here also counts as an answer.
    set(KEY, 'done');
    var m = byId(MODAL);
    if (!m) {
      m = document.createElement('div');
      m.id = MODAL;
      m.className = 'modal-overlay ari-overlay';
      m.setAttribute('role', 'dialog');
      m.setAttribute('aria-labelledby', 'ari-title');
      document.body.appendChild(m);
    }
    m.innerHTML = '<div class="modal-content ari-screen"><div class="ari-main">' +
      '<h2 id="ari-title">' + L('Να καταγράφονται αυτόματα οι πληρωμές με κάρτα;', 'Record your card payments automatically?') + '</h2>' +
      '<p class="ari-off">' + L('Είναι κλειστό. Ξεκινά μόνο αν το ενεργοποιήσεις εσύ.', 'It is off. It starts only if you turn it on.') + '</p>' +
      '<div class="ari-card"><span class="ari-ic ari-bank"><i class="fa-solid fa-building-columns"></i></span><div><b>' + L('Ειδοποίηση τράπεζας', 'Bank notification') + '</b><small>' + L('Αγορά 18,40 € · Σκλαβενίτης', 'Purchase €18.40 · Sklavenitis') + '</small></div></div>' +
      '<div class="ari-arrow"><i class="fa-solid fa-arrow-down"></i></div>' +
      '<div class="ari-card ari-ok"><span class="ari-ic"><i class="fa-solid fa-check"></i></span><div><b>' + L('Καταγράφηκε αυτόματα', 'Recorded automatically') + '</b><small>' + L('Σούπερ μάρκετ · 18,40 €', 'Groceries · €18.40') + '</small></div></div>' +
      '<p class="ari-lock"><i class="fa-solid fa-lock"></i> ' + L('Διαβάζει μόνο ειδοποιήσεις τραπεζών. Δεν ζητά κωδικούς.', 'It reads only bank notifications. It never asks for passwords.') + '</p></div>' +
      '<div class="ari-actions"><button type="button" class="ari-btn" onclick="AutoRecordIntro.enable()">' + L('Ενεργοποίηση', 'Turn on') + '</button>' +
      '<button type="button" class="ari-btn ari-line" onclick="AutoRecordIntro.remindLater()">' + L('Υπενθύμιση αργότερα', 'Remind me later') + '</button>' +
      '<button type="button" class="ari-btn ari-plain" onclick="AutoRecordIntro.dismiss()">' + L('Όχι τώρα', 'Not now') + '</button></div></div>';
    if (typeof W().openModal === 'function') W().openModal(MODAL); else m.classList.add('active');
    refreshCards();
  }

  function close() {
    if (typeof W().closeModal === 'function') W().closeModal(MODAL, { userInitiated: true });
    else { var m = byId(MODAL); if (m) m.classList.remove('active'); }
  }
  function refreshCards() {
    var gp = W().GrowthPrompts;
    if (gp && typeof gp.render === 'function') gp.render();
  }
  function enable() {
    set(KEY, 'done');
    close();
    setTimeout(function () {
      var gp = W().GrowthPrompts;
      if (gp && typeof gp.arGrant === 'function') gp.arGrant();
      else if (typeof W().toggleBankNotifications === 'function') W().toggleBankNotifications(true);
    }, 250);
  }
  function remindLater() {
    set(KEY, 'later:' + (Date.now() + REMIND_AFTER));
    close();
    if (typeof W().showSyncToast === 'function') W().showSyncToast(L('Θα σου το θυμίσουμε σε 7 μέρες', 'We will remind you in 7 days'), 2500);
  }
  function dismiss() { set(KEY, 'done'); close(); }

  // ------------------------------------------------------------ row and page
  function setText(id, text) { var el = byId(id); if (el) el.textContent = text; }

  function paint(granted) {
    var on = isOn();
    var missing = on && granted === false;
    var name = on ? L('Ενεργή', 'On') : L('Κλειστή', 'Off');
    setText('hub-auto-record-state', missing ? L('Λείπει η άδεια ειδοποιήσεων', 'Notification access missing')
      : (on ? name : L('Κλειστή · δες πώς δουλεύει', 'Off · see how it works')));
    var row = byId('hub-auto-record-state');
    if (row) row.style.color = missing ? '#f59e0b' : (on ? '#4ade80' : 'var(--text-secondary)');
    setText('settings-auto-record-link-state', name);
    setText('ar-page-state', name);
    setText('ar-page-state-sub', missing
      ? L('Δεν καταγράφεται τίποτα μέχρι να δώσεις άδεια', 'Nothing is recorded until you allow access')
      : (on ? L('Οι πληρωμές με κάρτα καταγράφονται αυτόματα', 'Card payments are recorded automatically')
        : L('Δεν καταγράφεται τίποτα', 'Nothing is recorded')));
    var toggle = byId('settings-bank-notifications-toggle');
    if (toggle) toggle.checked = on;
    // While it is on, the counter under the switch says the same thing.
    var free = byId('ar-page-free');
    if (free) {
      free.style.display = on ? 'none' : '';
      free.innerHTML = '<b>' + L('Δωρεάν', 'Free') + '</b> ' + L(FREE + ' καταγραφές τον μήνα για όλο το σπίτι. Μετά, κάθε πληρωμή μπαίνει με ένα πάτημα. Με PRO χωρίς όριο.',
        FREE + ' recordings a month for the whole household. After that, each payment is added with one tap. No limit with PRO.');
    }
  }

  /** State in Περισσότερα, Ειδοποιήσεις and the page; only where it can work. */
  function refresh() {
    if (typeof document === 'undefined') return Promise.resolve();
    var p = plugin();
    ['hub-row-auto-record', 'settings-auto-record-link'].forEach(function (id) {
      var el = byId(id);
      if (el) el.style.display = p ? 'flex' : 'none';
    });
    if (!p) return Promise.resolve();
    if (!isOn()) { paint(null); return Promise.resolve(); }
    return Promise.resolve(p.isNotificationAccessGranted()).then(function (r) { paint(r ? !!r.granted : null); }, function () { paint(null); });
  }

  if (typeof window !== 'undefined' && typeof document !== 'undefined' && !(typeof module === 'object' && module.exports)) {
    window.onSubscreenShow_autorecord = function () {
      var s = window.BankNotificationService;
      // Also refreshes the texts of this page.
      if (s && typeof s.refreshBankNotificationStatus === 'function') s.refreshBankNotificationStatus();
      else refresh();
    };
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', refresh);
    else refresh();
    document.addEventListener('visibilitychange', function () { if (!document.hidden) { refresh(); schedule(); } });
  }

  return {
    schedule: schedule, refresh: refresh, enable: enable, remindLater: remindLater, dismiss: dismiss,
    // for tests
    _isDue: isDue, _show: show, KEY: KEY
  };
});
