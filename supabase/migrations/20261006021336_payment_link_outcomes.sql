-- =============================================================================
-- LNK-05: a failed or abandoned payment link on the timeline, and automation triggers for it
-- =============================================================================
-- Owner's answers (415) ג and (416) א (18 November 2026):
-- * "Abandoned" = the link expired without payment, OR the customer opened the provider's payment page and did not pay
--   within 24 hours. "Failed" = the provider's signed webhook says the payment failed.
-- * A payment reminder an automation sends is a SERVICE message, never marketing (the rule's send step takes a
--   requested_document or collection template only; trigger automations_payment_link_service below).
--
-- * public.payment_links.opened_at (server only): the first time the provider's webhook said the customer opened the page
--   (a new event status 'opened', verified like every other event). public.payment_links.abandoned_at (server only): once
--   per link, by the job app.mark_abandoned_payment_links (pg_cron `crm-payment-link-abandoned`, every 15 minutes: a
--   pending link opened 24 hours ago or more and still unpaid) or by the expiry itself (app.payment_links_check stamps it
--   when a link that was not abandoned yet expires). Both written only under the new server branch 'mark' of
--   app.payment_links_check (a pending link, each column once, nothing else).
-- * public.payment_links.failed_at (server only, review of 23 November 2026): the first time the provider's webhook said a
--   payment attempt on a pending link failed. The link stays PENDING: the customer may try again on the same page and pay,
--   and a later 'paid' event records the payment as usual. Written once under the 'mark' branch.
-- * public.payment_link_webhook: a 'failed' event on a pending link not failed yet stamps failed_at; an 'opened' event on a
--   pending link not opened yet stamps opened_at; anything else stays an event only ('not_handled').
-- * The timeline: the definer AFTER trigger payment_links_outcome writes ONE `system` entry with no author on the link's deal
--   and contact (those of its quote, order or document, or its own contact): kinds payment_link_failed,
--   payment_link_expired (expired unpaid) and payment_link_abandoned (opened and not paid in 24 hours); the body names the
--   link's title only (its type and number), never the customer or the amount. No person writes, changes or deletes such an
--   entry (app.activities_payment_link_entry_guard, hint activity:payment_link_entry). Not contact (system is not a contact
--   type) and not activity: app.scheduled_no_activity, app.automation_run_facts and app.automation_event_still_holds skip
--   the three kinds beside library_viewed and prefill_submitted (bodies of 021266, one changed line each).
-- * Automations (AUT-04's pattern): trigger types payment_link_failed and payment_link_abandoned (an abandonment and an
--   expiry unpaid are one event per link, at the first of them), deal and contact rules, plan keys payments AND
--   payment_links (app.automation_trigger_feature / app.automation_trigger_flags; app.process_outbox now asks
--   app.automation_trigger_flags_ok, which gives every earlier type the same answer as before). One outbox event per linked
--   record (app.emit_commercial_event), payload {link_id, amount_agorot, reason failed|opened|expired}. AUT-06: the facts are
--   the link id; a retry runs only while the link is still unpaid: pending with failed_at, or pending or expired and
--   abandoned. The failed entry and event come from the failed_at stamp, once per link.
-- app.payment_links_check is 021334's body plus the 'mark' branch, the expiry stamp and two insert lines (test 386's pin).
-- Every statement is safe to run twice. No drops but the constraints' own replacement, no row removal.

alter table public.payment_links add column if not exists opened_at timestamptz;
alter table public.payment_links add column if not exists abandoned_at timestamptz;
alter table public.payment_links add column if not exists failed_at timestamptz;

-- the job's scan: pending links that were opened and not abandoned yet
create index if not exists payment_links_opened_pending_idx on public.payment_links (opened_at)
  where status = 'pending' and opened_at is not null and abandoned_at is null;

-- the webhook's event status and outcomes
alter table app.payment_webhook_events drop constraint if exists payment_webhook_events_status_check;
alter table app.payment_webhook_events add constraint payment_webhook_events_status_check
  check (status in ('pending', 'paid', 'failed', 'expired', 'cancelled', 'opened')) not valid;
alter table app.payment_webhook_events validate constraint payment_webhook_events_status_check;
alter table app.payment_webhook_events drop constraint if exists payment_webhook_events_outcome_check;
alter table app.payment_webhook_events add constraint payment_webhook_events_outcome_check
  check (outcome in ('received', 'recorded', 'paid_unrecorded', 'already_paid', 'paid_not_open', 'unknown_link',
                     'ambiguous_link', 'not_handled', 'amount_mismatch', 'failed_recorded', 'opened_recorded')) not valid;
alter table app.payment_webhook_events validate constraint payment_webhook_events_outcome_check;


-- ----------------------------------------------------------------------------
-- app.payment_links_check: 021334's body plus the 'mark' branch, the expiry's abandonment stamp and two insert lines
-- ----------------------------------------------------------------------------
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

-- ----------------------------------------------------------------------------
-- The timeline entries: written by the server only, no author
-- ----------------------------------------------------------------------------
create or replace function app.activities_payment_link_entry_guard() returns trigger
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
  if tg_op in ('UPDATE', 'DELETE') then
    if coalesce(old.metadata ->> 'kind', '') in ('payment_link_failed', 'payment_link_expired', 'payment_link_abandoned') then
      raise exception 'a payment link on the timeline is history' using errcode = '42501', hint = 'activity:payment_link_entry';
    end if;
  end if;
  if tg_op in ('INSERT', 'UPDATE') then
    if coalesce(new.metadata ->> 'kind', '') in ('payment_link_failed', 'payment_link_expired', 'payment_link_abandoned') then
      raise exception 'only the server writes a payment link entry' using errcode = '42501', hint = 'activity:payment_link_entry';
    end if;
  end if;
  if tg_op = 'DELETE' then
    return old;
  end if;
  return new;
end;
$$;
revoke all on function app.activities_payment_link_entry_guard() from public, anon, authenticated, service_role;

create or replace trigger activities_payment_link_entry_guard before insert or update or delete on public.activities
  for each row execute function app.activities_payment_link_entry_guard();

-- no author (as the money entries; app.activities_money_entry_author clears created_by)
create or replace trigger activities_zz_payment_link_entry_author before insert on public.activities
  for each row when (new.type = 'system'
                     and coalesce(new.metadata ->> 'kind', '') in ('payment_link_failed', 'payment_link_expired', 'payment_link_abandoned'))
  execute function app.activities_money_entry_author();

-- the entry, and the automation event, when a link fails, expires unpaid or is abandoned
create or replace function app.payment_links_outcome() returns trigger
language plpgsql security definer
set search_path = ''
as $$
declare
  v_deal uuid;
  v_contact uuid;
  v_title text := coalesce(nullif(left(new.title, 120), ''), 'תשלום');
  v_state text;
  v_abandoned boolean := new.abandoned_at is not null and old.abandoned_at is null;
  -- a failed attempt: the first failed_at stamp on a link that is still pending (the customer may still pay)
  v_failed boolean := new.failed_at is not null and old.failed_at is null and new.status = 'pending';
begin
  if not ((new.status = 'expired' and old.status = 'pending') or v_abandoned or v_failed) then
    return null;
  end if;
  begin
    if new.quote_id is not null then
      select q.deal_id, q.contact_id into v_deal, v_contact from public.quotes q
       where q.organization_id = new.organization_id and q.id = new.quote_id;
    elsif new.order_id is not null then
      select o.deal_id, o.contact_id into v_deal, v_contact from public.orders o
       where o.organization_id = new.organization_id and o.id = new.order_id;
    elsif new.accounting_document_id is not null then
      select d.deal_id, d.contact_id into v_deal, v_contact from public.accounting_documents d
       where d.organization_id = new.organization_id and d.id = new.accounting_document_id;
    else
      v_contact := new.contact_id;
    end if;
    if v_deal is null and v_contact is null then
      return null;
    end if;
    if v_failed then
      insert into public.activities (organization_id, type, deal_id, contact_id, body, metadata)
      values (new.organization_id, 'system', v_deal, v_contact, 'ניסיון תשלום בקישור נכשל · ' || v_title,
              jsonb_build_object('kind', 'payment_link_failed', 'payment_link_id', new.id));
      perform app.emit_commercial_event(new.organization_id, 'payment_link_failed',
        jsonb_build_object('link_id', new.id, 'amount_agorot', new.amount_agorot, 'reason', 'failed'),
        jsonb_build_object('deal', v_deal, 'contact', v_contact));
    elsif new.status = 'expired' and old.status = 'pending' then
      insert into public.activities (organization_id, type, deal_id, contact_id, body, metadata)
      values (new.organization_id, 'system', v_deal, v_contact, 'קישור התשלום פג בלי תשלום · ' || v_title,
              jsonb_build_object('kind', 'payment_link_expired', 'payment_link_id', new.id));
    elsif v_abandoned then
      insert into public.activities (organization_id, type, deal_id, contact_id, body, metadata)
      values (new.organization_id, 'system', v_deal, v_contact, 'הלקוח פתח את דף התשלום ולא שילם · ' || v_title,
              jsonb_build_object('kind', 'payment_link_abandoned', 'payment_link_id', new.id));
    end if;
    -- one abandonment event per link, at the first of "opened and not paid in 24 hours" and "expired unpaid"
    if v_abandoned then
      perform app.emit_commercial_event(new.organization_id, 'payment_link_abandoned',
        jsonb_build_object('link_id', new.id, 'amount_agorot', new.amount_agorot,
                           'reason', case when new.status = 'expired' then 'expired' else 'opened' end),
        jsonb_build_object('deal', v_deal, 'contact', v_contact));
    end if;
  exception when others then
    get stacked diagnostics v_state = returned_sqlstate;
    -- a deadlock, a serialization failure or a lock not taken: the whole step is tried again (webhook, job)
    if v_state in ('40P01', '40001', '55P03') then
      raise;
    end if;
    -- never fails the expiry, the webhook or the job: the entry is lost, the link's state stays right
    raise warning 'payment link outcome entry not written (%)', v_state;
  end;
  return null;
end;
$$;
revoke all on function app.payment_links_outcome() from public, anon, authenticated, service_role;

create or replace trigger payment_links_outcome after update of status, abandoned_at, failed_at on public.payment_links
  for each row execute function app.payment_links_outcome();

-- ----------------------------------------------------------------------------
-- Abandonment (pg_cron `crm-payment-link-abandoned`, every 15 minutes): a pending link opened 24 hours ago or more and
-- not abandoned yet (a link whose last day already passed is the expiry's)
-- ----------------------------------------------------------------------------
create or replace function app.mark_abandoned_payment_links(p_limit integer default 2000) returns integer
language plpgsql security definer
set search_path = ''
as $$
declare
  v_server text := current_setting('app.payment_link_server', true);
  v_count integer;
begin
  perform set_config('app.payment_link_server', 'mark', true);
  with due as (
    select l.id from public.payment_links l
     where l.status = 'pending' and l.opened_at is not null and l.abandoned_at is null
       and l.opened_at <= now() - interval '24 hours' and l.expires_at > now()
     order by l.opened_at, l.id
     limit greatest(coalesce(p_limit, 2000), 1)
     for update skip locked)
  update public.payment_links l set abandoned_at = now()
    from due where l.id = due.id;
  get diagnostics v_count = row_count;
  perform set_config('app.payment_link_server', coalesce(v_server, ''), true);
  return v_count;
end;
$$;
revoke all on function app.mark_abandoned_payment_links(integer) from public, anon, authenticated, service_role;

do $$
begin
  if exists (select 1 from pg_extension where extname = 'pg_cron') then
    perform cron.schedule('crm-payment-link-abandoned', '7,22,37,52 * * * *', 'select app.mark_abandoned_payment_links();');
  end if;
end;
$$;


-- ----------------------------------------------------------------------------
-- public.payment_link_webhook: 021318's body plus the 'failed' and 'opened' events
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.payment_link_webhook(p_provider text, p_event jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_event_id text;
  v_link_ref text;
  v_status text;
  v_paid bigint;
  v_payment_ref text;
  v_currency text;
  v_installments integer;
  v_minute timestamptz := date_trunc('minute', now());
  v_hits integer;
  v_inserted boolean;
  v_count integer;
  v_link public.payment_links;
  v_today date;
  v_deal uuid;
  v_contact uuid;
  v_order uuid;
  v_quote uuid;
  v_payment uuid;
  v_balance bigint;
  v_state text;
  v_server text;
begin
  if p_event is null or jsonb_typeof(p_event) <> 'object' then
    return jsonb_build_object('status', 'invalid');
  end if;
  v_event_id := p_event ->> 'event_id';
  v_link_ref := p_event ->> 'provider_link_id';
  v_status := p_event ->> 'status';
  v_payment_ref := nullif(p_event ->> 'provider_payment_id', '');
  v_currency := nullif(p_event ->> 'currency', '');
  if coalesce(v_event_id, '') !~ '^[A-Za-z0-9_.:-]{1,128}$' or coalesce(v_link_ref, '') !~ '^[A-Za-z0-9_.:-]{1,128}$'
     or coalesce(v_status, '') not in ('pending', 'paid', 'failed', 'expired', 'cancelled', 'opened')
     or (v_payment_ref is not null and v_payment_ref !~ '^[A-Za-z0-9_.:-]{1,128}$')
     or (v_currency is not null and v_currency !~ '^[A-Z]{3}$')
     or (p_event ? 'paid_agorot' and jsonb_typeof(p_event -> 'paid_agorot') not in ('number', 'null'))
     or (p_event ? 'installments' and jsonb_typeof(p_event -> 'installments') not in ('number', 'null')) then
    return jsonb_build_object('status', 'invalid');
  end if;
  begin
    v_paid := (p_event ->> 'paid_agorot')::bigint;
    v_installments := (p_event ->> 'installments')::integer;
  exception when others then
    return jsonb_build_object('status', 'invalid');
  end;
  if (v_paid is not null and v_paid not between 1 and 1000000000000) or (v_installments is not null and v_installments not between 1 and 36) then
    return jsonb_build_object('status', 'invalid');
  end if;
  -- review 1, 5: a paid event names what was paid, in which currency, and the provider's payment
  if v_status = 'paid' and (v_paid is null or v_currency is null or v_payment_ref is null) then
    return jsonb_build_object('status', 'invalid');
  end if;
  if not app.payment_link_provider_usable(p_provider) then
    return jsonb_build_object('status', 'ignored');
  end if;

  -- 3,000 events a minute in total, one row per minute of the hour (reused)
  insert into app.payment_webhook_minutes as m (slot, minute, hits)
  values (extract(minute from v_minute)::smallint, v_minute, 1)
  on conflict (slot) do update
     set hits = case when m.minute = excluded.minute then m.hits + 1 else 1 end, minute = excluded.minute
  returning hits into v_hits;
  if v_hits > app.payment_webhook_limit() then
    return jsonb_build_object('status', 'busy');
  end if;

  -- once per provider event
  insert into app.payment_webhook_events (provider, event_id, status)
  values (p_provider, v_event_id, v_status)
  on conflict (provider, event_id) do nothing
  returning true into v_inserted;
  if not coalesce(v_inserted, false) then
    return jsonb_build_object('status', 'duplicate');
  end if;

  select count(*) into v_count from public.payment_links l where l.provider = p_provider and l.provider_link_id = v_link_ref;
  if v_count <> 1 then
    update app.payment_webhook_events e set outcome = case when v_count = 0 then 'unknown_link' else 'ambiguous_link' end
     where e.provider = p_provider and e.event_id = v_event_id;
    -- review 6: a paid event nobody can take is logged (ids and codes only)
    if v_status = 'paid' then
      insert into app.platform_log (action, details)
      values ('payment_link.webhook_unknown',
              jsonb_build_object('provider', p_provider, 'event_id', v_event_id, 'provider_link_id', v_link_ref,
                                 'outcome', case when v_count = 0 then 'unknown_link' else 'ambiguous_link' end));
    end if;
    return jsonb_build_object('status', 'ignored');
  end if;
  select * into v_link from public.payment_links l where l.provider = p_provider and l.provider_link_id = v_link_ref for update;
  update app.payment_webhook_events e set organization_id = v_link.organization_id, link_id = v_link.id
   where e.provider = p_provider and e.event_id = v_event_id;

  -- LNK-05: a payment attempt failed at the provider: the first time on a pending link, failed_at is stamped and the link
  -- STAYS pending (the customer may try again on the same page; a later 'paid' event is recorded as usual). The timeline
  -- entry and the automation event are app.payment_links_outcome's, once per link
  if v_status = 'failed' and v_link.status = 'pending' and v_link.failed_at is null then
    v_server := current_setting('app.payment_link_server', true);
    perform set_config('app.payment_link_server', 'mark', true);
    update public.payment_links l set failed_at = now()
     where l.organization_id = v_link.organization_id and l.id = v_link.id;
    perform set_config('app.payment_link_server', coalesce(v_server, ''), true);
    update app.payment_webhook_events e set outcome = 'failed_recorded' where e.provider = p_provider and e.event_id = v_event_id;
    return jsonb_build_object('status', 'link_failed');
  end if;
  -- LNK-05: the customer opened the provider's page: the first time on a pending link only (the 24 hours count from it)
  if v_status = 'opened' and v_link.status = 'pending' and v_link.opened_at is null then
    v_server := current_setting('app.payment_link_server', true);
    perform set_config('app.payment_link_server', 'mark', true);
    update public.payment_links l set opened_at = now()
     where l.organization_id = v_link.organization_id and l.id = v_link.id;
    perform set_config('app.payment_link_server', coalesce(v_server, ''), true);
    update app.payment_webhook_events e set outcome = 'opened_recorded' where e.provider = p_provider and e.event_id = v_event_id;
    return jsonb_build_object('status', 'link_opened');
  end if;
  if v_status <> 'paid' then
    -- any other event (pending, expired, cancelled; failed or opened on a link that is not pending, a second failure or
    -- opening): kept
    -- as an event only
    update app.payment_webhook_events e set outcome = 'not_handled' where e.provider = p_provider and e.event_id = v_event_id;
    return jsonb_build_object('status', 'ignored');
  end if;
  if v_link.status = 'paid' and v_link.provider_payment_id = v_payment_ref then
    update app.payment_webhook_events e set outcome = 'already_paid' where e.provider = p_provider and e.event_id = v_event_id;
    return jsonb_build_object('status', 'duplicate');
  end if;
  if v_link.status <> 'pending' then
    update app.payment_webhook_events e set outcome = 'paid_not_open' where e.provider = p_provider and e.event_id = v_event_id;
    perform app.payment_link_notice(v_link.organization_id, null, 'שולם קישור תשלום שכבר לא היה פתוח',
      'ספק הסליקה דיווח על תשלום בקישור' || coalesce(' "' || left(v_link.title, 120) || '"', '')
      || ', שכבר לא היה פתוח (בוטל, פג תוקף או שולם). התשלום לא נרשם במערכת. בדקו אצל ספק הסליקה, ורשמו את התשלום ידנית או החזירו אותו.');
    return jsonb_build_object('status', 'ignored');
  end if;
  -- review 1: exactly the link's amount, in ILS, within its instalments; anything else is not taken
  if v_currency <> 'ILS' or v_paid <> v_link.amount_agorot or coalesce(v_installments, 1) > v_link.max_installments then
    update app.payment_webhook_events e set outcome = 'amount_mismatch' where e.provider = p_provider and e.event_id = v_event_id;
    perform app.payment_link_notice(v_link.organization_id, null, 'תשלום בקישור לא תאם את הקישור',
      'ספק הסליקה דיווח על תשלום בקישור' || coalesce(' "' || left(v_link.title, 120) || '"', '')
      || ' בסכום, במטבע או במספר תשלומים שלא תואמים את הקישור. התשלום לא נרשם במערכת. בדקו אצל ספק הסליקה, ורשמו את התשלום ידנית או החזירו אותו.');
    return jsonb_build_object('status', 'ignored');
  end if;

  -- the payment, as the server, on the link's source
  select (now() at time zone coalesce(o.timezone, 'Asia/Jerusalem'))::date into v_today
    from public.organizations o where o.id = v_link.organization_id;
  if v_link.quote_id is not null then
    select q.deal_id, q.contact_id into v_deal, v_contact from public.quotes q
     where q.organization_id = v_link.organization_id and q.id = v_link.quote_id;
    v_quote := v_link.quote_id;
  elsif v_link.order_id is not null then
    select o.deal_id, o.contact_id into v_deal, v_contact from public.orders o
     where o.organization_id = v_link.organization_id and o.id = v_link.order_id;
    v_order := v_link.order_id;
  elsif v_link.accounting_document_id is not null then
    select d.deal_id, d.contact_id into v_deal, v_contact from public.accounting_documents d
     where d.organization_id = v_link.organization_id and d.id = v_link.accounting_document_id;
  else
    v_contact := v_link.contact_id;
  end if;
  begin
    insert into public.payments
      (organization_id, deal_id, contact_id, amount_agorot, paid_on, method, installments, reference, note, status,
       order_id, is_advance, advance_quote_id)
    values
      (v_link.organization_id, v_deal, v_contact, v_paid, coalesce(v_today, current_date), 'credit',
       coalesce(v_installments, 1), left(v_payment_ref, 100), 'שולם בקישור תשלום', 'confirmed',
       v_order, v_quote is not null, v_quote)
    returning id into v_payment;
  exception when others then
    get stacked diagnostics v_state = returned_sqlstate;
    -- a deadlock, a serialization failure or a lock not taken: the provider sends the event again
    if v_state in ('40P01', '40001', '55P03') then
      raise;
    end if;
    v_payment := null;
  end;
  if v_payment is not null and v_link.accounting_document_id is not null then
    v_balance := app.document_balance(v_link.organization_id, v_link.accounting_document_id);
    if coalesce(v_balance, 0) > 0 then
      begin
        insert into public.payment_allocations (organization_id, payment_id, document_id, amount_agorot)
        values (v_link.organization_id, v_payment, v_link.accounting_document_id, least(v_balance, v_paid));
      exception when others then
        get stacked diagnostics v_state = returned_sqlstate;
        if v_state in ('40P01', '40001', '55P03') then
          raise;
        end if;
      end;
    end if;
  end if;

  v_server := current_setting('app.payment_link_server', true);
  perform set_config('app.payment_link_server', 'on', true);
  update public.payment_links l
     set status = 'paid', payment_id = v_payment, paid_at = now(), provider_payment_id = v_payment_ref
   where l.organization_id = v_link.organization_id and l.id = v_link.id;
  perform set_config('app.payment_link_server', coalesce(v_server, ''), true);
  update app.payment_webhook_events e
     set outcome = case when v_payment is null then 'paid_unrecorded' else 'recorded' end, payment_id = v_payment
   where e.provider = p_provider and e.event_id = v_event_id;
  if v_payment is null then
    perform app.payment_link_notice(v_link.organization_id, null, 'תשלום בקישור לא נרשם',
      'הלקוח שילם בקישור' || coalesce(' "' || left(v_link.title, 120) || '"', '')
      || ', אבל לא הצלחנו לרשום את התשלום (המסמך או הלקוח כבר לא מקושרים). רשמו את התשלום ידנית.');
    return jsonb_build_object('status', 'paid_unrecorded');
  end if;
  -- LNK-04b (owner (422) א): recorded while the business is closed: the owners are told; never fails the webhook
  if not app.org_writable(v_link.organization_id) then
    begin
      perform app.payment_link_owner_notice(v_link.organization_id, 'התקבל תשלום בקישור בזמן שהעסק סגור',
        'הלקוח שילם בקישור' || coalesce(' "' || left(v_link.title, 120) || '"', '')
        || ', והתשלום נרשם במערכת. העסק סגור כרגע (מושעה, מבוטל, לקריאה בלבד או ממתין למחיקה). בדקו את התשלום, ואם צריך החזירו אותו אצל ספק הסליקה.');
    exception when others then
      get stacked diagnostics v_state = returned_sqlstate;
      if v_state in ('40P01', '40001', '55P03') then
        raise;
      end if;
    end;
  end if;
  return jsonb_build_object('status', 'recorded');
end;
$function$;
revoke all on function public.payment_link_webhook(text, jsonb) from public, anon, authenticated;
grant execute on function public.payment_link_webhook(text, jsonb) to service_role;

-- ----------------------------------------------------------------------------
-- Automations: the two trigger types (AUT-04's branches), and the three skip lists (bodies of 021266, one changed line each)
-- ----------------------------------------------------------------------------
alter table public.automations drop constraint if exists automations_trigger_type_check;
alter table public.automations add constraint automations_trigger_type_check check (trigger_type = any (array[
  'created', 'field_changed', 'task_completed', 'deal_won', 'deal_lost', 'no_activity', 'stuck_in_stage', 'birthday',
  'task_due_soon', 'date_reached', 'payment_received', 'payment_confirmed', 'quote_viewed', 'quote_accepted',
  'quote_declined', 'quote_expired', 'document_recorded', 'meeting_scheduled', 'meeting_cancelled', 'meeting_no_show',
  'debt_overdue', 'form_submitted', 'schedule', 'manual', 'customer_dormant', 'payment_link_failed',
  'payment_link_abandoned'])) not valid;
alter table public.automations validate constraint automations_trigger_type_check;


CREATE OR REPLACE FUNCTION app.automation_trigger_feature(p_trigger text)
 RETURNS text
 LANGUAGE sql
 IMMUTABLE
 SET search_path TO ''
AS $function$
  select case
    when p_trigger in ('payment_received', 'payment_confirmed') then 'payments'
    when p_trigger in ('quote_viewed', 'quote_accepted', 'quote_declined', 'quote_expired') then 'quotes'
    when p_trigger = 'document_recorded' then 'documents'
    -- LNK-05: the link's own key (app.automation_trigger_flags adds payments)
    when p_trigger in ('payment_link_failed', 'payment_link_abandoned') then 'payment_links'
  end
$function$;
revoke all on function app.automation_trigger_feature(text) from public, anon, authenticated, service_role;


CREATE OR REPLACE FUNCTION app.automation_trigger_flags(p_trigger text)
 RETURNS text[]
 LANGUAGE sql
 IMMUTABLE
 SET search_path TO ''
AS $function$
  select case
    when p_trigger = 'debt_overdue' then array['documents', 'payments']
    -- LNK-05: payment links need payments and payment links
    when p_trigger in ('payment_link_failed', 'payment_link_abandoned') then array['payments', 'payment_links']
    when app.automation_trigger_feature(p_trigger) is not null then array[app.automation_trigger_feature(p_trigger)]
    else array[]::text[]
  end
$function$;
revoke all on function app.automation_trigger_flags(text) from public, anon, authenticated, service_role;


CREATE OR REPLACE FUNCTION app.automation_event_matches(p_auto automations, p_event outbox_events, p_record jsonb)
 RETURNS boolean
 LANGUAGE sql
 IMMUTABLE
 SET search_path TO ''
AS $function$
  select p_auto.entity_type = p_event.entity_type and case p_auto.trigger_type
    when 'created' then p_event.event_type = p_auto.entity_type || '.created'
    when 'field_changed' then p_event.event_type = p_auto.entity_type || '.updated'
      and coalesce(p_event.payload -> 'changed', '[]'::jsonb) ? (p_auto.trigger_config ->> 'field')
      -- AUT-03: any built-in column or a custom field ('cf:<key>'); the value compared as text
      and ((p_auto.trigger_config ->> 'to') is null
           or app.automation_field_value(p_record, p_auto.trigger_config ->> 'field') #>> '{}' = p_auto.trigger_config ->> 'to')
    when 'task_completed' then p_event.event_type = 'task.updated'
      and coalesce(p_event.payload -> 'changed', '[]'::jsonb) ? 'status' and p_record ->> 'status' = 'done'
    when 'deal_won' then p_event.event_type = 'deal.updated'
      and coalesce(p_event.payload -> 'changed', '[]'::jsonb) ? 'status' and p_record ->> 'status' = 'won'
    when 'deal_lost' then p_event.event_type = 'deal.updated'
      and coalesce(p_event.payload -> 'changed', '[]'::jsonb) ? 'status' and p_record ->> 'status' = 'lost'
    -- PAY-07: at least min_agorot when the rule sets it (a value that is not a JSON number is ignored)
    when 'payment_received' then p_event.event_type = 'payment_received'
      and (jsonb_typeof(p_auto.trigger_config -> 'min_agorot') is distinct from 'number'
           or jsonb_typeof(p_event.payload -> 'amount_agorot') = 'number'
              and (p_event.payload ->> 'amount_agorot')::numeric >= (p_auto.trigger_config ->> 'min_agorot')::numeric)
    -- PAY-07 (owner, 21 October 2026, answer 3): the payment was confirmed; the same minimum
    when 'payment_confirmed' then p_event.event_type = 'payment_confirmed'
      and (jsonb_typeof(p_auto.trigger_config -> 'min_agorot') is distinct from 'number'
           or jsonb_typeof(p_event.payload -> 'amount_agorot') = 'number'
              and (p_event.payload ->> 'amount_agorot')::numeric >= (p_auto.trigger_config ->> 'min_agorot')::numeric)
    -- AUT-04: the commercial events, one outbox event per linked record (the record type is matched above)
    when 'quote_viewed' then p_event.event_type = 'quote_viewed'
    -- the owner, 25 October 2026 (4 ב): at least min_agorot of the quote's amount before VAT (net_total_agorot, after the
    -- document discount), when the rule sets it; the payment triggers' rule (a value that is not a JSON number is ignored)
    when 'quote_accepted' then p_event.event_type = 'quote_accepted'
      and (jsonb_typeof(p_auto.trigger_config -> 'min_agorot') is distinct from 'number'
           or jsonb_typeof(p_event.payload -> 'net_total_agorot') = 'number'
              and (p_event.payload ->> 'net_total_agorot')::numeric >= (p_auto.trigger_config ->> 'min_agorot')::numeric)
    when 'quote_declined' then p_event.event_type = 'quote_declined'
    when 'quote_expired' then p_event.event_type = 'quote_expired'
    when 'document_recorded' then p_event.event_type = 'document_recorded'
    -- LNK-05: a payment link of the record failed, or the customer abandoned it (opened and did not pay in 24 hours, or it
    -- expired unpaid)
    when 'payment_link_failed' then p_event.event_type = 'payment_link_failed'
    when 'payment_link_abandoned' then p_event.event_type = 'payment_link_abandoned'
    when 'meeting_scheduled' then p_event.event_type = 'meeting_scheduled'
    when 'meeting_cancelled' then p_event.event_type = 'meeting_cancelled'
    when 'meeting_no_show' then p_event.event_type = 'meeting_no_show'
    -- AUT-03: a public form created or matched the record; only the chosen form when the rule names one
    when 'form_submitted' then p_event.event_type = 'form_submitted'
      and ((p_auto.trigger_config ->> 'form_id') is null or p_event.payload ->> 'form_id' = p_auto.trigger_config ->> 'form_id')
    -- AUT-03: a fixed schedule (app.run_schedule_automations) and the card's button (public.run_manual_automation) never
    -- start from an event
    when 'schedule' then false
    -- RET-01: the dormant scan (app.run_dormant_automations) never starts from an event
    when 'customer_dormant' then false
    when 'manual' then false
    else false
  end
$function$;
revoke all on function app.automation_event_matches(public.automations, public.outbox_events, jsonb) from public, anon, authenticated, service_role;


CREATE OR REPLACE FUNCTION app.process_outbox(p_limit integer DEFAULT 500)
 RETURNS integer
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_event public.outbox_events%rowtype;
  v_auto public.automations%rowtype;
  v_record jsonb;
  v_count integer := 0;
begin
  for v_event in
    select * from public.outbox_events e
     where e.processed_at is null
       -- tried earlier in this run (same transaction): wait for the next run
       and (e.last_attempt_at is null or e.last_attempt_at < now())
     order by e.id limit p_limit for update skip locked
  loop
    begin
      if coalesce(v_event.payload ->> 'origin', '') not in ('automation', 'import') and app.org_writable(v_event.organization_id) then
        for v_auto in
          select * from public.automations a
           where a.organization_id = v_event.organization_id and a.is_active and a.entity_type = v_event.entity_type
             and a.trigger_type in ('created', 'field_changed', 'task_completed', 'deal_won', 'deal_lost', 'payment_received',
                                   'payment_confirmed', 'quote_viewed', 'quote_accepted', 'quote_declined', 'quote_expired',
                                   'document_recorded', 'meeting_scheduled', 'meeting_cancelled', 'meeting_no_show',
                                   'form_submitted', 'payment_link_failed', 'payment_link_abandoned')
             -- AUT-04: a rule whose trigger belongs to a module runs only while the plan has it; LNK-05: every flag it
             -- needs (app.automation_trigger_flags; one flag for every earlier type, so the same answer for them)
             and app.automation_trigger_flags_ok(a.organization_id, a.trigger_type)
        loop
          v_record := app.automation_record(v_event.entity_type, v_event.organization_id, v_event.entity_id);
          if v_record is not null and app.automation_event_matches(v_auto, v_event, v_record) then
            perform app.execute_automation(v_auto, v_event.entity_id, 'event:' || v_event.id);
          end if;
        end loop;
      end if;
      update public.outbox_events set processed_at = now(), attempts = attempts + 1, last_attempt_at = now() where id = v_event.id;
    exception when others then
      update public.outbox_events
         set attempts = attempts + 1, last_error = left(sqlerrm, 500), last_attempt_at = now(),
             processed_at = case when attempts + 1 >= 5 then now() end
       where id = v_event.id;
    end;
    v_count := v_count + 1;
  end loop;
  return v_count;
end;
$function$;
revoke all on function app.process_outbox(integer) from public, anon, authenticated;


CREATE OR REPLACE FUNCTION app.automation_run_facts(p_trigger text, p_config jsonb, p_entity text, p_org uuid, p_id uuid, p_run_key text)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_record jsonb;
  v_text text;
  v_payment text;
  v_payload jsonb;
  v_last timestamptz;
begin
  case p_trigger
    when 'created', 'deal_won', 'deal_lost', 'task_completed' then
      return '{}'::jsonb;
    when 'field_changed' then
      v_record := app.automation_record(p_entity, p_org, p_id);
      if v_record is null or (p_config ->> 'field') is null then
        return null;
      end if;
      -- AUT-03: a custom field ('cf:<key>') reads its stored value
      return jsonb_build_object('value', app.automation_field_value(v_record, p_config ->> 'field'));
    when 'no_activity' then
      -- the last activity when the run ends, by the rule of the check below (and of app.scheduled_no_activity), so the
      -- run's own timeline entries (a status or stage change by its steps) count as seen; only later activity ends retries
      if p_entity not in ('lead', 'contact', 'company', 'deal') then
        return null;
      end if;
      execute format(
        'select coalesce((select max(a.occurred_at) from public.activities a
                           where a.organization_id = $1 and a.%I = $2 and a.type not in (''automation_note'', ''import_note'', ''share_note'')
                             and not (a.type = ''system'' and coalesce(a.metadata ->> ''kind'', '''') in (''record_link_removed'', ''library_viewed'', ''prefill_submitted'', ''payment_link_failed'', ''payment_link_expired'', ''payment_link_abandoned''))),
                         (select t.created_at from public.%I t where t.organization_id = $1 and t.id = $2))',
        p_entity || '_id', app.automation_table(p_entity))
        into v_last using p_org, p_id;
      return case when v_last is not null then jsonb_build_object('last_at', v_last) end;
    when 'stuck_in_stage' then
      v_text := substring(p_run_key from '^stuck:[0-9a-f-]{36}:(.+)$');
      if v_text is null then
        return null;
      end if;
      return (select jsonb_build_object('stage_id', d.stage_id, 'stage_entered_at', v_text::timestamptz)
                from public.deals d where d.organization_id = p_org and d.id = p_id);
    when 'task_due_soon' then
      v_text := substring(p_run_key from '^due:[0-9a-f-]{36}:(.+)$');
      return case when v_text is not null then jsonb_build_object('due_at', v_text::timestamptz) end;
    when 'birthday' then
      return (select jsonb_build_object('birth_date', c.birth_date)
                from public.contacts c where c.organization_id = p_org and c.id = p_id and c.birth_date is not null);
    when 'date_reached' then
      v_text := substring(p_run_key from ':([0-9]{4}-[0-9]{2}-[0-9]{2})$');
      return case when v_text is not null then jsonb_build_object('day', v_text::date) end;
    when 'payment_received', 'payment_confirmed', 'quote_viewed', 'quote_accepted', 'quote_declined', 'quote_expired', 'document_recorded', 'meeting_scheduled', 'meeting_cancelled', 'meeting_no_show' then
      v_text := substring(p_run_key from '^event:([0-9]{1,18})$');
      if v_text is null then
        return null;
      end if;
      -- the outbox event of the run's own type; its payload names the payment, quote, document or meeting
      select e.payload into v_payload from public.outbox_events e
       where e.organization_id = p_org and e.id = v_text::bigint and e.event_type = p_trigger;
      if v_payload is null then
        return null;
      end if;
      if p_trigger like 'payment_%' then
        return case when v_payload ->> 'payment_id' is not null then jsonb_build_object('payment_id', (v_payload ->> 'payment_id')::uuid) end;
      elsif p_trigger like 'quote_%' then
        return case when v_payload ->> 'quote_id' is not null then jsonb_build_object('quote_id', (v_payload ->> 'quote_id')::uuid) end;
      elsif p_trigger = 'document_recorded' then
        return case when v_payload ->> 'document_id' is not null then jsonb_build_object('document_id', (v_payload ->> 'document_id')::uuid) end;
      elsif p_trigger = 'meeting_scheduled' then
        return case when v_payload ->> 'meeting_id' is not null and v_payload ->> 'starts_at' is not null
                    then jsonb_build_object('meeting_id', (v_payload ->> 'meeting_id')::uuid,
                                            'starts_at', (v_payload ->> 'starts_at')::timestamptz) end;
      else
        return case when v_payload ->> 'meeting_id' is not null then jsonb_build_object('meeting_id', (v_payload ->> 'meeting_id')::uuid) end;
      end if;
    when 'payment_link_failed', 'payment_link_abandoned' then
      -- LNK-05: the payment link named by the run's own outbox event
      v_text := substring(p_run_key from '^event:([0-9]{1,18})$');
      if v_text is null then
        return null;
      end if;
      select e.payload into v_payload from public.outbox_events e
       where e.organization_id = p_org and e.id = v_text::bigint and e.event_type = p_trigger;
      return case when v_payload ->> 'link_id' is not null then jsonb_build_object('link_id', (v_payload ->> 'link_id')::uuid) end;
    when 'debt_overdue' then
      -- AUT-04 follow-up: the document and the due date the scan saw, from the run key
      v_text := substring(p_run_key from '^debt:([0-9a-f-]{36}):[0-9]{4}-[0-9]{2}-[0-9]{2}:');
      if v_text is null then
        return null;
      end if;
      return jsonb_build_object('document_id', v_text::uuid,
                                'due_date', substring(p_run_key from '^debt:[0-9a-f-]{36}:([0-9]{4}-[0-9]{2}-[0-9]{2}):')::date);
    when 'form_submitted' then
      -- AUT-03: the form the inquiry came through, from the run's own outbox event
      v_text := substring(p_run_key from '^event:([0-9]{1,18})$');
      if v_text is null then
        return null;
      end if;
      select e.payload into v_payload from public.outbox_events e
       where e.organization_id = p_org and e.id = v_text::bigint and e.event_type = 'form_submitted';
      return case when v_payload ->> 'form_id' is not null then jsonb_build_object('form_id', (v_payload ->> 'form_id')::uuid) end;
    when 'schedule' then
      -- AUT-03: the scheduled time the run belongs to, from the run key sched:<record>:<YYYY-MM-DDTHH:MI>
      v_text := substring(p_run_key from '^sched:[0-9a-f-]{36}:([0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2})$');
      return case when v_text is not null then jsonb_build_object('slot', v_text) end;
    when 'manual' then
      -- AUT-03: a manual rule (run from the card's button, 'button:' key) has no facts, so AUT-06 never retries it
      return null;
    when 'customer_dormant' then
      -- RET-01: the last purchase the dormancy counts from, from the run key dormant:<record>:<YYYY-MM-DD>, and the day the
      -- customer became dormant by the thresholds at the time of the run
      v_text := substring(p_run_key from '^dormant:[0-9a-f-]{36}:([0-9]{4}-[0-9]{2}-[0-9]{2})$');
      return case when v_text is not null then jsonb_build_object(
        'last_purchase_on', v_text::date,
        'dormant_on', (v_text::date + make_interval(months => (select m.dormant_months from app.customer_status_months(p_org) m)))::date) end;
    else
      -- a trigger type without a decision: never retried
      return null;
  end case;
exception when others then
  return null;
end;
$function$;
revoke all on function app.automation_run_facts(text, jsonb, text, uuid, uuid, text) from public, anon, authenticated, service_role;


CREATE OR REPLACE FUNCTION app.automation_event_still_holds(p_trigger text, p_config jsonb, p_entity text, p_org uuid, p_id uuid, p_record jsonb, p_facts jsonb)
 RETURNS boolean
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_field text := p_config ->> 'field';
  v_last timestamptz;
  v_zone text;
  v_type text;
  v_day date;
begin
  if p_facts is null or p_record is null then
    return false;
  end if;
  case p_trigger
    when 'created' then
      return true;
    when 'deal_won' then
      return coalesce(p_record ->> 'status' = 'won', false);
    when 'deal_lost' then
      return coalesce(p_record ->> 'status' = 'lost', false);
    when 'task_completed' then
      return coalesce(p_record ->> 'status' = 'done', false);
    when 'field_changed' then
      if v_field is null then
        return false;
      end if;
      -- AUT-03: a custom field ('cf:<key>') reads its stored value
      if (p_config ->> 'to') is not null then
        return app.automation_field_value(p_record, v_field) #>> '{}' is not distinct from p_config ->> 'to';
      end if;
      return p_facts ? 'value' and app.automation_field_value(p_record, v_field) is not distinct from (p_facts -> 'value');
    when 'no_activity' then
      if p_entity not in ('lead', 'contact', 'company', 'deal')
         or (p_entity = 'lead' and (p_record ->> 'converted_at') is not null)
         or (p_entity = 'deal' and p_record ->> 'status' is distinct from 'open') then
        return false;
      end if;
      execute format(
        'select coalesce((select max(a.occurred_at) from public.activities a
                           where a.organization_id = $1 and a.%I = $2 and a.type not in (''automation_note'', ''import_note'', ''share_note'')
                             and not (a.type = ''system'' and coalesce(a.metadata ->> ''kind'', '''') in (''record_link_removed'', ''library_viewed'', ''prefill_submitted'', ''payment_link_failed'', ''payment_link_expired'', ''payment_link_abandoned''))),
                         (select t.created_at from public.%I t where t.organization_id = $1 and t.id = $2))',
        p_entity || '_id', app.automation_table(p_entity))
        into v_last using p_org, p_id;
      return coalesce(v_last = (p_facts ->> 'last_at')::timestamptz, false);
    when 'stuck_in_stage' then
      return coalesce(p_entity = 'deal' and p_record ->> 'status' = 'open'
                      and p_record ->> 'stage_id' = p_facts ->> 'stage_id'
                      and (p_record ->> 'stage_entered_at')::timestamptz = (p_facts ->> 'stage_entered_at')::timestamptz, false);
    when 'task_due_soon' then
      return coalesce(p_entity = 'task' and p_record ->> 'status' = 'open'
                      and (p_record ->> 'due_at')::timestamptz = (p_facts ->> 'due_at')::timestamptz, false);
    when 'birthday' then
      return coalesce(p_entity = 'contact' and (p_record ->> 'birth_date')::date = (p_facts ->> 'birth_date')::date, false);
    when 'date_reached' then
      if v_field is null
         or (p_entity = 'lead' and (p_record ->> 'converted_at') is not null)
         or (p_entity = 'deal' and v_field = 'expected_close_date' and p_record ->> 'status' is distinct from 'open')
         or (p_entity = 'task' and v_field = 'due_at' and p_record ->> 'status' is distinct from 'open') then
        return false;
      end if;
      select app.intake_zone(o.timezone) into v_zone from public.organizations o where o.id = p_org;
      v_zone := coalesce(v_zone, 'Asia/Jerusalem');
      if v_field like 'cf:%' then
        if p_entity not in ('lead', 'contact', 'company', 'deal') then
          return false;
        end if;
        select f.field_type into v_type from public.field_definitions f
         where f.organization_id = p_org and f.object_type = p_entity and f.key = substr(v_field, 4) and f.is_active
           and f.field_type in ('date', 'datetime');
        if v_type is null then
          return false;
        end if;
        v_day := app.automation_value_day(p_record -> 'custom_fields' ->> substr(v_field, 4), v_type, v_zone);
      elsif v_field = any (app.automation_date_fields(p_entity)) then
        if v_field in ('created_at', 'due_at') then
          v_day := ((p_record ->> v_field)::timestamptz at time zone v_zone)::date;
        else
          v_day := (p_record ->> v_field)::date;
        end if;
      else
        return false;
      end if;
      return coalesce(v_day = (p_facts ->> 'day')::date, false);
    when 'payment_received' then
      return exists (select 1 from public.payments p
                      where p.organization_id = p_org and p.id = (p_facts ->> 'payment_id')::uuid
                        and p.status not in ('cancelled', 'failed', 'refunded'));
    -- AUT-04: the quote, document or meeting is still in the state the event put it in
    when 'quote_viewed', 'quote_accepted', 'quote_declined', 'quote_expired' then
      return exists (select 1 from public.quotes q
                      where q.organization_id = p_org and q.id = (p_facts ->> 'quote_id')::uuid
                        and q.status = case p_trigger when 'quote_viewed' then 'viewed' when 'quote_accepted' then 'accepted'
                                                      when 'quote_declined' then 'rejected' else 'expired' end);
    when 'document_recorded' then
      return exists (select 1 from public.accounting_documents d
                      where d.organization_id = p_org and d.id = (p_facts ->> 'document_id')::uuid and d.status = 'active');
    when 'meeting_scheduled' then
      return exists (select 1 from public.meetings mt
                      where mt.organization_id = p_org and mt.id = (p_facts ->> 'meeting_id')::uuid and mt.status = 'planned'
                        and mt.starts_at = (p_facts ->> 'starts_at')::timestamptz);
    when 'meeting_cancelled', 'meeting_no_show' then
      return exists (select 1 from public.meetings mt
                      where mt.organization_id = p_org and mt.id = (p_facts ->> 'meeting_id')::uuid
                        and mt.status = case p_trigger when 'meeting_cancelled' then 'cancelled' else 'no_show' end);
    when 'debt_overdue' then
      -- the document is still active, its due date unchanged and its balance still above zero (app.document_balance)
      return exists (select 1 from public.accounting_documents d
                      where d.organization_id = p_org and d.id = (p_facts ->> 'document_id')::uuid and d.status = 'active'
                        and d.due_date = (p_facts ->> 'due_date')::date)
         and app.document_balance(p_org, (p_facts ->> 'document_id')::uuid) > 0;
    when 'payment_link_failed' then
      -- LNK-05: the link failed and is still unpaid (pending, not paid, cancelled or expired since)
      return exists (select 1 from public.payment_links l
                      where l.organization_id = p_org and l.id = (p_facts ->> 'link_id')::uuid
                        and l.status = 'pending' and l.failed_at is not null);
    when 'payment_link_abandoned' then
      -- LNK-05: the link is still unpaid: pending (abandoned) or expired, not paid or cancelled since
      return exists (select 1 from public.payment_links l
                      where l.organization_id = p_org and l.id = (p_facts ->> 'link_id')::uuid
                        and l.status in ('pending', 'expired') and l.abandoned_at is not null);
    when 'payment_confirmed' then
      -- the payment is still confirmed (not moved back to recorded, failed, refunded or cancelled)
      return exists (select 1 from public.payments p
                      where p.organization_id = p_org and p.id = (p_facts ->> 'payment_id')::uuid and p.status = 'confirmed');
    when 'form_submitted' then
      -- AUT-03: a sent inquiry stays sent (the rule unchanged since the run is checked by the caller)
      return p_facts ? 'form_id';
    when 'schedule' then
      -- AUT-03: the record is still one the schedule runs on (app.schedule_record_open: a lead not converted, an open deal)
      return p_facts ? 'slot' and app.schedule_record_open(p_entity, p_record);
    when 'manual' then
      -- AUT-03: a run from the card's button is never retried
      return false;
    when 'customer_dormant' then
      -- RET-01: no purchase since the run (the same last purchase) and the record is still a contact or company
      return p_entity in ('contact', 'company')
         and coalesce(app.customer_last_purchase_all(p_org, case when p_entity = 'contact' then p_id end,
                                                    case when p_entity = 'company' then p_id end)
                      = (p_facts ->> 'last_purchase_on')::date, false);
    else
      -- a trigger type without a decision is never retried
      return false;
  end case;
end;
$function$;
revoke all on function app.automation_event_still_holds(text, jsonb, text, uuid, uuid, jsonb, jsonb) from public, anon, authenticated, service_role;


CREATE OR REPLACE FUNCTION app.scheduled_no_activity(p_auto automations)
 RETURNS integer
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_row record;
  v_count integer := 0;
  v_page integer;
  v_scanned integer := 0;
  v_limit integer := app.scheduled_scan_limit();
  v_page_size integer := least(200, v_limit);
  v_after_at timestamptz;
  v_after_id uuid;
  v_days integer := greatest(coalesce((p_auto.trigger_config ->> 'days')::int, 3), 1);
  v_fk text := p_auto.entity_type || '_id';
  v_extra text := case p_auto.entity_type when 'lead' then ' and t.converted_at is null'
                                          when 'deal' then ' and t.status = ''open''' else '' end;
begin
  select c.after_at, c.after_id into v_after_at, v_after_id from app.scan_cursor_get(p_auto) c;
  loop
    v_page := 0;
    for v_row in execute format(
      'select x.id, x.last_at from (
         select t.id, coalesce((select max(a.occurred_at) from public.activities a where a.%I = t.id and a.type not in (''automation_note'', ''import_note'', ''share_note'')
                             and not (a.type = ''system'' and coalesce(a.metadata ->> ''kind'', '''') in (''record_link_removed'', ''library_viewed'', ''prefill_submitted'', ''payment_link_failed'', ''payment_link_expired'', ''payment_link_abandoned''))), t.created_at) as last_at
           from public.%I t
          where t.organization_id = $1 and t.deleted_at is null %s
       ) x
       where x.last_at < now() - make_interval(days => $2)
         and (x.last_at, x.id) > ($3, $4)
         and not exists (select 1 from public.automation_runs r
                          where r.automation_id = $5 and r.run_key = ''noact:'' || x.id || '':'' || x.last_at)
       order by x.last_at, x.id
       limit $6', v_fk, app.automation_table(p_auto.entity_type), v_extra)
      using p_auto.organization_id, v_days, v_after_at, v_after_id, p_auto.id, v_page_size
    loop
      v_page := v_page + 1;
      v_after_at := v_row.last_at;
      v_after_id := v_row.id;
      if app.execute_automation(p_auto, v_row.id, 'noact:' || v_row.id || ':' || v_row.last_at) is not null then
        v_count := v_count + 1;
      end if;
    end loop;
    v_scanned := v_scanned + v_page;
    if v_page < v_page_size then
      -- the end of the list: the next run starts again from the oldest record
      perform app.scan_cursor_set(p_auto, '-infinity', '00000000-0000-0000-0000-000000000000');
      exit;
    end if;
    if v_scanned >= v_limit then
      perform app.scan_cursor_set(p_auto, v_after_at, v_after_id);
      exit;
    end if;
  end loop;
  return v_count;
end;
$function$;
revoke all on function app.scheduled_no_activity(public.automations) from public, anon, authenticated, service_role;


-- ----------------------------------------------------------------------------
-- (416) א: a payment link rule sends a service message only: its send_sms / send_email steps name a requested_document or
-- collection template, never a marketing one (a person's save; the builder says the same, paymentLinkServiceOnly())
-- ----------------------------------------------------------------------------
create or replace function app.automations_payment_link_service_check() returns trigger
language plpgsql security invoker
set search_path = ''
as $$
begin
  if current_user <> 'authenticated' or not coalesce(app.is_member(new.organization_id), false) then
    return new;
  end if;
  if new.trigger_type not in ('payment_link_failed', 'payment_link_abandoned') then
    return new;
  end if;
  if exists (select 1
               from jsonb_array_elements(case when jsonb_typeof(new.actions) = 'array' then new.actions else '[]'::jsonb end) a
               join public.message_templates t
                 on t.organization_id = new.organization_id
                and (a ->> 'template_id') ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
                and t.id = (a ->> 'template_id')::uuid
              where a ->> 'type' in ('send_sms', 'send_email')
                and t.message_type not in ('requested_document', 'collection')) then
    raise exception 'a payment link reminder is a service message' using errcode = 'P0001', hint = 'automation:payment_link_service';
  end if;
  return new;
end;
$$;
-- a trigger function: no role needs execute on it (the trigger runs it whatever the caller's grants)
revoke all on function app.automations_payment_link_service_check() from public, anon, authenticated, service_role;

create or replace trigger automations_payment_link_service before insert or update of trigger_type, actions on public.automations
  for each row execute function app.automations_payment_link_service_check();


-- ----------------------------------------------------------------------------
-- app.automation_send_email and app.automation_send_sms: 021279's bodies plus the payment link rule's service-only check
-- at send time (review of 23 November 2026); every other line unchanged
-- ----------------------------------------------------------------------------
create or replace function app.automation_send_email(p_auto public.automations, p_entity text, p_id uuid, p_template uuid)
returns text
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_org uuid := p_auto.organization_id;
  v_email text;
  v_contact uuid;
  v_deleted timestamptz;
  v_c_owner uuid;
  v_c_team uuid;
  v_refusal text;
  v_type text;
  v_zone text;
  v_day_start timestamptz;
  v_record_key text;
  v_presser uuid := auth.uid();
begin
  -- AUT-08 final review: a run with a session takes the person's two send locks up front, always record_email then record_sms,
  -- so two button rules with their email and SMS steps in opposite orders never wait on each other (40P01); the later
  -- per-person locks of this function are then re-entrant
  if v_presser is not null then
    perform pg_advisory_xact_lock(hashtextextended('record_email:' || v_presser::text, 0));
    perform pg_advisory_xact_lock(hashtextextended('record_sms:' || v_presser::text, 0));
  end if;
  if p_entity not in ('lead', 'contact', 'deal') then
    raise exception 'an email goes to a lead, a contact or a deal''s contact';
  end if;
  if p_template is null then
    raise exception 'the email template no longer exists';
  end if;
  if p_entity = 'lead' then
    select l.email, l.deleted_at into v_email, v_deleted from public.leads l where l.organization_id = v_org and l.id = p_id;
  elsif p_entity = 'contact' then
    select c.email, c.deleted_at into v_email, v_deleted from public.contacts c where c.organization_id = v_org and c.id = p_id;
    v_contact := p_id;
  else
    select d.contact_id, d.deleted_at into v_contact, v_deleted from public.deals d where d.organization_id = v_org and d.id = p_id;
  end if;
  if not found then
    raise exception 'the record no longer exists';
  end if;
  if v_deleted is not null then
    raise exception 'the record is in the recycle bin';
  end if;
  if p_entity = 'deal' then
    select c.email, c.owner_id, c.team_id into v_email, v_c_owner, v_c_team from public.contacts c
     where c.organization_id = v_org and c.id = v_contact and c.deleted_at is null;
    if v_contact is null or not found then
      raise exception 'the deal has no contact';
    end if;
    -- EML-02: with a session the deal's contact must be readable by that person
    if v_presser is not null and not app.record_email_readable(v_org, 'contact', v_contact, v_c_owner, v_c_team) then
      raise exception 'the deal has no contact';
    end if;
  end if;
  if v_email is null or btrim(v_email) !~ '^[^@[:space:]]+@[^@[:space:]]+$' then
    raise exception 'the record has no email';
  end if;
  -- p_person: a run with a session (a button press, an admin's test run) judges collection by that person's right
  v_refusal := app.record_email_template_refusal(v_org, p_template, v_presser is not null);
  if v_refusal = 'template' then
    raise exception 'the email template no longer exists';
  elsif v_refusal = 'channel' then
    raise exception 'the template is not an email template';
  elsif v_refusal = 'type' then
    raise exception 'this message type is not sent by an automation';
  elsif v_refusal = 'notice_template' then
    raise exception 'the system sends this template itself, not an automation';
  elsif v_refusal = 'collection' then
    raise exception 'collection messages need the payments right of the person who pressed';
  elsif v_refusal like 'feature:%' then
    raise exception 'collection messages are not in the plan';
  elsif v_refusal = 'not_sendable:inactive' then
    raise exception 'the email template is off';
  elsif v_refusal = 'unfillable_field' then
    -- EML-02 (15 November 2026): a field an automation's message does not fill (app.card_message_fields())
    raise exception 'the template holds a field an automation cannot fill';
  elsif v_refusal = 'business_details' then
    -- EML-02 (owner, 15 November 2026): a marketing message's envelope needs the business's address and phone
    raise exception 'the business address or phone is missing for a marketing message';
  elsif v_refusal is not null then
    raise exception 'the email template cannot be sent';
  end if;
  select t.message_type into v_type from public.message_templates t where t.organization_id = v_org and t.id = p_template;
  -- LNK-05 (owner (416) א), judged at send time: a payment link rule sends a service template only; the template's CURRENT
  -- type is read, so a template switched to marketing after the rule was saved sends nothing (a step warning)
  if p_auto.trigger_type in ('payment_link_failed', 'payment_link_abandoned')
     and v_type is distinct from 'requested_document' and v_type is distinct from 'collection' then
    return 'a payment link rule sends a service template only';
  end if;

  -- one email per rule and record a business day (the business's zone), under a lock of the rule and record
  v_record_key := case when p_entity = 'lead' then 'lead_id' when p_entity = 'contact' then 'contact_id' else 'deal_id' end;
  perform pg_advisory_xact_lock(hashtextextended('automation_email:' || p_auto.id::text || ':' || p_id::text, 0));
  select app.intake_zone(o.timezone) into v_zone from public.organizations o where o.id = v_org;
  v_day_start := ((now() at time zone coalesce(v_zone, 'Asia/Jerusalem'))::date)::timestamp at time zone coalesce(v_zone, 'Asia/Jerusalem');
  if exists (
    select 1 from app.jobs j
     where j.organization_id = v_org and j.kind = 'message.send' and j.payload ? 'automation_id' and j.created_at >= v_day_start
       and (j.payload ->> 'channel') = 'email'
       and (j.payload ->> 'automation_id') = p_auto.id::text
       and (j.payload ->> v_record_key) = p_id::text) then
    return 'an email was already sent today by this rule';
  end if;
  -- a run with a session counts in that person's 30 emails an hour (the card's lock, so the two cannot pass it together)
  if v_presser is not null then
    perform pg_advisory_xact_lock(hashtextextended('record_email:' || v_presser::text, 0));
    if app.automation_email_sent_last_hour(v_presser) >= app.record_email_hourly_limit() then
      return 'too many emails this hour by the person who pressed';
    end if;
  end if;

  perform app.enqueue_job(v_org, 'message.send',
    jsonb_build_object('channel', 'email', 'message_type', v_type, 'template_id', p_template, 'automation_id', p_auto.id)
      || case when v_presser is not null then jsonb_build_object('pressed_by_user_id', v_presser) else '{}'::jsonb end
      || case when p_entity = 'lead' then jsonb_build_object('lead_id', p_id) else jsonb_build_object('contact_id', v_contact) end
      || case when p_entity = 'deal' then jsonb_build_object('deal_id', p_id) else '{}'::jsonb end,
    null);
  return case when coalesce(app.customer_sending_paused(v_org), false) then 'customer sending is paused' end;
end;
$$;
revoke all on function app.automation_send_email(public.automations, text, uuid, uuid) from public, anon, authenticated, service_role;

create or replace function app.automation_send_sms(p_auto public.automations, p_entity text, p_id uuid, p_template uuid)
returns text
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_org uuid := p_auto.organization_id;
  v_phone text;
  v_contact uuid;
  v_deleted timestamptz;
  v_refusal text;
  v_type text;
  v_zone text;
  v_day_start timestamptz;
  v_record_key text;
  v_presser uuid := auth.uid();
begin
  -- AUT-08 final review: a run with a session takes the person's two send locks up front, always record_email then record_sms,
  -- so two button rules with their email and SMS steps in opposite orders never wait on each other (40P01); the later
  -- per-person locks of this function are then re-entrant
  if v_presser is not null then
    perform pg_advisory_xact_lock(hashtextextended('record_email:' || v_presser::text, 0));
    perform pg_advisory_xact_lock(hashtextextended('record_sms:' || v_presser::text, 0));
  end if;
  if p_entity not in ('lead', 'contact', 'deal') then
    raise exception 'an SMS goes to a lead, a contact or a deal''s contact';
  end if;
  -- review F1: the plan's sms flag
  if not app.org_has_feature(v_org, 'sms') then
    raise exception 'SMS is not in the plan';
  end if;
  if p_template is null then
    raise exception 'the SMS template no longer exists';
  end if;
  if p_entity = 'lead' then
    select l.phone_e164, l.deleted_at into v_phone, v_deleted from public.leads l where l.organization_id = v_org and l.id = p_id;
  elsif p_entity = 'contact' then
    select c.phone_e164, c.deleted_at into v_phone, v_deleted from public.contacts c where c.organization_id = v_org and c.id = p_id;
    v_contact := p_id;
  else
    select d.contact_id, d.deleted_at into v_contact, v_deleted from public.deals d where d.organization_id = v_org and d.id = p_id;
  end if;
  if not found then
    raise exception 'the record no longer exists';
  end if;
  if v_deleted is not null then
    raise exception 'the record is in the recycle bin';
  end if;
  if p_entity = 'deal' then
    select c.phone_e164 into v_phone from public.contacts c
     where c.organization_id = v_org and c.id = v_contact and c.deleted_at is null;
    if v_contact is null or not found then
      raise exception 'the deal has no contact';
    end if;
  end if;
  if nullif(btrim(v_phone), '') is null then
    raise exception 'the record has no phone';
  end if;
  -- p_person: a run with a session (a button press, an admin's test run) judges collection by that person's right
  v_refusal := app.record_sms_template_refusal(v_org, p_template, auth.uid() is not null);
  if v_refusal = 'template' then
    raise exception 'the SMS template no longer exists';
  elsif v_refusal = 'channel' then
    raise exception 'the template is not an SMS template';
  elsif v_refusal = 'feature:sms' then
    raise exception 'SMS is not in the plan';
  elsif v_refusal = 'type' then
    raise exception 'this message type is not sent by an automation';
  elsif v_refusal = 'notice_template' then
    -- SGN-03 review M1
    raise exception 'the system sends this template itself, not an automation';
  elsif v_refusal = 'collection' then
    raise exception 'collection messages need the payments right of the person who pressed';
  elsif v_refusal like 'feature:%' then
    raise exception 'collection messages are not in the plan';
  elsif v_refusal = 'not_sendable:inactive' then
    raise exception 'the SMS template is off';
  elsif v_refusal = 'unfillable_field' then
    -- EML-02 (15 November 2026): a field an automation's message does not fill (app.card_message_fields())
    raise exception 'the template holds a field an automation cannot fill';
  elsif v_refusal = 'business_details' then
    -- EML-02 (owner, 15 November 2026): a marketing message's envelope needs the business's address and phone
    raise exception 'the business address or phone is missing for a marketing message';
  elsif v_refusal is not null then
    raise exception 'the SMS template cannot be sent';
  end if;
  select t.message_type into v_type from public.message_templates t where t.organization_id = v_org and t.id = p_template;
  -- LNK-05 (owner (416) א), judged at send time: a payment link rule sends a service template only; the template's CURRENT
  -- type is read, so a template switched to marketing after the rule was saved sends nothing (a step warning)
  if p_auto.trigger_type in ('payment_link_failed', 'payment_link_abandoned')
     and v_type is distinct from 'requested_document' and v_type is distinct from 'collection' then
    return 'a payment link rule sends a service template only';
  end if;

  -- review F4: one SMS per rule and record a business day (the business's zone), under a lock of the rule and record
  v_record_key := case when p_entity = 'lead' then 'lead_id' when p_entity = 'contact' then 'contact_id' else 'deal_id' end;
  perform pg_advisory_xact_lock(hashtextextended('automation_sms:' || p_auto.id::text || ':' || p_id::text, 0));
  select app.intake_zone(o.timezone) into v_zone from public.organizations o where o.id = v_org;
  v_day_start := ((now() at time zone coalesce(v_zone, 'Asia/Jerusalem'))::date)::timestamp at time zone coalesce(v_zone, 'Asia/Jerusalem');
  if exists (
    select 1 from app.jobs j
     where j.organization_id = v_org and j.kind = 'message.send' and j.payload ? 'automation_id' and j.created_at >= v_day_start
       and (j.payload ->> 'automation_id') = p_auto.id::text
       -- AUT-08: only this rule's SMS (its email of the same record is counted by app.automation_send_email)
       and (j.payload ->> 'channel') = 'sms'
       and (j.payload ->> v_record_key) = p_id::text) then
    return 'an SMS was already sent today by this rule';
  end if;
  -- review (7): a run with a session (a button press, an admin's test run) counts in that person's 30 an hour
  if v_presser is not null then
    perform pg_advisory_xact_lock(hashtextextended('record_sms:' || v_presser::text, 0));
    if app.record_sms_sent_last_hour(v_presser) >= app.record_sms_hourly_limit() then
      return 'too many SMS this hour by the person who pressed';
    end if;
  end if;

  perform app.enqueue_job(v_org, 'message.send',
    jsonb_build_object('channel', 'sms', 'message_type', v_type, 'template_id', p_template, 'automation_id', p_auto.id)
      || case when v_presser is not null then jsonb_build_object('pressed_by_user_id', v_presser) else '{}'::jsonb end
      || case when p_entity = 'lead' then jsonb_build_object('lead_id', p_id) else jsonb_build_object('contact_id', v_contact) end
      || case when p_entity = 'deal' then jsonb_build_object('deal_id', p_id) else '{}'::jsonb end,
    null);
  return case when coalesce(app.customer_sending_paused(v_org), false) then 'customer sending is paused' end;
end;
$$;
revoke all on function app.automation_send_sms(public.automations, text, uuid, uuid) from public, anon, authenticated;
