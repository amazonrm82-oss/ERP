-- =============================================================================
-- PL-04: a special customer price is its own price source on a document line (owner's answer (914) א, 27 December 2026)
-- =============================================================================
-- 021655 stored a special price taken by a line as the person's own price (price_source 'manual'). Now, like a price list's
-- price (PL-03):
-- * price_source takes 'customer_price' ("מחיר ללקוח") on deal_lines, quote_lines and order_lines (and on
--   recurring_billing_lines, which copy a deal's lines as they are). The old checks *_price_source_check are replaced by
--   *_price_source_known (not valid here, validated in 20261006021738_customer_price_source_validate.sql).
-- * customer_price_id (insert and update grants; composite FK to customer_prices, on delete set null of the column, partial
--   index) names the special price the line was priced by; only a 'customer_price' line names one (*_customer_price_source).
--   A server copy (a version, a duplicate, an order from a quote, a deal from an accepted quote) keeps the source and not the
--   reference, like a removed price list's name: the line still says it was priced by the customer's price.
-- * The claim is judged on the server for a person's write (INVOKER triggers <table>_zy_customer_price, current_user
--   'authenticated', after each table's own check trigger; FLD-11's split, so definer copies are never judged), when the
--   line takes the source, its reference changes, or its price changes while it keeps the source: the plan key
--   customer_prices (hint feature:customer_prices), a product line, and app.customer_price_claim_problem (DEFINER, granted
--   to authenticated for the triggers; a member of the business only): the special price exists, is for the line's product,
--   belongs to the document's customer (its contact or company, the deal's contact or company, or one of those contacts'
--   companies), applies today in the business's zone, and the line's unit price equals it carried into the document's VAT
--   mode (app.product_line_price at the business's rate, else the platform's rate of the day). Refused with hint
--   'customer_price:claim'.
-- * Approvals (APR-01 / DSC-02) judge it like a price list's price: app.approval_line_reference (DEFINER, no grants) uses the
--   special price as the reference only while it applies today to the approval customer and the line's price is not below
--   it; otherwise app.approval_reference_price (unchanged: the line's list or the catalog). app.quote_line_reference_price,
--   app.order_discount_parts and app.deal_discount_parts_of (021422/021446's bodies, the call only) and app.deal_lines_json
--   (021422's body; the key is added only to a line that names a special price, so every other deal's JSON is unchanged) are
--   redefined.
-- No destructive statement on data (two old check constraints are replaced), no row removal, no escaped code point; every
-- statement is safe to run twice.

alter table public.deal_lines add column if not exists customer_price_id uuid;
grant insert (customer_price_id), update (customer_price_id) on public.deal_lines to authenticated;
create index if not exists deal_lines_customer_price_idx on public.deal_lines (organization_id, customer_price_id) where customer_price_id is not null;
alter table public.quote_lines add column if not exists customer_price_id uuid;
grant insert (customer_price_id), update (customer_price_id) on public.quote_lines to authenticated;
create index if not exists quote_lines_customer_price_idx on public.quote_lines (organization_id, customer_price_id) where customer_price_id is not null;
alter table public.order_lines add column if not exists customer_price_id uuid;
grant insert (customer_price_id), update (customer_price_id) on public.order_lines to authenticated;
create index if not exists order_lines_customer_price_idx on public.order_lines (organization_id, customer_price_id) where customer_price_id is not null;

do $$
begin
  if exists (select 1 from pg_constraint where conname = 'deal_lines_price_source_check' and conrelid = 'public.deal_lines'::regclass) then
    alter table public.deal_lines drop constraint deal_lines_price_source_check;
  end if;
  if not exists (select 1 from pg_constraint where conname = 'deal_lines_price_source_known' and conrelid = 'public.deal_lines'::regclass) then
    alter table public.deal_lines add constraint deal_lines_price_source_known
      check (price_source in ('product', 'price_list', 'manual', 'customer_price')) not valid;
  end if;
  if exists (select 1 from pg_constraint where conname = 'quote_lines_price_source_check' and conrelid = 'public.quote_lines'::regclass) then
    alter table public.quote_lines drop constraint quote_lines_price_source_check;
  end if;
  if not exists (select 1 from pg_constraint where conname = 'quote_lines_price_source_known' and conrelid = 'public.quote_lines'::regclass) then
    alter table public.quote_lines add constraint quote_lines_price_source_known
      check (price_source in ('product', 'price_list', 'manual', 'customer_price')) not valid;
  end if;
  if exists (select 1 from pg_constraint where conname = 'order_lines_price_source_check' and conrelid = 'public.order_lines'::regclass) then
    alter table public.order_lines drop constraint order_lines_price_source_check;
  end if;
  if not exists (select 1 from pg_constraint where conname = 'order_lines_price_source_known' and conrelid = 'public.order_lines'::regclass) then
    alter table public.order_lines add constraint order_lines_price_source_known
      check (price_source in ('product', 'price_list', 'manual', 'customer_price')) not valid;
  end if;
  if exists (select 1 from pg_constraint where conname = 'recurring_billing_lines_price_source_check' and conrelid = 'public.recurring_billing_lines'::regclass) then
    alter table public.recurring_billing_lines drop constraint recurring_billing_lines_price_source_check;
  end if;
  if not exists (select 1 from pg_constraint where conname = 'recurring_billing_lines_price_source_known' and conrelid = 'public.recurring_billing_lines'::regclass) then
    alter table public.recurring_billing_lines add constraint recurring_billing_lines_price_source_known
      check (price_source in ('product', 'price_list', 'manual', 'customer_price')) not valid;
  end if;
  if not exists (select 1 from pg_constraint where conname = 'deal_lines_customer_price_fk') then
    alter table public.deal_lines add constraint deal_lines_customer_price_fk foreign key (organization_id, customer_price_id)
      references public.customer_prices (organization_id, id) on delete set null (customer_price_id) not valid;
  end if;
  if not exists (select 1 from pg_constraint where conname = 'deal_lines_customer_price_source') then
    alter table public.deal_lines add constraint deal_lines_customer_price_source
      check (price_source = 'customer_price' or customer_price_id is null) not valid;
  end if;
  if not exists (select 1 from pg_constraint where conname = 'quote_lines_customer_price_fk') then
    alter table public.quote_lines add constraint quote_lines_customer_price_fk foreign key (organization_id, customer_price_id)
      references public.customer_prices (organization_id, id) on delete set null (customer_price_id) not valid;
  end if;
  if not exists (select 1 from pg_constraint where conname = 'quote_lines_customer_price_source') then
    alter table public.quote_lines add constraint quote_lines_customer_price_source
      check (price_source = 'customer_price' or customer_price_id is null) not valid;
  end if;
  if not exists (select 1 from pg_constraint where conname = 'order_lines_customer_price_fk') then
    alter table public.order_lines add constraint order_lines_customer_price_fk foreign key (organization_id, customer_price_id)
      references public.customer_prices (organization_id, id) on delete set null (customer_price_id) not valid;
  end if;
  if not exists (select 1 from pg_constraint where conname = 'order_lines_customer_price_source') then
    alter table public.order_lines add constraint order_lines_customer_price_source
      check (price_source = 'customer_price' or customer_price_id is null) not valid;
  end if;
end;
$$;

-- ----------------------------------------------------------------------------
-- The claim
-- ----------------------------------------------------------------------------
create or replace function app.customer_price_claim_problem(p_org uuid, p_product uuid, p_customer_price uuid, p_deal uuid,
                                                            p_contact uuid, p_company uuid, p_unit bigint, p_mode boolean)
returns text
language plpgsql stable security definer
set search_path = ''
as $$
declare
  v_price public.customer_prices%rowtype;
  v_kind text;
  v_day date;
  v_rate integer;
  v_contacts uuid[];
  v_companies uuid[];
  v_expected bigint;
begin
  if p_org is null or not app.is_member(p_org) then
    return 'claim';
  end if;
  if p_product is null or p_customer_price is null then
    return 'claim';
  end if;
  select c.* into v_price from public.customer_prices c where c.organization_id = p_org and c.id = p_customer_price;
  if not found or v_price.product_id <> p_product then
    return 'claim';
  end if;
  -- the document's customer: its own contact and company, its deal's, and those contacts' companies
  select array_remove(array[p_contact, d.contact_id], null), array_remove(array[p_company, d.company_id], null)
    into v_contacts, v_companies
    from (select 1) one
    left join public.deals d on p_deal is not null and d.organization_id = p_org and d.id = p_deal;
  v_companies := v_companies || coalesce((select array_agg(c.company_id) from public.contacts c
                                           where c.organization_id = p_org and c.id = any (v_contacts) and c.company_id is not null), '{}');
  if not (v_price.contact_id = any (v_contacts) or v_price.company_id = any (v_companies)) then
    return 'claim';
  end if;
  v_day := (now() at time zone app.intake_zone((select o.timezone from public.organizations o where o.id = p_org)))::date;
  if (v_price.valid_from is not null and v_price.valid_from > v_day) or (v_price.valid_to is not null and v_price.valid_to < v_day) then
    return 'claim';
  end if;
  select p.vat_kind into v_kind from public.products p where p.organization_id = p_org and p.id = p_product;
  v_rate := greatest(coalesce(app.org_document_vat_rate(p_org, v_day), app.vat_rate_at(v_day), 0), 0);
  v_expected := app.product_line_price(v_price.price_agorot, v_kind = 'taxable' and v_price.price_includes_vat, v_kind,
                                       coalesce(p_mode, false), v_rate);
  if p_unit is distinct from v_expected then
    return 'claim';
  end if;
  return null;
end;
$$;
revoke all on function app.customer_price_claim_problem(uuid, uuid, uuid, uuid, uuid, uuid, bigint, boolean) from public, anon, service_role;
grant execute on function app.customer_price_claim_problem(uuid, uuid, uuid, uuid, uuid, uuid, bigint, boolean) to authenticated;

-- whether a write takes, moves or reprices a special-price claim (a person's write only)
create or replace function app.customer_price_claimed(p_op text, p_new_source text, p_old_source text, p_new_ref uuid, p_old_ref uuid,
                                                      p_new_unit bigint, p_old_unit bigint)
returns boolean
language sql immutable
set search_path = ''
as $$
  select p_new_source = 'customer_price'
     and (p_op = 'INSERT' or p_old_source is distinct from 'customer_price' or p_new_ref is distinct from p_old_ref
          or p_new_unit is distinct from p_old_unit)
$$;
revoke all on function app.customer_price_claimed(text, text, text, uuid, uuid, bigint, bigint) from public, anon;
grant execute on function app.customer_price_claimed(text, text, text, uuid, uuid, bigint, bigint) to authenticated, service_role;

create or replace function app.deal_lines_customer_price() returns trigger
language plpgsql security invoker
set search_path = ''
as $$
declare
  v_deal record;
begin
  if current_user <> 'authenticated'
     or not app.customer_price_claimed(tg_op, new.price_source, case when tg_op = 'UPDATE' then old.price_source end,
                                       new.customer_price_id, case when tg_op = 'UPDATE' then old.customer_price_id end,
                                       new.unit_price_agorot, case when tg_op = 'UPDATE' then old.unit_price_agorot end) then
    return new;
  end if;
  if not app.org_has_feature(new.organization_id, 'customer_prices') then
    raise exception 'special prices are not in this plan' using errcode = 'P0001', hint = 'feature:customer_prices';
  end if;
  select d.contact_id, d.company_id into v_deal from public.deals d where d.organization_id = new.organization_id and d.id = new.deal_id;
  if app.customer_price_claim_problem(new.organization_id, new.product_id, new.customer_price_id, new.deal_id,
                                      v_deal.contact_id, v_deal.company_id, new.unit_price_agorot, new.price_includes_vat) is not null then
    raise exception 'the special price does not apply to this line' using errcode = 'P0001', hint = 'customer_price:claim';
  end if;
  return new;
end;
$$;
revoke all on function app.deal_lines_customer_price() from public, anon;
grant execute on function app.deal_lines_customer_price() to authenticated;

create or replace function app.quote_lines_customer_price() returns trigger
language plpgsql security invoker
set search_path = ''
as $$
declare
  v_doc record;
begin
  if current_user <> 'authenticated'
     or not app.customer_price_claimed(tg_op, new.price_source, case when tg_op = 'UPDATE' then old.price_source end,
                                       new.customer_price_id, case when tg_op = 'UPDATE' then old.customer_price_id end,
                                       new.unit_price_agorot, case when tg_op = 'UPDATE' then old.unit_price_agorot end) then
    return new;
  end if;
  if not app.org_has_feature(new.organization_id, 'customer_prices') then
    raise exception 'special prices are not in this plan' using errcode = 'P0001', hint = 'feature:customer_prices';
  end if;
  select q.deal_id, q.contact_id, q.company_id, q.prices_include_vat into v_doc
    from public.quotes q where q.organization_id = new.organization_id and q.id = new.quote_id;
  if app.customer_price_claim_problem(new.organization_id, new.product_id, new.customer_price_id, v_doc.deal_id,
                                      v_doc.contact_id, v_doc.company_id, new.unit_price_agorot, v_doc.prices_include_vat) is not null then
    raise exception 'the special price does not apply to this line' using errcode = 'P0001', hint = 'customer_price:claim';
  end if;
  return new;
end;
$$;
revoke all on function app.quote_lines_customer_price() from public, anon;
grant execute on function app.quote_lines_customer_price() to authenticated;

create or replace function app.order_lines_customer_price() returns trigger
language plpgsql security invoker
set search_path = ''
as $$
declare
  v_doc record;
begin
  if current_user <> 'authenticated'
     or not app.customer_price_claimed(tg_op, new.price_source, case when tg_op = 'UPDATE' then old.price_source end,
                                       new.customer_price_id, case when tg_op = 'UPDATE' then old.customer_price_id end,
                                       new.unit_price_agorot, case when tg_op = 'UPDATE' then old.unit_price_agorot end) then
    return new;
  end if;
  if not app.org_has_feature(new.organization_id, 'customer_prices') then
    raise exception 'special prices are not in this plan' using errcode = 'P0001', hint = 'feature:customer_prices';
  end if;
  select o.deal_id, o.contact_id, o.company_id, o.prices_include_vat into v_doc
    from public.orders o where o.organization_id = new.organization_id and o.id = new.order_id;
  if app.customer_price_claim_problem(new.organization_id, new.product_id, new.customer_price_id, v_doc.deal_id,
                                      v_doc.contact_id, v_doc.company_id, new.unit_price_agorot, v_doc.prices_include_vat) is not null then
    raise exception 'the special price does not apply to this line' using errcode = 'P0001', hint = 'customer_price:claim';
  end if;
  return new;
end;
$$;
revoke all on function app.order_lines_customer_price() from public, anon;
grant execute on function app.order_lines_customer_price() to authenticated;

create or replace trigger deal_lines_zy_customer_price before insert or update on public.deal_lines
  for each row execute function app.deal_lines_customer_price();
create or replace trigger quote_lines_zy_customer_price before insert or update on public.quote_lines
  for each row execute function app.quote_lines_customer_price();
create or replace trigger order_lines_zy_customer_price before insert or update on public.order_lines
  for each row execute function app.order_lines_customer_price();

-- ----------------------------------------------------------------------------
-- Approvals: the special price is a reference like a price list's
-- ----------------------------------------------------------------------------
create or replace function app.approval_line_reference(p_org uuid, p_product uuid, p_line_list uuid, p_customer_price uuid,
                                                       p_quantity numeric, p_unit bigint, p_day date, p_mode boolean,
                                                       p_rate integer, p_contact uuid, p_company uuid)
returns bigint
language plpgsql stable security definer
set search_path = ''
as $$
declare
  v_price public.customer_prices%rowtype;
  v_kind text;
  v_special bigint;
  v_contact_company uuid;
begin
  if p_customer_price is not null and p_product is not null and app.org_has_feature(p_org, 'customer_prices') then
    select c.* into v_price from public.customer_prices c where c.organization_id = p_org and c.id = p_customer_price;
    if found and v_price.product_id = p_product
       and (v_price.valid_from is null or v_price.valid_from <= p_day) and (v_price.valid_to is null or v_price.valid_to >= p_day) then
      select ct.company_id into v_contact_company from public.contacts ct where ct.organization_id = p_org and ct.id = p_contact;
      if v_price.contact_id = p_contact or v_price.company_id = p_company or v_price.company_id = v_contact_company then
        select p.vat_kind into v_kind from public.products p where p.organization_id = p_org and p.id = p_product;
        v_special := app.product_line_price(v_price.price_agorot, v_kind = 'taxable' and v_price.price_includes_vat, v_kind,
                                            coalesce(p_mode, false), greatest(coalesce(p_rate, 0), 0));
        if p_unit >= v_special then
          return v_special;
        end if;
      end if;
    end if;
  end if;
  return app.approval_reference_price(p_org, p_product, p_line_list, p_quantity, p_unit, p_day, p_mode, p_rate, p_contact, p_company);
end;
$$;
revoke all on function app.approval_line_reference(uuid, uuid, uuid, uuid, numeric, bigint, date, boolean, integer, uuid, uuid)
  from public, anon, authenticated, service_role;

-- app.quote_line_reference_price: 021446's body, the call only
CREATE OR REPLACE FUNCTION app.quote_line_reference_price(p_quote quotes, p_line quote_lines)
 RETURNS bigint
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
  select app.approval_line_reference(p_quote.organization_id, p_line.product_id, p_line.price_list_id, p_line.customer_price_id,
                                      p_line.quantity,
                                      p_line.unit_price_agorot,
                                      (now() at time zone app.intake_zone((select o.timezone from public.organizations o
                                                                           where o.id = p_quote.organization_id)))::date,
                                      p_quote.prices_include_vat,
                                      -- RVW-157: the deal's customer on a deal's quote
                                      greatest(coalesce(p_quote.vat_rate_bp, 0), 0), c.contact_id, c.company_id)
    from app.approval_customer(p_quote.organization_id, p_quote.deal_id, p_quote.contact_id, p_quote.company_id) c
$function$;
revoke all on function app.quote_line_reference_price(public.quotes, public.quote_lines) from public, anon, authenticated, service_role;

-- app.order_discount_parts: 021446's body, the call only
CREATE OR REPLACE FUNCTION app.order_discount_parts(p_order orders, OUT gross numeric, OUT given numeric, OUT below numeric, OUT net numeric, OUT readable boolean)
 RETURNS record
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_lines jsonb;
  v_totals jsonb;
  -- second review, item 5: a list's validity is judged on the day of the check (today in the business's zone)
  v_day date := (now() at time zone app.intake_zone((select o.timezone from public.organizations o
                                                     where o.id = p_order.organization_id)))::date;
  -- RVW-157: the deal's customer on a deal's order
  v_customer record;
begin
  gross := 0; given := 0; below := 0; net := 0; readable := false;
  -- RVW-157
  select * into v_customer from app.approval_customer(p_order.organization_id, p_order.deal_id, p_order.contact_id, p_order.company_id);
  select coalesce(jsonb_agg(jsonb_build_object(
           'quantity', l.quantity, 'unit_price_agorot', l.unit_price_agorot, 'discount_bp', l.discount_bp,
           'discount_agorot', l.discount_agorot, 'vat_exempt', l.vat_exempt) order by l.position, l.id), '[]'::jsonb),
         coalesce(sum(greatest(round((coalesce(app.approval_line_reference(p_order.organization_id, l.product_id, l.price_list_id, l.customer_price_id,
                                                                            l.quantity, l.unit_price_agorot, v_day,
                                                                            p_order.prices_include_vat, p_order.vat_rate_bp,
                                                                            v_customer.contact_id, v_customer.company_id),
                                               l.unit_price_agorot) - l.unit_price_agorot)::numeric * l.quantity), 0)), 0)
    into v_lines, below
    from public.order_lines l
   where l.organization_id = p_order.organization_id and l.order_id = p_order.id and l.kind = 'item';
  begin
    v_totals := app.document_totals(v_lines, greatest(coalesce(p_order.vat_rate_bp, 0), 0), p_order.prices_include_vat,
                                    p_order.discount_bp, p_order.discount_agorot);
  exception when sqlstate '22023' then
    return;
  end;
  select coalesce(sum((e.value ->> 'amount_agorot')::numeric), 0) into gross from jsonb_array_elements(v_totals -> 'lines') e;
  given := greatest(gross - ((v_totals ->> 'subtotal_agorot')::numeric - (v_totals ->> 'document_discount_agorot')::numeric), 0)
           + below;
  gross := gross + below;
  net := (v_totals ->> 'net_total_agorot')::numeric;
  readable := true;
end;
$function$;
revoke all on function app.order_discount_parts(public.orders) from public, anon, authenticated, service_role;

-- app.deal_discount_parts_of: 021446's body, the call only
CREATE OR REPLACE FUNCTION app.deal_discount_parts_of(p_org uuid, p_lines jsonb, p_contact uuid, p_company uuid, OUT gross numeric, OUT given numeric, OUT below numeric, OUT net numeric, OUT readable boolean)
 RETURNS record
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_lines jsonb;
  v_totals jsonb;
  v_mode boolean;
  v_day date;
  v_rate integer;
begin
  gross := 0; given := 0; below := 0; net := 0; readable := false;
  v_day := (now() at time zone app.intake_zone((select o.timezone from public.organizations o where o.id = p_org)))::date;
  v_rate := coalesce(app.org_document_vat_rate(p_org, v_day), 0);
  select coalesce(bool_or((e.value ->> 'price_includes_vat')::boolean), false) into v_mode
    from jsonb_array_elements(coalesce(p_lines, '[]'::jsonb)) e;
  select coalesce(jsonb_agg(jsonb_build_object(
           'quantity', (e.value ->> 'quantity')::numeric, 'unit_price_agorot', (e.value ->> 'unit_price_agorot')::bigint,
           'discount_bp', (e.value ->> 'discount_bp')::integer, 'discount_agorot', (e.value ->> 'discount_agorot')::bigint,
           'vat_exempt', coalesce((e.value ->> 'vat_exempt')::boolean, false)) order by (e.value ->> 'n')::numeric), '[]'::jsonb),
         coalesce(sum(greatest(round((coalesce(app.approval_line_reference(p_org, (e.value ->> 'product_id')::uuid,
                                                                            (e.value ->> 'price_list_id')::uuid,
                                                                            (e.value ->> 'customer_price_id')::uuid,
                                                                            (e.value ->> 'quantity')::numeric,
                                                                            (e.value ->> 'unit_price_agorot')::bigint,
                                                                            v_day, v_mode, v_rate, p_contact, p_company),
                                               (e.value ->> 'unit_price_agorot')::bigint)
                                      - (e.value ->> 'unit_price_agorot')::bigint)::numeric
                                     * (e.value ->> 'quantity')::numeric), 0)), 0)
    into v_lines, below
    from jsonb_array_elements(coalesce(p_lines, '[]'::jsonb)) e;
  begin
    v_totals := app.document_totals(v_lines, v_rate, v_mode, null, null);
  exception when sqlstate '22023' then
    return;
  end;
  select coalesce(sum((e.value ->> 'amount_agorot')::numeric), 0) into gross from jsonb_array_elements(v_totals -> 'lines') e;
  given := greatest(gross - (v_totals ->> 'subtotal_agorot')::numeric, 0) + below;
  gross := gross + below;
  net := (v_totals ->> 'net_total_agorot')::numeric;
  readable := true;
end;
$function$;
revoke all on function app.deal_discount_parts_of(uuid, jsonb, uuid, uuid) from public, anon, authenticated, service_role;

-- app.deal_lines_json: 021422's body plus the special price's key on a line that names one
CREATE OR REPLACE FUNCTION app.deal_lines_json(p_org uuid, p_deal uuid)
 RETURNS jsonb
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
  select coalesce(jsonb_agg(jsonb_build_object(
           'id', l.id, 'product_id', l.product_id, 'price_list_id', l.price_list_id, 'quantity', l.quantity,
           'unit_price_agorot', l.unit_price_agorot, 'discount_bp', l.discount_bp, 'discount_agorot', l.discount_agorot,
           'vat_exempt', l.vat_exempt, 'price_includes_vat', l.price_includes_vat, 'n', l.position::numeric * 1e9)
           -- PL-04 (owner (914) א): the line's special price, only when it names one (every other line keeps its JSON)
           || case when l.customer_price_id is not null then jsonb_build_object('customer_price_id', l.customer_price_id)
                   else '{}'::jsonb end
         order by l.position, l.id), '[]'::jsonb)
    from public.deal_lines l
   where l.organization_id = p_org and l.deal_id = p_deal
$function$;
revoke all on function app.deal_lines_json(uuid, uuid) from public, anon, authenticated, service_role;

notify pgrst, 'reload schema';
