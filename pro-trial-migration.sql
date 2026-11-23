-- ============================================================
-- PRO free trial (7 days, once per household)
-- ============================================================
-- Idempotent. Run once in the Supabase SQL editor.
--
-- 1. profiles.pro_trial_started_at / pro_trial_until: set only by
--    /api/pro-trial (service role) when a user starts the trial. The server
--    refuses a second trial in the same family (any member with
--    pro_trial_started_at) and for households that already own PRO.
-- 2. Both columns are server-controlled like premium_active: extend the
--    protect_premium_columns() trigger so nobody can give themselves a trial
--    (or extend one) by updating their own profile.
-- Until this runs the app and the server behave as before (no trial).
-- ============================================================

ALTER TABLE public.profiles ADD COLUMN IF NOT EXISTS pro_trial_started_at TIMESTAMPTZ;
ALTER TABLE public.profiles ADD COLUMN IF NOT EXISTS pro_trial_until TIMESTAMPTZ;

CREATE OR REPLACE FUNCTION public.protect_premium_columns()
RETURNS TRIGGER AS $$
BEGIN
    IF (NEW.premium_active IS DISTINCT FROM OLD.premium_active
        OR NEW.premium_purchased_at IS DISTINCT FROM OLD.premium_purchased_at
        OR NEW.ai_plus_until IS DISTINCT FROM OLD.ai_plus_until
        OR NEW.pro_trial_started_at IS DISTINCT FROM OLD.pro_trial_started_at
        OR NEW.pro_trial_until IS DISTINCT FROM OLD.pro_trial_until)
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
