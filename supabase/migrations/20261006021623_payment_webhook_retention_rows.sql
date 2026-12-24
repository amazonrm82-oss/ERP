-- =============================================================================
-- Retention (completions of waves 1-4, item 23; owner (826) ב, (850) ב, (851) ב, (852) ב): the deletes of payment webhook events
-- and ended refund requests, 7 years after the event, at most 1,000 rows a table a run
-- =============================================================================
-- Its own small file because it holds deletes (the connector refuses one): the owner pastes it in the SQL Editor after
-- _payment_webhook_retention.sql, whose wrappers (app.run_old_rows_purge, pg_cron crm-old-rows-purge, 03:33 UTC) call these
-- functions once they exist. Each removes at most min(p_limit, 1,000) rows a run, oldest first, skip locked. Safe to run twice.
--   * app.payment_webhook_events_purge_rows(p_limit): LNK-04 events received more than 7 years ago;
--   * app.billing_webhook_events_purge_rows(p_limit): BIL-04 events received more than 7 years ago (owner (852) ב);
--   * app.recurring_charge_webhook_events_purge_rows(p_limit): SUB-06 events, 7 years after they arrived (owner (851) ב; it
--     replaces 021576's pasted body, 12 months; only the window and the 1,000 cap changed);
--   * app.payment_link_refund_requests_purge_rows(p_limit): requests that ENDED (refunded, failed, released) more than 7 years ago,
--     never a pending or unrecorded one, and never one whose refund_id names a still-active public.payment_refunds row WITHOUT the
--     provider's mark (PAY-08's refund:provider_made guard reads the request for such an older refund; a marked refund keeps the
--     guard on its own, owner (850) ב). The payment row is taken first (every refund path's lock order), no key update, skip locked.
-- No other row refers to a webhook event or a refund request, so nothing else is kept back.

create or replace function app.payment_webhook_events_purge_rows(p_limit integer) returns integer
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_n integer;
begin
  with gone as (
    select r.provider, r.event_id from app.payment_webhook_events r
     where r.received_at < now() - interval '7 years'
     order by r.received_at
     limit least(greatest(coalesce(p_limit, 0), 0), 1000)
     for update of r skip locked
  )
  delete from app.payment_webhook_events r using gone g where r.provider = g.provider and r.event_id = g.event_id;
  get diagnostics v_n = row_count;
  return v_n;
end;
$$;
revoke all on function app.payment_webhook_events_purge_rows(integer) from public, anon, authenticated, service_role;

create or replace function app.billing_webhook_events_purge_rows(p_limit integer) returns integer
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_n integer;
begin
  with gone as (
    select r.provider, r.event_id from app.billing_webhook_events r
     where r.received_at < now() - interval '7 years'
     order by r.received_at
     limit least(greatest(coalesce(p_limit, 0), 0), 1000)
     for update of r skip locked
  )
  delete from app.billing_webhook_events r using gone g where r.provider = g.provider and r.event_id = g.event_id;
  get diagnostics v_n = row_count;
  return v_n;
end;
$$;
revoke all on function app.billing_webhook_events_purge_rows(integer) from public, anon, authenticated, service_role;

create or replace function app.recurring_charge_webhook_events_purge_rows(p_limit integer) returns integer
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_n integer;
begin
  with gone as (
    select r.provider, r.event_id from app.recurring_charge_webhook_events r
     where r.created_at < now() - interval '7 years'
     order by r.created_at
     limit least(greatest(coalesce(p_limit, 0), 0), 1000)
     for update of r skip locked
  )
  delete from app.recurring_charge_webhook_events r using gone g where r.provider = g.provider and r.event_id = g.event_id;
  get diagnostics v_n = row_count;
  return v_n;
end;
$$;
revoke all on function app.recurring_charge_webhook_events_purge_rows(integer) from public, anon, authenticated, service_role;

create or replace function app.payment_link_refund_requests_purge_rows(p_limit integer) returns integer
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_n integer;
begin
  with due as (
    select r.id, r.organization_id, r.payment_id from app.payment_link_refund_requests r
     where r.status in ('refunded', 'failed', 'released')
       and r.created_at < now() - interval '7 years'
       and coalesce(r.closed_at, r.finished_at, r.created_at) < now() - interval '7 years'
       -- kept ones (an active refund without the provider's mark, whose guard needs this request) left out here, so they never
       -- fill the batch and stall the walk
       and not exists (select 1 from public.payment_refunds f
                        where f.organization_id = r.organization_id and f.id = r.refund_id and f.status = 'active'
                          and not f.provider_made)
     order by r.created_at, r.id
     limit least(greatest(coalesce(p_limit, 0), 0), 1000)
  ), paid as (
    -- the payments first (every refund path's lock order), skip locked; no key update, so foreign-key checks on the payment
    -- (a new allocation or refund) are not blocked for the rest of the nightly run (review)
    select p.organization_id, p.id from public.payments p
     where (p.organization_id, p.id) in (select d.organization_id, d.payment_id from due d)
     for no key update of p skip locked
  ), gone as (
    select r.id from app.payment_link_refund_requests r
     where r.id in (select d.id from due d)
       and (r.organization_id, r.payment_id) in (select x.organization_id, x.id from paid x)
       and r.status in ('refunded', 'failed', 'released')
       and coalesce(r.closed_at, r.finished_at, r.created_at) < now() - interval '7 years'
       and not exists (select 1 from public.payment_refunds f
                        where f.organization_id = r.organization_id and f.id = r.refund_id and f.status = 'active'
                          and not f.provider_made)
     for update of r skip locked
  )
  delete from app.payment_link_refund_requests r using gone g where r.id = g.id;
  get diagnostics v_n = row_count;
  return v_n;
end;
$$;
revoke all on function app.payment_link_refund_requests_purge_rows(integer) from public, anon, authenticated, service_role;
