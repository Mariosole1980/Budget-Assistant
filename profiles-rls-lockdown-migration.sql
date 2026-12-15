-- ============================================================================
-- SQL Migration: Lock down SELECT on public.profiles (own + family only)
-- ============================================================================
--
-- PROBLEM (found 2026-12-15 on project nnatvvahoeiemkfmzpwp)
--   public.profiles has two SELECT policies with qual = true:
--     * "Profiles visible to everyone"                    (made in the dashboard, not in the repo)
--     * "Allow read-only profile access by email or id"   (re-created by
--        family-budget-migration.sql, tenant-isolation-migration.sql and
--        profiles-canonical-schema.sql every time one of them was re-run)
--   Policies are OR-ed together, so either one lets ANY signed-in user (and,
--   if a policy is granted TO public, even the anon key) read every user's row:
--   email, display_name, premium_active, ai_plus_until, family_id, partner_id,
--   fcm_token, ...
--
-- WHY NO REPLACEMENT RPC IS NEEDED
--   Audit of every reader of profiles (2026-12-15):
--     * js/authService.js        loadUserProfiles: own row (id = auth.uid())
--                                and family rows (family_id = my family).
--     * js/notificationHub.js    own row.
--     * js/userProfileService.js, js/currencyFormattingService.js,
--       js/notificationCenter.js UPDATE own row (UPDATE policy, untouched here).
--     * js/partnerSyncService.js invite-by-email does NOT read profiles: it
--                                checks state.familyProfiles, INSERTs into
--                                pending_invitations and opens a mailto: link.
--                                Joining goes through the SECURITY DEFINER RPC
--                                join_family_group(invite_code).
--     * functions/api/*          service role, bypasses RLS: unaffected.
--     * SQL: every policy on other tables that sub-selects profiles does so
--       with id = auth.uid() (own row), and the family RPCs
--       in the repo (create/join/leave_family_group, change_member_role,
--       rename_family_group, admin_get_usage, get_my_family_id,
--       is_my_family) are SECURITY DEFINER. kick_family_member and
--       get_ai_usage/get_scan_usage live only in the DB: the PRE-FLIGHT
--       query below lists any non-DEFINER function that reads profiles.
--   Nothing needs to look up a stranger's profile, so we do NOT add an
--   email-lookup RPC: it would itself be an "is this email registered?"
--   oracle.
--
-- WHAT THIS DOES (one transaction; all-or-nothing)
--   1. Re-creates get_my_family_id() as SECURITY DEFINER, STABLE, with a
--      fixed search_path (the policy below calls it; SECURITY DEFINER avoids
--      the infinite-recursion problem of sub-selecting profiles from a
--      profiles policy).
--   2. Re-creates "Allow read own or family profiles" (idempotent).
--   3. Drops the two open policies by name.
--   4. Drops ANY other SELECT/ALL policy on profiles whose USING is just
--      `true` (catches dashboard-made copies under other names).
--   5. Fails (and rolls back) if a SELECT policy with qual = true remains.
--
--   INSERT / UPDATE / DELETE policies on profiles are NOT touched.
--
-- PRE-FLIGHT (read-only, run first in the SQL editor and keep the output):
--   SELECT policyname, cmd, roles, qual, with_check
--     FROM pg_policies WHERE schemaname = 'public' AND tablename = 'profiles';
--
--   -- Functions NOT marked SECURITY DEFINER that read profiles. Any row here
--   -- (other than trigger functions reading only id = auth.uid()) must be
--   -- checked before applying, because it will start seeing only own/family:
--   SELECT p.proname, p.prosecdef
--     FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
--    WHERE n.nspname = 'public' AND NOT p.prosecdef
--      AND p.prosrc ILIKE '%profiles%';
--
--   -- Policies on OTHER tables that read profiles (must use id = auth.uid()):
--   SELECT tablename, policyname, qual, with_check FROM pg_policies
--    WHERE schemaname = 'public' AND tablename <> 'profiles'
--      AND (qual ILIKE '%profiles%' OR with_check ILIKE '%profiles%');
--
-- ROLLBACK (only if something breaks; re-opens the leak, so temporary):
--   CREATE POLICY "Allow read-only profile access by email or id"
--     ON public.profiles FOR SELECT TO authenticated USING (true);
-- ============================================================================

BEGIN;

-- 1. Helper used by the policy (SECURITY DEFINER -> no RLS recursion).
CREATE OR REPLACE FUNCTION public.get_my_family_id()
RETURNS UUID
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    my_family_id UUID;
BEGIN
    SELECT family_id INTO my_family_id
    FROM public.profiles
    WHERE id = auth.uid();
    RETURN my_family_id;
END;
$$;

-- (CREATE OR REPLACE keeps the existing EXECUTE grants; other tables'
-- policies may call this helper too, so grants are deliberately unchanged.)

-- 2. The intended read policy: own row, or rows in my family.
DROP POLICY IF EXISTS "Allow read own or family profiles" ON public.profiles;
CREATE POLICY "Allow read own or family profiles" ON public.profiles
    FOR SELECT TO authenticated USING (
        id = auth.uid()
        OR (
            family_id IS NOT NULL
            AND family_id = public.get_my_family_id()
        )
    );

-- 3. Drop the two known open policies.
DROP POLICY IF EXISTS "Profiles visible to everyone" ON public.profiles;
DROP POLICY IF EXISTS "Allow read-only profile access by email or id" ON public.profiles;

-- 4. Drop any other wide-open SELECT/ALL policy on profiles.
DO $$
DECLARE
    pol RECORD;
BEGIN
    FOR pol IN
        SELECT policyname
          FROM pg_policies
         WHERE schemaname = 'public'
           AND tablename  = 'profiles'
           AND cmd IN ('SELECT', 'ALL')
           AND policyname <> 'Allow read own or family profiles'
           AND btrim(coalesce(qual, ''), ' ()') = 'true'
    LOOP
        RAISE NOTICE 'Dropping open policy on public.profiles: %', pol.policyname;
        EXECUTE format('DROP POLICY %I ON public.profiles', pol.policyname);
    END LOOP;
END;
$$;

-- 5. Safety net: refuse to commit if profiles is still readable by everyone.
DO $$
BEGIN
    IF EXISTS (
        SELECT 1 FROM pg_policies
         WHERE schemaname = 'public'
           AND tablename  = 'profiles'
           AND cmd IN ('SELECT', 'ALL')
           AND btrim(coalesce(qual, ''), ' ()') = 'true'
    ) THEN
        RAISE EXCEPTION 'profiles still has a SELECT policy with qual = true; rolling back';
    END IF;
    IF NOT EXISTS (
        SELECT 1 FROM pg_policies
         WHERE schemaname = 'public'
           AND tablename  = 'profiles'
           AND policyname = 'Allow read own or family profiles'
    ) THEN
        RAISE EXCEPTION 'own/family read policy missing; rolling back';
    END IF;
END;
$$;

COMMIT;

-- ============================================================================
-- VERIFY (after COMMIT)
--   SELECT policyname, cmd, roles, qual FROM pg_policies
--    WHERE schemaname = 'public' AND tablename = 'profiles';
--   -> exactly one SELECT policy: "Allow read own or family profiles".
--
--   In the app, as user A (no family): Settings > profile loads; as a family
--   member: the family member list still shows the partner; invite by email
--   still saves the invitation and opens the mail client.
--
--   With A's JWT, REST call GET /rest/v1/profiles?select=id  -> only A's row
--   (+ A's family members), never other users.
-- ============================================================================
