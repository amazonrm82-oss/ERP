-- =============================================================================
-- BRN-01 / BRN-02: the owner's answers of 29 November 2026 (544 א, 545 ב, 546 א)
-- =============================================================================
-- * 544 א: a branch filter on the won-revenue report (public.report_revenue, 001100's body), the leads-by-source report
--   (public.report_leads_by_source, 001100's body) and the response-time reports (public.report_response_time and
--   public.report_response_breakdown, 011400's bodies): each takes a last argument `p_branch uuid default null` (null =
--   every branch) and keeps only deals / leads of that branch. Still security invoker and still `stable`, so RLS decides
--   what is counted, exactly as before. A signature change without drop (RPT-02, 0180): while the old signature exists it
--   is renamed `<name>_021408_retired`, moved into schema app and stripped of every grant; then the one new function (with
--   the default) is made, so every caller that names four or five arguments resolves to it unchanged.
-- * 545 ב: removing a branch that a distribution rule uses is refused. lead_routing_rules_branch_fkey (021406: on delete
--   cascade) becomes a plain FK (no action); a BEFORE DELETE trigger on branches (app.branches_in_rule, definer) raises
--   P0001 hint `branch:in_rule` with the rule's id in the DETAIL (OPS-05: ids only), which the app turns into a message
--   naming the rule and linking to it. The business's own deletion is never refused (app.org_exists false: its rules and
--   branches go by cascade in one statement, and the no-action FK is judged at its end).
-- * 546 א: public.booking_page_public (021245's body) adds `branch` {name, address, working_hours} of the page's branch,
--   public fields only, and only while the business has the key `branches` and the branch is active; else null. Every
--   not-found, unavailable and rate-limited branch is unchanged (test 253's pin re-checked).
-- Every statement is safe to run twice; no statement deletes.

-- ----------------------------------------------------------------------------
-- 545 ב: a branch used by a rule is not removed
-- ----------------------------------------------------------------------------
alter table public.lead_routing_rules
  drop constraint if exists lead_routing_rules_branch_fkey,
  add constraint lead_routing_rules_branch_fkey foreign key (organization_id, branch_id)
    references public.branches (organization_id, id);
comment on column public.lead_routing_rules.branch_id is
  'BRN-02: the rule matches a lead of this branch; a branch a rule uses cannot be removed (hint branch:in_rule)';

create or replace function app.branches_in_rule() returns trigger
language plpgsql security definer
set search_path = ''
as $$
declare
  v_rule uuid;
begin
  if not app.org_exists(old.organization_id) then
    return old;
  end if;
  select r.id into v_rule
    from public.lead_routing_rules r
   where r.organization_id = old.organization_id and r.branch_id = old.id
   order by r.position, r.created_at, r.id
   limit 1;
  if v_rule is not null then
    raise exception 'the branch is used by a distribution rule'
      using errcode = 'P0001', hint = 'branch:in_rule', detail = v_rule::text;
  end if;
  return old;
end;
$$;
revoke all on function app.branches_in_rule() from public, anon, authenticated;
create or replace trigger branches_in_rule before delete on public.branches
  for each row execute function app.branches_in_rule();

-- ----------------------------------------------------------------------------
-- 544 א: the branch filter of four reports (signatures changed without drop)
-- ----------------------------------------------------------------------------
do $$
begin
  if to_regprocedure('public.report_revenue(uuid, timestamptz, timestamptz, uuid, uuid)') is not null then
    alter function public.report_revenue(uuid, timestamptz, timestamptz, uuid, uuid) rename to report_revenue_021408_retired;
    alter function public.report_revenue_021408_retired(uuid, timestamptz, timestamptz, uuid, uuid) set schema app;
    revoke all on function app.report_revenue_021408_retired(uuid, timestamptz, timestamptz, uuid, uuid) from public, anon, authenticated, service_role;
  end if;
  if to_regprocedure('public.report_leads_by_source(uuid, timestamptz, timestamptz, uuid)') is not null then
    alter function public.report_leads_by_source(uuid, timestamptz, timestamptz, uuid) rename to report_leads_by_source_021408_retired;
    alter function public.report_leads_by_source_021408_retired(uuid, timestamptz, timestamptz, uuid) set schema app;
    revoke all on function app.report_leads_by_source_021408_retired(uuid, timestamptz, timestamptz, uuid) from public, anon, authenticated, service_role;
  end if;
  if to_regprocedure('public.report_response_time(uuid, timestamptz, timestamptz, uuid)') is not null then
    alter function public.report_response_time(uuid, timestamptz, timestamptz, uuid) rename to report_response_time_021408_retired;
    alter function public.report_response_time_021408_retired(uuid, timestamptz, timestamptz, uuid) set schema app;
    revoke all on function app.report_response_time_021408_retired(uuid, timestamptz, timestamptz, uuid) from public, anon, authenticated, service_role;
  end if;
  if to_regprocedure('public.report_response_breakdown(uuid, timestamptz, timestamptz, uuid)') is not null then
    alter function public.report_response_breakdown(uuid, timestamptz, timestamptz, uuid) rename to report_response_breakdown_021408_retired;
    alter function public.report_response_breakdown_021408_retired(uuid, timestamptz, timestamptz, uuid) set schema app;
    revoke all on function app.report_response_breakdown_021408_retired(uuid, timestamptz, timestamptz, uuid) from public, anon, authenticated, service_role;
  end if;
end;
$$;

-- 001100's body plus the branch
create or replace function public.report_revenue(
  p_org uuid, p_from timestamptz, p_to timestamptz, p_pipeline uuid default null, p_owner uuid default null,
  p_branch uuid default null)
returns jsonb
language sql stable
set search_path = ''
as $$
  with tz as (
    select coalesce((select o.timezone from public.organizations o where o.id = p_org), 'Asia/Jerusalem') as name
  ), won as (
    select d.amount_agorot, d.owner_id, d.company_id, d.contact_id,
           date_trunc('month', d.closed_at at time zone (select name from tz))::date as month
      from public.deals d
     where d.organization_id = p_org and d.deleted_at is null and d.status = 'won'
       and d.closed_at >= p_from and d.closed_at < p_to
       and (p_pipeline is null or d.pipeline_id = p_pipeline)
       and (p_owner is null or d.owner_id = p_owner)
       -- BRN-02 (544 א): one branch's deals
       and (p_branch is null or d.branch_id = p_branch)
  )
  select jsonb_build_object(
    'by_month', coalesce((
      select jsonb_agg(r order by r.month) from (
        select month, count(*) as deals, sum(amount_agorot) as amount from won group by month) r), '[]'::jsonb),
    'by_owner', coalesce((
      select jsonb_agg(r order by r.amount desc) from (
        select owner_id, count(*) as deals, sum(amount_agorot) as amount from won group by owner_id) r), '[]'::jsonb),
    'by_customer', coalesce((
      select jsonb_agg(r order by r.amount desc) from (
        select w.company_id, w.contact_id, coalesce(c.name, ct.full_name) as name,
               count(*) as deals, sum(w.amount_agorot) as amount
          from won w
          left join public.companies c on c.organization_id = p_org and c.id = w.company_id
          left join public.contacts ct on ct.organization_id = p_org and ct.id = w.contact_id
         group by w.company_id, w.contact_id, coalesce(c.name, ct.full_name)
         order by sum(w.amount_agorot) desc
         limit 10) r), '[]'::jsonb));
$$;
revoke all on function public.report_revenue(uuid, timestamptz, timestamptz, uuid, uuid, uuid) from public, anon;
grant execute on function public.report_revenue(uuid, timestamptz, timestamptz, uuid, uuid, uuid) to authenticated;

-- 001100's body plus the branch
create or replace function public.report_leads_by_source(
  p_org uuid, p_from timestamptz, p_to timestamptz, p_owner uuid default null, p_branch uuid default null)
returns jsonb
language sql stable
set search_path = ''
as $$
  select coalesce(jsonb_agg(r order by r.leads desc), '[]'::jsonb)
    from (
      select l.source_id, s.name as source_name, nullif(btrim(l.campaign), '') as campaign,
             count(*) as leads,
             count(l.converted_at) as converted,
             count(d.id) filter (where d.status = 'won') as won,
             coalesce(sum(d.amount_agorot) filter (where d.status = 'won'), 0) as revenue
        from public.leads l
        left join public.lead_sources s on s.organization_id = l.organization_id and s.id = l.source_id
        left join public.deals d on d.organization_id = l.organization_id and d.id = l.converted_deal_id
                                and d.deleted_at is null
       where l.organization_id = p_org and l.deleted_at is null
         and l.created_at >= p_from and l.created_at < p_to
         and (p_owner is null or l.owner_id = p_owner)
         -- BRN-02 (544 א): one branch's leads
         and (p_branch is null or l.branch_id = p_branch)
       group by l.source_id, s.name, nullif(btrim(l.campaign), '')
    ) r;
$$;
revoke all on function public.report_leads_by_source(uuid, timestamptz, timestamptz, uuid, uuid) from public, anon;
grant execute on function public.report_leads_by_source(uuid, timestamptz, timestamptz, uuid, uuid) to authenticated;

-- 011400's body plus the branch
create or replace function public.report_response_time(
  p_org uuid, p_from timestamptz, p_to timestamptz, p_owner uuid default null, p_branch uuid default null)
returns jsonb
language sql stable
set search_path = ''
as $$
  with l as (
    select l.owner_id,
           (select case when min(a.occurred_at) is not null
                        then greatest(extract(epoch from min(a.occurred_at) - l.created_at) / 60, 0) end
              from public.activities a
             where a.organization_id = l.organization_id and a.lead_id = l.id
               and a.created_by is not null and a.type = any (app.contact_types())
               and not a.is_private) as minutes
      from public.leads l
     where l.organization_id = p_org and l.deleted_at is null
       and l.created_at >= p_from and l.created_at < p_to
       and (p_owner is null or l.owner_id = p_owner)
       -- BRN-02 (544 א): one branch's leads
       and (p_branch is null or l.branch_id = p_branch)
  )
  select coalesce(jsonb_agg(r order by r.leads desc), '[]'::jsonb)
    from (
      select owner_id,
             count(*) as leads,
             count(minutes) as contacted,
             round(avg(minutes)::numeric, 1) as avg_minutes,
             round((percentile_cont(0.5) within group (order by minutes))::numeric, 1) as median_minutes,
             count(*) filter (where minutes <= 60) as within_hour,
             count(*) filter (where minutes <= app.response_target_minutes(p_org)) as within_target
        from l
       group by owner_id
    ) r;
$$;
revoke all on function public.report_response_time(uuid, timestamptz, timestamptz, uuid, uuid) from public, anon;
grant execute on function public.report_response_time(uuid, timestamptz, timestamptz, uuid, uuid) to authenticated;

-- 011400's body plus the branch
create or replace function public.report_response_breakdown(
  p_org uuid, p_from timestamptz, p_to timestamptz, p_owner uuid default null, p_branch uuid default null)
returns jsonb
language sql stable
set search_path = ''
as $$
  with tz as (
    select coalesce((select o.timezone from public.organizations o where o.id = p_org), 'Asia/Jerusalem') as name
  ), l as (
    select l.source_id,
           extract(hour from l.created_at at time zone (select name from tz))::integer as hour,
           (select case when min(a.occurred_at) is not null
                        then greatest(extract(epoch from min(a.occurred_at) - l.created_at) / 60, 0) end
              from public.activities a
             where a.organization_id = l.organization_id and a.lead_id = l.id
               and a.created_by is not null and a.type = any (app.contact_types())
               and not a.is_private) as minutes
      from public.leads l
     where l.organization_id = p_org and l.deleted_at is null
       and l.created_at >= p_from and l.created_at < p_to
       and (p_owner is null or l.owner_id = p_owner)
       -- BRN-02 (544 א): one branch's leads
       and (p_branch is null or l.branch_id = p_branch)
  ), target as (
    select app.response_target_minutes(p_org) as minutes
  ), by_source as (
    select l.source_id, s.name as source_name,
           count(*) as leads,
           count(l.minutes) as contacted,
           count(*) filter (where l.minutes <= (select minutes from target)) as within_target,
           round(avg(l.minutes)::numeric, 1) as avg_minutes,
           round((percentile_cont(0.5) within group (order by l.minutes))::numeric, 1) as median_minutes
      from l
      left join public.lead_sources s on s.organization_id = p_org and s.id = l.source_id
     group by l.source_id, s.name
  ), by_hour as (
    select l.hour,
           count(*) as leads,
           count(l.minutes) as contacted,
           count(*) filter (where l.minutes <= (select minutes from target)) as within_target,
           round(avg(l.minutes)::numeric, 1) as avg_minutes,
           round((percentile_cont(0.5) within group (order by l.minutes))::numeric, 1) as median_minutes
      from l
     group by l.hour
  )
  select jsonb_build_object(
           'target_minutes', (select minutes from target),
           'by_source', coalesce((select jsonb_agg(r order by r.leads desc, r.source_name collate "C") from by_source r), '[]'::jsonb),
           'by_hour', coalesce((select jsonb_agg(r order by r.hour) from by_hour r), '[]'::jsonb));
$$;
revoke all on function public.report_response_breakdown(uuid, timestamptz, timestamptz, uuid, uuid) from public, anon;
grant execute on function public.report_response_breakdown(uuid, timestamptz, timestamptz, uuid, uuid) to authenticated;

-- ----------------------------------------------------------------------------
-- 546 א: the public booking page shows its branch (021245's body plus `branch`)
-- ----------------------------------------------------------------------------
create or replace function public.booking_page_public(p_token text, p_from date default null, p_ip_hash text default null) returns jsonb
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_page public.booking_pages;
  v_state text;
  v_zone text;
  v_today date;
  v_from date;
  v_result jsonb;
  v_bucket integer;
  v_views integer;
begin
  select * into v_page from public.booking_pages b where b.token = coalesce(p_token, '');
  -- the sender's hash, scoped to this page (CAL-10b review): the same visitor is a different sender on every page
  p_ip_hash := app.booking_sender(v_page.id, p_ip_hash);
  v_state := app.booking_page_state(v_page);
  if v_state = 'not_found' then
    raise exception 'booking page not found' using errcode = 'P0002';
  end if;
  -- read only or suspended, or closed for an hour after too many failed attempts: "not available now"
  if v_state = 'unavailable'
     or exists (select 1 from app.booking_page_closures c where c.page_id = v_page.id and c.closed_until > now()) then
    return jsonb_build_object('unavailable', true);
  end if;

  -- view limit (FXS-11 style): 60 per sender in 10 minutes, then "try again later" without working out any times.
  -- Views never close a page (owner, 15 October 2026). The view is counted first and the returned count decides, so
  -- the limit is exact under parallel load; the only lock is the bucket's row (one sender, or the rare senders that
  -- share its bucket). A view without a sender hash is not counted.
  if p_ip_hash is not null then
    v_bucket := ((hashtextextended(p_ip_hash, 0) % 1024) + 1024) % 1024;
    insert into app.booking_view_counts as vc (page_id, bucket, window_start, views)
    values (v_page.id, v_bucket, now(), 1)
    on conflict (page_id, bucket) do update
      set window_start = case when vc.window_start > now() - interval '10 minutes' then vc.window_start else now() end,
          views = case when vc.window_start > now() - interval '10 minutes' then vc.views + 1 else 1 end
    returning vc.views into v_views;
    if v_views > 60 then
      return jsonb_build_object('rate_limited', true);
    end if;
  end if;

  select app.intake_zone(o.timezone) into v_zone from public.organizations o where o.id = v_page.organization_id;
  v_today := (now() at time zone v_zone)::date;
  v_from := least(greatest(coalesce(p_from, v_today), v_today), v_today + v_page.max_days_ahead);

  -- only what the page shows: no ids, no contact details of the rep; the business's contact only inside `notice`, for
  -- the privacy notice under the booking form (LEGAL-2 (4), section 11 of the privacy law)
  select jsonb_build_object(
           'title', v_page.title,
           'intro', v_page.intro,
           'business', o.name,
           'rep', coalesce(nullif(btrim(p.full_name), ''), o.name),
           'brand', jsonb_build_object('logo', o.logo_path, 'color', o.brand_color),
           'built_with', app.show_built_with(o.id),
           'time_zone', v_zone,
           'meeting', jsonb_build_object('name', t.name, 'duration_minutes', t.duration_minutes,
                                         'format', coalesce(t.meeting_format, 'in_person'), 'location', t.location),
           'questions', v_page.questions,
           'today', v_today,
           'last_day', v_today + v_page.max_days_ahead,
           'from', v_from,
           'slots', coalesce((select jsonb_agg(s order by s) from app.booking_slots(v_page.id, v_from, 7) s), '[]'::jsonb),
           'notice', app.privacy_notice_contact(o.id),
           -- BRN-02 (546 א): the page's branch, public fields only, while the key holds and the branch is active
           'branch', (select jsonb_build_object('name', b.name, 'address', b.address, 'working_hours', b.working_hours)
                        from public.branches b
                       where b.organization_id = v_page.organization_id and b.id = v_page.branch_id and b.is_active
                         and coalesce(app.org_has_feature(v_page.organization_id, 'branches'), false)))
    into v_result
    from public.organizations o
    join public.meeting_types t on t.organization_id = o.id and t.id = v_page.meeting_type_id
    left join public.profiles p on p.id = v_page.user_id
   where o.id = v_page.organization_id;

  return v_result;
end;
$$;
revoke all on function public.booking_page_public(text, date, text) from public, anon, authenticated;
grant execute on function public.booking_page_public(text, date, text) to service_role;
