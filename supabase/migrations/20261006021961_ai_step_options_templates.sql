-- Wave 4 completion round, item 17 (AUT-14).
-- (1) A classification shows the model every option of its field, not the first 100: public.ai_step_compose (021483's body;
--     only the classify target's options changed; test 470's pin) answers the field's options in their order while their
--     total length stays within app.ai_step_options_budget() (8,000 characters and 600 words, words ended only by its explicit whitespace class, each option counted as the model
--     sees it: its first 100 characters and a line break), and `options_total`. The budget keeps the options block under the
--     worker's fixed share of the model's input (src/features/ai/automation-step.ts AI_STEP_OPTIONS_SHARE: 10,000 characters,
--     750 words), so a field the app allows (100 options of 100 characters) always fits; only a longer list, written past the
--     app's limit, is cut, and then the step's run log entry carries ai_options {shown, total}, kept by app.ai_step_mark, and
--     the run page says so. An option goes out at most 500 characters long (the worker's shape).
-- (2) A platform automation template (ADM-06) is judged by the `answered` placement rule like a business's own rule:
--     app.automation_template_problem (021666's body) answers 'converted' when app.automation_answered_misplaced holds for
--     the template's entity and conditions, or for any flow step's conditions (021488's trigger rule: an answered condition
--     only on a lead rule, or a task rule with on: "lead").
-- Safe to run twice.

-- item 17: the options budget of a classification (TS mirror AI_STEP_OPTIONS_BUDGET in src/features/ai/automation-step.ts)
-- 'separators' is the one whitespace class a word ends at, as the characters of a bracket expression (built with chr(), so
-- no escape travels through the connector): tab, line feed, vertical tab, form feed, carriage return, space, U+0085, U+00A0,
-- U+1680, U+2000..U+200A, U+2028, U+2029, U+202F, U+205F, U+3000 (= AI_STEP_WORD_SEPARATORS; a unit test compares them)
create or replace function app.ai_step_options_budget() returns jsonb
language sql immutable
set search_path = ''
as $$
  select jsonb_build_object('chars', 8000, 'words', 600,
    'separators', chr(9) || chr(10) || chr(11) || chr(12) || chr(13) || chr(32) || chr(133) || chr(160) || chr(5760)
                  || chr(8192) || '-' || chr(8202) || chr(8232) || chr(8233) || chr(8239) || chr(8287) || chr(12288))
$$;
revoke all on function app.ai_step_options_budget() from public, anon, authenticated, service_role;

-- item 17 (1): 021483's body; only the classify target's options changed
create or replace function public.ai_step_compose(p_job uuid, p_lease uuid) returns jsonb
language plpgsql security definer
set search_path = ''
as $$
declare
  v_job app.jobs;
  v_row app.ai_step_jobs;
  v_org uuid;
  v_judge jsonb;
  v_step jsonb;
  v_action text;
  v_credits integer;
  v_cap numeric;
  v_month date;
  v_m app.ai_usage_months%rowtype;
  v_used integer;
  v_usage uuid;
  v_def public.field_definitions;
  v_target jsonb;
  v_budget jsonb := app.ai_step_options_budget();  -- item 17
  v_options jsonb;                                -- item 17
  v_total integer;                                -- item 17
begin
  select * into v_job from app.jobs j where j.id = p_job for update;
  if v_job.id is null or v_job.kind <> 'ai.step' or v_job.status <> 'running' or v_job.lease_id is distinct from p_lease
     or v_job.locked_until is null or v_job.locked_until < now() then
    return jsonb_build_object('refused', 'stale');
  end if;
  if not app.job_payload_ok('ai.step', v_job.payload) then
    return jsonb_build_object('refused', 'invalid');
  end if;
  v_org := v_job.organization_id;
  select * into v_row from app.ai_step_jobs s
   where s.run_id = (v_job.payload ->> 'run_id')::uuid and s.step_key = v_job.payload ->> 'step_key'
   for update;
  if v_row.run_id is null or v_row.job_id is distinct from v_job.id or v_row.organization_id <> v_org
     or v_row.automation_id <> (v_job.payload ->> 'automation_id')::uuid or v_row.entity_type <> v_job.payload ->> 'entity_type'
     or v_row.record_id <> (v_job.payload ->> 'record_id')::uuid then
    return jsonb_build_object('refused', 'invalid');
  end if;
  if v_row.state <> 'queued' then
    return jsonb_build_object('refused', 'finished');
  end if;
  if v_row.composed_lease is not distinct from p_lease then
    return jsonb_build_object('refused', 'composed');
  end if;
  -- review M4 (d), delta N2: a step queued more than a day ago is not acted on any more (the step's own queueing time: a run
  -- resumed after a wait keeps its first row)
  if v_row.created_at < now() - interval '24 hours' then
    perform app.ai_step_mark(v_org, v_row.run_id, v_row.step_key, 'refused', 'stale_event');
    perform app.ai_step_release(v_org, v_row.run_id, v_row.step_key);
    return jsonb_build_object('refused', 'stale_event');
  end if;

  v_judge := app.ai_step_judge(v_row);
  if v_judge ? 'refused' then
    -- review L6: every refusal is marked on the run's log, 'invalid' too
    perform app.ai_step_mark(v_org, v_row.run_id, v_row.step_key, 'refused', v_judge ->> 'refused');
    perform app.ai_step_release(v_org, v_row.run_id, v_row.step_key);
    return jsonb_build_object('refused', v_judge ->> 'refused');
  end if;
  v_step := v_judge -> 'step';

  -- delta N4: an earlier lease's reservation left pending (its record rolled back by a re-raised lock conflict, or a worker
  -- that died before or after the provider call) is left alone: the 10-minute expiry gives its credit back
  -- review L3: reservations left pending past their window go back first, as public.ai_credit_take does
  perform app.ai_usage_expire(v_org, 200);

  -- (701) ב: the automation cap, under the month row's lock (the persons' quota is not touched)
  v_action := case v_step ->> 'mode' when 'classify' then 'automation_classify' else 'automation_summary' end;
  v_credits := (app.ai_automation_action_credits() ->> v_action)::integer;
  v_cap := app.ai_automation_cap(v_org);
  v_month := app.ai_month(v_org);
  insert into app.ai_usage_months (organization_id, month) values (v_org, v_month)
  on conflict (organization_id, month) do nothing;
  select * into v_m from app.ai_usage_months where organization_id = v_org and month = v_month for update;
  if v_cap is not null and v_m.automation_credits + v_credits > v_cap then
    perform app.ai_step_mark(v_org, v_row.run_id, v_row.step_key, 'refused', 'cap');
    perform app.ai_step_release(v_org, v_row.run_id, v_row.step_key);
    return jsonb_build_object('refused', 'cap');
  end if;
  update app.ai_usage_months set automation_credits = automation_credits + v_credits
   where organization_id = v_org and month = v_month
  returning automation_credits into v_used;
  insert into public.ai_usage_log (organization_id, user_id, action, credits, month, by_automation)
  values (v_org, null, v_action, v_credits, v_month, true)
  returning id into v_usage;
  -- the owners and admins hear once a month when the automations' credits run out
  if v_cap is not null and v_cap > 0 and v_used >= v_cap and v_m.automation_warned_at is null then
    update app.ai_usage_months set automation_warned_at = now() where organization_id = v_org and month = v_month;
    insert into public.notifications (organization_id, user_id, type, title, body)
    select v_org, m.user_id, 'system', 'קרדיטי ה-AI של האוטומציות נגמרו החודש',
           'האוטומציות השתמשו ב-' || v_used || ' מתוך ' || trunc(v_cap)::bigint || ' קרדיטים (20% מקרדיטי ה-AI של החודש). צעדי AI באוטומציות ייעצרו עד תחילת החודש הבא או עד הגדלת החבילה.'
      from public.memberships m
     where m.organization_id = v_org and m.status = 'active' and m.role in ('owner', 'admin');
  end if;
  update app.ai_step_jobs set composed_lease = p_lease, usage_id = v_usage
   where run_id = v_row.run_id and step_key = v_row.step_key;

  if v_step ->> 'target' = 'note' then
    v_target := jsonb_build_object('kind', 'note');
  else
    select * into v_def from public.field_definitions f
     where f.organization_id = v_org and f.object_type = v_row.entity_type and f.key = substr(v_step ->> 'target', 4) and f.is_active;
    v_target := jsonb_build_object('kind', 'field', 'label', v_def.label, 'field_type', v_def.field_type);
    if v_step ->> 'mode' = 'classify' then
      -- item 17: every option of the field, in its order, while the options' total length stays within
      -- app.ai_step_options_budget() (each counted as the model sees it: its first 100 characters and a line break);
      -- an option is answered at most 500 characters long (the worker's shape). When the budget leaves options out, the
      -- step's run log says how many of how many were shown (ai_options: {shown, total}; app.ai_step_mark keeps it).
      select coalesce(jsonb_agg(left(x.o, 500) order by x.n) filter (where x.chars <= (v_budget ->> 'chars')::integer
                                                                       and x.words <= (v_budget ->> 'words')::integer), '[]'::jsonb),
             count(*)::integer
        into v_options, v_total
        from (select e.o, e.n,
                     sum(char_length(left(e.o, 100)) + 1) over (order by e.n) as chars,
                     sum(regexp_count(left(e.o, 100), '[^' || (v_budget ->> 'separators') || ']+')) over (order by e.n) as words
                from jsonb_array_elements_text(case when jsonb_typeof(v_def.options) = 'array' then v_def.options
                                                    else '[]'::jsonb end) with ordinality e(o, n)) x;
      v_target := v_target || jsonb_build_object('options', v_options, 'options_total', v_total);
      if jsonb_array_length(v_options) < v_total then
        update public.automation_runs r
           set steps = (select coalesce(jsonb_agg(case when x.e ->> 'action' = 'ai_step' and x.e ->> 'step_key' = v_row.step_key
                                                       then x.e || jsonb_build_object('ai_options',
                                                              jsonb_build_object('shown', jsonb_array_length(v_options), 'total', v_total))
                                                       else x.e end order by x.o), '[]'::jsonb)
                          from jsonb_array_elements(r.steps) with ordinality x(e, o))
         where r.organization_id = v_org and r.id = v_row.run_id and jsonb_typeof(r.steps) = 'array'
           and exists (select 1 from jsonb_array_elements(r.steps) s where s ->> 'action' = 'ai_step' and s ->> 'step_key' = v_row.step_key);
      end if;
    end if;
  end if;
  return jsonb_build_object(
    'usage_id', v_usage,
    'mode', v_step ->> 'mode',
    'action', v_action,
    'entity_type', v_row.entity_type,
    'target', v_target,
    'instructions', v_step -> 'instructions',
    'record', app.ai_step_record_facts(v_org, v_row.entity_type, v_row.record_id));
end;
$$;
revoke all on function public.ai_step_compose(uuid, uuid) from public, anon, authenticated;
grant execute on function public.ai_step_compose(uuid, uuid) to service_role;

-- item 17 (2): 021666's body plus the answered placement rule
create or replace function app.automation_template_problem(
  p_title text, p_description text, p_missing text, p_rule jsonb, p_db_rule jsonb
) returns text
language plpgsql stable
set search_path = ''
as $$
declare
  v jsonb;
begin
  if p_title is null or char_length(btrim(p_title)) not between 1 and 80 then
    return 'title';
  end if;
  if p_description is null or char_length(btrim(p_description)) not between 1 and 600 then
    return 'description';
  end if;
  if p_missing is not null and char_length(btrim(p_missing)) not between 1 and 300 then
    return 'missing';
  end if;
  -- the builder's form: a name, a trigger, conditions and 1..60 steps; a placeholder only where the app fills one; at
  -- most 20,000 characters of JSON and only the builder's own keys (ruleSchema; tests/unit/platform-templates compares)
  if jsonb_typeof(p_rule) is distinct from 'object'
     or char_length(p_rule::text) > 20000
     or not app.template_keys_ok(p_rule, array['name', 'trigger', 'trigger_to', 'trigger_number', 'trigger_field',
          'trigger_direction', 'trigger_days', 'trigger_value', 'trigger_form_id', 'trigger_frequency', 'trigger_time',
          'trigger_weekdays', 'trigger_doc_types', 'trigger_min', 'trigger_calendar', 'conditions', 'actions'])
     or jsonb_typeof(p_rule -> 'name') is distinct from 'string' or char_length(btrim(p_rule ->> 'name')) not between 1 and 80
     or jsonb_typeof(p_rule -> 'trigger') is distinct from 'string'
     or jsonb_typeof(p_rule -> 'conditions') is distinct from 'array'
     or jsonb_typeof(p_rule -> 'actions') is distinct from 'array'
     or jsonb_array_length(p_rule -> 'actions') not between 1 and 60
     or (jsonb_typeof(p_rule -> 'trigger_to') = 'object'
         and not (app.template_keys_ok(p_rule -> 'trigger_to', array['status_name'])
                  and app.template_text_ok(p_rule -> 'trigger_to' -> 'status_name', 60)))
     or exists (select 1 from jsonb_each(p_rule) e
                 where jsonb_typeof(e.value) = 'object' and e.key <> 'trigger_to') then
    return 'rule';
  end if;
  for v in select e.value from jsonb_array_elements(p_rule -> 'actions') e loop
    if jsonb_typeof(v) <> 'object'
       or exists (select 1 from jsonb_each(v) f
                   where jsonb_typeof(f.value) = 'object'
                     and not (f.key = 'pipeline_id' and v ->> 'type' = 'create_deal'
                              and f.value = '{"pipeline": "first_open"}'::jsonb)) then
      return 'rule';
    end if;
  end loop;
  -- the converted rule: the automations table's limits and the engine's own step and condition rules
  if jsonb_typeof(p_db_rule) is distinct from 'object'
     or char_length(p_db_rule::text) > 20000
     or jsonb_typeof(p_db_rule -> 'name') is distinct from 'string'
     or char_length(btrim(p_db_rule ->> 'name')) not between 1 and 80
     or p_db_rule ->> 'name' is distinct from p_rule ->> 'name'
     or p_db_rule ->> 'entity_type' is null
     or p_db_rule ->> 'entity_type' not in ('lead', 'contact', 'company', 'deal', 'task')
     or jsonb_typeof(p_db_rule -> 'trigger_type') is distinct from 'string'
     or (p_db_rule ->> 'trigger_type') !~ '^[a-z_]{1,40}$'
     or jsonb_typeof(p_db_rule -> 'trigger_config') is distinct from 'object'
     or jsonb_typeof(p_db_rule -> 'conditions') is distinct from 'array'
     or not app.automation_conditions_ok(p_db_rule -> 'conditions')
     or not app.automation_actions_ok(p_db_rule -> 'actions') then
    return 'converted';
  end if;
  -- item 17 (2): an answered condition only where it can hold (a lead rule, or a task rule with on: "lead"), at the top and
  -- in every flow step's conditions, as app.automations_conditions_check judges a business's rule (021488)
  if app.automation_answered_misplaced(p_db_rule ->> 'entity_type', p_db_rule -> 'conditions')
     or exists (select 1 from jsonb_array_elements(case when jsonb_typeof(p_db_rule -> 'actions') = 'array'
                                                        then p_db_rule -> 'actions' else '[]'::jsonb end) a
                 where jsonb_typeof(a) = 'object' and jsonb_typeof(a -> 'conditions') = 'array'
                   and app.automation_answered_misplaced(p_db_rule ->> 'entity_type', a -> 'conditions')) then
    return 'converted';
  end if;
  return null;
end;
$$;
revoke all on function app.automation_template_problem(text, text, text, jsonb, jsonb) from public, anon, authenticated;
