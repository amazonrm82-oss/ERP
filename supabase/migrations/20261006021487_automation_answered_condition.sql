-- =============================================================================
-- Owner's answer (727) ג, 12 December 2026: an automation condition "answered / not answered" for lead rules, on the
-- existing wait mechanism (no new trigger).
-- * New item {"kind": "answered", "value": true | false} in AUT-05's condition grammar: at the top level, in an "or" group,
--   in a branch's or an until-wait's conditions. It holds when whether a person answered the lead equals the value.
-- * "Answered" is the one existing rule (the waiting-leads screen, src/features/leads/waiting.ts; the response-time check
--   app.check_lead_responses; the reports' app.contact_types()): an activity on the lead of a contact type that a person
--   logged (created_by set) and that is not private. app.lead_answered(org, lead) states it once (definer, no grants);
--   test 471 compares it with check_lead_responses's predicate and the TS list CONTACT_TYPES.
-- * app.automation_conditions_match works it out at the time of the call, only when an item asks and only for a lead of
--   the record's own business; for any other record the item does not hold. So it is judged when the run starts, again at
--   an AUT-06 retry, at a branch, at each check of an until-wait, and after a wait (app.automation_resume_wait's
--   re-judging through app.automation_conditions_untimed, which keeps the item: it is not a time item). Hours and the
--   weekday are now worked out only when an hours or weekday item asks (before, any "kind" item asked; same answers).
-- * app.automation_condition_item (the pure rule; = conditionTreeMatch() in src/features/automations/condition-match.ts,
--   shared fixture tests/unit/fixtures/automation-conditions.json) and app.automation_condition_item_ok (the shape a person
--   may save) learn the new kind. Old stored conditions are judged exactly as before; the shape check answers exactly as
--   020785 for hours and weekday items (a NULL included), and is strict only for the new kind.
-- Redefined (020785's bodies plus the lines marked 021487): app.automation_condition_item,
-- app.automation_conditions_match, app.automation_condition_item_ok. New: app.lead_answered.
-- Every statement is safe to run twice. No drops, no row removal.
-- =============================================================================

-- the waiting-leads rule: a person logged a non-private contact entry on the lead
create or replace function app.lead_answered(p_org uuid, p_lead uuid) returns boolean
language sql stable security definer
set search_path = ''
as $$
  select exists (
    select 1 from public.activities a
     where a.organization_id = p_org and a.lead_id = p_lead
       and a.created_by is not null and a.type = any (app.contact_types()) and not a.is_private);
$$;
revoke all on function app.lead_answered(uuid, uuid) from public, anon, authenticated, service_role;

create or replace function app.automation_condition_item(p_item jsonb, p_records jsonb, p_ctx jsonb, p_group boolean)
returns boolean
language plpgsql immutable
set search_path = ''
as $$
declare
  v_sub jsonb;
  v_on text;
begin
  if p_item is null or jsonb_typeof(p_item) <> 'object' then
    return false;
  end if;
  if p_item ? 'any' then
    if not p_group or jsonb_typeof(p_item -> 'any') <> 'array' or jsonb_array_length(p_item -> 'any') not between 2 and 10 then
      return false;
    end if;
    for v_sub in select * from jsonb_array_elements(p_item -> 'any') loop
      if app.automation_condition_item(v_sub, p_records, p_ctx, false) then
        return true;
      end if;
    end loop;
    return false;
  end if;
  if p_item ? 'kind' then
    if p_item ->> 'kind' = 'hours' then
      return coalesce(jsonb_typeof(p_ctx -> 'in_hours') = 'boolean' and p_item ->> 'value' in ('in', 'out')
                      and (p_ctx -> 'in_hours')::boolean = (p_item ->> 'value' = 'in'), false);
    elsif p_item ->> 'kind' = 'weekday' then
      return coalesce(jsonb_typeof(p_item -> 'days') = 'array' and jsonb_typeof(p_ctx -> 'weekday') = 'number'
                      and (p_item -> 'days') @> jsonb_build_array(p_ctx -> 'weekday'), false);
    -- 021487 (owner (727) ג): whether a person answered the lead, worked out by app.automation_conditions_match
    elsif p_item ->> 'kind' = 'answered' then
      return coalesce(jsonb_typeof(p_ctx -> 'answered') = 'boolean' and jsonb_typeof(p_item -> 'value') = 'boolean'
                      and (p_ctx -> 'answered') = (p_item -> 'value'), false);
    end if;
    return false;
  end if;
  v_on := coalesce(p_item ->> 'on', 'self');
  if v_on not in ('self', 'contact', 'company', 'deal', 'lead') then
    return false;
  end if;
  return app.automation_condition_leaf(p_records -> v_on, p_item);
end;
$$;
revoke all on function app.automation_condition_item(jsonb, jsonb, jsonb, boolean) from public, anon, authenticated, service_role;

create or replace function app.automation_conditions_match(p_record jsonb, p_conditions jsonb) returns boolean
language plpgsql stable security definer
set search_path = ''
as $$
declare
  v_org uuid;
  v_records jsonb;
  v_ctx jsonb := '{}'::jsonb;
  v_link text;
  v_id uuid;
  v_linked jsonb;
  v_zone text;
  v_owner uuid;
  v_lead uuid; -- 021487
begin
  if p_conditions is null or jsonb_typeof(p_conditions) <> 'array' or jsonb_array_length(p_conditions) = 0 then
    return app.automation_condition_tree(p_conditions, jsonb_build_object('self', p_record), v_ctx);
  end if;
  v_records := jsonb_build_object('self', p_record);
  if p_record ->> 'organization_id' ~ '^[0-9a-f-]{36}$' then
    v_org := (p_record ->> 'organization_id')::uuid;
  end if;

  -- the linked records the conditions name (in groups too), read in the record's own business only
  for v_link in
    select distinct x ->> 'on'
      from (select e from jsonb_array_elements(p_conditions) e
            union all
            select g from jsonb_array_elements(p_conditions) e,
                          jsonb_array_elements(case when jsonb_typeof(e -> 'any') = 'array' then e -> 'any' else '[]'::jsonb end) g) t(x)
     where jsonb_typeof(x) = 'object' and x ->> 'on' in ('contact', 'company', 'deal', 'lead')
  loop
    v_id := null;
    if p_record ->> (v_link || '_id') ~ '^[0-9a-f-]{36}$' then
      v_id := (p_record ->> (v_link || '_id'))::uuid;
    end if;
    if v_org is not null and v_id is not null then
      v_linked := app.automation_record(v_link, v_org, v_id);
      -- a missing record or one in the recycle bin is no record: its conditions do not hold
      if v_linked is not null and (v_linked ->> 'deleted_at') is null
         and v_linked ->> 'organization_id' = v_org::text then
        v_records := v_records || jsonb_build_object(v_link, v_linked);
      end if;
    end if;
  end loop;

  -- working hours and the weekday, only when asked, at the time of the call
  -- 021487: only an hours or weekday item asks for them (an "answered" item is worked out below)
  if v_org is not null and (jsonb_path_exists(p_conditions, 'lax $[*] ? (@.kind == "hours" || @.kind == "weekday")')
                            or jsonb_path_exists(p_conditions, 'lax $[*].any[*] ? (@.kind == "hours" || @.kind == "weekday")')) then
    select app.intake_zone(o.timezone) into v_zone from public.organizations o where o.id = v_org;
    if v_zone is not null then
      v_ctx := jsonb_build_object('weekday', extract(dow from now() at time zone v_zone)::integer);
    end if;
    if p_record ->> 'owner_id' ~ '^[0-9a-f-]{36}$' then
      v_owner := (p_record ->> 'owner_id')::uuid;
    end if;
    v_ctx := v_ctx || jsonb_build_object('in_hours', case when v_owner is not null then app.member_in_hours(v_org, v_owner, now())
                                                          else app.automation_org_in_hours(v_org, now()) end);
  end if;

  -- 021487 (owner (727) ג): whether a person answered the lead, only when asked and only for a lead of the record's own
  -- business (any other record gets no answer, so an "answered" item does not hold), at the time of the call
  if v_org is not null and p_record ->> 'id' ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
     and (jsonb_path_exists(p_conditions, 'lax $[*] ? (@.kind == "answered")')
          or jsonb_path_exists(p_conditions, 'lax $[*].any[*] ? (@.kind == "answered")')) then
    select l.id into v_lead from public.leads l where l.organization_id = v_org and l.id = (p_record ->> 'id')::uuid;
    if v_lead is not null then
      v_ctx := v_ctx || jsonb_build_object('answered', app.lead_answered(v_org, v_lead));
    end if;
  end if;

  return app.automation_condition_tree(p_conditions, v_records, v_ctx);
end;
$$;
revoke all on function app.automation_conditions_match(jsonb, jsonb) from public, anon, authenticated, service_role;

create or replace function app.automation_condition_item_ok(p_item jsonb, p_group boolean) returns boolean
language plpgsql immutable
set search_path = ''
as $$
declare
  v_sub jsonb;
begin
  if p_item is null or jsonb_typeof(p_item) <> 'object' then
    return false;
  end if;
  if p_item ? 'any' then
    if not p_group or jsonb_typeof(p_item -> 'any') <> 'array' or jsonb_array_length(p_item -> 'any') not between 2 and 10 then
      return false;
    end if;
    for v_sub in select * from jsonb_array_elements(p_item -> 'any') loop
      if not app.automation_condition_item_ok(v_sub, false) then
        return false;
      end if;
    end loop;
    return true;
  end if;
  if p_item ? 'kind' then
    return case p_item ->> 'kind'
      when 'hours' then p_item ->> 'value' in ('in', 'out')
      when 'weekday' then jsonb_typeof(p_item -> 'days') = 'array'
        and jsonb_array_length(p_item -> 'days') between 1 and 7
        and not exists (select 1 from jsonb_array_elements(p_item -> 'days') d
                         where jsonb_typeof(d) <> 'number' or d::text !~ '^[0-6]$')
        and (select count(distinct d) from jsonb_array_elements(p_item -> 'days') d) = jsonb_array_length(p_item -> 'days')
      -- 021487 (owner (727) ג): {kind: answered, value: true|false}, on the record itself; strict (never null), while
      -- hours and weekday keep 020785's answers exactly (a stored rule's old items must stay updatable)
      when 'answered' then coalesce(jsonb_typeof(p_item -> 'value') = 'boolean' and not p_item ? 'on', false)
      else false
    end;
  end if;
  -- a value is text (the builder writes text; a JSON number would compare by PostgreSQL's own number text, which the TS
  -- mirror cannot see after JSON parsing); a number comparison needs a value that is a number
  return coalesce(p_item ->> 'field' ~ '^[a-z_]{1,40}$', false)
    and coalesce(p_item ->> 'op' in ('eq', 'neq', 'empty', 'not_empty', 'gte', 'lte', 'has_tag'), false)
    and (not p_item ? 'on' or p_item ->> 'on' in ('contact', 'company', 'deal', 'lead'))
    and (not p_item ? 'value' or jsonb_typeof(p_item -> 'value') in ('string', 'null'))
    and coalesce(length(p_item ->> 'value'), 0) <= 200
    and (p_item ->> 'op' not in ('gte', 'lte') or coalesce(p_item ->> 'value' ~ '^-?[0-9]+(\.[0-9]+)?$', false));
end;
$$;
revoke all on function app.automation_condition_item_ok(jsonb, boolean) from public, anon, authenticated, service_role;
-- the person's write check runs as the person (automations_conditions_check is invoker), as 020785 grants
grant execute on function app.automation_condition_item_ok(jsonb, boolean) to authenticated;
