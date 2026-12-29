-- =============================================================================
-- RVW-259 (weekly review of 29 December 2026): the deletes of three schema-app tables, 13 months on
-- =============================================================================
-- Its own small file because it holds deletes (the connector refuses one): the owner pastes it in the SQL Editor after
-- _review_1229_retention.sql, whose wrappers (from app.run_old_rows_purge, pg_cron crm-old-rows-purge, 03:33 UTC) call these
-- once they exist. Each removes at most min(p_limit, 20,000) rows a run, oldest first, skip locked:
-- * app.whatsapp_auto_replies_purge_rows: replies whose business day is more than 13 months ago (the once-a-day rule reads
--   only today's row; a chosen menu item older than that is never read again);
-- * app.agency_reports_purge_rows: snapshots that ended more than 13 months ago (discarded: the discard; approved: the
--   earlier of the link's revoke and its expiry; a draft: its creation); the view counters cascade, the audit entries stay;
-- * app.nps_requests_purge_rows: surveys that ended more than 13 months ago (answered, else expired); the view counters
--   cascade, the response (public.nps_responses) stays.
-- Safe to run twice.

create or replace function app.whatsapp_auto_replies_purge_rows(p_limit integer) returns integer
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_n integer;
begin
  with gone as (
    select r.id from app.whatsapp_auto_replies r
     where r.day < (now() - interval '13 months')::date
     order by r.day
     limit least(greatest(coalesce(p_limit, 0), 0), 20000)
     for update skip locked
  )
  delete from app.whatsapp_auto_replies r using gone g where r.id = g.id;
  get diagnostics v_n = row_count;
  return v_n;
end;
$$;
revoke all on function app.whatsapp_auto_replies_purge_rows(integer) from public, anon, authenticated, service_role;

create or replace function app.agency_reports_purge_rows(p_limit integer) returns integer
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_n integer;
begin
  with gone as (
    select r.id from app.agency_reports r
     where case r.status
             when 'discarded' then r.discarded_at
             when 'approved' then least(coalesce(r.revoked_at, r.expires_at), r.expires_at)
             else r.created_at
           end < now() - interval '13 months'
     order by r.created_at
     limit least(greatest(coalesce(p_limit, 0), 0), 20000)
     for update skip locked
  )
  delete from app.agency_reports r using gone g where r.id = g.id;
  get diagnostics v_n = row_count;
  return v_n;
end;
$$;
revoke all on function app.agency_reports_purge_rows(integer) from public, anon, authenticated, service_role;

create or replace function app.nps_requests_purge_rows(p_limit integer) returns integer
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_n integer;
begin
  with gone as (
    select r.id from app.nps_requests r
     where coalesce(r.answered_at, r.expires_at) < now() - interval '13 months'
     order by coalesce(r.answered_at, r.expires_at)
     limit least(greatest(coalesce(p_limit, 0), 0), 20000)
     for update skip locked
  )
  delete from app.nps_requests r using gone g where r.id = g.id;
  get diagnostics v_n = row_count;
  return v_n;
end;
$$;
revoke all on function app.nps_requests_purge_rows(integer) from public, anon, authenticated, service_role;
