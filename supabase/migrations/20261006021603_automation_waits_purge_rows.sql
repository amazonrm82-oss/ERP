-- =============================================================================
-- RVW-154 (ב): the delete of the ended automation waits' retention
-- =============================================================================
-- Its own small file because it holds a delete (the connector refuses one): the owner pastes it in the SQL Editor after
-- _automation_waits_purge.sql, whose wrapper app.run_automation_waits_purge() (from app.run_old_rows_purge, pg_cron
-- crm-old-rows-purge, 03:33 UTC) calls this function once it exists. It removes ended waits (ended_at set, any end_reason)
-- 13 months after they ended, at most p_limit a run, oldest first, skip locked. A wait still open is never removed, nor one whose
-- run still reads 'waiting' (left for a person to look at). No row points at a wait, so nothing cascades from it; the AI step row
-- a removed wait named stays and is removed later by its own purge (021551). Safe to run twice.

create or replace function app.automation_waits_purge_rows(p_limit integer) returns integer
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_n integer;
begin
  with gone as (
    select w.id from app.automation_waits w
     where w.ended_at is not null and w.ended_at < now() - interval '13 months'
       and not exists (select 1 from public.automation_runs r
                        where r.organization_id = w.organization_id and r.id = w.run_id and r.status = 'waiting')
     order by w.ended_at
     limit greatest(coalesce(p_limit, 0), 0)
     for update of w skip locked
  )
  delete from app.automation_waits w using gone g where w.id = g.id;
  get diagnostics v_n = row_count;
  return v_n;
end;
$$;
revoke all on function app.automation_waits_purge_rows(integer) from public, anon, authenticated, service_role;
