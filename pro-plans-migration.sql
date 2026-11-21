-- ============================================================
-- PRO restructure (2026-11): data changes
-- ============================================================
-- Idempotent. Run once in the Supabase SQL editor.
--
-- 1. Cloud sync becomes unlimited on the free plan: remove the trigger that
--    rejected a free user's 76th transaction of the month
--    (premium-security-fix-migration.sql). The function is kept, unused.
-- 2. profiles.ai_plus_until: end of the paid AI Plus period (NULL = none).
--    The server reads it for AI limits (functions/api/_plan_limits.js) and
--    falls back without it, so the order of deploy and migration is free.
-- 3. ai_plus_until is server-controlled like premium_active: extend the
--    existing protect_premium_columns() trigger so a user cannot give
--    themselves AI Plus by updating their own profile.
-- ============================================================

DROP TRIGGER IF EXISTS trg_enforce_cloud_tx_limit ON public.transactions;

ALTER TABLE public.profiles ADD COLUMN IF NOT EXISTS ai_plus_until TIMESTAMPTZ;

CREATE OR REPLACE FUNCTION public.protect_premium_columns()
RETURNS TRIGGER AS $$
BEGIN
    IF (NEW.premium_active IS DISTINCT FROM OLD.premium_active
        OR NEW.premium_purchased_at IS DISTINCT FROM OLD.premium_purchased_at
        OR NEW.ai_plus_until IS DISTINCT FROM OLD.ai_plus_until)
       AND auth.role() <> 'service_role' THEN
        RAISE EXCEPTION 'premium_active is server-controlled and cannot be modified directly.';
    END IF;
    RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_protect_premium ON public.profiles;
CREATE TRIGGER trg_protect_premium
    BEFORE UPDATE ON public.profiles
    FOR EACH ROW EXECUTE FUNCTION public.protect_premium_columns();
