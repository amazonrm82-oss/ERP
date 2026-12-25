-- =============================================================================
-- Backlog item 17 (small completions): EML-04 / RVW-226, RVW-154 א, BRN-02 (544 א "first")
-- =============================================================================
-- (a) EML-04 / RVW-226: the counters of app.email_reply_forward_days (replies stored but not forwarded: no_target,
--     unavailable, failed, capped; per business and UTC day, 021548) were written and never read. They are now flushed to
--     app.platform_log like app.email_inbound_drop_days: one line `email_reply.forward_dropped` per business and finished
--     UTC day, counts only ({day, no_target, unavailable, failed, capped, total}), never an address, a name or text.
--     app.email_reply_forward_days.logged_at (server only, the table has no grants) marks a row logged; a day is flushed
--     only once it has ended (app.email_reply_forward_note writes today's UTC day only, so a logged row never grows).
--     app.flush_email_reply_forward_drops() (definer, no grants) takes at most 5,000 rows a run, oldest day first, rows
--     `for update skip locked`, each business and day in its own block (a failing row warns with its SQL state and is
--     tried again the next night). app.run_email_inbound_nightly (021515's body plus one block; pg_cron
--     `crm-email-inbound-drops`, 01:02 UTC, unchanged) calls it right after the inbound drop log, in its own block, before
--     the retention purge. The pasted 021576 purge still removes the rows 13 months after their day.
-- (b) RVW-154 א: removing a branch sets branch_id null on every lead, deal, meeting, document, form and booking page that
--     holds it, in one statement (the FK's `on delete set null (branch_id)`): one audit entry and one outbox event per
--     record, in the person's own transaction, under the 8 s statement timeout. Bounded now: a BEFORE DELETE trigger on
--     branches (app.branches_records_bound, definer; named to run after branches_in_rule) refuses removing a branch that
--     still holds more than app.branch_delete_records_max() (500) such records, counted with a stop at 501 through the
--     (organization_id, branch_id) indexes, binned records included (the FK clears them too); P0001 hint
--     `branch:many_records`, DETAIL = the count found (at most 501, a number only). The app says to switch the branch off
--     instead (a switched-off branch is offered nowhere and every record keeps it, so nothing is lost and nothing is
--     written in bulk). Chosen over clearing in batches: a batch path writes the same entries and events, only spread over
--     calls, needs a new definer that writes records as the server, and leaves a half-cleared branch when it stops; a
--     refusal writes nothing. The business's own deletion is never refused (app.org_exists false, as branches_in_rule).
-- (c) BRN-02 (owner (544) א: revenue, leads and response time first, the rest by demand): three more reports take a last
--     `p_branch uuid default null` (null = every branch), still security invoker and stable:
--       public.report_funnel (001100's body): the leads part counts leads of the branch, the stage and close parts deals of
--         the branch;
--       public.report_rep_performance (001100's body): deals of the branch;
--       public.report_cycle_length (001100's body): won deals and stage moves of deals of the branch.
--     A signature change without drop (RPT-02, 0180; as 021408): while the old signature exists it is renamed
--     `<name>_021639_retired`, moved into schema app and stripped of every grant; then the one new function (with the
--     default) is made, so every caller that names fewer arguments resolves to it unchanged. Left for later: a report whose
--     older defining migration a test re-runs (directly or through rerunClosure) cannot change its signature this way, since
--     the re-run brings the old signature back and the retire step then meets its own retired copy in schema app (seen for
--     report_meetings: test 102's closure re-runs 020050/020115): report_meetings, report_lost_reasons,
--     report_revenue_by_source, report_revenue_by_product, report_revenue_by_category, report_gross_profit, report_recurring_revenue, report_stuck_deals, report_quotes; and report_goal_forecast (its goal
--     comparison would have to become null under a branch filter, like a pipeline filter).
-- No statement starts with drop and none deletes rows; every statement is safe to run twice.

-- ----------------------------------------------------------------------------
-- (a) EML-04 / RVW-226: the forward drop counters, flushed to app.platform_log nightly
-- ----------------------------------------------------------------------------
alter table app.email_reply_forward_days add column if not exists logged_at timestamptz;
create index if not exists email_reply_forward_days_unlogged_idx on app.email_reply_forward_days (day, organization_id)
  where logged_at is null;

create or replace function app.flush_email_reply_forward_drops() returns integer
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_row record;
  v_n integer := 0;
begin
  for v_row in
    select d.organization_id, d.day, d.no_target, d.unavailable, d.failed, d.capped
      from app.email_reply_forward_days d
     where d.logged_at is null and d.day < (now() at time zone 'UTC')::date
     order by d.day, d.organization_id
     limit 5000
     for update skip locked
  loop
    begin
      insert into app.platform_log (actor_id, action, organization_id, details)
      values (null, 'email_reply.forward_dropped', v_row.organization_id,
              jsonb_build_object('day', v_row.day, 'no_target', v_row.no_target, 'unavailable', v_row.unavailable,
                                 'failed', v_row.failed, 'capped', v_row.capped,
                                 'total', v_row.no_target + v_row.unavailable + v_row.failed + v_row.capped));
      update app.email_reply_forward_days d set logged_at = now()
       where d.organization_id = v_row.organization_id and d.day = v_row.day;
      v_n := v_n + 1;
    exception when others then
      raise warning 'email reply forward drop log failed: %', sqlstate;
    end;
  end loop;
  return v_n;
end;
$$;
revoke all on function app.flush_email_reply_forward_drops() from public, anon, authenticated, service_role;

-- 021515's body plus the forward drop log in its own block
create or replace function app.run_email_inbound_nightly() returns integer
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_n integer;
begin
  v_n := app.flush_email_inbound_drops();
  -- RVW-226: the replies stored but not forwarded, per business and day (counts only)
  begin
    v_n := v_n + app.flush_email_reply_forward_drops();
  exception when others then
    raise warning 'email reply forward drop log failed: %', sqlstate;
  end;
  begin
    v_n := v_n + app.run_email_inbound_purge();
  exception when others then
    raise warning 'inbound email retention failed: %', sqlstate;
  end;
  return v_n;
end;
$$;
revoke all on function app.run_email_inbound_nightly() from public, anon, authenticated, service_role;

-- ----------------------------------------------------------------------------
-- (b) RVW-154 א: a branch that still holds many records is switched off, not removed
-- ----------------------------------------------------------------------------
create or replace function app.branch_delete_records_max() returns integer
language sql immutable
set search_path = ''
as $$
  select 500
$$;
revoke all on function app.branch_delete_records_max() from public, anon, authenticated, service_role;

create or replace function app.branches_records_bound() returns trigger
language plpgsql security definer
set search_path = ''
as $$
declare
  v_max integer := app.branch_delete_records_max();
  v_n integer := 0;
begin
  if not app.org_exists(old.organization_id) then
    return old;
  end if;
  v_n := v_n + (select count(*) from (select 1 from public.leads x
                 where x.organization_id = old.organization_id and x.branch_id = old.id limit v_max + 1) s);
  if v_n <= v_max then
    v_n := v_n + (select count(*) from (select 1 from public.deals x
                   where x.organization_id = old.organization_id and x.branch_id = old.id limit v_max + 1) s);
  end if;
  if v_n <= v_max then
    v_n := v_n + (select count(*) from (select 1 from public.meetings x
                   where x.organization_id = old.organization_id and x.branch_id = old.id limit v_max + 1) s);
  end if;
  if v_n <= v_max then
    v_n := v_n + (select count(*) from (select 1 from public.accounting_documents x
                   where x.organization_id = old.organization_id and x.branch_id = old.id limit v_max + 1) s);
  end if;
  if v_n <= v_max then
    v_n := v_n + (select count(*) from (select 1 from public.forms x
                   where x.organization_id = old.organization_id and x.branch_id = old.id limit v_max + 1) s);
  end if;
  if v_n <= v_max then
    v_n := v_n + (select count(*) from (select 1 from public.booking_pages x
                   where x.organization_id = old.organization_id and x.branch_id = old.id limit v_max + 1) s);
  end if;
  if v_n > v_max then
    raise exception 'the branch holds too many records to be removed'
      using errcode = 'P0001', hint = 'branch:many_records', detail = least(v_n, v_max + 1)::text;
  end if;
  return old;
end;
$$;
revoke all on function app.branches_records_bound() from public, anon, authenticated;
create or replace trigger branches_records_bound before delete on public.branches
  for each row execute function app.branches_records_bound();

-- ----------------------------------------------------------------------------
-- (c) BRN-02: the branch filter of three more reports (signatures changed without drop)
-- ----------------------------------------------------------------------------
do $$
begin
  if to_regprocedure('public.report_funnel(uuid, timestamptz, timestamptz, uuid, uuid)') is not null then
    alter function public.report_funnel(uuid, timestamptz, timestamptz, uuid, uuid) rename to report_funnel_021639_retired;
    alter function public.report_funnel_021639_retired(uuid, timestamptz, timestamptz, uuid, uuid) set schema app;
    revoke all on function app.report_funnel_021639_retired(uuid, timestamptz, timestamptz, uuid, uuid) from public, anon, authenticated, service_role;
  end if;
  if to_regprocedure('public.report_rep_performance(uuid, timestamptz, timestamptz, uuid)') is not null then
    alter function public.report_rep_performance(uuid, timestamptz, timestamptz, uuid) rename to report_rep_performance_021639_retired;
    alter function public.report_rep_performance_021639_retired(uuid, timestamptz, timestamptz, uuid) set schema app;
    revoke all on function app.report_rep_performance_021639_retired(uuid, timestamptz, timestamptz, uuid) from public, anon, authenticated, service_role;
  end if;
  if to_regprocedure('public.report_cycle_length(uuid, timestamptz, timestamptz, uuid, uuid)') is not null then
    alter function public.report_cycle_length(uuid, timestamptz, timestamptz, uuid, uuid) rename to report_cycle_length_021639_retired;
    alter function public.report_cycle_length_021639_retired(uuid, timestamptz, timestamptz, uuid, uuid) set schema app;
    revoke all on function app.report_cycle_length_021639_retired(uuid, timestamptz, timestamptz, uuid, uuid) from public, anon, authenticated, service_role;
  end if;
end;
$$;

-- 001100's body plus the branch
create or replace function public.report_funnel(
  p_org uuid, p_from timestamptz, p_to timestamptz, p_owner uuid default null, p_pipeline uuid default null,
  p_branch uuid default null)
returns jsonb
language plpgsql stable
set search_path = ''
as $$
declare
  v_pipeline uuid := app.report_pipeline(p_org, p_pipeline);
  v_leads jsonb;
  v_stages jsonb;
  v_closed jsonb;
begin
  select jsonb_build_object(
           'created', count(*),
           'contacted', count(*) filter (where l.converted_at is not null or exists (
              select 1 from public.activities a
               where a.organization_id = l.organization_id and a.lead_id = l.id
                 and a.created_by is not null and a.type = any (app.contact_types()))),
           'converted', count(l.converted_at),
           'won', count(d.id) filter (where d.status = 'won'))
    into v_leads
    from public.leads l
    left join public.deals d on d.organization_id = l.organization_id and d.id = l.converted_deal_id
                            and d.deleted_at is null
   where l.organization_id = p_org and l.deleted_at is null
     and l.created_at >= p_from and l.created_at < p_to
     and (p_owner is null or l.owner_id = p_owner)
     -- BRN-02: one branch's leads
     and (p_branch is null or l.branch_id = p_branch);

  with d as (
    select d.id, d.status, st.kind, st.position
      from public.deals d
      join public.stages st on st.organization_id = d.organization_id and st.id = d.stage_id
     where d.organization_id = p_org and d.pipeline_id = v_pipeline and d.deleted_at is null
       and d.created_at >= p_from and d.created_at < p_to
       and (p_owner is null or d.owner_id = p_owner)
       -- BRN-02: one branch's deals
       and (p_branch is null or d.branch_id = p_branch)
  ), hist as (
    select a.deal_id, max(s.position) as position
      from public.activities a
      join public.stages s on s.organization_id = a.organization_id and s.kind = 'open'
                          and s.id in (app.safe_uuid(a.metadata ->> 'from_stage_id'), app.safe_uuid(a.metadata ->> 'to_stage_id'))
     where a.organization_id = p_org and a.type = 'stage_change' and a.deal_id in (select id from d)
     group by a.deal_id
  ), reach as (
    select case when d.status = 'won' then 2147483647
                else greatest(case when d.kind = 'open' then d.position else -1 end, coalesce(h.position, -1)) end as position
      from d left join hist h on h.deal_id = d.id
  )
  select coalesce(jsonb_agg(jsonb_build_object(
           'stage_id', s.id, 'name', s.name, 'position', s.position,
           'reached', (select count(*) from reach r where r.position >= s.position))
           order by s.position), '[]'::jsonb)
    into v_stages
    from public.stages s
   where s.organization_id = p_org and s.pipeline_id = v_pipeline and s.kind = 'open';

  select jsonb_build_object(
           'deals', count(*),
           'won', count(*) filter (where d.status = 'won'),
           'lost', count(*) filter (where d.status = 'lost'))
    into v_closed
    from public.deals d
   where d.organization_id = p_org and d.pipeline_id = v_pipeline and d.deleted_at is null
     and d.created_at >= p_from and d.created_at < p_to
     and (p_owner is null or d.owner_id = p_owner)
     -- BRN-02: one branch's deals
     and (p_branch is null or d.branch_id = p_branch);

  return jsonb_build_object('leads', v_leads, 'pipeline_id', v_pipeline, 'stages', v_stages, 'deals', v_closed);
end;
$$;
revoke all on function public.report_funnel(uuid, timestamptz, timestamptz, uuid, uuid, uuid) from public, anon;
grant execute on function public.report_funnel(uuid, timestamptz, timestamptz, uuid, uuid, uuid) to authenticated;

-- 001100's body plus the branch
create or replace function public.report_rep_performance(
  p_org uuid, p_from timestamptz, p_to timestamptz, p_pipeline uuid default null, p_branch uuid default null)
returns jsonb
language sql stable
set search_path = ''
as $$
  select coalesce(jsonb_agg(r order by r.won_amount desc, r.open_count desc), '[]'::jsonb)
    from (
      select d.owner_id,
             count(*) filter (where d.status = 'won' and d.closed_at >= p_from and d.closed_at < p_to) as won,
             coalesce(sum(d.amount_agorot) filter (where d.status = 'won' and d.closed_at >= p_from and d.closed_at < p_to), 0) as won_amount,
             count(*) filter (where d.status = 'lost' and d.closed_at >= p_from and d.closed_at < p_to) as lost,
             count(*) filter (where d.status = 'open') as open_count,
             coalesce(sum(d.amount_agorot) filter (where d.status = 'open'), 0) as open_amount
        from public.deals d
       where d.organization_id = p_org and d.deleted_at is null
         and (p_pipeline is null or d.pipeline_id = p_pipeline)
         -- BRN-02: one branch's deals
         and (p_branch is null or d.branch_id = p_branch)
         and (d.status = 'open' or (d.closed_at >= p_from and d.closed_at < p_to))
       group by d.owner_id
    ) r;
$$;
revoke all on function public.report_rep_performance(uuid, timestamptz, timestamptz, uuid, uuid) from public, anon;
grant execute on function public.report_rep_performance(uuid, timestamptz, timestamptz, uuid, uuid) to authenticated;

-- 001100's body plus the branch
create or replace function public.report_cycle_length(
  p_org uuid, p_from timestamptz, p_to timestamptz, p_pipeline uuid default null, p_owner uuid default null,
  p_branch uuid default null)
returns jsonb
language sql stable
set search_path = ''
as $$
  with won as (
    select extract(epoch from d.closed_at - d.created_at) / 86400 as days,
           (select extract(epoch from d.closed_at - l.created_at) / 86400
              from public.leads l
             where l.organization_id = d.organization_id and l.converted_deal_id = d.id
             limit 1) as days_from_lead
      from public.deals d
     where d.organization_id = p_org and d.deleted_at is null and d.status = 'won'
       and d.closed_at >= p_from and d.closed_at < p_to
       and (p_pipeline is null or d.pipeline_id = p_pipeline)
       and (p_owner is null or d.owner_id = p_owner)
       -- BRN-02: one branch's deals
       and (p_branch is null or d.branch_id = p_branch)
  ), changes as (
    select app.safe_uuid(a.metadata ->> 'from_stage_id') as stage_id, a.occurred_at,
           coalesce(lag(a.occurred_at) over (partition by a.deal_id order by a.occurred_at), d.created_at) as entered_at
      from public.activities a
      join public.deals d on d.organization_id = a.organization_id and d.id = a.deal_id and d.deleted_at is null
     where a.organization_id = p_org and a.type = 'stage_change'
       and (p_pipeline is null or d.pipeline_id = p_pipeline)
       and (p_owner is null or d.owner_id = p_owner)
       -- BRN-02: one branch's deals
       and (p_branch is null or d.branch_id = p_branch)
  )
  select jsonb_build_object(
    'won', (select count(*) from won),
    'avg_days', (select round(avg(days)::numeric, 1) from won),
    'median_days', (select round((percentile_cont(0.5) within group (order by days))::numeric, 1) from won),
    'from_lead', (select count(days_from_lead) from won),
    'avg_days_from_lead', (select round(avg(days_from_lead)::numeric, 1) from won),
    'stages', coalesce((
      select jsonb_agg(r order by r.position) from (
        select s.id as stage_id, s.name, s.position, count(*) as moves,
               round(avg(extract(epoch from c.occurred_at - c.entered_at) / 86400)::numeric, 1) as avg_days
          from changes c
          join public.stages s on s.organization_id = p_org and s.id = c.stage_id and s.kind = 'open'
         where c.occurred_at >= p_from and c.occurred_at < p_to
         group by s.id, s.name, s.position) r), '[]'::jsonb));
$$;
revoke all on function public.report_cycle_length(uuid, timestamptz, timestamptz, uuid, uuid, uuid) from public, anon;
grant execute on function public.report_cycle_length(uuid, timestamptz, timestamptz, uuid, uuid, uuid) to authenticated;


notify pgrst, 'reload schema';
