-- ============================================================================
-- Health monitoring (Phase 1): app errors, auto-record health, data checks
-- ============================================================================
-- 1. public.client_errors      errors caught on phones/browsers, grouped per
--                              day by fingerprint (one row per error per day).
--                              Written only through record_client_error()
--                              by the server (service role). Kept 30 days.
-- 2. device_ingest_tokens      + health columns: what each phone last said
--                              about its auto-record listener.
-- 3. admin_get_health()        owner-only report for the in-app Admin
--                              Dashboard: errors, devices, likely duplicates,
--                              odd data. Same admin gate as admin_get_usage().
--
-- Safe to re-run (IF NOT EXISTS / CREATE OR REPLACE). Touches no user data.
-- ============================================================================

BEGIN;

-- 1. App errors ---------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.client_errors (
    id           BIGSERIAL PRIMARY KEY,
    fingerprint  TEXT NOT NULL,
    day          DATE NOT NULL DEFAULT (now() AT TIME ZONE 'utc')::date,
    message      TEXT NOT NULL,
    source       TEXT,
    stack        TEXT,
    app_version  TEXT,
    platform     TEXT,
    user_id      UUID,
    users        UUID[] NOT NULL DEFAULT '{}',
    count        INTEGER NOT NULL DEFAULT 1,
    first_seen   TIMESTAMPTZ NOT NULL DEFAULT now(),
    last_seen    TIMESTAMPTZ NOT NULL DEFAULT now(),
    UNIQUE (fingerprint, day)
);
-- RLS on and no policies: phones never read or write this table directly.
ALTER TABLE public.client_errors ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.client_errors FROM anon, authenticated;

CREATE OR REPLACE FUNCTION public.record_client_error(
    p_fingerprint TEXT, p_message TEXT, p_source TEXT, p_stack TEXT,
    p_app_version TEXT, p_platform TEXT, p_user_id UUID
) RETURNS VOID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
    INSERT INTO public.client_errors (fingerprint, message, source, stack, app_version, platform, user_id, users)
    VALUES (left(p_fingerprint, 64), left(p_message, 500), left(p_source, 300), left(p_stack, 2000),
            left(p_app_version, 20), left(p_platform, 20), p_user_id,
            CASE WHEN p_user_id IS NULL THEN '{}'::uuid[] ELSE ARRAY[p_user_id] END)
    ON CONFLICT (fingerprint, day) DO UPDATE SET
        count       = public.client_errors.count + 1,
        last_seen   = now(),
        app_version = EXCLUDED.app_version,
        users       = CASE
                        WHEN p_user_id IS NULL OR p_user_id = ANY (public.client_errors.users)
                             OR cardinality(public.client_errors.users) >= 50
                        THEN public.client_errors.users
                        ELSE public.client_errors.users || p_user_id
                      END;
    -- Keep 30 days.
    DELETE FROM public.client_errors WHERE day < (now() AT TIME ZONE 'utc')::date - 30;
END;
$$;
REVOKE EXECUTE ON FUNCTION public.record_client_error(TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, UUID) FROM PUBLIC, anon, authenticated;

-- 2. Auto-record health per phone ---------------------------------------------
ALTER TABLE public.device_ingest_tokens ADD COLUMN IF NOT EXISTS health_checked_at  TIMESTAMPTZ;
ALTER TABLE public.device_ingest_tokens ADD COLUMN IF NOT EXISTS access_granted     BOOLEAN;
ALTER TABLE public.device_ingest_tokens ADD COLUMN IF NOT EXISTS listener_connected BOOLEAN;
ALTER TABLE public.device_ingest_tokens ADD COLUMN IF NOT EXISTS queued_count       INTEGER;
ALTER TABLE public.device_ingest_tokens ADD COLUMN IF NOT EXISTS app_version        TEXT;

-- 3. Owner-only health report -------------------------------------------------
CREATE OR REPLACE FUNCTION public.admin_get_health()
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, auth
AS $$
DECLARE
    current_email TEXT;
    v_errors JSONB := '[]'::jsonb;
    v_errors_24h BIGINT := 0;
    v_devices JSONB := '[]'::jsonb;
    v_dupes JSONB := '[]'::jsonb;
    v_odd JSONB := '{}'::jsonb;
BEGIN
    SELECT email INTO current_email FROM auth.users WHERE id = auth.uid();
    IF current_email IS DISTINCT FROM 'marios.ko@hotmail.com' THEN
        RETURN jsonb_build_object('error', 'forbidden');
    END IF;

    -- Errors of the last 7 days, most frequent first.
    BEGIN
        SELECT COALESCE(sum(count), 0) INTO v_errors_24h
          FROM public.client_errors WHERE last_seen > now() - interval '24 hours';
        SELECT COALESCE(jsonb_agg(e ORDER BY (e->>'count')::int DESC), '[]'::jsonb) INTO v_errors
          FROM (
            SELECT jsonb_build_object(
                     'message', max(message),
                     'source', max(source),
                     'count', sum(count),
                     'users', (SELECT count(DISTINCT u) FROM public.client_errors c2, unnest(c2.users) u
                                WHERE c2.fingerprint = c.fingerprint AND c2.day > (now() AT TIME ZONE 'utc')::date - 7),
                     'last_seen', max(last_seen),
                     'app_version', max(app_version),
                     'platform', max(platform)) AS e
              FROM public.client_errors c
             WHERE day > (now() AT TIME ZONE 'utc')::date - 7
             GROUP BY fingerprint
             ORDER BY sum(count) DESC
             LIMIT 15
          ) x;
    EXCEPTION WHEN OTHERS THEN
        v_errors := '[]'::jsonb;
    END;

    -- Phones with auto-record: last recording and what the phone last reported.
    BEGIN
        SELECT COALESCE(jsonb_agg(d ORDER BY d->>'name'), '[]'::jsonb) INTO v_devices
          FROM (
            SELECT jsonb_build_object(
                     'name', COALESCE(NULLIF(p.display_name, ''), split_part(u.email, '@', 1)),
                     'device', right(t.device_id, 6),
                     'last_recorded', (SELECT max(tx.created_at) FROM public.transactions tx
                                        WHERE tx.user_id = t.user_id AND tx.bank_transaction_id LIKE 'notif:%'),
                     'last_used_at', t.last_used_at,
                     'health_checked_at', t.health_checked_at,
                     'access_granted', t.access_granted,
                     'listener_connected', t.listener_connected,
                     'queued', t.queued_count,
                     'app_version', t.app_version) AS d
              FROM public.device_ingest_tokens t
              JOIN auth.users u ON u.id = t.user_id
              LEFT JOIN public.profiles p ON p.id = t.user_id
             WHERE t.revoked_at IS NULL
          ) x;
    EXCEPTION WHEN OTHERS THEN
        v_devices := '[]'::jsonb;
    END;

    -- Likely duplicates in the last 14 days: same household, amount, type and
    -- day, both active, created within 20 minutes of each other.
    BEGIN
        SELECT COALESCE(jsonb_agg(x ORDER BY x->>'date' DESC), '[]'::jsonb) INTO v_dupes
          FROM (
            SELECT jsonb_build_object(
                     'date', a.date,
                     'amount', a.amount,
                     'type', a.type,
                     'a_note', left(COALESCE(a.note, ''), 40),
                     'b_note', left(COALESCE(b.note, ''), 40),
                     'a_auto', a.bank_transaction_id LIKE 'notif:%',
                     'b_auto', b.bank_transaction_id LIKE 'notif:%',
                     'minutes_apart', round(abs(extract(epoch FROM (b.created_at - a.created_at))) / 60)) AS x
              FROM public.transactions a
              JOIN public.transactions b
                ON b.id > a.id
               AND COALESCE(b.family_id::text, b.user_id::text) = COALESCE(a.family_id::text, a.user_id::text)
               AND b.amount = a.amount AND b.type = a.type AND b.date = a.date
               AND abs(extract(epoch FROM (b.created_at - a.created_at))) <= 1200
             WHERE a.status = 'active' AND b.status = 'active'
               AND a.created_at > now() - interval '14 days'
               AND a.amount > 0.01
             LIMIT 30
          ) y;
    EXCEPTION WHEN OTHERS THEN
        v_dupes := '[]'::jsonb;
    END;

    -- Odd data that usually means a bug.
    BEGIN
        SELECT jsonb_build_object(
                 'non_positive_amounts', (SELECT count(*) FROM public.transactions WHERE status = 'active' AND (amount IS NULL OR amount <= 0)),
                 'far_future_dates', (SELECT count(*) FROM public.transactions WHERE status = 'active' AND date > (now() + interval '6 years')::date),
                 'missing_category', (SELECT count(*) FROM public.transactions WHERE status = 'active' AND COALESCE(category, '') = '' AND type IN ('expense', 'income'))
               ) INTO v_odd;
    EXCEPTION WHEN OTHERS THEN
        v_odd := '{}'::jsonb;
    END;

    RETURN jsonb_build_object(
        'generated_at', now(),
        'errors_24h', v_errors_24h,
        'errors', v_errors,
        'devices', v_devices,
        'duplicates', v_dupes,
        'odd', v_odd
    );
END;
$$;
REVOKE EXECUTE ON FUNCTION public.admin_get_health() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.admin_get_health() TO authenticated;

COMMIT;
