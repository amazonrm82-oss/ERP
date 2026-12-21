-- =============================================================================
-- EML-06 part three: removing old open and click counts (PASTED BY HAND in the SQL Editor)
-- =============================================================================
-- The connector stops on a statement that deletes, so this one function is its own file, pasted by the owner
-- (CLAUDE.md, Migrations). Until it exists, app.run_email_tracking_purge (021552, pg_cron crm-email-tracking-purge) does
-- nothing. Review M3: tokens and counts are kept 13 months after the email, then removed in bounded batches (oldest first,
-- skip locked, at most p_limit rows of each table a call); a sender window older than a day is removed too (it only ever
-- holds a bucket number and a count). Answers the number of rows removed. Safe to run twice.

create or replace function app.email_tracking_purge_rows(p_limit integer) returns integer
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_limit integer := least(greatest(coalesce(p_limit, 0), 0), 20000);
  v_tokens integer;
  v_stats integer;
  v_counts integer;
begin
  if v_limit = 0 then
    return 0;
  end if;
  with old as (
    select t.token_sha256 from app.email_tracking_tokens t
     where t.created_at < now() - interval '13 months'
     order by t.created_at
     limit v_limit
     for update skip locked
  )
  delete from app.email_tracking_tokens t using old where t.token_sha256 = old.token_sha256;
  get diagnostics v_tokens = row_count;

  with old as (
    select s.job_id from app.email_tracking_stats s
     where s.email_at < now() - interval '13 months'
     order by s.email_at
     limit v_limit
     for update skip locked
  )
  delete from app.email_tracking_stats s using old where s.job_id = old.job_id;
  get diagnostics v_stats = row_count;

  with old as (
    select c.bucket from app.email_tracking_counts c
     where c.window_start < now() - interval '1 day'
     order by c.window_start
     limit v_limit
     for update skip locked
  )
  delete from app.email_tracking_counts c using old where c.bucket = old.bucket;
  get diagnostics v_counts = row_count;

  return v_tokens + v_stats + v_counts;
end;
$$;
revoke all on function app.email_tracking_purge_rows(integer) from public, anon, authenticated, service_role;
