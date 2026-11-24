-- =============================================================================
-- LND-13 (owner (491) א): a landing address is removed once its one email is done
-- =============================================================================
-- The only delete of the waitlist sender, so it is pasted by hand by the owner in the SQL Editor (the connector stops on a
-- delete statement). app.run_landing_waitlist_cleanup() (021367, pg_cron crm-landing-waitlist-cleanup, hourly) calls it
-- once it exists: it removes the rows whose email was sent, whose address was taken off the list by its stop link, or
-- that ended without a send (a final refusal or failure: never queued again), at most 5,000 a run. A row still waiting
-- for its email is never removed here (021251's 12-month purge still covers every row). Safe to run twice.

create or replace function app.landing_waitlist_remove_done() returns integer
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_n integer;
begin
  with gone as (
    delete from app.landing_waitlist w
     where w.id in (select x.id from app.landing_waitlist x
                     where x.sent_at is not null or x.unsubscribed_at is not null or x.ended_at is not null
                     order by x.created_at
                     limit 5000)
    returning 1
  )
  select count(*) into v_n from gone;
  return v_n;
end;
$$;
revoke all on function app.landing_waitlist_remove_done() from public, anon, authenticated, service_role;
