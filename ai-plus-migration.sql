-- ============================================================
-- AI Plus subscription (Google Play, product ai_plus_monthly)
-- ============================================================
-- Idempotent. Run once in the Supabase SQL editor.
--
-- play_subscriptions links a Google Play purchase token to the account that
-- bought it, so the server can re-check renewals/cancellations and refuse the
-- same token on another account. Only the server (service role) reads or
-- writes it: RLS is on and there are no policies for app users.
-- profiles.ai_plus_until (pro-plans-migration.sql) holds the paid period's end.
-- ============================================================

CREATE TABLE IF NOT EXISTS public.play_subscriptions (
    purchase_token TEXT PRIMARY KEY,
    user_id        UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
    product_id     TEXT NOT NULL,
    state          TEXT,
    expiry_time    TIMESTAMPTZ,
    created_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at     TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS play_subscriptions_user_idx ON public.play_subscriptions (user_id, expiry_time DESC);

ALTER TABLE public.play_subscriptions ENABLE ROW LEVEL SECURITY;
