-- =============================================================================
-- Owner 1118: a two-step verification reset revokes the person's live API keys
-- =============================================================================
-- Owner, answer (1118): "ביטול מפתחות API באיפוס אימות דו-שלבי — כן".
--
-- A reset of two-step verification by someone else means the account may be in other hands. An API key (API-01) is a
-- bearer secret that works with no session, so signing the person out everywhere did not stop it. Now:
-- * public.org_reset_member_mfa (an owner/admin) revokes the person's live keys in THAT business;
-- * public.platform_reset_mfa (platform support) revokes them in EVERY business.
-- Both through app.api_keys_revoke_mfa_reset(user, org) (definer, no grants): revoked_reason `mfa_reset` (new), revoked_by
-- the admin who reset (null for platform support, who is no member of the business), and one `system` notice per
-- business where keys were revoked, to the person while an active member there (no key name or prefix; entity_type
-- api_key, entity_id the business), the shape of ANS-659's sensitive-mode notice. A revoked key answers 401 at once
-- (app.api_key_check and public.api_rate_take already refuse a key with revoked_at; nothing there changes).
-- A recovery with a backup code (the person's own, public.mfa_recover) revokes no key: the owner's answer names a reset.
-- The two public functions are 021985's bodies plus one marked `perform` line each; grants kept.
-- The widened check is added NOT VALID here and validated in _mfa_reset_api_keys_validate.sql (RVW-136).
-- Every statement is safe to run twice; nothing is deleted, only the constraint being replaced is dropped.

alter table public.api_keys drop constraint if exists api_keys_revoke_shape,
  add constraint api_keys_revoke_shape check (
    (revoked_at is null and revoked_by is null and revoked_reason is null)
    or (revoked_at is not null
        and revoked_reason in ('manual', 'member_inactive', 'member_viewer', 'sensitive_mode', 'mfa_reset'))) not valid;

-- Revokes p_user's live keys, in p_org only, or in every business when p_org is null. Answers how many were revoked.
create or replace function app.api_keys_revoke_mfa_reset(p_user uuid, p_org uuid) returns integer
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_count integer := 0;
begin
  if p_user is null then
    return 0;
  end if;
  with revoked as (
    update public.api_keys k
       set revoked_at = now(),
           revoked_by = case when p_org is null then null else auth.uid() end,
           revoked_reason = 'mfa_reset'
     where k.user_id = p_user
       and (p_org is null or k.organization_id = p_org)
       and k.revoked_at is null
    returning k.organization_id
  ), told as (
    insert into public.notifications (organization_id, user_id, type, title, body, entity_type, entity_id)
    select r.organization_id, p_user, 'system', 'מפתחות ה-API שלך בוטלו',
           'האימות הדו-שלבי בחשבון שלך אופס, ולכן מפתחות ה-API שלך בעסק בוטלו. אפשר ליצור מפתח חדש בהגדרות > מפתחות API.',
           'api_key', r.organization_id
      from (select distinct organization_id from revoked) r
      join public.memberships m on m.organization_id = r.organization_id and m.user_id = p_user and m.status = 'active'
    returning 1
  )
  select count(*)::integer into v_count from revoked;
  return v_count;
end;
$$;
revoke all on function app.api_keys_revoke_mfa_reset(uuid, uuid) from public, anon, authenticated, service_role;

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
  -- owner 1118: the person's live API keys in this business are revoked
  perform app.api_keys_revoke_mfa_reset(p_user, p_org);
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
  -- owner 1118: the person's live API keys are revoked, in every business
  perform app.api_keys_revoke_mfa_reset(p_user, null);
  perform app.log_platform('user.mfa_reset', null,
    jsonb_build_object('user_id', p_user, 'email', v_email, 'reason', trim(p_reason), 'check', p_check));
end;
$$;
revoke all on function public.platform_reset_mfa(uuid, text, text) from public, anon;
grant execute on function public.platform_reset_mfa(uuid, text, text) to authenticated;
