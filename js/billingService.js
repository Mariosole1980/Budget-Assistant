/**
 * js/billingService.js
 *
 * In-App Billing, Google Play Billing & Lifetime Premium Subsystem.
 * Extracted from app.js (Phase 14A Architectural Extraction).
 *
 * Features:
 * - Lifetime Premium modal & purchase flow UI
 * - Google Play Billing Plugin integration (Android native)
 * - Google Pay direct wallet flow (Web)
 * - Stripe checkout fallback & webhook confirmation
 * - Cloud premium status reconciliation & restore purchases
 * - UMD wrapper exposing globals to window and methods to Node tests
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory();
  } else {
    var exports = factory();
    Object.assign(root, exports);
  }
}(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

// ============================================================
// PRO PLAN CHOICE (Founders / yearly / for ever)
// ============================================================
// The plan picked on the PRO screen (planUpgradeView). Purchases read it.
let selectedProPlanKey = null;
let foundersStatus = null; // { total, taken, left, open } from /api/founders

function proPlans() {
  return (window.PremiumService && window.PremiumService.PRO_PLANS) || {
    founders: { key: 'founders', productId: 'premium_lifetime', type: 'INAPP', price: 14.99 },
    yearly: { key: 'yearly', productId: 'pro_yearly', type: 'SUBS', price: 12.99 },
    lifetime: { key: 'lifetime', productId: 'pro_lifetime', type: 'INAPP', price: 34.99 }
  };
}

function isNativePlatform() {
  return typeof window.Capacitor !== 'undefined' && typeof window.Capacitor.isNativePlatform === 'function' && window.Capacitor.isNativePlatform();
}

/** Plans that can be bought here: the yearly subscription only in the Android app. */
function availableProPlanKeys() {
  const keys = [];
  if (foundersStatus && foundersStatus.open) keys.push('founders');
  if (isNativePlatform()) keys.push('yearly');
  keys.push('lifetime');
  return keys;
}

function getSelectedProPlan() {
  const plans = proPlans();
  const keys = availableProPlanKeys();
  const key = keys.indexOf(selectedProPlanKey) >= 0 ? selectedProPlanKey : keys[0];
  return plans[key];
}

function setSelectedProPlan(key) {
  if (proPlans()[key]) selectedProPlanKey = key;
  updatePremiumUI();
}

function getFoundersStatus() { return foundersStatus; }

/** Loads the real Founders counter (cached 5 minutes), then redraws. */
async function loadFoundersStatus(force) {
  try {
    const cached = JSON.parse(localStorage.getItem('founders_status') || 'null');
    if (!force && cached && Date.now() - cached.at < 5 * 60000) {
      foundersStatus = cached.data;
      return foundersStatus;
    }
    if (!foundersStatus && cached) foundersStatus = cached.data;
  } catch (e) { }
  try {
    const res = await fetch(getBackendApiUrl('/api/founders'));
    const data = res.ok ? await res.json() : null;
    if (data && typeof data.open === 'boolean') {
      const changed = JSON.stringify(data) !== JSON.stringify(foundersStatus);
      foundersStatus = data;
      try { localStorage.setItem('founders_status', JSON.stringify({ at: Date.now(), data })); } catch (e) { }
      if (changed) updatePremiumUI();
    }
  } catch (e) { }
  return foundersStatus;
}

function euroLabel(n) { return Number(n).toFixed(2).replace('.', ',') + ' €'; }

// ============================================================
// PREMIUM MODAL & PURCHASE FLOW
// ============================================================
// Opens the Premium modal. If a featureKey is provided, it highlights the
// relevant feature (used by requirePremium() from gated features).
function openPremiumModal(featureKey) {
  updatePremiumUI();
  openModal('premium-modal');
  loadFoundersStatus(false);
}

// Updates the Premium modal + Settings Hub badge to reflect current status.
function updatePremiumUI() {
  // Purchase UI follows what was bought; a running trial still lets you buy.
  const active = (typeof hasPurchasedPro === 'function') ? hasPurchasedPro() : isPremium();
  const trial = (typeof getProTrialInfo === 'function') ? getProTrialInfo() : { active: false };
  const banner = document.getElementById('premium-active-banner');
  const buyBtn = document.getElementById('premium-purchase-btn');
  const cardBtn = document.getElementById('premium-pay-card-btn');
  const paypalBtn = document.getElementById('premium-pay-paypal-btn');
  const gplayBtn = document.getElementById('premium-pay-gplay-btn');
  const gpayBtn = document.getElementById('premium-pay-gpay-btn');
  const chooseHeading = document.querySelector('#premium-modal [data-i18n="premium_choose_payment"]');
  const badge = document.getElementById('hub-premium-badge');
  const subtitle = document.getElementById('hub-premium-subtitle');

  // NATIVE (Android): Google Play Billing is the ONLY payment channel. The Play
  // purchase sheet itself offers Card (Google Wallet), Google Pay and PayPal, so
  // the in-app Stripe/PayPal/web-Google-Pay options are hidden entirely.
  const isNative = typeof window.Capacitor !== 'undefined' &&
    typeof window.Capacitor.isNativePlatform === 'function' &&
    window.Capacitor.isNativePlatform();

  if (banner) banner.style.display = active ? 'block' : 'none';
  // PRO look in the header, and the welcome screen once after a purchase.
  if (typeof window.maybeShowProWelcome === 'function') {
    try { window.maybeShowProWelcome(); } catch (e) { console.warn('[Billing] PRO welcome failed:', e); }
  }
  if (typeof window.renderPlanUpgrade === 'function') {
    try { window.renderPlanUpgrade(); } catch (e) { console.warn('[Billing] plan render failed:', e); }
  }
  if (buyBtn) buyBtn.style.display = active ? 'none' : 'block';

  if (isNative) {
    if (cardBtn) cardBtn.style.display = 'none';
    if (paypalBtn) paypalBtn.style.display = 'none';
    if (gpayBtn) gpayBtn.style.display = 'none';
    if (gplayBtn) gplayBtn.style.display = 'none';
    if (chooseHeading && chooseHeading.parentElement) {
      chooseHeading.parentElement.style.display = 'none';
    }
  } else {
    if (cardBtn) cardBtn.style.display = active ? 'none' : 'flex';
    if (paypalBtn) paypalBtn.style.display = active ? 'none' : 'flex';
    if (gpayBtn) gpayBtn.style.display = active ? 'none' : 'flex';
    if (gplayBtn) gplayBtn.style.display = 'none';
    if (chooseHeading && chooseHeading.parentElement) {
      chooseHeading.parentElement.style.display = active ? 'none' : 'flex';
    }
  }
  const el = state.lang === 'el';
  if (badge) {
    badge.textContent = active ? (el ? 'Ενεργό' : 'Active')
      : trial.active ? (el ? 'Δοκιμή' : 'Trial')
        : (el ? 'Αναβάθμισε' : 'Upgrade');
    badge.style.background = active ? 'rgba(74,222,128,0.15)' : 'rgba(56,189,248,0.15)';
    badge.style.color = active ? '#4ade80' : '#38bdf8';
  }
  if (subtitle) {
    const p = state.userProfile || {};
    const yearlyUntil = !p.premium_active && p.pro_until ? new Date(p.pro_until) : null;
    subtitle.textContent = active
      ? (yearlyUntil && !isNaN(yearlyUntil.getTime())
        ? (el ? '✓ Ενεργό έως ' + yearlyUntil.toLocaleDateString('el-GR') + ', για όλο το σπίτι' : '✓ Active until ' + yearlyUntil.toLocaleDateString('en-GB') + ', for the whole household')
        : (el ? '✓ Ενεργό για πάντα, για όλο το σπίτι' : '✓ Active forever, for the whole household'))
      : (el ? 'Για όλο το σπίτι · ετήσιο ή εφάπαξ' : 'For the whole household · yearly or one-time');
    subtitle.style.color = active ? '#4ade80' : '';
  }
  // Web checkout buttons show the price of the chosen plan.
  const chosen = getSelectedProPlan();
  document.querySelectorAll('#premium-pay-section .pm-pay-price').forEach(function (n) { n.textContent = euroLabel(chosen.price); });
  if (typeof window !== 'undefined' && window.ProTrialService) {
    try { window.ProTrialService.renderMoreCard(); } catch (e) { }
  }

  const footnoteEl = document.querySelector('#premium-modal [data-i18n="premium_footnote"]');
  if (footnoteEl) {
    if (isNative) {
      footnoteEl.textContent = state.lang === 'el'
        ? 'Ασφαλείς συναλλαγές μέσω Google Play'
        : 'Secure transactions guaranteed via Google Play';
    } else {
      footnoteEl.textContent = state.lang === 'el'
        ? 'Ασφαλείς συναλλαγές μέσω Stripe'
        : 'Secure transactions guaranteed via Stripe';
    }
  }

  // The Google Play button is the ONLY purchase entry point on native, so its
  // label advertises the actual payment methods the user can pay with — the
  // Play purchase sheet itself offers Card (Google Wallet), Google Pay and
  // PayPal. Set here so OTA-only app.js updates reach native users even with
  // an old bundled translations file.
  const gplayLabelEl = document.querySelector('#premium-modal [data-i18n="premium_pay_gplay"]');
  const gplayDescEl = document.querySelector('#premium-modal [data-i18n="premium_pay_gplay_desc"]');
  if (isNative) {
    if (gplayLabelEl) {
      gplayLabelEl.textContent = state.lang === 'el'
        ? 'Πληρωμή με Κάρτα, Google Pay ή PayPal'
        : 'Pay with Card, Google Pay or PayPal';
    }
    if (gplayDescEl) {
      gplayDescEl.textContent = state.lang === 'el'
        ? 'Ασφαλής πληρωμή μέσω Google Play'
        : 'Secure checkout via Google Play';
    }
  }

  const restoreBtn = document.getElementById('premium-restore-btn');
  if (restoreBtn) {
    restoreBtn.style.display = (isNative && !active) ? 'block' : 'none';
  }
}

// Starts the premium purchase flow.
// - Native Android (Capacitor): Google Play Billing via the `capacitor-billing`
//   plugin is the ONLY payment channel — the Play purchase sheet itself offers
//   Card (Google Wallet), Google Pay and PayPal. The purchase token is verified
//   server-side by /api/play-billing.
// - Web / PWA: Stripe Checkout via /api/purchase (Card / Google Pay) or PayPal.
async function startPremiumPurchase(method = 'card') {
  if (isPremium()) {
    showSyncToast(state.lang === 'el' ? '✓ Είσαι ήδη Premium!' : '✓ You are already Premium!', 2500);
    return;
  }
  if (!state.currentUser) {
    showSyncToast(state.lang === 'el' ? '⚠️ Συνδέσου πρώτα για να αγοράσεις Premium.' : '⚠️ Please sign in first to purchase Premium.', 3500);
    return;
  }

  const btnId = method === 'paypal' ? 'premium-pay-paypal-btn' : (method === 'gplay' ? 'premium-pay-gplay-btn' : (method === 'gpay' ? 'premium-pay-gpay-btn' : 'premium-pay-card-btn'));
  const btn = document.getElementById(btnId) || document.getElementById('premium-purchase-btn');
  const originalHtml = btn ? btn.innerHTML : '';
  if (btn) {
    btn.disabled = true;
    btn.innerHTML = `<span style="display:flex;align-items:center;gap:8px;margin:auto;"><i class="fa-solid fa-spinner fa-spin"></i><span>${state.lang === 'el' ? 'Προετοιμασία...' : 'Preparing...'}</span></span>`;
  }

  try {
    const isNative = typeof window.Capacitor !== 'undefined' &&
      typeof window.Capacitor.isNativePlatform === 'function' &&
      window.Capacitor.isNativePlatform();

    // NATIVE (Android): Google Play Billing is the ONLY payment channel. The
    // method argument (card/paypal/gpay) is irrelevant in the app — those web
    // payment options are hidden there (see updatePremiumUI). The Play purchase
    // sheet itself offers Card (Google Wallet), Google Pay and PayPal.
    const plan = getSelectedProPlan();
    if (isNative) {
      const Billing = getBillingPlugin();
      if (Billing) {
        const handled = await purchasePremiumViaPlayBilling(Billing, plan);
        if (handled) return;
      }
      showSyncToast(
        state.lang === 'el'
          ? '⚠️ Το Google Play δεν είναι διαθέσιμο προς το παρόν. Δοκιμάστε ξανά σε λίγο.'
          : '⚠️ Google Play is currently unavailable. Please try again shortly.',
        4500
      );
      return;
    }

    // Web / PWA: the Google Play option is Android-only (the button is hidden on
    // web by updatePremiumUI; this branch guards old cached pages).
    if (method === 'gplay') {
      showSyncToast(
        state.lang === 'el'
          ? 'ℹ️ Το Google Play είναι διαθέσιμο μόνο στην Android εφαρμογή. Επιλέξτε «Κάρτα», «PayPal» ή «Google Pay».'
          : 'ℹ️ Google Play is only available in the Android app. Please choose Card, PayPal or Google Pay.',
        4500
      );
      return;
    }

    if (plan.type === 'SUBS') {
      showSyncToast(
        state.lang === 'el' ? 'ℹ️ Το ετήσιο PRO αγοράζεται από την εφαρμογή Android.' : 'ℹ️ PRO yearly is bought in the Android app.',
        4500
      );
      return;
    }

    // Card, Google Pay or PayPal web purchase flow
    await startWebPremiumPurchase(method, plan);
  } catch (err) {
    console.error('Premium purchase error:', err);
    showSyncToast(state.lang === 'el' ? '⚠️ Σφάλμα κατά την αγορά.' : '⚠️ Purchase error.', 3500);
  } finally {
    if (btn) {
      btn.disabled = false;
      btn.innerHTML = originalHtml;
    }
  }
}

// Web / PWA Stripe Checkout flow
async function startWebPremiumPurchase(method = 'card', plan = getSelectedProPlan()) {
  let accessToken = '';
  if (state.supabaseClient) {
    try {
      const { data } = await state.supabaseClient.auth.getSession();
      if (data && data.session && data.session.access_token) {
        accessToken = data.session.access_token;
      }
    } catch (e) {
      console.warn('Could not resolve session token for purchase:', e);
    }
  }
  if (!accessToken) {
    showSyncToast(state.lang === 'el' ? '⚠️ Συνδέσου πρώτα για να αγοράσεις Premium.' : '⚠️ Please sign in first to purchase Premium.', 3500);
    return;
  }

  const res = await fetch(getBackendApiUrl('/api/purchase'), {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'Authorization': 'Bearer ' + accessToken
    },
    body: JSON.stringify({ userId: state.currentUser.id, method: method, plan: plan.key })
  });
  const data = await res.json().catch(() => ({}));
  if (data && data.error === 'FOUNDERS_FULL') {
    foundersFullNotice();
    return;
  }

  if (res.ok && data.url) {
    // If in Capacitor Native, open in system browser
    if (typeof window.Capacitor !== 'undefined' && window.Capacitor.isNativePlatform && window.Capacitor.isNativePlatform()) {
      if (window.Capacitor.Plugins && window.Capacitor.Plugins.Browser) {
        // ANTI-FLICKER: Opening the in-app browser fires visibilitychange->hidden
        // + visualViewport resize, causing layout re-flow and visible flash.
        if (typeof window.stabilizeLayoutBeforeNativePicker === 'function') {
          window.stabilizeLayoutBeforeNativePicker();
        }
        await window.Capacitor.Plugins.Browser.open({ url: data.url });
        return;
      }
    }
    window.location.href = data.url;
    return;
  }

  console.warn('Premium purchase endpoint unavailable:', data);
  showSyncToast(
    state.lang === 'el'
      ? (data.error || '⚠️ Η πληρωμή δεν είναι ακόμα ενεργή. Επικοινώνησε με τον διαχειριστή.')
      : (data.error || '⚠️ Payment is not active yet. Please contact the administrator.'),
    5000
  );
}

// ============================================================
// GOOGLE PAY (direct wallet flow — NO Stripe Checkout redirect)
// ============================================================
// Opens the native Google Pay sheet (Google Pay API), then charges the
// returned Stripe token server-side via /api/gpay-purchase. The server
// creates + confirms a PaymentIntent and grants the Premium entitlement only
// after Stripe reports 'succeeded'.
async function startGooglePayPurchase() {
  if (isPremium()) {
    showSyncToast(state.lang === 'el' ? '✓ Είσαι ήδη Premium!' : '✓ You are already Premium!', 2500);
    return;
  }
  if (!state.currentUser) {
    showSyncToast(state.lang === 'el' ? '⚠️ Συνδέσου πρώτα για να αγοράσεις Premium.' : '⚠️ Please sign in first to purchase Premium.', 3500);
    return;
  }

  const btn = document.getElementById('premium-pay-gpay-btn') || document.getElementById('premium-purchase-btn');
  const originalHtml = btn ? btn.innerHTML : '';
  if (btn) {
    btn.disabled = true;
    btn.innerHTML = `<span style="display:flex;align-items:center;gap:8px;margin:auto;"><i class="fa-solid fa-spinner fa-spin"></i><span>${state.lang === 'el' ? 'Προετοιμασία...' : 'Preparing...'}</span></span>`;
  }

  try {
    const gpayPlan = getSelectedProPlan();
    if (gpayPlan.type === 'SUBS') {
      showSyncToast(state.lang === 'el' ? 'ℹ️ Το ετήσιο PRO αγοράζεται από την εφαρμογή Android.' : 'ℹ️ PRO yearly is bought in the Android app.', 4500);
      return;
    }
    // Google Pay sheet works on the web (Chrome/Android). On native Capacitor
    // the Play Billing / Card options are the right path.
    const isNative = typeof window.Capacitor !== 'undefined' &&
      typeof window.Capacitor.isNativePlatform === 'function' &&
      window.Capacitor.isNativePlatform();
    if (isNative) {
      // The Google Play button is the only payment path in the Android app — the
      // Play purchase sheet itself already offers Google Pay (plus Card/PayPal).
      showSyncToast(
        state.lang === 'el'
          ? 'ℹ️ Στο Android, η πληρωμή γίνεται μέσω Google Play (Κάρτα, Google Pay ή PayPal).'
          : 'ℹ️ On Android, payments go through Google Play (Card, Google Pay or PayPal).',
        4500
      );
      return;
    }

    // 1. Resolve the session token (server validates it before any charge).
    let accessToken = '';
    if (state.supabaseClient) {
      try {
        const { data } = await state.supabaseClient.auth.getSession();
        if (data && data.session && data.session.access_token) {
          accessToken = data.session.access_token;
        }
      } catch (e) {
        console.warn('Could not resolve session token for Google Pay:', e);
      }
    }
    if (!accessToken) {
      showSyncToast(state.lang === 'el' ? '⚠️ Συνδέσου πρώτα για να αγοράσεις Premium.' : '⚠️ Please sign in first to purchase Premium.', 3500);
      return;
    }

    // 2. Fetch the Stripe publishable key + environment from the server.
    const cfgRes = await fetch(getBackendApiUrl('/api/gpay-purchase'), {
      method: 'GET',
      headers: { 'Authorization': 'Bearer ' + accessToken }
    });
    const cfgData = await cfgRes.json().catch(() => ({}));
    if (!cfgRes.ok || !cfgData.publishableKey) {
      showSyncToast(
        state.lang === 'el'
          ? '⚠️ Το Google Pay δεν είναι έτοιμο ακόμα. Επιλέξτε «Κάρτα» ή «PayPal».'
          : '⚠️ Google Pay is not ready yet. Please use Card or PayPal.',
        4500
      );
      return;
    }

    // 3. Load the Google Pay JS SDK (idempotent).
    await loadGooglePayScript();
    const paymentsApi = window.google && window.google.payments && window.google.payments.api;
    if (!paymentsApi) {
      showSyncToast(
        state.lang === 'el'
          ? '⚠️ Το Google Pay δεν υποστηρίζεται σε αυτό το πρόγραμμα.'
          : '⚠️ Google Pay is not supported on this browser.',
        4000
      );
      return;
    }

    const client = new paymentsApi.PaymentsClient({ environment: cfgData.environment });
    const cardMethod = buildGooglePayCardMethod(cfgData.publishableKey);

    // 4. Check that Google Pay is available on this device/browser.
    const ready = await client.isReadyToPay({
      apiVersion: 2,
      apiVersionMinor: 0,
      allowedPaymentMethods: [cardMethod]
    });
    if (!ready || !ready.result) {
      showSyncToast(
        state.lang === 'el'
          ? 'ℹ️ Το Google Pay δεν είναι διαθέσιμο σε αυτή τη συσκευή. Επιλέξτε «Κάρτα» ή «PayPal».'
          : 'ℹ️ Google Pay is not available on this device. Please choose Card or PayPal.',
        4500
      );
      return;
    }

    // 5. Open the native Google Pay sheet.
    const paymentData = await client.loadPaymentData({
      apiVersion: 2,
      apiVersionMinor: 0,
      allowedPaymentMethods: [cardMethod],
      merchantInfo: { merchantName: 'MKlogic' },
      transactionInfo: {
        totalPriceStatus: 'FINAL',
        totalPrice: gpayPlan.price.toFixed(2),
        currencyCode: 'EUR',
        countryCode: 'GR'
      }
    });

    // 6. Extract the Stripe token from the Google Pay response.
    const tokenization = paymentData && paymentData.paymentMethodData && paymentData.paymentMethodData.tokenizationData;
    const rawToken = tokenization && tokenization.token ? tokenization.token : '';
    let gpayTokenId = rawToken;
    try {
      const parsed = JSON.parse(rawToken);
      gpayTokenId = parsed.id || parsed;
    } catch (e) { /* token is a plain string */ }
    if (!gpayTokenId) {
      showSyncToast(state.lang === 'el' ? '⚠️ Σφάλμα κατά την πληρωμή. Δοκιμάστε ξανά.' : '⚠️ Payment error. Please try again.', 4000);
      return;
    }

    // 7. Charge server-side (PaymentIntent + entitlement grant).
    const res = await fetch(getBackendApiUrl('/api/gpay-purchase'), {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': 'Bearer ' + accessToken
      },
      body: JSON.stringify({ userId: state.currentUser.id, token: gpayTokenId, plan: gpayPlan.key })
    });
    const data = await res.json().catch(() => ({}));
    if (data && data.error === 'FOUNDERS_FULL') {
      foundersFullNotice();
      return;
    }

    if (res.ok && data.success) {
      showSyncToast(
        state.lang === 'el'
          ? '🎉 Το Premium ενεργοποιήθηκε μέσω Google Pay! Ευχαριστούμε!'
          : '🎉 Premium activated via Google Pay! Thank you!',
        5000
      );
      if (state.currentUser && typeof loadUserProfiles === 'function') {
        try {
          await loadUserProfiles(state.currentUser);
          updatePremiumUI();
        } catch (e) { console.warn('Profile refresh after Google Pay:', e); }
      }
    } else if (data.error === 'requires_action') {
      showSyncToast(
        state.lang === 'el'
          ? '⚠️ Η τράπεζα ζήτησε επιπλέον επιβεβαίωση (3D Secure). Δοκιμάστε με «Πληρωμή με Κάρτα».'
          : '⚠️ Your bank requested additional verification (3D Secure). Please try "Pay with Card".',
        5000
      );
    } else {
      const msg = data.error === 'payment_failed'
        ? (state.lang === 'el' ? 'Η πληρωμή δεν ολοκληρώθηκε. Δοκιμάστε ξανά.' : 'Payment could not be completed. Please try again.')
        : (data.error || (state.lang === 'el' ? 'Η πληρωμή δεν ολοκληρώθηκε.' : 'Payment could not be completed.'));
      showSyncToast('⚠️ ' + msg, 5000);
    }
  } catch (err) {
    // Google Pay sheet dismissed by the user → silent (no scary error).
    if (err && (err.statusCode === 'CANCELED' || err.statusMessage === 'CANCELED')) {
      console.log('Google Pay sheet dismissed by the user.');
    } else {
      console.error('Google Pay purchase error:', err);
      showSyncToast(state.lang === 'el' ? '⚠️ Σφάλμα κατά την πληρωμή.' : '⚠️ Payment error.', 3500);
    }
  } finally {
    if (btn) {
      btn.disabled = false;
      btn.innerHTML = originalHtml;
    }
  }
}

// Build the CARD payment method for the Google Pay API (Stripe gateway).
function buildGooglePayCardMethod(publishableKey) {
  return {
    type: 'CARD',
    parameters: {
      allowedAuthMethods: ['PAN_ONLY', 'CRYPTOGRAM_3DS'],
      allowedCardNetworks: ['VISA', 'MASTERCARD', 'AMEX', 'DISCOVER']
    },
    tokenizationSpecification: {
      type: 'PAYMENT_GATEWAY',
      parameters: {
        gateway: 'stripe',
        'stripe:version': '2024-06-20',
        'stripe:publishableKey': publishableKey
      }
    }
  };
}

// Load the Google Pay JS SDK once (idempotent).
function loadGooglePayScript() {
  return new Promise((resolve, reject) => {
    if (window.google && window.google.payments) {
      resolve();
      return;
    }
    const existing = document.querySelector('script[src="https://pay.google.com/gp/p/js/pay.js"]');
    if (existing) {
      existing.addEventListener('load', resolve);
      existing.addEventListener('error', () => reject(new Error('Google Pay SDK failed to load.')));
      return;
    }
    const s = document.createElement('script');
    s.src = 'https://pay.google.com/gp/p/js/pay.js';
    s.async = true;
    s.onload = resolve;
    s.onerror = () => reject(new Error('Google Pay SDK failed to load.'));
    document.head.appendChild(s);
  });
}

// Resolve the capacitor-billing plugin (BillingPlugin) if present on native.
function getBillingPlugin() {
  if (typeof window.Capacitor === 'undefined') return null;
  if (window.Capacitor.Plugins) {
    if (window.Capacitor.Plugins.BillingPlugin) return window.Capacitor.Plugins.BillingPlugin;
    if (window.Capacitor.Plugins.Billing) return window.Capacitor.Plugins.Billing;
  }
  if (typeof window.Capacitor.registerPlugin === 'function') {
    try {
      const p = window.Capacitor.registerPlugin('BillingPlugin');
      if (p) return p;
    } catch (e) { }
    try {
      const p2 = window.Capacitor.registerPlugin('Billing');
      if (p2) return p2;
    } catch (e) { }
  }
  return null;
}

// Native Android purchase via Google Play Billing. Launches the Play purchase
// sheet for the Premium Lifetime one-time product, then verifies the returned
// purchase token server-side and grants the entitlement.
async function purchasePremiumViaPlayBilling(Billing, plan = getSelectedProPlan()) {
  if (plan.type === 'SUBS') return purchaseProYearly(Billing, plan);
  const PRODUCT_ID = plan.productId; // premium_lifetime (Founders) or pro_lifetime (for ever)
  const PRODUCT_TYPE = 'INAPP'; // one-time purchase

  try {
    playFlowStartedAt = Date.now();
    const result = await Billing.launchBillingFlow({
      product: PRODUCT_ID,
      type: PRODUCT_TYPE
    });
    playFlowStartedAt = 0;

    if (!result || result.value === 'web') {
      return false; // Fallback to Stripe
    }

    const purchaseToken = result.purchaseToken;
    if (!purchaseToken) {
      console.warn('Play Billing purchase resolved without a purchaseToken:', result);
      return false; // Fallback to Stripe
    }
    await finishPlayPurchase(Billing, purchaseToken, PRODUCT_ID);
    return true;
  } catch (err) {
    const rawMsg = (err && (err.message || err.errorMessage)) || String(err);
    const errMsg = rawMsg.toLowerCase();
    console.warn('Play Billing purchase error:', err);

    if (errMsg.includes('user_canceled') || errMsg.includes('user canceled') || errMsg.includes('user cancelled') || errMsg.includes('purchase canceled')) {
      showSyncToast(state.lang === 'el' ? 'Η αγορά ακυρώθηκε.' : 'Purchase cancelled.', 3000);
      return true;
    }

    if (errMsg.includes('error retrieving product details')) {
      // queryProductDetailsAsync returned no product: a Play Console setup issue.
      console.warn('Play Billing: product ' + PRODUCT_ID + ' not found:', rawMsg);
      showSyncToast(
        state.lang === 'el'
          ? '⚠️ Αυτό το πακέτο δεν είναι ακόμα διαθέσιμο στο Google Play. Δοκίμασε ξανά αργότερα.'
          : '⚠️ This plan is not available in Google Play yet. Please try again later.',
        6000
      );
      return true;
    }

    showSyncToast(
      state.lang === 'el'
        ? `⚠️ Google Play: ${rawMsg}`
        : `⚠️ Google Play: ${rawMsg}`,
      5000
    );
    return true;
  }
}

// The key that keeps a paid purchase on this phone until the server confirms PRO.
function pendingPlayKey() {
  return state.currentUser ? 'pending_play_purchase_' + state.currentUser.id : null;
}

function billingWait(ms) { return new Promise(function (r) { setTimeout(r, ms); }); }

// Verify with a few retries: a short network or server hiccup must not leave a
// paying customer without PRO.
async function verifyPlayWithRetry(purchaseToken, productId) {
  let ver = { ok: false, error: 'unknown' };
  const delays = [0, 2000, 5000];
  for (let i = 0; i < delays.length; i++) {
    if (delays[i]) await billingWait(delays[i]);
    ver = await verifyPlayBillingPurchase(purchaseToken, productId);
    if (ver.ok) return ver;
    // A refusal from the server (test purchase, bad token) will not change.
    if (ver.status && ver.status >= 400 && ver.status < 500 && ver.status !== 408 && ver.status !== 429) return ver;
  }
  return ver;
}

// After the Play sheet returns a purchase (or the app finds one at start):
// keep the token on the phone, have the server grant PRO and acknowledge it,
// then welcome the user. The token is forgotten only after the server confirms.
async function finishPlayPurchase(Billing, purchaseToken, productId, opts) {
  const quiet = !!(opts && opts.quiet);
  const key = pendingPlayKey();
  try {
    if (key) localStorage.setItem(key, JSON.stringify({ purchaseToken, productId, at: new Date().toISOString(), attempts: 0 }));
  } catch (e) { }

  const ver = await verifyPlayWithRetry(purchaseToken, productId);
  if (ver.ok) {
    try { if (key) localStorage.removeItem(key); } catch (e) { }
    // The server acknowledged it already; this is a second safety net.
    if (Billing && typeof Billing.sendAck === 'function') {
      try { await Billing.sendAck({ purchaseToken }); } catch (e) { }
    }
    await loadUserProfiles(state.currentUser);
    updatePremiumUI();
    if (typeof loadFoundersStatus === 'function') loadFoundersStatus(true);
    if (!ver.already && typeof window.showProWelcome === 'function') {
      window.showProWelcome({ productId, fresh: true });
    } else if (!quiet) {
      showSyncToast(state.lang === 'el' ? '✓ Το PRO ενεργοποιήθηκε!' : '✓ PRO activated!', 3000);
    }
    return true;
  }

  console.warn('Play Billing verification failed after purchase:', ver.error);
  try {
    if (key) {
      const stored = JSON.parse(localStorage.getItem(key) || 'null') || { purchaseToken, productId, at: new Date().toISOString() };
      stored.attempts = (stored.attempts || 0) + 1;
      stored.lastError = ver.error || 'unknown';
      localStorage.setItem(key, JSON.stringify(stored));
    }
  } catch (e) { }
  if (!quiet) {
    // The customer has paid: say so plainly. The owner was alerted by the
    // server, and the app retries by itself (in a minute and at every start).
    showSyncToast(
      state.lang === 'el'
        ? 'Η πληρωμή σου έγινε. Η ενεργοποίηση του PRO καθυστερεί λίγο και θα ολοκληρωθεί αυτόματα. Δεν θα χρεωθείς ξανά.'
        : 'Your payment went through. PRO activation is taking a little longer and will finish by itself. You will not be charged again.',
      8000
    );
    setTimeout(function () { recoverPendingPlayPurchase().catch(function () { }); }, 60000);
  }
  return false;
}

// At app start (Android): ask Google Play for purchases this phone's Play
// account holds. One that is paid but not acknowledged never reached our
// server (payment finished later, or the app was closed during payment), so
// it is sent now. Needs the PlayPurchases native plugin (new app versions).
let playStoreCheckDone = false;
let playFlowStartedAt = 0;
async function recoverPlayStorePurchases(force) {
  if ((playStoreCheckDone && !force) || !state.currentUser || !state.supabaseClient || state.guestMode) return false;
  if (!isNativeApp()) return false;
  const Plugin = window.Capacitor && window.Capacitor.Plugins ? window.Capacitor.Plugins.PlayPurchases : null;
  if (!Plugin || typeof Plugin.queryPurchases !== 'function') return false;
  playStoreCheckDone = true;
  const oneTime = ['premium_lifetime', 'pro_lifetime'];
  let found = false;
  for (const type of ['INAPP', 'SUBS']) {
    let res = null;
    try { res = await Plugin.queryPurchases({ type }); } catch (e) { console.warn('[Billing] queryPurchases ' + type + ':', e); continue; }
    const list = (res && res.purchases) || [];
    for (const p of list) {
      if (!p || !p.purchased || p.acknowledged || !p.purchaseToken) continue;
      const productId = (p.products || [])[0];
      if (!productId) continue;
      found = true;
      if (oneTime.includes(productId)) {
        await finishPlayPurchase(getBillingPlugin(), p.purchaseToken, productId, { quiet: true });
      } else {
        const r = await postPlayBilling({ purchaseToken: p.purchaseToken, productId }).catch(function () { return null; });
        if (r && r.ok) {
          await loadUserProfiles(state.currentUser);
          updatePremiumUI();
          if (productId === 'pro_yearly' && typeof window.showProWelcome === 'function') window.showProWelcome({ productId, fresh: true });
        }
      }
    }
  }
  return found;
}

// Verify a Google Play purchase token server-side (/api/play-billing) and grant
// the Premium entitlement. Returns { ok, error } — ok=true only when the server
// confirmed premium_active. The error is the server-provided reason (so the UI
// can show exactly why activation failed).
async function verifyPlayBillingPurchase(purchaseToken, productId) {
  if (!state.currentUser || !state.supabaseClient) return { ok: false, error: 'not_authenticated' };
  try {
    const { data: sessionData } = await state.supabaseClient.auth.getSession();
    const token = sessionData && sessionData.session ? sessionData.session.access_token : null;
    if (!token) return { ok: false, error: 'no_session' };

    const res = await fetch(getBackendApiUrl('/api/play-billing'), {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${token}`
      },
      body: JSON.stringify({ purchaseToken, productId })
    });
    let data = {};
    try { data = await res.json(); } catch (e) { }
    if (!res.ok) {
      const reason = (data && data.error) || `HTTP ${res.status}`;
      console.warn('Play Billing verification failed:', res.status, data);
      return { ok: false, error: reason, status: res.status };
    }
    return { ok: !!(data.ok && data.premium_active), error: (data && data.error) || null, already: !!data.already, founders: data.founders || null };
  } catch (err) {
    console.warn('Play Billing verification error:', err.message);
    return { ok: false, error: (err && err.message) || 'network_error' };
  }
}

// Re-verifies any locally-stored Google Play purchase token that previously
// completed but failed activation (e.g. a transient server/permissions error).
// Idempotent and safe to call on restore and on login. The stored token is
// removed only after the server confirms the entitlement.
async function recoverPendingPlayPurchase() {
  if (!state.currentUser || !state.supabaseClient) return false;
  const key = 'pending_play_purchase_' + state.currentUser.id;
  let stored = null;
  try {
    stored = JSON.parse(localStorage.getItem(key) || 'null');
  } catch (e) { stored = null; }
  if (!stored || !stored.purchaseToken) return false;

  // Sent even when PRO is already on: the server then only acknowledges the
  // purchase with Google (an unacknowledged one is refunded after 3 days).
  // Cap auto-retries to avoid hammering the endpoint on every login; the user
  // can still trigger a manual retry via "Restore purchase".
  if ((stored.attempts || 0) >= 30) return false;

  const productId = stored.productId || 'premium_lifetime';
  const ver = await verifyPlayBillingPurchase(stored.purchaseToken, productId);
  if (ver.ok) {
    try { localStorage.removeItem(key); } catch (e) { }
    await loadUserProfiles(state.currentUser);
    updatePremiumUI();
    if (!ver.already && typeof window.showProWelcome === 'function') window.showProWelcome({ productId, fresh: true });
    return true;
  }
  // Keep the token for a later retry.
  try {
    stored.attempts = (stored.attempts || 0) + 1;
    stored.lastError = ver.error || 'unknown';
    localStorage.setItem(key, JSON.stringify(stored));
  } catch (e) { }
  return false;
}

// Restores a previously purchased Premium (Android / Google Play).
async function restorePremiumPurchase() {
  if (!state.currentUser) {
    showSyncToast(state.lang === 'el' ? '⚠️ Συνδέσου πρώτα για να επαναφέρεις το Premium.' : '⚠️ Please sign in first to restore Premium.', 3500);
    return;
  }

  // Native Android: the capacitor-billing plugin has no restorePurchases()
  // method, so we rely on server-side reconciliation (/api/premium-status).
  // That endpoint re-reads the profile (source of truth) and reconciles any
  // previously granted entitlement, so a reinstall / re-login picks it up.
  if (typeof window.Capacitor !== 'undefined' && window.Capacitor.isNativePlatform && window.Capacitor.isNativePlatform()) {
    // First re-verify any locally-stored Play purchase that previously
    // completed but failed activation, then run the server reconciliation.
    const playRecovered = await recoverPendingPlayPurchase();
    const restored = playRecovered || await reconcilePremiumPurchase();
    await loadUserProfiles(state.currentUser);
    updatePremiumUI();
    if (restored || isPremium()) {
      showSyncToast(state.lang === 'el' ? '✓ Το Premium επαναφέρθηκε.' : '✓ Premium restored.', 3000);
    } else {
      showSyncToast(state.lang === 'el' ? '⚠️ Δεν βρέθηκε ενεργό Premium.' : '⚠️ No active Premium found.', 3500);
    }
    return;
  }

  // Web: first try server-side reconciliation (/api/premium-status). This
  // queries Stripe for the user's paid sessions and grants the entitlement if
  // the webhook was lost. Then re-fetch the profile (server is source of truth).
  await reconcilePremiumPurchase();
  await loadUserProfiles(state.currentUser);
  updatePremiumUI();
  showSyncToast(state.lang === 'el' ? '✓ Το Premium ανανεώθηκε.' : '✓ Premium refreshed.', 2500);
}

// Call the server-side reconciliation endpoint. It queries Stripe for the
// authenticated user's paid Checkout Sessions and grants the entitlement if a
// paid session exists but the profile isn't premium (webhook-lost recovery).
// Returns true if the server reported premium_active after reconciliation.
async function reconcilePremiumPurchase() {
  if (!state.currentUser || !state.supabaseClient) return false;
  try {
    const { data: sessionData } = await state.supabaseClient.auth.getSession();
    const token = sessionData && sessionData.session ? sessionData.session.access_token : null;
    if (!token) return false;

    // Short retry loop: the webhook may still be processing, so give it a few
    // attempts before giving up. Each attempt is idempotent.
    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        const res = await fetch(getBackendApiUrl('/api/premium-status'), {
          method: 'GET',
          headers: { 'Authorization': `Bearer ${token}` }
        });
        if (res.ok) {
          const data = await res.json().catch(() => ({}));
          if (data && data.premium_active) {
            return true;
          }
        }
      } catch (err) {
        console.warn('Premium reconciliation attempt failed:', err.message);
      }
      if (attempt < 2) {
        await new Promise(r => setTimeout(r, 1500));
      }
    }
    return false;
  } catch (err) {
    console.warn('Premium reconciliation error:', err);
    return false;
  }
}

// ---------------------------------------------------------------------------
// AI Plus — monthly Google Play subscription (product ai_plus_monthly).
// The server (functions/api/_play_subscriptions.js) verifies the token, links
// it to this account and sets profiles.ai_plus_until to the paid period's end.
// ---------------------------------------------------------------------------
const AI_PLUS_PRODUCT_ID = 'ai_plus_monthly';
const AI_PLUS_REFRESH_KEY = 'ai_plus_refreshed_at';

function isNativeApp() {
  return typeof window.Capacitor !== 'undefined' && typeof window.Capacitor.isNativePlatform === 'function' && window.Capacitor.isNativePlatform();
}

async function postPlayBilling(body) {
  const { data: sessionData } = await state.supabaseClient.auth.getSession();
  const token = sessionData && sessionData.session ? sessionData.session.access_token : null;
  if (!token) return { ok: false, error: 'no_session' };
  const res = await fetch(getBackendApiUrl('/api/play-billing'), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${token}` },
    body: JSON.stringify(body)
  });
  let data = {};
  try { data = await res.json(); } catch (e) { }
  return Object.assign({ httpStatus: res.status }, data);
}

async function purchaseAiPlus() {
  const isEl = state.lang === 'el';
  if (!state.currentUser || !state.supabaseClient) {
    showSyncToast(isEl ? '⚠️ Συνδέσου πρώτα.' : '⚠️ Please sign in first.', 3000);
    return;
  }
  const Billing = isNativeApp() ? getBillingPlugin() : null;
  if (!Billing) {
    showSyncToast(isEl ? 'Το AI Plus αγοράζεται από την εφαρμογή Android.' : 'AI Plus is bought in the Android app.', 3500);
    return;
  }
  let purchaseToken = null;
  try {
    const result = await Billing.launchBillingFlow({ product: AI_PLUS_PRODUCT_ID, type: 'SUBS' });
    purchaseToken = result && result.purchaseToken;
  } catch (err) {
    const msg = ((err && (err.message || err.errorMessage)) || String(err)).toLowerCase();
    if (msg.includes('cancel')) {
      showSyncToast(isEl ? 'Η αγορά ακυρώθηκε.' : 'Purchase cancelled.', 2500);
    } else {
      console.warn('AI Plus purchase error:', err);
      showSyncToast('⚠️ Google Play: ' + ((err && err.message) || err), 5000);
    }
    return;
  }
  if (!purchaseToken) return;
  try { await Billing.sendAck({ purchaseToken }); } catch (e) { /* the server acknowledges too */ }

  let ver = null;
  try { ver = await postPlayBilling({ purchaseToken, productId: AI_PLUS_PRODUCT_ID }); } catch (e) { ver = { ok: false, error: e.message }; }
  if (ver && ver.ok) {
    try { localStorage.setItem(AI_PLUS_REFRESH_KEY, String(Date.now())); } catch (e) { }
    await loadUserProfiles(state.currentUser);
    updatePremiumUI();
    showSyncToast(isEl ? '✓ Το AI Plus ενεργοποιήθηκε!' : '✓ AI Plus activated!', 3000);
  } else {
    // Charged but not activated yet: keep the token to retry on next start.
    try {
      localStorage.setItem('pending_ai_plus_' + state.currentUser.id, JSON.stringify({ purchaseToken, at: new Date().toISOString() }));
    } catch (e) { }
    const reason = (ver && ver.error) || (isEl ? 'άγνωστο σφάλμα' : 'unknown error');
    showSyncToast(isEl ? `⚠️ Η συνδρομή ολοκληρώθηκε, αλλά η ενεργοποίηση απέτυχε: ${reason}` : `⚠️ Subscribed, but activation failed: ${reason}`, 7000);
  }
}

/**
 * On app start: re-check AI Plus with Google when it renews soon or has just
 * ended (renewal, cancellation or refund), and retry a purchase that was paid
 * but not activated. At most every 6 hours.
 */
async function refreshAiPlusIfNeeded() {
  if (!state.currentUser || !state.supabaseClient) return false;
  const pendingKey = 'pending_ai_plus_' + state.currentUser.id;
  let pending = null;
  try { pending = JSON.parse(localStorage.getItem(pendingKey) || 'null'); } catch (e) { }
  const profile = state.userProfile || {};
  const until = profile.ai_plus_until ? Date.parse(profile.ai_plus_until) : NaN;
  const now = Date.now();
  const nearEnd = !isNaN(until) && until - now < 2 * 86400000 && now - until < 60 * 86400000;
  if (!pending && !nearEnd) return false;
  let last = 0;
  try { last = Number(localStorage.getItem(AI_PLUS_REFRESH_KEY) || 0); } catch (e) { }
  if (!pending && now - last < 6 * 3600000) return false;
  try { localStorage.setItem(AI_PLUS_REFRESH_KEY, String(now)); } catch (e) { }

  try {
    const res = pending
      ? await postPlayBilling({ purchaseToken: pending.purchaseToken, productId: AI_PLUS_PRODUCT_ID })
      : await postPlayBilling({ action: 'refresh_ai_plus' });
    if (pending && res && res.ok) { try { localStorage.removeItem(pendingKey); } catch (e) { } }
    const newUntil = res && Object.prototype.hasOwnProperty.call(res, 'ai_plus_until') ? res.ai_plus_until : undefined;
    if (newUntil !== undefined && newUntil !== profile.ai_plus_until) {
      await loadUserProfiles(state.currentUser);
      updatePremiumUI();
    }
    return !!(res && res.ok);
  } catch (e) {
    console.warn('AI Plus refresh failed:', e);
    return false;
  }
}

// ---------------------------------------------------------------------------
// PRO yearly — Google Play subscription (product pro_yearly). The server sets
// profiles.pro_until to the paid period's end; it covers the whole household.
// ---------------------------------------------------------------------------
const PRO_YEARLY_REFRESH_KEY = 'pro_yearly_refreshed_at';

async function purchaseProYearly(Billing, plan) {
  const isEl = state.lang === 'el';
  const productId = (plan && plan.productId) || 'pro_yearly';
  let purchaseToken = null;
  try {
    playFlowStartedAt = Date.now();
    const result = await Billing.launchBillingFlow({ product: productId, type: 'SUBS' });
    playFlowStartedAt = 0;
    purchaseToken = result && result.purchaseToken;
  } catch (err) {
    const msg = ((err && (err.message || err.errorMessage)) || String(err)).toLowerCase();
    if (msg.includes('cancel')) {
      showSyncToast(isEl ? 'Η αγορά ακυρώθηκε.' : 'Purchase cancelled.', 2500);
    } else if (msg.includes('error retrieving product details')) {
      showSyncToast(isEl ? '⚠️ Το ετήσιο PRO δεν είναι ακόμα διαθέσιμο στο Google Play.' : '⚠️ PRO yearly is not available in Google Play yet.', 6000);
    } else {
      console.warn('PRO yearly purchase error:', err);
      showSyncToast('⚠️ Google Play: ' + ((err && err.message) || err), 5000);
    }
    return true;
  }
  if (!purchaseToken) return true;

  let ver = null;
  try { ver = await postPlayBilling({ purchaseToken, productId }); } catch (e) { ver = { ok: false, error: e.message }; }
  if (ver && ver.ok) {
    try { localStorage.setItem(PRO_YEARLY_REFRESH_KEY, String(Date.now())); } catch (e) { }
    try { await Billing.sendAck({ purchaseToken }); } catch (e) { /* the server acknowledged it */ }
    await loadUserProfiles(state.currentUser);
    updatePremiumUI();
    if (typeof window.showProWelcome === 'function') window.showProWelcome({ productId, fresh: true });
    else showSyncToast(isEl ? '✓ Το PRO ενεργοποιήθηκε!' : '✓ PRO activated!', 3000);
  } else {
    try {
      localStorage.setItem('pending_pro_yearly_' + state.currentUser.id, JSON.stringify({ purchaseToken, at: new Date().toISOString() }));
    } catch (e) { }
    console.warn('PRO yearly activation failed:', ver && ver.error);
    showSyncToast(isEl
      ? 'Η πληρωμή σου έγινε. Η ενεργοποίηση του PRO καθυστερεί λίγο και θα ολοκληρωθεί αυτόματα. Δεν θα χρεωθείς ξανά.'
      : 'Your payment went through. PRO activation is taking a little longer and will finish by itself. You will not be charged again.', 8000);
  }
  return true;
}

/**
 * On app start: re-check PRO yearly with Google when it renews soon or has just
 * ended, and retry a purchase that was paid but not activated. At most every 6 hours.
 */
async function refreshProYearlyIfNeeded() {
  if (!state.currentUser || !state.supabaseClient) return false;
  const pendingKey = 'pending_pro_yearly_' + state.currentUser.id;
  let pending = null;
  try { pending = JSON.parse(localStorage.getItem(pendingKey) || 'null'); } catch (e) { }
  const profile = state.userProfile || {};
  const until = profile.pro_until ? Date.parse(profile.pro_until) : NaN;
  const now = Date.now();
  const nearEnd = !isNaN(until) && until - now < 3 * 86400000 && now - until < 60 * 86400000;
  if (!pending && !nearEnd) return false;
  let last = 0;
  try { last = Number(localStorage.getItem(PRO_YEARLY_REFRESH_KEY) || 0); } catch (e) { }
  if (!pending && now - last < 6 * 3600000) return false;
  try { localStorage.setItem(PRO_YEARLY_REFRESH_KEY, String(now)); } catch (e) { }

  try {
    const res = pending
      ? await postPlayBilling({ purchaseToken: pending.purchaseToken, productId: 'pro_yearly' })
      : await postPlayBilling({ action: 'refresh_pro_yearly' });
    if (pending && res && res.ok) { try { localStorage.removeItem(pendingKey); } catch (e) { } }
    const newUntil = res && Object.prototype.hasOwnProperty.call(res, 'pro_until') ? res.pro_until : undefined;
    if (newUntil !== undefined && newUntil !== profile.pro_until) {
      await loadUserProfiles(state.currentUser);
      updatePremiumUI();
    }
    return !!(res && res.ok);
  } catch (e) {
    console.warn('PRO yearly refresh failed:', e);
    return false;
  }
}

function openPlaySubscriptions(sku) {
  const url = 'https://play.google.com/store/account/subscriptions?sku=' + sku + '&package=com.budgetassistant.app';
  try {
    if (window.Capacitor && window.Capacitor.Plugins && window.Capacitor.Plugins.Browser) {
      window.Capacitor.Plugins.Browser.open({ url });
      return;
    }
  } catch (e) { }
  window.open(url, '_blank');
}

function manageProSubscription() {
  openPlaySubscriptions('pro_yearly');
}

function foundersFullNotice() {
  loadFoundersStatus(true).then(function () { updatePremiumUI(); });
  showSyncToast(
    state.lang === 'el'
      ? 'Οι 50 θέσεις Founders μόλις εξαντλήθηκαν. Διάλεξε ένα από τα άλλα πακέτα.'
      : 'The 50 Founders places have just run out. Please pick another plan.',
    5000
  );
}

function manageAiPlusSubscription() {
  const url = 'https://play.google.com/store/account/subscriptions?sku=' + AI_PLUS_PRODUCT_ID + '&package=com.budgetassistant.app';
  try {
    if (window.Capacitor && window.Capacitor.Plugins && window.Capacitor.Plugins.Browser) {
      window.Capacitor.Plugins.Browser.open({ url });
      return;
    }
  } catch (e) { }
  window.open(url, '_blank');
}

  // UMD Exports & Window Bindings
  if (typeof window !== 'undefined') {
    window.purchaseAiPlus = purchaseAiPlus;
    window.refreshAiPlusIfNeeded = refreshAiPlusIfNeeded;
    window.manageAiPlusSubscription = manageAiPlusSubscription;
    window.refreshProYearlyIfNeeded = refreshProYearlyIfNeeded;
    window.recoverPlayStorePurchases = recoverPlayStorePurchases;
    // Back from the Play sheet without an answer (the payment finished later,
    // or the phone restarted the app screen): look at Google Play again.
    if (typeof document !== 'undefined' && typeof document.addEventListener === 'function') document.addEventListener('visibilitychange', function () {
      if (document.visibilityState !== 'visible' || !playFlowStartedAt) return;
      if (Date.now() - playFlowStartedAt > 30 * 60000) { playFlowStartedAt = 0; return; }
      setTimeout(function () { recoverPlayStorePurchases(true).catch(function () { }); }, 4000);
    });
    window.manageProSubscription = manageProSubscription;
    window.setSelectedProPlan = setSelectedProPlan;
    window.getSelectedProPlan = getSelectedProPlan;
    window.getFoundersStatus = getFoundersStatus;
    window.loadFoundersStatus = loadFoundersStatus;
    window.availableProPlanKeys = availableProPlanKeys;
    window.openPremiumModal = openPremiumModal;
    window.updatePremiumUI = updatePremiumUI;
    window.startPremiumPurchase = startPremiumPurchase;
    window.startGooglePayPurchase = startGooglePayPurchase;
    window.restorePremiumPurchase = restorePremiumPurchase;
    window.reconcilePremiumPurchase = reconcilePremiumPurchase;
    window.reconcileCloudPremiumStatus = reconcilePremiumPurchase;
  }

  return {
    openPremiumModal: openPremiumModal,
    updatePremiumUI: updatePremiumUI,
    startPremiumPurchase: startPremiumPurchase,
    startGooglePayPurchase: startGooglePayPurchase,
    restorePremiumPurchase: restorePremiumPurchase,
    reconcilePremiumPurchase: reconcilePremiumPurchase,
    reconcileCloudPremiumStatus: reconcilePremiumPurchase
  };
}));
