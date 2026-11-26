-- =============================================================================
-- SGN-05: fields the signer fills in (ID number, address, a date, checkboxes, a choice), kept with the signature and
-- written back to the record
-- =============================================================================
-- Built on SGN-01's templates and SGN-02's signing paths, with no new function a client or the service key can call:
-- the customer's route still calls only public.signature_public / public.signature_public_sign, the rep's in-person
-- screen only public.signature_in_person_sign (hard rule 5's "In use (SGN-02 …)" and "In use (SGN-07 …)" lines).
--
-- * A template declares its signer fields in document_templates.signer_fields (jsonb array, at most 10; owners and admins
--   write it through column grants, under the template's existing policies and the plan key `signatures`). Each item:
--   key (^[a-z][a-z0-9_]{0,29}$, once per template), kind (closed list: text | id_number | address | date | checkbox |
--   choice), label (1..80, one trimmed line, no control, direction or zero-width characters), required (boolean), options
--   (choice only: 2..20 distinct labels of 1..80) and an optional target: where the value goes on the record, a built-in
--   column of the template's record type from the closed allow-list app.signer_field_builtin_targets(type, kind) (=
--   SIGNER_BUILTIN_TARGETS in src/features/document-templates/signer-fields.ts), or `cf:<key>` of an ACTIVE custom field
--   of that record type whose type suits the kind (app.signer_field_cf_types(kind) = SIGNER_CF_TYPES), that is not unique
--   (FLD-07: a clash would fail the signature at commit) and not marked sensitive (PRK-01; PRV-05 is not built). A choice
--   that targets a select field may offer only that field's options. No target = kept only on the signed document. Two
--   fields never share a target. The rule is app.signer_fields_problem(org, type, fields) (definer: it reads the
--   business's field definitions), judged by trigger document_templates_signer_fields on every write that changes the
--   fields or the record type (hints document_template:signer_fields, document_template:signer_target), outsider guard
--   first. app.document_templates_guard (021223's body) also keeps the fields unchanged in the switch-off exemption.
-- * When a document is made (public.signature_document_send, unchanged), trigger signature_documents_signer_fields copies
--   the template's fields onto the document: signature_documents.signer_fields (server only; clients read it through a
--   column select grant). app.signature_fingerprint (021212's body) adds the fields as the customer sees them (key, kind,
--   label, required, options; never the target) ONLY when the document has some, so every document without fields keeps
--   its fingerprint, and SGN-02's "changed" rule covers them.
-- * The customer's page (public.signature_public, 021216's body) answers document.fields (without the target) while the
--   document waits for its signature. The values travel to the sign call in the request header x-crm-signer-fields
--   (base64url of a JSON object, at most 8,000 characters), read by app.signer_field_input(), exactly as SGN-07 hands the
--   device's IP (021231): a new argument would change the two functions' signatures and leave a retired copy every time a
--   test re-runs 021212 or 021227. The server sets the header from the page's post; nobody else holds the service key, and
--   a rep calling signature_in_person_sign directly gives the values the same checks.
-- * Signing (public.signature_public_sign of 021212, public.signature_in_person_sign of 021231; only the marked lines
--   added): app.signer_field_values(fields, input) judges every value by its kind (unknown keys refused; text and address
--   up to 200 characters, one line, no control, direction or zero-width characters; an Israeli ID by app.valid_israeli_id,
--   kept as its 9 digits; a date YYYY-MM-DD from 1900 to 2100; a choice one of its options; a checkbox true or false, a
--   required checkbox ticked; a required field filled) and answers {status: invalid} on any problem, so the try stays
--   counted. The values are kept with the signature: signature_signatures.field_values (owners and admins read it, as the
--   rest of the signature), and fields_sha256 = SHA-256 of {document: the document's fingerprint, values} (what was signed,
--   app.signature_fields_fingerprint).
-- * Back to the record (app.signature_fields_write, definer, no grants), in the same transaction, after the document is
--   marked signed, inside its own exception block (a write that fails never fails the signature: its fields are reported
--   `skipped` and one warning line with the SQLSTATE is logged). The safer rule (lead's choice, question for the owner):
--   a value FILLS AN EMPTY FIELD ONLY. A field that holds a value keeps it (`same` when equal, `kept` when different: the
--   signer's value stays on the signed document for staff to judge); so a read-only field (FLD-07) is never overwritten, a
--   value a person typed after sending is never replaced, and a stranger holding the link can never change what the
--   business already knows. An unticked checkbox writes nothing; a ticked one fills an empty or false checkbox field. The
--   target is judged again (`skipped` when the field is gone, off, of another type, unique or sensitive now, a value
--   custom_value_ok refuses, a birth date after today, a record in the bin or a converted lead). The record row is locked
--   FOR UPDATE after the document (the document first, as every signing path). The write is the server's: the JWT claims
--   are set aside around it (as quote_in_person_accept), so the record's audit entry has no actor and the person-only
--   triggers (custom fields, first source, ...) treat it as a server write; app.audit_row records it as usual, so the
--   record's erasure (app.audit_erase_core) erases it with the record's other entries. The outcome per field is kept in
--   signature_signatures.field_outcomes (key -> written | same | kept | skipped | none; codes only), and the "signed"
--   timeline entry names the labels written and not written (labels only, never a value).
-- * The signed PDF (app.signature_pdf_source, 021227's body) prints the fields (label and value as text) and the fields'
--   fingerprint; a signature whose values were erased prints that they were removed.
-- * Erasure: a signature whose personal details an erasure empties (erased_at set: app.signature_documents_erase,
--   app.signature_documents_erase_named) loses its values too (trigger signature_signatures_fields_erase), and any erasure
--   that changes the document's text or empties it (text_erased_at, erased_at) empties its signature's values as well
--   (trigger signature_documents_fields_erase), the safe side: a value the signer typed may name the erased person.
--   fields_erased_at says so on the PDF. The outcome codes stay (no personal data).
-- * Limits and rate limits of the page and the sign call are unchanged.
-- * Review of the first version (lead's fixes):
--   1. app.signature_fields_write locks the record with FOR UPDATE NOWAIT inside its exception block: a purge locks the
--      record and then the document, so a wait here could deadlock and fail the signature. A busy record (55P03) leaves
--      every field that would write `skipped` (one warning line); the signature is recorded either way.
--   3. The write-back runs whenever the signature is taken, also in a business that is not writable (read-only, suspended)
--      while its public pages are open, as intake_submit takes leads then: the signer's values are the customer's own, and
--      only empty fields are filled.
--   5. A text or address value is at most 200 characters and 500 UTF-8 bytes, so ten fields JSON-escaped (at most about
--      5,400 bytes) always fit the 8,000-character header in base64url; the header stays within one 8 KB gateway line.
--   6. A template of kind health_declaration takes no signer fields until PRV-05 (hint document_template:signer_fields), so
--      free-text health answers never enter field_values; the trigger also runs on a change of kind.
-- Every statement is safe to run twice. No statement starts with drop, no row removal, no escaped code points.

-- ----------------------------------------------------------------------------
-- Columns
-- ----------------------------------------------------------------------------
alter table public.document_templates add column if not exists signer_fields jsonb not null default '[]'::jsonb;
alter table public.signature_documents add column if not exists signer_fields jsonb not null default '[]'::jsonb;
alter table public.signature_signatures add column if not exists field_values jsonb not null default '{}'::jsonb;
alter table public.signature_signatures add column if not exists field_outcomes jsonb not null default '{}'::jsonb;
alter table public.signature_signatures add column if not exists fields_sha256 text;
alter table public.signature_signatures add column if not exists fields_erased_at timestamptz;

do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'document_templates_signer_fields_shape'
                  and conrelid = 'public.document_templates'::regclass) then
    alter table public.document_templates add constraint document_templates_signer_fields_shape
      check (jsonb_typeof(signer_fields) = 'array' and jsonb_array_length(signer_fields) <= 10);
  end if;
  if not exists (select 1 from pg_constraint where conname = 'signature_documents_signer_fields_shape'
                  and conrelid = 'public.signature_documents'::regclass) then
    alter table public.signature_documents add constraint signature_documents_signer_fields_shape
      check (jsonb_typeof(signer_fields) = 'array' and jsonb_array_length(signer_fields) <= 10);
  end if;
  if not exists (select 1 from pg_constraint where conname = 'signature_signatures_fields_shape'
                  and conrelid = 'public.signature_signatures'::regclass) then
    alter table public.signature_signatures add constraint signature_signatures_fields_shape
      check (jsonb_typeof(field_values) = 'object' and jsonb_typeof(field_outcomes) = 'object'
             and (fields_sha256 is null or fields_sha256 ~ '^[0-9a-f]{64}$'));
  end if;
end;
$$;

grant insert (signer_fields) on public.document_templates to authenticated;
grant update (signer_fields) on public.document_templates to authenticated;
grant select (signer_fields) on public.signature_documents to authenticated;

-- ----------------------------------------------------------------------------
-- The rules of a signer field
-- ----------------------------------------------------------------------------
-- the built-in columns a kind may fill, per record type (= SIGNER_BUILTIN_TARGETS in signer-fields.ts)
create or replace function app.signer_field_builtin_targets(p_record_type text, p_kind text) returns text[]
language sql immutable
set search_path = ''
as $$
  select case
    -- signer-targets:lead
    when p_record_type = 'lead' and p_kind = 'text' then array['company_name', 'job_title']
    -- signer-targets:contact
    when p_record_type = 'contact' and p_kind = 'text' then array['job_title', 'address_line', 'city', 'billing_address', 'shipping_address']
    when p_record_type = 'contact' and p_kind = 'address' then array['address_line', 'billing_address', 'shipping_address']
    when p_record_type = 'contact' and p_kind = 'id_number' then array['billing_tax_id']
    when p_record_type = 'contact' and p_kind = 'date' then array['birth_date']
    -- signer-targets:company
    when p_record_type = 'company' and p_kind = 'text' then array['billing_name', 'address_line', 'city', 'billing_address', 'shipping_address']
    when p_record_type = 'company' and p_kind = 'address' then array['address_line', 'billing_address', 'shipping_address']
    else array[]::text[] end
$$;
revoke all on function app.signer_field_builtin_targets(text, text) from public, anon, authenticated, service_role;

-- the custom field types a kind may fill (= SIGNER_CF_TYPES)
create or replace function app.signer_field_cf_types(p_kind text) returns text[]
language sql immutable
set search_path = ''
as $$
  select case p_kind
    when 'text' then array['text', 'long_text']
    when 'address' then array['address', 'text', 'long_text']
    when 'id_number' then array['il_id', 'text']
    when 'date' then array['date']
    when 'checkbox' then array['checkbox']
    when 'choice' then array['select']
    else array[]::text[] end
$$;
revoke all on function app.signer_field_cf_types(text) from public, anon, authenticated, service_role;

-- one line of the business's own words: trimmed, no control, direction or zero-width characters
create or replace function app.signer_field_label_ok(p_value jsonb) returns boolean
language sql immutable
set search_path = ''
as $$
  select coalesce(jsonb_typeof(p_value) = 'string'
                  and char_length(p_value #>> '{}') between 1 and 80
                  and (p_value #>> '{}') = btrim(p_value #>> '{}')
                  and (p_value #>> '{}') !~ '[[:cntrl:]]'
                  and (p_value #>> '{}') !~ app.document_invisible_class(), false)
$$;
revoke all on function app.signer_field_label_ok(jsonb) from public, anon, authenticated, service_role;

-- null when the fields may be stored; 'shape' or 'target' otherwise (= signerFieldsProblem() for the shape and the
-- built-in targets; custom field targets are judged here only, against the business's definitions)
create or replace function app.signer_fields_problem(p_org uuid, p_record_type text, p_fields jsonb) returns text
language plpgsql stable security definer
set search_path = ''
as $$
declare
  v_field jsonb;
  v_key text;
  v_kind text;
  v_target text;
  v_keys text[] := '{}';
  v_targets text[] := '{}';
  v_option jsonb;
  v_options text[];
  v_def public.field_definitions;
begin
  if p_fields is null or jsonb_typeof(p_fields) <> 'array' or jsonb_array_length(p_fields) > 10 then
    return 'shape';
  end if;
  for v_field in select e from jsonb_array_elements(p_fields) e loop
    if jsonb_typeof(v_field) <> 'object'
       or exists (select 1 from jsonb_object_keys(v_field) k where k not in ('key', 'kind', 'label', 'required', 'options', 'target')) then
      return 'shape';
    end if;
    v_key := case when jsonb_typeof(v_field -> 'key') = 'string' then v_field ->> 'key' end;
    v_kind := case when jsonb_typeof(v_field -> 'kind') = 'string' then v_field ->> 'kind' end;
    if v_key is null or v_key !~ '^[a-z][a-z0-9_]{0,29}$' or v_key = any (v_keys)
       or v_kind is null or v_kind not in ('text', 'id_number', 'address', 'date', 'checkbox', 'choice')
       or not app.signer_field_label_ok(v_field -> 'label')
       or coalesce(jsonb_typeof(v_field -> 'required'), '') <> 'boolean' then
      return 'shape';
    end if;
    v_keys := v_keys || v_key;
    v_options := '{}';
    if v_kind = 'choice' then
      if coalesce(jsonb_typeof(v_field -> 'options'), '') <> 'array' or jsonb_array_length(v_field -> 'options') not between 2 and 20 then
        return 'shape';
      end if;
      for v_option in select o from jsonb_array_elements(v_field -> 'options') o loop
        if not app.signer_field_label_ok(v_option) or (v_option #>> '{}') = any (v_options) then
          return 'shape';
        end if;
        v_options := v_options || (v_option #>> '{}');
      end loop;
    elsif v_field ? 'options' then
      return 'shape';
    end if;
    if v_field ? 'target' and jsonb_typeof(v_field -> 'target') not in ('string', 'null') then
      return 'shape';
    end if;
    v_target := v_field ->> 'target';
    continue when v_target is null;
    if v_target = any (v_targets) then
      return 'target';
    end if;
    v_targets := v_targets || v_target;
    continue when v_target = any (app.signer_field_builtin_targets(p_record_type, v_kind));
    if v_target !~ '^cf:[a-z][a-z0-9_]{0,39}$' then
      return 'target';
    end if;
    select * into v_def from public.field_definitions d
     where d.organization_id = p_org and d.object_type = p_record_type and d.key = substr(v_target, 4);
    if v_def.id is null or not v_def.is_active or not (v_def.field_type = any (app.signer_field_cf_types(v_kind)))
       or coalesce(v_def.is_unique, false) or v_def.privacy_class = 'sensitive' then
      return 'target';
    end if;
    if v_kind = 'choice' and not (coalesce(v_def.options, '[]'::jsonb) @> to_jsonb(v_options)) then
      return 'target';
    end if;
  end loop;
  return null;
end;
$$;
revoke all on function app.signer_fields_problem(uuid, text, jsonb) from public, anon, authenticated, service_role;

-- the template's check (definer: it reads the business's field definitions); an outsider meets RLS's plain 42501 first
create or replace function app.document_templates_signer_fields() returns trigger
language plpgsql security definer
set search_path = ''
as $$
declare
  v_problem text;
begin
  if auth.uid() is not null and not app.is_admin(new.organization_id) then
    return new;
  end if;
  if tg_op = 'UPDATE' and new.signer_fields is not distinct from old.signer_fields
     and new.record_type is not distinct from old.record_type and new.kind is not distinct from old.kind then
    return new;
  end if;
  -- review 6: a health declaration collects no signer fields until PRV-05 (sensitive data) is built
  if new.kind = 'health_declaration' and jsonb_typeof(new.signer_fields) = 'array' and jsonb_array_length(new.signer_fields) > 0 then
    raise exception 'a health declaration takes no signer fields yet' using errcode = 'P0001', hint = 'document_template:signer_fields';
  end if;
  v_problem := app.signer_fields_problem(new.organization_id, new.record_type, new.signer_fields);
  if v_problem = 'target' then
    raise exception 'a signer field cannot fill that field' using errcode = 'P0001', hint = 'document_template:signer_target';
  elsif v_problem is not null then
    raise exception 'the signer fields are malformed' using errcode = 'P0001', hint = 'document_template:signer_fields';
  end if;
  return new;
end;
$$;
revoke all on function app.document_templates_signer_fields() from public, anon, authenticated, service_role;

create or replace trigger document_templates_signer_fields before insert or update of signer_fields, record_type, kind on public.document_templates
  for each row execute function app.document_templates_signer_fields();

-- ----------------------------------------------------------------------------
-- The document keeps the template's fields as they were when it was made
-- ----------------------------------------------------------------------------
create or replace function app.signature_documents_signer_fields() returns trigger
language plpgsql security definer
set search_path = ''
as $$
begin
  new.signer_fields := '[]'::jsonb;
  if new.template_id is not null then
    select coalesce(t.signer_fields, '[]'::jsonb) into new.signer_fields
      from public.document_templates t
     where t.organization_id = new.organization_id and t.id = new.template_id;
    new.signer_fields := coalesce(new.signer_fields, '[]'::jsonb);
  end if;
  return new;
end;
$$;
revoke all on function app.signature_documents_signer_fields() from public, anon, authenticated, service_role;

create or replace trigger signature_documents_signer_fields before insert on public.signature_documents
  for each row execute function app.signature_documents_signer_fields();

-- the fields as the customer sees them (no target), in order
create or replace function app.signer_fields_shown(p_fields jsonb) returns jsonb
language sql immutable
set search_path = ''
as $$
  select coalesce((select jsonb_agg(x.e - 'target' order by x.o)
                     from jsonb_array_elements(case when jsonb_typeof(p_fields) = 'array' then p_fields else '[]'::jsonb end)
                          with ordinality as x(e, o)), '[]'::jsonb)
$$;
revoke all on function app.signer_fields_shown(jsonb) from public, anon, authenticated, service_role;

-- 021212's fingerprint; the fields as shown are added only when the document has some (every other document keeps its hash)
create or replace function app.signature_fingerprint(p_doc public.signature_documents) returns text
language sql immutable
set search_path = ''
as $$
  select encode(sha256(convert_to((jsonb_build_object(
           'title', p_doc.title,
           'body', p_doc.body,
           'sent_at', to_char(p_doc.sent_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"'))
           -- SGN-05
           || case when coalesce(jsonb_array_length(case when jsonb_typeof(p_doc.signer_fields) = 'array' then p_doc.signer_fields end), 0) > 0
                   then jsonb_build_object('fields', app.signer_fields_shown(p_doc.signer_fields))
                   else '{}'::jsonb end)::text, 'UTF8')), 'hex')
$$;
revoke all on function app.signature_fingerprint(public.signature_documents) from public, anon, authenticated, service_role;

-- what was signed with the values: the document's fingerprint and the values together
create or replace function app.signature_fields_fingerprint(p_document_sha256 text, p_values jsonb) returns text
language sql immutable
set search_path = ''
as $$
  select encode(sha256(convert_to(jsonb_build_object('document', p_document_sha256, 'values', coalesce(p_values, '{}'::jsonb))::text, 'UTF8')), 'hex')
$$;
revoke all on function app.signature_fields_fingerprint(text, jsonb) from public, anon, authenticated, service_role;

-- ----------------------------------------------------------------------------
-- The signer's values
-- ----------------------------------------------------------------------------
-- the values the server handed over in the request header x-crm-signer-fields (base64url JSON object): '{}' when there is
-- none, null when it is malformed (the sign call then answers invalid)
create or replace function app.signer_field_input() returns jsonb
language plpgsql stable
set search_path = ''
as $$
declare
  v_value text;
  v_json jsonb;
begin
  begin
    v_value := nullif(current_setting('request.headers', true), '')::jsonb ->> 'x-crm-signer-fields';
  exception when others then
    return null;
  end;
  v_value := btrim(coalesce(v_value, ''));
  if v_value = '' then
    return '{}'::jsonb;
  end if;
  if char_length(v_value) > 8000 or v_value !~ '^[A-Za-z0-9_-]+$' then
    return null;
  end if;
  v_value := translate(v_value, '-_', '+/');
  v_value := v_value || repeat('=', (4 - char_length(v_value) % 4) % 4);
  begin
    v_json := convert_from(decode(v_value, 'base64'), 'UTF8')::jsonb;
  exception when others then
    return null;
  end;
  if jsonb_typeof(v_json) <> 'object' then
    return null;
  end if;
  return v_json;
end;
$$;
revoke all on function app.signer_field_input() from public, anon, authenticated, service_role;

-- every value judged by its kind (= signerValuesProblem() in signer-fields.ts): the normalized values (checkboxes always
-- present, empty optional fields left out), or null when anything is wrong
create or replace function app.signer_field_values(p_fields jsonb, p_input jsonb) returns jsonb
language plpgsql stable
set search_path = ''
as $$
declare
  v_fields jsonb := case when jsonb_typeof(p_fields) = 'array' then p_fields else '[]'::jsonb end;
  v_out jsonb := '{}'::jsonb;
  v_field jsonb;
  v_key text;
  v_kind text;
  v_required boolean;
  v_value jsonb;
  v_text text;
  v_date date;
begin
  if p_input is null or jsonb_typeof(p_input) <> 'object' then
    return null;
  end if;
  if exists (select 1 from jsonb_object_keys(p_input) k
              where not exists (select 1 from jsonb_array_elements(v_fields) e where e ->> 'key' = k)) then
    return null;
  end if;
  for v_field in select e from jsonb_array_elements(v_fields) e loop
    v_key := v_field ->> 'key';
    v_kind := v_field ->> 'kind';
    v_required := coalesce((v_field ->> 'required')::boolean, false);
    v_value := p_input -> v_key;
    if v_kind = 'checkbox' then
      if v_value is not null and jsonb_typeof(v_value) not in ('boolean', 'null') then
        return null;
      end if;
      if v_required and v_value is distinct from 'true'::jsonb then
        return null;
      end if;
      v_out := v_out || jsonb_build_object(v_key, v_value is not distinct from 'true'::jsonb);
      continue;
    end if;
    if v_value is null or jsonb_typeof(v_value) = 'null' or (jsonb_typeof(v_value) = 'string' and btrim(v_value #>> '{}') = '') then
      if v_required then
        return null;
      end if;
      continue;
    end if;
    if jsonb_typeof(v_value) <> 'string' then
      return null;
    end if;
    v_text := btrim(v_value #>> '{}');
    if v_text ~ '[[:cntrl:]]' or v_text ~ app.document_invisible_class() then
      return null;
    end if;
    if v_kind in ('text', 'address') then
      -- review 5: 200 characters and 500 UTF-8 bytes (Hebrew is 2 bytes a letter, so 200 Hebrew letters fit; text of 4-byte
      -- characters stops at 125), so 10 fields, JSON-escaped, always fit the 8,000-character header
      if char_length(v_text) > 200 or octet_length(v_text) > 500 then
        return null;
      end if;
    elsif v_kind = 'id_number' then
      v_text := regexp_replace(v_text, '[[:space:]-]', '', 'g');
      if v_text !~ '^[0-9]{5,9}$' or not coalesce(app.valid_israeli_id(v_text), false) then
        return null;
      end if;
      v_text := lpad(v_text, 9, '0');
    elsif v_kind = 'date' then
      if v_text !~ '^\d{4}-\d{2}-\d{2}$' then
        return null;
      end if;
      begin
        v_date := v_text::date;
      exception when others then
        return null;
      end;
      if to_char(v_date, 'YYYY-MM-DD') <> v_text or v_date < date '1900-01-01' or v_date > date '2100-12-31' then
        return null;
      end if;
    elsif v_kind = 'choice' then
      if not (coalesce(v_field -> 'options', '[]'::jsonb) @> jsonb_build_array(v_text)) then
        return null;
      end if;
    else
      return null;
    end if;
    v_out := v_out || jsonb_build_object(v_key, v_text);
  end loop;
  return v_out;
end;
$$;
revoke all on function app.signer_field_values(jsonb, jsonb) from public, anon, authenticated, service_role;

-- a value as the PDF prints it (= signerValueText())
create or replace function app.signer_field_text(p_kind text, p_value jsonb) returns text
language sql immutable
set search_path = ''
as $$
  select case
    when p_value is null or jsonb_typeof(p_value) = 'null' then null
    when p_kind = 'checkbox' then case when p_value = 'true'::jsonb then 'כן' else 'לא' end
    when p_kind = 'date' and (p_value #>> '{}') ~ '^\d{4}-\d{2}-\d{2}$'
      then substr(p_value #>> '{}', 9, 2) || '.' || substr(p_value #>> '{}', 6, 2) || '.' || substr(p_value #>> '{}', 1, 4)
    else p_value #>> '{}' end
$$;
revoke all on function app.signer_field_text(text, jsonb) from public, anon, authenticated, service_role;

-- ----------------------------------------------------------------------------
-- Back to the record: an empty field only (see the header)
-- ----------------------------------------------------------------------------
create or replace function app.signature_fields_write(p_doc public.signature_documents, p_values jsonb) returns jsonb
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_type text := app.signature_record_type(p_doc);
  v_id uuid := app.signature_record_id(p_doc);
  v_table text;
  v_row jsonb;
  v_custom_now jsonb;
  v_outcomes jsonb := '{}'::jsonb;
  v_field jsonb;
  v_key text;
  v_kind text;
  v_target text;
  v_value jsonb;
  v_current jsonb;
  v_def public.field_definitions;
  v_set jsonb := '{}'::jsonb;
  v_custom jsonb := '{}'::jsonb;
  v_live boolean;
  v_zone text;
  v_sql text;
  v_col text;
  v_claims text;
  v_claim_sub text;
begin
  -- fields without a target, or without a value, write nothing
  for v_field in select e from jsonb_array_elements(coalesce(p_doc.signer_fields, '[]'::jsonb)) e loop
    v_outcomes := v_outcomes || jsonb_build_object(v_field ->> 'key', 'none');
  end loop;
  if v_type is null or v_id is null or not exists (select 1 from jsonb_array_elements(coalesce(p_doc.signer_fields, '[]'::jsonb)) e
                                                    where e ->> 'target' is not null and p_values ? (e ->> 'key')) then
    return v_outcomes;
  end if;
  v_table := case v_type when 'lead' then 'leads' when 'contact' then 'contacts' when 'company' then 'companies' when 'deal' then 'deals' end;
  v_claims := current_setting('request.jwt.claims', true);
  v_claim_sub := current_setting('request.jwt.claim.sub', true);
  -- review 1: everything that touches the record is inside one exception block, so the record can never fail or hold up the
  -- signature
  begin
  -- the record, locked for the write after the document, NOWAIT: a purge locks the record and then the document (the
  -- *_signature_documents_detach triggers), so waiting here could deadlock; a busy record is skipped instead
  execute format('select to_jsonb(r) from public.%I r where r.organization_id = $1 and r.id = $2 for update nowait', v_table)
    into v_row using p_doc.organization_id, v_id;
  v_live := v_row is not null and (v_row ->> 'deleted_at') is null and (v_type <> 'lead' or (v_row ->> 'converted_at') is null);
  v_custom_now := case when jsonb_typeof(v_row -> 'custom_fields') = 'object' then v_row -> 'custom_fields' else '{}'::jsonb end;
  v_zone := app.intake_zone((select o.timezone from public.organizations o where o.id = p_doc.organization_id));

  for v_field in select e from jsonb_array_elements(coalesce(p_doc.signer_fields, '[]'::jsonb)) e loop
    v_key := v_field ->> 'key';
    v_kind := v_field ->> 'kind';
    v_target := v_field ->> 'target';
    v_value := p_values -> v_key;
    continue when v_target is null or v_value is null or jsonb_typeof(v_value) = 'null';
    -- an unticked checkbox says nothing
    continue when v_kind = 'checkbox' and v_value is distinct from 'true'::jsonb;
    if not v_live then
      v_outcomes := v_outcomes || jsonb_build_object(v_key, 'skipped');
      continue;
    end if;
    if v_target like 'cf:%' then
      select * into v_def from public.field_definitions d
       where d.organization_id = p_doc.organization_id and d.object_type = v_type and d.key = substr(v_target, 4);
      if v_def.id is null or not v_def.is_active or not (v_def.field_type = any (app.signer_field_cf_types(v_kind)))
         or coalesce(v_def.is_unique, false) or v_def.privacy_class = 'sensitive'
         or not app.custom_value_ok(v_def.field_type, v_def.options, v_value) then
        v_outcomes := v_outcomes || jsonb_build_object(v_key, 'skipped');
        continue;
      end if;
      v_current := v_custom_now -> v_def.key;
      if v_current is not null and jsonb_typeof(v_current) <> 'null'
         and not (jsonb_typeof(v_current) = 'string' and btrim(v_current #>> '{}') = '')
         and not (jsonb_typeof(v_current) = 'array' and jsonb_array_length(v_current) = 0)
         and not (v_kind = 'checkbox' and v_current = 'false'::jsonb) then
        v_outcomes := v_outcomes || jsonb_build_object(v_key, case when v_current = v_value then 'same' else 'kept' end);
        continue;
      end if;
      v_custom := v_custom || jsonb_build_object(v_def.key, v_value);
    else
      if not (v_target = any (app.signer_field_builtin_targets(v_type, v_kind)))
         or (v_target = 'birth_date' and (v_value #>> '{}')::date > (now() at time zone v_zone)::date) then
        v_outcomes := v_outcomes || jsonb_build_object(v_key, 'skipped');
        continue;
      end if;
      if coalesce(btrim(v_row ->> v_target), '') <> '' then
        v_outcomes := v_outcomes || jsonb_build_object(v_key, case when btrim(v_row ->> v_target) = (v_value #>> '{}') then 'same' else 'kept' end);
        continue;
      end if;
      v_set := v_set || jsonb_build_object(v_target, v_value #>> '{}');
    end if;
    v_outcomes := v_outcomes || jsonb_build_object(v_key, 'written');
  end loop;

  if v_set = '{}'::jsonb and v_custom = '{}'::jsonb then
    return v_outcomes;
  end if;

  -- the server's write: no person's claims, so the audit entry has no actor and the person-only triggers stand aside
    if v_claims is not null then
      perform set_config('request.jwt.claims', '', true);
    end if;
    if v_claim_sub is not null then
      perform set_config('request.jwt.claim.sub', '', true);
    end if;
    v_sql := '';
    -- the keys come from the closed allow-list above, never from the input
    for v_col in select k from jsonb_object_keys(v_set) k order by k loop
      v_sql := v_sql || format('%I = ($1 ->> %L)%s, ', v_col, v_col, case when v_col = 'birth_date' then '::date' else '' end);
    end loop;
    if v_custom <> '{}'::jsonb then
      v_sql := v_sql || 'custom_fields = coalesce(r.custom_fields, ''{}''::jsonb) || $2, ';
    end if;
    execute format('update public.%I r set %s where r.organization_id = $3 and r.id = $4', v_table, left(v_sql, char_length(v_sql) - 2))
      using v_set, v_custom, p_doc.organization_id, v_id;
    if v_claims is not null then
      perform set_config('request.jwt.claims', v_claims, true);
    end if;
    if v_claim_sub is not null then
      perform set_config('request.jwt.claim.sub', v_claim_sub, true);
    end if;
  exception
    when lock_not_available then
      -- the record is busy (a person's edit, a purge, a merge): nothing was judged, every field that would write is skipped
      if v_claims is not null then
        perform set_config('request.jwt.claims', v_claims, true);
      end if;
      if v_claim_sub is not null then
        perform set_config('request.jwt.claim.sub', v_claim_sub, true);
      end if;
      raise warning 'SGN-05: the record of document % was busy; the signer fields were not written back', p_doc.id;
      v_outcomes := '{}'::jsonb;
      for v_field in select e from jsonb_array_elements(coalesce(p_doc.signer_fields, '[]'::jsonb)) e loop
        v_value := p_values -> (v_field ->> 'key');
        v_outcomes := v_outcomes || jsonb_build_object(v_field ->> 'key',
          case when v_field ->> 'target' is null or v_value is null or jsonb_typeof(v_value) = 'null'
                    or (v_field ->> 'kind' = 'checkbox' and v_value is distinct from 'true'::jsonb) then 'none'
               else 'skipped' end);
      end loop;
    when others then
      if v_claims is not null then
        perform set_config('request.jwt.claims', v_claims, true);
      end if;
      if v_claim_sub is not null then
        perform set_config('request.jwt.claim.sub', v_claim_sub, true);
      end if;
      raise warning 'SGN-05: the signer fields of document % were not written back: %', p_doc.id, sqlstate;
      select coalesce(jsonb_object_agg(o.key, case when o.value = '"written"'::jsonb then '"skipped"'::jsonb else o.value end), '{}'::jsonb)
        into v_outcomes from jsonb_each(v_outcomes) o;
  end;
  return v_outcomes;
end;
$$;
revoke all on function app.signature_fields_write(public.signature_documents, jsonb) from public, anon, authenticated, service_role;

-- the labels written and not written, for the "signed" timeline entry (labels only, never a value)
create or replace function app.signature_fields_note(p_fields jsonb, p_outcomes jsonb) returns text
language sql immutable
set search_path = ''
as $$
  select coalesce(' · עודכנו ברשומה: ' || nullif(string_agg(x.e ->> 'label', ', ' order by x.o)
                                                     filter (where p_outcomes ->> (x.e ->> 'key') = 'written'), ''), '')
      || coalesce(' · לא עודכנו ברשומה: ' || nullif(string_agg(x.e ->> 'label', ', ' order by x.o)
                                                       filter (where p_outcomes ->> (x.e ->> 'key') in ('kept', 'skipped')), ''), '')
    from jsonb_array_elements(case when jsonb_typeof(p_fields) = 'array' then p_fields else '[]'::jsonb end) with ordinality as x(e, o)
$$;
revoke all on function app.signature_fields_note(jsonb, jsonb) from public, anon, authenticated, service_role;

-- ----------------------------------------------------------------------------
-- Erasure: the values go with the signer's details, and with any change an erasure makes to the document
-- ----------------------------------------------------------------------------
create or replace function app.signature_signatures_fields_erase() returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if new.erased_at is not null and new.field_values <> '{}'::jsonb then
    new.field_values := '{}'::jsonb;
    new.fields_erased_at := coalesce(new.fields_erased_at, now());
  end if;
  return new;
end;
$$;
revoke all on function app.signature_signatures_fields_erase() from public, anon, authenticated, service_role;

create or replace trigger signature_signatures_fields_erase before update on public.signature_signatures
  for each row execute function app.signature_signatures_fields_erase();

create or replace function app.signature_documents_fields_erase() returns trigger
language plpgsql security definer
set search_path = ''
as $$
begin
  if (new.text_erased_at is not null and new.text_erased_at is distinct from old.text_erased_at)
     or (new.erased_at is not null and old.erased_at is null) then
    update public.signature_signatures s
       set field_values = '{}'::jsonb, fields_erased_at = coalesce(s.fields_erased_at, now())
     where s.organization_id = new.organization_id and s.document_id = new.id and s.field_values <> '{}'::jsonb;
  end if;
  return null;
end;
$$;
revoke all on function app.signature_documents_fields_erase() from public, anon, authenticated, service_role;

create or replace trigger signature_documents_fields_erase after update of text_erased_at, erased_at on public.signature_documents
  for each row execute function app.signature_documents_fields_erase();

-- ----------------------------------------------------------------------------
-- 021223's plan-key guard: the switch-off exemption also needs the signer fields unchanged (one line added)
-- ----------------------------------------------------------------------------
create or replace function app.document_templates_guard() returns trigger
language plpgsql security definer
set search_path = ''
as $$
declare
  -- the defaults' seed names the business it seeds (transaction-local, set only by app.seed_document_templates); its
  -- insert is judged as the server's, whoever's session runs create_organization, and still counts against the cap
  -- (review): the setting alone is not trusted; a seeded row also carries the server-only key, which no client may insert
  v_seed boolean := tg_op = 'INSERT'
    and new.key is not null
    and coalesce(current_setting('app.document_template_seed', true), '') = new.organization_id::text;
begin
  -- RVW-23: an outsider gets RLS's plain 42501 and learns nothing about another business
  if not v_seed and auth.uid() is not null and not app.is_admin(new.organization_id) then
    return new;
  end if;
  -- a person needs the key to add, change or switch on a template; the server's seed does not (every business gets the
  -- defaults). Owner (201) ב: without the key, switching a template OFF (is_active true -> false, nothing else changed)
  -- stays allowed, as removing does (the safe side).
  if not v_seed and auth.uid() is not null and not app.org_has_feature(new.organization_id, 'signatures')
     and not (tg_op = 'UPDATE'
              and old.is_active and not new.is_active
              and new.name is not distinct from old.name
              and new.kind is not distinct from old.kind
              and new.record_type is not distinct from old.record_type
              and new.body is not distinct from old.body
              -- SGN-04
              and new.default_validity_months is not distinct from old.default_validity_months
              -- SGN-05
              and new.signer_fields is not distinct from old.signer_fields) then
    raise exception 'document templates are not in the plan' using errcode = 'P0001', hint = 'feature:signatures';
  end if;
  if tg_op = 'INSERT' then
    -- one insert at a time per business, so two cannot both pass the count
    perform pg_advisory_xact_lock(hashtextextended('document_templates:' || new.organization_id::text, 0));
    if (select count(*) from public.document_templates t where t.organization_id = new.organization_id) >= 50 then
      raise exception 'too many document templates' using errcode = 'P0001', hint = 'document_templates:max';
    end if;
  end if;
  return new;
end;
$$;
revoke all on function app.document_templates_guard() from public, anon, authenticated;

-- ----------------------------------------------------------------------------
-- The customer's signature: 021212's public.signature_public_sign with the SGN-05 lines (marked)
-- ----------------------------------------------------------------------------
create or replace function public.signature_public_sign(
  p_token text, p_fingerprint text, p_signer_name text, p_id_number text default null,
  p_signature_kind text default null, p_signature_image text default null, p_wording_version text default null,
  p_agreed boolean default false, p_ip text default null, p_user_agent text default null)
returns jsonb
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_doc public.signature_documents := app.signature_token_document(p_token);
  v_views integer;
  v_tries integer;
  v_name text := nullif(btrim(coalesce(p_signer_name, '')), '');
  v_id text := nullif(regexp_replace(coalesce(p_id_number, ''), '[^0-9]', '', 'g'), '');
  v_record jsonb;
  -- SGN-05
  v_values jsonb;
  v_outcomes jsonb;
begin
  -- counted first, in the link's view window and in its own (10 tries in 10 minutes)
  update app.signature_links l
     set window_started_at = case when l.window_started_at > now() - interval '10 minutes' then l.window_started_at else now() end,
         window_count = case when l.window_started_at > now() - interval '10 minutes' then l.window_count + 1 else 1 end,
         sign_window_started_at = case when l.sign_window_started_at > now() - interval '10 minutes' then l.sign_window_started_at else now() end,
         sign_count = case when l.sign_window_started_at > now() - interval '10 minutes' then l.sign_count + 1 else 1 end
   where l.document_id = v_doc.id
  returning l.window_count, l.sign_count into v_views, v_tries;
  if v_views > 120 or v_tries > 10 then
    return jsonb_build_object('status', 'rate_limited');
  end if;

  -- locked against a second signature and a cancel in parallel
  select * into v_doc from public.signature_documents d where d.organization_id = v_doc.organization_id and d.id = v_doc.id for update;
  if v_doc.status = 'signed' then
    return jsonb_build_object('status', 'already_signed');
  end if;
  if v_doc.status not in ('sent', 'viewed') or (v_doc.expires_at is not null and v_doc.expires_at <= now()) then
    return jsonb_build_object('status', 'closed');
  end if;
  if p_fingerprint is distinct from v_doc.content_sha256 or v_doc.content_sha256 is distinct from app.signature_fingerprint(v_doc) then
    return jsonb_build_object('status', 'changed');
  end if;
  if not coalesce(p_agreed, false) or v_name is null or char_length(v_name) not between 2 and 120
     or not exists (select 1 from app.signature_wording_versions w where w.version = p_wording_version)
     or p_signature_kind is null or p_signature_kind not in ('drawn', 'typed')
     or (p_signature_kind = 'drawn' and (p_signature_image is null or char_length(p_signature_image) > 300000
                                         or p_signature_image !~ '^data:image/png;base64,[A-Za-z0-9+/]+=*$'))
     or (v_id is not null and not app.valid_israeli_id(v_id)) then
    return jsonb_build_object('status', 'invalid');
  end if;
  -- SGN-05: the signer's fields, from the server's request header, each judged by its kind
  v_values := app.signer_field_values(v_doc.signer_fields, app.signer_field_input());
  if v_values is null then
    return jsonb_build_object('status', 'invalid');
  end if;

  insert into public.signature_signatures (organization_id, document_id, signer_name, signer_id_number, signature_kind,
                                           signature_image, wording_version, content_sha256, ip, user_agent,
                                           -- SGN-05
                                           field_values, fields_sha256)
  values (v_doc.organization_id, v_doc.id, v_name, v_id, p_signature_kind,
          case when p_signature_kind = 'drawn' then p_signature_image end, p_wording_version, v_doc.content_sha256,
          left(nullif(btrim(coalesce(p_ip, '')), ''), 64), left(nullif(btrim(coalesce(p_user_agent, '')), ''), 500),
          v_values, case when jsonb_array_length(v_doc.signer_fields) > 0 then app.signature_fields_fingerprint(v_doc.content_sha256, v_values) end);
  update app.signature_links l set signed_token_hash = l.token_hash where l.document_id = v_doc.id;
  update public.signature_documents d
     set status = 'signed', signed_at = now(),
         people = (select coalesce(array_agg(distinct x), '{}') from unnest(d.people || app.signature_people(d)) x)
   where d.organization_id = v_doc.organization_id and d.id = v_doc.id
  returning * into v_doc;
  -- SGN-05: the values back to the record (an empty field only; never fails the signature), the outcomes kept
  v_outcomes := app.signature_fields_write(v_doc, v_values);
  update public.signature_signatures s set field_outcomes = v_outcomes
   where s.organization_id = v_doc.organization_id and s.document_id = v_doc.id;
  perform app.signature_timeline(v_doc, 'signature_signed',
                                 'הלקוח חתם על המסמך: ' || v_doc.title || app.signature_fields_note(v_doc.signer_fields, v_outcomes), null);

  -- the sender and the record's owner (active, not viewers); else the active owners and admins. The title only.
  v_record := app.signature_record_row(v_doc.organization_id, app.signature_record_type(v_doc), app.signature_record_id(v_doc));
  insert into public.notifications (organization_id, user_id, type, title, body, entity_type, entity_id)
  select v_doc.organization_id, r.user_id, 'system', 'מסמך נחתם בקישור', v_doc.title,
         app.signature_record_type(v_doc), app.signature_record_id(v_doc)
    from (select m.user_id from public.memberships m
           where m.organization_id = v_doc.organization_id and m.status = 'active' and m.role <> 'viewer'
             and m.user_id in (v_doc.sent_by, (v_record ->> 'owner_id')::uuid)
          union
          select m.user_id from public.memberships m
           where m.organization_id = v_doc.organization_id and m.status = 'active' and m.role in ('owner', 'admin')
             and not exists (select 1 from public.memberships o
                              where o.organization_id = v_doc.organization_id and o.status = 'active' and o.role <> 'viewer'
                                and o.user_id in (v_doc.sent_by, (v_record ->> 'owner_id')::uuid))) r;
  return jsonb_build_object('status', 'signed');
end;
$$;
revoke all on function public.signature_public_sign(text, text, text, text, text, text, text, boolean, text, text) from public, anon, authenticated;
grant execute on function public.signature_public_sign(text, text, text, text, text, text, text, boolean, text, text) to service_role;

-- ----------------------------------------------------------------------------
-- In person: 021231's public.signature_in_person_sign with the SGN-05 lines (marked)
-- ----------------------------------------------------------------------------
create or replace function public.signature_in_person_sign(
  p_org uuid, p_doc uuid, p_fingerprint text, p_signer_name text, p_id_number text default null,
  p_signature_kind text default null, p_signature_image text default null, p_wording_version text default null,
  p_agreed boolean default false, p_user_agent text default null)
returns jsonb
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  -- the rep's session first: the right that sends the document (42501 otherwise)
  v_doc public.signature_documents := app.signature_managed_document(p_org, p_doc);
  v_tries integer;
  v_name text := nullif(btrim(coalesce(p_signer_name, '')), '');
  v_id text := nullif(regexp_replace(coalesce(p_id_number, ''), '[^0-9]', '', 'g'), '');
  v_record jsonb;
  -- SGN-05
  v_values jsonb;
  v_outcomes jsonb;
  v_rep uuid := auth.uid();
begin
  if v_rep is null then
    raise exception 'not permitted' using errcode = '42501';
  end if;
  -- the signing tries of the document's link (10 in 10 minutes), shared with the customer's page
  update app.signature_links l
     set sign_window_started_at = case when l.sign_window_started_at > now() - interval '10 minutes' then l.sign_window_started_at else now() end,
         sign_count = case when l.sign_window_started_at > now() - interval '10 minutes' then l.sign_count + 1 else 1 end
   where l.document_id = v_doc.id
  returning l.sign_count into v_tries;
  -- review (low): no link row, no counter: never signed without one
  if v_tries is null then
    return jsonb_build_object('status', 'closed');
  end if;
  if v_tries > 10 then
    return jsonb_build_object('status', 'rate_limited');
  end if;

  -- locked against a second signature and a cancel in parallel (public.signature_public_sign's checks, kept in step)
  select * into v_doc from public.signature_documents d where d.organization_id = v_doc.organization_id and d.id = v_doc.id for update;
  if v_doc.status = 'signed' then
    return jsonb_build_object('status', 'already_signed');
  end if;
  if v_doc.status not in ('sent', 'viewed') or v_doc.erased_at is not null
     or (v_doc.expires_at is not null and v_doc.expires_at <= now()) then
    return jsonb_build_object('status', 'closed');
  end if;
  if p_fingerprint is distinct from v_doc.content_sha256 or v_doc.content_sha256 is distinct from app.signature_fingerprint(v_doc) then
    return jsonb_build_object('status', 'changed');
  end if;
  if not coalesce(p_agreed, false) or v_name is null or char_length(v_name) not between 2 and 120
     or not exists (select 1 from app.signature_wording_versions w where w.version = p_wording_version)
     or p_signature_kind is null or p_signature_kind not in ('drawn', 'typed')
     or (p_signature_kind = 'drawn' and (p_signature_image is null or char_length(p_signature_image) > 300000
                                         or p_signature_image !~ '^data:image/png;base64,[A-Za-z0-9+/]+=*$'))
     or (v_id is not null and not app.valid_israeli_id(v_id)) then
    return jsonb_build_object('status', 'invalid');
  end if;
  -- SGN-05: the signer's fields, from the server's request header, each judged by its kind
  v_values := app.signer_field_values(v_doc.signer_fields, app.signer_field_input());
  if v_values is null then
    return jsonb_build_object('status', 'invalid');
  end if;

  -- the rep's identity and device (the user agent and, since (287) ב, the device's IP address from the server request)
  insert into public.signature_signatures (organization_id, document_id, signer_name, signer_id_number, signature_kind,
                                           signature_image, wording_version, content_sha256, ip, user_agent,
                                           in_person, in_person_by,
                                           -- SGN-05
                                           field_values, fields_sha256)
  values (v_doc.organization_id, v_doc.id, v_name, v_id, p_signature_kind,
          case when p_signature_kind = 'drawn' then p_signature_image end, p_wording_version, v_doc.content_sha256,
          app.in_person_device_ip(), left(nullif(btrim(coalesce(p_user_agent, '')), ''), 500), true, v_rep,
          v_values, case when jsonb_array_length(v_doc.signer_fields) > 0 then app.signature_fields_fingerprint(v_doc.content_sha256, v_values) end);
  update app.signature_links l set signed_token_hash = l.token_hash where l.document_id = v_doc.id;
  update public.signature_documents d
     set status = 'signed', signed_at = now(),
         people = (select coalesce(array_agg(distinct x), '{}') from unnest(d.people || app.signature_people(d)) x)
   where d.organization_id = v_doc.organization_id and d.id = v_doc.id
  returning * into v_doc;
  -- SGN-05: the values back to the record (an empty field only; never fails the signature), the outcomes kept
  v_outcomes := app.signature_fields_write(v_doc, v_values);
  update public.signature_signatures s set field_outcomes = v_outcomes
   where s.organization_id = v_doc.organization_id and s.document_id = v_doc.id;
  perform app.signature_timeline(v_doc, 'signature_signed',
                                 'הלקוח חתם על המסמך במקום: ' || v_doc.title || app.signature_fields_note(v_doc.signer_fields, v_outcomes), v_rep);

  -- the sender and the record's owner (active, not viewers); else the active owners and admins; never the rep who was
  -- there. The title only.
  v_record := app.signature_record_row(v_doc.organization_id, app.signature_record_type(v_doc), app.signature_record_id(v_doc));
  insert into public.notifications (organization_id, user_id, type, title, body, entity_type, entity_id)
  select v_doc.organization_id, r.user_id, 'system', 'מסמך נחתם בקישור', v_doc.title,
         app.signature_record_type(v_doc), app.signature_record_id(v_doc)
    -- (289) ב: when the rep would be the only one, the active owners and admins instead (never the rep)
    from app.in_person_notice_targets(v_doc.organization_id, v_rep, array(
          select m.user_id from public.memberships m
           where m.organization_id = v_doc.organization_id and m.status = 'active' and m.role <> 'viewer'
             and m.user_id in (v_doc.sent_by, (v_record ->> 'owner_id')::uuid)
          union
          select m.user_id from public.memberships m
           where m.organization_id = v_doc.organization_id and m.status = 'active' and m.role in ('owner', 'admin')
             and not exists (select 1 from public.memberships o
                              where o.organization_id = v_doc.organization_id and o.status = 'active' and o.role <> 'viewer'
                                and o.user_id in (v_doc.sent_by, (v_record ->> 'owner_id')::uuid)))) r(user_id);

  insert into public.audit_log (organization_id, actor_id, action, entity_type, entity_id, changes)
  values (v_doc.organization_id, v_rep, 'in_person_signature', 'signature_documents', v_doc.id,
          jsonb_build_object('status', 'signed', 'in_person', true, 'record_type', app.signature_record_type(v_doc)));
  return jsonb_build_object('status', 'signed');
end;
$$;
revoke all on function public.signature_in_person_sign(uuid, uuid, text, text, text, text, text, text, boolean, text) from public, anon;
grant execute on function public.signature_in_person_sign(uuid, uuid, text, text, text, text, text, text, boolean, text) to authenticated;

-- ----------------------------------------------------------------------------
-- The customer's page: 021216's public.signature_public with document.fields (marked)
-- ----------------------------------------------------------------------------
create or replace function public.signature_public(p_token text, p_ip_hash text default null) returns jsonb
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_doc public.signature_documents := app.signature_token_document(p_token);
  v_count integer;
  v_bucket integer;
  v_views integer;
  v_org public.organizations;
  v_settings public.org_document_settings;
  v_phone text;
  v_built_with boolean;
  v_expired boolean;
begin
  -- 120 views per link in 10 minutes, counted first
  update app.signature_links l
     set window_started_at = case when l.window_started_at > now() - interval '10 minutes' then l.window_started_at else now() end,
         window_count = case when l.window_started_at > now() - interval '10 minutes' then l.window_count + 1 else 1 end
   where l.document_id = v_doc.id
  returning l.window_count into v_count;
  if v_count > 120 then
    return jsonb_build_object('rate_limited', true);
  end if;
  -- FXS-11: 60 views per sender in 10 minutes (keyed IP hash, scope "signature", scoped to this document)
  if p_ip_hash is not null then
    v_bucket := ((hashtextextended(app.signature_link_sender(v_doc.id, p_ip_hash), 0) % 1024) + 1024) % 1024;
    insert into app.signature_link_view_counts as vc (document_id, bucket, window_start, views)
    values (v_doc.id, v_bucket, now(), 1)
    on conflict (document_id, bucket) do update
      set window_start = case when vc.window_start > now() - interval '10 minutes' then vc.window_start else now() end,
          views = case when vc.window_start > now() - interval '10 minutes' then vc.views + 1 else 1 end
    returning vc.views into v_views;
    if v_views > 60 then
      return jsonb_build_object('rate_limited', true);
    end if;
  end if;

  select * into v_org from public.organizations o where o.id = v_doc.organization_id;
  select * into v_settings from public.org_document_settings s where s.organization_id = v_doc.organization_id;
  v_phone := coalesce(nullif(btrim(v_settings.phone), ''), nullif(btrim(v_org.phone), ''));
  v_expired := v_doc.status in ('sent', 'viewed') and v_doc.expires_at is not null and v_doc.expires_at <= now();

  if v_doc.status = 'cancelled' or v_expired then
    return jsonb_build_object('status_page', jsonb_build_object(
      'state', case when v_doc.status = 'cancelled' then 'cancelled' else 'expired' end,
      'title', v_doc.title,
      'business', v_org.name,
      'logo', v_org.logo_path,
      'color', v_org.brand_color,
      'phone', v_phone));
  end if;

  -- the first view of a document that waits for its signature
  if v_doc.status = 'sent' then
    update public.signature_documents d set status = 'viewed', viewed_at = now()
     where d.organization_id = v_doc.organization_id and d.id = v_doc.id and d.status = 'sent'
    returning * into v_doc;
  end if;

  begin
    v_built_with := coalesce(app.show_built_with(v_doc.organization_id), true);
  exception when others then
    v_built_with := true;
  end;

  return jsonb_build_object(
    'document', jsonb_build_object(
      'title', v_doc.title,
      'body', v_doc.body,
      'status', v_doc.status,
      'sent_at', v_doc.sent_at,
      'signed_at', v_doc.signed_at,
      'expires_at', v_doc.expires_at,
      -- (234) ב: a signed document whose text an erasure changed says so on the page
      'text_erased', v_doc.status = 'signed' and v_doc.text_erased_at is not null,
      -- SGN-05: the fields the signer fills in (never their target), while the document waits for its signature
      'fields', case when v_doc.status in ('sent', 'viewed') then app.signer_fields_shown(v_doc.signer_fields) else '[]'::jsonb end),
    'business', jsonb_build_object('name', v_org.name, 'phone', v_phone),
    'brand', jsonb_build_object('logo', v_org.logo_path, 'color', v_org.brand_color),
    -- review 6: the page writes its dates in the business's zone
    'time_zone', app.intake_zone(v_org.timezone),
    'built_with', v_built_with,
    -- what a signature must name, while the document waits for one
    'fingerprint', case when v_doc.status in ('sent', 'viewed') then v_doc.content_sha256 end);
end;
$$;
revoke all on function public.signature_public(text, text) from public, anon, authenticated;
grant execute on function public.signature_public(text, text) to service_role;

-- ----------------------------------------------------------------------------
-- The signed PDF's source: 021227's app.signature_pdf_source with the fields (marked)
-- ----------------------------------------------------------------------------
create or replace function app.signature_pdf_source(p_doc public.signature_documents) returns jsonb
language plpgsql stable security definer
set search_path = ''
as $$
declare
  v_sig public.signature_signatures;
  v_org public.organizations;
  v_settings public.org_document_settings;
begin
  if p_doc.status <> 'signed' or p_doc.erased_at is not null then
    return null;
  end if;
  select * into v_sig from public.signature_signatures s
   where s.organization_id = p_doc.organization_id and s.document_id = p_doc.id and s.erased_at is null;
  if not found then
    return null;
  end if;
  select * into v_org from public.organizations o where o.id = p_doc.organization_id;
  select * into v_settings from public.org_document_settings s where s.organization_id = p_doc.organization_id;
  return jsonb_build_object(
    -- (234) ב: a signed document whose text an erasure changed prints the line saying so
    'document', jsonb_build_object('title', p_doc.title, 'body', p_doc.body, 'sent_at', p_doc.sent_at,
                                   'text_erased', p_doc.text_erased_at is not null,
                                   -- delta review: the text as it is now, passed back as p_fingerprint
                                   'fingerprint', app.signature_fingerprint(p_doc)),
    'business', jsonb_build_object(
      'name', coalesce(nullif(btrim(v_settings.legal_name), ''), v_org.name),
      'tax_id', v_settings.tax_id,
      'phone', coalesce(nullif(btrim(v_settings.phone), ''), nullif(btrim(v_org.phone), '')),
      'email', v_settings.email),
    'brand', jsonb_build_object('logo', v_org.logo_path, 'color', v_org.brand_color),
    'signature', jsonb_build_object(
      'signer_name', v_sig.signer_name,
      'id_number', v_sig.signer_id_number,
      'kind', v_sig.signature_kind,
      'image', case when v_sig.signature_kind = 'drawn' then v_sig.signature_image end,
      'signed_at', v_sig.signed_at,
      'time_zone', app.intake_zone(v_org.timezone),
      'wording_version', v_sig.wording_version,
      -- review 5: the registered text of that version (null for a version not registered)
      'wording', (select w.wording from app.signature_wording_versions w where w.version = v_sig.wording_version),
      'fingerprint', v_sig.content_sha256,
      -- SGN-07: signed face to face, and the rep who was present
      'in_person', coalesce(v_sig.in_person, false),
      'in_person_by_name', case when v_sig.in_person then
        (select nullif(btrim(p.full_name), '') from public.profiles p where p.id = v_sig.in_person_by) end,
      -- SGN-05: the fields the signer filled in, as text, their fingerprint, and whether an erasure removed them
      'fields', (select coalesce(jsonb_agg(jsonb_build_object('label', x.e ->> 'label',
                                                              'value', app.signer_field_text(x.e ->> 'kind', v_sig.field_values -> (x.e ->> 'key')))
                                           order by x.o), '[]'::jsonb)
                   from jsonb_array_elements(coalesce(p_doc.signer_fields, '[]'::jsonb)) with ordinality as x(e, o)),
      'fields_fingerprint', v_sig.fields_sha256,
      'fields_erased', v_sig.fields_erased_at is not null));
end;
$$;
revoke all on function app.signature_pdf_source(public.signature_documents) from public, anon, authenticated, service_role;

notify pgrst, 'reload schema';
