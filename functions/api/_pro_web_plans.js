// One-time PRO plans sold on the web (iPhone / browser), mirroring the Play
// products premium_lifetime (Founders) and pro_lifetime (For ever).
// The yearly plan is a Google Play subscription and is not sold on the web yet.

import { normalizeFounders } from './_founders.js';

export const WEB_PLANS = Object.freeze({
  founders: Object.freeze({ key: 'founders', amount: 14.99, name: 'Budget Assistant PRO · Founders', description: 'One-time payment, for the whole household. For the first 50.' }),
  lifetime: Object.freeze({ key: 'lifetime', amount: 34.99, name: 'Budget Assistant PRO · For ever', description: 'One-time payment, for the whole household. No subscription.' })
});

/** Reads the real Founders counter. Unknown (no migration / error) counts as closed. */
export async function fetchFoundersStatus(supabaseUrl, supabaseKey) {
  try {
    const res = await fetch(`${supabaseUrl}/rest/v1/rpc/founders_status`, {
      method: 'POST',
      headers: { apikey: supabaseKey, Authorization: `Bearer ${supabaseKey}`, 'Content-Type': 'application/json' },
      body: '{}'
    });
    return normalizeFounders(res.ok ? await res.json() : null);
  } catch (_) {
    return normalizeFounders(null);
  }
}

/**
 * Pure: which plan to charge. planKey 'founders' | 'lifetime'; a missing key
 * (an older app) means Founders. Founders is refused once the 50 are taken.
 * Returns { ok: true, plan } or { ok: false, status, error }.
 */
export function resolveWebPlan(planKey, founders) {
  const key = planKey || 'founders';
  const plan = WEB_PLANS[key];
  if (!plan) return { ok: false, status: 400, error: 'Unknown plan.' };
  if (key === 'founders' && !(founders && founders.open)) {
    return { ok: false, status: 409, error: 'FOUNDERS_FULL' };
  }
  return { ok: true, plan };
}

/** The plan of a paid web checkout (Stripe metadata), or null for older checkouts. */
export function planFromMetadata(metadata) {
  const key = metadata && metadata.plan;
  return WEB_PLANS[key] ? key : null;
}
