-- =============================================================================
-- PRJ-02: the project card's timeline and progress
-- =============================================================================
-- * public.project_events: the project's own timeline, written only by the server (definer triggers): created, stage
--   (from and to stage names as they were), owner, due date, completed / reopened, and a project task marked done (its
--   title as it was). Ids and those names only; actor_id = the person whose write it was (null for a server write). Read
--   by whoever reads the project (the select runs the projects policy through the sub-select); no client writes; not
--   audited (it is itself a log). Cascades with the project.
-- * public.project_progress(org, ids): counts only (all live tasks of the project that are not cancelled, and the done
--   ones), whatever tasks the caller sees, for projects the caller reads (definer, app.can_read_record on the project's
--   owner and team, at most 500 ids, hint projects:too_many). The progress percent is done / total, worked out in the app.
-- No statement deletes; every statement is safe to run twice.

create table if not exists public.project_events (
  id              uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations (id) on delete cascade,
  project_id      uuid not null,
  kind            text not null check (kind in ('created', 'stage', 'owner', 'due', 'completed', 'reopened', 'task_done')),
  actor_id        uuid references auth.users (id) on delete set null,
  detail          jsonb not null default '{}'::jsonb check (jsonb_typeof(detail) = 'object'),
  created_at      timestamptz not null default now(),
  unique (organization_id, id),
  constraint project_events_project_fkey foreign key (organization_id, project_id)
    references public.projects (organization_id, id) on delete cascade
);
create index if not exists project_events_project_idx on public.project_events (organization_id, project_id, created_at desc);

comment on table public.project_events is 'PRJ-02: a project''s timeline, written only by the server; read by whoever reads the project';

alter table public.project_events enable row level security;
revoke all on public.project_events from anon, authenticated;
grant select on public.project_events to authenticated;

do $$
begin
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'project_events' and policyname = 'project_events_select') then
    create policy project_events_select on public.project_events for select to authenticated
      using (app.is_member(organization_id)
             and exists (select 1 from public.projects p
                          where p.organization_id = project_events.organization_id and p.id = project_events.project_id));
  end if;
end;
$$;

-- The project's own changes
create or replace function app.projects_events() returns trigger
language plpgsql security definer
set search_path = ''
as $$
declare
  v_actor uuid := auth.uid();
begin
  if v_actor is not null and not exists (select 1 from auth.users u where u.id = v_actor) then
    v_actor := null;
  end if;
  if tg_op = 'INSERT' then
    insert into public.project_events (organization_id, project_id, kind, actor_id, detail)
    values (new.organization_id, new.id, 'created', v_actor,
            jsonb_build_object('stage', (select s.name from public.project_stages s
                                          where s.organization_id = new.organization_id and s.id = new.stage_id),
                               'deal_id', new.deal_id));
    return null;
  end if;
  if new.stage_id is distinct from old.stage_id then
    insert into public.project_events (organization_id, project_id, kind, actor_id, detail)
    values (new.organization_id, new.id, 'stage', v_actor,
            jsonb_build_object(
              'from', (select s.name from public.project_stages s where s.organization_id = old.organization_id and s.id = old.stage_id),
              'to', (select s.name from public.project_stages s where s.organization_id = new.organization_id and s.id = new.stage_id)));
  end if;
  if new.completed_at is not null and old.completed_at is null then
    insert into public.project_events (organization_id, project_id, kind, actor_id) values (new.organization_id, new.id, 'completed', v_actor);
  elsif new.completed_at is null and old.completed_at is not null then
    insert into public.project_events (organization_id, project_id, kind, actor_id) values (new.organization_id, new.id, 'reopened', v_actor);
  end if;
  if new.owner_id is distinct from old.owner_id then
    insert into public.project_events (organization_id, project_id, kind, actor_id, detail)
    values (new.organization_id, new.id, 'owner', v_actor, jsonb_build_object('owner_id', new.owner_id));
  end if;
  if new.due_date is distinct from old.due_date then
    insert into public.project_events (organization_id, project_id, kind, actor_id, detail)
    values (new.organization_id, new.id, 'due', v_actor, jsonb_build_object('due_date', new.due_date));
  end if;
  return null;
end;
$$;
revoke all on function app.projects_events() from public, anon, authenticated, service_role;
create or replace trigger projects_events after insert or update on public.projects
  for each row execute function app.projects_events();

-- A project task marked done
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
  insert into public.project_events (organization_id, project_id, kind, actor_id, detail)
  values (new.organization_id, new.project_id, 'task_done', v_actor, jsonb_build_object('task_id', new.id, 'title', left(new.title, 200)));
  return null;
end;
$$;
revoke all on function app.tasks_project_events() from public, anon, authenticated, service_role;
create or replace trigger tasks_project_events after update of status on public.tasks
  for each row execute function app.tasks_project_events();

-- Progress: counts only, for projects the caller reads
create or replace function public.project_progress(p_org uuid, p_ids uuid[])
returns table (project_id uuid, total integer, done integer)
language plpgsql stable security definer
set search_path = ''
as $$
begin
  if coalesce(cardinality(p_ids), 0) > 500 then
    raise exception 'too many projects' using errcode = 'P0001', hint = 'projects:too_many';
  end if;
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
       and app.can_read_record(p.organization_id, p.owner_id, p.team_id)
     group by p.id;
end;
$$;
revoke all on function public.project_progress(uuid, uuid[]) from public, anon;
grant execute on function public.project_progress(uuid, uuid[]) to authenticated;

-- projects made before this file get their "created" line
insert into public.project_events (organization_id, project_id, kind, actor_id, created_at)
select p.organization_id, p.id, 'created', p.created_by, p.created_at
  from public.projects p
 where not exists (select 1 from public.project_events e where e.organization_id = p.organization_id and e.project_id = p.id);

notify pgrst, 'reload schema';
