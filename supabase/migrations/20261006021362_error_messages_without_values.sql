-- OPS-05, owner (436) א, 18 November 2026: an error message our code raises carries no record value and no input the caller
-- sent, only a code, an id or a field name. Seven raises in functions already on the hosted database still did (BACKLOG item 8;
-- the list was KNOWN_SQL_VIOLATIONS in tests/unit/error-message-values.test.ts). Each function below is its latest definition,
-- copied unchanged except that one message: the value or echoed key is dropped. Hints, error codes, grants and behaviour are
-- the same. public.prefill_public_submit answers the message in its 'invalid' reply; the page never showed it (prefillWrongField
-- reads only the invalid-value messages, which keep their field name). Safe to run twice.

-- app.document_vat_rate: the latest body (20261006013700_vat_rates.sql), only the raise message changed
create or replace function app.document_vat_rate(p_date date) returns integer
language plpgsql stable security invoker
set search_path = ''
as $$
declare
  v_rate integer;
begin
  if p_date is null then
    raise exception 'a document needs a date for its VAT rate' using errcode = '22004';
  end if;
  v_rate := app.vat_rate_at(p_date);
  if v_rate is null then
    raise exception 'no VAT rate for the document date' using errcode = 'P0001', hint = 'vat:before_table';
  end if;
  return v_rate;
end;
$$;

-- app.check_custom_fields: the latest body (20261006020905_field_types_part_b.sql), only the raise message changed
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

-- app.custom_fields_defined_recheck: the latest body (20261006021194_custom_field_delete.sql), only the raise message changed
create or replace function app.custom_fields_defined_recheck() returns trigger
language plpgsql security invoker
set search_path = ''
as $$
declare
  v_object text := tg_argv[0];
  v_old jsonb := '{}'::jsonb;
  v_key text;
begin
  if current_user not in ('authenticated', 'anon') then
    return null;
  end if;
  if tg_op = 'UPDATE' then
    if new.custom_fields is not distinct from old.custom_fields then
      return null;
    end if;
    v_old := coalesce(old.custom_fields, '{}'::jsonb);
  end if;
  if new.custom_fields is null or new.custom_fields = '{}'::jsonb then
    return null;
  end if;
  -- a field delete holds this lock exclusively until it commits; afterwards its row is gone
  perform pg_advisory_xact_lock_shared(hashtextextended('custom_unique:' || new.organization_id::text || ':' || v_object, 0));
  select e.key into v_key
    from jsonb_each(new.custom_fields) e
   where (v_old -> e.key) is distinct from e.value
     and not app.custom_value_empty(e.value)
     and not exists (
       select 1 from public.field_definitions f
        where f.organization_id = new.organization_id and f.object_type = v_object and f.key = e.key)
   limit 1;
  if v_key is not null then
    raise exception 'unknown custom field' using errcode = 'P0001', hint = 'custom_field:invalid';
  end if;
  return null;
end;
$$;

-- app.merge_lead_utm: the latest body (20261006011500_lead_campaign_fields.sql), only the raise message changed
create or replace function app.merge_lead_utm() returns trigger
language plpgsql
set search_path = ''
as $$
declare
  v_classic constant text[] := array['utm_source', 'utm_medium', 'utm_campaign', 'utm_term', 'utm_content'];
  v_patch jsonb;
  v_key text;
  v_value jsonb;
  v_remove text[] := '{}';
  v_browser boolean := current_user in ('authenticated', 'anon');
begin
  if tg_op = 'INSERT' then
    if jsonb_typeof(new.utm) = 'object' and new.utm ? '$merge' then
      raise exception 'utm patch is only for updates' using errcode = '22023';
    end if;
  elsif jsonb_typeof(new.utm) = 'object' and new.utm ? '$merge' then
    v_patch := new.utm -> '$merge';
    if jsonb_typeof(v_patch) <> 'object' then
      raise exception 'utm patch must be an object' using errcode = '22023';
    end if;
    for v_key, v_value in select e.key, e.value from jsonb_each(v_patch) e loop
      if v_key <> all (v_classic) then
        raise exception 'utm patch key is not editable' using errcode = '22023';
      end if;
      if v_value = 'null'::jsonb then
        v_remove := v_remove || v_key;
      elsif jsonb_typeof(v_value) <> 'string' or char_length(v_value #>> '{}') > 200 then
        raise exception 'utm value for % must be text of at most 200 characters', v_key using errcode = '22023';
      end if;
    end loop;
    new.utm := (coalesce(old.utm, '{}'::jsonb) || jsonb_strip_nulls(v_patch)) - v_remove;
    return new;
  end if;

  if v_browser then
    if new.utm is null or jsonb_typeof(new.utm) <> 'object' then
      raise exception 'utm must be an object' using errcode = '22023';
    end if;
    if tg_op = 'INSERT' then
      if (new.utm - v_classic) <> '{}'::jsonb then
        raise exception 'utm may hold only the five utm_* values' using errcode = '22023';
      end if;
    elsif (new.utm - v_classic) is distinct from (coalesce(old.utm, '{}'::jsonb) - v_classic) then
      raise exception 'only the five utm_* values of utm are editable' using errcode = '22023';
    end if;
    foreach v_key in array v_classic loop
      v_value := new.utm -> v_key;
      if v_value is not null and v_value <> 'null'::jsonb
         and (jsonb_typeof(v_value) <> 'string' or char_length(v_value #>> '{}') > 200) then
        raise exception 'utm value for % must be text of at most 200 characters', v_key using errcode = '22023';
      end if;
    end loop;
  end if;
  return new;
end;
$$;

-- public.prefill_public_submit: the latest body (20261006021298_prefill_link_review_1117.sql), only the raise message changed
create or replace function public.prefill_public_submit(p_token text, p_ip_hash text default null, p_values jsonb default null)
returns jsonb
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_take record;
  v_link app.prefill_links;
  v_form public.prefill_forms;
  v_type text;
  v_row jsonb;
  v_custom_now jsonb;
  v_fields jsonb;
  v_field jsonb;
  v_key text;
  v_value jsonb;
  v_text text;
  v_def public.field_definitions;
  v_set jsonb := '{}'::jsonb;
  v_custom jsonb := '{}'::jsonb;
  v_changed text[] := '{}';
  v_skipped text[] := '{}';
  v_count integer;
  v_norm text;
  v_date date;
  v_body text;
begin
  v_take := app.prefill_link_take(p_token, p_ip_hash);
  if v_take.verdict = 'rate' then
    return jsonb_build_object('rate_limited', true);
  end if;
  if v_take.verdict = 'done' then
    return jsonb_build_object('status', 'done');
  end if;
  -- one submission per link: the row lock orders two at once; the second sees it sent
  select * into v_link from app.prefill_links l where l.id = (v_take.link).id for update;
  if v_link.submitted_at is not null then
    return jsonb_build_object('status', 'done');
  end if;
  -- judged again on the locked row (turned off or closed between the lookup and the lock)
  if v_link.revoked_at is not null or not app.prefill_link_usable(v_link) then
    raise exception 'link not found' using errcode = 'P0002';
  end if;
  -- 10 submissions per link in 10 minutes (an invalid one counts too)
  update app.prefill_links l
     set submit_window_started_at = case when l.submit_window_started_at > now() - interval '10 minutes' then l.submit_window_started_at else now() end,
         submit_count = case when l.submit_window_started_at > now() - interval '10 minutes' then l.submit_count + 1 else 1 end
   where l.id = v_link.id
  returning l.submit_count into v_count;
  if v_count > 10 then
    return jsonb_build_object('rate_limited', true);
  end if;
  -- a wrong answer is answered, not raised, so the try above stays counted (an exception would roll it back)
  begin
  if p_values is null or jsonb_typeof(p_values) <> 'object' then
    raise exception 'the answers are not an object' using errcode = '22023';
  end if;

  select * into v_form from public.prefill_forms f where f.organization_id = v_link.organization_id and f.id = v_link.prefill_form_id;
  v_type := case when v_link.lead_id is not null then 'lead' else 'contact' end;
  -- the record, locked for the write
  if v_link.lead_id is not null then
    select to_jsonb(r) into v_row from public.leads r where r.organization_id = v_link.organization_id and r.id = v_link.lead_id for update;
  else
    select to_jsonb(r) into v_row from public.contacts r where r.organization_id = v_link.organization_id and r.id = v_link.contact_id for update;
  end if;
  v_custom_now := case when jsonb_typeof(v_row -> 'custom_fields') = 'object' then v_row -> 'custom_fields' else '{}'::jsonb end;
  v_fields := app.prefill_link_fields(v_link);

  -- only the fields the page shows; anything else is refused
  for v_key in select k from jsonb_object_keys(p_values) k loop
    if not exists (select 1 from jsonb_array_elements(v_fields) e where e ->> 'key' = v_key) then
      raise exception 'unknown field' using errcode = '22023';
    end if;
  end loop;

  for v_field in select e from jsonb_array_elements(v_fields) e loop
    v_key := v_field ->> 'key';
    v_value := p_values -> v_key;
    if v_value is not null and (jsonb_typeof(v_value) = 'null'
                                or (jsonb_typeof(v_value) = 'string' and btrim(v_value #>> '{}') = '')
                                or (jsonb_typeof(v_value) = 'array' and jsonb_array_length(v_value) = 0)) then
      v_value := null;
    end if;
    if v_key like 'cf:%' then
      select * into v_def from public.field_definitions d
       where d.organization_id = v_link.organization_id and d.object_type = v_type and d.key = substr(v_key, 4);
      if v_value is null then
        if v_def.is_required and coalesce(jsonb_typeof(v_field -> 'value'), 'null') = 'null' then
          raise exception 'required field missing: %', v_key using errcode = '22023';
        end if;
        continue;
      end if;
      if v_def.field_type in ('text', 'address') and jsonb_typeof(v_value) = 'string' then
        v_value := to_jsonb(btrim(v_value #>> '{}'));
        if char_length(v_value #>> '{}') > 500 then
          raise exception 'invalid custom field: %', v_def.key using errcode = '22023';
        end if;
      end if;
      if not app.custom_value_ok(v_def.field_type, v_def.options, v_value) then
        raise exception 'invalid custom field: %', v_def.key using errcode = '22023';
      end if;
      continue when (v_custom_now -> v_def.key) is not distinct from v_value;
      -- FLD-07: a read-only value that is filled stays; a unique value another live record holds stays
      if v_def.is_read_only and coalesce(jsonb_typeof(v_field -> 'value'), 'null') <> 'null' then
        v_skipped := v_skipped || v_def.label;
        continue;
      end if;
      if v_def.is_unique then
        v_norm := app.custom_unique_norm(v_def.field_type, v_value);
        if v_norm is not null and exists (select 1 from app.custom_unique_values u
                                           where u.field_id = v_def.id and u.norm_value = v_norm
                                             and u.record_id <> coalesce(v_link.lead_id, v_link.contact_id)) then
          v_skipped := v_skipped || v_def.label;
          continue;
        end if;
      end if;
      v_custom := v_custom || jsonb_build_object(v_def.key, v_value);
      v_changed := v_changed || v_def.label;
    else
      continue when v_value is null;
      if jsonb_typeof(v_value) <> 'string' then
        raise exception 'invalid field: %', v_key using errcode = '22023';
      end if;
      v_text := btrim(v_value #>> '{}');
      -- control, direction and zero-width characters never enter a built-in field (SGN-02's class)
      if v_text ~ '[[:cntrl:]]' or v_text ~ app.document_invisible_class() then
        raise exception 'invalid field: %', v_key using errcode = '22023';
      end if;
      -- the email and phone are filled only when the record holds none; a different typed value is kept as skipped
      if v_key in ('email', 'phone') and coalesce(btrim(v_row ->> v_key), '') <> '' then
        if lower(btrim(v_row ->> v_key)) is distinct from lower(v_text) then
          v_skipped := v_skipped || app.prefill_builtin_label(v_key);
        end if;
        continue;
      end if;
      if v_key = 'email' then
        v_text := lower(v_text);
        if char_length(v_text) > 254 or v_text !~ '^[^@[:space:]]+@[^@[:space:]]+\.[^@[:space:]]+$' then
          raise exception 'invalid email address' using errcode = '22023';
        end if;
      elsif v_key = 'phone' then
        if char_length(v_text) > 40 or app.normalize_phone(v_text) is null then
          raise exception 'invalid phone' using errcode = '22023';
        end if;
      elsif v_key = 'birth_date' then
        if v_text !~ '^\d{4}-\d{2}-\d{2}$' then
          raise exception 'invalid birth date' using errcode = '22023';
        end if;
        begin
          v_date := v_text::date;
        exception when others then
          raise exception 'invalid birth date' using errcode = '22023';
        end;
        -- RVW-115: "today" in the business's own time zone, as every other date rule
        if v_date < date '1900-01-01' or v_date > (now() at time zone app.intake_zone(
             (select o.timezone from public.organizations o where o.id = v_link.organization_id)))::date then
          raise exception 'invalid birth date' using errcode = '22023';
        end if;
      elsif char_length(v_text) > 200 then
        raise exception 'invalid field: %', v_key using errcode = '22023';
      end if;
      continue when (v_row ->> v_key) is not distinct from v_text;
      v_set := v_set || jsonb_build_object(v_key, v_text);
      v_changed := v_changed || app.prefill_builtin_label(v_key);
    end if;
  end loop;

  if v_set <> '{}'::jsonb or v_custom <> '{}'::jsonb then
    begin
      -- FLD-07: judged now, so a value another transaction took meanwhile answers here instead of failing at commit
      set constraints app.custom_unique_values_value immediate;
      if v_link.lead_id is not null then
        update public.leads r set
          full_name = case when v_set ? 'full_name' then v_set ->> 'full_name' else r.full_name end,
          phone = case when v_set ? 'phone' then v_set ->> 'phone' else r.phone end,
          email = case when v_set ? 'email' then v_set ->> 'email' else r.email end,
          company_name = case when v_set ? 'company_name' then v_set ->> 'company_name' else r.company_name end,
          job_title = case when v_set ? 'job_title' then v_set ->> 'job_title' else r.job_title end,
          custom_fields = case when v_custom <> '{}'::jsonb then coalesce(r.custom_fields, '{}'::jsonb) || v_custom else r.custom_fields end
         where r.organization_id = v_link.organization_id and r.id = v_link.lead_id;
      else
        update public.contacts r set
          first_name = case when v_set ? 'first_name' then v_set ->> 'first_name' else r.first_name end,
          last_name = case when v_set ? 'last_name' then v_set ->> 'last_name' else r.last_name end,
          phone = case when v_set ? 'phone' then v_set ->> 'phone' else r.phone end,
          email = case when v_set ? 'email' then v_set ->> 'email' else r.email end,
          job_title = case when v_set ? 'job_title' then v_set ->> 'job_title' else r.job_title end,
          address_line = case when v_set ? 'address_line' then v_set ->> 'address_line' else r.address_line end,
          city = case when v_set ? 'city' then v_set ->> 'city' else r.city end,
          birth_date = case when v_set ? 'birth_date' then (v_set ->> 'birth_date')::date else r.birth_date end,
          custom_fields = case when v_custom <> '{}'::jsonb then coalesce(r.custom_fields, '{}'::jsonb) || v_custom else r.custom_fields end
         where r.organization_id = v_link.organization_id and r.id = v_link.contact_id;
      end if;
      set constraints app.custom_unique_values_value deferred;
    exception
      when unique_violation then
        set constraints app.custom_unique_values_value deferred;
        return jsonb_build_object('status', 'invalid', 'reason', 'unique');
      when others then
        -- any other refusal of the write (a constraint, a trigger): answered, so the counters stay; nothing personal
        set constraints app.custom_unique_values_value deferred;
        return jsonb_build_object('status', 'error');
    end;
  end if;

  update app.prefill_links l set submitted_at = now() where l.id = v_link.id;

  -- the timeline: the template's name and the fields' labels only, never a value; no author (part three's guard)
  v_body := 'הלקוח מילא את הטופס: ' || v_form.name
            || case when cardinality(v_changed) > 0 then ' · עודכנו: ' || array_to_string(v_changed, ', ') else ' · ללא שינויים' end
            || case when cardinality(v_skipped) > 0 then ' · לא עודכנו: ' || array_to_string(v_skipped, ', ') else '' end;
  insert into public.activities (organization_id, type, lead_id, contact_id, body, metadata, created_by)
  values (v_link.organization_id, 'system', v_link.lead_id, v_link.contact_id, left(v_body, 2000),
          jsonb_build_object('kind', 'prefill_submitted', 'prefill_link_id', v_link.id, 'form_name', v_form.name,
                             'changed', to_jsonb(v_changed), 'skipped', to_jsonb(v_skipped)), null);

  -- the notice: the template's name only
  insert into public.notifications (organization_id, user_id, type, title, body, entity_type, entity_id)
  select v_link.organization_id, t, 'system', 'הלקוח מילא טופס השלמת פרטים', v_form.name, v_type,
         coalesce(v_link.lead_id, v_link.contact_id)
    from app.prefill_notice_targets(v_link) t;

  return jsonb_build_object('status', 'saved', 'skipped', to_jsonb(v_skipped));
  exception when sqlstate '22023' then
    -- the fixed English messages of the checks above: a field's key at most, never a value
    return jsonb_build_object('status', 'invalid', 'error', sqlerrm);
  end;
end;
$$;

-- public.record_summary: the latest body (20261006006900_meeting_contact.sql), only the raise message changed
create or replace function public.record_summary(p_org uuid, p_type text, p_id uuid) returns jsonb
language plpgsql stable security invoker
set search_path = ''
as $$
declare
  v_contacts uuid[];
  v_company uuid;
begin
  if p_type = 'contact' then
    v_contacts := array[p_id];
    v_company := null;
  elsif p_type = 'company' then
    select coalesce(array_agg(c.id), '{}') into v_contacts
      from public.contacts c
     where c.organization_id = p_org and c.company_id = p_id and c.deleted_at is null;
    v_company := p_id;
  else
    raise exception 'record_summary: unknown type' using errcode = '22023';
  end if;

  return jsonb_build_object(
    'deals', (
      select coalesce(jsonb_agg(jsonb_build_object('status', x.status, 'currency', x.currency, 'count', x.n, 'sum', x.total)
                                order by x.status, x.currency), '[]'::jsonb)
        from (select d.status, d.currency, count(*) as n, sum(d.amount_agorot) as total
                from public.deals d
               where d.organization_id = p_org
                 and d.deleted_at is null
                 and d.status in ('open', 'won')
                 and (d.contact_id = any(v_contacts) or d.company_id = v_company)
               group by d.status, d.currency) x
    ),
    'last_touch', (
      select jsonb_build_object('type', a.type, 'occurred_at', a.occurred_at)
        from public.activities a
       where a.organization_id = p_org
         and a.type in ('note', 'call', 'meeting', 'email', 'whatsapp', 'sms')
         and a.occurred_at <= now()
         and (a.contact_id = any(v_contacts) or a.company_id = v_company)
       order by a.occurred_at desc, a.id desc
       limit 1
    ),
    'next_task', (
      select jsonb_build_object('id', t.id, 'title', t.title, 'task_type', t.task_type, 'due_at', t.due_at)
        from public.tasks t
       where t.organization_id = p_org
         and t.deleted_at is null
         and t.status = 'open'
         and (t.contact_id = any(v_contacts) or t.company_id = v_company)
       order by t.due_at asc nulls last, t.created_at asc, t.id asc
       limit 1
    ),
    'open_tasks', (
      select count(*)
        from public.tasks t
       where t.organization_id = p_org
         and t.deleted_at is null
         and t.status = 'open'
         and (t.contact_id = any(v_contacts) or t.company_id = v_company)
    ),
    'next_meeting', (
      select jsonb_build_object('id', m.id, 'title', m.title, 'starts_at', m.starts_at)
        from public.meetings m
       where m.organization_id = p_org
         and m.status = 'planned'
         and m.ends_at > now()
         and (m.contact_id = any(v_contacts) or m.company_id = v_company)
       order by m.starts_at asc, m.id asc
       limit 1
    )
  );
end;
$$;

-- app.run_automation_actions: the latest body (20261006021352_document_automations.sql), only the raise message changed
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
                           'prepare_document') and v_warning is not null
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

