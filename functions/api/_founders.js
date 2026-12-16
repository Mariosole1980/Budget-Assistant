// Founders counter helpers (see founders.js and pro-pricing-v2-migration.sql).

export const FOUNDERS_TOTAL = 50;

/** Pure: RPC result (or nothing) → what the app and the website show. */
export function normalizeFounders(data) {
  if (!data || typeof data !== 'object' || typeof data.taken !== 'number') {
    return { total: FOUNDERS_TOTAL, taken: null, left: null, open: false, unknown: true };
  }
  const total = typeof data.total === 'number' && data.total > 0 ? data.total : FOUNDERS_TOTAL;
  const taken = Math.max(0, Math.floor(data.taken));
  const left = Math.max(total - taken, 0);
  return { total, taken, left, open: left > 0 };
}
