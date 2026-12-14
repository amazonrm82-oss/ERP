-- =============================================================================
-- Owner's answers (730) ב, (733) ב, (734) ב (12 December 2026)
-- =============================================================================
-- (730) ב, AUT-14: when a classification's tag cannot be written (tag_too_long / tag_failed), the tags the step itself added
--   earlier for the SAME field (app.ai_step_tags, rows not released) and the record still holds leave it anyway, in the same
--   update that writes the field, and their rows are released, as when a new tag is written. The run's log keeps its code.
--   An old classification left as a tag misleads more than no tag. (731) א and (732) א stay as built: a tag a person put, or
--   one the step found already on the record, was never recorded and stays; merge and conversion carry no tracking.
--   public.ai_step_record is 021486's body plus the lines marked (730) ב.
-- (733) ב, AUT-05: a person may no longer save an "answered" item where it can never hold. Allowed: on a lead rule, on the
--   lead itself (no "on"); (734) ב on a task rule, on the lead the task is linked to ({kind: answered, value, on: "lead"}).
--   Anything else is refused by trigger automations_conditions_check (invoker, a person's write), hint automation:conditions,
--   in the rule's conditions and in a branch's or an until-wait's conditions (actions). Judged only on insert, when the
--   conditions change (the whole list, as the shape check always did), or for a flow step of the actions the rule did not
--   already hold unchanged (so a stored rule stays saveable for unrelated edits). entity_type is insert-only for clients.
-- (734) ב, AUT-05: on a task rule the item reads the task's lead_id: it holds only when the task has a live lead (not in the
--   recycle bin) of the same business and app.lead_answered(org, lead) equals the value; no lead or a binned lead = it does
--   not hold. app.automation_conditions_match works it out at call time into ctx key "answered_lead" (the lead itself stays
--   "answered"); app.automation_condition_item reads "answered" for an item without "on", "answered_lead" for on = "lead",
--   and nothing else (= conditionItemMatch() in src/features/automations/condition-match.ts, shared fixture
--   tests/unit/fixtures/automation-conditions.json). app.automation_condition_item_ok accepts on = "lead" for the kind; the
--   placement is the trigger's (app.automation_answered_misplaced, = answeredOffered() in conditions.ts).
-- Redefined: public.ai_step_record (021486), app.automation_condition_item, app.automation_conditions_match,
-- app.automation_condition_item_ok (021487), app.automations_conditions_check (020785) and its trigger (now also on actions).
-- New: app.automation_answered_misplaced. Signatures and grants unchanged. No statement starts with drop; no row is removed.
-- Safe to run twice.

-- (733) ב / (734) ב: whether a conditions list holds an "answered" item (at the top or in an "or" group) that cannot hold on a
-- rule of this record type
create or replace function app.automation_answered_misplaced(p_entity text, p_conditions jsonb) returns boolean
language sql immutable
set search_path = ''
as $$
  select coalesce(jsonb_typeof(p_conditions) = 'array' and exists (
    select 1
      from (select e from jsonb_array_elements(p_conditions) e
            union all
            select g from jsonb_array_elements(p_conditions) e,
                          jsonb_array_elements(case when jsonb_typeof(e -> 'any') = 'array' then e -> 'any' else '[]'::jsonb end) g) t(x)
     where jsonb_typeof(x) = 'object' and x ->> 'kind' = 'answered'
       and not coalesce((p_entity = 'lead' and not x ? 'on') or (p_entity = 'task' and x -> 'on' = '"lead"'::jsonb), false)), false)
$$;
revoke all on function app.automation_answered_misplaced(text, jsonb) from public, anon, authenticated, service_role;
-- the person's write check runs as the person (automations_conditions_check is invoker)
grant execute on function app.automation_answered_misplaced(text, jsonb) to authenticated;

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

-- a person's write (a browser session): the conditions must have a shape the engine knows (020785), and (733) ב an
-- "answered" item only where it can hold, in the rule's conditions and in its flow steps' conditions
create or replace function app.automations_conditions_check() returns trigger
language plpgsql security invoker
set search_path = ''
as $$
declare
  v_step jsonb;
begin
  if current_user <> 'authenticated' then
    return new;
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
    end loop;
  end if;
  return new;
end;
$$;
revoke all on function app.automations_conditions_check() from public, anon;
grant execute on function app.automations_conditions_check() to authenticated;

create or replace trigger automations_conditions_check before insert or update of conditions, actions on public.automations
  for each row execute function app.automations_conditions_check();

-- (730) ב: 021486's body plus the lines marked (730) ב
create or replace function public.ai_step_record(
  p_job uuid, p_lease uuid, p_outcome text, p_text text default null, p_model text default null,
  p_input_tokens integer default null, p_output_tokens integer default null,
  p_input_trimmed boolean default false, p_output_cut boolean default false, p_code text default null
) returns jsonb
language plpgsql security definer
set search_path = ''
as $$
declare
  v_job app.jobs;
  v_row app.ai_step_jobs;
  v_usage public.ai_usage_log;
  v_org uuid;
  v_judge jsonb;
  v_step jsonb;
  v_text text;
  v_def public.field_definitions;
  v_value text;
  v_table text;
  v_chain jsonb;
  v_slot integer;
  v_labelled boolean := false;
  v_prev_rule uuid;
  v_written integer := 0;
  v_locked integer;
  v_tag uuid;                -- AUT-14 (721) ג
  v_tag_code text;           -- AUT-14 (721) ג
  v_tags uuid[];             -- AUT-14 (723) ג: the record's tags before the write
  v_remove uuid[] := '{}';   -- AUT-14 (723) ג: the step's own earlier tags of this field, still on the record
  v_new_tags uuid[];         -- AUT-14 (723) ג: the record's tags after the write
  v_tag_added boolean := false;  -- AUT-14 (725) ב: the classification's tag joined the record in this write
  v_tag_name text;           -- AUT-14 (725) ב: its stored name, for the note
begin
  select * into v_job from app.jobs j where j.id = p_job for update;
  if v_job.id is null or v_job.kind <> 'ai.step' or v_job.status <> 'running' or v_job.lease_id is distinct from p_lease
     or v_job.locked_until is null or v_job.locked_until < now() then
    return jsonb_build_object('refused', 'stale');
  end if;
  if not app.job_payload_ok('ai.step', v_job.payload) then
    return jsonb_build_object('refused', 'invalid');
  end if;
  if p_outcome is null or p_outcome not in ('ok', 'refused', 'provider_error', 'timeout', 'not_sent') then
    raise exception 'unknown outcome' using errcode = '22023', hint = 'ai:outcome';
  end if;
  -- delta N5: the one code the worker may name, with not_sent only: the record and the rule's text did not fit the model's input
  if p_code is not null and (p_code <> 'input_too_large' or p_outcome is distinct from 'not_sent') then
    raise exception 'unknown code' using errcode = '22023', hint = 'ai:outcome';
  end if;
  if p_model is not null and p_model !~ '^[A-Za-z0-9._:-]{1,64}$' then
    p_model := null;
  end if;
  if p_input_tokens is not null and (p_input_tokens < 0 or p_input_tokens > 100000000) then
    p_input_tokens := null;
  end if;
  if p_output_tokens is not null and (p_output_tokens < 0 or p_output_tokens > 100000000) then
    p_output_tokens := null;
  end if;
  v_org := v_job.organization_id;
  select * into v_row from app.ai_step_jobs s
   where s.run_id = (v_job.payload ->> 'run_id')::uuid and s.step_key = v_job.payload ->> 'step_key'
     and s.organization_id = v_org and s.job_id = v_job.id
   for update;
  if v_row.run_id is null or v_row.composed_lease is distinct from p_lease or v_row.usage_id is null then
    return jsonb_build_object('refused', 'not_composed');
  end if;
  if v_row.recorded_lease is not distinct from p_lease or v_row.state <> 'queued' then
    return jsonb_build_object('refused', 'recorded');
  end if;
  update app.ai_step_jobs set recorded_lease = p_lease where run_id = v_row.run_id and step_key = v_row.step_key;

  -- the usage row: once; an expired reservation (its credits went back) writes nothing
  select * into v_usage from public.ai_usage_log l where l.organization_id = v_org and l.id = v_row.usage_id for update;
  if v_usage.id is null or v_usage.outcome <> 'pending' then
    perform app.ai_step_mark(v_org, v_row.run_id, v_row.step_key, 'failed', 'expired');
    perform app.ai_step_release(v_org, v_row.run_id, v_row.step_key);
    return jsonb_build_object('status', 'failed', 'code', 'expired');
  end if;
  update public.ai_usage_log
     set outcome = p_outcome, model = p_model, input_tokens = p_input_tokens, output_tokens = p_output_tokens,
         finished_at = now(), credits_returned = (p_outcome = 'not_sent' and credits > 0),
         input_trimmed = coalesce(p_input_trimmed, false),
         output_cut = (p_outcome = 'ok' and coalesce(p_output_cut, false))
   where id = v_usage.id;
  if p_outcome = 'not_sent' then
    -- surely nothing ran at the provider: the credits go back to the row's month; the job may be tried again
    if v_usage.credits > 0 then
      update app.ai_usage_months set automation_credits = greatest(automation_credits - v_usage.credits, 0)
       where organization_id = v_org and month = v_usage.month;
    end if;
    -- delta N5: an input too large never fits: final, nothing sent, the credit back
    if p_code = 'input_too_large' then
      perform app.ai_step_mark(v_org, v_row.run_id, v_row.step_key, 'failed', 'input_too_large');
      perform app.ai_step_release(v_org, v_row.run_id, v_row.step_key);
      return jsonb_build_object('status', 'failed', 'code', 'input_too_large');
    end if;
    return jsonb_build_object('status', 'retry');
  end if;
  if p_outcome <> 'ok' then
    perform app.ai_step_mark(v_org, v_row.run_id, v_row.step_key, 'failed', p_outcome);
    perform app.ai_step_release(v_org, v_row.run_id, v_row.step_key);
    return jsonb_build_object('status', 'failed', 'code', p_outcome);
  end if;

  -- review L2: the record's row is locked before it is judged again, so nothing moves it into the bin between the judgement
  -- and the write; a row that is gone or binned is refused here
  v_table := app.automation_table(v_row.entity_type);
  execute format('select 1 from public.%I where organization_id = $1 and id = $2 and deleted_at is null for no key update',
                 v_table)
    using v_org, v_row.record_id;
  get diagnostics v_locked = row_count;
  if v_locked = 0 then
    perform app.ai_step_mark(v_org, v_row.run_id, v_row.step_key, 'refused', 'record_gone');
    perform app.ai_step_release(v_org, v_row.run_id, v_row.step_key);
    return jsonb_build_object('status', 'refused', 'code', 'record_gone');
  end if;

  -- judged again before anything is written
  v_judge := app.ai_step_judge(v_row);
  if v_judge ? 'refused' then
    perform app.ai_step_mark(v_org, v_row.run_id, v_row.step_key, 'refused', v_judge ->> 'refused');
    perform app.ai_step_release(v_org, v_row.run_id, v_row.step_key);
    return jsonb_build_object('status', 'refused', 'code', v_judge ->> 'refused');
  end if;
  v_step := v_judge -> 'step';
  v_text := app.ai_step_mention_plain(app.ai_step_clean_text(p_text));
  if v_text = '' then
    perform app.ai_step_mark(v_org, v_row.run_id, v_row.step_key, 'refused', 'empty');
    perform app.ai_step_release(v_org, v_row.run_id, v_row.step_key);
    return jsonb_build_object('status', 'refused', 'code', 'empty');
  end if;
  if v_step ->> 'target' <> 'note' then
    select * into v_def from public.field_definitions f
     where f.organization_id = v_org and f.object_type = v_row.entity_type and f.key = substr(v_step ->> 'target', 4) and f.is_active;
    if v_step ->> 'mode' = 'classify' then
      -- exactly one of the field's CURRENT options (the first line, without wrapping quotes or a final full stop)
      v_value := btrim(split_part(v_text, chr(10), 1));
      v_value := btrim(regexp_replace(v_value, '^["''״`]+|["''״`.]+$', '', 'g'));
      if v_value = '' or not coalesce(v_def.options, '[]'::jsonb) @> jsonb_build_array(v_value) then
        perform app.ai_step_mark(v_org, v_row.run_id, v_row.step_key, 'refused', 'not_an_option');
        perform app.ai_step_release(v_org, v_row.run_id, v_row.step_key);
        return jsonb_build_object('status', 'refused', 'code', 'not_an_option');
      end if;
    elsif v_def.field_type = 'text' then
      v_value := left('נוצר ב-AI: ' || regexp_replace(v_text, '\s+', ' ', 'g'), 500);
    else
      v_value := left('נוצר ב-AI' || chr(10) || chr(10) || v_text, 5000);
    end if;
    if not app.custom_value_ok(v_def.field_type, v_def.options, to_jsonb(v_value)) then
      perform app.ai_step_mark(v_org, v_row.run_id, v_row.step_key, 'refused', 'field_value');
      perform app.ai_step_release(v_org, v_row.run_id, v_row.step_key);
      return jsonb_build_object('status', 'refused', 'code', 'field_value');
    end if;
  end if;

  -- written as the rule's change: the outbox origin is automation (AUT-10's chaining rules hold), the run is named, the
  -- audit names the rule (app.automation_rule_runs' slot, never waited for) and the field's audit entry is marked
  select r.chain into v_chain from public.automation_runs r where r.organization_id = v_org and r.id = v_row.run_id;
  perform set_config('app.automation_running', 'on', true);
  perform set_config('app.automation_chain', coalesce(v_chain, jsonb_build_array(v_row.automation_id::text))::text, true);
  perform set_config('app.automation_chain_parent', '', true);
  perform set_config('app.automation_run_id', v_row.run_id::text, true);
  perform set_config('app.ai_step_job', v_job.id::text, true);
  v_slot := (txid_current() % 65536)::integer;
  perform 1 from app.automation_rule_runs where slot = v_slot for update skip locked;
  v_labelled := found;
  if v_labelled then
    select case when r.txid = txid_current() then r.rule_id end into v_prev_rule from app.automation_rule_runs r where r.slot = v_slot;
    update app.automation_rule_runs set txid = txid_current(), organization_id = v_org, rule_id = v_row.automation_id
     where slot = v_slot;
  end if;
  begin
    -- AUT-14 (721) ג: a classification is also kept as a tag of the business named like the chosen option (found by the tags'
    -- own rule, lower(name), with the spaces around it trimmed; else made by the server), so the automations' "has tag"
    -- condition, the lists and the board can use it. A tag that cannot be found or made never stops the field and the note:
    -- the step ends done with the code tag_too_long (the tags' name check) or tag_failed. Made inside this block, so a write
    -- that fails takes the new tag back with it.
    if v_step ->> 'mode' = 'classify' then
      begin
        select t.id into v_tag from public.tags t
         where t.organization_id = v_org and lower(btrim(t.name)) = lower(v_value)
         order by t.created_at, t.id limit 1;
        if v_tag is null then
          insert into public.tags (organization_id, name, created_by) values (v_org, v_value, null)
          on conflict (organization_id, lower(name)) do nothing
          returning id into v_tag;
          if v_tag is null then
            select t.id into v_tag from public.tags t
             where t.organization_id = v_org and lower(t.name) = lower(v_value);
          end if;
        end if;
        if v_tag is null then
          v_tag_code := 'tag_failed';
        end if;
      exception
        when sqlstate '40P01' or sqlstate '40001' or sqlstate '55P03' then
          raise;
        when check_violation then
          v_tag := null;
          v_tag_code := 'tag_too_long';
        when others then
          v_tag := null;
          v_tag_code := 'tag_failed';
      end;
    end if;
    if v_step ->> 'target' <> 'note' then
      -- AUT-14 (723) ג: when the classification writes a tag, the tags this step added earlier for the SAME field and the
      -- record still holds leave it in the same update (app.ai_step_tags, rows not released; a tag a person put, or one the
      -- step found already on the record, was never recorded, so it stays). The row is locked above, so its tags are read
      -- as the update will see them.
      execute format('select coalesce(tag_ids, ''{}''::uuid[]) from public.%I where organization_id = $1 and id = $2', v_table)
        into v_tags using v_org, v_row.record_id;
      v_tags := coalesce(v_tags, '{}'::uuid[]);
      -- AUT-14 (730) ב: also when the classification's own tag could not be written (tag_too_long / tag_failed): the step's
      -- earlier tags of this field leave the record all the same (an old classification left as a tag misleads more than
      -- no tag); the run's log keeps the code
      if v_step ->> 'mode' = 'classify' then
        select coalesce(array_agg(s.tag_id), '{}') into v_remove from app.ai_step_tags s
         where s.organization_id = v_org and s.entity_type = v_row.entity_type and s.record_id = v_row.record_id
           and s.field_key = v_def.key and s.released_at is null and (v_tag is null or s.tag_id <> v_tag)
           and s.tag_id = any (v_tags);
      end if;
      v_new_tags := array(select t from unnest(v_tags) with ordinality u(t, i) where not (t = any (v_remove)) order by i);
      if v_tag is not null and not (v_tag = any (v_new_tags)) then
        v_new_tags := array_append(v_new_tags, v_tag);
        v_tag_added := true;
      end if;
      -- AUT-14 (721) ג: the tag joins the record in the same update as the field, never twice
      execute format(
        'update public.%I set custom_fields = coalesce(custom_fields, ''{}''::jsonb) || jsonb_build_object($1, $2::text),
                tag_ids = $5::uuid[]
          where organization_id = $3 and id = $4 and deleted_at is null', v_table)
        using v_def.key, v_value, v_org, v_row.record_id, v_new_tags;
      get diagnostics v_written = row_count;
      -- AUT-14 (723) ג: the record of the step's tags follows the write: a tag no longer on the record (removed now, or by a
      -- person since) is the step's no more; the tag this write added is the step's
      if v_written = 1 and v_step ->> 'mode' = 'classify' then
        update app.ai_step_tags s set released_at = now()
         where s.organization_id = v_org and s.entity_type = v_row.entity_type and s.record_id = v_row.record_id
           and s.field_key = v_def.key and s.released_at is null and not (s.tag_id = any (v_new_tags));
        if v_tag_added then
          insert into app.ai_step_tags (organization_id, entity_type, record_id, lead_id, contact_id, deal_id, field_key, tag_id)
          values (v_org, v_row.entity_type, v_row.record_id,
                  case when v_row.entity_type = 'lead' then v_row.record_id end,
                  case when v_row.entity_type = 'contact' then v_row.record_id end,
                  case when v_row.entity_type = 'deal' then v_row.record_id end,
                  v_def.key, v_tag)
          on conflict (organization_id, entity_type, record_id, field_key, tag_id)
          do update set released_at = null, added_at = now();
          select t.name into v_tag_name from public.tags t where t.organization_id = v_org and t.id = v_tag;
        end if;
      end if;
    end if;
    -- a summary to a note is the note; a classification also leaves one visible note (review M3), so the field's value is
    -- marked "נוצר ב-AI" on the timeline; a summary to a field carries the mark in its value
    if v_step ->> 'target' = 'note' or (v_step ->> 'mode' = 'classify' and v_written = 1) then
      insert into public.activities (organization_id, type, body, metadata, lead_id, contact_id, deal_id, created_by)
      values (v_org, 'automation_note',
              case when v_step ->> 'target' = 'note' then 'נוצר ב-AI' || chr(10) || chr(10) || left(v_text, 4900)
                   else 'נוצר ב-AI: ' || left(v_def.label, 200) || ' סווג כ-' || left(v_value, 500)
                        -- AUT-14 (725) ב: the tag's stored name (trimmed) when this write added it to the record
                        || case when v_tag_added and v_tag_name is not null then ' ונוספה התגית ' || left(btrim(v_tag_name), 200) else '' end
                   end,
              jsonb_build_object('automation_id', v_row.automation_id, 'automation_name', v_judge ->> 'automation_name',
                                 'ai_step', true, 'run_id', v_row.run_id),
              case when v_row.entity_type = 'lead' then v_row.record_id end,
              case when v_row.entity_type = 'contact' then v_row.record_id end,
              case when v_row.entity_type = 'deal' then v_row.record_id end,
              null);
      if v_step ->> 'target' = 'note' then
        get diagnostics v_written = row_count;
      end if;
    end if;
  exception
    -- review L1: a lock conflict or a serialization failure is not this step's failure: the whole record is rolled back
    -- (the usage row included) and the job is tried again under a new lease (the composer ends this lease's reservation)
    when sqlstate '40P01' or sqlstate '40001' or sqlstate '55P03' then
      raise;
    when others then
      v_text := null;
  end;
  if v_labelled then
    update app.automation_rule_runs set rule_id = v_prev_rule where slot = v_slot and txid = txid_current();
  end if;
  perform set_config('app.ai_step_job', '', true);
  perform set_config('app.automation_running', 'off', true);
  perform set_config('app.automation_chain', '', true);
  perform set_config('app.automation_run_id', '', true);
  if v_text is null then
    perform app.ai_step_mark(v_org, v_row.run_id, v_row.step_key, 'refused', 'write_failed');
    perform app.ai_step_release(v_org, v_row.run_id, v_row.step_key);
    return jsonb_build_object('status', 'refused', 'code', 'write_failed');
  end if;
  -- review L2: nothing written (the row left between the lock and the write cannot happen, but a write that changed no row
  -- is never reported done)
  if v_written <> 1 then
    perform app.ai_step_mark(v_org, v_row.run_id, v_row.step_key, 'refused', 'record_gone');
    perform app.ai_step_release(v_org, v_row.run_id, v_row.step_key);
    return jsonb_build_object('status', 'refused', 'code', 'record_gone');
  end if;
  -- AUT-14 (721) ג: done; a tag that was not added is named on the run's log (the field and the note are written)
  perform app.ai_step_mark(v_org, v_row.run_id, v_row.step_key, 'done', v_tag_code);
  perform app.ai_step_release(v_org, v_row.run_id, v_row.step_key);
  return jsonb_build_object('status', 'done')
         || case when v_tag_code is null then '{}'::jsonb else jsonb_build_object('code', v_tag_code) end;
end;
$$;
revoke all on function public.ai_step_record(uuid, uuid, text, text, text, integer, integer, boolean, boolean, text) from public, anon, authenticated;
grant execute on function public.ai_step_record(uuid, uuid, text, text, text, integer, integer, boolean, boolean, text) to service_role;
