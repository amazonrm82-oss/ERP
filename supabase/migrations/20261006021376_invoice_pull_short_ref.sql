-- DOC-11 / DOC-06, owner (477), 24 November 2026: Morning documents now print a short neutral reference, "אסמכתא: <ref>",
-- ref = the first 10 hex characters of the request id, upper case, no dashes (morning-api.ts REQUEST_REF_FORM). The adapter
-- hands the pull that ref (requestRefOf), so the pull's guard against recording a document this system asked for
-- (021355's `request_ref = r.id::text`) would miss it and reopen the documented race with invoice.issue.
-- * app.invoice_request_ref_kind(ref) (immutable, no grants) = requestRefKind() in morning-api.ts, both checked against
--   tests/unit/fixtures/request-ref-kinds.json: 'exact' for a full lower-case request id (the old "Mexuz: <uuid>" form),
--   'short' for exactly 10 upper-case hex characters, else null.
-- * app.invoice_document_take (021355's body; pinned in test 397): a short ref that is the prefix of one or more of this
--   business's issue requests answers 'issued_here' (one = that request's document; two or more = a shared prefix, left to
--   the issue path, never recorded under a guess); an unknown short ref goes on to the normal match. The full-id guard is
--   unchanged but for reading only an 'exact' ref.
-- Safe to run twice.

create or replace function app.invoice_request_ref_kind(p_ref text) returns text
language sql immutable
set search_path = ''
as $$
  select case
    when p_ref ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then 'exact'
    when p_ref ~ '^[0-9A-F]{10}$' then 'short'
  end
$$;
revoke all on function app.invoice_request_ref_kind(text) from public, anon, authenticated, service_role;

create or replace function app.invoice_document_take(p_org uuid, p_provider text, p_pull uuid, p_raw jsonb, p_by uuid,
                                                     p_imported_until date)
returns text
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_doc jsonb := app.invoice_document_shape(p_raw);
  v_customer text;
  v_constraint text;
begin
  if v_doc is null then
    return 'invalid';
  end if;
  perform app.invoice_document_lock(p_org, p_provider, v_doc ->> 'provider_document_id');
  if exists (select 1 from public.accounting_documents d
              where d.organization_id = p_org and d.provider = p_provider and d.provider_document_id = v_doc ->> 'provider_document_id')
     or exists (select 1 from public.invoice_document_inbox i
                 where i.organization_id = p_org and i.provider = p_provider and i.provider_document_id = v_doc ->> 'provider_document_id') then
    return 'known';
  end if;
  -- a document this system asked for: invoice.issue records it (or tells the people to check at the provider)
  if exists (select 1 from app.invoice_issue_requests r
              where r.organization_id = p_org
                and (r.provider_document_id = v_doc ->> 'provider_document_id'
                     or (app.invoice_request_ref_kind(v_doc ->> 'request_ref') = 'exact' and r.id::text = v_doc ->> 'request_ref'))) then
    return 'issued_here';
  end if;
  -- owner (477), 021376: the short reference "אסמכתא: <10 hex>" names one of this business's requests when exactly one id
  -- starts with it; two or more is a shared prefix: the document is left to the issue path as well, never recorded on a guess
  if app.invoice_request_ref_kind(v_doc ->> 'request_ref') = 'short'
     and exists (select 1 from app.invoice_issue_requests r
                  where r.organization_id = p_org
                    and upper(left(replace(r.id::text, '-', ''), 10)) = v_doc ->> 'request_ref') then
    return 'issued_here';
  end if;
  -- the same type and number recorded by hand already (DOC-01): never a second copy
  if exists (select 1 from public.accounting_documents d
              where d.organization_id = p_org and d.doc_type = v_doc ->> 'type' and d.number = v_doc ->> 'number') then
    return 'number_taken';
  end if;
  v_customer := app.invoice_document_match(p_org, p_provider, v_doc);
  if v_customer is not null then
    begin
      perform app.invoice_document_insert(p_org, p_provider, v_doc, v_customer, p_by,
                                          coalesce((v_doc ->> 'date')::date <= p_imported_until, false));
      return 'recorded';
    exception
      when deadlock_detected or serialization_failure then raise;
      when unique_violation then
        -- someone recorded it (or its type and number) meanwhile: never a second copy, never an inbox row
        get stacked diagnostics v_constraint = constraint_name;
        return case when v_constraint = 'accounting_documents_number_once' then 'number_taken' else 'known' end;
      when others then
        -- the customer's document refused (a rule of DOC-01/02): the person assigns it instead
        null;
    end;
  end if;
  if (select count(*) from public.invoice_document_inbox i where i.organization_id = p_org and i.status = 'open') >= 2000 then
    return 'inbox_full';
  end if;
  insert into public.invoice_document_inbox
    (organization_id, provider, provider_document_id, doc_type, number, doc_date, due_date, amount_agorot, net_agorot,
     vat_agorot, vat_rate_bp, allocation_number, customer_name, customer_tax_id, customer_email, customer_phone,
     customer_phone_e164, pull_id)
  values
    (p_org, p_provider, v_doc ->> 'provider_document_id', v_doc ->> 'type', v_doc ->> 'number', (v_doc ->> 'date')::date,
     (v_doc ->> 'due_date')::date, (v_doc ->> 'total_agorot')::bigint, (v_doc ->> 'net_agorot')::bigint,
     (v_doc ->> 'vat_agorot')::bigint, (v_doc ->> 'rate_bp')::integer, v_doc ->> 'allocation_number', v_doc ->> 'name',
     v_doc ->> 'tax_id', v_doc ->> 'email', v_doc ->> 'phone', app.invoice_inbox_phone(v_doc ->> 'phone'), p_pull)
  on conflict (organization_id, provider, provider_document_id) do nothing;
  return case when found then 'to_assign' else 'known' end;
end;
$$;
revoke all on function app.invoice_document_take(uuid, text, uuid, jsonb, uuid, date) from public, anon, authenticated, service_role;
