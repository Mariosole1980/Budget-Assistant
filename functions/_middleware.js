/**
 * budgetassistant.org (no www) → www.budgetassistant.org.
 *
 * The browser keeps a separate storage per address, so the two addresses were
 * two separate sign-ins: Windows Hello / Touch ID set up on one was missing on
 * the other, and the web lock asked for the password again. Pages move to www;
 * /api/* is left alone (the app and older pages still call it on either one).
 */
export function wwwRedirect(request) {
  const url = new URL(request.url);
  if (url.hostname !== 'budgetassistant.org') return null;
  if (request.method !== 'GET' && request.method !== 'HEAD') return null;
  if (url.pathname.startsWith('/api/')) return null;
  url.hostname = 'www.budgetassistant.org';
  return Response.redirect(url.toString(), 301);
}

/**
 * Visitor language from the country Cloudflare sees: Greek for Greece and Cyprus,
 * English for everyone else. Pages get it inside the HTML itself, so a visitor from
 * abroad sees English from the first paint instead of Greek that flips a moment later.
 * A language the visitor picked with the EL/EN buttons always wins (the pages check it).
 */
export function geoLang(country) {
  const c = String(country || '').toUpperCase();
  return c === 'GR' || c === 'CY' || !/^[A-Z]{2}$/.test(c) ? 'el' : 'en';
}

export function geoScript(country) {
  const c = String(country || '').toUpperCase();
  const safe = /^[A-Z]{2}$/.test(c) ? c : '';
  return '<script>window.__BA_GEO={country:"' + safe + '",lang:"' + geoLang(safe) + '"};</script>';
}

export async function onRequest(context) {
  const redirect = wwwRedirect(context.request);
  if (redirect) return redirect;
  const res = await context.next();
  const type = res.headers.get('content-type') || '';
  if (context.request.method !== 'GET' || !type.includes('text/html') || typeof HTMLRewriter === 'undefined') return res;
  const req = context.request;
  const country = (req.cf && req.cf.country) || req.headers.get('cf-ipcountry') || '';
  const script = geoScript(country);
  return new HTMLRewriter()
    .on('head', { element(el) { el.prepend(script, { html: true }); } })
    .transform(res);
}
