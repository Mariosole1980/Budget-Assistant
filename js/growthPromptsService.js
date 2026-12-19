/**
 * growthPromptsService.js
 *
 * One small card at the top of the Κινήσεις list (#growth-prompt-slot), at most
 * one at a time, in this order:
 *   1. "Η αυτόματη καταγραφή σταμάτησε": auto-record is on but Android dropped
 *      the listener (checked twice, 6 s apart) or took the access away.
 *   2. First-day card (Android, signed in): turn on auto-record in two steps,
 *      notification access and no battery limit.
 *      A person who just recorded their first transaction gets the next-steps
 *      card instead, with this as one of its steps.
 *   3. "Ήξερες ότι…;": one tip a week about a tool the person has never opened,
 *      after the first 7 days or 20 transactions. Each tip is shown during one
 *      visit only (a day at most) and never comes back; none in the live demo.
 * Also the one-time sheet when the first payment is recorded by itself.
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory();
  } else {
    root.GrowthPrompts = factory();
  }
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  var DAY = 86400000;
  var K = {
    firstSeen: 'ba_first_seen_at',
    arDismissed: 'ar_onboard_dismissed',
    arStarted: 'ar_onboard_started',
    arBattery: 'ar_battery_done',
    arFirstShown: 'ar_first_recorded_shown',
    arAccessSeen: 'ar_access_seen',
    arIntro: 'ar_intro',
    startSteps: 'ba_start_steps',
    tipCurrent: 'ba_tip_current',
    tipLastAt: 'ba_tip_last_at',
    tipUsed: 'ba_tip_used_',
    tipDismissed: 'ba_tip_dismissed_'
  };

  // ------------------------------------------------------------ helpers
  function ls() { try { return typeof localStorage !== 'undefined' ? localStorage : null; } catch (e) { return null; } }
  function get(k) { var s = ls(); try { return s ? s.getItem(k) : null; } catch (e) { return null; } }
  function set(k, v) { var s = ls(); try { if (s) s.setItem(k, String(v)); } catch (e) {} }
  function W() { return typeof window !== 'undefined' ? window : {}; }
  function S() { var w = W(); return w.state || (typeof state !== 'undefined' ? state : {}) || {}; } // eslint-disable-line no-undef
  function isEl() { var st = S(); return (st.lang || 'el') !== 'en'; }
  function L(el, en) { return isEl() ? el : en; }
  function now() { return Date.now(); }

  function isNativeAndroid() {
    var c = W().Capacitor;
    return !!(c && typeof c.isNativePlatform === 'function' && c.isNativePlatform() && c.getPlatform && c.getPlatform() === 'android');
  }
  function plugin() {
    var c = W().Capacitor;
    var p = c && c.Plugins && c.Plugins.BankNotification;
    return p && typeof p.configureIngest === 'function' && typeof p.getIngestStatus === 'function' &&
      typeof p.isNotificationAccessGranted === 'function' ? p : null;
  }
  function signedIn() { var st = S(); return !!(st.currentUser && st.currentUser.id); }
  function autoRecordOn() { return get('bank_notifications_reader_enabled') === 'true'; }

  // ------------------------------------------------------------ tips
  // used(): true when the person clearly already uses the tool (no tip then).
  var TIPS = [
    { id: 'recurring', icon: 'fa-rotate', fn: 'openSubscriptionsHubModal',
      el: 'Τα πάγια (ενοίκιο, λογαριασμοί, συνδρομές) τα βάζεις μία φορά στα <b>Επαναλαμβανόμενα</b> και καταγράφονται αυτόματα κάθε μήνα.',
      en: 'Add your fixed bills (rent, utilities, subscriptions) once in <b>Recurring</b> and they are recorded every month by themselves.',
      used: function (st) { return (st.recurringTemplates || st.recurring || []).length > 0; } },
    { id: 'cashflow', icon: 'fa-calendar-days', fn: 'openCashFlowCalendarModal',
      el: 'Στο <b>Ημερολόγιο Cash Flow</b> βλέπεις ποιες μέρες του μήνα μπαίνουν και βγαίνουν λεφτά, μαζί με τα πάγια που έρχονται.',
      en: 'The <b>Cash Flow calendar</b> shows which days of the month money comes in and goes out, with the bills still to come.' },
    { id: 'advisor', icon: 'fa-comments', fn: 'openAdvisorChat',
      el: 'Ρώτα τον <b>Βοηθό</b> κάτι σαν «πόσα έδωσα στο σούπερ μάρκετ τον προηγούμενο μήνα;» και απαντά από τις κινήσεις σου.',
      en: 'Ask the <b>Assistant</b> something like "how much did I spend at the supermarket last month?" and it answers from your transactions.' },
    { id: 'family', icon: 'fa-users', fn: 'openSettingsSubscreen', args: ['family', 'settings_family_title'],
      el: 'Μοιράζεσαι έξοδα; Στην <b>Οικογένεια</b> καλείς τον/τη σύντροφό σου και βλέπετε μαζί το κοινό ταμείο.',
      en: 'Sharing expenses? In <b>Family</b> you invite your partner and see the shared budget together.',
      used: function (st) { return !!(st.userProfile && st.userProfile.family_id); } },
    { id: 'accounts', icon: 'fa-wallet', fn: 'openSettingsAccountManager',
      el: 'Βάλε κάρτες και μετρητά χωριστά στα <b>Πορτοφόλια</b>, για να βλέπεις πόσα έχουν μείνει στο καθένα.',
      en: 'Keep cards and cash apart in <b>Wallets</b> to see what is left in each one.',
      used: function (st) { return (st.accounts || []).length > 1; } },
    { id: 'notes', icon: 'fa-note-sticky', fn: 'openNotesManager',
      el: 'Λίστα για τα ψώνια ή κάτι να θυμηθείς; Υπάρχει <b>Σημειωματάριο</b> με checklists στα Περισσότερα.',
      en: 'A shopping list or something to remember? There is a <b>Notebook</b> with checklists under More.',
      used: function (st) { return (st.notes || []).length > 0; } }
  ];

  function tipUsed(t, st) {
    if (get(K.tipUsed + t.id) === '1' || get(K.tipDismissed + t.id) === '1') return true;
    try { return !!(t.used && t.used(st)); } catch (e) { return false; }
  }

  function txCount(st) { return (st.transactions || []).length; }

  var _visitTip = null; // the tip of this visit; gone at the next start

  /** The tip to show now, or null. Pure apart from storage. */
  function pickTip(st, t) {
    t = t || now();
    if (W().__baDemo) return null;
    var first = Number(get(K.firstSeen)) || t;
    if (t - first < 7 * DAY && txCount(st) < 20) return null;
    var cur = get(K.tipCurrent);
    if (cur) {
      var c = TIPS.filter(function (x) { return x.id === cur; })[0];
      if (c && _visitTip === c.id && t - (Number(get(K.tipLastAt)) || 0) < DAY) return get(K.tipUsed + c.id) === '1' ? null : c;
      // Shown on an earlier visit: it had its turn, whether tapped or not.
      set(K.tipDismissed + cur, '1');
      closeTip();
      return null;
    }
    var last = Number(get(K.tipLastAt)) || 0;
    if (t - last < 7 * DAY) return null;
    var next = TIPS.filter(function (x) { return !tipUsed(x, st) && typeof W()[x.fn] === 'function'; })[0] || null;
    if (next) { _visitTip = next.id; set(K.tipCurrent, next.id); set(K.tipLastAt, t); }
    return next;
  }

  function closeTip() { var s = ls(); if (s) try { s.removeItem(K.tipCurrent); } catch (e) {} set(K.tipLastAt, now()); }
  function tipShow(id) {
    var t = TIPS.filter(function (x) { return x.id === id; })[0];
    set(K.tipUsed + id, '1');
    closeTip();
    render();
    if (t && typeof W()[t.fn] === 'function') W()[t.fn].apply(W(), t.args || []);
  }
  function tipLater() { if (_visitTip) set(K.tipDismissed + _visitTip, '1'); closeTip(); render(); }
  function tipNever(id) { set(K.tipDismissed + id, '1'); closeTip(); render(); }

  /** Opening a tool by any route counts as knowing it: no tip about it. */
  function watchTools() {
    var w = W();
    TIPS.forEach(function (t) {
      var orig = w[t.fn];
      if (typeof orig !== 'function' || orig.__growthWatched) return;
      var wrapped = function () {
        if (!t.args || arguments[0] === t.args[0]) set(K.tipUsed + t.id, '1');
        return orig.apply(this, arguments);
      };
      wrapped.__growthWatched = true;
      w[t.fn] = wrapped;
    });
  }

  // ------------------------------------------------------------ auto-record state
  var _ar = { granted: null, connected: null, confirmedStopped: false, checking: false };

  function refreshAutoRecordState() {
    var p = plugin();
    if (!p || !isNativeAndroid()) return Promise.resolve(_ar);
    return Promise.all([
      Promise.resolve(p.isNotificationAccessGranted()).catch(function () { return null; }),
      Promise.resolve(p.getIngestStatus()).catch(function () { return null; })
    ]).then(function (r) {
      _ar.granted = r[0] ? !!r[0].granted : null;
      if (_ar.granted) set(K.arAccessSeen, '1');
      _ar.connected = r[1] && typeof r[1].listenerConnected === 'boolean' ? r[1].listenerConnected : null;
      if (_ar.connected !== false) _ar.confirmedStopped = false;
      // A listener that is just binding reports "disconnected" for a moment:
      // only call it stopped when a second look, 6 s later, agrees.
      if (autoRecordOn() && _ar.granted && _ar.connected === false && !_ar.confirmedStopped && !_ar.checking) {
        _ar.checking = true;
        setTimeout(function () {
          Promise.resolve(p.getIngestStatus()).catch(function () { return null; }).then(function (s2) {
            _ar.checking = false;
            _ar.confirmedStopped = !!(s2 && s2.listenerConnected === false);
            render();
          });
        }, 6000);
      }
      return _ar;
    });
  }

  /** Which auto-record card to show: 'stopped' | 'no_access' | 'onboard' | null. */
  function autoRecordCard(ar) {
    if (!isNativeAndroid() || !plugin() || !signedIn()) return null;
    var on = autoRecordOn();
    // Access taken away after it once worked (not: never given yet).
    if (on && ar.granted === false && get(K.arAccessSeen) === '1') return 'no_access';
    if (on && ar.granted && ar.confirmedStopped) return 'stopped';
    if (get(K.arDismissed) === '1') return null;
    var step1 = on && ar.granted === true;
    // Already answered on the one-time screen (js/autoRecordIntro.js): do not ask again.
    if (!on && get(K.arIntro)) return null;
    if (!step1) return on && ar.granted == null ? null : 'onboard';
    // Step 1 done: keep the card for step 2 only if it was started from the card.
    return get(K.arStarted) === '1' && get(K.arBattery) !== '1' ? 'onboard' : null;
  }

  function stepRow(n, done, label, btn) {
    return '<div class="gp-step' + (done ? ' is-done' : '') + '"><span class="gp-n">' + (done ? '<i class="fa-solid fa-check"></i>' : n) + '</span>' +
      '<span class="gp-step-t">' + label + '</span>' + (done ? '' : btn) + '</div>';
  }

  function onboardHtml(ar) {
    var step1 = autoRecordOn() && ar.granted === true;
    var step2 = get(K.arBattery) === '1';
    return '<div class="gp-card gp-green"><div class="gp-top"><div class="gp-ic"><i class="fa-solid fa-bolt"></i></div>' +
      '<div class="gp-txt"><b>' + L('Γράψε τις πληρωμές σου αυτόματα', 'Record your payments automatically') + '</b><span>' +
      L('Δωρεάν. Κάθε πληρωμή με κάρτα καταγράφεται αυτόματα από την ειδοποίηση της τράπεζας.', 'Free. Every card payment is recorded automatically from your bank\'s notification.') + '</span></div></div>' +
      '<div class="gp-steps">' +
      stepRow(1, step1, L('Άδεια ειδοποιήσεων', 'Notification access'),
        '<button type="button" class="gp-btn" onclick="GrowthPrompts.arGrant()">' + L('Δώσε άδεια', 'Allow') + '</button>') +
      stepRow(2, step2, L('Μπαταρία χωρίς περιορισμό', 'No battery limit'),
        '<button type="button" class="gp-btn gp-btn-ghost" onclick="GrowthPrompts.arBattery()">' + L('Ρύθμισε', 'Set up') + '</button>') +
      '</div><button type="button" class="gp-later" onclick="GrowthPrompts.arDismiss()">' + L('Όχι τώρα', 'Not now') + '</button></div>';
  }

  // ------------------------------------------------------------ next steps (new users)
  function ownTransactions(st) {
    return (st.transactions || []).filter(function (t) { return t && !t.is_demo && String(t.id || '').indexOf('demo_') !== 0; });
  }

  /** The steps a new person has left, or null when the card has no place. */
  function startSteps(ar, st) {
    if (get(K.startSteps) !== '1' || W().__baDemo || !ownTransactions(st).length) return null;
    var steps = [];
    if (isNativeAndroid() && plugin() && signedIn() && (autoRecordOn() || !get(K.arIntro))) {
      var granted = autoRecordOn() && ar.granted === true;
      steps.push({ id: 'auto', done: granted && get(K.arBattery) === '1', battery: granted });
    }
    var month = new Date().toISOString().slice(0, 7);
    steps.push({ id: 'limit', done: !!get('ba_quick_start_profile') || ownTransactions(st).some(function (t) {
      return t.type === 'income' && String(t.date || '').slice(0, 7) === month;
    }) });
    if (!steps.some(function (s) { return !s.done; })) { set(K.startSteps, 'done'); return null; }
    return steps;
  }

  function startStepsHtml(steps) {
    var left = steps.filter(function (s) { return !s.done; }).length;
    var rows = steps.map(function (s, i) {
      if (s.id === 'auto') {
        return stepRow(i + 2, s.done, s.battery && !s.done ? L('Μπαταρία χωρίς περιορισμό', 'No battery limit') : L('Οι πληρωμές με κάρτα να καταγράφονται αυτόματα', 'Record card payments automatically'),
          s.battery
            ? '<button type="button" class="gp-btn" onclick="GrowthPrompts.arBattery()">' + L('Ρύθμισε', 'Set up') + '</button>'
            : '<button type="button" class="gp-btn" onclick="GrowthPrompts.arGrant()">' + L('Άνοιξε', 'Turn on') + '</button>');
      }
      return stepRow(i + 2, s.done, L('Πόσα μπορώ να ξοδεύω τη μέρα', 'How much I can spend a day'),
        '<button type="button" class="gp-btn gp-btn-ghost" onclick="openQuickStartModal(1)">' + L('Δες', 'See') + '</button>');
    }).join('');
    return '<div class="gp-card gp-green"><div class="gp-top"><div class="gp-ic"><i class="fa-solid fa-flag-checkered"></i></div>' +
      '<div class="gp-txt"><b>' + L('Έγινε η αρχή!', 'You\'re off!') + '</b><span>' +
      (left === 1 ? L('Ένα βήμα ακόμη, όποτε θέλεις.', 'One more step, whenever you like.') : L('Δύο βήματα ακόμη, όποτε θέλεις.', 'Two more steps, whenever you like.')) + '</span></div></div>' +
      '<div class="gp-steps">' + stepRow(1, true, L('Πρώτη κίνηση', 'First transaction'), '') + rows +
      '</div><button type="button" class="gp-later" onclick="GrowthPrompts.startDismiss()">' + L('Όχι τώρα', 'Not now') + '</button></div>';
  }
  function startDismiss() { set(K.startSteps, 'done'); arDismiss(); }

  function stoppedHtml(kind) {
    var noAccess = kind === 'no_access';
    return '<div class="gp-card gp-amber gp-row"><i class="fa-solid fa-triangle-exclamation gp-warn-ic"></i>' +
      '<div class="gp-txt"><b>' + L('Η αυτόματη καταγραφή σταμάτησε', 'Automatic recording stopped') + '</b><span>' +
      (noAccess
        ? L('Χάθηκε η άδεια ειδοποιήσεων της εφαρμογής.', 'The app lost its notification access.')
        : L('Το Android την έκλεισε για να γλιτώσει μπαταρία.', 'Android closed it to save battery.')) + '</span></div>' +
      '<button type="button" class="gp-btn gp-btn-amber" onclick="GrowthPrompts.' + (noAccess ? 'arGrant' : 'arReconnect') + '()">' +
      (noAccess ? L('Δώσε άδεια', 'Allow') : L('Επανασύνδεση', 'Reconnect')) + '</button></div>';
  }

  function tipHtml(t) {
    return '<div class="gp-card gp-indigo"><div class="gp-tip-h"><span><i class="fa-regular fa-lightbulb"></i> ' + L('Ήξερες ότι…;', 'Did you know?') + '</span>' +
      '<button type="button" class="gp-x" aria-label="' + L('Να μην ξαναεμφανιστεί', 'Don\'t show again') + '" onclick="GrowthPrompts.tipNever(\'' + t.id + '\')">&times;</button></div>' +
      '<div class="gp-tip-t">' + (isEl() ? t.el : t.en) + '</div>' +
      '<div class="gp-tip-a"><button type="button" class="gp-btn gp-btn-indigo" onclick="GrowthPrompts.tipShow(\'' + t.id + '\')">' + L('Δείξε μου', 'Show me') + '</button>' +
      '<button type="button" class="gp-later" onclick="GrowthPrompts.tipLater()">' + L('Άλλη φορά', 'Later') + '</button></div></div>';
  }

  // ------------------------------------------------------------ render
  function render() {
    if (typeof document === 'undefined') return;
    var slot = document.getElementById('growth-prompt-slot');
    if (!slot) return;
    var html = '';
    var card = autoRecordCard(_ar);
    if (card === 'stopped' || card === 'no_access') html = stoppedHtml(card);
    else {
      var steps = startSteps(_ar, S());
      if (steps) html = startStepsHtml(steps);
      else if (card === 'onboard') html = onboardHtml(_ar);
      else {
        var t = pickTip(S());
        if (t) html = tipHtml(t);
      }
    }
    if (slot._html === html) return;
    slot._html = html;
    slot.innerHTML = html;
    slot.hidden = !html;
  }

  function refresh() { return refreshAutoRecordState().then(render, render); }

  // ------------------------------------------------------------ actions
  function arGrant() {
    set(K.arStarted, '1');
    var toggle = document.querySelector('input[onchange^="toggleBankNotifications"]');
    if (toggle) toggle.checked = true;
    if (typeof W().toggleBankNotifications === 'function') W().toggleBankNotifications(true);
    else {
      var p = plugin();
      if (p && typeof p.requestNotificationAccess === 'function') p.requestNotificationAccess();
    }
  }
  function arBattery() {
    set(K.arBattery, '1');
    var p = plugin();
    if (p && typeof p.openBatterySettings === 'function') Promise.resolve(p.openBatterySettings()).catch(function () {});
    render();
  }
  function arDismiss() { set(K.arDismissed, '1'); render(); }
  function arReconnect() {
    var p = plugin();
    if (p && typeof p.reconnectListener === 'function') Promise.resolve(p.reconnectListener()).catch(function () {});
    _ar.confirmedStopped = false;
    render();
    if (typeof W().showSyncToast === 'function') W().showSyncToast(L('Επανασύνδεση…', 'Reconnecting…'), 2000);
    setTimeout(refresh, 4000);
  }

  // ------------------------------------------------------------ first recorded payment
  /** Returns true when the one-time sheet was shown (then no toast is needed). */
  function maybeShowFirstRecorded(tx) {
    if (!tx || tx.undone || tx.splitChanged || get(K.arFirstShown) === '1') return false;
    if (typeof document === 'undefined') return false;
    set(K.arFirstShown, '1');
    var amount = Math.abs(Number(tx.amount) || 0).toFixed(2).replace('.', ',');
    var income = tx.type === 'income';
    var esc = function (s) { return String(s || '').replace(/[&<>"]/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]; }); };
    var m = document.getElementById('first-recorded-modal');
    if (!m) {
      m = document.createElement('div');
      m.id = 'first-recorded-modal';
      m.className = 'modal-overlay';
      m.style.zIndex = '13000';
      document.body.appendChild(m);
      m.addEventListener('click', function (e) { if (e.target === m) closeFirst(); });
    }
    m.innerHTML = '<div class="modal-content gp-sheet"><div class="gp-done-ic"><i class="fa-solid fa-circle-check"></i></div>' +
      '<h3>' + L('Η πρώτη πληρωμή καταγράφηκε αυτόματα', 'Your first payment was recorded automatically') + '</h3>' +
      '<p>' + L('Από εδώ και πέρα δεν χρειάζεται να πληκτρολογείς τις αγορές με κάρτα.', 'From now on you don\'t need to type in card purchases.') + '</p>' +
      '<div class="gp-tx"><div class="gp-tx-t"><b>' + esc(tx.note || tx.category || '') + '</b><span>' + esc(tx.category || '') + (tx.account_from ? ' · ' + esc(tx.account_from) : '') + '</span></div>' +
      '<b class="' + (income ? 'gp-inc' : 'gp-exp') + '">' + (income ? '+' : '−') + amount + ' €</b></div>' +
      '<div class="gp-sheet-a"><button type="button" class="gp-btn gp-btn-ghost" onclick="GrowthPrompts.firstEdit(\'' + esc(tx.id) + '\')">' + L('Διόρθωση', 'Edit') + '</button>' +
      '<button type="button" class="gp-btn" onclick="GrowthPrompts.closeFirst()">' + L('Τέλεια', 'Great') + '</button></div></div>';
    if (typeof W().openModal === 'function') W().openModal('first-recorded-modal'); else m.style.display = 'flex';
    return true;
  }
  function closeFirst() {
    if (typeof W().closeModal === 'function') W().closeModal('first-recorded-modal');
    else { var m = document.getElementById('first-recorded-modal'); if (m) m.style.display = 'none'; }
  }
  function firstEdit(id) {
    closeFirst();
    var tries = 0;
    (function open() {
      var tx = (S().transactions || []).filter(function (t) { return t && t.id === id; })[0];
      if (tx && typeof W().openEditTransactionModal === 'function') { W().openEditTransactionModal(tx, { instant: true }); return; }
      if (++tries < 10) setTimeout(open, 500); // the list is still refreshing
    })();
  }

  // ------------------------------------------------------------ init
  function init() {
    if (!get(K.firstSeen)) set(K.firstSeen, now());
    watchTools();
    refresh();
    if (typeof document !== 'undefined' && document.addEventListener) {
      document.addEventListener('visibilitychange', function () { if (!document.hidden) refresh(); });
    }
    // Transactions load after start-up; tips depend on how many there are.
    setTimeout(render, 4000);
  }

  if (typeof window !== 'undefined' && typeof document !== 'undefined' && !(typeof module === 'object' && module.exports)) {
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', function () { setTimeout(init, 1500); });
    else setTimeout(init, 1500);
  }

  return {
    init: init, render: render, refresh: refresh,
    arGrant: arGrant, arBattery: arBattery, arDismiss: arDismiss, arReconnect: arReconnect,
    startDismiss: startDismiss,
    tipShow: tipShow, tipLater: tipLater, tipNever: tipNever,
    maybeShowFirstRecorded: maybeShowFirstRecorded, closeFirst: closeFirst, firstEdit: firstEdit,
    // for tests
    _pickTip: pickTip, _startSteps: startSteps, _newVisit: function () { _visitTip = null; }, _autoRecordCard: autoRecordCard, _ar: _ar, TIPS: TIPS, KEYS: K
  };
});
