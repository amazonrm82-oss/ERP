-- =============================================================================
-- Retention (completions of waves 1-4, item 23; owner (826) ב, (850) ב, (851) ב, (852) ב; RVW-130 א): every payment webhook
-- event and every ended refund request is kept 7 years, then removed, at most 1,000 rows a table a night
-- =============================================================================
-- Owner (826) ב and (850)-(852) ב: payment webhook events (LNK-04's app.payment_webhook_events, SUB-06's
-- app.recurring_charge_webhook_events, BIL-04's app.billing_webhook_events) and LNK-07's refund requests
-- (app.payment_link_refund_requests) are kept 7 years from the event, like accounting documents, then removed by a function in a
-- hand-pasted file, once a day, 1,000 rows a run; a row another existing row still refers to stays until that row is gone (845 א).
-- The deletes live in their own small file (_payment_webhook_retention_rows.sql, pasted by hand by the owner: the connector refuses
-- a delete). This file deletes and rewrites nothing. It adds:
--   * public.payment_refunds.provider_made (server only, false by default; adding a column with a constant default rewrites no row):
--     true when the refund was recorded by a payment link's refund request (payment_link_refund_record, or
--     payment_link_refund_close 'refunded_at_provider'). PAY-08's app.payment_refunds_check (021317's body, three changes: the mark
--     is set at insert, never changed on update, and refund:provider_made reads it) keeps refusing to cancel such a refund by hand
--     once its request is gone. Rows made before this file have no mark: there is NO backfill (it would rewrite rows in bulk); the
--     guard still reads "a request names it" for them, so an old request whose refund is active is never removed;
--   * indexes for the walks: app.payment_webhook_events (received_at), app.billing_webhook_events (received_at),
--     app.recurring_charge_webhook_events (created_at), and a partial app.payment_link_refund_requests (created_at, id) of ENDED
--     requests (refunded, failed, released). A request ends at coalesce(closed_at, finished_at, created_at), never before it was
--     made, so walking by created_at below the cutoff and judging the end time finds every request due;
--   * app.run_payment_webhook_events_purge(), app.run_payment_link_refund_requests_purge(), app.run_billing_webhook_events_purge(),
--     each a no-op until its pasted function exists (to_regprocedure), and app.run_recurring_charge_webhook_events_purge() (021575)
--     again, every one asking for 1,000 rows; and app.run_old_rows_purge() (021620's body plus three blocks, each in its own
--     exception block), so all run from the existing pg_cron crm-old-rows-purge (03:33 UTC); no new cron start (test 438).
-- What the tables hold (checked): ids, provider event ids, link/payment/request ids, amounts, status and outcome codes, dates and
-- (refund requests only) the requester's note, which a privacy erasure empties (021327). No request body is stored anywhere.
-- What refers to them (checked): nothing refers to a webhook event row (their key is the provider's event id; no table or column
-- names it); a refund request is named by nothing either (its job_id points at app.jobs, the other way round), but PAY-08's guard
-- reads it for an unmarked refund, so the pasted function keeps a request whose refund is active and unmarked.
-- No statement starts with drop; safe to run twice.

alter table public.payment_refunds add column if not exists provider_made boolean not null default false;

create index if not exists payment_webhook_events_received_idx on app.payment_webhook_events (received_at);
create index if not exists billing_webhook_events_received_idx on app.billing_webhook_events (received_at);
create index if not exists recurring_charge_webhook_events_created_idx on app.recurring_charge_webhook_events (created_at);
create index if not exists payment_link_refund_requests_ended_idx on app.payment_link_refund_requests (created_at, id)
  where status in ('refunded', 'failed', 'released');

create or replace function app.run_payment_webhook_events_purge() returns integer
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_n integer := 0;
begin
  if to_regprocedure('app.payment_webhook_events_purge_rows(integer)') is null then
    return 0;
  end if;
  execute 'select app.payment_webhook_events_purge_rows($1)' into v_n using 1000;
  return coalesce(v_n, 0);
end;
$$;
revoke all on function app.run_payment_webhook_events_purge() from public, anon, authenticated, service_role;

create or replace function app.run_payment_link_refund_requests_purge() returns integer
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_n integer := 0;
begin
  if to_regprocedure('app.payment_link_refund_requests_purge_rows(integer)') is null then
    return 0;
  end if;
  execute 'select app.payment_link_refund_requests_purge_rows($1)' into v_n using 1000;
  return coalesce(v_n, 0);
end;
$$;
revoke all on function app.run_payment_link_refund_requests_purge() from public, anon, authenticated, service_role;

create or replace function app.run_billing_webhook_events_purge() returns integer
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_n integer := 0;
begin
  if to_regprocedure('app.billing_webhook_events_purge_rows(integer)') is null then
    return 0;
  end if;
  execute 'select app.billing_webhook_events_purge_rows($1)' into v_n using 1000;
  return coalesce(v_n, 0);
end;
$$;
revoke all on function app.run_billing_webhook_events_purge() from public, anon, authenticated, service_role;

-- 021575's wrapper again, asking for 1,000 rows (owner (851) ב)
create or replace function app.run_recurring_charge_webhook_events_purge() returns integer
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_n integer := 0;
begin
  if to_regprocedure('app.recurring_charge_webhook_events_purge_rows(integer)') is null then
    return 0;
  end if;
  execute 'select app.recurring_charge_webhook_events_purge_rows($1)' into v_n using 1000;
  return coalesce(v_n, 0);
end;
$$;
revoke all on function app.run_recurring_charge_webhook_events_purge() from public, anon, authenticated, service_role;

-- PAY-08's check: 021317's body plus the provider's mark (owner (850) ב)
create or replace function app.payment_refunds_check() returns trigger
language plpgsql security definer
set search_path = ''
as $$
declare
  v_payment public.payments;
  v_doc public.accounting_documents;
  v_refunded bigint;
begin
  -- outsider guard: RLS refuses (42501) a person who may not refund here, before anything is revealed
  if auth.uid() is not null and not (app.is_admin(new.organization_id) and app.org_writable(new.organization_id)) then
    return new;
  end if;

  if tg_op = 'UPDATE' then
    -- owner (850) ב: the provider's mark is written once, at insert, and never changed by any writer
    new.provider_made := old.provider_made;
    -- the currency is held to 'ILS' by its check until DEAL-12 (as payment_allocations): a change of it is the check's to refuse
    if new.currency is distinct from old.currency then
      return new;
    end if;
    -- the FK's own set-null of the credit document (a nested trigger): only that passes
    if pg_trigger_depth() > 1 and new.credit_document_id is null
       and row(new.organization_id, new.payment_id, new.amount_agorot, new.currency, new.refunded_on, new.method, new.reference,
               new.note, new.status, new.cancel_reason, new.cancelled_at, new.cancelled_by, new.payment_status_before,
               new.created_by, new.created_at)
           is not distinct from
           row(old.organization_id, old.payment_id, old.amount_agorot, old.currency, old.refunded_on, old.method, old.reference,
               old.note, old.status, old.cancel_reason, old.cancelled_at, old.cancelled_by, old.payment_status_before,
               old.created_by, old.created_at) then
      return new;
    end if;
    -- a privacy erasure (payments_zz_refunds_erase sets app.payment_server = 'erase'): reference and note emptied, a cancel
    -- reason replaced by the neutral text; nothing else
    if current_setting('app.payment_server', true) = 'erase'
       and new.reference is null and new.note is null
       and (new.cancel_reason is not distinct from old.cancel_reason
            or (old.status = 'cancelled' and new.cancel_reason = 'הסיבה נמחקה (מחיקת פרטיות)'))
       and row(new.organization_id, new.payment_id, new.amount_agorot, new.currency, new.refunded_on, new.method,
               new.credit_document_id, new.status, new.cancelled_at, new.cancelled_by, new.payment_status_before,
               new.created_by, new.created_at)
           is not distinct from
           row(old.organization_id, old.payment_id, old.amount_agorot, old.currency, old.refunded_on, old.method,
               old.credit_document_id, old.status, old.cancelled_at, old.cancelled_by, old.payment_status_before,
               old.created_by, old.created_at) then
      return new;
    end if;
    if old.status = 'cancelled' then
      raise exception 'a cancelled refund stays cancelled' using errcode = 'P0001', hint = 'refund:cancelled';
    end if;
    -- LNK-07 review (3): the provider made this refund (a payment link's refund request recorded it); cancelling it here would
    -- free money the provider already gave back
    -- owner (850) ב: the refund's own mark (rows made since 021625), else a refund request that still names it (older rows)
    if old.provider_made
       or exists (select 1 from app.payment_link_refund_requests q
                   where q.organization_id = old.organization_id and q.refund_id = old.id) then
      raise exception 'the payment provider made this refund' using errcode = 'P0001', hint = 'refund:provider_made';
    end if;
    if row(new.organization_id, new.payment_id, new.amount_agorot, new.currency, new.refunded_on, new.method, new.reference,
           new.note, new.credit_document_id, new.payment_status_before, new.created_by, new.created_at)
       is distinct from
       row(old.organization_id, old.payment_id, old.amount_agorot, old.currency, old.refunded_on, old.method, old.reference,
           old.note, old.credit_document_id, old.payment_status_before, old.created_by, old.created_at)
       or new.status <> 'cancelled' then
      raise exception 'a refund is cancelled, never changed' using errcode = 'P0001', hint = 'refund:frozen';
    end if;
    new.cancel_reason := nullif(btrim(coalesce(new.cancel_reason, '')), '');
    if new.cancel_reason is null or char_length(new.cancel_reason) > 500 then
      raise exception 'cancelling a refund needs a reason' using errcode = 'P0001', hint = 'refund:cancel_reason';
    end if;
    -- the payment first (the lock order of an insert)
    perform 1 from public.payments p where p.organization_id = new.organization_id and p.id = new.payment_id for update;
    new.cancelled_at := now();
    new.cancelled_by := auth.uid();
    new.updated_by := coalesce(auth.uid(), new.updated_by);
    return new;
  end if;

  -- INSERT
  new.reference := nullif(btrim(coalesce(new.reference, '')), '');
  new.note := nullif(btrim(coalesce(new.note, '')), '');
  new.status := 'active';
  new.cancel_reason := null;
  new.cancelled_at := null;
  new.cancelled_by := null;
  new.created_by := coalesce(auth.uid(), new.created_by);
  new.updated_by := new.created_by;
  if not app.org_has_feature(new.organization_id, 'payments') then
    raise exception 'payments are not in the plan' using errcode = 'P0001', hint = 'feature:payments';
  end if;
  select * into v_payment from public.payments p
   where p.organization_id = new.organization_id and p.id = new.payment_id for update;
  if v_payment.id is null then
    raise exception 'the payment is of this business' using errcode = 'P0001', hint = 'refund:payment_state';
  end if;
  if v_payment.status not in ('recorded', 'confirmed') then
    raise exception 'only a recorded or confirmed payment is refunded' using errcode = 'P0001', hint = 'refund:payment_state';
  end if;
  if new.refunded_on < v_payment.paid_on then
    raise exception 'a refund is not dated before its payment' using errcode = 'P0001', hint = 'refund:date';
  end if;
  select coalesce(sum(r.amount_agorot), 0) into v_refunded from public.payment_refunds r
   where r.organization_id = new.organization_id and r.payment_id = new.payment_id and r.status = 'active';
  -- LNK-07 review (2): the refund requests still open at the payment provider (pending, or unrecorded while nobody knows) hold
  -- their amount too, judged under the same payment row lock their requests take
  v_refunded := v_refunded + coalesce((select sum(q.amount_agorot) from app.payment_link_refund_requests q
                                        where q.organization_id = new.organization_id and q.payment_id = new.payment_id
                                          and q.status in ('pending', 'unrecorded')), 0);
  if v_refunded + new.amount_agorot > v_payment.amount_agorot then
    raise exception 'more than the payment holds' using errcode = 'P0001', hint = 'refund:over';
  end if;
  if new.credit_document_id is not null then
    select * into v_doc from public.accounting_documents d
     where d.organization_id = new.organization_id and d.id = new.credit_document_id;
    if v_doc.id is null or v_doc.doc_type <> 'credit_invoice' or v_doc.status <> 'active'
       or not coalesce(app.money_same_customer(new.organization_id, v_payment.deal_id, v_payment.contact_id,
                                               v_doc.deal_id, v_doc.contact_id), false) then
      raise exception 'only an active credit invoice of the same customer' using errcode = 'P0001', hint = 'refund:credit_document';
    end if;
  end if;
  new.payment_status_before := v_payment.status;
  -- owner (850) ב: made by the payment provider when a refund request of this payment, for exactly this amount, moved to
  -- 'refunded' in this transaction and does not yet name a refund (payment_link_refund_record and payment_link_refund_close
  -- both move the request first, then insert, then write refund_id; judged after the payment lock, so a committed request
  -- already names its refund). A person's direct insert never sees such a row, so it is never marked.
  new.provider_made := exists (select 1 from app.payment_link_refund_requests q
                                where q.organization_id = new.organization_id and q.payment_id = new.payment_id
                                  and q.status = 'refunded' and q.refund_id is null and q.amount_agorot = new.amount_agorot);
  return new;
end;
$$;

create or replace function app.run_old_rows_purge() returns integer
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_n integer := 0;
begin
  begin
    v_n := v_n + app.run_recurring_charge_webhook_events_purge();
  exception when others then
    raise warning 'old rows purge of recurring_charge_webhook_events failed: %', sqlstate;
  end;
  begin
    v_n := v_n + app.run_recurring_billing_notices_purge();
  exception when others then
    raise warning 'old rows purge of recurring_billing_notices failed: %', sqlstate;
  end;
  begin
    v_n := v_n + app.run_automation_webhook_cap_notices_purge();
  exception when others then
    raise warning 'old rows purge of automation_webhook_cap_notices failed: %', sqlstate;
  end;
  begin
    v_n := v_n + app.run_email_reply_forwards_purge();
  exception when others then
    raise warning 'old rows purge of email_reply_forwards failed: %', sqlstate;
  end;
  begin
    v_n := v_n + app.run_email_reply_forward_days_purge();
  exception when others then
    raise warning 'old rows purge of email_reply_forward_days failed: %', sqlstate;
  end;
  begin
    v_n := v_n + app.run_recurring_charge_setups_purge();
  exception when others then
    raise warning 'old rows purge of recurring_charge_setups failed: %', sqlstate;
  end;
  begin
    v_n := v_n + app.run_automation_waits_purge();
  exception when others then
    raise warning 'old rows purge of automation_waits failed: %', sqlstate;
  end;
  -- the refund requests before the jobs, so a job a removed request named can go the same night
  begin
    v_n := v_n + app.run_payment_link_refund_requests_purge();
  exception when others then
    raise warning 'old rows purge of payment_link_refund_requests failed: %', sqlstate;
  end;
  begin
    v_n := v_n + app.run_payment_webhook_events_purge();
  exception when others then
    raise warning 'old rows purge of payment_webhook_events failed: %', sqlstate;
  end;
  begin
    v_n := v_n + app.run_billing_webhook_events_purge();
  exception when others then
    raise warning 'old rows purge of billing_webhook_events failed: %', sqlstate;
  end;
  begin
    v_n := v_n + app.run_jobs_purge();
  exception when others then
    raise warning 'old rows purge of jobs failed: %', sqlstate;
  end;
  begin
    v_n := v_n + app.run_privacy_request_notice_days_purge();
  exception when others then
    raise warning 'old rows purge of privacy_request_notice_days failed: %', sqlstate;
  end;
  return v_n;
end;
$$;
revoke all on function app.run_old_rows_purge() from public, anon, authenticated, service_role;
