-- =============================================================================
-- AUT-10: waits (a fixed time, or until a condition holds) and branches in an automation
-- =============================================================================
-- Owner's answers (30 November 2026): (576) ב a wait may be up to 365 days; (577) ב a "wait until a condition holds" that did
-- not hold by the end of its wait continues in its "otherwise" branch; (578) ב a branch step holds up to 5 branches judged in
-- order, the first whose condition holds runs, plus an optional "otherwise"; (579) א a waiting run continues with the
-- version it started with; (583) ב waits and branches are from Pro up (the plan key automation_flows of 021420).
--
-- The shape: the steps stay ONE flat list (automations.actions), with marker steps that open and close a block, so every
-- existing check that walks a rule's steps (the SMS and email collection rule, the payment-link service rule, ...) keeps
-- seeing every step a branch holds:
-- * {type: wait, amount, unit: minutes|hours|days}: wait that long (1 minute .. 365 days; the job wakes every 5 minutes).
-- * {type: wait, amount, unit, conditions: [AUT-05 items]} + optional {type: wait_else} + {type: wait_end}: wait until the
--   conditions hold, at most that long. Holding (judged at once, then every 5 minutes) continues after wait_end; the end of
--   the wait without holding runs the steps between wait_else and wait_end, and then the run ends (577 ב). Nothing may stand
--   between the wait and its wait_else / wait_end.
-- * {type: branch_if, conditions} [steps] ({type: branch_elif, conditions} [steps]){0..4} ({type: branch_else} [steps])?
--   {type: branch_end}: the first section whose conditions hold runs, else the otherwise section, else nothing; then the
--   steps after branch_end (578 ב). A section may be empty.
-- * Conditions are AUT-05's shape (app.automation_conditions_ok, non-empty) on the rule's own record or a linked one, judged
--   by app.automation_conditions_match when the branch or the wait is reached.
-- * Bounds (app.automation_flow_parse, the one parser of the save check and the engine; = flowProblem() in TS): at most 60
--   steps in all, 20 that do work (anything but a wait or a marker), 10 waits; a block inside a block is allowed, a third
--   level is not ("depth").
-- * A person's save: app.automations_flow_check (021420's body) also refuses a list the parser refuses (hint
--   automation:flow), and a wait in a rule of the trigger 'manual' (hint automation:manual_wait; it is judged on a change
--   of the steps or of the trigger): after a wait the rest of a run has no session, so a button run's checks of the person
--   who pressed (the collection right, the presser's hourly limits, who pressed) could not hold. Likewise a button rule may
--   not name, in a run_automation step, a rule that holds a wait (the same hint). Adding a wait to a rule that some button
--   rule names is not refused at save: the engine's own rule below stops it.
-- * THE RULE OF THE ENGINE: a wait is never recorded while the run has a session (auth.uid() is not null: a button press, an
--   admin's test run, a run-now, and anything chained from them in the same transaction). Reaching a wait there stops the
--   run at that step with the error 'a wait does not run in a run a person started' (no wait row), so nothing ever runs
--   later without the person whose checks a step needs (the collection right, the 30-an-hour limits, pressed_by, the
--   audit's actor). Runs without a session (the outbox, the schedules, a retry, a resumed wait) wait as designed.
--   A press whose chained rule stopped this way still answers ok, with the warning 'wait' (public.run_manual_automation,
--   021420; the transaction-local mark app.automation_wait_refused). Saving is refused for a button rule naming a rule
--   that waits, for adding a wait to a rule a button rule names (automation:manual_wait), and for turning a rule into a
--   button rule while a rule that is not a button rule names it (automation:run_manual).
-- * Dormant backfill: public.run_dormant_backfill (021140's body) runs in the person's session, so it refuses a rule that
--   holds a wait ({ok: false, reason: 'wait'}; the rule page does not offer it). Dormant-backfill runs (run keys
--   'dormant:') are the only person-started runs AUT-06 may retry later without the session; that is how a dormant rule
--   normally runs (its scan has no session either).
-- * The steps' size: the constraint automations_actions_check (0009: 1..10 steps) becomes app.automation_actions_ok
--   (definer, pure, executable by authenticated and service_role so every writer can write a rule): 1..60 steps that the
--   parser accepts, and at most 10 for a rule without a wait or a branch.
--
-- Running:
-- * app.automation_run_steps (021420's body for a rule without waits or branches, unchanged) runs a rule with them through
--   app.automation_flow_exec(rule, record, run, steps, from, stop): plain steps in batches through app.run_automation_actions,
--   run_automation through app.automation_run_other, branches by their conditions; a wait writes one row of
--   app.automation_waits and the run's status becomes 'waiting'.
-- * app.automation_waits (schema app: RLS on, no grants): the run, the version number, a COPY of the steps the run started
--   with (579 א), the kind (time | until), when to wake (or the deadline), the conditions, where to continue and where an
--   otherwise section ends. A row is never removed by this file: it is marked ended_at / end_reason (removing finished rows
--   needs a hand-pasted delete; follow-up). It cascades with its run and its rule.
-- * pg_cron 'crm-automation-waits' (every 5 minutes) runs app.resume_automation_waits(100, 1000): due waits (a time that
--   came, or an until-wait whose check time came), the oldest first, at most 100 per business and 1,000 a pass, each in its
--   own exception block (3 errors end the wait, note 'error'), within 60 seconds a pass. It first ends the waits of rules
--   that were switched off, of businesses that cannot write, and of businesses without the key (at most 1,000 a pass);
--   then the waits whose time came (fixed waits, and until-waits at their deadline) get the pass first; condition checks
--   take what is left. An until-wait is checked 5 minutes after it starts, then 15 minutes later, then every hour, never
--   past its deadline (next_check_at <= resume_at).
-- * app.automation_resume_wait(wait) (row FOR UPDATE SKIP LOCKED): the rule must still be on (a rule switched off stops its
--   waiting runs), the business writable and holding the key, the record live (not in the recycle bin); else the run ends
--   with a step that says why and the status 'stopped' (no "automation failed" notice). An until-wait whose conditions do
--   not hold yet and whose deadline has not come is checked again in 5 minutes. A resumed run continues with the run's own
--   chain (AUT-12) and is not counted again by AUT-07 (it was counted when it started); its steps are added to the run's log.
--   The rule's trigger must still be in the plan (app.automation_trigger_flags_ok of the trigger the run STARTED with, kept
--   on the wait with its settings), and the steps run with that trigger and its settings, not the rule's current ones.
-- * automation_runs.status takes 'waiting' and 'stopped'.
-- * The capability: public.plans_public (021411's body plus 'automation_flows' after 'branches'; test 344's pin rechecked).
-- Every statement is safe to run twice. No drops but the status constraint's own replacement, no row removal.
-- =============================================================================

alter table public.automation_runs drop constraint if exists automation_runs_status_check;
alter table public.automation_runs add constraint automation_runs_status_check
  check (status in ('success', 'partial', 'failed', 'skipped', 'waiting', 'stopped'));

-- ----------------------------------------------------------------------------
-- The waits
-- ----------------------------------------------------------------------------
create table if not exists app.automation_waits (
  id              uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations (id) on delete cascade,
  automation_id   uuid not null,
  run_id          uuid not null,
  entity_type     text not null,
  entity_id       uuid not null,
  version_no      integer,
  actions         jsonb not null,
  -- the trigger the run started with (its steps are judged with it on resume)
  trigger_type    text not null,
  trigger_config  jsonb not null default '{}'::jsonb,
  kind            text not null check (kind in ('time', 'until')),
  -- 'time': when to continue; 'until': the deadline
  resume_at       timestamptz not null,
  conditions      jsonb,
  -- where to continue (time: after the wait; until: after wait_end, when the conditions hold), and where that part ends
  next_pc         integer not null check (next_pc >= 1),
  next_stop       integer,
  -- until: the otherwise section (null = none) and where it ends (its wait_end)
  else_pc         integer,
  else_stop       integer,
  next_check_at   timestamptz not null default now(),
  -- until: how many times the conditions were checked (the back-off: 5 minutes, 15 minutes, then hourly)
  checks          integer not null default 0,
  attempts        integer not null default 0,
  created_at      timestamptz not null default now(),
  ended_at        timestamptz,
  end_reason      text check (end_reason is null or end_reason in ('resumed', 'rule_off', 'record_gone', 'org_closed', 'feature_off', 'error')),
  unique (organization_id, id),
  foreign key (organization_id, automation_id) references public.automations (organization_id, id) on delete cascade,
  foreign key (organization_id, run_id) references public.automation_runs (organization_id, id) on delete cascade
);
create index if not exists automation_waits_automation_idx on app.automation_waits (organization_id, automation_id);
create index if not exists automation_waits_run_idx on app.automation_waits (organization_id, run_id);
create index if not exists automation_waits_due_idx on app.automation_waits (resume_at) where ended_at is null;
create index if not exists automation_waits_check_idx on app.automation_waits (next_check_at) where ended_at is null and kind = 'until';
create index if not exists automation_waits_open_idx on app.automation_waits (organization_id, automation_id) where ended_at is null;
alter table app.automation_waits enable row level security;
revoke all on app.automation_waits from public, anon, authenticated, service_role;

-- ----------------------------------------------------------------------------
-- The shape of a flow
-- ----------------------------------------------------------------------------
-- the length of a wait step, or null when it is not a valid one (1 minute .. 365 days)
create or replace function app.automation_wait_interval(p_step jsonb) returns interval
language sql immutable
set search_path = ''
as $$
  select case
    when jsonb_typeof(p_step -> 'amount') <> 'number' or (p_step ->> 'amount') !~ '^[0-9]{1,6}$' then null
    when (p_step ->> 'amount')::integer < 1 then null
    when p_step ->> 'unit' = 'minutes' and (p_step ->> 'amount')::integer <= 525600 then make_interval(mins => (p_step ->> 'amount')::integer)
    when p_step ->> 'unit' = 'hours' and (p_step ->> 'amount')::integer <= 8760 then make_interval(hours => (p_step ->> 'amount')::integer)
    when p_step ->> 'unit' = 'days' and (p_step ->> 'amount')::integer <= 365 then make_interval(days => (p_step ->> 'amount')::integer)
  end
$$;
revoke all on function app.automation_wait_interval(jsonb) from public, anon, service_role;
grant execute on function app.automation_wait_interval(jsonb) to authenticated;

-- the conditions of a branch or of an until-wait: AUT-05's shape, at least one
create or replace function app.automation_flow_conditions_ok(p_conditions jsonb) returns boolean
language sql immutable
set search_path = ''
as $$
  select case when jsonb_typeof(p_conditions) = 'array' and jsonb_array_length(p_conditions) between 1 and 10
              then coalesce(app.automation_conditions_ok(p_conditions), false)
              else false end
$$;
revoke all on function app.automation_flow_conditions_ok(jsonb) from public, anon, service_role;
grant execute on function app.automation_flow_conditions_ok(jsonb) to authenticated;

-- Parses a flat list of steps: {"problem": code} or {"blocks": {"<position>": {...}}} (positions 1-based). A branch_if
-- position holds {kind: branch, sections: [positions of if and elifs], else, end}; an until-wait's position {kind: wait,
-- else, end}; an elif's or else's position (of either kind) {end}: reaching it after a section means the section is done.
-- Problems: shape, too_many, depth, conditions, wait, wait_shape, branches. = flowProblem() in TS.
create or replace function app.automation_flow_parse(p_actions jsonb) returns jsonb
language plpgsql immutable
set search_path = ''
as $$
declare
  v_n integer;
  v_i integer;
  v_step jsonb;
  v_type text;
  v_next text;
  v_stack jsonb := '[]'::jsonb;
  v_top jsonb;
  v_len integer;
  v_blocks jsonb := '{}'::jsonb;
  v_work integer := 0;
  v_waits integer := 0;
  v_pos text;
begin
  if jsonb_typeof(p_actions) is distinct from 'array' then
    return jsonb_build_object('problem', 'shape');
  end if;
  v_n := jsonb_array_length(p_actions);
  if v_n > 60 then
    return jsonb_build_object('problem', 'too_many');
  end if;
  for v_i in 1 .. v_n loop
    v_step := p_actions -> (v_i - 1);
    if jsonb_typeof(v_step) is distinct from 'object' then
      return jsonb_build_object('problem', 'shape');
    end if;
    v_type := coalesce(v_step ->> 'type', '');
    v_len := jsonb_array_length(v_stack);
    v_top := case when v_len > 0 then v_stack -> (v_len - 1) end;
    if v_type = 'branch_if' then
      if not app.automation_flow_conditions_ok(v_step -> 'conditions') then
        return jsonb_build_object('problem', 'conditions');
      end if;
      if v_len >= 2 then
        return jsonb_build_object('problem', 'depth');
      end if;
      v_stack := v_stack || jsonb_build_array(jsonb_build_object('kind', 'branch', 'start', v_i, 'sections', jsonb_build_array(v_i), 'else', null));
    elsif v_type = 'branch_elif' then
      if v_top is null or v_top ->> 'kind' <> 'branch' or v_top -> 'else' <> 'null'::jsonb then
        return jsonb_build_object('problem', 'shape');
      end if;
      if jsonb_array_length(v_top -> 'sections') >= 5 then
        return jsonb_build_object('problem', 'branches');
      end if;
      if not app.automation_flow_conditions_ok(v_step -> 'conditions') then
        return jsonb_build_object('problem', 'conditions');
      end if;
      v_top := jsonb_set(v_top, '{sections}', (v_top -> 'sections') || to_jsonb(v_i));
      v_stack := jsonb_set(v_stack, array[(v_len - 1)::text], v_top);
    elsif v_type = 'branch_else' then
      if v_top is null or v_top ->> 'kind' <> 'branch' or v_top -> 'else' <> 'null'::jsonb then
        return jsonb_build_object('problem', 'shape');
      end if;
      v_stack := jsonb_set(v_stack, array[(v_len - 1)::text], jsonb_set(v_top, '{else}', to_jsonb(v_i)));
    elsif v_type = 'branch_end' then
      if v_top is null or v_top ->> 'kind' <> 'branch' then
        return jsonb_build_object('problem', 'shape');
      end if;
      v_blocks := v_blocks || jsonb_build_object((v_top ->> 'start'),
        jsonb_build_object('kind', 'branch', 'sections', v_top -> 'sections', 'else', v_top -> 'else', 'end', v_i));
      for v_pos in select s #>> '{}' from jsonb_array_elements(v_top -> 'sections') s offset 1 loop
        v_blocks := v_blocks || jsonb_build_object(v_pos, jsonb_build_object('end', v_i));
      end loop;
      if v_top -> 'else' <> 'null'::jsonb then
        v_blocks := v_blocks || jsonb_build_object(v_top ->> 'else', jsonb_build_object('end', v_i));
      end if;
      v_stack := v_stack - (v_len - 1);
    elsif v_type = 'wait' then
      if app.automation_wait_interval(v_step) is null then
        return jsonb_build_object('problem', 'wait');
      end if;
      v_waits := v_waits + 1;
      if v_step ? 'conditions' then
        if not app.automation_flow_conditions_ok(v_step -> 'conditions') then
          return jsonb_build_object('problem', 'conditions');
        end if;
        if v_len >= 2 then
          return jsonb_build_object('problem', 'depth');
        end if;
        v_next := p_actions -> v_i ->> 'type';
        if v_next is null or v_next not in ('wait_else', 'wait_end') then
          return jsonb_build_object('problem', 'wait_shape');
        end if;
        v_stack := v_stack || jsonb_build_array(jsonb_build_object('kind', 'wait', 'start', v_i, 'else', null));
      end if;
    elsif v_type = 'wait_else' then
      if v_top is null or v_top ->> 'kind' <> 'wait' or v_top -> 'else' <> 'null'::jsonb then
        return jsonb_build_object('problem', 'wait_shape');
      end if;
      v_stack := jsonb_set(v_stack, array[(v_len - 1)::text], jsonb_set(v_top, '{else}', to_jsonb(v_i)));
    elsif v_type = 'wait_end' then
      if v_top is null or v_top ->> 'kind' <> 'wait' then
        return jsonb_build_object('problem', 'wait_shape');
      end if;
      v_blocks := v_blocks || jsonb_build_object((v_top ->> 'start'), jsonb_build_object('kind', 'wait', 'else', v_top -> 'else', 'end', v_i));
      if v_top -> 'else' <> 'null'::jsonb then
        v_blocks := v_blocks || jsonb_build_object(v_top ->> 'else', jsonb_build_object('end', v_i));
      end if;
      v_stack := v_stack - (v_len - 1);
    else
      v_work := v_work + 1;
    end if;
  end loop;
  if jsonb_array_length(v_stack) > 0 then
    return jsonb_build_object('problem', 'shape');
  end if;
  if v_work > 20 or v_waits > 10 then
    return jsonb_build_object('problem', 'too_many');
  end if;
  return jsonb_build_object('blocks', v_blocks);
end;
$$;
revoke all on function app.automation_flow_parse(jsonb) from public, anon, service_role;
grant execute on function app.automation_flow_parse(jsonb) to authenticated;

-- The steps a rule may hold, for every writer (the constraint automations_actions_check): 1..60 that the parser accepts, at
-- most 10 without a wait or a branch. Definer and pure, so a writer needs execute on this one function only.
create or replace function app.automation_actions_ok(p_actions jsonb) returns boolean
language sql immutable security definer
set search_path = ''
as $$
  select case
    when jsonb_typeof(p_actions) is distinct from 'array' then false
    when jsonb_array_length(p_actions) not between 1 and 60 then false
    when app.automation_flow_parse(p_actions) ? 'problem' then false
    else jsonb_array_length(p_actions) <= 10
         or exists (select 1 from jsonb_array_elements(p_actions) a
                     where a ->> 'type' in ('wait', 'wait_else', 'wait_end', 'branch_if', 'branch_elif', 'branch_else', 'branch_end'))
  end
$$;
revoke all on function app.automation_actions_ok(jsonb) from public, anon;
grant execute on function app.automation_actions_ok(jsonb) to authenticated, service_role;

alter table public.automations drop constraint if exists automations_actions_check;
alter table public.automations add constraint automations_actions_check check (app.automation_actions_ok(actions));

-- whether a rule's steps hold a wait or a branch (a block or a wait step)
create or replace function app.automation_has_flow_blocks(p_actions jsonb) returns boolean
language sql immutable
set search_path = ''
as $$
  select jsonb_typeof(p_actions) = 'array'
     and exists (select 1 from jsonb_array_elements(p_actions) a
                  where jsonb_typeof(a) = 'object'
                    and a ->> 'type' in ('wait', 'wait_else', 'wait_end', 'branch_if', 'branch_elif', 'branch_else', 'branch_end'))
$$;
revoke all on function app.automation_has_flow_blocks(jsonb) from public, anon, service_role;
grant execute on function app.automation_has_flow_blocks(jsonb) to authenticated;

-- whether a rule's steps hold a wait (of either kind)
create or replace function app.automation_has_wait(p_actions jsonb) returns boolean
language sql immutable
set search_path = ''
as $$
  select jsonb_typeof(p_actions) = 'array'
     and exists (select 1 from jsonb_array_elements(p_actions) a where jsonb_typeof(a) = 'object' and a ->> 'type' = 'wait')
$$;
revoke all on function app.automation_has_wait(jsonb) from public, anon, service_role;
grant execute on function app.automation_has_wait(jsonb) to authenticated;

-- ----------------------------------------------------------------------------
-- A person's save (021420's body plus the shape of waits and branches)
-- ----------------------------------------------------------------------------
create or replace function app.automations_flow_check() returns trigger
language plpgsql security invoker
set search_path = ''
as $$
declare
  v_step jsonb;
begin
  if current_user <> 'authenticated' or not coalesce(app.is_member(new.organization_id), false) then
    return new;
  end if;
  if tg_op = 'UPDATE' and new.actions is not distinct from old.actions and new.trigger_type is not distinct from old.trigger_type then
    return new;
  end if;
  -- the rule as a run_automation target of other rules (an update: the rule exists for others to name)
  if tg_op = 'UPDATE' then
    -- turned into a button rule while a rule that is not a button rule names it
    if new.trigger_type = 'manual' and old.trigger_type is distinct from 'manual' and exists (
         select 1 from public.automations a
          where a.organization_id = new.organization_id and a.id <> new.id and a.trigger_type <> 'manual'
            and a.actions @> jsonb_build_array(jsonb_build_object('type', 'run_automation', 'automation_id', new.id::text))) then
      raise exception 'only a button automation may run a button automation' using errcode = 'P0001', hint = 'automation:run_manual';
    end if;
    -- a wait added to a rule that a button rule names
    if app.automation_has_wait(new.actions) and not app.automation_has_wait(old.actions) and exists (
         select 1 from public.automations a
          where a.organization_id = new.organization_id and a.id <> new.id and a.trigger_type = 'manual'
            and a.actions @> jsonb_build_array(jsonb_build_object('type', 'run_automation', 'automation_id', new.id::text))) then
      raise exception 'a button automation cannot run an automation that waits' using errcode = 'P0001', hint = 'automation:manual_wait';
    end if;
  end if;
  if not app.automation_uses_flow(new.actions) then
    return new;
  end if;
  -- AUT-10: a button's rule never waits (after a wait the run has no session: the presser's checks could not hold)
  if new.trigger_type = 'manual' and app.automation_has_wait(new.actions) then
    raise exception 'a button automation cannot wait' using errcode = 'P0001', hint = 'automation:manual_wait';
  end if;
  if not app.org_has_feature(new.organization_id, 'automation_flows')
     and (tg_op = 'INSERT' or new.actions is distinct from old.actions) then
    raise exception 'advanced automation steps are not in the plan' using errcode = 'P0001', hint = 'feature:automation_flows';
  end if;
  for v_step in select * from jsonb_array_elements(new.actions) loop
    if v_step ->> 'type' = 'run_automation' then
      if not coalesce(v_step ->> 'automation_id' ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$', false)
         or (v_step ->> 'automation_id')::uuid = new.id
         or not exists (select 1 from public.automations a
                         where a.organization_id = new.organization_id and a.id = (v_step ->> 'automation_id')::uuid
                           and a.entity_type = new.entity_type) then
        raise exception 'the automation to run is not valid' using errcode = 'P0001', hint = 'automation:run_automation';
      end if;
      -- a button rule runs only from a button (a person); only a button rule may name one
      if new.trigger_type <> 'manual' and exists (
           select 1 from public.automations a
            where a.organization_id = new.organization_id and a.id = (v_step ->> 'automation_id')::uuid and a.trigger_type = 'manual') then
        raise exception 'only a button automation may run a button automation' using errcode = 'P0001', hint = 'automation:run_manual';
      end if;
      -- a button run never waits: a button rule does not name a rule that waits
      if new.trigger_type = 'manual' and exists (
           select 1 from public.automations a
            where a.organization_id = new.organization_id and a.id = (v_step ->> 'automation_id')::uuid
              and app.automation_has_wait(a.actions)) then
        raise exception 'a button automation cannot run an automation that waits' using errcode = 'P0001', hint = 'automation:manual_wait';
      end if;
    end if;
  end loop;
  -- AUT-10: the shape of waits and branches (the engine's own parser)
  if app.automation_flow_parse(new.actions) ? 'problem' then
    raise exception 'the waits and branches of the automation are not valid' using errcode = 'P0001', hint = 'automation:flow',
      detail = app.automation_flow_parse(new.actions) ->> 'problem';
  end if;
  return new;
end;
$$;
revoke all on function app.automations_flow_check() from public, anon, service_role;
grant execute on function app.automations_flow_check() to authenticated;

-- the check judges a change of the trigger too (a rule turned into a button rule while it holds a wait)
create or replace trigger automations_flow_check before insert or update of actions, trigger_type on public.automations
  for each row execute function app.automations_flow_check();

-- ----------------------------------------------------------------------------
-- Running a flow from a position
-- ----------------------------------------------------------------------------
-- Runs p_actions from position p_from (1-based) until the end, or until position p_stop (an otherwise section's
-- wait_end: the run ends there), or until a wait, which writes its row. Answers {steps, waiting}.
create or replace function app.automation_flow_exec(p_auto public.automations, p_entity_id uuid, p_run uuid, p_actions jsonb,
                                                     p_from integer, p_stop integer) returns jsonb
language plpgsql security definer
set search_path = ''
as $$
declare
  v_parse jsonb := app.automation_flow_parse(p_actions);
  v_blocks jsonb := v_parse -> 'blocks';
  v_n integer := jsonb_array_length(p_actions);
  v_pc integer := greatest(p_from, 1);
  v_step jsonb;
  v_type text;
  v_steps jsonb := '[]'::jsonb;
  v_batch jsonb;
  v_sub public.automations;
  v_block jsonb;
  v_record jsonb;
  v_section jsonb;
  v_k integer;
  v_chosen integer;
  v_interval interval;
  v_version integer;
begin
  if v_blocks is null then
    -- a list the parser refuses never runs (a person cannot save one; a server write is judged here)
    return jsonb_build_object('steps', jsonb_build_array(jsonb_build_object('action', 'flow', 'status', 'error',
             'error', 'the waits and branches of the automation are not valid')), 'waiting', false);
  end if;
  select r.version_no into v_version from public.automation_runs r where r.id = p_run;
  while v_pc <= v_n loop
    if p_stop is not null and v_pc >= p_stop then
      exit;
    end if;
    v_step := p_actions -> (v_pc - 1);
    v_type := coalesce(v_step ->> 'type', '');

    if v_type = 'branch_if' then
      v_block := v_blocks -> v_pc::text;
      v_record := app.automation_record(p_auto.entity_type, p_auto.organization_id, p_entity_id);
      if v_record is null or (v_record ->> 'deleted_at') is not null then
        v_steps := v_steps || jsonb_build_array(jsonb_build_object('action', 'branch', 'status', 'error', 'error', 'the record no longer exists'));
        exit;
      end if;
      v_chosen := null;
      v_k := 0;
      for v_section in select s from jsonb_array_elements(v_block -> 'sections') s loop
        v_k := v_k + 1;
        if app.automation_conditions_match(v_record, p_actions -> ((v_section #>> '{}')::integer - 1) -> 'conditions') then
          v_chosen := (v_section #>> '{}')::integer;
          exit;
        end if;
      end loop;
      if v_chosen is not null then
        v_steps := v_steps || jsonb_build_array(jsonb_build_object('action', 'branch', 'status', 'ok', 'branch', v_k));
        v_pc := v_chosen + 1;
      elsif v_block -> 'else' <> 'null'::jsonb then
        v_steps := v_steps || jsonb_build_array(jsonb_build_object('action', 'branch', 'status', 'ok', 'branch', 'else'));
        v_pc := (v_block ->> 'else')::integer + 1;
      else
        v_steps := v_steps || jsonb_build_array(jsonb_build_object('action', 'branch', 'status', 'ok', 'branch', 'none'));
        v_pc := (v_block ->> 'end')::integer + 1;
      end if;

    elsif v_type in ('branch_elif', 'branch_else', 'wait_else') then
      -- the section that ran is done: on past the block's end
      v_pc := (v_blocks -> v_pc::text ->> 'end')::integer + 1;

    elsif v_type in ('branch_end', 'wait_end') then
      v_pc := v_pc + 1;

    elsif v_type = 'wait' and p_auto.trigger_type = 'manual' then
      -- a button's rule never waits (the person's checks could not hold after it); a person cannot save one
      v_steps := v_steps || jsonb_build_array(jsonb_build_object('action', 'wait', 'status', 'error',
               'error', 'a button automation cannot wait'));
      exit;

    elsif v_type = 'wait' and auth.uid() is not null then
      -- THE RULE: a wait is never recorded while the run has a session (a button press, a test run, a run-now, and what
      -- they chain): the rest would run later without the person whose checks a step needs
      v_steps := v_steps || jsonb_build_array(jsonb_build_object('action', 'wait', 'status', 'error',
               'error', 'a wait does not run in a run a person started'));
      -- told to the press that started it (public.run_manual_automation) and to the step that chained it
      perform set_config('app.automation_wait_refused', 'on', true);
      exit;

    elsif v_type = 'wait' then
      v_interval := app.automation_wait_interval(v_step);
      if not (v_step ? 'conditions') then
        insert into app.automation_waits (organization_id, automation_id, run_id, entity_type, entity_id, version_no, actions,
                                          trigger_type, trigger_config, kind, resume_at, next_pc, next_stop)
        values (p_auto.organization_id, p_auto.id, p_run, p_auto.entity_type, p_entity_id, v_version, p_actions,
                p_auto.trigger_type, coalesce(p_auto.trigger_config, '{}'::jsonb), 'time', now() + v_interval, v_pc + 1, p_stop);
        v_steps := v_steps || jsonb_build_array(jsonb_build_object('action', 'wait', 'status', 'ok', 'until', now() + v_interval));
        return jsonb_build_object('steps', v_steps, 'waiting', true);
      end if;
      v_block := v_blocks -> v_pc::text;
      v_record := app.automation_record(p_auto.entity_type, p_auto.organization_id, p_entity_id);
      if v_record is null or (v_record ->> 'deleted_at') is not null then
        v_steps := v_steps || jsonb_build_array(jsonb_build_object('action', 'wait', 'status', 'error', 'error', 'the record no longer exists'));
        exit;
      end if;
      if app.automation_conditions_match(v_record, v_step -> 'conditions') then
        -- holds already: on past the block
        v_steps := v_steps || jsonb_build_array(jsonb_build_object('action', 'wait', 'status', 'ok', 'held', true));
        v_pc := (v_block ->> 'end')::integer + 1;
      else
        insert into app.automation_waits (organization_id, automation_id, run_id, entity_type, entity_id, version_no, actions,
                                          trigger_type, trigger_config, kind, resume_at, conditions, next_pc, next_stop, else_pc,
                                          else_stop, next_check_at)
        values (p_auto.organization_id, p_auto.id, p_run, p_auto.entity_type, p_entity_id, v_version, p_actions,
                p_auto.trigger_type, coalesce(p_auto.trigger_config, '{}'::jsonb), 'until',
                now() + v_interval, v_step -> 'conditions', (v_block ->> 'end')::integer + 1, p_stop,
                case when v_block -> 'else' <> 'null'::jsonb then (v_block ->> 'else')::integer + 1 end,
                (v_block ->> 'end')::integer, least(now() + v_interval, now() + interval '5 minutes'));
        v_steps := v_steps || jsonb_build_array(jsonb_build_object('action', 'wait', 'status', 'ok', 'until', now() + v_interval, 'kind', 'until'));
        return jsonb_build_object('steps', v_steps, 'waiting', true);
      end if;

    elsif v_type = 'run_automation' then
      begin
        v_steps := v_steps || jsonb_build_array(app.automation_run_other(p_auto, v_step, p_entity_id));
      exception when others then
        v_steps := v_steps || jsonb_build_array(jsonb_build_object('action', 'run_automation', 'status', 'error', 'error', left(sqlerrm, 300)));
      end;
      v_pc := v_pc + 1;

    else
      -- plain steps, as many as follow one another, in one batch through the unchanged runner
      v_batch := '[]'::jsonb;
      while v_pc <= v_n and (p_stop is null or v_pc < p_stop)
            and coalesce(p_actions -> (v_pc - 1) ->> 'type', '') <> all (app.automation_flow_step_types()) loop
        v_batch := v_batch || jsonb_build_array(p_actions -> (v_pc - 1));
        v_pc := v_pc + 1;
      end loop;
      v_sub := p_auto;
      v_sub.actions := v_batch;
      v_steps := v_steps || app.run_automation_actions(v_sub, p_auto.entity_type, p_entity_id);
    end if;
  end loop;
  return jsonb_build_object('steps', v_steps, 'waiting', false);
end;
$$;
revoke all on function app.automation_flow_exec(public.automations, uuid, uuid, jsonb, integer, integer) from public, anon, authenticated, service_role;

-- ----------------------------------------------------------------------------
-- The step runner (021420's body for a rule without waits or branches; a flow from the start otherwise)
-- ----------------------------------------------------------------------------
create or replace function app.automation_run_steps(p_auto public.automations, p_entity_id uuid, p_run uuid) returns jsonb
language plpgsql security definer
set search_path = ''
as $$
declare
  v_steps jsonb := '[]'::jsonb;
  v_batch jsonb := '[]'::jsonb;
  v_action jsonb;
  v_sub public.automations;
begin
  -- AUT-10: waits and branches
  if app.automation_has_flow_blocks(p_auto.actions) then
    return app.automation_flow_exec(p_auto, p_entity_id, p_run, p_auto.actions, 1, null);
  end if;
  for v_action in select * from jsonb_array_elements(case when jsonb_typeof(p_auto.actions) = 'array' then p_auto.actions else '[]'::jsonb end) loop
    if v_action ->> 'type' = 'run_automation' then
      if jsonb_array_length(v_batch) > 0 then
        v_sub := p_auto;
        v_sub.actions := v_batch;
        v_steps := v_steps || app.run_automation_actions(v_sub, p_auto.entity_type, p_entity_id);
        v_batch := '[]'::jsonb;
      end if;
      begin
        v_steps := v_steps || jsonb_build_array(app.automation_run_other(p_auto, v_action, p_entity_id));
      exception when others then
        v_steps := v_steps || jsonb_build_array(jsonb_build_object('action', 'run_automation', 'status', 'error', 'error', left(sqlerrm, 300)));
      end;
    else
      v_batch := v_batch || jsonb_build_array(v_action);
    end if;
  end loop;
  if jsonb_array_length(v_batch) > 0 then
    v_sub := p_auto;
    v_sub.actions := v_batch;
    v_steps := v_steps || app.run_automation_actions(v_sub, p_auto.entity_type, p_entity_id);
  end if;
  return jsonb_build_object('steps', v_steps, 'waiting', false);
end;
$$;
revoke all on function app.automation_run_steps(public.automations, uuid, uuid) from public, anon, authenticated, service_role;

-- ----------------------------------------------------------------------------
-- Ending a wait without continuing: the run's log says why and the run is 'stopped' (no failure notice)
-- ----------------------------------------------------------------------------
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
             when 'org_closed' then 'the business is closed'
             when 'feature_off' then 'advanced automations are not in the plan'
             else 'the run stopped with an error'
           end)),
         status = 'stopped'
   where r.organization_id = p_wait.organization_id and r.id = p_wait.run_id and r.status = 'waiting';
end;
$$;
revoke all on function app.automation_wait_end(app.automation_waits, text) from public, anon, authenticated, service_role;

-- ----------------------------------------------------------------------------
-- Continuing one wait
-- ----------------------------------------------------------------------------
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

-- ----------------------------------------------------------------------------
-- The job: ends the waits that can no longer continue, then continues the due ones, fair per business
-- ----------------------------------------------------------------------------
create or replace function app.resume_automation_waits(p_per_org integer default 100, p_limit integer default 1000) returns integer
language plpgsql security definer
set search_path = ''
as $$
declare
  v_wait app.automation_waits%rowtype;
  v_id uuid;
  v_count integer := 0;
  v_done integer := 0;
  v_start timestamptz := clock_timestamp();
begin
  -- the waits of rules switched off, of businesses that cannot write or lost the key (whenever they were due); the business
  -- checks run once per business that has open waits
  -- driven from the rules (a small table) through the open-waits index, never a scan of every open wait
  for v_wait in
    select w.* from public.automations a
      join app.automation_waits w on w.organization_id = a.organization_id and w.automation_id = a.id and w.ended_at is null
     where not a.is_active
        or a.organization_id in (
             select o.organization_id
               from (select distinct a2.organization_id from public.automations a2
                      where exists (select 1 from app.automation_waits x
                                     where x.organization_id = a2.organization_id and x.automation_id = a2.id and x.ended_at is null)) o
              where not app.org_writable(o.organization_id) or not app.org_has_feature(o.organization_id, 'automation_flows'))
     order by w.created_at
     limit p_limit
     for update of w skip locked
  loop
    exit when clock_timestamp() - v_start > interval '60 seconds';
    begin
      perform app.automation_wait_end(v_wait,
        case when not exists (select 1 from public.automations a where a.organization_id = v_wait.organization_id and a.id = v_wait.automation_id and a.is_active)
             then 'rule_off'
             when not app.org_writable(v_wait.organization_id) then 'org_closed'
             else 'feature_off' end);
    exception when others then
      raise warning 'automation wait % could not be ended: %', v_wait.id, sqlerrm;
    end;
  end loop;

  -- first the waits whose time came (fixed waits; until-waits at their deadline), then the condition checks with what is
  -- left of the pass; at most p_per_org per business in each part
  for v_id in
    select u.id from (
      (select 1 as part, x.id, x.due from (
         select w.id, w.resume_at as due,
                row_number() over (partition by w.organization_id order by w.resume_at, w.id) as n
           from app.automation_waits w
          where w.ended_at is null and w.resume_at <= now() and (w.kind = 'time' or w.next_check_at <= now())
       ) x
        where x.n <= p_per_org
        order by x.due, x.id
        limit p_limit)
      union all
      (select 2 as part, y.id, y.due from (
         select w.id, w.next_check_at as due,
                row_number() over (partition by w.organization_id order by w.next_check_at, w.id) as n
           from app.automation_waits w
          where w.ended_at is null and w.kind = 'until' and w.next_check_at <= now() and w.resume_at > now()
       ) y
        where y.n <= p_per_org
        order by y.due, y.id
        limit p_limit)
    ) u
    order by u.part, u.due, u.id
  loop
    exit when v_done >= p_limit or clock_timestamp() - v_start > interval '60 seconds';
    v_done := v_done + 1;
    begin
      if app.automation_resume_wait(v_id) is not null then
        v_count := v_count + 1;
      end if;
    exception when others then
      raise warning 'automation wait % failed: %', v_id, sqlerrm;
      -- the attempt counts (its changes were rolled back); 3 errors end the wait
      begin
        update app.automation_waits w
           set attempts = w.attempts + 1,
               next_check_at = now() + interval '15 minutes',
               resume_at = case when w.kind = 'time' then now() + interval '15 minutes' else w.resume_at end
         where w.id = v_id;
        select * into v_wait from app.automation_waits w where w.id = v_id;
        if v_wait.attempts >= 3 then
          perform app.automation_wait_end(v_wait, 'error');
        end if;
      exception when others then
        raise warning 'automation wait % could not be recorded: %', v_id, sqlerrm;
      end;
    end;
  end loop;
  return v_count;
end;
$$;
-- pg_cron runs it as the owner: no API role executes it
revoke all on function app.resume_automation_waits(integer, integer) from public, anon, authenticated, service_role;

do $$
begin
  if exists (select 1 from pg_extension where extname = 'pg_cron') then
    perform cron.schedule('crm-automation-waits', '*/5 * * * *', 'select app.resume_automation_waits(100, 1000)');
  end if;
end;
$$;

-- ----------------------------------------------------------------------------
-- public.run_dormant_backfill: 021140's body; a rule that waits is refused up front
-- ----------------------------------------------------------------------------
create or replace function public.run_dormant_backfill(p_org uuid, p_automation uuid) returns jsonb
language plpgsql security definer
set search_path = ''
as $$
declare
  v_auto public.automations%rowtype;
  v_state app.dormant_backfills%rowtype;
  v_months integer;
  v_runs_cap integer := app.dormant_backfill_runs_cap();
  v_rows_cap integer := app.dormant_backfill_rows_cap();
  v_after uuid := '00000000-0000-0000-0000-000000000000';
  v_row record;
  v_key text;
  v_status text;
  v_examined integer := 0;
  v_ran integer := 0;
  v_skipped integer := 0;
  v_quota boolean := false;
  v_more boolean := false;
begin
  if not app.can_manage_automations(p_org) or not app.org_writable(p_org) then
    raise exception 'not permitted' using errcode = '42501';
  end if;
  -- the rule, locked: two calls for one rule wait for each other
  select a.* into v_auto from public.automations a
   where a.organization_id = p_org and a.id = p_automation for update;
  if not found then
    raise exception 'not permitted' using errcode = '42501';
  end if;
  if v_auto.trigger_type is distinct from 'customer_dormant' or v_auto.entity_type not in ('contact', 'company') then
    raise exception 'not a dormant customer rule' using errcode = '22023', hint = 'dormant_backfill:rule';
  end if;
  if not v_auto.is_active or v_auto.dormant_from is null then
    return jsonb_build_object('ok', false, 'reason', 'inactive');
  end if;
  -- AUT-10: this call runs in the person's session, where a wait is never recorded; a rule that waits is refused up front
  -- (the screen does not offer it), so no run of a customer is spent on a run that stops at its wait
  if app.automation_has_wait(v_auto.actions) then
    return jsonb_build_object('ok', false, 'reason', 'wait');
  end if;
  select * into v_state from app.dormant_backfills b where b.automation_id = v_auto.id;
  if found and v_state.dormant_from = v_auto.dormant_from then
    if v_state.done_at is not null then
      return jsonb_build_object('ok', false, 'reason', 'done');
    end if;
    v_after := coalesce(v_state.after_id, v_after);
  end if;
  v_months := v_auto.dormant_from_months;
  if v_months is null then
    select m.dormant_months into v_months from app.customer_status_months(p_org) m;
  end if;

  -- by id from the cursor; every row reached counts toward the rows cap
  for v_row in
    select r.id, r.last_purchase_on from app.dormant_customer_rows(p_org, v_auto.entity_type, v_after, v_rows_cap) r
  loop
    if v_ran + v_skipped >= v_runs_cap then
      v_more := true;
      exit;
    end if;
    v_examined := v_examined + 1;
    v_after := v_row.id;
    -- only those already dormant when the rule was switched on: the others belong to the scan
    continue when app.dormant_day(v_row.last_purchase_on, v_months) >= v_auto.dormant_from;
    v_key := 'dormant:' || v_row.id || ':' || v_row.last_purchase_on;
    continue when exists (select 1 from public.automation_runs r where r.automation_id = v_auto.id and r.run_key = v_key);
    v_status := app.execute_automation(v_auto, v_row.id, v_key);
    if v_status = 'skipped' then
      v_skipped := v_skipped + 1;
      -- AUT-07: the month's runs are used up; stop here
      if exists (select 1 from public.automation_runs r
                  where r.automation_id = v_auto.id and r.run_key = v_key and r.status = 'skipped'
                    and r.steps -> 0 ->> 'error' = 'the monthly automation runs of the plan are used up') then
        v_quota := true;
        exit;
      end if;
    elsif v_status is not null then
      v_ran := v_ran + 1;
    end if;
  end loop;
  -- the rows cap reached: the list may go on
  if not v_quota and v_examined >= v_rows_cap then
    v_more := true;
  end if;

  insert into app.dormant_backfills as b (automation_id, organization_id, dormant_from, after_id, runs, done_at, updated_at)
  values (v_auto.id, p_org, v_auto.dormant_from, v_after, v_ran, case when v_more or v_quota then null else now() end, now())
  on conflict (automation_id) do update
     set dormant_from = excluded.dormant_from,
         after_id = excluded.after_id,
         runs = case when b.dormant_from = excluded.dormant_from then b.runs else 0 end + excluded.runs,
         done_at = excluded.done_at,
         updated_at = now();

  insert into public.audit_log (organization_id, actor_id, action, entity_type, entity_id, changes)
  values (p_org, auth.uid(), 'dormant_backfill', 'automations', v_auto.id,
          jsonb_build_object('count', v_ran, 'skipped', v_skipped, 'examined', v_examined, 'dormant_from', v_auto.dormant_from,
                             'more', v_more, 'quota', v_quota));

  return jsonb_build_object('ok', true, 'ran', v_ran, 'skipped', v_skipped, 'more', v_more, 'quota', v_quota);
end;
$$;
revoke all on function public.run_dormant_backfill(uuid, uuid) from public, anon;
grant execute on function public.run_dormant_backfill(uuid, uuid) to authenticated;

-- ----------------------------------------------------------------------------
-- public.plans_public: 021411's body plus 'automation_flows' (a built capability of PLAN_CAPABILITIES, after 'branches';
-- test 344's pin rechecked). Nothing else changes: no new field, table, argument or grant.
-- ----------------------------------------------------------------------------
create or replace function public.plans_public()
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce(
    jsonb_agg(
      jsonb_build_object(
        'key', p.key,
        'name', p.name_he,
        'price_monthly_agorot', p.price_monthly_agorot,
        'price_annual_agorot', p.price_annual_agorot,
        'price_unit', p.price_unit,
        'availability', p.availability,
        'position', p.position,
        'limits', (
          select coalesce(jsonb_object_agg(l.key, l.value), '{}'::jsonb)
            from jsonb_each(case when jsonb_typeof(p.limits) = 'object' then p.limits else '{}'::jsonb end) l
           where l.key in ('max_users', 'max_records', 'storage_gb')
             and jsonb_typeof(l.value) in ('number', 'null')
        ),
        'features', (
          select coalesce(jsonb_agg(c.key order by c.n), '[]'::jsonb)
            from unnest(array[
              -- landing-capabilities: built, non-core keys of PLAN_CAPABILITIES (unit test compares)
              'products', 'discounts', 'quotes', 'quote_reminders', 'documents', 'payments', 'collection', 'balances',
              'booking_page', 'business_card', 'public_page', 'prefill_links', 'qr_codes', 'site_widget', 'money_waiting',
              'daily_digest',
              'instant_reply', 'goals', 'campaign_costs', 'punch_cards', 'recurring_billing', 'segments', 'auto_reassign',
              'lead_distribution', 'meta_leads', 'meeting_reminders', 'signatures', 'sms', 'review_requests', 'orders',
              'custom_reports', 'dashboards',
              'goals_per_rep', 'granular_permissions', 'validation_rules', 'computed_fields', 'branches', 'automation_flows', 'view_seats', 'remove_built_with'
              -- end landing-capabilities
            ]::text[]) with ordinality c(key, n)
           where jsonb_typeof(p.features) = 'object'
             and p.features -> c.key = 'true'::jsonb
        )
      )
      order by p.position, p.key
    ),
    '[]'::jsonb
  )
  from public.plans p
  where p.availability in ('available', 'coming_soon')
$$;
revoke all on function public.plans_public() from public, anon, authenticated, service_role;
grant execute on function public.plans_public() to anon, authenticated;
