-- =============================================================================
-- API-04: the purge of webhook delivery lines older than 90 days (owner (652) ב) and of fanned-out events older than a day
-- =============================================================================
-- Its own small file because it holds a delete (the connector refuses one): the owner pastes it in the SQL Editor after
-- _outgoing_webhooks.sql, whose wrapper app.run_webhook_deliveries_purge() (pg_cron 'crm-webhook-deliveries-purge',
-- hourly) calls this function once it exists. A line holds ids and codes only (event, record id, status, tries, HTTP
-- status code, short error code); an event row holds the business, event and record ids. Batches of 5,000, oldest first,
-- rows taken skip locked, until nothing is left or p_budget_ms (100..50,000) has passed. Safe to run twice.

create or replace function app.purge_webhook_deliveries(p_budget_ms integer) returns integer
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_deadline timestamptz := clock_timestamp() + make_interval(secs => least(greatest(coalesce(p_budget_ms, 20000), 100), 50000) / 1000.0);
  v_total integer := 0;
  v_n integer;
  v_m integer;
begin
  loop
    with gone as (
      select d.id
        from public.webhook_deliveries d
       where d.created_at < now() - interval '90 days'
       order by d.created_at
       limit 5000
       for update skip locked
    )
    delete from public.webhook_deliveries d
     using gone g
     where d.id = g.id;
    get diagnostics v_n = row_count;
    with gone as (
      select e.id
        from app.webhook_events e
       where e.processed_at is not null and e.processed_at < now() - interval '1 day'
       order by e.processed_at
       limit 5000
       for update skip locked
    )
    delete from app.webhook_events e
     using gone g
     where e.id = g.id;
    get diagnostics v_m = row_count;
    v_total := v_total + v_n + v_m;
    exit when (v_n < 5000 and v_m < 5000) or clock_timestamp() >= v_deadline;
  end loop;
  return v_total;
end;
$$;
revoke all on function app.purge_webhook_deliveries(integer) from public, anon, authenticated, service_role;
