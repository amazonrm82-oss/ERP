-- =============================================================================
-- Weekly review of 29 December 2026: RVW-259 (retention for three schema-app tables that grew without a delete)
-- =============================================================================
-- RVW-234's pattern: a wrapper per table, called from app.run_old_rows_purge (pg_cron crm-old-rows-purge, 03:33 UTC, each in
-- its own block), which calls the hand-pasted delete of _review_1229_purge_paste.sql once it exists (a no-op until then):
-- * app.whatsapp_auto_replies (WA-07): one row per record and business day, removed 13 months after its day (the lead's choice
--   recorded with answer (1039)); its job_id no longer holds the message.send job back from the jobs purge once the row goes;
-- * app.agency_reports (CHN-02): a snapshot removed 13 months after it ended: a discarded one after its discard, an approved
--   one after its link's expiry or revoke (whichever came first), a draft after its creation; its view counters go with it
--   (on delete cascade); its audit entries stay (the month only);
-- * app.nps_requests (RET-03): a sent survey removed 13 months after it ended (answered, else its expiry); its view counters go
--   with it (on delete cascade); the score itself (public.nps_responses) stays.
-- app.run_old_rows_purge is 021726's body plus the three blocks (the auto replies' before the jobs' block).
-- No statement starts with drop, no row is deleted; every statement is safe to run twice.

create or replace function app.run_whatsapp_auto_replies_purge() returns integer
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_n integer := 0;
begin
  if to_regprocedure('app.whatsapp_auto_replies_purge_rows(integer)') is null then
    return 0;
  end if;
  execute 'select app.whatsapp_auto_replies_purge_rows($1)' into v_n using 20000;
  return coalesce(v_n, 0);
end;
$$;
revoke all on function app.run_whatsapp_auto_replies_purge() from public, anon, authenticated, service_role;

create or replace function app.run_agency_reports_purge() returns integer
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_n integer := 0;
begin
  if to_regprocedure('app.agency_reports_purge_rows(integer)') is null then
    return 0;
  end if;
  execute 'select app.agency_reports_purge_rows($1)' into v_n using 20000;
  return coalesce(v_n, 0);
end;
$$;
revoke all on function app.run_agency_reports_purge() from public, anon, authenticated, service_role;

create or replace function app.run_nps_requests_purge() returns integer
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_n integer := 0;
begin
  if to_regprocedure('app.nps_requests_purge_rows(integer)') is null then
    return 0;
  end if;
  execute 'select app.nps_requests_purge_rows($1)' into v_n using 20000;
  return coalesce(v_n, 0);
end;
$$;
revoke all on function app.run_nps_requests_purge() from public, anon, authenticated, service_role;

-- 021726's body plus the three blocks (RVW-259)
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
  -- RVW-259: the auto replies before the jobs, so a job a removed reply named can go the same night
  begin
    v_n := v_n + app.run_whatsapp_auto_replies_purge();
  exception when others then
    raise warning 'old rows purge of whatsapp_auto_replies failed: %', sqlstate;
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
  -- RVW-259 (review_1229_retention): three more schema-app tables
  begin
    v_n := v_n + app.run_agency_reports_purge();
  exception when others then
    raise warning 'old rows purge of agency_reports failed: %', sqlstate;
  end;
  begin
    v_n := v_n + app.run_nps_requests_purge();
  exception when others then
    raise warning 'old rows purge of nps_requests failed: %', sqlstate;
  end;
  return v_n;
end;
$$;
revoke all on function app.run_old_rows_purge() from public, anon, authenticated, service_role;
