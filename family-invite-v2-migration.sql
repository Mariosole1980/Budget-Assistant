-- ============================================================
-- Family invites v2 (2026-12-18)
--   1. Household PRO: the member limit in join_family_group checks the
--      whole household (any member with PRO, PRO yearly or a running trial),
--      not only the person joining. "1 άδεια καλύπτει όλο το σπίτι".
--   2. SECURITY: family_groups is readable only by its own members. The old
--      policy also allowed "invite_code IS NOT NULL", i.e. every signed-in
--      user could list every family's name and invite code.
--   3. Invite lookups go through SECURITY DEFINER functions instead:
--      get_family_invite_preview(code), get_my_pending_invitations().
--   4. regenerate_family_invite_code(): admin issues a new code, the old one
--      stops working.
-- No user data is changed. Safe to re-run.
-- ============================================================

-- 1. Household PRO helper (used inside join_family_group, which is SECURITY DEFINER)
CREATE OR REPLACE FUNCTION public.family_has_pro(fid UUID, joiner UUID)
RETURNS BOOLEAN
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
    SELECT EXISTS (
        SELECT 1 FROM public.profiles p
        WHERE (p.family_id = fid OR p.id = joiner)
          AND (COALESCE(p.premium_active, false)
               OR p.pro_until > now()
               OR p.pro_trial_until > now())
    );
$$;
REVOKE ALL ON FUNCTION public.family_has_pro(UUID, UUID) FROM PUBLIC, anon, authenticated;

-- Patch only the member-limit check of the live join_family_group; the rest
-- of the function (role from pending_invitations only, account/category
-- merge) stays exactly as it is.
DO $$
DECLARE f TEXT; g TEXT;
BEGIN
    f := pg_get_functiondef('public.join_family_group(text,text)'::regprocedure);
    IF position('family_has_pro' IN f) > 0 THEN
        RAISE NOTICE 'join_family_group already patched';
        RETURN;
    END IF;
    g := regexp_replace(f,
        'NOT\s+COALESCE\(\s*\(SELECT premium_active FROM public\.profiles WHERE id = auth\.uid\(\)\),\s*false\s*\)',
        'NOT public.family_has_pro(target_family_id, auth.uid())');
    IF g = f THEN
        RAISE EXCEPTION 'join_family_group: member-limit check not found, nothing changed';
    END IF;
    EXECUTE g;
END $$;

-- 2. family_groups: members only
DROP POLICY IF EXISTS "Allow members to read family group" ON public.family_groups;
CREATE POLICY "Allow members to read family group" ON public.family_groups
    FOR SELECT TO authenticated USING (
        EXISTS (
            SELECT 1 FROM public.profiles
            WHERE id = auth.uid() AND family_id = family_groups.id
        )
    );

-- 3a. What the invitee sees before joining (name, size, who runs it)
CREATE OR REPLACE FUNCTION public.get_family_invite_preview(code TEXT)
RETURNS JSON
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
DECLARE g RECORD; n INT; admin_name TEXT; mine UUID;
BEGIN
    IF auth.uid() IS NULL THEN RETURN NULL; END IF;
    SELECT id, name INTO g FROM public.family_groups WHERE invite_code = upper(trim(code));
    IF g.id IS NULL THEN RETURN NULL; END IF;
    SELECT count(*) INTO n FROM public.profiles WHERE family_id = g.id;
    SELECT NULLIF(trim(display_name), '') INTO admin_name FROM public.profiles
        WHERE family_id = g.id AND role = 'admin' ORDER BY created_at NULLS LAST LIMIT 1;
    SELECT family_id INTO mine FROM public.profiles WHERE id = auth.uid();
    RETURN json_build_object(
        'name', g.name,
        'members', n,
        'admin_name', admin_name,
        'already_member', mine = g.id,
        'has_pro', public.family_has_pro(g.id, auth.uid())
    );
END $$;
REVOKE ALL ON FUNCTION public.get_family_invite_preview(TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_family_invite_preview(TEXT) TO authenticated;

-- 3b. Invitations sent to my email (replaces the family_groups embed)
CREATE OR REPLACE FUNCTION public.get_my_pending_invitations()
RETURNS TABLE (id UUID, family_id UUID, family_name TEXT, invite_code TEXT, role TEXT, invited_by_name TEXT, members INT)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
    SELECT pi.id, pi.family_id, fg.name, fg.invite_code, pi.role,
           NULLIF(trim(inv.display_name), ''),
           (SELECT count(*)::INT FROM public.profiles m WHERE m.family_id = pi.family_id)
    FROM public.pending_invitations pi
    JOIN public.family_groups fg ON fg.id = pi.family_id
    LEFT JOIN public.profiles inv ON inv.id = pi.invited_by
    WHERE auth.uid() IS NOT NULL
      AND lower(pi.invited_email) = lower((SELECT email FROM public.profiles WHERE profiles.id = auth.uid()))
    ORDER BY pi.created_at DESC;
$$;
REVOKE ALL ON FUNCTION public.get_my_pending_invitations() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_my_pending_invitations() TO authenticated;

-- 4. New invite code (admins only)
CREATE OR REPLACE FUNCTION public.regenerate_family_invite_code()
RETURNS TEXT
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE fid UUID; r TEXT; new_code TEXT;
BEGIN
    SELECT family_id, role INTO fid, r FROM public.profiles WHERE id = auth.uid();
    IF fid IS NULL OR r <> 'admin' THEN
        RAISE EXCEPTION 'Only a family admin can change the invite code';
    END IF;
    LOOP
        new_code := upper(substring(md5(random()::text || clock_timestamp()::text) FROM 1 FOR 6));
        EXIT WHEN NOT EXISTS (SELECT 1 FROM public.family_groups WHERE invite_code = new_code);
    END LOOP;
    UPDATE public.family_groups SET invite_code = new_code WHERE id = fid;
    RETURN new_code;
END $$;
REVOKE ALL ON FUNCTION public.regenerate_family_invite_code() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.regenerate_family_invite_code() TO authenticated;
