-- ============================================================================
-- Automatic transactions from bank-app notifications (schema only)
-- ============================================================================
-- Run once in the Supabase SQL editor BEFORE deploying the release that uses
-- /api/device-token and /api/bank-notification. Idempotent, additive.
--
-- device_ingest_tokens: one random token per phone, so the Android
-- notification listener can record a transaction while the app is closed
-- (no Supabase session is available there). Only the SHA-256 of the token is
-- stored. RLS is on with NO policies: only the service role (Pages Functions)
-- can read or write it. Deleting a user deletes their tokens (CASCADE).
--
-- No change to `transactions`: notification rows use the existing
-- bank_transaction_id column ('notif:<hash>') and its unique index for
-- idempotency; Open Banking later replaces it with the real bank id.
-- ============================================================================

CREATE TABLE IF NOT EXISTS public.device_ingest_tokens (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
    device_id TEXT NOT NULL,
    token_hash TEXT NOT NULL UNIQUE,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    last_used_at TIMESTAMPTZ,
    revoked_at TIMESTAMPTZ
);

CREATE INDEX IF NOT EXISTS idx_device_ingest_tokens_device
    ON public.device_ingest_tokens (device_id) WHERE revoked_at IS NULL;

CREATE INDEX IF NOT EXISTS idx_device_ingest_tokens_user
    ON public.device_ingest_tokens (user_id);

ALTER TABLE public.device_ingest_tokens ENABLE ROW LEVEL SECURITY;
