-- =============================================================================
-- SUB-02 / LNK-04 (lead's answer to the review question, 25 November 2026): a SERVER issue request, never a person's claims
-- =============================================================================
-- The recurring cycle (SUB-02) and the paid payment link (LNK-04) open an issue request with no session. No member's JWT is
-- ever set for it. The request is the server's:
-- * app.invoice_issue_requests.requested_by may be null; requested_by_server ('recurring_cycle' | 'payment_link') says the
--   server made it, and exactly one of the two is set (constraint invoice_issue_requests_requester_shape, added not valid
--   here and validated in 021393, RVW-136's rule). notify_user_id is
--   an ordinary id of the person to tell (the cycle's rep, the link's maker), never an actor: nothing is recorded in their
--   name.
-- * app.invoice_issue_open_server(org, key, source, doc, kind, notify) (definer, NO role may execute it, called only by the
--   two server helpers, refused while a session is set) marks the transaction with app.invoice_issue_server = {org, key,
--   kind, notify} for one call of app.invoice_issue_open and clears it. app.invoice_issue_server_marker(org, key) answers that
--   mark only while auth.uid() is null, for this business (and key), and a closed kind; a person's session never sees it.
-- * app.invoice_issue_open (021360's body): the new branch only, every person's line unchanged: a server request skips
--   app.invoice_issuer_check (the business must still be writable and have `documents`) and the 15-minute reload rule (its
--   key is per cycle or payment), the known-key check compares requested_by_server, and it is counted by
--   app.invoice_issue_cap_take_server and inserted with requested_by null.
-- * Caps (lead's review M1, delta review M-a/M-b): each server kind has its own bucket per business, recurring_cycle 1,500 a
--   calendar day and 600 an hour, payment_link 500 and 200 (app.invoice_issue_server_daily_cap / _hourly_cap(kind)); a cap
--   refusal is temporary (the callers keep the item for app.retry_server_documents, 021392); app.invoice_issue_cap_take
--   (021333's body) now counts only people's requests against the staff daily cap, so the server never starves the staff.
-- * The claim (lead's review M2) judges a recurring cycle's request again before the provider is asked: refused, as any
--   claim refusal (`recurring_cycle:closed`), when the cycle is no longer waiting without a document, its billing is not
--   active, the business set recurring_cycle_document to none, or lost the recurring_billing key.
-- * app.invoice_customer (021297's body): also for the server's own request of this business (the mark) beside a member.
-- * public.invoice_issue_claim: 021379's body (RVW-138: the provider email judged again) plus no `requester_gone` for a
--   server request. public.invoice_issue_record (021360's body): the same, and a server request's document has no maker.
-- * app.invoice_issue_late_notice (021297's body) and app.document_message_notice (021339's body) tell
--   coalesce(requested_by, notify_user_id) while an active member, else (as before) the owners and admins.
-- Every statement is safe to run twice. No drop statement, no row removal, no escaped code points.

alter table app.invoice_issue_requests add column if not exists requested_by_server text;
alter table app.invoice_issue_requests add column if not exists notify_user_id uuid;
alter table app.invoice_issue_requests alter column requested_by drop not null;
do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'invoice_issue_requests_requester_shape'
                   and conrelid = 'app.invoice_issue_requests'::regclass) then
    alter table app.invoice_issue_requests add constraint invoice_issue_requests_requester_shape
      check ((requested_by is null) = (requested_by_server is not null)
             and (requested_by_server is null or requested_by_server in ('recurring_cycle', 'payment_link'))
             and (notify_user_id is null or requested_by_server is not null)) not valid;
  end if;
end;
$$;

-- The server's mark, only without a session, for this business (and key when given), of a closed kind
create or replace function app.invoice_issue_server_marker(p_org uuid, p_key uuid) returns jsonb
language plpgsql stable security definer
set search_path = ''
as $$
declare
  v jsonb;
begin
  if auth.uid() is not null or p_org is null then
    return null;
  end if;
  begin
    v := nullif(current_setting('app.invoice_issue_server', true), '')::jsonb;
  exception when others then
    return null;
  end;
  if v is null or jsonb_typeof(v) <> 'object' or v ->> 'org' is distinct from p_org::text
     or (p_key is not null and v ->> 'key' is distinct from p_key::text)
     or coalesce(v ->> 'kind', '') not in ('recurring_cycle', 'payment_link') then
    return null;
  end if;
  return v;
end;
$$;
revoke all on function app.invoice_issue_server_marker(uuid, uuid) from public, anon, authenticated, service_role;

-- The server's entry point (no grants at all)
create or replace function app.invoice_issue_open_server(p_org uuid, p_key uuid, p_source jsonb, p_doc jsonb, p_kind text,
                                                         p_notify uuid) returns jsonb
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_prev text := current_setting('app.invoice_issue_server', true);
  v_res jsonb;
begin
  if auth.uid() is not null then
    raise exception 'a server request is made without a session' using errcode = '42501';
  end if;
  if p_org is null or p_key is null or p_kind is null or p_kind not in ('recurring_cycle', 'payment_link') then
    raise exception 'a server request names its business, key and kind' using errcode = '22023';
  end if;
  perform set_config('app.invoice_issue_server',
    jsonb_build_object('org', p_org, 'key', p_key, 'kind', p_kind,
                       'notify', (select m.user_id from public.memberships m
                                   where m.organization_id = p_org and m.user_id = p_notify and m.status = 'active'))::text, true);
  begin
    v_res := app.invoice_issue_open(p_org, p_key, p_source, p_doc);
  exception when others then
    perform set_config('app.invoice_issue_server', coalesce(v_prev, ''), true);
    raise;
  end;
  perform set_config('app.invoice_issue_server', coalesce(v_prev, ''), true);
  return v_res;
end;
$$;
revoke all on function app.invoice_issue_open_server(uuid, uuid, jsonb, jsonb, text, uuid) from public, anon, authenticated, service_role;

-- The caps of a server request: the business's daily cap (app.invoice_issue_cap_take's rule) and the hourly cap shared by all
-- the business's server requests, under the same per-business lock
-- Delta review M-a/M-b: each server kind has its own bucket. The recurring job makes up to 200 cycles of a business a run
-- (app.recurring_billing_per_org), so its hourly cap is well above that.
create or replace function app.invoice_issue_server_daily_cap(p_kind text) returns integer
language sql immutable
set search_path = ''
as $$ select case p_kind when 'recurring_cycle' then 1500 when 'payment_link' then 500 else 0 end $$;
revoke all on function app.invoice_issue_server_daily_cap(text) from public, anon, authenticated, service_role;

create or replace function app.invoice_issue_server_hourly_cap(p_kind text) returns integer
language sql immutable
set search_path = ''
as $$ select case p_kind when 'recurring_cycle' then 600 when 'payment_link' then 200 else 0 end $$;
revoke all on function app.invoice_issue_server_hourly_cap(text) from public, anon, authenticated, service_role;

-- A cap refusal (invoice_issue:rate / invoice_issue:daily) is temporary for both callers: they keep the item for the sweep
create or replace function app.invoice_issue_cap_take_server(p_org uuid, p_kind text) returns void
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_zone text;
  v_day_start timestamptz;
begin
  if p_org is null or auth.uid() is not null or p_kind is null or p_kind not in ('recurring_cycle', 'payment_link') then
    raise exception 'not permitted' using errcode = '42501';
  end if;
  perform pg_advisory_xact_lock(hashtextextended('invoice_issue_cap:' || p_org::text, 0));
  if (select count(*) from app.invoice_issue_requests r
       where r.organization_id = p_org and r.requested_by_server = p_kind
         and r.created_at > now() - interval '1 hour') >= app.invoice_issue_server_hourly_cap(p_kind) then
    raise exception 'too many server invoice requests this hour' using errcode = 'P0001', hint = 'invoice_issue:rate';
  end if;
  select app.intake_zone(o.timezone) into v_zone from public.organizations o where o.id = p_org;
  v_zone := coalesce(v_zone, 'Asia/Jerusalem');
  v_day_start := ((now() at time zone v_zone)::date)::timestamp at time zone v_zone;
  if (select count(*) from app.invoice_issue_requests r
       where r.organization_id = p_org and r.requested_by_server = p_kind
         and r.created_at >= v_day_start) >= app.invoice_issue_server_daily_cap(p_kind) then
    raise exception 'the business reached its daily server invoice requests' using errcode = 'P0001', hint = 'invoice_issue:daily';
  end if;
end;
$$;
revoke all on function app.invoice_issue_cap_take_server(uuid, text) from public, anon, authenticated, service_role;

-- app.invoice_issue_cap_take: 021333's body; the staff daily cap counts people's requests only (lead's review M1)
create or replace function app.invoice_issue_cap_take(p_org uuid) returns void
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_caps record;
  v_zone text;
  v_day_start timestamptz;
begin
  if p_org is null or auth.uid() is null then
    raise exception 'not permitted' using errcode = '42501';
  end if;
  perform pg_advisory_xact_lock(hashtextextended('invoice_issue_cap:' || p_org::text, 0));
  select * into v_caps from app.invoice_issue_caps_of(p_org);
  if (select count(*) from app.invoice_issue_requests r
       where r.organization_id = p_org and r.requested_by = auth.uid() and r.created_at > now() - interval '1 hour') >= v_caps.hourly then
    raise exception 'too many invoice requests this hour' using errcode = 'P0001', hint = 'invoice_issue:rate';
  end if;
  select app.intake_zone(o.timezone) into v_zone from public.organizations o where o.id = p_org;
  v_zone := coalesce(v_zone, 'Asia/Jerusalem');
  v_day_start := ((now() at time zone v_zone)::date)::timestamp at time zone v_zone;
  if (select count(*) from app.invoice_issue_requests r
       where r.organization_id = p_org and r.created_at >= v_day_start
         -- lead's review M1: the server's own requests have their own caps
         and r.requested_by_server is null) >= v_caps.daily then
    raise exception 'the business reached its daily invoice requests' using errcode = 'P0001', hint = 'invoice_issue:daily';
  end if;
end;
$$;
revoke all on function app.invoice_issue_cap_take(uuid) from public, anon, authenticated, service_role;

-- Lead's review M2: whether a recurring cycle may still get its server document (no grants)
create or replace function app.invoice_issue_cycle_open(p_org uuid, p_cycle text) returns boolean
language plpgsql stable security definer
set search_path = ''
as $$
begin
  -- plpgsql: org_document_settings.recurring_cycle_document is added by the next file (021391)
  return coalesce((
    select c.status = 'due' and c.accounting_document_id is null and b.status = 'active'
           and coalesce((select s.recurring_cycle_document from public.org_document_settings s
                          where s.organization_id = p_org), 'none') <> 'none'
           and app.org_has_feature(p_org, 'recurring_billing')
      from public.recurring_billing_cycles c
      join public.recurring_billings b on b.organization_id = c.organization_id and b.id = c.billing_id
     where c.organization_id = p_org and c.id::text = p_cycle), false);
end;
$$;
revoke all on function app.invoice_issue_cycle_open(uuid, text) from public, anon, authenticated, service_role;


-- app.invoice_customer: 021297's body plus the server's own request
create or replace function app.invoice_customer(p_org uuid, p_contact uuid, p_company uuid) returns jsonb
language plpgsql stable security definer
set search_path = ''
as $$
declare
  v_contact public.contacts;
  v_company public.companies;
  v_name text;
  v_tax text;
  v_address text;
  v_email text;
  v_business boolean;
  v_problems text[] := '{}';
begin
  -- SUB-02 / LNK-04: or the server's own request of this business (app.invoice_issue_open_server), judged first: the
  -- server has no session for app.is_member to read
  if app.invoice_issue_server_marker(p_org, null) is null then
  if not app.is_member(p_org) then
    raise exception 'only members read a customer' using errcode = '42501';
  end if;
  end if;
  if p_contact is not null then
    select * into v_contact from public.contacts c where c.organization_id = p_org and c.id = p_contact and c.deleted_at is null;
  end if;
  if p_company is not null then
    select * into v_company from public.companies co where co.organization_id = p_org and co.id = p_company and co.deleted_at is null;
  end if;
  v_name := coalesce(nullif(btrim(v_contact.billing_name), ''), nullif(btrim(v_company.billing_name), ''),
                     nullif(btrim(v_company.name), ''), nullif(btrim(v_contact.full_name), ''));
  v_tax := coalesce(nullif(btrim(v_contact.billing_tax_id), ''), nullif(btrim(v_company.tax_id), ''));
  v_address := coalesce(nullif(btrim(v_contact.billing_address), ''), nullif(btrim(v_company.billing_address), ''),
                        nullif(concat_ws(', ', nullif(btrim(v_company.address_line), ''), nullif(btrim(v_company.city), '')), ''),
                        nullif(concat_ws(', ', nullif(btrim(v_contact.address_line), ''), nullif(btrim(v_contact.city), '')), ''));
  v_email := coalesce(nullif(btrim(v_contact.billing_email), ''), nullif(btrim(v_company.billing_email), ''),
                      nullif(btrim(v_contact.email), ''), nullif(btrim(v_company.email), ''));
  v_business := v_company.id is not null or nullif(btrim(v_contact.billing_tax_id), '') is not null;
  if v_name is null then
    v_problems := v_problems || 'name'::text;
  end if;
  if v_business and v_tax is null then
    v_problems := v_problems || 'tax_id'::text;
  end if;
  if v_business and v_address is null then
    v_problems := v_problems || 'address'::text;
  end if;
  return jsonb_build_object(
    'external_ref', case when v_contact.id is not null then 'contact:' || v_contact.id::text
                         when v_company.id is not null then 'company:' || v_company.id::text end,
    'name', v_name, 'tax_id', v_tax, 'address', v_address, 'email', v_email, 'is_business', v_business,
    'problems', to_jsonb(v_problems));
end;
$$;
revoke all on function app.invoice_customer(uuid, uuid, uuid) from public, anon;
grant execute on function app.invoice_customer(uuid, uuid, uuid) to authenticated;

-- app.invoice_issue_open: 021360's body plus the server branch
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
  -- SUB-02 / LNK-04: a server-made request (app.invoice_issue_open_server), never a person's
  v_server jsonb := app.invoice_issue_server_marker(p_org, p_key);
  v_server_kind text := v_server ->> 'kind';
  v_notify uuid := nullif(v_server ->> 'notify', '')::uuid;
begin
  if v_server_kind is null then
    perform app.invoice_issuer_check(p_org);
  elsif not app.org_writable(p_org) then
    raise exception 'the business cannot write' using errcode = '42501';
  elsif not app.org_has_feature(p_org, 'documents') then
    raise exception 'the plan has no documents' using errcode = 'P0001', hint = 'feature:documents';
  end if;
  -- delta review M-c: the named payments' locks first, in id order, before any other key of this path
  perform app.invoice_payment_locks(p_org, p_doc -> 'payment_ids');
  if p_key is null then
    raise exception 'a request needs its key' using errcode = '22023';
  end if;

  -- DOC-09: one request per key; the same key again answers the first request, whatever else was sent
  perform pg_advisory_xact_lock(hashtextextended('invoice_issue:' || p_org::text || ':' || p_key::text, 0));
  select * into v_known from app.invoice_issue_requests r where r.organization_id = p_org and r.idempotency_key = p_key;
  if found then
    if (v_server_kind is null and v_known.requested_by is distinct from auth.uid())
       or (v_server_kind is not null and v_known.requested_by_server is distinct from v_server_kind) then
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
  -- (a server-made request has its own key per cycle or payment, and no person)
  if v_server_kind is null then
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
  -- SUB-02 / LNK-04: a server-made request counts against the business's caps only (app.invoice_issue_cap_take_server)
  if v_server_kind is null then
  perform app.invoice_issue_cap_take(p_org);
  insert into app.invoice_issue_requests (organization_id, idempotency_key, requested_by, provider, source, payload)
  values (p_org, p_key, auth.uid(), v_provider, p_source, v_payload)
  returning id into v_id;
  else
    perform app.invoice_issue_cap_take_server(p_org, v_server_kind);
    insert into app.invoice_issue_requests (organization_id, idempotency_key, requested_by, requested_by_server, notify_user_id,
                                            provider, source, payload)
    values (p_org, p_key, null, v_server_kind, v_notify, v_provider, p_source, v_payload)
    returning id into v_id;
  end if;
  -- owner (398) א: the provider is asked by the background worker; the queue holds the request's id only
  update app.invoice_issue_requests r
     set job_id = app.enqueue_job(p_org, 'invoice.issue', jsonb_build_object('request_id', v_id::text), now())
   where r.id = v_id;
  return jsonb_build_object('status', 'pending', 'request_id', v_id, 'provider', v_provider, 'request', v_payload);
end;
$function$;
revoke all on function app.invoice_issue_open(uuid, uuid, jsonb, jsonb) from public, anon;
grant execute on function app.invoice_issue_open(uuid, uuid, jsonb, jsonb) to authenticated;

-- app.invoice_issue_late_notice: 021297's body, the person a server request names
create or replace function app.invoice_issue_late_notice(p_req app.invoice_issue_requests, p_number text, p_kind text) returns void
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_title text;
  v_body text;
begin
  if p_kind = 'check_provider' then
    v_title := 'בדקו בקשת הפקה אצל ספק החשבוניות';
    v_body := 'לא הצלחנו לברר אם בקשת הפקה הופקה אצל הספק בניסיון קודם. בדקו אצל הספק, ואם המסמך הופק, רשמו אותו ידנית. '
              || 'הבקשה מופיעה בהגדרות, בעמוד ספק החשבוניות, עד שסוגרים אותה.';
  elsif p_kind = 'cannot_record' then
    v_title := 'מסמך הופק אצל ספק החשבוניות ולא נרשם';
    v_body := 'מסמך שהופק אצל הספק' || coalesce(' (מספר ' || left(p_number, 40) || ')', '')
              || ' לא נרשם במערכת, כי העסק לא יכול לרשום אותו כרגע. בדקו אותו אצל הספק ורשמו אותו ידנית.';
  elsif p_kind = 'not_recorded' then
    v_title := 'מסמך הופק אצל ספק החשבוניות ולא נרשם';
    v_body := 'מסמך שהופק אצל הספק' || coalesce(' (מספר ' || left(p_number, 40) || ')', '')
              || ' לא נרשם במערכת, כי מי שביקש אותו כבר לא חבר פעיל בעסק. בדקו אותו אצל הספק ורשמו אותו ידנית.';
  else
    v_title := 'מסמך הופק אצל ספק החשבוניות ולא נרשם';
    v_body := 'בקשת הפקה שנסגרה הופקה בכל זאת אצל הספק' || coalesce(' (מספר ' || left(p_number, 40) || ')', '')
              || ', ולא נרשמה במערכת. בדקו אותה אצל הספק ורשמו אותה ידנית.';
  end if;
  insert into public.notifications (organization_id, user_id, type, title, body)
  select m.organization_id, m.user_id, 'system', v_title, v_body
    from public.memberships m
   where m.organization_id = p_req.organization_id and m.status = 'active'
     -- SUB-02 / LNK-04: a server-made request tells the person it names (never its actor)
     and (m.role in ('owner', 'admin') or m.user_id = coalesce(p_req.requested_by, p_req.notify_user_id));
end;
$$;
revoke all on function app.invoice_issue_late_notice(app.invoice_issue_requests, text, text) from public, anon, authenticated, service_role;

-- app.document_message_notice: 021339's body, the person a server request names
create or replace function app.document_message_notice(p_doc public.accounting_documents, p_req app.invoice_issue_requests,
                                                       p_outcome text) returns void
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_title text := 'מסמך לא נשלח ללקוח';
  v_body text;
  v_provider boolean := coalesce(p_req.payload ->> 'delivery', 'system') = 'provider';
begin
  v_body := btrim(app.document_type_label(p_doc.doc_type) || coalesce(' ' || left(p_doc.number, 40), ''))
            || ' הופק ולא נשלח ללקוח, '
            || case p_outcome
                 when 'no_customer' then 'כי אין למסמך נמען. '
                 when 'no_address' then 'כי לנמען אין אימייל ואין טלפון. '
                 when 'no_sms' then case when not coalesce(app.org_has_feature(p_doc.organization_id, 'sms'), false)
                                         then 'כי לנמען אין אימייל, ושליחת SMS אינה כלולה בחבילה של העסק. '
                                         else 'כי לנמען אין אימייל, ואין לעסק יתרת SMS. ' end
                 when 'not_sent_consent' then 'כי הנמען ביקש לא לקבל הודעות. '
                 when 'not_sent_sms_balance' then 'כי יתרת ה-SMS של העסק נגמרה לפני השליחה. '
                 when 'not_sent_other' then 'כי ההודעה אליו לא יצאה. '
                 when 'templates_full' then 'כי רשימת התבניות מלאה (50). '
                 when 'no_template' then 'כי תבנית ההודעה למסמכים כבויה או לא תקינה. '
                 else 'כי העסק לא יכול לשלוח אותו כרגע. ' end
            || case p_outcome
                 -- owner (457) א
                 when 'templates_full' then 'מחקו תבנית שלא בשימוש כדי שמסמכים יישלחו ללקוחות אוטומטית.'
                 when 'no_sms' then case when not coalesce(app.org_has_feature(p_doc.organization_id, 'sms'), false)
                                         then 'הוסיפו ללקוח אימייל ושלחו אותו מכרטיס המסמכים.'
                                         else 'טענו יתרת SMS, או הוסיפו ללקוח אימייל ושלחו אותו מכרטיס המסמכים.' end
                 when 'not_sent_sms_balance' then 'טענו יתרת SMS, או הוסיפו ללקוח אימייל ושלחו אותו מכרטיס המסמכים.'
                 -- a card send to a blocked address is refused too
                 when 'not_sent_consent' then 'הכתובת חסומה לשליחה. אפשר לשלוח ללקוח בדרך אחרת.'
                 -- under 'provider' the card's email from the system is refused (document_message:provider_delivery)
                 when 'no_address' then case when v_provider then 'הוסיפו ללקוח אימייל ושלחו אותו מאתר ספק החשבוניות.'
                                             else 'הוסיפו ללקוח אימייל או טלפון ושלחו אותו מכרטיס המסמכים.' end
                 else case when v_provider then 'שלחו אותו מאתר ספק החשבוניות.'
                           else 'אפשר לשלוח אותו מכרטיס המסמכים.' end end;
  -- SUB-02 / LNK-04: a server-made request tells the person it names (never its actor), else the owners and admins
  if exists (select 1 from public.memberships m
              where m.organization_id = p_doc.organization_id and m.user_id = coalesce(p_req.requested_by, p_req.notify_user_id)
                and m.status = 'active') then
    insert into public.notifications (organization_id, user_id, type, title, body)
    values (p_doc.organization_id, coalesce(p_req.requested_by, p_req.notify_user_id), 'system', v_title, v_body);
  else
    insert into public.notifications (organization_id, user_id, type, title, body)
    select m.organization_id, m.user_id, 'system', v_title, v_body
      from public.memberships m
     where m.organization_id = p_doc.organization_id and m.status = 'active' and m.role in ('owner', 'admin');
  end if;
end;
$$;
revoke all on function app.document_message_notice(public.accounting_documents, app.invoice_issue_requests, text)
  from public, anon, authenticated, service_role;

-- public.invoice_issue_claim: 021379's body (RVW-138) plus no requester_gone for a server request and the cycle rule (M2)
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
    -- SUB-02 / LNK-04: a server-made request has no requester to be gone
    when v_req.requested_by_server is null
         and not exists (select 1 from public.memberships m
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
    -- lead's review M2: a recurring cycle's server request only while its cycle still waits without a document, its billing
    -- is active and the business still asks for cycle documents with the recurring_billing key
    when v_req.requested_by_server = 'recurring_cycle'
         and not app.invoice_issue_cycle_open(v_req.organization_id, v_req.source ->> 'id')
      then 'recurring_cycle:closed'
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
  -- RVW-138: the provider emails the document only while the address is not blocked and the business does not pause its
  -- customer sending, judged now; a request stored true becomes false and the document takes our path (the queue's rules)
  if v_req.payload ->> 'send_email' = 'true'
     and not app.document_provider_may_email(v_req.organization_id, v_req.payload -> 'customer' ->> 'email') then
    update app.invoice_issue_requests r set payload = r.payload || jsonb_build_object('send_email', false)
     where r.id = v_req.id
    returning * into v_req;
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

-- public.invoice_issue_record: 021360's body plus no requester_gone for a server request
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
                 -- SUB-02 / LNK-04: a server-made request is recorded as the server (no maker)
                 when v_req.requested_by_server is null
                      and not exists (select 1 from public.memberships m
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
