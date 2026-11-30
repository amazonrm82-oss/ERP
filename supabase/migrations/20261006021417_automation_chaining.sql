-- =============================================================================
-- AUT-12: chaining. A change made by an automation starts other automations, up to depth 3
-- =============================================================================
-- Owner's answers (30 November 2026): (581) א a change an automation makes DOES start other automations, up to depth 3,
-- plus an explicit step "run automation" (another rule of the same business and record type); (582) ב going past depth 3
-- stops the run, records it in the run log and sends one `system` notice to the active owners and admins (once per rule
-- and business day); (591) ב a change an automation made never starts that same automation again: a rule already anywhere
-- in the chain is skipped for the event SILENTLY (no run row, no notice), as before AUT-12. So A -> B -> A is silent too:
-- the second A is "the same automation again". With that, the only stop that is logged and noticed is the depth; (583) ב chaining, waits and branches are from Pro up: a new plan key `automation_flows`
-- (personal and basic off, pro and business on, the fallback off; mirrored by PLAN_VALUES / PLAN_KEY_FALLBACK). Without the
-- key every existing automation works exactly as before; a rule holding a flow step (run_automation here; wait and branch
-- with AUT-10) is refused at save (hint feature:automation_flows) and, at run time, logged 'skipped' with its reason.
--
-- The chain:
-- * public.automation_runs.chain (server only; the table has no client writes): the rule ids of the chain that led to the
--   run, this run's rule last; [A] for a run started by a person's change, a schedule, a button or a test.
-- * app.execute_automation (020735's body) keeps the chain in the transaction-local setting `app.automation_chain` while
--   the run's steps run (with `app.automation_run_id`), and puts back every setting it changed afterwards (a nested run of
--   the explicit step must not switch `app.automation_running` off under the outer run, nor clear the outer run's
--   app.automation_rule_runs label). It reads the chain it continues from `app.automation_chain_parent`, which only
--   app.process_outbox and the run_automation step set, around one call. A setting is only ever read as "a longer chain =
--   stop sooner", so a session that set one itself could only stop its own runs.
-- * app.outbox_skip_internal (0039's body; the BEFORE INSERT trigger of outbox_events): an event with `origin`
--   'automation' written while `app.automation_chain` holds a chain is stamped `payload.chain` and left for the queue when
--   the business has `automation_flows`. The chain is set ONLY while a run's steps run (app.execute_automation, a retry,
--   a resumed wait), so what carries it is: the step's own write, and every server write that write sets off inside the
--   same step (triggers and server functions it fires: the contact stamp of a note the step adds, a conversion, the
--   owner's task follow-up, notices' own writes, ...). Server writes OUTSIDE a run's steps never carry it, even when they
--   mark themselves as an automation's (`app.automation_running` 'on'): transfer_records, sample data add/remove, the
--   contact stamp of a person's own entry, the org reset, imports; they and every import event are written already
--   handled, exactly as before. The emitters are unchanged (app.emit_event and the commercial, payment and document
--   emitters all write through this trigger).
-- * app.process_outbox (021352's body): a chained event runs the matching rules while the business has the key; a rule
--   already in the chain is skipped silently (591 ב); past a chain of 3 the would-be run is logged 'skipped' under the
--   event's run key with the reason 'automation chain too deep' and noticed (app.automation_chain_stop). Such a 'skipped'
--   row is not a failure (no AUT-06 retry, no "automation failed" notice) and does not count toward the 20 runs a day per
--   rule and record. A rule whose conditions do not hold is neither run nor logged, as before.
-- * Step run_automation {automation_id}: an active rule of the same business and record type, never the rule itself (a
--   person's save, trigger automations_flow_check, hint automation:run_automation). It runs through app.execute_automation
--   (its own conditions, the 20-a-day guard, AUT-07's count, its own run log, run key 'chain:<uuid>') with the chain, while
--   the target's trigger is in the plan (app.automation_trigger_flags_ok). A target of the trigger 'manual' (a button rule)
--   runs only while the run has a session (a person pressed or tested; auth.uid() is not null), never from an event,
--   a schedule or a resumed wait; a rule that is not a button rule may not name one (a person's save, hint
--   automation:run_manual, added by AUT-10's flow check). A target already in the chain is not run (the
--   step is ok with a warning, no notice); past depth 3 the step is ok with the warning 'automation chain too deep' and the
--   notice is sent: neither makes the run fail.
-- * app.automation_run_steps(rule, record, run): the one step runner. In this file: the rule's steps in order, the plain
--   ones in batches through app.run_automation_actions (021362's body, unchanged), run_automation by itself. AUT-10
--   redefines it for waits and branches. Answers {steps, waiting}.
-- * AUT-06: app.retry_automation_run (020805's body) runs the failed steps through the same runner with the run's own
--   chain, so a retried step's change keeps the depth. app.automation_runs_retry_plan (020755's body) does not plan a retry
--   for a run of the explicit step (run key 'chain:', as 'manual:'): the target's trigger never fired, so there is no event
--   to judge again; nor for a rule holding a wait or a branch step (AUT-10: its steps do not line up with its actions).
-- * AUT-07: every chained run goes through app.execute_automation and is counted (a manual test run still is not).
-- * public.run_manual_automation (021000's body): a skip for the plan key answers detail 'feature'; a press whose chained
--   rule stopped at a wait (AUT-10) answers ok with warning 'wait'.
-- * Every other reader of `app.automation_running` (notifications, the audit, the contact stamp, ...) is unchanged: a
--   chained run runs with it 'on' exactly as a first run does. app.process_outbox is the only reader of payload.origin.
-- Every statement is safe to run twice. No drops, no row removal.
-- =============================================================================

-- ----------------------------------------------------------------------------
-- The plan key: pro and up (owner (583) ב; the 13 October table wins, (551) א)
-- ----------------------------------------------------------------------------
with delta as (
  select e.key, e.value as v
    from jsonb_each($delta$
{
  "personal": { "limits": {}, "features": { "automation_flows": false } },
  "basic": { "limits": {}, "features": { "automation_flows": false } },
  "pro": { "limits": {}, "features": { "automation_flows": true } },
  "business": { "limits": {}, "features": { "automation_flows": true } }
}
$delta$::jsonb) e
)
update public.plans p
   set limits = p.limits || (d.v -> 'limits'),
       features = p.features || (d.v -> 'features')
  from delta d
 where p.key = d.key
   and (p.limits, p.features) is distinct from (p.limits || (d.v -> 'limits'), p.features || (d.v -> 'features'));

-- Any other plan (the hidden free plan, a plan added in the admin panel) gets the key off; a plan's own value is kept.
update public.plans p
   set features = jsonb_build_object('automation_flows', false) || coalesce(p.features, '{}'::jsonb)
 where not (coalesce(p.features, '{}'::jsonb) ? 'automation_flows');

-- the value of a wave 2 key that a plan does not hold: the most restrictive (021405's body plus automation_flows)
create or replace function app.plan_key_defaults() returns jsonb
language sql immutable
set search_path = ''
as $$
  select $json$
{
  "features": {
    "products": false,
    "price_lists": false,
    "discounts": false,
    "quotes": false,
    "orders": false,
    "documents": false,
    "payments": false,
    "balances": false,
    "collection": false,
    "money_waiting": false,
    "consents": false,
    "segments": false,
    "goals": false,
    "granular_permissions": false,
    "booking_page": false,
    "business_card": false,
    "qr_codes": false,
    "site_widget": false,
    "retention": false,
    "remove_built_with": false,
    "payment_links": false,
    "instant_reply": false,
    "auto_reassign": false,
    "dashboards": false,
    "goals_per_rep": false,
    "booking_team_pages": false,
    "lead_distribution": false,
    "campaign_costs": false,
    "punch_cards": false,
    "meta_leads": false,
    "meeting_reminders": false,
    "signatures": false,
    "sms": false,
    "review_requests": false,
    "public_page": false,
    "money_waiting_actions": false,
    "recurring_billing": false,
    "prefill_links": false,
    "daily_digest": false,
    "quote_reminders": false,
    "validation_rules": false,
    "computed_fields": false,
    "branches": false,
    "automation_flows": false
  },
  "limits": {
    "max_products": 0,
    "max_price_lists": 0,
    "max_quote_templates": 0,
    "max_booking_pages": 0,
    "max_booking_pages_per_user": 0,
    "max_segments": 0,
    "max_qr_codes": 0,
    "max_pdf_per_month": 0,
    "max_customer_emails_per_month": 0,
    "max_customer_emails_per_day": 0,
    "max_custom_reports": 0,
    "max_custom_objects": 0,
    "max_teams": 0,
    "max_whatsapp_numbers": 0,
    "view_seats_per_paid_seat": 0,
    "max_site_widgets": 0,
    "max_business_cards_per_user": 0,
    "max_booking_team_pages": 0,
    "ai_credits_per_month": 0,
    "ai_credits_per_user_per_month": 0,
    "max_signatures_per_month": 0,
    "max_sms_per_month": 0,
    "max_quotes_per_month": 0
  }
}
$json$::jsonb
$$;
revoke all on function app.plan_key_defaults() from public, anon, authenticated;

-- ----------------------------------------------------------------------------
-- The run's chain, and the notices of a stopped chain
-- ----------------------------------------------------------------------------
alter table public.automation_runs add column if not exists chain jsonb;
alter table public.automation_runs drop constraint if exists automation_runs_chain_shape;
alter table public.automation_runs add constraint automation_runs_chain_shape
  check (chain is null or (jsonb_typeof(chain) = 'array' and jsonb_array_length(chain) between 1 and 4)) not valid;

-- one notice per rule and business day (owner (582) ב); ids and the day only
create table if not exists app.automation_chain_notices (
  organization_id uuid not null references public.organizations (id) on delete cascade,
  automation_id   uuid not null,
  day             date not null,
  created_at      timestamptz not null default now(),
  primary key (organization_id, automation_id, day),
  foreign key (organization_id, automation_id) references public.automations (organization_id, id) on delete cascade
);
create index if not exists automation_chain_notices_automation_idx on app.automation_chain_notices (organization_id, automation_id);
alter table app.automation_chain_notices enable row level security;
revoke all on app.automation_chain_notices from public, anon, authenticated, service_role;

-- a chain kept in a transaction-local setting: a JSON array of rule ids (uuid text), else [] (never raises)
create or replace function app.automation_chain_read(p_setting text) returns jsonb
language plpgsql stable
set search_path = ''
as $$
declare
  v_text text := current_setting(p_setting, true);
  v_chain jsonb;
begin
  if v_text is null or v_text = '' then
    return '[]'::jsonb;
  end if;
  begin
    v_chain := v_text::jsonb;
  exception when others then
    return '[]'::jsonb;
  end;
  if jsonb_typeof(v_chain) <> 'array' then
    return '[]'::jsonb;
  end if;
  return coalesce((select jsonb_agg(e) from jsonb_array_elements(v_chain) e
                    where jsonb_typeof(e) = 'string' and e #>> '{}' ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'),
                  '[]'::jsonb);
end;
$$;
revoke all on function app.automation_chain_read(text) from public, anon, authenticated, service_role;

-- the step types that need the plan key automation_flows (run_automation here; AUT-10's wait and branch markers)
create or replace function app.automation_flow_step_types() returns text[]
language sql immutable
set search_path = ''
as $$
  select array['run_automation', 'wait', 'wait_else', 'wait_end', 'branch_if', 'branch_elif', 'branch_else', 'branch_end']::text[]
$$;
revoke all on function app.automation_flow_step_types() from public, anon, service_role;
grant execute on function app.automation_flow_step_types() to authenticated;

create or replace function app.automation_uses_flow(p_actions jsonb) returns boolean
language sql immutable
set search_path = ''
as $$
  select jsonb_typeof(p_actions) = 'array'
     and exists (select 1 from jsonb_array_elements(p_actions) a
                  where jsonb_typeof(a) = 'object' and a ->> 'type' = any (app.automation_flow_step_types()))
$$;
revoke all on function app.automation_uses_flow(jsonb) from public, anon, service_role;
grant execute on function app.automation_uses_flow(jsonb) to authenticated;

-- A chain that stops (owner (582) ב): the would-be run is logged 'skipped' with the reason under its run key (none for the
-- explicit step: its own step carries the error), and the active owners and admins hear once per rule and business day.
-- The reason is the engine's code 'automation chain too deep' (591 ב: a rule already in the chain is skipped silently).
create or replace function app.automation_chain_stop(p_auto public.automations, p_entity_id uuid, p_run_key text,
                                                      p_chain jsonb, p_reason text) returns void
language plpgsql security definer
set search_path = ''
as $$
declare
  v_day date;
begin
  if p_run_key is not null then
    insert into public.automation_runs (organization_id, automation_id, entity_type, entity_id, run_key, status, steps, chain)
    values (p_auto.organization_id, p_auto.id, p_auto.entity_type, p_entity_id, p_run_key, 'skipped',
            jsonb_build_array(jsonb_build_object('action', null, 'status', 'error', 'error', p_reason)),
            case when jsonb_array_length(p_chain) between 1 and 3 then p_chain || to_jsonb(p_auto.id::text) end)
    on conflict (automation_id, run_key) do nothing;
  end if;
  v_day := (now() at time zone coalesce(
             (select nullif(o.timezone, '') from public.organizations o where o.id = p_auto.organization_id), 'Asia/Jerusalem'))::date;
  insert into app.automation_chain_notices (organization_id, automation_id, day)
  values (p_auto.organization_id, p_auto.id, v_day)
  on conflict do nothing;
  if found then
    insert into public.notifications (organization_id, user_id, type, title, body, entity_type, entity_id)
    select p_auto.organization_id, m.user_id, 'system', left('אוטומציה נעצרה: ' || p_auto.name, 200),
           'שרשרת האוטומציות הגיעה ל-3 אוטומציות זו אחר זו, וזה המקסימום, ולכן היא נעצרה. אפשר לראות את ההרצה ביומן של האוטומציה.',
           'automation', p_auto.id
      from public.memberships m
     where m.organization_id = p_auto.organization_id and m.status = 'active' and m.role in ('owner', 'admin');
  end if;
end;
$$;
revoke all on function app.automation_chain_stop(public.automations, uuid, text, jsonb, text) from public, anon, authenticated, service_role;

-- ----------------------------------------------------------------------------
-- Events an automation's step wrote (0039's body plus the chain)
-- ----------------------------------------------------------------------------
create or replace function app.outbox_skip_internal() returns trigger
language plpgsql
set search_path = ''
as $$
declare
  v_chain jsonb;
begin
  if coalesce(new.payload ->> 'origin', '') = 'automation' then
    -- AUT-12: a step of a running automation (its chain is set by app.execute_automation): stamped, and left for the queue
    -- while the business has automation_flows; any other automation event is handled at once, as before
    v_chain := app.automation_chain_read('app.automation_chain');
    if jsonb_array_length(v_chain) between 1 and 3 and jsonb_typeof(new.payload) = 'object'
       and app.org_has_feature(new.organization_id, 'automation_flows') then
      new.payload := new.payload || jsonb_build_object('chain', v_chain);
      return new;
    end if;
  end if;
  if coalesce(new.payload ->> 'origin', '') in ('automation', 'import') then
    new.processed_at := coalesce(new.processed_at, now());
  end if;
  return new;
end;
$$;
revoke all on function app.outbox_skip_internal() from public, anon, authenticated;

-- ----------------------------------------------------------------------------
-- The explicit step: run another rule of the same business and record type
-- ----------------------------------------------------------------------------
create or replace function app.automation_run_other(p_auto public.automations, p_step jsonb, p_entity_id uuid) returns jsonb
language plpgsql security definer
set search_path = ''
as $$
declare
  v_target public.automations%rowtype;
  v_chain jsonb := app.automation_chain_read('app.automation_chain');
  v_prev_parent text := current_setting('app.automation_chain_parent', true);
  v_status text;
  v_refused text;
begin
  if jsonb_array_length(v_chain) = 0 then
    v_chain := jsonb_build_array(p_auto.id::text);
  end if;
  if coalesce(p_step ->> 'automation_id', '') ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then
    select * into v_target from public.automations a
     where a.organization_id = p_auto.organization_id and a.id = (p_step ->> 'automation_id')::uuid;
  end if;
  if v_target.id is null or v_target.entity_type <> p_auto.entity_type then
    return jsonb_build_object('action', 'run_automation', 'status', 'error', 'error', 'the automation to run no longer exists');
  end if;
  if not app.org_has_feature(p_auto.organization_id, 'automation_flows') then
    return jsonb_build_object('action', 'run_automation', 'status', 'error', 'error', 'advanced automations are not in the plan');
  end if;
  if not v_target.is_active then
    return jsonb_build_object('action', 'run_automation', 'status', 'error', 'error', 'the automation to run is off');
  end if;
  -- AUT-04 / LNK-05: the target's trigger must be in the plan, as for any of its runs
  if not app.automation_trigger_flags_ok(p_auto.organization_id, v_target.trigger_type) then
    return jsonb_build_object('action', 'run_automation', 'status', 'error', 'error', 'the automation to run is not in the plan');
  end if;
  -- a button rule runs only while a person pressed (or tested): never from a run without a session
  if v_target.trigger_type = 'manual' and auth.uid() is null then
    return jsonb_build_object('action', 'run_automation', 'status', 'error', 'error', 'a button automation runs only from a button');
  end if;
  -- (591) ב: a rule already in the chain is not run again; no notice
  if v_chain ? v_target.id::text then
    return jsonb_build_object('action', 'run_automation', 'status', 'ok', 'warning', 'the automation to run is already in this chain');
  end if;
  -- (582) ב: past depth 3 the step stops; the owners hear (about this rule, whose log shows it); not a failed step
  if jsonb_array_length(v_chain) >= 3 then
    perform app.automation_chain_stop(p_auto, p_entity_id, null, v_chain, 'automation chain too deep');
    return jsonb_build_object('action', 'run_automation', 'status', 'ok', 'warning', 'automation chain too deep');
  end if;
  perform set_config('app.automation_chain_parent', v_chain::text, true);
  v_refused := current_setting('app.automation_wait_refused', true);
  perform set_config('app.automation_wait_refused', '', true);
  v_status := app.execute_automation(v_target, p_entity_id, 'chain:' || gen_random_uuid());
  perform set_config('app.automation_chain_parent', coalesce(v_prev_parent, ''), true);
  -- AUT-10: the chained run stopped at a wait (a run a person started never waits): the step says so; the mark stays on
  -- for the press that started it
  if current_setting('app.automation_wait_refused', true) = 'on' then
    return jsonb_build_object('action', 'run_automation', 'status', 'ok', 'warning', 'the automation to run stopped at a wait');
  end if;
  perform set_config('app.automation_wait_refused', coalesce(v_refused, ''), true);
  return case
    when v_status is null then
      jsonb_build_object('action', 'run_automation', 'status', 'ok', 'warning', 'the automation to run did not run: its conditions do not hold')
    when v_status = 'skipped' then
      jsonb_build_object('action', 'run_automation', 'status', 'error', 'error', 'the automation to run was skipped')
    when v_status in ('failed', 'partial') then
      jsonb_build_object('action', 'run_automation', 'status', 'ok', 'warning', 'the automation to run had steps that failed')
    else jsonb_build_object('action', 'run_automation', 'status', 'ok')
  end;
end;
$$;
revoke all on function app.automation_run_other(public.automations, jsonb, uuid) from public, anon, authenticated, service_role;

-- ----------------------------------------------------------------------------
-- The step runner (AUT-10 redefines it): the rule's steps in order; plain steps in batches through
-- app.run_automation_actions (unchanged), the explicit step by itself. Answers {steps, waiting}.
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
-- app.execute_automation: 020735's body with the chain, the plan key of flow steps, the step runner, and every setting it
-- changes put back afterwards
-- ----------------------------------------------------------------------------
create or replace function app.execute_automation(
  p_auto public.automations, p_entity_id uuid, p_run_key text, p_check_conditions boolean default true
) returns text
language plpgsql security definer
set search_path = ''
as $$
declare
  v_record jsonb := app.automation_record(p_auto.entity_type, p_auto.organization_id, p_entity_id);
  v_run uuid;
  v_steps jsonb;
  v_status text;
  v_ok integer;
  v_total integer;
  v_slot integer;
  v_labelled boolean;
  -- AUT-07: the monthly run quota (a manual run is not counted)
  v_counted boolean := p_run_key not like 'manual:%';
  v_month date;
  v_limit numeric;
  v_runs integer;
  v_quota app.automation_run_months%rowtype;
  v_title text;
  -- AUT-12: the chain this run continues, and its own
  v_parent jsonb := app.automation_chain_read('app.automation_chain_parent');
  v_chain jsonb;
  v_result jsonb;
  v_prev_running text;
  v_prev_chain text;
  v_prev_parent text;
  v_prev_run text;
  v_prev_rule uuid;
begin
  if v_record is null or (v_record ->> 'deleted_at') is not null then
    return null;
  end if;
  if p_check_conditions and not app.automation_conditions_match(v_record, p_auto.conditions) then
    return null;
  end if;

  -- AUT-12: a rule already in the chain never runs again, silently (591 ב), and a chain of 3 stops (582 ב); the callers
  -- judge both first, kept here too
  if v_parent ? p_auto.id::text then
    return null;
  end if;
  if jsonb_array_length(v_parent) >= 3 then
    perform app.automation_chain_stop(p_auto, p_entity_id, p_run_key, v_parent, 'automation chain too deep');
    return 'skipped';
  end if;

  -- AUT-12 (583) ב: a rule with a flow step (run_automation, a wait or a branch) runs only while the plan has the key
  if app.automation_uses_flow(p_auto.actions) and not app.org_has_feature(p_auto.organization_id, 'automation_flows') then
    insert into public.automation_runs (organization_id, automation_id, entity_type, entity_id, run_key, status, steps)
    values (p_auto.organization_id, p_auto.id, p_auto.entity_type, p_entity_id, p_run_key, 'skipped',
            jsonb_build_array(jsonb_build_object('action', null, 'status', 'error', 'error', 'advanced automations are not in the plan')))
    on conflict (automation_id, run_key) do nothing;
    return 'skipped';
  end if;

  -- loop guard: at most 20 runs of one rule on one record a day
  -- AUT-12: a run stopped by the chain's depth never ran and does not count
  if (select count(*) from public.automation_runs r
       where r.automation_id = p_auto.id and r.entity_id = p_entity_id and r.created_at > now() - interval '1 day'
         and not (r.status = 'skipped' and coalesce(r.steps -> 0 ->> 'error', '') = 'automation chain too deep')) >= 20 then
    insert into public.automation_runs (organization_id, automation_id, entity_type, entity_id, run_key, status, steps)
    values (p_auto.organization_id, p_auto.id, p_auto.entity_type, p_entity_id, p_run_key, 'skipped',
            jsonb_build_array(jsonb_build_object('action', null, 'status', 'error', 'error', 'daily limit for this record reached')))
    on conflict (automation_id, run_key) do nothing;
    return 'skipped';
  end if;

  -- AUT-07: this month's counter of the business, taken FOR UPDATE before deciding, so the check and the count below are
  -- one decision under one lock (held to the end of the transaction); at 110% of the limit the run is skipped and logged
  -- a plan without a limit neither locks nor counts (runs of the business are not serialised for nothing)
  if v_counted then
    v_limit := app.org_limit(p_auto.organization_id, 'max_automation_runs_per_month');
    v_counted := v_limit is not null;
  end if;
  if v_counted then
    v_month := app.automation_run_month(p_auto.organization_id);
    insert into app.automation_run_months (organization_id, month) values (p_auto.organization_id, v_month)
    on conflict (organization_id, month) do nothing;
    select * into v_quota from app.automation_run_months
     where organization_id = p_auto.organization_id and month = v_month for update;
    if v_quota.runs >= floor(v_limit * 1.1) then
      insert into public.automation_runs (organization_id, automation_id, entity_type, entity_id, run_key, status, steps)
      values (p_auto.organization_id, p_auto.id, p_auto.entity_type, p_entity_id, p_run_key, 'skipped',
              jsonb_build_array(jsonb_build_object('action', null, 'status', 'error',
                'error', 'the monthly automation runs of the plan are used up')))
      on conflict (automation_id, run_key) do nothing;
      return 'skipped';
    end if;
  end if;

  v_chain := v_parent || to_jsonb(p_auto.id::text);
  insert into public.automation_runs (organization_id, automation_id, entity_type, entity_id, run_key, status, chain)
  values (p_auto.organization_id, p_auto.id, p_auto.entity_type, p_entity_id, p_run_key, 'success', v_chain)
  on conflict (automation_id, run_key) do nothing
  returning id into v_run;
  if v_run is null then
    return null; -- this occasion already ran
  end if;

  -- AUT-12: the settings of an outer run (the explicit step runs this one inside its own) are put back afterwards
  v_prev_running := current_setting('app.automation_running', true);
  v_prev_chain := current_setting('app.automation_chain', true);
  v_prev_parent := current_setting('app.automation_chain_parent', true);
  v_prev_run := current_setting('app.automation_run_id', true);
  perform set_config('app.automation_running', 'on', true);
  perform set_config('app.automation_chain', v_chain::text, true);
  perform set_config('app.automation_chain_parent', '', true);
  perform set_config('app.automation_run_id', v_run::text, true);
  -- PRM-01: the audit log names the rule behind the inserts and updates its actions make (a delete
  -- gets no audit name). The running rule is kept in app.automation_rule_runs (no client grants), in
  -- this transaction's slot, stamped with this transaction, never in a setting a client session could
  -- set itself. The slot is never waited for: when another open transaction holds it, no label.
  -- AUT-12: an outer run of this transaction holds the slot already; its rule is put back afterwards.
  v_slot := (txid_current() % 65536)::integer;
  perform 1 from app.automation_rule_runs where slot = v_slot for update skip locked;
  v_labelled := found;
  if v_labelled then
    select case when r.txid = txid_current() then r.rule_id end into v_prev_rule
      from app.automation_rule_runs r where r.slot = v_slot;
    update app.automation_rule_runs
       set txid = txid_current(), organization_id = p_auto.organization_id, rule_id = p_auto.id
     where slot = v_slot;
  end if;
  v_result := app.automation_run_steps(p_auto, p_entity_id, v_run);
  v_steps := coalesce(v_result -> 'steps', '[]'::jsonb);
  if v_labelled then
    update app.automation_rule_runs set rule_id = v_prev_rule where slot = v_slot and txid = txid_current();
  end if;
  perform set_config('app.automation_running', coalesce(nullif(v_prev_running, ''), 'off'), true);
  perform set_config('app.automation_chain', coalesce(v_prev_chain, ''), true);
  perform set_config('app.automation_chain_parent', coalesce(v_prev_parent, ''), true);
  perform set_config('app.automation_run_id', coalesce(v_prev_run, ''), true);

  select count(*) filter (where s ->> 'status' = 'ok'), count(*) into v_ok, v_total from jsonb_array_elements(v_steps) s;
  v_status := case when coalesce((v_result ->> 'waiting')::boolean, false) then 'waiting'
                   when v_ok = v_total then 'success' when v_ok = 0 then 'failed' else 'partial' end;
  update public.automation_runs set status = v_status, steps = v_steps where id = v_run;

  -- AUT-07: a run that executed at least one step counts; the owners hear once at 80% and once at 100% of the month's limit
  if v_counted and v_total > 0 then
    update app.automation_run_months set runs = runs + 1
     where organization_id = p_auto.organization_id and month = v_month
    returning runs into v_runs;
    if v_limit > 0 then
      v_title := null;
      if v_runs >= v_limit and v_quota.warned_100_at is null then
        update app.automation_run_months set warned_100_at = now(), warned_80_at = coalesce(warned_80_at, now())
         where organization_id = p_auto.organization_id and month = v_month and warned_100_at is null;
        if found then
          v_title := 'האוטומציות הגיעו למכסת ההרצות החודשית';
        end if;
      elsif v_runs >= ceil(v_limit * 0.8) and v_quota.warned_80_at is null then
        update app.automation_run_months set warned_80_at = now()
         where organization_id = p_auto.organization_id and month = v_month and warned_80_at is null;
        if found then
          v_title := 'האוטומציות הגיעו ל-80% ממכסת ההרצות החודשית';
        end if;
      end if;
      if v_title is not null then
        insert into public.notifications (organization_id, user_id, type, title, body)
        select p_auto.organization_id, m.user_id, 'system', v_title,
               'בוצעו ' || v_runs || ' מתוך ' || v_limit || ' הרצות החודש. אחרי עוד 10% האוטומציות ייעצרו עד תחילת החודש הבא או עד הגדלת החבילה. קליטת פניות לא נעצרת.'
          from public.memberships m
         where m.organization_id = p_auto.organization_id and m.role = 'owner' and m.status = 'active';
      end if;
    end if;
  end if;
  return v_status;
end;
$$;

revoke all on function app.execute_automation(public.automations, uuid, text, boolean) from public, anon, authenticated;

-- ----------------------------------------------------------------------------
-- app.process_outbox: 021352's body; a chained event runs the matching rules (AUT-12)
-- ----------------------------------------------------------------------------
create or replace function app.process_outbox(p_limit integer default 500)
 returns integer
 language plpgsql
 security definer
 set search_path to ''
as $function$
declare
  v_event public.outbox_events%rowtype;
  v_auto public.automations%rowtype;
  v_record jsonb;
  v_count integer := 0;
  -- AUT-12: the chain of an event an automation's step wrote (null for any other event)
  v_origin text;
  v_chain jsonb;
begin
  for v_event in
    select * from public.outbox_events e
     where e.processed_at is null
       -- tried earlier in this run (same transaction): wait for the next run
       and (e.last_attempt_at is null or e.last_attempt_at < now())
     order by e.id limit p_limit for update skip locked
  loop
    begin
      v_origin := coalesce(v_event.payload ->> 'origin', '');
      v_chain := case when v_origin = 'automation' and jsonb_typeof(v_event.payload -> 'chain') = 'array'
                           and jsonb_array_length(v_event.payload -> 'chain') between 1 and 3
                      then v_event.payload -> 'chain' end;
      if (v_origin not in ('automation', 'import')
          or (v_chain is not null and app.org_has_feature(v_event.organization_id, 'automation_flows')))
         and app.org_writable(v_event.organization_id) then
        for v_auto in
          select * from public.automations a
           where a.organization_id = v_event.organization_id and a.is_active and a.entity_type = v_event.entity_type
             and a.trigger_type in ('created', 'field_changed', 'task_completed', 'deal_won', 'deal_lost', 'payment_received',
                                   'payment_confirmed', 'quote_viewed', 'quote_accepted', 'quote_declined', 'quote_expired',
                                   'document_recorded', 'meeting_scheduled', 'meeting_cancelled', 'meeting_no_show',
                                   'form_submitted', 'payment_link_failed', 'payment_link_abandoned',
                                   'document_issued', 'document_paid', 'credit_invoice_issued')
             -- AUT-04: a rule whose trigger belongs to a module runs only while the plan has it; LNK-05: every flag it
             -- needs (app.automation_trigger_flags; one flag for every earlier type, so the same answer for them)
             and app.automation_trigger_flags_ok(a.organization_id, a.trigger_type)
        loop
          v_record := app.automation_record(v_event.entity_type, v_event.organization_id, v_event.entity_id);
          if v_record is not null and app.automation_event_matches(v_auto, v_event, v_record) then
            if v_chain is null then
              perform app.execute_automation(v_auto, v_event.entity_id, 'event:' || v_event.id);
            elsif (v_record ->> 'deleted_at') is not null or not app.automation_conditions_match(v_record, v_auto.conditions) then
              null; -- would not run: nothing to log, as for any event
            elsif v_chain ? v_auto.id::text then
              null; -- AUT-12 (591) ב: an automation's change never starts that same automation again: silent, as before
            elsif jsonb_array_length(v_chain) >= 3 then
              -- AUT-12 (581) א: depth 3 at most
              perform app.automation_chain_stop(v_auto, v_event.entity_id, 'event:' || v_event.id, v_chain, 'automation chain too deep');
            else
              perform set_config('app.automation_chain_parent', v_chain::text, true);
              perform app.execute_automation(v_auto, v_event.entity_id, 'event:' || v_event.id);
              perform set_config('app.automation_chain_parent', '', true);
            end if;
          end if;
        end loop;
      end if;
      update public.outbox_events set processed_at = now(), attempts = attempts + 1, last_attempt_at = now() where id = v_event.id;
    exception when others then
      update public.outbox_events
         set attempts = attempts + 1, last_error = left(sqlerrm, 500), last_attempt_at = now(),
             processed_at = case when attempts + 1 >= 5 then now() end
       where id = v_event.id;
    end;
    v_count := v_count + 1;
  end loop;
  return v_count;
end;
$function$;
revoke all on function app.process_outbox(integer) from public, anon, authenticated;

-- ----------------------------------------------------------------------------
-- AUT-06: no retry is planned for a run of the explicit step, nor for a rule holding a wait or a branch (020755's body)
-- ----------------------------------------------------------------------------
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

-- ----------------------------------------------------------------------------
-- AUT-06: a retry runs the failed steps through the step runner, with the run's own chain (020805's body)
-- ----------------------------------------------------------------------------
create or replace function app.retry_automation_run(p_run uuid) returns text
language plpgsql security definer
set search_path = ''
as $$
declare
  v_run public.automation_runs%rowtype;
  v_auto public.automations%rowtype;
  v_record jsonb;
  v_failed integer[];
  v_actions jsonb;
  v_new jsonb;
  v_steps jsonb;
  v_i integer;
  v_j integer := 0;
  v_ok integer;
  v_total integer;
  v_status text;
  v_slot integer;
  v_labelled boolean;
  v_all integer;
begin
  select * into v_run from public.automation_runs r
   where r.id = p_run and r.next_retry_at is not null and r.next_retry_at <= now()
   for update skip locked;
  if not found then
    return null;
  end if;
  select * into v_auto from public.automations a where a.organization_id = v_run.organization_id and a.id = v_run.automation_id;
  -- the reasons to stop trying; the owner, 21 October 2026 (6): a read-only or closed business's retries are cancelled
  if not app.org_writable(v_run.organization_id) then
    update public.automation_runs set next_retry_at = null, retry_note = 'org_closed' where id = v_run.id;
    return 'ended';
  end if;
  -- AUT-04 review: a rule whose trigger needs a plan flag the business no longer has is not tried again
  if v_auto.id is not null and not app.automation_trigger_flags_ok(v_run.organization_id, v_auto.trigger_type) then
    update public.automation_runs set next_retry_at = null, retry_note = 'feature_off' where id = v_run.id;
    return 'ended';
  end if;
  if v_auto.id is not null and not v_auto.is_active then
    update public.automation_runs set next_retry_at = null, retry_note = 'rule_off' where id = v_run.id;
    return 'ended';
  end if;
  if v_auto.id is null or v_auto.updated_at > v_run.created_at then
    update public.automation_runs set next_retry_at = null, retry_note = 'rule_changed' where id = v_run.id;
    return 'ended';
  end if;
  v_record := app.automation_record(v_run.entity_type, v_run.organization_id, v_run.entity_id);
  if v_record is null or (v_record ->> 'deleted_at') is not null then
    update public.automation_runs set next_retry_at = null, retry_note = 'record_gone' where id = v_run.id;
    return 'ended';
  end if;
  if not app.automation_conditions_match(v_record, v_auto.conditions) then
    update public.automation_runs set next_retry_at = null, retry_note = 'conditions' where id = v_run.id;
    return 'ended';
  end if;
  if not app.automation_event_still_holds(v_auto.trigger_type, v_auto.trigger_config, v_run.entity_type, v_run.organization_id,
                                          v_run.entity_id, v_record, v_run.event_facts) then
    update public.automation_runs set next_retry_at = null, retry_note = 'event_changed' where id = v_run.id;
    return 'ended';
  end if;

  -- the owner, 21 October 2026 (3): the failed step and every step after it that did not run, never one that worked. The
  -- engine runs every step and records each (it continues past a failure), so this is every position of the rule's
  -- actions whose step is not 'ok': failed, or missing from the log (never ran). The rule is unchanged since the run, so
  -- its actions line up with the steps by position.
  select coalesce(array_agg(a.ord order by a.ord), '{}') into v_failed
    from jsonb_array_elements(v_auto.actions) with ordinality a(action, ord)
   where coalesce(v_run.steps -> (a.ord::integer - 1) ->> 'status', '') <> 'ok';
  if cardinality(v_failed) = 0 then
    update public.automation_runs set next_retry_at = null where id = v_run.id;
    return 'ended';
  end if;
  select coalesce(jsonb_agg(v_auto.actions -> (i - 1) order by i), '[]'::jsonb) into v_actions from unnest(v_failed) i;
  v_all := jsonb_array_length(v_auto.actions);
  v_auto.actions := v_actions;

  perform set_config('app.automation_running', 'on', true);
  -- AUT-12: the retried steps' changes carry the run's own chain (a run logged before AUT-12 has none: its rule alone)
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
  v_new := coalesce(app.automation_run_steps(v_auto, v_run.entity_id, v_run.id) -> 'steps', '[]'::jsonb);
  if v_labelled then
    update app.automation_rule_runs set rule_id = null where slot = v_slot and txid = txid_current();
  end if;
  perform set_config('app.automation_running', 'off', true);
  perform set_config('app.automation_chain', '', true);
  perform set_config('app.automation_run_id', '', true);

  -- each retried step takes its new result, marked with the attempt; a step that worked keeps its old entry
  v_steps := '[]'::jsonb;
  for v_i in 1 .. v_all loop
    if v_i = any (v_failed) then
      v_steps := v_steps || jsonb_build_array((v_new -> v_j) || jsonb_build_object('attempt', v_run.retry_count + 2));
      v_j := v_j + 1;
    else
      v_steps := v_steps || jsonb_build_array(v_run.steps -> (v_i - 1));
    end if;
  end loop;
  select count(*) filter (where s ->> 'status' = 'ok'), count(*) into v_ok, v_total from jsonb_array_elements(v_steps) s;
  v_status := case when v_ok = v_total then 'success' when v_ok = 0 then 'failed' else 'partial' end;
  update public.automation_runs
     set steps = v_steps, status = v_status, retry_count = v_run.retry_count + 1,
         next_retry_at = case when v_status = 'success' then null
                              else now() + app.automation_retry_delay(v_run.retry_count + 1) end
   where id = v_run.id;
  return v_status;
end;
$$;
revoke all on function app.retry_automation_run(uuid) from public, anon, authenticated, service_role;

-- ----------------------------------------------------------------------------
-- public.run_manual_automation: 021000's body; a run skipped for the plan key answers detail 'feature'
-- ----------------------------------------------------------------------------
create or replace function public.run_manual_automation(p_org uuid, p_automation uuid, p_record uuid) returns jsonb
language plpgsql security definer
set search_path = ''
as $$
declare
  v_auto public.automations%rowtype;
  v_key text := 'button:' || gen_random_uuid();
  v_status text;
  v_error text;
begin
  select * into v_auto from public.automations a
   where a.organization_id = p_org and a.id = p_automation and a.is_active and a.trigger_type = 'manual';
  if not found or app.manual_automation_record(p_org, v_auto.entity_type, p_record) is null then
    return jsonb_build_object('ok', false, 'reason', 'not_found');
  end if;
  perform set_config('app.automation_wait_refused', '', true);
  v_status := app.execute_automation(v_auto, p_record, v_key);
  if v_status is null then
    return jsonb_build_object('ok', false, 'reason', 'conditions');
  end if;
  if v_status = 'skipped' then
    select r.steps -> 0 ->> 'error' into v_error from public.automation_runs r
     where r.automation_id = v_auto.id and r.run_key = v_key;
    return jsonb_build_object('ok', false, 'reason', 'limit',
      'detail', case when v_error = 'the monthly automation runs of the plan are used up' then 'quota'
                     when v_error = 'advanced automations are not in the plan' then 'feature'
                     else 'daily' end);
  end if;
  -- AUT-10: a rule it chained stopped at a wait (a press never waits): the answer carries the warning
  if current_setting('app.automation_wait_refused', true) = 'on' then
    return jsonb_build_object('ok', true, 'status', v_status, 'warning', 'wait');
  end if;
  return jsonb_build_object('ok', true, 'status', v_status);
end;
$$;
revoke all on function public.run_manual_automation(uuid, uuid, uuid) from public, anon, service_role;
grant execute on function public.run_manual_automation(uuid, uuid, uuid) to authenticated;

-- ----------------------------------------------------------------------------
-- A person's save: a flow step needs the plan key; a run_automation step names an existing rule of the same business and
-- record type, never the rule itself (AUT-10 adds the shape of waits and branches)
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
  if tg_op = 'UPDATE' and new.actions is not distinct from old.actions then
    return new;
  end if;
  if not app.automation_uses_flow(new.actions) then
    return new;
  end if;
  if not app.org_has_feature(new.organization_id, 'automation_flows') then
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
    end if;
  end loop;
  return new;
end;
$$;
revoke all on function app.automations_flow_check() from public, anon, service_role;
grant execute on function app.automations_flow_check() to authenticated;

create or replace trigger automations_flow_check before insert or update of actions on public.automations
  for each row execute function app.automations_flow_check();
