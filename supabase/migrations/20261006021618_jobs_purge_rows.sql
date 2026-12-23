-- =============================================================================
-- Retention (completions of waves 1-4, item 12): the deletes of finished queue jobs and old privacy-request notice days
-- =============================================================================
-- Its own small file because it holds deletes (the connector refuses one): the owner pastes it in the SQL Editor after
-- _jobs_purge.sql, whose wrappers (app.run_old_rows_purge, pg_cron crm-old-rows-purge, 03:33 UTC) call these functions once they
-- exist. Safe to run twice.
--   * app.jobs_purge_rows(p_limit): for each stream (message.send, then every other kind) it takes what
--     app.jobs_purge_candidates(stream, p_limit) answers (finished jobs past the stream's window, locked, named by no column of
--     app.job_reference_columns()) and deletes exactly those, re-checking that they are still finished;
--   * app.privacy_request_notice_days_purge_rows(p_limit): day counters older than 13 months, oldest first, skip locked.

create or replace function app.jobs_purge_rows(p_limit integer) returns integer
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_stream text;
  v_ids uuid[];
  v_c integer;
  v_n integer := 0;
begin
  foreach v_stream in array array['message', 'other'] loop
    v_ids := app.jobs_purge_candidates(v_stream, greatest(coalesce(p_limit, 0), 0));
    if cardinality(v_ids) > 0 then
      delete from app.jobs j where j.id = any (v_ids) and j.status in ('done', 'dead', 'refused');
      get diagnostics v_c = row_count;
      v_n := v_n + v_c;
    end if;
  end loop;
  return v_n;
end;
$$;
revoke all on function app.jobs_purge_rows(integer) from public, anon, authenticated, service_role;

create or replace function app.privacy_request_notice_days_purge_rows(p_limit integer) returns integer
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_n integer;
begin
  with gone as (
    select r.organization_id, r.day from app.privacy_request_notice_days r
     where r.day < (now() - interval '13 months')::date
     order by r.day
     limit greatest(coalesce(p_limit, 0), 0)
     for update of r skip locked
  )
  delete from app.privacy_request_notice_days r using gone g where r.organization_id = g.organization_id and r.day = g.day;
  get diagnostics v_n = row_count;
  return v_n;
end;
$$;
revoke all on function app.privacy_request_notice_days_purge_rows(integer) from public, anon, authenticated, service_role;
