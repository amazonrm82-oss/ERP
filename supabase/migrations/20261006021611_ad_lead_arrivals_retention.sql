-- =============================================================================
-- CAP-13: the removal of finished Google Ads and TikTok lead arrivals after 12 months (CAP-11's rule, owner (147) ב)
-- =============================================================================
-- Its own small file because it holds a statement the connector refuses: the owner pastes it in the SQL Editor after
-- _ad_platform_leads.sql, whose wrapper app.run_ad_lead_arrivals_purge() (pg_cron 'crm-ad-lead-arrivals-purge', 02:36 UTC)
-- calls this function once it exists. Only ended arrivals (done, refused, given up) whose done_at is more than 12 months
-- old; never a pending one. At most p_limit rows a run, oldest first; rows another call holds are skipped. Leads stay.
-- Safe to run twice.

create or replace function app.ad_lead_arrivals_purge_rows(p_limit integer) returns integer
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_n integer;
begin
  with old as (
    select a.id from app.ad_lead_arrivals a
     where a.status <> 'pending' and a.done_at < now() - interval '12 months'
     order by a.done_at
     limit greatest(coalesce(p_limit, 0), 0)
     for update skip locked)
  delete from app.ad_lead_arrivals a using old where a.id = old.id;
  get diagnostics v_n = row_count;
  return v_n;
end;
$$;
revoke all on function app.ad_lead_arrivals_purge_rows(integer) from public, anon, authenticated, service_role;
