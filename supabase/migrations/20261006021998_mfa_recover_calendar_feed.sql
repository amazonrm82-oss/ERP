-- =============================================================================
-- CAL-07 follow-up: a recovery with a backup code turns off the person's calendar links
-- =============================================================================
-- Owner, answer (1118): "ביטול קישור היומן בשחזור עם קוד גיבוי — כן".
--
-- public.mfa_recover (0015's body, never redefined since) removes the lost authenticator. As with a reset by an
-- owner/admin or support (021985), the account may have been in other hands: the person's secret ICS links (bearer links
-- that work with no session) are turned off in EVERY business through app.calendar_feeds_revoke_user (021985), right
-- after the factors are removed. Nothing else changes: the body is 0015's plus the one marked line; a wrong code, too
-- many tries or no factor turn nothing off. API keys are NOT revoked here: the owner's answer on keys names a reset by
-- someone else (org_reset_member_mfa / platform_reset_mfa, 021999), and this recovery is the person's own, with their
-- password and a code only they were shown.
--
-- PASTED BY HAND BY THE OWNER in the SQL Editor: the body holds `delete from` statements, so the connector stops on this
-- file (CLAUDE.md, Migrations). It needs 021985 (app.calendar_feeds_revoke_user) applied first. Grants are 0015's, set
-- again below. Safe to run twice.

create or replace function public.mfa_recover(p_code text) returns jsonb
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_user uuid := auth.uid();
  v_hash text;
begin
  if v_user is null then
    raise exception 'sign in first' using errcode = '42501';
  end if;
  if not app.has_verified_factor() then
    return jsonb_build_object('ok', false, 'reason', 'no_factor');
  end if;

  -- answers (not exceptions), so the counted attempt is kept
  delete from app.mfa_recovery_attempts where user_id = v_user and attempted_at < now() - interval '1 day';
  if (select count(*) from app.mfa_recovery_attempts a
       where a.user_id = v_user and a.attempted_at > now() - interval '15 minutes') >= 5 then
    return jsonb_build_object('ok', false, 'reason', 'too_many');
  end if;
  insert into app.mfa_recovery_attempts (user_id) values (v_user);

  v_hash := app.recovery_code_hash(v_user, p_code);
  update app.mfa_recovery_codes set used_at = now()
   where user_id = v_user and code_hash = v_hash and used_at is null;
  if not found then
    return jsonb_build_object('ok', false, 'reason', 'wrong');
  end if;

  -- the lost authenticator is removed (its challenges go with it); the remaining
  -- codes belonged to it and are removed too
  delete from auth.mfa_factors where user_id = v_user;
  delete from app.mfa_recovery_codes where user_id = v_user;
  delete from app.mfa_recovery_attempts where user_id = v_user;
  -- CAL-07 (owner 1118): the person's secret calendar links stop working, in every business
  perform app.calendar_feeds_revoke_user(v_user);

  insert into public.audit_log (organization_id, actor_id, action, entity_type, entity_id, changes)
  select m.organization_id, v_user, 'mfa_recovery', 'memberships', m.id, '{}'::jsonb
    from public.memberships m
   where m.user_id = v_user and m.status = 'active';

  return jsonb_build_object('ok', true);
end;
$$;

revoke all on function public.mfa_recover(text) from public, anon;
grant execute on function public.mfa_recover(text) to authenticated;
