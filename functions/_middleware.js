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

export async function onRequest(context) {
  return wwwRedirect(context.request) || context.next();
}
