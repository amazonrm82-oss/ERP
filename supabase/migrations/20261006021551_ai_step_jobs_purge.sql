-- =============================================================================
-- RVW-198 (ב): ended AI step rows are removed 13 months after they ended
-- =============================================================================
-- Its own small file because it holds a delete (the connector refuses one): the owner pastes it in the SQL Editor after
-- _ai_step_upkeep.sql, whose wrapper app.run_ai_step_jobs_purge() (pg_cron 'crm-ai-step-jobs-purge', 02:37 UTC) calls this
-- function once it exists. A row holds ids, codes and leases only (never text). A row still queued is never removed, nor one
-- that ANY AUT-11 wait names, ended or not: the wait's FK (automation_waits_ai_step_fkey) is on delete cascade, and ended
-- waits are never removed (their own removal is a separate follow-up). At most p_limit rows a run, oldest first.
-- Safe to run twice.

create or replace function app.ai_step_jobs_purge_rows(p_limit integer) returns integer
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_n integer;
begin
  with gone as (
    select s.run_id, s.step_key from app.ai_step_jobs s
     where s.state <> 'queued' and s.finished_at < now() - interval '13 months'
       and not exists (select 1 from app.automation_waits w
                        where w.run_id = s.run_id and w.ai_step_key = s.step_key)
     order by s.finished_at
     limit greatest(coalesce(p_limit, 0), 0)
     for update of s skip locked
  )
  delete from app.ai_step_jobs s using gone g where s.run_id = g.run_id and s.step_key = g.step_key;
  get diagnostics v_n = row_count;
  return v_n;
end;
$$;
revoke all on function app.ai_step_jobs_purge_rows(integer) from public, anon, authenticated, service_role;
