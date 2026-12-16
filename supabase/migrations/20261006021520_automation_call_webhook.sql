-- =============================================================================
-- AUT-09: an automation step that calls one of the business's outgoing webhooks (signed, retried, logged)
-- =============================================================================
-- Owner's answer (779) א, 16 December 2026: the step sends to ONE of the business's EXISTING outgoing webhook destinations
-- (public.webhooks, API-04) under exactly API-04's rules: https only, public addresses only, port 443 or 8443, the HMAC
-- signature with the destination's secret, retries after 5m, 30m, 2h, 6h, 16h, switched off after 24 hours of failures,
-- the delivery log. No free address per step (a free URL would open the SSRF review in a second place).
--
-- The step: {type: 'call_webhook', webhook_id: <uuid>} on any rule (lead, contact, company, deal, task).
--   Shape: app.automation_call_webhook_shape_ok, judged for every writer by app.automation_actions_ok (021483's body plus
--   one line).
--   Meaning (trigger automations_call_webhook_check, definer, a person's write of the steps, conditions, trigger or switch;
--   outsider guard first: a session that may not manage the business's automations is left to RLS): a NEW step, or one more
--   copy of a step than the rule already held, is saved only by an owner or an admin (app.is_admin, hint
--   automation:webhook_admin: the step sends data out, as managing destinations is the owners' and admins'), only with plan
--   key api_access (hint feature:api_access), and only naming a LIVE destination of the rule's own business (hint
--   automation:webhook). On a rule holding the step only an owner or an admin changes trigger_type, trigger_config or
--   conditions, switches it on, or changes its steps in any way other than taking webhook steps out (every other step's JSON
--   and its place in the flow unchanged: app.automation_actions_only_webhook_removed); hint automation:webhook_admin. A PRM-01
--   manage_automations grantee may still rename the rule, switch it off, or remove webhook steps, so a grantee can never make
--   a held step fire more often. A step the rule already held is not judged again, so a rule stays saveable after its
--   destination was switched off or deleted (the run then fails the step). A version restore
--   (public.automation_version_restore sets app.automation_version_restored) whose result holds a webhook step is an owner's
--   or an admin's (else hint automation:webhook_admin: a restore could switch the step back to an older, wider trigger or
--   conditions); an admin's restore brings the version's steps back only to a live destination of the business with
--   api_access, otherwise the whole restore is refused (hint automation:webhook_restore), never a quiet copy without it.
-- When a run reaches it (app.run_automation_actions, 021362's body plus one branch, so every runner, waits, branches, a
--   button, AUT-06's retry and a wait's resume reach it): app.automation_call_webhook (definer, no grants) refuses, by
--   raising so the step is logged as failed and AUT-06 retries it, a destination that is gone or switched off, a business
--   that cannot write (app.org_writable) or a plan without api_access. A rule can loop with its receiver (the receiver
--   writes back through the API, a new event runs the rule again), so under one transaction advisory lock per rule and
--   record, taken with pg_try_advisory_xact_lock (busy = the step fails, 'another call of this rule for this record is in
--   progress', and AUT-06 retries it; a button's or a test run, never retried, ends with ', try again'): an untried queued
--   automation.step delivery of the same rule, record and destination that no worker holds (the fan-out's own coalescing condition: no sending lease, its job queued or failed) makes the
--   step ok with the warning 'a call to this destination is already waiting' (nothing queued); 10 deliveries of the rule for
--   the record in the last hour (every destination; index webhook_deliveries_automation_record_idx) make the step ok with
--   the warning 'too many calls for this record' (nothing queued, no failed run and no retry: the cap breaks the loop), and
--   the active owners and admins get one system notice naming the rule per rule and business day
--   (app.automation_webhook_cap_notices). Accepted: a call the guard suppressed is not sent again if the delivery it waited
--   on is later cancelled (dropped by the cap, destination switched off). Else it queues ONE delivery to that destination
--   only, through API-04's own app.webhook_enqueue (one public.webhook_deliveries line and one OPS-04 webhook.deliver job,
--   payload {delivery_id} only), with event type 'automation.step', the rule's record type and id, source 'automation', and
--   the rule's and the run's ids (the run named by app.automation_run_id, the engine's own setting; a run of another rule
--   or business = refused). It does not pass through app.webhook_events and the fan-out, so no other subscriber gets it and
--   the destination's event list is not read (the step names the destination itself). The 10,000 cap (owner (654) ב) is
--   kept: the drain trims only after a fan-out turn queued deliveries, so the step itself probes the destination on its
--   first call in a transaction and then every 500th (a transaction-local count per destination, a JSON map in the one
--   setting app.webhook_step_probe) and runs the pass's own app.webhook_backlog_trim for the business when the probe finds
--   the cap passed. The delivery is sent by the existing worker: the claim re-checks the destination (live), the business
--   (writable, api_access) and the stored secret, as for every event.
-- The body: {id, type: 'automation.step', created_at, organization_id, data: {object, id, source: 'automation',
--   automation_id, run_id}}: ids and codes only (data.source rules of owner (650) א / (657) ב: an automation's change).
-- public.webhook_deliveries gains automation_id and run_id (composite FKs to the rule and the run, on delete set null of the
--   column, full indexes; read by owners/admins like the other columns). public.webhook_delivery_claim (pinned in test
--   456) answers them and cancels an automation.step delivery whose rule or run was removed since (code automation_gone).
-- The constraints event_known, record_shape and source_shape are re-added NOT VALID with the new event, plus
--   webhook_deliveries_automation_shape; 021521 validates them.
-- Redefined: app.run_automation_actions (021362), app.automation_actions_ok (021483), public.webhook_delivery_claim
-- (021456). New: app.automation_call_webhook_shape_ok, app.automation_call_webhook, app.automations_call_webhook_check
-- (trigger automations_call_webhook_check), app.automation_actions_only_webhook_removed, table
-- app.automation_webhook_cap_notices. Not changed: app.webhook_enqueue, app.webhook_fanout, app.webhook_fanout_event,
-- app.webhook_drain, app.webhook_backlog_trim, public.webhook_delivery_record and every other pinned helper of test 456.
-- No statement starts with drop; no row is removed or rewritten. Safe to run twice.

-- ----------------------------------------------------------------------------
-- The delivery line names the rule and the run of an automation step
-- ----------------------------------------------------------------------------
alter table public.webhook_deliveries add column if not exists automation_id uuid;
alter table public.webhook_deliveries add column if not exists run_id uuid;

do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'webhook_deliveries_automation_fk'
                    and conrelid = 'public.webhook_deliveries'::regclass) then
    alter table public.webhook_deliveries add constraint webhook_deliveries_automation_fk
      foreign key (organization_id, automation_id) references public.automations (organization_id, id)
      on delete set null (automation_id) not valid;
  end if;
  if not exists (select 1 from pg_constraint where conname = 'webhook_deliveries_run_fk'
                    and conrelid = 'public.webhook_deliveries'::regclass) then
    alter table public.webhook_deliveries add constraint webhook_deliveries_run_fk
      foreign key (organization_id, run_id) references public.automation_runs (organization_id, id)
      on delete set null (run_id) not valid;
  end if;
end;
$$;
-- the rule's foreign key (test 130), and the step's hourly cap per rule and record (newest first)
create index if not exists webhook_deliveries_automation_record_idx
  on public.webhook_deliveries (organization_id, automation_id, record_id, created_at);

-- the hourly cap's notice: one per rule and business day, ids and the day only (schema app, no grants, RLS on)
create table if not exists app.automation_webhook_cap_notices (
  organization_id uuid not null references public.organizations (id) on delete cascade,
  automation_id   uuid not null,
  day             date not null,
  created_at      timestamptz not null default now(),
  primary key (organization_id, automation_id, day),
  foreign key (organization_id, automation_id) references public.automations (organization_id, id) on delete cascade
);
alter table app.automation_webhook_cap_notices enable row level security;
revoke all on app.automation_webhook_cap_notices from public, anon, authenticated, service_role;
create index if not exists webhook_deliveries_run_idx on public.webhook_deliveries (organization_id, run_id);

grant select (automation_id, run_id) on public.webhook_deliveries to authenticated;

comment on column public.webhook_deliveries.automation_id is
  'AUT-09: the rule whose call_webhook step queued the delivery (event automation.step only; cleared if the rule is removed)';
comment on column public.webhook_deliveries.run_id is
  'AUT-09: the automation run that queued the delivery (event automation.step only; cleared if the run is removed)';

-- the closed lists, with the step's event (not one a destination subscribes to: app.webhook_event_types() is unchanged)
alter table public.webhook_deliveries drop constraint if exists webhook_deliveries_event_known;
alter table public.webhook_deliveries add constraint webhook_deliveries_event_known check (
  event_type in ('lead.created', 'lead.updated', 'lead.deleted', 'contact.created', 'contact.updated', 'contact.deleted',
                 'company.created', 'company.updated', 'company.deleted', 'deal.created', 'deal.updated', 'deal.deleted',
                 'deal.won', 'task.created', 'task.updated', 'task.deleted', 'webhook.test', 'automation.step')) not valid;
alter table public.webhook_deliveries drop constraint if exists webhook_deliveries_record_shape;
alter table public.webhook_deliveries add constraint webhook_deliveries_record_shape check (
  (event_type = 'webhook.test' and record_type is null and record_id is null)
  or (event_type = 'automation.step' and record_type in ('lead', 'contact', 'company', 'deal', 'task') and record_id is not null)
  or (event_type not in ('webhook.test', 'automation.step') and record_type = split_part(event_type, '.', 1)
      and record_id is not null)) not valid;
alter table public.webhook_deliveries drop constraint if exists webhook_deliveries_source_shape;
alter table public.webhook_deliveries add constraint webhook_deliveries_source_shape check (
  (event_type = 'webhook.test' and source is null and api_key_id is null)
  or (event_type = 'automation.step' and source = 'automation' and api_key_id is null)
  or (event_type not in ('webhook.test', 'automation.step') and source in ('user', 'automation', 'api', 'system')
      and (api_key_id is null or source = 'api'))) not valid;
-- the rule and run ids only on a step's line (cleared by their foreign keys if the rule or the run is removed)
alter table public.webhook_deliveries drop constraint if exists webhook_deliveries_automation_shape;
alter table public.webhook_deliveries add constraint webhook_deliveries_automation_shape check (
  event_type = 'automation.step' or (automation_id is null and run_id is null)) not valid;

-- ----------------------------------------------------------------------------
-- The step's shape (pure; every writer, through app.automation_actions_ok)
-- ----------------------------------------------------------------------------
create or replace function app.automation_call_webhook_shape_ok(p_step jsonb) returns boolean
language sql immutable
set search_path = ''
as $$
  select coalesce(
    jsonb_typeof(p_step) = 'object'
    and p_step ->> 'type' = 'call_webhook'
    and (select bool_and(k in ('type', 'webhook_id')) from jsonb_object_keys(p_step) k)
    and jsonb_typeof(p_step -> 'webhook_id') = 'string'
    and (p_step ->> 'webhook_id') ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$',
    false)
$$;
revoke all on function app.automation_call_webhook_shape_ok(jsonb) from public, anon, authenticated, service_role;

-- 021483's body plus: every call_webhook item has the step's shape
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
    -- AUT-09: a webhook step of the closed shape only
    when exists (select 1 from jsonb_array_elements(p_actions) a
                  where jsonb_typeof(a) = 'object' and a ->> 'type' = 'call_webhook'
                    and not app.automation_call_webhook_shape_ok(a)) then false
    else jsonb_array_length(p_actions) <= 10
         or exists (select 1 from jsonb_array_elements(p_actions) a
                     where a ->> 'type' in ('wait', 'wait_else', 'wait_end', 'branch_if', 'branch_elif', 'branch_else', 'branch_end'))
  end
$function$;

-- ----------------------------------------------------------------------------
-- Saving a rule: who may add the step, the plan and the destination (a person's write)
-- ----------------------------------------------------------------------------
-- pure: the new steps are the old ones with only call_webhook steps taken out (every other step's JSON and order, so its
-- place in the flow, unchanged); a greedy walk is exact for a subsequence
create or replace function app.automation_actions_only_webhook_removed(p_old jsonb, p_new jsonb) returns boolean
language plpgsql immutable
set search_path = ''
as $$
declare
  v_i integer := 0;
  v_j integer := 0;
  v_n_old integer;
  v_n_new integer;
begin
  if jsonb_typeof(p_old) is distinct from 'array' or jsonb_typeof(p_new) is distinct from 'array' then
    return false;
  end if;
  v_n_old := jsonb_array_length(p_old);
  v_n_new := jsonb_array_length(p_new);
  while v_i < v_n_old loop
    if v_j < v_n_new and p_old -> v_i = p_new -> v_j then
      v_j := v_j + 1;
    elsif (p_old -> v_i) ->> 'type' is distinct from 'call_webhook' then
      return false;
    end if;
    v_i := v_i + 1;
  end loop;
  return v_j = v_n_new;
end;
$$;
revoke all on function app.automation_actions_only_webhook_removed(jsonb, jsonb) from public, anon, authenticated, service_role;

create or replace function app.automations_call_webhook_check() returns trigger
language plpgsql security definer
set search_path = ''
as $$
declare
  v_step jsonb;
  v_admin boolean;
  v_new integer;
  v_old integer;
  v_restored text := current_setting('app.automation_version_restored', true);
  v_version app.automation_versions%rowtype;
  v_restoring boolean := false;
begin
  -- server writes pass; outsider guard: a session that may not write the rule is left to RLS (42501), learning nothing
  if auth.uid() is null or not coalesce(app.can_manage_automations(new.organization_id), false) then
    return new;
  end if;
  -- a rule with no webhook step (also one whose last webhook step this write removes) is not judged here
  if jsonb_typeof(new.actions) is distinct from 'array'
     or not exists (select 1 from jsonb_array_elements(new.actions) a where a ->> 'type' = 'call_webhook') then
    return new;
  end if;
  v_admin := coalesce(app.is_admin(new.organization_id), false);
  -- a version restore (public.automation_version_restore sets the setting; the caller's own rights) whose result holds a
  -- webhook step is an owner's or an admin's: a restore could otherwise switch the step's trigger or conditions back to an
  -- older, wider version. A forged setting can therefore only make a write fail, never let one through.
  if tg_op = 'UPDATE' and v_restored ~ '^[0-9]{1,9}$' then
    if not v_admin then
      raise exception 'only owners and admins restore a version of a rule with a webhook step' using errcode = 'P0001',
        hint = 'automation:webhook_admin';
    end if;
    select * into v_version from app.automation_versions v
     where v.organization_id = new.organization_id and v.automation_id = new.id and v.version_no = v_restored::integer;
    v_restoring := v_version.id is not null and new.actions = v_version.actions;
  end if;
  -- the step sends data out each time the rule runs: on a rule holding it only an owner or an admin changes when and how
  -- often it runs or what runs around it (a PRM-01 grantee would otherwise make a held step fire far more often, or put
  -- other steps before it); a grantee may still rename the rule, switch it off, or take webhook steps out
  if tg_op = 'UPDATE' and not v_admin then
    if new.trigger_type is distinct from old.trigger_type
       or coalesce(new.trigger_config, '{}'::jsonb) is distinct from coalesce(old.trigger_config, '{}'::jsonb) then
      raise exception 'only owners and admins change the trigger of a rule with a webhook step' using errcode = 'P0001',
        hint = 'automation:webhook_admin';
    end if;
    if coalesce(new.conditions, '[]'::jsonb) is distinct from coalesce(old.conditions, '[]'::jsonb) then
      raise exception 'only owners and admins change the conditions of a rule with a webhook step' using errcode = 'P0001',
        hint = 'automation:webhook_admin';
    end if;
    if new.is_active and not coalesce(old.is_active, false) then
      raise exception 'only owners and admins switch on a rule with a webhook step' using errcode = 'P0001',
        hint = 'automation:webhook_admin';
    end if;
    if new.actions is distinct from old.actions
       and not app.automation_actions_only_webhook_removed(old.actions, new.actions) then
      raise exception 'only owners and admins change the steps of a rule with a webhook step' using errcode = 'P0001',
        hint = 'automation:webhook_admin';
    end if;
  end if;
  for v_step in select distinct a from jsonb_array_elements(new.actions) a where a ->> 'type' = 'call_webhook' loop
    -- a step of another shape is refused by the table's check (app.automation_actions_ok)
    continue when not app.automation_call_webhook_shape_ok(v_step);
    -- copies of this step: a step the rule already held, as many times as it held it, is not judged again (a destination
    -- switched off or deleted since keeps the rule editable; the run fails the step)
    select count(*) into v_new from jsonb_array_elements(new.actions) a where a = v_step;
    v_old := 0;
    if tg_op = 'UPDATE' and jsonb_typeof(old.actions) = 'array' then
      select count(*) into v_old from jsonb_array_elements(old.actions) a where a = v_step;
    end if;
    continue when v_new <= v_old;
    if v_restoring and v_new <= (select count(*) from jsonb_array_elements(v_version.actions) a where a = v_step) then
      -- a step an admin's restore brings back: only to a live destination of the business (the restore's own hint)
      if not exists (select 1 from public.webhooks w
                      where w.organization_id = new.organization_id and w.id = (v_step ->> 'webhook_id')::uuid
                        and w.is_active) then
        raise exception 'the restored version sends to a webhook destination that is gone or switched off' using
          errcode = 'P0001', hint = 'automation:webhook_restore';
      end if;
      if not coalesce(app.org_has_feature(new.organization_id, 'api_access'), false) then
        raise exception 'outgoing webhooks are not in the plan' using errcode = 'P0001', hint = 'feature:api_access';
      end if;
      continue;
    end if;
    -- the step sends data out: added (or a copy added) only by an owner or an admin (managing destinations is theirs)
    if not v_admin then
      raise exception 'only owners and admins add a webhook step' using errcode = 'P0001', hint = 'automation:webhook_admin';
    end if;
    if not coalesce(app.org_has_feature(new.organization_id, 'api_access'), false) then
      raise exception 'outgoing webhooks are not in the plan' using errcode = 'P0001', hint = 'feature:api_access';
    end if;
    if not exists (select 1 from public.webhooks w
                    where w.organization_id = new.organization_id and w.id = (v_step ->> 'webhook_id')::uuid
                      and w.is_active) then
      raise exception 'the webhook step names no live destination of the business' using errcode = 'P0001',
        hint = 'automation:webhook';
    end if;
  end loop;
  return new;
end;
$$;
revoke all on function app.automations_call_webhook_check() from public, anon, authenticated, service_role;

create or replace trigger automations_call_webhook_check
  before insert or update of actions, trigger_type, trigger_config, conditions, is_active on public.automations
  for each row execute function app.automations_call_webhook_check();

-- ----------------------------------------------------------------------------
-- Running the step (definer, no grants; called only by app.run_automation_actions)
-- ----------------------------------------------------------------------------
create or replace function app.automation_call_webhook(p_auto public.automations, p_entity text, p_id uuid, p_webhook uuid)
returns text
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_org uuid := p_auto.organization_id;
  v_run_text text := current_setting('app.automation_run_id', true);
  v_run uuid;
  v_hook public.webhooks;
  v_delivery uuid;
  v_probe_text text;
  v_probe jsonb := '{}'::jsonb;
  v_calls integer;
  v_day date;
begin
  if p_entity is null or p_entity not in ('lead', 'contact', 'company', 'deal', 'task') or p_id is null then
    raise exception 'the record no longer exists';
  end if;
  -- the engine's run (set only by the run, its retry and a wait's resume), of this rule and business
  if v_run_text ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then
    select r.id into v_run from public.automation_runs r
     where r.organization_id = v_org and r.id = v_run_text::uuid and r.automation_id = p_auto.id;
  end if;
  if v_run is null then
    raise exception 'the webhook step runs only inside an automation run';
  end if;
  if p_webhook is null then
    raise exception 'the webhook destination was deleted';
  end if;
  -- no lock of our own: the delivery's foreign key takes the destination's row KEY SHARE when it is inserted
  select * into v_hook from public.webhooks w where w.organization_id = v_org and w.id = p_webhook;
  if v_hook.id is null then
    raise exception 'the webhook destination was deleted';
  end if;
  if not v_hook.is_active then
    raise exception 'the webhook destination is switched off';
  end if;
  if not coalesce(app.org_writable(v_org), false) then
    raise exception 'the business cannot send webhooks now';
  end if;
  if not coalesce(app.org_has_feature(v_org, 'api_access'), false) then
    raise exception 'outgoing webhooks are not in the plan';
  end if;
  -- a rule and its receiver can feed each other (the receiver writes back through the API, a new event runs the rule
  -- again): the guard and the cap below are judged under one lock per rule and record, so two runs side by side agree.
  -- Never waited for: a busy lock fails the step and AUT-06 tries it again later
  if not pg_try_advisory_xact_lock(hashtextextended('aut09:' || p_auto.id::text || ':' || p_id::text, 0)) then
    -- a button's run (and an admin's test run) is never retried by AUT-06: its text promises no retry
    if exists (select 1 from public.automation_runs r
                where r.organization_id = v_org and r.id = v_run
                  and (r.run_key like 'button:%' or r.run_key like 'manual:%')) then
      raise exception 'another call of this rule for this record is in progress, try again';
    end if;
    raise exception 'another call of this rule for this record is in progress';
  end if;
  -- a call of this rule for this record to this destination still waits, untried and held by no worker (the fan-out's own
  -- coalescing condition): it will carry the record's latest state, so nothing more is queued
  if exists (select 1 from public.webhook_deliveries d join app.jobs j on j.id = d.job_id
              where d.organization_id = v_org and d.webhook_id = v_hook.id and d.record_id = p_id
                and d.event_type = 'automation.step' and d.status = 'queued' and d.attempts = 0
                and d.automation_id = p_auto.id
                and d.sending_lease is null and j.status in ('queued', 'failed')) then
    return 'a call to this destination is already waiting';
  end if;
  -- at most 10 calls an hour per rule and record (every destination): over it the step queues nothing and ends ok with a
  -- warning (no failed run and no retry: the cap breaks a loop), and the active owners and admins hear once per rule and
  -- business day
  if (select count(*) from (select 1 from public.webhook_deliveries d
                             where d.organization_id = v_org and d.automation_id = p_auto.id and d.record_id = p_id
                               and d.created_at > now() - interval '1 hour'
                             limit 10) x) >= 10 then
    begin
      -- the business day in its zone (a zone that cannot be read: Israel's); inside the block, so a notice never fails the step
      begin
        v_day := (now() at time zone coalesce(
                   (select nullif(o.timezone, '') from public.organizations o where o.id = v_org), 'Asia/Jerusalem'))::date;
      exception when invalid_parameter_value then
        v_day := (now() at time zone 'Asia/Jerusalem')::date;
      end;
      insert into app.automation_webhook_cap_notices (organization_id, automation_id, day)
      values (v_org, p_auto.id, v_day)
      on conflict do nothing;
      if found then
        insert into public.notifications (organization_id, user_id, type, title, body, entity_type, entity_id)
        select v_org, m.user_id, 'system', 'אוטומציה נעצרה זמנית: יותר מדי קריאות ל-webhook לאותה רשומה',
               left('האוטומציה "' || p_auto.name || '" שלחה 10 קריאות ל-webhook על אותה רשומה בשעה האחרונה, ולכן קריאות נוספות'
                    || ' לא נשלחו. כדאי לבדוק שהמערכת שמקבלת את הקריאות לא מעדכנת את הרשומה בחזרה.', 1000),
               'automation', p_auto.id
          from public.memberships m
         where m.organization_id = v_org and m.status = 'active' and m.role in ('owner', 'admin');
      end if;
    exception
      when deadlock_detected or serialization_failure or lock_not_available then
        raise;
      when others then
        raise warning 'webhook step cap notice not sent (%): %', p_auto.id, sqlstate;
    end;
    return 'too many calls for this record';
  end if;
  -- one delivery to this destination only, through API-04's own queueing (the line and its webhook.deliver job)
  v_delivery := app.webhook_enqueue(v_org, v_hook.id, 'automation.step', p_entity, p_id, now(), 'automation', null);
  update public.webhook_deliveries d set automation_id = p_auto.id, run_id = v_run
   where d.organization_id = v_org and d.id = v_delivery;
  -- owner (654) ב: the cap of waiting deliveries a destination. The drain trims only after a fan-out turn queued some, so a
  -- step's deliveries are judged here, cheaply: one bounded probe on the first call to a destination in a transaction and
  -- then every 500th (a transaction-local count per destination, one setting holding a small JSON map), and the pass's own
  -- trim when the probe finds the cap passed
  v_probe_text := current_setting('app.webhook_step_probe', true);
  if v_probe_text is not null and v_probe_text <> '' and pg_input_is_valid(v_probe_text, 'jsonb') then
    v_probe := v_probe_text::jsonb;
    if jsonb_typeof(v_probe) is distinct from 'object' then
      v_probe := '{}'::jsonb;
    end if;
  end if;
  v_calls := case when coalesce(v_probe ->> v_hook.id::text, '') ~ '^[0-9]{1,9}$'
                  then (v_probe ->> v_hook.id::text)::integer else 0 end;
  perform set_config('app.webhook_step_probe',
                     jsonb_set(v_probe, array[v_hook.id::text], to_jsonb(v_calls + 1))::text, true);
  if v_calls % 500 = 0
     and exists (select 1 from public.webhook_deliveries d
                  where d.webhook_id = v_hook.id and d.status = 'queued'
                  order by d.created_at desc, d.id desc offset app.webhook_pending_max() limit 1) then
    perform app.webhook_backlog_trim(v_org);
  end if;
  return null;
end;
$$;
revoke all on function app.automation_call_webhook(public.automations, text, uuid, uuid) from public, anon, authenticated, service_role;

-- ----------------------------------------------------------------------------
-- The engine: 021362's body plus the call_webhook branch
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION app.run_automation_actions(p_auto automations, p_entity text, p_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_org uuid := p_auto.organization_id;
  v_table text := app.automation_table(p_entity);
  v_record jsonb;
  v_action jsonb;
  v_type text;
  v_steps jsonb := '[]'::jsonb;
  v_name text;
  v_title text;
  v_user uuid;
  v_id uuid;
  v_due timestamptz;
  v_task_type text;
  v_count integer;
  v_kind public.lead_status_kind;
  v_reason text;
  v_warning text;
  v_warning_name text;
  v_kept uuid;
  v_zone text;
  v_local timestamp;
  -- CAP-08: a distribution rule that names one person
  v_rule_user uuid;
  -- CAP-08 review: the team the route chose (a rule's team or the step's) and the owner before the step
  v_route_team uuid;
  v_prev_owner uuid;
  v_set_owner uuid;
  -- AUT-01: the field a set_field step writes
  v_field text;
  v_key text;
  v_value jsonb;
  v_def uuid;
  v_field_type text;
  v_options jsonb;
  v_read_only boolean;
  v_unique boolean;
  -- AUT-01 part B: a relative date
  v_relative boolean;
  v_date date;
  -- AUT-02: a create_deal step
  v_pipeline uuid;
  v_stage uuid;
  v_amount bigint;
  v_contact uuid;
  v_company uuid;
  v_hint text;
  v_note_lead uuid;
  v_note_deal uuid;
  -- DEAL-08 follow-up: a create_deal step that follows its source deal
  v_source public.deals;
  v_line public.deal_lines;
  v_skipped integer;
  v_claims text;
  v_claim_sub text;
  -- AUT-02 (rest): a create_quote step
  v_template public.quote_templates;
  v_tline public.quote_template_lines;
  v_day date;
  v_mode boolean;
  v_rate integer;
  v_list uuid;
  v_contact_list uuid;
  v_contact_co uuid;
  v_price bigint;
  v_p_price bigint;
  v_p_incl boolean;
  v_p_kind text;
  v_tier_price bigint;
  v_tier_bp integer;
  v_tier_incl boolean;
  v_source_kind text;
  v_list_used uuid;
  v_pos integer;
  -- AUT-02 follow-up: every warning of a create_quote step (the first is also 'warning')
  v_warnings text[];
begin
  for v_action in select * from jsonb_array_elements(p_auto.actions) loop
    v_type := v_action ->> 'type';
    v_record := app.automation_record(p_entity, v_org, p_id);
    v_name := app.automation_display_name(v_record);
    v_warning_name := null;
    begin
      if v_record is null then
        raise exception 'the record no longer exists';
      end if;

      if v_type = 'create_task' then
        v_title := left(replace(coalesce(nullif(btrim(v_action ->> 'title'), ''), 'משימה'), '{{name}}', v_name), 300);
        v_due := null;
        v_warning := null;
        -- HEB-03: due in N business days (0..60), at the current local time of day
        if v_action ? 'due_in_business_days' then
          if jsonb_typeof(v_action -> 'due_in_business_days') = 'number'
             and (v_action ->> 'due_in_business_days')::numeric between 0 and 60
             and (v_action ->> 'due_in_business_days')::numeric = trunc((v_action ->> 'due_in_business_days')::numeric) then
            select app.intake_zone(o.timezone) into v_zone from public.organizations o where o.id = v_org;
            v_zone := coalesce(v_zone, 'Asia/Jerusalem');
            v_local := now() at time zone v_zone;
            v_due := (app.add_business_days(v_org, v_local::date, (v_action ->> 'due_in_business_days')::numeric::int) + v_local::time)
                     at time zone v_zone;
          else
            v_warning := 'the business-day offset is invalid';
          end if;
        end if;
        if v_due is null and (v_action ? 'due_in_minutes' or v_action ? 'due_in_days') then
          v_due := now()
            + make_interval(mins => coalesce((v_action ->> 'due_in_minutes')::int, 0))
            + make_interval(days => coalesce((v_action ->> 'due_in_days')::int, 0));
        end if;
        v_user := case when v_action ->> 'assign' = 'user'
                       then app.automation_member(v_org, (v_action ->> 'user_id')::uuid)
                       else app.automation_member(v_org, (v_record ->> 'owner_id')::uuid) end;
        v_task_type := case when v_action ->> 'task_type' in ('todo', 'call', 'meeting', 'follow_up')
                            then v_action ->> 'task_type' else 'todo' end;
        insert into public.tasks (organization_id, title, task_type, due_at, owner_id, lead_id, contact_id, company_id, deal_id)
        values (
          v_org, v_title, v_task_type, v_due, v_user,
          case when p_entity = 'lead' then p_id when p_entity = 'task' then (v_record ->> 'lead_id')::uuid end,
          case when p_entity = 'contact' then p_id when p_entity in ('task', 'deal') then (v_record ->> 'contact_id')::uuid end,
          case when p_entity = 'company' then p_id when p_entity = 'task' then (v_record ->> 'company_id')::uuid end,
          case when p_entity = 'deal' then p_id when p_entity = 'task' then (v_record ->> 'deal_id')::uuid end);

      elsif v_type = 'notify' then
        v_title := left(replace(coalesce(nullif(btrim(v_action ->> 'title'), ''), 'עדכון מאוטומציה'), '{{name}}', v_name), 200);
        if v_action ->> 'to' = 'admins' then
          insert into public.notifications (organization_id, user_id, type, title, entity_type, entity_id)
          select v_org, m.user_id, 'automation', v_title, p_entity, p_id
            from public.memberships m
           where m.organization_id = v_org and m.status = 'active' and m.role in ('owner', 'admin');
          get diagnostics v_count = row_count;
        else
          v_user := case when v_action ->> 'to' = 'user'
                         then app.automation_member(v_org, (v_action ->> 'user_id')::uuid)
                         else app.automation_member(v_org, (v_record ->> 'owner_id')::uuid) end;
          v_count := 0;
          if v_user is not null then
            insert into public.notifications (organization_id, user_id, type, title, entity_type, entity_id)
            values (v_org, v_user, 'automation', v_title, p_entity, p_id);
            v_count := 1;
          end if;
        end if;
        if v_count = 0 then
          raise exception 'nobody to notify';
        end if;

      elsif v_type = 'assign_owner' then
        v_warning := null;
        if v_action ->> 'mode' = 'round_robin' then
          if (v_action ->> 'team_id') is not null and not exists (
            select 1 from public.teams t where t.organization_id = v_org and t.id = (v_action ->> 'team_id')::uuid) then
            raise exception 'the team no longer exists';
          end if;
          v_rule_user := null;
          if p_entity = 'lead' then
            -- CAP-08: the rules (source, requested product, language, list field; a team or one
            -- person), then the pick
            select p.owner_id, p.rule_user, p.team_id into v_user, v_rule_user, v_route_team
              from app.lead_distribution_route(v_org, (v_action ->> 'team_id')::uuid, now(),
                                               app.lead_routing_context(v_org, p_id), '{}'::uuid[]) p;
          else
            v_user := app.next_lead_owner(v_org, (v_action ->> 'team_id')::uuid);
          end if;
          if v_rule_user is not null then
            -- a rule's person: the HEB-08 rule of a fixed person, as the "assign to a person" step
            -- the lead's team: the rule's person's by app.default_team()'s rule, else as it is
            v_id := app.member_default_team(v_org, v_rule_user);
            v_prev_owner := (v_record ->> 'owner_id')::uuid;
            v_set_owner := app.assign_lead_owner_auto(v_org, p_id, v_rule_user, coalesce(v_id, (v_record ->> 'team_id')::uuid));
            if v_set_owner is null then
              v_kept := null;
              select l.owner_id into v_kept from public.leads l where l.organization_id = v_org and l.id = p_id;
              if v_kept is not null then
                v_warning := 'the requested owner is away, the lead stays with its owner';
                v_warning_name := left(app.follow_person_name(v_kept), 200);
              else
                v_warning := 'the owner is away, the lead has no owner';
              end if;
            end if;
            -- set after the owner change (which applies default_team to the new owner, a deputy too),
            -- so the team is the person's whoever took the lead; only when the owner changed to the
            -- person or their deputy, or the lead had no owner before (review: a lead that stays with
            -- the owner it has keeps its team too)
            if v_id is not null
               and (v_prev_owner is null or (v_set_owner is not null and v_set_owner is distinct from v_prev_owner)) then
              update public.leads set team_id = v_id
               where organization_id = v_org and id = p_id and team_id is distinct from v_id;
            end if;
            v_user := null;
          elsif v_user is null then
            raise exception 'nobody is available';
          elsif p_entity = 'lead' then
            -- CAP-08 review: as intake does, the lead takes the team the route chose (a rule's team,
            -- else the step's), in the same statement as the owner, so default_team leaves it; no team
            -- chosen (the step names the whole business): the owner's default team, as before
            update public.leads
               set owner_id = v_user, team_id = coalesce(v_route_team, team_id)
             where organization_id = v_org and id = p_id;
            v_user := null;
          end if;
        else
          v_user := app.automation_member(v_org, (v_action ->> 'user_id')::uuid);
          if v_user is null then
            raise exception 'the user is not an active member';
          end if;
          -- HEB-08: a lead goes through the one rule for automatic assignment of a fixed
          -- person (present: them; away: their deputy; away with none: no owner, and back to
          -- them on their return)
          if p_entity = 'lead' then
            v_warning := null;
            if app.assign_lead_owner_auto(v_org, p_id, v_user, (v_record ->> 'team_id')::uuid) is null then
              -- the lead keeps the owner it has (owner, 14 October 2026): say who it stays with
              v_kept := null;
              select l.owner_id into v_kept from public.leads l where l.organization_id = v_org and l.id = p_id;
              if v_kept is not null then
                v_warning := 'the requested owner is away, the lead stays with its owner';
                v_warning_name := left(app.follow_person_name(v_kept), 200);
              else
                v_warning := 'the owner is away, the lead has no owner';
              end if;
            end if;
            -- assigned (or left unowned) above
            v_user := null;
          end if;
        end if;
        if v_user is not null then
          execute format('update public.%I set owner_id = $1 where organization_id = $2 and id = $3', v_table)
            using v_user, v_org, p_id;
        end if;

      elsif v_type = 'add_tag' then
        if p_entity = 'task' then
          raise exception 'tasks have no tags';
        end if;
        select t.id into v_id from public.tags t where t.organization_id = v_org and t.id = (v_action ->> 'tag_id')::uuid;
        if v_id is null then
          raise exception 'the tag no longer exists';
        end if;
        execute format(
          'update public.%I set tag_ids = case when $1 = any (tag_ids) then tag_ids else array_append(tag_ids, $1) end
            where organization_id = $2 and id = $3', v_table)
          using v_id, v_org, p_id;

      elsif v_type = 'set_lead_status' then
        if p_entity <> 'lead' then
          raise exception 'only for leads';
        end if;
        select s.id, s.kind into v_id, v_kind from public.lead_statuses s
         where s.organization_id = v_org and s.id = (v_action ->> 'status_id')::uuid and s.kind <> 'converted';
        if v_id is null then
          raise exception 'the status no longer exists';
        end if;
        v_warning := null;
        if v_kind = 'disqualified' then
          -- the reason is kept by id and read by name now, so a renamed reason still works;
          -- only an active reason of this organization counts (a hidden, deleted or foreign id does not)
          v_reason := null;
          -- absent, null, empty or blank: no reason was set (an old rule); anything else is looked up
          if nullif(btrim(v_action ->> 'reason_id'), '') is null then
            v_warning := 'no reason is set';
          else
            select r.name into v_reason from public.disqualify_reasons r
             where r.organization_id = v_org and r.is_active
               and r.id::text = (v_action ->> 'reason_id');
            if v_reason is null then
              v_warning := 'the reason no longer exists';
            end if;
          end if;
          -- status and reason in one update: leads_disqualify_reason keeps a reason a server write sets
          -- together with the move, and clears the old one when none is given
          if v_reason is not null then
            update public.leads set status_id = v_id, disqualify_reason = v_reason where organization_id = v_org and id = p_id;
          else
            update public.leads set status_id = v_id where organization_id = v_org and id = p_id;
          end if;
        else
          update public.leads set status_id = v_id where organization_id = v_org and id = p_id;
        end if;

      elsif v_type = 'move_deal_stage' then
        if p_entity <> 'deal' then
          raise exception 'only for deals';
        end if;
        select s.id into v_id from public.stages s
         where s.organization_id = v_org and s.id = (v_action ->> 'stage_id')::uuid
           and s.pipeline_id = (v_record ->> 'pipeline_id')::uuid;
        if v_id is null then
          raise exception 'the stage is not in this deal''s pipeline';
        end if;
        update public.deals set stage_id = v_id where organization_id = v_org and id = p_id;

      elsif v_type = 'set_field' then
        -- AUT-01: one field of the record: a custom field ("cf:<key>", any type, checked as a person's
        -- write is) or a built-in field (source_id on leads, contacts and deals; task_type on tasks; part B, owner
        -- 18 October 2026: preferred_channel and preferred_locale on leads and contacts, expected_close_date on deals;
        -- never a name or a phone: an automation does not rewrite identity).
        -- An absent or null value clears the field (task_type cannot be empty).
        -- Part B: a date field (expected_close_date, a date or datetime custom field) may take a relative date
        -- {"relative": {"days": 0..365, "unit": "calendar" | "business"}}, worked out when the step runs (an AUT-06 retry
        -- works it out again at its own time) from today in the business's zone (business days by app.add_business_days;
        -- 0 = today, or the next working day). An invalid one leaves the field as it is: the step is ok with a warning.
        v_warning := null;
        v_field := v_action ->> 'field';
        v_value := case when jsonb_typeof(v_action -> 'value') is distinct from 'null' then v_action -> 'value' end;
        v_relative := jsonb_typeof(v_value) = 'object' and v_value ? 'relative';
        if v_field like 'cf:%' then
          if p_entity not in ('lead', 'contact', 'company', 'deal') then
            raise exception 'the field does not fit this record';
          end if;
          v_key := substr(v_field, 4);
          v_def := null;
          select f.id, f.field_type, f.options, f.is_read_only, f.is_unique
            into v_def, v_field_type, v_options, v_read_only, v_unique
            from public.field_definitions f
           where f.organization_id = v_org and f.object_type = p_entity and f.key = v_key and f.is_active;
          if v_def is null then
            raise exception 'the field no longer exists';
          end if;
          -- part B: a relative date becomes the field's own value (a datetime keeps the current local time, to the minute)
          if v_relative then
            if v_field_type not in ('date', 'datetime') then
              raise exception 'the value does not fit the field';
            end if;
            v_date := app.automation_relative_date(v_org, v_value -> 'relative');
            if v_date is null then
              v_warning := 'the relative date is invalid';
            elsif v_field_type = 'date' then
              v_value := to_jsonb(to_char(v_date, 'YYYY-MM-DD'));
            else
              select app.intake_zone(o.timezone) into v_zone from public.organizations o where o.id = v_org;
              v_zone := coalesce(v_zone, 'Asia/Jerusalem');
              v_local := date_trunc('minute', now() at time zone v_zone);
              v_value := to_jsonb(to_char(((v_date + v_local::time) at time zone v_zone) at time zone 'UTC',
                                          'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'));
            end if;
          end if;
          if v_warning is null then
          if not app.custom_value_ok(v_field_type, v_options, v_value) then
            raise exception 'the value does not fit the field';
          end if;
          -- a "user" field holds a member of the record's organization (as app.check_custom_fields)
          if v_field_type = 'user' and v_value is not null and not exists (
            select 1 from public.memberships m
             where m.organization_id = v_org and m.user_id = (v_value #>> '{}')::uuid) then
            raise exception 'the value does not fit the field';
          end if;
          -- FLD-07: a filled read-only value stays (an empty one may be filled once)
          if v_read_only and not app.custom_value_empty(v_record -> 'custom_fields' -> v_key)
             and (v_record -> 'custom_fields' -> v_key) is distinct from v_value then
            raise exception 'the field is read-only';
          end if;
          -- FLD-07: a unique field is judged now, inside this step, as intake_submit does, so a taken
          -- value fails the step instead of the whole run at commit
          begin
            if v_unique then
              set constraints app.custom_unique_values_value immediate;
            end if;
            execute format(
              'update public.%I
                  set custom_fields = case when $1 is null then coalesce(custom_fields, ''{}''::jsonb) - $2
                                           else coalesce(custom_fields, ''{}''::jsonb) || jsonb_build_object($2, $1) end
                where organization_id = $3 and id = $4', v_table)
              using v_value, v_key, v_org, p_id;
            if v_unique then
              set constraints app.custom_unique_values_value deferred;
            end if;
          exception when unique_violation then
            -- (the rollback of this block restores the mode too; said again for clarity)
            set constraints app.custom_unique_values_value deferred;
            raise exception 'the value is already on another record';
          end;
          end if;
        elsif v_field = 'source_id' then
          if p_entity not in ('lead', 'contact', 'deal') then
            raise exception 'the field does not fit this record';
          end if;
          v_id := null;
          if v_value is not null then
            select s.id into v_id from public.lead_sources s
             where s.organization_id = v_org and s.id::text = (v_value #>> '{}') and s.is_active;
            if v_id is null then
              raise exception 'the source no longer exists';
            end if;
          end if;
          -- SEG-02 / DQL-04 (owner, 26 October 2026, answer 3): on a lead or a contact an automation only fills an empty
          -- first source (source, campaign and UTM all empty); otherwise the step is ok with a warning and nothing changes
          if (p_entity = 'lead' and exists (
                select 1 from public.leads l
                 where l.organization_id = v_org and l.id = p_id and not app.first_source_empty(l.source_id, l.campaign, l.utm)))
             or (p_entity = 'contact' and exists (
                select 1 from public.contacts c
                 where c.organization_id = v_org and c.id = p_id and not app.first_source_empty(c.source_id, c.campaign, c.utm))) then
            v_warning := 'the first source is already set';
          else
            execute format('update public.%I set source_id = $1 where organization_id = $2 and id = $3', v_table)
              using v_id, v_org, p_id;
          end if;
        elsif v_field = 'task_type' then
          if p_entity not in ('task') then
            raise exception 'the field does not fit this record';
          end if;
          if v_value is null or (v_value #>> '{}') not in ('todo', 'call', 'meeting', 'follow_up') then
            raise exception 'the value does not fit the field';
          end if;
          update public.tasks set task_type = (v_value #>> '{}') where organization_id = v_org and id = p_id;
        elsif v_field = 'preferred_channel' then
          if p_entity not in ('lead', 'contact') then
            raise exception 'the field does not fit this record';
          end if;
          -- the CON-10 list (contacts_preferred_channel_check, leads_preferred_channel_check; CONTACT_CHANNELS)
          if v_value is not null and (jsonb_typeof(v_value) <> 'string'
             or (v_value #>> '{}') <> all (array['phone', 'whatsapp', 'email', 'sms'])) then
            raise exception 'the value does not fit the field';
          end if;
          -- the source (owner, 26 October 2026): a record that has one keeps it (option ג: form stays form, manual stays
          -- manual); a new channel on a record with no source makes it 'form' (answer ב), so a later public form may replace
          -- it; writing the channel the record already has changes nothing; clearing clears it (app.preferred_channel_source
          -- leaves a server write's source as given, empties it with the channel). The right-hand side reads the old row.
          execute format(
            'update public.%I set preferred_channel = $1,'
            ' preferred_channel_source = case when $1 is not null and preferred_channel_source is null'
            ' and preferred_channel is distinct from $1 then ''form'' else preferred_channel_source end'
            ' where organization_id = $2 and id = $3', v_table)
            using v_value #>> '{}', v_org, p_id;
        elsif v_field = 'preferred_locale' then
          if p_entity not in ('lead', 'contact') then
            raise exception 'the field does not fit this record';
          end if;
          -- the CON-10 list (contacts_preferred_locale_check, leads_preferred_locale_check; CONTACT_LOCALES)
          if v_value is not null and (jsonb_typeof(v_value) <> 'string'
             or (v_value #>> '{}') <> all (array['he', 'ar', 'en', 'ru', 'am', 'fr', 'es'])) then
            raise exception 'the value does not fit the field';
          end if;
          execute format('update public.%I set preferred_locale = $1 where organization_id = $2 and id = $3', v_table)
            using v_value #>> '{}', v_org, p_id;
        elsif v_field = 'expected_close_date' then
          if p_entity not in ('deal') then
            raise exception 'the field does not fit this record';
          end if;
          v_date := null;
          if v_relative then
            v_date := app.automation_relative_date(v_org, v_value -> 'relative');
            if v_date is null then
              v_warning := 'the relative date is invalid';
            end if;
          elsif v_value is not null then
            if jsonb_typeof(v_value) <> 'string' or not app.custom_value_ok('date', '[]'::jsonb, v_value) then
              raise exception 'the value does not fit the field';
            end if;
            v_date := (v_value #>> '{}')::date;
          end if;
          if v_warning is null then
            update public.deals set expected_close_date = v_date where organization_id = v_org and id = p_id;
          end if;
        else
          raise exception 'the field does not fit this record';
        end if;

      elsif v_type = 'create_deal' then
        -- AUT-02: a new deal for the record's customer. A contact gives itself and its company, a company itself, a
        -- deal or a task its contact and company (a link to a record in the recycle bin is left out). A lead becomes
        -- a deal by conversion, not here. A deal made from a deal names it as the previous deal (DEAL-11).
        v_warning := null;
        if p_entity not in ('contact', 'company', 'deal', 'task') then
          raise exception 'a lead becomes a deal by conversion';
        end if;
        v_pipeline := null;
        v_stage := null;
        v_source := null;
        if p_entity = 'deal' then
          select d.* into v_source from public.deals d where d.organization_id = v_org and d.id = p_id;
        end if;
        -- DEAL-08 follow-up: "pipeline": "source" = the triggering deal's sales process, in its first open stage; when the
        -- trigger is not a deal, or that process is gone or has no open stage, the step's own pipeline_id rule below
        if v_action ->> 'pipeline' = 'source' and v_source.id is not null then
          select s.pipeline_id, s.id into v_pipeline, v_stage
            from public.stages s
            join public.pipelines p on p.organization_id = s.organization_id and p.id = s.pipeline_id
           where s.organization_id = v_org and s.pipeline_id = v_source.pipeline_id and s.kind = 'open' and p.deleted_at is null
           order by s.position, s.created_at, s.id
           limit 1;
        end if;
        if v_pipeline is null then
        select p.id into v_pipeline from public.pipelines p
         where p.organization_id = v_org and p.id::text = (v_action ->> 'pipeline_id') and p.deleted_at is null;
        if v_pipeline is null then
          raise exception 'the pipeline no longer exists';
        end if;
        v_stage := null;
        if nullif(btrim(v_action ->> 'stage_id'), '') is not null then
          select s.id into v_stage from public.stages s
           where s.organization_id = v_org and s.pipeline_id = v_pipeline and s.id::text = (v_action ->> 'stage_id')
             and s.kind = 'open';
          if v_stage is null then
            raise exception 'the stage is not an open stage of the pipeline';
          end if;
        else
          -- no stage chosen: the pipeline's first open stage
          select s.id into v_stage from public.stages s
           where s.organization_id = v_org and s.pipeline_id = v_pipeline and s.kind = 'open'
           order by s.position, s.created_at, s.id
           limit 1;
          if v_stage is null then
            raise exception 'the pipeline has no open stage';
          end if;
        end if;
        end if;
        -- the value in agorot: a whole number from 0 to 100,000,000,000 (a billion shekels); absent or null = empty
        v_amount := 0;
        if jsonb_typeof(v_action -> 'amount_agorot') is not null and jsonb_typeof(v_action -> 'amount_agorot') <> 'null' then
          if jsonb_typeof(v_action -> 'amount_agorot') <> 'number'
             or (v_action ->> 'amount_agorot')::numeric < 0
             or (v_action ->> 'amount_agorot')::numeric > 100000000000
             or (v_action ->> 'amount_agorot')::numeric <> trunc((v_action ->> 'amount_agorot')::numeric) then
            raise exception 'the amount is invalid';
          end if;
          v_amount := (v_action ->> 'amount_agorot')::numeric::bigint;
        end if;
        v_title := left(btrim(replace(coalesce(nullif(btrim(v_action ->> 'name'), ''), 'עסקה: {{name}}'), '{{name}}', v_name)), 200);
        if v_title = '' then
          v_title := 'עסקה';
        end if;
        if v_action ->> 'assign' = 'user' then
          v_user := app.automation_member(v_org, (v_action ->> 'user_id')::uuid);
          if v_user is null then
            raise exception 'the user is not an active member';
          end if;
        else
          v_user := app.automation_member(v_org, (v_record ->> 'owner_id')::uuid);
        end if;
        v_contact := case when p_entity = 'contact' then p_id
                          when p_entity in ('deal', 'task') then (v_record ->> 'contact_id')::uuid end;
        v_company := case when p_entity = 'company' then p_id else (v_record ->> 'company_id')::uuid end;
        if v_contact is not null and not exists (
          select 1 from public.contacts c where c.organization_id = v_org and c.id = v_contact and c.deleted_at is null) then
          v_contact := null;
        end if;
        if v_company is not null and not exists (
          select 1 from public.companies c where c.organization_id = v_org and c.id = v_company and c.deleted_at is null) then
          v_company := null;
        end if;
        -- DEAL-08 follow-up: "copy_from_source": true (deal triggers only) copies the source deal's recurring revenue. A
        -- recurring amount that followed the source's lines is left empty, so the copied lines fill it again (DLI-03);
        -- a typed one is copied as typed. The value follows the lines unless the step names an amount.
        if not (coalesce(v_action -> 'copy_from_source', 'false'::jsonb) = 'true'::jsonb and v_source.id is not null) then
          v_source := null;
        end if;
        begin
          insert into public.deals (organization_id, name, pipeline_id, stage_id, amount_agorot, owner_id, contact_id, company_id,
                                    previous_deal_id, billing_kind, recurring_amount_agorot, recurring_start_date, renewal_date)
          values (v_org, v_title, v_pipeline, v_stage, v_amount, v_user, v_contact, v_company,
                  case when p_entity = 'deal' then p_id end,
                  v_source.billing_kind,
                  case when v_source.billing_kind is not null and v_source.recurring_amount_auto is not true then v_source.recurring_amount_agorot end,
                  -- the next period: it starts on the source's renewal date and renews after the same term; never
                  -- the source's own renewal date, or a date rule on it would renew the copy again
                  case when v_source.billing_kind is not null then coalesce(v_source.renewal_date, v_source.recurring_start_date) end,
                  -- the term in whole months: the source's term rounded to the nearest month (15 days or more count as a
                  -- month), at least one, so a month end stays a month end (Postgres clamps the day)
                  case when v_source.billing_kind is not null and v_source.renewal_date > v_source.recurring_start_date
                       then (v_source.renewal_date + make_interval(months => greatest(1, (
                              extract(year from age(v_source.renewal_date::timestamp, v_source.recurring_start_date::timestamp)) * 12
                              + extract(month from age(v_source.renewal_date::timestamp, v_source.recurring_start_date::timestamp))
                              + case when extract(day from age(v_source.renewal_date::timestamp, v_source.recurring_start_date::timestamp)) >= 15
                                     then 1 else 0 end)::integer)))::date end)
          returning id into v_id;
        exception when sqlstate 'P0001' then
          get stacked diagnostics v_hint = pg_exception_hint;
          if v_hint = 'limit:max_records' then
            raise exception 'the plan record limit is reached';
          end if;
          raise;
        end;
        -- the source deal's lines, as they are (the deal_lines triggers judge each one; the run already marks its writes
        -- as an automation's, so nothing re-fires). A line the rules no longer let in (a product a person may not offer
        -- any more, a plan without products or discounts) is left out and the step says so; a line whose price list was
        -- removed keeps its price as a manual one.
        if v_source.id is not null then
          v_skipped := 0;
          -- the lines are copied as the server, the same whether the rule runs on its own or a person runs it now:
          -- with the person's session, deal_lines_check would skip every rule for a deal that person may not edit.
          -- The session is put back after the loop and on any error that leaves it.
          v_claims := current_setting('request.jwt.claims', true);
          v_claim_sub := current_setting('request.jwt.claim.sub', true);
          if v_claims is not null then
            perform set_config('request.jwt.claims', '', true);
          end if;
          if v_claim_sub is not null then
            perform set_config('request.jwt.claim.sub', '', true);
          end if;
          begin
          for v_line in
            select l.* from public.deal_lines l
             where l.organization_id = v_org and l.deal_id = v_source.id
             order by l.position, l.created_at, l.id
          loop
            begin
              insert into public.deal_lines (organization_id, deal_id, position, product_id, description, quantity, unit_price_agorot,
                                             discount_bp, discount_agorot, price_includes_vat, vat_exempt, price_source, price_list_id,
                                             billing, currency)
              values (v_org, v_id, v_line.position, v_line.product_id, v_line.description, v_line.quantity, v_line.unit_price_agorot,
                      v_line.discount_bp, v_line.discount_agorot, v_line.price_includes_vat, v_line.vat_exempt,
                      case when v_line.price_source = 'price_list' and v_line.price_list_id is null then 'manual' else v_line.price_source end,
                      v_line.price_list_id, v_line.billing, v_line.currency);
            exception when raise_exception or integrity_constraint_violation or insufficient_privilege then
              v_skipped := v_skipped + 1;
            end;
          end loop;
          exception when others then
            if v_claims is not null then
              perform set_config('request.jwt.claims', v_claims, true);
            end if;
            if v_claim_sub is not null then
              perform set_config('request.jwt.claim.sub', v_claim_sub, true);
            end if;
            raise;
          end;
          if v_claims is not null then
            perform set_config('request.jwt.claims', v_claims, true);
          end if;
          if v_claim_sub is not null then
            perform set_config('request.jwt.claim.sub', v_claim_sub, true);
          end if;
          if v_skipped > 0 then
            v_warning := 'some lines were not copied';
          end if;
        end if;

      elsif v_type = 'create_note' then
        -- AUT-02: a note on the record's timeline (a task's note goes on the records the task is linked to). It is
        -- an 'automation_note', not a person's 'note': it is not contact with the customer (last contact, response
        -- time, activation, lead score) and does not count as activity for a "no activity" rule.
        v_title := left(btrim(replace(coalesce(v_action ->> 'body', ''), '{{name}}', v_name)), 2000);
        if v_title = '' then
          raise exception 'the note is empty';
        end if;
        -- the records the note goes on: the record itself, or a task's links that are not in the recycle bin
        v_note_lead := case when p_entity = 'lead' then p_id when p_entity = 'task' then (v_record ->> 'lead_id')::uuid end;
        v_contact := case when p_entity = 'contact' then p_id when p_entity = 'task' then (v_record ->> 'contact_id')::uuid end;
        v_company := case when p_entity = 'company' then p_id when p_entity = 'task' then (v_record ->> 'company_id')::uuid end;
        v_note_deal := case when p_entity = 'deal' then p_id when p_entity = 'task' then (v_record ->> 'deal_id')::uuid end;
        if p_entity = 'task' then
          if v_note_lead is not null and not exists (
            select 1 from public.leads l where l.organization_id = v_org and l.id = v_note_lead and l.deleted_at is null) then
            v_note_lead := null;
          end if;
          if v_contact is not null and not exists (
            select 1 from public.contacts c where c.organization_id = v_org and c.id = v_contact and c.deleted_at is null) then
            v_contact := null;
          end if;
          if v_company is not null and not exists (
            select 1 from public.companies c where c.organization_id = v_org and c.id = v_company and c.deleted_at is null) then
            v_company := null;
          end if;
          if v_note_deal is not null and not exists (
            select 1 from public.deals d where d.organization_id = v_org and d.id = v_note_deal and d.deleted_at is null) then
            v_note_deal := null;
          end if;
          if num_nonnulls(v_note_lead, v_contact, v_company, v_note_deal) = 0 then
            raise exception 'the task is not linked to a record';
          end if;
        end if;
        -- written by the automation, not by a person: no author (the trigger activities_zz_automation_note clears it
        -- after touch_row, which would set the person who ran the rule by hand)
        insert into public.activities (organization_id, type, body, metadata, lead_id, contact_id, company_id, deal_id, created_by)
        values (
          v_org, 'automation_note', v_title,
          jsonb_build_object('automation_id', p_auto.id, 'automation_name', left(p_auto.name, 80)),
          v_note_lead, v_contact, v_company, v_note_deal, null);

      elsif v_type = 'create_quote' then
        -- AUT-02 (rest): a draft quote from a quote template (QUO-04), on the deal or the contact the rule runs on. The
        -- template is read by its id within the rule's business only. The quote is a draft: never sent, no number.
        -- It is written as the server (the session is put aside, as for a create_deal step's copied lines), so a person
        -- who runs the rule by hand gets the same quote as the rule on its own; the VAT mode is the template's (else the
        -- business's). The owner (owner's answer of 26 October 2026, (ב)): the record's owner while an active member who
        -- is not a viewer; else the step's optional owner_id while usable (a fallback); else no owner and the warning
        -- 'the record owner is not usable, the quote has no owner'.
        v_warning := null;
        v_warnings := '{}'::text[];
        if p_entity not in ('deal', 'contact') then
          raise exception 'a quote is made on a deal or a contact';
        end if;
        if (v_record ->> 'deleted_at') is not null then
          raise exception 'the record is in the recycle bin';
        end if;
        if not app.org_has_feature(v_org, 'quotes') then
          raise exception 'quotes are not in the plan';
        end if;
        select t.* into v_template from public.quote_templates t
         where t.organization_id = v_org and t.id::text = (v_action ->> 'template_id');
        if not found then
          raise exception 'the quote template no longer exists';
        end if;
        -- the record's owner first (they know the customer)
        v_user := app.automation_member(v_org, (v_record ->> 'owner_id')::uuid);
        -- the step's chosen owner only when the record's owner is not usable
        if v_user is null and (v_action ->> 'owner_id') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then
          v_user := app.automation_member(v_org, (v_action ->> 'owner_id')::uuid);
        end if;
        -- neither is usable (a chosen owner who is not usable is noted only then, by this same warning)
        if v_user is null then
          v_warnings := v_warnings || 'the record owner is not usable, the quote has no owner'::text;
        end if;
        -- the quote's date as quotes_check sets it (the business's today), valid for 30 days (DEFAULT_VALID_DAYS)
        select (now() at time zone coalesce(o.timezone, 'Asia/Jerusalem'))::date into v_day
          from public.organizations o where o.id = v_org;
        -- a template with item lines brings its VAT mode (its typed prices are written in it), as applyTemplateToQuote
        v_mode := case when exists (select 1 from public.quote_template_lines tl
                                     where tl.organization_id = v_org and tl.template_id = v_template.id and tl.kind = 'item')
                       then v_template.prices_include_vat
                       else coalesce((select s.prices_include_vat from public.org_document_settings s where s.organization_id = v_org), false) end;
        v_title := btrim(v_name);
        v_title := case when v_title = '' then 'הצעת מחיר' else rtrim(left('הצעת מחיר: ' || v_title, 200)) end;
        v_skipped := 0;
        v_claims := current_setting('request.jwt.claims', true);
        v_claim_sub := current_setting('request.jwt.claim.sub', true);
        if v_claims is not null then
          perform set_config('request.jwt.claims', '', true);
        end if;
        if v_claim_sub is not null then
          perform set_config('request.jwt.claim.sub', '', true);
        end if;
        begin
          -- quotes_check fills a deal's contact and company, or a contact's company
          insert into public.quotes (organization_id, title, deal_id, contact_id, owner_id, valid_until, prices_include_vat, notes, terms)
          values (v_org, v_title,
                  case when p_entity = 'deal' then p_id end,
                  case when p_entity = 'contact' then p_id end,
                  v_user, v_day + 30, v_mode, v_template.notes, v_template.terms)
          returning id, contact_id, company_id into v_id, v_contact, v_company;

          -- PL-03, as the app prices a product line saved without a price (src/features/quotes/template-server.ts): the
          -- customer's price list (plan flag price_lists): the first that is active and valid today of the quote contact's
          -- own list, that contact's company's, the quote's company's; within it the product's tier with the largest
          -- min_quantity not above the line's quantity; then into the quote's VAT mode at the conversion rate
          -- (app.product_line_price, app.price_list_discounted: the SQL mirrors of RVW-27)
          v_list := null;
          if app.org_has_feature(v_org, 'price_lists') then
            v_contact_list := null;
            v_contact_co := null;
            if v_contact is not null then
              select c.price_list_id, c.company_id into v_contact_list, v_contact_co
                from public.contacts c where c.organization_id = v_org and c.id = v_contact;
            end if;
            select l.id into v_list
              from (values (1, v_contact_list),
                           (2, (select co.price_list_id from public.companies co where co.organization_id = v_org and co.id = v_contact_co)),
                           (3, (select co.price_list_id from public.companies co where co.organization_id = v_org and co.id = v_company)))
                   as o(n, list_id)
              join public.price_lists l on l.organization_id = v_org and l.id = o.list_id
             where l.is_active
               and (l.valid_from is null or l.valid_from <= v_day)
               and (l.valid_to is null or l.valid_to >= v_day)
             order by o.n
             limit 1;
          end if;
          v_rate := 0;
          if app.org_charges_vat(v_org) is distinct from false then
            v_rate := coalesce(app.vat_rate_at(v_day), 0);
          end if;

          v_pos := 0;
          for v_tline in
            select tl.* from public.quote_template_lines tl
             where tl.organization_id = v_org and tl.template_id = v_template.id
             order by tl.position, tl.created_at, tl.id
          loop
            v_price := v_tline.unit_price_agorot;
            v_source_kind := 'manual';
            v_list_used := null;
            if v_tline.kind = 'item' and v_tline.product_id is not null then
              -- only a product that may still be offered (quote_lines_check judges this for a person only)
              select p.price_agorot, p.vat_kind = 'taxable' and p.price_includes_vat, p.vat_kind
                into v_p_price, v_p_incl, v_p_kind
                from public.products p
               where p.organization_id = v_org and p.id = v_tline.product_id and p.is_active and p.archived_at is null;
              if not found then
                v_skipped := v_skipped + 1;
                continue;
              end if;
              if v_price is null then
                v_source_kind := 'product';
                v_tier_price := null;
                v_tier_bp := null;
                v_tier_incl := null;
                if v_list is not null then
                  select t.price_agorot, t.discount_bp, t.price_includes_vat into v_tier_price, v_tier_bp, v_tier_incl
                    from public.price_list_lines t
                   where t.organization_id = v_org and t.price_list_id = v_list and t.product_id = v_tline.product_id
                     and t.min_quantity <= v_tline.quantity
                   order by t.min_quantity desc, t.id
                   limit 1;
                  if v_tier_price is not null then
                    v_p_price := v_tier_price;
                    v_p_incl := v_p_kind = 'taxable' and v_tier_incl;
                    v_source_kind := 'price_list';
                    v_list_used := v_list;
                  elsif v_tier_bp is not null then
                    v_p_price := app.price_list_discounted(v_p_price, v_tier_bp);
                    v_source_kind := 'price_list';
                    v_list_used := v_list;
                  end if;
                end if;
                v_price := app.product_line_price(v_p_price, v_p_incl, v_p_kind, v_mode, v_rate);
              end if;
            elsif v_tline.kind = 'group' then
              v_price := 0;
            end if;
            v_pos := v_pos + 1;
            begin
              insert into public.quote_lines (organization_id, quote_id, position, kind, product_id, name, description, quantity,
                                              unit_price_agorot, discount_bp, discount_agorot, vat_exempt, billing, is_optional,
                                              optional_selected, price_source, price_list_id)
              values (v_org, v_id, v_pos, v_tline.kind, v_tline.product_id, v_tline.name, v_tline.description, v_tline.quantity,
                      v_price, v_tline.discount_bp, v_tline.discount_agorot, v_tline.vat_exempt, v_tline.billing, v_tline.is_optional,
                      v_tline.optional_selected, v_source_kind, v_list_used);
            exception when sqlstate 'P0001' or integrity_constraint_violation or insufficient_privilege then
              -- the rules refuse this line today (a plan flag: products, discounts; a constraint): leave it out and count it,
              -- like quote_duplicate. Anything else fails the step, and the quote with it.
              v_skipped := v_skipped + 1;
              v_pos := v_pos - 1;
            end;
          end loop;
        exception when others then
          if v_claims is not null then
            perform set_config('request.jwt.claims', v_claims, true);
          end if;
          if v_claim_sub is not null then
            perform set_config('request.jwt.claim.sub', v_claim_sub, true);
          end if;
          raise;
        end;
        if v_claims is not null then
          perform set_config('request.jwt.claims', v_claims, true);
        end if;
        if v_claim_sub is not null then
          perform set_config('request.jwt.claim.sub', v_claim_sub, true);
        end if;
        if v_skipped > 0 then
          v_warnings := v_warnings || 'some template lines were skipped'::text;
        end if;
        -- COL-05 (owner's answer of 26 October 2026): a customer on hold still gets the quote, with a warning. The rule of
        -- the app's warning at quote creation (CustomerHoldWarning): only with the plan's 'collection' flag; the quote's
        -- contact and its company (quotes_check filled them: the deal's contact and company, else the contact's company);
        -- an active hold (not cleared) on either. The contact's own hold first.
        if app.org_has_feature(v_org, 'collection') then
          if v_contact is not null and exists (
            select 1 from public.customer_holds h
             where h.organization_id = v_org and h.contact_id = v_contact and h.cleared_at is null) then
            v_warnings := v_warnings || 'the customer is on hold'::text;
          end if;
          if v_company is not null and exists (
            select 1 from public.customer_holds h
             where h.organization_id = v_org and h.company_id = v_company and h.cleared_at is null) then
            v_warnings := v_warnings || 'the customer''s company is on hold'::text;
          end if;
        end if;
        v_warning := v_warnings[1];

      elsif v_type = 'send_sms' then
        -- SMS-02: one SMS of the business's template to the record (a deal: its live contact), an OPS-04 message.send job
        -- judged by the queue's own checks (consent for marketing, HEB-09, hours, caps); while the pause holds it waits
        -- null, or the warning: 'customer sending is paused' / 'an SMS was already sent today by this rule' (review F4)
        v_warning := app.automation_send_sms(p_auto, p_entity, p_id,
             case when (v_action ->> 'template_id') ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
                  then (v_action ->> 'template_id')::uuid end);

      elsif v_type = 'send_email' then
        -- AUT-08: one email of the business's template to the record (a deal: its live contact), an OPS-04 message.send job
        -- judged by the queue's own checks; null, or the warning: 'customer sending is paused' / 'an email was already sent
        -- today by this rule' / 'too many emails this hour by the person who pressed'
        v_warning := app.automation_send_email(p_auto, p_entity, p_id,
             case when (v_action ->> 'template_id') ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
                  then (v_action ->> 'template_id')::uuid end);

      elsif v_type = 'call_webhook' then
        -- AUT-09 (owner (779) א): one delivery of the step to ONE existing outgoing webhook destination of the business
        -- (API-04's pipeline: signed, retried, switched off after 24 hours of failures, logged); ids only
        -- (app.automation_call_webhook); a destination that is gone or off, a business that cannot write or a plan without
        -- api_access raises, so the step fails and AUT-06 retries it (so does a busy lock of the rule and record); null, or
        -- the warning 'a call to this destination is already waiting' (the loop guard) or 'too many calls for this record'
        -- (10 an hour per rule and record): nothing queued
        v_warning := app.automation_call_webhook(p_auto, p_entity, p_id,
             case when (v_action ->> 'webhook_id') ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
                  then (v_action ->> 'webhook_id')::uuid end);

      elsif v_type = 'prepare_document' then
        -- DOC-18: a task for the record's owner to issue a document from the deal or the contact; nothing is issued and
        -- nothing reaches the provider (app.automation_prepare_document); null, or the warning 'an open task to prepare this
        -- document already exists'
        v_warning := app.automation_prepare_document(p_auto, p_entity, p_id, v_action ->> 'document_type');

      else
        raise exception 'unknown action';
      end if;

      v_steps := v_steps || jsonb_build_array(
        jsonb_build_object('action', v_type, 'status', 'ok')
        || case when v_type in ('set_lead_status', 'create_task', 'assign_owner', 'create_deal', 'set_field', 'create_quote', 'send_sms', 'send_email',
                           'prepare_document', 'call_webhook') and v_warning is not null
                then jsonb_build_object('warning', v_warning) else '{}'::jsonb end
        || case when v_type = 'create_quote' and v_skipped > 0
                then jsonb_build_object('warning_count', v_skipped) else '{}'::jsonb end
        || case when v_type = 'create_quote' and v_warning is not null
                then jsonb_build_object('warnings', to_jsonb(v_warnings)) else '{}'::jsonb end
        || case when v_type = 'assign_owner' and v_warning is not null and v_warning_name is not null
                then jsonb_build_object('warning_name', v_warning_name) else '{}'::jsonb end);
    exception when others then
      v_steps := v_steps || jsonb_build_array(jsonb_build_object('action', v_type, 'status', 'error', 'error', left(sqlerrm, 300)));
    end;
  end loop;
  return v_steps;
end;
$function$;

-- ----------------------------------------------------------------------------
-- The worker's claim: 021456's body plus the rule and run of an automation step (pinned in test 456)
-- ----------------------------------------------------------------------------
create or replace function public.webhook_delivery_claim(p_job uuid, p_lease uuid) returns jsonb
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_job app.jobs;
  v_wid uuid;
  v_delivery public.webhook_deliveries;
  v_hook public.webhooks;
  v_secret text;
  v_reason text;
  v_wait timestamptz;
begin
  select * into v_job from app.jobs j where j.id = p_job for update;
  if v_job.id is null or v_job.kind <> 'webhook.deliver' or v_job.status <> 'running' or p_lease is null
     or v_job.lease_id is distinct from p_lease or not (v_job.locked_until > now()) then
    return jsonb_build_object('refused', 'stale');
  end if;
  if not app.job_payload_ok('webhook.deliver', v_job.payload) then
    perform app.webhook_job_end(p_job, 'refused', 'cancelled:invalid');
    return jsonb_build_object('status', 'cancelled');
  end if;
  select d.webhook_id into v_wid from public.webhook_deliveries d
   where d.organization_id = v_job.organization_id and d.id = (v_job.payload ->> 'delivery_id')::uuid;
  if v_wid is null then
    perform app.webhook_job_end(p_job, 'refused', 'cancelled:gone');
    return jsonb_build_object('status', 'cancelled');
  end if;
  select * into v_hook from public.webhooks w where w.organization_id = v_job.organization_id and w.id = v_wid for no key update;
  select * into v_delivery from public.webhook_deliveries d
   where d.organization_id = v_job.organization_id and d.id = (v_job.payload ->> 'delivery_id')::uuid
   for update;
  if v_delivery.id is null or v_delivery.status <> 'queued' then
    perform app.webhook_job_end(p_job, 'refused', 'cancelled:gone');
    return jsonb_build_object('status', 'cancelled');
  end if;
  select s.ciphertext into v_secret from app.webhook_secrets s
   where s.organization_id = v_delivery.organization_id and s.webhook_id = v_delivery.webhook_id;
  v_reason := case
    when v_hook.id is null then 'webhook_gone'
    when not v_hook.is_active and v_delivery.event_type <> 'webhook.test' then 'webhook_off'
    when not app.org_writable(v_delivery.organization_id) then 'business_closed'
    when not coalesce(app.org_has_feature(v_delivery.organization_id, 'api_access'), false) then 'plan'
    when v_secret is null then 'no_secret'
    -- AUT-09: an automation step's delivery names its rule and run (ids only); a rule or run removed since = not sent
    when v_delivery.event_type = 'automation.step' and (v_delivery.automation_id is null or v_delivery.run_id is null)
      then 'automation_gone'
  end;
  if v_reason is not null then
    update public.webhook_deliveries d set status = 'cancelled', last_error_code = v_reason, finished_at = now(),
                                           next_attempt_at = null, sending_lease = null
     where d.id = v_delivery.id;
    perform app.webhook_job_end(p_job, 'refused', 'cancelled:' || v_reason);
    return jsonb_build_object('status', 'cancelled');
  end if;
  if v_delivery.event_type <> 'webhook.test' then
    -- at most app.webhook_in_flight_max() tries in flight per destination (judged under the destination's row lock)
    if (select count(*) from public.webhook_deliveries d join app.jobs j on j.id = d.job_id
         where d.webhook_id = v_hook.id and d.id <> v_delivery.id and d.sending_lease is not null
           and j.status = 'running' and j.lease_id = d.sending_lease and j.locked_until > now()) >= app.webhook_in_flight_max() then
      perform app.webhook_job_release(p_job, now() + interval '20 seconds', 'wait:busy');
      return jsonb_build_object('status', 'busy');
    end if;
    -- a destination with a delivery waiting its retry (a timeout like any failure) takes nothing new before it
    select min(d.next_attempt_at) into v_wait from public.webhook_deliveries d
     where d.webhook_id = v_hook.id and d.id <> v_delivery.id and d.status = 'queued' and d.attempts > 0
       and d.next_attempt_at > now();
    if v_wait is not null then
      perform app.webhook_job_release(p_job, v_wait, 'wait:destination');
      return jsonb_build_object('status', 'busy');
    end if;
  end if;
  update public.webhook_deliveries d set sending_lease = p_lease, last_attempt_at = now(), next_attempt_at = null
   where d.id = v_delivery.id;
  return jsonb_build_object(
    'status', 'send',
    'delivery_id', v_delivery.id,
    'webhook_id', v_hook.id,
    'organization_id', v_delivery.organization_id,
    'url', v_hook.url,
    'secret', v_secret,
    'event_type', v_delivery.event_type,
    'record_type', v_delivery.record_type,
    'record_id', v_delivery.record_id,
    'source', v_delivery.source,
    'api_key_id', v_delivery.api_key_id,
    -- AUT-09: the rule and the run of an automation step's delivery (null for every other event)
    'automation_id', v_delivery.automation_id,
    'run_id', v_delivery.run_id,
    'occurred_at', to_char(v_delivery.occurred_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
    'attempt', v_delivery.attempts + 1);
end;
$$;
revoke all on function public.webhook_delivery_claim(uuid, uuid) from public, anon, authenticated;
grant execute on function public.webhook_delivery_claim(uuid, uuid) to service_role;

