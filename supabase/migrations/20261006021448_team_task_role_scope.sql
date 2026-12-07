-- =============================================================================
-- Weekly review of 7 December 2026: RVW-160 (team tasks and custom roles)
-- =============================================================================
-- RVW-160 (medium): PRM-03's custom role was not asked by the team-task paths. public.take_task (020490's body) now
-- refuses (42501, as for any task the caller may not take) when the caller's custom role does not let them see the task
-- (app.role_scope_covers 'task' 'view'), or, for an unowned task, does not let them hand it over into their name
-- ('task' 'reassign'): the rule take_lead got in 021443. app.notify_team_task (020505's body) tells only the team's members
-- whose custom role lets them see the task (app.user_role_scope_covers, as app.intake_unowned_recipients), so the bell no
-- longer names a task the lists hide. Owners, admins and members without a custom role are unchanged.
-- Redefined functions keep their grants (create or replace). Every statement is safe to run twice; no statement deletes.

-- 020490's body; RVW-160 (marked)
create or replace function public.take_task(p_org uuid, p_task uuid) returns jsonb
language plpgsql security definer
set search_path = ''
as $$
declare
  v_user uuid := auth.uid();
  v_task record;
  v_owner uuid;
begin
  if v_user is null or p_org is null or p_task is null
     or coalesce(app.membership_role(p_org) not in ('owner', 'admin', 'manager', 'member'), true)
     or not app.org_writable(p_org) then
    raise exception 'not permitted' using errcode = '42501';
  end if;
  -- RVW-160: the creator too, for the custom-role scope
  select t.id, t.owner_id, t.team_id, t.status, t.deleted_at, t.created_by into v_task
    from public.tasks t where t.organization_id = p_org and t.id = p_task;
  -- a task that is not a team task of the caller's (or is gone) is not theirs to take
  if v_task.id is null or v_task.team_id is null or not app.may_assign_team_task(p_org, v_task.team_id) then
    raise exception 'not permitted' using errcode = '42501';
  end if;
  -- RVW-160 (PRM-03, as take_lead in 021443): the caller's custom role must let them see the task, and taking an unowned
  -- task is a hand-over into their name (its reassign scope covers the task as it is)
  if not app.role_scope_covers(p_org, 'task', 'view', v_task.owner_id, v_task.team_id, v_task.created_by)
     or (v_task.owner_id is null and not app.role_scope_covers(p_org, 'task', 'reassign', null, v_task.team_id, v_task.created_by)) then
    raise exception 'not permitted' using errcode = '42501';
  end if;
  if v_task.owner_id = v_user then
    return jsonb_build_object('ok', true, 'owner_id', v_user);
  end if;
  if v_task.deleted_at is not null or v_task.status <> 'open' then
    return jsonb_build_object('ok', false, 'reason', 'closed');
  end if;
  if exists (select 1 from app.intake_callback_tasks ct where ct.organization_id = p_org and ct.task_id = p_task) then
    return jsonb_build_object('ok', false, 'reason', 'lead');
  end if;
  if v_task.owner_id is not null then
    return jsonb_build_object('ok', false, 'reason', 'taken');
  end if;

  -- first one wins: a second caller waits for the row lock, then finds an owner and updates nothing
  update public.tasks t set owner_id = v_user
   where t.organization_id = p_org and t.id = p_task and t.owner_id is null and t.status = 'open' and t.deleted_at is null
  returning t.owner_id into v_owner;
  if v_owner is null then
    select t.owner_id, t.status, t.deleted_at into v_task from public.tasks t where t.organization_id = p_org and t.id = p_task;
    if v_task.deleted_at is not null or v_task.status <> 'open' then
      return jsonb_build_object('ok', false, 'reason', 'closed');
    end if;
    return jsonb_build_object('ok', false, 'reason', 'taken');
  end if;
  -- the task stays the team's (a new owner would otherwise bring their own default team)
  update public.tasks t set team_id = v_task.team_id
   where t.organization_id = p_org and t.id = p_task and t.team_id is distinct from v_task.team_id;
  return jsonb_build_object('ok', true, 'owner_id', v_user);
end;
$$;

-- 020505's body; RVW-160 (marked)
create or replace function app.notify_team_task() returns trigger
language plpgsql security definer
set search_path = ''
as $$
begin
  if new.owner_id is not null or new.team_id is null or new.status <> 'open' or new.deleted_at is not null or auth.uid() is null
     or coalesce(current_setting('app.automation_running', true), '') = 'on'
     or new.recurrence_source_id is not null then
    return null;
  end if;
  insert into public.notifications (organization_id, user_id, type, title, body, entity_type, entity_id)
  select new.organization_id, m.user_id, 'assigned', left('משימת צוות: ' || new.title, 200), 'מי שלוקח ראשון הופך לאחראי', 'task', new.id
    from public.team_members tm
    join public.memberships m on m.organization_id = tm.organization_id and m.user_id = tm.user_id
   where tm.organization_id = new.organization_id and tm.team_id = new.team_id
     and m.status = 'active' and m.seat_type = 'full' and m.role in ('owner', 'admin', 'manager', 'member')
     and m.user_id <> auth.uid()
     -- RVW-160 (PRM-03, as app.intake_unowned_recipients): only members whose custom role lets them see the task
     and app.user_role_scope_covers(new.organization_id, m.user_id, 'task', 'view', null, new.team_id, new.created_by);
  return null;
end;
$$;
