/**
 * PremiumService.js
 *
 * Authoritative, pure client-side entitlement and gating engine for Budget Assistant.
 *
 * Gating Architecture:
 * - Authoritative enforcement: Server-side (Supabase RLS triggers, Cloudflare Workers).
 * - Client-side enforcement: UX layer to guide users with upgrade modals before hitting server rejections.
 * - Source of truth: userProfile.premium_active === true.
 *
 * Works in both Node.js (for automated unit testing) and Browser environments (as window.PremiumService).
 */

(function (root, factory) {
    if (typeof module === 'object' && module.exports) {
        // Node / CommonJS (used by test runner)
        module.exports = factory();
    } else {
        // Browser environment
        var service = factory();
        root.PremiumService = service;
        // Global aliases for zero-regression backward compatibility with legacy app.js callers
        root.PREMIUM_LIMITS = service.LIMITS;
        root.PREMIUM_PRICE_EUR = service.PRICE_EUR;
    }
})(typeof self !== 'undefined' ? self : this, function () {
    'use strict';

    /**
     * Tier limits definition for Free and Premium tiers.
     */
    /*
     * Plans (2026-11 restructure):
     *   Free     unlimited cloud sync & backup, 2 family members, base currency
     *            (+EUR/USD), 2 budgets, AI 5 questions + 3 receipt scans / month,
     *            30 automatic recordings / month per household from 2027-01, then
     *            one-tap suggestions (functions/api/_auto_record_limit.js)
     *   PRO      one-time per household: unlimited auto-recording, members, budgets
     *            and currencies, Safe-to-Spend analysis, Settle-Up, exports,
     *            AI 20 + 20 / month
     *   Legacy   PRO bought before LEGACY_CUTOFF keeps what it had: AI 50 + 100
     *   AI Plus  monthly subscription (profiles.ai_plus_until): AI 100 + 100
     * PRO pricing v2 (2026-12): PRO is bought as
     *   Founders  14,99 € one time, for the first 50 (product premium_lifetime)
     *   Yearly    12,99 € a year (subscription pro_yearly → profiles.pro_until)
     *   For ever  34,99 € one time (product pro_lifetime)
     * All three give the same PRO, for the whole household.
     * functions/api/_plan_limits.js mirrors the AI numbers server-side.
     */
    var LIMITS = Object.freeze({
        familyMembers: 2,          // Free: user + 1. PRO: unlimited
        cloudTxPerMonth: Infinity, // Cloud sync is unlimited on every plan
        currencies: 1,             // Free: base currency (+EUR/USD). PRO: unlimited
        budgets: 2,                // Free: 2 category budgets. PRO: unlimited
        autoRecordFree: 30,        // Free: automatic recordings / month / household (PRO and AI Plus: unlimited)
        aiCoachFree: 5,
        aiReceiptsFree: 3,
        aiCoachPremium: 20,
        aiReceiptsPremium: 20,
        aiCoachLegacy: 50,
        aiReceiptsLegacy: 100,
        aiCoachPlus: 100,
        aiReceiptsPlus: 100
    });

    var PRICE_EUR = 14.99; // Founders (and the original one-time PRO)
    var AI_PLUS_PRICE_EUR = 1.99;
    var FOUNDERS_TOTAL = 50;
    /** The PRO plans on sale, in the order the screen shows them. */
    var PRO_PLANS = Object.freeze({
        founders: Object.freeze({ key: 'founders', productId: 'premium_lifetime', type: 'INAPP', price: 14.99 }),
        yearly: Object.freeze({ key: 'yearly', productId: 'pro_yearly', type: 'SUBS', price: 12.99 }),
        lifetime: Object.freeze({ key: 'lifetime', productId: 'pro_lifetime', type: 'INAPP', price: 34.99 })
    });
    // PRO bought before this moment keeps the old (larger) AI allowance.
    var LEGACY_CUTOFF = '2026-11-22T00:00:00Z';

    /** Features that need PRO (everything else is free). */
    var PRO_FEATURES = Object.freeze(['safeToSpend', 'settleUp', 'export']);

    function hasAiPlus(profile, now) {
        if (!profile || !profile.ai_plus_until) return false;
        var until = new Date(profile.ai_plus_until).getTime();
        return !isNaN(until) && until > (now ? new Date(now).getTime() : Date.now());
    }

    /** A paid PRO yearly period is running (profiles.pro_until in the future). */
    function hasProYearly(profile, now) {
        if (!profile || !profile.pro_until) return false;
        var until = new Date(profile.pro_until).getTime();
        return !isNaN(until) && until > (now ? new Date(now).getTime() : Date.now());
    }

    function isLegacyPro(profile) {
        if (!profile || profile.premium_active !== true) return false;
        if (!profile.premium_purchased_at) return true; // granted before purchase dates were stored
        var t = new Date(profile.premium_purchased_at).getTime();
        return isNaN(t) || t < new Date(LEGACY_CUTOFF).getTime();
    }

    /**
     * AI tier for limits: 'plus' | 'legacy' | 'pro' | 'free'.
     * householdPro: PRO from another family member (one licence per household).
     */
    function getAiTier(profile, householdPro, now) {
        if (hasAiPlus(profile, now)) return 'plus';
        if (isLegacyPro(profile)) return 'legacy';
        if ((profile && profile.premium_active === true) || householdPro) return 'pro';
        return 'free';
    }

    function aiLimitsForTier(tier) {
        switch (tier) {
            case 'plus': return { coach: LIMITS.aiCoachPlus, receipts: LIMITS.aiReceiptsPlus };
            case 'legacy': return { coach: LIMITS.aiCoachLegacy, receipts: LIMITS.aiReceiptsLegacy };
            case 'pro': return { coach: LIMITS.aiCoachPremium, receipts: LIMITS.aiReceiptsPremium };
            default: return { coach: LIMITS.aiCoachFree, receipts: LIMITS.aiReceiptsFree };
        }
    }
    // Older callers pass true/false for premium; newer ones pass a tier.
    function tierOf(premiumOrTier) {
        if (typeof premiumOrTier === 'string') return premiumOrTier;
        return premiumOrTier ? 'pro' : 'free';
    }

    /**
     * Evaluates whether a given user profile has active Premium entitlement.
     * @param {Object|null|undefined} userProfile
     * @returns {boolean}
     */
    function isPremium(userProfile) {
        if (!userProfile || typeof userProfile !== 'object') {
            return false;
        }
        return userProfile.premium_active === true || hasProYearly(userProfile);
    }

    /**
     * Returns structured premium status for UI presentation.
     * @param {Object|null|undefined} userProfile
     * @returns {{ active: boolean, purchasedAt: string|null }}
     */
    function getPremiumStatus(userProfile) {
        var active = isPremium(userProfile);
        return {
            active: active,
            purchasedAt: (active && userProfile && userProfile.premium_purchased_at) ? userProfile.premium_purchased_at : null
        };
    }

    /**
     * Evaluates permission to add another family member.
     * @param {number} currentMemberCount
     * @param {boolean} premium
     * @returns {{ allowed: boolean, limit: number, requiresUpgrade: boolean }}
     */
    function canAddFamilyMember(currentMemberCount, premium) {
        var count = typeof currentMemberCount === 'number' && !isNaN(currentMemberCount) ? currentMemberCount : 0;
        if (premium) {
            return { allowed: true, limit: Infinity, requiresUpgrade: false };
        }
        var allowed = count < LIMITS.familyMembers;
        return {
            allowed: allowed,
            limit: LIMITS.familyMembers,
            requiresUpgrade: !allowed
        };
    }

    /**
     * Evaluates permission to create another category budget.
     * @param {number} currentBudgetCount
     * @param {boolean} premium
     * @returns {{ allowed: boolean, limit: number, requiresUpgrade: boolean }}
     */
    function canAddBudget(currentBudgetCount, premium) {
        var count = typeof currentBudgetCount === 'number' && !isNaN(currentBudgetCount) ? currentBudgetCount : 0;
        if (premium) {
            return { allowed: true, limit: Infinity, requiresUpgrade: false };
        }
        var allowed = count < LIMITS.budgets;
        return {
            allowed: allowed,
            limit: LIMITS.budgets,
            requiresUpgrade: !allowed
        };
    }

    /**
     * Evaluates permission to enable a secondary currency.
     * EUR and USD are standard currencies allowed on Free plan; other secondary currencies require Premium.
     * @param {string} currencyCode
     * @param {string} baseCurrency
     * @param {boolean} premium
     * @returns {{ allowed: boolean, requiresUpgrade: boolean }}
     */
    function canAddCurrency(currencyCode, baseCurrency, premium) {
        if (premium) {
            return { allowed: true, requiresUpgrade: false };
        }
        var code = (currencyCode || '').toUpperCase().trim();
        var base = (baseCurrency || 'EUR').toUpperCase().trim();
        if (code === base || code === 'EUR' || code === 'USD') {
            return { allowed: true, requiresUpgrade: false };
        }
        return { allowed: false, requiresUpgrade: true };
    }

    /**
     * Evaluates permission to scan a receipt with OCR.
     * @param {number} scansThisMonth
     * @param {boolean} premium
     * @returns {{ allowed: boolean, limit: number, remaining: number, requiresUpgrade: boolean }}
     */
    function canScanReceipt(scansThisMonth, premium) {
        var count = typeof scansThisMonth === 'number' && !isNaN(scansThisMonth) ? scansThisMonth : 0;
        var limit = aiLimitsForTier(tierOf(premium)).receipts;
        var allowed = count < limit;
        return {
            allowed: allowed,
            limit: limit,
            remaining: Math.max(0, limit - count),
            requiresUpgrade: !allowed
        };
    }

    /**
     * Evaluates permission to sync another transaction to cloud storage this month.
     * @param {number} txCountThisMonth
     * @param {boolean} premium
     * @returns {{ allowed: boolean, limit: number, remaining: number, requiresUpgrade: boolean }}
     */
    function canSyncCloudTx() {
        // Unlimited on every plan since the 2026-11 restructure.
        return { allowed: true, limit: Infinity, remaining: Infinity, requiresUpgrade: false };
    }

    /**
     * Evaluates permission to execute an online AI advisor query.
     * @param {number|null|undefined} usageCount
     * @param {boolean} premium
     * @returns {{ allowed: boolean, limit: number, remaining: number, requiresUpgrade: boolean }}
     */
    function canUseOnlineCoach(usageCount, premium) {
        var limit = aiLimitsForTier(tierOf(premium)).coach;
        // Offline or indeterminate usage is allowed client-side (server will verify)
        if (usageCount == null || typeof usageCount !== 'number' || isNaN(usageCount)) {
            return {
                allowed: true,
                limit: limit,
                remaining: limit,
                requiresUpgrade: false
            };
        }
        var allowed = usageCount < limit;
        return {
            allowed: allowed,
            limit: limit,
            remaining: Math.max(0, limit - usageCount),
            requiresUpgrade: !allowed
        };
    }

    /**
     * Generic entitlement checker dispatcher for any feature key.
     * @param {string} featureKey
     * @param {Object} context
     * @param {boolean} premium
     * @returns {{ allowed: boolean, requiresUpgrade: boolean, limit?: number }}
     */
    function checkEntitlement(featureKey, context, premium) {
        context = context || {};
        switch (featureKey) {
            case 'family':
            case 'familyMembers':
                return canAddFamilyMember(context.currentMemberCount || 0, premium);
            case 'budgets':
                return canAddBudget(context.currentBudgetCount || 0, premium);
            case 'currency':
            case 'currencies':
                return canAddCurrency(context.currencyCode, context.baseCurrency, premium);
            case 'receipts':
            case 'aiReceipts':
                return canScanReceipt(context.scansThisMonth || 0, premium);
            case 'cloudSync':
            case 'cloudTx':
                return canSyncCloudTx(context.txCountThisMonth || 0, premium);
            case 'ai':
            case 'aiCoach':
                return canUseOnlineCoach(context.usageCount, premium);
            case 'autoRecord':
                // Recording is never refused: a free household past its 30 a month
                // (server, from 2027-01) gets one-tap suggestions instead.
                return { allowed: true, requiresUpgrade: false };
            case 'safeToSpend':
            case 'settleUp':
            case 'export':
                return { allowed: !!premium, requiresUpgrade: !premium };
            default:
                // If feature key is unknown, premium users get access, free users require upgrade
                return {
                    allowed: !!premium,
                    requiresUpgrade: !premium
                };
        }
    }

    /**
     * Evaluates the 14-day family sync trial for a household.
     * @param {string|Date|null} familyCreatedAt
     * @param {boolean} isHouseholdPremium
     * @returns {{ inTrial: boolean, daysRemaining: number, expired: boolean, isPremium: boolean }}
     */
    function getFamilyTrialStatus(familyCreatedAt, isHouseholdPremium) {
        if (isHouseholdPremium) {
            return { inTrial: false, daysRemaining: 0, expired: false, isPremium: true };
        }
        if (!familyCreatedAt) {
            return { inTrial: true, daysRemaining: 14, expired: false, isPremium: false };
        }
        var created = new Date(familyCreatedAt);
        if (isNaN(created.getTime())) {
            return { inTrial: true, daysRemaining: 14, expired: false, isPremium: false };
        }
        var now = new Date();
        var diffMs = now.getTime() - created.getTime();
        var diffDays = Math.floor(diffMs / (1000 * 60 * 60 * 24));
        var daysRemaining = Math.max(0, 14 - diffDays);
        return {
            inTrial: daysRemaining > 0,
            daysRemaining: daysRemaining,
            expired: daysRemaining === 0,
            isPremium: false
        };
    }

    return {
        LIMITS: LIMITS,
        PRICE_EUR: PRICE_EUR,
        AI_PLUS_PRICE_EUR: AI_PLUS_PRICE_EUR,
        FOUNDERS_TOTAL: FOUNDERS_TOTAL,
        PRO_PLANS: PRO_PLANS,
        hasProYearly: hasProYearly,
        LEGACY_CUTOFF: LEGACY_CUTOFF,
        PRO_FEATURES: PRO_FEATURES,
        hasAiPlus: hasAiPlus,
        isLegacyPro: isLegacyPro,
        getAiTier: getAiTier,
        aiLimitsForTier: aiLimitsForTier,
        isPremium: isPremium,
        getPremiumStatus: getPremiumStatus,
        getFamilyTrialStatus: getFamilyTrialStatus,
        canAddFamilyMember: canAddFamilyMember,
        canAddBudget: canAddBudget,
        canAddCurrency: canAddCurrency,
        canScanReceipt: canScanReceipt,
        canSyncCloudTx: canSyncCloudTx,
        canUseOnlineCoach: canUseOnlineCoach,
        checkEntitlement: checkEntitlement
    };
});
