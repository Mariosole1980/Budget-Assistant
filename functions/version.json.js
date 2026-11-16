// OTA update manifest endpoint.
//
// The native Capgo updater (autoUpdateUrl in capacitor.config.json) asks for the
// latest bundle with a POST request. Cloudflare Pages answers POST on a static
// file with 405, so automatic OTA updates never reached installed apps; only the
// manual "force update" (a GET) worked. This function serves the same static
// version.json for every method, uncached, so the auto-updater sees new releases.
export async function onRequest(context) {
  const { request, env } = context;

  if (request.method === 'OPTIONS') {
    return new Response(null, { status: 204, headers: corsHeaders() });
  }

  const assetUrl = new URL('/version.json', request.url);
  const assetRes = await env.ASSETS.fetch(new Request(assetUrl.toString(), { method: 'GET' }));
  if (!assetRes.ok) {
    return json({ error: 'manifest_unavailable', message: 'version.json not found' }, 503);
  }

  const body = await assetRes.text();
  return new Response(body, {
    status: 200,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store, max-age=0',
      ...corsHeaders()
    }
  });
}

function corsHeaders() {
  return {
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type'
  };
}

function json(obj, status) {
  return new Response(JSON.stringify(obj), {
    status,
    headers: { 'Content-Type': 'application/json; charset=utf-8', ...corsHeaders() }
  });
}
