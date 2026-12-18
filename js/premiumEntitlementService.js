/**
 * PremiumEntitlementService - Premium Limits, Entitlements & API Resolution Subsystem
 *
 * Handles:
 * - Premium limits and pricing (PREMIUM_LIMITS, PREMIUM_PRICE_EUR)
 * - User entitlement checks (isPremium, getPremiumStatus, requirePremium)
 * - Cloudflare backend API endpoint resolution for Capacitor / native / web (getBackendApiUrl)
 * - AI coach usage quotas and client-side guards (getAiUsageCount, getAiUsageLimit, canUseOnlineAI)
 * - Database serialization mapping for transactions (mapTransactionToDb)
 *
 * UMD pattern: Browser global + Node.js module.exports
 */
(function (root, factory) {
  if (typeof define === 'function' && define.amd) {
    define([], factory);
  } else if (typeof module === 'object' && module.exports) {
    module.exports = factory();
  } else {
    root.PremiumEntitlementService = factory();
  }
}(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  function _getState() {
    return (typeof state !== 'undefined' ? state : (typeof window !== 'undefined' ? window.state : null)) || {};
  }

  // Premium limits & pricing are defined authoritatively in js/PremiumService.js
  // and exposed globally as window.PremiumService / window.PREMIUM_LIMITS.
  var PREMIUM_LIMITS = (typeof window !== 'undefined' && window.PremiumService)
    ? window.PremiumService.LIMITS
    : {
        familyMembers: 2,
        cloudTxPerMonth: Infinity,
        currencies: 1,
        budgets: 2,
        aiCoachFree: 5,
        aiReceiptsFree: 3,
        aiCoachPremium: 20,
        aiReceiptsPremium: 20,
        aiCoachLegacy: 50,
        aiReceiptsLegacy: 100,
        aiCoachPlus: 100,
        aiReceiptsPlus: 100
      };

  // Premium price (one-time Lifetime). Sourced from PremiumService.
  var PREMIUM_PRICE_EUR = (typeof window !== 'undefined' && window.PremiumService)
    ? window.PremiumService.PRICE_EUR
    : 14.99;

  /**
   * Returns true if the current user has an active Premium entitlement.
   * Source of truth is the server profile (state.userProfile.premium_active).
   * localStorage is only a cache for faster UI; it is NOT a security boundary.
   */
  function isPremium() {
    return hasPurchasedPro() || getProTrialInfo().active;
  }

  function _readCache(key) {
    try {
      if (typeof localStorage === 'undefined') return null;
      var raw = localStorage.getItem(key);
      return raw ? JSON.parse(raw) : null;
    } catch (e) { return null; }
  }

  function _householdProfiles() {
    var appState = _getState();
    var me = appState.userProfile || _readCache('cached_user_profile');
    var fam = (appState.familyProfiles && appState.familyProfiles.length) ? appState.familyProfiles : (_readCache('cached_family_profiles') || []);
    var list = Array.isArray(fam) ? fam.slice() : [];
    if (me && !list.some(function (p) { return p && p.id === me.id; })) list.push(me);
    return list.filter(Boolean);
  }

  var TRIAL_DAYS = 7;

  /**
   * The 7-day PRO trial (once per household, started via /api/pro-trial).
   * active: running now (anyone in the household); used: someone already had it;
   * eligible: signed in, no PRO bought, never used.
   */
  function getProTrialInfo(now) {
    var t = typeof now === 'number' ? now : Date.now();
    var list = _householdProfiles();
    var best = null;
    var used = false;
    list.forEach(function (p) {
      if (p.pro_trial_started_at || p.pro_trial_until) used = true;
      if (!p.pro_trial_until) return;
      var until = new Date(p.pro_trial_until).getTime();
      if (!isNaN(until) && until > t && (!best || until > best.until)) {
        best = { until: until, startedAt: p.pro_trial_started_at ? new Date(p.pro_trial_started_at).getTime() : (until - TRIAL_DAYS * 86400000) };
      }
    });
    var latest = null;
    list.forEach(function (p) {
      var u = p.pro_trial_until ? new Date(p.pro_trial_until).getTime() : NaN;
      if (!isNaN(u) && (latest == null || u > latest)) latest = u;
    });
    var appState = _getState();
    var signedIn = !!(appState.currentUser && !appState.guestMode);
    var purchased = hasPurchasedPro();
    return {
      active: !!best,
      until: best ? best.until : latest,
      startedAt: best ? best.startedAt : null,
      daysLeft: best ? Math.max(1, Math.ceil((best.until - t) / 86400000)) : 0,
      hoursLeft: best ? Math.max(0, Math.round((best.until - t) / 3600000)) : 0,
      used: used,
      expiredAt: (!best && latest != null && latest <= t) ? latest : null,
      eligible: !purchased && !used && !best,
      signedIn: signedIn
    };
  }

  /** PRO actually bought by this user or someone in the household (no trial). */
  // PRO bought (one time) or a paid PRO yearly period still running.
  function _profileHasPro(m) {
    if (!m) return false;
    if (m.premium_active === true) return true;
    if (!m.pro_until) return false;
    var until = new Date(m.pro_until).getTime();
    return !isNaN(until) && until > Date.now();
  }

  function hasPurchasedPro() {
    var appState = _getState();
    // If connected to family, 1 license covers the whole household
    if (appState.familyProfiles && appState.familyProfiles.length > 0) {
      var anyFamilyPro = appState.familyProfiles.some(_profileHasPro);
      if (anyFamilyPro) return true;
    }
    if (typeof window !== 'undefined' && window.PremiumService) {
      if (window.PremiumService.isPremium(appState.userProfile)) return true;
    }
    var p = appState.userProfile;
    if (_profileHasPro(p)) return true;

    // Resilient offline/cache fallback
    if (typeof localStorage !== 'undefined') {
      if (localStorage.getItem('premium_active') === 'true') return true;
      try {
        var cachedProfile = localStorage.getItem('cached_user_profile');
        if (cachedProfile) {
          var parsed = JSON.parse(cachedProfile);
          if (_profileHasPro(parsed)) return true;
        }
      } catch (e) {}
      try {
        var cachedFamily = localStorage.getItem('cached_family_profiles');
        if (cachedFamily) {
          var parsedFamily = JSON.parse(cachedFamily);
          if (Array.isArray(parsedFamily) && parsedFamily.some(_profileHasPro)) return true;
        }
      } catch (e) {}
    }
    return false;
  }

  /**
   * Returns the current user's premium status for UI display.
   */
  function getPremiumStatus() {
    var appState = _getState();
    if (typeof window !== 'undefined' && window.PremiumService) {
      return window.PremiumService.getPremiumStatus(appState.userProfile);
    }
    return {
      active: isPremium(),
      purchasedAt: appState.userProfile ? appState.userProfile.premium_purchased_at : null
    };
  }

  /**
   * Shows the Premium upgrade modal (used by all gated features).
   * If the user is already premium, does nothing.
   */
  function requirePremium(featureKey) {
    if (isPremium()) return true;
    if (typeof openPremiumModal === 'function') {
      openPremiumModal(featureKey);
    } else if (typeof window !== 'undefined' && typeof window.openPremiumModal === 'function') {
      window.openPremiumModal(featureKey);
    }
    return false;
  }

  /**
   * Resolves relative API routes (/api/...) to the Cloudflare Pages backend
   * when running inside Capacitor (native Android/iOS) or local environment.
   */
  function getBackendApiUrl(endpoint) {
    var cleanEndpoint = endpoint.startsWith('/') ? endpoint : '/' + endpoint;
    var isCapacitorOrLocal = (typeof window !== 'undefined' && typeof window.Capacitor !== 'undefined' && window.Capacitor.isNativePlatform && window.Capacitor.isNativePlatform()) ||
      (typeof window !== 'undefined' && (
        window.location.protocol === 'capacitor:' ||
        window.location.hostname === 'localhost' ||
        window.location.hostname === '127.0.0.1'
      ));
    var base = isCapacitorOrLocal ? 'https://budget-assistant-pwa.pages.dev' : '';
    return base + cleanEndpoint;
  }

  /**
   * Returns the current month's online AI call count for the logged-in user,
   * or null when not authenticated (guest mode) / the RPC is unavailable.
   */
  async function getAiUsageCount() {
    var appState = _getState();
    try {
      if (!appState.supabaseClient || !appState.currentUser) return null;
      var res = await appState.supabaseClient.rpc('get_ai_usage');
      if (res.error) return null;
      return typeof res.data === 'number' ? res.data : null;
    } catch (e) {
      return null;
    }
  }

  /**
   * AI tier of the current user: 'free' | 'pro' | 'legacy' | 'plus'
   * (see PremiumService.getAiTier). PRO from another family member counts.
   */
  function getAiTier() {
    var appState = _getState();
    var householdPro = isPremium();
    if (typeof window !== 'undefined' && window.PremiumService && typeof window.PremiumService.getAiTier === 'function') {
      return window.PremiumService.getAiTier(appState.userProfile, householdPro);
    }
    return householdPro ? 'pro' : 'free';
  }

  function getAiLimits() {
    if (typeof window !== 'undefined' && window.PremiumService && typeof window.PremiumService.aiLimitsForTier === 'function') {
      return window.PremiumService.aiLimitsForTier(getAiTier());
    }
    var pro = isPremium();
    return { coach: pro ? PREMIUM_LIMITS.aiCoachPremium : PREMIUM_LIMITS.aiCoachFree, receipts: pro ? PREMIUM_LIMITS.aiReceiptsPremium : PREMIUM_LIMITS.aiReceiptsFree };
  }

  /** Monthly online AI question limit for the current user. */
  function getAiUsageLimit() {
    return getAiLimits().coach;
  }

  /**
   * Checks whether the user may make another online AI call. Returns true if allowed.
   */
  async function canUseOnlineAI() {
    var appState = _getState();
    var limit = getAiUsageLimit();
    var usage = await getAiUsageCount();
    if (usage == null) return true;
    if (usage < limit) return true;

    var sheet = (typeof showLimitSheet === 'function') ? showLimitSheet : (typeof window !== 'undefined' ? window.showLimitSheet : null);
    if (sheet) {
      sheet('ai', { limit: limit });
    } else {
      var toastFn = typeof showSyncToast === 'function' ? showSyncToast : (typeof window !== 'undefined' ? window.showSyncToast : null);
      if (toastFn) {
        toastFn(
          appState.lang === 'el'
            ? 'Έφτασες τις ' + limit + ' ερωτήσεις AI αυτού του μήνα.'
            : 'You have used your ' + limit + ' AI questions this month.',
          5000
        );
      }
    }
    return false;
  }

  /**
   * Maps an in-memory transaction to database schema format
   */
  function mapTransactionToDb(t) {
    if (!t) return null;
    var appState = _getState();
    var uuidRegex = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
    var genUuid = typeof generateUUID === 'function' ? generateUUID : (typeof FormatUtils !== 'undefined' && typeof FormatUtils.generateUUID === 'function' ? FormatUtils.generateUUID : null);
    var id = (t.id && uuidRegex.test(String(t.id))) ? String(t.id) : (genUuid ? genUuid() : (typeof crypto !== 'undefined' && crypto.randomUUID ? crypto.randomUUID() : 'tx_' + Date.now()));
    var currentUid = (appState.currentUser && appState.currentUser.id && uuidRegex.test(String(appState.currentUser.id))) ? appState.currentUser.id : null;
    var rawUid = (t.user_id && typeof t.user_id === 'string') ? t.user_id.trim() : '';
    var isValidUserUuid = rawUid && rawUid !== 'guest' && rawUid !== 'offline-user' && uuidRegex.test(rawUid);
    var userId = isValidUserUuid ? rawUid : currentUid;
    // When syncing to cloud as authenticated user, RLS strictly requires user_id = auth.uid()
    if (currentUid && userId !== currentUid) {
      userId = currentUid;
    }
    var familyId = t.family_id || (appState.userProfile ? appState.userProfile.family_id : null);

    var dbTx = {
      id: id,
      user_id: userId,
      date: t.date ? String(t.date).slice(0, 19).replace(' ', 'T').slice(0, 10) : new Date().toISOString().slice(0, 10),
      type: (t.type === 'income' || t.type === 'transfer') ? t.type : 'expense',
      amount: parseFloat(t.amount) || 0,
      category: t.category || '',
      subcategory: t.subcategory || '',
      account_from: t.account_from || '',
      account_to: t.type === 'transfer' ? (t.account_to || null) : null,
      note: t.note || '',
      status: t.status === 'deleted' ? 'deleted' : 'active'
    };

    if (familyId) dbTx.family_id = familyId;
    if (t.recurring_template_id && uuidRegex.test(String(t.recurring_template_id))) {
      dbTx.recurring_template_id = t.recurring_template_id;
    }
    if (t.currency) dbTx.currency = t.currency;
    if (t.base_currency) dbTx.base_currency = t.base_currency;
    if (t.rate_to_base !== undefined && t.rate_to_base !== null) dbTx.rate_to_base = t.rate_to_base;
    if (t.amount_base !== undefined && t.amount_base !== null) dbTx.amount_base = t.amount_base;
    if (t.rate_source) dbTx.rate_source = t.rate_source;
    if (t.rate_to_base_actual !== undefined && t.rate_to_base_actual !== null) dbTx.rate_to_base_actual = t.rate_to_base_actual;
    if (t.rate_fetched_at) dbTx.rate_fetched_at = t.rate_fetched_at;
    if (t.transfer_id && uuidRegex.test(String(t.transfer_id))) dbTx.transfer_id = t.transfer_id;
    if (t.transfer_rate !== undefined && t.transfer_rate !== null) dbTx.transfer_rate = t.transfer_rate;

    // «Ποιος χρωστάει» (settle-up-form-migration.sql): Κοινό/Προσωπικό, who
    // paid, who shares it. Sent only when the transaction carries them.
    if (t.split === true || t.split === false) dbTx.split = t.split;
    if (t.paid_by !== undefined) dbTx.paid_by = (t.paid_by && uuidRegex.test(String(t.paid_by))) ? t.paid_by : null;
    if (t.split_with !== undefined) {
      dbTx.split_with = Array.isArray(t.split_with)
        ? t.split_with.filter(function (x) { return uuidRegex.test(String(x)); })
        : null;
      if (dbTx.split_with && !dbTx.split_with.length) dbTx.split_with = null;
    }

    if (t.created_at) dbTx.created_at = t.created_at;
    if (t.updated_at) dbTx.updated_at = t.updated_at;
    if (t.deleted_at) dbTx.deleted_at = t.deleted_at;
    if (t.deleted_by) dbTx.deleted_by = t.deleted_by;

    return dbTx;
  }

  var service = {
    PREMIUM_LIMITS: PREMIUM_LIMITS,
    PREMIUM_PRICE_EUR: PREMIUM_PRICE_EUR,
    isPremium: isPremium,
    hasPurchasedPro: hasPurchasedPro,
    getProTrialInfo: getProTrialInfo,
    getPremiumStatus: getPremiumStatus,
    requirePremium: requirePremium,
    getBackendApiUrl: getBackendApiUrl,
    getAiUsageCount: getAiUsageCount,
    getAiUsageLimit: getAiUsageLimit,
    getAiLimits: getAiLimits,
    getAiTier: getAiTier,
    canUseOnlineAI: canUseOnlineAI,
    mapTransactionToDb: mapTransactionToDb
  };

  if (typeof window !== 'undefined') {
    window.PremiumEntitlementService = service;
    window.PREMIUM_LIMITS = PREMIUM_LIMITS;
    window.PREMIUM_PRICE_EUR = PREMIUM_PRICE_EUR;
    window.isPremium = isPremium;
    window.hasPurchasedPro = hasPurchasedPro;
    window.getProTrialInfo = getProTrialInfo;
    window.getPremiumStatus = getPremiumStatus;
    window.requirePremium = requirePremium;
    window.getBackendApiUrl = getBackendApiUrl;
    window.canUseOnlineAI = canUseOnlineAI;
    window.mapTransactionToDb = mapTransactionToDb;
  }

  return service;
}));
