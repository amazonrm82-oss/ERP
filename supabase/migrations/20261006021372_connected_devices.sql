-- =============================================================================
-- 021372 USR-13: connected devices, and signing out one of them (owner, 24 November 2026, answer (497) א)
-- =============================================================================
-- The account page already lists the person's own open sessions (public.my_sessions, 0014 / 0071) and signs out every
-- other device through Supabase Auth (scope 'others'). This file adds:
-- * public.my_sessions() again, same answer shape minus the IP address (never shown any more), plus 'label': the device
--   name our server worked out from the browser when that session was made (see below). Refused, besides the existing
--   rules (signed in; the second step where it is required, hint mfa:aal2_required), while the caller has a support
--   session open in any business (hint account:support_session): staff only look, they manage nothing from there.
-- * app.account_session_labels: one row per person, a map session id -> short device name ("Chrome ב-Windows"). Sessions
--   reach Supabase Auth through our server (FXS-12 sends the fixed User-Agent 'mexuz-server'), so auth.sessions.user_agent
--   cannot name the device; the server names it from the request and stores it through public.account_session_label()
--   for the caller's CURRENT session only (the JWT's session_id). Each write keeps only the labels of sessions that still
--   exist (an update, never a removal), at most 50. No raw User-Agent and no address are stored.
-- * public.account_session_sign_out(session): signs out ONE other session of the caller. Signed in, the second step where
--   required, no support session; never the current session (that one signs out through the normal sign-out; a token
--   without a session id is refused too, fail closed, reason no_session); only a session of auth.uid(). 20 tries an hour per person
--   (app.account_session_signouts, one row per person, fixed window). Supabase ends a session by removing its
--   auth.sessions row (its refresh tokens go with it by cascade); that statement lives in its own small file,
--   _account_session_remove.sql (app.account_session_remove), which the owner pastes by hand because the connector stops
--   on it. Until it exists the wrapper answers {ok:false, reason:'not_available'} and the button says so. Each sign-out
--   writes one app.platform_log line 'account.session_signout' with ids only (actor and session id).
--   Answers {ok:true} or {ok:false, reason: not_found | current | no_session | rate | not_available, retry_seconds?}
--   (no_session: the token names no session, so the current one cannot be told apart; refused, fail closed).
--   A signed-out device keeps API access until its access token expires (about an hour), as with the existing
--   "all other devices" button; it cannot refresh, and the proxy's auth.getUser() ends it on its next page load.
-- Safe to run twice. No raw sign-in data leaves auth.sessions.

-- ---------------------------------------------------------------------------
-- device names of the person's sessions
create table if not exists app.account_session_labels (
  user_id    uuid primary key references auth.users (id) on delete cascade,
  labels     jsonb not null default '{}'::jsonb check (jsonb_typeof(labels) = 'object'),
  updated_at timestamptz not null default now()
);
alter table app.account_session_labels enable row level security;
revoke all on table app.account_session_labels from public, anon, authenticated, service_role;

-- the sign-out counter: one row per person, a fixed one-hour window
create table if not exists app.account_session_signouts (
  user_id      uuid primary key references auth.users (id) on delete cascade,
  window_start timestamptz not null default now(),
  tries        integer not null default 0 check (tries >= 0)
);
alter table app.account_session_signouts enable row level security;
revoke all on table app.account_session_signouts from public, anon, authenticated, service_role;

-- the rules in one place (tests read them)
create or replace function app.account_session_signout_limit() returns integer
language sql immutable
set search_path = ''
as $$ select 20 $$;
revoke all on function app.account_session_signout_limit() from public, anon, authenticated, service_role;

-- the session id of the caller's token, or null
create or replace function app.account_current_session() returns text
language sql stable
set search_path = ''
as $$
  select nullif(coalesce(nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'session_id', ''), '');
$$;
revoke all on function app.account_current_session() from public, anon, authenticated, service_role;

-- true while the caller has opened a support session (FXS-08) under a grant that is still live, in any business.
-- Keep in step with app.support_session(p_org) (020075): the same platform role check and the same live-grant rule,
-- without the business.
create or replace function app.account_in_support_session() returns boolean
language sql stable security definer
set search_path = ''
as $$
  select coalesce(app.platform_role() in ('owner', 'support'), false)
     and exists (select 1
                   from app.support_sessions s
                   join public.support_access_grants g on g.organization_id = s.organization_id and g.id = s.grant_id
                  where s.staff_user_id = auth.uid() and g.revoked_at is null and g.expires_at > now());
$$;
revoke all on function app.account_in_support_session() from public, anon, authenticated, service_role;

-- a device name: letters (Latin, Hebrew), digits, spaces and - . ( ), 1..60
create or replace function app.account_session_label_ok(p_label text) returns boolean
language sql immutable
set search_path = ''
as $$
  select p_label is not null and p_label ~ '^[A-Za-z0-9א-ת .()-]{1,60}$' and btrim(p_label) = p_label;
$$;
revoke all on function app.account_session_label_ok(text) from public, anon, authenticated, service_role;

-- ---------------------------------------------------------------------------
-- the list
create or replace function public.my_sessions() returns jsonb
language plpgsql stable security definer
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
  v_current text := app.account_current_session();
  v_labels jsonb;
begin
  if v_uid is null then
    raise exception 'not signed in' using errcode = '42501';
  end if;
  if not app.session_verified() then
    raise exception 'two-step verification required' using errcode = '42501', hint = 'mfa:aal2_required';
  end if;
  if app.account_in_support_session() then
    raise exception 'not in a support session' using errcode = '42501', hint = 'account:support_session';
  end if;
  select l.labels into v_labels from app.account_session_labels l where l.user_id = v_uid;
  return (
    select coalesce(jsonb_agg(jsonb_build_object(
             'id', s.id, 'created_at', s.created_at, 'last_active_at', coalesce(s.refreshed_at, s.updated_at, s.created_at),
             'user_agent', left(s.user_agent, 300), 'label', coalesce(v_labels, '{}'::jsonb) ->> s.id::text, 'aal', s.aal,
             'is_current', s.id::text = v_current)
             order by coalesce(s.refreshed_at, s.updated_at, s.created_at) desc), '[]'::jsonb)
      from auth.sessions s
     where s.user_id = v_uid);
end;
$$;
revoke all on function public.my_sessions() from public, anon, service_role;
grant execute on function public.my_sessions() to authenticated;

-- the device name of the caller's current session (the server calls it right after a sign-in, and from the account page)
create or replace function public.account_session_label(p_label text) returns boolean
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
  v_current text := app.account_current_session();
  v_session uuid;
  v_kept jsonb;
begin
  if v_uid is null then
    raise exception 'not signed in' using errcode = '42501';
  end if;
  if not app.account_session_label_ok(p_label) then
    raise exception 'invalid device name' using errcode = '22023', hint = 'account:device_label';
  end if;
  if v_current is null or v_current !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then
    return false;
  end if;
  v_session := v_current::uuid;
  if not exists (select 1 from auth.sessions s where s.id = v_session and s.user_id = v_uid) then
    return false;
  end if;
  insert into app.account_session_labels (user_id) values (v_uid) on conflict (user_id) do nothing;
  -- the person's row is locked before the map is built, so two writes at once cannot drop each other's name
  perform 1 from app.account_session_labels l where l.user_id = v_uid for update;
  -- keep only the labels of the person's sessions that still exist (newest 49), then this one
  select coalesce(jsonb_object_agg(k.key, k.value), '{}'::jsonb) into v_kept
    from (select e.key, e.value
            from app.account_session_labels l
            cross join lateral jsonb_each(l.labels) e
            join auth.sessions s on s.id::text = e.key and s.user_id = v_uid
           where l.user_id = v_uid and e.key <> v_current
           order by s.created_at desc
           limit 49) k;
  update app.account_session_labels
     set labels = v_kept || jsonb_build_object(v_current, p_label), updated_at = now()
   where user_id = v_uid;
  return true;
end;
$$;
revoke all on function public.account_session_label(text) from public, anon, service_role;
grant execute on function public.account_session_label(text) to authenticated;

-- signing out one other device
create or replace function public.account_session_sign_out(p_session uuid) returns jsonb
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
  v_current text := app.account_current_session();
  v_row app.account_session_signouts;
  v_done boolean := false;
begin
  if v_uid is null then
    raise exception 'not signed in' using errcode = '42501';
  end if;
  if not app.session_verified() then
    raise exception 'two-step verification required' using errcode = '42501', hint = 'mfa:aal2_required';
  end if;
  if app.account_in_support_session() then
    raise exception 'not in a support session' using errcode = '42501', hint = 'account:support_session';
  end if;
  if p_session is null then
    return jsonb_build_object('ok', false, 'reason', 'not_found');
  end if;
  -- a token that does not name its session is refused: it might be this one
  if v_current is null then
    return jsonb_build_object('ok', false, 'reason', 'no_session');
  end if;
  -- never the current session
  if v_current = p_session::text then
    return jsonb_build_object('ok', false, 'reason', 'current');
  end if;
  if to_regprocedure('app.account_session_remove(uuid)') is null then
    return jsonb_build_object('ok', false, 'reason', 'not_available');
  end if;

  insert into app.account_session_signouts (user_id) values (v_uid) on conflict (user_id) do nothing;
  select * into v_row from app.account_session_signouts where user_id = v_uid for update;
  if v_row.window_start <= now() - interval '1 hour' then
    update app.account_session_signouts set window_start = now(), tries = 0 where user_id = v_uid returning * into v_row;
  end if;
  if v_row.tries >= app.account_session_signout_limit() then
    return jsonb_build_object('ok', false, 'reason', 'rate',
      'retry_seconds', greatest(1, ceil(extract(epoch from (v_row.window_start + interval '1 hour' - now())))::integer));
  end if;
  update app.account_session_signouts set tries = tries + 1 where user_id = v_uid;

  if not exists (select 1 from auth.sessions s where s.id = p_session and s.user_id = v_uid) then
    return jsonb_build_object('ok', false, 'reason', 'not_found');
  end if;
  execute 'select app.account_session_remove($1)' into v_done using p_session;
  if not coalesce(v_done, false) then
    return jsonb_build_object('ok', false, 'reason', 'not_found');
  end if;
  insert into app.platform_log (actor_id, action, organization_id, details)
  values (v_uid, 'account.session_signout', null, jsonb_build_object('session_id', p_session));
  return jsonb_build_object('ok', true);
end;
$$;
revoke all on function public.account_session_sign_out(uuid) from public, anon, service_role;
grant execute on function public.account_session_sign_out(uuid) to authenticated;
