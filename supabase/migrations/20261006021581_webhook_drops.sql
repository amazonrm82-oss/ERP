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
-- carries its own trace. The count has NO exception block of its own: it runs in the drain turn's subtransaction, so the run's
-- subtransactions stay within the 64-entry cache the drain counts on (review). A lock conflict, deadlock or serialization
-- failure propagates and the turn waits for the next run; any other failure makes the drain redo the turn event by event, each
-- event in its own block (marked with failed_code if it fails again), so nothing is lost silently.
-- Accepted (review, low): the reason is read when the UPDATE statement runs (a fresh snapshot), so a status or plan change
-- committed during a turn can miscount that turn's events; and events the drain would not have sent anyway (a destination
-- switched off meanwhile, an undo_import delete) are counted as drops while the business cannot send (a slight overcount, the
-- safe side).
--
-- Owner (816) ג (21 December 2026): besides the platform log, the owners and admins see it. The webhooks settings page shows
-- "N אירועים לא נשלחו ב-7 הימים האחרונים" per reason, counts only, through public.webhook_drop_summary (definer,
-- authenticated; owners/admins by app.is_admin, a read-only business too; {allowed:false} otherwise). And one `system` bell
-- notice to the active owners and admins, counts only, when a business first has an event dropped, and again only after the
-- business could send again and then drops again (never daily): one episode row per business in app.webhook_drop_episodes
-- (closed_at null = open). The episode opens in the counting trigger (a drop with no open episode: open it, notified_at
-- null; an open episode with another reason only takes the new reason). The notice is NOT sent in the trigger:
-- app.webhook_drop_notices sends it for open, untold episodes and stamps notified_at, called by app.run_webhooks (pg_cron
-- 'crm-webhooks') right after the drain in its own block, so the first notice goes out in the same run that counted the first
-- drop, and a failing notice never touches the drain's counts. (A new every-5-minutes job was not possible: every minute of
-- the day is already at test 438's bound.) The episode closes in two cheap, deterministic places: the same trigger, when a
-- drain statement marks events of a business that can send now (one primary-key update), and the nightly job, for open
-- episodes whose business can send now (rows taken in business order, skip locked, its own block; also a business whose
-- destinations write no events any more). The events themselves are never kept for a later send.
-- Redefined here: app.run_webhooks (021456's drain call plus the notices step; test 456's pin updated).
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

-- Owner (816) ג: the open bell episode of a business (one row; closed_at null = open). Server only.
create table if not exists app.webhook_drop_episodes (
  organization_id uuid primary key references public.organizations (id) on delete cascade,
  reason          text not null check (reason in ('not_writable', 'no_api_access')),
  started_at      timestamptz not null default now(),
  notified_at     timestamptz,
  closed_at       timestamptz
);
alter table app.webhook_drop_episodes enable row level security;
revoke all on app.webhook_drop_episodes from public, anon, authenticated, service_role;

-- Owner (816) ג: opens the business's episode when none is open (notified_at null: the notice is sent by
-- app.webhook_drop_notices from app.run_webhooks right after the drain, never here, so a failing notice can never turn
-- counted drops into failed events). An open episode whose reason changed takes the new reason, with no new notice.
-- No exception block (the drain's subtransaction budget).
create or replace function app.webhook_drop_episode_open(p_org uuid, p_reason text) returns void
language plpgsql volatile security definer
set search_path = ''
as $$
begin
  insert into app.webhook_drop_episodes as e (organization_id, reason, started_at, notified_at, closed_at)
  values (p_org, p_reason, now(), null, null)
  on conflict (organization_id) do update
    set reason = excluded.reason,
        started_at = case when e.closed_at is null then e.started_at else excluded.started_at end,
        notified_at = case when e.closed_at is null then e.notified_at else null end,
        closed_at = null
    where e.closed_at is not null or e.reason <> excluded.reason;
end;
$$;
revoke all on function app.webhook_drop_episode_open(uuid, text) from public, anon, authenticated, service_role;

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
-- cannot send, are counted on today's UTC row of that business, and its bell episode opens (816 ג); a business that can send
-- now has its episode closed.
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
    v_reason := app.webhook_drop_reason(v_row.organization_id);
    if v_reason is null then
      -- (816) ג: the business can send again, so its episode (if any) ends
      update app.webhook_drop_episodes e set closed_at = now()
       where e.organization_id = v_row.organization_id and e.closed_at is null;
      continue;
    end if;
    insert into app.webhook_drop_days as d (organization_id, day, not_writable, no_api_access)
    values (v_row.organization_id, (now() at time zone 'UTC')::date,
            case when v_reason = 'not_writable' then v_row.k else 0 end,
            case when v_reason = 'no_api_access' then v_row.k else 0 end)
    on conflict (organization_id, day) do update
      set not_writable = d.not_writable + excluded.not_writable,
          no_api_access = d.no_api_access + excluded.no_api_access;
    perform app.webhook_drop_episode_open(v_row.organization_id, v_reason);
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
  -- (816) ג: an open episode of a business that can send now ends (also when its destinations write no events any more);
  -- rows locked in business order, skip locked (the drain's order), in its own block so a failure never undoes the flush
  begin
    with t as (
      select e.organization_id from app.webhook_drop_episodes e
       where e.closed_at is null
       order by e.organization_id
       for update skip locked
    )
    update app.webhook_drop_episodes e set closed_at = now()
      from t
     where e.organization_id = t.organization_id and app.webhook_drop_reason(t.organization_id) is null;
  exception when others then
    raise warning 'webhook drop episodes not closed: %', sqlstate;
  end;
  begin
    v_n := v_n + app.run_webhook_drop_days_purge();
  exception when others then
    raise warning 'webhook drop counters retention failed: %', sqlstate;
  end;
  return v_n;
end;
$$;
revoke all on function app.run_webhook_drops_nightly() from public, anon, authenticated, service_role;

-- Owner (816) ג: the bell notice of each open episode not told yet: one `system` notice to the business's active owners and
-- admins, counts only (no event data; the link opens the webhooks settings page), then notified_at is stamped. Episodes are
-- taken in business order, skip locked, at most p_limit a call, each business in its own block (a failure only warns and
-- leaves that episode untold for the next pass). Runs from app.run_webhooks right after the drain, in its own
-- block, so the first notice goes out in the same run that counted the first drop (pg_cron 'crm-webhooks', 30 minutes an
-- hour, at most 6 apart; every minute of the day is at test 438's bound, so no new job was added).
create or replace function app.webhook_drop_notices(p_limit integer default 200) returns integer
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_ep record;
  v_n integer := 0;
begin
  for v_ep in
    select e.organization_id, e.reason from app.webhook_drop_episodes e
     where e.closed_at is null and e.notified_at is null
     order by e.organization_id
     limit least(greatest(coalesce(p_limit, 200), 1), 1000)
     for update skip locked
  loop
    -- each business in its own block: one business's lasting failure never holds back everyone else's notices
    begin
      insert into public.notifications (organization_id, user_id, type, title, body, entity_type, entity_id)
      select v_ep.organization_id, m.user_id, 'system', 'אירועי webhook לא נשלחים',
             case when v_ep.reason = 'not_writable'
                  then 'העסק לא יכול לכתוב כרגע, ולכן אירועים לא נשלחים לכתובות ה-webhook ולא יישלחו גם אחר כך. הספירה בהגדרות > Webhooks.'
                  else 'ה-API וה-webhooks היוצאים אינם כלולים בחבילה, ולכן אירועים לא נשלחים לכתובות ה-webhook ולא יישלחו גם אחר כך. הספירה בהגדרות > Webhooks.'
             end,
             'webhook', v_ep.organization_id
        from public.memberships m
       where m.organization_id = v_ep.organization_id and m.status = 'active' and m.role in ('owner', 'admin');
      update app.webhook_drop_episodes e set notified_at = now() where e.organization_id = v_ep.organization_id;
      v_n := v_n + 1;
    exception when others then
      raise warning 'webhook drop notice of % not sent: %', v_ep.organization_id, sqlstate;
    end;
  end loop;
  return v_n;
end;
$$;
revoke all on function app.webhook_drop_notices(integer) from public, anon, authenticated, service_role;

-- The pass of pg_cron 'crm-webhooks' (last redefined here; 021456's body plus the notices step): the fan-out within a 10
-- second budget, then (816) ג's notices in their own block, so a failing notice never undoes the fan-out.
create or replace function app.run_webhooks() returns integer
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_n integer;
begin
  v_n := app.webhook_drain(10000, 500);
  begin
    perform app.webhook_drop_notices(200);
  exception when others then
    raise warning 'webhook drop notices not sent: %', sqlstate;
  end;
  return v_n;
end;
$$;
revoke all on function app.run_webhooks() from public, anon, authenticated, service_role;

-- Owner (816) ג: the webhooks settings page's line. Owners and admins (app.is_admin; a read-only business too), counts only:
-- the events counted per reason over the last 7 UTC days (today and the 6 before it).
create or replace function public.webhook_drop_summary(p_org uuid) returns jsonb
language plpgsql stable security definer
set search_path = ''
as $$
declare
  v_not_writable bigint;
  v_no_api bigint;
begin
  if p_org is null or not coalesce(app.is_admin(p_org), false) then
    return jsonb_build_object('allowed', false);
  end if;
  select coalesce(sum(d.not_writable), 0), coalesce(sum(d.no_api_access), 0) into v_not_writable, v_no_api
    from app.webhook_drop_days d
   where d.organization_id = p_org and d.day >= (now() at time zone 'UTC')::date - 6;
  return jsonb_build_object('allowed', true, 'days', 7, 'not_writable', v_not_writable, 'no_api_access', v_no_api);
end;
$$;
revoke all on function public.webhook_drop_summary(uuid) from public, anon;
grant execute on function public.webhook_drop_summary(uuid) to authenticated;

do $$
begin
  if exists (select 1 from pg_extension where extname = 'pg_cron') then
    perform cron.schedule('crm-webhook-drops', '58 0 * * *', 'select app.run_webhook_drops_nightly();');
  end if;
end;
$$;
