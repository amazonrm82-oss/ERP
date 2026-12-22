-- =============================================================================
-- RVW-154 (ב): ended automation waits are removed 13 months after they ended
-- =============================================================================
-- AUT-11's waits (app.automation_waits, 021420) were never removed: a wait is only marked ended (ended_at, end_reason). Their
-- removal lives in its own small file (_automation_waits_purge_rows.sql, pasted by hand by the owner: the connector refuses a
-- delete). This file deletes nothing. It adds:
--   * a partial index on ended_at of ended waits, so the nightly removal reads the oldest ended waits without a table scan;
--   * app.run_automation_waits_purge(), a no-op until the pasted app.automation_waits_purge_rows(integer) exists;
--   * one more block in app.run_old_rows_purge() (021575's body plus that block, each in its own exception block), so the waits
--     are removed by the existing pg_cron crm-old-rows-purge (03:33 UTC) and no new cron start is added (test 438's bounds).
-- Nothing points at a wait (a wait points at its rule, its run and, for an AI step, at app.ai_step_jobs; the AI step purge of
-- 021551 spares a step row while any wait names it, so removing an ended wait only frees that row for a later night). An open wait
-- is never removed, nor one whose run still reads 'waiting'.
-- No statement starts with drop; safe to run twice.

create index if not exists automation_waits_ended_idx on app.automation_waits (ended_at) where ended_at is not null;

create or replace function app.run_automation_waits_purge() returns integer
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_n integer := 0;
begin
  if to_regprocedure('app.automation_waits_purge_rows(integer)') is null then
    return 0;
  end if;
  execute 'select app.automation_waits_purge_rows($1)' into v_n using 20000;
  return coalesce(v_n, 0);
end;
$$;
revoke all on function app.run_automation_waits_purge() from public, anon, authenticated, service_role;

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
  return v_n;
end;
$$;
revoke all on function app.run_old_rows_purge() from public, anon, authenticated, service_role;
