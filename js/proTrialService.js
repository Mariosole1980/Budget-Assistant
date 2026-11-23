/**
 * ProTrialService — the 7-day PRO trial (once per household, no card).
 *
 * - Nudge card in Transactions after the 10th manual entry of the month.
 * - Trial sheet ("7 μέρες PRO, δωρεάν") and start through /api/pro-trial.
 * - Reminder the day before it ends (and once right after it ended), with how
 *   many transactions were recorded automatically during the trial.
 * - PRO card in the "More" tab.
 *
 * Entitlement itself lives in premiumEntitlementService (getProTrialInfo,
 * hasPurchasedPro, isPremium = purchased || trial).
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory();
  } else {
    root.ProTrialService = factory();
  }
}(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  var NUDGE_AFTER = 10;
  var SECONDS_SAVED_PER_TX = 30;

  function S() { return (typeof state !== 'undefined' ? state : (typeof window !== 'undefined' ? window.state : null)) || {}; }
  function isEl() { return (S().lang || 'el') === 'el'; }
  function L(el, en) { return isEl() ? el : en; }
  function esc(v) {
    return String(v == null ? '' : v).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }
  function g(name) { return typeof window !== 'undefined' ? window[name] : undefined; }
  function price() { var p = g('PremiumService'); return (p && p.PRICE_EUR) || 14.99; }
  function euro(n) { return Number(n).toFixed(2).replace('.', ',') + ' €'; }
  function store(k, v) { try { if (v === undefined) return localStorage.getItem(k); localStorage.setItem(k, v); } catch (e) { } return null; }
  function isNativeAndroid() {
    var c = typeof window !== 'undefined' && window.Capacitor;
    return !!(c && typeof c.isNativePlatform === 'function' && c.isNativePlatform() &&
      (typeof c.getPlatform !== 'function' || c.getPlatform() === 'android'));
  }

  function info(now) {
    var fn = g('getProTrialInfo');
    return typeof fn === 'function' ? fn(now) : { active: false, used: true, eligible: false, signedIn: false };
  }
  function purchased() {
    var fn = g('hasPurchasedPro');
    if (typeof fn === 'function') return !!fn();
    var p = g('isPremium');
    return typeof p === 'function' ? !!p() : false;
  }

  function ymd(d) {
    return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
  }
  function monthKey(d) { d = d || new Date(); return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0'); }

  function isDemo(t) { return !!(t && (t.is_demo || (t.id && String(t.id).indexOf('demo_') === 0))); }
  function isAuto(t) { return !!(t && t.bank_transaction_id); }
  function isRecurring(t) { return !!(t && (t.templateId || t.recurring_template_id || t.recurring_id || t.template_id || t.is_recurring_instance)); }

  /** Transactions this user typed by hand in the given month (no bank, no recurring, no demo). */
  function countManualThisMonth(transactions, now, userId) {
    var key = monthKey(now || new Date());
    return (transactions || []).filter(function (t) {
      if (!t || isDemo(t) || isAuto(t) || isRecurring(t)) return false;
      if (t.status && t.status !== 'active') return false;
      if (userId && t.user_id && t.user_id !== userId) return false;
      return String(t.date || '').slice(0, 7) === key;
    }).length;
  }

  /** Transactions recorded from bank notifications since the trial started. */
  function autoRecordedSince(transactions, startedAt) {
    var from = startedAt ? ymd(new Date(startedAt)) : '0000-00-00';
    return (transactions || []).filter(function (t) {
      return isAuto(t) && !isDemo(t) && (!t.status || t.status === 'active') && String(t.date || '') >= from;
    }).sort(function (a, b) { return String(b.date).localeCompare(String(a.date)); });
  }

  function shouldShowNudge(now) {
    var st = S();
    if (purchased()) return false;
    var i = info(now);
    if (i.active || i.used) return false;
    if (store('pro_nudge_dismissed_' + monthKey(now ? new Date(now) : new Date())) === '1') return false;
    var uid = st.currentUser && st.currentUser.id;
    return countManualThisMonth(st.transactions, now ? new Date(now) : new Date(), uid) >= NUDGE_AFTER;
  }

  // ---------------------------------------------------------------- nudge
  function renderNudge() {
    if (typeof document === 'undefined') return;
    var slot = document.getElementById('pro-trial-nudge-slot');
    if (!slot) return;
    if (!shouldShowNudge()) { slot.innerHTML = ''; slot.hidden = true; return; }
    var uid = S().currentUser && S().currentUser.id;
    var n = countManualThisMonth(S().transactions, new Date(), uid);
    slot.hidden = false;
    slot.innerHTML = '<div class="ptr-nudge" role="region">' +
      '<div class="ptr-nudge-top"><div class="ptr-nudge-ic">✨</div><div class="ptr-nudge-txt"><b>' + L('Κουράστηκες να τα γράφεις;', 'Tired of typing them in?') + '</b>' +
      '<span>' + L('Έγραψες ' + n + ' κινήσεις με το χέρι αυτόν τον μήνα. Με PRO οι πληρωμές με κάρτα γράφονται μόνες τους.',
        'You typed ' + n + ' transactions by hand this month. With PRO, card payments record themselves.') + '</span></div>' +
      '<button type="button" class="ptr-x" aria-label="' + L('Κλείσιμο', 'Close') + '" onclick="ProTrialService.dismissNudge()">&times;</button></div>' +
      '<button type="button" class="ptr-btn ptr-gold ptr-sm" onclick="ProTrialService.openSheet(\'nudge\')">' + L('Δοκίμασε 7 μέρες δωρεάν', 'Try 7 days free') + '</button>' +
      '</div>';
  }

  function dismissNudge() {
    store('pro_nudge_dismissed_' + monthKey(), '1');
    renderNudge();
  }

  // ---------------------------------------------------------------- sheets
  function closeSheet() {
    var m = typeof document !== 'undefined' && document.getElementById('pro-trial-sheet');
    if (m) m.remove();
  }

  function showSheet(inner) {
    closeSheet();
    var m = document.createElement('div');
    m.id = 'pro-trial-sheet';
    m.className = 'ptr-overlay';
    m.innerHTML = '<div class="ptr-sheet" role="dialog" aria-modal="true"><div class="ptr-grab"></div>' + inner + '</div>';
    m.addEventListener('click', function (e) { if (e.target === m) closeSheet(); });
    document.body.appendChild(m);
  }

  function feat(icon, cls, title, desc) {
    return '<div class="ptr-feat"><div class="ptr-fi ' + cls + '"><i class="fa-solid ' + icon + '"></i></div><div><b>' + title + '</b><small>' + desc + '</small></div></div>';
  }

  function openSheet(source) {
    if (typeof document === 'undefined') return;
    var i = info();
    if (purchased()) { if (typeof g('openPremiumModal') === 'function') g('openPremiumModal')(); return; }
    if (i.active) { openReminder(true); return; }
    var lim = (g('PremiumService') && g('PremiumService').aiLimitsForTier) ? g('PremiumService').aiLimitsForTier('pro') : { coach: 20, receipts: 20 };
    var autoDesc = isNativeAndroid() || !(typeof window !== 'undefined' && window.Capacitor)
      ? L('Οι πληρωμές με κάρτα μπαίνουν μόνες τους από την ειδοποίηση της τράπεζας', 'Card payments come in by themselves from your bank\'s notification')
      : L('Στην εφαρμογή Android, οι πληρωμές με κάρτα μπαίνουν μόνες τους', 'In the Android app, card payments come in by themselves');
    var cta;
    if (!i.eligible && i.used) {
      cta = '<div class="ptr-note">' + L('Η δωρεάν δοκιμή έχει ήδη χρησιμοποιηθεί σε αυτό το νοικοκυριό.', 'The free trial has already been used in this household.') + '</div>' +
        '<button type="button" class="ptr-btn ptr-gold" onclick="ProTrialService.buy()">' + L('Αγορά PRO · ', 'Get PRO · ') + euro(price()) + '</button>';
    } else if (!i.signedIn) {
      cta = '<button type="button" class="ptr-btn ptr-gold" onclick="ProTrialService.signInForTrial()">' + L('Σύνδεσου για να ξεκινήσεις', 'Sign in to start') + '</button>' +
        '<div class="ptr-foot">' + L('Η δοκιμή χρειάζεται λογαριασμό, ώστε να ισχύει σε όλες τις συσκευές του σπιτιού.', 'The trial needs an account so it works on every device in the household.') + '</div>';
    } else {
      cta = '<button type="button" class="ptr-btn ptr-gold" id="ptr-start-btn" onclick="ProTrialService.start()">' + L('Ξεκίνα τη δωρεάν δοκιμή', 'Start the free trial') + '</button>';
    }
    showSheet(
      '<div class="ptr-center"><span class="ptr-pill ptr-pill-gold">⭐ PRO</span>' +
      '<h3>' + L('7 μέρες PRO, δωρεάν', '7 days of PRO, free') + '</h3>' +
      '<p class="ptr-sub">' + L('Χωρίς κάρτα. Δεν χρεώνεσαι αυτόματα.', 'No card. You are never charged automatically.') + '</p></div>' +
      '<div class="ptr-feats">' +
      feat('fa-bolt', 'ptr-green', L('Αυτόματη καταγραφή', 'Automatic recording'), autoDesc) +
      feat('fa-shield-halved', 'ptr-sky', L('Ανάλυση ημερήσιου ορίου', 'Daily allowance analysis'), L('Πού πάνε τα λεφτά και πόσα σου μένουν ως την πληρωμή', 'Where the money goes and what is left until payday')) +
      feat('fa-scale-balanced', 'ptr-pink', L('Ποιος χρωστάει', 'Who owes whom'), L('Μοιρασιά εξόδων στο κοινό ταμείο', 'Split shared expenses in the household')) +
      feat('fa-wand-magic-sparkles', 'ptr-indigo', L('AI ' + lim.coach + ' ερωτήσεις + ' + lim.receipts + ' αποδείξεις / μήνα', 'AI ' + lim.coach + ' questions + ' + lim.receipts + ' receipts / month'), L('και εξαγωγή σε Excel / PDF', 'plus Excel / PDF export')) +
      '</div>' + cta +
      '<div class="ptr-foot">' + L('Μετά: <b>' + euro(price()) + ' εφάπαξ</b> για όλο το σπίτι · χωρίς συνδρομή', 'After: <b>' + euro(price()) + ' one-time</b> for the whole household · no subscription') + '</div>'
    );
    store('pro_trial_sheet_source', String(source || ''));
  }

  function signInForTrial() {
    closeSheet();
    store('pro_trial_after_login', '1');
    if (typeof g('showAuthOverlay') === 'function') g('showAuthOverlay')();
  }

  function toast(msg) {
    if (typeof g('showSyncToast') === 'function') g('showSyncToast')(msg, 3000);
    else if (typeof g('showToast') === 'function') g('showToast')(msg, 'info');
  }

  function applyTrialToProfile(res) {
    var st = S();
    if (st.userProfile) {
      if (res.pro_trial_started_at) st.userProfile.pro_trial_started_at = res.pro_trial_started_at;
      st.userProfile.pro_trial_until = res.pro_trial_until;
      if (!st.userProfile.pro_trial_started_at) st.userProfile.pro_trial_started_at = new Date().toISOString();
      try { localStorage.setItem('cached_user_profile', JSON.stringify(st.userProfile)); } catch (e) { }
    }
  }

  async function getToken() {
    var st = S();
    try {
      if (st.supabaseClient && st.supabaseClient.auth) {
        var r = await st.supabaseClient.auth.getSession();
        return r && r.data && r.data.session ? r.data.session.access_token : null;
      }
    } catch (e) { }
    return null;
  }

  async function start() {
    var btn = typeof document !== 'undefined' && document.getElementById('ptr-start-btn');
    if (btn) { btn.disabled = true; btn.textContent = L('Ενεργοποίηση…', 'Starting…'); }
    var token = await getToken();
    if (!token) { closeSheet(); signInForTrial(); return { ok: false, reason: 'UNAUTHORIZED' }; }
    var url = typeof g('getBackendApiUrl') === 'function' ? g('getBackendApiUrl')('/api/pro-trial') : '/api/pro-trial';
    var res;
    try {
      var r = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + token }, body: '{}' });
      res = await r.json().catch(function () { return { ok: false, reason: 'ERROR' }; });
    } catch (e) {
      res = { ok: false, reason: 'NETWORK' };
    }
    if (!res || !res.ok) {
      closeSheet();
      var reason = res && res.reason;
      toast(reason === 'TRIAL_USED' ? L('Η δοκιμή έχει ήδη χρησιμοποιηθεί σε αυτό το νοικοκυριό', 'The trial was already used in this household')
        : reason === 'ALREADY_PRO' ? L('Το νοικοκυριό έχει ήδη PRO', 'The household already has PRO')
          : L('Δεν ξεκίνησε η δοκιμή. Δοκίμασε ξανά σε λίγο.', 'The trial did not start. Please try again shortly.'));
      return res || { ok: false };
    }
    applyTrialToProfile(res);
    if (typeof g('updatePremiumUI') === 'function') { try { g('updatePremiumUI')(); } catch (e) { } }
    refresh();
    showStarted();
    return res;
  }

  function showStarted() {
    var android = isNativeAndroid();
    showSheet('<div class="ptr-center"><div class="ptr-big-ic">🎉</div><h3>' + L('Το PRO είναι ενεργό', 'PRO is on') + '</h3>' +
      '<p class="ptr-sub">' + L('Για 7 μέρες, για όλο το σπίτι. Θα σε ειδοποιήσουμε πριν λήξει.', 'For 7 days, for the whole household. We will remind you before it ends.') + '</p></div>' +
      (android
        ? '<button type="button" class="ptr-btn ptr-gold" onclick="ProTrialService.enableAutoRecord()">' + L('Άνοιξε την αυτόματη καταγραφή', 'Turn on automatic recording') + '</button>'
        : '') +
      '<button type="button" class="ptr-btn ptr-ghost" onclick="ProTrialService.closeSheet()">' + L('Εντάξει', 'OK') + '</button>');
  }

  function enableAutoRecord() {
    closeSheet();
    var toggle = typeof document !== 'undefined' ? document.querySelector('input[onchange^="toggleBankNotifications"]') : null;
    if (toggle) toggle.checked = true;
    if (typeof g('toggleBankNotifications') === 'function') g('toggleBankNotifications')(true);
  }

  function buy() {
    closeSheet();
    var native = typeof window !== 'undefined' && window.Capacitor && typeof window.Capacitor.isNativePlatform === 'function' && window.Capacitor.isNativePlatform();
    if (native && typeof g('startPremiumPurchase') === 'function') return g('startPremiumPurchase')('gplay');
    if (typeof g('openPremiumModal') === 'function') return g('openPremiumModal')();
  }

  // ---------------------------------------------------------------- reminder
  function reminderStats(i) {
    var list = autoRecordedSince(S().transactions, i.startedAt || (i.until ? i.until - 7 * 86400000 : null));
    var minutes = Math.round(list.length * SECONDS_SAVED_PER_TX / 60);
    return { count: list.length, minutes: minutes, recent: list.slice(0, 3) };
  }

  function openReminder(manual) {
    if (typeof document === 'undefined') return;
    var i = info();
    var ended = !i.active;
    var stats = reminderStats(i);
    var badge = ended ? L('⏳ Η δοκιμή έληξε', '⏳ The trial has ended')
      : (i.hoursLeft <= 30 ? L('⏳ Η δοκιμή λήγει αύριο', '⏳ The trial ends tomorrow') : L('⏳ Δοκιμή PRO · ' + i.daysLeft + ' μέρες ακόμα', '⏳ PRO trial · ' + i.daysLeft + ' days left'));
    var sym = typeof g('getCurrencySymbol') === 'function' ? g('getCurrencySymbol')() : '€';
    var recent = stats.recent.map(function (t) {
      return esc((t.note || t.category || '').toString().slice(0, 22)) + ' ' + sym + Number(t.amount || 0).toFixed(2).replace('.', ',');
    }).join(' · ');
    var body = stats.count > 0
      ? '<div class="ptr-stats"><div class="ptr-stat"><b class="ptr-green-t">' + stats.count + '</b><small>' + L('κινήσεις γράφτηκαν μόνες τους', 'transactions recorded themselves') + '</small></div>' +
        '<div class="ptr-stat"><b class="ptr-sky-t">~' + Math.max(1, stats.minutes) + '\'</b><small>' + L('πληκτρολόγηση που γλίτωσες', 'of typing saved') + '</small></div></div>' +
        (recent ? '<div class="ptr-recent">' + L('Τελευταία: ', 'Latest: ') + recent + '</div>' : '')
      : '<p class="ptr-sub" style="margin:14px 0">' + L('Αυτόματη καταγραφή, ανάλυση, «ποιος χρωστάει» και περισσότερο AI για όλο το σπίτι.', 'Automatic recording, analysis, "who owes whom" and more AI for the whole household.') + '</p>';
    var title = stats.count > 0
      ? (ended ? L('Στη δοκιμή το PRO σού γλίτωσε', 'During the trial PRO saved you') : L('Αυτή την εβδομάδα το PRO σού γλίτωσε', 'This week PRO saved you'))
      : (ended ? L('Κράτα όσα ξεκλείδωσες', 'Keep what you unlocked') : L('Η δοκιμή PRO τρέχει', 'Your PRO trial is running'));
    showSheet('<div class="ptr-center"><span class="ptr-pill ' + (ended || i.hoursLeft <= 30 ? 'ptr-pill-red' : 'ptr-pill-gold') + '">' + badge + '</span>' +
      '<h3>' + title + '</h3></div>' + body +
      '<button type="button" class="ptr-btn ptr-gold" onclick="ProTrialService.buy()">' + L('Κράτα το PRO · ', 'Keep PRO · ') + euro(price()) + L(' εφάπαξ', ' one-time') + '</button>' +
      '<div class="ptr-foot">' + L('Μια φορά, για πάντα, για όλο το σπίτι', 'Once, forever, for the whole household') + '</div>' +
      '<button type="button" class="ptr-link" onclick="ProTrialService.closeSheet()">' + L('Όχι τώρα', 'Not now') + '</button>');
    if (!manual) {
      var k = (ended ? 'pro_trial_ended_shown_' : 'pro_trial_reminder_shown_') + (i.until || '');
      store(k, '1');
    }
  }

  function shouldShowReminder(now) {
    if (purchased()) return null;
    var i = info(now);
    var t = typeof now === 'number' ? now : Date.now();
    if (i.active && i.hoursLeft <= 30) {
      return store('pro_trial_reminder_shown_' + i.until) === '1' ? null : 'ending';
    }
    if (!i.active && i.expiredAt && t - i.expiredAt < 3 * 86400000) {
      return store('pro_trial_ended_shown_' + i.until) === '1' ? null : 'ended';
    }
    return null;
  }

  var _reminderTimer = null;
  function maybeShowReminder() {
    if (typeof document === 'undefined' || _reminderTimer) return;
    if (!shouldShowReminder()) return;
    _reminderTimer = setTimeout(function () {
      _reminderTimer = null;
      if (document.querySelector('.modal-overlay.active, #auth-overlay.active, #pro-trial-sheet')) return;
      if (shouldShowReminder()) openReminder(false);
    }, 2500);
  }

  // ---------------------------------------------------------------- more tab
  function renderMoreCard() {
    if (typeof document === 'undefined') return;
    var slot = document.getElementById('hub-pro-trial-slot');
    if (!slot) return;
    var i = info();
    if (purchased()) { slot.innerHTML = ''; slot.hidden = true; return; }
    slot.hidden = false;
    if (i.active) {
      slot.innerHTML = '<div class="ptr-more"><div class="ptr-more-line">⏳ ' + L('Δοκιμή PRO · ' + i.daysLeft + (i.daysLeft === 1 ? ' μέρα ακόμα' : ' μέρες ακόμα'), 'PRO trial · ' + i.daysLeft + (i.daysLeft === 1 ? ' day left' : ' days left')) + '</div>' +
        '<button type="button" class="ptr-btn ptr-gold ptr-sm" onclick="ProTrialService.buy()">' + L('Κράτα το PRO · ', 'Keep PRO · ') + euro(price()) + '</button></div>';
      return;
    }
    slot.innerHTML = '<div class="ptr-more"><div class="ptr-more-line">⚡ ' + L('Αυτόματη καταγραφή', 'Auto-record') + ' · 🛡 ' + L('Ανάλυση', 'Analysis') + ' · ⚖️ ' + L('Ποιος χρωστάει', 'Who owes whom') + ' · 📤 ' + L('Εξαγωγή', 'Export') + '</div>' +
      (i.eligible || !i.signedIn
        ? '<button type="button" class="ptr-btn ptr-gold ptr-sm" onclick="ProTrialService.openSheet(\'more\')">' + L('Δοκίμασε 7 μέρες δωρεάν', 'Try 7 days free') + '</button>'
        : '') + '</div>';
  }

  // ---------------------------------------------------------------- refresh
  function refresh() {
    try { renderNudge(); } catch (e) { }
    try { renderMoreCard(); } catch (e) { }
    try { maybeShowReminder(); } catch (e) { }
    try {
      if (store('pro_trial_after_login') === '1' && S().currentUser && !S().guestMode && S().userProfile) {
        localStorage.removeItem('pro_trial_after_login');
        var i = info();
        if (i.eligible) setTimeout(function () { openSheet('login'); }, 800);
      }
    } catch (e) { }
  }

  var api = {
    NUDGE_AFTER: NUDGE_AFTER,
    countManualThisMonth: countManualThisMonth,
    autoRecordedSince: autoRecordedSince,
    shouldShowNudge: shouldShowNudge,
    shouldShowReminder: shouldShowReminder,
    renderNudge: renderNudge,
    dismissNudge: dismissNudge,
    openSheet: openSheet,
    closeSheet: closeSheet,
    openReminder: openReminder,
    signInForTrial: signInForTrial,
    start: start,
    buy: buy,
    enableAutoRecord: enableAutoRecord,
    renderMoreCard: renderMoreCard,
    refresh: refresh
  };
  if (typeof window !== 'undefined') {
    window.ProTrialService = api;
    window.openProTrialSheet = openSheet;
  }
  return api;
}));
