-- ============================================================
-- Family push notifications: device token per profile
-- ============================================================
-- Idempotent. Run once in the Supabase SQL editor.
--
-- The Android app already writes its Firebase Cloud Messaging token here
-- (notificationCenter.js syncFcmTokenToProfile), but the column never existed,
-- so /api/push-notify could never find anyone to notify. The server reads it
-- with the service role and only for members of the sender's family.
-- ============================================================

ALTER TABLE public.profiles ADD COLUMN IF NOT EXISTS fcm_token TEXT;
