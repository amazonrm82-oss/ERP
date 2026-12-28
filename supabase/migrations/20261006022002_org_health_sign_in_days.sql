-- Wave 4 completion round, item 15 (TRU-05): "active users" of the health score are the distinct active members with a
-- recorded sign-in day in app.sign_in_days within the last 14 calendar days (Asia/Jerusalem days, today included), the window of
-- the rule's no_active_users reason, no longer the use of a session (auth.users.last_sign_in_at, auth.sessions).
-- * app.org_health_facts: 021433's body; only the active-users count changed.
-- * public.platform_health_watch: 021433's body; its summary's "active in the last 14 days" counts the same way.
-- The rule's inputs are unchanged (a count of active users), so app.org_health_rule, healthRule() and the shared fixture
-- tests/unit/fixtures/org-health.json are unchanged. app.sign_in_days is read by its primary key (user_id, day).
-- Accepted: app.sign_in_days has no business column (a sign-in belongs to a person), so a member who signs in to work in
-- another business counts as active here too, as the existing sign_ins count already does.
-- Counting starts from the days recorded since 021433 (sign-ins before that were never recorded). Safe to run twice.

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

  -- item 15: active users are the distinct active members with a recorded sign-in day (app.sign_in_days) in the last 14
  -- calendar days (Asia/Jerusalem days, today included), the window of no_active_users; session use no longer counts
  select count(*)::integer into v_active
    from public.memberships m
   where m.organization_id = p_org and m.status = 'active'
     and exists (select 1 from app.sign_in_days d where d.user_id = m.user_id and d.day > v_today - 14);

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

create or replace function public.platform_health_watch(p_limit integer default 100, p_offset integer default 0) returns jsonb
language plpgsql stable security definer
set search_path = ''
as $$
declare
  v_limit integer := least(greatest(coalesce(p_limit, 100), 1), 200);
  v_offset integer := greatest(coalesce(p_offset, 0), 0);
  v_now timestamptz := now();
  v_today date := (now() at time zone 'Asia/Jerusalem')::date;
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
     and exists (select 1 from public.memberships m
                  join app.sign_in_days d on d.user_id = m.user_id and d.day > v_today - 14
                  where m.organization_id = o.id and m.status = 'active');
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
