-- =============================================================================
-- RVW-213 (weekly review 2026-12-21): a PRM-01 grantee never makes AUT-09's webhook step fire more often
-- =============================================================================
-- 021520's header says "a grantee can never make a held step fire more often", but two paths did:
-- (a) public.run_automation_now (open to app.can_manage_automations, run key manual:, no conditions, no is_active check) ran
--     the step on demand; (b) a grantee's own rule with a run_automation step naming a rule that holds the step (directly or
--     through further run_automation steps) fired it on a trigger the grantee chose. 021520's sentence is corrected to read:
--     a grantee may rename a rule holding the step, switch it off or remove webhook steps, never run the step by hand, and
--     never add, re-time or widen a rule that runs such a rule.
-- At run time (app.automation_call_webhook, 021520's body plus one block after the run is found): with a session that is
--   not an owner's or an admin's, a manual: run, or a chain: run whose chain holds a rule with a manual: run made in this
--   transaction (run rows take now(), the transaction's start), fails the step with 'only owners and admins run a webhook
--   step by hand'. Neither kind is retried by AUT-06. A button press (button:) and its chain stay as they were.
-- At save time (new trigger automations_call_webhook_reach_check, definer, a person's write; outsider guard first; owners
--   and admins pass; a rule holding call_webhook itself is left to automations_call_webhook_check): a run_automation step
--   whose target reaches a rule holding call_webhook (app.automation_actions_reach_webhook: run_automation targets of the
--   same business, followed four levels) is added only by an owner or an admin; on a rule that reached such a rule before
--   the write, only they change its trigger, trigger_config or conditions, switch it on, or change its steps other than
--   taking such run_automation steps out (app.automation_actions_only_removed). Hint automation:webhook_chain_admin.
--   Accepted: a rule a grantee saved earlier whose target an admin later gave a webhook step keeps its trigger (the admin
--   chose to add the step to a rule other rules run); from then on only owners and admins change it.
-- No statement starts with drop; nothing is deleted; safe to run twice.

-- does any run_automation step of these steps reach (up to four levels) a rule of the business holding call_webhook?
create or replace function app.automation_actions_reach_webhook(p_org uuid, p_actions jsonb) returns boolean
language sql stable security definer
set search_path = ''
as $$
  with recursive walk(id, depth) as (
    select (a ->> 'automation_id')::uuid, 1
      from jsonb_array_elements(case when jsonb_typeof(p_actions) = 'array' then p_actions else '[]'::jsonb end) a
     where jsonb_typeof(a) = 'object' and a ->> 'type' = 'run_automation'
       and coalesce(a ->> 'automation_id', '') ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
    union
    select (s ->> 'automation_id')::uuid, w.depth + 1
      from walk w
      join public.automations t on t.organization_id = p_org and t.id = w.id
      cross join lateral jsonb_array_elements(case when jsonb_typeof(t.actions) = 'array' then t.actions else '[]'::jsonb end) s
     where w.depth < 4 and jsonb_typeof(s) = 'object' and s ->> 'type' = 'run_automation'
       and coalesce(s ->> 'automation_id', '') ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
  )
  select exists (select 1 from walk w
                   join public.automations t on t.organization_id = p_org and t.id = w.id
                  where jsonb_typeof(t.actions) = 'array'
                    and exists (select 1 from jsonb_array_elements(t.actions) a
                                 where jsonb_typeof(a) = 'object' and a ->> 'type' = 'call_webhook'))
$$;
revoke all on function app.automation_actions_reach_webhook(uuid, jsonb) from public, anon, authenticated, service_role;

-- pure: the new steps are the old ones with only steps of p_removable taken out (every other step's JSON and order kept)
create or replace function app.automation_actions_only_removed(p_old jsonb, p_new jsonb, p_removable jsonb) returns boolean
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
    elsif not (coalesce(p_removable, '[]'::jsonb) @> jsonb_build_array(p_old -> v_i)) then
      return false;
    end if;
    v_i := v_i + 1;
  end loop;
  return v_j = v_n_new;
end;
$$;
revoke all on function app.automation_actions_only_removed(jsonb, jsonb, jsonb) from public, anon, authenticated, service_role;

create or replace function app.automations_call_webhook_reach_check() returns trigger
language plpgsql security definer
set search_path = ''
as $$
declare
  v_step jsonb;
  v_new integer;
  v_old integer;
  v_old_reach boolean := false;
  v_removable jsonb := '[]'::jsonb;
begin
  -- server writes pass; outsider guard: a session that may not write the rule is left to RLS (42501), learning nothing
  if auth.uid() is null or not coalesce(app.can_manage_automations(new.organization_id), false) then
    return new;
  end if;
  if coalesce(app.is_admin(new.organization_id), false) then
    return new;
  end if;
  -- a rule holding the webhook step itself is judged by automations_call_webhook_check
  if jsonb_typeof(new.actions) = 'array'
     and exists (select 1 from jsonb_array_elements(new.actions) a where a ->> 'type' = 'call_webhook') then
    return new;
  end if;
  if tg_op = 'UPDATE' and jsonb_typeof(old.actions) = 'array' then
    select coalesce(jsonb_agg(distinct a), '[]'::jsonb) into v_removable
      from jsonb_array_elements(old.actions) a
     where a ->> 'type' in ('run_automation', 'call_webhook')
       and (a ->> 'type' = 'call_webhook' or app.automation_actions_reach_webhook(new.organization_id, jsonb_build_array(a)));
    v_old_reach := exists (select 1 from jsonb_array_elements(v_removable) a where a ->> 'type' = 'run_automation');
  end if;
  -- a new step that runs a rule holding the webhook step (or one more copy of it)
  if jsonb_typeof(new.actions) = 'array' then
    for v_step in select distinct a from jsonb_array_elements(new.actions) a where a ->> 'type' = 'run_automation' loop
      continue when not app.automation_actions_reach_webhook(new.organization_id, jsonb_build_array(v_step));
      select count(*) into v_new from jsonb_array_elements(new.actions) a where a = v_step;
      v_old := 0;
      if tg_op = 'UPDATE' and jsonb_typeof(old.actions) = 'array' then
        select count(*) into v_old from jsonb_array_elements(old.actions) a where a = v_step;
      end if;
      if v_new > v_old then
        raise exception 'only owners and admins add a step that runs a rule with a webhook step' using errcode = 'P0001',
          hint = 'automation:webhook_chain_admin';
      end if;
    end loop;
  end if;
  if v_old_reach then
    if new.trigger_type is distinct from old.trigger_type
       or coalesce(new.trigger_config, '{}'::jsonb) is distinct from coalesce(old.trigger_config, '{}'::jsonb) then
      raise exception 'only owners and admins change the trigger of a rule that runs a rule with a webhook step'
        using errcode = 'P0001', hint = 'automation:webhook_chain_admin';
    end if;
    if coalesce(new.conditions, '[]'::jsonb) is distinct from coalesce(old.conditions, '[]'::jsonb) then
      raise exception 'only owners and admins change the conditions of a rule that runs a rule with a webhook step'
        using errcode = 'P0001', hint = 'automation:webhook_chain_admin';
    end if;
    if new.is_active and not coalesce(old.is_active, false) then
      raise exception 'only owners and admins switch on a rule that runs a rule with a webhook step'
        using errcode = 'P0001', hint = 'automation:webhook_chain_admin';
    end if;
    if new.actions is distinct from old.actions
       and not app.automation_actions_only_removed(old.actions, new.actions, v_removable) then
      raise exception 'only owners and admins change the steps of a rule that runs a rule with a webhook step'
        using errcode = 'P0001', hint = 'automation:webhook_chain_admin';
    end if;
  end if;
  return new;
end;
$$;
revoke all on function app.automations_call_webhook_reach_check() from public, anon, authenticated, service_role;

create or replace trigger automations_call_webhook_reach_check
  before insert or update of actions, trigger_type, trigger_config, conditions, is_active on public.automations
  for each row execute function app.automations_call_webhook_reach_check();

-- ----------------------------------------------------------------------------
-- Running the step: 021520's body plus the RVW-213 block after the run is found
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
  v_key text;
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
  -- RVW-213: a PRM-01 manage_automations grantee never fires the step by hand: neither an admin's test run of a rule holding
  -- it (public.run_automation_now, run key manual:) nor a chained run that such a test run started (run key chain:, a rule
  -- of this run's chain whose manual: run was made in this transaction). A button press (button:) stays open to whoever
  -- may edit the record, as before. Neither run is ever retried by AUT-06, so the refusal is final.
  if auth.uid() is not null and not coalesce(app.is_admin(v_org), false) then
    select r.run_key into v_key from public.automation_runs r where r.organization_id = v_org and r.id = v_run;
    if v_key like 'manual:%'
       or (v_key like 'chain:%'
           and exists (select 1 from public.automation_runs r
                        where r.organization_id = v_org and r.created_at = now() and r.run_key like 'manual:%'
                          and r.automation_id::text in (
                                select jsonb_array_elements_text(app.automation_chain_read('app.automation_chain'))))) then
      raise exception 'only owners and admins run a webhook step by hand';
    end if;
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
