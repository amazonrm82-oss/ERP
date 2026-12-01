-- =============================================================================
-- TRU-05: a health score per business in the platform panel, from counts only
-- =============================================================================
-- No owner answer yet (question in the report); lead's interim formula, defined in ONE place:
-- * The facts (app.org_health_facts(org), definer, no grants; counts and booleans only, never a record or a name):
--   - members: active memberships.
--   - active_users: active members whose last sign-in (auth.users.last_sign_in_at) or whose session's last use
--     (auth.sessions updated_at / refreshed_at) is within the last 14 days.
--   - sign_ins / sign_ins_prev: sign-ins of active members in the last 30 business days / the 30 before (Asia/Jerusalem
--     days), as this system records them (owner (604) ב): app.sign_in_days, one row per person and day with a count only
--     (no address, device or user agent, at most 50 a day), written by public.record_sign_in(), which the app calls after
--     every successful sign-in with the person's own session: a password, the email link or Google's callback when no
--     second step is owed, the accepted two-step code at /login/mfa, a sign-up that signs in at once. A session that still
--     owes the second step is never counted. Counting starts the day this is deployed. A sign-in belongs to a person, so a person in two businesses counts
--     in both. Rows older than 13 months are removed by the pasted app.sign_in_days_purge_rows through
--     app.run_sign_in_days_purge (pg_cron 'crm-sign-in-days-purge', a no-op until pasted).
--   - leads / leads_prev: live leads (not in the bin) created in the last 30 days / 30 to 60 days ago that are not sample
--     data (app.sample_records) and not imported (import_job_id); read through leads_org_idx (organization_id, created_at)
--     where deleted_at is null; plus (owner (605) ב) live contacts an inquiry made (an 'inquiry' entry on the contact written
--     with it, the leads-off path of intake_submit and booking_submit), by the same rules.
--   - setup_done of setup_total = 7: the USR-04 checklist items (src/features/setup/checklist.ts) judged for the business:
--     phone and industry, a real lead, an active form or webhook, a real deal, a second ACTIVE member or an open invitation (not
--     accepted, revoked or expired), a
--     finished import, and phone notifications on for any active member (the app's item is per viewer).
--   - activated: a row in app.org_activation (GAP-06).
--   - age_days: whole days since the business was made.
-- * The rule (app.org_health_rule, pure, = healthRule() in src/features/platform/health.ts, shared fixture
--   tests/unit/fixtures/org-health.json, checked by tests/unit/org-health.test.ts and tests/db/440):
--   score 0..100 = min(sign_ins, 20)                                   (20)
--                + floor(25 x min(active_users, members) / members)     (25; 0 without members)
--                + floor(5 x min(leads, 10) / 2)                        (25)
--                + floor(20 x setup_done / setup_total)                 (20)
--                + 10 when activated                                    (10)
--   band: good from 60, fair from 30, else weak.
--   weakening (the platform's list for a proactive call; nothing is sent to anyone) when any reason holds:
--     sign_ins_dropped: age >= 60, sign_ins_prev >= 4 and sign_ins x 2 <= sign_ins_prev;
--     leads_dropped:    age >= 60, leads_prev >= 4 and leads x 2 <= leads_prev;
--     no_active_users:  age >= 14, members > 0 and active_users = 0.
-- * Reads (every platform role, aal2, like platform_list_orgs; not logged, like the other reads):
--   public.platform_org_health(org ids) for the business list and card (at most 200 ids), and
--   public.platform_health_watch(limit, offset) for the list of weak or weakening businesses (not deleted, not cancelled):
--   it scores one page of businesses (newest first, at most 200, default 100) and answers the flagged ones of that page and
--   the next offset, so a page load never scores every business. Its summary (the live businesses, those older than 60 days
--   and those of them with an active user in the last 14 days, spec 20.2 number 3) is one set-based count, not a score.
-- No table. No statement starts with drop; nothing is deleted. Every statement is safe to run twice.

-- ----------------------------------------------------------------------------
-- Sign-ins as this system records them (owner (604) ב)
-- ----------------------------------------------------------------------------
-- One row per person and business day (Asia/Jerusalem) with a count only: no business, address, device or user agent.
-- A sign-in belongs to a person; the health facts sum it over a business's active members.
create table if not exists app.sign_in_days (
  user_id  uuid not null references auth.users (id) on delete cascade,
  day      date not null,
  sign_ins integer not null default 1 check (sign_ins between 1 and 50),
  primary key (user_id, day)
);
alter table app.sign_in_days enable row level security;
revoke all on app.sign_in_days from public, anon, authenticated, service_role;

-- Called by the app after a successful sign-in with the person's own session. Records only the caller (no argument);
-- answers whether it counted. Not counted: a background job's token, and a session that still owes the second step (an
-- account with a verified authenticator whose session is not aal2): such a sign-in is counted when the code is accepted
-- (/login/mfa). At most 50 a person a day, so one person cannot inflate the signal. Platform staff are counted like anyone
-- (their sign-ins reach a business only through an active membership there).
create or replace function public.record_sign_in() returns boolean
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
begin
  if v_uid is null then
    raise exception 'not signed in' using errcode = '42501';
  end if;
  if coalesce(nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'crm_background', '') <> ''
     or (app.has_verified_factor()
         and coalesce(nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'aal', '') <> 'aal2') then
    return false;
  end if;
  insert into app.sign_in_days as d (user_id, day, sign_ins)
  values (v_uid, (now() at time zone 'Asia/Jerusalem')::date, 1)
  on conflict (user_id, day) do update set sign_ins = least(d.sign_ins + 1, 50);
  return true;
end;
$$;
revoke all on function public.record_sign_in() from public, anon, service_role;
grant execute on function public.record_sign_in() to authenticated;

-- Removal of rows older than 13 months: the delete lives in its own small file (_sign_in_days_purge.sql) that the owner
-- pastes; until then this wrapper does nothing.
create or replace function app.run_sign_in_days_purge() returns integer
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_n integer := 0;
begin
  if to_regprocedure('app.sign_in_days_purge_rows(integer)') is null then
    return 0;
  end if;
  execute 'select app.sign_in_days_purge_rows($1)' into v_n using 20000;
  return coalesce(v_n, 0);
end;
$$;
revoke all on function app.run_sign_in_days_purge() from public, anon, authenticated, service_role;

do $$
begin
  if exists (select 1 from pg_extension where extname = 'pg_cron') then
    perform cron.schedule('crm-sign-in-days-purge', '27 2 * * *', 'select app.run_sign_in_days_purge();');
  end if;
end;
$$;

-- ----------------------------------------------------------------------------
-- The pure rule
-- ----------------------------------------------------------------------------
create or replace function app.org_health_rule(
  p_sign_ins integer, p_sign_ins_prev integer, p_active_users integer, p_members integer, p_leads integer,
  p_leads_prev integer, p_setup_done integer, p_setup_total integer, p_activated boolean, p_age_days integer)
returns jsonb
language sql immutable
set search_path = ''
as $$
  with f as (
    select greatest(coalesce(p_sign_ins, 0), 0) as s, greatest(coalesce(p_sign_ins_prev, 0), 0) as sp,
           greatest(coalesce(p_active_users, 0), 0) as a, greatest(coalesce(p_members, 0), 0) as m,
           greatest(coalesce(p_leads, 0), 0) as l, greatest(coalesce(p_leads_prev, 0), 0) as lp,
           greatest(coalesce(p_setup_done, 0), 0) as d, greatest(coalesce(p_setup_total, 0), 0) as t,
           coalesce(p_activated, false) as act, greatest(coalesce(p_age_days, 0), 0) as age
  ), p as (
    select f.*,
           least(f.s, 20)
           + case when f.m = 0 then 0 else (25 * least(f.a, f.m)) / f.m end
           + (5 * least(f.l, 10)) / 2
           + case when f.t = 0 then 0 else (20 * least(f.d, f.t)) / f.t end
           + case when f.act then 10 else 0 end as score,
           array_remove(array[
             case when f.age >= 60 and f.sp >= 4 and f.s * 2 <= f.sp then 'sign_ins_dropped' end,
             case when f.age >= 60 and f.lp >= 4 and f.l * 2 <= f.lp then 'leads_dropped' end,
             case when f.age >= 14 and f.m > 0 and f.a = 0 then 'no_active_users' end], null) as reasons
      from f
  )
  select jsonb_build_object(
           'score', p.score,
           'band', case when p.score >= 60 then 'good' when p.score >= 30 then 'fair' else 'weak' end,
           'weakening', cardinality(p.reasons) > 0,
           'reasons', to_jsonb(p.reasons))
    from p
$$;
revoke all on function app.org_health_rule(integer, integer, integer, integer, integer, integer, integer, integer, boolean, integer)
  from public, anon, authenticated, service_role;

-- ----------------------------------------------------------------------------
-- The facts of one business (counts only)
-- ----------------------------------------------------------------------------
create or replace function app.org_health_facts(p_org uuid) returns jsonb
language plpgsql stable security definer
set search_path = ''
as $$
declare
  v_now timestamptz := now();
  v_today date := (now() at time zone 'Asia/Jerusalem')::date;
  v_created timestamptz;
  v_members integer;
  v_active integer;
  v_sign_ins integer;
  v_sign_ins_prev integer;
  v_leads integer;
  v_leads_prev integer;
  v_setup integer;
  v_activated boolean;
  v_age integer;
begin
  select o.created_at into v_created from public.organizations o where o.id = p_org;
  if v_created is null then
    return null;
  end if;
  v_age := greatest(floor(extract(epoch from (v_now - v_created)) / 86400)::integer, 0);

  select count(*)::integer into v_members
    from public.memberships m where m.organization_id = p_org and m.status = 'active';

  select count(*)::integer into v_active
    from public.memberships m
    join auth.users au on au.id = m.user_id
   where m.organization_id = p_org and m.status = 'active'
     and (au.last_sign_in_at >= v_now - interval '14 days'
          or exists (select 1 from auth.sessions s
                      where s.user_id = m.user_id
                        and (s.updated_at >= v_now - interval '14 days'
                             or s.refreshed_at >= (v_now - interval '14 days') at time zone 'UTC')));

  -- owner (604) ב: sign-ins as this system recorded them (app.sign_in_days), per person and business day
  select coalesce(sum(d.sign_ins) filter (where d.day > v_today - 30), 0)::integer,
         coalesce(sum(d.sign_ins) filter (where d.day <= v_today - 30), 0)::integer
    into v_sign_ins, v_sign_ins_prev
    from public.memberships m
    join app.sign_in_days d on d.user_id = m.user_id
   where m.organization_id = p_org and m.status = 'active'
     and d.day > v_today - 60;

  select count(*) filter (where l.created_at >= v_now - interval '30 days')::integer,
         count(*) filter (where l.created_at < v_now - interval '30 days')::integer
    into v_leads, v_leads_prev
    from public.leads l
   where l.organization_id = p_org
     and l.deleted_at is null
     and l.created_at >= v_now - interval '60 days'
     and l.import_job_id is null
     and not exists (select 1 from app.sample_records sr where sr.organization_id = p_org and sr.lead_id = l.id);

  -- owner (605) ב: with the leads module off an inquiry makes a contact with an 'inquiry' entry written in the same
  -- transaction (intake_submit, booking_submit); such contacts count as leads taken in (contacts_org_idx, then
  -- activities_contact_idx), not imported, not sample data
  select v_leads + count(*) filter (where c.created_at >= v_now - interval '30 days')::integer,
         v_leads_prev + count(*) filter (where c.created_at < v_now - interval '30 days')::integer
    into v_leads, v_leads_prev
    from public.contacts c
   where c.organization_id = p_org
     and c.deleted_at is null
     and c.created_at >= v_now - interval '60 days'
     and c.import_job_id is null
     and exists (select 1 from public.activities a
                  where a.contact_id = c.id and a.organization_id = p_org and a.type = 'inquiry' and a.created_at = c.created_at)
     and not exists (select 1 from app.sample_records sr where sr.organization_id = p_org and sr.contact_id = c.id);

  select (case when nullif(btrim(coalesce(o.phone, '')), '') is not null and nullif(btrim(coalesce(o.industry, '')), '') is not null
               then 1 else 0 end)
         + (case when exists (select 1 from public.leads l where l.organization_id = p_org and l.deleted_at is null
                                and not exists (select 1 from app.sample_records sr where sr.organization_id = p_org and sr.lead_id = l.id))
                 then 1 else 0 end)
         + (case when exists (select 1 from public.forms f where f.organization_id = p_org and f.kind in ('form', 'webhook') and f.is_active)
                 then 1 else 0 end)
         + (case when exists (select 1 from public.deals d where d.organization_id = p_org and d.deleted_at is null
                                and not exists (select 1 from app.sample_records sr where sr.organization_id = p_org and sr.deal_id = d.id))
                 then 1 else 0 end)
         + (case when (select count(*) from public.memberships m where m.organization_id = p_org and m.status = 'active') > 1
                   or exists (select 1 from public.invitations i where i.organization_id = p_org and i.revoked_at is null
                             and i.accepted_at is null and i.expires_at > v_now)
                 then 1 else 0 end)
         + (case when exists (select 1 from public.import_jobs j where j.organization_id = p_org and j.status = 'done')
                 then 1 else 0 end)
         + (case when exists (select 1 from public.memberships m join public.push_subscriptions ps on ps.user_id = m.user_id
                               where m.organization_id = p_org and m.status = 'active')
                 then 1 else 0 end)
    into v_setup
    from public.organizations o where o.id = p_org;

  v_activated := exists (select 1 from app.org_activation a where a.organization_id = p_org);

  return jsonb_build_object(
           'members', v_members, 'active_users', v_active, 'sign_ins', v_sign_ins, 'sign_ins_prev', v_sign_ins_prev,
           'leads', v_leads, 'leads_prev', v_leads_prev, 'setup_done', v_setup, 'setup_total', 7,
           'activated', v_activated, 'age_days', v_age)
         || app.org_health_rule(v_sign_ins, v_sign_ins_prev, v_active, v_members, v_leads, v_leads_prev, v_setup, 7,
                                v_activated, v_age);
end;
$$;
revoke all on function app.org_health_facts(uuid) from public, anon, authenticated, service_role;

-- ----------------------------------------------------------------------------
-- Platform reads
-- ----------------------------------------------------------------------------
-- {<org id>: {facts..., score, band, weakening, reasons}} for the given businesses (unknown ids are left out)
create or replace function public.platform_org_health(p_orgs uuid[]) returns jsonb
language plpgsql stable security definer
set search_path = ''
as $$
begin
  perform app.require_platform(array['support', 'finance', 'readonly']);
  if p_orgs is null or cardinality(p_orgs) > 200 then
    raise exception 'between 0 and 200 businesses' using errcode = '22023', hint = 'platform_health:too_many';
  end if;
  return coalesce((select jsonb_object_agg(o.id, app.org_health_facts(o.id))
                     from public.organizations o
                    where o.id = any (p_orgs)), '{}'::jsonb);
end;
$$;
revoke all on function public.platform_org_health(uuid[]) from public, anon;
grant execute on function public.platform_org_health(uuid[]) to authenticated;

-- One page of live businesses (not deleted, not cancelled), newest first: the weak or weakening ones of the page, weakening
-- first, then the lowest score; the next offset while more businesses are left; and a set-based summary.
create or replace function public.platform_health_watch(p_limit integer default 100, p_offset integer default 0) returns jsonb
language plpgsql stable security definer
set search_path = ''
as $$
declare
  v_limit integer := least(greatest(coalesce(p_limit, 100), 1), 200);
  v_offset integer := greatest(coalesce(p_offset, 0), 0);
  v_now timestamptz := now();
  v_live bigint;
  v_older bigint;
  v_active_older bigint;
  v_page jsonb;
  v_checked integer;
begin
  perform app.require_platform(array['support', 'finance', 'readonly']);
  select count(*), count(*) filter (where o.created_at <= v_now - interval '60 days')
    into v_live, v_older
    from public.organizations o
   where o.deleted_at is null and o.status::text <> 'cancelled';
  select count(*) into v_active_older
    from public.organizations o
   where o.deleted_at is null and o.status::text <> 'cancelled' and o.created_at <= v_now - interval '60 days'
     and exists (select 1 from public.memberships m join auth.users au on au.id = m.user_id
                  where m.organization_id = o.id and m.status = 'active'
                    and (au.last_sign_in_at >= v_now - interval '14 days'
                         or exists (select 1 from auth.sessions s
                                     where s.user_id = m.user_id
                                       and (s.updated_at >= v_now - interval '14 days'
                                            or s.refreshed_at >= (v_now - interval '14 days') at time zone 'UTC'))));
  with page as (
    select o.id, o.name, o.status::text as status, o.created_at, s.plan_key
      from public.organizations o
      left join public.subscriptions s on s.organization_id = o.id
     where o.deleted_at is null and o.status::text <> 'cancelled'
     order by o.created_at desc, o.id
     limit v_limit offset v_offset
  ), scored as (
    select page.*, app.org_health_facts(page.id) as h from page
  )
  select count(*)::integer,
         coalesce(jsonb_agg(jsonb_build_object('id', sc.id, 'name', sc.name, 'status', sc.status, 'plan_key', sc.plan_key,
                                               'created_at', sc.created_at) || sc.h
                            order by (sc.h ->> 'weakening')::boolean desc, (sc.h ->> 'score')::integer, sc.created_at desc, sc.id)
                    filter (where (sc.h ->> 'weakening')::boolean or sc.h ->> 'band' = 'weak'), '[]'::jsonb)
    into v_checked, v_page
    from scored sc;
  return jsonb_build_object(
           'summary', jsonb_build_object('businesses', v_live, 'older_60', v_older, 'active_older_60', v_active_older),
           'offset', v_offset, 'limit', v_limit, 'checked', v_checked,
           'next_offset', case when v_offset + v_limit < v_live then v_offset + v_limit end,
           'rows', v_page);
end;
$$;
revoke all on function public.platform_health_watch(integer, integer) from public, anon;
grant execute on function public.platform_health_watch(integer, integer) to authenticated;
