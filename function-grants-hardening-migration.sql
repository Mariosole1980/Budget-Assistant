-- Function grants hardening (2026-12-18)
-- 1. Signed-out visitors (anon / PUBLIC) can no longer call the account and family
--    functions. Signed-in users keep exactly the access they had (authenticated).
--    founders_status() stays public (the site's /api/founders reads it with the anon key);
--    is_my_family() / get_my_family_id() stay as they are (used inside RLS policies and
--    return nothing without a signed-in user); handle_new_user() is a trigger.
-- 2. A fixed search_path on the functions the Supabase linter flags.
-- No data is read or changed.
begin;
do $$
declare f text;
begin
  foreach f in array array[
    'public.admin_get_usage()',
    'public.change_member_role(uuid,text)',
    'public.create_family_group(text)',
    'public.get_ai_usage()',
    'public.get_scan_usage()',
    'public.increment_ai_usage()',
    'public.increment_scan_usage()',
    'public.join_family_group(text)',
    'public.join_family_group(text,text)',
    'public.kick_family_member(uuid)',
    'public.leave_family_group()',
    'public.rename_family_group(text)'
  ] loop
    execute format('revoke execute on function %s from public, anon', f);
    execute format('grant execute on function %s to authenticated, service_role', f);
  end loop;

  foreach f in array array[
    'public.change_member_role(uuid,text)','public.handle_new_user()','public.join_family_group(text)',
    'public.join_family_group(text,text)','public.create_family_group(text)','public.leave_family_group()',
    'public.rename_family_group(text)','public.keep_transaction_owner()','public.increment_ai_usage()',
    'public.get_ai_usage()','public.protect_premium_columns()','public.kick_family_member(uuid)',
    'public.enforce_cloud_tx_limit()','public.set_updated_at()','public.increment_scan_usage()','public.get_scan_usage()'
  ] loop
    execute format('alter function %s set search_path = public', f);
  end loop;
end $$;
commit;
