-- Recycle bin: deleted recurring series («🔄 Όλη η σειρά») in the cloud, so the
-- web app and other phones see them too (js/trashBinService.js).
-- id      : "<user id>:<local group id>" (local ids are only unique per device)
-- payload : the bin entry as the phone keeps it (series snapshot + template backup)
-- Rows are removed when the series is restored or permanently deleted.

CREATE TABLE IF NOT EXISTS public.trash_groups (
    id         TEXT PRIMARY KEY,
    user_id    UUID NOT NULL DEFAULT auth.uid() REFERENCES auth.users(id) ON DELETE CASCADE,
    family_id  UUID,
    payload    JSONB NOT NULL,
    deleted_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS trash_groups_user_idx   ON public.trash_groups (user_id);
CREATE INDEX IF NOT EXISTS trash_groups_family_idx ON public.trash_groups (family_id) WHERE family_id IS NOT NULL;

ALTER TABLE public.trash_groups ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "family reads trash groups"   ON public.trash_groups;
DROP POLICY IF EXISTS "owner writes trash groups"   ON public.trash_groups;
DROP POLICY IF EXISTS "owner updates trash groups"  ON public.trash_groups;
DROP POLICY IF EXISTS "family deletes trash groups" ON public.trash_groups;

CREATE POLICY "family reads trash groups" ON public.trash_groups FOR SELECT USING (
    user_id = auth.uid()
    OR (family_id IS NOT NULL AND family_id = (SELECT p.family_id FROM public.profiles p WHERE p.id = auth.uid()))
);
CREATE POLICY "owner writes trash groups" ON public.trash_groups FOR INSERT WITH CHECK (
    user_id = auth.uid()
    AND (family_id IS NULL OR family_id = (SELECT p.family_id FROM public.profiles p WHERE p.id = auth.uid()))
);
CREATE POLICY "owner updates trash groups" ON public.trash_groups FOR UPDATE USING (user_id = auth.uid()) WITH CHECK (user_id = auth.uid());
CREATE POLICY "family deletes trash groups" ON public.trash_groups FOR DELETE USING (
    user_id = auth.uid()
    OR (family_id IS NOT NULL AND family_id = (SELECT p.family_id FROM public.profiles p WHERE p.id = auth.uid()))
);
