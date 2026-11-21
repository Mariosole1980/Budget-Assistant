-- ============================================================
-- Settle-Up ("Ποιος χρωστάει σε ποιον") — data for the reworked feature
-- ============================================================
-- Idempotent. Run once in the Supabase SQL editor.
--
--   categories.split_default  per category: true = shared, false = personal,
--                             NULL = not set (treated as shared)
--   accounts.is_joint         payments from a joint account create no debt
--   transactions.split        per transaction override (NULL = follow the
--                             category); set e.g. from the "Προσωπικό/Κοινό"
--                             button of the auto-record notification
--   settle_settings           per family: split ratio and the date tracking
--                             starts (older history is not counted)
--   settlements               recorded payments between members ("Εξόφληση")
-- ============================================================

ALTER TABLE public.categories   ADD COLUMN IF NOT EXISTS split_default BOOLEAN;
ALTER TABLE public.accounts     ADD COLUMN IF NOT EXISTS is_joint BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE public.transactions ADD COLUMN IF NOT EXISTS split BOOLEAN;

CREATE TABLE IF NOT EXISTS public.settle_settings (
    family_id  UUID PRIMARY KEY REFERENCES public.family_groups(id) ON DELETE CASCADE,
    ratio      JSONB,                       -- { "<user id>": 0.6, "<user id>": 0.4 }
    start_date DATE NOT NULL DEFAULT current_date,
    updated_by UUID REFERENCES auth.users(id) ON DELETE SET NULL,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.settlements (
    id         UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    family_id  UUID NOT NULL REFERENCES public.family_groups(id) ON DELETE CASCADE,
    from_user  UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
    to_user    UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
    amount     NUMERIC(12, 2) NOT NULL CHECK (amount > 0),
    date       DATE NOT NULL DEFAULT current_date,
    note       TEXT,
    created_by UUID NOT NULL DEFAULT auth.uid() REFERENCES auth.users(id) ON DELETE CASCADE,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    CHECK (from_user <> to_user)
);
CREATE INDEX IF NOT EXISTS settlements_family_date_idx ON public.settlements (family_id, date);

-- Members of a family read and write their family's rows only.
CREATE OR REPLACE FUNCTION public.is_my_family(fid UUID)
RETURNS BOOLEAN
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT EXISTS (SELECT 1 FROM public.profiles WHERE id = auth.uid() AND family_id = fid);
$$;

ALTER TABLE public.settle_settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.settlements     ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "family reads settle settings"  ON public.settle_settings;
DROP POLICY IF EXISTS "family writes settle settings" ON public.settle_settings;
CREATE POLICY "family reads settle settings"  ON public.settle_settings FOR SELECT USING (public.is_my_family(family_id));
CREATE POLICY "family writes settle settings" ON public.settle_settings FOR ALL
    USING (public.is_my_family(family_id)) WITH CHECK (public.is_my_family(family_id));

DROP POLICY IF EXISTS "family reads settlements"   ON public.settlements;
DROP POLICY IF EXISTS "member adds settlement"     ON public.settlements;
DROP POLICY IF EXISTS "creator deletes settlement" ON public.settlements;
CREATE POLICY "family reads settlements" ON public.settlements FOR SELECT USING (public.is_my_family(family_id));
CREATE POLICY "member adds settlement" ON public.settlements FOR INSERT
    WITH CHECK (public.is_my_family(family_id) AND created_by = auth.uid());
CREATE POLICY "creator deletes settlement" ON public.settlements FOR DELETE
    USING (public.is_my_family(family_id) AND created_by = auth.uid());
