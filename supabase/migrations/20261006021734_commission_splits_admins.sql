-- =============================================================================
-- CMS-03: only owners and admins split a deal's commission (owner's answer (931) ב, 27 December 2026)
-- =============================================================================
-- "עמלות זה כסף; רק בעלים ומנהלי מערכת מחלקים". 021675/021677 also let a manager (by role) who may edit the deal write its
-- splits. Now:
-- * app.commission_splits_writable (021677's body without the manager branch): owners and admins of a writable business, on
--   a live deal. It decides the insert, update and delete policies and the guard trigger, unchanged.
-- * What a manager could read stays: app.commission_splits_manager_reads (definer, the old manager branch: a manager by role
--   who may edit the deal, PRM-03/PRM-04 included) joins the select policy beside it, so the deal team's manager still sees
--   every share of such a deal, and only reads it.
-- No destructive statement, no row removal, no escaped code point; every statement is safe to run twice.

create or replace function app.commission_splits_writable(p_org uuid, p_deal uuid) returns boolean
language plpgsql stable security definer
set search_path = ''
as $$
declare
  v_role text := app.membership_role(p_org)::text;
  v_deleted timestamptz;
begin
  if v_role is null or v_role not in ('owner', 'admin') or not app.org_writable(p_org) then
    return false;
  end if;
  select d.deleted_at into v_deleted from public.deals d where d.organization_id = p_org and d.id = p_deal;
  return found and v_deleted is null;
end;
$$;
revoke all on function app.commission_splits_writable(uuid, uuid) from public, anon;
grant execute on function app.commission_splits_writable(uuid, uuid) to authenticated;

-- the deal team's manager reads its splits (021677's manager branch, read only)
create or replace function app.commission_splits_manager_reads(p_org uuid, p_deal uuid) returns boolean
language plpgsql stable security definer
set search_path = ''
as $$
declare
  v_deal record;
begin
  if coalesce(app.membership_role(p_org)::text, '') <> 'manager' then
    return false;
  end if;
  select d.owner_id, d.team_id, d.created_by, d.pipeline_id, d.deleted_at into v_deal
    from public.deals d where d.organization_id = p_org and d.id = p_deal;
  if not found or v_deal.deleted_at is not null then
    return false;
  end if;
  return app.can_edit_record(p_org, v_deal.owner_id, v_deal.team_id)
     and app.my_record_edit_ok(p_org, 'deal', v_deal.owner_id, v_deal.team_id, v_deal.created_by, v_deal.pipeline_id);
end;
$$;
revoke all on function app.commission_splits_manager_reads(uuid, uuid) from public, anon;
grant execute on function app.commission_splits_manager_reads(uuid, uuid) to authenticated;

alter policy commission_splits_select on public.commission_splits
  using (app.is_member(organization_id)
         and (user_id = (select auth.uid())
              or app.commission_may_see(organization_id, user_id)
              or app.commission_splits_writable(organization_id, deal_id)
              or app.commission_splits_manager_reads(organization_id, deal_id)));
