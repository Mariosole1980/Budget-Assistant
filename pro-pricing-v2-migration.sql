-- ============================================================
-- PRO pricing v2 (2026-12): yearly subscription, lifetime, Founders
-- ============================================================
-- Idempotent. Run once in the Supabase SQL editor.
--
-- 1. profiles.pro_until: end of the paid PRO yearly period (Google Play
--    subscription pro_yearly). NULL = no subscription. Like the 7-day trial,
--    it covers the whole household while it runs; it ends by itself when not
--    renewed. premium_active stays the flag for one-time PRO (lifetime,
--    Founders, legacy) and is never set by the subscription.
-- 2. profiles.pro_plan: which plan this user bought ('founders' | 'lifetime' |
--    'yearly'); NULL for older buyers and for household members. Used for the
--    Founders counter and to show the right plan.
-- 3. Both are server-controlled like premium_active: extend
--    protect_premium_columns() so nobody can set them on their own profile.
-- 4. founders_status(): the real number of Founders places taken (of 50).
--    Readable by anyone (the website shows it too); it returns counts only.
-- Until this runs the app and the server behave as before.
-- ============================================================

ALTER TABLE public.profiles ADD COLUMN IF NOT EXISTS pro_until TIMESTAMPTZ;
ALTER TABLE public.profiles ADD COLUMN IF NOT EXISTS pro_plan TEXT;

DO $$
BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'profiles_pro_plan_check') THEN
        ALTER TABLE public.profiles
            ADD CONSTRAINT profiles_pro_plan_check CHECK (pro_plan IS NULL OR pro_plan IN ('founders', 'lifetime', 'yearly'));
    END IF;
END $$;

CREATE OR REPLACE FUNCTION public.protect_premium_columns()
RETURNS TRIGGER AS $$
BEGIN
    IF (NEW.premium_active IS DISTINCT FROM OLD.premium_active
        OR NEW.premium_purchased_at IS DISTINCT FROM OLD.premium_purchased_at
        OR NEW.ai_plus_until IS DISTINCT FROM OLD.ai_plus_until
        OR NEW.pro_trial_started_at IS DISTINCT FROM OLD.pro_trial_started_at
        OR NEW.pro_trial_until IS DISTINCT FROM OLD.pro_trial_until
        OR NEW.pro_until IS DISTINCT FROM OLD.pro_until
        OR NEW.pro_plan IS DISTINCT FROM OLD.pro_plan)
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

CREATE OR REPLACE FUNCTION public.founders_status()
RETURNS JSON
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    v_total INT := 50;
    v_taken INT := 0;
BEGIN
    SELECT count(*) INTO v_taken FROM public.profiles WHERE pro_plan = 'founders';
    RETURN json_build_object(
        'total', v_total,
        'taken', v_taken,
        'left', GREATEST(v_total - v_taken, 0),
        'open', v_taken < v_total
    );
END;
$$;

REVOKE ALL ON FUNCTION public.founders_status() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.founders_status() TO anon, authenticated;
