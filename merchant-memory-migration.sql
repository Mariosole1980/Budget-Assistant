-- ============================================================
-- Shop memory for auto-recorded payments (2026-12-19)
-- transactions.auto_merchant: the shop's key as the bank wrote it, set by the
-- server on rows recorded from a notification. It stays the same when the user
-- renames the transaction, so the category/subcategory they gave this shop is
-- found again at its next payment.
-- Additive, nullable: no existing row changes. Safe to re-run.
-- ============================================================
ALTER TABLE public.transactions ADD COLUMN IF NOT EXISTS auto_merchant TEXT;
CREATE INDEX IF NOT EXISTS idx_transactions_auto_merchant
    ON public.transactions (user_id, auto_merchant) WHERE auto_merchant IS NOT NULL;
