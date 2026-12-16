/**
 * ProWelcomeView - the screen that opens when someone becomes PRO.
 *
 * Shown once, right after a purchase (or the first time the app opens after
 * PRO was activated for the user or for their household, within 14 days).
 * It says what is now unlocked, and for Founders their number (#1 of 50).
 * Also marks the header as PRO (ring and tag on the profile photo).
 *
 * UMD: browser global ProWelcome + window.showProWelcome; Node module for tests.
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory();
  } else {
    root.ProWelcome = factory();
  }
}(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  var RECENT_DAYS = 14;
  var DAY = 86400000;

  function S() {
    return (typeof state !== 'undefined' ? state : (typeof window !== 'undefined' ? window.state : null)) || {};
  }
  function isEl() { return (S().lang || 'el') !== 'en'; }
  function esc(v) {
    return String(v == null ? '' : v).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }

  // ---------------------------------------------------------------- names
  var VOWELS = 'αεηιουωάέήίόύώϊϋΐΰ';
  var ACCENTED = 'άέήίόύώΐΰ';
  var DIPHTHONGS = ['αι', 'ει', 'οι', 'υι', 'ου', 'αυ', 'ευ', 'ηυ'];

  // Vowel groups (syllable nuclei) in a lower-case Greek string.
  function vowelGroups(s) {
    var n = 0;
    for (var i = 0; i < s.length; i++) {
      if (VOWELS.indexOf(s[i]) === -1) continue;
      n++;
      var pair = s.substr(i, 2).normalize('NFD').replace(/[̀-ͯ]/g, '');
      if (i + 1 < s.length && VOWELS.indexOf(s[i + 1]) !== -1 && DIPHTHONGS.indexOf(pair) !== -1 && ACCENTED.indexOf(s[i]) === -1) i++;
    }
    return n;
  }

  /**
   * Greek vocative of a first name, for "Καλώς ήρθες, Γιώργο!".
   * Γιώργος → Γιώργο, Αλέξανδρος → Αλέξανδρε, Γιάννης → Γιάννη, Ηλίας → Ηλία.
   * Other names (female names, Latin script) stay as they are.
   */
  function vocative(name) {
    var n = String(name || '').trim();
    if (!/^[Ͱ-Ͽἀ-῿]+$/.test(n)) return n;
    var low = n.toLowerCase();
    if (/(ος|ός)$/.test(low)) {
      var stem = low.slice(0, -2);
      var acc = -1;
      for (var i = stem.length - 1; i >= 0; i--) { if (ACCENTED.indexOf(stem[i]) !== -1) { acc = i; break; } }
      // Stress two syllables before the ending (Αλέξ-αν-δρος) → -ε.
      var after = acc === -1 ? 0 : vowelGroups(stem.slice(acc + 1));
      return n.slice(0, -2) + (after >= 1 ? 'ε' : 'ο');
    }
    if (/(ης|ής)$/.test(low)) return n.slice(0, -1);
    if (/(ας|άς)$/.test(low)) return n.slice(0, -1);
    return n;
  }

  /** A usable first name from the profile, or ''. Never the email prefix. */
  function firstName(profile, email) {
    var raw = String((profile && profile.display_name) || '').trim();
    if (!raw) return '';
    var prefix = String(email || '').split('@')[0].toLowerCase();
    if (raw.toLowerCase() === prefix) return '';
    var first = raw.split(/\s+/)[0];
    if (!/^[A-Za-zÀ-ɏͰ-Ͽἀ-῿]{2,20}$/.test(first)) return '';
    return first.charAt(0).toUpperCase() + first.slice(1).toLowerCase();
  }

  // ---------------------------------------------------------------- what to celebrate
  function time(v) {
    var t = v ? new Date(v).getTime() : NaN;
    return isNaN(t) ? null : t;
  }

  /**
   * The household's PRO and when it started: { kind, since, own, by }.
   * kind: founders | lifetime | yearly. null when nobody bought PRO.
   */
  function proSource(me, family, now) {
    var t = typeof now === 'number' ? now : Date.now();
    var list = [];
    if (me) list.push(me);
    (family || []).forEach(function (p) { if (p && (!me || p.id !== me.id)) list.push(p); });
    var best = null;
    list.forEach(function (p) {
      var cand = null;
      if (p.premium_active === true) {
        var at = time(p.premium_purchased_at);
        if (at !== null) cand = { kind: p.pro_plan === 'founders' ? 'founders' : 'lifetime', since: at, legacy: !p.pro_plan };
      } else {
        var until = time(p.pro_until);
        if (until !== null && until > t) cand = { kind: 'yearly', since: until - 365 * DAY, until: until };
      }
      if (!cand) return;
      cand.own = !!(me && p.id === me.id);
      cand.by = p;
      // The buyer's profile names the plan; the others in the household get
      // premium_active without one (same time), so a named plan wins.
      if (!best || (best.legacy && !cand.legacy) || (best.legacy === cand.legacy && cand.since > best.since)) best = cand;
    });
    return best;
  }

  function signature(src) {
    return src ? src.kind + ':' + new Date(src.since).toISOString().slice(0, 10) : '';
  }

  /** 'show' | 'skip' (old PRO: remember silently) | 'none'. */
  function decide(src, seen, now) {
    if (!src) return 'none';
    var t = typeof now === 'number' ? now : Date.now();
    if (seen === signature(src)) return 'none';
    if (src.legacy || t - src.since > RECENT_DAYS * DAY) return 'skip';
    return 'show';
  }

  // ---------------------------------------------------------------- texts
  function texts(src, opts) {
    var el = isEl();
    var st = S();
    var me = st.userProfile || {};
    var email = st.currentUser && st.currentUser.email;
    var kind = (src && src.kind) || 'lifetime';
    var own = !src || src.own;
    var name = firstName(me, email);
    var t = {};
    if (own) {
      t.title = el
        ? 'Καλώς ήρθες στο <b>PRO</b>' + (name ? ', ' + esc(vocative(name)) : '') + '!'
        : 'Welcome to <b>PRO</b>' + (name ? ', ' + esc(name) : '') + '!';
      t.sub = kind === 'founders'
        ? (el ? 'Όλα είναι ξεκλείδωτα, για σένα και για όλο το σπίτι. Ευχαριστούμε που είσαι από τους πρώτους.'
              : 'Everything is unlocked, for you and your whole household. Thank you for being one of the first.')
        : (el ? 'Όλα είναι ξεκλείδωτα, για σένα και για όλο το σπίτι. Ευχαριστούμε για την εμπιστοσύνη!'
              : 'Everything is unlocked, for you and your whole household. Thank you for your trust!');
    } else {
      var buyer = firstName(src.by, '');
      t.title = el ? 'Το σπίτι σας έγινε <b>PRO</b>!' : 'Your household is now <b>PRO</b>!';
      t.sub = el
        ? (buyer ? esc(buyer) + ' ξεκλείδωσε' : 'Ένα μέλος του σπιτιού ξεκλείδωσε') + ' το PRO για όλο το σπίτι, άρα ισχύει και για σένα.'
        : (buyer ? esc(buyer) + ' unlocked' : 'Someone in your household unlocked') + ' PRO for the whole household, so it is yours too.';
    }
    if (kind === 'founders') {
      var no = opts && opts.founderNo;
      t.chip = no ? (el ? 'Founder #' + no + ' από 50' : 'Founder #' + no + ' of 50') : 'Founders';
    } else if (kind === 'yearly') {
      t.chip = el ? 'Ετήσιο' : 'Yearly';
    } else {
      t.chip = el ? 'Για πάντα' : 'For ever';
    }
    if (kind === 'yearly') {
      var d = src && src.until ? new Date(src.until).toLocaleDateString(el ? 'el-GR' : 'en-GB') : '';
      t.fine = el ? 'Ανανεώνεται' + (d ? ' στις ' + d : ' κάθε χρόνο') + '. Το διαχειρίζεσαι από το Google Play.'
                  : 'Renews' + (d ? ' on ' + d : ' every year') + '. You manage it in Google Play.';
    } else {
      t.fine = own ? (el ? 'Δικό σου για πάντα, χωρίς συνδρομή.' : 'Yours for ever, no subscription.')
                   : (el ? 'Για όλο το σπίτι, για πάντα.' : 'For the whole household, for ever.');
    }
    t.go = el ? 'Πάμε!' : 'Let’s go!';
    t.close = el ? 'Κλείσιμο' : 'Close';
    t.items = el ? [
      ['fa-chart-line', 'g', 'Ανάλυση και πρόβλεψη', 'πώς βγαίνει το ημερήσιο, «τι θα γίνει αν»'],
      ['fa-people-roof', 's', 'Όσα μέλη θέλεις', 'όλο το σπίτι σε ένα ταμείο'],
      ['fa-bullseye', 'p', 'Απεριόριστοι προϋπολογισμοί', 'ένα όριο για κάθε κατηγορία'],
      ['fa-coins', 'a', 'Όλα τα νομίσματα', 'για ταξίδια και αγορές από το εξωτερικό']
    ] : [
      ['fa-chart-line', 'g', 'Analysis and forecast', 'how the daily amount is worked out, “what if”'],
      ['fa-people-roof', 's', 'As many members as you like', 'the whole household in one budget'],
      ['fa-bullseye', 'p', 'Unlimited budgets', 'a limit for every category'],
      ['fa-coins', 'a', 'All currencies', 'for trips and purchases from abroad']
    ];
    return t;
  }

  // ---------------------------------------------------------------- screen
  var shownThisSession = false;

  function seenKey() {
    var st = S();
    return st.currentUser ? 'pro_welcome_seen_' + st.currentUser.id : null;
  }

  function currentSource() {
    var st = S();
    return proSource(st.userProfile, st.familyProfiles, Date.now());
  }

  function close(node) {
    if (!node) return;
    node.classList.add('prow-out');
    setTimeout(function () { if (node.parentNode) node.parentNode.removeChild(node); }, 260);
    document.removeEventListener('keydown', onKey);
  }
  function onKey(e) { if (e.key === 'Escape') close(document.getElementById('pro-welcome')); }

  async function founderNumber() {
    var st = S();
    try {
      if (!st.supabaseClient || typeof getBackendApiUrl !== 'function') return null;
      var sess = await st.supabaseClient.auth.getSession();
      var token = sess && sess.data && sess.data.session ? sess.data.session.access_token : null;
      if (!token) return null;
      var ctrl = typeof AbortController !== 'undefined' ? new AbortController() : null;
      var timer = ctrl ? setTimeout(function () { ctrl.abort(); }, 4000) : null;
      var res = await fetch(getBackendApiUrl('/api/founders'), { headers: { Authorization: 'Bearer ' + token }, signal: ctrl ? ctrl.signal : undefined });
      if (timer) clearTimeout(timer);
      var data = res.ok ? await res.json() : null;
      return data && typeof data.mine === 'number' ? data.mine : null;
    } catch (e) {
      return null;
    }
  }

  /**
   * Opens the welcome screen. opts: { productId, fresh } (fresh: just bought).
   */
  function showProWelcome(opts) {
    if (typeof document === 'undefined') return;
    if (document.getElementById('pro-welcome')) return;
    shownThisSession = true;
    var src = currentSource();
    if (!src && opts && opts.productId) {
      src = { kind: opts.productId === 'premium_lifetime' ? 'founders' : (opts.productId === 'pro_yearly' ? 'yearly' : 'lifetime'), since: Date.now(), own: true };
    }
    try { var k = seenKey(); if (k && src) localStorage.setItem(k, signature(src)); } catch (e) { }

    var t = texts(src, {});
    var reduce = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    var confetti = '';
    if (!reduce) {
      var cols = ['#38bdf8', '#4ade80', '#a5b4fc', '#f472b6', '#fbbf24'];
      for (var i = 0; i < 28; i++) {
        confetti += '<i style="left:' + (Math.random() * 100).toFixed(1) + '%;background:' + cols[i % 5] +
          ';animation-delay:' + (-Math.random() * 3.6).toFixed(2) + 's;animation-duration:' + (3 + Math.random() * 2).toFixed(2) + 's"></i>';
      }
    }
    var node = document.createElement('div');
    node.id = 'pro-welcome';
    node.className = 'prow';
    node.setAttribute('role', 'dialog');
    node.setAttribute('aria-modal', 'true');
    node.setAttribute('aria-labelledby', 'prow-title');
    node.innerHTML =
      '<div class="prow-conf" aria-hidden="true">' + confetti + '</div>' +
      '<button type="button" class="prow-x" aria-label="' + esc(t.close) + '">&times;</button>' +
      '<div class="prow-body">' +
        '<div class="prow-badge"><span>PRO</span><em id="prow-chip">' + esc(t.chip) + '</em></div>' +
        '<h2 id="prow-title" class="prow-title">' + t.title + '</h2>' +
        '<p class="prow-sub">' + t.sub + '</p>' +
        '<div class="prow-list">' + t.items.map(function (it) {
          return '<div class="prow-it"><span class="prow-ic prow-' + it[1] + '"><i class="fa-solid ' + it[0] + '"></i></span>' +
            '<span class="prow-tx"><b>' + esc(it[2]) + '</b><small>' + esc(it[3]) + '</small></span><span class="prow-ok"><i class="fa-solid fa-check"></i></span></div>';
        }).join('') + '</div>' +
      '</div>' +
      '<div class="prow-foot"><button type="button" class="prow-go">' + esc(t.go) + '</button><p class="prow-fine">' + esc(t.fine) + '</p></div>';
    document.body.appendChild(node);
    node.querySelector('.prow-x').onclick = function () { close(node); };
    node.querySelector('.prow-go').onclick = function () { close(node); };
    document.addEventListener('keydown', onKey);
    try { if (navigator.vibrate) navigator.vibrate([30, 40, 60]); } catch (e) { }

    if (src && src.kind === 'founders') {
      founderNumber().then(function (no) {
        if (!no) return;
        var chip = document.getElementById('prow-chip');
        if (chip) chip.textContent = isEl() ? 'Founder #' + no + ' από 50' : 'Founder #' + no + ' of 50';
      });
    }
  }

  /** Called whenever the profile or PRO state changes (updatePremiumUI). */
  function maybeShowProWelcome() {
    var st = S();
    if (typeof document === 'undefined') return;
    var header = document.querySelector('.app-header');
    var purchased = typeof hasPurchasedPro === 'function' ? hasPurchasedPro() : false;
    if (header) header.classList.toggle('is-pro', !!(purchased && st.currentUser && !st.guestMode));
    if (shownThisSession || !purchased || !st.currentUser || st.guestMode || !st.userProfile) return;
    var key = seenKey();
    var seen = null;
    try { seen = key ? localStorage.getItem(key) : null; } catch (e) { }
    var src = currentSource();
    var d = decide(src, seen, Date.now());
    if (d === 'skip') {
      try { if (key) localStorage.setItem(key, signature(src)); } catch (e) { }
      return;
    }
    if (d !== 'show') return;
    shownThisSession = true;
    setTimeout(function () {
      // A purchase in this session may have opened it already.
      var now = null;
      try { now = key ? localStorage.getItem(key) : null; } catch (e) { }
      if (decide(currentSource(), now, Date.now()) === 'show') showProWelcome({});
    }, 900);
  }

  if (typeof window !== 'undefined') {
    window.showProWelcome = showProWelcome;
    window.maybeShowProWelcome = maybeShowProWelcome;
  }

  return {
    vocative: vocative,
    firstName: firstName,
    proSource: proSource,
    decide: decide,
    signature: signature,
    texts: texts,
    showProWelcome: showProWelcome,
    maybeShowProWelcome: maybeShowProWelcome,
    RECENT_DAYS: RECENT_DAYS
  };
}));
