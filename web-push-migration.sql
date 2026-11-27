-- ============================================================
-- Web Push subscriptions (installed web app, mainly iPhone)
-- ============================================================
-- Idempotent. Run once in the Supabase SQL editor.
--
-- One row per browser/device subscription. Written and read only by the server
-- (/api/web-push with the service role), so RLS is on with no policies: the
-- endpoint and keys are never readable by other users.
-- ============================================================

CREATE TABLE IF NOT EXISTS public.web_push_subscriptions (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
    endpoint TEXT NOT NULL UNIQUE,
    p256dh TEXT NOT NULL,
    auth TEXT NOT NULL,
    user_agent TEXT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    last_used_at TIMESTAMPTZ
);

CREATE INDEX IF NOT EXISTS web_push_subscriptions_user_idx ON public.web_push_subscriptions(user_id);

ALTER TABLE public.web_push_subscriptions ENABLE ROW LEVEL SECURITY;
