-- Review of (914) and (927): fixes on the special-price source and its neighbours. Sections below:
--   1. app.order_lines_check: a special price removed never refuses a numbered order's line.
--   2. customer_prices.written_by_role / written_at; app.approval_line_reference honours a special price only while an owner
--      or admin wrote it last.
--   3. app.quote_alternatives_floor; report_money_waiting and report_quotes count an unanswered quote with alternatives at its
--      base plus its cheapest alternative.
--   4. Copies carry customer_price_id (recurring_billing_lines gets the column; app.recurring_billing_lines_check).
-- The constraints added not valid here are validated in 20261006021740; app.quote_deal_lines_replace (4) is in 20261006021741
-- (pasted by hand: it holds a delete).
--
-- 1. A special price removed (its own delete, or a contact merge that drops the duplicate's) sets customer_price_id null
--    on every line that named it (on delete set null (customer_price_id)). On a numbered order that write was refused as
--    order:frozen. app.order_lines_check (021183's body) gets one more early return, the shape of price_list_id's: the
--    foreign key's own action, a level below the statement, with nothing else of the row changed.
--
-- Every statement is safe to run twice.

-- app.order_lines_check: 021183's body plus the customer_price_id early return
CREATE OR REPLACE FUNCTION app.order_lines_check()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_order public.orders;
  v_kind text;
  v_active boolean;
  v_archived timestamptz;
  v_billing text;
  v_unit text;
  v_totals jsonb;
  v_person boolean := auth.uid() is not null and coalesce(current_setting('app.order_server', true), '') <> 'on';
begin
  -- a price list was deleted (on delete set null of price_list_id): the line keeps its price and the list's name, whatever
  -- the order's state; nothing else changes
  -- (fired from the foreign key's own action, a level below the statement; a person's own update of the column alone is
  -- judged below like any other)
  if tg_op = 'UPDATE' and old.price_list_id is not null and new.price_list_id is null and pg_trigger_depth() > 1
     and (to_jsonb(new) - 'price_list_id' - 'updated_at') = (to_jsonb(old) - 'price_list_id' - 'updated_at') then
    return new;
  end if;
  -- PKG-06: a service recipient removed (on delete set null of recipient_contact_id, or a draft's customer changed):
  -- nothing else changes, whatever the order's state
  if tg_op = 'UPDATE' and old.recipient_contact_id is not null and new.recipient_contact_id is null and pg_trigger_depth() > 1
     and (to_jsonb(new) - 'recipient_contact_id' - 'updated_at') = (to_jsonb(old) - 'recipient_contact_id' - 'updated_at') then
    return new;
  end if;
  -- review of (914): a special price removed (on delete set null of customer_price_id, its own delete or a merge that
  -- drops the duplicate's): the line keeps its price and source, whatever the order's state; nothing else changes
  if tg_op = 'UPDATE' and old.customer_price_id is not null and new.customer_price_id is null and pg_trigger_depth() > 1
     and (to_jsonb(new) - 'customer_price_id' - 'updated_at') = (to_jsonb(old) - 'customer_price_id' - 'updated_at') then
    return new;
  end if;
  select * into v_order from public.orders o where o.organization_id = new.organization_id and o.id = new.order_id;
  -- outsider guard: RLS refuses (42501) a person who may not edit the order
  if v_person and (not found or not app.order_editable(v_order.organization_id, v_order.deal_id, v_order.contact_id, v_order.company_id)) then
    return new;
  end if;
  -- a numbered order's lines are as they were numbered (owner (2)), for every writer but the server's copy
  if v_person and v_order.status <> 'draft' then
    raise exception 'the lines of a numbered order cannot change' using errcode = 'P0001', hint = 'order:frozen';
  end if;

  if tg_op = 'INSERT' then
    perform pg_advisory_xact_lock(hashtextextended('order_lines:' || new.order_id::text, 0));
    if (select count(*) from public.order_lines l
         where l.organization_id = new.organization_id and l.order_id = new.order_id) >= 200 then
      raise exception 'at most 200 lines in an order' using errcode = 'P0001', hint = 'order_lines:max';
    end if;
    if v_person then
      -- a free line is priced by hand; a product line's price source is the person's claim (PL-03, as on deal lines:
      -- the product's price, a price list's, or typed); a list's name always comes from the list itself below
      if new.product_id is null then
        new.price_source := 'manual';
      end if;
      new.price_list_name := null;
      if new.product_id is not null then
        if not app.org_has_feature(new.organization_id, 'products') then
          raise exception 'products are not in this plan' using errcode = 'P0001', hint = 'feature:products';
        end if;
        select p.vat_kind, p.is_active, p.archived_at, p.billing, u.name
          into v_kind, v_active, v_archived, v_billing, v_unit
          from public.products p
          left join public.product_units u on u.organization_id = p.organization_id and u.id = p.unit_id
         where p.organization_id = new.organization_id and p.id = new.product_id;
        if found then
          if not v_active or v_archived is not null then
            raise exception 'the product cannot be offered' using errcode = 'P0001', hint = 'order_lines:product';
          end if;
          new.vat_exempt := v_kind <> 'taxable';
          new.billing := v_billing;
          new.unit_name := v_unit;
        end if;
      else
        new.unit_name := null;
      end if;
    end if;
  else
    new.organization_id := old.organization_id;
    new.order_id := old.order_id;
    new.kind := old.kind;
    new.product_id := old.product_id;
    new.unit_name := old.unit_name;
    if old.product_id is null then
      new.price_source := 'manual';
    end if;
    if old.product_id is not null then
      new.vat_exempt := old.vat_exempt;
      new.billing := old.billing;
    end if;
  end if;

  -- the price list that set the price (PL-03); its name is kept with the line
  if new.price_source <> 'price_list' then
    if new.price_list_id is not null and v_person then
      raise exception 'only a price from a price list names a list' using errcode = 'P0001', hint = 'order_lines:price_list';
    end if;
    new.price_list_id := null;
    new.price_list_name := null;
  elsif new.price_list_id is not null
        and (tg_op = 'INSERT' or new.price_list_id is distinct from old.price_list_id) then
    if v_person and not app.org_has_feature(new.organization_id, 'price_lists') then
      raise exception 'price lists are not in this plan' using errcode = 'P0001', hint = 'feature:price_lists';
    end if;
    select l.name into new.price_list_name from public.price_lists l
     where l.organization_id = new.organization_id and l.id = new.price_list_id;
  elsif not v_person then
    -- a server copy (from a quote or a deal) keeps the list's name it was given, even when the list is gone
    null;
  elsif tg_op = 'INSERT' or old.price_source <> 'price_list' or (old.price_list_id is not null and new.price_list_id is null) then
    -- a person names the list with a list price, on insert and on update alike (a line whose list was deleted keeps its
    -- source and the list's name below)
    raise exception 'a price from a price list names the list' using errcode = 'P0001', hint = 'order_lines:price_list';
  else
    -- unchanged, or its list was removed (on delete set null): the line keeps the name it was priced by
    new.price_list_name := old.price_list_name;
  end if;

  if new.kind = 'group' then
    new.vat_exempt := false;
    new.billing := 'one_time';
    new.total_agorot := 0;
    return new;
  end if;

  if v_person and (new.discount_bp is not null or new.discount_agorot is not null)
     and (tg_op = 'INSERT' or new.discount_bp is distinct from old.discount_bp or new.discount_agorot is distinct from old.discount_agorot)
     and not app.org_has_feature(new.organization_id, 'discounts') then
    raise exception 'discounts are not in this plan' using errcode = 'P0001', hint = 'feature:discounts';
  end if;

  v_totals := app.document_totals(
    jsonb_build_array(jsonb_build_object(
      'quantity', new.quantity,
      'unit_price_agorot', new.unit_price_agorot,
      'discount_bp', new.discount_bp,
      'discount_agorot', new.discount_agorot,
      'vat_exempt', new.vat_exempt)),
    0, coalesce(v_order.prices_include_vat, false));
  new.total_agorot := (v_totals #>> '{lines,0,total_agorot}')::bigint;
  return new;
end;
$function$;

-- ----------------------------------------------------------------------------
-- 2. Who last wrote a special price. A special price is the approval reference (instead of the catalog or a list) only
--    while it was last written by an owner or an admin; a member with the catalog permission may still keep special
--    prices, but a price they set is judged against the list or catalog price like a typed one.
--    written_by_role / written_at are server-only (no client insert or update grant); a person's insert, or a change of
--    the price, its VAT mode or its dates, stamps the person's role (app.membership_role) and the time; a server or
--    definer write keeps the last stamp. Rows made before this migration carry no stamp, so they are judged like a
--    member's until an owner or admin saves them again.
-- ----------------------------------------------------------------------------
alter table public.customer_prices add column if not exists written_by_role text;
alter table public.customer_prices add column if not exists written_at timestamptz;
do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'customer_prices_written_by_role_known') then
    alter table public.customer_prices add constraint customer_prices_written_by_role_known
      check (written_by_role in ('owner', 'admin', 'manager', 'member', 'viewer')) not valid;
  end if;
end;
$$;

create or replace function app.customer_prices_written_stamp() returns trigger
language plpgsql security invoker
set search_path = ''
as $$
begin
  if current_user <> 'authenticated' then
    -- a server or definer write keeps the last stamp
    if tg_op = 'UPDATE' then
      new.written_by_role := old.written_by_role;
      new.written_at := old.written_at;
    end if;
    return new;
  end if;
  if tg_op = 'INSERT'
     or row(new.price_agorot, new.price_includes_vat, new.valid_from, new.valid_to)
        is distinct from row(old.price_agorot, old.price_includes_vat, old.valid_from, old.valid_to) then
    new.written_by_role := app.membership_role(new.organization_id);
    new.written_at := now();
  else
    new.written_by_role := old.written_by_role;
    new.written_at := old.written_at;
  end if;
  return new;
end;
$$;
revoke all on function app.customer_prices_written_stamp() from public, anon;
grant execute on function app.customer_prices_written_stamp() to authenticated;

-- after customer_prices_check (by name), so the stamp sees the row as kept
create or replace trigger customer_prices_written_stamp before insert or update on public.customer_prices
  for each row execute function app.customer_prices_written_stamp();

-- app.approval_line_reference: 021737's body; the special price counts only while an owner or admin wrote it last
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
    if found and v_price.product_id = p_product and v_price.written_by_role in ('owner', 'admin')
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

-- ----------------------------------------------------------------------------
-- 4. Copies carry the special price a line names: a new version, a duplicate, an order from a quote or from a deal, the
--    deal's lines from an accepted quote, and a recurring billing (deal lines -> its lines -> each cycle's order). The copy is
--    the server's (none of these re-judges the claim, as none re-judges a list price); the approval reference still judges
--    the special price by its dates and writer. (The deal's lines from an accepted quote, app.quote_deal_lines_replace, hold
--    a delete, so that one is in its own file for the owner to paste: 20261006021741_quote_deal_lines_replace_customer_price.sql.)
--    recurring_billing_lines gets the column too (insert only, since
--    recurring_billing_from_deal runs with the person's rights; the check trigger keeps it only for a special price of the
--    line's product and the billing's customer, and a person's later change of the line's price or source drops it), with
--    the same foreign key (on delete set null) and shape.
-- ----------------------------------------------------------------------------
alter table public.recurring_billing_lines add column if not exists customer_price_id uuid;
-- written only by recurring_billing_from_deal (an invoker RPC, the person's insert), judged by the check trigger below
grant insert (customer_price_id) on public.recurring_billing_lines to authenticated;
create index if not exists recurring_billing_lines_customer_price_idx on public.recurring_billing_lines (organization_id, customer_price_id)
  where customer_price_id is not null;
do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'recurring_billing_lines_customer_price_fk') then
    alter table public.recurring_billing_lines add constraint recurring_billing_lines_customer_price_fk
      foreign key (organization_id, customer_price_id) references public.customer_prices (organization_id, id)
      on delete set null (customer_price_id) not valid;
  end if;
  if not exists (select 1 from pg_constraint where conname = 'recurring_billing_lines_customer_price_source') then
    alter table public.recurring_billing_lines add constraint recurring_billing_lines_customer_price_source
      check (price_source = 'customer_price' or customer_price_id is null) not valid;
  end if;
end;
$$;

-- app.recurring_billing_lines_check: 021255's body plus the customer_price_id early return and the drop on a person's change
CREATE OR REPLACE FUNCTION app.recurring_billing_lines_check()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_mode boolean;
  v_status text;
  v_kind text;
  v_active boolean;
  v_archived timestamptz;
  v_name text;
  v_totals jsonb;
begin
  -- review of (914): a special price removed (on delete set null of customer_price_id): nothing else changes, whatever the
  -- billing's state (a cancelled billing's line too)
  if tg_op = 'UPDATE' and old.customer_price_id is not null and new.customer_price_id is null and pg_trigger_depth() > 1
     and (to_jsonb(new) - 'customer_price_id' - 'updated_at') = (to_jsonb(old) - 'customer_price_id' - 'updated_at') then
    return new;
  end if;
  -- outsider guard: a person who may not write here is refused by RLS (42501) right after this trigger
  if auth.uid() is not null and not (app.can_record_payments(new.organization_id) and app.org_writable(new.organization_id)) then
    return new;
  end if;
  select b.prices_include_vat, b.status into v_mode, v_status
    from public.recurring_billings b where b.organization_id = new.organization_id and b.id = new.billing_id;
  if not found then
    -- the foreign key refuses the row (23503)
    return new;
  end if;
  if v_status = 'cancelled' then
    raise exception 'a cancelled recurring billing does not change' using errcode = 'P0001', hint = 'recurring_billing:cancelled';
  end if;

  if tg_op = 'INSERT' then
    perform pg_advisory_xact_lock(hashtextextended('recurring_billing_lines:' || new.billing_id::text, 0));
    if (select count(*) from public.recurring_billing_lines l
         where l.organization_id = new.organization_id and l.billing_id = new.billing_id) >= 200 then
      raise exception 'at most 200 lines in a recurring billing' using errcode = 'P0001', hint = 'recurring_billing_lines:max';
    end if;
    if new.product_id is not null then
      if not app.org_has_feature(new.organization_id, 'products') then
        raise exception 'products are not in this plan' using errcode = 'P0001', hint = 'feature:products';
      end if;
      select p.vat_kind, p.is_active, p.archived_at into v_kind, v_active, v_archived
        from public.products p where p.organization_id = new.organization_id and p.id = new.product_id;
      if found then
        if auth.uid() is not null and (not v_active or v_archived is not null) then
          raise exception 'the product cannot be offered' using errcode = 'P0001', hint = 'recurring_billing_lines:product';
        end if;
        new.vat_exempt := v_kind <> 'taxable';
      end if;
    else
      new.vat_exempt := coalesce(new.vat_exempt, false);
    end if;
  else
    new.organization_id := old.organization_id;
    new.billing_id := old.billing_id;
    new.product_id := old.product_id;
    if old.product_id is not null then
      new.vat_exempt := old.vat_exempt;
    else
      new.vat_exempt := coalesce(new.vat_exempt, old.vat_exempt);
    end if;
  end if;

  if (new.discount_bp is not null or new.discount_agorot is not null)
     and (tg_op = 'INSERT' or new.discount_bp is distinct from old.discount_bp or new.discount_agorot is distinct from old.discount_agorot)
     and not app.org_has_feature(new.organization_id, 'discounts') then
    raise exception 'discounts are not in this plan' using errcode = 'P0001', hint = 'feature:discounts';
  end if;

  if new.price_source <> 'price_list' then
    if new.price_list_id is not null and auth.uid() is not null then
      raise exception 'only a price from a price list names a list' using errcode = 'P0001', hint = 'recurring_billing_lines:price_list';
    end if;
    new.price_list_id := null;
    new.price_list_name := null;
  elsif new.price_list_id is not null and (tg_op = 'INSERT' or new.price_list_id is distinct from old.price_list_id) then
    if not app.org_has_feature(new.organization_id, 'price_lists') then
      raise exception 'price lists are not in this plan' using errcode = 'P0001', hint = 'feature:price_lists';
    end if;
    select l.name into v_name from public.price_lists l where l.organization_id = new.organization_id and l.id = new.price_list_id;
    new.price_list_name := v_name;
  elsif tg_op = 'INSERT' then
    raise exception 'a price from a price list names the list' using errcode = 'P0001', hint = 'recurring_billing_lines:price_list';
  else
    -- a list removed (set null) or unchanged: the line keeps the name it was priced by
    new.price_list_name := old.price_list_name;
  end if;

  -- the special price a copied deal line named (server-only): a person's change of the price or the source drops it
  if auth.uid() is not null and tg_op = 'UPDATE'
     and (new.price_source is distinct from old.price_source or new.unit_price_agorot is distinct from old.unit_price_agorot) then
    new.customer_price_id := null;
  end if;
  if new.price_source <> 'customer_price' then
    new.customer_price_id := null;
  end if;
  -- a person's insert (recurring_billing_from_deal is an invoker RPC) keeps it only for a special price of the line's product
  -- and the billing's customer (its contact or company, or the contact's company); anything else is dropped
  if auth.uid() is not null and tg_op = 'INSERT' and new.customer_price_id is not null
     and not exists (select 1 from public.customer_prices c
                       join public.recurring_billings b on b.organization_id = c.organization_id and b.id = new.billing_id
                      where c.organization_id = new.organization_id and c.id = new.customer_price_id and c.product_id = new.product_id
                        and (c.contact_id = b.contact_id or c.company_id = b.company_id
                             or c.company_id = (select ct.company_id from public.contacts ct
                                                 where ct.organization_id = b.organization_id and ct.id = b.contact_id))) then
    new.customer_price_id := null;
  end if;

  v_totals := app.document_totals(
    jsonb_build_array(jsonb_build_object(
      'quantity', new.quantity, 'unit_price_agorot', new.unit_price_agorot, 'discount_bp', new.discount_bp,
      'discount_agorot', new.discount_agorot, 'vat_exempt', new.vat_exempt)),
    0, v_mode);
  new.total_agorot := (v_totals #>> '{lines,0,total_agorot}')::bigint;
  return new;
end;
$function$;

-- public.quote_new_version: 021671's body plus customer_price_id in the copy
CREATE OR REPLACE FUNCTION public.quote_new_version(p_org uuid, p_quote uuid)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_quote public.quotes;
  v_new uuid;
  v_today date;
  v_valid date;
  -- QUO-21: the alternatives are copied while the plan holds the key (else the version's lines are plain optional lines)
  v_alts boolean;
begin
  select * into v_quote from public.quotes q where q.organization_id = p_org and q.id = p_quote for update;
  if not found or not app.quote_editable(p_org, v_quote.deal_id, v_quote.contact_id) then
    raise exception 'not permitted' using errcode = '42501';
  end if;
  if not app.org_has_feature(p_org, 'quotes') then
    raise exception 'quotes are not in this plan' using errcode = 'P0001', hint = 'feature:quotes';
  end if;
  if v_quote.status = 'draft' then
    raise exception 'a draft is edited, not versioned' using errcode = 'P0001', hint = 'quote_version:draft';
  end if;
  -- QUO-12 (owner, 19 October 2026): also from a declined or expired quote; never from an accepted or cancelled one
  if v_quote.status not in ('sent', 'viewed', 'rejected', 'expired') then
    raise exception 'a decided or closed quote is locked' using errcode = 'P0001', hint = 'quote_version:closed';
  end if;
  if exists (select 1 from public.quotes q where q.organization_id = p_org and q.previous_id = p_quote) then
    raise exception 'the quote already has a newer version' using errcode = 'P0001', hint = 'quote_version:exists';
  end if;

  v_alts := v_quote.alternative_names is not null and app.org_has_feature(p_org, 'quote_alternatives');
  select (now() at time zone coalesce(o.timezone, 'Asia/Jerusalem'))::date into v_today
    from public.organizations o where o.id = p_org;
  v_valid := case
    when v_quote.valid_until is null then null
    when v_quote.valid_until >= v_today then v_quote.valid_until
    else v_today + (v_quote.valid_until - v_quote.quote_date) end;

  -- GAP-10: a version of an addendum stays an addendum of the same original
  insert into public.quotes (organization_id, title, deal_id, contact_id, company_id, valid_until, prices_include_vat,
                             no_vat_reason, no_vat_note, discount_bp, discount_agorot, notes, terms, currency, previous_id,
                             addendum_of, alternative_names)
  values (p_org, v_quote.title, v_quote.deal_id, v_quote.contact_id, v_quote.company_id, v_valid, v_quote.prices_include_vat,
          v_quote.no_vat_reason, v_quote.no_vat_note, v_quote.discount_bp, v_quote.discount_agorot, v_quote.notes,
          v_quote.terms, v_quote.currency, p_quote, v_quote.addendum_of,
          case when v_alts then v_quote.alternative_names end)
  returning id into v_new;
  -- a new quote takes the business's VAT mode; the version keeps the original's, before any line is added
  update public.quotes q set prices_include_vat = v_quote.prices_include_vat
   where q.organization_id = p_org and q.id = v_new and q.prices_include_vat is distinct from v_quote.prices_include_vat;

  -- QUO-12: the lines are copied as they are, a product that left the catalog included (app.quote_lines_check)
  perform set_config('app.quote_version_copy', v_new::text, true);
  insert into public.quote_lines (organization_id, quote_id, position, kind, product_id, name, description, quantity,
                                  unit_price_agorot, discount_bp, discount_agorot, vat_exempt, billing, is_optional,
                                  optional_selected, price_source, price_list_id, price_list_name, currency, alternative,
                                  customer_price_id)
  select l.organization_id, v_new, l.position, l.kind, l.product_id, l.name, l.description, l.quantity,
         l.unit_price_agorot, l.discount_bp, l.discount_agorot, l.vat_exempt, l.billing, l.is_optional,
         l.optional_selected, l.price_source, l.price_list_id, l.price_list_name, l.currency,
         case when v_alts then l.alternative end,
         l.customer_price_id
    from public.quote_lines l
   where l.organization_id = p_org and l.quote_id = p_quote
   order by l.position, l.id;
  perform set_config('app.quote_version_copy', '', true);

  insert into public.quote_payment_steps (organization_id, quote_id, position, name, percent_bp, due_date, milestone)
  select s.organization_id, v_new, s.position, s.name, s.percent_bp, s.due_date, s.milestone
    from public.quote_payment_steps s
   where s.organization_id = p_org and s.quote_id = p_quote
   order by s.position, s.id;

  return v_new;
end;
$function$;

-- public.quote_duplicate: 021671's body plus customer_price_id in the copy
CREATE OR REPLACE FUNCTION public.quote_duplicate(p_org uuid, p_quote uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_quote public.quotes;
  v_new uuid;
  v_today date;
  v_valid date;
  v_line public.quote_lines;
  v_skipped jsonb := '[]'::jsonb;
  v_skipped_lines jsonb := '[]'::jsonb;
  v_discounts boolean;
  v_dropped boolean := false;
  -- QUO-21: the alternatives are copied while the plan holds the key
  v_alts boolean;
begin
  select * into v_quote from public.quotes q where q.organization_id = p_org and q.id = p_quote;
  if not found or not app.quote_editable(p_org, v_quote.deal_id, v_quote.contact_id) then
    raise exception 'not permitted' using errcode = '42501';
  end if;
  if not app.org_has_feature(p_org, 'quotes') then
    raise exception 'quotes are not in this plan' using errcode = 'P0001', hint = 'feature:quotes';
  end if;

  select (now() at time zone app.intake_zone(o.timezone))::date into v_today
    from public.organizations o where o.id = p_org;
  -- the original's validity span, from today
  v_valid := case when v_quote.valid_until is null then null else v_today + (v_quote.valid_until - v_quote.quote_date) end;

  v_discounts := app.org_has_feature(p_org, 'discounts');
  v_alts := v_quote.alternative_names is not null and app.org_has_feature(p_org, 'quote_alternatives');
  v_dropped := not v_discounts and (v_quote.discount_bp is not null or v_quote.discount_agorot is not null);

  insert into public.quotes (organization_id, title, deal_id, contact_id, company_id, valid_until, prices_include_vat,
                             no_vat_reason, no_vat_note, discount_bp, discount_agorot, notes, terms, currency, alternative_names)
  values (p_org, left('עותק של ' || v_quote.title, 200), v_quote.deal_id, v_quote.contact_id, v_quote.company_id, v_valid,
          v_quote.prices_include_vat, v_quote.no_vat_reason, v_quote.no_vat_note,
          case when v_discounts then v_quote.discount_bp end, case when v_discounts then v_quote.discount_agorot end,
          v_quote.notes, v_quote.terms, v_quote.currency, case when v_alts then v_quote.alternative_names end)
  returning id into v_new;
  -- a new quote takes the business's VAT mode; the copy keeps the original's, before any line is added
  update public.quotes q set prices_include_vat = v_quote.prices_include_vat
   where q.organization_id = p_org and q.id = v_new and q.prices_include_vat is distinct from v_quote.prices_include_vat;

  for v_line in
    select * from public.quote_lines l where l.organization_id = p_org and l.quote_id = p_quote order by l.position, l.id
  loop
    begin
      insert into public.quote_lines (organization_id, quote_id, position, kind, product_id, name, description, quantity,
                                      unit_price_agorot, discount_bp, discount_agorot, vat_exempt, billing, is_optional,
                                      optional_selected, price_source, price_list_id, currency, bundle_display,
                                      recipient_contact_id, alternative, customer_price_id)
      values (p_org, v_new, v_line.position, v_line.kind, v_line.product_id, v_line.name, v_line.description, v_line.quantity,
              v_line.unit_price_agorot, v_line.discount_bp, v_line.discount_agorot, v_line.vat_exempt, v_line.billing,
              v_line.is_optional, v_line.optional_selected, v_line.price_source, v_line.price_list_id, v_line.currency,
              -- PRD-09: a bundle keeps its display choice; its parts are taken from the catalog again (a new quote)
              v_line.bundle_display,
              -- PKG-06: the service recipient, while the person reads it and it is still linked to the payer
              case when v_line.recipient_contact_id is not null
                        and app.punch_recipient_ok(p_org, v_quote.contact_id, v_quote.company_id, v_line.recipient_contact_id, true)
                   then v_line.recipient_contact_id end,
              case when v_alts then v_line.alternative end,
              v_line.customer_price_id);
    exception when sqlstate 'P0001' or integrity_constraint_violation or insufficient_privilege then
      -- the rules refuse this line today (quote_lines_check: P0001; a constraint or a foreign key: class 23; RLS: 42501):
      -- leave it out and name it. Anything else is not a refusal and fails the whole copy.
      v_skipped := v_skipped || to_jsonb(v_line.name);
      -- QUO-15 (owner, 19 October 2026): the screen offers to add an item line as a free line, read again by its id
      v_skipped_lines := v_skipped_lines || jsonb_build_array(jsonb_build_object('id', v_line.id, 'name', v_line.name, 'kind', v_line.kind));
    end;
  end loop;

  insert into public.quote_payment_steps (organization_id, quote_id, position, name, percent_bp, due_date, milestone)
  select s.organization_id, v_new, s.position, s.name, s.percent_bp, s.due_date, s.milestone
    from public.quote_payment_steps s
   where s.organization_id = p_org and s.quote_id = p_quote
   order by s.position, s.id;

  return jsonb_build_object('quote', v_new, 'skipped', v_skipped, 'skipped_lines', v_skipped_lines, 'discount_dropped', v_dropped);
end;
$function$;

-- public.order_from_quote: 020620's body plus customer_price_id in the copy
CREATE OR REPLACE FUNCTION public.order_from_quote(p_org uuid, p_quote uuid)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_quote public.quotes;
  v_new uuid;
  v_original uuid;
begin
  select * into v_quote from public.quotes q where q.organization_id = p_org and q.id = p_quote for share;
  if not found or not app.quote_editable(p_org, v_quote.deal_id, v_quote.contact_id) then
    raise exception 'not permitted' using errcode = '42501';
  end if;
  if not app.org_has_feature(p_org, 'orders') then
    raise exception 'orders are not in this plan' using errcode = 'P0001', hint = 'feature:orders';
  end if;
  if v_quote.status <> 'accepted' then
    raise exception 'an order is made from an accepted quote' using errcode = 'P0001', hint = 'order:quote_not_accepted';
  end if;
  perform pg_advisory_xact_lock(hashtextextended('order_from_quote:' || p_quote::text, 0));
  if exists (select 1 from public.orders o where o.organization_id = p_org and o.quote_id = p_quote) then
    raise exception 'the quote already has an order' using errcode = 'P0001', hint = 'order:exists';
  end if;
  -- an accepted addendum is its own order, linked to the original quote's order (owner (3))
  if v_quote.addendum_of is not null then
    select o.id into v_original from public.orders o where o.organization_id = p_org and o.quote_id = v_quote.addendum_of;
  end if;

  perform set_config('app.order_server', 'on', true);
  insert into public.orders (organization_id, status, source, quote_id, original_order_id, deal_id, contact_id, company_id,
                             prices_include_vat, no_vat_reason, no_vat_note, discount_bp, discount_agorot, vat_rate_bp,
                             customer_name, currency)
  values (p_org, 'draft', 'quote', p_quote, v_original, v_quote.deal_id, v_quote.contact_id, v_quote.company_id,
          v_quote.prices_include_vat, v_quote.no_vat_reason, v_quote.no_vat_note, v_quote.discount_bp, v_quote.discount_agorot,
          v_quote.vat_rate_bp, v_quote.customer_name, v_quote.currency)
  returning id into v_new;
  -- the lines the customer accepted: items that count (not optional, or optional and selected) and the group headings
  insert into public.order_lines (organization_id, order_id, position, kind, product_id, name, description, unit_name, quantity,
                                  unit_price_agorot, discount_bp, discount_agorot, vat_exempt, billing, price_source,
                                  price_list_name, currency, customer_price_id)
  select l.organization_id, v_new, l.position, l.kind, l.product_id, l.name, l.description, l.unit_name, l.quantity,
         l.unit_price_agorot, l.discount_bp, l.discount_agorot, l.vat_exempt, l.billing, l.price_source,
         l.price_list_name, l.currency, l.customer_price_id
    from public.quote_lines l
   where l.organization_id = p_org and l.quote_id = p_quote
     and (l.kind = 'group' or not l.is_optional or l.optional_selected)
   order by l.position, l.id;
  -- ORD-04 (owner, 20 October 2026): the quote's payment schedule as accepted; frozen with the lines once numbered below
  insert into public.order_payment_steps (organization_id, order_id, position, name, percent_bp, due_date, milestone)
  select s.organization_id, v_new, s.position, s.name, s.percent_bp, s.due_date, s.milestone
    from public.quote_payment_steps s
   where s.organization_id = p_org and s.quote_id = p_quote
   order by s.position, s.id;
  perform set_config('app.order_server', '', true);
  perform app.order_number(p_org, v_new);
  return v_new;
end;
$function$;

-- public.order_from_deal: 021422's body plus customer_price_id in the copy
CREATE OR REPLACE FUNCTION public.order_from_deal(p_org uuid, p_deal uuid)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_deal public.deals;
  v_new uuid;
  v_include boolean;
  v_need jsonb;
begin
  select * into v_deal from public.deals d where d.organization_id = p_org and d.id = p_deal for share;
  if not found or not app.quote_editable(p_org, p_deal, null) then
    raise exception 'not permitted' using errcode = '42501';
  end if;
  if not app.org_has_feature(p_org, 'orders') then
    raise exception 'orders are not in this plan' using errcode = 'P0001', hint = 'feature:orders';
  end if;
  if v_deal.status <> 'won' then
    raise exception 'an order is made from a won deal' using errcode = 'P0001', hint = 'order:deal_not_won';
  end if;
  -- a deal with an accepted quote is ordered through that quote
  if exists (select 1 from public.quotes q where q.organization_id = p_org and q.deal_id = p_deal and q.status = 'accepted') then
    raise exception 'the deal has an accepted quote' using errcode = 'P0001', hint = 'order:use_quote';
  end if;
  perform pg_advisory_xact_lock(hashtextextended('order_from_deal:' || p_deal::text, 0));
  -- one order from the deal while it is not cancelled (a second click makes nothing)
  if exists (select 1 from public.orders o
              where o.organization_id = p_org and o.deal_id = p_deal and o.source = 'deal' and o.status <> 'cancelled') then
    raise exception 'the deal already has an order' using errcode = 'P0001', hint = 'order:exists';
  end if;
  if v_deal.contact_id is null and v_deal.company_id is null then
    raise exception 'an order needs a contact or a company' using errcode = 'P0001', hint = 'order:customer';
  end if;
  if not exists (select 1 from public.deal_lines l where l.organization_id = p_org and l.deal_id = p_deal) then
    raise exception 'an order needs a line' using errcode = 'P0001', hint = 'order:empty';
  end if;
  -- APR / DSC-02 (owner (572) ב): the deal's lines above the caller's ceiling need an approval of the deal's current lines
  v_need := app.approval_subject(p_org, 'deal', p_deal, app.membership_role(p_org)::text);
  if jsonb_array_length(v_need -> 'steps') > 0
     and not app.approval_valid(p_org, 'deal', p_deal, v_need ->> 'fingerprint', v_need -> 'steps') then
    raise exception 'the deal needs an approval' using errcode = 'P0001', hint = 'approval:deal_required',
      detail = coalesce((select r.status from public.approval_requests r
                          where r.organization_id = p_org and r.deal_id = p_deal
                          order by r.created_at desc, r.id desc limit 1), 'none');
  end if;
  -- the deal's one VAT mode (DLI-01)
  select bool_or(l.price_includes_vat) into v_include from public.deal_lines l where l.organization_id = p_org and l.deal_id = p_deal;

  perform set_config('app.order_server', 'on', true);
  insert into public.orders (organization_id, status, source, deal_id, contact_id, company_id, prices_include_vat, currency)
  values (p_org, 'draft', 'deal', p_deal, v_deal.contact_id, v_deal.company_id, coalesce(v_include, false), 'ILS')
  returning id into v_new;
  insert into public.order_lines (organization_id, order_id, position, kind, product_id, name, quantity, unit_price_agorot,
                                  discount_bp, discount_agorot, vat_exempt, billing, price_source, price_list_id,
                                  price_list_name, currency, unit_name, customer_price_id)
  select l.organization_id, v_new, l.position, 'item', l.product_id,
         -- the deal line's description is the order line's name: trimmed first (a name holds 1..300 characters
         -- that are not all blank), else the product's name, else a neutral one
         coalesce(nullif(btrim(left(btrim(l.description), 300)), ''),
                  nullif(btrim(left((select p.name from public.products p
                                      where p.organization_id = l.organization_id and p.id = l.product_id), 300)), ''),
                  'שורה'),
         l.quantity, l.unit_price_agorot,
         l.discount_bp, l.discount_agorot, l.vat_exempt, coalesce(l.billing, 'one_time'), l.price_source,
         case when l.price_source = 'price_list' then l.price_list_id end, l.price_list_name,
         l.currency,
         (select u.name from public.products p join public.product_units u on u.organization_id = p.organization_id and u.id = p.unit_id
           where p.organization_id = l.organization_id and p.id = l.product_id),
         case when l.price_source = 'customer_price' then l.customer_price_id end
    from public.deal_lines l
   where l.organization_id = p_org and l.deal_id = p_deal
   order by l.position, l.id;
  perform set_config('app.order_server', '', true);
  perform app.order_number(p_org, v_new);
  return v_new;
end;
$function$;

-- app.recurring_cycle_order: 021256's body plus customer_price_id in the copy
CREATE OR REPLACE FUNCTION app.recurring_cycle_order(p_org uuid, p_billing uuid, p_rep uuid)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_b public.recurring_billings;
  v_order uuid := gen_random_uuid();
  v_deal uuid;
  v_server text := current_setting('app.order_server', true);
begin
  if not app.org_has_feature(p_org, 'orders')
     or not coalesce((select mo.orders_enabled from public.org_modules mo where mo.organization_id = p_org), false) then
    return null;
  end if;
  select * into v_b from public.recurring_billings b where b.organization_id = p_org and b.id = p_billing;
  select d.id into v_deal from public.deals d
   where d.organization_id = p_org and d.id = v_b.deal_id and d.deleted_at is null
     and d.contact_id is not distinct from v_b.contact_id
     and (v_b.company_id is null or d.company_id = v_b.company_id);
  -- delta review L-c (CAL-13's rule): the rep owns the draft only while they read its parent (the deal when attached, else the
  -- contact, else the company); otherwise the draft has no owner
  if p_rep is not null and not coalesce((
       select app.user_can_read_record(p_org, p_rep, r.owner_id, r.team_id)
         from (select d.owner_id, d.team_id from public.deals d where d.organization_id = p_org and d.id = v_deal
               union all
               select c.owner_id, c.team_id from public.contacts c where c.organization_id = p_org and c.id = v_b.contact_id and v_deal is null
               union all
               select co.owner_id, co.team_id from public.companies co
                where co.organization_id = p_org and co.id = v_b.company_id and v_deal is null and v_b.contact_id is null) r
        limit 1), false) then
    p_rep := null;
  end if;
  perform set_config('app.order_server', 'on', true);
  -- the order is dated the day it is made, and its VAT is that day's (app.orders_check sets order_date for every new order); the
  -- cycle row keeps the amounts at the cycle date's rate
  insert into public.orders (id, organization_id, status, source, deal_id, contact_id, company_id, owner_id, prices_include_vat, currency)
  values (v_order, p_org, 'draft', 'manual', v_deal, v_b.contact_id, v_b.company_id, p_rep, v_b.prices_include_vat, 'ILS');
  insert into public.order_lines (organization_id, order_id, position, kind, product_id, name, description, quantity, unit_price_agorot,
                                  discount_bp, discount_agorot, vat_exempt, billing, price_source, price_list_id, currency,
                                  customer_price_id)
  select p_org, v_order, row_number() over (order by l.position, l.id), 'item', l.product_id, left(btrim(l.description), 300),
         case when char_length(btrim(l.description)) > 300 then l.description end,
         l.quantity, l.unit_price_agorot, l.discount_bp, l.discount_agorot, l.vat_exempt, 'one_time',
         case when l.price_source = 'price_list' and l.price_list_id is null then 'manual' else l.price_source end,
         l.price_list_id, 'ILS', l.customer_price_id
    from public.recurring_billing_lines l
   where l.organization_id = p_org and l.billing_id = p_billing
   order by l.position, l.id;
  perform set_config('app.order_server', coalesce(v_server, ''), true);
  return v_order;
end;
$function$;

-- public.recurring_billing_from_deal: 021257's body plus customer_price_id in the copy
CREATE OR REPLACE FUNCTION public.recurring_billing_from_deal(p_org uuid, p_deal uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
declare
  v_deal record;
  v_cycle text;
  v_mode boolean;
  v_start date;
  v_billing uuid;
  v_line record;
  v_copied integer := 0;
  v_skipped integer := 0;
  v_other integer := 0;
begin
  select d.id, d.name, d.contact_id, d.company_id, d.billing_kind, d.recurring_start_date, d.deleted_at, s.kind as stage_kind
    into v_deal
    from public.deals d join public.stages s on s.organization_id = d.organization_id and s.id = d.stage_id
   where d.organization_id = p_org and d.id = p_deal;
  if not found or v_deal.deleted_at is not null then
    raise exception 'deal not found' using errcode = '42501';
  end if;
  if v_deal.stage_kind <> 'won' then
    raise exception 'the deal is not won' using errcode = 'P0001', hint = 'recurring_billing:deal_not_won';
  end if;
  if v_deal.contact_id is null and v_deal.company_id is null then
    raise exception 'the deal has no customer' using errcode = 'P0001', hint = 'recurring_billing:deal_customer';
  end if;
  v_cycle := case when v_deal.billing_kind in ('monthly', 'yearly') then v_deal.billing_kind end;
  if v_cycle is null then
    select l.billing into v_cycle from public.deal_lines l
     where l.organization_id = p_org and l.deal_id = p_deal and l.billing in ('monthly', 'quarterly', 'yearly')
     order by l.position, l.id limit 1;
  end if;
  if v_cycle is null then
    raise exception 'the deal has no recurring lines' using errcode = 'P0001', hint = 'recurring_billing:deal_no_lines';
  end if;
  select l.price_includes_vat into v_mode from public.deal_lines l
   where l.organization_id = p_org and l.deal_id = p_deal order by l.created_at, l.id limit 1;
  v_start := coalesce(v_deal.recurring_start_date,
    (now() at time zone coalesce((select o.timezone from public.organizations o where o.id = p_org), 'Asia/Jerusalem'))::date);

  insert into public.recurring_billings (organization_id, contact_id, company_id, deal_id, name, cycle, start_date, billing_day,
                                         prices_include_vat)
  values (p_org, v_deal.contact_id, case when v_deal.contact_id is null then v_deal.company_id end, p_deal,
          left(btrim(v_deal.name), 120), v_cycle, v_start, case when extract(day from v_start) > 28 then 0 else extract(day from v_start)::integer end, v_mode)
  returning id into v_billing;

  for v_line in
    select l.* from public.deal_lines l where l.organization_id = p_org and l.deal_id = p_deal order by l.position, l.id
  loop
    if coalesce(v_line.billing, 'one_time') <> v_cycle then
      v_other := v_other + 1;
      continue;
    end if;
    begin
      insert into public.recurring_billing_lines (organization_id, billing_id, position, product_id, description, quantity,
                                                  unit_price_agorot, discount_bp, discount_agorot, vat_exempt, price_source, price_list_id,
                                                  customer_price_id)
      values (p_org, v_billing, v_line.position, v_line.product_id, v_line.description, v_line.quantity, v_line.unit_price_agorot,
              v_line.discount_bp, v_line.discount_agorot, v_line.vat_exempt,
              -- review L6: a list price whose list was removed keeps its price as a typed one
              case when v_line.price_source = 'price_list' and v_line.price_list_id is null then 'manual' else v_line.price_source end,
              case when v_line.price_source = 'price_list' then v_line.price_list_id end,
              case when v_line.price_source = 'customer_price' then v_line.customer_price_id end);
      v_copied := v_copied + 1;
    exception when sqlstate 'P0001' or integrity_constraint_violation or insufficient_privilege then
      v_skipped := v_skipped + 1;
    end;
  end loop;
  if v_copied = 0 then
    raise exception 'no recurring line could be copied' using errcode = 'P0001', hint = 'recurring_billing:deal_no_lines';
  end if;
  return jsonb_build_object('id', v_billing, 'copied', v_copied, 'skipped', v_skipped, 'other_period', v_other);
end;
$function$;

-- ----------------------------------------------------------------------------
-- 3. A quote with alternatives the customer has not chosen yet (review of (927)): its stored totals hold the base only
--    (no alternative is preselected). Money waiting (MNY-01) and the quotes report's open value (QUO-17) count the base
--    plus the CHEAPEST alternative instead (the safe side), and say so: report_money_waiting's quotes carry
--    'cheapest_alternatives' (a count) and each row 'cheapest_alternative'; report_quotes' totals carry
--    'open_cheapest_alternatives'. After acceptance the stored totals are the chosen alternative's, unchanged.
--    app.quote_alternatives_floor_of (DEFINER, no grants; app.digest_counts' manager summary uses it too, in 20261006021742)
--    and its door app.quote_alternatives_floor (DEFINER, granted to authenticated for these two invoker reports; a member of
--    the business only, else null) answer the cheapest alternative's net and total (each alternative's lines plus the optional lines
--    outside the alternatives that stand ticked, at the quote's stored rate, its document discount included), or null for
--    a quote without alternatives, an accepted one, or one where no alternative can be totalled.
-- ----------------------------------------------------------------------------
-- the rule itself (DEFINER, no grants): for the server's own callers (app.digest_counts, which runs without a session)
create or replace function app.quote_alternatives_floor_of(p_org uuid, p_quote uuid) returns jsonb
language plpgsql stable security definer
set search_path = ''
as $$
declare
  v_quote public.quotes;
  v_best jsonb;
  v_totals jsonb;
  v_choice uuid[];
  k integer;
begin
  select q.* into v_quote from public.quotes q where q.organization_id = p_org and q.id = p_quote;
  if not found or v_quote.alternative_names is null or v_quote.status = 'accepted' then
    return null;
  end if;
  for k in 1 .. coalesce(array_length(v_quote.alternative_names, 1), 0) loop
    continue when not exists (select 1 from public.quote_lines l
                               where l.organization_id = p_org and l.quote_id = p_quote and l.kind = 'item' and l.alternative = k);
    select coalesce(array_agg(l.id), '{}') into v_choice
      from public.quote_lines l
     where l.organization_id = p_org and l.quote_id = p_quote and l.kind = 'item' and l.is_optional
       and (l.alternative = k or (l.alternative is null and l.optional_selected));
    begin
      v_totals := app.quote_counted_totals(v_quote, v_quote.vat_rate_bp, v_choice);
    exception when sqlstate '22023' then
      -- a document discount larger than this alternative: it is not counted
      continue;
    end;
    if v_best is null or (v_totals ->> 'total_agorot')::bigint < (v_best ->> 'total_agorot')::bigint then
      v_best := v_totals;
    end if;
  end loop;
  if v_best is null then
    return null;
  end if;
  return jsonb_build_object('net_total_agorot', (v_best ->> 'net_total_agorot')::bigint, 'total_agorot', (v_best ->> 'total_agorot')::bigint);
end;
$$;
revoke all on function app.quote_alternatives_floor_of(uuid, uuid) from public, anon, authenticated, service_role;

-- the reports' door (granted to authenticated for the two invoker reports): a member of the business only, else null
create or replace function app.quote_alternatives_floor(p_org uuid, p_quote uuid) returns jsonb
language plpgsql stable security definer
set search_path = ''
as $$
begin
  if p_org is null or not app.is_member(p_org) then
    return null;
  end if;
  return app.quote_alternatives_floor_of(p_org, p_quote);
end;
$$;
revoke all on function app.quote_alternatives_floor(uuid, uuid) from public, anon, service_role;
grant execute on function app.quote_alternatives_floor(uuid, uuid) to authenticated;

-- public.report_money_waiting: 021356's body plus the cheapest alternative of an unanswered quote with alternatives
CREATE OR REPLACE FUNCTION public.report_money_waiting(p_org uuid, p_owner uuid DEFAULT NULL::uuid)
 RETURNS jsonb
 LANGUAGE sql
 STABLE
 SET search_path TO ''
 SET jit TO 'off'
AS $function$
  with cur as (
    select (now() at time zone coalesce(o.timezone, 'Asia/Jerusalem'))::date as today
      from public.organizations o
     where o.id = p_org
  ), flags as (
    select app.org_has_feature(p_org, 'quotes') as quotes,
           (app.org_has_feature(p_org, 'documents') and app.org_has_feature(p_org, 'payments')
            and app.can_record_payments(p_org)) as debts
  ), vat as (
    select v.rate,
           case when v.rate is null then 'unknown' when v.rate = 0 then 'none' else 'included' end as mode
      from (select app.org_document_vat_rate(p_org, (select today from cur)) as rate where exists (select 1 from cur)) v
  ), won as (
    select count(*) as deals, avg(w.amount_agorot) as average
      from public.deals w
     where w.organization_id = p_org and w.deleted_at is null and w.status = 'won'
       and w.closed_at >= now() - interval '90 days'
  ), l as (
    select l.id, l.full_name, l.company_name, l.phone, l.phone_e164, l.email, l.owner_id, l.created_at
      from public.leads l
      join public.lead_statuses st on st.organization_id = l.organization_id and st.id = l.status_id
     where l.organization_id = p_org and l.deleted_at is null and l.converted_at is null
       and l.import_job_id is null and st.kind = 'open'
       and (p_owner is null or l.owner_id = p_owner)
       and not exists (
         select 1 from public.activities a
          where a.organization_id = l.organization_id and a.lead_id = l.id
            and a.created_by is not null and a.type = any (app.contact_types())
            and not a.is_private)
       and (l.taken_at is null
            or l.owner_id = (select auth.uid())
            or app.membership_role(p_org) in ('owner', 'admin')
            or (app.membership_role(p_org) = 'manager' and l.team_id is not null and app.manages_team(l.team_id)))
  ), avg_value as (
    select case when won.deals >= 5 then app.money_with_vat(round(won.average)::bigint, (select rate from vat)) end as average,
           won.deals
      from won
  ),
  -- quotes sent and not answered; q_rows narrows to p_owner
  q_all as (
    -- review of (927): a quote with alternatives not chosen yet counts its base and its CHEAPEST alternative
    -- (app.quote_alternatives_floor; the safe side), marked cheapest_alternative
    select q.id, q.number_display, q.title, q.status, q.sent_at, q.valid_until,
           coalesce((fl.v ->> 'net_total_agorot')::bigint, q.net_total_agorot) as net_total_agorot,
           coalesce((fl.v ->> 'total_agorot')::bigint, q.total_agorot) as total_agorot,
           q.deal_id, q.contact_id, q.owner_id, q.customer_name,
           case when (select mode from vat) = 'unknown' then coalesce((fl.v ->> 'net_total_agorot')::bigint, q.net_total_agorot)
                else coalesce((fl.v ->> 'total_agorot')::bigint, q.total_agorot) end as value,
           fl.v is not null as cheapest_alternative
      from public.quotes q
      left join lateral (select app.quote_alternatives_floor(q.organization_id, q.id) as v
                          where q.alternative_names is not null) fl on true
     where q.organization_id = p_org
       and (select f.quotes from flags f)
       and q.status in ('sent', 'viewed')
       and q.sent_at is not null
       and q.customer_deleted_at is null
       and (q.valid_until is null or q.valid_until >= (select today from cur))
       and not exists (select 1 from public.quotes n
                        where n.organization_id = q.organization_id and n.previous_id = q.id and n.sent_at is not null)
       and (case when q.deal_id is not null then
              exists (select 1 from public.deals d
                       where d.organization_id = q.organization_id and d.id = q.deal_id and d.deleted_at is null
                         and d.status <> 'lost')
            else
              exists (select 1 from public.contacts k
                       where k.organization_id = q.organization_id and k.id = q.contact_id and k.deleted_at is null)
            end)
  ), q_rows as (
    select * from q_all where p_owner is null or owner_id = p_owner
  ), q_deals as (
    -- only the quotes this view counts hide their deals
    select distinct deal_id from q_rows where deal_id is not null
  ),
  -- the cleanup's stuck and overdue deals in one pass, less the deals counted in quotes
  att as (
    select x.*, app.money_with_vat(x.amount_agorot, (select rate from vat)) as amount
      from (
        select a.id, a.name, a.owner_id, a.pipeline_id, d.stage_id, a.stage_name, s.position as stage_position,
               a.amount_agorot, d.contact_id, d.expected_close_date, a.days_in_stage, a.limit_days, a.last_activity_at,
               a.idle_days, a.stuck,
               (d.expected_close_date is not null and d.expected_close_date < (select today from cur)
                and (d.snoozed_until is null or d.snoozed_until <= (select today from cur))) as overdue
          from app.deal_attention_rows(p_org, null, p_owner, 14, null) a
          join public.deals d on d.organization_id = p_org and d.id = a.id
          join public.stages s on s.organization_id = d.organization_id and s.id = d.stage_id
      ) x
     where (x.stuck or x.overdue)
       and x.id not in (select deal_id from q_deals)
  ),
  -- recurring deals renewing in the next 30 days
  r_rows as (
    select d.id, d.name, d.owner_id, d.status, d.billing_kind,
           app.money_with_vat(d.recurring_amount_agorot, (select rate from vat)) as amount, d.renewal_date, d.contact_id
      from public.deals d
     where d.organization_id = p_org and d.deleted_at is null and d.status in ('open', 'won')
       and d.billing_kind is not null and d.renewal_date is not null
       and d.renewal_date >= (select today from cur) and d.renewal_date <= (select today from cur) + 30
       and (p_owner is null or d.owner_id = p_owner)
       and not exists (select 1 from public.deals f
                        where f.organization_id = d.organization_id and f.previous_deal_id = d.id and f.deleted_at is null)
       and d.id not in (select deal_id from q_deals)
       and d.id not in (select id from att)
  ),
  -- overdue debts
  debt_docs as (
    select d.id, d.doc_type, d.number, d.doc_date, d.due_date, d.amount_agorot, d.deal_id, d.contact_id, d.company_id,
           d.order_id, dl.contact_id as deal_contact_id, coalesce(ct.full_name, co.name, dl.name) as customer_name,
           coalesce(dl.owner_id, ct.owner_id, co.owner_id) as owner_id
      from public.accounting_documents d
      left join public.deals dl on dl.organization_id = d.organization_id and dl.id = d.deal_id
      left join public.contacts ct on ct.organization_id = d.organization_id and ct.id = d.contact_id
      left join public.companies co on co.organization_id = d.organization_id and co.id = d.company_id
     where d.organization_id = p_org
       and (select f.debts from flags f)
       and d.status = 'active'
       and d.doc_type in ('tax_invoice', 'proforma', 'opening_balance')
       -- DOC-12, owner (472) ג: a document of the history import is out of debt until an owner or admin clears its mark
       and d.imported_at is null
       and d.amount_agorot > 0
       and d.due_date is not null and d.due_date < (select today from cur)
       and (p_owner is null or coalesce(dl.owner_id, ct.owner_id, co.owner_id) = p_owner)
       -- candidates only: a proforma billed by an active invoice, or a document whose own counted allocations reach
       -- its amount, has no balance (money_allocation_state's rule; proforma payments only lower an invoice further)
       and not (d.doc_type = 'proforma'
                and exists (select 1 from public.accounting_documents i
                             where i.organization_id = d.organization_id and i.proforma_id = d.id and i.status = 'active'))
       and coalesce((select sum(a.amount_agorot) from public.payment_allocations a
                      where a.organization_id = d.organization_id and a.document_id = d.id
                        and a.released_at is null and a.removed_at is null), 0)
           + coalesce((select sum(o.amount_agorot) from public.opening_credit_allocations o
                        where o.organization_id = d.organization_id and o.document_id = d.id
                          and o.released_at is null and o.removed_at is null), 0)
           < d.amount_agorot
  ), debt_state as (
    select (x ->> 'id')::uuid as id, coalesce((x ->> 'balance')::bigint, 0) as balance
      from jsonb_array_elements(
             public.money_allocation_state(p_org, (select coalesce(array_agg(id), '{}'::uuid[]) from debt_docs), '{}'::uuid[])
               -> 'documents') x
  ), debts as (
    select d.*, s.balance, ((select today from cur) - d.due_date) as days_overdue
      from debt_docs d join debt_state s on s.id = d.id
     where s.balance > 0
  )
  select jsonb_build_object(
    'today', (select today from cur),
    'vat', (select jsonb_build_object('mode', v.mode, 'rate_bp', v.rate) from vat v),
    'to_close', (select jsonb_build_object('deals', count(*), 'amount', coalesce(sum(amount), 0)) from att),
    'stuck', (select jsonb_build_object('deals', count(*), 'amount', coalesce(sum(amount), 0)) from att where stuck),
    'overdue', (select jsonb_build_object('deals', count(*), 'amount', coalesce(sum(amount), 0)) from att where overdue and not stuck),
    'deals', coalesce((
      select jsonb_agg(jsonb_build_object(
               'id', z.id, 'name', z.name, 'owner_id', z.owner_id, 'pipeline_id', z.pipeline_id, 'stage_id', z.stage_id,
               'stage_name', z.stage_name, 'stage_position', z.stage_position, 'amount_agorot', z.amount,
               'contact_id', z.contact_id, 'expected_close_date', z.expected_close_date, 'days_in_stage', z.days_in_stage,
               'limit_days', z.limit_days, 'last_activity_at', z.last_activity_at, 'idle_days', z.idle_days,
               'stuck', z.stuck, 'overdue', z.overdue)
               order by z.last_activity_at asc nulls first, z.days_in_stage desc, z.amount_agorot desc, z.id)
        from (select * from att
               order by last_activity_at asc nulls first, days_in_stage desc, amount_agorot desc, id
               limit 300) z), '[]'::jsonb),
    'estimate', (
      select jsonb_build_object(
               'leads', (select count(*) from l),
               'won_deals', av.deals,
               'average', av.average,
               'amount', av.average * (select count(*) from l),
               'days', 90,
               'min_deals', 5)
        from avg_value av),
    'leads', coalesce((
      select jsonb_agg(z order by z.created_at desc, z.id)
        from (select * from l order by l.created_at desc, l.id limit 100) z), '[]'::jsonb),
    'quotes', case when (select f.quotes from flags f) then jsonb_build_object(
      'count', (select count(*) from q_rows),
      'amount', (select coalesce(sum(value), 0) from q_rows),
      'cheapest_alternatives', (select count(*) from q_rows where cheapest_alternative),
      'rows', coalesce((
        select jsonb_agg(jsonb_build_object(
                 'id', z.id, 'number', z.number_display, 'title', z.title, 'status', z.status, 'sent_at', z.sent_at,
                 'valid_until', z.valid_until, 'amount_agorot', z.value, 'net_agorot', z.net_total_agorot,
                 'total_agorot', z.total_agorot, 'deal_id', z.deal_id, 'contact_id', z.contact_id, 'owner_id', z.owner_id,
                 'customer_name', z.customer_name, 'cheapest_alternative', z.cheapest_alternative)
                 order by z.sent_at, z.id)
          from (select * from q_rows order by sent_at, id limit 300) z), '[]'::jsonb)) end,
    'debts', case when (select f.debts from flags f) then jsonb_build_object(
      'count', (select count(*) from debts),
      'amount', (select coalesce(sum(balance), 0) from debts),
      'rows', coalesce((
        select jsonb_agg(jsonb_build_object(
                 'id', z.id, 'doc_type', z.doc_type, 'number', z.number, 'doc_date', z.doc_date, 'due_date', z.due_date,
                 'days_overdue', z.days_overdue, 'amount_agorot', z.amount_agorot, 'balance', z.balance,
                 'deal_id', z.deal_id, 'contact_id', z.contact_id, 'company_id', z.company_id, 'order_id', z.order_id,
                 'deal_contact_id', z.deal_contact_id, 'owner_id', z.owner_id, 'customer_name', z.customer_name)
                 order by z.due_date, z.id)
          from (select * from debts order by due_date, id limit 300) z), '[]'::jsonb)) end,
    'renewals', jsonb_build_object(
      'count', (select count(*) from r_rows),
      'amount', (select coalesce(sum(amount), 0) from r_rows),
      'rows', coalesce((
        select jsonb_agg(jsonb_build_object(
                 'id', z.id, 'name', z.name, 'owner_id', z.owner_id, 'status', z.status, 'billing_kind', z.billing_kind,
                 'amount_agorot', z.amount, 'renewal_date', z.renewal_date, 'contact_id', z.contact_id)
                 order by z.renewal_date, z.id)
          from (select * from r_rows order by renewal_date, id limit 300) z), '[]'::jsonb)))
    from cur;
$function$;

-- public.report_quotes: 020695's body plus the cheapest alternative in the open value
CREATE OR REPLACE FUNCTION public.report_quotes(p_org uuid, p_from timestamp with time zone, p_to timestamp with time zone, p_owner uuid DEFAULT NULL::uuid)
 RETURNS jsonb
 LANGUAGE sql
 STABLE
 SET search_path TO ''
AS $function$
  with live as (
    -- the newest sent version of each chain (and every quote that has no sent newer version)
    select q.id, q.organization_id, q.owner_id, q.status, q.sent_at, q.total_agorot, q.valid_until, q.deal_id, q.contact_id,
           q.alternative_names
      from public.quotes q
     where q.organization_id = p_org
       and q.status <> 'draft'
       and q.sent_at is not null
       and (p_owner is null or q.owner_id = p_owner)
       and not exists (select 1 from public.quotes n
                        where n.organization_id = q.organization_id and n.previous_id = q.id and n.sent_at is not null)
  ), today as (
    select (now() at time zone coalesce(nullif(o.timezone, ''), 'Asia/Jerusalem'))::date as d
      from public.organizations o where o.id = p_org
  ), period as (
    select l.* from live l where l.sent_at >= p_from and l.sent_at < p_to
  ), accepted_at as (
    select p.id, p.owner_id,
           coalesce(
             (select d.decided_at from public.quote_decisions d
               where d.organization_id = p_org and d.quote_id = p.id and d.decision = 'accepted'),
             -- the entry sits on the quote's deal (and contact): found through their indexes, because under RLS a
             -- condition on metadata cannot use an index (->> is not leakproof)
             case when p.deal_id is not null then
               (select min(a.created_at) from public.activities a
                 where a.organization_id = p_org and a.deal_id = p.deal_id and a.type = 'system'
                   and a.metadata ->> 'kind' = 'quote_accepted' and a.metadata ->> 'quote_id' = p.id::text)
             else
               (select min(a.created_at) from public.activities a
                 where a.organization_id = p_org and a.contact_id = p.contact_id and a.type = 'system'
                   and a.metadata ->> 'kind' = 'quote_accepted' and a.metadata ->> 'quote_id' = p.id::text)
             end
           ) - p.sent_at as took
      from period p
     where p.status = 'accepted'
  ), open_now as (
    -- review of (927): a quote with alternatives not chosen yet counts its base and its CHEAPEST alternative (the safe side)
    -- (the floor is asked only for the open quotes: the status filter first, then the lateral)
    select o.id, o.owner_id, o.status, o.sent_at, o.valid_until, o.deal_id, o.contact_id,
           coalesce((fl.v ->> 'total_agorot')::bigint, o.total_agorot) as total_agorot,
           fl.v is not null as cheapest_alternative
      from (select l.* from live l
             where l.status in ('sent', 'viewed')
               and (l.valid_until is null or l.valid_until >= (select d from today))
            offset 0) o
      left join lateral (select app.quote_alternatives_floor(o.organization_id, o.id) as v
                          where o.alternative_names is not null) fl on true
  ), owners as (
    select owner_id from period union select owner_id from open_now
  ), per as (
    select o.owner_id,
           (select count(*) from period p where p.owner_id is not distinct from o.owner_id) as sent,
           (select count(*) from period p where p.owner_id is not distinct from o.owner_id and p.status = 'accepted') as accepted,
           (select count(*) from period p where p.owner_id is not distinct from o.owner_id and p.status = 'rejected') as rejected,
           (select coalesce(sum(p.total_agorot), 0) from period p
             where p.owner_id is not distinct from o.owner_id and p.status = 'accepted') as accepted_amount,
           (select round(extract(epoch from avg(a.took)) / 3600.0, 1) from accepted_at a
             where a.owner_id is not distinct from o.owner_id and a.took is not null) as avg_hours_to_accept,
           (select count(*) from open_now n where n.owner_id is not distinct from o.owner_id) as open_count,
           (select coalesce(sum(n.total_agorot), 0) from open_now n where n.owner_id is not distinct from o.owner_id) as open_amount
      from owners o
  )
  select jsonb_build_object(
    'rate_min', 5,
    'totals', jsonb_build_object(
      'sent', (select count(*) from period),
      'viewed', (select count(*) from period where status = 'viewed'),
      'waiting', (select count(*) from period where status = 'sent'),
      'accepted', (select count(*) from period where status = 'accepted'),
      'rejected', (select count(*) from period where status = 'rejected'),
      'expired', (select count(*) from period where status = 'expired'),
      'cancelled', (select count(*) from period where status = 'cancelled'),
      'acceptance_rate', (select case when count(*) filter (where status in ('accepted', 'rejected')) >= 5
                                      then round(100.0 * count(*) filter (where status = 'accepted')
                                                 / count(*) filter (where status in ('accepted', 'rejected')), 1) end
                            from period),
      'accepted_amount', (select coalesce(sum(total_agorot), 0) from period where status = 'accepted'),
      'avg_hours_to_accept', (select round(extract(epoch from avg(took)) / 3600.0, 1) from accepted_at where took is not null),
      'accepted_measured', (select count(*) from accepted_at where took is not null),
      'open_count', (select count(*) from open_now),
      'open_amount', (select coalesce(sum(total_agorot), 0) from open_now),
      'open_cheapest_alternatives', (select count(*) from open_now where cheapest_alternative)
    ),
    'by_owner', coalesce((
      select jsonb_agg(jsonb_build_object(
               'owner_id', r.owner_id,
               'sent', r.sent,
               'accepted', r.accepted,
               'rejected', r.rejected,
               'acceptance_rate', case when r.accepted + r.rejected >= 5
                                       then round(100.0 * r.accepted / (r.accepted + r.rejected), 1) end,
               'accepted_amount', r.accepted_amount,
               'avg_hours_to_accept', r.avg_hours_to_accept,
               'open_count', r.open_count,
               'open_amount', r.open_amount)
             order by r.sent desc, r.open_amount desc, r.owner_id)
        from per r), '[]'::jsonb)
  );
$function$;
