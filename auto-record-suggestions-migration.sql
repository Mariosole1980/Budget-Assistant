-- ============================================================================
-- Free automatic recording: 30 a month per household, then suggestions
-- ============================================================================
-- Run once in the Supabase SQL editor BEFORE deploying the release that
-- limits free automatic recording. Idempotent, additive. No existing row is
-- touched.
--
-- A free household (nobody with PRO, a PRO trial, PRO yearly, legacy PRO or
-- AI Plus) gets 30 automatic recordings a month. A bank notification past that
-- is not lost: the server stores the prepared transaction here, and the user
-- adds it with one tap ("Καταχώριση") from the phone notification or the app.
--
-- auto_record_suggestions: written and read only by the server (Pages
-- Functions, service role). RLS is on with NO policies, like
-- device_ingest_tokens. Deleting a user deletes their suggestions (CASCADE).
--
-- Until this runs the server keeps recording every notification as before.
-- ============================================================================

CREATE TABLE IF NOT EXISTS public.auto_record_suggestions (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
    family_id UUID,
    -- 'notif:<hash>', the same id the transaction gets when it is added.
    fingerprint TEXT NOT NULL UNIQUE,
    -- The transactions row, ready to insert.
    tx JSONB NOT NULL,
    -- { bank, shared } for the notification and the app.
    meta JSONB NOT NULL DEFAULT '{}'::jsonb,
    status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'accepted', 'dismissed')),
    transaction_id TEXT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    resolved_at TIMESTAMPTZ,
    resolved_by UUID
);

CREATE INDEX IF NOT EXISTS idx_auto_record_suggestions_user_pending
    ON public.auto_record_suggestions (user_id, created_at DESC) WHERE status = 'pending';

CREATE INDEX IF NOT EXISTS idx_auto_record_suggestions_family_pending
    ON public.auto_record_suggestions (family_id, created_at DESC) WHERE status = 'pending' AND family_id IS NOT NULL;

ALTER TABLE public.auto_record_suggestions ENABLE ROW LEVEL SECURITY;
