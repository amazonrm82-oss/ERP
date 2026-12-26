-- =============================================================================
-- HEB-04: the Hebrew date beside the Gregorian one, and an event that comes round by the Hebrew date
-- =============================================================================
-- Owner (902) ב, 23 December 2026: a new capability gets its own plan key, off in every plan until the owner assigns it.
-- * Plan key `hebrew_dates` (flag): off in every sold plan, in every other plan and in app.plan_key_defaults(). Mirrored by
--   PLAN_VALUES / PLAN_KEY_FALLBACK in src/lib/plan-keys.ts and listed by public.plans_public after 'review_requests'
--   (a built capability of PLAN_CAPABILITIES; test 344's pin).
-- * The display (record cards: a contact's birth date and every date custom field of leads and contacts) is app-only,
--   through hebrewDateText() in src/features/calendar-days/holidays.ts, shown while the business holds the key.
-- * app.hebrew_anniversary(day, hebrew year): the Gregorian day on which a date comes round in a later Hebrew year
--   (= hebrewAnniversary(); shared fixture tests/unit/fixtures/hebrew-anniversary.json). Adar I falls in Adar of a common
--   year; Adar of a common year and Adar II fall in Adar II of a leap year; a 30th the month lacks falls on its 29th.
-- * The 'date_reached' trigger (AUT-03) takes an optional "calendar": "hebrew" in its trigger_config: the rule then runs
--   every year, on the day the field's date comes round by the Hebrew calendar (plus or minus the days), never in the
--   date's own Hebrew year. The run key carries the Hebrew year and still ends with the field's day, so AUT-06's facts and
--   still-holds checks (app.automation_run_facts / app.automation_event_still_holds) are unchanged. Without the key, or with
--   any other "calendar" value, a Hebrew rule runs nothing.
-- * A contact's birth date joins the fields a date rule may watch (app.automation_date_fields; DATE_TRIGGER_FIELDS).
-- * Trigger automations_hebrew_calendar (definer, outsider guard first): "calendar" is absent or 'hebrew' (hint
--   automation:calendar); a Hebrew rule is added, changed or switched on only with the key (hint feature:hebrew_dates);
--   switching it off, renaming it or deleting it stays allowed.
-- app.scheduled_date_reached is 020245's body plus the Hebrew branch; app.automation_template_problem is 021437's body plus
-- the builder's key trigger_calendar (tests/unit/platform-templates compares the list with ruleSchema).
-- No destructive statement, no row removal, no escaped code point; every statement is safe to run twice.

-- ----------------------------------------------------------------------------
-- The plan key: off everywhere (owner (902) ב)
-- ----------------------------------------------------------------------------
with delta as (
  select e.key, e.value as v
    from jsonb_each($delta$
{
  "personal": { "limits": {}, "features": { "hebrew_dates": false } },
  "basic": { "limits": {}, "features": { "hebrew_dates": false } },
  "pro": { "limits": {}, "features": { "hebrew_dates": false } },
  "business": { "limits": {}, "features": { "hebrew_dates": false } }
}
$delta$::jsonb) e
)
update public.plans p
   set limits = p.limits || (d.v -> 'limits'),
       features = p.features || (d.v -> 'features')
  from delta d
 where p.key = d.key
   and (p.limits, p.features) is distinct from (p.limits || (d.v -> 'limits'), p.features || (d.v -> 'features'));

update public.plans p
   set features = jsonb_build_object('hebrew_dates', false) || coalesce(p.features, '{}'::jsonb)
 where not (coalesce(p.features, '{}'::jsonb) ? 'hebrew_dates');

-- app.plan_key_defaults: 021663's body (with the keys of EXP-01 and lanes A and C) plus "hebrew_dates": false
CREATE OR REPLACE FUNCTION app.plan_key_defaults()
 RETURNS jsonb
 LANGUAGE sql
 IMMUTABLE
 SET search_path TO ''
AS $function$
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
    "automation_flows": false,
    "approvals": false,
    "record_sharing": false,
    "api_access": false,
    "webhook_intake": false,
    "whatsapp_inbox": false,
    "email_inbound": false,
    "ad_platforms": false,
    "recurring_auto_charge": false,
    "email_tracking": false,
    "accountant_access": false,
    "expenses": false,
    "customer_prices": false,
    "bulk_price_update": false,
    "coupons": false,
    "stage_checklists": false,
    "call_scripts": false,
    "forecast_categories": false,
    "hebrew_dates": false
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
    "max_quotes_per_month": 0,
    "max_api_requests_per_minute": 0,
    "max_api_requests_per_day": 0
  }
}
$json$::jsonb
$function$;
revoke all on function app.plan_key_defaults() from public, anon, authenticated;

-- public.plans_public: 021657's body (with the keys of EXP-01 and lane A) plus 'hebrew_dates' in the closed landing list after 'review_requests'
CREATE OR REPLACE FUNCTION public.plans_public()
 RETURNS jsonb
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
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
              'products', 'discounts', 'customer_prices', 'bulk_price_update', 'coupons', 'quotes', 'quote_reminders', 'documents', 'payments', 'collection', 'balances',
              'booking_page', 'booking_team_pages', 'business_card', 'public_page', 'prefill_links', 'qr_codes', 'site_widget', 'money_waiting',
              'daily_digest',
              'instant_reply', 'goals', 'campaign_costs', 'punch_cards', 'recurring_billing', 'recurring_auto_charge', 'segments', 'auto_reassign',
              'lead_distribution', 'meta_leads', 'email_inbound', 'email_tracking', 'meeting_reminders', 'signatures', 'sms', 'review_requests', 'hebrew_dates', 'orders', 'webhook_intake', 'api_access',
              'custom_reports', 'dashboards',
              'goals_per_rep', 'custom_roles', 'record_sharing', 'accountant_access', 'expenses', 'granular_permissions', 'validation_rules', 'computed_fields', 'approvals', 'branches', 'automation_flows', 'view_seats', 'remove_built_with'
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
$function$;
revoke all on function public.plans_public() from public, anon, authenticated, service_role;
grant execute on function public.plans_public() to anon, authenticated;

-- ----------------------------------------------------------------------------
-- The day a date comes round in a later Hebrew year (hebrewAnniversary())
-- ----------------------------------------------------------------------------
create or replace function app.hebrew_anniversary(p_day date, p_year integer) returns date
language plpgsql immutable
set search_path = ''
as $$
declare
  v_from record;
  v_lengths integer[];
  v_month integer;
  v_fixed bigint;
begin
  if p_day is null or p_year is null then
    return null;
  end if;
  select h.h_year, h.h_month, h.h_day into v_from from app.hebrew_date(p_day) h;
  if p_year <= v_from.h_year then
    return null;
  end if;
  v_lengths := app.hebrew_month_lengths(p_year);
  -- Adar I falls in Adar of a common year; Adar and Adar II stay month 7 (Adar II of a leap year)
  v_month := case when v_from.h_month = 6 and v_lengths[6] = 0 then 7 else v_from.h_month end;
  v_fixed := app.hebrew_new_year(p_year);
  for i in 1 .. v_month - 1 loop
    v_fixed := v_fixed + v_lengths[i];
  end loop;
  v_fixed := v_fixed + least(v_from.h_day, v_lengths[v_month]) - 1;
  return date '1970-01-01' + (v_fixed - 719163)::integer;
end;
$$;
revoke all on function app.hebrew_anniversary(date, integer) from public, anon, authenticated;

-- ----------------------------------------------------------------------------
-- A contact's birth date joins the date fields (020245's list plus contacts.birth_date)
-- ----------------------------------------------------------------------------
create or replace function app.automation_date_fields(p_entity text) returns text[]
language sql immutable
set search_path = ''
as $$
  select case p_entity
    when 'lead' then array['created_at']
    when 'contact' then array['created_at', 'birth_date']
    when 'company' then array['created_at']
    when 'deal' then array['created_at', 'expected_close_date', 'renewal_date', 'recurring_start_date']
    when 'task' then array['created_at', 'due_at']
    else array[]::text[]
  end
$$;
revoke all on function app.automation_date_fields(text) from public, anon, authenticated;

-- ----------------------------------------------------------------------------
-- A Hebrew date rule needs the key; "calendar" is absent or 'hebrew'
-- ----------------------------------------------------------------------------
create or replace function app.automations_hebrew_calendar() returns trigger
language plpgsql security definer
set search_path = ''
as $$
begin
  -- an outsider gets RLS's own refusal, and learns nothing about the plan
  if auth.uid() is not null and not app.can_manage_automations(new.organization_id) then
    return new;
  end if;
  if new.trigger_type is distinct from 'date_reached' or not (coalesce(new.trigger_config, '{}'::jsonb) ? 'calendar') then
    return new;
  end if;
  if new.trigger_config -> 'calendar' is distinct from '"hebrew"'::jsonb then
    raise exception 'unknown calendar' using errcode = 'P0001', hint = 'automation:calendar';
  end if;
  if (tg_op = 'INSERT'
      or old.trigger_config is distinct from new.trigger_config
      or old.trigger_type is distinct from new.trigger_type
      or (new.is_active and not old.is_active))
     and not app.org_has_feature(new.organization_id, 'hebrew_dates') then
    raise exception 'the plan does not include Hebrew dates' using errcode = 'P0001', hint = 'feature:hebrew_dates';
  end if;
  return new;
end;
$$;
revoke all on function app.automations_hebrew_calendar() from public, anon, authenticated;

create or replace trigger automations_hebrew_calendar before insert or update of trigger_type, trigger_config, is_active
  on public.automations for each row execute function app.automations_hebrew_calendar();

-- ----------------------------------------------------------------------------
-- The date rule's scan
-- ----------------------------------------------------------------------------
-- One 'date_reached' rule: the records whose date reaches today, once each (020245's body plus the Hebrew branch, HEB-04)
create or replace function app.scheduled_date_reached(p_auto public.automations) returns integer
language plpgsql security definer
set search_path = ''
as $$
declare
  v_entity text := p_auto.entity_type;
  v_table text := app.automation_table(p_auto.entity_type);
  v_field text := p_auto.trigger_config ->> 'field';
  v_direction text := p_auto.trigger_config ->> 'direction';
  v_days integer;
  v_zone text;
  v_local timestamp;
  v_today date;
  v_source date;
  v_day text;
  v_extra text := '';
  v_key text;
  v_type text;
  v_prefix text;
  v_row record;
  v_count integer := 0;
  v_page integer;
  v_scanned integer := 0;
  v_limit integer := app.scheduled_scan_limit();
  v_page_size integer := least(200, v_limit);
  v_after_id uuid;
  v_hebrew boolean := coalesce(p_auto.trigger_config, '{}'::jsonb) ? 'calendar';
  v_hyear integer;
  v_match text;
begin
  if v_table is null or v_field is null or v_direction not in ('before', 'after')
     or jsonb_typeof(p_auto.trigger_config -> 'days') is distinct from 'number'
     or (p_auto.trigger_config ->> 'days') !~ '^[0-9]{1,3}$' then
    return 0;
  end if;
  v_days := (p_auto.trigger_config ->> 'days')::int;
  if v_days > 365 then
    return 0;
  end if;
  -- HEB-04: a Hebrew rule only with the key and only with "calendar": "hebrew"
  if v_hebrew and (p_auto.trigger_config -> 'calendar' is distinct from '"hebrew"'::jsonb
                   or not app.org_has_feature(p_auto.organization_id, 'hebrew_dates')) then
    return 0;
  end if;

  select app.intake_zone(o.timezone) into v_zone from public.organizations o where o.id = p_auto.organization_id;
  v_zone := coalesce(v_zone, 'Asia/Jerusalem');
  v_local := now() at time zone v_zone;
  if extract(hour from v_local) < app.date_trigger_hour() then
    return 0;
  end if;
  v_today := v_local::date;
  -- the day the field must hold for the rule to run today
  v_source := case when v_direction = 'after' then v_today - v_days else v_today + v_days end;
  -- HEB-04: the day the date comes round this Hebrew year, and that year
  if v_hebrew then
    select h.h_year into v_hyear from app.hebrew_date(v_source) h;
  end if;

  -- the day of the field, as an SQL expression over the row t
  if v_field like 'cf:%' then
    if v_entity not in ('lead', 'contact', 'company', 'deal') then
      return 0;
    end if;
    v_key := substr(v_field, 4);
    select f.field_type into v_type from public.field_definitions f
     where f.organization_id = p_auto.organization_id and f.object_type = v_entity and f.key = v_key and f.is_active
       and f.field_type in ('date', 'datetime');
    if v_type is null then
      return 0;
    end if;
    v_day := format('app.automation_value_day(t.custom_fields ->> %L, %L, %L)', v_key, v_type, v_zone);
  elsif v_field = any (app.automation_date_fields(v_entity)) then
    if v_field in ('created_at', 'due_at') then
      v_day := format('(t.%I at time zone %L)::date', v_field, v_zone);
    else
      v_day := format('t.%I', v_field);
    end if;
  else
    return 0;
  end if;

  if v_entity = 'lead' then
    v_extra := ' and t.converted_at is null';
  elsif v_entity = 'deal' and v_field = 'expected_close_date' then
    v_extra := ' and t.status = ''open''';
  elsif v_entity = 'task' and v_field = 'due_at' then
    v_extra := ' and t.status = ''open''';
  end if;

  -- one occasion per rule setting, record and date
  v_prefix := 'date:' || v_field || ':' || v_direction || ':' || v_days || ':';
  -- the condition on the field's day, and the run key's last part (the field's own day, as for a Gregorian rule)
  v_match := v_day || ' = $2';
  if v_hebrew then
    -- one occasion per rule setting, Hebrew year, record and date
    v_prefix := 'hdate:' || v_field || ':' || v_direction || ':' || v_days || ':' || v_hyear || ':';
    v_match := format('app.hebrew_anniversary(%s, %s) = $2', v_day, v_hyear);
  end if;
  select c.after_id into v_after_id from app.scan_cursor_get(p_auto) c;
  loop
    v_page := 0;
    for v_row in execute format(
      'select t.id, (%s)::text as source_day from public.%I t
        where t.organization_id = $1 and t.deleted_at is null %s
          and %s
          and t.id > $3
          and not exists (select 1 from public.automation_runs r
                           where r.automation_id = $4 and r.run_key = $5 || t.id || '':'' || (%s)::text)
        order by t.id
        limit $6', v_day, v_table, v_extra, v_match, v_day)
      using p_auto.organization_id, v_source, v_after_id, p_auto.id, v_prefix, v_page_size
    loop
      v_page := v_page + 1;
      v_after_id := v_row.id;
      if app.execute_automation(p_auto, v_row.id, v_prefix || v_row.id || ':' || v_row.source_day) is not null then
        v_count := v_count + 1;
      end if;
    end loop;
    v_scanned := v_scanned + v_page;
    if v_page < v_page_size then
      -- the end of the list: the next run starts again from the first record
      perform app.scan_cursor_set(p_auto, '-infinity', '00000000-0000-0000-0000-000000000000');
      exit;
    end if;
    if v_scanned >= v_limit then
      perform app.scan_cursor_set(p_auto, '-infinity', v_after_id);
      exit;
    end if;
  end loop;
  return v_count;
end;
$$;
revoke all on function app.scheduled_date_reached(public.automations) from public, anon, authenticated;

-- ----------------------------------------------------------------------------
-- A platform automation template may carry the builder's new key trigger_calendar (021437's body plus that key)
-- ----------------------------------------------------------------------------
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
  return null;
end;
$$;
revoke all on function app.automation_template_problem(text, text, text, jsonb, jsonb) from public, anon, authenticated;
