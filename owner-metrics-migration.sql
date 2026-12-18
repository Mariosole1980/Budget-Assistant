-- ============================================================
-- Owner metrics + skipped bank notifications log (2026-12-18)
--
-- 1. auto_record_skips: one row per bank notification the server did NOT
--    record (balance alert, OTP, unrecognised wording...). No personal data:
--    the bank, the reason, the few words of the rule that matched
--    ("ληγει", "κωδικ"), whether an amount was found, and a one-way hash of
--    the user id (to count how many people are affected). Never the text.
--    Written by the server (service role) only; nobody can read it through
--    the API except via owner_metrics().
-- 2. app_owners: who may call owner_metrics().
-- 3. owner_metrics(): the numbers page (owner.html). Counts only.
-- Additive; no existing row changes. Safe to re-run.
-- ============================================================

CREATE TABLE IF NOT EXISTS public.auto_record_skips (
    id BIGSERIAL PRIMARY KEY,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    bank TEXT,
    package_name TEXT,
    reason TEXT NOT NULL,
    matched TEXT,
    has_amount BOOLEAN,
    user_hash TEXT
);
CREATE INDEX IF NOT EXISTS auto_record_skips_created_idx ON public.auto_record_skips (created_at DESC);
ALTER TABLE public.auto_record_skips ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.auto_record_skips FROM anon, authenticated;

CREATE TABLE IF NOT EXISTS public.app_owners (
    user_id UUID PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE
);
ALTER TABLE public.app_owners ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.app_owners FROM anon, authenticated;

-- The owner's account (Marios Kontos).
INSERT INTO public.app_owners (user_id)
SELECT id FROM public.profiles WHERE id::text LIKE 'c13f513d-b588-472b-86f8-%'
ON CONFLICT DO NOTHING;

CREATE OR REPLACE FUNCTION public.owner_metrics()
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    result JSONB;
BEGIN
    IF NOT EXISTS (SELECT 1 FROM public.app_owners WHERE user_id = auth.uid()) THEN
        RAISE EXCEPTION 'not allowed' USING ERRCODE = '42501';
    END IF;

    -- Old skip rows are not needed for long.
    DELETE FROM public.auto_record_skips WHERE created_at < now() - interval '90 days';

    WITH tx AS (
        SELECT user_id, created_at, bank_transaction_id
        FROM public.transactions
        WHERE created_at >= now() - interval '60 days'
    ),
    active7 AS (SELECT DISTINCT user_id FROM tx WHERE created_at >= now() - interval '7 days'),
    active30 AS (SELECT DISTINCT user_id FROM tx WHERE created_at >= now() - interval '30 days'),
    cohort AS (
        SELECT id FROM public.profiles
        WHERE created_at >= now() - interval '60 days' AND created_at < now() - interval '30 days'
    )
    SELECT jsonb_build_object(
        'generated_at', now(),
        'users', jsonb_build_object(
            'total', (SELECT count(*) FROM public.profiles),
            'new_7d', (SELECT count(*) FROM public.profiles WHERE created_at >= now() - interval '7 days'),
            'new_30d', (SELECT count(*) FROM public.profiles WHERE created_at >= now() - interval '30 days'),
            'active_7d', (SELECT count(*) FROM active7),
            'active_30d', (SELECT count(*) FROM active30),
            'cohort_30_60', (SELECT count(*) FROM cohort),
            'cohort_30_60_still_active', (SELECT count(*) FROM cohort c WHERE c.id IN (SELECT user_id FROM active30)),
            'families', (SELECT count(DISTINCT family_id) FROM public.profiles WHERE family_id IS NOT NULL)
        ),
        'new_by_day', COALESCE((
            SELECT jsonb_agg(jsonb_build_object('day', d::date, 'n', (
                SELECT count(*) FROM public.profiles p
                WHERE p.created_at >= d AND p.created_at < d + interval '1 day'
            )) ORDER BY d)
            FROM generate_series(date_trunc('day', now()) - interval '13 days', date_trunc('day', now()), interval '1 day') d
        ), '[]'::jsonb),
        'money', jsonb_build_object(
            'pro_active', (SELECT count(*) FROM public.profiles WHERE pro_until > now()),
            'legacy_premium', (SELECT count(*) FROM public.profiles WHERE premium_active IS TRUE),
            'founders', (SELECT count(*) FROM public.profiles WHERE pro_plan = 'founders'),
            'ai_plus_active', (SELECT count(*) FROM public.profiles WHERE ai_plus_until > now()),
            'trial_active', (SELECT count(*) FROM public.profiles WHERE pro_trial_until > now()),
            'play_subscriptions_active', (SELECT count(*) FROM public.play_subscriptions WHERE expiry_time > now()),
            'play_by_product', COALESCE((
                SELECT jsonb_object_agg(product_id, n) FROM (
                    SELECT product_id, count(*) n FROM public.play_subscriptions
                    WHERE expiry_time > now() GROUP BY product_id
                ) s
            ), '{}'::jsonb)
        ),
        'auto_record', jsonb_build_object(
            'recorded_7d', (SELECT count(*) FROM tx WHERE bank_transaction_id LIKE 'notif:%' AND created_at >= now() - interval '7 days'),
            'recorded_30d', (SELECT count(*) FROM tx WHERE bank_transaction_id LIKE 'notif:%' AND created_at >= now() - interval '30 days'),
            'users_30d', (SELECT count(DISTINCT user_id) FROM tx WHERE bank_transaction_id LIKE 'notif:%' AND created_at >= now() - interval '30 days'),
            'skipped_30d', (SELECT count(*) FROM public.auto_record_skips WHERE created_at >= now() - interval '30 days'),
            'skips', COALESCE((
                SELECT jsonb_agg(row_to_json(s) ORDER BY s.n DESC) FROM (
                    SELECT bank, reason, matched, count(*) AS n,
                           count(DISTINCT user_hash) AS users, max(created_at) AS last_at
                    FROM public.auto_record_skips
                    WHERE created_at >= now() - interval '30 days'
                    GROUP BY bank, reason, matched
                    ORDER BY count(*) DESC
                    LIMIT 40
                ) s
            ), '[]'::jsonb)
        )
    ) INTO result;
    RETURN result;
END;
$$;

REVOKE ALL ON FUNCTION public.owner_metrics() FROM public, anon;
GRANT EXECUTE ON FUNCTION public.owner_metrics() TO authenticated;
