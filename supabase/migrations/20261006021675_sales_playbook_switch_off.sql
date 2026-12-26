-- =============================================================================
-- PLB-01 / PLB-02 review: switching off needs no plan key
-- =============================================================================
-- The safe side, as SGN-01's templates and FLD-11's rules: a business that lost the key may still make an item optional
-- (stage_checklist_items.is_required true -> false, nothing else changed) and switch a call script off (call_scripts.is_active
-- true -> false, nothing else changed); removing already needed no key. Adding, changing and switching on still need it.
-- The bodies of 021671 / 021672 plus that one early return. No destructive statement; safe to run twice.

create or replace function app.stage_checklist_items_check() returns trigger
language plpgsql security definer
set search_path = ''
as $$
declare
  v_kind text;
begin
  if auth.uid() is not null and not app.is_admin(new.organization_id) then
    return new;
  end if;
  -- making an item optional, and nothing else, needs no key
  if tg_op = 'UPDATE' and old.is_required and not new.is_required
     and (new.label, new.position, new.stage_id, new.organization_id) is not distinct from (old.label, old.position, old.stage_id, old.organization_id) then
    return new;
  end if;
  if auth.uid() is not null and not app.org_has_feature(new.organization_id, 'stage_checklists') then
    raise exception 'stage checklists are not in the plan' using errcode = 'P0001', hint = 'feature:stage_checklists';
  end if;
  if tg_op = 'INSERT' then
    select s.kind::text into v_kind from public.stages s where s.organization_id = new.organization_id and s.id = new.stage_id;
    if v_kind is distinct from 'open' then
      raise exception 'a checklist item belongs to an open stage' using errcode = 'P0001', hint = 'stage_checklist:stage_kind';
    end if;
    perform pg_advisory_xact_lock(hashtextextended('stage_checklist:' || new.stage_id::text, 0));
    if (select count(*) from public.stage_checklist_items i
         where i.organization_id = new.organization_id and i.stage_id = new.stage_id) >= 20 then
      raise exception 'at most 20 checklist items in a stage' using errcode = 'P0001', hint = 'stage_checklist:max';
    end if;
  end if;
  return new;
end;
$$;
revoke all on function app.stage_checklist_items_check() from public, anon, authenticated;

create or replace function app.call_scripts_check() returns trigger
language plpgsql security definer
set search_path = ''
as $$
begin
  if auth.uid() is not null and not app.is_admin(new.organization_id) then
    return new;
  end if;
  -- switching a script off, and nothing else, needs no key
  if tg_op = 'UPDATE' and old.is_active and not new.is_active
     and (new.stage_id, new.kind, new.title, new.body, new.position, new.organization_id)
         is not distinct from (old.stage_id, old.kind, old.title, old.body, old.position, old.organization_id) then
    return new;
  end if;
  if auth.uid() is not null and pg_trigger_depth() = 1 and not app.org_has_feature(new.organization_id, 'call_scripts') then
    raise exception 'call scripts are not in the plan' using errcode = 'P0001', hint = 'feature:call_scripts';
  end if;
  if tg_op = 'INSERT' then
    perform pg_advisory_xact_lock(hashtextextended('call_scripts:' || new.organization_id::text, 0));
    if (select count(*) from public.call_scripts s where s.organization_id = new.organization_id) >= 200 then
      raise exception 'at most 200 call scripts' using errcode = 'P0001', hint = 'call_scripts:max';
    end if;
  end if;
  return new;
end;
$$;
revoke all on function app.call_scripts_check() from public, anon, authenticated;
