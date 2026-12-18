// POST /api/visit
// Anonymous page-view counter for the website (landing, pricing, ...) and the
// web app, shown on the owner page (owner.html). No cookies and no IP address
// stored: a visitor is a one-way hash of IP + browser + day + a server secret,
// so the same person counts once a day and cannot be traced back. Kept: the
// page, where the visit came from (site name, utm_* of an ad campaign),
// country and device type. Bots are not counted. Never fails loudly.
import { validateRequest, corsHeadersFor, getSupabaseServiceConfig } from './_security.js';

export async function onRequestOptions(context) {
  const corsHeaders = corsHeadersFor(context.request, {
    'Access-Control-Allow-Methods': 'POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type',
    'Access-Control-Max-Age': '86400',
  });
  return new Response(null, { status: 204, headers: corsHeaders || undefined });
}

const BOT_RE = /(bot|crawl|spider|slurp|preview|facebookexternalhit|embedly|headless|lighthouse|pingdom|uptime|monitor|curl|wget|python|axios|node-fetch|go-http)/i;

const clip = (v, n) => String(v == null ? '' : v).replace(/[\u0000-\u001F]/g, '').trim().slice(0, n);

export function deviceType(ua) {
  const s = String(ua || '');
  if (/iPad|Tablet|(Android(?!.*Mobile))/i.test(s)) return 'tablet';
  if (/Mobi|iPhone|Android/i.test(s)) return 'mobile';
  return 'desktop';
}

/** "https://www.facebook.com/..." → "facebook.com"; our own site and empty → null. */
export function referrerHost(ref) {
  try {
    const host = new URL(String(ref)).hostname.replace(/^www\./, '').replace(/^(m|l|lm)\./, '');
    if (!host || /(^|\.)budgetassistant\.org$/.test(host) || /pages\.dev$/.test(host)) return null;
    return host.slice(0, 80);
  } catch (_) { return null; }
}

/** Page names only, never query strings or ids: "/pricing", "/app", "event:play_click". */
export function cleanPath(p) {
  const s = clip(p, 80);
  if (/^event:[a-z_]{1,40}$/.test(s)) return s;
  const path = s.replace(/[?#].*$/, '').replace(/\.html$/, '').replace(/\/+$/, '') || '/';
  return /^\/[a-z0-9\-/]{0,60}$/i.test(path) ? path.toLowerCase() : '/other';
}

export async function onRequestPost(context) {
  const { request, env } = context;
  const sec = validateRequest(request, { maxBodyBytes: 2 * 1024 });
  if (!sec.ok) return new Response(sec.body, { status: sec.status, headers: sec.headers });
  const headers = { ...sec.headers, 'Content-Type': 'application/json' };
  const ok = () => new Response('{"ok":true}', { status: 200, headers });

  try {
    const ua = request.headers.get('User-Agent') || '';
    if (!ua || BOT_RE.test(ua)) return ok();
    const body = await request.json().catch(() => null);
    if (!body || !body.path) return ok();
    const service = getSupabaseServiceConfig(env);
    if (!service) return ok();

    const ip = request.headers.get('CF-Connecting-IP') || '';
    const day = new Date().toISOString().slice(0, 10);
    const digest = await crypto.subtle.digest('SHA-256',
      new TextEncoder().encode(`${ip}|${ua}|${day}|${service.serviceRoleKey.slice(-16)}`));
    const visitor = Array.from(new Uint8Array(digest)).slice(0, 8).map(b => b.toString(16).padStart(2, '0')).join('');

    await fetch(`${service.supabaseUrl}/rest/v1/site_visits`, {
      method: 'POST',
      headers: {
        apikey: service.serviceRoleKey,
        Authorization: `Bearer ${service.serviceRoleKey}`,
        'Content-Type': 'application/json',
        Prefer: 'return=minimal'
      },
      body: JSON.stringify({
        path: cleanPath(body.path),
        referrer_host: referrerHost(body.ref),
        utm_source: clip(body.utm_source, 60) || null,
        utm_medium: clip(body.utm_medium, 60) || null,
        utm_campaign: clip(body.utm_campaign, 80) || null,
        country: clip(request.cf && request.cf.country, 2) || null,
        device: deviceType(ua),
        visitor_hash: visitor
      })
    });
  } catch (err) {
    console.warn('[visit] could not store:', err && err.message);
  }
  return ok();
}
