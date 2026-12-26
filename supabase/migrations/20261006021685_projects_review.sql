-- =============================================================================
-- PRJ-01..PRJ-04 review fixes (an independent review of lane w5-f)
-- =============================================================================
-- M3  app.deals_project_auto (021679's body plus three early returns): no automatic project for an imported deal (insert
--     with import_job_id, or a write of the person's running update-mode import, app.import_write_running), for a sample
--     deal (noted in app.sample_records), nor for a deal inserted while app.automation_running is 'on' (USR-04's sample
--     data inserts under it before noting its rows; lead's choice: an automation that creates a deal straight into a won
--     stage opens no project either, a deal an automation MOVES into won still does).
-- M4  projects follow PRM-03 / PRM-04 narrowing of their deal: restrictive select, update and delete policies
--     `projects_deal_scope_*`: a project with a deal is seen only while the caller's custom role and pipeline rules let
--     them view that deal, and changed or deleted only while they may edit or delete it (app.project_deal_scope_ok,
--     definer: the deal's owner, team, creator and pipeline read as the server and judged by app.my_record_scope_ok with
--     'view', 'edit' or 'delete', the narrowing the deals restrictive policies apply; a 'view' pipeline rule makes the
--     deal's project read-only). A caller with
--     no custom role and no pipeline limit is not narrowed, so a project's owner who cannot see the deal by plain record
--     visibility keeps the project (lead's choice; the review asked for "the deal readable", which would hide such
--     projects from their own owners). project_events reads through projects, so it follows. public.project_progress is
--     now invoker over app.project_progress_counts (definer, counts only), so the ids it counts are the projects the
--     caller reads under RLS, restrictive policies included.
-- L2  app.time_entries_guard (021683's body; the task part changed): an entry with a task always takes the task's project;
--     an explicit project that differs is refused (hint time_entry:project).
-- L3  app.time_entry_access (021683's body plus one condition): a manager's reach leaves out entries of owners and admins.
-- L4  app.tasks_project_events (021682's body): a done task's event keeps the task id only; the card reads the title
--     under the reader's rights.
-- L5  a sub-task's project equals its parent's: BEFORE trigger tasks_subtask_project (definer, every writer: an insert
--     without a project takes the parent's, a different one is refused, hint task:subtask_project), and AFTER trigger
--     tasks_project_follow (definer) carries a task's new project to its sub-tasks and to the time entries on it and on
--     them (the JWT claims set aside around the carry, so plan-key checks on a server write do not refuse it).
-- L6  app.project_apply_template (021679's body plus a read check): the caller must read the project's linked deal,
--     contact and company (their select rule: app.can_read_record or a deputy's reading, and app.my_record_scope_ok
--     'view') before the server writes tasks linked to them, else 42501. public.project_create (021679's body) links the
--     deal's contact and company only when the caller reads them under RLS.
-- L8  a stage whose kind changes moves completed_at of its projects (AFTER UPDATE OF kind trigger
--     project_stages_kind_follow: the projects are touched as the server and projects_guard sets completed_at by the kind,
--     so a stage turned "done" completes them and turned back reopens them; their timeline says so).
-- L1  public.reorder_positions (020545's body) takes 'project_stages'.
-- No statement starts with drop; nothing is deleted; every statement is safe to run twice.

-- ----------------------------------------------------------------------------
-- M3: no automatic project for imported or sample deals
-- ----------------------------------------------------------------------------
create or replace function app.deals_project_auto() returns trigger
language plpgsql security definer
set search_path = ''
as $$
declare
  v_template record;
  v_zone text;
  v_start date;
  v_owner uuid;
  v_id uuid;
  v_claims text;
begin
  if new.status <> 'won' or (tg_op = 'UPDATE' and old.status = 'won') or new.deleted_at is not null then
    return null;
  end if;
  -- review M3: an import's own write, sample data, or a deal an automation inserts (sample data inserts under it)
  if (tg_op = 'INSERT' and new.import_job_id is not null)
     or (tg_op = 'INSERT' and current_setting('app.automation_running', true) = 'on')
     or app.import_write_running(new.organization_id, 'deal')
     or exists (select 1 from app.sample_records s where s.organization_id = new.organization_id and s.deal_id = new.id) then
    return null;
  end if;
  begin
    if not coalesce(app.org_has_feature(new.organization_id, 'projects'), false)
       or not exists (select 1 from public.org_modules m where m.organization_id = new.organization_id and m.projects_enabled)
       or exists (select 1 from public.projects p where p.organization_id = new.organization_id and p.deal_id = new.id) then
      return null;
    end if;
    select t.id, t.stage_id, t.due_days into v_template
      from public.project_templates t
     where t.organization_id = new.organization_id and t.is_active and t.auto_on_won
       and (t.auto_pipeline_id is null or t.auto_pipeline_id = new.pipeline_id)
     order by (t.auto_pipeline_id is null), t.created_at, t.id
     limit 1;
    if not found then
      return null;
    end if;
    select o.timezone into v_zone from public.organizations o where o.id = new.organization_id;
    v_start := (now() at time zone coalesce(v_zone, 'Asia/Jerusalem'))::date;
    v_owner := new.owner_id;
    if v_owner is not null and not exists (select 1 from public.memberships m
                                            where m.organization_id = new.organization_id and m.user_id = v_owner
                                              and m.status = 'active' and m.role <> 'viewer') then
      v_owner := null;
    end if;
    v_claims := current_setting('request.jwt.claims', true);
    if v_claims is not null and v_claims <> '' then
      perform set_config('request.jwt.claims', '', true);
    end if;
    insert into public.projects (organization_id, name, deal_id, contact_id, company_id, stage_id, template_id, owner_id, team_id, start_date, due_date)
    values (new.organization_id, left(new.name, 200), new.id, new.contact_id, new.company_id, v_template.stage_id, v_template.id,
            v_owner, new.team_id, v_start, case when v_template.due_days is not null then v_start + v_template.due_days end)
    returning id into v_id;
    perform app.project_apply_template_core(new.organization_id, v_id, v_template.id);
    if v_claims is not null and v_claims <> '' then
      perform set_config('request.jwt.claims', v_claims, true);
    end if;
  exception when others then
    if sqlstate in ('40P01', '40001', '55P03') then
      raise;
    end if;
    raise warning 'project auto-create failed for deal %: %', new.id, sqlstate;
  end;
  return null;
end;
$$;
revoke all on function app.deals_project_auto() from public, anon, authenticated, service_role;

-- ----------------------------------------------------------------------------
-- M4: PRM-03 / PRM-04 narrowing of the project's deal
-- ----------------------------------------------------------------------------
create or replace function app.project_deal_scope_ok(p_org uuid, p_deal uuid, p_action text) returns boolean
language plpgsql stable security definer
set search_path = ''
as $$
declare
  v_deal record;
begin
  if p_deal is null then
    return true;
  end if;
  select d.owner_id, d.team_id, d.created_by, d.pipeline_id into v_deal
    from public.deals d where d.organization_id = p_org and d.id = p_deal;
  if not found then
    return true;
  end if;
  return coalesce(app.my_record_scope_ok(p_org, 'deal', p_action, v_deal.owner_id, v_deal.team_id, v_deal.created_by, v_deal.pipeline_id), false);
end;
$$;
revoke all on function app.project_deal_scope_ok(uuid, uuid, text) from public, anon;
grant execute on function app.project_deal_scope_ok(uuid, uuid, text) to authenticated;

do $$
begin
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'projects' and policyname = 'projects_deal_scope_select') then
    create policy projects_deal_scope_select on public.projects as restrictive for select to authenticated
      using (deal_id is null
             or (not (select app.my_role_limited()) and not (select app.my_pipeline_limited()))
             or app.project_deal_scope_ok(organization_id, deal_id, 'view'));
  end if;
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'projects' and policyname = 'projects_deal_scope_update') then
    create policy projects_deal_scope_update on public.projects as restrictive for update to authenticated
      using (deal_id is null
             or (not (select app.my_role_limited()) and not (select app.my_pipeline_limited()))
             or app.project_deal_scope_ok(organization_id, deal_id, 'edit'))
      with check (deal_id is null
                  or (not (select app.my_role_limited()) and not (select app.my_pipeline_limited()))
                  or app.project_deal_scope_ok(organization_id, deal_id, 'edit'));
  end if;
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'projects' and policyname = 'projects_deal_scope_delete') then
    create policy projects_deal_scope_delete on public.projects as restrictive for delete to authenticated
      using (deal_id is null
             or (not (select app.my_role_limited()) and not (select app.my_pipeline_limited()))
             or app.project_deal_scope_ok(organization_id, deal_id, 'delete'));
  end if;
end;
$$;

-- Progress: counts as the server, for the ids of projects the caller reads under RLS
create or replace function app.project_progress_counts(p_org uuid, p_ids uuid[])
returns table (project_id uuid, total integer, done integer)
language plpgsql stable security definer
set search_path = ''
as $$
begin
  if not app.is_member(p_org) then
    return;
  end if;
  return query
    select p.id,
           count(t.id) filter (where t.status <> 'cancelled')::integer,
           count(t.id) filter (where t.status = 'done')::integer
      from public.projects p
      left join public.tasks t on t.organization_id = p.organization_id and t.project_id = p.id and t.deleted_at is null
     where p.organization_id = p_org and p.id = any(p_ids)
     group by p.id;
end;
$$;
revoke all on function app.project_progress_counts(uuid, uuid[]) from public, anon;
grant execute on function app.project_progress_counts(uuid, uuid[]) to authenticated;

create or replace function public.project_progress(p_org uuid, p_ids uuid[])
returns table (project_id uuid, total integer, done integer)
language plpgsql stable security invoker
set search_path = ''
as $$
declare
  v_ids uuid[];
begin
  if coalesce(cardinality(p_ids), 0) > 500 then
    raise exception 'too many projects' using errcode = 'P0001', hint = 'projects:too_many';
  end if;
  -- the projects the caller reads (RLS, the restrictive policies included)
  select coalesce(array_agg(p.id), '{}') into v_ids
    from public.projects p where p.organization_id = p_org and p.id = any(p_ids);
  return query select c.project_id, c.total, c.done from app.project_progress_counts(p_org, v_ids) c;
end;
$$;
revoke all on function public.project_progress(uuid, uuid[]) from public, anon;
grant execute on function public.project_progress(uuid, uuid[]) to authenticated;

-- ----------------------------------------------------------------------------
-- L3: a manager's reach leaves out owners and admins
-- ----------------------------------------------------------------------------
create or replace function app.time_entry_access(p_org uuid, p_user uuid) returns boolean
language plpgsql stable security definer
set search_path = ''
as $$
declare
  v_role public.membership_role := app.role_in(p_org);
begin
  if v_role is null then
    return false;
  end if;
  if v_role in ('owner', 'admin') then
    return true;
  end if;
  if p_user is not null and p_user = auth.uid() then
    return true;
  end if;
  -- review L3: a team manager sees the hours of the people in teams they manage, never an owner's or an admin's
  if v_role = 'manager' and p_user is not null then
    return not exists (select 1 from public.memberships m
                        where m.organization_id = p_org and m.user_id = p_user and m.role in ('owner', 'admin'))
       and exists (select 1 from public.team_members tm
                    join public.teams t on t.id = tm.team_id and t.organization_id = p_org
                   where tm.user_id = p_user and app.manages_team(tm.team_id));
  end if;
  return false;
end;
$$;
revoke all on function app.time_entry_access(uuid, uuid) from public, anon;
grant execute on function app.time_entry_access(uuid, uuid) to authenticated;

-- ----------------------------------------------------------------------------
-- L2: an entry with a task takes the task's project
-- ----------------------------------------------------------------------------
create or replace function app.time_entries_guard() returns trigger
language plpgsql security definer
set search_path = ''
as $$
declare
  v_zone text;
  v_task_project uuid;
begin
  if auth.uid() is not null and not app.is_member(new.organization_id) then
    return new;
  end if;
  if auth.uid() is not null then
    if not coalesce(app.org_has_feature(new.organization_id, 'time_tracking'), false) then
      raise exception 'time tracking is not in the plan' using errcode = 'P0001', hint = 'feature:time_tracking';
    end if;
    if tg_op = 'INSERT' and not exists (select 1 from public.memberships m
                                         where m.organization_id = new.organization_id and m.user_id = new.user_id
                                           and m.status = 'active' and m.role <> 'viewer') then
      raise exception 'the person is not an active member' using errcode = 'P0001', hint = 'time_entry:user';
    end if;
    -- a person starts a stopwatch only now, and only stops one
    if tg_op = 'INSERT' then
      if new.running_since is not null then
        new.running_since := now();
        new.minutes := null;
        select o.timezone into v_zone from public.organizations o where o.id = new.organization_id;
        new.entry_date := (now() at time zone coalesce(v_zone, 'Asia/Jerusalem'))::date;
      end if;
    elsif new.running_since is not null and new.running_since is distinct from old.running_since then
      raise exception 'a stopwatch cannot be moved' using errcode = 'P0001', hint = 'time_entry:running';
    end if;
  end if;
  -- review L2: an entry of a task always names the task's project; another project is refused
  if new.task_id is not null
     and (tg_op = 'INSERT' or new.task_id is distinct from old.task_id or new.project_id is distinct from old.project_id) then
    select t.project_id into v_task_project
      from public.tasks t where t.organization_id = new.organization_id and t.id = new.task_id;
    if found then
      if new.project_id is not null and new.project_id is distinct from v_task_project
         and (tg_op = 'INSERT' or new.project_id is distinct from old.project_id or new.task_id is distinct from old.task_id) then
        raise exception 'the task belongs to another project' using errcode = 'P0001', hint = 'time_entry:project';
      end if;
      new.project_id := v_task_project;
    end if;
  end if;
  return new;
end;
$$;
revoke all on function app.time_entries_guard() from public, anon, authenticated, service_role;

-- ----------------------------------------------------------------------------
-- L4: a done task's event keeps the task id only
-- ----------------------------------------------------------------------------
create or replace function app.tasks_project_events() returns trigger
language plpgsql security definer
set search_path = ''
as $$
declare
  v_actor uuid := auth.uid();
begin
  if new.project_id is null or new.status <> 'done' or old.status = 'done' then
    return null;
  end if;
  if v_actor is not null and not exists (select 1 from auth.users u where u.id = v_actor) then
    v_actor := null;
  end if;
  -- review L4: the id only; the card reads the task's title under the reader's own rights
  insert into public.project_events (organization_id, project_id, kind, actor_id, detail)
  values (new.organization_id, new.project_id, 'task_done', v_actor, jsonb_build_object('task_id', new.id));
  return null;
end;
$$;
revoke all on function app.tasks_project_events() from public, anon, authenticated, service_role;

-- ----------------------------------------------------------------------------
-- L5: a sub-task's project is its parent's
-- ----------------------------------------------------------------------------
create or replace function app.tasks_subtask_project() returns trigger
language plpgsql security definer
set search_path = ''
as $$
declare
  v_parent_project uuid;
begin
  if new.parent_task_id is null then
    return new;
  end if;
  -- an outsider gets RLS's plain 42501
  if auth.uid() is not null and not app.is_member(new.organization_id) then
    return new;
  end if;
  if tg_op = 'UPDATE' and new.project_id is not distinct from old.project_id
     and new.parent_task_id is not distinct from old.parent_task_id then
    return new;
  end if;
  select t.project_id into v_parent_project
    from public.tasks t where t.organization_id = new.organization_id and t.id = new.parent_task_id;
  if not found then
    return new;
  end if;
  if tg_op = 'INSERT' and new.project_id is null then
    new.project_id := v_parent_project;
  elsif new.project_id is distinct from v_parent_project then
    raise exception 'a sub-task belongs to its parent''s project' using errcode = 'P0001', hint = 'task:subtask_project';
  end if;
  return new;
end;
$$;
revoke all on function app.tasks_subtask_project() from public, anon, authenticated, service_role;
create or replace trigger tasks_subtask_project before insert or update of project_id, parent_task_id on public.tasks
  for each row execute function app.tasks_subtask_project();

create or replace function app.tasks_project_follow() returns trigger
language plpgsql security definer
set search_path = ''
as $$
declare
  v_claims text;
begin
  if new.project_id is not distinct from old.project_id then
    return null;
  end if;
  v_claims := current_setting('request.jwt.claims', true);
  if v_claims is not null and v_claims <> '' then
    perform set_config('request.jwt.claims', '', true);
  end if;
  -- the sub-tasks follow their parent (one level: a sub-task has none of its own)
  update public.tasks t set project_id = new.project_id
   where t.organization_id = new.organization_id and t.parent_task_id = new.id
     and t.project_id is distinct from new.project_id;
  -- the hours on the task follow its project (app.time_entries_guard sets the task's project)
  update public.time_entries e set project_id = new.project_id
   where e.organization_id = new.organization_id and e.task_id = new.id
     and e.project_id is distinct from new.project_id;
  if v_claims is not null and v_claims <> '' then
    perform set_config('request.jwt.claims', v_claims, true);
  end if;
  return null;
end;
$$;
revoke all on function app.tasks_project_follow() from public, anon, authenticated, service_role;
create or replace trigger tasks_project_follow after update of project_id on public.tasks
  for each row execute function app.tasks_project_follow();

-- ----------------------------------------------------------------------------
-- L6: the template's tasks link only records the caller reads
-- ----------------------------------------------------------------------------
create or replace function app.project_link_readable(p_org uuid, p_type text, p_id uuid) returns boolean
language plpgsql stable security definer
set search_path = ''
as $$
declare
  v_row record;
begin
  if p_id is null then
    return true;
  end if;
  if auth.uid() is null then
    return false;
  end if;
  if p_type = 'deal' then
    select d.owner_id, d.team_id, d.created_by, d.pipeline_id into v_row from public.deals d where d.organization_id = p_org and d.id = p_id;
  elsif p_type = 'contact' then
    select c.owner_id, c.team_id, c.created_by, null::uuid as pipeline_id into v_row from public.contacts c where c.organization_id = p_org and c.id = p_id;
  elsif p_type = 'company' then
    select c.owner_id, c.team_id, c.created_by, null::uuid as pipeline_id into v_row from public.companies c where c.organization_id = p_org and c.id = p_id;
  else
    return false;
  end if;
  if not found then
    return false;
  end if;
  return (coalesce(app.can_read_record(p_org, v_row.owner_id, v_row.team_id), false)
          or exists (select 1 from app.deputy_readable(p_type) r where r.organization_id = p_org and r.id = p_id))
     and coalesce(app.my_record_scope_ok(p_org, p_type, 'view', v_row.owner_id, v_row.team_id, v_row.created_by, v_row.pipeline_id), false);
end;
$$;
revoke all on function app.project_link_readable(uuid, text, uuid) from public, anon, authenticated, service_role;

create or replace function app.project_apply_template(p_org uuid, p_project uuid, p_template uuid) returns integer
language plpgsql security definer
set search_path = ''
as $$
declare
  v_owner uuid;
  v_team uuid;
  v_applied timestamptz;
  v_deal uuid;
  v_contact uuid;
  v_company uuid;
begin
  select p.owner_id, p.team_id, p.template_applied_at, p.deal_id, p.contact_id, p.company_id
    into v_owner, v_team, v_applied, v_deal, v_contact, v_company
    from public.projects p where p.organization_id = p_org and p.id = p_project;
  if not found or not app.can_edit_record(p_org, v_owner, v_team) then
    raise exception 'not permitted' using errcode = '42501';
  end if;
  -- review L6: the tasks link the project's deal, contact and company; the caller must read each of them
  if not app.project_link_readable(p_org, 'deal', v_deal)
     or not app.project_link_readable(p_org, 'contact', v_contact)
     or not app.project_link_readable(p_org, 'company', v_company) then
    raise exception 'not permitted' using errcode = '42501';
  end if;
  if not coalesce(app.org_has_feature(p_org, 'projects'), false) then
    raise exception 'projects are not in the plan' using errcode = 'P0001', hint = 'feature:projects';
  end if;
  if v_applied is not null then
    raise exception 'a template was applied already' using errcode = 'P0001', hint = 'project:template_applied';
  end if;
  return app.project_apply_template_core(p_org, p_project, p_template);
end;
$$;
revoke all on function app.project_apply_template(uuid, uuid, uuid) from public, anon, service_role;
grant execute on function app.project_apply_template(uuid, uuid, uuid) to authenticated;

create or replace function public.project_create(
  p_org uuid, p_name text default null, p_deal uuid default null, p_template uuid default null,
  p_owner uuid default null, p_start date default null
) returns uuid
language plpgsql
set search_path = ''
as $$
declare
  v_deal_name text;
  v_deal_status text;
  v_contact uuid;
  v_company uuid;
  v_team uuid;
  v_stage uuid;
  v_due_days integer;
  v_zone text;
  v_start date;
  v_id uuid;
begin
  if p_deal is not null then
    select d.name, d.status::text, d.contact_id, d.company_id, d.team_id into v_deal_name, v_deal_status, v_contact, v_company, v_team
      from public.deals d where d.organization_id = p_org and d.id = p_deal and d.deleted_at is null;
    if not found then
      raise exception 'the deal cannot be linked' using errcode = 'P0001', hint = 'project:link';
    end if;
    if v_deal_status <> 'won' then
      raise exception 'only a won deal makes a project' using errcode = 'P0001', hint = 'project:deal_not_won';
    end if;
    -- review L6: the deal's contact and company are linked only when the caller reads them (RLS)
    if v_contact is not null and not exists (select 1 from public.contacts c
                                              where c.organization_id = p_org and c.id = v_contact and c.deleted_at is null) then
      v_contact := null;
    end if;
    if v_company is not null and not exists (select 1 from public.companies c
                                              where c.organization_id = p_org and c.id = v_company and c.deleted_at is null) then
      v_company := null;
    end if;
  end if;
  if p_template is not null then
    select t.stage_id, t.due_days into v_stage, v_due_days
      from public.project_templates t where t.organization_id = p_org and t.id = p_template and t.is_active;
    if not found then
      raise exception 'the template is not available' using errcode = 'P0001', hint = 'project:template';
    end if;
  end if;
  select o.timezone into v_zone from public.organizations o where o.id = p_org;
  v_start := coalesce(p_start, (now() at time zone coalesce(v_zone, 'Asia/Jerusalem'))::date);
  insert into public.projects (organization_id, name, deal_id, contact_id, company_id, stage_id, template_id, owner_id, team_id, start_date, due_date)
  values (p_org,
          left(coalesce(nullif(btrim(p_name), ''), v_deal_name), 200),
          p_deal, v_contact, v_company, v_stage, p_template,
          coalesce(p_owner, auth.uid()),
          v_team, v_start,
          case when v_due_days is not null then v_start + v_due_days end)
  returning id into v_id;
  if p_template is not null then
    perform app.project_apply_template(p_org, v_id, p_template);
  end if;
  return v_id;
end;
$$;
revoke all on function public.project_create(uuid, text, uuid, uuid, uuid, date) from public, anon;
grant execute on function public.project_create(uuid, text, uuid, uuid, uuid, date) to authenticated;

-- ----------------------------------------------------------------------------
-- L8: a stage's kind moves completed_at of its projects
-- ----------------------------------------------------------------------------
create or replace function app.project_stages_kind_follow() returns trigger
language plpgsql security definer
set search_path = ''
as $$
declare
  v_claims text;
begin
  if new.kind is not distinct from old.kind then
    return null;
  end if;
  v_claims := current_setting('request.jwt.claims', true);
  if v_claims is not null and v_claims <> '' then
    perform set_config('request.jwt.claims', '', true);
  end if;
  -- app.projects_guard sets completed_at by the stage's kind on every write
  update public.projects p set stage_id = p.stage_id
   where p.organization_id = new.organization_id and p.stage_id = new.id
     and (p.completed_at is null) = (new.kind = 'done');
  if v_claims is not null and v_claims <> '' then
    perform set_config('request.jwt.claims', v_claims, true);
  end if;
  return null;
end;
$$;
revoke all on function app.project_stages_kind_follow() from public, anon, authenticated, service_role;
create or replace trigger project_stages_kind_follow after update of kind on public.project_stages
  for each row execute function app.project_stages_kind_follow();

-- ----------------------------------------------------------------------------
-- L1: the stages' order in one call (020545's body plus 'project_stages')
-- ----------------------------------------------------------------------------
create or replace function public.reorder_positions(p_table text, p_org uuid, p_ids uuid[]) returns integer
language plpgsql volatile security invoker
set search_path = ''
as $$
declare
  v_seen integer;
  v_due integer;
  v_done integer;
begin
  if p_table is null or p_table not in (
       'stages', 'lead_statuses', 'field_definitions', 'disqualify_reasons', 'deal_loss_reasons', 'record_type_options',
       'whatsapp_templates', 'product_categories', 'product_units', 'deal_contact_roles', 'lead_routing_rules',
       'contact_relation_types', 'activity_types', 'project_stages') then
    raise exception 'this list cannot be reordered here' using errcode = '22023', hint = 'reorder:table';
  end if;
  if p_ids is null or cardinality(p_ids) = 0 or cardinality(p_ids) > 500
     or cardinality(p_ids) <> (select count(distinct x) from unnest(p_ids) x) then
    raise exception 'invalid order' using errcode = '22023', hint = 'reorder:table';
  end if;
  -- every id must be a row of this business the caller sees
  execute format('select count(*)::int from public.%I t where t.organization_id = $1 and t.id = any($2)', p_table)
    into v_seen using p_org, p_ids;
  if v_seen <> cardinality(p_ids) then
    raise exception 'not found or not permitted' using errcode = '42501';
  end if;
  execute format(
    'select count(*)::int from public.%I t join unnest($2::uuid[]) with ordinality as o(id, n) on o.id = t.id
      where t.organization_id = $1 and t.position is distinct from (o.n - 1)::integer', p_table)
    into v_due using p_org, p_ids;
  execute format(
    'update public.%I t set position = (o.n - 1)::integer
       from unnest($2::uuid[]) with ordinality as o(id, n)
      where t.organization_id = $1 and t.id = o.id and t.position is distinct from (o.n - 1)::integer', p_table)
    using p_org, p_ids;
  get diagnostics v_done = row_count;
  -- an update RLS filtered out answers no error: refuse the whole order instead of half of it
  if v_done < v_due then
    raise exception 'not permitted' using errcode = '42501';
  end if;
  return v_done;
end;
$$;
revoke all on function public.reorder_positions(text, uuid, uuid[]) from public, anon;
grant execute on function public.reorder_positions(text, uuid, uuid[]) to authenticated;

notify pgrst, 'reload schema';
