-- =============================================================================
-- PRJ-01..PRJ-04 delta review fixes
-- =============================================================================
-- 1 app.tasks_subtask_project (021707's body plus one early return): a server write that clears a task's project
--   (pg_trigger_depth() > 1: the projects FK's set-null, or the release below) is never refused, so deleting a project
--   whose sub-task row is reached before its parent no longer fails with task:subtask_project.
-- 2 a restrictive INSERT policy projects_deal_scope_insert: a project is made on a deal only while the caller may edit
--   it under their custom role and pipeline rules (the same passes as the other three).
-- 3 app.time_entries_guard (021707's body, the task part): a task with no project keeps the project the entry names.
-- 4 app.project_link_readable (021707's body): a live REC-12 share (app.my_shares 'view') counts as reading the record.
-- 5 deleting a project keeps the hours of its surviving tasks: BEFORE DELETE trigger projects_release_tasks (definer)
--   first clears project_id on the project's tasks as the server (JWT claims set aside), so app.tasks_project_follow
--   clears it on their sub-tasks and on the hours on them; the time_entries FK's cascade then removes only hours that
--   named the project alone (no task). Skipped while the business itself is being deleted.
-- No statement starts with drop; nothing is deleted; every statement is safe to run twice.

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
  -- delta review 1: a server write that clears the project (the projects FK's set-null on a project's delete, or
  -- app.projects_release_tasks) reaches the rows in any order; never refuse it
  if tg_op = 'UPDATE' and new.project_id is null and pg_trigger_depth() > 1 then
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
    -- delta review 3: a task with no project keeps the project the entry names
    if found and v_task_project is not null then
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
          or exists (select 1 from app.deputy_readable(p_type) r where r.organization_id = p_org and r.id = p_id)
          -- delta review 4: a live REC-12 share, as the select rules read it
          or (p_type in ('deal', 'contact', 'company')
              and exists (select 1 from app.my_shares(p_type, 'view') s where s.organization_id = p_org and s.id = p_id)))
     and coalesce(app.my_record_scope_ok(p_org, p_type, 'view', v_row.owner_id, v_row.team_id, v_row.created_by, v_row.pipeline_id), false);
end;
$$;
revoke all on function app.project_link_readable(uuid, text, uuid) from public, anon, authenticated, service_role;

-- 2: a project is made on a deal only while the caller may edit it
do $$
begin
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'projects' and policyname = 'projects_deal_scope_insert') then
    create policy projects_deal_scope_insert on public.projects as restrictive for insert to authenticated
      with check (deal_id is null
                  or (not (select app.my_role_limited()) and not (select app.my_pipeline_limited()))
                  or app.project_deal_scope_ok(organization_id, deal_id, 'edit'));
  end if;
end;
$$;

-- 5: a deleted project releases its tasks first, so the hours on them stay
create or replace function app.projects_release_tasks() returns trigger
language plpgsql security definer
set search_path = ''
as $$
declare
  v_claims text;
begin
  if not app.org_exists(old.organization_id) then
    return old;
  end if;
  v_claims := current_setting('request.jwt.claims', true);
  if v_claims is not null and v_claims <> '' then
    perform set_config('request.jwt.claims', '', true);
  end if;
  -- parents first, so each sub-task is carried by its parent's follow trigger
  update public.tasks t set project_id = null
   where t.organization_id = old.organization_id and t.project_id = old.id and t.parent_task_id is null;
  update public.tasks t set project_id = null
   where t.organization_id = old.organization_id and t.project_id = old.id;
  -- hours on a task that has no project of its own but named this one
  update public.time_entries e set project_id = null
   where e.organization_id = old.organization_id and e.project_id = old.id and e.task_id is not null;
  if v_claims is not null and v_claims <> '' then
    perform set_config('request.jwt.claims', v_claims, true);
  end if;
  return old;
end;
$$;
revoke all on function app.projects_release_tasks() from public, anon, authenticated, service_role;
create or replace trigger projects_release_tasks before delete on public.projects
  for each row execute function app.projects_release_tasks();
