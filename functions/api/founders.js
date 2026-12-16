/**
 * GET /api/founders — the real Founders counter: { total, taken, left, open }.
 *
 * Reads public.founders_status() (pro-pricing-v2-migration.sql), which counts
 * profiles with pro_plan = 'founders'. Public and read-only: it returns counts
 * only. Cached for a minute at the edge. Before the migration (or on any error)
 * it answers { open: false, unknown: true } so the app simply hides Founders.
 */
import { getSupabasePublicConfig } from './_security.js';
import { normalizeFounders } from './_founders.js';

export async function onRequestGet(context) {
  const { env } = context;
  const headers = {
    'Content-Type': 'application/json',
    'Access-Control-Allow-Origin': '*',
    'Cache-Control': 'public, max-age=60'
  };
  const cfg = getSupabasePublicConfig(env);
  if (!cfg) return new Response(JSON.stringify(normalizeFounders(null)), { status: 200, headers });
  try {
    const res = await fetch(`${cfg.supabaseUrl}/rest/v1/rpc/founders_status`, {
      method: 'POST',
      headers: { apikey: cfg.supabaseKey, Authorization: `Bearer ${cfg.supabaseKey}`, 'Content-Type': 'application/json' },
      body: '{}'
    });
    const data = res.ok ? await res.json() : null;
    return new Response(JSON.stringify(normalizeFounders(data)), { status: 200, headers });
  } catch (_) {
    return new Response(JSON.stringify(normalizeFounders(null)), { status: 200, headers });
  }
}
