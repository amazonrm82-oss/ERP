-- =============================================================================
-- RVW-218 (weekly review 2026-12-21): retention of rows that were never removed
-- =============================================================================
-- Six schema-app tables kept every row for ever. Their removal lives in its own small file
-- (_old_rows_purge.sql, pasted by hand by the owner: the connector refuses a delete); this file adds, without deleting
-- anything, one wrapper per table (app.run_<table>_purge(), a no-op until the pasted app.<table>_purge_rows(integer) exists)
-- and app.run_old_rows_purge(), which calls each in its own exception block (a failing purge is a warning, never stops the
-- others), run by pg_cron crm-old-rows-purge (03:33 UTC, a minute with room in test 438's bound). What is removed:
--   app.recurring_charge_webhook_events: SUB-06's provider events (ids and codes), 12 months after they arrived.
--   app.recurring_billing_notices: SUB-09's once-a-day notice marks, 13 months after they were sent.
--   app.automation_webhook_cap_notices: AUT-09's once-a-day cap notice marks, 13 months after their day.
--   app.email_reply_forwards: EML-04's forward rows already emptied, 13 months after they were made.
--   app.email_reply_forward_days: EML-04's drop counters, 13 months after their day.
--   app.recurring_charge_setups: SUB-07's ended card-page requests, 90 days after they ended.
--   app.recurring_charge_setups: a setup that holds a saved card (recurring_charge_tokens.token_ref names it) is never
--   removed; one still pending or page_ready is ended first by app.recurring_charge_setups_expire (RVW-216), which also
--   empties its address.
-- No statement starts with drop; nothing is deleted here; safe to run twice.

create or replace function app.run_recurring_charge_webhook_events_purge() returns integer
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_n integer := 0;
begin
  if to_regprocedure('app.recurring_charge_webhook_events_purge_rows(integer)') is null then
    return 0;
  end if;
  execute 'select app.recurring_charge_webhook_events_purge_rows($1)' into v_n using 20000;
  return coalesce(v_n, 0);
end;
$$;
revoke all on function app.run_recurring_charge_webhook_events_purge() from public, anon, authenticated, service_role;

create or replace function app.run_recurring_billing_notices_purge() returns integer
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_n integer := 0;
begin
  if to_regprocedure('app.recurring_billing_notices_purge_rows(integer)') is null then
    return 0;
  end if;
  execute 'select app.recurring_billing_notices_purge_rows($1)' into v_n using 20000;
  return coalesce(v_n, 0);
end;
$$;
revoke all on function app.run_recurring_billing_notices_purge() from public, anon, authenticated, service_role;

create or replace function app.run_automation_webhook_cap_notices_purge() returns integer
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_n integer := 0;
begin
  if to_regprocedure('app.automation_webhook_cap_notices_purge_rows(integer)') is null then
    return 0;
  end if;
  execute 'select app.automation_webhook_cap_notices_purge_rows($1)' into v_n using 20000;
  return coalesce(v_n, 0);
end;
$$;
revoke all on function app.run_automation_webhook_cap_notices_purge() from public, anon, authenticated, service_role;

create or replace function app.run_email_reply_forwards_purge() returns integer
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_n integer := 0;
begin
  if to_regprocedure('app.email_reply_forwards_purge_rows(integer)') is null then
    return 0;
  end if;
  execute 'select app.email_reply_forwards_purge_rows($1)' into v_n using 20000;
  return coalesce(v_n, 0);
end;
$$;
revoke all on function app.run_email_reply_forwards_purge() from public, anon, authenticated, service_role;

create or replace function app.run_email_reply_forward_days_purge() returns integer
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_n integer := 0;
begin
  if to_regprocedure('app.email_reply_forward_days_purge_rows(integer)') is null then
    return 0;
  end if;
  execute 'select app.email_reply_forward_days_purge_rows($1)' into v_n using 20000;
  return coalesce(v_n, 0);
end;
$$;
revoke all on function app.run_email_reply_forward_days_purge() from public, anon, authenticated, service_role;

create or replace function app.run_recurring_charge_setups_purge() returns integer
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_n integer := 0;
begin
  if to_regprocedure('app.recurring_charge_setups_purge_rows(integer)') is null then
    return 0;
  end if;
  execute 'select app.recurring_charge_setups_purge_rows($1)' into v_n using 20000;
  return coalesce(v_n, 0);
end;
$$;
revoke all on function app.run_recurring_charge_setups_purge() from public, anon, authenticated, service_role;

create or replace function app.run_old_rows_purge() returns integer
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_n integer := 0;
begin
  begin
    v_n := v_n + app.run_recurring_charge_webhook_events_purge();
  exception when others then
    raise warning 'old rows purge of recurring_charge_webhook_events failed: %', sqlstate;
  end;
  begin
    v_n := v_n + app.run_recurring_billing_notices_purge();
  exception when others then
    raise warning 'old rows purge of recurring_billing_notices failed: %', sqlstate;
  end;
  begin
    v_n := v_n + app.run_automation_webhook_cap_notices_purge();
  exception when others then
    raise warning 'old rows purge of automation_webhook_cap_notices failed: %', sqlstate;
  end;
  begin
    v_n := v_n + app.run_email_reply_forwards_purge();
  exception when others then
    raise warning 'old rows purge of email_reply_forwards failed: %', sqlstate;
  end;
  begin
    v_n := v_n + app.run_email_reply_forward_days_purge();
  exception when others then
    raise warning 'old rows purge of email_reply_forward_days failed: %', sqlstate;
  end;
  begin
    v_n := v_n + app.run_recurring_charge_setups_purge();
  exception when others then
    raise warning 'old rows purge of recurring_charge_setups failed: %', sqlstate;
  end;
  return v_n;
end;
$$;
revoke all on function app.run_old_rows_purge() from public, anon, authenticated, service_role;

do $$
begin
  if exists (select 1 from pg_extension where extname = 'pg_cron') then
    perform cron.schedule('crm-old-rows-purge', '33 3 * * *', 'select app.run_old_rows_purge();');
  end if;
end;
$$;
