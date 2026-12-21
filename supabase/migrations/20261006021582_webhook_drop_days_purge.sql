-- =============================================================================
-- RVW-189: outgoing-webhook drop counters are removed 13 months after their day
-- =============================================================================
-- Its own small file because it holds a delete (the connector refuses one): the owner pastes it in the SQL Editor after
-- _webhook_drops.sql, whose app.run_webhook_drops_nightly() (pg_cron 'crm-webhook-drops', 00:58 UTC) calls this function,
-- through app.run_webhook_drop_days_purge(), once it exists. A row holds a business id, a UTC day and two counts. Only a row
-- already logged to app.platform_log (logged_at set) is removed. At most p_limit rows a run, oldest first. Safe to run twice.

create or replace function app.webhook_drop_days_purge_rows(p_limit integer) returns integer
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_n integer;
begin
  with gone as (
    select d.organization_id, d.day from app.webhook_drop_days d
     where d.logged_at is not null and d.day < ((now() at time zone 'UTC') - interval '13 months')::date
     order by d.day, d.organization_id
     limit greatest(coalesce(p_limit, 0), 0)
     for update skip locked
  )
  delete from app.webhook_drop_days d using gone g where d.organization_id = g.organization_id and d.day = g.day;
  get diagnostics v_n = row_count;
  return v_n;
end;
$$;
revoke all on function app.webhook_drop_days_purge_rows(integer) from public, anon, authenticated, service_role;
