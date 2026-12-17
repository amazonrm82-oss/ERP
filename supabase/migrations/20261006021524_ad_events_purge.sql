-- =============================================================================
-- ADS-02 .. ADS-04: the purge of old ad event and spend pull rows
-- =============================================================================
-- Its own small file because it holds a delete (the connector refuses one): the owner pastes it in the SQL Editor after
-- _ad_platforms.sql, whose wrapper app.run_ad_events_purge() (pg_cron 'crm-ad-events-purge', 02:58 UTC) calls this function
-- once it exists. An event row holds ids, a platform, an event name and its outcome code; a pull row holds ids, a day and its
-- outcome. Finished rows are removed 12 months after they ended. The pulled spend itself (public.ad_spend_days) is business
-- data and stays until the business is deleted. At most p_limit rows of each a run, oldest first. Safe to run twice.
--
-- Known and accepted: an event row is also what makes an event go ONCE (app.ad_events_once), so once a finished row is
-- removed, a record moving into the same mapped status or stage again more than 12 months after the first event ended
-- sends that event again. A pull row only steers the next pulls of its day (the last 7 days), so removing old ones changes
-- nothing.

create or replace function app.purge_ad_events(p_limit integer) returns integer
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_events integer;
  v_pulls integer;
begin
  with gone as (
    select e.id from app.ad_events e
     where e.done_at is not null and e.done_at < now() - interval '12 months'
     order by e.done_at
     limit greatest(coalesce(p_limit, 0), 0)
     for update skip locked
  )
  delete from app.ad_events e using gone g where e.id = g.id;
  get diagnostics v_events = row_count;
  with gone as (
    select p.id from app.ad_spend_pulls p
     where p.done_at is not null and p.done_at < now() - interval '12 months'
     order by p.done_at
     limit greatest(coalesce(p_limit, 0), 0)
     for update skip locked
  )
  delete from app.ad_spend_pulls p using gone g where p.id = g.id;
  get diagnostics v_pulls = row_count;
  return v_events + v_pulls;
end;
$$;
revoke all on function app.purge_ad_events(integer) from public, anon, authenticated, service_role;
