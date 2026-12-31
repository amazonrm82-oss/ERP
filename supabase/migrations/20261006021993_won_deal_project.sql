-- =============================================================================
-- DEAL-04 (owner 1112 א): "פתיחת פרויקט" in the close window, decided in the database
-- =============================================================================
-- The close window's box makes the won deal's project only while the deal has NO project of any source, whoever can see
-- it (a template's automatic project, AUT-02's step, a hand-opened one the closer cannot read through own/team visibility,
-- a share, a custom role or a pipeline rule), and two closes at once make one at most.
-- * public.project_create_for_won_deal(org, deal, template) (INVOKER, so every rule of public.project_create holds: the
--   deal is read under the caller's RLS, it must be won and live, the project insert passes the caller's own policy and the
--   projects key trigger). Before anything it needs a signed-in caller, the `projects` key and the module switched on (the
--   two conditions of the automatic path, app.deals_project_auto), a person who can write in the business (app.can_write:
--   never a viewer, never an unwritable business), and a won live deal the caller reads; else 'refused'.
--   Then, under a per-deal transaction advisory lock (as app.automation_create_project, 021984), it asks
--   app.won_deal_project_facts whether the deal holds ANY project (counted as the server, whatever the caller reads) and
--   answers 'exists' then; else it calls public.project_create from inside and answers 'created'. Any other refusal of
--   project_create (42501, P0001, 23xxx) answers 'refused'. The answer is one word: never an id or a name of a project.
-- * The owner, as the automatic path: the deal's owner while an active member who is not a viewer, else the closer
--   (project_create's default). Owner (1125) ב: when the caller may not write a project owned by the deal's owner (a deal
--   shared with them), nothing is made and the answer is 'owner_only': the project is never put in the closer's name instead,
--   and the deal's owner opens it from the deal page.
-- * app.won_deal_project_facts(org, deal) (definer, a member of the business only, else null): {has, owner} where `has`
--   says only whether a project exists and `owner` is the deal's owner when usable. Accepted: 'exists' tells the closer that
--   the deal has a project they may not read (never which), as AUT-02's warning tells a rule's author.
-- * Accepted: the automatic path's trigger does not take this lock; it runs in the won update, which commits before the
--   window's next call, so the count sees it.
-- No statement starts with drop; nothing is deleted; safe to run twice.

create or replace function app.won_deal_project_facts(p_org uuid, p_deal uuid) returns jsonb
language plpgsql stable security definer
set search_path = ''
as $$
declare
  v_owner uuid;
begin
  if auth.uid() is null or not app.is_member(p_org) then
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

create or replace function public.project_create_for_won_deal(p_org uuid, p_deal uuid, p_template uuid default null)
returns text
language plpgsql
set search_path = ''
as $$
declare
  v_facts jsonb;
  v_owner uuid;
begin
  if auth.uid() is null or p_org is null or p_deal is null
     or not coalesce(app.can_write(p_org), false)
     or not coalesce(app.org_has_feature(p_org, 'projects'), false)
     or not exists (select 1 from public.org_modules m where m.organization_id = p_org and m.projects_enabled) then
    return 'refused';
  end if;
  -- the deal as the caller reads it (RLS): won and live
  if not exists (select 1 from public.deals d
                  where d.organization_id = p_org and d.id = p_deal and d.deleted_at is null and d.status = 'won') then
    return 'refused';
  end if;
  perform pg_advisory_xact_lock(hashtextextended('won_deal_project:' || p_org::text || ':' || p_deal::text, 0));
  v_facts := app.won_deal_project_facts(p_org, p_deal);
  if v_facts is null then
    return 'refused';
  end if;
  if (v_facts ->> 'has')::boolean then
    return 'exists';
  end if;
  v_owner := nullif(v_facts ->> 'owner', '')::uuid;
  begin
    perform public.project_create(p_org, null, p_deal, p_template, v_owner, null);
  exception
    when insufficient_privilege then
      -- the deal's owner is not a project owner the caller may write for (a deal shared with them): never the closer's
      -- name instead (owner 1125 ב)
      if v_owner is not null and v_owner is distinct from auth.uid() then
        return 'owner_only';
      end if;
      return 'refused';
    when raise_exception or integrity_constraint_violation then
      return 'refused';
  end;
  return 'created';
end;
$$;
revoke all on function public.project_create_for_won_deal(uuid, uuid, uuid) from public, anon;
grant execute on function public.project_create_for_won_deal(uuid, uuid, uuid) to authenticated;

notify pgrst, 'reload schema';
