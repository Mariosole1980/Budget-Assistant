// Server-side AI allowances per plan must match the app (PremiumService).
const test = require('node:test');
const assert = require('node:assert/strict');
const PremiumService = require('../js/PremiumService.js');

test('server tiers match the app tiers and limits', async () => {
  const { aiTierForProfile, AI_LIMITS, LEGACY_CUTOFF } = await import('../functions/api/_plan_limits.js');
  assert.equal(LEGACY_CUTOFF, PremiumService.LEGACY_CUTOFF);
  const now = Date.parse('2026-12-01T00:00:00Z');
  const cases = [
    [null, 'free'],
    [{ premium_active: false }, 'free'],
    [{ premium_active: true, premium_purchased_at: '2026-11-25T00:00:00Z' }, 'pro'],
    [{ premium_active: true, premium_purchased_at: '2026-10-01T00:00:00Z' }, 'legacy'],
    [{ premium_active: true }, 'legacy'],
    [{ premium_active: false, ai_plus_until: '2026-12-10T00:00:00Z' }, 'plus'],
    [{ premium_active: true, premium_purchased_at: '2026-11-25T00:00:00Z', ai_plus_until: '2026-11-30T00:00:00Z' }, 'pro']
  ];
  for (const [profile, tier] of cases) {
    assert.equal(aiTierForProfile(profile, now), tier, JSON.stringify(profile));
    assert.equal(PremiumService.getAiTier(profile, false, now), tier, 'app: ' + JSON.stringify(profile));
    assert.deepEqual(AI_LIMITS[tier], PremiumService.aiLimitsForTier(tier));
  }
});

test('fetchAiPlan falls back when ai_plus_until does not exist yet', async () => {
  const { fetchAiPlan } = await import('../functions/api/_plan_limits.js');
  const seen = [];
  global.fetch = async (url) => {
    const sel = new URL(url).searchParams.get('select');
    seen.push(sel);
    if (sel.includes('ai_plus_until')) return { ok: false, status: 400, json: async () => ({}) };
    return { ok: true, status: 200, json: async () => [{ premium_active: true, premium_purchased_at: '2026-12-01T00:00:00Z' }] };
  };
  const plan = await fetchAiPlan({ supabaseUrl: 'https://sb.test', supabaseKey: 'k', authToken: 't', userId: 'u1' });
  assert.equal(plan.tier, 'pro');
  assert.deepEqual(plan.limits, { coach: 20, receipts: 20 });
  assert.equal(seen.length, 4);
  assert.ok(seen[0].includes('pro_until'));
  assert.ok(seen[1].includes('pro_trial_until'));
});
