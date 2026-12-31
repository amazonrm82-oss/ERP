-- =============================================================================
-- CAL-07 follow-up: a two-step verification reset turns off the person's calendar links
-- =============================================================================
-- Owner, answer (1116): "ביטול הקישור ליומן באיפוס אימות דו-שלבי ראשון".
--
-- A reset of two-step verification (an owner/admin through org_reset_member_mfa, or
-- platform support through platform_reset_mfa) means the account may be in other hands.
-- The person's secret ICS links (app.calendar_feeds, one per business) are bearer links
-- that work with no session, so signing out everywhere did not stop them. Now every
-- link of the person, in EVERY business, is turned off at the reset: the hash is
-- cleared exactly as calendar_feed_revoke and the suspension trigger do, so the old link
-- answers "not found" at once and the person makes a new one after signing in again.
--
-- Why the two callers and not app.reset_user_mfa: that function's body holds
-- `delete from` statements (factors, codes, sessions), and a migration holding one cannot
-- go through the connector (CLAUDE.md, Migrations). The two public functions above are its
-- only callers; each is re-created unchanged but for one `perform` line after the reset.
-- Grants are kept by `create or replace`. Every statement is safe to run twice.

create or replace function app.calendar_feeds_revoke_user(p_user uuid) returns integer
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_count integer;
begin
  update app.calendar_feeds f
     set token_hash = null, created_at = null, last_used_at = null, window_started_at = null, window_count = 0
   where f.user_id = p_user and f.token_hash is not null;
  get diagnostics v_count = row_count;
  return v_count;
end;
$$;
revoke all on function app.calendar_feeds_revoke_user(uuid) from public, anon, authenticated;

create or replace function public.org_reset_member_mfa(p_org uuid, p_user uuid) returns void
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_me     public.membership_role := app.membership_role(p_org);
  v_target public.membership_role;
begin
  if v_me is null or v_me not in ('owner', 'admin') then
    raise exception 'admins only' using errcode = '42501';
  end if;
  if app.session_aal() <> 'aal2' then
    raise exception 'turn on two-step verification for yourself first' using errcode = 'P0001', hint = 'mfa:self_first';
  end if;
  if p_user = auth.uid() then
    raise exception 'use your own account page' using errcode = '42501';
  end if;
  select m.role into v_target from public.memberships m
   where m.organization_id = p_org and m.user_id = p_user and m.status = 'active';
  if v_target is null or v_target = 'owner' or (v_target = 'admin' and v_me <> 'owner') then
    raise exception 'not permitted' using errcode = '42501';
  end if;
  if exists (select 1 from public.memberships m
              where m.user_id = p_user and m.status = 'active' and m.organization_id <> p_org) then
    raise exception 'the user belongs to other organizations' using errcode = 'P0001', hint = 'mfa_reset:other_orgs';
  end if;
  if not exists (select 1 from auth.mfa_factors f where f.user_id = p_user and f.status::text = 'verified') then
    raise exception 'two-step verification is not on' using errcode = 'P0001', hint = 'mfa_reset:none';
  end if;
  perform app.reset_user_mfa(p_user, 'admin');
  -- CAL-07 (owner 1116): the person's calendar links stop working, in every business
  perform app.calendar_feeds_revoke_user(p_user);
end;
$$;
revoke all on function public.org_reset_member_mfa(uuid, uuid) from public, anon;
grant execute on function public.org_reset_member_mfa(uuid, uuid) to authenticated;

create or replace function public.platform_reset_mfa(p_user uuid, p_reason text, p_check text) returns void
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_role text := app.require_platform(array['support']);
  v_email text;
begin
  if coalesce(trim(p_reason), '') = '' or p_check is null
     or p_check not in ('org_admin_confirmed', 'account_email_and_details', 'video_id') then
    raise exception 'a reason and an identity check are required' using errcode = '22023';
  end if;
  select u.email into v_email from auth.users u where u.id = p_user;
  if v_email is null then
    raise exception 'no such user' using errcode = 'P0002';
  end if;
  if p_user = auth.uid() then
    raise exception 'not for your own account' using errcode = '42501';
  end if;
  -- the platform's own owners are reset only by another owner
  if exists (select 1 from app.platform_staff s where s.user_id = p_user and s.role = 'owner') and v_role <> 'owner' then
    raise exception 'not permitted' using errcode = '42501';
  end if;
  if not exists (select 1 from auth.mfa_factors f where f.user_id = p_user and f.status::text = 'verified') then
    raise exception 'two-step verification is not on' using errcode = 'P0001', hint = 'mfa_reset:none';
  end if;
  perform app.reset_user_mfa(p_user, 'support');
  -- CAL-07 (owner 1116): the person's calendar links stop working, in every business
  perform app.calendar_feeds_revoke_user(p_user);
  perform app.log_platform('user.mfa_reset', null,
    jsonb_build_object('user_id', p_user, 'email', v_email, 'reason', trim(p_reason), 'check', p_check));
end;
$$;
revoke all on function public.platform_reset_mfa(uuid, text, text) from public, anon;
grant execute on function public.platform_reset_mfa(uuid, text, text) to authenticated;
