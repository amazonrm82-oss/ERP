-- =============================================================================
-- CAP-14 / EML-03 / EML-04 (021511): the inbound email retention delete, in its own file because it holds a `delete`
-- (the connector stops on destructive SQL; the owner pastes this file in the SQL Editor). pg_cron crm-email-inbound-drops
-- (01:02 UTC) runs app.run_email_inbound_nightly(), which calls app.run_email_inbound_purge() (021511), a no-op until this
-- function exists.
-- =============================================================================
-- Removes, at most p_limit rows of each kind a run, oldest first:
-- * app.email_inbound_seen rows older than 30 days (a provider retries for days, never a month);
-- * app.email_reply_tokens past their lifetime (app.email_reply_token_lifetime(), 180 days; the routing already refuses them);
-- * app.email_inbound_drop_days and app.email_inbound_unknown_days counters older than 13 months.
-- Answers the number of rows removed. Definer, no grants. Safe to run twice.
create or replace function app.email_inbound_purge_rows(p_limit integer) returns integer
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_limit integer := least(greatest(coalesce(p_limit, 0), 0), 100000);
  v_n integer := 0;
  v_k integer;
begin
  if v_limit = 0 then
    return 0;
  end if;
  delete from app.email_inbound_seen s
   where s.ctid in (select x.ctid from app.email_inbound_seen x
                     where x.created_at < now() - interval '30 days'
                     order by x.created_at limit v_limit);
  get diagnostics v_k = row_count;
  v_n := v_n + v_k;
  delete from app.email_reply_tokens t
   where t.token_sha256 in (select x.token_sha256 from app.email_reply_tokens x
                             where x.created_at <= now() - app.email_reply_token_lifetime()
                             order by x.created_at limit v_limit);
  get diagnostics v_k = row_count;
  v_n := v_n + v_k;
  delete from app.email_inbound_drop_days d
   where (d.organization_id, d.day) in (select x.organization_id, x.day from app.email_inbound_drop_days x
                                          where x.day < ((now() at time zone 'UTC') - interval '13 months')::date
                                          order by x.day limit v_limit);
  get diagnostics v_k = row_count;
  v_n := v_n + v_k;
  delete from app.email_inbound_unknown_days d
   where d.day in (select x.day from app.email_inbound_unknown_days x
                    where x.day < ((now() at time zone 'UTC') - interval '13 months')::date
                    order by x.day limit v_limit);
  get diagnostics v_k = row_count;
  return v_n + v_k;
end;
$$;
revoke all on function app.email_inbound_purge_rows(integer) from public, anon, authenticated, service_role;
