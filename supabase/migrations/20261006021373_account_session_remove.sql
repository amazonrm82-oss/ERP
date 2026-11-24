-- =============================================================================
-- USR-13: signing out one device, the removal itself (app.account_session_remove)
-- =============================================================================
-- Its own small file because it holds a statement the connector refuses: the owner pastes it in the SQL Editor after
-- _connected_devices.sql, whose wrapper public.account_session_sign_out() calls this function once it exists (until then
-- the wrapper answers 'not_available'). Supabase Auth ends a session by removing its auth.sessions row; its refresh
-- tokens go with it by cascade, so the device cannot get a new token, and the proxy's auth.getUser() signs it out on its
-- next page load. Only a session of auth.uid(), never the caller's current session (nor any, when the token names none).
-- No grants: only the wrapper (the function owner) calls it. Safe to run twice.

create or replace function app.account_session_remove(p_session uuid) returns boolean
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
  v_current text := nullif(coalesce(nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'session_id', ''), '');
  v_n integer;
begin
  if v_uid is null or p_session is null or v_current is null or v_current = p_session::text then
    return false;
  end if;
  delete from auth.sessions s where s.id = p_session and s.user_id = v_uid;
  get diagnostics v_n = row_count;
  return v_n > 0;
end;
$$;
revoke all on function app.account_session_remove(uuid) from public, anon, authenticated, service_role;
