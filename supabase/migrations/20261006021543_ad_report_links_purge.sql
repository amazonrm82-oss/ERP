-- =============================================================================
-- ADS-06, owner's answer (800) ב: shared report snapshots are removed 30 days after they expired or were turned off
-- =============================================================================
-- Its own small file because it holds a delete (the connector refuses one): the owner pastes it in the SQL Editor after
-- _ad_report_links_answers.sql, whose wrapper app.run_ad_report_links_purge() (pg_cron 'crm-ad-report-links-purge', 02:54
-- UTC) calls this function once it exists. A link row holds the snapshot (numbers and marketing labels), the token's hash (null
-- once turned off) and its dates; its per-sender view counters go with it (on delete cascade). The audit entries of the link
-- (period only) stay. At most p_limit rows a run, oldest first. Safe to run twice.

create or replace function app.ad_report_links_purge_rows(p_limit integer) returns integer
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_n integer;
begin
  with gone as (
    select l.id from app.ad_report_links l
     where least(coalesce(l.revoked_at, l.expires_at), l.expires_at) < now() - interval '30 days'
     order by least(coalesce(l.revoked_at, l.expires_at), l.expires_at)
     limit greatest(coalesce(p_limit, 0), 0)
     for update skip locked
  )
  delete from app.ad_report_links l using gone g where l.id = g.id;
  get diagnostics v_n = row_count;
  return v_n;
end;
$$;
revoke all on function app.ad_report_links_purge_rows(integer) from public, anon, authenticated, service_role;
