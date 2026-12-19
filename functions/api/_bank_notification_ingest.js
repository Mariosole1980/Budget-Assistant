// Automatic recording of transactions from bank-app notifications.
//
// The Android NotificationListenerService captures a bank notification and,
// even while the app is closed, POSTs its text to /api/bank-notification with a
// per-device token. This module turns it into a transaction server-side:
//
//   classify (strict gate in js/bankNotificationParser.js)
//     → idempotency key `notif:<hash>` stored in transactions.bank_transaction_id
//       (the existing unique index makes re-deliveries harmless)
//     → account + category resolved against the user's own lists
//     → insert with the service-role key, exactly like the Open Banking import.
//
// When Open Banking later imports the booked bank transaction,
// linkNotificationTransactions() in _bank_service.js (used by
// importBankTransactions) attaches the bank id to the notification row instead
// of inserting a duplicate.

import parserModule from '../../js/bankNotificationParser.js';
import { isTrialActive } from './_pro_trial.js';
import { householdProFilter } from './_plan_limits.js';
import { inferCategoryFromDescription, NOTIFICATION_TX_PREFIX, linkNotificationTransactions } from './_bank_service.js';
import { hasSuggestionsCap, autoRecordAllowance, storeSuggestion, publicSuggestion } from './_auto_record_limit.js';

const BankNotificationParser = parserModule && parserModule.classifyForAutoRecord
  ? parserModule
  : (parserModule && parserModule.default) || parserModule;

export const NOTIFICATION_ID_PREFIX = NOTIFICATION_TX_PREFIX;
export { linkNotificationTransactions };

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

function sbHeaders(serviceRoleKey, extra = {}) {
  return Object.assign({
    'apikey': serviceRoleKey,
    'Authorization': `Bearer ${serviceRoleKey}`
  }, extra);
}

function toHex(buffer) {
  return Array.from(new Uint8Array(buffer)).map(b => b.toString(16).padStart(2, '0')).join('');
}

export async function sha256Hex(value) {
  return toHex(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(String(value))));
}

/** 256-bit random device token (base64url). Only its SHA-256 is stored. */
export function generateDeviceToken() {
  const bytes = new Uint8Array(32);
  crypto.getRandomValues(bytes);
  let binary = '';
  for (const b of bytes) binary += String.fromCharCode(b);
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function normalizeKey(value) {
  let str = String(value || '');
  try { str = str.normalize('NFD').replace(/[̀-ͯ]/g, ''); } catch (_) {}
  return str.toLowerCase().replace(/ς/g, 'σ').replace(/[^0-9a-zͰ-Ͽ]+/g, ' ').trim();
}

/** yyyy-mm-dd of `ms` in Greece (the server runs in UTC). */
export function athensDate(ms) {
  const d = new Date(Number.isFinite(ms) ? ms : Date.now());
  try {
    return new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Athens', year: 'numeric', month: '2-digit', day: '2-digit' }).format(d);
  } catch (_) {
    return d.toISOString().slice(0, 10);
  }
}

const BANK_KEYWORDS = {
  'Eurobank': ['eurobank'],
  'Τράπεζα Πειραιώς': ['πειραιωσ', 'piraeus', 'winbank'],
  'Alpha Bank': ['alpha'],
  'Εθνική Τράπεζα': ['εθνικη', 'nbg', 'national bank'],
  'Revolut': ['revolut'],
  'PayPal': ['paypal'],
  'Klarna': ['klarna'],
  // ' up ' matches a wallet named "Up" or "Κάρτα Up", not "Group".
  'Up Hellas': ['uphellas', ' up ']
};

const CARD_HINT_RE = /καρτ|card|pos|ανεπαφ|contactless/;

/** A card payment (card suffix, or the text talks about a card/POS). */
export function isCardNotification(parsed) {
  if (!parsed) return false;
  if (parsed.cardSuffix) return true;
  return CARD_HINT_RE.test(normalizeKey(`${parsed.rawTitle || ''} ${parsed.rawText || ''}`));
}

/**
 * Which of the user's accounts the notification belongs to:
 * card suffix in the name → bank name in the name → for a card payment the
 * card account, otherwise the bank account (when there is exactly one) → any
 * bank/card account (card first for card payments) → any non-cash account →
 * the first active account. A bank notification is never booked to cash while
 * a bank/card account exists. Never creates accounts.
 */
export function resolveAccountName(accounts, parsed) {
  const active = (Array.isArray(accounts) ? accounts : []).filter(a => a && a.name && a.is_active !== false);
  if (parsed && parsed.cardSuffix) {
    const digits = String(parsed.cardSuffix).replace(/\D/g, '').slice(-4);
    if (digits.length === 4) {
      const byCard = active.find(a => String(a.name).replace(/\D/g, '').endsWith(digits));
      if (byCard) return byCard.name;
    }
  }
  const keywords = BANK_KEYWORDS[parsed && parsed.bank] || [];
  if (keywords.length) {
    const byBank = active.find(a => keywords.some(k => ` ${normalizeKey(a.name)} `.includes(k)));
    if (byBank) return byBank.name;
  }
  const cards = active.filter(a => a.type === 'card');
  const banks = active.filter(a => a.type === 'bank');
  const isCard = isCardNotification(parsed);
  const preferred = isCard ? cards : banks;
  if (preferred.length === 1) return preferred[0].name;
  const bankOrCard = isCard ? [...cards, ...banks] : [...banks, ...cards];
  if (bankOrCard.length > 0) return bankOrCard[0].name;
  const nonCash = active.filter(a => a.type !== 'cash');
  if (nonCash.length > 0) return nonCash[0].name;
  if (active.length > 0) return active[0].name;
  return (parsed && parsed.bank) || 'Τράπεζα';
}

/** The user's Cash account for ATM withdrawals, or null when they have none. */
export function resolveCashAccountName(accounts, fromName) {
  const active = (Array.isArray(accounts) ? accounts : []).filter(a => a && a.name && a.is_active !== false && a.name !== fromName);
  const byType = active.find(a => a.type === 'cash');
  if (byType) return byType.name;
  const byName = active.find(a => /μετρητ|cash/.test(normalizeKey(a.name)));
  return byName ? byName.name : null;
}

// The parser and inferCategoryFromDescription speak the app's default
// category names. A user who made their own categories ('🛒 ΔΙΑΤΡΟΦΗ',
// '🚇 ΜΕΤΑΚΙΝΗΣΗ') has none of those, so each default name also lists words
// that point to the user's equivalent, most specific first.
const CATEGORY_SYNONYMS = {
  'σουπερ μαρκετ': ['σουπερ', 'μαρκετ', 'supermarket', 'διατροφ', 'τροφιμ', 'groceries', 'ψωνια'],
  'τροφιμα': ['τροφιμ', 'φαγητ', 'διατροφ', 'food', 'delivery', 'εστιατ', 'καφε'],
  'φαγητο': ['φαγητ', 'τροφιμ', 'διατροφ', 'food', 'delivery', 'εστιατ', 'καφε'],
  'μεταφορεσ': ['μεταφορ', 'μετακινησ', 'transport', 'αυτοκινητ', 'καυσιμ', 'βενζιν'],
  'μετακινησεισ': ['μετακινησ', 'μεταφορ', 'transport', 'αυτοκινητ', 'καυσιμ', 'βενζιν'],
  'σπιτι': ['σπιτ', 'οικια', 'home', 'λογαριασμ'],
  'υγεια': ['υγει', 'health', 'φαρμακ'],
  'αγορεσ': ['αγορ', 'shopping', 'ψωνια', 'ρουχ', 'προσωπικη φροντιδα'],
  'συνδρομεσ': ['συνδρομ', 'subscription'],
  'μισθοσ': ['μισθ', 'salary'],
  'αλλα εσοδα': ['αλλα εσοδ', 'εξτρα', 'λοιπα εσοδ', 'other income', 'εσοδ']
};
// Last resort before a name the user does not have: their "misc" category.
const MISC_WORDS = { expense: ['διαφορ', 'λοιπ', 'misc', 'other'], income: ['αλλα εσοδ', 'εξτρα', 'λοιπ', 'other'] };

// Payments recorded before v1893 kept the bank's tail in the note ("efood NL//",
// "KREOPOLEIO TA TRIKAL GR με"): look those up too. PostgREST in.() list.
const NOTE_TAILS = ['', ' GR', ' GR με', ' NL//', ' IE//', ' DE//', ' LU//', ' GB//'];
export function noteSpellings(note) {
  const quoted = NOTE_TAILS.map(t => `"${String(note + t).replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`);
  return `(${quoted.join(',')})`;
}

/**
 * One key per shop, the same whatever the spacing, case, accents or the
 * terminal/branch number the bank adds ("SUMUP *KAFE 00123" / "SumUp Kafe 00456").
 * Saved on the row (transactions.auto_merchant), so the shop is still
 * recognised after the user renames the transaction. Null: nothing to go by.
 */
export function merchantKey(merchant) {
  if (!merchant || isGenericNote(merchant) || isBareWalletName(merchant)) return null;
  const all = String(merchant).normalize('NFD').replace(/[\u0300-\u036f]/g, '').toUpperCase().replace(/[^A-Z0-9\u0391-\u03A9]+/g, ' ').trim();
  const words = all.replace(/\b\d{3,}\b/g, ' ').replace(/\s+/g, '');
  const key = /[A-Z\u0391-\u03A9]{3,}/.test(words) ? words : all.replace(/\s+/g, '');
  return key ? key.slice(0, 120) : null;
}

/** The subcategory the user last gave this shop, for the category now chosen. */
export function rememberedSubcategory(history, category) {
  const last = (Array.isArray(history) ? history : []).find(h => h && h.category === category);
  const sub = last && typeof last.subcategory === 'string' ? last.subcategory.trim() : '';
  return sub || null;
}

function stripEmojiKey(name) {
  let s = String(name || '');
  try { s = s.replace(/^[\p{Extended_Pictographic}\p{Emoji_Component}\uFE0F\s]+/u, ''); } catch (_) {}
  return normalizeKey(s);
}

/**
 * Match the parser's suggestion against the user's real categories, in order:
 * the category the user last gave a payment with the same note
 * (`opts.historyCategories`, newest first); the same name; a partial name match; a category
 * whose name holds one of the suggestion's synonyms; the user's misc category.
 * Only when none of these exists is the default name used as it is.
 */
export function resolveCategoryName(categories, parsed, opts = {}) {
  const type = parsed.type === 'income' ? 'income' : 'expense';
  const pool = (Array.isArray(categories) ? categories : []).filter(c => c && c.name && !c.hidden && (!c.type || c.type === type));
  const wantedNames = [parsed.suggestedCategory, inferCategoryFromDescription(`${parsed.merchant || ''} ${parsed.rawText || ''}`, type === 'income')]
    .filter(Boolean);
  const wanted = wantedNames.map(normalizeKey).filter(Boolean);
  const history = Array.isArray(opts.historyCategories) ? opts.historyCategories : [];
  for (const h of history) {
    const own = pool.find(c => c.name === h);
    if (own) return own.name;
  }
  for (const w of wanted) {
    const exact = pool.find(c => normalizeKey(c.name) === w);
    if (exact) return exact.name;
  }
  for (const w of wanted) {
    const partial = pool.find(c => {
      const k = normalizeKey(c.name);
      return k && (k.includes(w) || w.includes(k));
    });
    if (partial) return partial.name;
  }
  for (const name of wantedNames) {
    const words = CATEGORY_SYNONYMS[stripEmojiKey(name)] || [];
    for (const word of words) {
      const hit = pool.find(c => normalizeKey(c.name).includes(word));
      if (hit) return hit.name;
    }
  }
  for (const word of MISC_WORDS[type]) {
    const hit = pool.find(c => normalizeKey(c.name).includes(word));
    if (hit) return hit.name;
  }
  return parsed.suggestedCategory || (type === 'income' ? 'Άλλα Έσοδα' : 'Διάφορα');
}

/**
 * Stable id of one captured notification. `key` + `when` identify the
 * Android notification (both survive the re-delivery from the offline queue);
 * amount/type stop a re-used notification slot from colliding.
 */
export async function notificationFingerprint(userId, n, parsed) {
  const raw = [userId, n.packageName || '', n.key || '', n.when || n.postTime || n.timestamp || '', parsed.amount, parsed.type].join('|');
  return NOTIFICATION_ID_PREFIX + (await sha256Hex(raw)).slice(0, 40);
}

/** @returns {Promise<null|{tokenId:string,userId:string}>} */
export async function verifyDeviceToken({ supabaseUrl, serviceRoleKey }, token) {
  if (!token || typeof token !== 'string' || token.length < 20) return null;
  const hash = await sha256Hex(token);
  const res = await fetch(
    `${supabaseUrl}/rest/v1/device_ingest_tokens?token_hash=eq.${hash}&revoked_at=is.null&select=id,user_id&limit=1`,
    { headers: sbHeaders(serviceRoleKey) }
  );
  if (!res.ok) return null;
  const rows = await res.json();
  const row = Array.isArray(rows) && rows[0];
  if (!row || !row.user_id) return null;
  fetch(`${supabaseUrl}/rest/v1/device_ingest_tokens?id=eq.${encodeURIComponent(row.id)}`, {
    method: 'PATCH',
    headers: sbHeaders(serviceRoleKey, { 'Content-Type': 'application/json', 'Prefer': 'return=minimal' }),
    body: JSON.stringify({ last_used_at: new Date().toISOString() })
  }).catch(() => {});
  return { tokenId: row.id, userId: row.user_id };
}

/**
 * Issue a token for (user, device). Earlier tokens of the same device are
 * revoked, whoever they belonged to (account switch on the same phone).
 */
export async function issueDeviceToken({ supabaseUrl, serviceRoleKey }, userId, deviceId) {
  const nowIso = new Date().toISOString();
  await fetch(`${supabaseUrl}/rest/v1/device_ingest_tokens?device_id=eq.${encodeURIComponent(deviceId)}&revoked_at=is.null`, {
    method: 'PATCH',
    headers: sbHeaders(serviceRoleKey, { 'Content-Type': 'application/json', 'Prefer': 'return=minimal' }),
    body: JSON.stringify({ revoked_at: nowIso })
  });
  const token = generateDeviceToken();
  const res = await fetch(`${supabaseUrl}/rest/v1/device_ingest_tokens`, {
    method: 'POST',
    headers: sbHeaders(serviceRoleKey, { 'Content-Type': 'application/json', 'Prefer': 'return=minimal' }),
    body: JSON.stringify({ user_id: userId, device_id: deviceId, token_hash: await sha256Hex(token) })
  });
  if (!res.ok) {
    const text = await res.text().catch(() => '');
    throw new Error(`Could not store device token (${res.status}): ${text.slice(0, 200)}`);
  }
  return token;
}

/**
 * A notification the server did not record, kept so wrongly skipped payments
 * show up on the owner's page (owner.html) before users report them. Only the
 * bank, the reason, the words of the rule that fired and a one-way hash of the
 * user: never the notification's text. Never blocks or fails the ingest.
 */
export async function logSkippedNotification(db, userId, n, verdict) {
  try {
    const parsed = verdict && verdict.parsed;
    const pkg = String((n && n.packageName) || '').slice(0, 100);
    const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(`skip:${userId}`));
    const userHash = Array.from(new Uint8Array(digest)).slice(0, 6).map(b => b.toString(16).padStart(2, '0')).join('');
    await fetch(`${db.supabaseUrl}/rest/v1/auto_record_skips`, {
      method: 'POST',
      headers: sbHeaders(db.serviceRoleKey, { 'Content-Type': 'application/json', 'Prefer': 'return=minimal' }),
      body: JSON.stringify({
        bank: (parsed && parsed.bank) || BankNotificationParser.detectBank(pkg, '', '') || null,
        package_name: pkg || null,
        reason: String((verdict && verdict.reason) || 'UNKNOWN').slice(0, 40),
        matched: (verdict && verdict.matched) ? String(verdict.matched).slice(0, 40) : null,
        has_amount: !!(parsed && parsed.amount),
        user_hash: userHash
      })
    });
  } catch (_) { /* logging must never break recording */ }
}

/**
 * Record one captured notification for `userId`.
 * opts.caps: what the phone can show; with 'suggestions' a free household past
 * its monthly allowance gets a suggestion instead (see _auto_record_limit.js).
 * @returns {Promise<{recorded:boolean, reason:string, transaction?:object, fingerprint?:string, suggestion?:object, usage?:object}>}
 */
export async function ingestBankNotification(db, userId, notification, opts = {}) {
  const n = notification || {};
  const verdict = BankNotificationParser.classifyForAutoRecord({
    packageName: String(n.packageName || ''),
    title: String(n.title || '').slice(0, 500),
    text: String(n.text || '').slice(0, 2000),
    bigText: String(n.bigText || '').slice(0, 4000)
  });
  if (!verdict.ok) {
    await logSkippedNotification(db, userId, n, verdict);
    return { recorded: false, reason: verdict.reason };
  }

  const parsed = verdict.parsed;
  const fingerprint = await notificationFingerprint(userId, n, parsed);
  const headers = sbHeaders(db.serviceRoleKey);

  const existingRes = await fetch(
    `${db.supabaseUrl}/rest/v1/transactions?user_id=eq.${encodeURIComponent(userId)}&bank_transaction_id=eq.${encodeURIComponent(fingerprint)}&select=id&limit=1`,
    { headers }
  );
  if (existingRes.ok) {
    const rows = await existingRes.json();
    if (Array.isArray(rows) && rows.length) return { recorded: false, reason: 'DUPLICATE', fingerprint, transactionId: rows[0].id };
  }

  // is_joint / split_default come from settle-up-migration.sql; fall back to the
  // plain columns until it has been applied.
  const fetchList = async (table, cols, extra) => {
    const base = `${db.supabaseUrl}/rest/v1/${table}?user_id=eq.${encodeURIComponent(userId)}&select=`;
    let r = await fetch(base + cols + extra, { headers });
    if (!r.ok) r = await fetch(base + cols, { headers });
    return r.ok ? r.json().catch(() => []) : [];
  };
  // Automatic recording is free for everyone (since v1826); from 2027-01 a free
  // household records 30 a month automatically, then suggests (see below).
  const profileBase = `${db.supabaseUrl}/rest/v1/profiles?id=eq.${encodeURIComponent(userId)}&limit=1&select=`;
  // auto_record_withdrawals: 'transfer' (default) or 'expense'. Read with a
  // fallback so the ingest keeps working before the column exists.
  let profileRes = await fetch(profileBase + 'family_id,auto_record_withdrawals', { headers });
  if (!profileRes || !profileRes.ok) profileRes = await fetch(profileBase + 'family_id', { headers });
  const profiles = profileRes && profileRes.ok ? await profileRes.json().catch(() => []) : [];
  const me = (Array.isArray(profiles) && profiles[0]) || {};
  // Family members record shared transactions by default (the app's default view
  // mode is 'family'), so an auto-recorded one is shared the same way.
  const familyId = me.family_id || null;

  // Categories of a family live with whoever created them: a member must see
  // the household's categories too, not only the ones they made themselves.
  const fetchCategories = async () => {
    const owner = familyId
      ? `or=(user_id.eq.${encodeURIComponent(userId)},family_id.eq.${encodeURIComponent(familyId)})`
      : `user_id=eq.${encodeURIComponent(userId)}`;
    const base = `${db.supabaseUrl}/rest/v1/categories?${owner}&select=`;
    let r = await fetch(base + 'name,type,split_default', { headers });
    if (!r.ok) r = await fetch(base + 'name,type', { headers });
    return r.ok ? r.json().catch(() => []) : [];
  };
  const [accounts, categories] = await Promise.all([
    fetchList('accounts', 'name,type,is_active', ',is_joint'),
    fetchCategories()
  ]);

  // The category the user gave the latest payments with this note: once they
  // move one 'MARKET IN GKYZI' payment to their own category, the next follows.
  const note = (parsed.merchant || parsed.bank || 'Τραπεζική συναλλαγή').slice(0, 200);
  const shop = parsed.merchant ? merchantKey(parsed.merchant) : null;
  let history = [];
  if (parsed.merchant) {
    try {
      const histRes = await fetch(
        `${db.supabaseUrl}/rest/v1/transactions?user_id=eq.${encodeURIComponent(userId)}` +
        (shop
          ? `&or=${encodeURIComponent(`(auto_merchant.eq.${shop},note.in.${noteSpellings(note)})`)}`
          : `&note=in.${encodeURIComponent(noteSpellings(note))}`) +
        `&type=eq.${parsed.type === 'income' ? 'income' : 'expense'}&status=eq.active&order=updated_at.desc.nullslast&limit=5&select=category,subcategory`,
        { headers }
      );
      const hist = histRes && histRes.ok ? await histRes.json().catch(() => []) : [];
      history = (Array.isArray(hist) ? hist : []).filter(h => h && h.category);
    } catch (_) { history = []; }
  }
  const category = resolveCategoryName(categories, parsed, { historyCategories: history.map(h => h.category) });
  const subcategory = rememberedSubcategory(history, category);

  const when = Number(n.when || n.postTime || n.timestamp);
  const date = DATE_RE.test(String(n.localDate || '')) ? n.localDate : athensDate(when);
  const row = {
    user_id: userId,
    date,
    type: parsed.type === 'income' ? 'income' : 'expense',
    amount: parsed.amount,
    category,
    account_from: resolveAccountName(accounts, parsed),
    note,
    currency: parsed.currency || 'EUR',
    bank_transaction_id: fingerprint,
    status: 'active'
  };
  if (subcategory) row.subcategory = subcategory;
  if (shop) row.auto_merchant = shop;
  if (familyId) row.family_id = familyId;

  // An ATM withdrawal moves money from the bank to the wallet; it becomes an
  // expense only when the cash is spent. Recorded as a transfer to the user's
  // Cash account unless they chose 'expense' or have no Cash account.
  const withdrawalTo = parsed.isCashWithdrawal && me.auto_record_withdrawals !== 'expense'
    ? resolveCashAccountName(accounts, row.account_from)
    : null;
  if (withdrawalTo) {
    row.type = 'transfer';
    row.category = 'ΜΕΤΑΦΟΡΑ';
    row.account_to = withdrawalTo;
    row.note = 'Ανάληψη ATM';
    delete row.subcategory;
    delete row.auto_merchant;
  }

  // The same payment often arrives twice: the bank app posts a generic alert
  // ("Eurobank Συναλλαγή", no merchant) and a card alert with the merchant, or the
  // same card is used by two family members' phones. Keep one row.
  const now = Date.now();
  const nearRows = await findNearDuplicates(db, headers, { userId, familyId, amount: row.amount, type: row.type, date: row.date, currency: row.currency }, now);
  const near = nearRows.find(r => isSameRecording(r.note, row.note, r.user_id === userId) || isSameMomentOwnRow(r, userId, now));
  if (near) {
    const cleaner = !isGenericNote(row.note) && (isGenericNote(near.note) || (isWalletBankNote(near.note) && !isWalletBankNote(row.note)));
    if (cleaner && near.user_id === userId) {
      await fetch(`${db.supabaseUrl}/rest/v1/transactions?id=eq.${encodeURIComponent(near.id)}`, {
        method: 'PATCH',
        headers: sbHeaders(db.serviceRoleKey, { 'Content-Type': 'application/json', 'Prefer': 'return=minimal' }),
        body: JSON.stringify({ note: row.note, category: row.category, ...(row.subcategory ? { subcategory: row.subcategory } : {}), ...(row.auto_merchant ? { auto_merchant: row.auto_merchant } : {}), account_from: row.account_from, updated_at: new Date().toISOString() })
      }).catch(() => null);
      return { recorded: false, reason: 'DUPLICATE_MERGED', fingerprint, transactionId: near.id };
    }
    return { recorded: false, reason: 'DUPLICATE_SIMILAR', fingerprint, transactionId: near.id };
  }

  // Entered by hand a little earlier (e.g. from the bank's e-mail): keep that row.
  const manual = await findManualDuplicate(db, headers, { userId, amount: row.amount, type: row.type, date: row.date, currency: row.currency }, now);
  if (manual) return { recorded: false, reason: 'DUPLICATE_MANUAL', fingerprint, transactionId: manual.id };

  // Free monthly allowance. Only for phones that can show a suggestion; on any
  // error (or before the migration) the notification is recorded as before.
  let usage = null;
  if (hasSuggestionsCap(opts.caps)) {
    try {
      const allowance = await autoRecordAllowance(db, { userId, familyId, day: row.date, now });
      if (allowance.applies) usage = { count: allowance.count, limit: allowance.limit, unlimited: allowance.unlimited };
      if (allowance.overLimit) {
        const shared = isSharedForSettleUp({ familyId, accounts, categories, account: row.account_from, category: row.category, type: row.type });
        const stored = await storeSuggestion(db, { userId, familyId, fingerprint, row, meta: { bank: parsed.bank, shared }, now });
        if (stored && stored.resolved) return { recorded: false, reason: stored.resolved === 'accepted' ? 'DUPLICATE' : 'SUGGESTION_DISMISSED', fingerprint };
        if (stored && stored.suggestion) {
          return {
            recorded: false,
            reason: 'FREE_LIMIT',
            suggested: true,
            fingerprint,
            suggestion: publicSuggestion(stored.suggestion),
            usage
          };
        }
      }
    } catch (err) {
      console.warn('[bank-notification] allowance check failed, recording:', err && err.message);
    }
  }

  const insertRes = await fetch(`${db.supabaseUrl}/rest/v1/transactions`, {
    method: 'POST',
    headers: sbHeaders(db.serviceRoleKey, { 'Content-Type': 'application/json', 'Prefer': 'return=representation' }),
    body: JSON.stringify(row)
  });
  if (insertRes.status === 409) return { recorded: false, reason: 'DUPLICATE', fingerprint };
  if (!insertRes.ok) {
    const text = await insertRes.text().catch(() => '');
    throw new Error(`Insert failed (${insertRes.status}): ${text.slice(0, 200)}`);
  }
  const created = await insertRes.json();
  const tx = (Array.isArray(created) && created[0]) || row;
  const shared = row.type === 'transfer'
    ? undefined
    : isSharedForSettleUp({ familyId, accounts, categories, account: row.account_from, category: row.category, type: row.type });
  return {
    recorded: true,
    reason: 'OK',
    fingerprint,
    transaction: {
      id: tx.id,
      date: tx.date,
      type: tx.type,
      amount: tx.amount,
      currency: tx.currency,
      note: tx.note,
      category: tx.category,
      account_from: tx.account_from,
      // The phone's "recorded" notification and the in-app toast only display
      // these fields, so a withdrawal reads "Eurobank → Μετρητά".
      ...(row.type === 'transfer' ? {
        account_to: tx.account_to || row.account_to,
        account_from: `${tx.account_from} → ${tx.account_to || row.account_to}`,
        category: 'Μεταφορά · δεν μετράει στα έξοδα'
      } : {}),
      family_id: tx.family_id || null,
      bank: parsed.bank,
      shared
    },
    ...(usage ? { usage: { ...usage, count: usage.unlimited ? usage.count : usage.count + 1 } } : {})
  };
}

// A row from a notification within this window, same amount, type and day,
// in the same household, is treated as the same payment.
export const NEAR_DUPLICATE_WINDOW_MS = 20 * 60 * 1000;

/** "Eurobank Συναλλαγή" / "Τραπεζική Συναλλαγή": the parser found no merchant. */
export function isGenericNote(note) {
  const s = String(note || '').trim();
  return !s || /Συναλλαγή$/i.test(s) || /^Τραπεζική/i.test(s);
}

function normalizeNote(note) {
  return String(note || '').toUpperCase().replace(/[^A-Z0-9Α-Ω]+/g, '');
}

/**
 * Same payment: one of the two alerts has no merchant (the bank's generic alert
 * next to its card alert), or another phone of the household recorded the same
 * merchant. The same phone naming the same merchant twice is a second purchase
 * (an exact repeat of one alert is caught by the fingerprint).
 */
/** The bank's line for a PayPal payment: "PAYPAL *WOLT", "PAYPAL WOLT". */
export function isPayPalBankNote(note) {
  return /PAYPAL/.test(normalizeNote(note));
}

/** The bank's line for a Klarna payment: "KLARNA*ZALANDO", "KLARNA BANK AB". */
export function isKlarnaBankNote(note) {
  return /KLARNA/.test(normalizeNote(note));
}

// Apps that pay a shop from the user's card or account: the app names the shop,
// the bank names the app and (usually) the shop.
const WALLETS = [
  { name: 'PAYPAL', test: isPayPalBankNote, filler: /PAYPAL/g },
  // "KLARNA BANK AB", "KLARNA STOCKHOLM": Klarna's own name, not a shop.
  { name: 'KLARNA', test: isKlarnaBankNote, filler: /KLARNA|BANKAB|BANK|STOCKHOLM|SWE?$|AB$/g }
];

function walletOf(note) {
  return WALLETS.find(w => w.test(note)) || null;
}

// "Klarna" / "PayPal" alone is the app's alert without the shop, not a bank line.
function isBareWalletName(note) {
  const n = normalizeNote(note);
  return WALLETS.some(w => w.name === n);
}

/** The bank's line for a payment made through PayPal or Klarna. */
export function isWalletBankNote(note) {
  return !!walletOf(note);
}

export function isSameRecording(existingNote, newNote, sameUser) {
  if (isGenericNote(existingNote) || isGenericNote(newNote)) return true;
  // Paid with PayPal or Klarna from a card: the app says "Wolt" / "Zalando",
  // the bank says "PAYPAL *WOLT" / "KLARNA*ZALANDO".
  // "PAYPAL" / "Klarna" alone (bank line or app alert without the shop) is like a generic note.
  if (isBareWalletName(existingNote) !== isBareWalletName(newNote)) return true;
  const existingWallet = walletOf(existingNote);
  const newWallet = walletOf(newNote);
  if (!existingWallet !== !newWallet) {
    const wallet = existingWallet || newWallet;
    const bank = normalizeNote(existingWallet ? existingNote : newNote).replace(wallet.filler, '');
    const app = normalizeNote(existingWallet ? newNote : existingNote);
    return !bank || app === wallet.name || bank.includes(app) || app.includes(bank);
  }
  return !sameUser && normalizeNote(existingNote) === normalizeNote(newNote);
}

// Two alerts for the same amount on the same phone within this window are one
// payment told twice (e.g. the card alert and the bank's account alert, with
// different merchant texts). Two real purchases of the same amount this close
// together are rare; the 20-minute rules above still apply beyond it.
export const SAME_MOMENT_WINDOW_MS = 5 * 60 * 1000;

export function isSameMomentOwnRow(existing, userId, now = Date.now()) {
  if (!existing || existing.user_id !== userId) return false;
  const at = Date.parse(existing.created_at);
  return !isNaN(at) && now - at <= SAME_MOMENT_WINDOW_MS;
}

// A row the user typed in for the same amount, type and day this recently is
// the same payment (they often enter it from the e-mail before the bank's
// notification arrives).
export const MANUAL_DUPLICATE_WINDOW_MS = 2 * 60 * 60 * 1000;

// Same currency (a row with no currency is euro): 6,20 USD and 6,20 € are
// different payments.
function sameCurrency(row, currency) {
  return String((row && row.currency) || 'EUR').toUpperCase() === String(currency || 'EUR').toUpperCase();
}

export async function findManualDuplicate(db, headers, { userId, amount, type, date, currency }, now = Date.now()) {
  try {
    const since = new Date(now - MANUAL_DUPLICATE_WINDOW_MS).toISOString();
    const url = `${db.supabaseUrl}/rest/v1/transactions?user_id=eq.${encodeURIComponent(userId)}` +
      `&bank_transaction_id=is.null&status=eq.active` +
      `&amount=eq.${encodeURIComponent(amount)}&type=eq.${encodeURIComponent(type)}&date=eq.${encodeURIComponent(date)}` +
      `&created_at=gte.${encodeURIComponent(since)}&select=id,note,currency,created_at&order=created_at.desc&limit=5`;
    const res = await fetch(url, { headers });
    if (!res.ok) return null;
    const rows = await res.json();
    return (Array.isArray(rows) ? rows : []).find(r => sameCurrency(r, currency)) || null;
  } catch (_) {
    return null;
  }
}

/** Recent auto-recorded rows of the household that could be the same payment, newest first. */
export async function findNearDuplicates(db, headers, { userId, familyId, amount, type, date, currency }, now = Date.now()) {
  try {
    const since = new Date(now - NEAR_DUPLICATE_WINDOW_MS).toISOString();
    const owner = familyId
      ? `or=${encodeURIComponent(`(family_id.eq.${familyId},user_id.eq.${userId})`)}`
      : `user_id=eq.${encodeURIComponent(userId)}`;
    const url = `${db.supabaseUrl}/rest/v1/transactions?${owner}` +
      `&bank_transaction_id=like.${encodeURIComponent(NOTIFICATION_ID_PREFIX)}*&status=eq.active` +
      `&amount=eq.${encodeURIComponent(amount)}&type=eq.${encodeURIComponent(type)}&date=eq.${encodeURIComponent(date)}` +
      `&created_at=gte.${encodeURIComponent(since)}&select=id,note,user_id,currency,created_at&order=created_at.desc&limit=5`;
    const res = await fetch(url, { headers });
    if (!res.ok) return [];
    const rows = await res.json();
    return (Array.isArray(rows) ? rows : []).filter(r => sameCurrency(r, currency));
  } catch (_) {
    return [];
  }
}

/** Most recent auto-recorded row of the household that could be the same payment. */
export async function findNearDuplicate(db, headers, opts, now = Date.now()) {
  const rows = await findNearDuplicates(db, headers, opts, now);
  return rows.length ? rows[0] : null;
}

/**
 * PRO bought by this user or by anyone in their family (one licence per
 * household), or a running 7-day PRO trial in the household.
 */
export async function isHouseholdPro(db, headers, me, now = Date.now()) {
  if (me && me.premium_active === true) return true;
  if (me && isTrialActive(me, now)) return true;
  if (me && me.pro_until && Date.parse(me.pro_until) > now) return true;
  if (!me || !me.family_id) return false;
  try {
    const base = `${db.supabaseUrl}/rest/v1/profiles?family_id=eq.${encodeURIComponent(me.family_id)}&limit=1&select=id`;
    let res = await fetch(`${base}&or=${householdProFilter(now, true)}`, { headers });
    if (!res.ok) res = await fetch(`${base}&or=${householdProFilter(now, false)}`, { headers });
    if (!res.ok) res = await fetch(`${base}&premium_active=eq.true`, { headers });
    if (!res.ok) return false;
    const rows = await res.json();
    return Array.isArray(rows) && rows.length > 0;
  } catch (_) {
    return false;
  }
}

/**
 * Does this auto-recorded expense count in Settle-Up? Only for family members,
 * not from a joint account, and not in a category marked personal.
 * null = not applicable (no family, or income).
 */
export function isSharedForSettleUp({ familyId, accounts, categories, account, category, type }) {
  if (!familyId || type !== 'expense') return null;
  const norm = (v) => String(v || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().trim();
  const acc = (accounts || []).find(a => a && norm(a.name) === norm(account));
  if (acc && acc.is_joint === true) return null;
  const cat = (categories || []).find(c => c && norm(c.name) === norm(category) && (!c.type || c.type === 'expense'));
  return !(cat && cat.split_default === false);
}

/**
 * "Προσωπικό" / "Κοινό" from the notification: per-transaction override that
 * Settle-Up uses instead of the category default. Only rows this feature created.
 */
export async function setNotificationTransactionSplit(db, userId, transactionId, split) {
  if (!transactionId || typeof split !== 'boolean') return { updated: false };
  const res = await fetch(
    `${db.supabaseUrl}/rest/v1/transactions?id=eq.${encodeURIComponent(transactionId)}` +
    `&user_id=eq.${encodeURIComponent(userId)}&bank_transaction_id=like.${encodeURIComponent(NOTIFICATION_ID_PREFIX)}*&status=eq.active`,
    {
      method: 'PATCH',
      headers: sbHeaders(db.serviceRoleKey, { 'Content-Type': 'application/json', 'Prefer': 'return=representation' }),
      body: JSON.stringify({ split, updated_at: new Date().toISOString() })
    }
  );
  if (!res.ok) return { updated: false };
  const rows = await res.json().catch(() => []);
  return { updated: Array.isArray(rows) && rows.length > 0, split };
}

/**
 * "Ήταν έξοδο" from the notification: an ATM withdrawal recorded as a transfer
 * to Cash becomes an expense from the bank account, in the user's "misc"
 * expense category. Only transfer rows this feature created.
 */
export async function convertWithdrawalToExpense(db, userId, transactionId) {
  if (!transactionId) return { converted: false };
  const headers = sbHeaders(db.serviceRoleKey);
  const profRes = await fetch(`${db.supabaseUrl}/rest/v1/profiles?id=eq.${encodeURIComponent(userId)}&limit=1&select=family_id`, { headers });
  const prof = profRes.ok ? ((await profRes.json().catch(() => []))[0] || {}) : {};
  const familyId = prof.family_id || null;
  const owner = familyId
    ? `or=(user_id.eq.${encodeURIComponent(userId)},family_id.eq.${encodeURIComponent(familyId)})`
    : `user_id=eq.${encodeURIComponent(userId)}`;
  const catRes = await fetch(`${db.supabaseUrl}/rest/v1/categories?${owner}&select=name,type`, { headers });
  const categories = catRes.ok ? await catRes.json().catch(() => []) : [];
  const category = resolveCategoryName(categories, { type: 'expense', suggestedCategory: '📦 Διάφορα', merchant: 'ATM' });
  const res = await fetch(
    `${db.supabaseUrl}/rest/v1/transactions?id=eq.${encodeURIComponent(transactionId)}` +
    `&user_id=eq.${encodeURIComponent(userId)}&bank_transaction_id=like.${encodeURIComponent(NOTIFICATION_ID_PREFIX)}*` +
    '&status=eq.active&type=eq.transfer',
    {
      method: 'PATCH',
      headers: sbHeaders(db.serviceRoleKey, { 'Content-Type': 'application/json', 'Prefer': 'return=representation' }),
      body: JSON.stringify({ type: 'expense', category, account_to: null, updated_at: new Date().toISOString() })
    }
  );
  if (!res.ok) return { converted: false };
  const rows = await res.json().catch(() => []);
  const tx = Array.isArray(rows) && rows[0];
  if (!tx) return { converted: false };
  return {
    converted: true,
    transaction: {
      id: tx.id, date: tx.date, type: tx.type, amount: tx.amount, currency: tx.currency,
      note: tx.note, category: tx.category, account_from: tx.account_from, family_id: tx.family_id || null
    }
  };
}

/**
 * "Αναίρεση" from the notification: move the auto-recorded row to the app's
 * trash (status 'deleted', restorable). Only rows this feature created.
 */
export async function undoNotificationTransaction(db, userId, transactionId) {
  if (!transactionId) return { undone: false };
  const res = await fetch(
    `${db.supabaseUrl}/rest/v1/transactions?id=eq.${encodeURIComponent(transactionId)}` +
    `&user_id=eq.${encodeURIComponent(userId)}&bank_transaction_id=like.${encodeURIComponent(NOTIFICATION_ID_PREFIX)}*&status=eq.active`,
    {
      method: 'PATCH',
      headers: sbHeaders(db.serviceRoleKey, { 'Content-Type': 'application/json', 'Prefer': 'return=representation' }),
      body: JSON.stringify({ status: 'deleted', deleted_at: new Date().toISOString(), deleted_by: userId })
    }
  );
  if (!res.ok) return { undone: false };
  const rows = await res.json().catch(() => []);
  return { undone: Array.isArray(rows) && rows.length > 0 };
}
