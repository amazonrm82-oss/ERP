-- =============================================================================
-- RVW-268 (weekly review of 31 December 2026): the deletes of three schema-app tables, 13 months on
-- =============================================================================
-- Its own small file because it holds deletes (the connector refuses one): the owner pastes it in the SQL Editor after
-- _review_1231_fixes.sql, whose wrappers (from app.run_old_rows_purge, pg_cron crm-old-rows-purge, 03:33 UTC) call these once
-- they exist. Each removes at most min(p_limit, 20,000) rows a run, oldest first, skip locked, only rows that ENDED more than
-- 13 months ago:
-- * app.whatsapp_media_paths_purge_rows: paths rechecked more than 13 months ago that are no longer a pending media row's
--   current path (the recheck reads each path once; an unrechecked path is never removed);
-- * app.merge_held_messages_purge_rows: notes that ended more than 13 months ago (their job id was cleared when they ended, so
--   they hold no job back);
-- * app.conversation_fold_retries_purge_rows: kept folds done more than 13 months ago (folded, given up or target gone).
-- Safe to run twice.

create or replace function app.whatsapp_media_paths_purge_rows(p_limit integer) returns integer
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_n integer;
begin
  with gone as (
    select p.path from app.whatsapp_media_paths p
     where p.rechecked_at is not null and p.rechecked_at < now() - interval '13 months'
       and not exists (select 1 from app.whatsapp_media m where m.upload_path = p.path and m.state = 'pending')
     order by p.rechecked_at
     limit least(greatest(coalesce(p_limit, 0), 0), 20000)
     for update skip locked
  )
  delete from app.whatsapp_media_paths p using gone g where p.path = g.path;
  get diagnostics v_n = row_count;
  return v_n;
end;
$$;
revoke all on function app.whatsapp_media_paths_purge_rows(integer) from public, anon, authenticated, service_role;

create or replace function app.merge_held_messages_purge_rows(p_limit integer) returns integer
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_n integer;
begin
  with gone as (
    select h.id from app.merge_held_messages h
     where h.ended_at is not null and h.job_id is null and h.ended_at < now() - interval '13 months'
     order by h.ended_at
     limit least(greatest(coalesce(p_limit, 0), 0), 20000)
     for update skip locked
  )
  delete from app.merge_held_messages h using gone g where h.id = g.id;
  get diagnostics v_n = row_count;
  return v_n;
end;
$$;
revoke all on function app.merge_held_messages_purge_rows(integer) from public, anon, authenticated, service_role;

create or replace function app.conversation_fold_retries_purge_rows(p_limit integer) returns integer
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_n integer;
begin
  with gone as (
    select r.id from app.conversation_fold_retries r
     where r.done_at is not null and r.done_at < now() - interval '13 months'
     order by r.done_at
     limit least(greatest(coalesce(p_limit, 0), 0), 20000)
     for update skip locked
  )
  delete from app.conversation_fold_retries r using gone g where r.id = g.id;
  get diagnostics v_n = row_count;
  return v_n;
end;
$$;
revoke all on function app.conversation_fold_retries_purge_rows(integer) from public, anon, authenticated, service_role;
