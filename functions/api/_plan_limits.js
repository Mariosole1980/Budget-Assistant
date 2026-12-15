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
 *
 * One PRO licence covers the household: a free member of a family where
 * someone bought PRO (or has a running trial) gets the PRO allowance, the
 * same as the app (PremiumService.getAiTier(profile, householdPro)).
 */
export async function fetchAiPlan({ supabaseUrl, supabaseKey, authToken, userId, now = Date.now() }) {
  const headers = { apikey: supabaseKey, Authorization: `Bearer ${authToken}` };
  const base = `${supabaseUrl}/rest/v1/profiles?id=eq.${encodeURIComponent(userId)}&limit=1&select=`;
  let profile = null;
  for (const cols of ['premium_active,premium_purchased_at,ai_plus_until,pro_trial_until', 'premium_active,premium_purchased_at,ai_plus_until', 'premium_active,premium_purchased_at', 'premium_active']) {
    try {
      const res = await fetch(base + cols + ',family_id', { headers });
      if (!res.ok) continue;
      const rows = await res.json();
      profile = Array.isArray(rows) && rows[0] ? rows[0] : {};
      break;
    } catch (_) { /* try the next column set */ }
  }
  let tier = aiTierForProfile(profile, now);
  if (tier === 'free' && profile && profile.family_id) {
    if (await hasHouseholdPro({ supabaseUrl, headers, familyId: profile.family_id, now })) tier = 'pro';
  }
  return { tier, limits: AI_LIMITS[tier] };
}

/** Someone in the family bought PRO or has a running 7-day trial. */
export async function hasHouseholdPro({ supabaseUrl, headers, familyId, now = Date.now() }) {
  const base = `${supabaseUrl}/rest/v1/profiles?family_id=eq.${encodeURIComponent(familyId)}&limit=1&select=id`;
  try {
    const either = encodeURIComponent(`(premium_active.eq.true,pro_trial_until.gt.${new Date(now).toISOString()})`);
    let res = await fetch(`${base}&or=${either}`, { headers });
    if (!res.ok) res = await fetch(`${base}&premium_active=eq.true`, { headers });
    if (!res.ok) return false;
    const rows = await res.json();
    return Array.isArray(rows) && rows.length > 0;
  } catch (_) {
    return false;
  }
}
