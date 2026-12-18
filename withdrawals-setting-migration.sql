-- ============================================================
-- ATM withdrawals from bank notifications (2026-12-18)
-- profiles.auto_record_withdrawals: how the server records a withdrawal
-- notification. NULL / 'transfer' = transfer from the bank to the Cash
-- account (default), 'expense' = an expense as before.
-- Additive, nullable: no existing row changes. Safe to re-run.
-- The user updates it on their own row through the existing UPDATE policy.
-- ============================================================
ALTER TABLE public.profiles
    ADD COLUMN IF NOT EXISTS auto_record_withdrawals TEXT;

DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM pg_constraint
        WHERE conrelid = 'public.profiles'::regclass
          AND conname = 'profiles_auto_record_withdrawals_check'
    ) THEN
        ALTER TABLE public.profiles
            ADD CONSTRAINT profiles_auto_record_withdrawals_check
            CHECK (auto_record_withdrawals IS NULL OR auto_record_withdrawals IN ('transfer', 'expense'));
    END IF;
END $$;
