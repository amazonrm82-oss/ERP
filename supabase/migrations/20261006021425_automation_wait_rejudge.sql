-- =============================================================================
-- AUT-10 follow-up (owner's answer (596) ב, 1 December 2026; review RVW-149): after every wait of an automation run (a
-- fixed wait, and an until-wait that goes on, through its steps or its otherwise section), before the remaining steps
-- run, app.automation_resume_wait judges again:
-- * that the record is live: it exists and is not in the recycle bin (as before; else the wait ends 'record_gone', the
--   run's step says "the record no longer exists"), and a lead is not converted (converted_at) and not in a status of
--   kind 'converted' or 'disqualified' (else the wait ends with the new reason 'record_closed', the run's step says "the
--   lead was converted or marked not relevant": the lead still exists, so it is not 'record_gone');
-- * the rule's own conditions (app.automation_conditions_match on the record, the rule's current conditions, as
--   app.retry_automation_run in 021417 judges them); else the wait ends with the new reason 'conditions' (the run's step
--   says "the conditions of the automation no longer hold").
-- Either way the run is 'stopped' (no failure notice), as the other stops. The two checks are made only when a step is
-- left to run (the step to go on from is set). So they are not made: when an until-wait's check finds its own condition
-- not yet held before its deadline (checked again later, as before); and when the wait leaves nothing to run, i.e. an
-- until-wait whose deadline passed without its condition and that has no otherwise section, or a wait that is the last
-- step: that run ends as before (success or partial by its earlier steps). An until-wait's own condition is judged as
-- before. A rule without conditions is judged only for the record.
-- Redefined: app.automation_wait_end (021420's body plus the 'conditions' and 'record_closed' texts),
-- app.automation_resume_wait (021420's body plus the two checks); the end_reason check of app.automation_waits takes
-- 'conditions' and 'record_closed'. Grants unchanged.
-- Every statement is safe to run twice. No drops but the constraint's own replacement, no row removal.
-- =============================================================================

alter table app.automation_waits drop constraint if exists automation_waits_end_reason_check;
alter table app.automation_waits add constraint automation_waits_end_reason_check
  check (end_reason is null or end_reason in ('resumed', 'rule_off', 'record_gone', 'org_closed', 'feature_off', 'error', 'conditions', 'record_closed'));

create or replace function app.automation_wait_end(p_wait app.automation_waits, p_reason text) returns void
language plpgsql security definer
set search_path = ''
as $$
begin
  update app.automation_waits set ended_at = now(), end_reason = p_reason where id = p_wait.id and ended_at is null;
  update public.automation_runs r
     set steps = r.steps || jsonb_build_array(jsonb_build_object('action', 'wait', 'status', 'error', 'error',
           case p_reason
             when 'rule_off' then 'the automation was switched off while waiting'
             when 'record_gone' then 'the record no longer exists'
             -- owner (596) ב: after a wait the rule's own conditions no longer hold, or the lead was closed
             when 'conditions' then 'the conditions of the automation no longer hold'
             when 'record_closed' then 'the lead was converted or marked not relevant'
             when 'org_closed' then 'the business is closed'
             when 'feature_off' then 'advanced automations are not in the plan'
             else 'the run stopped with an error'
           end)),
         status = 'stopped'
   where r.organization_id = p_wait.organization_id and r.id = p_wait.run_id and r.status = 'waiting';
end;
$$;
revoke all on function app.automation_wait_end(app.automation_waits, text) from public, anon, authenticated, service_role;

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
  if v_from is not null and v_wait.entity_type = 'lead'
     and ((v_record ->> 'converted_at') is not null
          or exists (select 1 from public.lead_statuses s
                      where s.organization_id = v_wait.organization_id
                        and s.id = (v_record ->> 'status_id')::uuid
                        and s.kind in ('converted', 'disqualified'))) then
    perform app.automation_wait_end(v_wait, 'record_closed');
    return 'ended';
  end if;
  if v_from is not null and not app.automation_conditions_match(v_record, v_auto.conditions) then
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
