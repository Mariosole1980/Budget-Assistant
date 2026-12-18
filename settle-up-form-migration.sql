-- «Ποιος χρωστάει» in the transaction form (js/settleUpFormView.js).
-- transactions.split already exists (settle-up-migration.sql).
--   paid_by    : the family member who paid, when not the one who recorded it.
--   split_with : with 3+ participants, the members this expense is shared with
--                (NULL = everyone taking part).
-- Both NULL by default: existing transactions are unchanged.

ALTER TABLE public.transactions ADD COLUMN IF NOT EXISTS paid_by UUID REFERENCES auth.users(id) ON DELETE SET NULL;
ALTER TABLE public.transactions ADD COLUMN IF NOT EXISTS split_with UUID[];
