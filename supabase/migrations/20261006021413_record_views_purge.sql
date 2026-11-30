-- =============================================================================
-- PRV-05: view log rows are removed after 24 months
-- =============================================================================
-- PASTED BY HAND in the SQL Editor (the connector stops on a migration that holds a delete statement). Belongs to
-- _sensitive_mode_view_log.sql, which makes public.record_views and the nightly job crm-record-views-purge; that job calls
-- app.purge_old_record_views(), which does nothing until this function exists. Safe to run twice.
--
-- app.record_views_purge_rows(limit): removes view rows whose hour is more than app.record_view_retention_months() (24)
-- months ago, at most `limit` a run (0..10,000), oldest first; answers how many it removed.
-- Security definer, search_path pinned, no client may call it.

create or replace function app.record_views_purge_rows(p_limit integer) returns integer
language plpgsql security definer
set search_path = ''
as $$
declare
  v_count integer;
begin
  delete from public.record_views v
   where v.id in (select o.id from public.record_views o
                   where o.hour < now() - make_interval(months => app.record_view_retention_months())
                   order by o.hour
                   limit least(greatest(coalesce(p_limit, 0), 0), 10000));
  get diagnostics v_count = row_count;
  return v_count;
end;
$$;
revoke all on function app.record_views_purge_rows(integer) from public, anon, authenticated, service_role;
