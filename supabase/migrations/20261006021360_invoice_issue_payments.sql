-- =============================================================================
-- DOC-06 (owner (478) ב, (480) ג, 23 November 2026): the payments a receipt names, and the provider's rounding
-- =============================================================================
-- * Owner (478) ב: a receipt or a tax invoice-receipt names the payments it is for (and, delta review M-c, each payment backs
--   receipts only up to its counted amount: `payment_uses`, app.invoice_payment_backed, hint invoice:payment_used). `p_doc.payment_ids` (1..20 ids) is judged
--   by app.invoice_issue_payment_ids inside app.invoice_issue_open: payments of this business, recorded or confirmed, of the
--   same customer as the document (app.money_same_customer_doc, PAY-02's rule), whose counted amounts (public.payment_counted,
--   refunds out) cover the document's total; hints invoice:payment, invoice:payment_amount; Morning needs them for these two
--   types (invoice:payment_required); another type names none. The payload keeps the ids only. The ids are judged by business
--   only, not by the caller's read rights (as the rest of app.invoice_issue_open, accepted because schema app is not in the
--   API). The worker's claim reads them again (app.invoice_issue_payments_of: method, counted amount, date, instalments, and a
--   cheque's number, bank, branch and due date; nothing else) and refuses a request whose payments no longer cover it
--   (invoice:payment_changed). app.invoice_issue_open is 021342's body plus those lines.
-- * Delta review: public.invoice_issue_close (021314's body) refuses a member closing a receipt's request that holds
--   payments as `checked` (owners and admins only, hint invoice_issue:check_admin, as a credit's); an issued request backs
--   its payments only while its document is active.
-- * Owner (480) ג: the worker sends the provider's own totals (`provider_totals`); public.invoice_issue_record records the
--   document with the PROVIDER's amounts when they differ from ours (any difference), keeps our total in server-only
--   accounting_documents.expected_total_agorot, stamps rounding_review_at, and tells the active owners and admins once
--   (app.invoice_rounding_notice, the number only). public.accounting_document_rounding_clear (owners and admins of a
--   writable business with `documents`, audited by the row's audit trigger) clears the mark. The record is 021343's body
--   plus those lines.
-- * The worker's two claims: 021332's and 021355's bodies plus `credentials` (the business's INT-02 envelope, account ref
--   and environment for a provider that needs its own key; left out for the fake), the late answer's `doc_date` (review H1:
--   the lookup searches that day only), and the receipt's `payments`.
-- Every statement is safe to run twice. No drops, no row removal, no escaped code points.

alter table public.accounting_documents add column if not exists expected_total_agorot bigint;
alter table public.accounting_documents add column if not exists rounding_review_at timestamptz;
-- RVW-136: added not valid here, validated in the next file (the add's lock is held to this file's commit)
do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'accounting_documents_expected_total_range'
                   and conrelid = 'public.accounting_documents'::regclass) then
    alter table public.accounting_documents add constraint accounting_documents_expected_total_range
      check (expected_total_agorot is null or expected_total_agorot between 1 and 1000000000000) not valid;
  end if;
end;
$$;
comment on column public.accounting_documents.expected_total_agorot is
  'DOC-06 (owner (480) ג): our computed total when the provider''s differs (server only); the document carries the provider''s.';
comment on column public.accounting_documents.rounding_review_at is
  'DOC-06 (owner (480) ג): marked for a rounding review (server only; cleared by owners and admins).';

-- ----------------------------------------------------------------------------
-- Owner (478) ב: the payments of a receipt
-- ----------------------------------------------------------------------------
-- Delta review M-c (the lead's choice): a payment's counted amount backs receipts and invoice-receipts only up to that
-- amount. A request keeps, beside its `payment_ids`, `payment_uses` {payment id: agorot} (what it takes from each payment,
-- oldest payment first); what a payment already backs is the sum of the uses of the business's OTHER requests that may stand
-- for a document: pending, stale, issued, or unrecorded and not yet checked, and never known absent from the provider
-- (provider_absent_at). A failed request, a checked one, or one known never sent frees its uses. Every judge (begin, the
-- claim) takes one advisory lock per named payment, in id order, BEFORE any other key of its path (begin), or right after
-- the job and request rows it holds (the claim); nothing takes a payment row lock, so CLAUDE.md's punch-card rule (payment
-- rows first, never a key before a payment) is kept.

-- The payments' locks, in id order (ids that are not uuids are left to the judge, which refuses them)
create or replace function app.invoice_payment_locks(p_org uuid, p_ids jsonb) returns void
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_id uuid;
begin
  if p_ids is null or jsonb_typeof(p_ids) <> 'array' or jsonb_array_length(p_ids) > 20 then
    return;
  end if;
  for v_id in
    select distinct x::uuid from jsonb_array_elements_text(p_ids) x
     where x ~ '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$'
     order by 1
  loop
    perform pg_advisory_xact_lock(hashtextextended('invoice_payment:' || p_org::text || ':' || v_id::text, 0));
  end loop;
end;
$$;
revoke all on function app.invoice_payment_locks(uuid, jsonb) from public, anon, authenticated, service_role;

-- What a payment already backs, in the business's other requests that may stand for a document
create or replace function app.invoice_payment_backed(p_org uuid, p_payment uuid, p_except uuid) returns bigint
language sql stable security definer
set search_path = ''
as $$
  select coalesce(sum((r.payload -> 'payment_uses' ->> p_payment::text)::bigint), 0)::bigint
    from app.invoice_issue_requests r
   where r.organization_id = p_org and r.id is distinct from p_except
     and r.payload -> 'payment_uses' ? p_payment::text
     and r.provider_absent_at is null
     and (r.status in ('pending', 'stale')
          or (r.status = 'unrecorded' and r.error_code is distinct from 'checked')
          -- delta review (the lead's choice): an issued one only while its recorded document is still active (a cancelled
          -- receipt frees its payments for a replacement)
          or (r.status = 'issued' and exists (select 1 from public.accounting_documents d
                                               where d.organization_id = r.organization_id and d.id = r.document_id
                                                 and d.status = 'active')));
$$;
revoke all on function app.invoice_payment_backed(uuid, uuid, uuid) from public, anon, authenticated, service_role;

-- The judge: answers {ids, uses} or null (no payments named). The caller holds the payments' locks (app.invoice_payment_locks).
create or replace function app.invoice_issue_payment_ids(p_org uuid, p_source jsonb, p_type text, p_total bigint,
                                                         p_provider text, p_ids jsonb) returns jsonb
language plpgsql stable security definer
set search_path = ''
as $$
declare
  v_ids uuid[] := array[]::uuid[];
  v_item jsonb;
  v_id uuid;
  v_pay public.payments;
  v_left bigint := p_total;
  v_free bigint;
  v_take bigint;
  v_uses jsonb := '{}'::jsonb;
  v_short boolean := false;
begin
  if p_ids is null or jsonb_typeof(p_ids) = 'null' or (jsonb_typeof(p_ids) = 'array' and jsonb_array_length(p_ids) = 0) then
    if p_provider = 'morning' and p_type in ('receipt', 'tax_invoice_receipt') then
      raise exception 'a receipt names the payments it is for' using errcode = 'P0001', hint = 'invoice:payment_required';
    end if;
    return null;
  end if;
  if p_type not in ('receipt', 'tax_invoice_receipt') or jsonb_typeof(p_ids) <> 'array' or jsonb_array_length(p_ids) > 20 then
    raise exception 'payments go on a receipt or an invoice-receipt, 1 to 20' using errcode = 'P0001', hint = 'invoice:payment';
  end if;
  for v_item in select x from jsonb_array_elements(p_ids) x loop
    begin
      v_id := (v_item #>> '{}')::uuid;
    exception when others then
      raise exception 'a payment is an id' using errcode = 'P0001', hint = 'invoice:payment';
    end;
    if v_id is null or v_id = any (v_ids) then
      raise exception 'each payment once' using errcode = 'P0001', hint = 'invoice:payment';
    end if;
    select * into v_pay from public.payments p where p.organization_id = p_org and p.id = v_id;
    if v_pay.id is null or v_pay.status not in ('recorded', 'confirmed')
       or not app.money_same_customer_doc(p_org, (p_source ->> 'deal_id')::uuid, (p_source ->> 'contact_id')::uuid,
                                          (p_source ->> 'company_id')::uuid, v_pay.deal_id, v_pay.contact_id, null) then
      raise exception 'a payment of this customer, recorded or confirmed' using errcode = 'P0001', hint = 'invoice:payment';
    end if;
    v_ids := v_ids || v_id;
  end loop;
  -- oldest payment first, each up to what it does not already back elsewhere
  for v_pay in select p.* from public.payments p where p.organization_id = p_org and p.id = any (v_ids) order by p.paid_on, p.id loop
    v_free := public.payment_counted(v_pay) - app.invoice_payment_backed(p_org, v_pay.id, null);
    if v_free <= 0 then
      raise exception 'a payment already backs other receipts' using errcode = 'P0001', hint = 'invoice:payment_used';
    end if;
    if v_free < public.payment_counted(v_pay) then
      v_short := true;
    end if;
    v_take := least(v_free, greatest(v_left, 0));
    v_uses := v_uses || jsonb_build_object(v_pay.id::text, v_take);
    v_left := v_left - v_take;
  end loop;
  if v_left > 0 and v_short then
    raise exception 'the payments already back other receipts' using errcode = 'P0001', hint = 'invoice:payment_used';
  end if;
  if v_left > 0 then
    raise exception 'the payments do not cover the document' using errcode = 'P0001', hint = 'invoice:payment_amount';
  end if;
  return jsonb_build_object('ids', (select jsonb_agg(x::text order by x) from unnest(v_ids) x), 'uses', v_uses);
end;
$$;
revoke all on function app.invoice_issue_payment_ids(uuid, jsonb, text, bigint, text, jsonb) from public, anon, authenticated, service_role;

-- The request's payments, read again (the claim): only recorded or confirmed ones of the business, each with what THIS
-- request takes from it (its use; a payment it takes nothing from is left out)
create or replace function app.invoice_issue_payments_of(p_req app.invoice_issue_requests) returns jsonb
language sql stable security definer
set search_path = ''
as $$
  select coalesce(jsonb_agg(jsonb_build_object(
           'payment_id', p.id, 'method', p.method,
           'amount_agorot', (p_req.payload -> 'payment_uses' ->> p.id::text)::bigint, 'paid_on', p.paid_on,
           'installments', p.installments, 'cheque_number', p.cheque_number, 'cheque_bank', p.cheque_bank,
           -- owner (482) א: an "other" bank's typed name
           'cheque_bank_name', p.cheque_bank_name,
           'cheque_branch', p.cheque_branch, 'cheque_due_date', p.cheque_due_date) order by p.paid_on, p.id), '[]'::jsonb)
    from public.payments p
   where p.organization_id = p_req.organization_id and p.status in ('recorded', 'confirmed')
     and coalesce((p_req.payload -> 'payment_uses' ->> p.id::text)::bigint, 0) > 0;
$$;
revoke all on function app.invoice_issue_payments_of(app.invoice_issue_requests) from public, anon, authenticated, service_role;

-- Whether every payment the request names is still counted, its use still free of the other requests, and the uses still
-- cover the request's total (the caller holds the payments' locks)
create or replace function app.invoice_issue_payments_cover(p_req app.invoice_issue_requests) returns boolean
language sql stable security definer
set search_path = ''
as $$
  with uses as (
    select u.key::uuid as id, u.value::text::bigint as amount
      from jsonb_each(case when jsonb_typeof(p_req.payload -> 'payment_uses') = 'object' then p_req.payload -> 'payment_uses' else '{}'::jsonb end) u
  ), named as (
    select x from jsonb_array_elements_text(p_req.payload -> 'payment_ids') x
  ), found as (
    select p.id, public.payment_counted(p) as counted from public.payments p
     where p.organization_id = p_req.organization_id and p.status in ('recorded', 'confirmed')
       and p.id::text in (select x from named)
  )
  select (select count(*) from found) = (select count(*) from named)
     and (select count(*) from uses) = (select count(*) from named)
     and not exists (select 1 from uses u join found f on f.id = u.id
                      where f.counted - app.invoice_payment_backed(p_req.organization_id, u.id, p_req.id) < u.amount)
     and coalesce((select sum(amount) from uses), 0) >= coalesce((p_req.payload -> 'totals' ->> 'total_agorot')::bigint, 0);
$$;
revoke all on function app.invoice_issue_payments_cover(app.invoice_issue_requests) from public, anon, authenticated, service_role;

CREATE OR REPLACE FUNCTION app.invoice_issue_open(p_org uuid, p_key uuid, p_source jsonb, p_doc jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_provider text;
  v_known app.invoice_issue_requests;
  v_type text;
  v_today date;
  v_date date;
  v_due date;
  v_gross boolean;
  v_rate integer;
  v_lines jsonb := '[]'::jsonb;
  v_line jsonb;
  v_desc text;
  v_qty numeric;
  v_price numeric;
  v_discount numeric;
  v_exempt boolean;
  v_totals jsonb;
  v_customer jsonb;
  v_payload jsonb;
  v_id uuid;
  v_settings public.invoice_provider_settings;
  v_reuse app.invoice_issue_requests;
  v_product uuid;
  v_payments jsonb;
begin
  perform app.invoice_issuer_check(p_org);
  -- delta review M-c: the named payments' locks first, in id order, before any other key of this path
  perform app.invoice_payment_locks(p_org, p_doc -> 'payment_ids');
  if p_key is null then
    raise exception 'a request needs its key' using errcode = '22023';
  end if;

  -- DOC-09: one request per key; the same key again answers the first request, whatever else was sent
  perform pg_advisory_xact_lock(hashtextextended('invoice_issue:' || p_org::text || ':' || p_key::text, 0));
  select * into v_known from app.invoice_issue_requests r where r.organization_id = p_org and r.idempotency_key = p_key;
  if found then
    if v_known.requested_by is distinct from auth.uid() then
      raise exception 'this request is someone else''s' using errcode = 'P0001', hint = 'invoice:request';
    end if;
    return jsonb_build_object('status', v_known.status, 'request_id', v_known.id, 'provider', v_known.provider,
                              'document_id', v_known.document_id, 'number', v_known.number, 'code', v_known.error_code,
                              'request', v_known.payload);
  end if;

  v_provider := app.invoice_provider_of(p_org);
  if v_provider is null then
    raise exception 'the business has no connected invoice provider' using errcode = 'P0001', hint = 'invoice:not_connected';
  end if;
  if not app.invoice_provider_usable(v_provider) then
    raise exception 'this provider is not offered' using errcode = 'P0001', hint = 'invoice:provider';
  end if;
  select * into v_settings from public.invoice_provider_settings s where s.organization_id = p_org;

  if p_doc is null or jsonb_typeof(p_doc) <> 'object' or jsonb_typeof(p_doc -> 'lines') is distinct from 'array' then
    raise exception 'a document is an object with its lines' using errcode = '22023';
  end if;
  v_type := p_doc ->> 'doc_type';
  if v_type is null or v_type not in ('tax_invoice', 'tax_invoice_receipt', 'receipt', 'proforma') then
    raise exception 'this type is not issued here' using errcode = 'P0001', hint = 'invoice:type';
  end if;
  if v_type in ('tax_invoice', 'tax_invoice_receipt') and app.org_charges_vat(p_org) is false then
    raise exception 'a business that charges no VAT issues no tax invoice' using errcode = 'P0001', hint = 'invoice:type_exempt';
  end if;

  -- a reload: the same person, source and type, with their own request of the last 15 minutes still pending, gets it back
  perform pg_advisory_xact_lock(hashtextextended('invoice_issue_source:' || p_org::text || ':' || auth.uid()::text || ':'
                                                 || coalesce(p_source ->> 'kind', '') || ':' || coalesce(p_source ->> 'id', ''), 0));
  select * into v_reuse from app.invoice_issue_requests r
   where r.organization_id = p_org and r.requested_by = auth.uid() and r.status = 'pending'
     and r.created_at > now() - interval '15 minutes'
     and r.source ->> 'kind' = p_source ->> 'kind' and r.source ->> 'id' = p_source ->> 'id'
     and r.payload ->> 'doc_type' = v_type
   order by r.created_at desc
   limit 1;
  if found then
    return jsonb_build_object('status', 'pending', 'request_id', v_reuse.id, 'provider', v_reuse.provider, 'reused', true,
                              'request', v_reuse.payload);
  end if;
  v_today := (now() at time zone coalesce((select o.timezone from public.organizations o where o.id = p_org), 'Asia/Jerusalem'))::date;
  begin
    v_date := coalesce((p_doc ->> 'doc_date')::date, v_today);
    v_due := (p_doc ->> 'due_date')::date;
  exception when others then
    raise exception 'a date is YYYY-MM-DD' using errcode = 'P0001', hint = 'invoice:date';
  end;
  if v_date > v_today or v_date < v_today - 365 then
    raise exception 'the document''s date is today or up to a year back' using errcode = 'P0001', hint = 'invoice:date';
  end if;
  if v_due is not null and (v_type not in ('tax_invoice', 'proforma') or v_due < v_date or v_due > v_date + 366) then
    raise exception 'a due date belongs on a tax invoice or a proforma, on or after its date' using errcode = 'P0001', hint = 'invoice:due_date';
  end if;
  begin
    v_gross := coalesce((p_doc ->> 'prices_include_vat')::boolean, false);
  exception when others then
    raise exception 'prices include VAT or not' using errcode = 'P0001', hint = 'invoice:lines';
  end;

  if jsonb_array_length(p_doc -> 'lines') = 0 or jsonb_array_length(p_doc -> 'lines') > 200 then
    raise exception 'a document has 1 to 200 lines' using errcode = 'P0001', hint = 'invoice:lines';
  end if;
  for v_line in select x from jsonb_array_elements(p_doc -> 'lines') x loop
    begin
      if jsonb_typeof(v_line) <> 'object' then
        raise exception 'a line is an object';
      end if;
      v_desc := btrim(coalesce(v_line ->> 'description', ''));
      v_qty := (v_line ->> 'quantity')::numeric;
      v_price := (v_line ->> 'unit_price_agorot')::numeric;
      v_discount := coalesce((v_line ->> 'discount_agorot')::numeric, 0);
      v_exempt := coalesce((v_line ->> 'vat_exempt')::boolean, false);
      -- DOC-13 (owner (410) ב): the line's product, when it came from one (a product of this business)
      v_product := nullif(v_line ->> 'product_id', '')::uuid;
    exception when others then
      raise exception 'a line is description, quantity, price' using errcode = 'P0001', hint = 'invoice:lines';
    end;
    if v_desc = '' or char_length(v_desc) > 500 or v_desc ~ '[[:cntrl:]]'
       or v_qty is null or v_qty <= 0 or v_qty > 1000000 or v_qty <> round(v_qty, 3)
       or v_price is null or v_price < 0 or v_price > 1000000000000 or v_price <> trunc(v_price)
       or v_discount < 0 or v_discount <> trunc(v_discount) then
      raise exception 'a line is description, quantity, price' using errcode = 'P0001', hint = 'invoice:lines';
    end if;
    if v_product is not null
       and not exists (select 1 from public.products p where p.organization_id = p_org and p.id = v_product) then
      raise exception 'a line''s product is a product of this business' using errcode = 'P0001', hint = 'invoice:lines';
    end if;
    v_lines := v_lines || jsonb_build_array(jsonb_build_object(
      'description', v_desc, 'quantity', v_qty, 'unit_price_agorot', v_price::bigint,
      'discount_agorot', v_discount::bigint, 'vat_exempt', v_exempt)
      || case when v_product is not null then jsonb_build_object('product_id', v_product) else '{}'::jsonb end);
  end loop;

  v_rate := app.org_document_vat_rate(p_org, v_date);
  if v_rate is null then
    raise exception 'set the business''s VAT status first' using errcode = 'P0001', hint = 'invoice:vat_unknown';
  end if;
  -- a receipt is the money received: its typed amounts are what was paid, no VAT added or split (TAX-01)
  if v_type = 'receipt' then
    v_rate := 0;
  end if;
  begin
    v_totals := app.document_totals(v_lines, v_rate, v_gross);
  exception when sqlstate '22023' then
    raise exception 'a line is description, quantity, price' using errcode = 'P0001', hint = 'invoice:lines';
  end;
  if (v_totals ->> 'total_agorot')::bigint <= 0 or (v_totals ->> 'total_agorot')::bigint > 1000000000000 then
    raise exception 'the document''s total is above zero' using errcode = 'P0001', hint = 'invoice:total';
  end if;

  -- every id the source names is of this business (app.invoice_source read them under the caller's RLS; checked again here)
  if (p_source ->> 'deal_id' is not null
        and not exists (select 1 from public.deals d where d.organization_id = p_org and d.id = (p_source ->> 'deal_id')::uuid))
     or (p_source ->> 'contact_id' is not null
        and not exists (select 1 from public.contacts c where c.organization_id = p_org and c.id = (p_source ->> 'contact_id')::uuid))
     or (p_source ->> 'company_id' is not null
        and not exists (select 1 from public.companies co where co.organization_id = p_org and co.id = (p_source ->> 'company_id')::uuid))
     or (p_source ->> 'order_id' is not null
        and not exists (select 1 from public.orders o where o.organization_id = p_org and o.id = (p_source ->> 'order_id')::uuid))
     or (p_source ->> 'quote_id' is not null
        and not exists (select 1 from public.quotes q where q.organization_id = p_org and q.id = (p_source ->> 'quote_id')::uuid)) then
    raise exception 'the source is not found' using errcode = 'P0001', hint = 'invoice:source';
  end if;

  -- DOC-08
  v_customer := app.invoice_customer(p_org, (p_source ->> 'contact_id')::uuid, (p_source ->> 'company_id')::uuid);
  if jsonb_array_length(v_customer -> 'problems') > 0 then
    return jsonb_build_object('status', 'blocked', 'problems', v_customer -> 'problems');
  end if;
  -- a document belongs to a deal or a contact (DOC-01)
  if p_source ->> 'deal_id' is null and p_source ->> 'contact_id' is null then
    raise exception 'a document belongs to a deal or a contact' using errcode = 'P0001', hint = 'invoice:parent';
  end if;
  -- owner (478) ב: the payments a receipt or an invoice-receipt is for (ids only in the payload; judged here, read again by
  -- the claim): required for Morning, which prints the payment method from them
  v_payments := app.invoice_issue_payment_ids(p_org, p_source, v_type, (v_totals ->> 'total_agorot')::bigint, v_provider,
                                              p_doc -> 'payment_ids');

  v_payload := jsonb_build_object(
    'doc_type', v_type, 'doc_date', v_date, 'due_date', v_due,
    'locale', v_settings.locale,
    -- review: judged on the address the adapter is given (the document's customer block, app.invoice_customer)
    'send_email', app.document_delivery_send_email(p_org, v_customer ->> 'email'),
    'delivery', app.document_delivery_of(p_org),
    'customer', v_customer - 'problems', 'lines', v_lines,
    'totals', jsonb_build_object(
      'net_agorot', (v_totals ->> 'net_total_agorot')::bigint, 'vat_agorot', (v_totals ->> 'vat_agorot')::bigint,
      'total_agorot', (v_totals ->> 'total_agorot')::bigint, 'rate_bp', v_rate, 'prices_include_vat', v_gross))
    || case when v_payments is not null
            then jsonb_build_object('payment_ids', v_payments -> 'ids', 'payment_uses', v_payments -> 'uses') else '{}'::jsonb end;
  -- RVW-124, owner (452) ב: the person's hourly and the business's daily cap, judged last, right before the new request
  perform app.invoice_issue_cap_take(p_org);
  insert into app.invoice_issue_requests (organization_id, idempotency_key, requested_by, provider, source, payload)
  values (p_org, p_key, auth.uid(), v_provider, p_source, v_payload)
  returning id into v_id;
  -- owner (398) א: the provider is asked by the background worker; the queue holds the request's id only
  update app.invoice_issue_requests r
     set job_id = app.enqueue_job(p_org, 'invoice.issue', jsonb_build_object('request_id', v_id::text), now())
   where r.id = v_id;
  return jsonb_build_object('status', 'pending', 'request_id', v_id, 'provider', v_provider, 'request', v_payload);
end;
$function$;
revoke all on function app.invoice_issue_open(uuid, uuid, jsonb, jsonb) from public, anon;
grant execute on function app.invoice_issue_open(uuid, uuid, jsonb, jsonb) to authenticated;

-- ----------------------------------------------------------------------------
-- The worker's claims: 021332's and 021355's bodies, with `credentials`, the late `doc_date` and the receipt's `payments`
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
    return jsonb_build_object('request_id', v_req.id, 'provider', v_req.provider, 'late', true,
                              'doc_date', v_req.payload ->> 'doc_date')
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
                            'payments', app.invoice_issue_payments_of(v_req))
         -- DOC-06: the business's key for a provider that needs one (INT-02 envelope only)
         || app.invoice_provider_credentials(v_req.organization_id, v_req.provider);
end;
$$;
revoke all on function public.invoice_issue_claim(uuid, uuid) from public, anon, authenticated;
grant execute on function public.invoice_issue_claim(uuid, uuid) to service_role;

create or replace function public.invoice_documents_claim(p_job uuid, p_lease uuid) returns jsonb
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_job app.jobs;
  v_pull app.invoice_document_pulls;
  v_code text;
begin
  select * into v_job from app.jobs j where j.id = p_job for update;
  if v_job.id is null or v_job.kind not in ('documents.pull', 'documents.import') or v_job.status <> 'running'
     or v_job.lease_id is distinct from p_lease or v_job.locked_until is null or v_job.locked_until < now() then
    return jsonb_build_object('refused', 'stale');
  end if;
  if not app.job_payload_ok(v_job.kind, v_job.payload) then
    return jsonb_build_object('refused', 'invalid');
  end if;
  select * into v_pull from app.invoice_document_pulls p
   where p.organization_id = v_job.organization_id and p.id = (v_job.payload ->> 'pull_id')::uuid
   for update;
  if v_pull.id is null or v_pull.kind <> (case v_job.kind when 'documents.import' then 'import' else 'pull' end) then
    return jsonb_build_object('refused', 'invalid');
  end if;
  if v_pull.status <> 'open' or v_pull.job_id is distinct from v_job.id then
    return jsonb_build_object('refused', 'finished');
  end if;
  v_code := app.invoice_document_pull_refusal(v_pull);
  if v_code is not null then
    perform app.invoice_document_pull_fail(v_pull.id, v_code);
    return jsonb_build_object('refused', v_code);
  end if;
  return jsonb_build_object('pull_id', v_pull.id, 'kind', v_pull.kind, 'provider', v_pull.provider,
                            'from', v_pull.from_date, 'to', v_pull.to_date, 'cursor', v_pull.cursor, 'page_size', 100)
         -- DOC-06: the business's key for a provider that needs one (INT-02 envelope only)
         || app.invoice_provider_credentials(v_pull.organization_id, v_pull.provider);
end;
$$;
revoke all on function public.invoice_documents_claim(uuid, uuid) from public, anon, authenticated;
grant execute on function public.invoice_documents_claim(uuid, uuid) to service_role;

-- ----------------------------------------------------------------------------
-- Owner (480) ג: the provider's rounding
-- ----------------------------------------------------------------------------
create or replace function app.invoice_rounding_notice(p_org uuid, p_number text) returns void
language plpgsql volatile security definer
set search_path = ''
as $$
begin
  insert into public.notifications (organization_id, user_id, type, title, body)
  select m.organization_id, m.user_id, 'system', 'הפרש עיגול לבדיקה',
         'הסכום של מסמך ' || left(coalesce(p_number, ''), 40) || ' אצל ספק החשבוניות שונה מהסכום שחישבה המערכת. '
         || 'המסמך נרשם לפי הספק. בדקו אותו בכרטיס המסמך.'
    from public.memberships m
   where m.organization_id = p_org and m.status = 'active' and m.role in ('owner', 'admin');
end;
$$;
revoke all on function app.invoice_rounding_notice(uuid, text) from public, anon, authenticated, service_role;

create or replace function public.invoice_issue_record(p_job uuid, p_lease uuid, p_result jsonb) returns jsonb
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_job app.jobs;
  v_req app.invoice_issue_requests;
  v_doc_id text;
  v_number text;
  v_allocation text;
  v_failure text;
  v_alloc jsonb;
  v_payload jsonb;
  v_totals jsonb;
  v_source jsonb;
  v_type text;
  v_id uuid;
  v_claims text;
  v_sub text;
  v_state text;
  v_hint text;
  v_code text;
  v_receipt boolean;
  v_late boolean;
  v_ours bigint;
  v_theirs numeric;
  v_their_net numeric;
  v_their_vat numeric;
  v_round boolean := false;
begin
  select * into v_job from app.jobs j where j.id = p_job for update;
  if v_job.id is null or v_job.kind <> 'invoice.issue' or v_job.status <> 'running' or v_job.lease_id is distinct from p_lease
     or v_job.locked_until is null or v_job.locked_until < now() then
    return jsonb_build_object('status', 'stale');
  end if;
  select * into v_req from app.invoice_issue_requests r
   where r.organization_id = v_job.organization_id and r.id = (v_job.payload ->> 'request_id')::uuid and r.job_id = v_job.id
   for update;
  if v_req.id is null then
    return jsonb_build_object('status', 'stale');
  end if;
  if p_result is null or jsonb_typeof(p_result) <> 'object' or jsonb_typeof(p_result -> 'ok') is distinct from 'boolean' then
    raise exception 'the provider''s answer is ok or a failure' using errcode = '22023';
  end if;
  -- DOC-13: the provider's customer id the worker got (made or updated at the provider), kept with the details it was sent
  -- (whatever the provider answered about the document next; never raises)
  if jsonb_typeof(p_result -> 'provider_customer_id') = 'string' then
    perform app.invoice_provider_customer_keep(v_req, p_result ->> 'provider_customer_id');
  end if;
  -- owner (410) ב: the provider's product ids the worker got, {product_id: id}
  if jsonb_typeof(p_result -> 'provider_product_ids') = 'object' then
    perform app.invoice_provider_products_keep(v_req, p_result -> 'provider_product_ids');
  end if;
  -- a request closed by hand or marked stale after an earlier try (its late call is a LOOKUP only, never a new issue): what
  -- the provider holds is still kept (recorded when the business can record), never lost; any other ended request answers
  -- what it holds
  v_late := v_req.status in ('unrecorded', 'stale') and v_req.error_code in ('closed', 'stale')
            and v_req.document_id is null and v_req.provider_document_id is null;
  if v_req.status <> 'pending' and not v_late then
    return jsonb_build_object('status', v_req.status, 'document_id', v_req.document_id, 'number', v_req.number,
                              'code', v_req.error_code);
  end if;

  if not (p_result ->> 'ok')::boolean then
    v_code := coalesce(substring(coalesce(p_result ->> 'code', '') from '^[A-Za-z0-9_.:-]{1,64}$'), 'provider_error');
    if v_late then
      -- the lookup found nothing (not_at_provider): the closed request stays as it is, final, no notice
      if jsonb_typeof(p_result -> 'final') = 'boolean' and (p_result ->> 'final')::boolean then
        if v_code = 'not_at_provider' then
          -- DOC-14: known never issued (a credit request stops reserving its amount)
          update app.invoice_issue_requests r set provider_absent_at = now() where r.id = v_req.id;
          return jsonb_build_object('status', v_req.status, 'code', v_req.error_code);
        end if;
        -- any other final refusal of the lookup (a refused key, a changed provider): nobody knows, so the people are told
        update app.invoice_issue_requests r set status = 'unrecorded', error_code = 'check_provider', finished_at = now()
         where r.id = v_req.id;
        perform app.invoice_issue_late_notice(v_req, null, 'check_provider');
        return jsonb_build_object('status', 'unrecorded', 'code', 'check_provider');
      end if;
      -- the lookup did not get an answer: tried again with the same key; on the queue's last try the people are told
      if v_job.attempts >= app.job_max_attempts() then
        update app.invoice_issue_requests r set status = 'unrecorded', error_code = 'check_provider', finished_at = now()
         where r.id = v_req.id;
        perform app.invoice_issue_late_notice(v_req, null, 'check_provider');
        return jsonb_build_object('status', 'unrecorded', 'code', 'check_provider');
      end if;
      return jsonb_build_object('status', 'pending', 'code', v_code);
    end if;
    if jsonb_typeof(p_result -> 'final') = 'boolean' and (p_result ->> 'final')::boolean then
      -- after an earlier try (the claim's rule) a refusal now does not prove the earlier one issued nothing: kept
      -- unrecorded with its code, told, and listed until someone closes it
      if v_job.attempts > 1 then
        update app.invoice_issue_requests r set status = 'unrecorded', error_code = v_code, finished_at = now()
         where r.id = v_req.id;
        perform app.invoice_issue_late_notice(v_req, null, 'check_provider');
        return jsonb_build_object('status', 'unrecorded', 'code', v_code);
      end if;
      update app.invoice_issue_requests r set status = 'failed', error_code = v_code, finished_at = now() where r.id = v_req.id;
      return jsonb_build_object('status', 'failed', 'code', v_code);
    end if;
    -- nothing is known to have happened at the provider: the queue tries again with the same key, until its last try
    if v_job.attempts >= app.job_max_attempts() then
      update app.invoice_issue_requests r set status = 'unrecorded', error_code = 'retries_spent', finished_at = now()
       where r.id = v_req.id;
      -- a timeout or an unreachable provider may still have issued it
      perform app.invoice_issue_late_notice(v_req, null, 'check_provider');
      return jsonb_build_object('status', 'unrecorded', 'code', 'retries_spent');
    end if;
    update app.invoice_issue_requests r set error_code = v_code where r.id = v_req.id;
    return jsonb_build_object('status', 'pending', 'code', v_code);
  end if;

  v_doc_id := btrim(coalesce(p_result ->> 'provider_document_id', ''));
  v_number := btrim(coalesce(p_result ->> 'number', ''));
  -- DOC-10: the provider's allocation outcome (a number, a failure with a code from the closed list, or not needed); a
  -- worker built before DOC-10 sends allocation_number / allocation_failure (the provider's words, kept as 'other')
  v_alloc := p_result -> 'allocation';
  if v_alloc is not null and jsonb_typeof(v_alloc) <> 'null' then
    -- an outcome that cannot be read is never refused (the provider already issued the document): marked 'other'
    if jsonb_typeof(v_alloc) <> 'object' or coalesce(v_alloc ->> 'status', '') not in ('allocated', 'failed', 'not_needed')
       or (v_alloc ->> 'status' = 'allocated' and jsonb_typeof(v_alloc -> 'number') is distinct from 'string')
       or (v_alloc ->> 'status' = 'failed' and jsonb_typeof(v_alloc -> 'code') is distinct from 'string') then
      v_allocation := null;
      v_failure := 'other';
    else
      v_allocation := case when v_alloc ->> 'status' = 'allocated' then btrim(v_alloc ->> 'number') end;
      v_failure := case when v_alloc ->> 'status' = 'failed' then v_alloc ->> 'code' end;
    end if;
  else
    v_allocation := nullif(btrim(coalesce(p_result ->> 'allocation_number', '')), '');
    v_failure := nullif(btrim(coalesce(p_result ->> 'allocation_failure', '')), '');
  end if;
  if v_failure is not null and not (v_failure = any (app.allocation_failure_codes())) then
    v_failure := 'other';
  end if;
  if char_length(v_doc_id) not between 1 and 200 or char_length(v_number) not between 1 and 40
     or v_doc_id ~ '[[:cntrl:]]' or v_number ~ '[[:cntrl:]]' then
    raise exception 'the provider''s answer is an id and a number' using errcode = '22023';
  end if;
  v_payload := v_req.payload;
  v_totals := v_payload -> 'totals';
  v_source := v_req.source;
  v_type := v_payload ->> 'doc_type';
  v_receipt := v_type = 'receipt';
  -- only a tax invoice or a tax invoice-receipt carries an allocation number or its failure (the provider decided whether one
  -- was needed: nothing here compares the amount with a threshold); a number that is not digits is marked, never kept
  if v_type not in ('tax_invoice', 'tax_invoice_receipt') then
    v_allocation := null;
    v_failure := null;
  elsif v_allocation is not null and v_allocation !~ '^[0-9]{1,20}$' then
    v_allocation := null;
    v_failure := 'invalid_number';
  elsif v_allocation is not null then
    v_failure := null;
  end if;

  -- owner (480) ג: the provider's own totals, when it sent them. A document is recorded with the PROVIDER's amounts (the legal
  -- document), and when they differ from ours (rounding) our total is kept beside it and the document is marked for review
  v_ours := (v_totals ->> 'total_agorot')::bigint;
  if jsonb_typeof(p_result -> 'provider_totals') = 'object'
     and jsonb_typeof(p_result -> 'provider_totals' -> 'total_agorot') = 'number' then
    v_theirs := (p_result -> 'provider_totals' ->> 'total_agorot')::numeric;
    if v_theirs = trunc(v_theirs) and v_theirs between 1 and 1000000000000 and v_theirs <> v_ours then
      v_round := true;
      if jsonb_typeof(p_result -> 'provider_totals' -> 'net_agorot') = 'number'
         and jsonb_typeof(p_result -> 'provider_totals' -> 'vat_agorot') = 'number' then
        v_their_net := (p_result -> 'provider_totals' ->> 'net_agorot')::numeric;
        v_their_vat := (p_result -> 'provider_totals' ->> 'vat_agorot')::numeric;
        if not (v_their_net = trunc(v_their_net) and v_their_vat = trunc(v_their_vat) and v_their_net >= 0 and v_their_vat >= 0
                and v_their_net + v_their_vat = v_theirs) then
          v_their_net := null;
          v_their_vat := null;
        end if;
      end if;
    end if;
  end if;

  -- the provider issued it; a business that can no longer record keeps it on the request, and nothing is ever recorded in
  -- the name of someone who is no longer an active member
  v_code := case when not app.org_writable(v_req.organization_id) then 'org_not_writable'
                 when not app.org_has_feature(v_req.organization_id, 'documents') then 'feature:documents'
                 when not exists (select 1 from public.memberships m
                                   where m.organization_id = v_req.organization_id and m.user_id = v_req.requested_by
                                     and m.status = 'active') then 'requester_gone' end;
  if v_code is not null then
    if v_late then
      v_code := 'issued_after_close';
      perform app.invoice_issue_late_notice(v_req, v_number, 'after_close');
    elsif v_code = 'requester_gone' then
      perform app.invoice_issue_late_notice(v_req, v_number, 'not_recorded');
    else
      perform app.invoice_issue_late_notice(v_req, v_number, 'cannot_record');
    end if;
    update app.invoice_issue_requests r
       set status = 'unrecorded', provider_document_id = v_doc_id, number = v_number, allocation_number = v_allocation,
           allocation_failure = v_failure, finished_at = now(), error_code = v_code
     where r.id = v_req.id;
    return jsonb_build_object('status', 'unrecorded', 'number', v_number, 'code', v_code);
  end if;

  v_claims := current_setting('request.jwt.claims', true);
  v_sub := current_setting('request.jwt.claim.sub', true);
  begin
    -- DOC-02's triggers see the server: no person's claims during the insert (a failure below rolls the setting back)
    perform set_config('request.jwt.claims', '', true);
    perform set_config('request.jwt.claim.sub', '', true);
    -- DOC-15 part 3: the document email trigger acts only for the document this request records (021339)
    perform set_config('app.document_issue_request', v_req.id::text, true);
    insert into public.accounting_documents
      (organization_id, deal_id, contact_id, order_id, quote_id, original_document_id, credit_reason, doc_type, number, doc_date,
       amount_agorot, due_date, allocation_number, allocation_failed_at, allocation_error_code, net_agorot, vat_agorot,
       vat_rate_bp, provider, provider_document_id, expected_total_agorot, rounding_review_at, created_by)
    values
      (v_req.organization_id, (v_source ->> 'deal_id')::uuid, (v_source ->> 'contact_id')::uuid, (v_source ->> 'order_id')::uuid,
       (v_source ->> 'quote_id')::uuid,
       -- DOC-14: a credit invoice refers to its original (null on every other type)
       case when v_type = 'credit_invoice' then (v_payload ->> 'original_document_id')::uuid end,
       -- owner (409) ב: the credit's reason is kept on the recorded credit invoice too
       case when v_type = 'credit_invoice' then left(nullif(btrim(v_payload ->> 'reason'), ''), 500) end,
       v_type, v_number, (v_payload ->> 'doc_date')::date,
       case when v_round then v_theirs::bigint else v_ours end, (v_payload ->> 'due_date')::date, v_allocation,
       case when v_failure is not null then now() end, v_failure,
       -- a receipt is the money received: no VAT split (TAX-01); owner (480) ג: the provider's split when its total differs
       case when v_receipt then null when v_round then v_their_net::bigint else (v_totals ->> 'net_agorot')::bigint end,
       case when v_receipt then null when v_round then v_their_vat::bigint else (v_totals ->> 'vat_agorot')::bigint end,
       case when v_receipt then null when v_round and v_their_net is null then null else (v_totals ->> 'rate_bp')::integer end,
       v_req.provider, v_doc_id, case when v_round then v_ours end, case when v_round then now() end, v_req.requested_by)
    returning id into v_id;
    perform set_config('app.document_issue_request', '', true);
    -- owner (480) ג: one notice to the active owners and admins, the document's number only
    if v_round then
      perform app.invoice_rounding_notice(v_req.organization_id, v_number);
    end if;
    -- owner (410) ב: a line keeps the product it came from; DOC-14 (owner (411) ב): a credit's line names the original's line
    -- it credits (an original line of the same original, else none)
    insert into public.accounting_document_lines
      (organization_id, document_id, position, product_id, credited_line_id, description, quantity, unit_price_agorot,
       discount_agorot, vat_exempt, created_by)
    select v_req.organization_id, v_id, x.n::integer,
           (select p.id from public.products p where p.organization_id = v_req.organization_id and p.id::text = x.line ->> 'product_id'),
           case when v_type = 'credit_invoice' then
             (select l.id from public.accounting_document_lines l
               where l.organization_id = v_req.organization_id and l.id::text = x.line ->> 'original_line_id'
                 and l.document_id::text = v_payload ->> 'original_document_id') end,
           x.line ->> 'description', (x.line ->> 'quantity')::numeric,
           (x.line ->> 'unit_price_agorot')::bigint, (x.line ->> 'discount_agorot')::bigint,
           (x.line ->> 'vat_exempt')::boolean, v_req.requested_by
      from jsonb_array_elements(v_payload -> 'lines') with ordinality as x(line, n);
    -- the audit names who issued: the entries this transaction wrote for the document and its lines, without an actor
    update public.audit_log a
       set actor_id = v_req.requested_by
     where a.organization_id = v_req.organization_id and a.actor_id is null and a.created_at = now()
       and ((a.entity_type = 'accounting_documents' and a.entity_id = v_id)
            or (a.entity_type = 'accounting_document_lines'
                and a.entity_id in (select l.id from public.accounting_document_lines l
                                     where l.organization_id = v_req.organization_id and l.document_id = v_id)));
    if v_claims is not null then
      perform set_config('request.jwt.claims', v_claims, true);
    end if;
    if v_sub is not null then
      perform set_config('request.jwt.claim.sub', v_sub, true);
    end if;
  exception when others then
    get stacked diagnostics v_state = returned_sqlstate, v_hint = pg_exception_hint;
    -- a deadlock, a serialization failure or a lock not taken: the queue tries again (same key, nothing lost)
    if v_state in ('40P01', '40001', '55P03') then
      raise;
    end if;
    perform app.invoice_issue_late_notice(v_req, v_number, case when v_late then 'after_close' else 'cannot_record' end);
    v_code := left(coalesce(nullif(v_hint, ''), v_state), 64);
    update app.invoice_issue_requests r
       set status = 'unrecorded', provider_document_id = v_doc_id, number = v_number, allocation_number = v_allocation,
           allocation_failure = v_failure, finished_at = now(), error_code = v_code
     where r.id = v_req.id;
    return jsonb_build_object('status', 'unrecorded', 'number', v_number, 'code', v_code);
  end;

  update app.invoice_issue_requests r
     set status = 'issued', document_id = v_id, provider_document_id = v_doc_id, number = v_number,
         allocation_number = v_allocation, allocation_failure = v_failure, finished_at = now(), error_code = null
   where r.id = v_req.id;
  return jsonb_build_object('status', 'issued', 'document_id', v_id, 'number', v_number);
end;
$$;
revoke all on function public.invoice_issue_record(uuid, uuid, jsonb) from public, anon, authenticated;
grant execute on function public.invoice_issue_record(uuid, uuid, jsonb) to service_role;

-- Owners and admins clear the mark after checking (audited by the row's audit trigger)
create or replace function public.accounting_document_rounding_clear(p_org uuid, p_document uuid) returns void
language plpgsql volatile security definer
set search_path = ''
as $$
begin
  if auth.uid() is null or not (coalesce(app.membership_role(p_org)::text in ('owner', 'admin'), false) and app.org_writable(p_org)) then
    raise exception 'only owners and admins clear a rounding review' using errcode = '42501';
  end if;
  if not app.org_has_feature(p_org, 'documents') then
    raise exception 'the plan has no documents' using errcode = 'P0001', hint = 'feature:documents';
  end if;
  if not exists (select 1 from public.accounting_documents d where d.organization_id = p_org and d.id = p_document) then
    raise exception 'no such document' using errcode = '42501';
  end if;
  update public.accounting_documents d set rounding_review_at = null
   where d.organization_id = p_org and d.id = p_document and d.rounding_review_at is not null;
  if not found then
    raise exception 'the document is not marked for a rounding review' using errcode = 'P0001', hint = 'document:no_rounding_review';
  end if;
end;
$$;
revoke all on function public.accounting_document_rounding_clear(uuid, uuid) from public, anon;
grant execute on function public.accounting_document_rounding_clear(uuid, uuid) to authenticated;

-- Delta review: closing a receipt's request as checked frees its payments; only owners and admins (021314's body plus that)
create or replace function public.invoice_issue_close(p_org uuid, p_request uuid) returns jsonb
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_req app.invoice_issue_requests;
begin
  if auth.uid() is null or app.membership_role(p_org) is null then
    raise exception 'only members close a request' using errcode = '42501';
  end if;
  select * into v_req from app.invoice_issue_requests r
   where r.organization_id = p_org and r.id = p_request
     and (r.requested_by = auth.uid() or app.is_admin(p_org))
   for update;
  if not found then
    raise exception 'no such request' using errcode = 'P0001', hint = 'invoice:request';
  end if;
  -- the provider is being asked right now: closing would race its answer
  if v_req.status in ('pending', 'stale') and exists (select 1 from app.jobs j
                                           where j.id = v_req.job_id and j.status = 'running' and j.locked_until > now()) then
    raise exception 'the provider is being asked right now' using errcode = 'P0001', hint = 'invoice:busy';
  end if;
  if v_req.status in ('pending', 'stale') then
    update app.invoice_issue_requests r
       set status = 'unrecorded', error_code = 'closed', closed_by = auth.uid(), finished_at = now(),
           -- DOC-14: no try of its job was ever claimed, so nothing reached the provider (its claim will answer finished)
           provider_absent_at = case when r.provider_document_id is null
                                      and coalesce((select j.attempts from app.jobs j where j.id = r.job_id), 0) = 0
                                     then now() else r.provider_absent_at end
     where r.id = v_req.id;
    return jsonb_build_object('status', 'unrecorded', 'code', 'closed');
  end if;
  -- one that may exist at the provider (listed as `check`): closed once someone checked; nothing is asked again
  if v_req.status = 'unrecorded' and v_req.document_id is null and v_req.provider_document_id is null
     and v_req.error_code is not null and v_req.error_code not in ('closed', 'checked') then
    -- DOC-14: a credit request reserves its amount until checked; only owners and admins say it was checked
    if v_req.payload ->> 'doc_type' = 'credit_invoice' and not app.is_admin(p_org) then
      raise exception 'only owners and admins close a credit request as checked' using errcode = 'P0001', hint = 'invoice_credit:check_admin';
    end if;
    -- DOC-06 (delta review): a receipt's request holds its payments (payment_uses) until checked; only owners and admins
    -- say it was checked, as for a credit
    if jsonb_typeof(v_req.payload -> 'payment_uses') = 'object' and v_req.payload -> 'payment_uses' <> '{}'::jsonb
       and not app.is_admin(p_org) then
      raise exception 'only owners and admins close a receipt''s request as checked' using errcode = 'P0001', hint = 'invoice_issue:check_admin';
    end if;
    update app.invoice_issue_requests r set error_code = 'checked', closed_by = auth.uid() where r.id = v_req.id;
    return jsonb_build_object('status', 'unrecorded', 'code', 'checked');
  end if;
  return jsonb_build_object('status', v_req.status, 'code', v_req.error_code);
end;
$$;
revoke all on function public.invoice_issue_close(uuid, uuid) from public, anon;
grant execute on function public.invoice_issue_close(uuid, uuid) to authenticated;
