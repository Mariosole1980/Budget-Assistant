// POST /api/bank-notification  (Authorization: Device <token from /api/device-token>)
// Called by the Android notification listener, also while the app is closed.
//   { action: "record", notification: { packageName, key, when, localDate, title, text, bigText } }
//   { action: "undo", transactionId }
//   { action: "split", transactionId, split: true|false }   (Κοινό / Προσωπικό)
//   { action: "accept", suggestionId }   ("Καταχώριση" of a suggestion)
//   { action: "dismiss", suggestionId }  ("Απόρριψη")
// "record" with caps: ["suggestions"] (phones that can show one): a free
// household past its monthly allowance gets a suggestion, see _auto_record_limit.js.
// "record" creates the transaction when the notification clearly describes a
// completed payment/deposit (see classifyForAutoRecord); everything else is
// ignored with a reason. Re-deliveries are idempotent.
import { validateRequest, getSupabaseServiceConfig } from './_security.js';
import { verifyDeviceToken, ingestBankNotification, undoNotificationTransaction, setNotificationTransactionSplit, convertWithdrawalToExpense } from './_bank_notification_ingest.js';
import { acceptSuggestion, dismissSuggestion } from './_auto_record_limit.js';

function json(body, status, headers) {
  return new Response(JSON.stringify(body), { status, headers: { ...(headers || {}), 'Content-Type': 'application/json' } });
}

export async function onRequestPost(context) {
  const { request, env } = context;
  const sec = validateRequest(request);
  if (!sec.ok) return new Response(sec.body, { status: sec.status, headers: sec.headers });

  const supabaseService = getSupabaseServiceConfig(env);
  if (!supabaseService) return json({ error: 'Server misconfigured' }, 500);
  const db = { supabaseUrl: supabaseService.supabaseUrl, serviceRoleKey: supabaseService.serviceRoleKey };

  const authHeader = request.headers.get('Authorization') || '';
  const token = authHeader.startsWith('Device ') ? authHeader.substring(7).trim() : '';
  const device = await verifyDeviceToken(db, token);
  if (!device) return json({ error: 'INVALID_DEVICE_TOKEN' }, 401);

  const body = await request.json().catch(() => null);
  if (!body || typeof body !== 'object') return json({ error: 'Invalid body' }, 400);

  try {
    if (body.action === 'undo') {
      const result = await undoNotificationTransaction(db, device.userId, String(body.transactionId || ''));
      return json({ ok: true, ...result }, 200);
    }
    if (body.action === 'split') {
      const result = await setNotificationTransactionSplit(db, device.userId, String(body.transactionId || ''), body.split);
      return json({ ok: true, ...result }, 200);
    }
    if (body.action === 'as_expense') {
      const result = await convertWithdrawalToExpense(db, device.userId, String(body.transactionId || ''));
      return json({ ok: true, ...result }, 200);
    }
    if (body.action === 'accept') {
      const result = await acceptSuggestion(db, device.userId, String(body.suggestionId || ''));
      return json({ ok: true, ...result }, 200);
    }
    if (body.action === 'dismiss') {
      const result = await dismissSuggestion(db, device.userId, String(body.suggestionId || ''));
      return json({ ok: true, ...result }, 200);
    }
    if (!body.notification || typeof body.notification !== 'object') return json({ error: 'Missing notification' }, 400);
    const caps = Array.isArray(body.caps) ? body.caps.map(String).slice(0, 10) : [];
    const result = await ingestBankNotification(db, device.userId, body.notification, { caps });
    return json({ ok: true, ...result }, 200);
  } catch (err) {
    console.error('[bank-notification] failed:', err && err.message);
    return json({ error: 'Temporary failure' }, 503);
  }
}
