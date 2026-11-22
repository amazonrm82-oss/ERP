-- RVW-124 (weekly review 19 November 2026), owner (452) ב: caps on opening invoice issue requests (DOC-07, and DOC-14's credit
-- requests, which are rows of the same table and the same job kind). With a real provider every request is an accounting
-- document that cannot be taken back, so a looping client must stop in the database:
-- * at most 30 new requests per person per hour in a business (hint invoice_issue:rate), and
-- * at most 200 new requests per business per day, a calendar day in the business's time zone (hint invoice_issue:daily).
-- A repeated idempotency key, and a reload that gets its pending request back, answer before the caps and never count; a
-- blocked answer (DOC-08's missing details) writes nothing and counts nothing. The caps are judged under one advisory lock per
-- business, taken after every other lock of the two openers (the key's, the source's or the original's), so two openers
-- never pass a cap together and the lock order has no cycle.
-- The platform owner may set other caps for one business: app.invoice_issue_caps (RLS on, no grants, one row per business,
-- cascading with it), written only by public.platform_set_invoice_issue_cap (owner, aal2; both caps always given, null = the
-- default, else 1..10,000; logged invoice_issue.cap with the numbers only) and read by public.platform_invoice_issue_cap (every platform
-- role). app.invoice_issue_open and app.invoice_credit_open are 021313's and 021314's bodies plus one call before the insert.
-- Safe to run twice.

create table if not exists app.invoice_issue_caps (
  organization_id  uuid primary key references public.organizations (id) on delete cascade,
  daily_cap        integer check (daily_cap is null or daily_cap between 1 and 10000),
  hourly_cap       integer check (hourly_cap is null or hourly_cap between 1 and 10000),
  updated_by       uuid,
  updated_at       timestamptz not null default now()
);
alter table app.invoice_issue_caps enable row level security;
revoke all on app.invoice_issue_caps from public, anon, authenticated, service_role;

-- the business's requests of a day, and a person's requests of an hour (every status: invoice_issue_requests_open_idx covers
-- pending requests only), are counted through these two indexes
create index if not exists invoice_issue_requests_created_idx on app.invoice_issue_requests (organization_id, created_at);
create index if not exists invoice_issue_requests_requester_created_idx
  on app.invoice_issue_requests (organization_id, requested_by, created_at);

create or replace function app.invoice_issue_hourly_cap_default() returns integer
language sql immutable
set search_path = ''
as $$ select 30 $$;
revoke all on function app.invoice_issue_hourly_cap_default() from public, anon, authenticated, service_role;

create or replace function app.invoice_issue_daily_cap_default() returns integer
language sql immutable
set search_path = ''
as $$ select 200 $$;
revoke all on function app.invoice_issue_daily_cap_default() from public, anon, authenticated, service_role;

-- The caps in force for a business: its override, else the defaults
create or replace function app.invoice_issue_caps_of(p_org uuid, out hourly integer, out daily integer)
language sql stable security definer
set search_path = ''
as $$
  select coalesce((select c.hourly_cap from app.invoice_issue_caps c where c.organization_id = p_org), app.invoice_issue_hourly_cap_default()),
         coalesce((select c.daily_cap from app.invoice_issue_caps c where c.organization_id = p_org), app.invoice_issue_daily_cap_default())
$$;
revoke all on function app.invoice_issue_caps_of(uuid) from public, anon, authenticated, service_role;

-- Called by the two openers right before they insert a new request (the caller's own rights were checked first)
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
       where r.organization_id = p_org and r.created_at >= v_day_start) >= v_caps.daily then
    raise exception 'the business reached its daily invoice requests' using errcode = 'P0001', hint = 'invoice_issue:daily';
  end if;
end;
$$;
revoke all on function app.invoice_issue_cap_take(uuid) from public, anon, authenticated, service_role;

-- The platform owner sets a business's caps (null = the default). Both are always sent, so a call never resets one by omission
create or replace function public.platform_set_invoice_issue_cap(p_org uuid, p_daily integer, p_hourly integer)
returns jsonb
language plpgsql volatile security definer
set search_path = ''
as $$
begin
  perform app.require_platform(array['owner']);
  if (p_daily is not null and p_daily not between 1 and 10000) or (p_hourly is not null and p_hourly not between 1 and 10000) then
    raise exception 'a cap is 1 to 10,000, or empty for the default' using errcode = '22023', hint = 'invoice_issue_cap:range';
  end if;
  if not exists (select 1 from public.organizations o where o.id = p_org and o.deleted_at is null) then
    raise exception 'business not found' using errcode = 'P0002';
  end if;
  insert into app.invoice_issue_caps (organization_id, daily_cap, hourly_cap, updated_by, updated_at)
  values (p_org, p_daily, p_hourly, auth.uid(), now())
  on conflict (organization_id) do update
    set daily_cap = excluded.daily_cap, hourly_cap = excluded.hourly_cap, updated_by = excluded.updated_by, updated_at = now();
  perform app.log_platform('invoice_issue.cap', p_org, jsonb_build_object('daily', p_daily, 'hourly', p_hourly));
  return public.platform_invoice_issue_cap(p_org);
end;
$$;
revoke all on function public.platform_set_invoice_issue_cap(uuid, integer, integer) from public, anon;
grant execute on function public.platform_set_invoice_issue_cap(uuid, integer, integer) to authenticated;

-- Staff read a business's caps: the numbers in force, the override, and today's and this hour's counts
create or replace function public.platform_invoice_issue_cap(p_org uuid) returns jsonb
language plpgsql stable security definer
set search_path = ''
as $$
declare
  v_row app.invoice_issue_caps;
  v_caps record;
  v_zone text;
  v_today bigint;
begin
  perform app.require_platform(array['support', 'finance', 'readonly']);
  select * into v_row from app.invoice_issue_caps c where c.organization_id = p_org;
  select * into v_caps from app.invoice_issue_caps_of(p_org);
  select app.intake_zone(o.timezone) into v_zone from public.organizations o where o.id = p_org;
  v_zone := coalesce(v_zone, 'Asia/Jerusalem');
  select count(*) into v_today from app.invoice_issue_requests r
   where r.organization_id = p_org and r.created_at >= ((now() at time zone v_zone)::date)::timestamp at time zone v_zone;
  return jsonb_build_object(
    'daily', v_caps.daily, 'hourly', v_caps.hourly,
    'daily_override', v_row.daily_cap, 'hourly_override', v_row.hourly_cap,
    'daily_default', app.invoice_issue_daily_cap_default(), 'hourly_default', app.invoice_issue_hourly_cap_default(),
    'today', v_today, 'updated_at', v_row.updated_at);
end;
$$;
revoke all on function public.platform_invoice_issue_cap(uuid) from public, anon;
grant execute on function public.platform_invoice_issue_cap(uuid) to authenticated;

create or replace function app.invoice_issue_open(p_org uuid, p_key uuid, p_source jsonb, p_doc jsonb) returns jsonb
language plpgsql volatile security definer
set search_path = ''
as $$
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
begin
  perform app.invoice_issuer_check(p_org);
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

  v_payload := jsonb_build_object(
    'doc_type', v_type, 'doc_date', v_date, 'due_date', v_due,
    'locale', v_settings.locale, 'send_email', v_settings.provider_sends_email,
    'customer', v_customer - 'problems', 'lines', v_lines,
    'totals', jsonb_build_object(
      'net_agorot', (v_totals ->> 'net_total_agorot')::bigint, 'vat_agorot', (v_totals ->> 'vat_agorot')::bigint,
      'total_agorot', (v_totals ->> 'total_agorot')::bigint, 'rate_bp', v_rate, 'prices_include_vat', v_gross));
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
$$;
revoke all on function app.invoice_issue_open(uuid, uuid, jsonb, jsonb) from public, anon;
grant execute on function app.invoice_issue_open(uuid, uuid, jsonb, jsonb) to authenticated;

create or replace function app.invoice_credit_open(p_org uuid, p_key uuid, p_document uuid, p_credit jsonb) returns jsonb
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_provider text;
  v_known app.invoice_issue_requests;
  v_settings public.invoice_provider_settings;
  v_doc public.accounting_documents;
  v_room jsonb;
  v_reason text;
  v_left bigint;
  v_vat_left bigint;
  v_amount bigint;
  v_vat bigint;
  v_lines jsonb;
  v_gross boolean := false;
  v_totals jsonb;
  v_today date;
  v_company uuid;
  v_source jsonb;
  v_payload jsonb;
  v_id uuid;
  v_built jsonb;
  v_mixed boolean;
  v_line_gross boolean;
  v_has_lines boolean;
  v_has_amount boolean;
  v_pick jsonb;
  v_line jsonb;
  v_part bigint;
  v_seen text[];
begin
  perform app.invoice_credit_check(p_org);
  if p_key is null or p_document is null then
    raise exception 'a credit needs its key and its original' using errcode = '22023';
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

  if p_credit is null or jsonb_typeof(p_credit) <> 'object' then
    raise exception 'a credit is an object with its reason' using errcode = '22023';
  end if;
  -- one line: runs of white space (line breaks too) fold into one space
  v_reason := btrim(regexp_replace(translate(coalesce(p_credit ->> 'reason', ''), chr(8232) || chr(8233), '  '),
                                    '[[:space:]]+', ' ', 'g'));
  -- no control, direction or zero-width characters (app.document_invisible_class, as other free text; and U+FEFF)
  if v_reason = '' or char_length(v_reason) > 500 or v_reason ~ '[[:cntrl:]]' or v_reason ~ app.document_invisible_class()
     or strpos(v_reason, chr(65279)) > 0 then
    raise exception 'a credit needs its reason, up to 500 characters' using errcode = 'P0001', hint = 'invoice_credit:reason';
  end if;

  -- one credit of an original at a time: what is left is judged under this lock
  perform pg_advisory_xact_lock(hashtextextended('invoice_credit:' || p_org::text || ':' || p_document::text, 0));
  select * into v_doc from public.accounting_documents d where d.organization_id = p_org and d.id = p_document for share;
  v_room := app.invoice_credit_room_of(p_org, p_document);
  if (v_room ->> 'code') = 'nothing_left' then
    raise exception 'nothing is left to credit on this document' using errcode = 'P0001', hint = 'invoice_credit:nothing_left';
  end if;
  if not (v_room ->> 'creditable')::boolean then
    raise exception 'this document is not credited through the provider' using errcode = 'P0001', hint = 'invoice_credit:original';
  end if;
  v_left := (v_room ->> 'left_agorot')::bigint;
  v_vat_left := (v_room ->> 'vat_left_agorot')::bigint;

  v_mixed := coalesce((v_room ->> 'mixed')::boolean, false);
  v_line_gross := (v_room ->> 'gross')::boolean;
  v_has_lines := jsonb_typeof(p_credit -> 'lines') = 'array' and jsonb_array_length(p_credit -> 'lines') > 0;
  v_has_amount := p_credit -> 'amount_agorot' is not null and jsonb_typeof(p_credit -> 'amount_agorot') <> 'null';

  if v_has_lines then
    -- owner (411) ב: a partial credit of an original that mixes exempt and taxable lines is made of chosen lines
    if not v_mixed or v_line_gross is null then
      raise exception 'lines are chosen only on an original that mixes exempt and taxable lines' using errcode = 'P0001',
        hint = 'invoice_credit:lines';
    end if;
    if jsonb_array_length(p_credit -> 'lines') > 200 then
      raise exception 'at most 200 lines' using errcode = 'P0001', hint = 'invoice_credit:lines';
    end if;
    v_lines := '[]'::jsonb;
    v_seen := '{}';
    for v_pick in select x from jsonb_array_elements(p_credit -> 'lines') x loop
      v_line := null;
      if jsonb_typeof(v_pick) = 'object' then
        select l into v_line from jsonb_array_elements(v_room -> 'lines') l where l ->> 'id' = v_pick ->> 'line_id';
      end if;
      if v_line is null or (v_pick ->> 'line_id') = any (v_seen) then
        raise exception 'each chosen line is a line of the original, once' using errcode = 'P0001', hint = 'invoice_credit:lines';
      end if;
      v_seen := v_seen || (v_pick ->> 'line_id');
      if v_pick -> 'amount_agorot' is null or jsonb_typeof(v_pick -> 'amount_agorot') = 'null' then
        v_part := (v_line ->> 'left_agorot')::bigint;
      else
        begin
          v_part := (v_pick ->> 'amount_agorot')::bigint;
        exception when others then
          raise exception 'a line''s amount is whole agorot' using errcode = 'P0001', hint = 'invoice_credit:amount';
        end;
      end if;
      if v_part is null or v_part < 1 or v_part > (v_line ->> 'left_agorot')::bigint then
        raise exception 'a line''s credit is above zero and never more than what is left of it' using errcode = 'P0001',
          hint = 'invoice_credit:amount';
      end if;
      v_lines := v_lines || jsonb_build_array(jsonb_build_object(
        'description', v_line ->> 'description', 'quantity', 1, 'unit_price_agorot', v_part, 'discount_agorot', 0,
        'vat_exempt', (v_line ->> 'vat_exempt')::boolean, 'original_line_id', v_line ->> 'id')
        || case when v_line ->> 'product_id' is not null then jsonb_build_object('product_id', v_line ->> 'product_id') else '{}'::jsonb end);
    end loop;
    v_gross := v_line_gross;
    v_totals := app.document_totals(v_lines, v_doc.vat_rate_bp, v_gross);
    v_amount := (v_totals ->> 'total_agorot')::bigint;
    v_vat := (v_totals ->> 'vat_agorot')::bigint;
    if v_amount < 1 or v_amount > v_left or v_vat > v_vat_left then
      raise exception 'a credit is never more than what is left' using errcode = 'P0001', hint = 'invoice_credit:amount';
    end if;
  else
    if v_has_amount and v_mixed then
      raise exception 'a partial credit of this original is made of chosen lines' using errcode = 'P0001', hint = 'invoice_credit:lines';
    end if;
    if not v_has_amount then
      v_amount := v_left;
    else
      begin
        v_amount := (p_credit ->> 'amount_agorot')::bigint;
      exception when others then
        raise exception 'the credit''s amount is whole agorot' using errcode = 'P0001', hint = 'invoice_credit:amount';
      end;
      if v_amount is null or v_amount < 1 or v_amount > v_left then
        raise exception 'a credit is above zero and never more than what is left' using errcode = 'P0001', hint = 'invoice_credit:amount';
      end if;
    end if;

    -- a full first credit copies the original's lines when they give back exactly its stored totals
    if v_amount = v_doc.amount_agorot then
      select coalesce(jsonb_agg(jsonb_build_object(
               'description', l.description, 'quantity', l.quantity, 'unit_price_agorot', l.unit_price_agorot,
               'discount_agorot', l.discount_agorot, 'vat_exempt', l.vat_exempt, 'original_line_id', l.id)
               || case when l.product_id is not null then jsonb_build_object('product_id', l.product_id) else '{}'::jsonb end
               order by l.position), '[]'::jsonb)
        into v_lines
        from public.accounting_document_lines l where l.organization_id = p_org and l.document_id = p_document;
      if jsonb_array_length(v_lines) > 0 and v_line_gross is not null then
        v_gross := v_line_gross;
        v_totals := app.document_totals(v_lines, v_doc.vat_rate_bp, v_gross);
        v_vat := v_doc.vat_agorot;
      else
        v_lines := null;
      end if;
    end if;
    -- a mixed original's rest: every line's remaining part, when that is exactly what is left
    if v_lines is null and v_mixed and v_line_gross is not null then
      select coalesce(jsonb_agg(jsonb_build_object(
               'description', l ->> 'description', 'quantity', 1, 'unit_price_agorot', (l ->> 'left_agorot')::bigint,
               'discount_agorot', 0, 'vat_exempt', (l ->> 'vat_exempt')::boolean, 'original_line_id', l ->> 'id')
               || case when l ->> 'product_id' is not null then jsonb_build_object('product_id', l ->> 'product_id') else '{}'::jsonb end
               order by (l ->> 'position')::integer), '[]'::jsonb)
        into v_lines
        from jsonb_array_elements(v_room -> 'lines') l where (l ->> 'left_agorot')::bigint > 0;
      v_totals := case when jsonb_array_length(v_lines) > 0 then app.document_totals(v_lines, v_doc.vat_rate_bp, v_line_gross) end;
      if v_totals is not null and (v_totals ->> 'total_agorot')::bigint = v_amount
         and (v_totals ->> 'vat_agorot')::bigint <= v_vat_left then
        v_gross := v_line_gross;
        v_vat := (v_totals ->> 'vat_agorot')::bigint;
      else
        v_lines := null;
        v_totals := null;
      end if;
    end if;
    if v_lines is null or v_totals is null then
      -- the VAT aimed at: none for an exempt original; else what the rate gives the amount, never above the VAT left
      if coalesce(v_doc.vat_agorot, 0) = 0 or coalesce(v_doc.vat_rate_bp, 0) = 0 then
        v_vat := 0;
      else
        v_vat := v_amount - floor((2 * v_amount::numeric * 10000 + (10000 + v_doc.vat_rate_bp)) / (2 * (10000 + v_doc.vat_rate_bp)))::bigint;
        v_vat := greatest(least(v_vat, v_vat_left, v_amount), 0);
      end if;
      -- lines whose app.document_totals is exactly the request's totals (the VAT never above the aimed one)
      v_built := app.invoice_credit_lines(v_amount, v_vat,
                                          v_doc.vat_rate_bp,
                                          case when v_amount = v_doc.amount_agorot then 'זיכוי ל' else 'זיכוי חלקי ל' end
                                          || app.document_type_label(v_doc.doc_type) || ' ' || v_doc.number);
      v_gross := false;
      v_lines := v_built -> 'lines';
      v_vat := (v_built -> 'totals' ->> 'vat_agorot')::bigint;
    end if;
  end if;

  -- the customer of the original: its deal, else its contact (the request's source, for erasure and merge)
  if v_doc.deal_id is null and v_doc.contact_id is null then
    raise exception 'a document belongs to a deal or a contact' using errcode = 'P0001', hint = 'invoice:parent';
  end if;
  if v_doc.contact_id is not null then
    select c.company_id into v_company from public.contacts c where c.organization_id = p_org and c.id = v_doc.contact_id;
  end if;
  if v_company is null and v_doc.deal_id is not null then
    select d.company_id into v_company from public.deals d where d.organization_id = p_org and d.id = v_doc.deal_id;
  end if;
  v_source := jsonb_build_object(
    'kind', case when v_doc.deal_id is not null then 'deal' else 'contact' end,
    'id', coalesce(v_doc.deal_id, v_doc.contact_id), 'deal_id', v_doc.deal_id, 'contact_id', v_doc.contact_id,
    'company_id', v_company, 'order_id', v_doc.order_id, 'quote_id', v_doc.quote_id, 'original_document_id', v_doc.id);

  v_today := (now() at time zone coalesce((select o.timezone from public.organizations o where o.id = p_org), 'Asia/Jerusalem'))::date;
  v_payload := jsonb_build_object(
    'doc_type', 'credit_invoice', 'doc_date', v_today, 'due_date', null,
    'locale', v_settings.locale, 'send_email', v_settings.provider_sends_email,
    'original_document_id', v_doc.id, 'original_provider_document_id', v_doc.provider_document_id,
    'original_number', v_doc.number, 'reason', v_reason, 'lines', v_lines,
    'totals', jsonb_build_object('net_agorot', v_amount - v_vat, 'vat_agorot', v_vat, 'total_agorot', v_amount,
                                 'rate_bp', coalesce(v_doc.vat_rate_bp, 0), 'prices_include_vat', v_gross));
  -- RVW-124, owner (452) ב: a credit request counts in the same caps as any issue request
  perform app.invoice_issue_cap_take(p_org);
  insert into app.invoice_issue_requests (organization_id, idempotency_key, requested_by, provider, source, payload)
  values (p_org, p_key, auth.uid(), v_provider, v_source, v_payload)
  returning id into v_id;
  update app.invoice_issue_requests r
     set job_id = app.enqueue_job(p_org, 'invoice.issue', jsonb_build_object('request_id', v_id::text), now())
   where r.id = v_id;
  return jsonb_build_object('status', 'pending', 'request_id', v_id, 'provider', v_provider, 'request', v_payload);
end;
$$;
revoke all on function app.invoice_credit_open(uuid, uuid, uuid, jsonb) from public, anon;
grant execute on function app.invoice_credit_open(uuid, uuid, uuid, jsonb) to authenticated;
