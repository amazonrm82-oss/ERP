-- =============================================================================
-- CMP-02 follow-up, owner's answer (969) ב of 27 December 2026: every campaign recipient is judged against its segment
-- =============================================================================
-- (969) ב: between the preparation and the send, people leave the segment (a status changes, a tag is removed, a static
-- member is taken out). Every recipient is judged again, against the segment's conditions AND the consent (the consent check
-- is the queue's own, unchanged), when its message is queued and again when it goes.
--
-- * app.segment_filter_holds(org, object, filter, record, me, now) (definer, stable, no grants): the SQL port of LST-05's
--   filterToPostgrest (src/features/list-filters/server.ts) for a segment's saved filter on one lead or contact, over a
--   CLOSED field list (each built-in field of the lead and contact lists, and the business's active custom fields of the
--   record type by FILTER_KINDS) and each kind's closed operator list (OPS_BY_KIND). Same rules as the list: a value is
--   trimmed; a condition that does not fit its field (an unknown built-in field, a malformed custom field key, a custom field of a type the list does not filter, an operator the kind does not take, a
--   missing value, a choice not in a closed list of codes, a number or a date that does not read) is LEFT OUT, as the
--   list leaves it out; a group with nothing left is left out, and a filter with nothing left holds for every live record;
--   text compares as PostgREST's ilike (an "equals" without wildcards); a custom number or checkbox compares as JSON, other
--   custom values as text; dates in the business's zone (weeks from Sunday); "me" is the person who prepared the list.
--   Answers true or false, or NULL when it cannot judge (the recipient is then refused, the safe side): a filter that does
--   not read as a list filter (filterTreeSchema); a well-formed custom field key of a field that is inactive or gone, or a
--   custom select or status value no longer among the field's options; a roll-up with a stored figure; a formula without a current stored value
--   (one with a current stored value is compared as the list compares stored_formulas); a choice id that is not a live
--   option of the business (a status, source, type, company, branch or tag that is gone or not the business's, an owner or
--   a custom user field's member who is not an active member), for every operator; "me" without a preparer or on a field
--   whose list has no "me"; a field the list offered only by the viewer's role or plan (has_credit with the money keys,
--   has_debt / has_overdue_debt with the ledger keys, customer_status) while the person who prepared the list is no longer
--   an active owner or admin, or the business lost the keys (their values are read from the same kept facts the computed
--   fields read); a number JavaScript's Number() reads otherwise (a 0x / 0b / 0o prefix, a value whose size is past about 1e±300). A gone or
--   binned record answers false. Shared fixture tests/unit/fixtures/segment-filter.json: the unit test runs
--   filterToPostgrest and evaluates its logic, test 586 runs this function, on the same records.
-- * app.campaign_segment_refusal(campaign, recipient) (definer, no grants): null when the recipient is still in the
--   campaign's segment, else campaign_segment_gone (the segment was deleted), campaign_segment_left (a static segment no
--   longer holds the record, the segment is now of the other record type, or a dynamic segment's filter no longer holds) or
--   campaign_segment_unjudged (the filter cannot be judged; the safe side: nothing is sent).
-- * app.campaign_job_refusal (021723's body, RVW-247's converted-lead path kept): on both accepting paths the segment check
--   last (the send check refuses the job with that code; on the converted path the segment is judged against the recipient
--   row's lead, the record the segment was about, so a lead no longer in it is refused: fail closed, owner (969) ב);
--   app.campaign_enqueue_one (021698's body): the same check after the record's, the recipient skipped segment_left |
--   segment_gone | segment_unjudged (labels in SKIP_REASON_LABELS and REFUSED).
-- No statement starts with drop, no row is deleted; every statement is safe to run twice.

-- the saved filter reads as a list filter (filterTreeSchema: all|any, 1..5 groups of 1..10 conditions, field <= 60,
-- op <= 30, an optional value <= 200 characters)
create or replace function app.segment_filter_shape_ok(p_filter jsonb) returns boolean
language plpgsql immutable
set search_path = ''
as $$
declare
  v_group jsonb;
  v_cond jsonb;
begin
  if p_filter is null or jsonb_typeof(p_filter) <> 'object'
     or jsonb_typeof(p_filter -> 'match') is distinct from 'string' or (p_filter ->> 'match') not in ('all', 'any')
     or jsonb_typeof(p_filter -> 'groups') is distinct from 'array'
     or jsonb_array_length(p_filter -> 'groups') not between 1 and 5 then
    return false;
  end if;
  for v_group in select g from jsonb_array_elements(p_filter -> 'groups') g loop
    if jsonb_typeof(v_group) <> 'object'
       or jsonb_typeof(v_group -> 'match') is distinct from 'string' or (v_group ->> 'match') not in ('all', 'any')
       or jsonb_typeof(v_group -> 'conditions') is distinct from 'array'
       or jsonb_array_length(v_group -> 'conditions') not between 1 and 10 then
      return false;
    end if;
    for v_cond in select c from jsonb_array_elements(v_group -> 'conditions') c loop
      if jsonb_typeof(v_cond) <> 'object'
         or jsonb_typeof(v_cond -> 'field') is distinct from 'string' or char_length(v_cond ->> 'field') > 60
         or jsonb_typeof(v_cond -> 'op') is distinct from 'string' or char_length(v_cond ->> 'op') > 30
         or (v_cond ? 'value' and (jsonb_typeof(v_cond -> 'value') <> 'string' or char_length(v_cond ->> 'value') > 200)) then
        return false;
      end if;
    end loop;
  end loop;
  return true;
end;
$$;
revoke all on function app.segment_filter_shape_ok(jsonb) from public, anon, authenticated, service_role;

-- One condition on one record: 1 holds, 0 does not, -1 left out (does not fit its field, as the list leaves it out),
-- NULL cannot be judged. p_row is the record as to_jsonb(row).
create or replace function app.segment_condition(p_org uuid, p_object text, p_row jsonb, p_field text, p_op text, p_value text,
                                                 p_me uuid, p_zone text, p_today date, p_now timestamptz)
returns smallint
language plpgsql stable security definer
set search_path = ''
as $$
declare
  v_uuid constant text := '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$';
  v_value text := regexp_replace(coalesce(p_value, ''), '^\s+|\s+$', '', 'g');
  v_kind text;        -- text | select | user | tag | number | checkbox | date | day | idle | presence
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
                else null end);
    if v_kind is null then
      return -1;
    end if;
    if v_cf_type = 'currency' then
      v_scale := 100;
    end if;
    if v_cf_type = 'formula' then
      null;
    elsif v_kind in ('number', 'checkbox') then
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
           end;
  if not (p_op = any (v_ops)) then
    return -1;
  end if;
  if p_op not in ('empty', 'not_empty', 'this_week', 'this_month', 'is_true', 'is_false') and v_value = '' then
    return -1;
  end if;

  if p_op = 'empty' then
    if v_kind = 'tag' then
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
    if v_kind in ('text', 'presence') then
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
    if v_kind = 'date' then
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

-- The segment's saved filter on one live lead or contact (null = cannot judge)
create or replace function app.segment_filter_holds(p_org uuid, p_object text, p_filter jsonb, p_record uuid, p_me uuid,
                                                    p_now timestamptz default now())
returns boolean
language plpgsql stable security definer
set search_path = ''
as $$
declare
  v_row jsonb;
  v_zone text;
  v_today date;
  v_group jsonb;
  v_cond jsonb;
  v_c smallint;
  v_b boolean;
  v_gres boolean;
  v_gcount integer;
  v_res boolean;
  v_count integer := 0;
begin
  if p_object not in ('lead', 'contact') or not app.segment_filter_shape_ok(p_filter) then
    return null;
  end if;
  if p_object = 'lead' then
    select to_jsonb(l) into v_row from public.leads l where l.organization_id = p_org and l.id = p_record and l.deleted_at is null;
  else
    select to_jsonb(c) into v_row from public.contacts c where c.organization_id = p_org and c.id = p_record and c.deleted_at is null;
  end if;
  if v_row is null then
    return false;
  end if;
  select coalesce(app.intake_zone(o.timezone), 'Asia/Jerusalem') into v_zone from public.organizations o where o.id = p_org;
  v_zone := coalesce(v_zone, 'Asia/Jerusalem');
  v_today := (p_now at time zone v_zone)::date;
  for v_group in select g from jsonb_array_elements(p_filter -> 'groups') g loop
    v_gres := null;
    v_gcount := 0;
    for v_cond in select c from jsonb_array_elements(v_group -> 'conditions') c loop
      v_c := app.segment_condition(p_org, p_object, v_row, v_cond ->> 'field', v_cond ->> 'op', v_cond ->> 'value',
                                   p_me, v_zone, v_today, p_now);
      if v_c = -1 then
        continue;
      end if;
      v_b := case v_c when 1 then true when 0 then false end;
      if v_gcount = 0 then
        v_gres := v_b;
      elsif (v_group ->> 'match') = 'all' then
        v_gres := v_gres and v_b;
      else
        v_gres := v_gres or v_b;
      end if;
      v_gcount := v_gcount + 1;
    end loop;
    if v_gcount > 0 then
      if v_count = 0 then
        v_res := v_gres;
      elsif (p_filter ->> 'match') = 'all' then
        v_res := v_res and v_gres;
      else
        v_res := v_res or v_gres;
      end if;
      v_count := v_count + 1;
    end if;
  end loop;
  if v_count = 0 then
    return true;
  end if;
  return v_res;
end;
$$;
revoke all on function app.segment_filter_holds(uuid, text, jsonb, uuid, uuid, timestamptz) from public, anon, authenticated, service_role;

-- The recipient is still in the campaign's segment (null), else why not
create or replace function app.campaign_segment_refusal(p_campaign public.campaigns, p_recipient public.campaign_recipients)
returns text
language plpgsql stable security definer
set search_path = ''
as $$
declare
  v_seg public.segments;
  v_holds boolean;
begin
  if p_campaign.segment_id is null then
    return 'campaign_segment_gone';
  end if;
  select * into v_seg from public.segments s
   where s.organization_id = p_campaign.organization_id and s.id = p_campaign.segment_id;
  if v_seg.id is null then
    return 'campaign_segment_gone';
  end if;
  if (v_seg.object_type = 'lead') <> (p_recipient.lead_id is not null) then
    return 'campaign_segment_left';
  end if;
  if v_seg.kind = 'static' then
    if not exists (select 1 from public.segment_members m
                    where m.organization_id = v_seg.organization_id and m.segment_id = v_seg.id
                      and ((p_recipient.lead_id is not null and m.lead_id = p_recipient.lead_id)
                           or (p_recipient.contact_id is not null and m.contact_id = p_recipient.contact_id))) then
      return 'campaign_segment_left';
    end if;
    return null;
  end if;
  v_holds := app.segment_filter_holds(v_seg.organization_id, v_seg.object_type, v_seg.filter,
                                      coalesce(p_recipient.lead_id, p_recipient.contact_id),
                                      coalesce(p_campaign.recipients_prepared_by, p_campaign.approved_by), now());
  if v_holds is null then
    return 'campaign_segment_unjudged';
  end if;
  return case when v_holds then null else 'campaign_segment_left' end;
end;
$$;
revoke all on function app.campaign_segment_refusal(public.campaigns, public.campaign_recipients)
  from public, anon, authenticated, service_role;

-- ----------------------------------------------------------------------------
-- The campaign's own refusal at send time: 021723's body (RVW-247's converted-lead path kept) plus the segment check on
-- both of its accepting paths
-- ----------------------------------------------------------------------------
create or replace function app.campaign_job_refusal(p_job app.jobs) returns text
language plpgsql stable security definer
set search_path = ''
as $$
declare
  v_c public.campaigns;
  v_r public.campaign_recipients;
  v_uuid constant text := '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$';
begin
  if not (p_job.payload ? 'campaign_id') then
    return null;
  end if;
  if coalesce(p_job.payload ->> 'campaign_id', '') !~ v_uuid or coalesce(p_job.payload ->> 'campaign_recipient_id', '') !~ v_uuid then
    return 'campaign_gone';
  end if;
  select * into v_c from public.campaigns c
   where c.organization_id = p_job.organization_id and c.id = (p_job.payload ->> 'campaign_id')::uuid;
  if v_c.id is null then
    return 'campaign_gone';
  end if;
  if v_c.status = 'cancelled' then
    return 'campaign_cancelled';
  end if;
  if v_c.status not in ('sending', 'done') then
    return 'campaign_changed';
  end if;
  if not coalesce(app.org_has_feature(p_job.organization_id, 'campaigns'), false) then
    return 'feature_off';
  end if;
  if (p_job.payload ->> 'channel') is distinct from v_c.channel
     or (v_c.channel in ('email', 'sms') and (p_job.payload ->> 'template_id') is distinct from v_c.message_template_id::text) then
    return 'campaign_changed';
  end if;
  -- finding 8: the template is still a marketing template without a system mark
  if v_c.channel in ('email', 'sms') and not exists (
       select 1 from public.message_templates t
        where t.organization_id = v_c.organization_id and t.id = v_c.message_template_id
          and t.channel = v_c.channel and t.message_type = 'marketing' and t.notice_kind is null) then
    return 'template_changed';
  end if;
  if v_c.channel = 'whatsapp' and not exists (
       select 1 from public.whatsapp_cloud_templates t
        where t.organization_id = v_c.organization_id and t.id = v_c.whatsapp_template_id
          and t.category = 'marketing' and t.punch_card_kind is null and t.automatic_kind is null) then
    return 'template_changed';
  end if;
  select * into v_r from public.campaign_recipients r
   where r.organization_id = p_job.organization_id and r.id = (p_job.payload ->> 'campaign_recipient_id')::uuid;
  if v_r.id is null or v_r.campaign_id <> v_c.id or v_r.status <> 'queued' or v_r.job_id is distinct from p_job.id then
    return 'campaign_recipient_gone';
  end if;
  -- RVW-247 (ב) (021723): the job still names the recipient's own record, or the recipient is a lead converted since into
  -- the contact the job now names (app.convert_waiting_messages moves a waiting message to the lead's contact only when the
  -- address for its channel is the same, so it is the same agreed address); anything else (a merge, another record) stays
  -- refused
  if v_r.lead_id::text is not distinct from (p_job.payload ->> 'lead_id')
     and v_r.contact_id::text is not distinct from (p_job.payload ->> 'contact_id') then
    -- owner (969) ב: still in the campaign's segment (a static segment: still a member; a dynamic one: its filter holds
    -- for the recipient row's record, the converted lead itself on the converted path; cannot judge = refused)
    return app.campaign_segment_refusal(v_c, v_r);
  end if;
  if v_r.lead_id is not null and not (p_job.payload ? 'lead_id')
     and coalesce(p_job.payload ->> 'contact_id', '') ~ v_uuid
     and exists (select 1 from public.leads l
                  where l.organization_id = p_job.organization_id and l.id = v_r.lead_id
                    and l.converted_contact_id = (p_job.payload ->> 'contact_id')::uuid) then
    -- owner (969) ב: still in the campaign's segment (a static segment: still a member; a dynamic one: its filter holds
    -- for the recipient row's record, the converted lead itself on the converted path; cannot judge = refused)
    return app.campaign_segment_refusal(v_c, v_r);
  end if;
  return 'campaign_recipient_gone';
end;
$$;
revoke all on function app.campaign_job_refusal(app.jobs) from public, anon, authenticated, service_role;


-- ----------------------------------------------------------------------------
-- One recipient into the queue: 021698's body plus the segment check (969) ב
-- ----------------------------------------------------------------------------
create or replace function app.campaign_enqueue_one(p_campaign public.campaigns, p_recipient public.campaign_recipients)
returns text
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_org uuid := p_campaign.organization_id;
  v_live boolean;
  v_address text;
  v_payload jsonb;
  v_job uuid;
  v_tpl public.whatsapp_cloud_templates;
  v_vars text[];
  v_segment text;
begin
  select true into v_live
    from (select 1 from public.leads l
           where p_recipient.lead_id is not null and l.organization_id = v_org and l.id = p_recipient.lead_id and l.deleted_at is null
          union all
          select 1 from public.contacts c
           where p_recipient.contact_id is not null and c.organization_id = v_org and c.id = p_recipient.contact_id and c.deleted_at is null) x
   limit 1;
  if not coalesce(v_live, false) then
    update public.campaign_recipients r set status = 'skipped', skip_reason = 'record_gone' where r.id = p_recipient.id;
    return 'record_gone';
  end if;
  -- owner (969) ב: a recipient no longer in the campaign's segment is skipped (segment_left | segment_gone |
  -- segment_unjudged); the send check judges it again when its message goes
  v_segment := app.campaign_segment_refusal(p_campaign, p_recipient);
  if v_segment is not null then
    update public.campaign_recipients r set status = 'skipped', skip_reason = replace(v_segment, 'campaign_', '') where r.id = p_recipient.id;
    return replace(v_segment, 'campaign_', '');
  end if;
  v_address := app.campaign_recipient_address(v_org, p_campaign.channel, p_recipient.lead_id, p_recipient.contact_id);
  if v_address is null then
    update public.campaign_recipients r set status = 'skipped', skip_reason = 'no_address' where r.id = p_recipient.id;
    return 'no_address';
  end if;
  if not app.campaign_consent_ok(v_org, p_campaign.channel, v_address) then
    update public.campaign_recipients r set status = 'skipped', skip_reason = 'consent' where r.id = p_recipient.id;
    return 'consent';
  end if;
  if p_campaign.channel = 'whatsapp' then
    -- WA-07: an approved marketing Cloud template of the campaign (no system mark), its values filled now from the closed
    -- field list (as an automation step's, 021644), the business able to send WhatsApp (the key, a verified live number,
    -- a loaded wallet); the composer judges all of it again at send time and charges the wallet
    if not coalesce(app.org_has_feature(v_org, 'whatsapp_inbox'), false) or app.whatsapp_send_connection(v_org) is null
       or not exists (select 1 from app.whatsapp_balances b
                       where b.organization_id = v_org and b.loaded_at is not null and b.cleared_at is null) then
      update public.campaign_recipients r set status = 'skipped', skip_reason = 'whatsapp_unavailable' where r.id = p_recipient.id;
      return 'whatsapp_unavailable';
    end if;
    if app.campaign_template_problem(v_org, 'whatsapp', null, p_campaign.whatsapp_template_id, p_campaign.whatsapp_fields, true) is not null then
      update public.campaign_recipients r set status = 'skipped', skip_reason = 'template' where r.id = p_recipient.id;
      return 'template';
    end if;
    select * into v_tpl from public.whatsapp_cloud_templates t
     where t.organization_id = v_org and t.id = p_campaign.whatsapp_template_id;
    v_vars := app.whatsapp_automation_field_values(v_org, p_recipient.contact_id, p_recipient.lead_id, null, v_tpl.variables,
                                                   case when v_tpl.variables > 0 then p_campaign.whatsapp_fields end, v_tpl.language);
    if v_vars is null then
      update public.campaign_recipients r set status = 'skipped', skip_reason = 'variables' where r.id = p_recipient.id;
      return 'variables';
    end if;
    v_payload := jsonb_build_object('channel', 'whatsapp', 'message_type', 'marketing',
                                    'campaign_id', p_campaign.id, 'campaign_recipient_id', p_recipient.id)
                 || case when p_recipient.lead_id is not null then jsonb_build_object('lead_id', p_recipient.lead_id)
                         else jsonb_build_object('contact_id', p_recipient.contact_id) end;
    v_job := app.enqueue_job(v_org, 'message.send', v_payload, null);
    -- a send row marked automatic 'campaign' (no sender: the campaign is the business's, approved by an owner or admin);
    -- the composer treats it as a template send with the values kept here
    insert into app.whatsapp_sends (job_id, organization_id, lead_id, contact_id, kind, template_id, variables, category, automatic)
    values (v_job, v_org, p_recipient.lead_id, p_recipient.contact_id, 'template', v_tpl.id, v_vars, 'marketing', 'campaign');
    update public.campaign_recipients r set status = 'queued', job_id = v_job, queued_at = now(), skip_reason = null
     where r.id = p_recipient.id;
    return 'queued';
  end if;
  if p_campaign.channel not in ('email', 'sms') then
    update public.campaign_recipients r set status = 'skipped', skip_reason = 'channel_unavailable' where r.id = p_recipient.id;
    return 'channel_unavailable';
  end if;
  v_payload := jsonb_build_object('channel', p_campaign.channel, 'message_type', 'marketing',
                                  'template_id', p_campaign.message_template_id,
                                  'campaign_id', p_campaign.id, 'campaign_recipient_id', p_recipient.id)
               || case when p_recipient.lead_id is not null then jsonb_build_object('lead_id', p_recipient.lead_id)
                       else jsonb_build_object('contact_id', p_recipient.contact_id) end;
  v_job := app.enqueue_job(v_org, 'message.send', v_payload, null);
  update public.campaign_recipients r set status = 'queued', job_id = v_job, queued_at = now(), skip_reason = null
   where r.id = p_recipient.id;
  return 'queued';
end;
$$;
revoke all on function app.campaign_enqueue_one(public.campaigns, public.campaign_recipients) from public, anon, authenticated, service_role;
