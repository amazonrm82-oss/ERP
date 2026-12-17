-- =============================================================================
-- AUT-15: automation conditions on custom fields (owner's answer (721): a rule, a branch or an until-wait may test a
-- custom field, so a rule can act on a select field's value, e.g. what an AI step classified)
-- =============================================================================
-- * A condition leaf may name a custom field: {field: "cf:<key>", op, value?, on?}. The field is one of the record the
--   leaf is judged on: the rule's own record (no "on"), else the linked record "on" names (a contact's company; a deal's
--   contact or company; a task's lead, contact, company or deal). Tasks have no custom fields. It may stand at the top of
--   the conditions, in an "or" group, in a branch and in an until-wait (the same item grammar everywhere).
-- * The operators by field type are ONE closed list, app.automation_cf_kind (the type's kind) and app.automation_cf_ops
--   (the kind's operators), mirrored by CF_CONDITION_KINDS / CF_CONDITION_OPS in src/features/automations/cf-conditions.ts
--   (database test 487 compares them):
--     choice   select, status                                       eq, neq, empty, not_empty
--     multi    multi_select                                         contains, not_contains, empty, not_empty
--     text     text, long_text, email, phone, url, il_id,           eq, neq, contains, empty, not_empty
--              il_company_id, address
--     number   number, currency (agorot), percent, rating, duration eq, neq, gt, gte, lt, lte, empty, not_empty
--     date     date (YYYY-MM-DD)                                     eq (on the day), lt (before), gt (after), empty, not_empty
--     stamp    datetime                                             empty, not_empty (a day comparison needs the zone)
--     check    checkbox                                             is_true, is_false (a field never set is "false")
--   Never: user, rich_text, record_link, file and the computed formula, rollup, autonumber (lead's choice, DECISIONS.md).
-- * The rule of one leaf is pure: app.automation_cf_leaf(record, leaf, definition) (= cfLeafMatch() in condition-match.ts;
--   both run tests/unit/fixtures/automation-conditions.json). The definition is {type} of the field as it is NOW, which
--   app.automation_conditions_match works out at call time, only when a "cf:" leaf is present (no extra read otherwise),
--   from public.field_definitions of the record's own business, the leaf's record type and the key, active fields only;
--   it travels in the context as ctx.cf.<self|contact|company|deal|lead>.<key>. The rule's own record's type is found by
--   its id among the business's leads, contacts, companies and deals. A field that is inactive, deleted, of a type the
--   list does not hold, or of a type whose operators do not include the leaf's (a changed type) makes the leaf FALSE;
--   a stored value of the wrong shape makes it false too (fail closed); the engine never raises over a cf leaf.
--   Text "contains" folds ASCII capitals only (translate A-Z, = the mirror's [A-Z] fold), so both sides agree exactly.
--   app.automation_conditions_untimed keeps cf leaves (it drops hours and weekday items only), so a wait's resume, the
--   until-wait checks and an AUT-06 retry judge them again, as every other leaf.
-- * Shape: app.automation_condition_item_ok accepts a cf leaf: field ^cf:[a-z][a-z0-9_]{0,39}$, an operator of the closed
--   list, a text or null value up to 200 characters, the usual "on".
-- * Meaning: trigger automations_conditions_check (invoker, a person's write) refuses, through
--   app.automation_cf_conditions_problem (INVOKER, so field_definitions is read under the person's RLS), a NEW or CHANGED
--   cf leaf (one the rule did not already hold, in its conditions or in any of its flow steps) that names an unknown or
--   inactive key, a key of another record type or of a record the rule's type cannot link to, a type outside the list, an
--   operator the type does not take, or a value that does not fit (a select or multi-select value must be one of the
--   field's options; a number ^-?[0-9]+(\.[0-9]+)?$; a date a real YYYY-MM-DD; contains needs a value; empty, not_empty,
--   is_true and is_false take none): hint automation:conditions. A leaf the rule already held is not judged again, so a
--   stored rule stays saveable after a field is hidden, deleted or loses an option (the engine then answers false).
-- Redefined: app.automation_condition_item, app.automation_conditions_match, app.automation_condition_item_ok (021488),
-- app.automations_conditions_check (021488). New: app.automation_cf_kind, app.automation_cf_ops, app.automation_cf_leaf,
-- app.automation_cf_fold, app.automation_cf_value_ok, app.automation_cf_leaves, app.automation_cf_conditions_problem.
-- Signatures and grants of the redefined functions unchanged. No statement starts with drop; no row is removed. Safe to
-- run twice.

-- the kind of a custom field type for an automation condition (null = never tested)
create or replace function app.automation_cf_kind(p_type text) returns text
language sql immutable
set search_path = ''
as $$
  select case
    when p_type in ('select', 'status') then 'choice'
    when p_type = 'multi_select' then 'multi'
    when p_type in ('text', 'long_text', 'email', 'phone', 'url', 'il_id', 'il_company_id', 'address') then 'text'
    when p_type in ('number', 'currency', 'percent', 'rating', 'duration') then 'number'
    when p_type = 'date' then 'date'
    when p_type = 'datetime' then 'stamp'
    when p_type = 'checkbox' then 'check'
  end
$$;
revoke all on function app.automation_cf_kind(text) from public, anon, authenticated, service_role;
grant execute on function app.automation_cf_kind(text) to authenticated;

-- the operators of a kind (null kind = none)
create or replace function app.automation_cf_ops(p_kind text) returns text[]
language sql immutable
set search_path = ''
as $$
  select case p_kind
    when 'choice' then array['eq', 'neq', 'empty', 'not_empty']
    when 'multi' then array['contains', 'not_contains', 'empty', 'not_empty']
    when 'text' then array['eq', 'neq', 'contains', 'empty', 'not_empty']
    when 'number' then array['eq', 'neq', 'gt', 'gte', 'lt', 'lte', 'empty', 'not_empty']
    when 'date' then array['eq', 'lt', 'gt', 'empty', 'not_empty']
    when 'stamp' then array['empty', 'not_empty']
    when 'check' then array['is_true', 'is_false']
    else array[]::text[]
  end
$$;
revoke all on function app.automation_cf_ops(text) from public, anon, authenticated, service_role;
grant execute on function app.automation_cf_ops(text) to authenticated;

-- ASCII capitals folded (= the mirror's /[A-Z]/ fold), for "contains"
create or replace function app.automation_cf_fold(p_text text) returns text
language sql immutable
set search_path = ''
as $$
  select translate(p_text, 'ABCDEFGHIJKLMNOPQRSTUVWXYZ', 'abcdefghijklmnopqrstuvwxyz')
$$;
revoke all on function app.automation_cf_fold(text) from public, anon, authenticated, service_role;

-- one custom field leaf on one record, given the field's definition {type} as it is now (null = no such active field)
create or replace function app.automation_cf_leaf(p_record jsonb, p_cond jsonb, p_def jsonb) returns boolean
language plpgsql immutable
set search_path = ''
as $$
declare
  v_kind text;
  v_op text := p_cond ->> 'op';
  v_value text;
  v_actual jsonb;
  v_empty boolean;
begin
  if p_record is null or jsonb_typeof(p_record) <> 'object' or p_def is null or jsonb_typeof(p_def) <> 'object'
     or coalesce(p_cond ->> 'field', '') !~ '^cf:[a-z][a-z0-9_]{0,39}$' then
    return false;
  end if;
  v_kind := app.automation_cf_kind(p_def ->> 'type');
  if v_kind is null or v_op is null or not (v_op = any (app.automation_cf_ops(v_kind))) then
    return false;
  end if;
  if p_cond ? 'value' and jsonb_typeof(p_cond -> 'value') not in ('string', 'null') then
    return false;
  end if;
  v_value := p_cond ->> 'value';
  v_actual := case when jsonb_typeof(p_record -> 'custom_fields') = 'object'
                   then p_record -> 'custom_fields' -> substr(p_cond ->> 'field', 4) end;
  if v_actual is not null and jsonb_typeof(v_actual) = 'null' then
    v_actual := null;
  end if;
  v_empty := v_actual is null
             or (jsonb_typeof(v_actual) = 'string' and v_actual #>> '{}' = '')
             or (jsonb_typeof(v_actual) = 'array' and jsonb_array_length(v_actual) = 0);

  if v_op = 'empty' then
    return v_empty;
  elsif v_op = 'not_empty' then
    return not v_empty;
  elsif v_op = 'is_true' then
    return coalesce(jsonb_typeof(v_actual) = 'boolean' and v_actual = 'true'::jsonb, false);
  elsif v_op = 'is_false' then
    return v_actual is null or v_actual = 'false'::jsonb;
  end if;

  if v_kind in ('choice', 'text') then
    if v_op = 'neq' and v_empty then
      return v_value is not null and v_value <> '';
    end if;
    if v_value is null or v_actual is null or jsonb_typeof(v_actual) <> 'string' then
      return false;
    end if;
    return case v_op
      when 'eq' then v_actual #>> '{}' = v_value
      when 'neq' then v_actual #>> '{}' <> v_value
      when 'contains' then v_value <> '' and strpos(app.automation_cf_fold(v_actual #>> '{}'), app.automation_cf_fold(v_value)) > 0
      else false
    end;
  elsif v_kind = 'multi' then
    if v_value is null or v_value = '' or (v_actual is not null and jsonb_typeof(v_actual) <> 'array') then
      return false;
    end if;
    return case v_op
      when 'contains' then v_actual is not null and v_actual @> jsonb_build_array(v_value)
      when 'not_contains' then v_actual is null or not (v_actual @> jsonb_build_array(v_value))
      else false
    end;
  elsif v_kind = 'number' then
    if v_value is null or v_value !~ '^-?[0-9]+(\.[0-9]+)?$' then
      return false;
    end if;
    if v_op = 'neq' and v_empty then
      return true;
    end if;
    if v_actual is null or jsonb_typeof(v_actual) <> 'number' then
      return false;
    end if;
    return case v_op
      when 'eq' then (v_actual #>> '{}')::numeric = v_value::numeric
      when 'neq' then (v_actual #>> '{}')::numeric <> v_value::numeric
      when 'gt' then (v_actual #>> '{}')::numeric > v_value::numeric
      when 'gte' then (v_actual #>> '{}')::numeric >= v_value::numeric
      when 'lt' then (v_actual #>> '{}')::numeric < v_value::numeric
      when 'lte' then (v_actual #>> '{}')::numeric <= v_value::numeric
      else false
    end;
  elsif v_kind = 'date' then
    if v_value is null or v_value !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' or v_actual is null or jsonb_typeof(v_actual) <> 'string'
       or (v_actual #>> '{}') !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' then
      return false;
    end if;
    return case v_op
      when 'eq' then v_actual #>> '{}' = v_value
      when 'lt' then v_actual #>> '{}' < v_value collate "C"
      when 'gt' then v_actual #>> '{}' > v_value collate "C"
      else false
    end;
  end if;
  return false;
end;
$$;
revoke all on function app.automation_cf_leaf(jsonb, jsonb, jsonb) from public, anon, authenticated, service_role;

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
    -- 021488 (owner (734) ב): on = "lead" reads the linked lead's answer (ctx answered_lead); any other "on" never holds
    elsif p_item ->> 'kind' = 'answered' then
      v_on := case when p_item ->> 'on' is null then 'answered' when p_item ->> 'on' = 'lead' then 'answered_lead' end;
      return coalesce(v_on is not null and jsonb_typeof(p_ctx -> v_on) = 'boolean' and jsonb_typeof(p_item -> 'value') = 'boolean'
                      and (p_ctx -> v_on) = (p_item -> 'value'), false);
    end if;
    return false;
  end if;
  v_on := coalesce(p_item ->> 'on', 'self');
  if v_on not in ('self', 'contact', 'company', 'deal', 'lead') then
    return false;
  end if;
  -- 021513 (AUT-15): a custom field, judged with its definition as worked out by app.automation_conditions_match (ctx cf)
  if coalesce(p_item ->> 'field', '') like 'cf:%' then
    return coalesce(app.automation_cf_leaf(p_records -> v_on, p_item,
                                           case when jsonb_typeof(p_ctx -> 'cf' -> v_on) = 'object'
                                                then p_ctx -> 'cf' -> v_on -> substr(p_item ->> 'field', 4) end), false);
  end if;
  return app.automation_condition_leaf(p_records -> v_on, p_item);
end;
$$;
revoke all on function app.automation_condition_item(jsonb, jsonb, jsonb, boolean) from public, anon, authenticated, service_role;

-- the cf leaves of a conditions list (at the top and in "or" groups), one object each
create or replace function app.automation_cf_leaves(p_conditions jsonb) returns setof jsonb
language sql immutable
set search_path = ''
as $$
  select x
    from (select e from jsonb_array_elements(case when jsonb_typeof(p_conditions) = 'array' then p_conditions else '[]'::jsonb end) e
          union all
          select g from jsonb_array_elements(case when jsonb_typeof(p_conditions) = 'array' then p_conditions else '[]'::jsonb end) e,
                        jsonb_array_elements(case when jsonb_typeof(e -> 'any') = 'array' then e -> 'any' else '[]'::jsonb end) g) t(x)
   where jsonb_typeof(x) = 'object' and not x ? 'any' and coalesce(x ->> 'field', '') like 'cf:%'
$$;
revoke all on function app.automation_cf_leaves(jsonb) from public, anon, authenticated, service_role;
grant execute on function app.automation_cf_leaves(jsonb) to authenticated;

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
  v_self_type text; -- 021513
  v_type text;
  v_keys text[];
  v_cf jsonb;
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

  -- 021488 (owner (734) ב): an "answered" item on the linked lead (a task rule): the record's lead_id, a live lead of the
  -- record's own business (not in the recycle bin); none = no answer, so the item does not hold
  v_lead := null;
  if v_org is not null and p_record ->> 'lead_id' ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
     and (jsonb_path_exists(p_conditions, 'lax $[*] ? (@.kind == "answered" && @.on == "lead")')
          or jsonb_path_exists(p_conditions, 'lax $[*].any[*] ? (@.kind == "answered" && @.on == "lead")')) then
    select l.id into v_lead from public.leads l
     where l.organization_id = v_org and l.id = (p_record ->> 'lead_id')::uuid and l.deleted_at is null;
    if v_lead is not null then
      v_ctx := v_ctx || jsonb_build_object('answered_lead', app.lead_answered(v_org, v_lead));
    end if;
  end if;

  -- 021513 (AUT-15): custom field leaves, only when present: each named field's type as it is now, from the record's own
  -- business, the leaf's record type and the key, active fields only (none = the leaf does not hold)
  if v_org is not null and (jsonb_path_exists(p_conditions, 'lax $[*] ? (@.field starts with "cf:")')
                            or jsonb_path_exists(p_conditions, 'lax $[*].any[*] ? (@.field starts with "cf:")')) then
    v_cf := '{}'::jsonb;
    for v_link, v_keys in
      select coalesce(x ->> 'on', 'self'), array_agg(distinct substr(x ->> 'field', 4))
        from app.automation_cf_leaves(p_conditions) x
       where coalesce(x ->> 'on', 'self') in ('self', 'contact', 'company', 'deal', 'lead')
       group by 1
    loop
      v_type := null;
      if v_link = 'self' then
        if p_record ->> 'id' ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then
          v_id := (p_record ->> 'id')::uuid;
          if exists (select 1 from public.leads r where r.organization_id = v_org and r.id = v_id) then
            v_self_type := 'lead';
          elsif exists (select 1 from public.contacts r where r.organization_id = v_org and r.id = v_id) then
            v_self_type := 'contact';
          elsif exists (select 1 from public.companies r where r.organization_id = v_org and r.id = v_id) then
            v_self_type := 'company';
          elsif exists (select 1 from public.deals r where r.organization_id = v_org and r.id = v_id) then
            v_self_type := 'deal';
          end if;
        end if;
        v_type := v_self_type;
      else
        v_type := v_link;
      end if;
      if v_type is not null then
        v_cf := v_cf || jsonb_build_object(v_link, coalesce((
          select jsonb_object_agg(f.key, jsonb_build_object('type', f.field_type))
            from public.field_definitions f
           where f.organization_id = v_org and f.object_type = v_type and f.key = any (v_keys) and f.is_active), '{}'::jsonb));
      end if;
    end loop;
    v_ctx := v_ctx || jsonb_build_object('cf', v_cf);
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
      -- 021487 (owner (727) ג): {kind: answered, value: true|false}; strict (never null), while hours and weekday keep
      -- 020785's answers exactly (a stored rule's old items must stay updatable)
      -- 021488 (owner (734) ב): or on the linked lead (on = "lead"); which rule may hold which is the trigger's
      -- (app.automation_answered_misplaced)
      when 'answered' then coalesce(jsonb_typeof(p_item -> 'value') = 'boolean'
                                    and (not p_item ? 'on' or p_item -> 'on' = '"lead"'::jsonb), false)
      else false
    end;
  end if;
  -- 021513 (AUT-15): a custom field leaf: its shape only (strict); whether the field exists and takes the operator and the
  -- value is the trigger's (app.automation_cf_conditions_problem), for a leaf the rule did not already hold
  if coalesce(p_item ->> 'field', '') like 'cf:%' then
    return coalesce(p_item ->> 'field' ~ '^cf:[a-z][a-z0-9_]{0,39}$'
      and p_item ->> 'op' in ('eq', 'neq', 'contains', 'not_contains', 'gt', 'gte', 'lt', 'lte', 'empty', 'not_empty', 'is_true', 'is_false')
      and (not p_item ? 'on' or p_item ->> 'on' in ('contact', 'company', 'deal', 'lead'))
      and (not p_item ? 'value' or jsonb_typeof(p_item -> 'value') in ('string', 'null'))
      and coalesce(length(p_item ->> 'value'), 0) <= 200, false);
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

-- whether a value fits a custom field condition (= cfValueProblem() in cf-conditions.ts answering null)
create or replace function app.automation_cf_value_ok(p_kind text, p_op text, p_value jsonb, p_options jsonb) returns boolean
language sql immutable
set search_path = ''
as $$
  select coalesce(case
    when p_op in ('empty', 'not_empty', 'is_true', 'is_false')
      then p_value is null or jsonb_typeof(p_value) = 'null'
    when p_value is null or jsonb_typeof(p_value) <> 'string' or p_value #>> '{}' = '' then false
    when p_kind in ('choice', 'multi')
      then jsonb_typeof(p_options) = 'array' and p_options @> jsonb_build_array(p_value #>> '{}')
    when p_kind = 'text' then true
    when p_kind = 'number' then p_value #>> '{}' ~ '^-?[0-9]+(\.[0-9]+)?$' and length(p_value #>> '{}') <= 20
    when p_kind = 'date' then p_value #>> '{}' ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' and pg_input_is_valid(p_value #>> '{}', 'date')
    else false
  end, false)
$$;
revoke all on function app.automation_cf_value_ok(text, text, jsonb, jsonb) from public, anon, authenticated, service_role;
grant execute on function app.automation_cf_value_ok(text, text, jsonb, jsonb) to authenticated;

-- AUT-15: whether a list of conditions holds a custom field leaf the person may not save: one not in p_old (the leaves
-- the rule already held) whose field is unknown or inactive in the business, of a record type the rule's record cannot
-- reach, of a type outside the list, with an operator its type does not take or a value that does not fit.
-- INVOKER: field_definitions is read under the person's own RLS (an outsider reads nothing, so learns nothing).
create or replace function app.automation_cf_conditions_problem(p_org uuid, p_entity text, p_conditions jsonb, p_old jsonb)
returns boolean
language plpgsql stable security invoker
set search_path = ''
as $$
declare
  v_leaf jsonb;
  v_on text;
  v_type text;
  v_field_type text;
  v_options jsonb;
  v_kind text;
begin
  for v_leaf in select * from app.automation_cf_leaves(p_conditions) loop
    -- exact equality (jsonb containment would match a leaf that only lacks a key of an old one)
    continue when jsonb_typeof(p_old) = 'array' and exists (select 1 from jsonb_array_elements(p_old) o where o = v_leaf);
    v_on := v_leaf ->> 'on';
    -- the record the leaf reads: the rule's own (tasks have no custom fields), or a record the rule's type links to
    v_type := case
      when v_on is null and p_entity in ('lead', 'contact', 'company', 'deal') then p_entity
      when p_entity = 'contact' and v_on = 'company' then v_on
      when p_entity = 'deal' and v_on in ('contact', 'company') then v_on
      when p_entity = 'task' and v_on in ('lead', 'contact', 'company', 'deal') then v_on
    end;
    if v_type is null then
      return true;
    end if;
    v_field_type := null;
    select f.field_type, f.options into v_field_type, v_options
      from public.field_definitions f
     where f.organization_id = p_org and f.object_type = v_type and f.key = substr(v_leaf ->> 'field', 4) and f.is_active;
    v_kind := app.automation_cf_kind(v_field_type);
    if v_kind is null or not coalesce((v_leaf ->> 'op') = any (app.automation_cf_ops(v_kind)), false)
       or not app.automation_cf_value_ok(v_kind, v_leaf ->> 'op', v_leaf -> 'value', v_options) then
      return true;
    end if;
  end loop;
  return false;
end;
$$;
revoke all on function app.automation_cf_conditions_problem(uuid, text, jsonb, jsonb) from public, anon, authenticated, service_role;
-- the person's write check runs as the person (automations_conditions_check is invoker)
grant execute on function app.automation_cf_conditions_problem(uuid, text, jsonb, jsonb) to authenticated;

-- a person's write (a browser session): the conditions must have a shape the engine knows (020785), (733) ב an
-- "answered" item only where it can hold, and (AUT-15) a new or changed custom field leaf must name a field the rule can
-- test with an operator and a value that fit it; in the rule's conditions and in its flow steps' conditions
create or replace function app.automations_conditions_check() returns trigger
language plpgsql security invoker
set search_path = ''
as $$
declare
  v_step jsonb;
  v_old jsonb := '[]'::jsonb; -- 021513: the cf leaves the rule already held (conditions and every flow step)
begin
  if current_user <> 'authenticated' then
    return new;
  end if;
  if tg_op = 'UPDATE' and new.entity_type = old.entity_type then
    select coalesce(jsonb_agg(x), '[]'::jsonb) into v_old
      from (select app.automation_cf_leaves(old.conditions) x
            union all
            select app.automation_cf_leaves(a -> 'conditions')
              from jsonb_array_elements(case when jsonb_typeof(old.actions) = 'array' then old.actions else '[]'::jsonb end) a
             where jsonb_typeof(a) = 'object') t;
  end if;
  if tg_op = 'INSERT' or new.conditions is distinct from old.conditions then
    if not app.automation_conditions_ok(new.conditions) then
      raise exception 'the automation conditions are not valid'
        using errcode = '22023', hint = 'automation:conditions';
    end if;
    -- 021488 (owner (733) ב)
    if app.automation_answered_misplaced(new.entity_type, new.conditions) then
      raise exception 'the automation conditions are not valid'
        using errcode = '22023', hint = 'automation:conditions';
    end if;
    -- 021513 (AUT-15)
    if app.automation_cf_conditions_problem(new.organization_id, new.entity_type, new.conditions, v_old) then
      raise exception 'the automation conditions are not valid'
        using errcode = '22023', hint = 'automation:conditions';
    end if;
  end if;
  -- 021488 (owner (733) ב): a branch's or an until-wait's conditions; a flow step the rule already held unchanged (with the
  -- same record type) is not judged again, so a stored rule stays saveable for other edits
  if (tg_op = 'INSERT' or new.actions is distinct from old.actions) and jsonb_typeof(new.actions) = 'array' then
    for v_step in select a from jsonb_array_elements(new.actions) a
                   where jsonb_typeof(a) = 'object' and jsonb_typeof(a -> 'conditions') = 'array' loop
      continue when tg_op = 'UPDATE' and new.entity_type = old.entity_type and jsonb_typeof(old.actions) = 'array'
                    and exists (select 1 from jsonb_array_elements(old.actions) o where o = v_step);
      if app.automation_answered_misplaced(new.entity_type, v_step -> 'conditions') then
        raise exception 'the automation conditions are not valid'
          using errcode = '22023', hint = 'automation:conditions';
      end if;
      -- 021513 (AUT-15)
      if app.automation_cf_conditions_problem(new.organization_id, new.entity_type, v_step -> 'conditions', v_old) then
        raise exception 'the automation conditions are not valid'
          using errcode = '22023', hint = 'automation:conditions';
      end if;
    end loop;
  end if;
  return new;
end;
$$;
revoke all on function app.automations_conditions_check() from public, anon;
grant execute on function app.automations_conditions_check() to authenticated;

create or replace trigger automations_conditions_check before insert or update of conditions, actions on public.automations
  for each row execute function app.automations_conditions_check();
