-- =============================================================================
-- FLD-12: computed custom fields (a formula, a roll-up of linked records, a running number)
-- =============================================================================
-- Wave 4. Owner, 26 November 2026, answer (527) ב: the new plan key `computed_fields` is on from the Pro plan up (pro and
-- business on; personal and basic off); the fallback (app.plan_key_defaults) is off. Mirrored by PLAN_VALUES /
-- PLAN_KEY_FALLBACK in src/lib/plan-keys.ts (unit test plan-keys reads this file).
--
-- Three new custom field types. Their settings live in field_definitions.computed (null for every other type):
-- * formula {kind: 'formula', expression, format number|currency|percent, decimals 0..4}. A small closed grammar over the
--   record's OWN fields: numbers, + - * /, parentheses, round(x[, n]), days(from, to), if_empty(x, y), today(); fields by
--   key in braces ({f_xxx}, or {builtin:created_on}; a deal also {builtin:amount} in shekels and
--   {builtin:expected_close_date}). Inputs: active number, currency (in shekels), percent, rating, duration and date custom
--   fields of the same record type (app.formula_input_kind); never another computed field. Parsed by app.formula_parse
--   (tokens, then a recursive descent into a jsonb tree; codes formula:<code>), typed by app.formula_check (number | date;
--   the result must be a number) and evaluated by app.formula_eval (empty propagates; dividing by zero and any step past
--   10^15 is empty). Mirrored by src/features/computed-fields/formula.ts; both run tests/unit/fixtures/computed-formulas.json
--   (unit test computed-fields and db test 418, which also compares every parsed tree). No SQL is built from a formula.
--   WORKED OUT WHEN READ, never stored: public.computed_field_values reads the record under the reader's RLS and evaluates
--   it then. A formula's inputs are the record's own fields, so a value worked out at read time equals one recomputed on
--   every change of the record, with no stale value after the formula is edited and no bulk rewrite of existing records
--   (every such rewrite would touch updated_at, the audit log and the outbox of each record).
-- * rollup {kind: 'rollup', rollup}: one of a closed list per record type (app.computed_rollups = ROLLUPS in
--   src/features/computed-fields/config.ts): counts of open tasks, deals, won deals, contacts, deal contacts, and sums of
--   won and open deals' amounts (agorot). Worked out when read, by public.computed_field_values, UNDER THE READER'S RLS
--   (app.computed_rollup_values is invoker): a person sees the total of the linked records they may read, never a total
--   that includes rows hidden from them. Chosen over a total kept by the server: such a total, shown on the record, would
--   tell every reader of the record about deals and tasks they may not read. Bounded: at most 200 records a call
--   (hint computed_fields:too_many; the app pages its lists), one grouped indexed query per roll-up kind, and each record's
--   answer built once and aggregated (test 418 holds a time bound).
-- * A read never fails because of a record's data or a stored setting: a stored number past 10^15 is an empty input and an
--   input counts to 10 decimals (so no operation overflows), dividing by zero is empty, and every integer setting (round's
--   digits, decimals, a running number's start) must be written as a whole number and is read through a pattern check,
--   never a bare cast (a bad stored value reads as 0, or a start of 1).
-- * Accepted (review lows 4, 5): an automation condition or a saved list filter that names a formula or roll-up key is never
--   true (the value is not stored); and a new computed field that reuses the key of a deleted field inherits rules still
--   naming that key (only owners and admins write fields and rules).
-- * autonumber {kind: 'autonumber', prefix 0..10 characters, start 1..999,999,999}: a running number per business and
--   field, stored in custom_fields as a number (so lists sort and filter it). Given by the database to every record created
--   while the field is active (trigger <table>_custom_fields_computed, definer, from app.custom_field_numbers under its row
--   lock; a rolled-back insert gives its number back). Gap-tolerant: a number is never reused, so a record removed, purged
--   or merged away leaves a gap. Records that existed before the field get no number. Never changed afterwards, by anyone:
--   on every update the trigger puts the stored number back (a person's change is also refused, below); `start` is fixed.
-- For every writer, the trigger strips any formula or roll-up key and any foreign running-number value from custom_fields,
-- so nothing (intake, sample data, imports, conversion, merges, automations) stores a computed value.
-- * A person's write (app.check_custom_fields: the 021362 body plus the computed line) of a computed key is refused
--   (hint custom_field:computed). app.custom_value_ok (the 020905 body plus the computed line) answers false for the three
--   types, so conversion never copies them, an automation's set_field fails its step, and no default can be set.
-- * The definition (app.field_definitions_computed_check, definer, outsider guard first): the settings fit the type
--   (hint computed_field:invalid); a formula parses and types against the business's fields (computed_field:formula, the
--   code in the detail); a roll-up is from the list (computed_field:rollup); a running number's start never changes
--   (computed_field:start_fixed); no options, colours, default, condition, required, unique or read-only
--   (computed_field:settings); the type never changes to or from a computed type, nor a computed field's key or record type
--   (custom_field:type_locked); at most 20 computed fields per business and record type (computed_fields:max). A person's
--   insert, a change of `computed` and switching one on need the key (feature:computed_fields); renaming, switching off and
--   deleting never do. Values keep being worked out, and numbers given, after a downgrade.
-- * A computed field is never the controller of a FLD-09 condition, a lead score rule (LEAD-05), a validation rule (FLD-11)
--   or an important field (DQL-01): small invoker triggers refuse it (hint computed_field:not_allowed).
-- Every statement is safe to run twice; no statement deletes. The widened type check is added NOT VALID and validated in
-- the next migration (021402).

-- ----------------------------------------------------------------------------
-- The plan key: pro and business (owner (527) ב)
-- ----------------------------------------------------------------------------
with delta as (
  select e.key, e.value as v
    from jsonb_each($delta$
{
  "personal": { "limits": {}, "features": { "computed_fields": false } },
  "basic": { "limits": {}, "features": { "computed_fields": false } },
  "pro": { "limits": {}, "features": { "computed_fields": true } },
  "business": { "limits": {}, "features": { "computed_fields": true } }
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
   set features = jsonb_build_object('computed_fields', false) || coalesce(p.features, '{}'::jsonb)
 where not (coalesce(p.features, '{}'::jsonb) ? 'computed_fields');

-- the value of a wave 2 key that a plan does not hold: the most restrictive (021397's body plus computed_fields)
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
    "computed_fields": false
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
-- The types and the settings column
-- ----------------------------------------------------------------------------
alter table public.field_definitions drop constraint if exists field_definitions_field_type_check;
alter table public.field_definitions add constraint field_definitions_field_type_check check (field_type in (
  'text', 'long_text', 'number', 'currency', 'percent', 'rating',
  'select', 'multi_select', 'checkbox', 'date', 'datetime',
  'phone', 'email', 'url', 'il_id', 'il_company_id', 'user',
  'rich_text', 'duration', 'status',
  'address', 'record_link', 'file',
  'formula', 'rollup', 'autonumber')) not valid;

-- FLD-12: a computed field's settings (checked by app.field_definitions_computed_check); null for every other type
alter table public.field_definitions add column if not exists computed jsonb;

-- ----------------------------------------------------------------------------
-- The formula: tokens, tree, types, value (pure; = src/features/computed-fields/formula.ts)
-- ----------------------------------------------------------------------------
-- The tokens of a formula as a jsonb array: {t:'num', v}, {t:'ref', k}, {t:'id', v (lower case)}, {t:'+'|'-'|'*'|'/'|'('|')'|','}.
-- Raises 'formula:syntax' or 'formula:too_many_tokens'.
create or replace function app.formula_tokens(p_text text) returns jsonb
language plpgsql immutable
set search_path = ''
as $$
declare
  v_tokens jsonb := '[]'::jsonb;
  v_pos integer := 1;
  v_len integer := char_length(p_text);
  v_c text;
  v_rest text;
  v_end integer;
  v_key text;
  v_match text;
  v_next text;
begin
  while v_pos <= v_len loop
    v_c := substr(p_text, v_pos, 1);
    if v_c in (' ', chr(9), chr(13), chr(10)) then
      v_pos := v_pos + 1;
      continue;
    end if;
    v_rest := substr(p_text, v_pos);
    if v_c = '{' then
      v_end := strpos(v_rest, '}');
      if v_end = 0 then
        raise exception 'formula:syntax';
      end if;
      v_key := substr(v_rest, 2, v_end - 2);
      if v_key !~ '^(builtin:[a-z_]{1,40}|[a-z][a-z0-9_]{0,39})$' then
        raise exception 'formula:syntax';
      end if;
      v_tokens := v_tokens || jsonb_build_array(jsonb_build_object('t', 'ref', 'k', v_key));
      v_pos := v_pos + v_end;
    elsif v_c ~ '^[0-9]$' then
      v_match := substring(v_rest from '^[0-9]{1,15}(?:[.][0-9]{1,15})?');
      v_next := substr(v_rest, char_length(v_match) + 1, 1);
      if v_next ~ '^[0-9.]$' then
        raise exception 'formula:syntax';
      end if;
      v_tokens := v_tokens || jsonb_build_array(jsonb_build_object('t', 'num', 'v', v_match::numeric));
      v_pos := v_pos + char_length(v_match);
    elsif v_c ~ '^[A-Za-z_]$' then
      v_match := substring(v_rest from '^[A-Za-z_]+');
      v_tokens := v_tokens || jsonb_build_array(jsonb_build_object('t', 'id', 'v', lower(v_match)));
      v_pos := v_pos + char_length(v_match);
    elsif strpos('+-*/(),', v_c) > 0 then
      v_tokens := v_tokens || jsonb_build_array(jsonb_build_object('t', v_c));
      v_pos := v_pos + 1;
    else
      raise exception 'formula:syntax';
    end if;
    if jsonb_array_length(v_tokens) > 200 then
      raise exception 'formula:too_many_tokens';
    end if;
  end loop;
  return v_tokens;
end;
$$;
revoke all on function app.formula_tokens(text) from public, anon;
grant execute on function app.formula_tokens(text) to authenticated;

-- One level of the descent from token p_pos: 0 = expr, 1 = term, 2 = unary, 3 = primary. Answers {n: tree, p: next token}.
-- Raises 'formula:<code>'.
create or replace function app.formula_parse_level(p_tokens jsonb, p_pos integer, p_level integer, p_depth integer) returns jsonb
language plpgsql immutable
set search_path = ''
as $$
declare
  v_pos integer := p_pos;
  v_r jsonb;
  v_left jsonb;
  v_op text;
  v_t jsonb;
  v_name text;
  v_args jsonb := '[]'::jsonb;
  v_count integer;
  v_digits jsonb;
begin
  if p_level in (0, 1) then
    v_r := app.formula_parse_level(p_tokens, v_pos, p_level + 1, p_depth);
    v_left := v_r -> 'n';
    v_pos := (v_r ->> 'p')::integer;
    loop
      v_op := p_tokens -> v_pos ->> 't';
      exit when v_op is null
             or (p_level = 0 and v_op not in ('+', '-'))
             or (p_level = 1 and v_op not in ('*', '/'));
      v_r := app.formula_parse_level(p_tokens, v_pos + 1, p_level + 1, p_depth);
      v_left := jsonb_build_object('t', 'op', 'o', v_op, 'a', v_left, 'b', v_r -> 'n');
      v_pos := (v_r ->> 'p')::integer;
    end loop;
    return jsonb_build_object('n', v_left, 'p', v_pos);
  end if;

  if p_level = 2 then
    if p_depth > 20 then
      raise exception 'formula:too_deep';
    end if;
    if p_tokens -> v_pos ->> 't' = '-' then
      v_r := app.formula_parse_level(p_tokens, v_pos + 1, 2, p_depth + 1);
      return jsonb_build_object('n', jsonb_build_object('t', 'neg', 'a', v_r -> 'n'), 'p', v_r -> 'p');
    end if;
    return app.formula_parse_level(p_tokens, v_pos, 3, p_depth);
  end if;

  -- primary
  v_t := p_tokens -> v_pos;
  if v_t is null then
    raise exception 'formula:syntax';
  end if;
  v_pos := v_pos + 1;
  if v_t ->> 't' = 'num' then
    return jsonb_build_object('n', jsonb_build_object('t', 'num', 'v', v_t -> 'v'), 'p', v_pos);
  end if;
  if v_t ->> 't' = 'ref' then
    return jsonb_build_object('n', jsonb_build_object('t', 'ref', 'k', v_t -> 'k'), 'p', v_pos);
  end if;
  if v_t ->> 't' = '(' then
    v_r := app.formula_parse_level(p_tokens, v_pos, 0, p_depth + 1);
    v_pos := (v_r ->> 'p')::integer;
    if p_tokens -> v_pos ->> 't' is distinct from ')' then
      raise exception 'formula:syntax';
    end if;
    return jsonb_build_object('n', v_r -> 'n', 'p', v_pos + 1);
  end if;
  if v_t ->> 't' = 'id' then
    v_name := v_t ->> 'v';
    if v_name not in ('round', 'days', 'if_empty', 'today') then
      raise exception 'formula:unknown_function';
    end if;
    if p_tokens -> v_pos ->> 't' is distinct from '(' then
      raise exception 'formula:syntax';
    end if;
    v_pos := v_pos + 1;
    if p_tokens -> v_pos ->> 't' = ')' then
      v_pos := v_pos + 1;
    else
      loop
        v_r := app.formula_parse_level(p_tokens, v_pos, 0, p_depth + 1);
        v_args := v_args || jsonb_build_array(v_r -> 'n');
        v_pos := (v_r ->> 'p')::integer;
        if p_tokens -> v_pos ->> 't' = ',' then
          v_pos := v_pos + 1;
          continue;
        end if;
        if p_tokens -> v_pos ->> 't' is distinct from ')' then
          raise exception 'formula:syntax';
        end if;
        v_pos := v_pos + 1;
        exit;
      end loop;
    end if;
    v_count := jsonb_array_length(v_args);
    if (v_name = 'round' and v_count not between 1 and 2)
       or (v_name in ('days', 'if_empty') and v_count <> 2)
       or (v_name = 'today' and v_count <> 0) then
      raise exception 'formula:arity';
    end if;
    if v_name = 'round' and v_count = 2 then
      v_digits := v_args -> 1;
      -- written as a whole number (2, never 2.0): the readers cast the text to an integer
      if v_digits ->> 't' <> 'num'
         or (v_digits ->> 'v') !~ '^[0-9]+$'
         or (v_digits ->> 'v')::numeric > 4 then
        raise exception 'formula:round_digits';
      end if;
    end if;
    return jsonb_build_object('n', jsonb_build_object('t', 'fn', 'f', v_name, 'args', v_args), 'p', v_pos);
  end if;
  raise exception 'formula:syntax';
end;
$$;
revoke all on function app.formula_parse_level(jsonb, integer, integer, integer) from public, anon;
grant execute on function app.formula_parse_level(jsonb, integer, integer, integer) to authenticated;

-- Every field reference of a tree, left to right (repeats kept)
create or replace function app.formula_refs(p_node jsonb) returns text[]
language plpgsql immutable
set search_path = ''
as $$
declare
  v_out text[] := '{}';
  v_arg jsonb;
begin
  case p_node ->> 't'
    when 'ref' then
      return array[p_node ->> 'k'];
    when 'neg' then
      return app.formula_refs(p_node -> 'a');
    when 'op' then
      return app.formula_refs(p_node -> 'a') || app.formula_refs(p_node -> 'b');
    when 'fn' then
      for v_arg in select a from jsonb_array_elements(p_node -> 'args') a loop
        v_out := v_out || app.formula_refs(v_arg);
      end loop;
      return v_out;
    else
      return v_out;
  end case;
end;
$$;
revoke all on function app.formula_refs(jsonb) from public, anon;
grant execute on function app.formula_refs(jsonb) to authenticated;

-- The tree of a formula as {ast}, or the first problem as {error: code} (= parseFormula). Never raises on bad input.
create or replace function app.formula_parse(p_text text) returns jsonb
language plpgsql immutable
set search_path = ''
as $$
declare
  v_tokens jsonb;
  v_r jsonb;
begin
  if p_text is null then
    return jsonb_build_object('error', 'syntax');
  end if;
  if char_length(p_text) > 500 then
    return jsonb_build_object('error', 'too_long');
  end if;
  begin
    v_tokens := app.formula_tokens(p_text);
    v_r := app.formula_parse_level(v_tokens, 0, 0, 0);
    if (v_r ->> 'p')::integer < jsonb_array_length(v_tokens) then
      raise exception 'formula:syntax';
    end if;
    if cardinality(app.formula_refs(v_r -> 'n')) > 20 then
      raise exception 'formula:too_many_fields';
    end if;
  exception when raise_exception then
    if sqlerrm like 'formula:%' then
      return jsonb_build_object('error', substr(sqlerrm, 9));
    end if;
    raise;
  end;
  return jsonb_build_object('ast', v_r -> 'n');
end;
$$;
revoke all on function app.formula_parse(text) from public, anon;
grant execute on function app.formula_parse(text) to authenticated;

-- The type of a tree ('number' | 'date') given the inputs' types {key: type}; raises 'formula:unknown_field' | 'formula:type'
create or replace function app.formula_type(p_node jsonb, p_types jsonb) returns text
language plpgsql immutable
set search_path = ''
as $$
declare
  v_first text;
begin
  case p_node ->> 't'
    when 'num' then
      return 'number';
    when 'ref' then
      if coalesce(p_types ->> (p_node ->> 'k'), '') not in ('number', 'date') then
        raise exception 'formula:unknown_field';
      end if;
      return p_types ->> (p_node ->> 'k');
    when 'neg' then
      if app.formula_type(p_node -> 'a', p_types) <> 'number' then
        raise exception 'formula:type';
      end if;
      return 'number';
    when 'op' then
      if app.formula_type(p_node -> 'a', p_types) <> 'number' then
        raise exception 'formula:type';
      end if;
      if app.formula_type(p_node -> 'b', p_types) <> 'number' then
        raise exception 'formula:type';
      end if;
      return 'number';
    when 'fn' then
      if p_node ->> 'f' = 'today' then
        return 'date';
      elsif p_node ->> 'f' = 'round' then
        if app.formula_type(p_node -> 'args' -> 0, p_types) <> 'number' then
          raise exception 'formula:type';
        end if;
        return 'number';
      elsif p_node ->> 'f' = 'days' then
        if app.formula_type(p_node -> 'args' -> 0, p_types) <> 'date' then
          raise exception 'formula:type';
        end if;
        if app.formula_type(p_node -> 'args' -> 1, p_types) <> 'date' then
          raise exception 'formula:type';
        end if;
        return 'number';
      end if;
      v_first := app.formula_type(p_node -> 'args' -> 0, p_types);
      if app.formula_type(p_node -> 'args' -> 1, p_types) <> v_first then
        raise exception 'formula:type';
      end if;
      return v_first;
    else
      raise exception 'formula:syntax';
  end case;
end;
$$;
revoke all on function app.formula_type(jsonb, jsonb) from public, anon;
grant execute on function app.formula_type(jsonb, jsonb) to authenticated;

-- Null when the tree fits and gives a number; else the first problem's code (= checkFormula)
create or replace function app.formula_check(p_ast jsonb, p_types jsonb) returns text
language plpgsql immutable
set search_path = ''
as $$
begin
  if app.formula_type(p_ast, coalesce(p_types, '{}'::jsonb)) <> 'number' then
    return 'result_type';
  end if;
  return null;
exception when raise_exception then
  if sqlerrm like 'formula:%' then
    return substr(sqlerrm, 9);
  end if;
  raise;
end;
$$;
revoke all on function app.formula_check(jsonb, jsonb) from public, anon;
grant execute on function app.formula_check(jsonb, jsonb) to authenticated;

-- A value of a checked tree (= evaluateFormula): a jsonb number, a date as text, or SQL null for empty. Never raises.
create or replace function app.formula_eval(p_node jsonb, p_values jsonb, p_today date) returns jsonb
language plpgsql immutable
set search_path = ''
as $$
declare
  v_a jsonb;
  v_b jsonb;
  v_x numeric;
  v_y numeric;
  v_r numeric;
  v_from date;
  v_to date;
begin
  case p_node ->> 't'
    when 'num' then
      return p_node -> 'v';
    when 'ref' then
      v_a := p_values -> (p_node ->> 'k');
      if jsonb_typeof(v_a) = 'number' then
        -- a stored value past 10^15 is empty, and an input counts to 10 decimals, so no record's data can make an
        -- operation overflow or fail
        v_x := (v_a #>> '{}')::numeric;
        if abs(v_x) > 1e15 then
          return null;
        end if;
        return to_jsonb(round(v_x, 10));
      end if;
      -- text is a value only as a date (a text stored in a number field is empty, so if_empty falls back)
      return case when app.formula_date(v_a) is not null then v_a end;
    when 'neg' then
      v_a := app.formula_eval(p_node -> 'a', p_values, p_today);
      if jsonb_typeof(v_a) is distinct from 'number' then
        return null;
      end if;
      v_r := -(v_a #>> '{}')::numeric;
    when 'op' then
      v_a := app.formula_eval(p_node -> 'a', p_values, p_today);
      v_b := app.formula_eval(p_node -> 'b', p_values, p_today);
      if jsonb_typeof(v_a) is distinct from 'number' or jsonb_typeof(v_b) is distinct from 'number' then
        return null;
      end if;
      v_x := (v_a #>> '{}')::numeric;
      v_y := (v_b #>> '{}')::numeric;
      v_r := case p_node ->> 'o'
               when '+' then v_x + v_y
               when '-' then v_x - v_y
               when '*' then v_x * v_y
               when '/' then case when v_y = 0 then null else v_x / v_y end
             end;
    when 'fn' then
      if p_node ->> 'f' = 'today' then
        return to_jsonb(to_char(p_today, 'YYYY-MM-DD'));
      elsif p_node ->> 'f' = 'round' then
        v_a := app.formula_eval(p_node -> 'args' -> 0, p_values, p_today);
        if jsonb_typeof(v_a) is distinct from 'number' then
          return null;
        end if;
        v_r := round((v_a #>> '{}')::numeric,
                     case when (p_node -> 'args' -> 1 ->> 'v') ~ '^[0-4]$' then (p_node -> 'args' -> 1 ->> 'v')::integer else 0 end);
      elsif p_node ->> 'f' = 'days' then
        v_a := app.formula_eval(p_node -> 'args' -> 0, p_values, p_today);
        v_b := app.formula_eval(p_node -> 'args' -> 1, p_values, p_today);
        v_from := app.formula_date(v_a);
        v_to := app.formula_date(v_b);
        if v_from is null or v_to is null then
          return null;
        end if;
        v_r := v_to - v_from;
      else
        v_a := app.formula_eval(p_node -> 'args' -> 0, p_values, p_today);
        if v_a is not null then
          return v_a;
        end if;
        return app.formula_eval(p_node -> 'args' -> 1, p_values, p_today);
      end if;
    else
      return null;
  end case;
  if v_r is null or abs(v_r) > 1e15 then
    return null;
  end if;
  return to_jsonb(v_r);
end;
$$;
revoke all on function app.formula_eval(jsonb, jsonb, date) from public, anon;
grant execute on function app.formula_eval(jsonb, jsonb, date) to authenticated;

-- A date value (YYYY-MM-DD text of a real day), else null
create or replace function app.formula_date(p_value jsonb) returns date
language plpgsql immutable
set search_path = ''
as $$
declare
  v_text text;
  v_date date;
begin
  if jsonb_typeof(p_value) is distinct from 'string' then
    return null;
  end if;
  v_text := p_value #>> '{}';
  if v_text !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' then
    return null;
  end if;
  v_date := to_date(v_text, 'YYYY-MM-DD');
  -- an impossible day (2026-02-30) is not a date, whether to_date refuses it or rolls it over
  if to_char(v_date, 'YYYY-MM-DD') <> v_text then
    return null;
  end if;
  return v_date;
exception when others then
  return null;
end;
$$;
revoke all on function app.formula_date(jsonb) from public, anon;
grant execute on function app.formula_date(jsonb) to authenticated;

-- What a custom field type enters a formula as (= FORMULA_INPUT_TYPES); null = not an input
create or replace function app.formula_input_kind(p_field_type text) returns text
language sql immutable
set search_path = ''
as $$
  select case p_field_type
    -- formula-inputs
    when 'number' then 'number'
    when 'currency' then 'number'
    when 'percent' then 'number'
    when 'rating' then 'number'
    when 'duration' then 'number'
    when 'date' then 'date'
    -- end formula-inputs
  end
$$;
revoke all on function app.formula_input_kind(text) from public, anon;
grant execute on function app.formula_input_kind(text) to authenticated;

-- The built-in fields a formula may read, with their types (= FORMULA_BUILTINS)
create or replace function app.formula_builtins(p_type text) returns jsonb
language sql immutable
set search_path = ''
as $$
  select case p_type
    when 'lead' then $b${"builtin:created_on": "date"}$b$::jsonb
    when 'contact' then $b${"builtin:created_on": "date"}$b$::jsonb
    when 'company' then $b${"builtin:created_on": "date"}$b$::jsonb
    when 'deal' then $b${"builtin:created_on": "date", "builtin:amount": "number", "builtin:expected_close_date": "date"}$b$::jsonb
    else '{}'::jsonb
  end
$$;
revoke all on function app.formula_builtins(text) from public, anon;
grant execute on function app.formula_builtins(text) to authenticated;

-- The inputs' types of a business's record type: the built-ins and its active, non-computed input fields
create or replace function app.formula_types(p_org uuid, p_type text) returns jsonb
language sql stable
set search_path = ''
as $$
  select app.formula_builtins(p_type)
         || coalesce((select jsonb_object_agg(d.key, app.formula_input_kind(d.field_type))
                        from public.field_definitions d
                       where d.organization_id = p_org and d.object_type = p_type and d.is_active
                         and app.formula_input_kind(d.field_type) is not null), '{}'::jsonb)
$$;
revoke all on function app.formula_types(uuid, text) from public, anon;
grant execute on function app.formula_types(uuid, text) to authenticated;

-- The values a formula reads from a row (to_jsonb of the record): input custom fields by p_types (a currency in shekels,
-- a date only when it is a real day) and the built-ins (the day the record was created in the business's zone; a deal's
-- amount in shekels and its expected close date)
create or replace function app.formula_inputs(p_type text, p_row jsonb, p_fields jsonb, p_zone text) returns jsonb
language plpgsql stable
set search_path = ''
as $$
declare
  v_out jsonb := '{}'::jsonb;
  v_key text;
  v_field_type text;
  v_value jsonb;
begin
  for v_key, v_field_type in select e.key, e.value #>> '{}' from jsonb_each(coalesce(p_fields, '{}'::jsonb)) e loop
    v_value := p_row -> 'custom_fields' -> v_key;
    if app.formula_input_kind(v_field_type) = 'number' and jsonb_typeof(v_value) = 'number'
       and abs((v_value #>> '{}')::numeric) <= 1e15 then
      v_out := v_out || jsonb_build_object(v_key, case when v_field_type = 'currency'
                                                      then to_jsonb((v_value #>> '{}')::numeric / 100) else v_value end);
    elsif app.formula_input_kind(v_field_type) = 'date' and app.formula_date(v_value) is not null then
      v_out := v_out || jsonb_build_object(v_key, v_value);
    end if;
  end loop;
  if p_row ->> 'created_at' is not null then
    v_out := v_out || jsonb_build_object('builtin:created_on',
      to_char(((p_row ->> 'created_at')::timestamptz at time zone coalesce(p_zone, 'Asia/Jerusalem'))::date, 'YYYY-MM-DD'));
  end if;
  if p_type = 'deal' then
    if jsonb_typeof(p_row -> 'amount_agorot') = 'number' then
      v_out := v_out || jsonb_build_object('builtin:amount', (p_row ->> 'amount_agorot')::numeric / 100);
    end if;
    if app.formula_date(p_row -> 'expected_close_date') is not null then
      v_out := v_out || jsonb_build_object('builtin:expected_close_date', p_row -> 'expected_close_date');
    end if;
  end if;
  return v_out;
end;
$$;
revoke all on function app.formula_inputs(text, jsonb, jsonb, text) from public, anon;
grant execute on function app.formula_inputs(text, jsonb, jsonb, text) to authenticated;

-- ----------------------------------------------------------------------------
-- Roll-ups (closed; = ROLLUPS in src/features/computed-fields/config.ts): {key: count | money}
-- ----------------------------------------------------------------------------
create or replace function app.computed_rollups(p_type text) returns jsonb
language sql immutable
set search_path = ''
as $$
  select case p_type
    when 'lead' then $r${"open_tasks_count": "count"}$r$::jsonb
    when 'contact' then $r${"deals_count": "count", "deals_won_count": "count", "deals_won_amount": "money", "deals_open_amount": "money", "open_tasks_count": "count"}$r$::jsonb
    when 'company' then $r${"contacts_count": "count", "deals_count": "count", "deals_won_count": "count", "deals_won_amount": "money", "deals_open_amount": "money", "open_tasks_count": "count"}$r$::jsonb
    when 'deal' then $r${"open_tasks_count": "count", "contacts_count": "count"}$r$::jsonb
    else '{}'::jsonb
  end
$$;
revoke all on function app.computed_rollups(text) from public, anon;
grant execute on function app.computed_rollups(text) to authenticated;

-- One roll-up's values {record id: number} for the given records, read UNDER THE CALLER'S RLS (security invoker on purpose:
-- only linked rows the caller reads are counted). Records with nothing linked are missing (the caller shows 0). Every
-- condition is on a uuid column with a leakproof `=` (CLAUDE.md "Indexes under RLS"), so the composite FK indexes serve it.
create or replace function app.computed_rollup_values(p_org uuid, p_type text, p_rollup text, p_ids uuid[]) returns jsonb
language plpgsql stable
set search_path = ''
as $$
declare
  v_col text := case p_type when 'lead' then 'lead_id' when 'contact' then 'contact_id'
                            when 'company' then 'company_id' when 'deal' then 'deal_id' end;
  v_out jsonb;
begin
  if v_col is null or p_ids is null or cardinality(p_ids) = 0 or not (app.computed_rollups(p_type) ? p_rollup) then
    return '{}'::jsonb;
  end if;
  if p_rollup = 'open_tasks_count' then
    execute format('select jsonb_object_agg(x, n) from (select t.%1$I as x, count(*) as n from public.tasks t
                     where t.organization_id = $1 and t.%1$I = any ($2) and t.status = ''open'' and t.deleted_at is null
                     group by t.%1$I) s', v_col)
      into v_out using p_org, p_ids;
  elsif p_rollup in ('deals_count', 'deals_won_count', 'deals_won_amount', 'deals_open_amount') and p_type in ('contact', 'company') then
    execute format('select jsonb_object_agg(x, n) from (select d.%1$I as x, %2$s as n from public.deals d
                     where d.organization_id = $1 and d.%1$I = any ($2) and d.deleted_at is null %3$s
                     group by d.%1$I) s',
                   v_col,
                   case when p_rollup like '%amount' then 'sum(d.amount_agorot)' else 'count(*)' end,
                   case p_rollup when 'deals_won_count' then 'and d.status = ''won'''
                                 when 'deals_won_amount' then 'and d.status = ''won'''
                                 when 'deals_open_amount' then 'and d.status = ''open'''
                                 else '' end)
      into v_out using p_org, p_ids;
  elsif p_rollup = 'contacts_count' and p_type = 'company' then
    select jsonb_object_agg(x, n) into v_out
      from (select c.company_id as x, count(*) as n from public.contacts c
             where c.organization_id = p_org and c.company_id = any (p_ids) and c.deleted_at is null
             group by c.company_id) s;
  elsif p_rollup = 'contacts_count' and p_type = 'deal' then
    select jsonb_object_agg(x, n) into v_out
      from (select dc.deal_id as x, count(*) as n
              from public.deal_contacts dc
              join public.contacts c on c.organization_id = dc.organization_id and c.id = dc.contact_id and c.deleted_at is null
             where dc.organization_id = p_org and dc.deal_id = any (p_ids)
             group by dc.deal_id) s;
  end if;
  return coalesce(v_out, '{}'::jsonb);
end;
$$;
revoke all on function app.computed_rollup_values(uuid, text, text, uuid[]) from public, anon;
grant execute on function app.computed_rollup_values(uuid, text, text, uuid[]) to authenticated;

-- ----------------------------------------------------------------------------
-- The definition
-- ----------------------------------------------------------------------------
-- Is this key a computed field of the business and record type? (invoker: members read definitions)
create or replace function app.computed_field_key(p_org uuid, p_type text, p_key text) returns boolean
language sql stable
set search_path = ''
as $$
  select exists (select 1 from public.field_definitions d
                  where d.organization_id = p_org and d.object_type = p_type and d.key = p_key
                    and d.field_type in ('formula', 'rollup', 'autonumber'))
$$;
revoke all on function app.computed_field_key(uuid, text, text) from public, anon;
grant execute on function app.computed_field_key(uuid, text, text) to authenticated;

create or replace function app.field_definitions_computed_check() returns trigger
language plpgsql security definer
set search_path = ''
as $$
declare
  v_computed boolean := new.field_type in ('formula', 'rollup', 'autonumber');
  v_c jsonb := new.computed;
  v_kind text;
  v_parsed jsonb;
  v_code text;
  v_cond_field text;
begin
  -- RVW-23: an outsider gets RLS's plain 42501 and learns nothing about another business
  if auth.uid() is not null and not app.is_admin(new.organization_id) then
    return new;
  end if;
  if tg_op = 'UPDATE'
     and ((new.field_type is distinct from old.field_type
           and (v_computed or old.field_type in ('formula', 'rollup', 'autonumber')))
          or (old.field_type in ('formula', 'rollup', 'autonumber')
              and (new.key is distinct from old.key or new.object_type is distinct from old.object_type))) then
    raise exception 'the type of this field cannot change' using errcode = 'P0001', hint = 'custom_field:type_locked';
  end if;

  -- a condition (FLD-09) never reads a computed field (its value is not stored, or never changes)
  if new.condition is not null and jsonb_typeof(new.condition) = 'object' then
    foreach v_cond_field in array array[new.condition ->> 'field', new.condition -> 'or' ->> 'field'] loop
      if v_cond_field is not null and app.computed_field_key(new.organization_id, new.object_type, v_cond_field) then
        raise exception 'a computed field cannot be used here' using errcode = 'P0001', hint = 'computed_field:not_allowed';
      end if;
    end loop;
  end if;

  if not v_computed then
    if v_c is not null and jsonb_typeof(v_c) <> 'null' then
      raise exception 'only a computed field has computed settings' using errcode = 'P0001', hint = 'computed_field:invalid';
    end if;
    return new;
  end if;

  -- none of the settings of a field a person fills in
  if new.is_required or new.is_unique or new.is_read_only
     or (new.default_value is not null and jsonb_typeof(new.default_value) <> 'null')
     or (new.condition is not null and jsonb_typeof(new.condition) <> 'null')
     or coalesce(new.options, '[]'::jsonb) <> '[]'::jsonb
     or coalesce(new.option_colors, '{}'::jsonb) <> '{}'::jsonb
     or new.link_target is not null then
    raise exception 'a computed field has no such setting' using errcode = 'P0001', hint = 'computed_field:settings';
  end if;

  -- the settings fit the type
  v_kind := v_c ->> 'kind';
  if coalesce(jsonb_typeof(v_c), '') <> 'object' or v_kind is distinct from new.field_type then
    raise exception 'malformed computed settings' using errcode = 'P0001', hint = 'computed_field:invalid';
  end if;
  if v_kind = 'formula' then
    if exists (select 1 from jsonb_object_keys(v_c) k where k not in ('kind', 'expression', 'format', 'decimals'))
       or coalesce(jsonb_typeof(v_c -> 'expression'), '') <> 'string'
       or coalesce(v_c ->> 'format', '') not in ('number', 'currency', 'percent')
       or coalesce(jsonb_typeof(v_c -> 'decimals'), '') <> 'number'
       -- a whole number written as such (2, never 2.0): the readers cast the text
       or (v_c ->> 'decimals') !~ '^[0-4]$' then
      raise exception 'malformed formula settings' using errcode = 'P0001', hint = 'computed_field:invalid';
    end if;
    v_parsed := app.formula_parse(v_c ->> 'expression');
    v_code := v_parsed ->> 'error';
    if v_code is null then
      v_code := app.formula_check(v_parsed -> 'ast', app.formula_types(new.organization_id, new.object_type));
    end if;
    if v_code is not null then
      -- OPS-05: the detail is a code, never a value
      raise exception 'the formula is not valid' using errcode = 'P0001', hint = 'computed_field:formula', detail = v_code;
    end if;
  elsif v_kind = 'rollup' then
    if exists (select 1 from jsonb_object_keys(v_c) k where k not in ('kind', 'rollup'))
       or coalesce(jsonb_typeof(v_c -> 'rollup'), '') <> 'string'
       or not (app.computed_rollups(new.object_type) ? (v_c ->> 'rollup')) then
      raise exception 'an unknown roll-up' using errcode = 'P0001', hint = 'computed_field:rollup';
    end if;
  else
    if exists (select 1 from jsonb_object_keys(v_c) k where k not in ('kind', 'prefix', 'start'))
       or coalesce(jsonb_typeof(v_c -> 'prefix'), '') <> 'string'
       or char_length(v_c ->> 'prefix') > 10
       or (v_c ->> 'prefix') ~ '[[:cntrl:]]'
       or (v_c ->> 'prefix') <> btrim(v_c ->> 'prefix')
       or coalesce(jsonb_typeof(v_c -> 'start'), '') <> 'number'
       -- a whole number written as such (5, never 5.0): the insert trigger casts the text
       or (v_c ->> 'start') !~ '^[1-9][0-9]{0,8}$' then
      raise exception 'malformed running number settings' using errcode = 'P0001', hint = 'computed_field:invalid';
    end if;
    if tg_op = 'UPDATE' and old.computed ->> 'start' is distinct from v_c ->> 'start' then
      raise exception 'the first number cannot change' using errcode = 'P0001', hint = 'computed_field:start_fixed';
    end if;
  end if;

  -- a person needs the key to add one, change its settings or switch it on (renaming, switching off, deleting: never)
  if auth.uid() is not null
     and (tg_op = 'INSERT' or new.computed is distinct from old.computed or (new.is_active and not old.is_active))
     and not coalesce(app.org_has_feature(new.organization_id, 'computed_fields'), false) then
    raise exception 'computed fields are not in the plan' using errcode = 'P0001', hint = 'feature:computed_fields';
  end if;

  if tg_op = 'INSERT' then
    -- one insert at a time per business, so two cannot both pass the count
    perform pg_advisory_xact_lock(hashtextextended('computed_fields:' || new.organization_id::text, 0));
    if (select count(*) from public.field_definitions d
         where d.organization_id = new.organization_id and d.object_type = new.object_type
           and d.field_type in ('formula', 'rollup', 'autonumber')) >= 20 then
      raise exception 'too many computed fields' using errcode = 'P0001', hint = 'computed_fields:max';
    end if;
  end if;
  return new;
end;
$$;
revoke all on function app.field_definitions_computed_check() from public, anon, authenticated;
create or replace trigger field_definitions_computed_check before insert or update on public.field_definitions
  for each row execute function app.field_definitions_computed_check();

-- A lead score rule (LEAD-05), a validation rule (FLD-11) or an important field (DQL-01) never reads a computed field
-- (invoker: the definitions are read under the writer's RLS, members read them)
create or replace function app.lead_score_rules_computed() returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if new.field like 'cf:%' and app.computed_field_key(new.organization_id, 'lead', substr(new.field, 4)) then
    raise exception 'a computed field cannot be used here' using errcode = 'P0001', hint = 'computed_field:not_allowed';
  end if;
  return new;
end;
$$;
revoke all on function app.lead_score_rules_computed() from public, anon;
grant execute on function app.lead_score_rules_computed() to authenticated;
create or replace trigger lead_score_rules_computed before insert or update on public.lead_score_rules
  for each row execute function app.lead_score_rules_computed();

create or replace function app.validation_rules_computed() returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if jsonb_typeof(new.conditions) = 'array'
     and exists (select 1 from jsonb_array_elements(new.conditions) c
                  where jsonb_typeof(c) = 'object' and (c ->> 'field') not like 'builtin:%'
                    and app.computed_field_key(new.organization_id, new.object_type, c ->> 'field')) then
    raise exception 'a computed field cannot be used here' using errcode = 'P0001', hint = 'computed_field:not_allowed';
  end if;
  return new;
end;
$$;
revoke all on function app.validation_rules_computed() from public, anon;
grant execute on function app.validation_rules_computed() to authenticated;
create or replace trigger validation_rules_computed before insert or update on public.validation_rules
  for each row execute function app.validation_rules_computed();

create or replace function app.completeness_settings_computed() returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if exists (select 1 from unnest(new.fields) k
              where k like 'cf:%' and app.computed_field_key(new.organization_id, new.object_type, substr(k, 4))) then
    raise exception 'a computed field cannot be used here' using errcode = 'P0001', hint = 'computed_field:not_allowed';
  end if;
  return new;
end;
$$;
revoke all on function app.completeness_settings_computed() from public, anon;
grant execute on function app.completeness_settings_computed() to authenticated;
create or replace trigger completeness_settings_computed before insert or update on public.completeness_settings
  for each row execute function app.completeness_settings_computed();

-- ----------------------------------------------------------------------------
-- Running numbers, and no stored formula or roll-up value, for every writer
-- ----------------------------------------------------------------------------
create table if not exists app.custom_field_numbers (
  organization_id uuid not null,
  field_id        uuid not null,
  last_number     bigint not null check (last_number between 1 and 999999999999),
  primary key (organization_id, field_id),
  foreign key (organization_id, field_id) references public.field_definitions (organization_id, id) on delete cascade
);
alter table app.custom_field_numbers enable row level security;
revoke all on app.custom_field_numbers from public, anon, authenticated;

-- BEFORE insert or update of custom_fields on leads, contacts, companies and deals (named to run after
-- *_custom_fields_check, so a person's own change is judged first). Definer: it takes the business's numbers.
create or replace function app.custom_fields_computed() returns trigger
language plpgsql security definer
set search_path = ''
as $$
declare
  v_type text := tg_argv[0];
  v_field record;
  v_cf jsonb;
  v_old jsonb := '{}'::jsonb;
  v_number bigint;
begin
  if not exists (select 1 from public.field_definitions d
                  where d.organization_id = new.organization_id and d.object_type = v_type
                    and d.field_type in ('formula', 'rollup', 'autonumber')) then
    return new;
  end if;
  v_cf := case when jsonb_typeof(new.custom_fields) = 'object' then new.custom_fields else '{}'::jsonb end;
  if tg_op = 'UPDATE' and jsonb_typeof(old.custom_fields) = 'object' then
    v_old := old.custom_fields;
  end if;
  for v_field in
    select d.id, d.key, d.field_type, d.is_active, d.computed
      from public.field_definitions d
     where d.organization_id = new.organization_id and d.object_type = v_type
       and d.field_type in ('formula', 'rollup', 'autonumber')
     order by d.created_at, d.id
  loop
    if v_field.field_type <> 'autonumber' then
      v_cf := v_cf - v_field.key;
    elsif tg_op = 'UPDATE' then
      -- never changed: the stored number (or none) is put back
      v_cf := case when v_old ? v_field.key then v_cf || jsonb_build_object(v_field.key, v_old -> v_field.key)
                   else v_cf - v_field.key end;
    else
      v_cf := v_cf - v_field.key;
      if v_field.is_active then
        v_number := null;
        insert into app.custom_field_numbers as n (organization_id, field_id, last_number)
        -- a stored start that is not a whole number 1..999,999,999 counts from 1 (an insert never fails over a setting)
        values (new.organization_id, v_field.id,
                case when (v_field.computed ->> 'start') ~ '^[1-9][0-9]{0,8}$' then (v_field.computed ->> 'start')::bigint else 1 end)
        on conflict (organization_id, field_id) do update set last_number = n.last_number + 1
         where n.last_number < 999999999999
        returning n.last_number into v_number;
        if v_number is not null then
          v_cf := v_cf || jsonb_build_object(v_field.key, v_number);
        end if;
      end if;
    end if;
  end loop;
  if v_cf is distinct from new.custom_fields then
    new.custom_fields := v_cf;
  end if;
  return new;
end;
$$;
revoke all on function app.custom_fields_computed() from public, anon, authenticated;

create or replace trigger leads_custom_fields_computed before insert or update of custom_fields on public.leads
  for each row execute function app.custom_fields_computed('lead');
create or replace trigger contacts_custom_fields_computed before insert or update of custom_fields on public.contacts
  for each row execute function app.custom_fields_computed('contact');
create or replace trigger companies_custom_fields_computed before insert or update of custom_fields on public.companies
  for each row execute function app.custom_fields_computed('company');
create or replace trigger deals_custom_fields_computed before insert or update of custom_fields on public.deals
  for each row execute function app.custom_fields_computed('deal');

-- ----------------------------------------------------------------------------
-- Values when read
-- ----------------------------------------------------------------------------
-- {record id: {field key: value}} of the active formula and roll-up fields, for the records of p_ids (at most 200) the
-- caller reads.
-- Security invoker: the records, the definitions and every linked row are read under the caller's RLS. A formula that no
-- longer fits its inputs (a field removed, hidden or retyped) gives nothing. A formula's value is rounded to its decimals
-- (a currency formula answers agorot); a roll-up answers a count or agorot (0 when nothing linked is readable).
create or replace function public.computed_field_values(p_org uuid, p_type text, p_ids uuid[]) returns jsonb
language plpgsql stable
set search_path = ''
as $$
declare
  v_table text := case p_type when 'lead' then 'leads' when 'contact' then 'contacts'
                              when 'company' then 'companies' when 'deal' then 'deals' end;
  v_fields jsonb;
  v_formulas jsonb := '[]'::jsonb;
  v_rollups jsonb := '[]'::jsonb;
  v_field jsonb;
  v_types jsonb;
  v_inputs_types jsonb;
  v_zone text;
  v_today date;
  v_parsed jsonb;
  v_rows jsonb[] := '{}';
  v_row jsonb;
  v_inputs jsonb;
  v_values jsonb;
  v_value jsonb;
  v_ids uuid[] := '{}';
  v_keys text[] := '{}';
  v_objects jsonb[] := '{}';
  v_maps jsonb := '{}'::jsonb;
  v_rollup text;
  v_id uuid;
  v_decimals integer;
begin
  if v_table is null or p_org is null or p_ids is null or cardinality(p_ids) = 0 then
    return '{}'::jsonb;
  end if;
  if cardinality(p_ids) > 200 then
    raise exception 'too many records' using errcode = 'P0001', hint = 'computed_fields:too_many';
  end if;
  select jsonb_agg(jsonb_build_object('key', d.key, 'type', d.field_type, 'computed', d.computed) order by d.position, d.created_at)
    into v_fields
    from public.field_definitions d
   where d.organization_id = p_org and d.object_type = p_type and d.is_active and d.field_type in ('formula', 'rollup');
  if v_fields is null then
    return '{}'::jsonb;
  end if;
  select o.timezone into v_zone from public.organizations o where o.id = p_org;
  v_today := (now() at time zone coalesce(v_zone, 'Asia/Jerusalem'))::date;

  -- each formula parsed and checked once; a stored setting read only as a whole number 0..4, else 0 (never a failed cast)
  v_types := app.formula_types(p_org, p_type);
  select coalesce(jsonb_object_agg(d.key, d.field_type), '{}'::jsonb) into v_inputs_types
    from public.field_definitions d
   where d.organization_id = p_org and d.object_type = p_type and d.is_active
     and app.formula_input_kind(d.field_type) is not null;
  for v_field in select f from jsonb_array_elements(v_fields) f loop
    if v_field ->> 'type' = 'formula' then
      v_parsed := app.formula_parse(v_field -> 'computed' ->> 'expression');
      if v_parsed ? 'ast' and app.formula_check(v_parsed -> 'ast', v_types) is null then
        v_decimals := case when (v_field -> 'computed' ->> 'decimals') ~ '^[0-4]$' then (v_field -> 'computed' ->> 'decimals')::integer else 0 end;
        v_formulas := v_formulas || jsonb_build_array(jsonb_build_object(
          'key', v_field ->> 'key', 'ast', v_parsed -> 'ast', 'decimals', v_decimals,
          'currency', v_field -> 'computed' ->> 'format' = 'currency'));
      end if;
    -- a roll-up whose stored kind is missing or unknown (possible only past the checks) gives nothing, never a failed call
    elsif app.computed_rollups(p_type) ? coalesce(v_field -> 'computed' ->> 'rollup', '') then
      v_rollups := v_rollups || jsonb_build_array(jsonb_build_object('key', v_field ->> 'key', 'rollup', v_field -> 'computed' ->> 'rollup'));
    end if;
  end loop;

  -- the records the caller reads (RLS), once
  for v_row in execute format('select to_jsonb(t) from public.%I t where t.organization_id = $1 and t.id = any ($2)', v_table)
    using p_org, p_ids
  loop
    v_rows := v_rows || v_row;
    v_ids := v_ids || (v_row ->> 'id')::uuid;
  end loop;
  if cardinality(v_ids) = 0 then
    return '{}'::jsonb;
  end if;

  -- each roll-up kind once, over the records the caller reads: {rollup: {id: n}}
  for v_rollup in select distinct r ->> 'rollup' from jsonb_array_elements(v_rollups) r loop
    v_maps := v_maps || jsonb_build_object(v_rollup, app.computed_rollup_values(p_org, p_type, v_rollup, v_ids));
  end loop;

  -- each record's object built once, then aggregated (M3: never a jsonb_set on the growing answer)
  foreach v_row in array v_rows loop
    v_id := (v_row ->> 'id')::uuid;
    v_values := '{}'::jsonb;
    if jsonb_array_length(v_formulas) > 0 then
      v_inputs := app.formula_inputs(p_type, v_row, v_inputs_types, v_zone);
      for v_field in select f from jsonb_array_elements(v_formulas) f loop
        v_value := app.formula_eval(v_field -> 'ast', v_inputs, v_today);
        if jsonb_typeof(v_value) = 'number' then
          v_values := v_values || jsonb_build_object(v_field ->> 'key',
            case when (v_field ->> 'currency')::boolean
                 then round((v_value #>> '{}')::numeric * 100)
                 else round((v_value #>> '{}')::numeric, (v_field ->> 'decimals')::integer) end);
        end if;
      end loop;
    end if;
    for v_field in select r from jsonb_array_elements(v_rollups) r loop
      v_values := v_values || jsonb_build_object(v_field ->> 'key',
        coalesce(v_maps -> (v_field ->> 'rollup') -> v_id::text, '0'::jsonb));
    end loop;
    v_keys := v_keys || v_id::text;
    v_objects := v_objects || v_values;
  end loop;
  return coalesce((select jsonb_object_agg(k, o) from unnest(v_keys, v_objects) as u(k, o)), '{}'::jsonb);
end;
$$;
revoke all on function public.computed_field_values(uuid, text, uuid[]) from public, anon;
grant execute on function public.computed_field_values(uuid, text, uuid[]) to authenticated;

-- ----------------------------------------------------------------------------
-- app.custom_value_ok: the 020905 body plus the computed line; app.check_custom_fields: the 021362 body plus the computed
-- line (both marked FLD-12)
-- ----------------------------------------------------------------------------
create or replace function app.custom_value_ok(p_type text, p_options jsonb, p_value jsonb) returns boolean
language plpgsql immutable
set search_path = ''
as $$
declare
  v_text text;
  v_item jsonb;
  v_number numeric;
begin
  -- FLD-12: a computed field holds no value a writer may set (a formula and a roll-up are worked out when read, a
  -- running number only by the database); conversion, automations and defaults are refused through this
  if p_type in ('formula', 'rollup', 'autonumber') then
    return false;
  end if;
  if p_value is null or jsonb_typeof(p_value) = 'null' then
    return true;
  end if;
  if p_type in ('number', 'currency', 'percent') then
    return jsonb_typeof(p_value) = 'number';
  end if;
  if p_type = 'duration' then
    -- FLD-06: whole minutes, from 0 to a year (values.ts MAX_DURATION_MINUTES)
    if jsonb_typeof(p_value) <> 'number' then
      return false;
    end if;
    v_number := (p_value #>> '{}')::numeric;
    return v_number between 0 and 525600 and v_number = trunc(v_number);
  end if;
  if p_type = 'rating' then
    -- a whole number from 1 to 5, as values.ts (RVW-14)
    if jsonb_typeof(p_value) <> 'number' then
      return false;
    end if;
    v_number := (p_value #>> '{}')::numeric;
    return v_number between 1 and 5 and v_number = trunc(v_number);
  end if;
  if p_type = 'checkbox' then
    return jsonb_typeof(p_value) = 'boolean';
  end if;
  if p_type = 'multi_select' then
    if jsonb_typeof(p_value) <> 'array' then
      return false;
    end if;
    for v_item in select a.value from jsonb_array_elements(p_value) a loop
      if jsonb_typeof(v_item) <> 'string' or not coalesce(p_options, '[]'::jsonb) @> jsonb_build_array(v_item) then
        return false;
      end if;
    end loop;
    return true;
  end if;

  if jsonb_typeof(p_value) <> 'string' then
    return false;
  end if;
  v_text := p_value #>> '{}';
  case p_type
    when 'long_text', 'rich_text' then
      -- rich_text (FLD-06): REC-04's cleaned Markdown, as typed; rendered as React elements, never as HTML
      return char_length(v_text) <= 5000;
    when 'select', 'status' then
      return coalesce(p_options, '[]'::jsonb) @> jsonb_build_array(v_text);
    when 'email' then
      return char_length(v_text) <= 254 and v_text ~ '^[^@[:space:]]+@[^@[:space:]]+\.[^@[:space:]]+$';
    when 'phone' then
      return v_text ~ '^\+?[0-9[:space:]().*-]{3,24}$';
    when 'url' then
      return char_length(v_text) <= 2000 and v_text ~* '^https?://[^[:space:]/]+\.[^[:space:]]+$';
    when 'date' then
      if v_text !~ '^\d{4}-\d{2}-\d{2}$' then
        return false;
      end if;
      begin
        return to_char(v_text::date, 'YYYY-MM-DD') = v_text;
      exception when others then
        return false;
      end;
    when 'datetime' then
      if char_length(v_text) > 40 then
        return false;
      end if;
      begin
        perform v_text::timestamptz;
        return true;
      exception when others then
        return false;
      end;
    when 'user' then
      return v_text ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$';
    when 'record_link', 'file' then
      -- FLD-06 part B: a record link holds the record's id, a file field the file's id, as the canonical lower-case text
      -- (they are compared as text); app.check_custom_fields checks what the id names for a person's write
      return v_text ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$';
    when 'il_id', 'il_company_id' then
      return app.valid_israeli_id(v_text);
    when 'address' then
      -- FLD-06 part B: one line of text
      return char_length(v_text) <= 500 and position(chr(10) in v_text) = 0 and position(chr(13) in v_text) = 0;
    else
      -- text
      return char_length(v_text) <= 500;
  end case;
end;
$$;
revoke all on function app.custom_value_ok(text, jsonb, jsonb) from public, anon;
grant execute on function app.custom_value_ok(text, jsonb, jsonb) to authenticated;

create or replace function app.check_custom_fields() returns trigger
language plpgsql security invoker
set search_path = ''
as $$
declare
  v_object text := tg_argv[0];
  v_old jsonb := '{}'::jsonb;
  v_key text;
  v_value jsonb;
  v_type text;
  v_options jsonb;
  v_read_only boolean;
  v_label text;
  v_target text;
  v_id uuid;
  v_found boolean;
begin
  if current_user not in ('authenticated', 'anon') then
    return new;
  end if;
  if tg_op = 'UPDATE' then
    if new.custom_fields is not distinct from old.custom_fields then
      return new;
    end if;
    v_old := coalesce(old.custom_fields, '{}'::jsonb);
    -- FLD-07: a read-only value that is filled may not be cleared (nor removed with its key)
    select f.label into v_label
      from jsonb_each(v_old) e
      join public.field_definitions f
        on f.organization_id = new.organization_id and f.object_type = v_object and f.key = e.key
     where f.is_read_only and not app.custom_value_empty(e.value)
       and app.custom_value_empty(new.custom_fields -> e.key)
     limit 1;
    if v_label is not null then
      raise exception 'custom field is read-only' using errcode = 'P0001', hint = 'custom_field:read_only', detail = v_label;
    end if;
  end if;

  for v_key, v_value in select e.key, e.value from jsonb_each(new.custom_fields) e loop
    continue when v_old -> v_key is not distinct from v_value;
    v_type := null;
    select f.field_type, f.options, f.is_read_only, f.label, f.link_target into v_type, v_options, v_read_only, v_label, v_target
      from public.field_definitions f
     where f.organization_id = new.organization_id and f.object_type = v_object and f.key = v_key;
    if v_type is null then
      raise exception 'unknown custom field' using errcode = 'P0001', hint = 'custom_field:invalid';
    end if;
    -- FLD-12: a computed field (formula, roll-up, running number) is never written by a person
    if v_type in ('formula', 'rollup', 'autonumber') then
      raise exception 'custom field is computed' using errcode = 'P0001', hint = 'custom_field:computed', detail = v_label;
    end if;
    -- FLD-07 (owner, 13 October 2026): an empty read-only value may be filled once; a filled one is locked
    if tg_op = 'UPDATE' and v_read_only and not app.custom_value_empty(v_old -> v_key) then
      raise exception 'custom field is read-only' using errcode = 'P0001', hint = 'custom_field:read_only', detail = v_label;
    end if;
    if not app.custom_value_ok(v_type, v_options, v_value) then
      raise exception 'invalid value for custom field %', v_key using errcode = 'P0001', hint = 'custom_field:invalid';
    end if;
    -- a "user" field holds a member of the record's organization (RVW-14); the app offers every
    -- membership, a deactivated one included. custom_value_ok has no organization, so it is checked here,
    -- with the caller's rights (members read their organization's memberships). The value is a uuid by now.
    if v_type = 'user' and jsonb_typeof(v_value) = 'string' and not exists (
      select 1 from public.memberships m
       where m.organization_id = new.organization_id and m.user_id = (v_value #>> '{}')::uuid
    ) then
      raise exception 'invalid value for custom field %', v_key using errcode = 'P0001', hint = 'custom_field:invalid';
    end if;
    -- FLD-06 part B: a record link names a live record of the field's target type in this business that the
    -- writer reads (this function is security invoker: RLS decides what is found)
    if v_type = 'record_link' and jsonb_typeof(v_value) = 'string' then
      v_id := (v_value #>> '{}')::uuid;
      v_found := case v_target
        when 'lead' then exists (select 1 from public.leads x where x.organization_id = new.organization_id and x.id = v_id and x.deleted_at is null)
        when 'contact' then exists (select 1 from public.contacts x where x.organization_id = new.organization_id and x.id = v_id and x.deleted_at is null)
        when 'company' then exists (select 1 from public.companies x where x.organization_id = new.organization_id and x.id = v_id and x.deleted_at is null)
        when 'deal' then exists (select 1 from public.deals x where x.organization_id = new.organization_id and x.id = v_id and x.deleted_at is null)
        else false
      end;
      if not v_found then
        raise exception 'the linked record was not found' using errcode = 'P0001', hint = 'custom_field:record_link', detail = v_label;
      end if;
    end if;
    -- FLD-06 part B: a file field names a confirmed file of this record, uploaded for this field
    if v_type = 'file' and jsonb_typeof(v_value) = 'string' then
      v_id := (v_value #>> '{}')::uuid;
      if not exists (
        select 1 from public.files x
         where x.organization_id = new.organization_id and x.id = v_id and x.custom_field_key = v_key
           and x.unconfirmed_since is null
           and case v_object when 'lead' then x.lead_id = new.id when 'contact' then x.contact_id = new.id
                             when 'company' then x.company_id = new.id when 'deal' then x.deal_id = new.id else false end
      ) then
        raise exception 'the file was not found' using errcode = 'P0001', hint = 'custom_field:file', detail = v_label;
      end if;
    end if;
  end loop;
  return new;
end;
$$;
revoke all on function app.check_custom_fields() from public, anon, authenticated;

-- ----------------------------------------------------------------------------
-- public.plans_public: 021397's body plus 'computed_fields' (a built capability of PLAN_CAPABILITIES, after
-- 'validation_rules'); nothing else changed (no new field, table, argument or grant)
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
              'goals_per_rep', 'granular_permissions', 'validation_rules', 'computed_fields', 'view_seats', 'remove_built_with'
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
