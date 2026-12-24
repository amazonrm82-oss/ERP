-- =============================================================================
-- Retention (completions of waves 1-4, item 23; owner (826) ב, RVW-130 א): payment link webhook events and ended refund requests
-- are kept 7 years, then removed
-- =============================================================================
-- LNK-04's app.payment_webhook_events (one row per provider event: ids, a link status and an outcome code) and LNK-07's
-- app.payment_link_refund_requests (ids, an amount, codes and, until a privacy erasure empties it, the requester's note) were never
-- removed. Owner (826) ב: 7 years, like accounting documents; then removed through a hand-pasted file. The deletes live in their own
-- small file (_payment_webhook_retention_rows.sql, pasted by hand by the owner: the connector refuses a delete). This file deletes
-- nothing. It adds:
--   * an index on app.payment_webhook_events (received_at) and a partial index on app.payment_link_refund_requests (created_at, id) of
--     ENDED requests (refunded, failed, released), so the nightly removal walks the oldest rows without a table scan. A request ends
--     at coalesce(closed_at, finished_at, created_at), never before it was made, so walking by created_at below the cutoff and
--     judging the end time finds every request due;
--   * app.run_payment_webhook_events_purge() and app.run_payment_link_refund_requests_purge(), each a no-op until its pasted function
--     exists (to_regprocedure), and two more blocks in app.run_old_rows_purge() (021620's body plus those blocks, each in its own
--     exception block), so both run from the existing pg_cron crm-old-rows-purge (03:33 UTC) and no new cron start is added
--     (test 438's bounds).
-- What the pasted functions keep:
--   * webhook events: nothing references a row (the primary key is the provider's event id; payment_id and link_id are kept
--     values, not referenced by any other row); a row is only read to take a provider event once, and no provider re-sends an
--     event 7 years later. Removed 7 years after received_at.
--   * refund requests: a pending or unrecorded request is never removed (it still holds money back in PAY-08's cap and waits for a
--     person to check at the provider). An ended one is removed 7 years after it ended, EXCEPT a request whose refund_id names a
--     public.payment_refunds row that is still active: PAY-08's app.payment_refunds_check reads the request to refuse cancelling a
--     refund the provider made (hint refund:provider_made), so that request stays while the refund is active (and goes with the
--     payment's cascade). Its job id (app.jobs) is a plain value; removing the request lets the queue's own purge take that job.
-- No statement starts with drop; safe to run twice.

create index if not exists payment_webhook_events_received_idx on app.payment_webhook_events (received_at);
create index if not exists payment_link_refund_requests_ended_idx on app.payment_link_refund_requests (created_at, id)
  where status in ('refunded', 'failed', 'released');

create or replace function app.run_payment_webhook_events_purge() returns integer
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_n integer := 0;
begin
  if to_regprocedure('app.payment_webhook_events_purge_rows(integer)') is null then
    return 0;
  end if;
  execute 'select app.payment_webhook_events_purge_rows($1)' into v_n using 20000;
  return coalesce(v_n, 0);
end;
$$;
revoke all on function app.run_payment_webhook_events_purge() from public, anon, authenticated, service_role;

create or replace function app.run_payment_link_refund_requests_purge() returns integer
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_n integer := 0;
begin
  if to_regprocedure('app.payment_link_refund_requests_purge_rows(integer)') is null then
    return 0;
  end if;
  execute 'select app.payment_link_refund_requests_purge_rows($1)' into v_n using 20000;
  return coalesce(v_n, 0);
end;
$$;
revoke all on function app.run_payment_link_refund_requests_purge() from public, anon, authenticated, service_role;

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
    v_n := v_n + app.run_jobs_purge();
  exception when others then
    raise warning 'old rows purge of jobs failed: %', sqlstate;
  end;
  begin
    v_n := v_n + app.run_privacy_request_notice_days_purge();
  exception when others then
    raise warning 'old rows purge of privacy_request_notice_days failed: %', sqlstate;
  end;
  return v_n;
end;
$$;
revoke all on function app.run_old_rows_purge() from public, anon, authenticated, service_role;
