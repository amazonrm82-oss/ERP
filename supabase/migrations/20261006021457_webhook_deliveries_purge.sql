-- =============================================================================
-- API-04: the purge of webhook delivery lines older than 30 days
-- =============================================================================
-- Its own small file because it holds a delete (the connector refuses one): the owner pastes it in the SQL Editor after
-- _outgoing_webhooks.sql, whose wrapper app.run_webhook_deliveries_purge() (pg_cron 'crm-webhook-deliveries-purge', daily)
-- calls this function once it exists. A line holds ids and codes only (event, record id, status, tries, HTTP status code,
-- short error code). Every line older than 30 days (a delivery's tries end within about 24 hours); at most p_limit rows
-- a run, oldest first. Safe to run twice.

create or replace function app.purge_webhook_deliveries(p_limit integer) returns integer
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_n integer;
begin
  with gone as (
    select d.id
      from public.webhook_deliveries d
     where d.created_at < now() - interval '30 days'
     order by d.created_at
     limit greatest(coalesce(p_limit, 0), 0)
     for update skip locked
  )
  delete from public.webhook_deliveries d
   using gone g
   where d.id = g.id;
  get diagnostics v_n = row_count;
  return v_n;
end;
$$;
revoke all on function app.purge_webhook_deliveries(integer) from public, anon, authenticated, service_role;
