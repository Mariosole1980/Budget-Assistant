-- ============================================================
-- When the user declared a wallet's balance (2026-12-19)
-- NULL = the user never told us how much is in this wallet, so the app shows
-- the month's spending instead of an amount.
-- Additive, nullable: no existing row changes. Safe to re-run.
-- ============================================================
ALTER TABLE public.accounts ADD COLUMN IF NOT EXISTS balance_set_at TIMESTAMPTZ;
