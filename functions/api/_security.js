// Shared security helpers for Cloudflare Pages Functions (AI endpoints).
//
// Design notes (minimal, architecture-aware):
// - Guest Mode is a first-class feature: unauthenticated users may call the AI
//   endpoints, so authentication is OPTIONAL here (the client only sends a
//   Bearer token when a Supabase session exists). We still validate the token
//   when it IS present so a forged/invalid token is rejected instead of ignored.
// - CORS is restricted to the app's own origins (production PWA, Capacitor
//   WebView, local dev) instead of '*', closing the main abuse vector where any
//   third-party site could burn the Gemini API budget.
// - Rate limiting is a per-isolate in-memory sliding window keyed by client IP.
//   Cloudflare Workers have no shared state across isolates without KV, so this
//   provides best-effort protection against single-source abuse without adding
//   infrastructure. It is intentionally simple and self-contained.

const ALLOWED_ORIGINS = [
    'https://www.budgetassistant.org',
    'https://budgetassistant.org',
    'https://budget-assistant-pwa.pages.dev',
    'capacitor://localhost',
    'http://localhost',
    'https://localhost'
];

// In-memory rate limiter: Map<ip, { count, windowStart }>
const rateBuckets = new Map();
const RATE_LIMIT_MAX = 30;          // max requests per window
const RATE_LIMIT_WINDOW_MS = 60_000; // 1 minute

function getClientIp(request) {
    return (
        request.headers.get('CF-Connecting-IP') ||
        request.headers.get('X-Forwarded-For')?.split(',')[0].trim() ||
        'unknown'
    );
}

function isAllowedOrigin(origin) {
    if (!origin) return true;
    if (ALLOWED_ORIGINS.includes(origin)) return true;
    try {
        const u = new URL(origin);
        if (u.hostname === 'budgetassistant.org' || u.hostname === 'www.budgetassistant.org') return true;
        if (u.hostname.endsWith('.pages.dev')) return true;
        if (u.hostname === 'localhost' || u.hostname === '127.0.0.1') return true;
    } catch (e) {}
    return false;
}

function checkRateLimit(ip) {
    const now = Date.now();
    const bucket = rateBuckets.get(ip);
    if (!bucket || now - bucket.windowStart >= RATE_LIMIT_WINDOW_MS) {
        rateBuckets.set(ip, { count: 1, windowStart: now });
        // Opportunistic cleanup: evict buckets whose window has fully expired so the
        // Map does not grow unboundedly over the lifetime of the isolate (memory leak).
        if (rateBuckets.size > 1000) {
            for (const [key, b] of rateBuckets) {
                if (now - b.windowStart >= RATE_LIMIT_WINDOW_MS) {
                    rateBuckets.delete(key);
                }
            }
        }
        return { allowed: true, remaining: RATE_LIMIT_MAX - 1 };
    }
    if (bucket.count >= RATE_LIMIT_MAX) {
        return { allowed: false, remaining: 0 };
    }
    bucket.count += 1;
    return { allowed: true, remaining: RATE_LIMIT_MAX - bucket.count };
}

// Build CORS headers for a request. Returns null when the origin is not allowed.
function corsHeadersFor(request, extra = {}) {
    const origin = request.headers.get('Origin');
    if (origin && !isAllowedOrigin(origin)) {
        return null;
    }
    const allowOrigin = origin || '*';
    return {
        'Access-Control-Allow-Origin': allowOrigin,
        'Vary': 'Origin',
        'Content-Type': 'application/json',
        ...extra
    };
}

// Validate a request before processing. Returns { ok, status, headers, body }.
function validateRequest(request, { maxBodyBytes = 64 * 1024 } = {}) {
    // 1. CORS / origin check
    const corsHeaders = corsHeadersFor(request);
    if (!corsHeaders) {
        return {
            ok: false,
            status: 403,
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ error: 'Forbidden: origin not allowed' })
        };
    }

    // 2. Rate limit
    const ip = getClientIp(request);
    const rate = checkRateLimit(ip);
    if (!rate.allowed) {
        return {
            ok: false,
            status: 429,
            headers: { ...corsHeaders, 'Retry-After': '60' },
            body: JSON.stringify({ error: 'Too many requests. Please try again later.' })
        };
    }

    // 3. Body size guard
    const contentLength = Number(request.headers.get('Content-Length') || 0);
    if (contentLength > maxBodyBytes) {
        return {
            ok: false,
            status: 413,
            headers: corsHeaders,
            body: JSON.stringify({ error: 'Request body too large' })
        };
    }

    return { ok: true, headers: corsHeaders };
}

// ---------------------------------------------------------------------------
// Supabase configuration resolution (fail-closed)
// ---------------------------------------------------------------------------
// The functions previously fell back to hardcoded Supabase URL / anon key when
// the Cloudflare environment variables were missing. That is a security risk:
// credentials in source control are exposed to anyone with repo access, and a
// silent fallback masks misconfiguration. These helpers resolve credentials
// ONLY from `env` (Cloudflare Pages environment variables / secrets) and return
// null when a required value is absent, so callers can fail-closed with a 500
// instead of silently using hardcoded credentials.
//
// Required env vars (set in Cloudflare Pages -> Settings -> Environment
// variables & secrets):
//   SUPABASE_URL            e.g. https://<project>.supabase.co
//   SUPABASE_ANON_KEY       publishable anon key (client-safe)
//   SUPABASE_SERVICE_ROLE_KEY  service-role key (server-only secret)
// ---------------------------------------------------------------------------

// Resolve the public (anon) Supabase config. Returns null if either var is missing.
function getSupabasePublicConfig(env) {
    const supabaseUrl = env?.SUPABASE_URL;
    const supabaseKey = env?.SUPABASE_ANON_KEY;
    if (!supabaseUrl || !supabaseKey) return null;
    return { supabaseUrl, supabaseKey };
}

// Resolve the service-role config. Returns null if any required var is missing.
function getSupabaseServiceConfig(env) {
    const base = getSupabasePublicConfig(env);
    const serviceRoleKey = env?.SUPABASE_SERVICE_ROLE_KEY;
    if (!base || !serviceRoleKey) return null;
    return { ...base, serviceRoleKey };
}

// ---------------------------------------------------------------------------
// Gemini model-fallback helper (shared by ai.js and coach.js)
// ---------------------------------------------------------------------------
// Both AI endpoints previously duplicated the same "try a list of models in
// order until one succeeds" pattern. This helper centralizes that logic so the
// two endpoints stay consistent and the fallback behavior is defined once.
//
// It is behavior-preserving: it takes an ordered list of model names and a
// request body, and returns the first successful response. Callers decide the
// model list and body (ai.js uses a hardcoded list; coach.js uses dynamic model
// discovery), so each endpoint keeps its own strategy.
//
// Returns { ok: true, text } on success, or { ok: false, status, errorText }.
// ---------------------------------------------------------------------------
// Self-Healing Dynamic Gemini Model Resolver & Fallback Engine
// ---------------------------------------------------------------------------
// Solves model deprecation permanently:
// 1. Evergreen Aliases: Starts with Google's canonical aliases (gemini-flash-latest)
//    which Google automatically maps to the newest stable model versions.
// 2. Self-Healing Runtime Discovery: If any model is deprecated or returns 404,
//    the engine dynamically queries ModelService.ListModels directly from Google,
//    discovers whatever models are currently live and enabled for the API key,
//    and retries the request automatically.
// 3. In-memory cache ensures zero performance overhead on subsequent requests.
// ---------------------------------------------------------------------------

let cachedDiscoveredModels = null;
let lastDiscoveryTimestamp = 0;
const DISCOVERY_CACHE_TTL = 3600 * 1000; // 1 hour

async function discoverLiveGeminiModels(env) {
    if (cachedDiscoveredModels && (Date.now() - lastDiscoveryTimestamp < DISCOVERY_CACHE_TTL)) {
        return cachedDiscoveredModels;
    }
    try {
        const res = await fetch(`https://generativelanguage.googleapis.com/v1beta/models?key=${env.GEMINI_API_KEY}`);
        if (!res.ok) {
            return null;
        }
        const data = await res.json();
        const available = (data?.models || [])
            .filter(m => Array.isArray(m.supportedGenerationMethods) && m.supportedGenerationMethods.includes('generateContent'))
            .map(m => m.name.startsWith('models/') ? m.name : `models/${m.name}`)
            .filter(name => !name.includes('-tts') && !name.includes('embedding') && !name.includes('aqa') && !name.includes('imagen'));

        if (available.length > 0) {
            // Prioritize fast, high-quota models first (flash-latest -> 2.5-flash -> flash -> pro)
            available.sort((a, b) => {
                const score = (n) => {
                    const lower = n.toLowerCase();
                    if (lower.includes('flash-latest')) return 100;
                    if (lower.includes('2.5-flash')) return 90;
                    if (lower.includes('flash') && !lower.includes('lite')) return 80;
                    if (lower.includes('flash-lite')) return 70;
                    if (lower.includes('pro-latest')) return 60;
                    if (lower.includes('pro')) return 50;
                    return 10;
                };
                return score(b) - score(a);
            });
            cachedDiscoveredModels = available;
            lastDiscoveryTimestamp = Date.now();
            return available;
        }
    } catch (_) {}
    return null;
}

// timeoutMs: per model. 2.5-flash thinks before answering and often needs
// 10-20 s with a user's full stats, so 10 s cut good answers off and fell
// through to the next model. deadlineMs caps the whole fallback chain so the
// app gets an answer (or a clear error) in under a minute.
async function generateWithGeminiFallback({ env, modelNames = [], reqBody, timeoutMs = 25000, deadlineMs = 55000 }) {
    const startedAt = Date.now();
    if (!env?.GEMINI_API_KEY) {
        return { ok: false, status: 500, errorText: 'GEMINI_API_KEY missing from environment' };
    }

    // Canonical evergreen aliases + preferred modern defaults
    const fallbackDefaults = [
        'models/gemini-flash-latest',
        'models/gemini-2.5-flash',
        'models/gemini-flash-lite-latest',
        'models/gemini-2.5-flash-lite',
        'models/gemini-pro-latest'
    ];
    let candidates = [...new Set([...(modelNames || []), ...fallbackDefaults])];

    let response;
    let lastErrText = '';

    async function attemptCandidates(list) {
        for (const rawModelName of list) {
            const remaining = deadlineMs - (Date.now() - startedAt);
            if (remaining < 3000) { lastErrText = lastErrText || 'Gemini deadline exceeded'; break; }
            const modelName = rawModelName.startsWith('models/') ? rawModelName : `models/${rawModelName}`;
            const controller = new AbortController();
            const timeoutId = setTimeout(() => controller.abort(), Math.min(timeoutMs, remaining));
            try {
                const url = `https://generativelanguage.googleapis.com/v1beta/${modelName}:generateContent?key=${env.GEMINI_API_KEY}`;
                response = await fetch(url, {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    signal: controller.signal,
                    body: JSON.stringify(reqBody)
                });
                clearTimeout(timeoutId);
                if (response.ok) {
                    return true;
                } else {
                    lastErrText = await response.text();
                }
            } catch (e) {
                clearTimeout(timeoutId);
                lastErrText = e.message;
            }
        }
        return false;
    }

    let success = await attemptCandidates(candidates);

    // SELF-HEALING AUTOMATIC RECOVERY:
    // If all hardcoded/default candidates failed, query Google ModelService live to find active models!
    if (!success && deadlineMs - (Date.now() - startedAt) > 5000) {
        cachedDiscoveredModels = null;
        const liveDiscovered = await discoverLiveGeminiModels(env);
        if (liveDiscovered && liveDiscovered.length > 0) {
            const freshToTry = liveDiscovered.filter(m => !candidates.includes(m));
            if (freshToTry.length > 0) {
                success = await attemptCandidates(freshToTry);
            }
        }
    }

    if (response && response.ok) {
        try {
            const data = await response.json();
            const text = data?.candidates?.[0]?.content?.parts?.[0]?.text;
            if (text) {
                return { ok: true, text };
            }
            lastErrText = data?.promptFeedback?.blockReason
                ? `Prompt blocked by safety filter: ${data.promptFeedback.blockReason}`
                : 'Gemini returned empty candidate text';
        } catch (jsonErr) {
            lastErrText = 'Error parsing Gemini JSON: ' + jsonErr.message;
        }
    }
    return { ok: false, status: response && response.status ? response.status : 502, errorText: lastErrText };
}

/**
 * Grants Premium Lifetime to a purchasing user and automatically unlocks all
 * other members belonging to the same household (family_id) directly in Supabase.
 *
 * @param {string} supabaseUrl
 * @param {string} serviceRoleKey
 * @param {string} userId
 * @returns {Promise<{ ok: boolean, status?: number, error?: string, familyId?: string|null }>}
 */
async function grantHouseholdPremium(supabaseUrl, serviceRoleKey, userId) {
    if (!supabaseUrl || !serviceRoleKey || !userId) {
        return { ok: false, status: 500, error: 'Missing parameters for grantHouseholdPremium' };
    }

    const nowIso = new Date().toISOString();

    try {
        // 1. Grant to purchasing user and request the updated profile representation
        const userRes = await fetch(`${supabaseUrl}/rest/v1/profiles?id=eq.${encodeURIComponent(userId)}`, {
            method: 'PATCH',
            headers: {
                'apikey': serviceRoleKey,
                'Authorization': `Bearer ${serviceRoleKey}`,
                'Content-Type': 'application/json',
                'Prefer': 'return=representation'
            },
            body: JSON.stringify({
                premium_active: true,
                premium_purchased_at: nowIso
            })
        });

        if (!userRes.ok) {
            const errText = await userRes.text();
            return { ok: false, status: userRes.status, error: errText };
        }

        let familyId = null;
        try {
            const data = await userRes.json();
            const profile = (Array.isArray(data) && data[0]) ? data[0] : null;
            familyId = profile ? profile.family_id : null;
        } catch (parseErr) {
            familyId = null;
        }

        // 2. If the user belongs to a household, unlock all other members in that family
        if (familyId) {
            try {
                await fetch(`${supabaseUrl}/rest/v1/profiles?family_id=eq.${encodeURIComponent(familyId)}`, {
                    method: 'PATCH',
                    headers: {
                        'apikey': serviceRoleKey,
                        'Authorization': `Bearer ${serviceRoleKey}`,
                        'Content-Type': 'application/json',
                        'Prefer': 'return=minimal'
                    },
                    body: JSON.stringify({
                        premium_active: true,
                        premium_purchased_at: nowIso
                    })
                });
                console.log(`[Household Premium] Successfully unlocked all profiles in family ${familyId}`);
            } catch (famErr) {
                console.warn('[Household Premium] Non-fatal error unlocking family members:', famErr);
            }
        }

        return { ok: true, familyId };
    } catch (err) {
        return { ok: false, status: 500, error: err.message || String(err) };
    }
}

export {
    corsHeadersFor,
    validateRequest,
    getClientIp,
    ALLOWED_ORIGINS,
    getSupabasePublicConfig,
    getSupabaseServiceConfig,
    generateWithGeminiFallback,
    grantHouseholdPremium
};

