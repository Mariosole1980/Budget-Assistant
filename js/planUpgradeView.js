/**
 * PlanUpgradeView — the PRO screen (#premium-plan-root inside #premium-modal)
 * and the "limit reached" sheet (showLimitSheet).
 *
 * Plans and numbers come from PremiumService (LIMITS, PRICE_EUR, getAiTier).
 * Purchases still go through billingService (startPremiumPurchase).
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory();
  } else {
    root.PlanUpgradeView = factory();
  }
}(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  // The AI Plus subscription is bought through Google Play, so the button works
  // in the Android app; on the web the card points there.
  function aiPlusAvailable() { return isNative(); }

  function S() { return (typeof state !== 'undefined' ? state : (typeof window !== 'undefined' ? window.state : null)) || {}; }
  function isEl() { return (S().lang || 'el') === 'el'; }
  function PS() { return (typeof window !== 'undefined' && window.PremiumService) || (typeof PremiumService !== 'undefined' ? PremiumService : null); }
  function esc(v) {
    return String(v == null ? '' : v).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }
  function euro(n) { return Number(n).toFixed(2).replace('.', ',') + ' €'; }
  function aiPlusPrice() { var p = PS(); return p && p.AI_PLUS_PRICE_EUR ? p.AI_PLUS_PRICE_EUR : 1.99; }
  // PRO actually bought (own or household). A running trial still shows the buy screen.
  function pro() {
    if (typeof hasPurchasedPro === 'function') return !!hasPurchasedPro();
    if (typeof window !== 'undefined' && typeof window.hasPurchasedPro === 'function') return !!window.hasPurchasedPro();
    return typeof isPremium === 'function' ? !!isPremium() : false;
  }
  function trialInfo() {
    var fn = (typeof getProTrialInfo === 'function') ? getProTrialInfo : (typeof window !== 'undefined' ? window.getProTrialInfo : null);
    return typeof fn === 'function' ? fn() : { active: false, eligible: false, signedIn: true };
  }
  function trialHtml() {
    var el = isEl();
    var tr = trialInfo();
    if (tr.active) {
      return '<div class="pm-usage-r" style="margin:10px 0 0;color:var(--accent,#38bdf8)"><span>⏳ ' + (el ? 'Δοκιμή PRO: ' + tr.daysLeft + (tr.daysLeft === 1 ? ' μέρα ακόμα' : ' μέρες ακόμα') : 'PRO trial: ' + tr.daysLeft + (tr.daysLeft === 1 ? ' day left' : ' days left')) + '</span><span></span></div>';
    }
    if (tr.eligible || !tr.signedIn) {
      return '<div style="height:8px"></div><button type="button" class="pm-btn pm-btn-ghost" onclick="closeModal(\'premium-modal\'); ProTrialService.openSheet(\'plans\')">' + (el ? 'Δοκίμασε 7 μέρες δωρεάν' : 'Try 7 days free') + '</button>';
    }
    return '';
  }
  function isNative() {
    return typeof window !== 'undefined' && window.Capacitor && typeof window.Capacitor.isNativePlatform === 'function' && window.Capacitor.isNativePlatform();
  }
  function tier() {
    var p = PS();
    return p && typeof p.getAiTier === 'function' ? p.getAiTier(S().userProfile, pro()) : (pro() ? 'pro' : 'free');
  }
  function limitsFor(t) {
    var p = PS();
    return p && typeof p.aiLimitsForTier === 'function' ? p.aiLimitsForTier(t) : { coach: 5, receipts: 3 };
  }

  var CHECK = '<i class="fa-solid fa-check pm-yes"></i>';
  var DASH = '<i class="fa-solid fa-minus pm-no"></i>';

  function comparisonHtml() {
    var el = isEl();
    var free = limitsFor('free'), paid = limitsFor('pro');
    var unl = el ? 'Απεριόρ.' : 'Unlimited';
    var autoFree = (typeof window !== 'undefined' && window.PremiumService && window.PremiumService.LIMITS && window.PremiumService.LIMITS.autoRecordFree) || 30;
    var rows = [
      [el ? 'Κινήσεις & συγχρονισμός cloud' : 'Transactions & cloud sync', unl, unl],
      [el ? 'Αντίγραφο ασφαλείας' : 'Backup', CHECK, CHECK],
      [el ? 'Μέλη οικογένειας' : 'Family members', '2', unl],
      [el ? 'Προϋπολογισμοί' : 'Budgets', '2', unl],
      [el ? 'Νομίσματα' : 'Currencies', '€ / $', el ? 'Όλα' : 'All'],
      [el ? 'Αυτόματη καταγραφή από τράπεζα' : 'Automatic bank recording', (el ? autoFree + '/μήνα' : autoFree + '/month'), unl],
      [el ? 'Safe-to-Spend: ανάλυση & πρόβλεψη' : 'Safe-to-Spend analysis & forecast', DASH, CHECK],
      [el ? 'Ποιος χρωστάει σε ποιον' : 'Who owes whom', DASH, CHECK],
      [el ? 'Εξαγωγή Excel / PDF' : 'Excel / PDF export', DASH, CHECK],
      [el ? 'AI ερωτήσεις / μήνα' : 'AI questions / month', String(free.coach), String(paid.coach)],
      [el ? 'AI σάρωση αποδείξεων / μήνα' : 'AI receipt scans / month', String(free.receipts), String(paid.receipts)]
    ];
    return '<div class="pm-cmp"><div class="pm-cmp-h"><span></span><span>' + (el ? 'ΔΩΡΕΑΝ' : 'FREE') + '</span><span class="gold">PRO</span></div>' +
      rows.map(function (r) {
        return '<div class="pm-cmp-r"><span>' + r[0] + '</span><span class="pm-free">' + r[1] + '</span><span class="pm-pro">' + r[2] + '</span></div>';
      }).join('') + '</div>';
  }

  function aiPlusHtml(primary) {
    var el = isEl();
    var plus = limitsFor('plus');
    var p = PS();
    var active = p && typeof p.hasAiPlus === 'function' && p.hasAiPlus(S().userProfile);
    var btn;
    if (active) {
      var until = new Date(S().userProfile.ai_plus_until);
      btn = '<div class="pm-usage-r" style="margin:0 0 8px"><span>' + (el ? '✓ Ενεργό έως ' : '✓ Active until ') + until.toLocaleDateString(el ? 'el-GR' : 'en-GB') + '</span><span></span></div>' +
        '<button type="button" class="pm-btn pm-btn-ghost" onclick="manageAiPlusSubscription()">' + (el ? 'Διαχείριση συνδρομής' : 'Manage subscription') + '</button>';
    } else if (aiPlusAvailable()) {
      btn = '<button type="button" class="pm-btn ' + (primary ? 'pm-btn-indigo' : 'pm-btn-ghost') + '" onclick="startAiPlusPurchase()">' + (el ? 'Συνδρομή AI Plus' : 'Subscribe to AI Plus') + '</button>';
    } else {
      btn = '<button type="button" class="pm-btn pm-btn-ghost" disabled>' + (el ? 'Διαθέσιμο στην εφαρμογή Android' : 'Available in the Android app') + '</button>';
    }
    return '<div class="pm-ai"><div class="pm-ai-top"><div class="pm-ai-name"><span class="pm-ai-ic"><i class="fa-solid fa-wand-magic-sparkles"></i></span>AI Plus</div>' +
      '<div class="pm-ai-price">' + euro(aiPlusPrice()) + ' <small>/ ' + (el ? 'μήνα' : 'month') + '</small></div></div>' +
      '<div class="pm-ai-desc">' + (el
        ? 'Για όσους χρησιμοποιούν πολύ τον AI: <b>' + plus.coach + ' ερωτήσεις</b> και <b>' + plus.receipts + ' σαρώσεις αποδείξεων</b> τον μήνα. Ακυρώνεται όποτε θέλεις από το Google Play.'
        : 'For heavy AI use: <b>' + plus.coach + ' questions</b> and <b>' + plus.receipts + ' receipt scans</b> a month. Cancel any time in Google Play.') + '</div>' +
      btn + '</div>';
  }

  function plans() {
    var p = PS();
    return (p && p.PRO_PLANS) || {
      founders: { key: 'founders', price: 14.99, type: 'INAPP' },
      yearly: { key: 'yearly', price: 12.99, type: 'SUBS' },
      lifetime: { key: 'lifetime', price: 34.99, type: 'INAPP' }
    };
  }
  function win(name) { return (typeof window !== 'undefined' && typeof window[name] === 'function') ? window[name] : null; }
  function founders() { var f = win('getFoundersStatus'); return f ? f() : null; }
  function planKeys() {
    var f = win('availableProPlanKeys');
    if (f) return f();
    var fs = founders();
    var keys = [];
    if (fs && fs.open) keys.push('founders');
    if (isNative()) keys.push('yearly');
    keys.push('lifetime');
    return keys;
  }
  function selectedKey() {
    var f = win('getSelectedProPlan');
    var sel = f ? f() : null;
    var keys = planKeys();
    return sel && keys.indexOf(sel.key) >= 0 ? sel.key : keys[0];
  }

  /** One row of the plan list. */
  function planRow(key, selected) {
    var el = isEl();
    var pl = plans()[key];
    var fs = founders();
    var name, sub, unit, extra = '';
    if (key === 'founders') {
      name = el ? 'Founders · για πάντα' : 'Founders · for ever';
      sub = el ? 'Μόνο για τους πρώτους ' + ((fs && fs.total) || 50) : 'Only for the first ' + ((fs && fs.total) || 50);
      unit = el ? 'εφάπαξ' : 'one-time';
      if (fs && typeof fs.left === 'number') {
        var pct = fs.total ? Math.round((fs.taken / fs.total) * 100) : 0;
        extra = '<span class="pm-plan-count"><span class="pm-plan-bar"><div style="width:' + Math.min(100, Math.max(0, pct)) + '%"></div></span>' +
          '<span class="pm-plan-left">' + (el ? 'Απομένουν ' + fs.left + ' από ' + fs.total + ' θέσεις' : fs.left + ' of ' + fs.total + ' places left') + '</span></span>';
      }
    } else if (key === 'yearly') {
      var foundersOpen = !!(fs && fs.open);
      name = (el ? 'Ετήσιο' : 'Yearly') + (foundersOpen ? '' : '<span class="pm-plan-tag">' + (el ? 'ΠΡΟΤΕΙΝΟΜΕΝΟ' : 'RECOMMENDED') + '</span>');
      sub = foundersOpen
        ? (el ? 'Ακύρωση όποτε θέλεις' : 'Cancel any time')
        : (el ? 'Περίπου ' + euro(pl.price / 12) + ' τον μήνα' : 'About ' + euro(pl.price / 12) + ' a month');
      unit = el ? 'τον χρόνο' : 'a year';
    } else {
      name = el ? 'Για πάντα' : 'For ever';
      sub = el ? 'Μία πληρωμή, χωρίς συνδρομή' : 'One payment, no subscription';
      unit = el ? 'εφάπαξ' : 'one-time';
    }
    return '<button type="button" class="pm-plan' + (selected ? ' sel' : '') + '" data-plan="' + key + '" onclick="setSelectedProPlan(\'' + key + '\')">' +
      '<span class="pm-plan-rd"></span><span class="pm-plan-main"><span class="pm-plan-name">' + name + '</span><span class="pm-plan-sub" style="display:block">' + sub + '</span></span>' +
      '<span class="pm-plan-price">' + euro(pl.price) + '<small>' + unit + '</small></span>' + extra + '</button>';
  }

  function plansHtml() {
    var el = isEl();
    var keys = planKeys();
    var sel = selectedKey();
    var fs = founders();
    var html = '<div class="pm-plans">' + keys.map(function (k) { return planRow(k, k === sel); }).join('');
    if (fs && fs.open === false && !fs.unknown) {
      html += '<div class="pm-plan off"><span class="pm-plan-rd"><i class="fa-solid fa-lock"></i></span><span class="pm-plan-main"><span class="pm-plan-name">Founders</span>' +
        '<span class="pm-plan-sub" style="display:block">' + (el ? 'Και οι ' + (fs.total || 50) + ' θέσεις δόθηκαν' : 'All ' + (fs.total || 50) + ' places are taken') + '</span></span></div>';
    }
    html += '</div>';
    if (!isNative()) {
      html += '<div class="pm-plan-note">' + (el
        ? 'Το ετήσιο (' + euro(plans().yearly.price) + ' τον χρόνο) αγοράζεται από την εφαρμογή Android.'
        : 'The yearly plan (' + euro(plans().yearly.price) + ' a year) is bought in the Android app.') + '</div>';
    }
    return html;
  }

  function buyLabel() {
    var el = isEl();
    var pl = plans()[selectedKey()];
    return (el ? 'Αγορά PRO · ' : 'Get PRO · ') + euro(pl.price) + (pl.type === 'SUBS' ? (el ? ' τον χρόνο' : ' a year') : '');
  }

  function freeHtml() {
    var el = isEl();
    var buyBtn = isNative()
      ? '<button type="button" class="pm-btn pm-btn-gold" onclick="startPremiumPurchase(\'gplay\')">' + buyLabel() + '</button>'
      : '';
    return '<div class="pm-wrap">' +
      '<div class="pm-hero"><h4>' + (el ? 'Δωρεάν ή PRO;' : 'Free or PRO?') + '</h4><p>' + (el
        ? 'Η δωρεάν έκδοση μένει δωρεάν, με απεριόριστες κινήσεις και συγχρονισμό. Το PRO ξεκλειδώνει τα έξυπνα εργαλεία, για όλο το σπίτι.'
        : 'The free version stays free, with unlimited transactions and sync. PRO unlocks the smart tools, for the whole household.') + '</p></div>' +
      comparisonHtml() +
      plansHtml() +
      buyBtn + trialHtml() +
      aiPlusHtml(false) +
      '</div>';
  }

  // The running yearly period (own or household), or null for one-time PRO.
  function yearlyUntil() {
    var st = S();
    var list = (st.familyProfiles || []).slice();
    if (st.userProfile) list.push(st.userProfile);
    if (list.some(function (p) { return p && p.premium_active === true; })) return null;
    var best = null;
    list.forEach(function (p) {
      var t = p && p.pro_until ? new Date(p.pro_until).getTime() : NaN;
      if (!isNaN(t) && t > Date.now() && (best === null || t > best)) best = t;
    });
    return best;
  }
  function statusLine() {
    var el = isEl();
    var until = yearlyUntil();
    if (until) {
      var d = new Date(until).toLocaleDateString(el ? 'el-GR' : 'en-GB');
      return el ? 'Ετήσιο, για όλο το νοικοκυριό. Ανανεώνεται στις ' + d + '.' : 'Yearly, for the whole household. Renews on ' + d + '.';
    }
    var me = S().userProfile || {};
    if (me.pro_plan === 'founders') return el ? 'Founders: για όλο το νοικοκυριό, για πάντα.' : 'Founders: for the whole household, for ever.';
    return el ? 'Για όλο το νοικοκυριό, για πάντα.' : 'For the whole household, for ever.';
  }
  function manageHtml() {
    var me = S().userProfile || {};
    if (!yearlyUntil() || !me.pro_until || !isNative()) return '';
    return '<button type="button" class="pm-btn pm-btn-ghost" onclick="manageProSubscription()">' + (isEl() ? 'Διαχείριση συνδρομής' : 'Manage subscription') + '</button>';
  }

  function proHtml() {
    var el = isEl();
    var t = tier();
    var lim = limitsFor(t);
    var legacy = t === 'legacy';
    var included = el
      ? ['Απεριόριστη αυτόματη καταγραφή', 'Απεριόριστα μέλη', 'Safe-to-Spend', 'Απεριόριστοι προϋπολ.', 'Ποιος χρωστάει', 'Όλα τα νομίσματα', 'Εξαγωγές', 'AI ' + lim.coach + ' / ' + lim.receipts]
      : ['Unlimited auto-recording', 'Unlimited members', 'Safe-to-Spend', 'Unlimited budgets', 'Who owes whom', 'All currencies', 'Exports', 'AI ' + lim.coach + ' / ' + lim.receipts];
    return '<div class="pm-wrap">' +
      '<div class="pm-status"><i class="fa-solid fa-crown" style="color:var(--accent,#38bdf8);font-size:20px"></i><div><b>' + (el ? 'Είστε PRO' : 'You are PRO') + '</b><div>' +
      statusLine() + '</div></div></div>' + manageHtml() +
      '<div class="pm-usage">' +
      '<div class="pm-usage-r"><span>' + (el ? 'AI ερωτήσεις αυτόν τον μήνα' : 'AI questions this month') + '</span><span id="pm-use-coach">… / ' + lim.coach + '</span></div><div class="pm-bar"><div id="pm-bar-coach" style="width:0%"></div></div>' +
      '<div class="pm-usage-r"><span>' + (el ? 'Σαρώσεις αποδείξεων' : 'Receipt scans') + '</span><span id="pm-use-receipts">… / ' + lim.receipts + '</span></div><div class="pm-bar" style="margin-bottom:2px"><div id="pm-bar-receipts" style="width:0%"></div></div>' +
      '</div>' +
      '<div class="pm-usage"><div class="pm-incl">' + included.map(function (x) { return '<span>' + esc(x) + '</span>'; }).join('') + '</div></div>' +
      aiPlusHtml(true) +
      (legacy ? '<div class="pm-foot">' + (el
        ? 'Αγόρασες το PRO πριν τις αλλαγές, οπότε κρατάς ' + lim.coach + ' ερωτήσεις και ' + lim.receipts + ' σαρώσεις τον μήνα.'
        : 'You bought PRO before the changes, so you keep ' + lim.coach + ' questions and ' + lim.receipts + ' scans a month.') + '</div>' : '') +
      '</div>';
  }

  async function fillUsage() {
    var st = S();
    if (!st.supabaseClient || !st.currentUser) return;
    var lim = limitsFor(tier());
    var set = function (key, used, max) {
      var label = document.getElementById('pm-use-' + key);
      var bar = document.getElementById('pm-bar-' + key);
      if (label) label.textContent = (used == null ? '–' : used) + ' / ' + max;
      if (bar) bar.style.width = (used == null ? 0 : Math.min(100, Math.round((used / max) * 100))) + '%';
    };
    try {
      var r1 = await st.supabaseClient.rpc('get_ai_usage');
      set('coach', r1 && !r1.error && typeof r1.data === 'number' ? r1.data : null, lim.coach);
    } catch (e) { set('coach', null, lim.coach); }
    try {
      var r2 = await st.supabaseClient.rpc('get_scan_usage');
      set('receipts', r2 && !r2.error && typeof r2.data === 'number' ? r2.data : null, lim.receipts);
    } catch (e) { set('receipts', null, lim.receipts); }
  }

  /** Renders the plan part of the PRO screen (called by updatePremiumUI). */
  function render() {
    if (typeof document === 'undefined') return;
    var rootEl = document.getElementById('premium-plan-root');
    if (!rootEl) return;
    var active = pro();
    rootEl.innerHTML = active ? proHtml() : freeHtml();
    // On the phone the gold button in the card is the purchase entry point.
    var paySection = document.getElementById('premium-pay-section');
    if (paySection) paySection.style.display = (active || isNative()) ? 'none' : 'block';
    if (active) fillUsage();
  }

  // ---------------- limit-reached sheet ----------------

  var SHEETS = {
    budgets: { icon: 'fa-chart-pie', reassure: true,
      el: function () { return ['Έχεις ήδη 2 προϋπολογισμούς', 'Η δωρεάν έκδοση έχει έως 2 προϋπολογισμούς. Με το PRO φτιάχνεις όσους θέλεις, για όλο το νοικοκυριό.']; },
      en: function () { return ['You already have 2 budgets', 'The free version has up to 2 budgets. With PRO you can make as many as you like, for the whole household.']; } },
    members: { icon: 'fa-users', reassure: true,
      el: function () { return ['Η οικογένεια έχει ήδη 2 μέλη', 'Η δωρεάν έκδοση έχει έως 2 μέλη. Με το PRO προσθέτεις όσα θέλεις.']; },
      en: function () { return ['Your family already has 2 members', 'The free version has up to 2 members. With PRO you can add as many as you like.']; } },
    currency: { icon: 'fa-coins', reassure: true,
      el: function () { return ['Αυτό το νόμισμα είναι στο PRO', 'Δωρεάν έχεις το νόμισμά σου, το Ευρώ και το Δολάριο. Με το PRO όλα τα νομίσματα.']; },
      en: function () { return ['This currency is part of PRO', 'Free includes your own currency, the Euro and the Dollar. PRO has every currency.']; } },
    safeToSpend: { icon: 'fa-shield-halved',
      el: function () { return ['Η ανάλυση είναι στο PRO', 'Το ημερήσιο περιθώριο μένει δωρεάν. Με το PRO βλέπεις πώς υπολογίζεται, την πρόβλεψη του μήνα και σενάρια «τι θα γίνει αν».']; },
      en: function () { return ['The analysis is part of PRO', 'The daily allowance stays free. With PRO you see how it is worked out, the month\'s forecast and what-if scenarios.']; } },
    settleUp: { icon: 'fa-scale-balanced',
      el: function () { return ['«Ποιος χρωστάει σε ποιον» είναι στο PRO', 'Μοιράστε τα κοινά έξοδα με την αναλογία που θέλετε και δείτε ποιος χρωστάει σε ποιον.']; },
      en: function () { return ['"Who owes whom" is part of PRO', 'Split shared expenses in the ratio you choose and see who owes whom.']; } },
    autoRecord: { icon: 'fa-bolt', reassure: true,
      el: function () { return ['Καλύφθηκαν οι 30 αυτόματες του μήνα', 'Η δωρεάν έκδοση καταγράφει αυτόματα 30 πληρωμές τον μήνα για όλο το σπίτι. Μετά, κάθε πληρωμή περιμένει να την καταχωρίσεις με ένα πάτημα. Με το PRO μπαίνουν όλες μόνες τους.']; },
      en: function () { return ['This month\'s 30 automatic recordings are used', 'The free version records 30 payments a month automatically for the whole household. After that, each payment waits for you to add it with one tap. With PRO they all record themselves.']; } },
    export: { icon: 'fa-file-export',
      el: function () { return ['Η εξαγωγή είναι στο PRO', 'Κατέβασε τις κινήσεις σου σε Excel ή PDF για όποια περίοδο θέλεις.']; },
      en: function () { return ['Export is part of PRO', 'Download your transactions as Excel or PDF for any period.']; } },
    ai: { icon: 'fa-wand-magic-sparkles', ai: 'coach',
      el: function (n) { return ['Τελείωσαν οι ερωτήσεις AI του μήνα', 'Χρησιμοποίησες και τις ' + n + ' ερωτήσεις αυτού του μήνα. Ανανεώνονται την 1η του επόμενου μήνα.']; },
      en: function (n) { return ['No AI questions left this month', 'You have used all ' + n + ' questions this month. They renew on the 1st of next month.']; } },
    receipts: { icon: 'fa-receipt', ai: 'receipts',
      el: function (n) { return ['Τελείωσαν οι σαρώσεις του μήνα', 'Χρησιμοποίησες και τις ' + n + ' σαρώσεις αποδείξεων αυτού του μήνα. Ανανεώνονται την 1η του επόμενου μήνα.']; },
      en: function (n) { return ['No receipt scans left this month', 'You have used all ' + n + ' receipt scans this month. They renew on the 1st of next month.']; } }
  };

  function ensureSheet() {
    var m = document.getElementById('limit-sheet-modal');
    if (m) return m;
    m = document.createElement('div');
    m.id = 'limit-sheet-modal';
    m.className = 'modal-overlay';
    m.style.zIndex = '13000';
    m.innerHTML = '<div class="modal-content pm-sheet"><div class="modal-header"><h3 class="modal-title" id="limit-sheet-title"></h3>' +
      '<span class="modal-close" onclick="closeModal(\'limit-sheet-modal\')">&times;</span></div><div class="modal-body" id="limit-sheet-body"></div></div>';
    document.body.appendChild(m);
    m.addEventListener('click', function (e) { if (e.target === m && typeof closeModal === 'function') closeModal('limit-sheet-modal'); });
    return m;
  }

  /** "You reached a limit / this is PRO" sheet. kind: see SHEETS. */
  function showLimitSheet(kind, opts) {
    if (typeof document === 'undefined') return;
    var def = SHEETS[kind];
    if (!def) { if (typeof openPremiumModal === 'function') openPremiumModal(kind); return; }
    var el = isEl();
    var t = tier();
    var n = (opts && opts.limit) || (def.ai ? limitsFor(t)[def.ai] : 0);
    var txt = (el ? def.el : def.en)(n);
    var titles = { budgets: el ? 'Προϋπολογισμοί' : 'Budgets', members: el ? 'Οικογένεια' : 'Family', currency: el ? 'Νομίσματα' : 'Currencies', ai: 'AI', receipts: 'AI' };
    var buttons = '';
    var showPro = !pro();
    var tr = trialInfo();
    if (showPro && !def.ai && !tr.active && (tr.eligible || !tr.signedIn)) {
      buttons += '<button type="button" class="pm-btn pm-btn-gold" onclick="closeModal(\'limit-sheet-modal\'); ProTrialService.openSheet(\'' + kind + '\')">' + (el ? 'Δοκίμασε 7 μέρες δωρεάν' : 'Try 7 days free') + '</button><div style="height:8px"></div>';
    }
    if (showPro) {
      var label = def.ai
        ? (el ? 'PRO: ' + limitsFor('pro')[def.ai] + ' τον μήνα' : 'PRO: ' + limitsFor('pro')[def.ai] + ' a month')
        : (el ? 'Δες τα πακέτα PRO' : 'See the PRO plans');
      buttons += '<button type="button" class="pm-btn pm-btn-gold" onclick="closeModal(\'limit-sheet-modal\'); openPremiumModal(\'' + kind + '\')">' + label + '</button><div style="height:8px"></div>';
    }
    if (def.ai && t !== 'plus') {
      var plus = limitsFor('plus')[def.ai];
      buttons += aiPlusAvailable()
        ? '<button type="button" class="pm-btn ' + (showPro ? 'pm-btn-ghost' : 'pm-btn-indigo') + '" onclick="closeModal(\'limit-sheet-modal\'); startAiPlusPurchase()">AI Plus: ' + plus + (el ? ' τον μήνα · ' : ' a month · ') + euro(aiPlusPrice()) + (el ? '/μήνα' : '/month') + '</button><div style="height:8px"></div>'
        : '<button type="button" class="pm-btn pm-btn-ghost" disabled>AI Plus (' + plus + (el ? ' τον μήνα) · στην εφαρμογή Android' : ' a month) · in the Android app') + '</button><div style="height:8px"></div>';
    }
    buttons += '<button type="button" class="pm-btn pm-btn-ghost" onclick="closeModal(\'limit-sheet-modal\')">' + (el ? 'Όχι τώρα' : 'Not now') + '</button>';
    ensureSheet();
    document.getElementById('limit-sheet-title').textContent = titles[kind] || 'PRO';
    document.getElementById('limit-sheet-body').innerHTML = '<div class="pm-wrap"><div class="pm-limit">' +
      '<div class="pm-limit-ic"><i class="fa-solid ' + def.icon + '"></i></div><h4>' + esc(txt[0]) + '</h4><p>' + esc(txt[1]) + '</p>' + buttons +
      (def.reassure ? '<div class="pm-tag">' + (el ? 'ΟΙ ΚΙΝΗΣΕΙΣ ΣΟΥ ΣΥΓΧΡΟΝΙΖΟΝΤΑΙ ΚΑΝΟΝΙΚΑ' : 'YOUR TRANSACTIONS KEEP SYNCING') + '</div>' : '') +
      '</div></div>';
    if (typeof openModal === 'function') openModal('limit-sheet-modal');
  }

  function startAiPlusPurchase() {
    if (typeof closeModal === 'function') { try { closeModal('limit-sheet-modal'); } catch (e) { } }
    if (typeof window !== 'undefined' && typeof window.purchaseAiPlus === 'function') return window.purchaseAiPlus();
  }

  var api = { render: render, showLimitSheet: showLimitSheet, SHEETS: SHEETS, plansHtml: plansHtml };
  if (typeof window !== 'undefined') {
    window.showLimitSheet = showLimitSheet;
    window.startAiPlusPurchase = startAiPlusPurchase;
    window.renderPlanUpgrade = render;
  }
  return api;
}));
