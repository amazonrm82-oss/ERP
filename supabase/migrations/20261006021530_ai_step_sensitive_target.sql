-- =============================================================================
-- AUT-14 follow-up, owner's answer (796) א (18 December 2026): an AI automation step never fills a SENSITIVE field
-- =============================================================================
-- A classification (or a summary) by AI is automatic inference and must not fill a field whose
-- field_definitions.privacy_class = 'sensitive' (PRK-01); such a field is filled by a person or by the customer's own form.
-- Removing the note and the tag (answer ב) would only hide it. Enforced on the save and at run time:
-- * Save (trigger automations_ai_step_check): a NEW or changed AI step (one the rule did not already hold with the same
--   record type, 021483's rule, so a version restore and a copy count as new, as in 021486) whose target field is sensitive
--   NOW is refused for every person who may write the rule, owners and admins included (P0001, hint
--   automation:ai_step_sensitive). A stored step that is exactly the same stays saveable (a rename or a switch-off of a rule
--   whose field became sensitive later); its runs are refused below. Server writers are not judged, as before.
-- * Run time (app.ai_step_judge, called by public.ai_step_compose before it takes a credit and by public.ai_step_record
--   after it locks the record and before it writes anything): a step whose target field is sensitive NOW is refused with
--   code sensitive_field, marked on the run's log and the waiting run released, as every other judge refusal. Compose
--   takes no credit; in record the provider already ran, so the credit stays counted as for every other judge refusal
--   there. No field, note or tag is written. The two worker functions are unchanged (their md5 in test 470 too).
-- Redefined: app.automations_ai_step_check (021486's body plus the lines marked (796) א) and app.ai_step_judge (021483's
-- body plus the lines marked (796) א). New: app.ai_step_target_sensitive. Signatures and grants unchanged. No statement
-- starts with drop; no row is removed or rewritten. Safe to run twice.

-- (796) א: whether an AI step's target is a custom field of the record type that is marked sensitive (active or not)
create or replace function app.ai_step_target_sensitive(p_org uuid, p_entity text, p_step jsonb) returns boolean
language sql stable security definer
set search_path = ''
as $$
  select coalesce(coalesce(p_step ->> 'target', '') like 'cf:%' and exists (
    select 1 from public.field_definitions f
     where f.organization_id = p_org and f.object_type = p_entity and f.key = substr(p_step ->> 'target', 4)
       and f.privacy_class = 'sensitive'), false)
$$;
revoke all on function app.ai_step_target_sensitive(uuid, text, jsonb) from public, anon, authenticated, service_role;

create or replace function app.automations_ai_step_check() returns trigger
language plpgsql security definer
set search_path = ''
as $$
declare
  v_step jsonb;
  v_problem text;
  v_cap numeric;
begin
  -- server writes pass; outsider guard: a session that may not write the rule is left to RLS (42501), learning nothing
  if auth.uid() is null or not coalesce(app.can_manage_automations(new.organization_id), false) then
    return new;
  end if;
  if jsonb_typeof(new.actions) is distinct from 'array'
     or not exists (select 1 from jsonb_array_elements(new.actions) a where a ->> 'type' = 'ai_step') then
    return new;
  end if;
  for v_step in select a from jsonb_array_elements(new.actions) a where a ->> 'type' = 'ai_step' loop
    -- a step the rule already held with the same record type is not judged again (a field hidden since keeps the rule
    -- editable; the run logs it)
    -- a step of another shape is refused by the table's check (app.automation_actions_ok)
    continue when not app.automation_ai_step_shape_ok(v_step);
    continue when tg_op = 'UPDATE' and new.entity_type = old.entity_type and jsonb_typeof(old.actions) = 'array'
                  and old.actions @> jsonb_build_array(v_step);
    v_problem := app.ai_step_target_problem(new.organization_id, new.entity_type, v_step);
    if v_problem = 'entity' then
      raise exception 'an AI step runs on a lead, a contact or a deal' using errcode = 'P0001', hint = 'automation:ai_step';
    elsif v_problem is not null then
      raise exception 'the AI step''s field does not fit' using errcode = 'P0001', hint = 'automation:ai_step_field';
    end if;
    -- AUT-14 (796) א: a NEW or changed AI step never fills a sensitive field, whoever saves it (owners and admins too); a
    -- stored step is not judged again above, so a field marked sensitive since keeps its rule (the run is refused)
    if app.ai_step_target_sensitive(new.organization_id, new.entity_type, v_step) then
      raise exception 'an AI step does not fill a sensitive field' using errcode = 'P0001', hint = 'automation:ai_step_sensitive';
    end if;
    -- AUT-14 (724) ג: a NEW or changed classification never names a field with an option a tag cannot be named by (over
    -- 40 characters, the tags' check); a stored step is not judged again above, so a field that gained such an option
    -- since keeps its rule (the run writes the field and the note, code tag_too_long)
    if app.ai_step_option_too_long(new.organization_id, new.entity_type, v_step) then
      raise exception 'the AI step''s field has an option longer than a tag''s name' using errcode = 'P0001', hint = 'automation:ai_step_field';
    end if;
    v_cap := app.ai_automation_cap(new.organization_id);
    if v_cap is not null and v_cap <= 0 then
      raise exception 'AI steps are not in the plan' using errcode = 'P0001', hint = 'feature:ai_automation';
    end if;
  end loop;
  return new;
end;
$$;
revoke all on function app.automations_ai_step_check() from public, anon, authenticated, service_role;

-- the rule's step the job names, while the rule, the run and the record still hold; null + the refusal code otherwise
create or replace function app.ai_step_judge(p_row app.ai_step_jobs) returns jsonb
language plpgsql stable security definer
set search_path = ''
as $$
declare
  v_auto public.automations;
  v_step jsonb;
  v_rec jsonb;
begin
  select * into v_auto from public.automations a where a.organization_id = p_row.organization_id and a.id = p_row.automation_id;
  if v_auto.id is null or not v_auto.is_active or v_auto.entity_type <> p_row.entity_type then
    return jsonb_build_object('refused', 'rule_changed');
  end if;
  select x.a into v_step
    from jsonb_array_elements(case when jsonb_typeof(v_auto.actions) = 'array' then v_auto.actions else '[]'::jsonb end)
         with ordinality x(a, o)
   where x.a ->> 'type' = 'ai_step' and app.ai_step_key(app.ai_step_occurrence(v_auto.actions, x.o::integer), x.a) = p_row.step_key
   limit 1;
  if v_step is null or not app.automation_ai_step_shape_ok(v_step) then
    return jsonb_build_object('refused', 'rule_changed');
  end if;
  if not exists (select 1 from public.automation_runs r
                  where r.organization_id = p_row.organization_id and r.id = p_row.run_id
                    and r.automation_id = p_row.automation_id and r.entity_id = p_row.record_id) then
    return jsonb_build_object('refused', 'invalid');
  end if;
  v_rec := app.automation_record(p_row.entity_type, p_row.organization_id, p_row.record_id);
  if v_rec is null or (v_rec ->> 'deleted_at') is not null then
    return jsonb_build_object('refused', 'record_gone');
  end if;
  if not app.ai_enabled(p_row.organization_id) then
    return jsonb_build_object('refused', 'ai_off');
  end if;
  if not app.ai_processor_in_force() then
    return jsonb_build_object('refused', 'not_yet');
  end if;
  if not app.org_writable(p_row.organization_id) then
    return jsonb_build_object('refused', 'read_only');
  end if;
  if app.org_sensitive_mode(p_row.organization_id) then
    return jsonb_build_object('refused', 'sensitive_mode');
  end if;
  if app.ai_step_target_problem(p_row.organization_id, p_row.entity_type, v_step) is not null then
    return jsonb_build_object('refused', 'field_gone');
  end if;
  -- AUT-14 (796) א: a field marked sensitive (also after the rule was saved) is never filled by AI
  if app.ai_step_target_sensitive(p_row.organization_id, p_row.entity_type, v_step) then
    return jsonb_build_object('refused', 'sensitive_field');
  end if;
  return jsonb_build_object('step', v_step, 'automation_name', left(v_auto.name, 80));
end;
$$;
revoke all on function app.ai_step_judge(app.ai_step_jobs) from public, anon, authenticated, service_role;
