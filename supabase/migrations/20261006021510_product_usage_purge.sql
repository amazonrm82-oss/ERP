-- =============================================================================
-- OPS-11 (owner (530) א): the removal of product usage counts older than 25 months (app.product_usage_days and the
-- platform-wide sums app.product_usage_key_days)
-- =============================================================================
-- Its own small file because it holds a statement the connector refuses: the owner pastes it in the SQL Editor after
-- _product_usage.sql, whose wrapper app.run_product_usage_purge() (called at the end of each run of the nightly job
-- app.run_product_usage) calls this function once it exists. The range snapshot (app.product_usage_org_ranges, one row
-- per business and range) is overwritten, not purged. A row holds a business (or none, for a sum), a day, a capability key and counts. At
-- most p_limit rows of each table a run, oldest first; rows another call holds are skipped. Answers the rows removed
-- from both. Safe to run twice.

create or replace function app.product_usage_purge_rows(p_limit integer) returns integer
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_n integer;
  v_k integer;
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
  with stale as (
    select k.day, k.key from app.product_usage_key_days k
     where k.day < ((now() at time zone 'Asia/Jerusalem')::date - interval '25 months')::date
     order by k.day
     limit greatest(coalesce(p_limit, 0), 0)
     for update skip locked)
  delete from app.product_usage_key_days k using stale
   where k.day = stale.day and k.key = stale.key;
  get diagnostics v_k = row_count;
  return v_n + v_k;
end;
$$;
revoke all on function app.product_usage_purge_rows(integer) from public, anon, authenticated, service_role;
