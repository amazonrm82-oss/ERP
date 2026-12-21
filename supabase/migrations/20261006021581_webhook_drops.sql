-- =============================================================================
-- RVW-189 (weekly review 2026-12-11): an outgoing-webhook event of a business that cannot send leaves a trace
-- =============================================================================
-- Until now app.webhook_drain marked every waiting event of a business processed with no delivery, and no trace, when the
-- business could not write (app.org_writable) or lacked plan key api_access at fan-out time (app.webhook_fanout_event answers 0
-- for p_open = false). Lead's choice (recorded in DECISIONS.md): such events are still never sent (a business that cannot
-- write must never send), but they are now COUNTED per business, UTC day and reason (not_writable | no_api_access) in
-- app.webhook_drop_days, and pg_cron 'crm-webhook-drops' writes one app.platform_log line 'webhooks.dropped' per business and
-- ended day, counts only (the WhatsApp / inbound email drop-days pattern).
--
-- The drain itself is NOT changed (app.webhook_drain, app.webhook_fanout_event and the other helpers pinned by md5 in test
-- 456 keep their bodies). The count is taken by a statement-level AFTER UPDATE trigger on app.webhook_events (the drain is the
-- only writer that updates the table): the rows whose processed_at moved from null to a time with no failed_code are grouped
-- by business, and a business that cannot send now (the drain's own rule, read in the same transaction: not writable first,
-- then no api_access) has its events counted. An event the fan-out failed on (failed_code set) is not counted: it already
-- carries its own trace. A failure to count never fails the drain's turn (a warning), except a lock conflict, deadlock or
-- serialization failure, which is raised so the turn waits for the next run as the drain already does.
--
-- Counter rows hold a business id, a UTC day and two counts, nothing of the events. Rows already logged are removed 13 months
-- after their day by app.webhook_drop_days_purge_rows, in its own small file (_webhook_drop_days_purge.sql, pasted by hand,
-- it holds the delete), through app.run_webhook_drop_days_purge(), a no-op until that file is pasted.
-- Safe to run twice.

create table if not exists app.webhook_drop_days (
  organization_id uuid not null references public.organizations (id) on delete cascade,
  day             date not null,
  not_writable    integer not null default 0 check (not_writable >= 0),
  no_api_access   integer not null default 0 check (no_api_access >= 0),
  logged_at       timestamptz,
  primary key (organization_id, day)
);
alter table app.webhook_drop_days enable row level security;
revoke all on app.webhook_drop_days from public, anon, authenticated, service_role;

-- Why a business cannot send webhooks now: 'not_writable', 'no_api_access', or null when it can (the rule of app.webhook_drain's
-- v_open, in the same order). No grants.
create or replace function app.webhook_drop_reason(p_org uuid) returns text
language sql stable security definer
set search_path = ''
as $$
  select case when not coalesce(app.org_writable(p_org), false) then 'not_writable'
              when not coalesce(app.org_has_feature(p_org, 'api_access'), false) then 'no_api_access'
         end
$$;
revoke all on function app.webhook_drop_reason(uuid) from public, anon, authenticated, service_role;

-- The trigger (statement level, transition tables): events just marked processed without a failure, of a business that
-- cannot send, are counted on today's UTC row of that business.
create or replace function app.webhook_events_drop_count() returns trigger
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_row record;
  v_reason text;
begin
  for v_row in
    select n.organization_id, count(*)::integer as k
      from new_events n join old_events o on o.id = n.id
     where o.processed_at is null and n.processed_at is not null and n.failed_code is null
     group by n.organization_id
     order by n.organization_id
  loop
    begin
      v_reason := app.webhook_drop_reason(v_row.organization_id);
      continue when v_reason is null;
      insert into app.webhook_drop_days as d (organization_id, day, not_writable, no_api_access)
      values (v_row.organization_id, (now() at time zone 'UTC')::date,
              case when v_reason = 'not_writable' then v_row.k else 0 end,
              case when v_reason = 'no_api_access' then v_row.k else 0 end)
      on conflict (organization_id, day) do update
        set not_writable = d.not_writable + excluded.not_writable,
            no_api_access = d.no_api_access + excluded.no_api_access;
    exception
      when lock_not_available or deadlock_detected or serialization_failure then
        raise;
      when others then
        raise warning 'webhook drop count of % not kept: %', v_row.organization_id, sqlstate;
    end;
  end loop;
  return null;
end;
$$;
revoke all on function app.webhook_events_drop_count() from public, anon, authenticated, service_role;

create or replace trigger webhook_events_drop_count
  after update on app.webhook_events
  referencing old table as old_events new table as new_events
  for each statement execute function app.webhook_events_drop_count();

-- one line per business and ended UTC day, counts only; safe to run twice (logged_at)
create or replace function app.flush_webhook_drops() returns integer
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_n integer;
begin
  with taken as (
    select d.organization_id, d.day from app.webhook_drop_days d
     where d.logged_at is null and d.day < (now() at time zone 'UTC')::date
     order by d.day, d.organization_id
     limit 5000
     for update skip locked
  ), marked as (
    update app.webhook_drop_days d set logged_at = now()
      from taken t
     where d.organization_id = t.organization_id and d.day = t.day
    returning d.organization_id, d.day, d.not_writable, d.no_api_access
  ), logged as (
    insert into app.platform_log (actor_id, action, organization_id, details)
    select null, 'webhooks.dropped', m.organization_id,
           jsonb_build_object('day', m.day, 'not_writable', m.not_writable, 'no_api_access', m.no_api_access,
                              'total', m.not_writable + m.no_api_access)
      from marked m
    returning 1
  )
  select count(*) into v_n from logged;
  return v_n;
end;
$$;
revoke all on function app.flush_webhook_drops() from public, anon, authenticated, service_role;

-- the counters' retention: a no-op until the pasted _webhook_drop_days_purge.sql defines app.webhook_drop_days_purge_rows
create or replace function app.run_webhook_drop_days_purge() returns integer
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_n integer := 0;
begin
  if to_regprocedure('app.webhook_drop_days_purge_rows(integer)') is null then
    return 0;
  end if;
  execute 'select app.webhook_drop_days_purge_rows($1)' into v_n using 20000;
  return coalesce(v_n, 0);
end;
$$;
revoke all on function app.run_webhook_drop_days_purge() from public, anon, authenticated, service_role;

-- pg_cron 'crm-webhook-drops': the log lines first, then the retention in its own block, so a failing retention never undoes
-- the night's lines
create or replace function app.run_webhook_drops_nightly() returns integer
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_n integer;
begin
  v_n := app.flush_webhook_drops();
  begin
    v_n := v_n + app.run_webhook_drop_days_purge();
  exception when others then
    raise warning 'webhook drop counters retention failed: %', sqlstate;
  end;
  return v_n;
end;
$$;
revoke all on function app.run_webhook_drops_nightly() from public, anon, authenticated, service_role;

do $$
begin
  if exists (select 1 from pg_extension where extname = 'pg_cron') then
    perform cron.schedule('crm-webhook-drops', '58 0 * * *', 'select app.run_webhook_drops_nightly();');
  end if;
end;
$$;
