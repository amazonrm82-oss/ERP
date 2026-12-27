-- =============================================================================
-- RVW-244 (weekly review of 27 December 2026): a project with hours logged on it is never deleted
-- =============================================================================
-- app.projects_release_tasks (021687's body plus one refusal): a project that holds time entries of its own (task_id null,
-- which the FK time_entries_project_fkey would remove by cascade) is refused with hint project:has_hours, for every writer,
-- before anything is released; the person marks it done instead. Hours on its tasks were already kept (released to the
-- task). The business's own deletion still removes everything. Lead's choice: refuse (the review's first option) rather
-- than keep the hours with no subject, because time_entries_subject requires a project or a task and PRJ-05 reads them by
-- project.
-- No statement starts with drop, no row is deleted; every statement is safe to run twice.

-- 021687's body plus the RVW-244 refusal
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
  -- RVW-244 (021720): hours logged on the project itself (no task) would go with it by the FK's cascade, and they are other
  -- people's records of their work: such a project is never deleted (mark it done instead). Only the business's own
  -- deletion (above) takes them.
  if exists (select 1 from public.time_entries e
              where e.organization_id = old.organization_id and e.project_id = old.id and e.task_id is null) then
    raise exception 'the project has hours logged on it' using errcode = 'P0001', hint = 'project:has_hours';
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
