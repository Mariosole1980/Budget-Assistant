/**
 * WelcomeIntro — first-run welcome (3 slides) and the sign-in choice screen.
 *
 * Inside #auth-overlay:
 * - #welcome-intro: three full-screen slides shown once, before sign-in, to a
 *   device that has never signed in or used guest mode (localStorage
 *   welcome_seen_v1). "Παράλειψη" or the last button goes to sign-in.
 * - Sign-in choice (#auth-card.stage-choice): "Συνέχεια με Google" first, then
 *   "Συνέχεια με email" (the existing password form) and a small
 *   "try without an account" link. The forms and handlers are unchanged.
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory();
  } else {
    root.WelcomeIntro = factory();
  }
}(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  var SEEN_KEY = 'welcome_seen_v1';
  var SLIDES = 3;
  var slide = 0;

  function S() { return (typeof state !== 'undefined' ? state : (typeof window !== 'undefined' ? window.state : null)) || {}; }
  function lang() {
    var l = S().lang;
    if (!l) { try { l = localStorage.getItem('app_lang'); } catch (e) { } }
    return l === 'en' ? 'en' : 'el';
  }
  function L(el, en) { return lang() === 'el' ? el : en; }
  function store(k, v) { try { if (v === undefined) return localStorage.getItem(k); localStorage.setItem(k, v); } catch (e) { } return null; }
  function isNativeAndroid() {
    var c = typeof window !== 'undefined' && window.Capacitor;
    return !!(c && typeof c.isNativePlatform === 'function' && c.isNativePlatform() &&
      (typeof c.getPlatform !== 'function' || c.getPlatform() === 'android'));
  }

  /** First run on this device: never signed in, never used guest mode, not an OAuth return. */
  function shouldShowWelcome(env) {
    var e = env || {};
    if (e.seen) return false;
    if (e.hasCachedUser || e.guest || e.isRedirect) return false;
    return true;
  }

  function currentEnv() {
    // Anyone who has been signed in on this device has seen the app: the intro
    // must not come back after they sign out.
    if (store('cached_current_user') || store('auth_guest_mode') === 'true') store(SEEN_KEY, '1');
    var loc = typeof window !== 'undefined' ? window.location : { hash: '', search: '' };
    return {
      seen: store(SEEN_KEY) === '1',
      hasCachedUser: !!store('cached_current_user'),
      guest: store('auth_guest_mode') === 'true',
      isRedirect: /access_token=|id_token=|error=/.test(loc.hash || '') || /[?&](code|error)=/.test(loc.search || '')
    };
  }

  // ------------------------------------------------------------ slides
  function slideArt(i) {
    if (i === 0) {
      return '<div class="wi-card wi-allow"><div class="wi-k">' + L('ΣΗΜΕΡΑ ΜΠΟΡΕΙΣ ΝΑ ΞΟΔΕΨΕΙΣ', 'TODAY YOU CAN SPEND') + '</div>' +
        '<div class="wi-big">€42,80</div>' +
        '<div class="wi-pill wi-pill-green"><i class="fa-solid fa-shield-halved"></i> ' + L('εντός ορίου · 10 μέρες ως την πληρωμή', 'on track · 10 days to payday') + '</div>' +
        '<div class="wi-bar"><div style="width:64%"></div></div>' +
        '<div class="wi-row"><span>' + L('Ξοδεύτηκαν €812', 'Spent €812') + '</span><span>' + L('Μένουν €428', 'Left €428') + '</span></div></div>';
    }
    if (i === 1) {
      if (isNativeAndroid()) {
        return '<div class="wi-stack">' +
          '<div class="wi-notif"><div class="wi-nic wi-bank"><i class="fa-solid fa-building-columns"></i></div><div><b>' + L('Τράπεζα · Αγορά με κάρτα', 'Bank · Card purchase') + '</b><small>€18,40 · ' + L('ΣΟΥΠΕΡ ΜΑΡΚΕΤ', 'SUPERMARKET') + '</small></div></div>' +
          '<div class="wi-arrow"><i class="fa-solid fa-arrow-down"></i></div>' +
          '<div class="wi-notif wi-ok"><div class="wi-nic wi-check"><i class="fa-solid fa-check"></i></div><div><b>' + L('Καταγράφηκε αυτόματα', 'Recorded automatically') + '</b><small>🛒 ' + L('Σούπερ μάρκετ · €18,40 · Κοινό', 'Groceries · €18.40 · Shared') + '</small></div></div>' +
          '<div class="wi-pill wi-pill-green">' + L('Δωρεάν · την ενεργοποιείς εσύ', 'Free · you turn it on') + '</div></div>';
      }
      return '<div class="wi-stack">' +
        '<div class="wi-notif"><div class="wi-nic wi-bank"><i class="fa-solid fa-camera"></i></div><div><b>' + L('Φωτογραφία απόδειξης', 'Receipt photo') + '</b><small>' + L('ΣΟΥΠΕΡ ΜΑΡΚΕΤ · 12 είδη', 'SUPERMARKET · 12 items') + '</small></div></div>' +
        '<div class="wi-arrow"><i class="fa-solid fa-arrow-down"></i></div>' +
        '<div class="wi-notif wi-ok"><div class="wi-nic wi-check"><i class="fa-solid fa-wand-magic-sparkles"></i></div><div><b>' + L('Το AI τη συμπλήρωσε', 'AI filled it in') + '</b><small>🛒 ' + L('Σούπερ μάρκετ · €18,40', 'Groceries · €18.40') + '</small></div></div></div>';
    }
    return '<div class="wi-card wi-family"><div class="wi-fam-top"><div class="wi-avs"><span class="wi-av a">' + L('Μ', 'M') + '</span><span class="wi-av b">' + L('Β', 'V') + '</span></div>' +
      '<div><b>' + L('Κοινό ταμείο', 'Shared household') + '</b><small>' + L('Συγχρονισμός σε πραγματικό χρόνο', 'Real-time sync') + '</small></div></div>' +
      '<div class="wi-tx"><span class="wi-tic">☕</span><div><b>' + L('Καφές', 'Coffee') + '</b><small>' + L('Βάσω · μόλις τώρα', 'Vaso · just now') + '</small></div><em>−€4,50</em></div>' +
      '<div class="wi-tx"><span class="wi-tic">⛽</span><div><b>' + L('Βενζίνη', 'Fuel') + '</b><small>' + L('Μάριος · 10:12', 'Marios · 10:12') + '</small></div><em>−€40,00</em></div>' +
      '<div class="wi-owe">⚖️ ' + L('Ποιος χρωστάει:', 'Who owes:') + ' <b>' + L('Βάσω → Μάριος €17,75', 'Vaso → Marios €17.75') + '</b></div></div>';
  }

  function slideText(i) {
    if (i === 0) return [L('Ξέρε κάθε μέρα πόσα μπορείς να ξοδέψεις', 'Know every day how much you can spend'),
      L('Βάζεις έσοδα και πάγια μία φορά. Η εφαρμογή σού λέει ένα καθαρό ποσό για σήμερα, ώστε να βγαίνεις μέχρι τέλος του μήνα.',
        'Enter your income and bills once. The app gives you one clear amount for today, so you make it to the end of the month.')];
    if (i === 1) {
      return isNativeAndroid()
        ? [L('Οι πληρωμές με κάρτα καταγράφονται αυτόματα', 'Card payments are recorded automatically'),
          L('Πληρώνεις με την κάρτα σου και η κίνηση μπαίνει στην εφαρμογή με τη σωστή κατηγορία. Δεν χρειάζεται να πληκτρολογήσεις τίποτα.',
            'Pay with your card and the transaction lands in the app with the right category. Nothing to type.')]
        : [L('Φωτογράφισε την απόδειξη, τα υπόλοιπα τα γράφει το AI', 'Snap the receipt, AI writes the rest'),
          L('Ποσό, κατάστημα και κατηγορία συμπληρώνονται αυτόματα. Εσύ απλώς πατάς αποθήκευση.',
            'Amount, shop and category fill themselves in. You just tap save.')];
    }
    return [L('Ένα ταμείο για όλο το σπίτι', 'One budget for the whole household'),
      L('Ό,τι προσθέτει ο/η σύντροφός σου το βλέπεις αμέσως, με ειδοποίηση. Στο τέλος του μήνα ξέρετε ποιος χρωστάει σε ποιον.',
        'You see what your partner adds right away, with a notification. At the end of the month you know who owes whom.')];
  }

  function renderWelcome() {
    var root = document.getElementById('welcome-intro');
    if (!root) return;
    var txt = slideText(slide);
    var last = slide === SLIDES - 1;
    var dots = '';
    for (var d = 0; d < SLIDES; d++) dots += '<i class="' + (d === slide ? 'on' : '') + '"></i>';
    root.innerHTML =
      '<div class="wi-top"><button type="button" class="wi-lang" onclick="WelcomeIntro.toggleLang()">' + (lang() === 'el' ? 'EN' : 'EL') + '</button>' +
      '<button type="button" class="wi-skip" onclick="WelcomeIntro.finish()">' + L('Παράλειψη', 'Skip') + '</button></div>' +
      '<div class="wi-art">' + slideArt(slide) + '</div>' +
      '<div class="wi-bottom"><div class="wi-dots">' + dots + '</div>' +
      '<h1 class="wi-title">' + txt[0] + '</h1><p class="wi-text">' + txt[1] + '</p>' +
      '<button type="button" class="wi-btn" onclick="WelcomeIntro.next()">' + (last ? L('Ξεκίνα δωρεάν', 'Start for free') : L('Συνέχεια', 'Continue')) + '</button></div>';
  }

  function showWelcome() {
    var overlay = document.getElementById('auth-overlay');
    if (!overlay) return;
    var root = document.getElementById('welcome-intro');
    if (!root) {
      root = document.createElement('div');
      root.id = 'welcome-intro';
      root.className = 'welcome-intro';
      root.setAttribute('role', 'dialog');
      overlay.appendChild(root);
      attachSwipe(root);
    }
    slide = 0;
    renderWelcome();
    root.hidden = false;
  }

  function attachSwipe(el) {
    var x0 = null;
    el.addEventListener('touchstart', function (e) { x0 = e.touches && e.touches[0] ? e.touches[0].clientX : null; }, { passive: true });
    el.addEventListener('touchend', function (e) {
      if (x0 == null) return;
      var x1 = e.changedTouches && e.changedTouches[0] ? e.changedTouches[0].clientX : x0;
      var dx = x1 - x0; x0 = null;
      if (Math.abs(dx) < 50) return;
      if (dx < 0 && slide < SLIDES - 1) { slide++; renderWelcome(); }
      else if (dx > 0 && slide > 0) { slide--; renderWelcome(); }
    }, { passive: true });
  }

  function next() {
    if (slide < SLIDES - 1) { slide++; renderWelcome(); return; }
    finish();
  }

  function finish() {
    store(SEEN_KEY, '1');
    var root = document.getElementById('welcome-intro');
    if (root) root.hidden = true;
    setStage('choice');
  }

  function toggleLang() {
    var to = lang() === 'el' ? 'en' : 'el';
    if (typeof window.applyLanguage === 'function') window.applyLanguage(to);
    else { S().lang = to; store('app_lang', to); }
    renderWelcome();
    renderChoice();
  }

  // ------------------------------------------------------------ sign-in choice
  var GOOGLE_SVG = '<svg width="20" height="20" viewBox="0 0 48 48" aria-hidden="true"><path fill="#FFC107" d="M43.6 20.5H42V20H24v8h11.3C33.7 32.7 29.2 36 24 36c-6.6 0-12-5.4-12-12s5.4-12 12-12c3.1 0 5.8 1.2 7.9 3.1l5.7-5.7C34 6.1 29.3 4 24 4 12.9 4 4 12.9 4 24s8.9 20 20 20 20-8.9 20-20c0-1.3-.1-2.4-.4-3.5z"/><path fill="#FF3D00" d="M6.3 14.7l6.6 4.8C14.7 15.1 19 12 24 12c3.1 0 5.8 1.2 7.9 3.1l5.7-5.7C34 6.1 29.3 4 24 4 16.3 4 9.7 8.3 6.3 14.7z"/><path fill="#4CAF50" d="M24 44c5.2 0 9.9-2 13.4-5.2l-6.2-5.2C29.2 35.1 26.7 36 24 36c-5.2 0-9.6-3.3-11.3-8l-6.5 5C9.5 39.6 16.2 44 24 44z"/><path fill="#1976D2" d="M43.6 20.5H42V20H24v8h11.3c-.8 2.2-2.2 4.2-4.1 5.6l6.2 5.2C37 39.2 44 34 44 24c0-1.3-.1-2.4-.4-3.5z"/></svg>';

  function ensureChoiceDom() {
    var card = document.getElementById('auth-card');
    var forms = document.getElementById('auth-forms-container');
    if (!card || !forms) return null;
    var choice = document.getElementById('auth-choice');
    if (!choice) {
      choice = document.createElement('div');
      choice.id = 'auth-choice';
      choice.className = 'auth-choice';
      var header = forms.querySelector('.auth-header');
      if (header && header.nextSibling) forms.insertBefore(choice, header.nextSibling);
      else forms.appendChild(choice);
    }
    if (!document.getElementById('auth-back-btn')) {
      var back = document.createElement('button');
      back.type = 'button';
      back.id = 'auth-back-btn';
      back.className = 'auth-back-btn';
      back.onclick = function () { setStage('choice'); };
      var form = document.getElementById('auth-password-form');
      if (form) forms.insertBefore(back, form);
    }
    var guestBtn = forms.querySelector('button[onclick="enterGuestMode()"]');
    if (guestBtn && guestBtn.parentElement && !guestBtn.parentElement.id) guestBtn.parentElement.id = 'auth-guest-block';
    return choice;
  }

  function renderChoice() {
    var choice = ensureChoiceDom();
    if (!choice) return;
    choice.innerHTML =
      '<button type="button" class="auth-choice-google" id="auth-choice-google" onclick="WelcomeIntro.google()">' + GOOGLE_SVG + '<span>' + L('Συνέχεια με Google', 'Continue with Google') + '</span></button>' +
      '<button type="button" class="auth-choice-email" onclick="WelcomeIntro.setStage(\'email\')"><i class="fa-regular fa-envelope"></i><span>' + L('Συνέχεια με email', 'Continue with email') + '</span></button>' +
      '<div class="auth-choice-guest">' + L('Θέλεις πρώτα να το δεις; ', 'Want to look around first? ') +
      '<button type="button" onclick="enterGuestMode()">' + L('Δοκίμασε χωρίς λογαριασμό', 'Try without an account') + '</button></div>';
    var back = document.getElementById('auth-back-btn');
    if (back) back.innerHTML = '<i class="fa-solid fa-chevron-left"></i> ' + L('Άλλος τρόπος σύνδεσης', 'Other sign-in options');
    var sub = document.getElementById('auth-subtitle');
    var card = document.getElementById('auth-card');
    if (sub && card && card.classList.contains('stage-choice')) {
      sub.textContent = L('Ένα πάτημα και ξεκινάς. Τα δεδομένα σου μένουν ασφαλή και συγχρονίζονται σε όλες τις συσκευές.',
        'One tap and you are in. Your data stays safe and syncs across your devices.');
    }
  }

  function setStage(stage) {
    var card = document.getElementById('auth-card');
    if (!card) return;
    ensureChoiceDom();
    card.classList.toggle('stage-choice', stage === 'choice');
    card.classList.toggle('stage-email', stage !== 'choice');
    var sub = document.getElementById('auth-subtitle');
    if (stage === 'choice') {
      renderChoice();
    } else {
      if (sub) {
        var tr = (typeof window !== 'undefined' && window.TRANSLATIONS && window.TRANSLATIONS[lang()]) || null;
        sub.textContent = (tr && tr.auth_welcome) || L('Καλώς ορίσατε! Συνδεθείτε για συγχρονισμό', 'Welcome! Sign in to sync');
      }
      if (typeof window.clearAuthStatus === 'function') { try { window.clearAuthStatus(); } catch (e) { } }
      var email = document.getElementById('auth-email');
      if (email) setTimeout(function () { try { (email.value ? document.getElementById('auth-password') : email).focus(); } catch (e) { } }, 120);
      renderChoice();
    }
  }

  async function google() {
    var btn = document.getElementById('auth-choice-google');
    var label = btn ? btn.innerHTML : '';
    if (btn) { btn.disabled = true; btn.innerHTML = GOOGLE_SVG + '<span>' + L('Σύνδεση σε εξέλιξη…', 'Signing in…') + '</span>'; }
    try {
      if (typeof window.handleGoogleAuth === 'function') await window.handleGoogleAuth();
    } finally {
      var b = document.getElementById('auth-choice-google');
      if (b) { b.disabled = false; b.innerHTML = label; }
    }
  }

  /** Called by showAuthOverlay() and on load when the overlay is up. */
  function onAuthShown() {
    setStage('choice');
    // Opened from inside the app: there is something to go back to.
    var close = document.getElementById('auth-card-close-btn');
    if (close) close.hidden = !(S().guestMode || S().currentUser);
    if (shouldShowWelcome(currentEnv())) showWelcome();
  }

  function init() {
    if (typeof document === 'undefined') return;
    setStage('choice');
    var env = currentEnv();
    if (!env.hasCachedUser && !env.guest && shouldShowWelcome(env)) showWelcome();
    ['auth-lang-el', 'auth-lang-en'].forEach(function (id) {
      var b = document.getElementById(id);
      if (b) b.addEventListener('click', function () { setTimeout(renderChoice, 0); });
    });
  }

  if (typeof document !== 'undefined') {
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
    else init();
  }

  var api = {
    shouldShowWelcome: shouldShowWelcome,
    showWelcome: showWelcome,
    next: next,
    finish: finish,
    toggleLang: toggleLang,
    setStage: setStage,
    renderChoice: renderChoice,
    google: google,
    onAuthShown: onAuthShown,
    init: init
  };
  if (typeof window !== 'undefined') window.WelcomeIntro = api;
  return api;
}));
