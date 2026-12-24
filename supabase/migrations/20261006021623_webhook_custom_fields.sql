-- CAP-13 / owner (819) ב (23 December 2026): an incoming lead webhook (forms of kind 'webhook', POST /api/in/<token>)
-- takes custom field values of the business's lead fields too.
--
-- * The app (src/features/intake/webhook-format.ts, webhookCustomInputs) hands every body field it does not already
--   read (the five lead fields and their aliases, campaign parameters) to intake_submit as payload 'custom', by the
--   name the sender used: at most 60, values cut to 5,000 characters, lists to 50 items.
-- * app.intake_webhook_custom(org, inputs) maps a name (case folded) to an active lead field of the business by
--   'cf:<key>' or 'cf_<key>' (the hosted form's input name), else by the bare key ("budget", owner (838) ב: only while
--   no other lead field has that key or label; a clash matches nothing and goes to the note), else by the field's label
--   (trimmed; the oldest field of a label wins). The value is brought into the field's shape (app.intake_webhook_value:
--   numbers without commas, as the hosted form reads them; shekels into agorot; "on"/"true"/"1"/"כן" for a checkbox; a
--   comma list for a multiple choice; a date-time without a zone read in the business's zone; an ID padded to 9
--   digits; a link without a scheme gets https://) and judged by app.custom_value_ok, the rule of a regular form.
-- * Never accepted: a field with privacy_class 'sensitive', a switched-off field, and every type a public form never
--   shows (FORM_NEVER_TYPES: user, rich_text, duration, status, record_link, file, formula, rollup, autonumber). When a
--   name MAY mean such a field (any of its candidates by key, prefixed key or label, over all the business's lead
--   fields), only the name is listed, never the value (owner (837) א; review), also when it clashes with another field
--   or is a near-miss spelling of one (app.intake_webhook_fold: NFKC, marks dropped, letters and digits only, so
--   "cf: key", "label *", fullwidth). A sensitive field or a never-taken type blocks whether active or not; a
--   switched-off field of an allowed type blocks only when no active field takes the name (its replacement still does).
--   The fold's letter class follows the database's Unicode ctype (hosted: en_US.UTF-8 with the ICU provider; local:
--   C.UTF-8); under a plain "C" ctype non-ASCII letters fold to empty, which fails safe (an empty fold is blocked while
--   any blocked field's label also folds to empty: name only, never a value). A name made only of symbols, which folds
--   to empty, is likewise listed by name only while a blocked field's label folds to empty (the safe side; that value
--   is lost). A second, independent line: the field finally chosen is judged again by app.intake_webhook_takes (its
--   privacy class and type), and a field that fails it lists the name only, whatever the fold said.
-- * A name no field answers to, or a value the field refuses, never fails the lead: it is listed, with its value, in
--   the lead's message under "שדות שלא נקלטו:" (20 lines, at most 3,000 characters; the sender's own message is cut
--   first, so the note keeps its room within 5,000). Technical fields senders add (form id or name, referrer, page
--   title or address, IP or client address, user agent, date and time of sending, tokens; compared on letters and
--   digits only), names starting with "_" and bracketed names (meta[...], fields[...][id]) are left out quietly
--   whenever no field is chosen, a clash included (owner (839) א).
-- * The inquiry kept in form_submissions never holds custom values (app.trim_submission_payload keeps the five lead
--   fields only), so a sensitive value sent is kept nowhere.
--
-- public.intake_submit is 021093's body with one block (after the web form's field loop); statement_timeout 60s as
-- 021461 set it. Every line the earlier notes ask to keep (org_takes_leads, v_rotation_closed, v_leads_on,
-- app.intake_form_id, app.emit_form_submitted) is unchanged.

create or replace function app.intake_webhook_value(p_type text, p_options jsonb, p_raw jsonb, p_zone text)
returns jsonb
language plpgsql stable
set search_path = ''
as $$
declare
  v_text text;
  v_parts text[];
  v_whole text;
  v_frac text;
begin
  if p_raw is null or jsonb_typeof(p_raw) = 'null' then
    return null;
  end if;
  if p_type = 'checkbox' and jsonb_typeof(p_raw) = 'boolean' then
    return p_raw;
  end if;
  if p_type = 'multi_select' then
    if jsonb_typeof(p_raw) = 'array' then
      select coalesce(array_agg(distinct btrim(a.value)), '{}') into v_parts
        from jsonb_array_elements_text(p_raw) a where btrim(a.value) <> '';
    elsif jsonb_typeof(p_raw) in ('string', 'number') then
      select coalesce(array_agg(distinct btrim(s.part)), '{}') into v_parts
        from regexp_split_to_table(p_raw #>> '{}', '[,;\n]') s(part) where btrim(s.part) <> '';
    else
      return p_raw;
    end if;
    if cardinality(v_parts) = 0 then
      return null;
    end if;
    -- in the field's own order, like the form; a value outside the options stays, so the rule refuses it
    if coalesce(p_options, '[]'::jsonb) @> to_jsonb(v_parts) then
      return (select coalesce(jsonb_agg(o.value order by o.n), '[]'::jsonb)
                from jsonb_array_elements_text(p_options) with ordinality o(value, n)
               where o.value = any (v_parts));
    end if;
    return to_jsonb(v_parts);
  end if;
  if jsonb_typeof(p_raw) = 'array' then
    -- one value from a repeated name: the first
    p_raw := p_raw -> 0;
    if p_raw is null then
      return null;
    end if;
  end if;
  if jsonb_typeof(p_raw) not in ('string', 'number', 'boolean') then
    return p_raw;
  end if;
  v_text := btrim(p_raw #>> '{}');
  if v_text = '' then
    return null;
  end if;
  case p_type
    when 'number' then
      v_text := replace(v_text, ',', '');
      if v_text ~ '^-?[0-9]{1,15}(\.[0-9]{1,6})?$' then
        return to_jsonb(v_text::numeric);
      end if;
    when 'percent' then
      v_text := regexp_replace(v_text, '[%[:space:]]', '', 'g');
      if v_text ~ '^-?[0-9]{1,6}(\.[0-9]{1,6})?$' and abs(v_text::numeric) <= 100000 then
        return to_jsonb(v_text::numeric);
      end if;
    when 'currency' then
      -- shekels, as typed on a form (parseMoneyToAgorot): agorot
      v_text := regexp_replace(v_text, '[,[:space:]₪]', '', 'g');
      if v_text ~ '^[0-9]{1,13}(\.[0-9]{1,2})?$' then
        v_whole := split_part(v_text, '.', 1);
        v_frac := rpad(split_part(v_text, '.', 2), 2, '0');
        return to_jsonb(v_whole::bigint * 100 + v_frac::bigint);
      end if;
    when 'rating' then
      if v_text ~ '^[0-9]{1,2}$' then
        return to_jsonb(v_text::integer);
      end if;
    when 'checkbox' then
      if lower(v_text) in ('on', 'true', '1', 'yes', 'כן', 'checked') then
        return 'true'::jsonb;
      elsif lower(v_text) in ('off', 'false', '0', 'no', 'לא') then
        return 'false'::jsonb;
      end if;
    when 'datetime' then
      -- a time without a zone is the business's time (the form reads it so)
      if v_text ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}[T ][0-9]{2}:[0-9]{2}(:[0-9]{2})?$' then
        begin
          return to_jsonb(to_char((replace(v_text, 'T', ' ')::timestamp at time zone coalesce(p_zone, 'Asia/Jerusalem'))
                                    at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"'));
        exception when others then
          null;
        end;
      end if;
    when 'email' then
      return to_jsonb(lower(v_text));
    when 'url' then
      if v_text !~* '^https?://' then
        return to_jsonb('https://' || v_text);
      end if;
    when 'il_id', 'il_company_id' then
      v_text := regexp_replace(v_text, '[[:space:]-]', '', 'g');
      if v_text ~ '^[0-9]{5,9}$' then
        return to_jsonb(lpad(v_text, 9, '0'));
      end if;
    else
      null;
  end case;
  return to_jsonb(v_text);
end;
$$;

revoke all on function app.intake_webhook_value(text, jsonb, jsonb, text) from public, anon, authenticated, service_role;

-- One line of the note: control characters out, cut short
create or replace function app.intake_webhook_note_text(p_text text, p_max integer) returns text
language sql immutable
set search_path = ''
as $$
  select left(btrim(regexp_replace(coalesce(p_text, ''), '[[:cntrl:]]+', ' ', 'g')), p_max)
$$;

revoke all on function app.intake_webhook_note_text(text, integer) from public, anon, authenticated, service_role;

-- A name folded for the blocked-field test (review): NFKC (fullwidth and compatibility forms), lower case, NFD with the
-- combining marks of Latin, Greek, Hebrew (niqqud) and Arabic dropped, then every character that is not a letter or a
-- digit dropped ([:alnum:], Unicode-aware under a UTF-8 ctype such as C.UTF-8 or en_US.UTF-8), so spaces, no-break
-- spaces, direction marks, ":" / "*" / "-" / "." all go. Under a plain "C" ctype only ASCII would stay; the empty-fold
-- rule in app.intake_webhook_custom then still lists the name only.
create or replace function app.intake_webhook_fold(p_text text) returns text
language sql immutable
set search_path = ''
as $$
  select regexp_replace(
           regexp_replace(normalize(lower(normalize(coalesce(p_text, ''), NFKC)), NFD),
                          '[' || chr(768) || '-' || chr(879) || chr(1425) || '-' || chr(1479)
                              || chr(1611) || '-' || chr(1631) || chr(1648) || ']', '', 'g'),
           '[^[:alnum:]]', '', 'g')
$$;

revoke all on function app.intake_webhook_fold(text) from public, anon, authenticated, service_role;

-- Whether a value may ever be taken into a lead field of this type and privacy class: never a sensitive field, never a
-- type a public form never shows (FORM_NEVER_TYPES). Read twice in app.intake_webhook_custom: for the folded block list,
-- and again on the field finally chosen (review: a second line of defence that holds even when the fold misses).
create or replace function app.intake_webhook_takes(p_type text, p_privacy text) returns boolean
language sql immutable
set search_path = ''
as $$
  select coalesce(p_privacy is distinct from 'sensitive'
                  and p_type not in ('user', 'rich_text', 'duration', 'status', 'record_link', 'file',
                                     'formula', 'rollup', 'autonumber'), false)
$$;

revoke all on function app.intake_webhook_takes(text, text) from public, anon, authenticated, service_role;

create or replace function app.intake_webhook_custom(p_org uuid, p_inputs jsonb, out custom jsonb, out note text)
language plpgsql stable security definer
set search_path = ''
as $$
declare
  v_zone text;
  v_entry record;
  v_name text;
  v_fold text;
  v_def record;
  v_value jsonb;
  v_raw_text text;
  v_lines text[] := '{}';
  v_more integer := 0;
  v_seen integer := 0;
  v_lower text;
  v_nfold text;
  v_prefixed text;
  v_candidates integer;
  v_key_hits integer;
  -- folded key, 'cf'||key and label of the fields a value is never taken for, active or not (sensitive, never-taken
  -- type), and of the switched-off fields of an allowed type (they block only when no active field takes the name)
  v_hard text[];
  v_soft text[];
  v_hard_empty boolean;
  v_soft_empty boolean;
begin
  custom := '{}'::jsonb;
  note := null;
  if p_org is null or jsonb_typeof(p_inputs) is distinct from 'object' then
    return;
  end if;
  select o.timezone into v_zone from public.organizations o where o.id = p_org;

  -- the business's blocked fields, folded once per call
  select coalesce(array_agg(f.v) filter (where f.hard), '{}'), coalesce(array_agg(f.v) filter (where not f.hard), '{}'),
         coalesce(bool_or(f.hard and f.label_empty), false), coalesce(bool_or(not f.hard and f.label_empty), false)
    into v_hard, v_soft, v_hard_empty, v_soft_empty
    from (select not app.intake_webhook_takes(d.field_type, d.privacy_class) as hard,
                 app.intake_webhook_fold(d.label) = '' as label_empty,
                 x.v
            from public.field_definitions d
           cross join lateral unnest(array[app.intake_webhook_fold(d.key), app.intake_webhook_fold('cf' || d.key),
                                           app.intake_webhook_fold(d.label)]) x(v)
           where d.organization_id = p_org and d.object_type = 'lead'
             and (not d.is_active or not app.intake_webhook_takes(d.field_type, d.privacy_class))
             and x.v <> '') f;

  for v_entry in select e.key, e.value from jsonb_each(p_inputs) e order by e.key loop
    v_seen := v_seen + 1;
    exit when v_seen > 60;
    v_name := app.intake_webhook_note_text(v_entry.key, 100);
    continue when v_name = '';
    v_lower := lower(v_name);
    v_prefixed := case when v_lower ~ '^cf[:_][a-z][a-z0-9_]{0,39}$' then substr(v_lower, 4) end;
    v_nfold := app.intake_webhook_fold(v_name);
    -- a name that may mean a sensitive field or a type never taken, active or not: the name only, never the value
    -- (owner (837) א, review): matched exactly or as a near-miss spelling ("cf: key", "cf-key", "label *", "label:",
    -- spaces, marks, niqqud, fullwidth); a name that folds to nothing while such a field's label also does: the same
    if (v_nfold <> '' and v_nfold = any (v_hard)) or (v_nfold = '' and v_hard_empty) then
      if cardinality(v_lines) < 20 then
        v_lines := v_lines || (v_name || ' (שדה שלא נקלט מ-webhook)');
      else
        v_more := v_more + 1;
      end if;
      continue;
    end if;

    -- the active fields that may take it: by the prefixed key, the bare key (owner (838) ב) or the label, case folded
    select count(*), count(*) filter (where d.key = v_lower)
      into v_candidates, v_key_hits
      from public.field_definitions d
     where d.organization_id = p_org and d.object_type = 'lead' and d.is_active
       and (d.key = v_lower or d.key = v_prefixed or lower(btrim(d.label)) = v_lower);

    select d.key into v_def from public.field_definitions d where false;
    if v_prefixed is not null and exists (select 1 from public.field_definitions d
                                           where d.organization_id = p_org and d.object_type = 'lead' and d.is_active
                                             and d.key = v_prefixed) then
      select d.key, d.label, d.field_type, d.options, d.privacy_class into v_def
        from public.field_definitions d
       where d.organization_id = p_org and d.object_type = 'lead' and d.key = v_prefixed;
    elsif v_key_hits > 0 then
      -- owner (838) ב: a bare key matches only while no other active field has that key or label
      if v_candidates = 1 then
        select d.key, d.label, d.field_type, d.options, d.privacy_class into v_def
          from public.field_definitions d
         where d.organization_id = p_org and d.object_type = 'lead' and d.key = v_lower;
      end if;
    elsif v_candidates > 0 then
      select d.key, d.label, d.field_type, d.options, d.privacy_class into v_def
        from public.field_definitions d
       where d.organization_id = p_org and d.object_type = 'lead' and d.is_active and lower(btrim(d.label)) = v_lower
       order by d.created_at, d.id
       limit 1;
    end if;

    -- second line of defence (review): the field chosen is judged again on its own privacy class and type, so a value is
    -- never taken for, nor listed with, a sensitive field or a never-taken type even when the fold above missed the name
    -- (a ctype that folds differently, a label whose fold and lower case disagree). The candidates are not filtered by
    -- this: a filtered-out field would leave the name unmatched, and an unmatched name is listed WITH its value.
    if v_def.key is not null and not app.intake_webhook_takes(v_def.field_type, v_def.privacy_class) then
      if cardinality(v_lines) < 20 then
        v_lines := v_lines || (v_name || ' (שדה שלא נקלט מ-webhook)');
      else
        v_more := v_more + 1;
      end if;
      continue;
    end if;

    -- a switched-off field of an allowed type: the name only, but only when no active field takes the name (review:
    -- a switched-off "תקציב" never stops its active replacement)
    if v_def.key is null and ((v_nfold <> '' and v_nfold = any (v_soft)) or (v_nfold = '' and v_soft_empty)) then
      if cardinality(v_lines) < 20 then
        v_lines := v_lines || (v_name || ' (שדה שלא נקלט מ-webhook)');
      else
        v_more := v_more + 1;
      end if;
      continue;
    end if;

    if v_def.key is null then
      -- technical fields senders add are left out quietly (folded to letters and digits): ids, addresses, browser,
      -- page, time of sending, tokens; names starting with "_" and bracketed names (meta[...], fields[...][id])
      v_fold := app.intake_webhook_fold(v_name);
      continue when (left(v_name, 1) = '_' or position('[' in v_name) > 0
        or v_fold in ('formid', 'formname', 'form', 'referer', 'referrer', 'remoteip', 'ip', 'ipaddress', 'clientip',
                      'remoteaddr', 'useragent', 'httpuseragent', 'pagetitle', 'pageurl', 'date', 'time', 'poweredby',
                      'submittedat', 'submit', 'action', 'nonce', 'grecaptcharesponse', 'recaptcha',
                      'cfturnstileresponse'));
      v_raw_text := app.intake_webhook_note_text(
        case when jsonb_typeof(v_entry.value) = 'array'
             then (select string_agg(a.value, ', ') from jsonb_array_elements_text(v_entry.value) a)
             else v_entry.value #>> '{}' end, 200);
      continue when v_raw_text = '' or v_raw_text is null;
      if cardinality(v_lines) < 20 then
        v_lines := v_lines || (v_name || ': ' || v_raw_text);
      else
        v_more := v_more + 1;
      end if;
      continue;
    end if;

    -- the first value sent for a field wins
    continue when custom ? v_def.key;

    v_value := app.intake_webhook_value(v_def.field_type, v_def.options, v_entry.value, v_zone);
    continue when v_value is null;
    if app.custom_value_ok(v_def.field_type, v_def.options, v_value) then
      custom := custom || jsonb_build_object(v_def.key, v_value);
    else
      v_raw_text := app.intake_webhook_note_text(
        case when jsonb_typeof(v_entry.value) = 'array'
             then (select string_agg(a.value, ', ') from jsonb_array_elements_text(v_entry.value) a)
             else v_entry.value #>> '{}' end, 200);
      if cardinality(v_lines) < 20 then
        v_lines := v_lines || (app.intake_webhook_note_text(v_def.label, 80) || ': ' || coalesce(v_raw_text, ''));
      else
        v_more := v_more + 1;
      end if;
    end if;
  end loop;

  if cardinality(v_lines) > 0 then
    note := 'שדות שלא נקלטו:' || chr(10) || array_to_string(v_lines, chr(10))
            || case when v_more > 0 then chr(10) || 'ועוד ' || v_more else '' end;
  end if;
end;
$$;

revoke all on function app.intake_webhook_custom(uuid, jsonb) from public, anon, authenticated, service_role;

create or replace function public.intake_submit(
  p_token      text,
  p_kind       text,
  p_payload    jsonb,
  p_ip_hash    text default null,
  p_user_agent text default null,
  p_is_spam    boolean default false
) returns jsonb
language plpgsql security definer
set search_path = ''
set statement_timeout = '60s'
as $$
declare
  v_form public.forms%rowtype;
  v_status uuid;
  v_owner uuid;
  v_lead uuid;
  v_phone_e164 text;
  -- matched lead (and the contact it became) or matched contact
  v_lead_match uuid;
  v_lead_owner uuid;
  v_lead_contact uuid;
  v_contact_match uuid;
  v_contact_owner uuid;
  v_field jsonb;
  v_key text;
  v_full_name text := nullif(left(btrim(coalesce(p_payload ->> 'full_name', '')), 200), '');
  v_phone text := nullif(left(btrim(coalesce(p_payload ->> 'phone', '')), 40), '');
  v_email text := nullif(lower(left(btrim(coalesce(p_payload ->> 'email', '')), 254)), '');
  v_company text := nullif(left(btrim(coalesce(p_payload ->> 'company_name', '')), 200), '');
  v_message text := nullif(left(btrim(coalesce(p_payload ->> 'message', '')), 5000), '');
  -- CAP-02 / ADS-01: where the visit came from (cleaned, known keys only)
  v_attr jsonb := app.intake_attribution(p_payload -> 'attribution');
  -- CAP-01: custom values as sent, and what is kept of them
  v_custom_in jsonb := case when jsonb_typeof(p_payload -> 'custom') = 'object' then p_payload -> 'custom' else '{}'::jsonb end;
  v_custom jsonb := '{}'::jsonb;
  -- values of the shown fields by form key, for the conditions of later fields
  v_values jsonb := '{}'::jsonb;
  v_shown text[] := '{}';
  v_value jsonb;
  v_cond jsonb;
  v_type text;
  v_options jsonb;
  -- SPD-05: when the person asked to be called back ('now' or a slot 'YYYY-MM-DD-HH', its business date and start hour)
  v_callback text := nullif(left(btrim(coalesce(p_payload ->> 'callback', '')), 40), '');
  v_callback_at timestamptz;
  v_callback_phrase text;
  v_callback_note text;
  v_task_owner uuid;
  v_task uuid;
  -- CAP-09: the rotation has members, but none is in working hours (or all are on leave)
  v_rotation_closed boolean := false;
  -- CAP-08: the team the new lead belongs to and is distributed in (the form's, or a matching rule's)
  v_team uuid;
  -- HEB-08: the form's owner was away with no usable deputy
  v_absent uuid;
  -- CON-10: how the person likes to be contacted, when the form asks (one of the four, else none)
  v_channel text := case when p_payload ->> 'preferred_channel' in ('phone', 'whatsapp', 'email', 'sms')
                         then p_payload ->> 'preferred_channel' end;
  -- CAP-08: the person's language, when the form asks (one of the contacts' codes, else none)
  v_locale text := case when p_payload ->> 'preferred_locale' in ('he', 'ar', 'en', 'ru', 'am', 'fr', 'es')
                        then p_payload ->> 'preferred_locale' end;
  -- CAP-08: a distribution rule that names one person
  v_rule_user uuid;
  -- LEAD-08 (owner, 18 October 2026, answer (א)): the business switched leads off; the inquiry becomes a contact
  v_leads_on boolean;
  v_contact uuid;
  v_name text;
  -- LEAD-04 / CAP-08 (020830): the product the person asked about, when the form asks (checked below)
  v_product_raw text := case when jsonb_typeof(p_payload -> 'requested_product_id') = 'string'
                             then nullif(left(btrim(p_payload ->> 'requested_product_id'), 64), '') end;
  v_product uuid;
  v_product_name text;
  -- CAP-07 / CNS-04: the channels whose marketing-consent box the person ticked (as sent; checked below), the ones
  -- that count, their wording, and the inquiry as stored (the ticked boxes' wording and version with it)
  v_consent_in text[] := case jsonb_typeof(p_payload -> 'marketing_consent')
                           when 'array' then array(select left(e.value, 20) from jsonb_array_elements_text(
                                                     case when jsonb_typeof(p_payload -> 'marketing_consent') = 'array'
                                                          then p_payload -> 'marketing_consent' end) with ordinality as e(value, n)
                                                    where e.n <= 10)
                           when 'string' then array[left(p_payload ->> 'marketing_consent', 20)]
                           else '{}'::text[] end;
  v_consent text[] := '{}';
  v_consent_wording jsonb;
  v_payload jsonb;
  -- BIZ-03 (021093): the source the new record gets (the form's, or "קוד QR" for a QR-tagged inquiry, app.intake_qr_source)
  v_source uuid;
  -- CAP-13 / owner (819) ב: a webhook's values that no field took, listed in the message
  v_webhook_note text;
begin
  select * into v_form from public.forms f
   where f.token = coalesce(p_token, '') and f.kind = p_kind;
  if not found or not v_form.is_active then
    raise exception 'form not found' using errcode = 'P0002';
  end if;
  -- read-only and suspended businesses keep taking leads (owner, 8 and 13 October 2026)
  if not app.org_takes_leads(v_form.organization_id) then
    raise exception 'the organization is read-only' using errcode = 'P0001', hint = 'org:read_only';
  end if;

  v_leads_on := app.org_leads_enabled(v_form.organization_id);
  -- CAP-07 follow-up: the form this request came through, for an entry awaiting a double opt-in
  -- (app.intake_marketing_consent reads it; transaction-local)
  perform set_config('app.intake_form_id', v_form.id::text, true);

  -- rate limits: per sender (10 in 10 minutes) and per form (500 an hour)
  if p_ip_hash is not null and (
    select count(*) from public.form_submissions s
     where s.form_id = v_form.id and s.ip_hash = p_ip_hash and s.created_at > now() - interval '10 minutes'
  ) >= 10 then
    raise exception 'too many submissions' using errcode = 'P0001', hint = 'rate_limited';
  end if;
  if (
    select count(*) from public.form_submissions s
     where s.form_id = v_form.id and s.created_at > now() - interval '1 hour'
  ) >= 500 then
    raise exception 'too many submissions' using errcode = 'P0001', hint = 'rate_limited';
  end if;

  if p_is_spam then
    insert into public.form_submissions (organization_id, form_id, status, payload, ip_hash, user_agent)
    values (v_form.organization_id, v_form.id, 'spam',
            -- CAP-07 / CNS-04: never the sender's own consent record
            case when jsonb_typeof(p_payload) = 'object' then p_payload - 'marketing_consent' else coalesce(p_payload, '{}'::jsonb) end,
            p_ip_hash, left(p_user_agent, 300));
    return jsonb_build_object('status', 'spam', 'success_message', v_form.success_message, 'redirect_url', v_form.redirect_url);
  end if;

  -- CAP-01: the form's fields in order. A hidden field loses its value and is
  -- never required; a shown custom field must hold a valid value.
  if v_form.kind = 'form' then
    for v_field in
      select a.value from jsonb_array_elements(case when jsonb_typeof(v_form.fields) = 'array' then v_form.fields else '[]'::jsonb end) a
    loop
      continue when jsonb_typeof(v_field) <> 'object';
      v_key := v_field ->> 'key';
      continue when v_key is null or v_key = any (v_shown);
      v_type := null;
      v_options := null;
      if v_key like 'cf:%' then
        select d.field_type, d.options into v_type, v_options
          from public.field_definitions d
         where d.organization_id = v_form.organization_id and d.object_type = 'lead'
           and d.key = substr(v_key, 4) and d.is_active;
        -- a field that is gone, switched off or picks a team member is not on the form (FLD-06 part B: nor a record link or a file)
        continue when v_type is null or v_type in ('user', 'record_link', 'file');
        v_value := v_custom_in -> substr(v_key, 4);
      elsif v_key = 'full_name' then v_value := to_jsonb(v_full_name);
      elsif v_key = 'phone' then v_value := to_jsonb(v_phone);
      elsif v_key = 'email' then v_value := to_jsonb(v_email);
      elsif v_key = 'company_name' then v_value := to_jsonb(v_company);
      elsif v_key = 'message' then v_value := to_jsonb(v_message);
      else
        continue;
      end if;
      if v_value is not null and jsonb_typeof(v_value) = 'null' then
        v_value := null;
      end if;

      v_cond := v_field -> 'show_if';
      if jsonb_typeof(v_cond) = 'object'
         and not coalesce((v_cond ->> 'field') = any (v_shown)
                          and app.intake_condition_met(v_values -> (v_cond ->> 'field'), v_cond ->> 'value'), false) then
        -- hidden: whatever was sent for it is dropped
        if v_key = 'full_name' then v_full_name := null;
        elsif v_key = 'phone' then v_phone := null;
        elsif v_key = 'email' then v_email := null;
        elsif v_key = 'company_name' then v_company := null;
        elsif v_key = 'message' then v_message := null;
        end if;
        continue;
      end if;

      v_shown := v_shown || v_key;
      if v_type is not null and app.intake_has_value(v_value) then
        if not app.custom_value_ok(v_type, v_options, v_value) then
          raise exception 'invalid custom field: %', substr(v_key, 4) using errcode = '22023';
        end if;
        v_custom := v_custom || jsonb_build_object(substr(v_key, 4), v_value);
      end if;
      if app.intake_has_value(v_value) then
        v_values := v_values || jsonb_build_object(v_key, v_value);
      end if;
      if v_field -> 'required' = 'true'::jsonb and not app.intake_has_value(v_value) then
        raise exception 'required field missing: %', v_key using errcode = '22023';
      end if;
    end loop;
  end if;

  -- CAP-13 / owner (819) ב: a webhook's custom values, by 'cf:<key>' / 'cf_<key>' or the field's label, judged by the
  -- rule of a regular form; what no field took is listed in the message and never fails the lead
  if v_form.kind = 'webhook' then
    select w.custom, w.note into v_custom, v_webhook_note
      from app.intake_webhook_custom(v_form.organization_id, v_custom_in) w;
    v_custom := coalesce(v_custom, '{}'::jsonb);
    if v_webhook_note is not null then
      -- the note keeps its room: the sender's own message is cut first (at most 3,000 for the note)
      v_webhook_note := left(v_webhook_note, 3000);
      v_message := case when v_message is null then v_webhook_note
                        else left(v_message, 5000 - char_length(v_webhook_note) - 2) || chr(10) || chr(10) || v_webhook_note end;
    end if;
  end if;

  if v_email is not null and v_email !~ '^[^@\s]+@[^@\s]+\.[^@\s]+$' then
    raise exception 'invalid email address' using errcode = '22023';
  end if;
  if v_full_name is null and v_phone is null and v_email is null then
    raise exception 'a name, phone or email is required' using errcode = '22023';
  end if;

  -- CAP-07 / CNS-04: a ticked box counts only on a web form that shows it now, and only with the address it is for
  -- (an email for email, a phone for SMS and WhatsApp; a field hidden by its condition gave none). An unticked or
  -- unknown box records nothing. The wording is the server's own, never the sender's.
  if v_form.kind = 'form' then
    select coalesce(array_agg(c.channel order by c.ord), '{}'),
           jsonb_object_agg(c.channel, app.marketing_consent_wording(c.channel, o.name))
      into v_consent, v_consent_wording
      from unnest(app.form_marketing_channels(v_form.marketing_consent_channels, v_form.fields)) with ordinality as c(channel, ord)
      cross join public.organizations o
     where o.id = v_form.organization_id
       and c.channel = any (v_consent_in)
       and ((c.channel = 'email' and v_email is not null) or (c.channel <> 'email' and v_phone is not null));
  end if;
  -- the inquiry as stored: never the sender's own "marketing_consent"; the server's record of the ticked boxes instead
  v_payload := case when jsonb_typeof(p_payload) = 'object' then p_payload - 'marketing_consent' else coalesce(p_payload, '{}'::jsonb) end
               || case when cardinality(v_consent) > 0
                       then jsonb_build_object('marketing_consent', jsonb_build_object(
                              'version', app.marketing_consent_version(), 'channels', to_jsonb(v_consent),
                              'wording', v_consent_wording))
                       else '{}'::jsonb end;

  -- CON-10: a channel counts only when the form asks
  if v_form.kind <> 'form' or not v_form.channel_choice then
    v_channel := null;
  end if;
  -- CAP-08: a language counts only when the form asks
  if v_form.kind <> 'form' or not v_form.locale_choice then
    v_locale := null;
  end if;
  -- LEAD-04 / CAP-08 (020830): a requested product counts only when the form asks and the business has the products
  -- flag. It must be one the form offers now (app.intake_form_products, the list intake_form shows); any other id,
  -- whatever it is (another business's, archived, not picked, unknown), gets the same refusal
  if v_form.kind = 'form' and v_form.product_choice and v_product_raw is not null
     and app.org_has_feature(v_form.organization_id, 'products') then
    if v_product_raw ~ '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$' then
      select p.id, p.name into v_product, v_product_name
        from app.intake_form_products(v_form.organization_id, v_form.product_ids, v_form.product_category_ids) p
       where p.id = v_product_raw::uuid;
    end if;
    if v_product is null then
      raise exception 'invalid requested product' using errcode = '22023', hint = 'requested_product:invalid';
    end if;
  end if;

  -- SPD-05: a call-back time counts only when the form offers the choice; a
  -- choice that is not one of the slots, or a slot that has ended, is refused
  -- (SPD-05 follow-ups: the slots this form offers now, app.intake_callback_pick())
  if v_form.kind = 'form' and v_form.callback_choice and v_callback is not null then
    select p.at, p.phrase into v_callback_at, v_callback_phrase
      from app.intake_callback_pick(v_form.organization_id, v_form.callback_slots_off, v_callback, now()) p;
    v_callback_note := 'ביקשו שנחזור אליהם ' || v_callback_phrase;
  else
    v_callback := null;
  end if;

  -- A repeat inquiry (same phone or email as a live lead, or as a contact)
  -- goes onto the existing record's timeline instead of creating a new lead.
  v_phone_e164 := app.normalize_phone(v_phone);
  -- LEAD-08: with leads off only contacts are matched (the business's old leads stay as they are)
  if v_leads_on then
    select l.id, l.owner_id, l.converted_contact_id into v_lead_match, v_lead_owner, v_lead_contact
      from public.leads l
     where l.organization_id = v_form.organization_id and l.deleted_at is null
       and ((v_phone_e164 is not null and l.phone_e164 = v_phone_e164)
            or (v_email is not null and lower(l.email) = v_email))
     order by l.created_at desc
     limit 1;
  end if;
  if v_lead_match is null then
    -- CON-01: the contact's primary phone or email, or any of its other ones
    select c.id, c.owner_id into v_contact_match, v_contact_owner
      from public.contacts c
     where c.organization_id = v_form.organization_id and c.deleted_at is null
       and c.id in (
         select c2.id from public.contacts c2
          where c2.organization_id = v_form.organization_id
            and ((v_phone_e164 is not null and c2.phone_e164 = v_phone_e164)
                 or (v_email is not null and lower(c2.email) = v_email))
         union
         select ch.contact_id from public.contact_channels ch
          where ch.organization_id = v_form.organization_id
            and ((v_phone_e164 is not null and ch.value_e164 = v_phone_e164)
                 or (v_email is not null and ch.kind = 'email' and ch.value = v_email)))
     order by c.created_at desc
     limit 1;
  end if;

  if v_lead_match is not null or v_contact_match is not null then
    -- first touch wins: the lead keeps its attribution and custom fields;
    -- this visit's are kept on the inquiry
    insert into public.activities (organization_id, type, body, lead_id, contact_id, metadata)
    values (
      v_form.organization_id, 'inquiry', v_message, v_lead_match,
      coalesce(v_lead_contact, v_contact_match),
      jsonb_build_object('form_id', v_form.id, 'form_name', v_form.name,
                         'full_name', v_full_name, 'phone', v_phone, 'email', v_email, 'company_name', v_company)
        || case when v_attr <> '{}'::jsonb then jsonb_build_object('attribution', v_attr) else '{}'::jsonb end
        || case when v_custom <> '{}'::jsonb then jsonb_build_object('custom_fields', v_custom) else '{}'::jsonb end
        || case when v_callback_at is not null then jsonb_build_object('callback_at', v_callback_at) else '{}'::jsonb end
        || case when v_channel is not null then jsonb_build_object('preferred_channel', v_channel) else '{}'::jsonb end
        || case when v_locale is not null then jsonb_build_object('preferred_locale', v_locale) else '{}'::jsonb end
        || case when v_product is not null
                then jsonb_build_object('requested_product_id', v_product, 'requested_product', v_product_name)
                else '{}'::jsonb end);
    -- CAP-08: the form's language fills an empty one only
    if v_locale is not null then
      if v_lead_match is not null then
        update public.leads l set preferred_locale = v_locale
         where l.organization_id = v_form.organization_id and l.id = v_lead_match and l.preferred_locale is null;
      end if;
      if coalesce(v_lead_contact, v_contact_match) is not null then
        update public.contacts c set preferred_locale = v_locale
         where c.organization_id = v_form.organization_id and c.id = coalesce(v_lead_contact, v_contact_match)
           and c.preferred_locale is null;
      end if;
    end if;
    -- LEAD-04 (020830): the form's product fills a matched lead's empty one only (a contact has no requested product;
    -- it stays on the inquiry entry)
    if v_product is not null and v_lead_match is not null then
      update public.leads l set requested_product_id = v_product
       where l.organization_id = v_form.organization_id and l.id = v_lead_match and l.requested_product_id is null;
    end if;
    -- CON-10 (owner, 14 October 2026): the form's channel fills an empty one, or replaces one
    -- that came from a form; a channel a person set (or one older than its source) stays
    if v_channel is not null then
      if v_lead_match is not null then
        update public.leads l
           set preferred_channel = v_channel, preferred_channel_source = 'form'
         where l.organization_id = v_form.organization_id and l.id = v_lead_match
           and (l.preferred_channel is null or l.preferred_channel_source = 'form')
           and l.preferred_channel is distinct from v_channel;
      end if;
      if coalesce(v_lead_contact, v_contact_match) is not null then
        update public.contacts c
           set preferred_channel = v_channel, preferred_channel_source = 'form'
         where c.organization_id = v_form.organization_id and c.id = coalesce(v_lead_contact, v_contact_match)
           and (c.preferred_channel is null or c.preferred_channel_source = 'form')
           and c.preferred_channel is distinct from v_channel;
      end if;
    end if;
    v_owner := coalesce(v_lead_owner, v_contact_owner);
    if v_owner is not null then
      -- SPD-05: the requested call-back time, when there is one, in the body
      insert into public.notifications (organization_id, user_id, type, title, body, entity_type, entity_id)
      values (v_form.organization_id, v_owner, 'inquiry', 'פנייה חוזרת מלקוח קיים', v_callback_note,
              case when v_lead_match is not null then 'lead' else 'contact' end,
              coalesce(v_lead_match, v_contact_match));
    end if;
    -- SPD-05: a call task for the record's owner, else the form's owner
    if v_callback_at is not null then
      -- the record's owner while an active member who is not a viewer, else the form's owner, same check
      select m.user_id into v_task_owner from public.memberships m
       where m.organization_id = v_form.organization_id and m.user_id = v_owner
         and m.status = 'active' and m.role <> 'viewer';
      if v_task_owner is null then
        select m.user_id into v_task_owner from public.memberships m
         where m.organization_id = v_form.organization_id and m.user_id = v_form.owner_id
           and m.status = 'active' and m.role <> 'viewer';
      end if;
      v_task := app.intake_call_task(v_form.organization_id, v_task_owner, v_lead_match,
                                     coalesce(v_lead_contact, v_contact_match), v_callback = 'now', v_callback_at,
                                     v_callback_phrase, coalesce(v_full_name, v_phone, v_email), v_form.name);
      -- SPD-01: the lead's call task follows "לקחתי"
      if v_lead_match is not null then
        insert into app.intake_callback_tasks (task_id, organization_id, lead_id)
        values (v_task, v_form.organization_id, v_lead_match) on conflict do nothing;
      end if;
    end if;
    -- LEAD-08: with leads off a repeat inquiry from a contact also gets "לחזור ללקוח" (the call-back task does it when asked)
    if not v_leads_on and v_callback_at is null then
      -- the contact's own team (its task and, with no owner, who is told)
      perform app.intake_contact_follow_up(v_form.organization_id, v_owner, v_form.owner_id,
                                           (select c.team_id from public.contacts c
                                             where c.organization_id = v_form.organization_id and c.id = v_contact_match),
                                           v_contact_match,
                                           -- LEAD-04 (020830): the product's name in the task's title
                                           nullif(concat_ws(' · ', coalesce(v_full_name, v_phone, v_email), v_product_name), ''),
                                           v_form.name, false);
    end if;
    -- CAP-07 / CNS-04: the ticked boxes on the matched lead and on the contact the inquiry entry is on
    if cardinality(v_consent) > 0 then
      if v_lead_match is not null then
        perform app.intake_marketing_consent(v_form.organization_id, v_lead_match, null, v_consent, v_consent_wording,
                                             v_email, v_phone_e164);
      end if;
      if coalesce(v_lead_contact, v_contact_match) is not null then
        perform app.intake_marketing_consent(v_form.organization_id, null, coalesce(v_lead_contact, v_contact_match),
                                             v_consent, v_consent_wording, v_email, v_phone_e164);
      end if;
    end if;
    insert into public.form_submissions (organization_id, form_id, status, lead_id, payload, ip_hash, user_agent)
    values (v_form.organization_id, v_form.id, 'duplicate', v_lead_match, v_payload, p_ip_hash, left(p_user_agent, 300));
    -- AUT-03: "form submitted" on the matched lead and the contact the inquiry entry is on
    perform app.emit_form_submitted(v_form.organization_id, v_form.id, 'repeat', v_lead_match, coalesce(v_lead_contact, v_contact_match));
    return jsonb_build_object(
      'status', 'duplicate',
      'lead_id', v_lead_match,
      'contact_id', coalesce(v_lead_contact, v_contact_match),
      'success_message', v_form.success_message,
      'redirect_url', v_form.redirect_url);
  end if;

  if v_leads_on then
    select s.id into v_status from public.lead_statuses s
     where s.organization_id = v_form.organization_id and s.kind = 'open'
     order by s.is_default desc, s.position
     limit 1;
    if v_status is null then
      raise exception 'the organization has no open lead status' using errcode = 'P0001';
    end if;
  end if;

  -- BIZ-03 (021093): a QR-tagged inquiry through a form without a source of its own (or a business card's form) gets
  -- the business's "קוד QR" source, made once; every other inquiry keeps the form's source
  v_source := app.intake_qr_source(v_form.organization_id, v_form.kind, v_form.source_id, v_attr);

  v_team := v_form.team_id;
  if v_form.assign_mode = 'round_robin' then
    -- CAP-08: the rules (source, language, list field; a team or one person), then the pick
    select p.owner_id, p.team_id, p.rule_user, p.absent_user into v_owner, v_team, v_rule_user, v_absent
      from app.lead_distribution_route(v_form.organization_id, v_form.team_id, now(),
                                       jsonb_build_object('source_id', v_source, 'locale', v_locale,
                                                          -- LEAD-04 (020830): the product rule sees the form's product
                                                          'product_id', v_product,
                                                          -- the values the lead will hold: with the
                                                          -- fields' defaults (FLD-07) the insert adds
                                                          'custom_fields', (select d.p_result from app.custom_field_defaults_apply(
                                                                              v_form.organization_id, 'lead', v_custom) d)),
                                       '{}'::uuid[]) p;
    -- CAP-09 (owner, 13 October 2026): nobody of the rotation in hours: the lead waits
    -- with no owner for a "לקחתי"; nobody available at all keeps the form owner's fallback
    v_rotation_closed := v_owner is null and v_rule_user is null and app.rotation_has_members(v_form.organization_id, v_team);
  end if;
  -- CAP-08: a rule's person (HEB-08 already applied) never falls back to the form's owner
  if v_owner is null and not v_rotation_closed and v_rule_user is null then
    select m.user_id into v_owner from public.memberships m
     where m.organization_id = v_form.organization_id and m.user_id = v_form.owner_id
       and m.status = 'active' and m.role <> 'viewer';
    -- HEB-08: an absent form owner's new lead goes to their deputy; with no usable
    -- deputy it has no owner and takes the SPD-01 route (no chain)
    -- (app.auto_lead_owner: the rule every automatic assigner of a fixed person uses)
    if v_owner is not null then
      select a.owner_id, a.absent_user into v_owner, v_absent
        from app.auto_lead_owner(v_form.organization_id, v_owner, now()) a;
    end if;
  end if;

  -- LEAD-08 (owner, 18 October 2026, answer (א)): leads are off: the same owner pick made a contact's owner, the
  -- inquiry is a contact with the details on its timeline, and someone is asked to call back ("לחזור ללקוח").
  -- With no owner (the rotation closed, an absent owner with no deputy) the contact waits for whoever takes the
  -- task: there is no waiting list for contacts, so nobody is handed it later.
  if not v_leads_on then
    v_name := coalesce(v_full_name, '');
    insert into public.contacts (organization_id, first_name, last_name, phone, email, source_id, owner_id, team_id,
                                 preferred_channel, preferred_channel_source, preferred_locale)
    values (v_form.organization_id,
            case when position(' ' in v_name) > 0 then split_part(v_name, ' ', 1) else nullif(v_name, '') end,
            case when position(' ' in v_name) > 0 then btrim(substr(v_name, position(' ' in v_name) + 1)) end,
            v_phone, v_email, v_source, v_owner, v_team,
            v_channel, case when v_channel is not null then 'form' end, v_locale)
    returning id into v_contact;
    -- what a lead would have held and a contact has no field for (message, company name, campaign, the form's own
    -- fields) is kept on the contact's timeline
    insert into public.activities (organization_id, type, body, contact_id, metadata)
    values (
      v_form.organization_id, 'inquiry', v_message, v_contact,
      jsonb_build_object('form_id', v_form.id, 'form_name', v_form.name,
                         'full_name', v_full_name, 'phone', v_phone, 'email', v_email, 'company_name', v_company)
        || case when v_attr <> '{}'::jsonb then jsonb_build_object('attribution', v_attr) else '{}'::jsonb end
        || case when v_custom <> '{}'::jsonb then jsonb_build_object('custom_fields', v_custom) else '{}'::jsonb end
        || case when v_callback_at is not null then jsonb_build_object('callback_at', v_callback_at) else '{}'::jsonb end
        || case when v_channel is not null then jsonb_build_object('preferred_channel', v_channel) else '{}'::jsonb end
        || case when v_locale is not null then jsonb_build_object('preferred_locale', v_locale) else '{}'::jsonb end
        || case when v_product is not null
                then jsonb_build_object('requested_product_id', v_product, 'requested_product', v_product_name)
                else '{}'::jsonb end);
    if v_callback_at is not null then
      -- SPD-05: the requested time is the follow-up; told first, so the task itself is quiet for the owner
      perform app.intake_contact_notice(v_form.organization_id, v_owner, v_team, v_contact, v_callback_note);
      v_task := app.intake_call_task(v_form.organization_id, v_owner, null, v_contact, v_callback = 'now', v_callback_at,
                                     v_callback_phrase, coalesce(v_full_name, v_phone, v_email), v_form.name);
      -- the call task takes the contact's team, as "לחזור ללקוח" does (intake_call_task finds a team on a lead only)
      update public.tasks t set team_id = v_team
       where t.organization_id = v_form.organization_id and t.id = v_task and v_team is not null
         and t.team_id is distinct from v_team;
    else
      perform app.intake_contact_follow_up(v_form.organization_id, v_owner, null, v_team, v_contact,
                                           -- LEAD-04 (020830): the product's name in the task's title
                                           nullif(concat_ws(' · ', coalesce(v_full_name, v_phone, v_email), v_product_name), ''),
                                           v_form.name, true);
    end if;
    -- CAP-07 / CNS-04: the ticked boxes on the new contact
    if cardinality(v_consent) > 0 then
      perform app.intake_marketing_consent(v_form.organization_id, null, v_contact, v_consent, v_consent_wording,
                                           v_email, v_phone_e164);
    end if;
    insert into public.form_submissions (organization_id, form_id, status, lead_id, payload, ip_hash, user_agent)
    values (v_form.organization_id, v_form.id, 'accepted', null, v_payload, p_ip_hash, left(p_user_agent, 300));
    -- AUT-03: "form submitted" on the new contact
    perform app.emit_form_submitted(v_form.organization_id, v_form.id, 'new', null, v_contact);
    return jsonb_build_object(
      'status', 'accepted',
      'contact_id', v_contact,
      'success_message', v_form.success_message,
      'redirect_url', v_form.redirect_url);
  end if;

  -- SPD-01: the owner is told as 'lead_new' (app.notify_assignment())
  perform set_config('app.intake', 'on', true);
  insert into public.leads (organization_id, status_id, source_id, owner_id, team_id,
                            full_name, phone, email, company_name, message,
                            campaign, utm, referrer_url, landing_url, gclid, fbclid, ctwa_clid,
                            custom_fields, preferred_channel, preferred_channel_source, preferred_locale,
                            requested_product_id)
  values (v_form.organization_id, v_status, v_source, v_owner, v_team,
          v_full_name, v_phone, v_email, v_company, v_message,
          v_attr ->> 'utm_campaign',
          jsonb_strip_nulls(jsonb_build_object(
            'utm_source', v_attr -> 'utm_source', 'utm_medium', v_attr -> 'utm_medium',
            'utm_campaign', v_attr -> 'utm_campaign', 'utm_term', v_attr -> 'utm_term',
            'utm_content', v_attr -> 'utm_content',
            -- CAP-02: the extra parameters of the closed list, in one place
            'extra', v_attr -> 'extra')),
          v_attr ->> 'referrer_url', v_attr ->> 'landing_url',
          v_attr ->> 'gclid', v_attr ->> 'fbclid', v_attr ->> 'ctwa_clid',
          v_custom, v_channel, case when v_channel is not null then 'form' end, v_locale,
          v_product)
  returning id into v_lead;
  perform set_config('app.intake', '', true);

  -- CAP-09: if nobody takes it, the rotation gives it to the first member back in hours
  if v_rotation_closed then
    insert into app.rotation_waiting_leads (lead_id, organization_id, team_id)
    values (v_lead, v_form.organization_id, v_team) on conflict do nothing;
  end if;

  -- HEB-08: back from the absence, the form's owner gets it if nobody took it (app.return_absence_leads())
  if v_owner is null and v_absent is not null then
    perform app.lead_waits_for_absent(v_form.organization_id, v_lead, v_form.id, v_absent);
  end if;

  -- SPD-01: nobody owns it: whoever may take it is told, and the first "לקחתי" wins
  if v_owner is null then
    insert into public.notifications (organization_id, user_id, type, title, entity_type, entity_id)
    select v_form.organization_id, r.user_id, 'lead_new', 'ליד חדש מחכה למי שייקח אותו', 'lead', v_lead
      from app.intake_unowned_recipients(v_form.organization_id, v_team) r;
  end if;

  -- SPD-05: a call task for the new lead's owner, and the requested time in the
  -- body of the new-lead notification (whichever kind it was sent as)
  if v_callback_at is not null then
    v_task := app.intake_call_task(v_form.organization_id, v_owner, v_lead, null, v_callback = 'now', v_callback_at,
                                   v_callback_phrase, coalesce(v_full_name, v_phone, v_email), v_form.name);
    -- SPD-01: the lead's call task follows "לקחתי"
    insert into app.intake_callback_tasks (task_id, organization_id, lead_id)
    values (v_task, v_form.organization_id, v_lead) on conflict do nothing;
    update public.notifications n set body = v_callback_note
     where n.organization_id = v_form.organization_id and n.entity_type = 'lead' and n.entity_id = v_lead
       and n.body is null;
  end if;

  -- CAP-07 / CNS-04: the ticked boxes on the new lead
  if cardinality(v_consent) > 0 then
    perform app.intake_marketing_consent(v_form.organization_id, v_lead, null, v_consent, v_consent_wording,
                                         v_email, v_phone_e164);
  end if;

  insert into public.form_submissions (organization_id, form_id, status, lead_id, payload, ip_hash, user_agent)
  values (v_form.organization_id, v_form.id, 'accepted', v_lead, v_payload, p_ip_hash, left(p_user_agent, 300));
  -- AUT-03: "form submitted" on the new lead
  perform app.emit_form_submitted(v_form.organization_id, v_form.id, 'new', v_lead, null);

  return jsonb_build_object(
    'status', 'accepted',
    'lead_id', v_lead,
    'success_message', v_form.success_message,
    'redirect_url', v_form.redirect_url);
end;
$$;

revoke all on function public.intake_submit(text, text, jsonb, text, text, boolean) from public, anon, authenticated;
grant execute on function public.intake_submit(text, text, jsonb, text, text, boolean) to service_role;
