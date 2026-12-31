-- =============================================================================
-- DEAL-04 / AUT-02 follow-up: one per-deal lock for a won deal's project, and the close window's answers by reason
-- =============================================================================
-- A won deal's project could be opened by two paths at once: the automation step create_project
-- (app.automation_create_project, 021984) judged "the deal has no project" under its lock of the rule and the record, and the
-- close window (public.project_create_for_won_deal, 021993) under 'won_deal_project:<org>:<deal>'. Different locks, so both
-- could see no project and both make one.
-- * app.automation_create_project: 021984's body plus, for a deal rule only, the close window's per-deal lock taken right
--   BEFORE the rule's own lock (deal, then rule: every path that takes both takes the deal's first, so two create_project
--   rules on one deal cannot cycle; the close window takes the deal's only; the merge trigger of 022002 takes rule locks of
--   contacts only, never a deal's), before the step judges the mark and "the deal already has a project". Nothing else
--   changed.
-- * public.project_create_for_won_deal: 021993's body, the same lock and the same count under it (app.won_deal_project_facts
--   is unchanged), but its refusals answer a code instead of one 'refused':
--   'refused'      no session, no business or deal named, or the caller is not a member of the business (nothing about
--                  another business is told);
--   'not_writable' the business cannot write (read-only, suspended, closed, waiting for deletion);
--   'not_permitted' the caller may not write (a viewer, a support session), or project_create refused the caller's rights
--                  for a reason other than the deal owner's name;
--   'feature_off'  the plan has no `projects` key;  'module_off'  the projects module is switched off;
--   'not_found'    the caller does not read the deal, or it is in the recycle bin;  'not_won'  the deal is not won;
--   'template_off' the template asked for is no longer active;
--   'exists', 'owner_only' (owner 1125 ב) and 'created' as before. Any other refusal of project_create answers 'refused'.
--   The answer is one word: never an id or a name of a project. An older app reads every new code as a refusal.
-- No statement starts with drop; nothing is deleted; no escaped code point; safe to run twice.

create or replace function app.automation_create_project(p_auto public.automations, p_entity text, p_id uuid, p_action jsonb)
returns jsonb
language plpgsql security definer
set search_path = ''
as $$
declare
  v_org uuid := p_auto.organization_id;
  v_record jsonb;
  v_name text;
  v_title text;
  v_template public.project_templates%rowtype;
  v_has_template boolean := false;
  v_user uuid;
  v_deal uuid;
  v_contact uuid;
  v_company uuid;
  v_team uuid;
  v_stage uuid;
  v_zone text;
  v_start date;
  v_id uuid;
  v_warning text;
  v_claims text;
  v_claim_sub text;
begin
  if p_entity not in ('deal', 'contact') then
    raise exception 'a project is made on a deal or a contact';
  end if;
  v_record := app.automation_record(p_entity, v_org, p_id);
  if v_record is null then
    raise exception 'the record no longer exists';
  end if;
  if (v_record ->> 'deleted_at') is not null then
    raise exception 'the record is in the recycle bin';
  end if;
  if not coalesce(app.org_writable(v_org), false) then
    raise exception 'the business cannot write';
  end if;
  if not coalesce(app.org_has_feature(v_org, 'projects'), false) then
    raise exception 'projects are not in the plan';
  end if;
  if not exists (select 1 from public.org_modules m where m.organization_id = v_org and m.projects_enabled) then
    raise exception 'the projects module is off';
  end if;
  if nullif(btrim(coalesce(p_action ->> 'template_id', '')), '') is not null then
    -- read by its id within the rule's business only, and only while active
    select t.* into v_template from public.project_templates t
     where t.organization_id = v_org and t.id::text = (p_action ->> 'template_id') and t.is_active;
    if not found then
      raise exception 'the project template no longer exists';
    end if;
    v_has_template := true;
  end if;

  -- once per rule and record: the mark of a project this rule made for this record (it cascades with the project)
  -- a deal: first the close window's per-deal lock (public.project_create_for_won_deal), then the rule's own lock, so the
  -- two paths judge "the deal has no project" one after the other, a deal gets one project at most, and every path that
  -- takes both takes the deal's lock first (no cycle between two rules on the same deal)
  if p_entity = 'deal' then
    perform pg_advisory_xact_lock(hashtextextended('won_deal_project:' || v_org::text || ':' || p_id::text, 0));
  end if;
  perform pg_advisory_xact_lock(hashtextextended('automation_create_project:' || p_auto.id::text || ':' || p_id::text, 0));
  if exists (select 1 from app.automation_projects a
              where a.organization_id = v_org and a.automation_id = p_auto.id and a.entity_type = p_entity and a.entity_id = p_id) then
    return jsonb_build_object('warning', 'a project from this rule already exists for this record');
  end if;
  -- a deal, as the manual path: only a won deal, and only one without a project
  if p_entity = 'deal' then
    if (v_record ->> 'status') is distinct from 'won' then
      return jsonb_build_object('warning', 'the deal is not won, no project was made');
    end if;
    if exists (select 1 from public.projects p where p.organization_id = v_org and p.deal_id = p_id) then
      return jsonb_build_object('warning', 'the deal already has a project');
    end if;
  end if;

  v_name := app.automation_display_name(v_record);
  v_title := btrim(left(btrim(regexp_replace(
               replace(coalesce(nullif(btrim(p_action ->> 'name'), ''), '{{name}}'), '{{name}}', coalesce(v_name, '')),
               '[[:cntrl:]]+', ' ', 'g')), 200));
  if v_title = '' then
    v_title := 'פרויקט';
  end if;

  -- the owner: the record's, else the step's fallback, else none (create_quote's rule)
  v_user := app.automation_member(v_org, (v_record ->> 'owner_id')::uuid);
  if v_user is null and (p_action ->> 'owner_id') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then
    v_user := app.automation_member(v_org, (p_action ->> 'owner_id')::uuid);
  end if;
  if v_user is null then
    v_warning := 'the record owner is not usable, the project has no owner';
  end if;

  -- the links: the deal and its live contact and company, or the contact and its live company
  v_deal := case when p_entity = 'deal' then p_id end;
  v_contact := case when p_entity = 'contact' then p_id else (v_record ->> 'contact_id')::uuid end;
  v_company := (v_record ->> 'company_id')::uuid;
  if p_entity = 'deal' and v_contact is not null and not exists (
    select 1 from public.contacts c where c.organization_id = v_org and c.id = v_contact and c.deleted_at is null) then
    v_contact := null;
  end if;
  if v_company is not null and not exists (
    select 1 from public.companies c where c.organization_id = v_org and c.id = v_company and c.deleted_at is null) then
    v_company := null;
  end if;
  v_team := (v_record ->> 'team_id')::uuid;
  if v_team is not null and not exists (select 1 from public.teams t where t.organization_id = v_org and t.id = v_team) then
    v_team := null;
  end if;

  select o.timezone into v_zone from public.organizations o where o.id = v_org;
  v_start := (now() at time zone coalesce(v_zone, 'Asia/Jerusalem'))::date;
  if v_has_template then
    v_stage := app.project_board_start(v_org, v_template.id);
  end if;

  -- written as the server, as a won deal's automatic project (app.deals_project_auto)
  v_claims := current_setting('request.jwt.claims', true);
  v_claim_sub := current_setting('request.jwt.claim.sub', true);
  if v_claims is not null and v_claims <> '' then
    perform set_config('request.jwt.claims', '', true);
  end if;
  if v_claim_sub is not null and v_claim_sub <> '' then
    perform set_config('request.jwt.claim.sub', '', true);
  end if;
  begin
    insert into public.projects (organization_id, name, deal_id, contact_id, company_id, stage_id, template_id, owner_id, team_id,
                                 start_date, due_date)
    values (v_org, v_title, v_deal, v_contact, v_company, v_stage, case when v_has_template then v_template.id end, v_user, v_team,
            v_start, case when v_has_template and v_template.due_days is not null then v_start + v_template.due_days end)
    returning id into v_id;
    if v_has_template then
      perform app.project_apply_template_core(v_org, v_id, v_template.id);
    end if;
    insert into app.automation_projects (organization_id, automation_id, entity_type, entity_id, project_id)
    values (v_org, p_auto.id, p_entity, p_id, v_id);
  exception when others then
    if v_claims is not null and v_claims <> '' then
      perform set_config('request.jwt.claims', v_claims, true);
    end if;
    if v_claim_sub is not null and v_claim_sub <> '' then
      perform set_config('request.jwt.claim.sub', v_claim_sub, true);
    end if;
    raise;
  end;
  if v_claims is not null and v_claims <> '' then
    perform set_config('request.jwt.claims', v_claims, true);
  end if;
  if v_claim_sub is not null and v_claim_sub <> '' then
    perform set_config('request.jwt.claim.sub', v_claim_sub, true);
  end if;
  return jsonb_build_object('project_id', v_id)
         || case when v_warning is not null then jsonb_build_object('warning', v_warning) else '{}'::jsonb end;
end;
$$;
revoke all on function app.automation_create_project(public.automations, text, uuid, jsonb) from public, anon, authenticated, service_role;
create or replace function public.project_create_for_won_deal(p_org uuid, p_deal uuid, p_template uuid default null)
returns text
language plpgsql
set search_path = ''
as $$
declare
  v_facts jsonb;
  v_owner uuid;
  v_status text;
  v_deleted timestamptz;
  v_hint text;
begin
  if auth.uid() is null or p_org is null or p_deal is null or not coalesce(app.is_member(p_org), false) then
    return 'refused';
  end if;
  if not coalesce(app.org_writable(p_org), false) then
    return 'not_writable';
  end if;
  if not coalesce(app.can_write(p_org), false) then
    return 'not_permitted';
  end if;
  if not coalesce(app.org_has_feature(p_org, 'projects'), false) then
    return 'feature_off';
  end if;
  if not exists (select 1 from public.org_modules m where m.organization_id = p_org and m.projects_enabled) then
    return 'module_off';
  end if;
  -- the deal as the caller reads it (RLS): live and won
  select d.status::text, d.deleted_at into v_status, v_deleted
    from public.deals d where d.organization_id = p_org and d.id = p_deal;
  if not found or v_deleted is not null then
    return 'not_found';
  end if;
  if v_status is distinct from 'won' then
    return 'not_won';
  end if;
  -- the same per-deal lock app.automation_create_project takes for a deal rule, so one of them makes the project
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
      return 'not_permitted';
    when raise_exception then
      get stacked diagnostics v_hint = pg_exception_hint;
      return case v_hint
               when 'project:template' then 'template_off'
               when 'project:deal_not_won' then 'not_won'
               when 'feature:projects' then 'feature_off'
               else 'refused'
             end;
    when integrity_constraint_violation then
      return 'refused';
  end;
  return 'created';
end;
$$;
revoke all on function public.project_create_for_won_deal(uuid, uuid, uuid) from public, anon;
grant execute on function public.project_create_for_won_deal(uuid, uuid, uuid) to authenticated;

notify pgrst, 'reload schema';
