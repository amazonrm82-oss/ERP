-- =============================================================================
-- PLB-01: a required checklist item that is not ticked also blocks the move in the database (owner's answer (919) ב)
-- =============================================================================
-- "חובה זה חובה" (27 December 2026). 021661 left the rule to the app (like DEAL-05 and FLD-09); now the database refuses
-- too, with the same scope the app asks in, and the same split between a person's write and the server's as FLD-11's
-- validation rules (a person's write = current_user 'authenticated', invoker RPCs such as quote_win_deal included):
-- * BEFORE UPDATE OF stage_id trigger deals_zzzz_stage_checklist (app.deal_stage_checklist_guard, INVOKER, so it can tell a
--   person's write by current_user) refuses a person's move that takes a deal FORWARD out of its stage (a later open stage
--   of the same pipeline by position, or a won stage: movesForward() in src/features/stage-checklists/move.ts) while the
--   stage it leaves has required items the deal has not ticked: P0001 hint 'stage_checklist:required', DETAIL = how many.
--   The app saves the ticks before the move (saveChecks), so a move from its window passes.
-- * Never judged (lead's choices, as DEAL-05 and FLD-09 leave them): automations, the engine's button runs, the public
--   booking and every other server or definer writer; the quick sale's own won move (app.quick_sale_deal names the deal it
--   just made in its first open stage); an import's update while the importer's own update job runs
--   (app.import_write_running); a business without the plan key `stage_checklists` (the app asks nothing then); a move back,
--   to a lost stage or to another pipeline. A bulk move already skips such a deal; a bulk undo that moves forward is refused
--   and reported as skipped like any refused row.
-- * The count is app.deal_checklist_missing (DEFINER, granted to authenticated for the trigger: a member of the deal's
--   business only, and only for a deal the caller reads (the record rule, the deputy rule or a live share), else 0; it
--   answers a number only).
-- No destructive statement, no row removal, no escaped code point; every statement is safe to run twice.

create or replace function app.deal_checklist_missing(p_org uuid, p_deal uuid, p_from uuid, p_to uuid) returns integer
language plpgsql stable security definer
set search_path = ''
as $$
declare
  v_from record;
  v_to record;
begin
  if p_org is null or p_deal is null or p_from is null or p_to is null or p_from = p_to or not app.is_member(p_org) then
    return 0;
  end if;
  if not app.org_has_feature(p_org, 'stage_checklists') or app.import_write_running(p_org, 'deal') then
    return 0;
  end if;
  -- only for a deal the caller reads (review): the record rule, the HEB-08 deputy rule or a live share (the deals_select
  -- policies' rule; a share's editor moves the stage too); for any other deal it answers 0 and tells nothing
  if not exists (select 1 from public.deals d
                  where d.organization_id = p_org and d.id = p_deal
                    and (app.can_read_record(p_org, d.owner_id, d.team_id)
                         or (d.organization_id, d.id) in (select r.organization_id, r.id from app.deputy_readable('deal') r)
                         or (d.organization_id, d.id) in (select s.organization_id, s.id from app.my_shares('deal', 'view') s))) then
    return 0;
  end if;
  select s.pipeline_id, s.position, s.kind::text as kind into v_from from public.stages s where s.organization_id = p_org and s.id = p_from;
  select s.pipeline_id, s.position, s.kind::text as kind into v_to from public.stages s where s.organization_id = p_org and s.id = p_to;
  if v_from.kind is distinct from 'open' or v_to.pipeline_id is distinct from v_from.pipeline_id then
    return 0;
  end if;
  if not (v_to.kind = 'won' or (v_to.kind = 'open' and v_to.position > v_from.position)) then
    return 0;
  end if;
  return (select count(*) from public.stage_checklist_items i
           where i.organization_id = p_org and i.stage_id = p_from and i.is_required
             and not exists (select 1 from public.deal_stage_checks c
                              where c.organization_id = p_org and c.deal_id = p_deal and c.item_id = i.id))::integer;
end;
$$;
revoke all on function app.deal_checklist_missing(uuid, uuid, uuid, uuid) from public, anon, authenticated, service_role;
grant execute on function app.deal_checklist_missing(uuid, uuid, uuid, uuid) to authenticated;

create or replace function app.deal_stage_checklist_guard() returns trigger
language plpgsql security invoker
set search_path = ''
as $$
declare
  v_missing integer;
begin
  if current_user <> 'authenticated' or new.stage_id is not distinct from old.stage_id then
    return new;
  end if;
  if coalesce(nullif(current_setting('app.quick_sale_deal', true), ''), '') = new.id::text then
    return new;
  end if;
  v_missing := app.deal_checklist_missing(new.organization_id, new.id, old.stage_id, new.stage_id);
  if v_missing > 0 then
    raise exception 'required checklist items are not ticked' using errcode = 'P0001', hint = 'stage_checklist:required',
      detail = v_missing::text;
  end if;
  return new;
end;
$$;
revoke all on function app.deal_stage_checklist_guard() from public, anon;
grant execute on function app.deal_stage_checklist_guard() to authenticated;

create or replace trigger deals_zzzz_stage_checklist before update of stage_id on public.deals
  for each row execute function app.deal_stage_checklist_guard();
