// PRO free trial: 7 days, once per household, no card.
// Started only through /api/pro-trial with the service role; the columns are
// protected by protect_premium_columns() (pro-trial-migration.sql).

export const TRIAL_DAYS = 7;

export function isTrialActive(profile, now = Date.now()) {
  if (!profile || !profile.pro_trial_until) return false;
  const until = new Date(profile.pro_trial_until).getTime();
  return !isNaN(until) && until > now;
}

function sbHeaders(key, extra) {
  return Object.assign({ apikey: key, Authorization: `Bearer ${key}` }, extra || {});
}

/**
 * Starts the trial for userId.
 * Returns { ok: true, pro_trial_until } or { ok: false, reason } where reason is
 * NO_PROFILE | ALREADY_PRO | TRIAL_USED | NOT_MIGRATED.
 */
export async function startProTrial(db, userId, now = Date.now()) {
  const headers = sbHeaders(db.serviceRoleKey);
  let cols = 'id,family_id,premium_active,pro_trial_started_at,pro_trial_until,pro_until';
  let meRes = await fetch(`${db.supabaseUrl}/rest/v1/profiles?id=eq.${encodeURIComponent(userId)}&select=${cols}&limit=1`, { headers });
  if (meRes.status === 400) {
    // Before the pro-pricing-v2 migration there is no pro_until column.
    cols = 'id,family_id,premium_active,pro_trial_started_at,pro_trial_until';
    meRes = await fetch(`${db.supabaseUrl}/rest/v1/profiles?id=eq.${encodeURIComponent(userId)}&select=${cols}&limit=1`, { headers });
  }
  if (!meRes.ok) return { ok: false, reason: meRes.status === 400 ? 'NOT_MIGRATED' : 'NO_PROFILE' };
  const rows = await meRes.json().catch(() => []);
  const me = Array.isArray(rows) && rows[0];
  if (!me) return { ok: false, reason: 'NO_PROFILE' };

  let household = [me];
  if (me.family_id) {
    const famRes = await fetch(`${db.supabaseUrl}/rest/v1/profiles?family_id=eq.${encodeURIComponent(me.family_id)}&select=${cols}`, { headers });
    if (famRes.ok) {
      const fam = await famRes.json().catch(() => []);
      if (Array.isArray(fam) && fam.length) household = fam.some(p => p.id === me.id) ? fam : fam.concat([me]);
    }
  }
  if (household.some(p => p.premium_active === true || (p.pro_until && Date.parse(p.pro_until) > now))) return { ok: false, reason: 'ALREADY_PRO' };
  const active = household.find(p => isTrialActive(p, now));
  if (active) return { ok: true, pro_trial_until: active.pro_trial_until, already: true };
  if (household.some(p => p.pro_trial_started_at)) return { ok: false, reason: 'TRIAL_USED' };

  const started = new Date(now).toISOString();
  const until = new Date(now + TRIAL_DAYS * 86400000).toISOString();
  const upd = await fetch(`${db.supabaseUrl}/rest/v1/profiles?id=eq.${encodeURIComponent(userId)}`, {
    method: 'PATCH',
    headers: sbHeaders(db.serviceRoleKey, { 'Content-Type': 'application/json', Prefer: 'return=minimal' }),
    body: JSON.stringify({ pro_trial_started_at: started, pro_trial_until: until })
  });
  if (!upd.ok) return { ok: false, reason: upd.status === 400 ? 'NOT_MIGRATED' : 'UPDATE_FAILED' };
  return { ok: true, pro_trial_started_at: started, pro_trial_until: until };
}
