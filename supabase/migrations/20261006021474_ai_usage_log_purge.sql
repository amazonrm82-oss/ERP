-- =============================================================================
-- AI-02: the removal of AI usage log rows older than 12 months (owner (697) א)
-- =============================================================================
-- Its own small file because it holds a statement the connector refuses: the owner pastes it in the SQL Editor after
-- _ai_foundation.sql, whose wrapper app.run_ai_usage_log_purge() (pg_cron 'crm-ai-usage-log-purge', 02:25 UTC) calls
-- this function once it exists. A row is old when it was made more than app.ai_usage_log_keep_months() months ago. The
-- month counters (app.ai_usage_months) are not touched. At most p_limit rows a run, oldest first; rows another call
-- holds are skipped. Safe to run twice.

create or replace function app.ai_usage_log_purge_rows(p_limit integer) returns integer
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_n integer;
begin
  with old as (
    select l.id from public.ai_usage_log l
     where l.created_at < now() - make_interval(months => app.ai_usage_log_keep_months())
     order by l.created_at
     limit greatest(coalesce(p_limit, 0), 0)
     for update skip locked)
  delete from public.ai_usage_log l using old where l.id = old.id;
  get diagnostics v_n = row_count;
  return v_n;
end;
$$;
revoke all on function app.ai_usage_log_purge_rows(integer) from public, anon, authenticated, service_role;
