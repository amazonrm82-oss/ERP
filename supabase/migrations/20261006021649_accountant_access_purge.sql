-- =============================================================================
-- RVW-234: the delete of ended accountant grants, 13 months after they ended
-- =============================================================================
-- Its own small file because it holds a delete (the connector refuses one): the owner pastes it in the SQL Editor after
-- _review_1225.sql, whose wrapper (app.run_accountant_access_purge, from app.run_old_rows_purge, pg_cron crm-old-rows-purge,
-- 03:33 UTC) calls it once it exists. It removes at most min(p_limit, 20,000) rows a run, oldest first, skip locked: a grant
-- revoked, declined or expired (revoked_at set) more than 13 months ago, or an invitation nobody answered whose last day
-- passed more than 13 months ago, with the outside person's email and name it kept. An accepted live grant and a pending
-- invitation still in its 14 days are never removed. The grant's own row audit entries (insert, update, delete) (which copied the email and name, the
-- delete's snapshot included) are erased the same way a privacy erasure does ({"erased": true}). Nothing refers to a grant
-- row. Safe to run twice.
create or replace function app.accountant_access_purge_rows(p_limit integer) returns integer
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_ids  uuid[];
  v_orgs uuid[];
begin
  with gone as (
    select a.id, a.organization_id from public.accountant_access a
     where (a.revoked_at is not null and a.revoked_at < now() - interval '13 months')
        or (a.revoked_at is null and a.accepted_at is null and a.invite_expires_at < now() - interval '13 months')
     order by coalesce(a.revoked_at, a.invite_expires_at)
     limit least(greatest(coalesce(p_limit, 0), 0), 20000)
     for update of a skip locked
  ),
  removed as (
    delete from public.accountant_access a using gone g where a.id = g.id returning a.id, a.organization_id
  )
  select coalesce(array_agg(r.id), '{}'), coalesce(array_agg(r.organization_id), '{}') into v_ids, v_orgs from removed r;
  if cardinality(v_ids) > 0 then
    -- only the grant's own row entries (insert, update, delete); the accountant's read entries (accountant_view, _export) stay
    update public.audit_log l set changes = '{"erased": true}'::jsonb
     where l.organization_id = any (v_orgs) and l.entity_type = 'accountant_access' and l.entity_id = any (v_ids)
       and l.action in ('insert', 'update', 'delete') and l.changes is distinct from '{"erased": true}'::jsonb;
  end if;
  return cardinality(v_ids);
end;
$$;
revoke all on function app.accountant_access_purge_rows(integer) from public, anon, authenticated, service_role;
