-- DOC-06 / DOC-09 / DOC-11, owner (477) ג, 24 November 2026: Morning keeps no field that is not printed, so nothing of our
-- request goes on the document any more (no remarks, no reference). Our request row is kept before the call and the provider's
-- document id when it answers; a request with no provider id (a crash, a timeout, a late request) is looked up at Morning by
-- customer, the document's date, type and total with VAT, and a document is answered only when exactly ONE matches exactly
-- (that day, exact in agorot, the customer proven ours) and it is not already recorded here (morning.ts). The lead's rules (DECISIONS.md, "הרצה שנייה של בדיקת
-- Morning"): two or more, or a search cut short = "check at the provider", never a guess and never a new issue.
-- * app.invoice_request_customer_ref(req) (no grants): the request's customer as our ref ('contact:<id>' / 'company:<id>'):
--   the stored customer's external_ref, or for a credit its original document's contact, else company; null once erased.
-- * app.invoice_kept_client_id(org, provider, ref) (no grants): the provider's customer id kept for that ref (DOC-13), or null.
-- * app.invoice_issue_match_of(req) (no grants): {type, date, total_agorot, customer_ref, kept_client_id (not for a credit: the
--   adapter reads the original's client), original_provider_document_id (credits), recorded_ids}: the provider document ids
--   other issue requests of the business hold (business-wide, whatever the customer), of that provider and type, dated the
--   day ± 1 (delta review M-1; at most 2,000). Ids only. A document the PULL recorded or keeps in the inbox is NOT listed
--   (delta review H-1 (b)): Morning does not echo our accountingKey, so the pull may have recorded our own lost document on
--   some contact; the worker judges it like any other (an unproven one is "check at the provider"), never as "someone
--   else's". No person writes a provider id; pulled/imported documents carry one and are deliberately not
--   listed (invoice_issue_record's documents are listed through their request, which keeps the id).
-- * public.invoice_issue_claim (021360's body; pinned in test 381): the late answer and the last answer add `match`. Nothing
--   else changed.
-- * app.invoice_document_awaited(org, provider, doc) (no grants): a request of this business and provider with no provider id
--   and no document, pending or in the late state (closed / stale), whose job was claimed at least once (attempts >= 1: only a
--   tried request can be at Morning; review M4) and can still run, of the document's type, dated the SAME day (re-review: a neighbouring day is
--   "near" for the worker, and the pull reads it again later, below), whose
--   total is within 0..100 agorot of the document's (Morning may round differently; review H1, the worker's
--   MATCH_NEAR_AGOROT), WHATEVER the document's customer (delta review H-1 (a): Morning does not echo our accountingKey, so a
--   document of ours may name a client we never learnt), unless its accountingKey proves ANOTHER live-or-binned customer of
--   this business (app.invoice_ref_customer_exists).
-- * app.invoice_document_take (021376's body; pinned in test 397): such a document answers 'issued_here' (left to invoice.issue,
--   one request or several) before the number check. The old ref guards stay, so documents already issued with a reference are
--   still recognized.
-- * app.queue_invoice_document_pulls (021355's body; pinned in test 397): the periodic pull starts 2 days before the last done
--   pull's last day (was 1), so a document held back while its request was live is read again by later pulls and recorded
--   (or kept to assign) once the request has ended. Nothing else changed.
-- Lead's choices (24 November 2026, kept after review):
-- * A document the pull recorded can still be matched by the worker; the record then fails (cannot_record, the people are
--   told), never a second issue.
-- * A "live" request for the pull is one invoice.issue may still record: its job can still run. A request ended
--   unrecorded / check_provider holds nothing, so the pull may record its document (the people were told to check it).
-- * The worker (not this file): a first try looks nothing up; on a retry it reads the day ± 1, never narrowed by client, and
--   answers only a proven-customer exact match on the day; anything of the same type, not recorded, within 0..100 agorot whose
--   customer is not proven or that sits on a next day is "check at the provider" (lookup_incomplete), never "not found".
-- * Accepted (review M3): two of our requests matching one document clash at the record; the loser ends unrecorded /
--   check_provider, never a second issue.
-- Safe to run twice.

create or replace function app.invoice_request_customer_ref(p_req app.invoice_issue_requests) returns text
language plpgsql stable security definer
set search_path = ''
as $$
declare
  v_ref text;
  v_contact uuid;
  v_company uuid;
begin
  if p_req.customer_erased_at is not null then
    return null;
  end if;
  if p_req.payload ->> 'doc_type' = 'credit_invoice' then
    select d.contact_id, d.company_id into v_contact, v_company from public.accounting_documents d
     where d.organization_id = p_req.organization_id and d.id::text = p_req.payload ->> 'original_document_id';
    return case when v_contact is not null then 'contact:' || v_contact::text
                when v_company is not null then 'company:' || v_company::text end;
  end if;
  v_ref := lower(p_req.payload -> 'customer' ->> 'external_ref');
  if v_ref ~ '^(contact|company):[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then
    return v_ref;
  end if;
  return null;
end;
$$;
revoke all on function app.invoice_request_customer_ref(app.invoice_issue_requests) from public, anon, authenticated, service_role;

create or replace function app.invoice_kept_client_id(p_org uuid, p_provider text, p_ref text) returns text
language plpgsql stable security definer
set search_path = ''
as $$
declare
  v_id text;
begin
  if p_ref is null or p_ref !~ '^(contact|company):[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then
    return null;
  end if;
  if split_part(p_ref, ':', 1) = 'contact' then
    select c.provider_customer_id into v_id from app.invoice_provider_customers c
     where c.organization_id = p_org and c.provider = p_provider and c.contact_id = split_part(p_ref, ':', 2)::uuid;
  else
    select c.provider_customer_id into v_id from app.invoice_provider_customers c
     where c.organization_id = p_org and c.provider = p_provider and c.company_id = split_part(p_ref, ':', 2)::uuid;
  end if;
  return v_id;
end;
$$;
revoke all on function app.invoice_kept_client_id(uuid, text, text) from public, anon, authenticated, service_role;

create or replace function app.invoice_issue_match_of(p_req app.invoice_issue_requests) returns jsonb
language plpgsql stable security definer
set search_path = ''
as $$
declare
  v_type text := p_req.payload ->> 'doc_type';
  v_date date;
  v_total bigint;
  v_ref text;
  v_ids jsonb;
begin
  begin
    v_date := (p_req.payload ->> 'doc_date')::date;
    v_total := (p_req.payload -> 'totals' ->> 'total_agorot')::bigint;
  exception when others then
    return null;
  end;
  if v_type is null or v_date is null or v_total is null then
    return null;
  end if;
  v_ref := app.invoice_request_customer_ref(p_req);
  -- delta review H-1 (b), M-1: only the provider ids other issue requests hold, business-wide, the day ± 1
  select coalesce(jsonb_agg(x.id order by x.id), '[]'::jsonb) into v_ids
    from (select distinct r.provider_document_id as id from app.invoice_issue_requests r
           where r.organization_id = p_req.organization_id and r.provider = p_req.provider and r.id <> p_req.id
             and r.provider_document_id is not null and r.payload ->> 'doc_type' = v_type
             and r.payload ->> 'doc_date' in ((v_date - 1)::text, v_date::text, (v_date + 1)::text)
           order by 1
           limit 2000) x;
  return jsonb_build_object(
    'type', v_type, 'date', v_date, 'total_agorot', v_total, 'customer_ref', v_ref,
    'kept_client_id', case when v_type <> 'credit_invoice' then app.invoice_kept_client_id(p_req.organization_id, p_req.provider, v_ref) end,
    'original_provider_document_id', case when v_type = 'credit_invoice' then p_req.payload ->> 'original_provider_document_id' end,
    'recorded_ids', v_ids);
end;
$$;
revoke all on function app.invoice_issue_match_of(app.invoice_issue_requests) from public, anon, authenticated, service_role;

-- Whether a ref ('contact:<id>' / 'company:<id>') names a customer of this business (in the bin or not)
create or replace function app.invoice_ref_customer_exists(p_org uuid, p_ref text) returns boolean
language plpgsql stable security definer
set search_path = ''
as $$
begin
  if p_ref is null or lower(p_ref) !~ '^(contact|company):[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then
    return false;
  end if;
  if split_part(lower(p_ref), ':', 1) = 'contact' then
    return exists (select 1 from public.contacts c where c.organization_id = p_org and c.id = split_part(lower(p_ref), ':', 2)::uuid);
  end if;
  return exists (select 1 from public.companies c where c.organization_id = p_org and c.id = split_part(lower(p_ref), ':', 2)::uuid);
end;
$$;
revoke all on function app.invoice_ref_customer_exists(uuid, text) from public, anon, authenticated, service_role;

create or replace function app.invoice_document_awaited(p_org uuid, p_provider text, p_doc jsonb) returns boolean
language plpgsql stable security definer
set search_path = ''
as $$
declare
  v_ref text := lower(p_doc ->> 'customer_ref');
  v_other boolean;
  v_date date;
  v_total numeric;
  v_req app.invoice_issue_requests;
  v_req_date date;
  v_req_total numeric;
begin
  begin
    v_date := (p_doc ->> 'date')::date;
    v_total := (p_doc ->> 'total_agorot')::numeric;
  exception when others then
    return false;
  end;
  if v_date is null or v_total is null then
    return false;
  end if;
  v_other := app.invoice_ref_customer_exists(p_org, v_ref);
  for v_req in
    select r.* from app.invoice_issue_requests r
     where r.organization_id = p_org and r.provider = p_provider
       and r.provider_document_id is null and r.document_id is null and r.customer_erased_at is null
       and (r.status = 'pending' or (r.status in ('unrecorded', 'stale') and r.error_code in ('closed', 'stale')))
       and r.payload ->> 'doc_type' = p_doc ->> 'type'
       and exists (select 1 from app.jobs j
                    where j.id = r.job_id
                      and j.attempts >= 1
                      and (j.status in ('queued', 'running') or (j.status = 'failed' and j.attempts < app.job_max_attempts())))
  loop
    begin
      v_req_date := (v_req.payload ->> 'doc_date')::date;
      v_req_total := (v_req.payload -> 'totals' ->> 'total_agorot')::numeric;
    exception when others then
      continue;
    end;
    if v_req_date is null or v_req_total is null or v_req_date <> v_date or abs(v_req_total - v_total) > 100 then
      continue;
    end if;
    -- held back whatever its customer, unless its accountingKey proves another customer of this business
    if v_other and v_ref is distinct from app.invoice_request_customer_ref(v_req) then
      continue;
    end if;
    return true;
  end loop;
  return false;
end;
$$;
revoke all on function app.invoice_document_awaited(uuid, text, jsonb) from public, anon, authenticated, service_role;

-- ----------------------------------------------------------------------------
-- The worker's claim: 021360's body plus `match` in the late and the last answers
-- ----------------------------------------------------------------------------
create or replace function public.invoice_issue_claim(p_job uuid, p_lease uuid) returns jsonb
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_job app.jobs;
  v_req app.invoice_issue_requests;
  v_code text;
  v_late boolean;
begin
  select * into v_job from app.jobs j where j.id = p_job for update;
  if v_job.id is null or v_job.kind <> 'invoice.issue' or v_job.status <> 'running' or v_job.lease_id is distinct from p_lease
     or v_job.locked_until is null or v_job.locked_until < now() then
    return jsonb_build_object('refused', 'stale');
  end if;
  if not app.job_payload_ok('invoice.issue', v_job.payload) then
    return jsonb_build_object('refused', 'invalid');
  end if;
  select * into v_req from app.invoice_issue_requests r
   where r.organization_id = v_job.organization_id and r.id = (v_job.payload ->> 'request_id')::uuid and r.job_id = v_job.id
   for update;
  if v_req.id is null then
    return jsonb_build_object('refused', 'invalid');
  end if;
  v_late := v_req.status in ('unrecorded', 'stale') and v_req.error_code in ('closed', 'stale')
            and v_req.provider_document_id is null and v_req.document_id is null and v_job.attempts > 1;
  if v_req.status <> 'pending' and not v_late then
    -- DOC-14: closed or marked stale before its first try: never sent to the provider (a credit stops reserving)
    if v_req.status in ('unrecorded', 'stale') and v_req.error_code in ('closed', 'stale') and v_job.attempts <= 1
       and v_req.provider_document_id is null and v_req.document_id is null and v_req.provider_absent_at is null then
      update app.invoice_issue_requests r set provider_absent_at = now() where r.id = v_req.id;
    end if;
    return jsonb_build_object('refused', 'finished', 'status', v_req.status);
  end if;
  if v_late then
    -- the worker only LOOKS UP what an earlier try may have issued with this key (never issues); nothing is looked up
    -- while the business could not record it anyway
    v_code := case
      when v_req.customer_erased_at is not null then 'customer_erased'
      when not app.invoice_provider_usable(v_req.provider) then 'invoice:provider'
      when app.invoice_provider_of(v_req.organization_id) is distinct from v_req.provider then 'invoice:not_connected'
      when not app.org_writable(v_req.organization_id) then 'org_not_writable'
      when not app.org_has_feature(v_req.organization_id, 'documents') then 'feature:documents'
    end;
    if v_code is not null then
      -- the lookup cannot be made: an earlier try may have issued it, so the people are told to check at the provider (the
      -- request leaves the late state, final, and is listed until someone closes it)
      update app.invoice_issue_requests r set status = 'unrecorded', error_code = 'check_provider', finished_at = now()
       where r.id = v_req.id;
      perform app.invoice_issue_late_notice(v_req, null, 'check_provider');
      return jsonb_build_object('refused', v_code);
    end if;
    -- RVW-123: the lookup needs the request's id (the provider's idempotency key) and the provider only, never the stored
    -- request with its customer block and lines; DOC-06: and the business's key for a provider that needs one
    -- review H1: and the document's date, so the lookup searches that day only (never anything of the customer)
    -- owner (477) ג, 021377: no reference is printed on the document any more, so the lookup matches by customer, date, type
    -- and amount (`match`: ids, codes and amounts only, never the customer block)
    return jsonb_build_object('request_id', v_req.id, 'provider', v_req.provider, 'late', true,
                              'doc_date', v_req.payload ->> 'doc_date', 'match', app.invoice_issue_match_of(v_req))
           || app.invoice_provider_credentials(v_req.organization_id, v_req.provider);
  end if;
  -- delta review M-c: the named payments' locks (after the job and request rows this path holds), in id order
  perform app.invoice_payment_locks(v_req.organization_id, v_req.payload -> 'payment_ids');
  v_code := case
    when v_req.customer_erased_at is not null then 'customer_erased'
    when not exists (select 1 from public.memberships m
                      where m.organization_id = v_req.organization_id and m.user_id = v_req.requested_by and m.status = 'active')
      then 'requester_gone'
    -- an order cancelled after begin is billed by nothing (the rule of app.invoice_source)
    when v_req.source ->> 'order_id' is not null
         and exists (select 1 from public.orders o
                      where o.organization_id = v_req.organization_id and o.id = (v_req.source ->> 'order_id')::uuid
                        and o.status = 'cancelled') then 'invoice:order_cancelled'
    -- DOC-14: a credit goes against its original only while that is still active and the provider's own document
    when v_req.payload ->> 'doc_type' = 'credit_invoice'
         and not exists (select 1 from public.accounting_documents d
                          where d.organization_id = v_req.organization_id
                            and d.id::text = v_req.payload ->> 'original_document_id'
                            and d.status = 'active' and d.doc_type in ('tax_invoice', 'tax_invoice_receipt')
                            and d.provider = v_req.provider
                            and d.provider_document_id = v_req.payload ->> 'original_provider_document_id')
      then 'invoice_credit:original'
    -- owner (478) ב: the payments a receipt names still cover it (none cancelled, failed or refunded since begin)
    when jsonb_typeof(v_req.payload -> 'payment_ids') = 'array' and not app.invoice_issue_payments_cover(v_req)
      then 'invoice:payment_changed'
    when not app.invoice_provider_usable(v_req.provider) then 'invoice:provider'
    when app.invoice_provider_of(v_req.organization_id) is distinct from v_req.provider then 'invoice:not_connected'
    when not app.org_writable(v_req.organization_id) then 'org_not_writable'
    when not app.org_has_feature(v_req.organization_id, 'documents') then 'feature:documents'
  end;
  if v_code is not null then
    -- the first try cannot have reached the provider; a later one may have
    update app.invoice_issue_requests r
       set status = case when v_job.attempts > 1 then 'unrecorded' else 'failed' end, error_code = v_code, finished_at = now()
     where r.id = v_req.id;
    if v_job.attempts > 1 then
      perform app.invoice_issue_late_notice(v_req, null, 'check_provider');
    end if;
    return jsonb_build_object('refused', v_code);
  end if;
  -- DOC-13: the provider's customer id kept for this customer, and whether the details it was made with are the ones sent now
  return jsonb_build_object('request_id', v_req.id, 'provider', v_req.provider, 'request', v_req.payload,
                            'provider_customer', app.invoice_provider_customer_of(v_req),
                            -- owner (410) ב: the products the lines name, our details, and the provider's kept ids
                            'provider_products', app.invoice_provider_products_of(v_req),
                            -- owner (478) ב: the payments a receipt or an invoice-receipt names, read again now
                            'payments', app.invoice_issue_payments_of(v_req),
                            -- owner (477) ג, 021377: what an earlier try's document looks like, and the ids already recorded
                            'match', app.invoice_issue_match_of(v_req))
         -- DOC-06: the business's key for a provider that needs one (INT-02 envelope only)
         || app.invoice_provider_credentials(v_req.organization_id, v_req.provider);
end;
$$;
revoke all on function public.invoice_issue_claim(uuid, uuid) from public, anon, authenticated;
grant execute on function public.invoice_issue_claim(uuid, uuid) to service_role;

-- ----------------------------------------------------------------------------
-- The pull: 021376's body plus the awaited request
-- ----------------------------------------------------------------------------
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
  -- owner (477) ג, 021377: no reference is printed any more; a document that matches an issue request of ours that is not
  -- recorded yet and may still be (same type and day, a total within 100 agorot, unless its accountingKey proves another
  -- customer) is left to invoice.issue, one request or several
  if app.invoice_document_awaited(p_org, p_provider, v_doc) then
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

-- ----------------------------------------------------------------------------
-- The periodic pull: 021355's body, starting 2 days before the last done pull's last day
-- ----------------------------------------------------------------------------
create or replace function app.queue_invoice_document_pulls(p_limit integer default 200) returns integer
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_row record;
  v_pull uuid;
  v_job uuid;
  v_queued integer := 0;
  v_connected date;
begin
  -- owner (474) ג: the 30-day reminder of the documents that still wait (the details are kept until handled)
  for v_row in
    select distinct i.organization_id from public.invoice_document_inbox i
     where i.status = 'open'
       and not exists (select 1 from app.invoice_inbox_reminders r
                        where r.organization_id = i.organization_id and r.sent_at >= now() - interval '30 days')
     limit 500
  loop
    perform app.invoice_document_inbox_remind(v_row.organization_id);
  end loop;
  -- no worker pulls yet: queue nothing (a job nobody claims would only wait)
  if not exists (select 1 from app.job_kind_seen s
                  where s.kind = 'documents.pull' and s.last_claimed_at > now() - interval '1 day') then
    return 0;
  end if;
  if not pg_try_advisory_xact_lock(hashtextextended('invoice_document_pull_queue', 0)) then
    return 0;
  end if;
  -- the pulls and imports that stopped at a run's page limit continue from their cursor; a paused one (review item 3) once
  -- the "to assign" list holds fewer than 1,900 open rows
  for v_row in
    select p.id, p.organization_id, p.kind from app.invoice_document_pulls p
     where p.status = 'open' and p.job_id is null
       and (p.paused_at is null
            -- delta review: a margin below the 2,000 cap, so a resume does not pause again at once
            or (select count(*) from public.invoice_document_inbox i
                 where i.organization_id = p.organization_id and i.status = 'open') < 1900)
     order by p.progress_at
     limit greatest(coalesce(p_limit, 200), 0)
     for update skip locked
  loop
    v_job := app.enqueue_job(v_row.organization_id, case v_row.kind when 'import' then 'documents.import' else 'documents.pull' end,
                             jsonb_build_object('pull_id', v_row.id));
    update app.invoice_document_pulls p set job_id = v_job, run_pages = 0, paused_at = null, progress_at = now() where p.id = v_row.id;
    v_queued := v_queued + 1;
  end loop;
  for v_row in
    select s.organization_id, s.provider, s.connected_at, app.intake_zone(o.timezone) as zone,
           (select max(p.to_date) from app.invoice_document_pulls p
             where p.organization_id = s.organization_id and p.kind = 'pull' and p.provider = s.provider and p.status = 'done') as last_to,
           (select max(p.created_at) from app.invoice_document_pulls p
             where p.organization_id = s.organization_id and p.kind = 'pull') as last_at
      from public.invoice_provider_settings s
      join public.organizations o on o.id = s.organization_id
     where s.status = 'connected'
       and not exists (select 1 from app.invoice_document_pulls p
                        where p.organization_id = s.organization_id and p.kind = 'pull' and p.status = 'open')
     order by s.organization_id
  loop
    exit when v_queued >= greatest(coalesce(p_limit, 200), 0);
    continue when v_row.last_at is not null and v_row.last_at > now() - interval '55 minutes';
    continue when not app.invoice_provider_usable(v_row.provider) or not app.org_writable(v_row.organization_id)
                  or not app.org_has_feature(v_row.organization_id, 'documents');
    v_connected := (v_row.connected_at at time zone coalesce(v_row.zone, 'Asia/Jerusalem'))::date;
    begin
      insert into app.invoice_document_pulls (organization_id, kind, provider, from_date, to_date)
      values (v_row.organization_id, 'pull', v_row.provider,
              -- two days before the last done pull's last day (an overlap; 021377: a document held back while its issue
              -- request was live is read again), never before the connection's day; the first pull
              -- of a connection from the connection's day (delta review: the day after the history import's last one, so
              -- nothing is missed however late it runs; history before it comes only through DOC-12's import)
              least(greatest(coalesce(v_row.last_to - 2, v_connected), v_connected),
                    (now() at time zone coalesce(v_row.zone, 'Asia/Jerusalem'))::date),
              (now() at time zone coalesce(v_row.zone, 'Asia/Jerusalem'))::date)
      returning id into v_pull;
      v_job := app.enqueue_job(v_row.organization_id, 'documents.pull', jsonb_build_object('pull_id', v_pull));
      update app.invoice_document_pulls p set job_id = v_job where p.id = v_pull;
      v_queued := v_queued + 1;
    exception when unique_violation then
      null;
    end;
  end loop;
  return v_queued;
end;
$$;
revoke all on function app.queue_invoice_document_pulls(integer) from public, anon, authenticated, service_role;
