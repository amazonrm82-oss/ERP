-- RVW-121 (weekly review 19 November 2026), owner (450) א: a PAID payment link is kept when its contact is purged.
-- A free link ("סכום חופשי") hangs on a contact with on delete cascade (021294: "a link holds no money"). Since LNK-04 a paid
-- link is the only row that holds the provider's payment id, which public.payment_link_refund_begin needs; purging the
-- contact (30 days in the bin, or by hand) took it, and the payment could no longer be refunded through the provider.
-- * A paid link is detached instead, like a sent quote (QUO-07's contacts_quotes_detach): the before-delete trigger
--   contacts_payment_links_detach (definer; skipped while the whole business is being deleted) clears contact_id, keeps the
--   contact in former_contact_id and stamps customer_deleted_at (both server only: no insert or update grant, judged by
--   app.payment_links_check's new 'detach' branch). A link that is not paid (pending, expired, cancelled, failed) still goes
--   with the contact by cascade: it holds no money and no provider payment. Accepted (review): a pending link paid while
--   its contact is being purged can still go by cascade (the webhook then logs an unknown link); locking the pending links in
--   the before-delete trigger would only move the race into a 40P01 between the purge and the webhook.
-- * The shape: exactly one source, or none for a detached paid link (payment_links_source_shape replaces
--   payment_links_one_source).
-- * Reading: a detached link has no source to follow, so owners and admins read it (app.role_in, so a support session
--   reads nothing), like a detached quote. The update policy needs a source, so nobody changes it (a paid link never
--   changes anyway). public.payment_link_refund_begin finds the link by its payment and is unchanged.
-- * Personal data on a link: the title is its type and number ("תשלום" for a free link), amounts and provider ids; the
--   provider's page address (hosted_url) may carry the customer's details at the provider. A privacy erasure of the purged
--   contact (its own `erase` audit entry, trigger audit_log_payment_links_erase, as PRK-02's requests) empties hosted_url
--   on the links detached from it and erases those links' audit entries.
-- * app.payment_link_refund_requests.link_id and app.payment_webhook_events.link_id get a composite FK
--   (organization_id, link_id) on delete set null (link_id), with their indexes; link_id of the requests becomes nullable
--   (a request whose link is gone is refused by the claim as before: refund:payment_state). Added NOT VALID, and validated
--   only when no existing row dangles (no row is changed).
-- app.payment_links_check is 021316's body plus the two server branches and two lines of the insert path. Safe to run twice.

alter table public.payment_links add column if not exists former_contact_id uuid;
alter table public.payment_links add column if not exists customer_deleted_at timestamptz;

do $$
begin
  if not exists (select 1 from pg_constraint where conrelid = 'public.payment_links'::regclass and conname = 'payment_links_source_shape') then
    alter table public.payment_links add constraint payment_links_source_shape check (
      num_nonnulls(quote_id, order_id, accounting_document_id, contact_id) = 1
      or (num_nonnulls(quote_id, order_id, accounting_document_id, contact_id) = 0
          and status = 'paid' and former_contact_id is not null and customer_deleted_at is not null)) not valid;
  end if;
end;
$$;
alter table public.payment_links validate constraint payment_links_source_shape;
alter table public.payment_links drop constraint if exists payment_links_one_source;

create index if not exists payment_links_former_contact_idx on public.payment_links (organization_id, former_contact_id)
  where former_contact_id is not null;

alter policy payment_links_select on public.payment_links
  using (case when payment_links.quote_id is not null
              then exists (select 1 from public.quotes q where q.organization_id = payment_links.organization_id and q.id = payment_links.quote_id)
              when payment_links.order_id is not null
              then exists (select 1 from public.orders o where o.organization_id = payment_links.organization_id and o.id = payment_links.order_id)
              when payment_links.accounting_document_id is not null
              then exists (select 1 from public.accounting_documents d
                            where d.organization_id = payment_links.organization_id and d.id = payment_links.accounting_document_id)
              when payment_links.contact_id is not null
              then exists (select 1 from public.contacts c where c.organization_id = payment_links.organization_id and c.id = payment_links.contact_id)
              -- RVW-121: a paid link detached from its purged contact
              else coalesce(app.role_in(payment_links.organization_id) in ('owner', 'admin'), false)
         end);

create or replace function app.payment_links_check() returns trigger
language plpgsql security definer
set search_path = ''
as $$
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
    -- delta review 2: a quote's or an order's links already paid count too (a document's balance already holds its payments)
    if new.quote_id is not null or new.order_id is not null then
      v_pending := v_pending + coalesce((
        select sum(l.amount_agorot) from public.payment_links l
         where l.organization_id = new.organization_id and l.status = 'paid'
           and l.quote_id is not distinct from new.quote_id and l.order_id is not distinct from new.order_id), 0);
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
$$;
revoke all on function app.payment_links_check() from public, anon, authenticated, service_role;

-- ----------------------------------------------------------------------------
-- The purge of a contact detaches its paid free links (the others go with it by cascade)
-- ----------------------------------------------------------------------------
create or replace function app.payment_links_detach_contact() returns trigger
language plpgsql security definer
set search_path = ''
as $$
declare
  v_server text := current_setting('app.payment_link_server', true);
begin
  -- the whole business is being deleted: its links go with it (an audit entry would break the audit log's foreign key)
  if not app.org_exists(old.organization_id) then
    return old;
  end if;
  perform set_config('app.payment_link_server', 'detach', true);
  update public.payment_links l
     set contact_id = null, former_contact_id = old.id, customer_deleted_at = now()
   where l.organization_id = old.organization_id and l.contact_id = old.id and l.status = 'paid';
  perform set_config('app.payment_link_server', coalesce(v_server, ''), true);
  return old;
end;
$$;
revoke all on function app.payment_links_detach_contact() from public, anon, authenticated, service_role;

create or replace trigger contacts_payment_links_detach before delete on public.contacts
  for each row execute function app.payment_links_detach_contact();

-- ----------------------------------------------------------------------------
-- The privacy erasure of the purged contact reaches the links detached from it
-- ----------------------------------------------------------------------------
create or replace function app.payment_links_erase() returns trigger
language plpgsql security definer
set search_path = ''
as $$
declare
  v_ids uuid[];
  v_server text := current_setting('app.payment_link_server', true);
begin
  select coalesce(array_agg(l.id), '{}'::uuid[]) into v_ids
    from public.payment_links l
   where l.organization_id = new.organization_id and l.former_contact_id = new.entity_id and l.contact_id is null;
  if cardinality(v_ids) = 0 then
    return null;
  end if;
  perform set_config('app.payment_link_server', 'erase', true);
  update public.payment_links l set hosted_url = null
   where l.organization_id = new.organization_id and l.id = any (v_ids) and l.hosted_url is not null;
  perform set_config('app.payment_link_server', coalesce(v_server, ''), true);
  -- the links' own history (the contact's id and the page address in it, and the entry the update above just wrote)
  update public.audit_log a set changes = '{"erased": true}'::jsonb
   where a.organization_id = new.organization_id and a.entity_type = 'payment_links' and a.entity_id = any (v_ids)
     and a.changes is distinct from '{"erased": true}'::jsonb;
  return null;
end;
$$;
revoke all on function app.payment_links_erase() from public, anon, authenticated, service_role;

create or replace trigger audit_log_payment_links_erase after insert on public.audit_log
  for each row when (new.action = 'erase' and new.entity_type = 'contacts' and new.entity_id is not null)
  execute function app.payment_links_erase();

-- ----------------------------------------------------------------------------
-- The two app tables that name a link: a composite FK, set null when the link goes
-- ----------------------------------------------------------------------------
alter table app.payment_link_refund_requests alter column link_id drop not null;
create index if not exists payment_link_refund_requests_link_idx on app.payment_link_refund_requests (organization_id, link_id);
create index if not exists payment_webhook_events_link_idx on app.payment_webhook_events (organization_id, link_id);

do $$
begin
  if not exists (select 1 from pg_constraint where conrelid = 'app.payment_link_refund_requests'::regclass
                  and conname = 'payment_link_refund_requests_link_fk') then
    alter table app.payment_link_refund_requests add constraint payment_link_refund_requests_link_fk
      foreign key (organization_id, link_id) references public.payment_links (organization_id, id) on delete set null (link_id) not valid;
  end if;
  if not exists (select 1 from pg_constraint where conrelid = 'app.payment_webhook_events'::regclass
                  and conname = 'payment_webhook_events_link_fk') then
    alter table app.payment_webhook_events add constraint payment_webhook_events_link_fk
      foreign key (organization_id, link_id) references public.payment_links (organization_id, id) on delete set null (link_id) not valid;
  end if;
  -- validated only when no existing row names a link that is gone (nothing is rewritten)
  if not exists (select 1 from app.payment_link_refund_requests r
                  where r.link_id is not null
                    and not exists (select 1 from public.payment_links l where l.organization_id = r.organization_id and l.id = r.link_id)) then
    alter table app.payment_link_refund_requests validate constraint payment_link_refund_requests_link_fk;
  end if;
  if not exists (select 1 from app.payment_webhook_events e
                  where e.link_id is not null and e.organization_id is not null
                    and not exists (select 1 from public.payment_links l where l.organization_id = e.organization_id and l.id = e.link_id)) then
    alter table app.payment_webhook_events validate constraint payment_webhook_events_link_fk;
  end if;
end;
$$;
