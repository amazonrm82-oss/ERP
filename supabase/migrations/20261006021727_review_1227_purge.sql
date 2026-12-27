-- =============================================================================
-- RVW-252 (weekly review of 27 December 2026): the deletes of three schema-app tables, 13 months on
-- =============================================================================
-- Its own small file because it holds deletes (the connector refuses one): the owner pastes it in the SQL Editor after
-- _review_1227_retention.sql, whose wrappers (from app.run_old_rows_purge, pg_cron crm-old-rows-purge, 03:33 UTC) call these
-- once they exist. Each removes at most min(p_limit, 20,000) rows a run, oldest first, skip locked:
-- * app.nps_reminder_months_purge_rows: month markers whose month began more than 13 months ago (the reminder of an older
--   month is never sent again: app.send_nps_reminders works on the current month only);
-- * app.ticket_escalation_failures_purge_rows: failure counts whose UTC day is more than 13 months ago (the escalation job
--   reads only today's count);
-- * app.platform_sending_holds_purge_rows: holds the platform released (held false) more than 13 months ago (released_at,
--   else the last change); a live hold is never removed, and a new hold inserts the row again.
-- Nothing refers to these rows, and none holds an audit entry. Safe to run twice.

create or replace function app.nps_reminder_months_purge_rows(p_limit integer) returns integer
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_n integer;
begin
  with gone as (
    select r.organization_id, r.month from app.nps_reminder_months r
     where r.month < (now() - interval '13 months')::date
     order by r.month
     limit least(greatest(coalesce(p_limit, 0), 0), 20000)
     for update skip locked
  )
  delete from app.nps_reminder_months r using gone g
   where r.organization_id = g.organization_id and r.month = g.month;
  get diagnostics v_n = row_count;
  return v_n;
end;
$$;
revoke all on function app.nps_reminder_months_purge_rows(integer) from public, anon, authenticated, service_role;

create or replace function app.ticket_escalation_failures_purge_rows(p_limit integer) returns integer
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_n integer;
begin
  with gone as (
    select f.ticket_id from app.ticket_escalation_failures f
     where f.day < (now() - interval '13 months')::date
     order by f.day
     limit least(greatest(coalesce(p_limit, 0), 0), 20000)
     for update skip locked
  )
  delete from app.ticket_escalation_failures f using gone g where f.ticket_id = g.ticket_id;
  get diagnostics v_n = row_count;
  return v_n;
end;
$$;
revoke all on function app.ticket_escalation_failures_purge_rows(integer) from public, anon, authenticated, service_role;

create or replace function app.platform_sending_holds_purge_rows(p_limit integer) returns integer
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_n integer;
begin
  with gone as (
    select h.organization_id from app.platform_sending_holds h
     where not h.held and coalesce(h.released_at, h.changed_at) < now() - interval '13 months'
     order by coalesce(h.released_at, h.changed_at)
     limit least(greatest(coalesce(p_limit, 0), 0), 20000)
     for update skip locked
  )
  delete from app.platform_sending_holds h using gone g where h.organization_id = g.organization_id and not h.held;
  get diagnostics v_n = row_count;
  return v_n;
end;
$$;
revoke all on function app.platform_sending_holds_purge_rows(integer) from public, anon, authenticated, service_role;
