-- =============================================================================
-- RVW-275 (weekly review 2027-01-01): app.won_deal_project_facts judges the deal's read rule itself
-- =============================================================================
-- app.won_deal_project_facts (021993) is a definer granted to authenticated for its invoker wrapper
-- public.project_create_for_won_deal, which reads the deal under the caller's RLS first. A direct call skipped that read,
-- so any member could learn, by a deal's id, the deal owner's id and whether the deal holds a project.
-- Now the function answers null (as for a non-member) unless the caller reads the deal by deals_select's rule:
-- app.project_link_readable(org, 'deal', id) (definer, no grants: app.can_read_record, the HEB-08 deputy rule, a live
-- REC-12 share, and the PRM-03 custom role / PRM-04 pipeline view scope through app.my_record_scope_ok). The wrapper
-- already refuses a deal the caller does not read, so its answers are unchanged. The rest of 021993's body is unchanged.
-- No statement starts with drop; nothing is deleted; safe to run twice.

create or replace function app.won_deal_project_facts(p_org uuid, p_deal uuid) returns jsonb
language plpgsql stable security definer
set search_path = ''
as $$
declare
  v_owner uuid;
begin
  if auth.uid() is null or p_deal is null or not app.is_member(p_org) then
    return null;
  end if;
  -- RVW-275: only for a deal the caller reads (deals_select's rule); never a word about another deal
  if not coalesce(app.project_link_readable(p_org, 'deal', p_deal), false) then
    return null;
  end if;
  select d.owner_id into v_owner from public.deals d where d.organization_id = p_org and d.id = p_deal;
  if v_owner is not null and not exists (select 1 from public.memberships m
                                          where m.organization_id = p_org and m.user_id = v_owner
                                            and m.status = 'active' and m.role <> 'viewer') then
    v_owner := null;
  end if;
  return jsonb_build_object(
    'has', exists (select 1 from public.projects p where p.organization_id = p_org and p.deal_id = p_deal),
    'owner', v_owner);
end;
$$;
revoke all on function app.won_deal_project_facts(uuid, uuid) from public, anon, service_role;
grant execute on function app.won_deal_project_facts(uuid, uuid) to authenticated;
