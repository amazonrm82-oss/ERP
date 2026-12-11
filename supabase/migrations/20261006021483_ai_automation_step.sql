-- =============================================================================
-- AUT-14: an AI step in automations (summarize or classify, saved as a note or a field, marked "נוצר ב-AI")
-- =============================================================================
-- Owner's answers of 11 December 2026:
-- (700) א: the step only SUMMARIZES or CLASSIFIES the rule's record and saves the result as an automation note on it or in
--   one of its custom fields, marked "נוצר ב-AI"; it never sends anything to a customer.
-- (701) ב: it is paid from a separate automation cap: 20% of the business's monthly AI credits (AI-02's quota,
--   ai_credits_per_month + ai_credits_per_user_per_month x paid seats; app.ai_automation_cap, floor), counted apart in
--   app.ai_usage_months.automation_credits. The persons' quota (`credits`) is not touched by it, so the persons keep their
--   whole quota and the automations never use more than their 20% (lead's reading; an owner question in the report).
-- (707) א: a NEW use of the service-role key under the background jobs' conditions: the OPS-04 queue holds ids and codes only
--   (kind `ai.step`, payload {automation_id, run_id, step_key, entity_type, record_id}); the text is read only from the
--   record the job points to, by public.ai_step_compose; it goes to the model provider only (the app's provider layer); the
--   result is saved by public.ai_step_record as a note or a field marked "נוצר ב-AI", never sent to a customer; both
--   functions are service_role only, on the job's live lease, and pinned by md5 (test 470).
--
-- The step (lead, contact and deal rules; the record types AI-03 serves):
--   {type: 'ai_step', mode: 'summarize' | 'classify', target: 'note' | 'cf:<key>', instructions?: text}
--   summarize: target 'note' (an automation_note on the record, first line "נוצר ב-AI") or an active text / long_text /
--     rich_text custom field of the record type (replaced; the value starts with "נוצר ב-AI: ").
--   classify: target an active select or status custom field; the answer must be exactly one of the field's CURRENT
--     options, judged again when the result is written; anything else writes nothing.
--   instructions: optional, 1..300 characters, trimmed, may hold line breaks, no other control character; the business's own
--     guidance, sent in its own block that never overrides the system rules (as AI-04's business voice).
--   Never a unique, read-only, record link, file or computed field. The shape is judged by app.automation_actions_ok (every
--   writer); the record type, the target field and the plan by the definer trigger automations_ai_step_check (a person's
--   write; hint automation:ai_step / automation:ai_step_field / feature:ai_automation: the automation cap is 0).
--
-- When a run reaches the step (app.automation_run_steps / app.automation_flow_exec intercept it before the plain runner, as
-- they do run_automation, so app.run_automation_actions is unchanged): AI off, the AI subprocessor entry not in force, the
-- business not writable or the automation cap spent = the step is logged ok with a warning and nothing is queued; otherwise
-- ONE ai.step job is queued, once per run and step (app.ai_step_jobs, primary key (run_id, step_key); step_key = md5 of the
-- step's JSON, so an AUT-06 retry or a wait's resume never queues it twice). The step's log entry carries `ai` (queued ->
-- done | failed | refused) and `step_key`; public.ai_step_record updates that entry.
--
-- The worker (src/features/jobs/run-server.ts, its own pass) calls with the service key only:
--   public.ai_step_compose(job, lease): re-checks the queued row, the rule (exists, active, same record type, the step still
--     in its actions by step_key), the run, the record (live, of the job's business), AI on, the subprocessor entry, the
--     business writable and the target field; reserves the credits in the automation cap under the month row's lock
--     (a public.ai_usage_log row with no user, by_automation, no text) and answers the mode, the target's label, type and
--     options, the instructions and ONLY the record's own facts (app.ai_step_record_facts: its name, status / stage /
--     pipeline / source names, a deal's amount and dates, plain custom fields that are not marked sensitive, and its newest 20
--     non-private timeline texts, cut); never another record's data, private notes, a phone or an email; or {refused: code},
--     final, nothing sent. Once per lease.
--   public.ai_step_record(job, lease, outcome, text, model, tokens, trimmed, cut): once per lease; finishes the usage row
--     (not_sent gives the credits back to its month's automation counter, as AI-02); on ok judges everything again and writes
--     the note or the field as the server, as the rule's change (app.automation_running, the run's chain and id, the rule's
--     audit label slot), so the outbox origin is automation and AUT-10's chaining rules hold; the audit entry of a field write
--     carries changes.ai_step = {automation_id, run_id} (BEFORE INSERT trigger audit_log_ai_step, only for an actor-less
--     entry of the job's record while the transaction-local app.ai_step_job names a running ai.step job of that record).
-- The text never enters the queue, a log or app.platform_log.
-- AI-02's expiry (app.ai_usage_expire, redefined here) returns an expired automation reservation to automation_credits.
-- public.ai_usage_summary (redefined) leaves automation rows out of the per-person list and adds the automation cap and use;
-- public.ai_automation_status(org) tells a member whether the plan offers the step.
-- Follow-ups: ai_step_jobs rows are kept (a removal needs a hand-pasted delete); a job that dies after its last try leaves the
-- step "queued" in the run log.
-- No statement starts with drop; no row is removed. Safe to run twice.

-- ----------------------------------------------------------------------------
-- The automation counter and the usage log's marker
-- ----------------------------------------------------------------------------
alter table app.ai_usage_months add column if not exists automation_credits integer not null default 0;
alter table app.ai_usage_months add column if not exists automation_warned_at timestamptz;

alter table public.ai_usage_log add column if not exists by_automation boolean not null default false;
comment on column public.ai_usage_log.by_automation is
  'AUT-14: the row is an automation AI step''s (no user; counted in app.ai_usage_months.automation_credits)';
grant select (by_automation) on public.ai_usage_log to authenticated;

-- (= AI_AUTOMATION_ACTIONS in src/features/ai/actions.ts)
create or replace function app.ai_automation_action_credits() returns jsonb
language sql immutable
set search_path = ''
as $$
  select '{"automation_summary": 1, "automation_classify": 1}'::jsonb
$$;
revoke all on function app.ai_automation_action_credits() from public, anon, authenticated, service_role;

-- (701) ב: 20% of the month's quota, whole credits; null = no cap (the quota has none)
create or replace function app.ai_automation_cap(p_org uuid) returns numeric
language sql stable security definer
set search_path = ''
as $$
  select floor(q * 0.2) from (select app.ai_credit_quota(p_org) as q) x
$$;
revoke all on function app.ai_automation_cap(uuid) from public, anon, authenticated, service_role;

-- ----------------------------------------------------------------------------
-- The queued steps (one per run and step)
-- ----------------------------------------------------------------------------
create table if not exists app.ai_step_jobs (
  organization_id  uuid not null references public.organizations (id) on delete cascade,
  run_id           uuid not null,
  step_key         text not null check (step_key ~ '^[0-9a-f]{32}$'),
  automation_id    uuid not null,
  entity_type      text not null check (entity_type in ('lead', 'contact', 'deal')),
  record_id        uuid not null,
  job_id           uuid,
  composed_lease   uuid,
  recorded_lease   uuid,
  usage_id         uuid,
  state            text not null default 'queued' check (state in ('queued', 'done', 'failed', 'refused')),
  code             text check (code ~ '^[a-z_]{1,40}$'),
  created_at       timestamptz not null default now(),
  finished_at      timestamptz,
  primary key (run_id, step_key),
  foreign key (organization_id, run_id) references public.automation_runs (organization_id, id) on delete cascade
);
create index if not exists ai_step_jobs_org_run_idx on app.ai_step_jobs (organization_id, run_id);
create index if not exists ai_step_jobs_job_idx on app.ai_step_jobs (job_id);
alter table app.ai_step_jobs enable row level security;
revoke all on app.ai_step_jobs from public, anon, authenticated, service_role;
comment on table app.ai_step_jobs is
  'AUT-14: one queued AI step per automation run and step (ids, codes and leases only, never text)';

-- ----------------------------------------------------------------------------
-- The step's shape (pure; every writer, through app.automation_actions_ok)
-- ----------------------------------------------------------------------------
create or replace function app.automation_ai_step_shape_ok(p_step jsonb) returns boolean
language sql immutable
set search_path = ''
as $$
  select coalesce(
    jsonb_typeof(p_step) = 'object'
    and p_step ->> 'type' = 'ai_step'
    and (select bool_and(k in ('type', 'mode', 'target', 'instructions')) from jsonb_object_keys(p_step) k)
    and jsonb_typeof(p_step -> 'mode') = 'string'
    and (p_step ->> 'mode') in ('summarize', 'classify')
    and jsonb_typeof(p_step -> 'target') = 'string'
    and ((p_step ->> 'target') = 'note' or (p_step ->> 'target') ~ '^cf:[a-z][a-z0-9_]{0,39}$')
    and ((p_step ->> 'mode') = 'summarize' or (p_step ->> 'target') <> 'note')
    and (not (p_step ? 'instructions')
         or (jsonb_typeof(p_step -> 'instructions') = 'string'
             and char_length(p_step ->> 'instructions') between 1 and 300
             and (p_step ->> 'instructions') = btrim(p_step ->> 'instructions', ' ' || chr(10))
             and replace(p_step ->> 'instructions', chr(10), '') !~ '[[:cntrl:]]')),
    false)
$$;
revoke all on function app.automation_ai_step_shape_ok(jsonb) from public, anon, authenticated, service_role;

-- 021420's body plus: every ai_step item has the step's shape
CREATE OR REPLACE FUNCTION app.automation_actions_ok(p_actions jsonb)
 RETURNS boolean
 LANGUAGE sql
 IMMUTABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
  select case
    when jsonb_typeof(p_actions) is distinct from 'array' then false
    when jsonb_array_length(p_actions) not between 1 and 60 then false
    when app.automation_flow_parse(p_actions) ? 'problem' then false
    -- AUT-14: an AI step of the closed shape only
    when exists (select 1 from jsonb_array_elements(p_actions) a
                  where jsonb_typeof(a) = 'object' and a ->> 'type' = 'ai_step' and not app.automation_ai_step_shape_ok(a)) then false
    else jsonb_array_length(p_actions) <= 10
         or exists (select 1 from jsonb_array_elements(p_actions) a
                     where a ->> 'type' in ('wait', 'wait_else', 'wait_end', 'branch_if', 'branch_elif', 'branch_else', 'branch_end'))
  end
$function$;

-- the field types each mode writes (= AI_STEP_FIELD_TYPES in src/features/automations/ai-step.ts)
create or replace function app.ai_step_field_types(p_mode text) returns text[]
language sql immutable
set search_path = ''
as $$
  select case p_mode when 'summarize' then array['text', 'long_text', 'rich_text']
                     when 'classify' then array['select', 'status'] else array[]::text[] end
$$;
revoke all on function app.ai_step_field_types(text) from public, anon, authenticated, service_role;

-- why the step's target does not fit the record type now, or null: entity | field_gone | field_type | field_locked
create or replace function app.ai_step_target_problem(p_org uuid, p_entity text, p_step jsonb) returns text
language plpgsql stable security definer
set search_path = ''
as $$
declare
  v_def public.field_definitions;
begin
  if p_entity not in ('lead', 'contact', 'deal') then
    return 'entity';
  end if;
  if not app.automation_ai_step_shape_ok(p_step) then
    return 'field_type';
  end if;
  if p_step ->> 'target' = 'note' then
    return null;
  end if;
  select * into v_def from public.field_definitions f
   where f.organization_id = p_org and f.object_type = p_entity and f.key = substr(p_step ->> 'target', 4) and f.is_active;
  if v_def.id is null then
    return 'field_gone';
  end if;
  if not (v_def.field_type = any (app.ai_step_field_types(p_step ->> 'mode'))) then
    return 'field_type';
  end if;
  if v_def.is_unique or v_def.is_read_only then
    return 'field_locked';
  end if;
  return null;
end;
$$;
revoke all on function app.ai_step_target_problem(uuid, text, jsonb) from public, anon, authenticated, service_role;

-- a person's save: the record type, the target field and the plan (the automation cap above 0, or no cap)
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
    v_cap := app.ai_automation_cap(new.organization_id);
    if v_cap is not null and v_cap <= 0 then
      raise exception 'AI steps are not in the plan' using errcode = 'P0001', hint = 'feature:ai_automation';
    end if;
  end loop;
  return new;
end;
$$;
revoke all on function app.automations_ai_step_check() from public, anon, authenticated, service_role;

create or replace trigger automations_ai_step_check before insert or update of actions, entity_type on public.automations
  for each row execute function app.automations_ai_step_check();

-- ----------------------------------------------------------------------------
-- The job kind and its payload (ids and codes only)
-- ----------------------------------------------------------------------------
create or replace function app.job_kinds() returns text[]
language sql immutable
set search_path = ''
as $$ select array['message.send', 'import.run', 'export.run', 'digest.send', 'report.send', 'invite.send', 'invoice.issue',
                   'payment_link.create', 'payment_link.refund', 'signup.send', 'billing.charge',
                   'documents.pull', 'documents.import', 'waitlist.send', 'billing.notice',
                   'computed.refresh', 'computed.number', 'webhook.deliver', 'ai.step']::text[] $$;
revoke all on function app.job_kinds() from public, anon, authenticated;

insert into app.job_kind_seen (kind) select k from unnest(app.job_kinds()) k on conflict (kind) do nothing;

-- ----------------------------------------------------------------------------
-- Owner (719) ב: the run waits for the AI step's result when steps follow it
-- ----------------------------------------------------------------------------
-- A wait of the AUT-11 machinery bound to the step's app.ai_step_jobs row: kind 'time' (its deadline is the 25-hour backstop,
-- so the waits cron resumes it then without a new kind in the table's check), marked by ai_step_key. It holds the run's own
-- copy of the steps, as every wait does, and needs no plan key: it is internal, never a step of the rule.
alter table app.automation_waits add column if not exists ai_step_key text;
-- covers the foreign key below (test 130: partial only on the key's own IS NOT NULL)
create index if not exists automation_waits_ai_step_idx on app.automation_waits (run_id, ai_step_key)
  where ai_step_key is not null;
do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'automation_waits_ai_step_fkey'
                   and conrelid = 'app.automation_waits'::regclass) then
    -- not valid: every stored row has no AI step (null), and the constraint holds for every new row
    alter table app.automation_waits add constraint automation_waits_ai_step_fkey
      foreign key (run_id, ai_step_key) references app.ai_step_jobs (run_id, step_key) on delete cascade not valid;
  end if;
end;
$$;

-- the AI step's backstop: a wait whose job never ends is resumed by the waits cron this long after it was queued
create or replace function app.ai_step_wait_hours() returns integer
language sql immutable
set search_path = ''
as $$ select 25 $$;
revoke all on function app.ai_step_wait_hours() from public, anon, authenticated, service_role;

-- the flow markers (waits, branches) of a list: no step of their own
create or replace function app.ai_step_marker(p_type text) returns boolean
language sql immutable
set search_path = ''
as $$ select coalesce(p_type, '') in ('wait', 'wait_else', 'wait_end', 'branch_if', 'branch_elif', 'branch_else', 'branch_end') $$;
revoke all on function app.ai_step_marker(text) from public, anon, authenticated, service_role;

-- the steps the run would still reach from p_from (before p_stop, null = the end), in order: a section that ends (an elif,
-- an else, a wait's otherwise) jumps past its block as app.automation_flow_exec does; flow markers are no steps. Every
-- section of a later branch is not judged here, so its first section stands for it (a log of what may run, never a run).
create or replace function app.ai_step_later_steps(p_actions jsonb, p_from integer, p_stop integer) returns jsonb
language plpgsql stable
set search_path = ''
as $$
declare
  v_blocks jsonb := app.automation_flow_parse(p_actions) -> 'blocks';
  v_n integer := case when jsonb_typeof(p_actions) = 'array' then jsonb_array_length(p_actions) else 0 end;
  v_pc integer := greatest(p_from, 1);
  v_type text;
  v_out jsonb := '[]'::jsonb;
  v_guard integer := 0;
begin
  while v_pc <= v_n and (p_stop is null or v_pc < p_stop) and v_guard < 200 loop
    v_guard := v_guard + 1;
    v_type := coalesce(p_actions -> (v_pc - 1) ->> 'type', '');
    if v_type in ('branch_elif', 'branch_else', 'wait_else') and v_blocks -> v_pc::text ? 'end' then
      v_pc := (v_blocks -> v_pc::text ->> 'end')::integer + 1;
    elsif app.ai_step_marker(v_type) then
      v_pc := v_pc + 1;
    else
      v_out := v_out || jsonb_build_array(p_actions -> (v_pc - 1));
      v_pc := v_pc + 1;
    end if;
  end loop;
  return v_out;
end;
$$;
revoke all on function app.ai_step_later_steps(jsonb, integer, integer) from public, anon, authenticated, service_role;

-- whether the run would still reach a step after p_from
create or replace function app.ai_step_steps_after(p_actions jsonb, p_from integer, p_stop integer) returns boolean
language sql stable
set search_path = ''
as $$ select jsonb_array_length(app.ai_step_later_steps(p_actions, p_from, p_stop)) > 0 $$;
revoke all on function app.ai_step_steps_after(jsonb, integer, integer) from public, anon, authenticated, service_role;

-- a run with a session (a button press, an admin's test run) never waits (AUT-12): each later step is logged as not run
create or replace function app.ai_step_session_skips(p_actions jsonb, p_from integer, p_stop integer) returns jsonb
language sql stable
set search_path = ''
as $$
  select coalesce(jsonb_agg(jsonb_build_object('action', x.a ->> 'type', 'status', 'ok', 'skipped', true,
                                               'warning', 'runs only in an automatic run, after the AI result') order by x.o),
                  '[]'::jsonb)
    from jsonb_array_elements(app.ai_step_later_steps(p_actions, p_from, p_stop)) with ordinality x(a, o)
$$;
revoke all on function app.ai_step_session_skips(jsonb, integer, integer) from public, anon, authenticated, service_role;

-- the run waits for the step's result: one wait bound to the step's row, the run's own copy of the steps
create or replace function app.ai_step_pause(p_auto public.automations, p_entity_id uuid, p_run uuid, p_actions jsonb,
                                             p_next_pc integer, p_next_stop integer, p_key text) returns void
language plpgsql security definer
set search_path = ''
as $$
declare
  v_version integer;
begin
  select r.version_no into v_version from public.automation_runs r where r.organization_id = p_auto.organization_id and r.id = p_run;
  insert into app.automation_waits (organization_id, automation_id, run_id, entity_type, entity_id, version_no, actions,
                                    trigger_type, trigger_config, kind, resume_at, next_pc, next_stop, ai_step_key)
  values (p_auto.organization_id, p_auto.id, p_run, p_auto.entity_type, p_entity_id, v_version, p_actions,
          p_auto.trigger_type, coalesce(p_auto.trigger_config, '{}'::jsonb), 'time',
          now() + make_interval(hours => app.ai_step_wait_hours()), p_next_pc, p_next_stop, p_key);
end;
$$;
revoke all on function app.ai_step_pause(public.automations, uuid, uuid, jsonb, integer, integer, text) from public, anon, authenticated, service_role;

-- the step ended (written, refused or failed for good): its wait becomes due now, and the waits cron (crm-automation-waits,
-- every 5 minutes) goes on with the run. Never resumed here: the rest of the automation must not run inside the worker's
-- service_role call (its statement timeout) nor take the wait row against the cron's order (wait, then step row). A wait
-- row the cron holds is skipped (it is resuming it, or the 25-hour backstop will)
create or replace function app.ai_step_release(p_org uuid, p_run uuid, p_key text) returns void
language plpgsql security definer
set search_path = ''
as $$
declare
  v_wait uuid;
begin
  select w.id into v_wait from app.automation_waits w
   where w.organization_id = p_org and w.run_id = p_run and w.ai_step_key = p_key and w.ended_at is null
   for update skip locked;
  if v_wait is null then
    return;
  end if;
  update app.automation_waits set resume_at = least(resume_at, now()) where id = v_wait;
end;
$$;
revoke all on function app.ai_step_release(uuid, uuid, text) from public, anon, authenticated, service_role;

-- the step's key (review L6, delta N1): its JSON and which of the rule's identical steps it is (1 = the first equal step of
-- the rule's FULL list, 2 = the second, ...), never its place in a list being run: a retry (AUT-06) runs only the failed
-- steps, so a place there is not the place in the rule
create or replace function app.ai_step_key(p_occurrence integer, p_step jsonb) returns text
language sql immutable
set search_path = ''
as $$ select md5(p_occurrence::text || ':' || p_step::text) $$;
revoke all on function app.ai_step_key(integer, jsonb) from public, anon, authenticated, service_role;

-- how many steps equal to the one at p_index (1-based) stand in the list up to and including it
create or replace function app.ai_step_occurrence(p_list jsonb, p_index integer) returns integer
language sql immutable
set search_path = ''
as $$
  select count(*)::integer
    from jsonb_array_elements(case when jsonb_typeof(p_list) = 'array' then p_list else '[]'::jsonb end) with ordinality x(a, o)
   where x.o <= p_index and x.a = p_list -> (p_index - 1)
$$;
revoke all on function app.ai_step_occurrence(jsonb, integer) from public, anon, authenticated, service_role;

-- the occurrence of the step at p_index of the list being run, counted in the rule's stored list. A plain run runs the
-- stored list itself. A retry (AUT-06, only rules without waits or branches) runs the rule's steps whose logged status is not
-- 'ok', in order (app.retry_automation_run): the k-th equal step of that list is the k-th equal step of the stored list
-- whose logged entry is not 'ok'. Null = not found (the engine refuses the step).
create or replace function app.ai_step_rule_occurrence(p_auto public.automations, p_list jsonb, p_index integer, p_run uuid)
returns integer
language plpgsql stable security definer
set search_path = ''
as $$
declare
  v_full jsonb;
  v_steps jsonb;
  v_step jsonb := p_list -> (p_index - 1);
  v_k integer := app.ai_step_occurrence(p_list, p_index);
  v_pos integer;
begin
  select a.actions into v_full from public.automations a where a.organization_id = p_auto.organization_id and a.id = p_auto.id;
  if v_full is null or v_full = p_list then
    return v_k;
  end if;
  select r.steps into v_steps from public.automation_runs r where r.organization_id = p_auto.organization_id and r.id = p_run;
  select x.o into v_pos
    from jsonb_array_elements(case when jsonb_typeof(v_full) = 'array' then v_full else '[]'::jsonb end) with ordinality x(a, o)
   where x.a = v_step and coalesce(v_steps -> (x.o::integer - 1) ->> 'status', '') <> 'ok'
   order by x.o
   offset v_k - 1 limit 1;
  return case when v_pos is null then null else app.ai_step_occurrence(v_full, v_pos) end;
end;
$$;
revoke all on function app.ai_step_rule_occurrence(public.automations, jsonb, integer, uuid) from public, anon, authenticated, service_role;

-- ----------------------------------------------------------------------------
-- The engine's step: queue one ai.step job (once per run and step), or say why not
-- ----------------------------------------------------------------------------
create or replace function app.automation_ai_step(p_auto public.automations, p_step jsonb, p_entity_id uuid, p_run uuid,
                                                  p_occurrence integer) returns jsonb
language plpgsql security definer
set search_path = ''
as $$
declare
  v_org uuid := p_auto.organization_id;
  v_record jsonb;
  v_key text;
  v_cap numeric;
  v_used integer;
  v_credits integer;
  v_job uuid;
  v_warning text;
begin
  if p_auto.entity_type not in ('lead', 'contact', 'deal') then
    raise exception 'an AI step runs on a lead, a contact or a deal';
  end if;
  if not app.automation_ai_step_shape_ok(p_step) or p_run is null or p_occurrence is null or p_occurrence < 1 then
    raise exception 'the AI step is not valid';
  end if;
  v_record := app.automation_record(p_auto.entity_type, v_org, p_entity_id);
  if v_record is null then
    raise exception 'the record no longer exists';
  end if;
  if (v_record ->> 'deleted_at') is not null then
    raise exception 'the record is in the recycle bin';
  end if;
  if app.ai_step_target_problem(v_org, p_auto.entity_type, p_step) is not null then
    raise exception 'the AI step''s field does not fit';
  end if;
  -- review L6 / delta N1: which of the rule's identical steps it is, so two identical steps are two steps
  v_key := app.ai_step_key(p_occurrence, p_step);

  -- nothing is queued while the step could not run; the step is done with a warning (never retried by AUT-06)
  if not app.ai_enabled(v_org) then
    v_warning := 'AI is switched off in this business';
  elsif not app.ai_processor_in_force() then
    v_warning := 'AI is not open yet';
  elsif not app.org_writable(v_org) then
    v_warning := 'the business cannot write';
  elsif app.org_sensitive_mode(v_org) then
    -- review L5 (PRV-05): there is no person to log a view against, so nothing is sent while sensitive mode is on
    v_warning := 'sensitive mode is on in this business';
  elsif not exists (select 1 from app.job_kind_seen s
                     where s.kind = 'ai.step' and s.last_claimed_at > now() - interval '1 day') then
    -- review M4 (c): no worker asked for ai.step in the last day (no AI provider): queue nothing
    v_warning := 'the AI service was not available in the last day';
  else
    v_cap := app.ai_automation_cap(v_org);
    v_credits := (app.ai_automation_action_credits() ->> case p_step ->> 'mode' when 'classify' then 'automation_classify'
                                                                                else 'automation_summary' end)::integer;
    if v_cap is not null then
      select coalesce((select m.automation_credits from app.ai_usage_months m
                        where m.organization_id = v_org and m.month = app.ai_month(v_org)), 0) into v_used;
      if v_used + v_credits > v_cap then
        v_warning := 'the AI credits of automations are used up';
      end if;
    end if;
  end if;
  if v_warning is not null then
    return jsonb_build_object('action', 'ai_step', 'status', 'ok', 'warning', v_warning, 'step_key', v_key);
  end if;

  insert into app.ai_step_jobs (organization_id, run_id, step_key, automation_id, entity_type, record_id)
  values (v_org, p_run, v_key, p_auto.id, p_auto.entity_type, p_entity_id)
  on conflict (run_id, step_key) do nothing;
  if not found then
    return jsonb_build_object('action', 'ai_step', 'status', 'ok', 'warning', 'the AI step was already queued in this run',
                              'step_key', v_key);
  end if;
  v_job := app.enqueue_job(v_org, 'ai.step', jsonb_build_object(
    'automation_id', p_auto.id, 'run_id', p_run, 'step_key', v_key, 'entity_type', p_auto.entity_type,
    'record_id', p_entity_id));
  update app.ai_step_jobs set job_id = v_job where run_id = p_run and step_key = v_key;
  return jsonb_build_object('action', 'ai_step', 'status', 'ok', 'ai', 'queued', 'step_key', v_key);
end;
$$;
revoke all on function app.automation_ai_step(public.automations, jsonb, uuid, uuid, integer) from public, anon, authenticated, service_role;

-- 021420's body; an ai_step is taken out of the plain batches like run_automation (AUT-14)
CREATE OR REPLACE FUNCTION app.automation_run_steps(p_auto automations, p_entity_id uuid, p_run uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_steps jsonb := '[]'::jsonb;
  v_batch jsonb := '[]'::jsonb;
  v_action jsonb;
  v_index bigint;
  v_ai jsonb;
  v_stored jsonb;
  v_sub public.automations;
begin
  -- AUT-10: waits and branches
  if app.automation_has_flow_blocks(p_auto.actions) then
    return app.automation_flow_exec(p_auto, p_entity_id, p_run, p_auto.actions, 1, null);
  end if;
  for v_action, v_index in select x.a, x.o from jsonb_array_elements(case when jsonb_typeof(p_auto.actions) = 'array' then p_auto.actions else '[]'::jsonb end) with ordinality x(a, o) loop
    if v_action ->> 'type' in ('run_automation', 'ai_step') then
      if jsonb_array_length(v_batch) > 0 then
        v_sub := p_auto;
        v_sub.actions := v_batch;
        v_steps := v_steps || app.run_automation_actions(v_sub, p_auto.entity_type, p_entity_id);
        v_batch := '[]'::jsonb;
      end if;
      if v_action ->> 'type' = 'ai_step' then
        -- AUT-14: one ai.step job, once per run and step
        begin
          v_ai := app.automation_ai_step(p_auto, v_action, p_entity_id, p_run,
                                         app.ai_step_rule_occurrence(p_auto, p_auto.actions, v_index::integer, p_run));
        exception when others then
          v_ai := jsonb_build_object('action', 'ai_step', 'status', 'error', 'error', left(sqlerrm, 300));
        end;
        v_steps := v_steps || jsonb_build_array(v_ai);
        -- owner (719) ב: a queued AI step with steps after it holds the run until its result (app.ai_step_pause); a run with a
        -- session never waits (AUT-12), so its later steps are logged as not run; a retry (AUT-06 runs a filtered list) goes on
        if v_ai ->> 'ai' = 'queued' and app.ai_step_steps_after(p_auto.actions, v_index::integer + 1, null) then
          if auth.uid() is not null then
            return jsonb_build_object('steps', v_steps || app.ai_step_session_skips(p_auto.actions, v_index::integer + 1, null),
                                      'waiting', false);
          end if;
          select a.actions into v_stored from public.automations a
           where a.organization_id = p_auto.organization_id and a.id = p_auto.id;
          if v_stored = p_auto.actions then
            perform app.ai_step_pause(p_auto, p_entity_id, p_run, p_auto.actions, v_index::integer + 1, null, v_ai ->> 'step_key');
            return jsonb_build_object('steps', v_steps, 'waiting', true);
          end if;
        end if;
      else
        begin
          v_steps := v_steps || jsonb_build_array(app.automation_run_other(p_auto, v_action, p_entity_id));
        exception when others then
          v_steps := v_steps || jsonb_build_array(jsonb_build_object('action', 'run_automation', 'status', 'error', 'error', left(sqlerrm, 300)));
        end;
      end if;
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
$function$;

-- 021420's body; an ai_step runs on its own, like run_automation (AUT-14)
CREATE OR REPLACE FUNCTION app.automation_flow_exec(p_auto automations, p_entity_id uuid, p_run uuid, p_actions jsonb, p_from integer, p_stop integer)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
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
  v_ai jsonb;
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

    elsif v_type = 'ai_step' then
      -- AUT-14: one ai.step job, once per run and step
      begin
        v_ai := app.automation_ai_step(p_auto, v_step, p_entity_id, p_run, app.ai_step_occurrence(p_actions, v_pc));
      exception when others then
        v_ai := jsonb_build_object('action', 'ai_step', 'status', 'error', 'error', left(sqlerrm, 300));
      end;
      v_steps := v_steps || jsonb_build_array(v_ai);
      -- owner (719) ב: the run waits for the result when steps follow (in a branch too: the run continues from the next
      -- place of this same list); a run with a session never waits, its later steps are logged as not run
      if v_ai ->> 'ai' = 'queued' and app.ai_step_steps_after(p_actions, v_pc + 1, p_stop) then
        if auth.uid() is not null then
          v_steps := v_steps || app.ai_step_session_skips(p_actions, v_pc + 1, p_stop);
          exit;
        end if;
        perform app.ai_step_pause(p_auto, p_entity_id, p_run, p_actions, v_pc + 1, p_stop, v_ai ->> 'step_key');
        return jsonb_build_object('steps', v_steps, 'waiting', true);
      end if;
      v_pc := v_pc + 1;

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
            and coalesce(p_actions -> (v_pc - 1) ->> 'type', '') <> all (app.automation_flow_step_types())
            and coalesce(p_actions -> (v_pc - 1) ->> 'type', '') <> 'ai_step' loop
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
$function$;

-- 021456's body plus one branch, exactly {automation_id, run_id, step_key, entity_type, record_id} (AUT-14)
CREATE OR REPLACE FUNCTION app.job_payload_ok(p_kind text, p_payload jsonb)
 RETURNS boolean
 LANGUAGE sql
 IMMUTABLE
 SET search_path TO ''
AS $function$
  select case
    when p_payload is null or jsonb_typeof(p_payload) <> 'object' then false
    when p_kind = 'message.send' then
      coalesce(
        (select bool_and(k in ('channel', 'lead_id', 'contact_id', 'event_at', 'message_type', 'template_id', 'punch_card_id',
                               'meeting_id', 'deal_id', 'file_ids', 'library_file_ids',
                               'reply_to_user_id', 'sent_by_user_id', 'automation_id', 'pressed_by_user_id',
                               'sender_check_id', 'signature_document_id', 'form_submission_id',
                               'collection_document_id', 'review_request_id', 'quote_id', 'document_id'))
           from jsonb_object_keys(p_payload) k), false)
      and jsonb_typeof(p_payload -> 'channel') = 'string'
      and (p_payload ->> 'channel') in ('email', 'sms', 'whatsapp')
      -- SMS-01b (owner (211) א): the code that verifies the business's sender number goes to the business's own phone, named by
      -- its check row (public.sms_sender_verify_start), never to a lead or a contact: sms, verification_code, nothing a record carries
      and (case when p_payload ? 'sender_check_id' then
             not (p_payload ? 'lead_id') and not (p_payload ? 'contact_id')
             and jsonb_typeof(p_payload -> 'sender_check_id') = 'string'
             and (p_payload ->> 'sender_check_id') ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
             and (p_payload ->> 'channel') = 'sms' and (p_payload ->> 'message_type') is not distinct from 'verification_code'
             and not (p_payload ?| array['template_id', 'punch_card_id', 'meeting_id', 'deal_id', 'event_at', 'sent_by_user_id',
                                         'automation_id', 'pressed_by_user_id', 'signature_document_id',
                                         'collection_document_id'])
           else
             -- review (7): on sms a verification code is only a sender check's
             ((p_payload ->> 'channel') <> 'sms' or (p_payload ->> 'message_type') is distinct from 'verification_code')
             and ((p_payload ? 'lead_id') <> (p_payload ? 'contact_id'))
             and jsonb_typeof(coalesce(p_payload -> 'lead_id', p_payload -> 'contact_id')) = 'string'
             and coalesce(p_payload ->> 'lead_id', p_payload ->> 'contact_id')
                 ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
           end)
      -- CNS-07: the message's type, from the closed list (enqueue_job requires it; a job queued before 021147 has none and is
      -- judged as marketing)
      and (not (p_payload ? 'message_type')
           or (jsonb_typeof(p_payload -> 'message_type') = 'string'
               and (p_payload ->> 'message_type') = any (app.message_types())))
      -- MSG-02 (103): the template the message is made from, so a refusal names it
      and (not (p_payload ? 'template_id')
           or (jsonb_typeof(p_payload -> 'template_id') = 'string'
               and (p_payload ->> 'template_id') ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'))
      -- PKG-03: the punch card a punch_card_notice is about (the sender fills its name, entries and date)
      and (not (p_payload ? 'punch_card_id')
           or (jsonb_typeof(p_payload -> 'punch_card_id') = 'string'
               and (p_payload ->> 'punch_card_id') ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'))
      -- CAL-12: the meeting a meeting_reminder is about (the sender re-reads it and fills its date, time and location)
      and (not (p_payload ? 'meeting_id')
           or (jsonb_typeof(p_payload -> 'meeting_id') = 'string'
               and (p_payload ->> 'meeting_id') ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'))
      -- SGN-03 (owner (249) א): the document for signature a requested_document reminder is about (the sender re-reads it)
      and (not (p_payload ? 'signature_document_id')
           or (jsonb_typeof(p_payload -> 'signature_document_id') = 'string'
               and (p_payload ->> 'signature_document_id') ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
               and (p_payload ->> 'message_type') is not distinct from 'requested_document'))
      -- COL-07: the debt document a collection reminder to the customer is about (the sender re-reads it); collection only,
      -- on a contact, by SMS or email
      and (not (p_payload ? 'collection_document_id')
           or (jsonb_typeof(p_payload -> 'collection_document_id') = 'string'
               and (p_payload ->> 'collection_document_id') ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
               and (p_payload ->> 'message_type') is not distinct from 'collection'
               and p_payload ? 'contact_id'
               and (p_payload ->> 'channel') in ('email', 'sms')))
      -- SPD-04 (owner (80) א): the form submission an instant reply answers (the sender re-reads the address typed there)
      and (not (p_payload ? 'form_submission_id')
           or (jsonb_typeof(p_payload -> 'form_submission_id') = 'string'
               and (p_payload ->> 'form_submission_id') ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
               and (p_payload ->> 'message_type') is not distinct from 'instant_reply'
               and not (p_payload ?| array['deal_id', 'file_ids', 'library_file_ids', 'reply_to_user_id', 'sent_by_user_id',
                                           'automation_id', 'pressed_by_user_id', 'sender_check_id'])))
      -- RET-02: the review request a message is (the sender re-reads it and the business's settings); review_request only, on a
      -- contact or (owner (309) ב) a lead, by SMS or email, with no files, reply-to person, sender or rule
      and (not (p_payload ? 'review_request_id')
           or (jsonb_typeof(p_payload -> 'review_request_id') = 'string'
               and (p_payload ->> 'review_request_id') ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
               and (p_payload ->> 'message_type') is not distinct from 'review_request'
               and (p_payload ? 'contact_id' or p_payload ? 'lead_id')
               and (p_payload ->> 'channel') in ('email', 'sms')
               and not (p_payload ?| array['file_ids', 'library_file_ids', 'reply_to_user_id', 'sent_by_user_id',
                                           'automation_id', 'pressed_by_user_id', 'sender_check_id'])))
      -- QUO-18: the quote a requested_document is (the sender re-reads it and mints its link); to a contact, by email or SMS,
      -- with no files, rule, button, sender check or other subject
      and (not (p_payload ? 'quote_id')
           or (jsonb_typeof(p_payload -> 'quote_id') = 'string'
               and (p_payload ->> 'quote_id') ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
               and (p_payload ->> 'message_type') is not distinct from 'requested_document'
               and p_payload ? 'contact_id'
               and (p_payload ->> 'channel') in ('email', 'sms')
               and not (p_payload ?| array['deal_id', 'file_ids', 'library_file_ids', 'automation_id', 'pressed_by_user_id',
                                           'sender_check_id', 'signature_document_id', 'collection_document_id',
                                           'form_submission_id', 'review_request_id', 'punch_card_id', 'meeting_id'])))
      -- DOC-15 part 3: the accounting document a requested_document is (the email composer re-reads it and mints its link);
      -- to a contact, by email (or, automatically, by SMS: owner (453) ב), with no files, rule, button, deal, event time,
      -- sender check or other subject
      and (not (p_payload ? 'document_id')
           or (jsonb_typeof(p_payload -> 'document_id') = 'string'
               and (p_payload ->> 'document_id') ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
               and (p_payload ->> 'message_type') is not distinct from 'requested_document'
               and p_payload ? 'contact_id'
               -- owner (453) ב: by email, or by SMS (automatic only: no person sends a document's SMS)
               and ((p_payload ->> 'channel') = 'email'
                    or ((p_payload ->> 'channel') = 'sms' and not (p_payload ? 'reply_to_user_id')))
               and not (p_payload ?| array['deal_id', 'file_ids', 'library_file_ids', 'automation_id', 'pressed_by_user_id',
                                           'sent_by_user_id', 'sender_check_id', 'signature_document_id', 'collection_document_id',
                                           'form_submission_id', 'review_request_id', 'punch_card_id', 'meeting_id', 'quote_id',
                                           'event_at'])))
      and (not (p_payload ? 'event_at')
           or (jsonb_typeof(p_payload -> 'event_at') = 'string'
               and (p_payload ->> 'event_at')
                   ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}(:[0-9]{2}([.][0-9]{1,6})?)?(Z|[+-][0-9]{2}:[0-9]{2})$'))
      -- EML-02: an email from a record's card: the deal it was sent from (with the deal's contact as the record), the record
      -- files attached and the person who sent it (the reply-to address), ids only and email only
      -- SMS-02: deal_id also on an SMS from a deal's card or a deal rule
      and (not (p_payload ? 'deal_id')
           or (jsonb_typeof(p_payload -> 'deal_id') = 'string'
               and (p_payload ->> 'deal_id') ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
               and p_payload ? 'contact_id'))
      and (not (p_payload ? 'reply_to_user_id')
           or (jsonb_typeof(p_payload -> 'reply_to_user_id') = 'string'
               and (p_payload ->> 'reply_to_user_id') ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'))
      and (not (p_payload ? 'file_ids')
           or (jsonb_typeof(p_payload -> 'file_ids') = 'array'
               and jsonb_array_length(p_payload -> 'file_ids') between 1 and 5
               and coalesce((select bool_and(jsonb_typeof(f) = 'string'
                                             and (f #>> '{}') ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$')
                               from jsonb_array_elements(p_payload -> 'file_ids') f), false)
               and (select count(distinct f #>> '{}') from jsonb_array_elements(p_payload -> 'file_ids') f)
                   = jsonb_array_length(p_payload -> 'file_ids')))
      and (not (p_payload ? 'library_file_ids')
           or (jsonb_typeof(p_payload -> 'library_file_ids') = 'array'
               and jsonb_array_length(p_payload -> 'library_file_ids') between 1 and 5
               and coalesce((select bool_and(jsonb_typeof(f) = 'string'
                                             and (f #>> '{}') ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$')
                               from jsonb_array_elements(p_payload -> 'library_file_ids') f), false)
               and (select count(distinct f #>> '{}') from jsonb_array_elements(p_payload -> 'library_file_ids') f)
                   = jsonb_array_length(p_payload -> 'library_file_ids')))
      -- the two kinds together: at most 5 files on one email
      and (case when jsonb_typeof(p_payload -> 'file_ids') = 'array' then jsonb_array_length(p_payload -> 'file_ids') else 0 end
           + case when jsonb_typeof(p_payload -> 'library_file_ids') = 'array' then jsonb_array_length(p_payload -> 'library_file_ids') else 0 end) <= 5
      and ((not (p_payload ? 'file_ids') and not (p_payload ? 'library_file_ids') and not (p_payload ? 'reply_to_user_id'))
           or (p_payload ->> 'channel') = 'email')
      and (not (p_payload ? 'deal_id') or (p_payload ->> 'channel') in ('email', 'sms'))
      -- SMS-02: the person who sent an SMS from a card, or the rule that queued it; sms only, never both
      and (not (p_payload ? 'sent_by_user_id')
           or (jsonb_typeof(p_payload -> 'sent_by_user_id') = 'string'
               and (p_payload ->> 'sent_by_user_id') ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'))
      and (not (p_payload ? 'automation_id')
           or (jsonb_typeof(p_payload -> 'automation_id') = 'string'
               and (p_payload ->> 'automation_id') ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'))
      and not ((p_payload ? 'sent_by_user_id') and (p_payload ? 'automation_id'))
      -- review (7): the person who pressed a button rule's SMS (counted in their hourly cap); only with automation_id
      and (not (p_payload ? 'pressed_by_user_id')
           or ((p_payload ? 'automation_id') and jsonb_typeof(p_payload -> 'pressed_by_user_id') = 'string'
               and (p_payload ->> 'pressed_by_user_id') ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'))
      -- AUT-08: sent_by_user_id stays sms only; automation_id (and so pressed_by_user_id) on sms and email
      and (not (p_payload ? 'sent_by_user_id') or (p_payload ->> 'channel') = 'sms')
      and (not (p_payload ? 'automation_id') or (p_payload ->> 'channel') in ('sms', 'email'))
      -- AUT-08: an automation's email has no reply-to person and no attachments
      and not ((p_payload ? 'automation_id') and (p_payload ?| array['reply_to_user_id', 'file_ids', 'library_file_ids']))
    -- IMP-04 (owner (155) א): the order and the person who made it, nothing else
    -- (never null: a missing key is false, not unknown, so the check constraint and enqueue_job refuse it)
    when p_kind in ('import.run', 'export.run') then
      coalesce(
        coalesce((select bool_and(k in ('request_id', 'user_id')) from jsonb_object_keys(p_payload) k), false)
        and jsonb_typeof(p_payload -> 'request_id') = 'string'
        and jsonb_typeof(p_payload -> 'user_id') = 'string'
        and (p_payload ->> 'request_id') ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
        and (p_payload ->> 'user_id') ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$',
        false)
    -- USR-11 / WAB-03 (owner (267) א): the person, the business, the kind of summary and the business day, nothing else
    when p_kind = 'digest.send' then
      coalesce(
        coalesce((select bool_and(k in ('user_id', 'organization_id', 'digest_kind', 'day')) from jsonb_object_keys(p_payload) k), false)
        and (select count(*) from jsonb_object_keys(p_payload)) = 4
        and jsonb_typeof(p_payload -> 'user_id') = 'string'
        and jsonb_typeof(p_payload -> 'organization_id') = 'string'
        and jsonb_typeof(p_payload -> 'digest_kind') = 'string'
        and jsonb_typeof(p_payload -> 'day') = 'string'
        and (p_payload ->> 'user_id') ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
        and (p_payload ->> 'organization_id') ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
        and (p_payload ->> 'digest_kind') in ('manager', 'personal')
        and (p_payload ->> 'day') ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$',
        false)
    -- RPT-03 (owner (386) א): the schedule, the recipient and the business day, nothing else
    when p_kind = 'report.send' then
      coalesce(
        coalesce((select bool_and(k in ('schedule_id', 'user_id', 'day')) from jsonb_object_keys(p_payload) k), false)
        and (select count(*) from jsonb_object_keys(p_payload)) = 3
        and jsonb_typeof(p_payload -> 'schedule_id') = 'string'
        and jsonb_typeof(p_payload -> 'user_id') = 'string'
        and jsonb_typeof(p_payload -> 'day') = 'string'
        and (p_payload ->> 'schedule_id') ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
        and (p_payload ->> 'user_id') ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
        and (p_payload ->> 'day') ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$',
        false)
    -- USR-09 (owner (387) א): the invitation and the person who asked to send it, nothing else (never the token)
    when p_kind = 'invite.send' then
      coalesce(
        coalesce((select bool_and(k in ('invitation_id', 'requested_by')) from jsonb_object_keys(p_payload) k), false)
        and (select count(*) from jsonb_object_keys(p_payload)) = 2
        and jsonb_typeof(p_payload -> 'invitation_id') = 'string'
        and jsonb_typeof(p_payload -> 'requested_by') = 'string'
        and (p_payload ->> 'invitation_id') ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
        and (p_payload ->> 'requested_by') ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$',
        false)
    -- DOC-07 (owner (398) א): the issue request's id, nothing else (the request itself stays in its own table)
    when p_kind = 'invoice.issue' then
      coalesce(
        coalesce((select bool_and(k = 'request_id') from jsonb_object_keys(p_payload) k), false)
        and (select count(*) from jsonb_object_keys(p_payload)) = 1
        and jsonb_typeof(p_payload -> 'request_id') = 'string'
        and (p_payload ->> 'request_id') ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$',
        false)
    -- LNK-02 (owner (394) א): the payment link's id, nothing else (the link itself stays in its own table)
    when p_kind = 'payment_link.create' then
      coalesce(
        coalesce((select bool_and(k = 'link_id') from jsonb_object_keys(p_payload) k), false)
        and (select count(*) from jsonb_object_keys(p_payload)) = 1
        and jsonb_typeof(p_payload -> 'link_id') = 'string'
        and (p_payload ->> 'link_id') ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$',
        false)
    -- LNK-07 (owner (394) א): the refund request's id, nothing else (the request stays in its own table)
    when p_kind = 'payment_link.refund' then
      coalesce(
        coalesce((select bool_and(k = 'request_id') from jsonb_object_keys(p_payload) k), false)
        and (select count(*) from jsonb_object_keys(p_payload)) = 1
        and jsonb_typeof(p_payload -> 'request_id') = 'string'
        and (p_payload ->> 'request_id') ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$',
        false)
    -- WEB-05 (owner (418) ב): the business, its owner and which service email, nothing else (never an address or a text)
    when p_kind = 'signup.send' then
      coalesce(
        coalesce((select bool_and(k in ('organization_id', 'user_id', 'kind')) from jsonb_object_keys(p_payload) k), false)
        and (select count(*) from jsonb_object_keys(p_payload)) = 3
        and jsonb_typeof(p_payload -> 'organization_id') = 'string'
        and jsonb_typeof(p_payload -> 'user_id') = 'string'
        and jsonb_typeof(p_payload -> 'kind') = 'string'
        and (p_payload ->> 'organization_id') ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
        and (p_payload ->> 'user_id') ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
        and (p_payload ->> 'kind') in ('welcome', 'trial_ending'),
        false)
    -- BIL-04 (owner (419) א, (461) ב): one billing request (a charge, then its invoice), nothing else
    when p_kind = 'billing.charge' then
      coalesce(
        coalesce((select bool_and(k = 'request_id') from jsonb_object_keys(p_payload) k), false)
        and (select count(*) from jsonb_object_keys(p_payload)) = 1
        and jsonb_typeof(p_payload -> 'request_id') = 'string'
        and (p_payload ->> 'request_id') ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$',
        false)
    -- DOC-11 / DOC-12 (owner (270) (2) א): one pull of the provider's documents (its row id)
    when p_kind in ('documents.pull', 'documents.import') then
      coalesce(
        coalesce((select bool_and(k = 'pull_id') from jsonb_object_keys(p_payload) k), false)
        and (select count(*) from jsonb_object_keys(p_payload)) = 1
        and jsonb_typeof(p_payload -> 'pull_id') = 'string'
        and (p_payload ->> 'pull_id') ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$',
        false)
    -- LND-13 (owner (491) א): one row of the landing page's notify-me list (its id), nothing else (never the address)
    when p_kind = 'waitlist.send' then
      coalesce(
        coalesce((select bool_and(k = 'waitlist_id') from jsonb_object_keys(p_payload) k), false)
        and (select count(*) from jsonb_object_keys(p_payload)) = 1
        and jsonb_typeof(p_payload -> 'waitlist_id') = 'string'
        and (p_payload ->> 'waitlist_id') ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$',
        false)
    -- BIL-09 (owner (511) א): the failed billing request, the owner it goes to and which text, nothing else
    when p_kind = 'billing.notice' then
      coalesce(
        coalesce((select bool_and(k in ('request_id', 'user_id', 'kind')) from jsonb_object_keys(p_payload) k), false)
        and (select count(*) from jsonb_object_keys(p_payload)) = 3
        and jsonb_typeof(p_payload -> 'request_id') = 'string'
        and jsonb_typeof(p_payload -> 'user_id') = 'string'
        and jsonb_typeof(p_payload -> 'kind') = 'string'
        and (p_payload ->> 'request_id') ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
        and (p_payload ->> 'user_id') ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
        and (p_payload ->> 'kind') in ('charge_failed', 'renewal_failed', 'renewal_final'),
        false)
    -- FLD-12 (owner (542) ב): the record type to refresh, nothing else (the business is the job's own)
    when p_kind = 'computed.refresh' then
      coalesce(
        coalesce((select bool_and(k = 'object_type') from jsonb_object_keys(p_payload) k), false)
        and (select count(*) from jsonb_object_keys(p_payload)) = 1
        and jsonb_typeof(p_payload -> 'object_type') = 'string'
        and (p_payload ->> 'object_type') in ('lead', 'contact', 'company', 'deal'),
        false)
    -- FLD-12 (owner (540) ב): the numbering run's id, nothing else (the run itself stays in its own table)
    when p_kind = 'computed.number' then
      coalesce(
        coalesce((select bool_and(k = 'numbering_id') from jsonb_object_keys(p_payload) k), false)
        and (select count(*) from jsonb_object_keys(p_payload)) = 1
        and jsonb_typeof(p_payload -> 'numbering_id') = 'string'
        and (p_payload ->> 'numbering_id') ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$',
        false)
    -- API-04 (owner (636) א): one delivery of an outgoing webhook (its row id), nothing else (never the URL or the body)
    when p_kind = 'webhook.deliver' then
      coalesce(
        coalesce((select bool_and(k = 'delivery_id') from jsonb_object_keys(p_payload) k), false)
        and (select count(*) from jsonb_object_keys(p_payload)) = 1
        and jsonb_typeof(p_payload -> 'delivery_id') = 'string'
        and (p_payload ->> 'delivery_id') ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$',
        false)
    -- AUT-14 (owner (707) א): the rule, the run, the step (md5 of its JSON), the record type and the record, nothing else
    when p_kind = 'ai.step' then
      coalesce(
        coalesce((select bool_and(k in ('automation_id', 'run_id', 'step_key', 'entity_type', 'record_id'))
                    from jsonb_object_keys(p_payload) k), false)
        and (select count(*) from jsonb_object_keys(p_payload)) = 5
        and jsonb_typeof(p_payload -> 'automation_id') = 'string'
        and jsonb_typeof(p_payload -> 'run_id') = 'string'
        and jsonb_typeof(p_payload -> 'step_key') = 'string'
        and jsonb_typeof(p_payload -> 'entity_type') = 'string'
        and jsonb_typeof(p_payload -> 'record_id') = 'string'
        and (p_payload ->> 'automation_id') ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
        and (p_payload ->> 'run_id') ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
        and (p_payload ->> 'step_key') ~ '^[0-9a-f]{32}$'
        and (p_payload ->> 'entity_type') in ('lead', 'contact', 'deal')
        and (p_payload ->> 'record_id') ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$',
        false)
    else false
  end
$function$;
revoke all on function app.job_payload_ok(text, jsonb) from public, anon, authenticated;

-- ----------------------------------------------------------------------------
-- AI-02's expiry: an automation reservation goes back to its month's automation counter (021481's body otherwise)
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION app.ai_usage_expire(p_org uuid, p_limit integer DEFAULT 1000)
 RETURNS integer
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_n integer := 0;
  v_months date[];
  v_credits integer[];
  v_auto integer[];
  v_i integer;
begin
  with picked as (
    select l.id
      from public.ai_usage_log l
     where l.organization_id = p_org and l.outcome = 'pending'
       and l.created_at < now() - make_interval(mins => app.ai_reservation_minutes())
     order by l.created_at, l.id
     limit greatest(coalesce(p_limit, 0), 0)
       for update skip locked
  ), done as (
    update public.ai_usage_log u
       set outcome = 'expired', finished_at = now(), credits_returned = (u.credits > 0), finish_token_sha256 = null
      from picked p
     where u.id = p.id
    returning u.month, u.credits, u.by_automation
  ), by_month as (
    select d.month, sum(d.credits) filter (where not d.by_automation)::integer as credits,
           sum(d.credits) filter (where d.by_automation)::integer as auto_credits, count(*)::integer as n
      from done d group by d.month
  )
  select coalesce(sum(b.n), 0)::integer,
         array_agg(b.month order by b.month) filter (where coalesce(b.credits, 0) > 0 or coalesce(b.auto_credits, 0) > 0),
         array_agg(coalesce(b.credits, 0) order by b.month) filter (where coalesce(b.credits, 0) > 0 or coalesce(b.auto_credits, 0) > 0),
         array_agg(coalesce(b.auto_credits, 0) order by b.month) filter (where coalesce(b.credits, 0) > 0 or coalesce(b.auto_credits, 0) > 0)
    into v_n, v_months, v_credits, v_auto
    from by_month b;

  -- each row's credits go back to its own month (a person's to `credits`, an automation's to `automation_credits`), in
  -- ascending month order
  for v_i in 1 .. coalesce(array_length(v_months, 1), 0) loop
    update app.ai_usage_months
       set credits = greatest(credits - v_credits[v_i], 0),
           automation_credits = greatest(automation_credits - v_auto[v_i], 0)
     where organization_id = p_org and month = v_months[v_i];
  end loop;
  return v_n;
end;
$function$;

-- ----------------------------------------------------------------------------
-- The settings card (021473's body; automation rows apart, with the automation cap and use)
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.ai_usage_summary(p_org uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_month date;
begin
  if not app.is_admin(p_org) then
    return jsonb_build_object('allowed', false);
  end if;
  v_month := app.ai_month(p_org);
  return jsonb_build_object(
    'allowed', true,
    'enabled', app.ai_enabled(p_org),
    'month', v_month,
    'quota', app.ai_credit_quota(p_org),
    'used', coalesce((select m.credits from app.ai_usage_months m where m.organization_id = p_org and m.month = v_month), 0),
    -- AUT-14 (701) ב: the automations' own cap and use
    'automation_cap', app.ai_automation_cap(p_org),
    'automation_used', coalesce((select m.automation_credits from app.ai_usage_months m
                                  where m.organization_id = p_org and m.month = v_month), 0),
    'by_user', coalesce((
      select jsonb_agg(jsonb_build_object('user_id', x.user_id, 'credits', x.credits, 'actions', x.actions)
                       order by x.credits desc, x.user_id)
        from (select l.user_id,
                     sum(case when l.credits_returned then 0 else l.credits end)::integer as credits,
                     count(*)::integer as actions
                from public.ai_usage_log l
               where l.organization_id = p_org and l.month = v_month and not l.by_automation
               group by l.user_id) x), '[]'::jsonb));
end;
$function$;

-- whether the plan offers the step (members), and, for owners/admins, the month's automation cap and use
create or replace function public.ai_automation_status(p_org uuid) returns jsonb
language plpgsql stable security definer
set search_path = ''
as $$
declare
  v_cap numeric;
begin
  if not app.is_member(p_org) then
    return jsonb_build_object('allowed', false);
  end if;
  v_cap := app.ai_automation_cap(p_org);
  -- review L5: 'sensitive' = sensitive mode is on, so the builder says an AI step sends nothing while it is
  return jsonb_build_object('allowed', true, 'available', v_cap is null or v_cap > 0, 'enabled', app.ai_enabled(p_org),
                            'sensitive', app.org_sensitive_mode(p_org))
    || case when app.is_admin(p_org) then jsonb_build_object(
         'cap', v_cap,
         'used', coalesce((select m.automation_credits from app.ai_usage_months m
                            where m.organization_id = p_org and m.month = app.ai_month(p_org)), 0))
       else '{}'::jsonb end;
end;
$$;
revoke all on function public.ai_automation_status(uuid) from public, anon;
grant execute on function public.ai_automation_status(uuid) to authenticated;

-- ----------------------------------------------------------------------------
-- The record's own facts for the model
-- ----------------------------------------------------------------------------
create or replace function app.ai_step_fact(p_list jsonb, p_label text, p_value text) returns jsonb
language sql immutable
set search_path = ''
as $$
  select case when p_value is null or btrim(p_value) = '' then p_list
              else p_list || jsonb_build_array(jsonb_build_array(p_label, left(btrim(p_value), 500))) end
$$;
revoke all on function app.ai_step_fact(jsonb, text, text) from public, anon, authenticated, service_role;

-- {fields: [[label, value]], entries: [{at, type, text}]}: the record's own name and names of its status, stage,
-- pipeline and source, a deal's amount and dates, its plain custom fields (never sensitive, a phone, an email, a link or a
-- file), and its newest 20 non-private timeline texts (600 characters each); never another record's data
create or replace function app.ai_step_record_facts(p_org uuid, p_entity text, p_id uuid) returns jsonb
language plpgsql stable security definer
set search_path = ''
as $$
declare
  v_rec jsonb := app.automation_record(p_entity, p_org, p_id);
  v_fields jsonb := '[]'::jsonb;
  v_entries jsonb;
  v_val jsonb;
  v_text text;
  f record;
begin
  if v_rec is null or p_entity not in ('lead', 'contact', 'deal') then
    return null;
  end if;
  if p_entity = 'lead' then
    v_fields := app.ai_step_fact(v_fields, 'שם', v_rec ->> 'full_name');
    v_fields := app.ai_step_fact(v_fields, 'חברה', v_rec ->> 'company_name');
    v_fields := app.ai_step_fact(v_fields, 'תפקיד', v_rec ->> 'job_title');
    v_fields := app.ai_step_fact(v_fields, 'סטטוס', (select s.name from public.lead_statuses s
                                                      where s.organization_id = p_org and s.id = (v_rec ->> 'status_id')::uuid));
    v_fields := app.ai_step_fact(v_fields, 'מקור', (select s.name from public.lead_sources s
                                                     where s.organization_id = p_org and s.id = (v_rec ->> 'source_id')::uuid));
    v_fields := app.ai_step_fact(v_fields, 'הודעה', v_rec ->> 'message');
  elsif p_entity = 'contact' then
    v_fields := app.ai_step_fact(v_fields, 'שם', v_rec ->> 'full_name');
    v_fields := app.ai_step_fact(v_fields, 'תפקיד', v_rec ->> 'job_title');
    v_fields := app.ai_step_fact(v_fields, 'מקור', (select s.name from public.lead_sources s
                                                     where s.organization_id = p_org and s.id = (v_rec ->> 'source_id')::uuid));
  else
    v_fields := app.ai_step_fact(v_fields, 'שם', v_rec ->> 'name');
    v_fields := app.ai_step_fact(v_fields, 'תהליך מכירה', (select p.name from public.pipelines p
                                                            where p.organization_id = p_org and p.id = (v_rec ->> 'pipeline_id')::uuid));
    v_fields := app.ai_step_fact(v_fields, 'שלב', (select s.name from public.stages s
                                                    where s.organization_id = p_org and s.id = (v_rec ->> 'stage_id')::uuid));
    v_fields := app.ai_step_fact(v_fields, 'מצב', v_rec ->> 'status');
    v_fields := app.ai_step_fact(v_fields, 'שווי (ש"ח)',
                  case when v_rec ->> 'amount_agorot' is not null then to_char((v_rec ->> 'amount_agorot')::numeric / 100, 'FM999999999990.00') end);
    v_fields := app.ai_step_fact(v_fields, 'תאריך סגירה צפוי', v_rec ->> 'expected_close_date');
    v_fields := app.ai_step_fact(v_fields, 'סיבת הפסד', v_rec ->> 'lost_reason');
    v_fields := app.ai_step_fact(v_fields, 'מתחרה', v_rec ->> 'competitor');
    v_fields := app.ai_step_fact(v_fields, 'מקור', (select s.name from public.lead_sources s
                                                     where s.organization_id = p_org and s.id = (v_rec ->> 'source_id')::uuid));
  end if;
  for f in
    select d.key, d.label
      from public.field_definitions d
     where d.organization_id = p_org and d.object_type = p_entity and d.is_active
       and d.field_type in ('text', 'long_text', 'rich_text', 'number', 'currency', 'percent', 'rating', 'select', 'multi_select',
                            'checkbox', 'date', 'datetime', 'duration', 'status', 'address')
       and d.privacy_class is distinct from 'sensitive'
     order by d.position, d.key
     limit 40
  loop
    v_val := v_rec -> 'custom_fields' -> f.key;
    continue when v_val is null or jsonb_typeof(v_val) = 'null';
    v_text := case jsonb_typeof(v_val)
                when 'array' then (select string_agg(x, ', ') from jsonb_array_elements_text(v_val) x)
                when 'boolean' then case when (v_val #>> '{}')::boolean then 'כן' else 'לא' end
                else v_val #>> '{}' end;
    v_fields := app.ai_step_fact(v_fields, f.label, v_text);
  end loop;

  select coalesce(jsonb_agg(jsonb_build_object('at', x.occurred_at, 'type', x.type, 'text', left(x.body, 600))
                            order by x.occurred_at desc, x.id), '[]'::jsonb)
    into v_entries
    from (select a.id, a.occurred_at, a.type, a.body
            from public.activities a
           where a.organization_id = p_org and not a.is_private and a.body is not null and btrim(a.body) <> ''
             and a.type in ('note', 'call', 'meeting', 'email', 'whatsapp', 'sms', 'share_note', 'import_note', 'ai_summary',
                            'automation_note')
             and ((p_entity = 'lead' and a.lead_id = p_id) or (p_entity = 'contact' and a.contact_id = p_id)
                  or (p_entity = 'deal' and a.deal_id = p_id))
           order by a.occurred_at desc, a.id
           limit 20) x;
  return jsonb_build_object('fields', v_fields, 'entries', v_entries);
end;
$$;
revoke all on function app.ai_step_record_facts(uuid, text, uuid) from public, anon, authenticated, service_role;

-- the model's text as it may be stored: \r folded to \n, controls (other than \n and \t) and invisible / direction marks
-- removed, trimmed
-- review L7: a mention token (@[Name](user:<uuid>), REC-02's grammar = app.mention_ids) in the model's text becomes plain
-- "@Name" (WA-01's plainMentions), repeated until no token is left, so a saved note or field never mentions anyone
create or replace function app.ai_step_mention_plain(p_text text) returns text
language plpgsql immutable
set search_path = ''
as $$
declare
  v_text text := p_text;
  v_i integer := 0;
begin
  while v_text is not null and cardinality(app.mention_ids(v_text)) > 0 and v_i < 50 loop
    v_text := regexp_replace(v_text,
      '@\[([^]\n]{1,100})\]\(user:[0-9A-Fa-f]{8}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{12}\)', '@\1', 'g');
    v_i := v_i + 1;
  end loop;
  return v_text;
end;
$$;
revoke all on function app.ai_step_mention_plain(text) from public, anon, authenticated, service_role;

create or replace function app.ai_step_clean_text(p_text text) returns text
language sql immutable
set search_path = ''
as $$
  select btrim(
    regexp_replace(
      app.document_strip_invisible(replace(replace(coalesce(p_text, ''), chr(13) || chr(10), chr(10)), chr(13), chr(10))),
      '[' || chr(1) || '-' || chr(8) || chr(11) || '-' || chr(31) || chr(127) || '-' || chr(159) || chr(65279) || ']', '', 'g'),
    ' ' || chr(9) || chr(10))
$$;
revoke all on function app.ai_step_clean_text(text) from public, anon, authenticated, service_role;

-- the queued row's state, kept on the run's own log entry of the step too
create or replace function app.ai_step_mark(p_org uuid, p_run uuid, p_key text, p_state text, p_code text) returns void
language plpgsql security definer
set search_path = ''
as $$
begin
  update app.ai_step_jobs set state = p_state, code = p_code,
         finished_at = case when p_state = 'queued' then null else now() end
   where run_id = p_run and step_key = p_key and organization_id = p_org;
  update public.automation_runs r
     set steps = (select coalesce(jsonb_agg(case when x.e ->> 'action' = 'ai_step' and x.e ->> 'step_key' = p_key
                                                 then (x.e - 'ai_code') || jsonb_build_object('ai', p_state)
                                                      || case when p_code is null then '{}'::jsonb else jsonb_build_object('ai_code', p_code) end
                                                 else x.e end order by x.o), '[]'::jsonb)
                    from jsonb_array_elements(r.steps) with ordinality x(e, o))
   where r.organization_id = p_org and r.id = p_run and jsonb_typeof(r.steps) = 'array'
     and exists (select 1 from jsonb_array_elements(r.steps) s where s ->> 'action' = 'ai_step' and s ->> 'step_key' = p_key);
end;
$$;
revoke all on function app.ai_step_mark(uuid, uuid, text, text, text) from public, anon, authenticated, service_role;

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
  return jsonb_build_object('step', v_step, 'automation_name', left(v_auto.name, 80));
end;
$$;
revoke all on function app.ai_step_judge(app.ai_step_jobs) from public, anon, authenticated, service_role;

-- ----------------------------------------------------------------------------
-- The worker's two functions (service_role only, the job's live lease)
-- ----------------------------------------------------------------------------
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
    v_target := jsonb_build_object('kind', 'field', 'label', v_def.label, 'field_type', v_def.field_type)
      || case when v_step ->> 'mode' = 'classify'
              then jsonb_build_object('options', coalesce(v_def.options, '[]'::jsonb)) else '{}'::jsonb end;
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
    if v_step ->> 'target' <> 'note' then
      execute format(
        'update public.%I set custom_fields = coalesce(custom_fields, ''{}''::jsonb) || jsonb_build_object($1, $2::text)
          where organization_id = $3 and id = $4 and deleted_at is null', v_table)
        using v_def.key, v_value, v_org, v_row.record_id;
      get diagnostics v_written = row_count;
    end if;
    -- a summary to a note is the note; a classification also leaves one visible note (review M3), so the field's value is
    -- marked "נוצר ב-AI" on the timeline; a summary to a field carries the mark in its value
    if v_step ->> 'target' = 'note' or (v_step ->> 'mode' = 'classify' and v_written = 1) then
      insert into public.activities (organization_id, type, body, metadata, lead_id, contact_id, deal_id, created_by)
      values (v_org, 'automation_note',
              case when v_step ->> 'target' = 'note' then 'נוצר ב-AI' || chr(10) || chr(10) || left(v_text, 4900)
                   else 'נוצר ב-AI: ' || left(v_def.label, 200) || ' סווג כ-' || left(v_value, 500) end,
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
  perform app.ai_step_mark(v_org, v_row.run_id, v_row.step_key, 'done', null);
  perform app.ai_step_release(v_org, v_row.run_id, v_row.step_key);
  return jsonb_build_object('status', 'done');
end;
$$;
revoke all on function public.ai_step_record(uuid, uuid, text, text, text, integer, integer, boolean, boolean, text) from public, anon, authenticated;
grant execute on function public.ai_step_record(uuid, uuid, text, text, text, integer, integer, boolean, boolean, text) to service_role;

-- ----------------------------------------------------------------------------
-- The audit entry of a field the step wrote names the rule and the run
-- ----------------------------------------------------------------------------
create or replace function app.audit_log_ai_step() returns trigger
language plpgsql security definer
set search_path = ''
as $$
declare
  v_pointer text := nullif(current_setting('app.ai_step_job', true), '');
  v_job app.jobs;
begin
  if v_pointer is null or new.actor_id is not null
     or v_pointer !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then
    return new;
  end if;
  -- the setting alone is never trusted: a running ai.step job of this business that names this record
  select * into v_job from app.jobs j
   where j.id = v_pointer::uuid and j.organization_id = new.organization_id and j.kind = 'ai.step' and j.status = 'running'
     and j.locked_until > now();
  if v_job.id is null or new.entity_id is distinct from (v_job.payload ->> 'record_id')::uuid
     or new.entity_type is distinct from (case v_job.payload ->> 'entity_type' when 'lead' then 'leads'
                                                                               when 'contact' then 'contacts'
                                                                               when 'deal' then 'deals' end) then
    return new;
  end if;
  new.changes := coalesce(new.changes, '{}'::jsonb) || jsonb_build_object('ai_step', jsonb_build_object(
    'automation_id', v_job.payload ->> 'automation_id', 'run_id', v_job.payload ->> 'run_id'));
  return new;
end;
$$;
revoke all on function app.audit_log_ai_step() from public, anon, authenticated, service_role;

create or replace trigger audit_log_ai_step before insert on public.audit_log
  for each row execute function app.audit_log_ai_step();


-- ----------------------------------------------------------------------------
-- AUT-14 (719) ב: the waits machinery knows the AI step's wait
-- ----------------------------------------------------------------------------
-- 021463's body (marked): the AI wait's backstop, and no automation_flows needed for it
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
  v_ai_state text;
begin
  select * into v_wait from app.automation_waits w
   where w.id = p_wait and w.ended_at is null
     and ((w.kind = 'time' and w.resume_at <= now()) or (w.kind = 'until' and w.next_check_at <= now()))
   for update skip locked;
  if not found then
    return null;
  end if;
  -- AUT-14 (719) ב: a wait for an AI step's result. When its deadline came while the step had not ended (the job died, no
  -- provider), the step ends 'failed' with code 'timeout' on the run's log, and the rest of the run goes on
  if v_wait.ai_step_key is not null then
    -- the step's row locked first, then judged: a step that ended meanwhile is never overwritten
    select s.state into v_ai_state from app.ai_step_jobs s
     where s.run_id = v_wait.run_id and s.step_key = v_wait.ai_step_key and s.organization_id = v_wait.organization_id
     for update;
    if v_ai_state = 'queued' then
      perform app.ai_step_mark(v_wait.organization_id, v_wait.run_id, v_wait.ai_step_key, 'failed', 'timeout');
    end if;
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
  -- AUT-14: a wait for an AI step's result is internal, in every plan (no automation_flows), unless the run's copy holds
  -- waits or branches: a flow rule whose business lost the key ends 'feature_off' like any wait
  if ((v_wait.ai_step_key is null or app.automation_has_flow_blocks(v_wait.actions))
      and not app.org_has_feature(v_wait.organization_id, 'automation_flows'))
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
  -- owner (662) א: a deal in a stage of kind lost stops the same way, unless the rule starts from the loss or its
  -- conditions require a lost deal (app.automation_wait_keeps_lost)
  if v_from is not null and v_wait.entity_type = 'deal'
     and app.automation_stage_lost(v_wait.organization_id, v_record ->> 'stage_id')
     and not app.automation_wait_keeps_lost(v_wait.organization_id, v_wait.trigger_type, v_wait.trigger_config,
                                            v_auto.conditions) then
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

-- 021420's body (marked): an AI wait is ended here only when its business cannot write or its rule is off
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
        -- AUT-14: a wait for an AI step's result over a plain list needs no automation_flows: only a business that cannot
        -- write ends it here; one over waits or branches ends like any wait
        or (w.ai_step_key is not null and not app.automation_has_flow_blocks(w.actions) and not app.org_writable(w.organization_id))
        or (w.ai_step_key is null or app.automation_has_flow_blocks(w.actions)) and a.organization_id in (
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

-- 021417's body (marked): a run that waited for an AI result is not retried
create or replace function app.automation_runs_retry_plan() returns trigger
language plpgsql security definer
set search_path = ''
as $$
declare
  v_trigger text;
  v_config jsonb;
  v_actions jsonb;
begin
  if new.status in ('failed', 'partial') and new.retry_count = 0 and new.next_retry_at is null and new.retry_note is null
     and new.run_key not like 'manual:%' and new.run_key not like 'chain:%' and old.status is distinct from new.status then
    select a.trigger_type, a.trigger_config, a.actions into v_trigger, v_config, v_actions from public.automations a
     where a.organization_id = new.organization_id and a.id = new.automation_id;
    -- AUT-14 (719) ב: a run that waited for an AI step's result is not retried step by step either (its log is no longer
    -- one entry per step of the rule)
    if exists (select 1 from app.automation_waits w where w.organization_id = new.organization_id and w.run_id = new.id) then
      return new;
    end if;
    -- AUT-12 / AUT-10: a rule with a wait or a branch is not retried step by step
    if jsonb_typeof(v_actions) = 'array'
       and exists (select 1 from jsonb_array_elements(v_actions) s
                    where s ->> 'type' in ('wait', 'wait_else', 'wait_end', 'branch_if', 'branch_elif', 'branch_else', 'branch_end')) then
      return new;
    end if;
    new.event_facts := app.automation_run_facts(v_trigger, v_config, new.entity_type, new.organization_id, new.entity_id, new.run_key);
    if new.event_facts is not null then
      new.next_retry_at := now() + app.automation_retry_delay(0);
    end if;
  end if;
  return new;
end;
$$;
revoke all on function app.automation_runs_retry_plan() from public, anon, authenticated, service_role;

notify pgrst, 'reload schema';
