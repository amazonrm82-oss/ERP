-- =============================================================================
-- OPS-11 (owner (530) א): the removal of product usage counts older than 25 months (app.product_usage_days)
-- =============================================================================
-- Its own small file because it holds a statement the connector refuses: the owner pastes it in the SQL Editor after
-- _product_usage.sql, whose wrapper app.run_product_usage_purge() (pg_cron 'crm-product-usage-purge', daily 02:04 UTC)
-- calls this function once it exists. A row holds a business, a day, a capability key and a count. At most p_limit rows a
-- run, oldest first; rows another call holds are skipped. Safe to run twice.

create or replace function app.product_usage_purge_rows(p_limit integer) returns integer
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_n integer;
begin
  with stale as (
    select u.organization_id, u.day, u.key from app.product_usage_days u
     where u.day < ((now() at time zone 'Asia/Jerusalem')::date - interval '25 months')::date
     order by u.day
     limit greatest(coalesce(p_limit, 0), 0)
     for update skip locked)
  delete from app.product_usage_days u using stale
   where u.organization_id = stale.organization_id and u.day = stale.day and u.key = stale.key;
  get diagnostics v_n = row_count;
  return v_n;
end;
$$;
revoke all on function app.product_usage_purge_rows(integer) from public, anon, authenticated, service_role;
