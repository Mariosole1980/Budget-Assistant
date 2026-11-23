-- ============================================================
-- A transaction keeps the member who recorded it
-- ============================================================
-- Idempotent. Run once in the Supabase SQL editor.
--
-- The app uploads edits with upsert and sets user_id to the member making the
-- edit (the INSERT policy requires user_id = auth.uid()). When a family member
-- edited the other's transaction, even just its category, the row changed
-- owner, and "Ποιος χρωστάει" (payer = user_id) changed with it. The same path
-- brought a deleted auto-recorded payment back under the partner's name.
--
-- This trigger keeps the original user_id on every UPDATE (including the update
-- branch of an upsert) unless the service role changes it on purpose. It also
-- protects app versions already installed on phones.
-- ============================================================

CREATE OR REPLACE FUNCTION public.keep_transaction_owner()
RETURNS TRIGGER AS $$
BEGIN
    IF NEW.user_id IS DISTINCT FROM OLD.user_id
       AND coalesce(auth.role(), '') <> 'service_role' THEN
        NEW.user_id := OLD.user_id;
    END IF;
    RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_keep_transaction_owner ON public.transactions;
CREATE TRIGGER trg_keep_transaction_owner
    BEFORE UPDATE ON public.transactions
    FOR EACH ROW EXECUTE FUNCTION public.keep_transaction_owner();
