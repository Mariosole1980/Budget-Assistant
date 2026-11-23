// Monthly AI allowances per plan (server side, authoritative).
// Mirrors js/PremiumService.js (LIMITS, LEGACY_CUTOFF, getAiTier) — change both together.
//   free    5 questions,   3 receipt scans
//   pro    20 questions,  20 receipt scans   (one-time PRO, own or household)
//   legacy 50 questions, 100 receipt scans   (PRO bought before LEGACY_CUTOFF)
//   plus  100 questions, 100 receipt scans   (AI Plus subscription active)

export const LEGACY_CUTOFF = '2026-11-22T00:00:00Z';

export const AI_LIMITS = Object.freeze({
  free: { coach: 5, receipts: 3 },
  pro: { coach: 20, receipts: 20 },
  legacy: { coach: 50, receipts: 100 },
  plus: { coach: 100, receipts: 100 }
});

export function aiTierForProfile(profile, now = Date.now()) {
  if (!profile) return 'free';
  if (profile.ai_plus_until) {
    const until = new Date(profile.ai_plus_until).getTime();
    if (!isNaN(until) && until > now) return 'plus';
  }
  if (profile.premium_active !== true) {
    // A running 7-day PRO trial gets the PRO allowance.
    if (profile.pro_trial_until) {
      const trialUntil = new Date(profile.pro_trial_until).getTime();
      if (!isNaN(trialUntil) && trialUntil > now) return 'pro';
    }
    return 'free';
  }
  if (!profile.premium_purchased_at) return 'legacy';
  const bought = new Date(profile.premium_purchased_at).getTime();
  return (isNaN(bought) || bought < new Date(LEGACY_CUTOFF).getTime()) ? 'legacy' : 'pro';
}

/**
 * Reads the caller's profile with their own token (RLS) and returns
 * { tier, limits }. ai_plus_until may not exist yet (before the migration),
 * so the query falls back to the older columns.
 */
export async function fetchAiPlan({ supabaseUrl, supabaseKey, authToken, userId }) {
  const headers = { apikey: supabaseKey, Authorization: `Bearer ${authToken}` };
  const base = `${supabaseUrl}/rest/v1/profiles?id=eq.${encodeURIComponent(userId)}&limit=1&select=`;
  let profile = null;
  for (const cols of ['premium_active,premium_purchased_at,ai_plus_until,pro_trial_until', 'premium_active,premium_purchased_at,ai_plus_until', 'premium_active,premium_purchased_at', 'premium_active']) {
    try {
      const res = await fetch(base + cols, { headers });
      if (!res.ok) continue;
      const rows = await res.json();
      profile = Array.isArray(rows) && rows[0] ? rows[0] : {};
      break;
    } catch (_) { /* try the next column set */ }
  }
  const tier = aiTierForProfile(profile);
  return { tier, limits: AI_LIMITS[tier] };
}
