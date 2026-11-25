-- =============================================================================
-- RVW-138 (weekly review 25 November 2026): under document_delivery 'provider' the invoicing provider emailed the document
-- with no check of the business's blocks and no HEB-09 pause. Every other sender to a customer asks both first.
-- * app.document_provider_may_email(org, email) (definer, no grants): true only when app.consent_service_blocked(org, 'email',
--   address) answers false (the blocklist and an erasure's do-not-contact stop a service message too; null = cannot check =
--   no) and app.customer_sending_paused(org) is false (null = no).
-- * app.document_delivery_send_email (021342's body plus that rule): the request's stored choice is judged when it is opened
--   (app.invoice_issue_open) and for the issue page (app.document_delivery_plan_of), unchanged callers.
-- * public.invoice_issue_claim (021377's body; pinned in tests 381 and 402) judges it again right before the provider is
--   asked: a request stored with send_email true whose address is now blocked, or whose business pauses its customer
--   sending, is rewritten to send_email false (the request row is already held FOR UPDATE) and the claim hands the worker
--   that payload, so the provider is not asked to email. The recorded document then takes OUR path by the stored choice
--   (app.document_request_ours): our email job, which the queue refuses for a blocked address (consent) or holds while
--   paused (HEB-09, then pause_expired after 24 hours); the sweep app.document_message_ends marks such a document
--   "לא נשלח ללקוח" (outcome not_sent) as on the 'system' path. Nothing new is invented for the outcome.
--   A request already false is never turned true. The late lookup path never sends and is unchanged.
-- Accepted: when an earlier try reached the provider (it emailed) and the address was blocked or the business paused
-- between tries, the retry's recorded document may also be queued by us (blocked: refused by the queue; paused: sent after
-- the resume).
-- Safe to run twice. No drops, no row removal.
-- =============================================================================
create or replace function app.document_provider_may_email(p_org uuid, p_email text) returns boolean
language sql stable security definer
set search_path = ''
as $$
  select coalesce(app.consent_service_blocked(p_org, 'email', p_email) = false, false)
     and not coalesce(app.customer_sending_paused(p_org), true)
$$;
revoke all on function app.document_provider_may_email(uuid, text) from public, anon, authenticated, service_role;

create or replace function app.document_delivery_send_email(p_org uuid, p_email text) returns boolean
language sql stable security definer
set search_path = ''
as $$
  select app.document_delivery_of(p_org) = 'provider'
     and coalesce(app.email_address_ok(nullif(btrim(coalesce(p_email, '')), '')), false)
     and app.document_provider_may_email(p_org, p_email)
$$;
revoke all on function app.document_delivery_send_email(uuid, text) from public, anon, authenticated, service_role;

-- ----------------------------------------------------------------------------
-- The worker's claim: 021377's body plus the provider email judged again (RVW-138)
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
