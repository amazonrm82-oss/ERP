-- =============================================================================
-- SGN-05: the owner's answers on the signer's fields (29 November 2026, answers (536) א, (537) ב, (538) ב, (539) ב)
-- =============================================================================
-- Built on 021398. No new function a client or the service key can call on the signing paths: the customer's route still
-- calls only public.signature_public / public.signature_public_sign, the rep's screen only public.signature_in_person_sign;
-- both keep their bodies and call app.signature_fields_write(doc, values) as before.
--
-- * (537) ב: a template of a DEAL may also fill fields of the deal's contact. Its target says which record: a plain target
--   (a built-in column or `cf:<key>`) is the deal's own, as before; `contact:<column>` or `contact:cf:<key>` is the deal's
--   contact, judged by the contact's rules (the closed allow-list app.signer_field_builtin_targets('contact', kind), or an
--   active, non-unique, not sensitive contact custom field of a fitting type; a choice only with that field's options).
--   The prefix is taken only on a deal template (anywhere else it is no target at all). Rule: app.signer_fields_problem
--   (021398's body, the target part reads the record of the prefix) = signerFieldsProblem() in signer-fields.ts.
--   The contact is the deal's contact (deals.contact_id) when the document is signed, the person SGN-02's fill names on a
--   deal's document. Written by the same rules as the deal's own fields: empty fields only, the contact live (not in the
--   bin), and, when a rep signs in person, a contact the rep reads (app.document_caller_reads); locked FOR UPDATE NOWAIT
--   after the document and the deal, in its own exception block (a busy or failed contact never fails the signature nor the
--   deal's own fields). No contact (or one the rep does not read) = its fields `skipped`. app.signature_fields_write is now
--   a dispatcher over app.signature_fields_write_to (021398's body, for one record and a given list of fields).
-- * (536) א: a filled record field is still never overwritten. When the signer's value differs (`kept`), the record gets one
--   `system` timeline entry, metadata kind signature_fields_kept with the document's id and its record (type and id), whose
--   text names the fields' LABELS only (the business's own words, never a value, never the document's title), so an
--   erasure has nothing personal to remove from it. The timeline links to the document on its record's card. A person never
--   writes, changes or removes such an entry (app.activities_signature_entry_guard, 021212's body plus the kind).
-- * (538) ב: who sent the document, and owners and admins, see the values on the record's card: public.signature_signer_values
--   (org, document ids; invoker: the documents are read under the caller's RLS, at most 50) over app.signature_signer_values_of
--   (definer, granted to authenticated for that wrapper only; it re-checks an active membership (app.membership_role) and that
--   the caller sent the document or is an owner or admin; a signed, not erased document whose values were not erased). It
--   answers per document the fields' label, the value as text (app.signer_field_text) and the outcome code. The signed PDF
--   and signature_signatures stay owners and admins only.
-- * (539) ב: the write back stays the server's (the JWT claims are set aside, so every person-only trigger treats it as
--   before); its audit entry is stamped by trigger audit_log_signer_fields (BEFORE INSERT on public.audit_log, named after
--   audit_log_background): only while the transaction-local setting app.signer_fields_doc names a document that was signed IN
--   THIS TRANSACTION (its signature's signed_at = now()), only an `update` entry with no actor of that document's record or
--   of its deal's contact. Then changes.signer_fields = {document_id, customer_signed: true, in_person} (a plain value, never
--   an {old, new} pair) and, for an in-person signature, actor_id = the rep (signature_signatures.in_person_by), the one who
--   typed the values. The setting alone proves nothing (the trigger re-reads the signature); it is set by
--   app.signature_fields_write_to around its update only and cleared after it, also on an error. The record's erasure
--   (app.audit_erase_core) erases these entries with the record's others.
-- Every statement is safe to run twice. No statement starts with drop, no row removal, no escaped code points.

-- ----------------------------------------------------------------------------
-- (537) ב: a deal template's target may name the deal's contact
-- ----------------------------------------------------------------------------
-- 021398's body; the target part reads the record the target names (`contact:` on a deal template)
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
  -- SGN-05 (537) ב: the record the target fills, and the target on it
  v_on text;
  v_col text;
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
    -- SGN-05 (537) ב: on a deal template, `contact:` names the deal's contact
    v_on := p_record_type;
    v_col := v_target;
    if p_record_type = 'deal' and v_target like 'contact:%' then
      v_on := 'contact';
      v_col := substr(v_target, 9);
    end if;
    continue when v_col = any (app.signer_field_builtin_targets(v_on, v_kind));
    if v_col !~ '^cf:[a-z][a-z0-9_]{0,39}$' then
      return 'target';
    end if;
    select * into v_def from public.field_definitions d
     where d.organization_id = p_org and d.object_type = v_on and d.key = substr(v_col, 4);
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

-- ----------------------------------------------------------------------------
-- Back to one record: 021398's app.signature_fields_write for a given record and list of fields, with the kept entry
-- ((536) א) and the audit pointer ((539) ב) added (marked)
-- ----------------------------------------------------------------------------
create or replace function app.signature_fields_write_to(p_doc public.signature_documents, p_type text, p_id uuid, p_fields jsonb, p_values jsonb)
returns jsonb
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_type text := p_type;
  v_id uuid := p_id;
  v_fields jsonb := case when jsonb_typeof(p_fields) = 'array' then p_fields else '[]'::jsonb end;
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
  -- SGN-05 (536) א: the labels of the fields the record keeps with another value
  v_kept text[] := '{}';
begin
  -- fields without a target, or without a value, write nothing
  for v_field in select e from jsonb_array_elements(v_fields) e loop
    v_outcomes := v_outcomes || jsonb_build_object(v_field ->> 'key', 'none');
  end loop;
  if v_type is null or v_id is null or not exists (select 1 from jsonb_array_elements(v_fields) e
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

  for v_field in select e from jsonb_array_elements(v_fields) e loop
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
        -- SGN-05 (536) א
        if v_current <> v_value then
          v_kept := v_kept || (v_field ->> 'label');
        end if;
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
        -- SGN-05 (536) א
        if btrim(v_row ->> v_target) <> (v_value #>> '{}') then
          v_kept := v_kept || (v_field ->> 'label');
        end if;
        continue;
      end if;
      v_set := v_set || jsonb_build_object(v_target, v_value #>> '{}');
    end if;
    v_outcomes := v_outcomes || jsonb_build_object(v_key, 'written');
  end loop;

  if v_set = '{}'::jsonb and v_custom = '{}'::jsonb and cardinality(v_kept) = 0 then
    return v_outcomes;
  end if;

  -- the server's write: no person's claims, so the audit entry has no actor and the person-only triggers stand aside
    if v_claims is not null then
      perform set_config('request.jwt.claims', '', true);
    end if;
    if v_claim_sub is not null then
      perform set_config('request.jwt.claim.sub', '', true);
    end if;
    if v_set <> '{}'::jsonb or v_custom <> '{}'::jsonb then
      v_sql := '';
      -- the keys come from the closed allow-list above, never from the input
      for v_col in select k from jsonb_object_keys(v_set) k order by k loop
        v_sql := v_sql || format('%I = ($1 ->> %L)%s, ', v_col, v_col, case when v_col = 'birth_date' then '::date' else '' end);
      end loop;
      if v_custom <> '{}'::jsonb then
        v_sql := v_sql || 'custom_fields = coalesce(r.custom_fields, ''{}''::jsonb) || $2, ';
      end if;
      -- SGN-05 (539) ב: the audit entry of this write names the document (trigger audit_log_signer_fields judges it)
      perform set_config('app.signer_fields_doc', p_doc.id::text, true);
      execute format('update public.%I r set %s where r.organization_id = $3 and r.id = $4', v_table, left(v_sql, char_length(v_sql) - 2))
        using v_set, v_custom, p_doc.organization_id, v_id;
      perform set_config('app.signer_fields_doc', '', true);
    end if;
    -- SGN-05 (536) א: the record says the customer filled another value, by the fields' labels only, with the document
    if cardinality(v_kept) > 0 then
      insert into public.activities (organization_id, type, lead_id, contact_id, company_id, deal_id, body, metadata, created_by)
      values (p_doc.organization_id, 'system',
              case when v_type = 'lead' then v_id end, case when v_type = 'contact' then v_id end,
              case when v_type = 'company' then v_id end, case when v_type = 'deal' then v_id end,
              'הלקוח מילא במסמך החתום ערך שונה מזה שברשומה, והרשומה לא שונתה: ' || array_to_string(v_kept, ', '),
              jsonb_build_object('kind', 'signature_fields_kept', 'signature_document_id', p_doc.id,
                                 'document_record_type', app.signature_record_type(p_doc),
                                 'document_record_id', app.signature_record_id(p_doc)),
              null);
    end if;
    if v_claims is not null then
      perform set_config('request.jwt.claims', v_claims, true);
    end if;
    if v_claim_sub is not null then
      perform set_config('request.jwt.claim.sub', v_claim_sub, true);
    end if;
  exception
    when lock_not_available then
      -- the record is busy (a person's edit, a purge, a merge): nothing was judged, every field that would write is skipped
      perform set_config('app.signer_fields_doc', '', true);
      if v_claims is not null then
        perform set_config('request.jwt.claims', v_claims, true);
      end if;
      if v_claim_sub is not null then
        perform set_config('request.jwt.claim.sub', v_claim_sub, true);
      end if;
      raise warning 'SGN-05: the record of document % was busy; the signer fields were not written back', p_doc.id;
      v_outcomes := app.signer_fields_skipped(v_fields, p_values);
    when others then
      perform set_config('app.signer_fields_doc', '', true);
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
revoke all on function app.signature_fields_write_to(public.signature_documents, text, uuid, jsonb, jsonb) from public, anon, authenticated, service_role;

-- every field that would write is `skipped`, the others `none` (021398's busy-record answer, shared)
create or replace function app.signer_fields_skipped(p_fields jsonb, p_values jsonb) returns jsonb
language sql immutable
set search_path = ''
as $$
  select coalesce(jsonb_object_agg(f.e ->> 'key',
           case when f.e ->> 'target' is null or p_values -> (f.e ->> 'key') is null
                     or jsonb_typeof(p_values -> (f.e ->> 'key')) = 'null'
                     or (f.e ->> 'kind' = 'checkbox' and (p_values -> (f.e ->> 'key')) is distinct from 'true'::jsonb) then 'none'
                else 'skipped' end), '{}'::jsonb)
    from jsonb_array_elements(case when jsonb_typeof(p_fields) = 'array' then p_fields else '[]'::jsonb end) f(e)
$$;
revoke all on function app.signer_fields_skipped(jsonb, jsonb) from public, anon, authenticated, service_role;

-- ----------------------------------------------------------------------------
-- The dispatcher (same signature as 021398's, so both signing paths keep their bodies): the document's own record, then
-- on a deal the deal's contact ((537) ב), each in its own exception block
-- ----------------------------------------------------------------------------
create or replace function app.signature_fields_write(p_doc public.signature_documents, p_values jsonb) returns jsonb
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_type text := app.signature_record_type(p_doc);
  v_all jsonb := case when jsonb_typeof(p_doc.signer_fields) = 'array' then p_doc.signer_fields else '[]'::jsonb end;
  v_own jsonb;
  v_contact_fields jsonb := '[]'::jsonb;
  v_contact uuid;
  v_out jsonb;
begin
  if v_type = 'deal' then
    select coalesce(jsonb_agg(f.e order by f.o), '[]'::jsonb) into v_own
      from jsonb_array_elements(v_all) with ordinality f(e, o)
     where coalesce(f.e ->> 'target', '') not like 'contact:%';
    -- the contact's fields with the target on the contact (the prefix taken off)
    select coalesce(jsonb_agg(jsonb_set(f.e, '{target}', to_jsonb(substr(f.e ->> 'target', 9))) order by f.o), '[]'::jsonb) into v_contact_fields
      from jsonb_array_elements(v_all) with ordinality f(e, o)
     where coalesce(f.e ->> 'target', '') like 'contact:%';
  else
    v_own := v_all;
  end if;
  v_out := app.signature_fields_write_to(p_doc, v_type, app.signature_record_id(p_doc), v_own, p_values);
  if jsonb_array_length(v_contact_fields) > 0 then
    select d.contact_id into v_contact from public.deals d where d.organization_id = p_doc.organization_id and d.id = p_doc.deal_id;
    -- the deal's contact; in person only one the rep reads (the customer's own link has no session)
    if v_contact is not null and (auth.uid() is null or app.document_caller_reads(p_doc.organization_id, 'contact', v_contact)) then
      v_out := v_out || app.signature_fields_write_to(p_doc, 'contact', v_contact, v_contact_fields, p_values);
    else
      v_out := v_out || app.signer_fields_skipped(v_contact_fields, p_values);
    end if;
  end if;
  return v_out;
end;
$$;
revoke all on function app.signature_fields_write(public.signature_documents, jsonb) from public, anon, authenticated, service_role;

-- ----------------------------------------------------------------------------
-- (539) ב: the audit entry of the write back names the document, and the rep who typed the values in person
-- ----------------------------------------------------------------------------
create or replace function app.audit_log_signer_fields() returns trigger
language plpgsql security definer
set search_path = ''
as $$
declare
  v_pointer text := nullif(current_setting('app.signer_fields_doc', true), '');
  v_doc public.signature_documents;
  v_sig public.signature_signatures;
  v_contact uuid;
begin
  if v_pointer is null or new.action <> 'update' or new.actor_id is not null
     or v_pointer !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then
    return new;
  end if;
  select * into v_doc from public.signature_documents d
   where d.organization_id = new.organization_id and d.id = v_pointer::uuid and d.status = 'signed';
  if not found then
    return new;
  end if;
  -- signed in this very transaction (the setting alone is never trusted)
  select * into v_sig from public.signature_signatures s
   where s.organization_id = v_doc.organization_id and s.document_id = v_doc.id and s.signed_at = now();
  if not found then
    return new;
  end if;
  if v_doc.deal_id is not null then
    select d.contact_id into v_contact from public.deals d where d.organization_id = v_doc.organization_id and d.id = v_doc.deal_id;
  end if;
  if not ((new.entity_type = case app.signature_record_type(v_doc) when 'lead' then 'leads' when 'contact' then 'contacts'
                                                                    when 'company' then 'companies' when 'deal' then 'deals' end
           and new.entity_id = app.signature_record_id(v_doc))
          or (v_contact is not null and new.entity_type = 'contacts' and new.entity_id = v_contact)) then
    return new;
  end if;
  if coalesce(v_sig.in_person, false) and v_sig.in_person_by is not null then
    new.actor_id := v_sig.in_person_by;
  end if;
  new.changes := coalesce(new.changes, '{}'::jsonb) || jsonb_build_object('signer_fields', jsonb_build_object(
    'document_id', v_doc.id, 'customer_signed', true, 'in_person', coalesce(v_sig.in_person, false)));
  return new;
end;
$$;
revoke all on function app.audit_log_signer_fields() from public, anon, authenticated, service_role;

create or replace trigger audit_log_signer_fields before insert on public.audit_log
  for each row execute function app.audit_log_signer_fields();

-- ----------------------------------------------------------------------------
-- (536) א: the kept entry is the server's (021212's guard plus the kind)
-- ----------------------------------------------------------------------------
create or replace function app.activities_signature_entry_guard() returns trigger
language plpgsql security invoker
set search_path = ''
as $$
begin
  if current_user <> 'authenticated' then
    if tg_op = 'DELETE' then
      return old;
    end if;
    return new;
  end if;
  if tg_op in ('UPDATE', 'DELETE') and coalesce(old.metadata ->> 'kind', '') in ('signature_sent', 'signature_signed', 'signature_cancelled',
                                                                                   -- SGN-05 (536) א
                                                                                   'signature_fields_kept') then
    raise exception 'a document for signature on the timeline is history' using errcode = '42501', hint = 'activity:signature_entry';
  end if;
  if tg_op in ('INSERT', 'UPDATE') and coalesce(new.metadata ->> 'kind', '') in ('signature_sent', 'signature_signed', 'signature_cancelled',
                                                                                   -- SGN-05 (536) א
                                                                                   'signature_fields_kept') then
    raise exception 'only the server writes a document for signature entry' using errcode = '42501', hint = 'activity:signature_entry';
  end if;
  if tg_op = 'DELETE' then
    return old;
  end if;
  return new;
end;
$$;
revoke all on function app.activities_signature_entry_guard() from public, anon, authenticated, service_role;

-- ----------------------------------------------------------------------------
-- (538) ב: the sender, and owners and admins, read the values on the record's card
-- ----------------------------------------------------------------------------
create or replace function app.signature_signer_values_of(p_org uuid, p_docs uuid[]) returns jsonb
language plpgsql stable security definer
set search_path = ''
as $$
begin
  if auth.uid() is null or p_org is null or p_docs is null or cardinality(p_docs) > 50 or app.membership_role(p_org) is null then
    return '{}'::jsonb;
  end if;
  return coalesce((
    select jsonb_object_agg(d.id, (
             select coalesce(jsonb_agg(jsonb_build_object(
                      'key', f.e ->> 'key',
                      'label', f.e ->> 'label',
                      'value', app.signer_field_text(f.e ->> 'kind', s.field_values -> (f.e ->> 'key')),
                      'outcome', coalesce(s.field_outcomes ->> (f.e ->> 'key'), 'none')) order by f.o), '[]'::jsonb)
               from jsonb_array_elements(d.signer_fields) with ordinality f(e, o)))
      from public.signature_documents d
      join public.signature_signatures s on s.organization_id = d.organization_id and s.document_id = d.id
     where d.organization_id = p_org and d.id = any (p_docs)
       and d.status = 'signed' and d.erased_at is null
       and s.erased_at is null and s.fields_erased_at is null
       and jsonb_typeof(d.signer_fields) = 'array' and jsonb_array_length(d.signer_fields) > 0
       and (d.sent_by = auth.uid() or app.is_admin(p_org))), '{}'::jsonb);
end;
$$;
-- granted to authenticated for public.signature_signer_values only (schema app is not in the API)
revoke all on function app.signature_signer_values_of(uuid, uuid[]) from public, anon, authenticated, service_role;
grant execute on function app.signature_signer_values_of(uuid, uuid[]) to authenticated;

-- invoker: only documents the caller reads under RLS reach the definer (at most 50)
create or replace function public.signature_signer_values(p_org uuid, p_docs uuid[]) returns jsonb
language sql stable
set search_path = ''
as $$
  select app.signature_signer_values_of(p_org, array(
    select d.id from public.signature_documents d
     where d.organization_id = p_org and d.id = any (coalesce(p_docs, '{}'::uuid[]))
     order by d.id
     limit 50))
$$;
revoke all on function public.signature_signer_values(uuid, uuid[]) from public, anon, authenticated, service_role;
grant execute on function public.signature_signer_values(uuid, uuid[]) to authenticated;
