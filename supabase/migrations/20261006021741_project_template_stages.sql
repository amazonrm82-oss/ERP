-- =============================================================================
-- PRJ-01 / PRJ-03, owner (933) ב: project stages per template (a board for each template)
-- =============================================================================
-- Owner, 27 December 2026, answer (933) ב: "שיפוץ ותוכנית טיפול לא חולקים שלבים": each project template may have stages
-- of its own, and its projects move on its own board. Additive, no row is rewritten:
-- * public.project_stages.template_id (insert only; composite FK to the template, on delete cascade; added not valid here
--   and validated in 20261006021743_project_files_validate). A stage with no template is on the business-wide board, the
--   list every business already has (seeded as before). A template's board is its own stages once it has any, else the
--   business-wide board: so every existing template and project keeps working with the stages it stands in today.
-- * Names are unique per board (new index project_stages_board_name_key). The old index project_stages_name_key (unique per
--   business) is dropped by 20261006021744_project_stages_name_index, a separate file TO BE PASTED BY HAND (the connector
--   stops on a drop statement); until it runs, two boards cannot hold the same stage name (23505, "the name is taken").
-- * At most 30 stages per board (app.project_stages_guard, 021679's body; the count is per board now).
-- * app.project_stage_on_board(org, stage, template) / app.project_board_start(org, template) (definers, members only):
--   the board rule and a template's start stage on its board (the template's start stage while it is on the board, else
--   the board's first open stage, else its first stage).
-- * app.projects_guard (021718's body, which keeps transfer_records' and a merge's moves past the key): the default stage is the board's start; a person's or the server's insert, or a
--   change of the stage or the template, must leave the project on its template's board (hint project:stage_board).
--   Existing projects are not judged again until their stage changes.
-- * app.project_templates_guard (021679's body): a start stage set or changed must be on the template's board (hint
--   project_template:stage). A new BEFORE DELETE trigger refuses removing a template while a project stands in one of its
--   own stages (hint project_template:in_use; the business's own deletion passes).
-- * app.project_apply_template_core (021679's body): a project that stands off the applied template's board moves to the
--   board's start stage. public.project_create and app.deals_project_auto (021685's bodies) take the start stage from
--   app.project_board_start; one line each.
-- * public.project_template_stages_init(org, template) (invoker: RLS and the guards decide): gives a template with no
--   stages of its own a copy of the business-wide board, and points its start stage at the copy of the same name.
-- No statement starts with drop; nothing is deleted; every statement is safe to run twice.

-- ----------------------------------------------------------------------------
-- The column
-- ----------------------------------------------------------------------------
alter table public.project_stages add column if not exists template_id uuid;
grant insert (template_id) on public.project_stages to authenticated;

do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'project_stages_template_fkey' and conrelid = 'public.project_stages'::regclass) then
    alter table public.project_stages add constraint project_stages_template_fkey foreign key (organization_id, template_id)
      references public.project_templates (organization_id, id) on delete cascade not valid;
  end if;
end;
$$;
create index if not exists project_stages_template_idx on public.project_stages (organization_id, template_id);
create unique index if not exists project_stages_board_name_key
  on public.project_stages (organization_id, coalesce(template_id, '00000000-0000-0000-0000-000000000000'::uuid), lower(name));

comment on column public.project_stages.template_id is 'PRJ-01 (933) ב: the template whose own board holds the stage; null = the business-wide board';

-- ----------------------------------------------------------------------------
-- The board rule
-- ----------------------------------------------------------------------------
-- The board of a template: its own stages once it has any; a project with no template, or a template with none of its own,
-- stands on the business-wide board (stages with no template).
create or replace function app.project_board_of(p_org uuid, p_template uuid) returns uuid
language sql stable security definer
set search_path = ''
as $$
  select case when p_template is not null
                   and exists (select 1 from public.project_stages s where s.organization_id = p_org and s.template_id = p_template)
              then p_template end;
$$;
revoke all on function app.project_board_of(uuid, uuid) from public, anon, authenticated, service_role;

create or replace function app.project_stage_on_board(p_org uuid, p_stage uuid, p_template uuid) returns boolean
language sql stable security definer
set search_path = ''
as $$
  select exists (select 1 from public.project_stages s
                  where s.organization_id = p_org and s.id = p_stage
                    and s.template_id is not distinct from app.project_board_of(p_org, p_template));
$$;
revoke all on function app.project_stage_on_board(uuid, uuid, uuid) from public, anon, authenticated, service_role;

-- The start stage of a template's board (null template = the business-wide board): the template's own start stage while it
-- is on the board, else the board's first open stage, else its first stage. Answers only a caller who is a member (or the
-- server).
create or replace function app.project_board_start(p_org uuid, p_template uuid) returns uuid
language plpgsql stable security definer
set search_path = ''
as $$
declare
  v_board uuid;
  v_start uuid;
begin
  if auth.uid() is not null and not app.is_member(p_org) then
    return null;
  end if;
  v_board := app.project_board_of(p_org, p_template);
  if p_template is not null then
    select t.stage_id into v_start from public.project_templates t where t.organization_id = p_org and t.id = p_template;
    if v_start is not null and app.project_stage_on_board(p_org, v_start, p_template) then
      return v_start;
    end if;
  end if;
  select s.id into v_start from public.project_stages s
   where s.organization_id = p_org and s.template_id is not distinct from v_board
   order by (s.kind <> 'open'), s.position, s.created_at, s.id
   limit 1;
  return v_start;
end;
$$;
revoke all on function app.project_board_start(uuid, uuid) from public, anon, service_role;
grant execute on function app.project_board_start(uuid, uuid) to authenticated;

-- ----------------------------------------------------------------------------
-- Stages: 30 per board (021679's body, the count per board)
-- ----------------------------------------------------------------------------
create or replace function app.project_stages_guard() returns trigger
language plpgsql security definer
set search_path = ''
as $$
begin
  if tg_op = 'DELETE' then
    -- a stage a project stands in cannot go (the projects' FK has no delete action; a clear message first)
    if auth.uid() is not null and app.is_admin(old.organization_id) and app.org_exists(old.organization_id)
       and exists (select 1 from public.projects p where p.organization_id = old.organization_id and p.stage_id = old.id) then
      raise exception 'the stage is in use' using errcode = 'P0001', hint = 'project_stage:in_use';
    end if;
    return old;
  end if;
  if auth.uid() is not null and not app.is_admin(new.organization_id) then
    return new;
  end if;
  if tg_op = 'INSERT' then
    perform pg_advisory_xact_lock(hashtextextended('project_stages:' || new.organization_id::text, 0));
    -- PRJ-01 (933) ב: 30 on each board (the business-wide one, or a template's own)
    if (select count(*) from public.project_stages s
         where s.organization_id = new.organization_id and s.template_id is not distinct from new.template_id) >= 30 then
      raise exception 'too many project stages' using errcode = 'P0001', hint = 'project_stages:max';
    end if;
  end if;
  return new;
end;
$$;
revoke all on function app.project_stages_guard() from public, anon, authenticated;

-- ----------------------------------------------------------------------------
-- Projects: the default stage and the board (021718's body: the outsider return, its two server moves, the key; then
-- the board's start stage and the board check)
-- ----------------------------------------------------------------------------
create or replace function app.projects_guard() returns trigger
language plpgsql security definer
set search_path = ''
as $$
declare
  v_kind text;
begin
  if auth.uid() is not null and not app.is_member(new.organization_id) then
    return new;
  end if;
  -- RVW-240 / RVW-245 (021718): two server moves pass the plan check, so a business that lost the key can still hand
  -- its projects over and merge records: public.transfer_records' owner move (its transaction-local settings name this
  -- business, the old and the new owner, and nothing else of the row changes), and a merge's move of the duplicate's
  -- links (app.merge_projects, inside a trigger, marked by app.project_merge_move; only contact_id or company_id change)
  if tg_op = 'UPDATE'
     and ((current_setting('app.owner_transfer_org', true) = new.organization_id::text
           and current_setting('app.owner_transfer_from', true) = old.owner_id::text
           and current_setting('app.owner_transfer_to', true) = new.owner_id::text
           and (to_jsonb(new) - array['owner_id', 'updated_at', 'updated_by']) = (to_jsonb(old) - array['owner_id', 'updated_at', 'updated_by']))
          or (pg_trigger_depth() > 1 and current_setting('app.project_merge_move', true) = 'on'
              and (to_jsonb(new) - array['contact_id', 'company_id', 'updated_at', 'updated_by'])
                  = (to_jsonb(old) - array['contact_id', 'company_id', 'updated_at', 'updated_by']))) then
    return new;
  end if;
  if auth.uid() is not null and not coalesce(app.org_has_feature(new.organization_id, 'projects'), false) then
    raise exception 'projects are not in the plan' using errcode = 'P0001', hint = 'feature:projects';
  end if;
  if new.stage_id is null then
    -- PRJ-01 (933) ב: the start of the project's board (its template's own, else the business-wide one)
    new.stage_id := app.project_board_start(new.organization_id, new.template_id);
  end if;
  -- PRJ-01 (933) ב: a project stands on its template's board; judged when it is made or its stage or template changes
  if (tg_op = 'INSERT' or new.stage_id is distinct from old.stage_id or new.template_id is distinct from old.template_id)
     and new.stage_id is not null
     and not app.project_stage_on_board(new.organization_id, new.stage_id, new.template_id) then
    raise exception 'the stage is not on the project''s board' using errcode = 'P0001', hint = 'project:stage_board';
  end if;
  select s.kind into v_kind from public.project_stages s where s.organization_id = new.organization_id and s.id = new.stage_id;
  if v_kind = 'done' then
    if tg_op = 'INSERT' or old.completed_at is null then
      new.completed_at := now();
    else
      new.completed_at := old.completed_at;
    end if;
  else
    new.completed_at := null;
  end if;
  -- completed_at and template_applied_at have no client grant: only the server writes them
  return new;
end;
$$;
revoke all on function app.projects_guard() from public, anon, authenticated;

-- ----------------------------------------------------------------------------
-- Templates: the start stage on the template's board (021679's body), and no removal while a project stands on its board
-- ----------------------------------------------------------------------------
create or replace function app.project_templates_guard() returns trigger
language plpgsql security definer
set search_path = ''
as $$
declare
  v_owner text;
begin
  if auth.uid() is not null and not app.is_admin(new.organization_id) then
    return new;
  end if;
  -- the key for adding, changing or switching on; switching one off (nothing else changed) never needs it
  if auth.uid() is not null and not coalesce(app.org_has_feature(new.organization_id, 'projects'), false)
     and not (tg_op = 'UPDATE' and old.is_active and not new.is_active
              and row(new.name, new.description, new.stage_id, new.due_days, new.tasks, new.auto_on_won, new.auto_pipeline_id)
                  is not distinct from row(old.name, old.description, old.stage_id, old.due_days, old.tasks, old.auto_on_won, old.auto_pipeline_id)) then
    raise exception 'projects are not in the plan' using errcode = 'P0001', hint = 'feature:projects';
  end if;
  -- a named task owner is an active non-viewer member when a person writes it (a later change keeps it; it falls back
  -- to the project's owner when the template is applied)
  if auth.uid() is not null and (tg_op = 'INSERT' or new.tasks is distinct from old.tasks) then
    for v_owner in select t ->> 'owner' from jsonb_array_elements(new.tasks) t where (t ->> 'owner') not in ('project', 'deal') loop
      if not exists (select 1 from public.memberships m
                      where m.organization_id = new.organization_id and m.user_id = v_owner::uuid
                        and m.status = 'active' and m.role <> 'viewer') then
        raise exception 'a task owner is not an active member' using errcode = 'P0001', hint = 'project_template:owner';
      end if;
    end loop;
  end if;
  -- PRJ-01 (933) ב: a start stage set or changed is on the template's board (its own stages once it has any); the FK's own
  -- set-null when the stage goes is never refused
  if new.stage_id is not null and (tg_op = 'INSERT' or new.stage_id is distinct from old.stage_id)
     and not app.project_stage_on_board(new.organization_id, new.stage_id, case when tg_op = 'INSERT' then null else new.id end) then
    raise exception 'the start stage is not on the template''s board' using errcode = 'P0001', hint = 'project_template:stage';
  end if;
  if tg_op = 'INSERT' then
    perform pg_advisory_xact_lock(hashtextextended('project_templates:' || new.organization_id::text, 0));
    if (select count(*) from public.project_templates t where t.organization_id = new.organization_id) >= 50 then
      raise exception 'too many project templates' using errcode = 'P0001', hint = 'project_templates:max';
    end if;
  end if;
  return new;
end;
$$;
revoke all on function app.project_templates_guard() from public, anon, authenticated;

create or replace function app.project_templates_delete_guard() returns trigger
language plpgsql security definer
set search_path = ''
as $$
begin
  -- its own stages go with it (cascade); a project standing in one of them keeps the template (a clear message first)
  if app.org_exists(old.organization_id)
     and exists (select 1 from public.projects p
                   join public.project_stages s on s.organization_id = p.organization_id and s.id = p.stage_id
                  where p.organization_id = old.organization_id and s.template_id = old.id) then
    raise exception 'projects stand on the template''s board' using errcode = 'P0001', hint = 'project_template:in_use';
  end if;
  return old;
end;
$$;
revoke all on function app.project_templates_delete_guard() from public, anon, authenticated;
create or replace trigger project_templates_delete_guard before delete on public.project_templates
  for each row execute function app.project_templates_delete_guard();

-- ----------------------------------------------------------------------------
-- A template's own board, copied from the business-wide one (invoker: the inserts are the caller's own)
-- ----------------------------------------------------------------------------
create or replace function public.project_template_stages_init(p_org uuid, p_template uuid) returns integer
language plpgsql
set search_path = ''
as $$
declare
  v_start_name text;
  v_count integer;
begin
  if not exists (select 1 from public.project_templates t where t.organization_id = p_org and t.id = p_template) then
    raise exception 'the template is not available' using errcode = 'P0001', hint = 'project:template';
  end if;
  -- two calls at once: the second waits and then answers project_template:has_stages, never a name clash
  perform pg_advisory_xact_lock(hashtextextended('project_template_stages:' || p_template::text, 0));
  if exists (select 1 from public.project_stages s where s.organization_id = p_org and s.template_id = p_template) then
    raise exception 'the template has stages of its own' using errcode = 'P0001', hint = 'project_template:has_stages';
  end if;
  select s.name into v_start_name from public.project_templates t
    join public.project_stages s on s.organization_id = t.organization_id and s.id = t.stage_id
   where t.organization_id = p_org and t.id = p_template;
  insert into public.project_stages (organization_id, template_id, name, position, kind, color)
  select s.organization_id, p_template, s.name, s.position, s.kind, s.color
    from public.project_stages s
   where s.organization_id = p_org and s.template_id is null
   order by s.position, s.created_at, s.id;
  get diagnostics v_count = row_count;
  -- the start stage follows to its copy (a change of the template: the key, as any template change)
  if v_start_name is not null and coalesce(app.org_has_feature(p_org, 'projects'), false) then
    update public.project_templates t
       set stage_id = (select s.id from public.project_stages s
                        where s.organization_id = p_org and s.template_id = p_template and s.name = v_start_name limit 1)
     where t.organization_id = p_org and t.id = p_template;
  end if;
  return v_count;
end;
$$;
revoke all on function public.project_template_stages_init(uuid, uuid) from public, anon;
grant execute on function public.project_template_stages_init(uuid, uuid) to authenticated;

-- ----------------------------------------------------------------------------
-- Applying a template, making a project, the automatic project: the board's start stage
-- ----------------------------------------------------------------------------
-- 021679's body; PRJ-01 (933) ב: the stage_id line of the final update
create or replace function app.project_apply_template_core(p_org uuid, p_project uuid, p_template uuid) returns integer
language plpgsql security definer
set search_path = ''
as $$
declare
  v_project public.projects%rowtype;
  v_template public.project_templates%rowtype;
  v_deal_owner uuid;
  v_zone text;
  v_item jsonb;
  v_owner uuid;
  v_day date;
  v_claims text := current_setting('request.jwt.claims', true);
  v_count integer := 0;
begin
  select * into v_project from public.projects p where p.organization_id = p_org and p.id = p_project for update;
  if not found or v_project.template_applied_at is not null then
    return 0;
  end if;
  select * into v_template from public.project_templates t where t.organization_id = p_org and t.id = p_template and t.is_active;
  if not found then
    return 0;
  end if;
  select d.owner_id into v_deal_owner from public.deals d where d.organization_id = p_org and d.id = v_project.deal_id;
  select o.timezone into v_zone from public.organizations o where o.id = p_org;
  if v_claims is not null and v_claims <> '' then
    perform set_config('request.jwt.claims', '', true);
  end if;
  for v_item in select value from jsonb_array_elements(v_template.tasks) loop
    v_owner := case v_item ->> 'owner'
                 when 'project' then v_project.owner_id
                 when 'deal' then coalesce(v_deal_owner, v_project.owner_id)
                 else (v_item ->> 'owner')::uuid
               end;
    if v_owner is not null and not exists (select 1 from public.memberships m
                                            where m.organization_id = p_org and m.user_id = v_owner
                                              and m.status = 'active' and m.role <> 'viewer') then
      v_owner := v_project.owner_id;
      if v_owner is not null and not exists (select 1 from public.memberships m
                                              where m.organization_id = p_org and m.user_id = v_owner
                                                and m.status = 'active' and m.role <> 'viewer') then
        v_owner := null;
      end if;
    end if;
    v_day := app.add_business_days(p_org, v_project.start_date + (v_item ->> 'days')::integer, 0);
    insert into public.tasks (organization_id, title, task_type, due_at, owner_id, team_id, deal_id, contact_id, company_id, project_id)
    values (p_org, v_item ->> 'title', v_item ->> 'type',
            (v_day + time '09:00') at time zone coalesce(v_zone, 'Asia/Jerusalem'),
            v_owner, v_project.team_id, v_project.deal_id, v_project.contact_id, v_project.company_id, p_project);
    v_count := v_count + 1;
  end loop;
  update public.projects p
     set template_applied_at = now(),
         template_id = p_template,
         -- PRJ-01 (933) ב: a project that stands off the template's board moves to the board's start stage
         stage_id = case when app.project_stage_on_board(p_org, p.stage_id, p_template) then p.stage_id
                         else coalesce(app.project_board_start(p_org, p_template), p.stage_id) end,
         due_date = coalesce(p.due_date, case when v_template.due_days is not null then p.start_date + v_template.due_days end)
   where p.organization_id = p_org and p.id = p_project;
  if v_claims is not null and v_claims <> '' then
    perform set_config('request.jwt.claims', v_claims, true);
  end if;
  return v_count;
end;
$$;
revoke all on function app.project_apply_template_core(uuid, uuid, uuid) from public, anon, authenticated, service_role;

-- 021685's body; PRJ-01 (933) ב: the start stage from app.project_board_start (one line)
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
    -- PRJ-01 (933) ב: the start stage of the template's own board (app.project_board_start)
    select app.project_board_start(p_org, t.id), t.due_days into v_stage, v_due_days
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

-- 021685's body; PRJ-01 (933) ב: the start stage from app.project_board_start (one line)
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
    -- PRJ-01 (933) ב: the start stage of the template's own board (app.project_board_start)
    select t.id, app.project_board_start(t.organization_id, t.id) as stage_id, t.due_days into v_template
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

notify pgrst, 'reload schema';
