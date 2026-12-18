// Free automatic recording: 30 a month per household, then suggestions.
//
// A household where nobody has PRO (bought, yearly, trial or legacy) or AI Plus
// gets FREE_AUTO_RECORD_LIMIT automatic recordings per calendar month, counted
// over all its members. Past that a bank notification is not lost: the
// prepared transaction is stored in auto_record_suggestions and the user adds
// it with one tap ("Καταχώριση") from the phone notification or the app.
//
// The limit only applies to phones that can show a suggestion (the request
// says caps: ["suggestions"]). Older app versions keep recording everything,
// so nothing is ever dropped silently. Any error here records as before.
//
// Counted: active rows with bank_transaction_id 'notif:…' of the household
// whose date is in the month. Duplicates are caught before the limit and never
// count; an undone (trashed) row frees its place.

import { NOTIFICATION_TX_PREFIX } from './_bank_service.js';

export const FREE_AUTO_RECORD_LIMIT = 30;
/** First month (yyyy-mm, Greek time) with the limit. */
export const FREE_AUTO_RECORD_FROM = '2027-01';
export const SUGGESTIONS_CAP = 'suggestions';
/** A pending suggestion older than this is no longer offered. */
export const SUGGESTION_TTL_DAYS = 30;
// Another phone of the household suggesting the same payment within this window.
const SAME_SUGGESTION_WINDOW_MS = 20 * 60 * 1000;

function sbHeaders(serviceRoleKey, extra = {}) {
  return Object.assign({ apikey: serviceRoleKey, Authorization: `Bearer ${serviceRoleKey}` }, extra);
}

/** yyyy-mm-dd of `ms` in Greece. */
function athensDay(ms) {
  const d = new Date(Number.isFinite(ms) ? ms : Date.now());
  try {
    return new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Athens', year: 'numeric', month: '2-digit', day: '2-digit' }).format(d);
  } catch (_) {
    return d.toISOString().slice(0, 10);
  }
}

/** { month: 'yyyy-mm', from: 'yyyy-mm-01', to: first day of the next month }. */
export function monthRange(day) {
  const m = /^(\d{4})-(\d{2})/.exec(String(day || '')) || /^(\d{4})-(\d{2})/.exec(athensDay(Date.now()));
  const y = Number(m[1]);
  const mo = Number(m[2]);
  const ny = mo === 12 ? y + 1 : y;
  const nm = mo === 12 ? 1 : mo + 1;
  return { month: `${m[1]}-${m[2]}`, from: `${m[1]}-${m[2]}-01`, to: `${ny}-${String(nm).padStart(2, '0')}-01` };
}

export function limitAppliesTo(month) {
  return String(month || '') >= FREE_AUTO_RECORD_FROM;
}

export function hasSuggestionsCap(caps) {
  return Array.isArray(caps) && caps.includes(SUGGESTIONS_CAP);
}

function future(value, now) {
  if (!value) return false;
  const t = Date.parse(value);
  return !isNaN(t) && t > now;
}

/** PRO (bought, legacy, yearly), a running trial or AI Plus: no limit. */
export function isUnlimitedProfile(p, now = Date.now()) {
  if (!p) return false;
  return p.premium_active === true || future(p.pro_until, now) || future(p.pro_trial_until, now) || future(p.ai_plus_until, now);
}

/**
 * The household's profiles: everyone in the family, or only the user.
 * Columns added by later migrations may be missing: fall back to fewer.
 */
export async function fetchHouseholdProfiles(db, userId, familyId) {
  const headers = sbHeaders(db.serviceRoleKey);
  const who = familyId
    ? `or=(id.eq.${encodeURIComponent(userId)},family_id.eq.${encodeURIComponent(familyId)})`
    : `id=eq.${encodeURIComponent(userId)}`;
  const colSets = [
    'id,premium_active,pro_until,pro_trial_until,ai_plus_until',
    'id,premium_active,pro_trial_until,ai_plus_until',
    'id,premium_active,ai_plus_until',
    'id,premium_active'
  ];
  for (const cols of colSets) {
    const res = await fetch(`${db.supabaseUrl}/rest/v1/profiles?${who}&select=${cols}`, { headers });
    if (res.status === 400) continue;
    if (!res.ok) throw new Error(`profiles ${res.status}`);
    const rows = await res.json();
    const list = Array.isArray(rows) ? rows : [];
    if (!list.some(p => p && p.id === userId)) list.push({ id: userId });
    return list;
  }
  return [{ id: userId }];
}

/** Active notification rows of these users dated in [from, to), up to `cap`. */
export async function countAutoRecorded(db, memberIds, range, cap = 1000) {
  const ids = memberIds.map(encodeURIComponent).join(',');
  const res = await fetch(
    `${db.supabaseUrl}/rest/v1/transactions?user_id=in.(${ids})` +
    `&bank_transaction_id=like.${encodeURIComponent(NOTIFICATION_TX_PREFIX)}*&status=eq.active` +
    `&date=gte.${range.from}&date=lt.${range.to}&select=id&limit=${cap}`,
    { headers: sbHeaders(db.serviceRoleKey) }
  );
  if (!res.ok) throw new Error(`count ${res.status}`);
  const rows = await res.json();
  return Array.isArray(rows) ? rows.length : 0;
}

/**
 * Where the household stands this month.
 * { applies, unlimited, count, limit, month, overLimit }. `count` is capped at
 * the limit when only the verdict is needed (opts.exact for the app's counter).
 */
export async function autoRecordAllowance(db, { userId, familyId, day, now = Date.now(), exact = false }) {
  const range = monthRange(day || athensDay(now));
  const base = { applies: limitAppliesTo(range.month), unlimited: false, count: 0, limit: FREE_AUTO_RECORD_LIMIT, month: range.month, from: FREE_AUTO_RECORD_FROM, overLimit: false };
  const household = await fetchHouseholdProfiles(db, userId, familyId);
  if (household.some(p => isUnlimitedProfile(p, now))) return { ...base, unlimited: true };
  const count = await countAutoRecorded(db, household.map(p => p.id), range, exact ? 1000 : FREE_AUTO_RECORD_LIMIT);
  return { ...base, count, overLimit: base.applies && count >= FREE_AUTO_RECORD_LIMIT };
}

// ---------------------------------------------------------------------------
// Suggestions
// ---------------------------------------------------------------------------

const SUGGESTION_COLS = 'id,user_id,family_id,fingerprint,tx,meta,status,transaction_id,created_at';

/** What the phone notification and the app show for one suggestion. */
export function publicSuggestion(s) {
  const tx = (s && s.tx) || {};
  const meta = (s && s.meta) || {};
  return {
    id: s.id,
    user_id: s.user_id,
    date: tx.date,
    type: tx.type,
    amount: tx.amount,
    currency: tx.currency || 'EUR',
    note: tx.note,
    category: tx.category,
    account_from: tx.account_from,
    family_id: tx.family_id || null,
    bank: meta.bank || null,
    shared: typeof meta.shared === 'boolean' ? meta.shared : null,
    created_at: s.created_at
  };
}

async function suggestionByFingerprint(db, fingerprint) {
  const res = await fetch(
    `${db.supabaseUrl}/rest/v1/auto_record_suggestions?fingerprint=eq.${encodeURIComponent(fingerprint)}&select=${SUGGESTION_COLS}&limit=1`,
    { headers: sbHeaders(db.serviceRoleKey) }
  );
  if (!res.ok) return null;
  const rows = await res.json().catch(() => []);
  return (Array.isArray(rows) && rows[0]) || null;
}

function householdFilter(userId, familyId) {
  return familyId
    ? `or=(user_id.eq.${encodeURIComponent(userId)},family_id.eq.${encodeURIComponent(familyId)})`
    : `user_id=eq.${encodeURIComponent(userId)}`;
}

/**
 * Store the prepared transaction as a suggestion.
 * Returns { suggestion } (new or the same one again), { resolved: status } when
 * this notification was already accepted/dismissed, or null when the table is
 * missing (the caller then records as before).
 */
export async function storeSuggestion(db, { userId, familyId, fingerprint, row, meta, now = Date.now() }) {
  const headers = sbHeaders(db.serviceRoleKey);
  // Another phone of the household may have suggested the same payment.
  try {
    const since = new Date(now - SAME_SUGGESTION_WINDOW_MS).toISOString();
    const res = await fetch(
      `${db.supabaseUrl}/rest/v1/auto_record_suggestions?${householdFilter(userId, familyId)}` +
      `&status=eq.pending&created_at=gte.${encodeURIComponent(since)}&select=${SUGGESTION_COLS}&limit=20`,
      { headers }
    );
    if (res.ok) {
      const rows = await res.json().catch(() => []);
      const same = (Array.isArray(rows) ? rows : []).find(s => s && s.tx && s.user_id !== userId &&
        Number(s.tx.amount) === Number(row.amount) && s.tx.type === row.type && s.tx.date === row.date &&
        (s.tx.currency || 'EUR') === (row.currency || 'EUR'));
      if (same) return { suggestion: same, sameAsOther: true };
    }
  } catch (_) { /* best effort */ }

  const res = await fetch(`${db.supabaseUrl}/rest/v1/auto_record_suggestions`, {
    method: 'POST',
    headers: sbHeaders(db.serviceRoleKey, { 'Content-Type': 'application/json', Prefer: 'return=representation' }),
    body: JSON.stringify({ user_id: userId, family_id: familyId || null, fingerprint, tx: row, meta: meta || {} })
  });
  if (res.status === 409) {
    const existing = await suggestionByFingerprint(db, fingerprint);
    if (!existing) return null;
    return existing.status === 'pending' ? { suggestion: existing } : { resolved: existing.status, suggestion: existing };
  }
  if (!res.ok) return null; // e.g. the migration has not run yet
  const rows = await res.json().catch(() => []);
  const created = Array.isArray(rows) ? rows[0] : rows;
  return created ? { suggestion: created } : null;
}

async function familyOf(db, userId) {
  const res = await fetch(`${db.supabaseUrl}/rest/v1/profiles?id=eq.${encodeURIComponent(userId)}&select=family_id&limit=1`, { headers: sbHeaders(db.serviceRoleKey) });
  if (!res.ok) return null;
  const rows = await res.json().catch(() => []);
  return (Array.isArray(rows) && rows[0] && rows[0].family_id) || null;
}

/** The suggestion, if `actorId` may act on it (their own, or their household's). */
async function loadForActor(db, actorId, suggestionId) {
  if (!suggestionId) return null;
  const res = await fetch(
    `${db.supabaseUrl}/rest/v1/auto_record_suggestions?id=eq.${encodeURIComponent(suggestionId)}&select=${SUGGESTION_COLS}&limit=1`,
    { headers: sbHeaders(db.serviceRoleKey) }
  );
  if (!res.ok) return null;
  const rows = await res.json().catch(() => []);
  const s = Array.isArray(rows) && rows[0];
  if (!s) return null;
  if (s.user_id === actorId) return s;
  if (s.family_id && (await familyOf(db, actorId)) === s.family_id) return s;
  return null;
}

async function setStatus(db, id, from, patch) {
  const res = await fetch(
    `${db.supabaseUrl}/rest/v1/auto_record_suggestions?id=eq.${encodeURIComponent(id)}&status=eq.${from}`,
    {
      method: 'PATCH',
      headers: sbHeaders(db.serviceRoleKey, { 'Content-Type': 'application/json', Prefer: 'return=representation' }),
      body: JSON.stringify(patch)
    }
  );
  if (!res.ok) return [];
  const rows = await res.json().catch(() => []);
  return Array.isArray(rows) ? rows : [];
}

/**
 * "Καταχώριση": add the suggested transaction. Claims the suggestion first so
 * two taps (or two phones) never add it twice.
 * Returns { accepted: true, transaction } or { accepted: false, reason }.
 */
export async function acceptSuggestion(db, actorId, suggestionId) {
  const s = await loadForActor(db, actorId, suggestionId);
  if (!s) return { accepted: false, reason: 'NOT_FOUND' };
  if (s.status !== 'pending') return { accepted: false, reason: s.status === 'accepted' ? 'ALREADY_ACCEPTED' : 'DISMISSED' };
  const nowIso = new Date().toISOString();
  const claimed = await setStatus(db, s.id, 'pending', { status: 'accepted', resolved_at: nowIso, resolved_by: actorId });
  if (!claimed.length) return { accepted: false, reason: 'ALREADY_HANDLED' };

  const headers = sbHeaders(db.serviceRoleKey, { 'Content-Type': 'application/json', Prefer: 'return=representation' });
  const row = Object.assign({}, s.tx, { status: 'active', bank_transaction_id: s.fingerprint });
  const ins = await fetch(`${db.supabaseUrl}/rest/v1/transactions`, { method: 'POST', headers, body: JSON.stringify(row) });
  let tx = null;
  if (ins.ok) {
    const created = await ins.json().catch(() => []);
    tx = (Array.isArray(created) && created[0]) || row;
  } else if (ins.status === 409) {
    // Already there (a re-delivery recorded it): point to that row.
    const ex = await fetch(
      `${db.supabaseUrl}/rest/v1/transactions?bank_transaction_id=eq.${encodeURIComponent(s.fingerprint)}&select=id,date,type,amount,currency,note,category,account_from,family_id&limit=1`,
      { headers: sbHeaders(db.serviceRoleKey) }
    );
    const rows = ex.ok ? await ex.json().catch(() => []) : [];
    tx = (Array.isArray(rows) && rows[0]) || row;
  } else {
    await setStatus(db, s.id, 'accepted', { status: 'pending', resolved_at: null, resolved_by: null });
    const text = await ins.text().catch(() => '');
    throw new Error(`Insert failed (${ins.status}): ${text.slice(0, 200)}`);
  }
  if (tx && tx.id) await setStatus(db, s.id, 'accepted', { transaction_id: String(tx.id) });
  const meta = s.meta || {};
  return {
    accepted: true,
    transaction: {
      id: tx.id,
      date: tx.date,
      type: tx.type,
      amount: tx.amount,
      currency: tx.currency,
      note: tx.note,
      category: tx.category,
      account_from: tx.account_from,
      family_id: tx.family_id || null,
      bank: meta.bank || null,
      shared: typeof meta.shared === 'boolean' ? meta.shared : null
    }
  };
}

/** "Απόρριψη": the suggestion is not offered again. */
export async function dismissSuggestion(db, actorId, suggestionId) {
  const s = await loadForActor(db, actorId, suggestionId);
  if (!s) return { dismissed: false, reason: 'NOT_FOUND' };
  if (s.status !== 'pending') return { dismissed: false, reason: s.status === 'accepted' ? 'ALREADY_ACCEPTED' : 'ALREADY_DISMISSED' };
  const rows = await setStatus(db, s.id, 'pending', { status: 'dismissed', resolved_at: new Date().toISOString(), resolved_by: actorId });
  return { dismissed: rows.length > 0 };
}

/** Pending suggestions of the user's household, newest first, plus this month's counter. */
export async function listSuggestions(db, userId, now = Date.now()) {
  const familyId = await familyOf(db, userId);
  const since = new Date(now - SUGGESTION_TTL_DAYS * 86400000).toISOString();
  let pending = [];
  let available = true;
  const res = await fetch(
    `${db.supabaseUrl}/rest/v1/auto_record_suggestions?${householdFilter(userId, familyId)}` +
    `&status=eq.pending&created_at=gte.${encodeURIComponent(since)}&order=created_at.desc&limit=50&select=${SUGGESTION_COLS}`,
    { headers: sbHeaders(db.serviceRoleKey) }
  );
  if (res.ok) {
    const rows = await res.json().catch(() => []);
    pending = (Array.isArray(rows) ? rows : []).map(publicSuggestion);
  } else {
    available = false;
  }
  let usage = null;
  try {
    usage = await autoRecordAllowance(db, { userId, familyId, now, exact: true });
  } catch (_) { usage = null; }
  return { pending, usage, available };
}
