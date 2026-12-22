-- RVW-130 (ב) leftovers (after 021596): LNK-01's room on a quote or an order also counts the money that reached the order
-- through its documents, an invoice-receipt typed on the order, and, for a quote, the orders made from it.
--
-- 021596 subtracted from a quote's or an order's total its pending and paid links and the counted amount of payments naming
-- the source (order_id, advance_order_id, advance_quote_id over the quote's version chain). Three gaps were left:
--   1. a payment that reached the order only through an allocation onto one of ITS documents (accounting_documents.order_id),
--      and an opening credit offset onto them, were not counted;
--   2. an active tax invoice-receipt typed on the order (no payment row) was not counted;
--   3. a quote source did not count the payments of the order made from it (orders.quote_id over the chain).
--
-- Now the room uses ORD-02/04's paid rule (app.order_money_facts: paid = A + C + greatest(F, R); keep in step) over a set of
-- orders: the source order and every order made from a quote of the chain (the source quote's chain, or for an order the
-- chain of orders.quote_id). With L = the paid links of those orders or of the chain's quotes (counted by their own amount,
-- as before), and P = the recorded or confirmed payments NOT made by an L link:
--   A = counted allocations (not released, not removed) of P payments onto those orders' documents;
--   C = counted opening-credit offsets onto those documents;
--   F = the L links' amounts + for every P payment naming an order (order_id, advance_order_id) or a chain quote
--       (advance_quote_id): its counted amount (amount less active refunds, PAY-08) less its allocations onto those
--       documents, never below 0;
--   R = the active tax invoice-receipts of those orders (a receipt typed for money already linked is the same money:
--       greatest, as the order's own view).
-- Each payment is one row: a payment naming the order and a chain quote, or naming the order and allocated onto its
-- invoice, is counted once (its allocation in A, the rest in F); a payment a counted link made is counted only through
-- the link; a payment a document link made on the order's document (no order_id) is counted through its allocation.
-- Deliberate difference from app.order_money_facts (only makes the room smaller): F subtracts only allocations onto the
-- orders' own documents, so an advance allocated onto an invoice outside the orders (an invoice on the deal or naming the
-- quote) still counts in full, as in 021596. Everything is filtered to the link's business.
--
-- Everything else is 021596's body, unchanged (test 386's pin changed; needs a fresh review).
-- create or replace only; safe to run twice.

CREATE OR REPLACE FUNCTION app.payment_links_check()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_zone text;
  v_today date;
  v_open bigint;
  v_title text;
  v_ok boolean;
  v_count integer;
  v_key text;
  v_pending bigint;
  v_balance bigint;
  v_seen text;
  v_chain_root uuid;
begin
  -- outsider guard on INSERT: RLS refuses (42501) a person who may not record payments here, before anything is revealed.
  -- (An UPDATE by such a person never reaches this trigger: payment_links_update's USING needs the same rights; the
  -- server's merge and FK paths below are judged by their own branches.)
  if tg_op = 'INSERT' and auth.uid() is not null and not (app.can_record_payments(new.organization_id) and app.org_writable(new.organization_id)) then
    return new;
  end if;

  if tg_op = 'INSERT' then
    if num_nonnulls(new.quote_id, new.order_id, new.accounting_document_id, new.contact_id) <> 1 then
      raise exception 'a payment link has exactly one source' using errcode = 'P0001', hint = 'payment_link:source';
    end if;
    -- finding 4: the fake provider only where app.settings `payment_links_fake` = 'on' (never on the hosted project)
    if new.provider = 'fake'
       and coalesce((select s.value from app.settings s where s.key = 'payment_links_fake'), '') <> 'on' then
      raise exception 'the fake payment provider is off here' using errcode = 'P0001', hint = 'payment_link:provider';
    end if;

    select coalesce(o.timezone, 'Asia/Jerusalem') into v_zone from public.organizations o where o.id = new.organization_id;
    v_today := (now() at time zone v_zone)::date;

    -- the source: open by the one rule, and how much of it is open (the total of a quote or order, a document's balance)
    v_ok := app.payment_link_source_open(new.organization_id, new.quote_id, new.order_id, new.accounting_document_id, new.contact_id);
    if new.quote_id is not null then
      v_key := 'quotes';
      select q.total_agorot, 'מקדמה להצעת מחיר' || coalesce(' ' || q.number_display, '')
        into v_open, v_title
        from public.quotes q where q.organization_id = new.organization_id and q.id = new.quote_id;
    elsif new.order_id is not null then
      v_key := 'orders';
      select o.total_agorot, 'תשלום להזמנה' || coalesce(' ' || o.number_display, '')
        into v_open, v_title
        from public.orders o where o.organization_id = new.organization_id and o.id = new.order_id;
    elsif new.accounting_document_id is not null then
      v_key := 'documents';
      select case when v_ok then app.document_balance(d.organization_id, d.id) end,
             'תשלום ל' || app.document_type_label(d.doc_type) || coalesce(' ' || d.number, '')
        into v_open, v_title
        from public.accounting_documents d where d.organization_id = new.organization_id and d.id = new.accounting_document_id;
    else
      v_title := 'תשלום';
      v_open := null;
    end if;
    -- a source that is not in this business: the composite FK (and RLS) refuse it, revealing nothing
    if v_ok is null then
      return new;
    end if;
    -- the plan keys: payments and payment links, then the source's own
    if not app.org_has_feature(new.organization_id, 'payments') then
      raise exception 'payments are not in the plan' using errcode = 'P0001', hint = 'feature:payments';
    end if;
    if not app.org_has_feature(new.organization_id, 'payment_links') then
      raise exception 'payment links are not in the plan' using errcode = 'P0001', hint = 'feature:payment_links';
    end if;
    -- the source's own plan key (a quote needs `quotes`, an order `orders`, a document `documents`)
    if v_key is not null and not app.org_has_feature(new.organization_id, v_key) then
      raise exception 'the source''s module is not in the plan' using errcode = 'P0001', hint = 'feature:' || v_key;
    end if;
    -- delta review 1: a person who sees only part of a document's money gets one neutral answer
    if new.accounting_document_id is not null and auth.uid() is not null then
      v_balance := app.document_balance(new.organization_id, new.accounting_document_id);
      v_seen := current_setting('app.payment_link_caller_balance', true);
      if v_seen is null or split_part(v_seen, ':', 1) <> new.id::text
         or nullif(split_part(v_seen, ':', 2), '')::bigint is distinct from v_balance then
        raise exception 'part of this document''s money is hidden from you' using errcode = 'P0001', hint = 'payment_link:partial';
      end if;
    end if;
    if not v_ok then
      raise exception 'the source is not open for payment' using errcode = 'P0001', hint = 'payment_link:source_state';
    end if;
    -- LNK-04 review (9): a payment needs a deal or a contact, so a source with neither (a company's document or order) takes
    -- no link (its payment could never be recorded)
    if not coalesce(case when new.quote_id is not null
                         then (select q.deal_id is not null or q.contact_id is not null from public.quotes q
                                where q.organization_id = new.organization_id and q.id = new.quote_id)
                         when new.order_id is not null
                         then (select o.deal_id is not null or o.contact_id is not null from public.orders o
                                where o.organization_id = new.organization_id and o.id = new.order_id)
                         when new.accounting_document_id is not null
                         then (select d.deal_id is not null or d.contact_id is not null from public.accounting_documents d
                                where d.organization_id = new.organization_id and d.id = new.accounting_document_id)
                         else true end, false) then
      raise exception 'the source has no deal or contact for the payment' using errcode = 'P0001', hint = 'payment_link:no_customer';
    end if;
    -- the last day: today .. +90 days in the business zone; the link stops at the end of that day
    if new.expires_on is null or new.expires_on < v_today or new.expires_on > v_today + 90 then
      raise exception 'the last day is today up to 90 days ahead' using errcode = 'P0001', hint = 'payment_link:expires';
    end if;
    new.expires_at := ((new.expires_on + 1)::timestamp at time zone v_zone);

    -- at most 20 pending links per source (one lock per business: counts never race)
    perform pg_advisory_xact_lock(hashtextextended('payment_links:' || new.organization_id::text, 0));
    select count(*), coalesce(sum(l.amount_agorot), 0) into v_count, v_pending
      from public.payment_links l
     where l.organization_id = new.organization_id and l.status = 'pending' and l.expires_at > now()
       and l.quote_id is not distinct from new.quote_id and l.order_id is not distinct from new.order_id
       and l.accounting_document_id is not distinct from new.accounting_document_id
       and l.contact_id is not distinct from new.contact_id;
    if v_count >= 20 then
      raise exception 'too many open payment links on this source' using errcode = 'P0001', hint = 'payment_link:max';
    end if;
    -- RVW-130 (ב), 021600: what is already paid on a quote or an order, by ORD-02/04's rule (app.order_money_facts:
    -- A + C + greatest(F, R); keep in step, see the header) over the source order and the orders made from the quote's
    -- version chain (previous_id both ways, this business only; QUO-19's walk; for an order, the chain of orders.quote_id).
    -- A paid link of those orders or of the chain's quotes counts by its amount (in F); a payment it made is left out
    if new.quote_id is not null then
      v_chain_root := new.quote_id;
    elsif new.order_id is not null then
      select o.quote_id into v_chain_root from public.orders o
       where o.organization_id = new.organization_id and o.id = new.order_id;
    end if;
    if new.quote_id is not null or new.order_id is not null then
      v_pending := v_pending + coalesce((
        with recursive older as (
          select q.id, q.previous_id from public.quotes q where q.organization_id = new.organization_id and q.id = v_chain_root
          union
          select q.id, q.previous_id from public.quotes q join older o on q.id = o.previous_id
           where q.organization_id = new.organization_id),
        newer as (
          select q.id from public.quotes q where q.organization_id = new.organization_id and q.id = v_chain_root
          union
          select q.id from public.quotes q join newer n on q.previous_id = n.id
           where q.organization_id = new.organization_id),
        chain as (select id from older union select id from newer),
        -- the orders whose money counts
        ords as (
          select o.id from public.orders o
           where o.organization_id = new.organization_id
             and (o.id = new.order_id or o.quote_id in (select c.id from chain c))),
        -- their documents
        docs as (
          select d.id, d.doc_type, d.status, d.amount_agorot from public.accounting_documents d
           where d.organization_id = new.organization_id and d.order_id in (select x.id from ords x)),
        -- L: the paid links counted by their own amount
        links as (
          select l.payment_id, l.amount_agorot from public.payment_links l
           where l.organization_id = new.organization_id and l.status = 'paid'
             and (l.order_id in (select x.id from ords x) or l.quote_id in (select c.id from chain c))),
        -- counted allocations onto those documents, per payment
        alloc as (
          select a.payment_id, sum(a.amount_agorot)::bigint as amount from public.payment_allocations a
           where a.organization_id = new.organization_id and a.released_at is null and a.removed_at is null
             and a.document_id in (select d.id from docs d)
           group by a.payment_id),
        -- P: every recorded or confirmed payment that names an order or a chain quote, or is allocated onto a document,
        -- once, unless an L link made it; its counted amount is its amount less active refunds (PAY-08)
        pays as (
          select p.id,
                 coalesce(p.order_id in (select x.id from ords x)
                          or p.advance_order_id in (select x.id from ords x)
                          or p.advance_quote_id in (select c.id from chain c), false) as linked,
                 greatest(p.amount_agorot - coalesce((select sum(r.amount_agorot) from public.payment_refunds r
                                                       where r.organization_id = p.organization_id
                                                         and r.payment_id = p.id and r.status = 'active'), 0), 0) as counted
            from public.payments p
           where p.organization_id = new.organization_id and p.status in ('recorded', 'confirmed')
             and (p.order_id in (select x.id from ords x)
                  or p.advance_order_id in (select x.id from ords x)
                  or p.advance_quote_id in (select c.id from chain c)
                  or p.id in (select al.payment_id from alloc al))
             and not exists (select 1 from links l where l.payment_id = p.id))
        -- A + C + greatest(F, R)
        select coalesce((select sum(al.amount) from pays p join alloc al on al.payment_id = p.id), 0)
             + coalesce((select sum(c.amount_agorot) from public.opening_credit_allocations c
                          where c.organization_id = new.organization_id and c.released_at is null and c.removed_at is null
                            and c.document_id in (select d.id from docs d)), 0)
             + greatest(
                 coalesce((select sum(l.amount_agorot) from links l), 0)
                   + coalesce((select sum(greatest(p.counted - coalesce(al.amount, 0), 0))
                                 from pays p left join alloc al on al.payment_id = p.id
                                where p.linked), 0),
                 coalesce((select sum(d.amount_agorot) from docs d
                            where d.status = 'active' and d.doc_type = 'tax_invoice_receipt'), 0))), 0);
    end if;
    -- finding 2: this link and the source's other pending links together never pass what is open
    if v_open is not null and new.amount_agorot > v_open - v_pending then
      raise exception 'the amount is more than is open' using errcode = 'P0001', hint = 'payment_link:over';
    end if;

    -- the server's columns
    new.title := v_title;
    new.currency := 'ILS';
    new.status := 'pending';
    new.status_at := now();
    new.payment_id := null;
    new.paid_at := null;
    new.cancelled_at := null;
    new.cancelled_by := null;
    new.closed_reason := null;
    new.source_checked_at := null;
    new.hosted_url := null;
    -- LNK-02: the page is the worker's (public.payment_link_page_record)
    new.page_created_at := null;
    new.page_error_code := null;
    -- LNK-04: the provider's payment id is the webhook's (public.payment_link_webhook)
    new.provider_payment_id := null;
    -- LNK-01: the fake provider's id is fixed by the link (no page); a real provider's comes from the worker
    new.provider_link_id := case when new.provider = 'fake' then 'fake_' || new.id::text end;
    -- RVW-121: the detach columns are the server's (a purge of the contact)
    new.former_contact_id := null;
    new.customer_deleted_at := null;
    -- LNK-05: the customer's visit to the page and its abandonment are the server's
    new.opened_at := null;
    new.abandoned_at := null;
    new.failed_at := null;
    new.created_by := coalesce(auth.uid(), new.created_by);
    return new;
  end if;

  -- UPDATE. A purged payment clears payment_id through its composite FK (a nested trigger): only that passes
  if pg_trigger_depth() > 1 and new.payment_id is null and old.payment_id is not null
     and (to_jsonb(new) - 'payment_id' - 'updated_at') = (to_jsonb(old) - 'payment_id' - 'updated_at') then
    return new;
  end if;
  -- RVW-121, owner (450) א: a PAID free link is detached from its contact when the contact is purged (the before-delete
  -- trigger contacts_payment_links_detach sets 'detach'), like a sent quote: contact_id cleared, the contact kept in
  -- former_contact_id, customer_deleted_at stamped; nothing else changes (the provider's payment id stays, so a refund
  -- through the provider still works). Only from inside a trigger (pg_trigger_depth() > 1: the contact's before-delete
  -- trigger), as the 'page' and 'on' branches only from the server
  if current_setting('app.payment_link_server', true) = 'detach' and pg_trigger_depth() > 1 then
    if old.status <> 'paid' or old.contact_id is null or new.contact_id is not null
       or new.former_contact_id is distinct from old.contact_id or new.customer_deleted_at is null
       or (to_jsonb(new) - 'contact_id' - 'former_contact_id' - 'customer_deleted_at' - 'updated_at')
          <> (to_jsonb(old) - 'contact_id' - 'former_contact_id' - 'customer_deleted_at' - 'updated_at') then
      raise exception 'only a paid link is detached from its purged contact' using errcode = 'P0001', hint = 'payment_link:frozen';
    end if;
    return new;
  end if;
  -- RVW-121: a privacy erasure of the purged contact empties the detached link's provider page address (sets 'erase'; only
  -- from inside the audit log's trigger)
  if current_setting('app.payment_link_server', true) = 'erase' and pg_trigger_depth() > 1 then
    if old.former_contact_id is null or old.contact_id is not null or new.hosted_url is not null
       or (to_jsonb(new) - 'hosted_url' - 'updated_at') <> (to_jsonb(old) - 'hosted_url' - 'updated_at') then
      raise exception 'only a detached link''s page address is erased' using errcode = 'P0001', hint = 'payment_link:frozen';
    end if;
    return new;
  end if;
  -- a merge moves a free link to the kept contact (app.merge_payment_links sets 'merge'): only contact_id changes
  if current_setting('app.payment_link_server', true) = 'merge'
     and (to_jsonb(new) - 'contact_id' - 'updated_at') = (to_jsonb(old) - 'contact_id' - 'updated_at') then
    return new;
  end if;
  -- LNK-02: the worker's record of the provider's page (public.payment_link_page_record sets 'page'): once, on a pending
  -- link, only the provider's id, the page's address, the time and the last error code; or the error code alone (a retry)
  if current_setting('app.payment_link_server', true) = 'page' and auth.uid() is null then
    if old.status <> 'pending' or new.status <> 'pending' or old.page_created_at is not null
       or (to_jsonb(new) - 'provider_link_id' - 'hosted_url' - 'page_created_at' - 'page_error_code' - 'updated_at')
          <> (to_jsonb(old) - 'provider_link_id' - 'hosted_url' - 'page_created_at' - 'page_error_code' - 'updated_at')
       or (old.provider_link_id is not null and new.provider_link_id is distinct from old.provider_link_id) then
      raise exception 'the provider''s page is recorded once, on a pending link' using errcode = 'P0001', hint = 'payment_link:closed';
    end if;
    return new;
  end if;
  -- LNK-05: the provider's "opened" and "failed" events and the 24-hour abandonment (sets 'mark'): on a pending link only,
  -- each of opened_at, abandoned_at and failed_at written once (null -> a time), nothing else changes (the link stays pending)
  if current_setting('app.payment_link_server', true) = 'mark' and auth.uid() is null then
    if old.status <> 'pending' or new.status <> 'pending'
       or (old.opened_at is not null and new.opened_at is distinct from old.opened_at)
       or (old.abandoned_at is not null and new.abandoned_at is distinct from old.abandoned_at)
       or (old.failed_at is not null and new.failed_at is distinct from old.failed_at)
       or (new.abandoned_at is not null and new.opened_at is null)
       or (to_jsonb(new) - 'opened_at' - 'abandoned_at' - 'failed_at' - 'updated_at') <> (to_jsonb(old) - 'opened_at' - 'abandoned_at' - 'failed_at' - 'updated_at') then
      raise exception 'only a pending link is marked opened, failed or abandoned, once' using errcode = 'P0001', hint = 'payment_link:closed';
    end if;
    return new;
  end if;
  -- the server's status changes (expiry, a closed source; later the provider's webhook): from pending only, never back
  if current_setting('app.payment_link_server', true) = 'on' and auth.uid() is null then
    -- the closing job stamps a pending link it judged still open (only that column)
    if old.status = 'pending' and new.status = 'pending'
       and (to_jsonb(new) - 'source_checked_at' - 'updated_at') = (to_jsonb(old) - 'source_checked_at' - 'updated_at') then
      return new;
    end if;
    if old.status <> 'pending' or new.status not in ('expired', 'paid', 'failed', 'cancelled')
       or (to_jsonb(new) - 'status' - 'status_at' - 'payment_id' - 'paid_at' - 'cancelled_at' - 'closed_reason' - 'source_checked_at' - 'page_error_code' - 'provider_payment_id' - 'updated_at')
          <> (to_jsonb(old) - 'status' - 'status_at' - 'payment_id' - 'paid_at' - 'cancelled_at' - 'closed_reason' - 'source_checked_at' - 'page_error_code' - 'provider_payment_id' - 'updated_at') then
      raise exception 'a payment link moves only from pending' using errcode = 'P0001', hint = 'payment_link:closed';
    end if;
    new.status_at := now();
    if new.status = 'cancelled' then
      new.cancelled_at := now();
      new.cancelled_by := null;
      -- LNK-02: a link whose page could not be made is closed 'page_failed'; every other server cancel is a closed source
      new.closed_reason := case when new.closed_reason = 'page_failed' then 'page_failed' else 'source_closed' end;
    else
      new.cancelled_at := null;
      new.closed_reason := null;
    end if;
    -- LNK-05: a link that expired unpaid counts as abandoned (once: a link abandoned earlier keeps its time)
    if new.status = 'expired' and old.abandoned_at is null then
      new.abandoned_at := now();
    end if;
    -- LNK-04: the provider's payment id only on a paid link
    if new.status <> 'paid' then
      new.provider_payment_id := null;
    end if;
    return new;
  end if;

  -- a person: only cancelling a pending link
  -- (the currency is held to 'ILS' by its own check until DEAL-12)
  if (to_jsonb(new) - 'status' - 'currency' - 'updated_at') <> (to_jsonb(old) - 'status' - 'currency' - 'updated_at') then
    raise exception 'a payment link does not change' using errcode = 'P0001', hint = 'payment_link:frozen';
  end if;
  if new.status is distinct from old.status then
    if old.status <> 'pending' then
      raise exception 'a finished payment link stays as it is' using errcode = 'P0001', hint = 'payment_link:closed';
    end if;
    if new.status <> 'cancelled' then
      raise exception 'a person only cancels a payment link' using errcode = 'P0001', hint = 'payment_link:frozen';
    end if;
    new.cancelled_at := now();
    new.cancelled_by := auth.uid();
    new.status_at := now();
  end if;
  return new;
end;
$function$;
revoke all on function app.payment_links_check() from public, anon, authenticated, service_role;
