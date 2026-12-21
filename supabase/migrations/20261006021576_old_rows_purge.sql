-- =============================================================================
-- RVW-218 (weekly review 2026-12-21): the deletes of the old rows' retention
-- =============================================================================
-- Its own small file because it holds deletes (the connector refuses one): the owner pastes it in the SQL Editor after
-- _old_rows_purge_wrappers.sql, whose wrappers (app.run_old_rows_purge, pg_cron crm-old-rows-purge, 03:33 UTC) call these
-- functions once they exist. Each removes at most p_limit rows a run, oldest first, skip locked. The rows hold ids, codes,
-- counts and (only on an emptied forward or an ended setup) no text or address. Safe to run twice.

create or replace function app.recurring_charge_webhook_events_purge_rows(p_limit integer) returns integer
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_n integer;
begin
  with gone as (
    select r.provider, r.event_id from app.recurring_charge_webhook_events r
     where r.created_at < now() - interval '12 months'
     order by r.created_at
     limit greatest(coalesce(p_limit, 0), 0)
     for update of r skip locked
  )
  delete from app.recurring_charge_webhook_events r using gone g where r.provider = g.provider and r.event_id = g.event_id;
  get diagnostics v_n = row_count;
  return v_n;
end;
$$;
revoke all on function app.recurring_charge_webhook_events_purge_rows(integer) from public, anon, authenticated, service_role;

create or replace function app.recurring_billing_notices_purge_rows(p_limit integer) returns integer
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_n integer;
begin
  with gone as (
    select r.billing_id, r.kind, r.on_date from app.recurring_billing_notices r
     where r.sent_at < now() - interval '13 months'
     order by r.sent_at
     limit greatest(coalesce(p_limit, 0), 0)
     for update of r skip locked
  )
  delete from app.recurring_billing_notices r using gone g where r.billing_id = g.billing_id and r.kind = g.kind and r.on_date = g.on_date;
  get diagnostics v_n = row_count;
  return v_n;
end;
$$;
revoke all on function app.recurring_billing_notices_purge_rows(integer) from public, anon, authenticated, service_role;

create or replace function app.automation_webhook_cap_notices_purge_rows(p_limit integer) returns integer
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_n integer;
begin
  with gone as (
    select r.organization_id, r.automation_id, r.day from app.automation_webhook_cap_notices r
     where r.day < (now() - interval '13 months')::date
     order by r.day
     limit greatest(coalesce(p_limit, 0), 0)
     for update of r skip locked
  )
  delete from app.automation_webhook_cap_notices r using gone g where r.organization_id = g.organization_id and r.automation_id = g.automation_id and r.day = g.day;
  get diagnostics v_n = row_count;
  return v_n;
end;
$$;
revoke all on function app.automation_webhook_cap_notices_purge_rows(integer) from public, anon, authenticated, service_role;

create or replace function app.email_reply_forwards_purge_rows(p_limit integer) returns integer
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_n integer;
begin
  with gone as (
    select r.id from app.email_reply_forwards r
     where r.emptied_at is not null and r.created_at < now() - interval '13 months'
     order by r.created_at
     limit greatest(coalesce(p_limit, 0), 0)
     for update of r skip locked
  )
  delete from app.email_reply_forwards r using gone g where r.id = g.id;
  get diagnostics v_n = row_count;
  return v_n;
end;
$$;
revoke all on function app.email_reply_forwards_purge_rows(integer) from public, anon, authenticated, service_role;

create or replace function app.email_reply_forward_days_purge_rows(p_limit integer) returns integer
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_n integer;
begin
  with gone as (
    select r.organization_id, r.day from app.email_reply_forward_days r
     where r.day < (now() - interval '13 months')::date
     order by r.day
     limit greatest(coalesce(p_limit, 0), 0)
     for update of r skip locked
  )
  delete from app.email_reply_forward_days r using gone g where r.organization_id = g.organization_id and r.day = g.day;
  get diagnostics v_n = row_count;
  return v_n;
end;
$$;
revoke all on function app.email_reply_forward_days_purge_rows(integer) from public, anon, authenticated, service_role;

create or replace function app.recurring_charge_setups_purge_rows(p_limit integer) returns integer
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_n integer;
begin
  with gone as (
    select r.id from app.recurring_charge_setups r
     where r.status in ('failed', 'saved')
       and coalesce(r.finished_at, r.created_at) < now() - interval '90 days'
       -- the setup that saved the card in use stays (the token names it)
       and not exists (select 1 from app.recurring_charge_tokens t where t.token_ref = r.id)
     order by coalesce(r.finished_at, r.created_at)
     limit greatest(coalesce(p_limit, 0), 0)
     for update of r skip locked
  )
  delete from app.recurring_charge_setups r using gone g where r.id = g.id;
  get diagnostics v_n = row_count;
  return v_n;
end;
$$;
revoke all on function app.recurring_charge_setups_purge_rows(integer) from public, anon, authenticated, service_role;

