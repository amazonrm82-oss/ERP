-- =============================================================================
-- AUT-11: versions of an automation, with "go back to a version"
-- =============================================================================
-- Owner's answers (30 November 2026): (580) א keep the last 20 versions of each automation, with "go back to a version";
-- (579) א a waiting run continues with the version it started with (AUT-10 keeps a copy of the steps with the wait).
-- * app.automation_versions (schema app: RLS on, no policies, no grants): one row per saved state of a rule: its name,
--   record type, trigger, trigger settings, conditions and steps, whether it was on at that save, who saved it (auth.uid(),
--   null for a server write) and when, and the version it was restored from (when a restore made it). version_no counts
--   1, 2, 3 ... per rule and is never reused.
-- * The AFTER trigger automations_versions (app.automation_versions_record, definer) writes a version on an insert and on an
--   update of name, trigger_type, trigger_config, conditions or actions whose content differs from the latest version.
--   Switching a rule on or off is not a version (the screen's own button, audited as before). The automation row's own
--   lock orders concurrent saves, so version_no = latest + 1 is safe.
-- * Keeping 20: app.automation_versions_prune(org, rule) is called after each new version. Here it is a no-op; its body
--   that removes the versions older than the newest 20 is in 20261006021422_automation_versions_prune.sql, a file the
--   owner pastes by hand (the connector stops on a delete). Until then every version is kept, which only costs space.
-- * Every rule saved before this migration gets version 1 from its current state (who: its last editor, else its maker;
--   when: its updated_at).
-- * public.automation_runs.version_no (server only; the table has no client writes): the version the run ran, set by the
--   BEFORE INSERT trigger automation_runs_version (the rule's latest version at that moment).
-- * Reading: public.automation_versions(org, rule) (definer; app.can_manage_automations, the rule of the automations'
--   own policies, else []) answers the newest 20, newest first.
-- * Going back: public.automation_version_restore(org, rule, version_no) is INVOKER: it reads the version through the
--   definer helper app.automation_version_get (the same right check) and writes it with an ordinary update of the rule
--   under the caller's RLS, so every rule of a person's save holds (the policies, the conditions and flow checks, the
--   plan key of a flow step, the active-rules quota, the audit). The update makes a new version, marked restored_from;
--   the rule's on/off state is kept. A version equal to the current state answers {ok: true, unchanged: true}.
-- Every statement is safe to run twice. No drops, no row removal.
-- =============================================================================

create table if not exists app.automation_versions (
  id              uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations (id) on delete cascade,
  automation_id   uuid not null,
  version_no      integer not null check (version_no >= 1),
  name            text not null,
  entity_type     text not null,
  trigger_type    text not null,
  trigger_config  jsonb not null default '{}'::jsonb,
  conditions      jsonb not null default '[]'::jsonb,
  actions         jsonb not null default '[]'::jsonb,
  is_active       boolean not null,
  saved_by        uuid,
  saved_at        timestamptz not null default now(),
  restored_from   integer,
  unique (organization_id, id),
  unique (automation_id, version_no),
  foreign key (organization_id, automation_id) references public.automations (organization_id, id) on delete cascade
);
create index if not exists automation_versions_automation_idx on app.automation_versions (organization_id, automation_id);
alter table app.automation_versions enable row level security;
revoke all on app.automation_versions from public, anon, authenticated, service_role;

-- the version a run ran (server only)
alter table public.automation_runs add column if not exists version_no integer;

-- Keeping the newest 20 versions of a rule: a no-op here; 20261006021422_automation_versions_prune.sql (pasted by hand)
-- gives it the body that removes the older ones.
create or replace function app.automation_versions_prune(p_org uuid, p_automation uuid) returns void
language plpgsql security definer
set search_path = ''
as $$
begin
  perform 1;
end;
$$;
revoke all on function app.automation_versions_prune(uuid, uuid) from public, anon, authenticated, service_role;

create or replace function app.automation_versions_record() returns trigger
language plpgsql security definer
set search_path = ''
as $$
declare
  v_last app.automation_versions%rowtype;
  v_restored text := current_setting('app.automation_version_restored', true);
begin
  select * into v_last from app.automation_versions v
   where v.automation_id = new.id order by v.version_no desc limit 1;
  if v_last.id is not null
     and (v_last.name, v_last.trigger_type, v_last.trigger_config, v_last.conditions, v_last.actions)
         is not distinct from (new.name, new.trigger_type, new.trigger_config, new.conditions, new.actions) then
    return null;
  end if;
  insert into app.automation_versions (organization_id, automation_id, version_no, name, entity_type, trigger_type,
                                       trigger_config, conditions, actions, is_active, saved_by, restored_from)
  values (new.organization_id, new.id, coalesce(v_last.version_no, 0) + 1, new.name, new.entity_type, new.trigger_type,
          coalesce(new.trigger_config, '{}'::jsonb), coalesce(new.conditions, '[]'::jsonb), coalesce(new.actions, '[]'::jsonb),
          new.is_active, auth.uid(),
          case when v_restored ~ '^[0-9]{1,9}$' then v_restored::integer end);
  perform app.automation_versions_prune(new.organization_id, new.id);
  return null;
end;
$$;
revoke all on function app.automation_versions_record() from public, anon, authenticated, service_role;

create or replace trigger automations_versions after insert or update of name, trigger_type, trigger_config, conditions, actions
  on public.automations for each row execute function app.automation_versions_record();

-- every rule saved before: version 1 from its current state
insert into app.automation_versions (organization_id, automation_id, version_no, name, entity_type, trigger_type, trigger_config,
                                     conditions, actions, is_active, saved_by, saved_at)
select a.organization_id, a.id, 1, a.name, a.entity_type, a.trigger_type, coalesce(a.trigger_config, '{}'::jsonb),
       coalesce(a.conditions, '[]'::jsonb), coalesce(a.actions, '[]'::jsonb), a.is_active, coalesce(a.updated_by, a.created_by),
       a.updated_at
  from public.automations a
 where not exists (select 1 from app.automation_versions v where v.automation_id = a.id);

-- the version a run ran: the rule's latest at the run's start
create or replace function app.automation_runs_version() returns trigger
language plpgsql security definer
set search_path = ''
as $$
begin
  if new.version_no is null then
    new.version_no := (select max(v.version_no) from app.automation_versions v where v.automation_id = new.automation_id);
  end if;
  return new;
end;
$$;
revoke all on function app.automation_runs_version() from public, anon, authenticated, service_role;

create or replace trigger automation_runs_version before insert on public.automation_runs
  for each row execute function app.automation_runs_version();

-- ----------------------------------------------------------------------------
-- Reading the versions (the newest 20, newest first)
-- ----------------------------------------------------------------------------
create or replace function public.automation_versions(p_org uuid, p_automation uuid) returns jsonb
language plpgsql stable security definer
set search_path = ''
as $$
begin
  if p_org is null or p_automation is null or not app.can_manage_automations(p_org) then
    return '[]'::jsonb;
  end if;
  return coalesce((
    select jsonb_agg(jsonb_build_object(
             'version_no', v.version_no, 'name', v.name, 'trigger_type', v.trigger_type, 'trigger_config', v.trigger_config,
             'conditions', v.conditions, 'actions', v.actions, 'is_active', v.is_active, 'saved_by', v.saved_by,
             'saved_at', v.saved_at, 'restored_from', v.restored_from)
           order by v.version_no desc)
      from (select * from app.automation_versions x
             where x.organization_id = p_org and x.automation_id = p_automation
             order by x.version_no desc limit 20) v
  ), '[]'::jsonb);
end;
$$;
revoke all on function public.automation_versions(uuid, uuid) from public, anon, service_role;
grant execute on function public.automation_versions(uuid, uuid) to authenticated;

-- one version, for the restore (the same right check); null when it is not there
create or replace function app.automation_version_get(p_org uuid, p_automation uuid, p_version integer) returns jsonb
language sql stable security definer
set search_path = ''
as $$
  select jsonb_build_object('name', v.name, 'trigger_type', v.trigger_type, 'trigger_config', v.trigger_config,
                            'conditions', v.conditions, 'actions', v.actions)
    from app.automation_versions v
   where app.can_manage_automations(p_org)
     and v.organization_id = p_org and v.automation_id = p_automation and v.version_no = p_version
$$;
revoke all on function app.automation_version_get(uuid, uuid, integer) from public, anon, service_role;
grant execute on function app.automation_version_get(uuid, uuid, integer) to authenticated;

-- ----------------------------------------------------------------------------
-- Going back to a version: an ordinary save of the rule, under the caller's own rights
-- ----------------------------------------------------------------------------
create or replace function public.automation_version_restore(p_org uuid, p_automation uuid, p_version integer) returns jsonb
language plpgsql security invoker
set search_path = ''
as $$
declare
  v_version jsonb := app.automation_version_get(p_org, p_automation, p_version);
  v_id uuid;
  v_same boolean;
begin
  if v_version is null then
    return jsonb_build_object('ok', false, 'reason', 'not_found');
  end if;
  select (a.name, a.trigger_type, a.trigger_config, a.conditions, a.actions)
         is not distinct from (v_version ->> 'name', v_version ->> 'trigger_type', v_version -> 'trigger_config',
                               v_version -> 'conditions', v_version -> 'actions')
    into v_same
    from public.automations a where a.organization_id = p_org and a.id = p_automation;
  if v_same is null then
    return jsonb_build_object('ok', false, 'reason', 'not_found');
  end if;
  if v_same then
    return jsonb_build_object('ok', true, 'unchanged', true);
  end if;
  perform set_config('app.automation_version_restored', p_version::text, true);
  update public.automations a
     set name = v_version ->> 'name', trigger_type = v_version ->> 'trigger_type', trigger_config = v_version -> 'trigger_config',
         conditions = v_version -> 'conditions', actions = v_version -> 'actions'
   where a.organization_id = p_org and a.id = p_automation
  returning a.id into v_id;
  perform set_config('app.automation_version_restored', '', true);
  if v_id is null then
    return jsonb_build_object('ok', false, 'reason', 'not_found');
  end if;
  return jsonb_build_object('ok', true, 'unchanged', false);
end;
$$;
revoke all on function public.automation_version_restore(uuid, uuid, integer) from public, anon, service_role;
grant execute on function public.automation_version_restore(uuid, uuid, integer) to authenticated;
