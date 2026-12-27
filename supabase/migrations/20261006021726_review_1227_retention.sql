-- =============================================================================
-- RVW-252 (weekly review of 27 December 2026): retention for three schema-app tables
-- =============================================================================
-- The pattern of RVW-234: a wrapper per table, called from app.run_old_rows_purge (pg_cron crm-old-rows-purge, 03:33 UTC,
-- each in its own block), which calls the hand-pasted delete of _review_1227_purge.sql once it exists (a no-op until then):
-- * app.nps_reminder_months: a business's month marker of the NPS reminder, removed 13 months after its month;
-- * app.ticket_escalation_failures: a ticket's failure count of a UTC day, removed 13 months after its day;
-- * app.platform_sending_holds: a hold the platform released (held false), removed 13 months after the release (or its last
--   change); a live hold is never removed, and a new hold makes the row again.
-- app.run_old_rows_purge is 021648's body plus the three blocks.
-- No statement starts with drop, no row is deleted; every statement is safe to run twice.

create or replace function app.run_nps_reminder_months_purge() returns integer
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_n integer := 0;
begin
  if to_regprocedure('app.nps_reminder_months_purge_rows(integer)') is null then
    return 0;
  end if;
  execute 'select app.nps_reminder_months_purge_rows($1)' into v_n using 20000;
  return coalesce(v_n, 0);
end;
$$;
revoke all on function app.run_nps_reminder_months_purge() from public, anon, authenticated, service_role;

create or replace function app.run_ticket_escalation_failures_purge() returns integer
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_n integer := 0;
begin
  if to_regprocedure('app.ticket_escalation_failures_purge_rows(integer)') is null then
    return 0;
  end if;
  execute 'select app.ticket_escalation_failures_purge_rows($1)' into v_n using 20000;
  return coalesce(v_n, 0);
end;
$$;
revoke all on function app.run_ticket_escalation_failures_purge() from public, anon, authenticated, service_role;

create or replace function app.run_platform_sending_holds_purge() returns integer
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_n integer := 0;
begin
  if to_regprocedure('app.platform_sending_holds_purge_rows(integer)') is null then
    return 0;
  end if;
  execute 'select app.platform_sending_holds_purge_rows($1)' into v_n using 20000;
  return coalesce(v_n, 0);
end;
$$;
revoke all on function app.run_platform_sending_holds_purge() from public, anon, authenticated, service_role;

-- 021648's body plus the three blocks (RVW-252)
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
  begin
    v_n := v_n + app.run_automation_waits_purge();
  exception when others then
    raise warning 'old rows purge of automation_waits failed: %', sqlstate;
  end;
  -- the refund requests before the jobs, so a job a removed request named can go the same night
  begin
    v_n := v_n + app.run_payment_link_refund_requests_purge();
  exception when others then
    raise warning 'old rows purge of payment_link_refund_requests failed: %', sqlstate;
  end;
  begin
    v_n := v_n + app.run_payment_webhook_events_purge();
  exception when others then
    raise warning 'old rows purge of payment_webhook_events failed: %', sqlstate;
  end;
  begin
    v_n := v_n + app.run_billing_webhook_events_purge();
  exception when others then
    raise warning 'old rows purge of billing_webhook_events failed: %', sqlstate;
  end;
  begin
    v_n := v_n + app.run_jobs_purge();
  exception when others then
    raise warning 'old rows purge of jobs failed: %', sqlstate;
  end;
  begin
    v_n := v_n + app.run_privacy_request_notice_days_purge();
  exception when others then
    raise warning 'old rows purge of privacy_request_notice_days failed: %', sqlstate;
  end;
  begin
    v_n := v_n + app.run_accountant_access_purge();
  exception when others then
    raise warning 'old rows purge of accountant_access failed: %', sqlstate;
  end;
  -- RVW-252 (021726): three more schema-app tables
  begin
    v_n := v_n + app.run_nps_reminder_months_purge();
  exception when others then
    raise warning 'old rows purge of nps_reminder_months failed: %', sqlstate;
  end;
  begin
    v_n := v_n + app.run_ticket_escalation_failures_purge();
  exception when others then
    raise warning 'old rows purge of ticket_escalation_failures failed: %', sqlstate;
  end;
  begin
    v_n := v_n + app.run_platform_sending_holds_purge();
  exception when others then
    raise warning 'old rows purge of platform_sending_holds failed: %', sqlstate;
  end;
  return v_n;
end;
$$;
revoke all on function app.run_old_rows_purge() from public, anon, authenticated, service_role;
