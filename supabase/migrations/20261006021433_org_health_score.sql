-- =============================================================================
-- TRU-05: a health score per business in the platform panel, from counts only
-- =============================================================================
-- No owner answer yet (question in the report); lead's interim formula, defined in ONE place:
-- * The facts (app.org_health_facts(org), definer, no grants; counts and booleans only, never a record or a name):
--   - members: active memberships.
--   - active_users: active members whose last sign-in (auth.users.last_sign_in_at) or whose session's last use
--     (auth.sessions updated_at / refreshed_at) is within the last 14 days.
--   - sign_ins / sign_ins_prev: sessions of active members started in the last 30 days / 30 to 60 days ago
--     (auth.sessions.created_at). A session ended by a sign-out is gone from auth.sessions, so this undercounts
--     (accepted; an own sign-in log would touch the sign-in code).
--   - leads / leads_prev: leads created in the last 30 days / 30 to 60 days ago that are not sample data
--     (app.sample_records) and not imported (import_job_id); a lead in the bin still counts (it was taken in).
--   - setup_done of setup_total = 7: the USR-04 checklist items (src/features/setup/checklist.ts) judged for the business:
--     phone and industry, a real lead, an active form or webhook, a real deal, a second member or an open invitation, a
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
--   public.platform_health_watch(limit) for the list of weak or weakening businesses (not deleted, not cancelled) with
--   the share of businesses older than 60 days that had an active user in the last 14 days (spec 20.2, number 3).
-- No table. No statement starts with drop; nothing is deleted. Every statement is safe to run twice.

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

  select count(*) filter (where s.created_at >= v_now - interval '30 days')::integer,
         count(*) filter (where s.created_at < v_now - interval '30 days')::integer
    into v_sign_ins, v_sign_ins_prev
    from public.memberships m
    join auth.sessions s on s.user_id = m.user_id
   where m.organization_id = p_org and m.status = 'active'
     and s.created_at >= v_now - interval '60 days';

  select count(*) filter (where l.created_at >= v_now - interval '30 days')::integer,
         count(*) filter (where l.created_at < v_now - interval '30 days')::integer
    into v_leads, v_leads_prev
    from public.leads l
   where l.organization_id = p_org
     and l.created_at >= v_now - interval '60 days'
     and l.import_job_id is null
     and not exists (select 1 from app.sample_records sr where sr.organization_id = p_org and sr.lead_id = l.id);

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
         + (case when (select count(*) from public.memberships m where m.organization_id = p_org) > 1
                   or exists (select 1 from public.invitations i where i.organization_id = p_org and i.revoked_at is null)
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

-- The weak or weakening businesses (live: not deleted, not cancelled), weakening first, then the lowest score; and the
-- share of businesses older than 60 days with an active user in the last 14 days.
create or replace function public.platform_health_watch(p_limit integer default 100) returns jsonb
language plpgsql stable security definer
set search_path = ''
as $$
declare
  v_limit integer := least(greatest(coalesce(p_limit, 100), 1), 500);
begin
  perform app.require_platform(array['support', 'finance', 'readonly']);
  return (
    with live as (
      select o.id, o.name, o.status::text as status, o.created_at, s.plan_key, app.org_health_facts(o.id) as h
        from public.organizations o
        left join public.subscriptions s on s.organization_id = o.id
       where o.deleted_at is null and o.status::text <> 'cancelled'
    ), flagged as (
      select * from live
       where (live.h ->> 'weakening')::boolean or live.h ->> 'band' = 'weak'
    )
    select jsonb_build_object(
             'summary', jsonb_build_object(
               'businesses', (select count(*) from live),
               'weak', (select count(*) from live where live.h ->> 'band' = 'weak'),
               'weakening', (select count(*) from live where (live.h ->> 'weakening')::boolean),
               'older_60', (select count(*) from live where (live.h ->> 'age_days')::integer >= 60),
               'active_older_60', (select count(*) from live
                                    where (live.h ->> 'age_days')::integer >= 60 and (live.h ->> 'active_users')::integer > 0)),
             'total', (select count(*) from flagged),
             'rows', coalesce((select jsonb_agg(jsonb_build_object('id', f.id, 'name', f.name, 'status', f.status,
                                                                    'plan_key', f.plan_key, 'created_at', f.created_at) || f.h
                                                 order by (f.h ->> 'weakening')::boolean desc, (f.h ->> 'score')::integer, f.created_at)
                                 from (select * from flagged
                                        order by (flagged.h ->> 'weakening')::boolean desc, (flagged.h ->> 'score')::integer,
                                                 flagged.created_at
                                        limit v_limit) f), '[]'::jsonb)));
end;
$$;
revoke all on function public.platform_health_watch(integer) from public, anon;
grant execute on function public.platform_health_watch(integer) to authenticated;
