-- =============================================================================
-- FLD-11: validation rules (a condition that blocks saving a record, with a message the business wrote)
-- =============================================================================
-- Wave 4. Owner, 26 November 2026, answer (527) ב: the new plan key `validation_rules` is on from the Pro plan up (pro and
-- business on; personal and basic off); the fallback (app.plan_key_defaults) is off.
-- Mirrored by PLAN_VALUES / PLAN_KEY_FALLBACK in src/lib/plan-keys.ts (unit test plan-keys reads this file).
--
-- * public.validation_rules: one rule of a record type (lead | contact | company | deal, fixed after insert): `conditions`
--   = an AND of 1..5 parts {field, op, value?} in FLD-09's grammar (field = a custom field's key or "builtin:<name>"), ops
--   equals | not_equals | in | filled | empty as FLD-09, plus gt | lt on numbers; `message` 1..200, one line, the business's
--   own Hebrew text shown to whoever's save the rule blocks; `is_active`. A managed list without defaults (an empty list
--   blocks nothing, so there is nothing to seed): every member reads; owners and admins of a writable business write;
--   audited; at most 100 per business (hint validation_rules:max). A person's insert, change or switch-on needs the key
--   (hint feature:validation_rules); switching a rule off and removing one never do (the safe side, as SGN-01's templates).
-- * The shape (app.validation_rules_shape, invoker, every writer): parts are objects with field/op/value only; a built-in
--   field from the closed catalog app.validation_builtin_fields(type) (mirrored by VALIDATION_BUILTIN_FIELDS in
--   src/features/validation-rules/rules.ts, a unit test reads this file) with the ops of its kind (choice: the five FLD-09
--   ops; presence: filled | empty; number: filled | empty | gt | lt), or an active custom field of the business and type
--   with the ops of its type (equals/not_equals: select, multi_select, checkbox, rating, status; in: select, multi_select,
--   rating, status; filled/empty: every type but checkbox; gt/lt: number, currency, rating, duration); values: a scalar for
--   equals/not_equals (a boolean for a checkbox), an array of 1..50 scalars for in, a number for gt/lt. Hint
--   validation_rules:invalid.
-- * The rule (pure, immutable): app.validation_values(type, row) = the row's custom_fields plus the catalog's built-in
--   columns by key (a built-in number of 0 counts as empty: a deal's amount is never null, 0 is "no amount");
--   app.validation_conditions_hold(conditions, values) = every part holds (app.validation_part_holds);
--   mirrored by conditionsHold() in rules.ts; both run tests/unit/fixtures/validation-rules.json (unit test and db test 417).
-- * Enforcement: BEFORE INSERT OR UPDATE triggers `<table>_zzzz_validation_rules` on leads, contacts, companies and deals
--   (named to run after every other BEFORE trigger, so the merged custom fields, defaults, derived stage status and amount
--   are judged as they will be stored), function app.validation_rules_enforce (invoker: current_user tells a person's
--   write from a server write). Judged only for a person's write (current_user = 'authenticated': the record forms,
--   inline edits, bulk, board moves, and every INVOKER RPC that writes these tables, e.g. public.quick_sale and
--   public.quote_win_deal, which a rule may therefore refuse), never for a server write (intake, booking, automations,
--   merges, conversion, transfers, sample data: definer or service paths). An import is a person's write but is not
--   judged, because one refused row would fail its whole chunk and the data arrives as it was in the file: an insert
--   tagged with the caller's own RUNNING import job of the same record type created within the last 2 hours (the window
--   of app.import_write_running; app.validation_import_insert_running), or an update-mode import's update
--   (app.import_write_running). Accepted risk (as REC-03's import note): a person who may import can skip the rules on
--   their own inserts and updates for the length of their own running job. A save is refused when an active rule holds for the row as it will be stored AND (it is an
--   insert, or the rule did not hold before the update): a rule added later never freezes records that already break it
--   (moving one to the bin, restoring it, renaming it pass); only a change that makes the rule hold is refused. Refusal:
--   P0001 "validation rule <id> refused the save", static hint `validation_rule:blocked` and the rule's own message in
--   the DETAIL (OPS-05: the error message holds ids and codes only); the app shows the detail (dbErrorMessage), so every
--   save path shows the business's text. Rules are read first, through app.validation_rules_for_write (definer, granted
--   to authenticated for the trigger only; answers nothing to a non-member, without the key, or for an import's update):
--   the active rules of the type whose every custom field still exists and is active (a rule on a removed or hidden
--   field is not judged; the settings screen says so). A business with no rule (or without the key) pays that one call
--   per write: nothing else is built.
-- Every statement is safe to run twice; no statement deletes.

-- ----------------------------------------------------------------------------
-- The plan key: pro and business (owner (527) ב)
-- ----------------------------------------------------------------------------
with delta as (
  select e.key, e.value as v
    from jsonb_each($delta$
{
  "personal": { "limits": {}, "features": { "validation_rules": false } },
  "basic": { "limits": {}, "features": { "validation_rules": false } },
  "pro": { "limits": {}, "features": { "validation_rules": true } },
  "business": { "limits": {}, "features": { "validation_rules": true } }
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
   set features = jsonb_build_object('validation_rules', false) || coalesce(p.features, '{}'::jsonb)
 where not (coalesce(p.features, '{}'::jsonb) ? 'validation_rules');

-- the value of a wave 2 key that a plan does not hold: the most restrictive (021284's body plus validation_rules)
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
    "validation_rules": false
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
-- The catalog of built-in fields a rule may read (closed; = VALIDATION_BUILTIN_FIELDS in rules.ts)
-- ----------------------------------------------------------------------------
-- {key: {column, kind}}; kind choice (an id: the five FLD-09 ops), presence (filled | empty), number (filled | empty | gt | lt)
create or replace function app.validation_builtin_fields(p_type text) returns jsonb
language sql immutable
set search_path = ''
as $$
  select case p_type
    when 'lead' then $j${
      "builtin:status": {"column": "status_id", "kind": "choice"},
      "builtin:source": {"column": "source_id", "kind": "choice"},
      "builtin:phone": {"column": "phone", "kind": "presence"},
      "builtin:email": {"column": "email", "kind": "presence"},
      "builtin:company_name": {"column": "company_name", "kind": "presence"},
      "builtin:owner": {"column": "owner_id", "kind": "presence"}
    }$j$::jsonb
    when 'contact' then $j${
      "builtin:type": {"column": "type_id", "kind": "choice"},
      "builtin:phone": {"column": "phone", "kind": "presence"},
      "builtin:email": {"column": "email", "kind": "presence"},
      "builtin:company": {"column": "company_id", "kind": "presence"},
      "builtin:birth_date": {"column": "birth_date", "kind": "presence"},
      "builtin:owner": {"column": "owner_id", "kind": "presence"}
    }$j$::jsonb
    when 'company' then $j${
      "builtin:type": {"column": "type_id", "kind": "choice"},
      "builtin:tax_id": {"column": "tax_id", "kind": "presence"},
      "builtin:phone": {"column": "phone", "kind": "presence"},
      "builtin:email": {"column": "email", "kind": "presence"},
      "builtin:website": {"column": "website", "kind": "presence"},
      "builtin:owner": {"column": "owner_id", "kind": "presence"}
    }$j$::jsonb
    when 'deal' then $j${
      "builtin:pipeline": {"column": "pipeline_id", "kind": "choice"},
      "builtin:stage": {"column": "stage_id", "kind": "choice"},
      "builtin:amount": {"column": "amount_agorot", "kind": "number"},
      "builtin:expected_close_date": {"column": "expected_close_date", "kind": "presence"},
      "builtin:contact": {"column": "contact_id", "kind": "presence"},
      "builtin:company": {"column": "company_id", "kind": "presence"},
      "builtin:owner": {"column": "owner_id", "kind": "presence"}
    }$j$::jsonb
    else '{}'::jsonb
  end
$$;
-- pure; executed by the invoker shape check and enforcement triggers under the writer's role
revoke all on function app.validation_builtin_fields(text) from public, anon;
grant execute on function app.validation_builtin_fields(text) to authenticated;

-- The values a rule reads from a row (to_jsonb of leads | contacts | companies | deals): its custom values, then the
-- catalog's built-in columns by key (a custom key never starts with "builtin:").
create or replace function app.validation_values(p_type text, p_row jsonb) returns jsonb
language sql immutable
set search_path = ''
as $$
  select coalesce(case when jsonb_typeof(p_row -> 'custom_fields') = 'object' then p_row -> 'custom_fields' end, '{}'::jsonb)
         -- a built-in number of 0 is empty: a deal's amount is never null, 0 is "no amount"
         || coalesce((select jsonb_object_agg(f.key, case
                                                       when f.value ->> 'kind' = 'number' and p_row -> (f.value ->> 'column') = '0'::jsonb then 'null'::jsonb
                                                       else coalesce(p_row -> (f.value ->> 'column'), 'null'::jsonb)
                                                     end)
                        from jsonb_each(app.validation_builtin_fields(p_type)) f), '{}'::jsonb)
$$;
-- pure; executed by the invoker shape check and enforcement triggers under the writer's role
revoke all on function app.validation_values(text, jsonb) from public, anon;
grant execute on function app.validation_values(text, jsonb) to authenticated;

-- One part of a rule: = partHolds() in rules.ts (empty = missing, JSON null, a string of white space only, an empty
-- array; equals on an array = it contains the value; an unticked checkbox equals false; gt/lt only number with number).
create or replace function app.validation_part_holds(p_part jsonb, p_values jsonb) returns boolean
language plpgsql immutable
set search_path = ''
as $$
declare
  v_op text := p_part ->> 'op';
  v_value jsonb := p_part -> 'value';
  v_current jsonb := p_values -> (p_part ->> 'field');
  v_type text;
  v_empty boolean;
  v_equal boolean;
begin
  v_type := coalesce(jsonb_typeof(v_current), 'null');
  v_empty := v_type = 'null'
          or (v_type = 'string' and (v_current #>> '{}') ~ '^[[:space:]]*$')
          or (v_type = 'array' and jsonb_array_length(v_current) = 0);
  if v_op = 'filled' then
    return not v_empty;
  elsif v_op = 'empty' then
    return v_empty;
  elsif v_op in ('equals', 'not_equals') then
    if v_value is null then
      return false;
    end if;
    if v_type = 'array' then
      v_equal := exists (select 1 from jsonb_array_elements(v_current) e where e = v_value);
    else
      v_equal := v_type <> 'null' and v_current = v_value;
    end if;
    v_equal := v_equal or (v_value = 'false'::jsonb and v_type = 'null');
    return case when v_op = 'equals' then v_equal else not v_equal end;
  elsif v_op = 'in' then
    if coalesce(jsonb_typeof(v_value), '') <> 'array' then
      return false;
    end if;
    if v_type = 'array' then
      return exists (select 1 from jsonb_array_elements(v_current) e join jsonb_array_elements(v_value) t on t = e);
    end if;
    return v_type <> 'null' and exists (select 1 from jsonb_array_elements(v_value) t where t = v_current);
  elsif v_op in ('gt', 'lt') then
    if v_type <> 'number' or coalesce(jsonb_typeof(v_value), '') <> 'number' then
      return false;
    end if;
    if v_op = 'gt' then
      return (v_current #>> '{}')::numeric > (v_value #>> '{}')::numeric;
    end if;
    return (v_current #>> '{}')::numeric < (v_value #>> '{}')::numeric;
  end if;
  return false;
end;
$$;
-- pure; executed by the invoker shape check and enforcement triggers under the writer's role
revoke all on function app.validation_part_holds(jsonb, jsonb) from public, anon;
grant execute on function app.validation_part_holds(jsonb, jsonb) to authenticated;

-- Every part holds (an AND); an empty or malformed list never holds.
create or replace function app.validation_conditions_hold(p_conditions jsonb, p_values jsonb) returns boolean
language sql immutable
set search_path = ''
as $$
  select case
    when coalesce(jsonb_typeof(p_conditions), '') <> 'array' or jsonb_array_length(p_conditions) = 0 then false
    else not exists (select 1 from jsonb_array_elements(p_conditions) c
                      where not coalesce(app.validation_part_holds(c, p_values), false))
  end
$$;
-- pure; executed by the invoker shape check and enforcement triggers under the writer's role
revoke all on function app.validation_conditions_hold(jsonb, jsonb) from public, anon;
grant execute on function app.validation_conditions_hold(jsonb, jsonb) to authenticated;

-- ----------------------------------------------------------------------------
-- The table
-- ----------------------------------------------------------------------------
create table if not exists public.validation_rules (
  id              uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations (id) on delete cascade,
  object_type     text not null check (object_type in ('lead', 'contact', 'company', 'deal')),
  conditions      jsonb not null check (jsonb_typeof(conditions) = 'array' and jsonb_array_length(conditions) between 1 and 5),
  message         text not null check (char_length(message) between 1 and 200 and message = btrim(message) and message !~ '[[:cntrl:]]'),
  is_active       boolean not null default true,
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now(),
  unique (organization_id, id)
);
create index if not exists validation_rules_org_type_idx on public.validation_rules (organization_id, object_type, created_at);

alter table public.validation_rules enable row level security;
revoke all on public.validation_rules from anon, authenticated;
grant select, delete on public.validation_rules to authenticated;
grant insert (organization_id, object_type, conditions, message, is_active) on public.validation_rules to authenticated;
grant update (conditions, message, is_active) on public.validation_rules to authenticated;

do $$
begin
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'validation_rules' and policyname = 'validation_rules_select') then
    create policy validation_rules_select on public.validation_rules for select to authenticated
      using (app.is_member(organization_id));
  end if;
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'validation_rules' and policyname = 'validation_rules_insert') then
    create policy validation_rules_insert on public.validation_rules for insert to authenticated
      with check (app.is_admin(organization_id) and app.org_writable(organization_id));
  end if;
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'validation_rules' and policyname = 'validation_rules_update') then
    create policy validation_rules_update on public.validation_rules for update to authenticated
      using (app.is_admin(organization_id) and app.org_writable(organization_id))
      with check (app.is_admin(organization_id) and app.org_writable(organization_id));
  end if;
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'validation_rules' and policyname = 'validation_rules_delete') then
    create policy validation_rules_delete on public.validation_rules for delete to authenticated
      using (app.is_admin(organization_id) and app.org_writable(organization_id));
  end if;
end;
$$;

create or replace trigger validation_rules_touch before update on public.validation_rules
  for each row execute function app.touch_row();
create or replace trigger validation_rules_audit after insert or update or delete on public.validation_rules
  for each row execute function app.audit_row();

-- ----------------------------------------------------------------------------
-- The plan key and the cap (definer: it counts the business's rows)
-- ----------------------------------------------------------------------------
create or replace function app.validation_rules_guard() returns trigger
language plpgsql security definer
set search_path = ''
as $$
begin
  -- RVW-23: an outsider gets RLS's plain 42501 and learns nothing about another business
  if auth.uid() is not null and not app.is_admin(new.organization_id) then
    return new;
  end if;
  -- a person needs the key to add, change or switch on a rule; switching one OFF (nothing else changed) and removing one
  -- never do (the safe side)
  if auth.uid() is not null and not coalesce(app.org_has_feature(new.organization_id, 'validation_rules'), false)
     and not (tg_op = 'UPDATE'
              and old.is_active and not new.is_active
              and new.conditions is not distinct from old.conditions
              and new.message is not distinct from old.message) then
    raise exception 'validation rules are not in the plan' using errcode = 'P0001', hint = 'feature:validation_rules';
  end if;
  if tg_op = 'INSERT' then
    -- one insert at a time per business, so two cannot both pass the count
    perform pg_advisory_xact_lock(hashtextextended('validation_rules:' || new.organization_id::text, 0));
    if (select count(*) from public.validation_rules r where r.organization_id = new.organization_id) >= 100 then
      raise exception 'too many validation rules' using errcode = 'P0001', hint = 'validation_rules:max';
    end if;
  end if;
  return new;
end;
$$;
revoke all on function app.validation_rules_guard() from public, anon, authenticated;
create or replace trigger validation_rules_guard before insert or update on public.validation_rules
  for each row execute function app.validation_rules_guard();

-- ----------------------------------------------------------------------------
-- The shape (invoker: the custom fields are read under the writer's RLS, like FLD-09's condition check)
-- ----------------------------------------------------------------------------
create or replace function app.validation_rules_shape() returns trigger
language plpgsql
set search_path = ''
as $$
declare
  v_part jsonb;
  v_field text;
  v_op text;
  v_value jsonb;
  v_kind text;
  v_type text;
  v_ops text[];
begin
  if tg_op = 'UPDATE' and new.conditions is not distinct from old.conditions then
    return new;
  end if;
  if coalesce(jsonb_typeof(new.conditions), '') <> 'array' or jsonb_array_length(new.conditions) not between 1 and 5 then
    raise exception 'a validation rule needs 1 to 5 conditions' using errcode = 'P0001', hint = 'validation_rules:invalid';
  end if;
  for v_part in select c from jsonb_array_elements(new.conditions) c loop
    if jsonb_typeof(v_part) <> 'object'
       or exists (select 1 from jsonb_object_keys(v_part) k where k not in ('field', 'op', 'value'))
       or coalesce(jsonb_typeof(v_part -> 'field'), '') <> 'string'
       or coalesce(jsonb_typeof(v_part -> 'op'), '') <> 'string' then
      raise exception 'a malformed validation condition' using errcode = 'P0001', hint = 'validation_rules:invalid';
    end if;
    v_field := v_part ->> 'field';
    v_op := v_part ->> 'op';
    v_value := v_part -> 'value';
    if v_field like 'builtin:%' then
      v_kind := app.validation_builtin_fields(new.object_type) -> v_field ->> 'kind';
      v_ops := case v_kind
                 when 'choice' then array['equals', 'not_equals', 'in', 'filled', 'empty']
                 when 'presence' then array['filled', 'empty']
                 when 'number' then array['filled', 'empty', 'gt', 'lt']
                 else array[]::text[]
               end;
      v_type := null;
    else
      select d.field_type into v_type
        from public.field_definitions d
       where d.organization_id = new.organization_id and d.object_type = new.object_type and d.key = v_field and d.is_active;
      v_ops := case
                 when v_type is null then array[]::text[]
                 else (case when v_type in ('select', 'multi_select', 'checkbox', 'rating', 'status') then array['equals', 'not_equals'] else array[]::text[] end)
                   || (case when v_type in ('select', 'multi_select', 'rating', 'status') then array['in'] else array[]::text[] end)
                   || (case when v_type <> 'checkbox' then array['filled', 'empty'] else array[]::text[] end)
                   || (case when v_type in ('number', 'currency', 'rating', 'duration') then array['gt', 'lt'] else array[]::text[] end)
               end;
    end if;
    if not (v_op = any (v_ops)) then
      raise exception 'a validation condition does not fit its field' using errcode = 'P0001', hint = 'validation_rules:invalid';
    end if;
    if v_op in ('filled', 'empty') then
      if v_value is not null then
        raise exception 'a presence condition takes no value' using errcode = 'P0001', hint = 'validation_rules:invalid';
      end if;
    elsif v_op in ('equals', 'not_equals') then
      if coalesce(jsonb_typeof(v_value), '') not in ('string', 'number', 'boolean')
         or (v_type = 'checkbox' and jsonb_typeof(v_value) <> 'boolean')
         or (v_type is distinct from 'checkbox' and jsonb_typeof(v_value) = 'boolean') then
        raise exception 'a validation condition needs one value' using errcode = 'P0001', hint = 'validation_rules:invalid';
      end if;
    elsif v_op = 'in' then
      if coalesce(jsonb_typeof(v_value), '') <> 'array' or jsonb_array_length(v_value) not between 1 and 50
         or exists (select 1 from jsonb_array_elements(v_value) e where jsonb_typeof(e) not in ('string', 'number')) then
        raise exception 'a validation condition needs 1 to 50 values' using errcode = 'P0001', hint = 'validation_rules:invalid';
      end if;
    elsif v_op in ('gt', 'lt') then
      if coalesce(jsonb_typeof(v_value), '') <> 'number' then
        raise exception 'a validation condition needs a number' using errcode = 'P0001', hint = 'validation_rules:invalid';
      end if;
    end if;
  end loop;
  return new;
end;
$$;
revoke all on function app.validation_rules_shape() from public, anon;
grant execute on function app.validation_rules_shape() to authenticated;
create or replace trigger validation_rules_shape before insert or update on public.validation_rules
  for each row execute function app.validation_rules_shape();

-- ----------------------------------------------------------------------------
-- Enforcement on a person's save
-- ----------------------------------------------------------------------------
-- The rules a person's write is judged by (definer, for the invoker trigger below only): nothing for a non-member,
-- without the key, or for an update-mode import's update; else the active rules of the type whose every custom field
-- still exists and is active, oldest first.
create or replace function app.validation_rules_for_write(p_org uuid, p_type text, p_update boolean)
returns table (id uuid, conditions jsonb, message text)
language plpgsql stable security definer
set search_path = ''
as $$
begin
  if auth.uid() is null or p_org is null or not app.is_member(p_org) then
    return;
  end if;
  if not coalesce(app.org_has_feature(p_org, 'validation_rules'), false) then
    return;
  end if;
  if p_update and app.import_write_running(p_org, p_type) then
    return;
  end if;
  return query
    select r.id, r.conditions, r.message
      from public.validation_rules r
     where r.organization_id = p_org and r.object_type = p_type and r.is_active
       and not exists (
         select 1 from jsonb_array_elements(r.conditions) c
          where (c ->> 'field') not like 'builtin:%'
            and not exists (select 1 from public.field_definitions d
                             where d.organization_id = p_org and d.object_type = p_type
                               and d.key = c ->> 'field' and d.is_active))
     order by r.created_at, r.id;
end;
$$;
revoke all on function app.validation_rules_for_write(uuid, text, boolean) from public, anon;
grant execute on function app.validation_rules_for_write(uuid, text, boolean) to authenticated;

-- An insert tagged with this person's own running import job of the record type, made within the last 2 hours (the
-- window of app.import_write_running; any duplicate mode, as an insert of every import job is tagged). Definer, for the
-- invoker trigger below only.
create or replace function app.validation_import_insert_running(p_org uuid, p_type text, p_job uuid) returns boolean
language sql stable security definer
set search_path = ''
as $$
  select auth.uid() is not null and p_org is not null and p_job is not null
     and exists (select 1 from public.import_jobs j
                  where j.organization_id = p_org and j.id = p_job
                    and j.created_by = auth.uid() and j.status = 'running'
                    and j.entity_type = p_type
                    and j.created_at > now() - interval '2 hours')
$$;
revoke all on function app.validation_import_insert_running(uuid, text, uuid) from public, anon;
grant execute on function app.validation_import_insert_running(uuid, text, uuid) to authenticated;

-- security invoker on purpose: current_user tells a person's write ('authenticated') from a server write
create or replace function app.validation_rules_enforce() returns trigger
language plpgsql
set search_path = ''
as $$
declare
  v_type text;
  v_rules jsonb;
  v_new jsonb;
  v_old jsonb;
  v_rule jsonb;
  v_rule_id uuid;
begin
  if current_user <> 'authenticated' then
    return new;
  end if;
  v_type := case tg_table_name
              when 'leads' then 'lead'
              when 'contacts' then 'contact'
              when 'companies' then 'company'
              when 'deals' then 'deal'
            end;
  if v_type is null then
    return new;
  end if;
  -- the rules first: a business with none (or without the key) builds nothing more
  select jsonb_agg(jsonb_build_object('id', r.id, 'conditions', r.conditions, 'message', r.message))
    into v_rules
    from app.validation_rules_for_write(new.organization_id, v_type, tg_op = 'UPDATE') r;
  if v_rules is null then
    return new;
  end if;
  v_new := to_jsonb(new);
  -- a row this person's own running import job creates (see the header: an accepted risk)
  if tg_op = 'INSERT' and (v_new ->> 'import_job_id') is not null
     and app.validation_import_insert_running(new.organization_id, v_type, (v_new ->> 'import_job_id')::uuid) then
    return new;
  end if;
  if tg_op = 'UPDATE' then
    v_old := app.validation_values(v_type, to_jsonb(old));
  end if;
  v_new := app.validation_values(v_type, v_new);
  for v_rule in select e from jsonb_array_elements(v_rules) e loop
    if app.validation_conditions_hold(v_rule -> 'conditions', v_new)
       and (tg_op = 'INSERT' or not app.validation_conditions_hold(v_rule -> 'conditions', v_old)) then
      v_rule_id := (v_rule ->> 'id')::uuid;
      -- OPS-05: the message names the rule by id only and the hint is one static code; the business's own text (its
      -- configuration, never a record's value) travels in the detail for the app to show
      raise exception 'validation rule % refused the save', v_rule_id
        using errcode = 'P0001', hint = 'validation_rule:blocked', detail = v_rule ->> 'message';
    end if;
  end loop;
  return new;
end;
$$;
revoke all on function app.validation_rules_enforce() from public, anon;
grant execute on function app.validation_rules_enforce() to authenticated;

create or replace trigger leads_zzzz_validation_rules before insert or update on public.leads
  for each row execute function app.validation_rules_enforce();
create or replace trigger contacts_zzzz_validation_rules before insert or update on public.contacts
  for each row execute function app.validation_rules_enforce();
create or replace trigger companies_zzzz_validation_rules before insert or update on public.companies
  for each row execute function app.validation_rules_enforce();
create or replace trigger deals_zzzz_validation_rules before insert or update on public.deals
  for each row execute function app.validation_rules_enforce();

-- ----------------------------------------------------------------------------
-- public.plans_public: 021284's body plus 'validation_rules' (a built capability of PLAN_CAPABILITIES, after
-- 'granular_permissions'); nothing else changed (no new field, table, argument or grant)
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
              'goals_per_rep', 'granular_permissions', 'validation_rules', 'view_seats', 'remove_built_with'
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

-- anon and authenticated only (owner, 11 November 2026), as before; test 01 names it beside health_check
revoke all on function public.plans_public() from public, anon, authenticated, service_role;
grant execute on function public.plans_public() to anon, authenticated;
