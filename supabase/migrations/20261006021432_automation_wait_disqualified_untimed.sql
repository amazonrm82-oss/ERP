-- =============================================================================
-- AUT-11 (owner's answers (597) ב and (598) ב, 1 December 2026): two changes to what 021425 judges after a wait.
-- * (597) ב: a lead in a status of kind 'disqualified' no longer ends the wait 'record_closed' when the run's rule starts
--   from a disqualification or its conditions require a disqualified status (app.automation_wait_keeps_disqualified):
--   - starts from a disqualification: the run's own trigger (the wait's copy, trigger_type and trigger_config) is
--     'field_changed' on field 'status_id' with 'to' naming a status of kind 'disqualified' of the business;
--   - conditions require it: the rule's current conditions hold a top-level item on the lead itself (no 'on') with
--     field 'status_id', op 'eq' and a value naming a status of kind 'disqualified', or an "or" group every item of
--     which is such an item. Nothing else counts (neq, empty, an item on a linked record, a status that is not
--     disqualified).
--   A converted lead (converted_at, or a status of kind 'converted') and a missing or binned record stop as before.
-- * (598) ב: the rule's conditions are judged again with app.automation_conditions_untimed(conditions): the working-hours
--   items ({kind: hours}) and weekday items ({kind: weekday}) are taken out, a time item counting as held: a top-level
--   time item is dropped, and an "or" group holding one is dropped whole (it holds through that item). Every other item is
--   judged as before by app.automation_conditions_match; that function, app.automation_condition_tree and every other
--   caller (the outbox, scheduled scans, retries, the first run) are unchanged, so AUT-05 judges hours and weekdays as
--   before everywhere else. A message step only queues a job (app.enqueue_job); the queue's own check
--   (public.job_message_may_send) keeps the business's sending window, so a run going on after a wait sends nothing
--   outside it.
-- Redefined: app.automation_resume_wait (021425's body, with only its record_closed check and its conditions check
-- changed as above). New, all without grants: app.automation_wait_keeps_disqualified with its two parts
-- app.automation_status_disqualified and app.automation_item_requires_disqualified, and app.automation_conditions_untimed.
-- Every statement is safe to run twice; no drops, no row removal.
-- =============================================================================

-- (597) ב: is this text the id of a status of kind 'disqualified' of the business?
create or replace function app.automation_status_disqualified(p_org uuid, p_status text) returns boolean
language sql stable security definer
set search_path = ''
as $$
  select coalesce(p_status ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
                  and exists (select 1 from public.lead_statuses s
                               where s.organization_id = p_org and s.id = p_status::uuid and s.kind = 'disqualified'), false);
$$;
revoke all on function app.automation_status_disqualified(uuid, text) from public, anon, authenticated, service_role;

-- (597) ב: one condition item that holds only on a disqualified status: the record's own status_id equal to one
create or replace function app.automation_item_requires_disqualified(p_org uuid, p_item jsonb) returns boolean
language sql stable security definer
set search_path = ''
as $$
  select coalesce(jsonb_typeof(p_item) = 'object'
                  and not p_item ? 'any' and not p_item ? 'kind'
                  and not p_item ? 'on'
                  and p_item ->> 'field' = 'status_id'
                  and p_item ->> 'op' = 'eq'
                  and jsonb_typeof(p_item -> 'value') = 'string'
                  and app.automation_status_disqualified(p_org, p_item ->> 'value'), false);
$$;
revoke all on function app.automation_item_requires_disqualified(uuid, jsonb) from public, anon, authenticated, service_role;

-- (597) ב: does a disqualified lead go on after a wait of this rule? Only the clear cases above; anything else = no.
create or replace function app.automation_wait_keeps_disqualified(p_org uuid, p_trigger_type text, p_trigger_config jsonb,
                                                                  p_conditions jsonb) returns boolean
language plpgsql stable security definer
set search_path = ''
as $$
declare
  v_item jsonb;
  v_sub jsonb;
  v_all boolean;
begin
  if p_org is null then
    return false;
  end if;
  -- the rule starts when a lead moves into a disqualified status
  if p_trigger_type = 'field_changed' and jsonb_typeof(p_trigger_config) = 'object'
     and p_trigger_config ->> 'field' = 'status_id'
     and app.automation_status_disqualified(p_org, p_trigger_config ->> 'to') then
    return true;
  end if;
  if p_conditions is null or jsonb_typeof(p_conditions) <> 'array' then
    return false;
  end if;
  for v_item in select * from jsonb_array_elements(p_conditions) loop
    if app.automation_item_requires_disqualified(p_org, v_item) then
      return true;
    end if;
    if jsonb_typeof(v_item) = 'object' and jsonb_typeof(v_item -> 'any') = 'array' and jsonb_array_length(v_item -> 'any') > 0 then
      v_all := true;
      for v_sub in select * from jsonb_array_elements(v_item -> 'any') loop
        if not app.automation_item_requires_disqualified(p_org, v_sub) then
          v_all := false;
          exit;
        end if;
      end loop;
      if v_all then
        return true;
      end if;
    end if;
  end loop;
  return false;
end;
$$;
revoke all on function app.automation_wait_keeps_disqualified(uuid, text, jsonb, jsonb) from public, anon, authenticated, service_role;

-- (598) ב: the conditions without their working-hours and weekday items, a time item counting as held (a top-level one
-- is dropped; an "or" group holding one is dropped whole). Anything that is not an array is returned as it is.
create or replace function app.automation_conditions_untimed(p_conditions jsonb) returns jsonb
language sql immutable
set search_path = ''
as $$
  select case when jsonb_typeof(p_conditions) = 'array' then
    coalesce((select jsonb_agg(e order by n)
                from jsonb_array_elements(p_conditions) with ordinality t(e, n)
               where not (jsonb_typeof(e) = 'object' and e ? 'kind' and not e ? 'any' and e ->> 'kind' in ('hours', 'weekday'))
                 and not (jsonb_typeof(e) = 'object' and jsonb_typeof(e -> 'any') = 'array'
                          and exists (select 1 from jsonb_array_elements(e -> 'any') g
                                       where jsonb_typeof(g) = 'object' and g ->> 'kind' in ('hours', 'weekday')))),
             '[]'::jsonb)
  else p_conditions end;
$$;
revoke all on function app.automation_conditions_untimed(jsonb) from public, anon, authenticated, service_role;

create or replace function app.automation_resume_wait(p_wait uuid) returns text
language plpgsql security definer
set search_path = ''
as $$
declare
  v_wait app.automation_waits%rowtype;
  v_auto public.automations%rowtype;
  v_run public.automation_runs%rowtype;
  v_record jsonb;
  v_from integer;
  v_stop integer;
  v_note jsonb;
  v_result jsonb;
  v_steps jsonb;
  v_ok integer;
  v_total integer;
  v_status text;
  v_slot integer;
  v_labelled boolean;
begin
  select * into v_wait from app.automation_waits w
   where w.id = p_wait and w.ended_at is null
     and ((w.kind = 'time' and w.resume_at <= now()) or (w.kind = 'until' and w.next_check_at <= now()))
   for update skip locked;
  if not found then
    return null;
  end if;
  select * into v_run from public.automation_runs r where r.organization_id = v_wait.organization_id and r.id = v_wait.run_id;
  select * into v_auto from public.automations a where a.organization_id = v_wait.organization_id and a.id = v_wait.automation_id;
  if v_run.id is null or v_auto.id is null then
    update app.automation_waits set ended_at = now(), end_reason = 'rule_off' where id = v_wait.id;
    return 'ended';
  end if;
  -- the reasons to stop: the rule is off (a rule switched off stops its waiting runs), the business cannot write or lost the
  -- key, the record is gone or in the recycle bin
  if not v_auto.is_active then
    perform app.automation_wait_end(v_wait, 'rule_off');
    return 'ended';
  end if;
  if not app.org_writable(v_wait.organization_id) then
    perform app.automation_wait_end(v_wait, 'org_closed');
    return 'ended';
  end if;
  if not app.org_has_feature(v_wait.organization_id, 'automation_flows')
     or not app.automation_trigger_flags_ok(v_wait.organization_id, v_wait.trigger_type) then
    perform app.automation_wait_end(v_wait, 'feature_off');
    return 'ended';
  end if;
  v_record := app.automation_record(v_wait.entity_type, v_wait.organization_id, v_wait.entity_id);
  if v_record is null or (v_record ->> 'deleted_at') is not null then
    perform app.automation_wait_end(v_wait, 'record_gone');
    return 'ended';
  end if;

  if v_wait.kind = 'time' then
    v_from := v_wait.next_pc;
    v_stop := v_wait.next_stop;
    v_note := '[]'::jsonb;
  elsif app.automation_conditions_match(v_record, v_wait.conditions) then
    v_from := v_wait.next_pc;
    v_stop := v_wait.next_stop;
    v_note := jsonb_build_array(jsonb_build_object('action', 'wait', 'status', 'ok', 'held', true));
  elsif v_wait.resume_at <= now() then
    -- (577) ב: the wait ended without the conditions holding: the otherwise section, then the run ends
    v_note := jsonb_build_array(jsonb_build_object('action', 'wait', 'status', 'ok', 'held', false));
    v_from := v_wait.else_pc;
    v_stop := v_wait.else_stop;
  else
    -- the back-off: 15 minutes after the first check, then hourly, never past the deadline
    update app.automation_waits
       set checks = checks + 1,
           next_check_at = least(resume_at, now() + case when checks = 0 then interval '15 minutes' else interval '1 hour' end)
     where id = v_wait.id;
    return 'checked';
  end if;

  -- owner (596) ב: after a wait, when a step is left to run (v_from is set: the steps after the wait, or the otherwise
  -- section of an until-wait), a lead must not be converted or in a status of kind converted or disqualified (else
  -- 'record_closed') and the rule's own conditions must still hold (as app.retry_automation_run judges them; else
  -- 'conditions'); the run then stops. When nothing is left to run (an until-wait past its deadline without its condition
  -- and without an otherwise section, or a wait that is the last step) neither is judged and the run ends as before. An
  -- until-wait judges its own condition above, as before; a check that finds it not yet held returned above.
  -- owner (597) ב: a lead in a status of kind disqualified goes on when the rule starts from a disqualification or its
  -- conditions require a disqualified status (app.automation_wait_keeps_disqualified); a converted lead always stops.
  -- owner (598) ב: the rule's conditions are judged without their working-hours and weekday items
  -- (app.automation_conditions_untimed); everywhere else they are judged as before.
  if v_from is not null and v_wait.entity_type = 'lead'
     and ((v_record ->> 'converted_at') is not null
          or exists (select 1 from public.lead_statuses s
                      where s.organization_id = v_wait.organization_id
                        and s.id = (v_record ->> 'status_id')::uuid
                        and (s.kind = 'converted'
                             or (s.kind = 'disqualified'
                                 and not app.automation_wait_keeps_disqualified(v_wait.organization_id, v_wait.trigger_type,
                                                                                v_wait.trigger_config, v_auto.conditions))))) then
    perform app.automation_wait_end(v_wait, 'record_closed');
    return 'ended';
  end if;
  if v_from is not null and not app.automation_conditions_match(v_record, app.automation_conditions_untimed(v_auto.conditions)) then
    perform app.automation_wait_end(v_wait, 'conditions');
    return 'ended';
  end if;

  update app.automation_waits set ended_at = now(), end_reason = 'resumed' where id = v_wait.id;
  -- the run's version of the steps (579 א) and the trigger it started with, with the rule's own identity
  v_auto.actions := v_wait.actions;
  v_auto.trigger_type := v_wait.trigger_type;
  v_auto.trigger_config := v_wait.trigger_config;
  perform set_config('app.automation_running', 'on', true);
  perform set_config('app.automation_chain', coalesce(v_run.chain, jsonb_build_array(v_run.automation_id::text))::text, true);
  perform set_config('app.automation_chain_parent', '', true);
  perform set_config('app.automation_run_id', v_run.id::text, true);
  v_slot := (txid_current() % 65536)::integer;
  perform 1 from app.automation_rule_runs where slot = v_slot for update skip locked;
  v_labelled := found;
  if v_labelled then
    update app.automation_rule_runs
       set txid = txid_current(), organization_id = v_auto.organization_id, rule_id = v_auto.id
     where slot = v_slot;
  end if;
  if v_from is null then
    v_result := jsonb_build_object('steps', '[]'::jsonb, 'waiting', false);
  else
    v_result := app.automation_flow_exec(v_auto, v_wait.entity_id, v_run.id, v_wait.actions, v_from, v_stop);
  end if;
  if v_labelled then
    update app.automation_rule_runs set rule_id = null where slot = v_slot and txid = txid_current();
  end if;
  perform set_config('app.automation_running', 'off', true);
  perform set_config('app.automation_chain', '', true);
  perform set_config('app.automation_run_id', '', true);

  v_steps := coalesce(v_run.steps, '[]'::jsonb) || v_note || coalesce(v_result -> 'steps', '[]'::jsonb);
  select count(*) filter (where s ->> 'status' = 'ok'), count(*) into v_ok, v_total from jsonb_array_elements(v_steps) s;
  v_status := case when coalesce((v_result ->> 'waiting')::boolean, false) then 'waiting'
                   when v_ok = v_total then 'success' when v_ok = 0 then 'failed' else 'partial' end;
  update public.automation_runs set steps = v_steps, status = v_status where id = v_run.id;
  return v_status;
end;
$$;
revoke all on function app.automation_resume_wait(uuid) from public, anon, authenticated, service_role;
