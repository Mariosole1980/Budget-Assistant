-- ============================================================
-- Owner "control tower" (2026-12-18)
-- 1. site_visits: anonymous page views of the website and web app
--    (functions/api/visit.js). No IP, no cookies: a daily one-way visitor
--    hash, page name, referring site, utm_* campaign, country, device.
-- 2. feedback: the in-app "Αξιολόγηση & Σχόλια" form already inserts here,
--    but the table never existed, so ratings only reached the mailbox.
--    Users can add their own; nobody can read them except owner_metrics().
-- 3. owner_metrics(): + visits, campaigns, feedback, activity per day,
--    waiting auto-record suggestions.
-- Additive; no existing row changes. Safe to re-run.
-- ============================================================

CREATE TABLE IF NOT EXISTS public.site_visits (
    id BIGSERIAL PRIMARY KEY,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    path TEXT NOT NULL,
    referrer_host TEXT,
    utm_source TEXT,
    utm_medium TEXT,
    utm_campaign TEXT,
    country TEXT,
    device TEXT,
    visitor_hash TEXT
);
CREATE INDEX IF NOT EXISTS site_visits_created_idx ON public.site_visits (created_at DESC);
ALTER TABLE public.site_visits ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.site_visits FROM anon, authenticated;

CREATE TABLE IF NOT EXISTS public.feedback (
    id UUID DEFAULT gen_random_uuid() PRIMARY KEY,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    user_id UUID DEFAULT auth.uid() REFERENCES auth.users(id) ON DELETE SET NULL,
    rating INT NOT NULL CHECK (rating BETWEEN 1 AND 5),
    type TEXT DEFAULT 'suggestion' CHECK (char_length(type) <= 40),
    comment TEXT CHECK (comment IS NULL OR char_length(comment) <= 4000),
    user_email TEXT CHECK (user_email IS NULL OR char_length(user_email) <= 200)
);
CREATE INDEX IF NOT EXISTS feedback_created_idx ON public.feedback (created_at DESC);
ALTER TABLE public.feedback ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.feedback FROM anon, authenticated;
GRANT INSERT (rating, type, comment, user_email) ON public.feedback TO authenticated;
DROP POLICY IF EXISTS feedback_insert_own ON public.feedback;
CREATE POLICY feedback_insert_own ON public.feedback
    FOR INSERT TO authenticated
    WITH CHECK (user_id = auth.uid());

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

    DELETE FROM public.auto_record_skips WHERE created_at < now() - interval '90 days';
    DELETE FROM public.site_visits WHERE created_at < now() - interval '400 days';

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
    ),
    v AS (
        SELECT * FROM public.site_visits
        WHERE created_at >= now() - interval '30 days'
    ),
    pv AS (SELECT * FROM v WHERE path NOT LIKE 'event:%'),
    days AS (
        SELECT d FROM generate_series(date_trunc('day', now()) - interval '13 days', date_trunc('day', now()), interval '1 day') d
    )
    SELECT jsonb_build_object(
        'generated_at', now(),
        'users', jsonb_build_object(
            'total', (SELECT count(*) FROM public.profiles),
            'new_today', (SELECT count(*) FROM public.profiles WHERE created_at >= date_trunc('day', now())),
            'new_7d', (SELECT count(*) FROM public.profiles WHERE created_at >= now() - interval '7 days'),
            'new_30d', (SELECT count(*) FROM public.profiles WHERE created_at >= now() - interval '30 days'),
            'active_today', (SELECT count(DISTINCT user_id) FROM tx WHERE created_at >= date_trunc('day', now())),
            'active_7d', (SELECT count(*) FROM active7),
            'active_30d', (SELECT count(*) FROM active30),
            'cohort_30_60', (SELECT count(*) FROM cohort),
            'cohort_30_60_still_active', (SELECT count(*) FROM cohort c WHERE c.id IN (SELECT user_id FROM active30)),
            'families', (SELECT count(DISTINCT family_id) FROM public.profiles WHERE family_id IS NOT NULL)
        ),
        'by_day', COALESCE((
            SELECT jsonb_agg(jsonb_build_object(
                'day', d::date,
                'signups', (SELECT count(*) FROM public.profiles p WHERE p.created_at >= d AND p.created_at < d + interval '1 day'),
                'tx', (SELECT count(*) FROM tx WHERE tx.created_at >= d AND tx.created_at < d + interval '1 day'),
                'active', (SELECT count(DISTINCT user_id) FROM tx WHERE tx.created_at >= d AND tx.created_at < d + interval '1 day'),
                'visitors', (SELECT count(DISTINCT visitor_hash) FROM pv WHERE pv.created_at >= d AND pv.created_at < d + interval '1 day'),
                'views', (SELECT count(*) FROM pv WHERE pv.created_at >= d AND pv.created_at < d + interval '1 day')
            ) ORDER BY d) FROM days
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
        'site', jsonb_build_object(
            'now_5m', (SELECT count(DISTINCT visitor_hash) FROM pv WHERE created_at >= now() - interval '5 minutes'),
            'visitors_today', (SELECT count(DISTINCT visitor_hash) FROM pv WHERE created_at >= date_trunc('day', now())),
            'views_today', (SELECT count(*) FROM pv WHERE created_at >= date_trunc('day', now())),
            'visitors_7d', (SELECT count(DISTINCT visitor_hash) FROM pv WHERE created_at >= now() - interval '7 days'),
            'visitors_30d', (SELECT count(DISTINCT visitor_hash) FROM pv),
            'views_30d', (SELECT count(*) FROM pv),
            'play_clicks_7d', (SELECT count(*) FROM v WHERE path = 'event:play_click' AND created_at >= now() - interval '7 days'),
            'play_clicks_30d', (SELECT count(*) FROM v WHERE path = 'event:play_click'),
            'pages', COALESCE((SELECT jsonb_agg(row_to_json(s)) FROM (
                SELECT path, count(*) AS views, count(DISTINCT visitor_hash) AS visitors FROM pv
                GROUP BY path ORDER BY count(*) DESC LIMIT 12) s), '[]'::jsonb),
            'sources', COALESCE((SELECT jsonb_agg(row_to_json(s)) FROM (
                SELECT COALESCE(utm_source, referrer_host, 'direct') AS source, count(DISTINCT visitor_hash) AS visitors FROM pv
                GROUP BY 1 ORDER BY 2 DESC LIMIT 12) s), '[]'::jsonb),
            'campaigns', COALESCE((SELECT jsonb_agg(row_to_json(s)) FROM (
                SELECT utm_campaign AS campaign, max(utm_source) AS source, count(DISTINCT visitor_hash) AS visitors,
                       count(*) AS views, max(created_at) AS last_at FROM pv
                WHERE utm_campaign IS NOT NULL GROUP BY utm_campaign ORDER BY 3 DESC LIMIT 12) s), '[]'::jsonb),
            'countries', COALESCE((SELECT jsonb_agg(row_to_json(s)) FROM (
                SELECT COALESCE(country, '??') AS country, count(DISTINCT visitor_hash) AS visitors FROM pv
                GROUP BY 1 ORDER BY 2 DESC LIMIT 8) s), '[]'::jsonb),
            'devices', COALESCE((SELECT jsonb_object_agg(device, n) FROM (
                SELECT COALESCE(device, 'other') AS device, count(DISTINCT visitor_hash) AS n FROM pv GROUP BY 1) s), '{}'::jsonb)
        ),
        'feedback', jsonb_build_object(
            'count_30d', (SELECT count(*) FROM public.feedback WHERE created_at >= now() - interval '30 days'),
            'avg_30d', (SELECT round(avg(rating)::numeric, 1) FROM public.feedback WHERE created_at >= now() - interval '30 days'),
            'low_7d', (SELECT count(*) FROM public.feedback WHERE rating <= 2 AND created_at >= now() - interval '7 days'),
            'latest', COALESCE((SELECT jsonb_agg(row_to_json(s)) FROM (
                SELECT f.created_at, f.rating, f.type, f.comment,
                       COALESCE(p.display_name, split_part(f.user_email, '@', 1)) AS who
                FROM public.feedback f LEFT JOIN public.profiles p ON p.id = f.user_id
                ORDER BY f.created_at DESC LIMIT 15) s), '[]'::jsonb)
        ),
        'people', COALESCE((SELECT jsonb_agg(row_to_json(s)) FROM (
            SELECT p.display_name AS name, p.email, p.created_at,
                   (SELECT max(t.created_at) FROM public.transactions t WHERE t.user_id = p.id) AS last_tx,
                   (SELECT count(*) FROM tx WHERE tx.user_id = p.id AND tx.created_at >= now() - interval '30 days') AS tx_30d,
                   (SELECT count(*) FROM tx WHERE tx.user_id = p.id AND tx.bank_transaction_id LIKE 'notif:%' AND tx.created_at >= now() - interval '30 days') AS auto_30d,
                   CASE WHEN p.pro_plan = 'founders' THEN 'founders'
                        WHEN p.pro_until > now() THEN 'pro'
                        WHEN p.premium_active IS TRUE THEN 'legacy'
                        WHEN p.pro_trial_until > now() THEN 'trial'
                        ELSE 'free' END AS plan,
                   (p.ai_plus_until > now()) AS ai_plus,
                   (p.family_id IS NOT NULL) AS in_family
            FROM public.profiles p
            ORDER BY (SELECT max(t.created_at) FROM public.transactions t WHERE t.user_id = p.id) DESC NULLS LAST, p.created_at DESC
            LIMIT 300) s), '[]'::jsonb),
        'auto_record', jsonb_build_object(
            'recorded_today', (SELECT count(*) FROM tx WHERE bank_transaction_id LIKE 'notif:%' AND created_at >= date_trunc('day', now())),
            'recorded_7d', (SELECT count(*) FROM tx WHERE bank_transaction_id LIKE 'notif:%' AND created_at >= now() - interval '7 days'),
            'recorded_30d', (SELECT count(*) FROM tx WHERE bank_transaction_id LIKE 'notif:%' AND created_at >= now() - interval '30 days'),
            'users_30d', (SELECT count(DISTINCT user_id) FROM tx WHERE bank_transaction_id LIKE 'notif:%' AND created_at >= now() - interval '30 days'),
            'suggestions_waiting', (SELECT count(*) FROM public.auto_record_suggestions WHERE status = 'pending'),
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
