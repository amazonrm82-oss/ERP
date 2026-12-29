-- =============================================================================
-- TRU-05 follow-up, owner answer (1043) ב (28 December 2026): "active users" of the health score also count the first page
-- load of a day by a signed-in member in a business frame, not only a completed sign-in. A person who stays signed in for
-- weeks never signs in again, so sign-ins alone miss them; a day row is still a person and a day only (no business,
-- address, device or user agent), in the same table app.sign_in_days, removed by the same 13-month purge.
-- =============================================================================
-- * app.sign_in_days.sign_ins may now be 0: a row with 0 means "seen that day, no sign-in recorded". The sign-in figures of
--   the score (sign_ins, sign_ins_prev: sums of the column) stay true sign-ins, and app.org_health_facts and
--   public.platform_health_watch already count a person active when ANY row of theirs falls in the 14 days, so neither body
--   changes (021433 / 021960 bodies, test 440 and 442 pins unchanged). public.record_sign_in turns a 0 row into 1 through its
--   own on-conflict update (least(sign_ins + 1, 50)), unchanged.
-- * public.record_page_day(p_org): the caller only, as record_sign_in, and only while the caller is an active member of
--   p_org by app.membership_role (the plain membership, with its two-step rule), never in a support session
--   (app.support_session), never for a background job's token or a public API key's claims, never for a session that still
--   owes the second step. Adds the day row when missing (on conflict do nothing: it never raises the sign-in count) and
--   answers whether the person counts as seen today. The app calls it from the business frame at most once a day per device
--   and person (a day marker in the browser), after the page is shown; a failure is ignored.
-- * The check constraint is re-added NOT VALID here and validated in _page_day_activity_validate.sql (RVW-136).
-- No statement starts with drop; nothing is deleted. Safe to run twice.

alter table app.sign_in_days
  drop constraint if exists sign_in_days_sign_ins_check;

do $$
begin
  if not exists (select 1 from pg_constraint
                  where conrelid = 'app.sign_in_days'::regclass and conname = 'sign_in_days_sign_ins_range') then
    alter table app.sign_in_days
      add constraint sign_in_days_sign_ins_range check (sign_ins between 0 and 50) not valid;
  end if;
end;
$$;

comment on column app.sign_in_days.sign_ins is
  'Completed sign-ins that day (at most 50). 0 = the person loaded a business page that day without a recorded sign-in (owner (1043) ב).';

create or replace function public.record_page_day(p_org uuid) returns boolean
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
  v_claims jsonb := coalesce(nullif(current_setting('request.jwt.claims', true), '')::jsonb, '{}'::jsonb);
begin
  if v_uid is null then
    raise exception 'not signed in' using errcode = '42501';
  end if;
  if p_org is null
     or coalesce(v_claims ->> 'crm_background', '') <> ''
     or coalesce(v_claims ->> 'crm_api_key', '') <> ''
     or (app.has_verified_factor() and coalesce(v_claims ->> 'aal', '') <> 'aal2')
     or app.membership_role(p_org) is null
     or app.support_session(p_org) then
    return false;
  end if;
  insert into app.sign_in_days (user_id, day, sign_ins)
  values (v_uid, (now() at time zone 'Asia/Jerusalem')::date, 0)
  on conflict (user_id, day) do nothing;
  return true;
end;
$$;
revoke all on function public.record_page_day(uuid) from public, anon, service_role;
grant execute on function public.record_page_day(uuid) to authenticated;
