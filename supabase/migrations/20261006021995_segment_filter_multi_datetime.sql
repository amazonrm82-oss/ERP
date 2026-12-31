-- =============================================================================
-- LST-05 completion (lead's decision on review of lane/w6-gap-flt): the segment judge filters what the list filters
-- =============================================================================
-- The advanced list filter now filters a custom multiple choice (contains / not contains / empty / not empty, the
-- field's own options) and a custom date with time (the timestamp operators, whole days in the business's zone). A
-- dynamic segment saved from such a list must be judged the same way at send time: before this file
-- app.segment_condition answered -1 ("left out") for both types, so a segment's campaign recipients and sequence
-- enrolment widened past what the person saw.
--
-- * app.segment_condition (021762's body; only these lines change): a multi_select field is kind 'multi' (its JSON value,
--   @> one option; "not contains" also holds for no key; empty = no key, JSON null or []); a value that is not one of the
--   field's options cannot be judged (NULL: the recipient is refused, fail closed, as a custom select's removed option);
--   a datetime field is kind 'date', compared as an instant (cast to timestamptz, so any stored form is judged right),
--   from the start of the day in the business's zone; a stored text that does not read as a time cannot be judged.
-- * app.segment_filter_holds is unchanged: it calls app.segment_condition. The rest of 021762's rules stay (a condition
--   the list itself leaves out is left out here too; a removed field or choice cannot be judged).
-- Shared fixture tests/unit/fixtures/segment-filter.json gains cases for both types (unit test segment-filter-sql and
-- test 590 run it); test 634.
-- No statement starts with drop, no row is deleted; every statement is safe to run twice.

create or replace function app.segment_condition(p_org uuid, p_object text, p_row jsonb, p_field text, p_op text, p_value text,
                                                 p_me uuid, p_zone text, p_today date, p_now timestamptz)
returns smallint
language plpgsql stable security definer
set search_path = ''
as $$
declare
  v_uuid constant text := '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$';
  v_value text := regexp_replace(coalesce(p_value, ''), '^\s+|\s+$', '', 'g');
  v_kind text;        -- text | select | user | tag | number | checkbox | date | day | idle | presence | multi
  v_col text;         -- the built-in column, or null for a custom field / a computed one
  v_cf text;          -- the custom field's key
  v_cf_type text;
  v_cf_options jsonb;
  v_plain text[];     -- a select of plain codes: the closed list
  v_computed text;    -- has_credit | has_debt | has_overdue_debt | customer_status
  v_scale integer;
  v_text text;        -- the value as text (->>)
  v_json jsonb;       -- a custom number or checkbox as JSON (->)
  v_bool boolean;
  v_chosen text;
  v_literal text;
  v_num numeric;
  v_typed text;
  v_days numeric;
  v_day date;
  v_from date;
  v_to date;
  v_res boolean;
  v_admin boolean;
  v_company uuid;
  v_ops text[];
  v_pat text;
  v_stored jsonb;
  v_live boolean;
  v_ts timestamptz;   -- a custom date with time as an instant (021995)
begin
  -- the field: the lists' built-in fields (filterFields), then the business's active custom fields of the record type
  if p_field like 'cf:%' then
    v_cf := substr(p_field, 4);
    if v_cf !~ '^[a-z][a-z0-9_]{0,39}$' then
      return -1;
    end if;
    select f.field_type, f.options,
           case when f.field_type = 'rollup' then coalesce(f.computed -> 'partial' = 'false'::jsonb, false) else true end
      into v_cf_type, v_cf_options, v_bool
      from public.field_definitions f
     where f.organization_id = p_org and f.object_type = p_object and f.key = v_cf and f.is_active;
    if v_cf_type is null then
      -- (delta review) a well-formed key of a field that is inactive or gone: cannot judge
      return null;
    end if;
    if v_cf_type = 'rollup' then
      -- a roll-up's stored business-wide figure: offered by the list (a non-partial one), not judged here
      return case when v_bool then null else -1 end;
    end if;
    if v_cf_type = 'formula' then
      -- the record's stored formula values while current (app.stored_formula_of's rule without its reader check: the
      -- preparer's list read the same stored column), else NULL (cannot judge); a missing key = empty
      select s.fields into v_stored
        from public.stored_formula_values s
        join public.computed_field_states st on st.organization_id = s.organization_id and st.object_type = s.object_type
       where s.organization_id = p_org and s.object_type = p_object and s.record_id = (p_row ->> 'id')::uuid
         and s.stale_since is null and s.generation = st.generation
         and (not st.uses_today or s.computed_on = app.computed_today(p_org));
      if v_stored is null then
        return null;
      end if;
      v_kind := 'number';
      v_json := v_stored -> v_cf;
      select case when f.computed ->> 'format' = 'currency' then 100 end into v_scale
        from public.field_definitions f
       where f.organization_id = p_org and f.object_type = p_object and f.key = v_cf;
    end if;
    v_kind := coalesce(v_kind, case v_cf_type
                when 'text' then 'text' when 'long_text' then 'text' when 'rich_text' then 'text'
                when 'number' then 'number' when 'currency' then 'number' when 'percent' then 'number'
                when 'rating' then 'number' when 'duration' then 'number' when 'autonumber' then 'number'
                when 'select' then 'select' when 'status' then 'select' when 'user' then 'select'
                when 'checkbox' then 'checkbox' when 'date' then 'day'
                when 'phone' then 'text' when 'email' then 'text' when 'url' then 'text'
                when 'il_id' then 'text' when 'il_company_id' then 'text' when 'address' then 'text'
                when 'record_link' then 'presence' when 'file' then 'presence'
                -- 021995 (LST-05 completion): a multiple choice holds an option or not; a date with time by whole days
                when 'multi_select' then 'multi' when 'datetime' then 'date'
                else null end);
    if v_kind is null then
      return -1;
    end if;
    if v_cf_type = 'currency' then
      v_scale := 100;
    end if;
    if v_cf_type = 'formula' then
      null;
    elsif v_kind in ('number', 'checkbox', 'multi') then
      v_json := p_row -> 'custom_fields' -> v_cf;
    else
      v_text := p_row -> 'custom_fields' ->> v_cf;
    end if;
  else
    select x.kind, x.col into v_kind, v_col
      from (values
        ('lead', 'name', 'text', 'full_name'), ('lead', 'phone', 'text', 'phone'), ('lead', 'email', 'text', 'email'),
        ('lead', 'company', 'text', 'company_name'), ('lead', 'job_title', 'text', 'job_title'),
        ('lead', 'campaign', 'text', 'campaign'), ('lead', 'status', 'select', 'status_id'),
        ('lead', 'source', 'select', 'source_id'), ('lead', 'last_source', 'select', 'last_source_id'),
        ('lead', 'last_campaign', 'text', 'last_campaign'), ('lead', 'last_inquiry', 'date', 'last_source_at'),
        ('lead', 'owner', 'user', 'owner_id'), ('lead', 'branch', 'select', 'branch_id'), ('lead', 'tag', 'tag', 'tag_ids'),
        ('lead', 'score', 'number', 'score'), ('lead', 'created', 'date', 'created_at'),
        ('lead', 'original_created', 'day', 'original_created_on'), ('lead', 'last_contact', 'date', 'last_contacted_at'),
        ('lead', 'no_contact', 'idle', 'last_contacted_at'),
        ('contact', 'name', 'text', 'full_name'), ('contact', 'phone', 'text', 'phone'), ('contact', 'email', 'text', 'email'),
        ('contact', 'job_title', 'text', 'job_title'), ('contact', 'city', 'text', 'city'),
        ('contact', 'primary_company', 'select', 'company_id'), ('contact', 'source', 'select', 'source_id'),
        ('contact', 'campaign', 'text', 'campaign'), ('contact', 'last_source', 'select', 'last_source_id'),
        ('contact', 'last_campaign', 'text', 'last_campaign'), ('contact', 'last_inquiry', 'date', 'last_source_at'),
        ('contact', 'type', 'select', 'type_id'), ('contact', 'locale', 'select', 'preferred_locale'),
        ('contact', 'channel', 'select', 'preferred_channel'), ('contact', 'owner', 'user', 'owner_id'),
        ('contact', 'tag', 'tag', 'tag_ids'), ('contact', 'birthday', 'day', 'birth_date'),
        ('contact', 'has_credit', 'checkbox', null), ('contact', 'has_debt', 'checkbox', null),
        ('contact', 'has_overdue_debt', 'checkbox', null), ('contact', 'customer_status', 'select', null),
        ('contact', 'created', 'date', 'created_at'), ('contact', 'original_created', 'day', 'original_created_on'),
        ('contact', 'last_contact', 'date', 'last_contacted_at'), ('contact', 'no_contact', 'idle', 'last_contacted_at')
      ) x(obj, key, kind, col)
     where x.obj = p_object and x.key = p_field;
    if v_kind is null then
      return -1;
    end if;
    if p_field = 'locale' then
      v_plain := array['he', 'ar', 'en', 'ru', 'am', 'fr', 'es'];
    elsif p_field = 'channel' then
      v_plain := array['phone', 'whatsapp', 'email', 'sms'];
    elsif p_field = 'customer_status' then
      v_plain := array['active', 'dormant', 'former'];
    end if;
    if v_col is null then
      -- the fields the list offers only to an owner or admin with the plan's keys (moneyColumnsEnabled,
      -- debtColumnsEnabled, customerColumnsEnabled): judged only while the person who prepared the list is still an active
      -- owner or admin and the business has the keys, else NULL (cannot judge: refused)
      v_computed := p_field;
      select true into v_admin from public.memberships m
       where m.organization_id = p_org and m.user_id = p_me and m.status = 'active' and m.role in ('owner', 'admin');
      -- (review) the field cannot be judged for them: NULL (the recipient is refused), never left out
      if not coalesce(v_admin, false) then
        return null;
      end if;
      if v_computed = 'has_credit' and not (coalesce(app.org_has_feature(p_org, 'payments'), false)
                                            and coalesce(app.org_has_feature(p_org, 'documents'), false)) then
        return null;
      end if;
      if v_computed in ('has_debt', 'has_overdue_debt') and not (coalesce(app.org_has_feature(p_org, 'balances'), false)
                                                                 and coalesce(app.org_has_feature(p_org, 'documents'), false)
                                                                 and coalesce(app.org_has_feature(p_org, 'payments'), false)) then
        return null;
      end if;
      v_company := nullif(p_row ->> 'company_id', '')::uuid;
      if v_computed = 'has_credit' then
        -- public.has_credit(contacts): the company's kept total when the contact has a company, else the contact's
        v_bool := coalesce((select t.credit_agorot > 0 from public.customer_credit_totals t
                             where t.organization_id = p_org
                               and ((v_company is not null and t.company_id = v_company)
                                    or (v_company is null and t.contact_id = (p_row ->> 'id')::uuid))
                             limit 1), false);
      elsif v_computed in ('has_debt', 'has_overdue_debt') then
        -- public.has_debt / has_overdue_debt(contacts): app.customer_debt_of's kept totals
        v_bool := coalesce((select case when v_computed = 'has_debt' then t.open_agorot > 0
                                        else (select coalesce(sum(x.amount), 0) > 0
                                                from unnest(t.due_dates, t.due_amounts) x(due_date, amount)
                                               where x.due_date < (p_now at time zone p_zone)::date) end
                              from public.customer_debt_totals t
                             where t.organization_id = p_org
                               and ((v_company is not null and t.company_id = v_company)
                                    or (v_company is null and t.contact_id = (p_row ->> 'id')::uuid))
                             limit 1), false);
      else
        -- public.customer_status(contacts): app.customer_kept_status's rule over the kept purchase facts
        select app.customer_status_rule(f.last_purchase_on, (p_now at time zone p_zone)::date,
                                        coalesce(s.dormant_months, 6)::integer, coalesce(s.former_months, 18)::integer)
          into v_text
          from app.customer_purchase_facts f
          left join public.customer_status_settings s on s.organization_id = f.organization_id
         where f.organization_id = p_org and f.customer_id = (p_row ->> 'id')::uuid and f.purchases > 0;
      end if;
    else
      v_text := p_row ->> v_col;
    end if;
  end if;

  -- the kind's operators (OPS_BY_KIND), and a value when the operator needs one (valueKind)
  v_ops := case v_kind
             when 'text' then array['contains', 'not_contains', 'equals', 'empty', 'not_empty']
             when 'select' then array['is', 'is_not', 'empty', 'not_empty']
             when 'user' then array['is', 'is_not', 'empty', 'not_empty']
             when 'tag' then array['has', 'has_not', 'empty']
             when 'number' then array['equals', 'gt', 'lt', 'empty', 'not_empty']
             when 'checkbox' then array['is_true', 'is_false']
             when 'date' then array['on_or_after', 'before', 'last_days', 'older_than_days', 'this_week', 'this_month', 'empty', 'not_empty']
             when 'day' then array['on_or_after', 'before', 'last_days', 'older_than_days', 'this_week', 'this_month', 'empty', 'not_empty']
             when 'idle' then array['idle_days']
             when 'presence' then array['not_empty', 'empty']
             when 'multi' then array['contains', 'not_contains', 'empty', 'not_empty']
           end;
  if not (p_op = any (v_ops)) then
    return -1;
  end if;
  if p_op not in ('empty', 'not_empty', 'this_week', 'this_month', 'is_true', 'is_false') and v_value = '' then
    return -1;
  end if;

  if p_op = 'empty' then
    if v_kind = 'multi' then
      -- no key, JSON null or an empty array
      v_res := v_json is null or v_json = 'null'::jsonb or v_json = '[]'::jsonb;
    elsif v_kind = 'tag' then
      v_res := (p_row -> 'tag_ids') = '[]'::jsonb;
    elsif v_kind in ('text', 'presence') then
      v_res := v_text is null or v_text = '';
    elsif v_computed in ('has_credit', 'has_debt', 'has_overdue_debt') then
      v_res := false;
    elsif v_cf is not null and v_kind in ('number', 'checkbox') then
      v_res := v_json is null;
    else
      v_res := v_text is null;
    end if;
    return case when coalesce(v_res, false) then 1 else 0 end;
  end if;
  if p_op = 'not_empty' then
    if v_kind = 'multi' then
      v_res := v_json is not null and v_json <> 'null'::jsonb and v_json <> '[]'::jsonb;
    elsif v_kind in ('text', 'presence') then
      v_res := v_text is not null and v_text <> '';
    elsif v_cf is not null and v_kind in ('number', 'checkbox') then
      v_res := v_json is not null;
    else
      v_res := v_text is not null;
    end if;
    return case when coalesce(v_res, false) then 1 else 0 end;
  end if;

  if v_kind = 'text' then
    if p_op = 'equals' then
      v_pat := replace(replace(regexp_replace(v_value, '[*%_]', '', 'g'), '"', ''), '\', '');
    else
      v_pat := replace(replace(replace('*' || v_value || '*', '"', ''), '\', ''), '*', '%');
    end if;
    if p_op = 'not_contains' then
      v_res := v_text is null or not (v_text ilike v_pat);
    else
      v_res := v_text ilike v_pat;
    end if;
  elsif v_kind in ('select', 'user') then
    -- (review) "me" without a preparer, or on a field whose list has no "me" (a custom user field): cannot judge
    if v_value = 'me' and (p_me is null or v_kind <> 'user') and (v_cf is null or v_cf_type = 'user') and v_plain is null then
      return null;
    end if;
    v_chosen := case when v_kind = 'user' and v_value = 'me' then p_me::text else v_value end;
    -- a choice of the field's own list: a closed list of codes, a custom select's options, or an id
    if v_plain is not null and not (v_value = any (v_plain)) then
      return -1;
    end if;
    if v_cf is not null and v_cf_type in ('select', 'status')
       and not exists (select 1 from jsonb_array_elements_text(coalesce(v_cf_options, '[]'::jsonb)) o where o = v_value) then
      -- (delta review) a choice no longer among the field's options: cannot judge
      return null;
    end if;
    if v_cf is not null or v_plain is not null then
      v_literal := replace(replace(v_chosen, '"', ''), '\', '');
    elsif v_chosen is not null and lower(v_chosen) ~ v_uuid then
      v_literal := lower(v_chosen);
    else
      -- (review) not an id of the business's list: cannot judge
      return null;
    end if;
    -- (review) a choice that is no longer a live option of the business (a status, source, type, company or branch that is
    -- gone; an owner or a custom user field's member who is no longer active) cannot be judged, for every operator
    if v_cf is not null and v_cf_type = 'user' then
      if v_literal !~ v_uuid then
        return null;
      end if;
      select true into v_live from public.memberships m
       where m.organization_id = p_org and m.user_id = v_literal::uuid and m.status = 'active';
    elsif v_cf is null and v_plain is null then
      v_live := case p_field
        when 'status' then exists (select 1 from public.lead_statuses x where x.organization_id = p_org and x.id = v_literal::uuid)
        when 'source' then exists (select 1 from public.lead_sources x where x.organization_id = p_org and x.id = v_literal::uuid)
        when 'last_source' then exists (select 1 from public.lead_sources x where x.organization_id = p_org and x.id = v_literal::uuid)
        when 'type' then exists (select 1 from public.record_type_options x
                                  where x.organization_id = p_org and x.object_type = 'contact' and x.id = v_literal::uuid)
        when 'primary_company' then exists (select 1 from public.companies x
                                             where x.organization_id = p_org and x.id = v_literal::uuid and x.deleted_at is null)
        when 'branch' then exists (select 1 from public.branches x where x.organization_id = p_org and x.id = v_literal::uuid)
        when 'owner' then exists (select 1 from public.memberships m
                                   where m.organization_id = p_org and m.user_id = v_literal::uuid and m.status = 'active')
        else false end;
    else
      v_live := true;
    end if;
    if not coalesce(v_live, false) then
      return null;
    end if;
    if p_op = 'is' then
      v_res := v_text = v_literal;
    else
      v_res := v_text is null or v_text <> v_literal;
    end if;
  elsif v_kind = 'multi' then
    -- (021995) a choice no longer among the field's options: cannot judge (fail closed), as a custom select
    if not exists (select 1 from jsonb_array_elements_text(coalesce(v_cf_options, '[]'::jsonb)) o where o = v_value) then
      return null;
    end if;
    if p_op = 'contains' then
      v_res := v_json @> jsonb_build_array(v_value);
    else
      v_res := v_json is null or not (v_json @> jsonb_build_array(v_value));
    end if;
  elsif v_kind = 'tag' then
    -- (review) a tag that is not one of the business's: cannot judge
    if lower(v_value) !~ v_uuid
       or not exists (select 1 from public.tags x where x.organization_id = p_org and x.id = lower(v_value)::uuid) then
      return null;
    end if;
    if p_op = 'has' then
      v_res := (p_row -> 'tag_ids') @> jsonb_build_array(lower(v_value));
    else
      v_res := not ((p_row -> 'tag_ids') @> jsonb_build_array(lower(v_value)));
    end if;
  elsif v_kind = 'number' then
    v_typed := replace(v_value, ',', '');
    -- (review) a value JavaScript's Number() reads otherwise than SQL (a 0x / 0b / 0o prefix, an exponent past a double's
    -- range): cannot judge
    if v_typed ~* '^0[xbo]' then
      return null;
    end if;
    if v_typed !~ '^[+-]?([0-9]+\.?[0-9]*|\.[0-9]+)([eE][+-]?[0-9]+)?$' then
      return -1;
    end if;
    begin
      v_num := v_typed::numeric;
    exception when others then
      return null;
    end;
    -- (review, delta review) a value past a double's range either way (60 nines and e299, 0.000...1e-300): Number() reads
    -- it as Infinity or 0, SQL as the number itself; cannot judge
    if v_num <> 0 and (abs(v_num) >= 1e300 or abs(v_num) < 1e-300) then
      return null;
    end if;
    if v_scale is not null then
      -- Math.round(typed * scale): half up
      v_num := floor(v_num * v_scale + 0.5);
    end if;
    if v_cf is not null then
      v_res := case p_op when 'equals' then v_json = to_jsonb(v_num) when 'gt' then v_json > to_jsonb(v_num)
                         else v_json < to_jsonb(v_num) end;
    else
      v_res := case p_op when 'equals' then v_text::numeric = v_num when 'gt' then v_text::numeric > v_num
                         else v_text::numeric < v_num end;
    end if;
  elsif v_kind = 'checkbox' then
    if v_computed is not null then
      v_res := case when p_op = 'is_true' then v_bool else not v_bool end;
    elsif p_op = 'is_true' then
      v_res := v_json = 'true'::jsonb;
    else
      v_res := v_json is null or v_json = 'false'::jsonb;
    end if;
  elsif v_kind in ('date', 'day') then
    if p_op in ('on_or_after', 'before') then
      if v_value !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' then
        return -1;
      end if;
      begin
        v_day := v_value::date;
      exception when others then
        return -1;
      end;
      if to_char(v_day, 'YYYY-MM-DD') <> v_value then
        return -1;
      end if;
      v_from := case when p_op = 'on_or_after' then v_day end;
      v_to := case when p_op = 'before' then v_day end;
    elsif p_op in ('last_days', 'older_than_days') then
      -- parseInt(value, 10): the leading whole number
      v_typed := substring(v_value from '^[+-]?[0-9]+');
      if v_typed is null then
        return -1;
      end if;
      v_days := v_typed::numeric;
      if v_days < 0 or v_days > 3650 then
        return -1;
      end if;
      if p_op = 'last_days' then
        v_from := p_today - v_days::integer;
        v_to := p_today + 1;
      else
        v_to := p_today - v_days::integer;
      end if;
    elsif p_op = 'this_week' then
      -- the week starts on Sunday
      v_from := p_today - extract(dow from p_today)::integer;
      v_to := v_from + 7;
    elsif p_op = 'this_month' then
      v_from := date_trunc('month', p_today)::date;
      v_to := (date_trunc('month', p_today) + interval '1 month')::date;
    end if;
    if v_kind = 'date' and v_cf is not null then
      -- (021995) a custom date with time, compared as an instant whatever form it was stored in; empty = does not hold
      -- (as PostgREST's comparison with a missing value); a stored text that does not read as a time: cannot judge
      if v_text is not null then
        begin
          v_ts := v_text::timestamptz;
        exception when others then
          return null;
        end;
      end if;
      v_res := (v_from is null or v_ts >= (v_from::timestamp at time zone p_zone))
               and (v_to is null or v_ts < (v_to::timestamp at time zone p_zone));
    elsif v_kind = 'date' then
      -- a timestamp column, from the start of the day in the business's zone
      v_res := (v_from is null or (v_text)::timestamptz >= (v_from::timestamp at time zone p_zone))
               and (v_to is null or (v_text)::timestamptz < (v_to::timestamp at time zone p_zone));
    elsif v_cf is not null then
      -- a custom date compares as text, as PostgREST compares custom_fields->>key
      v_res := (v_from is null or v_text >= to_char(v_from, 'YYYY-MM-DD'))
               and (v_to is null or v_text < to_char(v_to, 'YYYY-MM-DD'));
    else
      v_res := (v_from is null or (v_text)::date >= v_from) and (v_to is null or (v_text)::date < v_to);
    end if;
  elsif v_kind = 'idle' then
    if v_value !~ '^[0-9]+$' or v_value::numeric > 3650 then
      return -1;
    end if;
    v_res := (v_text)::timestamptz < ((p_today - v_value::integer)::timestamp at time zone p_zone)
             or (v_text is null and (p_row ->> 'created_at')::timestamptz < ((p_today - v_value::integer)::timestamp at time zone p_zone));
  else
    -- presence: only filled / empty, answered above
    return -1;
  end if;
  return case when coalesce(v_res, false) then 1 else 0 end;
end;
$$;
revoke all on function app.segment_condition(uuid, text, jsonb, text, text, text, uuid, text, date, timestamptz)
  from public, anon, authenticated, service_role;
