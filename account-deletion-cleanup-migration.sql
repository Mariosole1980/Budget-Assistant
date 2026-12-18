-- When an account is deleted, nothing that names it stays behind:
--  * feedback rows (they hold the email) go with the account;
--  * error reports keep the error but lose the link to the account.
-- Additive: no existing row changes until an account is deleted.

ALTER TABLE public.feedback DROP CONSTRAINT IF EXISTS feedback_user_id_fkey;
ALTER TABLE public.feedback
    ADD CONSTRAINT feedback_user_id_fkey FOREIGN KEY (user_id) REFERENCES auth.users(id) ON DELETE CASCADE;

CREATE OR REPLACE FUNCTION public.forget_deleted_user_reports()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
    UPDATE public.client_errors SET user_id = NULL WHERE user_id = OLD.id;
    UPDATE public.client_errors SET users = array_remove(users, OLD.id) WHERE OLD.id = ANY (users);
    RETURN OLD;
END;
$$;

REVOKE ALL ON FUNCTION public.forget_deleted_user_reports() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS forget_deleted_user_reports ON auth.users;
CREATE TRIGGER forget_deleted_user_reports
    AFTER DELETE ON auth.users
    FOR EACH ROW EXECUTE FUNCTION public.forget_deleted_user_reports();
