-- =============================================================================
-- TRU-05 (owner (604) ב): the removal of sign-in counts older than 13 months (app.sign_in_days)
-- =============================================================================
-- Its own small file because it holds a statement the connector refuses: the owner pastes it in the SQL Editor after
-- _org_health_score.sql, whose wrapper app.run_sign_in_days_purge() (pg_cron 'crm-sign-in-days-purge', daily 02:27 UTC)
-- calls this function once it exists. A row holds a person, a day and a count. At most p_limit rows a run, oldest first;
-- rows another call holds are skipped. Safe to run twice.

create or replace function app.sign_in_days_purge_rows(p_limit integer) returns integer
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_n integer;
begin
  with stale as (
    select d.user_id, d.day from app.sign_in_days d
     where d.day < ((now() at time zone 'Asia/Jerusalem')::date - interval '13 months')::date
     order by d.day
     limit greatest(coalesce(p_limit, 0), 0)
     for update skip locked)
  delete from app.sign_in_days d using stale where d.user_id = stale.user_id and d.day = stale.day;
  get diagnostics v_n = row_count;
  return v_n;
end;
$$;
revoke all on function app.sign_in_days_purge_rows(integer) from public, anon, authenticated, service_role;
