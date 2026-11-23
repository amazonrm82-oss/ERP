-- =============================================================================
-- BIL-03, BIL-04, BIL-07 (owner (419) א): the worker's calls, the provider's webhook, the daily renewal and platform staff.
-- Part 3
-- =============================================================================
-- Hard rule 5, under (394)'s conditions (pinned by md5 in tests/db/396-subscription-billing.test.ts; a change needs a fresh
-- review):
-- * public.billing_claim(job, lease) and public.billing_record(job, lease, result) (service_role, the job's live lease only;
--   the job row, then the request row, every path). A `billing.charge` job is in one of two modes (owner (461) ב: the
--   payment-method page is not made through the queue, see public.billing_method_record in 021347):
--     charge  - charge the saved token (the request id is the idempotency key, so a retry never charges twice); the claim
--               judges everything again and answers the token's ciphertext; the record applies a paid charge
--               (app.billing_apply_paid) and makes its invoice; anything that may have reached the provider without an
--               answer (a later try's refusal, the last try's failure, a paid charge the database could not apply) ends
--               `unrecorded`: never tried again, told to the owners, listed for platform staff;
--     invoice - after a paid charge: Mexuz's invoice through the platform invoice layer (the invoice id is its key) and its
--               email (the fake records both).
--   A failed charge is recorded and shown; a failed renewal follows owner (458) ב (app.billing_charge_end).
-- * public.billing_webhook(provider, event) (service_role): the route checks the provider's signature over the exact body
--   before it calls this, never logs the body, and encrypts a token before it reaches the database. Each event once
--   (app.billing_webhook_events), 3,000 a minute in total. token.saved saves the method of a setup request still waiting;
--   charge.succeeded / charge.failed only NOTE what the provider says about an `unrecorded` charge (provider_reported), for
--   platform staff; nothing is charged, applied or refunded by a webhook.
-- * app.queue_billing_renewals() (pg_cron `crm-billing-renewals`, daily 03:17 UTC): BIL-04. A business whose paid period ended
--   (its own day), with a saved method and no open charge, gets one renewal request per cycle start at a time (unique index
--   billing_requests_one_renewal) and one job. Owner (458) ב: a failed try is tried again on the next two business days (3
--   tries within 3 days, each its own request and idempotency key); the first failure tells the owners, the third makes the
--   business read-only; an unrecorded try stops the tries. Owner (459) ב: a payment opens a business closed because of
--   payment (app.billing_reopen). Only while a worker asked for the kind in the last day.
-- * app.billing_mark_stale() (pg_cron `crm-billing-stale`, hourly): a request whose job died without a record.
-- * Platform staff (aal2 through app.require_platform; logged in app.platform_log): public.platform_billing(org) (support,
--   finance, readonly), public.platform_billing_unrecorded() (finance), public.platform_billing_close(request, outcome, note)
--   (owner, finance): charged = the charge takes effect now and its invoice is queued; not_charged = released.
-- Independent review of 40ad5ce7 (lead's decisions): a renewal staff closed as not charged counts as a failed try (1); the
-- renewal scan judges every condition in SQL (2); a hand status is read from the append-only platform log (3); Mexuz-side
-- failures never count as the customer's (4); a business staff closed by hand is never charged (5); seats follow the plan's
-- max_users (6); a payment page only on the provider's declared hosts (7); an invalid webhook body keeps its event id free
-- (8); one lock order, request then subscription, and a concurrent charge answered busy (9); a pending invoice is queued
-- again once (10).
-- Every statement is safe to run twice. No drop statement, no row removal.

-- the request of a live billing.charge job, locked (null when the lease is not this job's live one)
create or replace function app.billing_job_request(p_job uuid, p_lease uuid) returns app.billing_requests
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_job app.jobs;
  v_req app.billing_requests;
begin
  select * into v_job from app.jobs j where j.id = p_job for update;
  if v_job.id is null or v_job.kind <> 'billing.charge' or v_job.status <> 'running' or v_job.lease_id is distinct from p_lease
     or v_job.locked_until is null or v_job.locked_until < now() or not app.job_payload_ok('billing.charge', v_job.payload) then
    return null;
  end if;
  select * into v_req from app.billing_requests r
   where r.organization_id = v_job.organization_id and r.id = (v_job.payload ->> 'request_id')::uuid and r.job_id = v_job.id
   for update;
  return v_req;
end;
$$;
revoke all on function app.billing_job_request(uuid, uuid) from public, anon, authenticated, service_role;

create or replace function app.billing_job_attempts(p_job uuid) returns integer
language sql stable security definer
set search_path = ''
as $$ select coalesce((select j.attempts from app.jobs j where j.id = p_job), 0) $$;
revoke all on function app.billing_job_attempts(uuid) from public, anon, authenticated, service_role;

-- the invoice's work for the worker: its lines and the address it is emailed to (the business's first active owner)
create or replace function app.billing_invoice_payload(p_req app.billing_requests) returns jsonb
language sql stable security definer
set search_path = ''
as $$
  select jsonb_build_object('mode', 'invoice', 'request_id', p_req.id, 'invoice_id', i.id, 'number', i.number,
           'issued_on', i.issued_on, 'business_name', i.business_name, 'business_tax_id', i.business_tax_id,
           'description', i.description, 'net_agorot', i.net_agorot, 'vat_rate_bp', i.vat_rate_bp, 'vat_agorot', i.vat_agorot,
           'total_agorot', i.total_agorot, 'currency', i.currency,
           'to', (select u.email from public.memberships m join auth.users u on u.id = m.user_id
                   where m.organization_id = p_req.organization_id and m.status = 'active' and m.role = 'owner'
                   order by m.created_at limit 1))
    from app.billing_invoices i where i.request_id = p_req.id
$$;
revoke all on function app.billing_invoice_payload(app.billing_requests) from public, anon, authenticated, service_role;

-- ends a charge that failed, or may have reached the provider.
-- Review 4: a failure on Mexuz's side (app.billing_our_code: our key, our provider setting, our worker) is logged for staff
-- (one platform log line per request) and never counts as the customer's failure: no card-failure notice, and a renewal's
-- try is not counted (the daily job asks again the next day). A charge the owner asked for gets a notice that nothing was
-- charged and it may be tried again later.
-- Owner (458) ב: a counted renewal failure goes to app.billing_renewal_failed. Any other failed charge tells the owners.
-- An unrecorded charge tells them it is being checked (and stops the renewal's tries until staff close it).
create or replace function app.billing_charge_end(p_req app.billing_requests, p_status text, p_code text) returns void
language plpgsql volatile security definer
set search_path = ''
as $$
begin
  update app.billing_requests r set status = p_status, error_code = p_code, finished_at = now() where r.id = p_req.id;
  if p_status = 'failed' and app.billing_our_code(p_code) then
    perform app.log_platform('billing.our_failure', p_req.organization_id,
      jsonb_build_object('request_id', p_req.id, 'purpose', p_req.purpose, 'code', p_code));
    -- delta review NEW-1 (b), L3, L4: the third calendar day of our failures on one cycle stops its tries and alarms staff,
    -- once per cycle and resume
    if p_req.purpose = 'renewal' and app.billing_our_failure_days(p_req.organization_id, p_req.period_start) >= 3
       and not exists (select 1 from app.platform_log l
                        where l.organization_id = p_req.organization_id and l.action = 'billing.our_failure_alarm'
                          and (l.details ->> 'period_start')::date = p_req.period_start
                          and l.created_at > coalesce((select a.our_failures_resumed_at from app.billing_accounts a
                                                        where a.organization_id = p_req.organization_id), '-infinity'::timestamptz)) then
      perform app.log_platform('billing.our_failure_alarm', p_req.organization_id,
        jsonb_build_object('period_start', p_req.period_start, 'code', p_code));
    end if;
    if p_req.purpose <> 'renewal' then
      perform app.billing_notice(p_req.organization_id, 'החיוב של המנוי לא בוצע',
        'בגלל תקלה אצלנו לא ביצענו את החיוב של ' || app.billing_amount_text(p_req.total_agorot) || '. לא חויבתם. נסו שוב מאוחר יותר במסך החבילה.');
    end if;
  elsif p_status = 'failed' and p_req.purpose = 'renewal' then
    if app.billing_try_counts(p_status, p_code) then
      perform app.billing_renewal_failed(p_req);
    end if;
  elsif p_status = 'failed' and coalesce(p_code, '') in ('changed', 'billing:closed', 'requester_gone') then
    -- refused before the provider because the subscription, the business or the requester changed: no card failure
    null;
  elsif p_status = 'failed' then
    perform app.billing_notice(p_req.organization_id, 'החיוב של המנוי לא עבר',
      'החיוב של ' || app.billing_amount_text(p_req.total_agorot) || ' על המנוי ב-Mexuz לא עבר. אפשר לעדכן את אמצעי התשלום ולנסות שוב במסך החבילה.');
  else
    perform app.billing_notice(p_req.organization_id, 'אנחנו בודקים חיוב של המנוי',
      'לא קיבלנו תשובה ברורה מספק הסליקה על החיוב של ' || app.billing_amount_text(p_req.total_agorot) || '. אנחנו בודקים מולו. לא תחויבו פעמיים.');
  end if;
end;
$$;
revoke all on function app.billing_charge_end(app.billing_requests, text, text) from public, anon, authenticated, service_role;

-- Owner (458) ב, review 1: after a counted renewal try (a customer's failure, or an unclear try staff closed as not charged):
-- the first tells the owners it is tried again, the second tells no one, the third makes the business read-only
-- (app.billing_close_for_payment) and tells them so.
create or replace function app.billing_renewal_failed(p_req app.billing_requests) returns void
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_counted integer;
begin
  select count(*) into v_counted from app.billing_requests r
   where r.organization_id = p_req.organization_id and r.purpose = 'renewal' and r.period_start = p_req.period_start
     and app.billing_try_counts(r.status, r.error_code);
  if v_counted >= 3 then
    if app.billing_close_for_payment(p_req.organization_id) then
      perform app.billing_notice(p_req.organization_id, 'העסק עבר לקריאה בלבד',
        'החיוב החודשי של ' || app.billing_amount_text(p_req.total_agorot) || ' על המנוי ב-Mexuz לא עבר גם בניסיון השלישי, ולכן העסק עבר לקריאה בלבד. עדכנו את אמצעי התשלום ושלמו במסך החבילה, והעסק ייפתח מיד.');
    end if;
  elsif v_counted = 1 then
    perform app.billing_notice(p_req.organization_id, 'החיוב החודשי של המנוי לא עבר',
      'החיוב של ' || app.billing_amount_text(p_req.total_agorot) || ' על המנוי ב-Mexuz לא עבר. ננסה שוב מחר ובעוד יומיים. כדי שהעסק לא יעבור לקריאה בלבד, עדכנו את אמצעי התשלום במסך החבילה.');
  end if;
end;
$$;
revoke all on function app.billing_renewal_failed(app.billing_requests) from public, anon, authenticated, service_role;

-- ----------------------------------------------------------------------------
-- The worker's claim (service_role, the job's live lease only)
-- ----------------------------------------------------------------------------
-- Answers {refused: stale | invalid | finished | <code>} or {mode: charge, request_id, provider, token_ciphertext, token_ref, amount_agorot, currency, description} |
-- {mode: invoice, ...app.billing_invoice_payload}.
create or replace function public.billing_claim(p_job uuid, p_lease uuid) returns jsonb
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_req app.billing_requests;
  v_sub public.subscriptions;
  v_acc app.billing_accounts;
  v_attempts integer;
  v_code text;
begin
  v_req := app.billing_job_request(p_job, p_lease);
  if v_req.id is null then
    return jsonb_build_object('refused', case when exists (select 1 from app.jobs j where j.id = p_job and j.kind = 'billing.charge'
                                                              and j.status = 'running' and j.lease_id = p_lease
                                                              and j.locked_until >= now())
                                              then 'invalid' else 'stale' end);
  end if;
  v_attempts := app.billing_job_attempts(p_job);

  -- owner (461) ב: a setup request is never queued (billing_method_record keeps its answer)
  if v_req.kind = 'setup' then
    return jsonb_build_object('refused', 'finished');
  end if;

  if v_req.status = 'paid' then
    if exists (select 1 from app.billing_invoices i where i.request_id = v_req.id and i.status = 'pending') then
      return app.billing_invoice_payload(v_req);
    end if;
    return jsonb_build_object('refused', 'finished');
  end if;
  if v_req.status <> 'pending' then
    return jsonb_build_object('refused', 'finished');
  end if;

  select * into v_sub from public.subscriptions s where s.organization_id = v_req.organization_id;
  select * into v_acc from app.billing_accounts a where a.organization_id = v_req.organization_id;
  v_code := case
    when not app.billing_org_open(v_req.organization_id) or not app.billing_status_ok(v_req.organization_id) then 'billing:closed'
    when v_acc.token_ciphertext is null then 'billing:no_method'
    when not app.billing_provider_usable(v_acc.provider) or v_acc.provider is distinct from v_req.provider then 'billing:provider'
    when v_req.purpose <> 'renewal' and (v_req.requested_by is null
         or app.membership_role_of(v_req.organization_id, v_req.requested_by) is distinct from 'owner') then 'requester_gone'
    when v_req.purpose = 'renewal' and (v_sub.status <> 'active' or v_sub.cancel_at_period_end
         or v_sub.current_period_end is null
         or app.billing_day_of(v_req.organization_id, v_sub.current_period_end) <> v_req.period_start) then 'changed'
    when v_req.purpose in ('seats', 'upgrade') and (v_sub.plan_key is distinct from v_req.from_plan_key
         or v_sub.seats is distinct from v_req.from_seats or v_sub.current_period_end is null
         or app.billing_day_of(v_req.organization_id, v_sub.current_period_end) is distinct from v_req.from_period_end
         or v_req.from_period_end <= app.billing_today(v_req.organization_id)) then 'changed'
    when v_req.purpose = 'purchase' and v_sub.plan_key is distinct from v_req.from_plan_key then 'changed'
  end;
  if v_code is not null then
    -- the first try cannot have reached the provider; a later one may have
    perform app.billing_charge_end(v_req, case when v_attempts > 1 then 'unrecorded' else 'failed' end, v_code);
    return jsonb_build_object('refused', v_code);
  end if;
  return jsonb_build_object('mode', 'charge', 'request_id', v_req.id, 'provider', v_req.provider,
                            'token_ciphertext', v_acc.token_ciphertext, 'token_ref', v_acc.token_ref,
                            'amount_agorot', v_req.total_agorot, 'currency', v_req.currency,
                            'description', app.billing_description(v_req));
end;
$$;
revoke all on function public.billing_claim(uuid, uuid) from public, anon, authenticated;
grant execute on function public.billing_claim(uuid, uuid) to service_role;

-- a person's role in a business by the plain membership (the claim judges a requester without their session)
create or replace function app.membership_role_of(p_org uuid, p_user uuid) returns text
language sql stable security definer
set search_path = ''
as $$
  select m.role::text from public.memberships m
   where m.organization_id = p_org and m.user_id = p_user and m.status = 'active'
$$;
revoke all on function app.membership_role_of(uuid, uuid) from public, anon, authenticated, service_role;


-- ----------------------------------------------------------------------------
-- The worker's record (service_role, the job's live lease only)
-- ----------------------------------------------------------------------------
-- p_result: {mode, ok: true, ...} or {mode, ok: false, code, final}. charge ok: {provider_payment_id}; invoice ok: {provider_document_id, emailed}. Answers {status} (pending = the queue tries
-- again; invoice = the charge is paid and its invoice is the next step, with the invoice's payload).
create or replace function public.billing_record(p_job uuid, p_lease uuid, p_result jsonb) returns jsonb
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_req app.billing_requests;
  v_attempts integer;
  v_mode text;
  v_ok boolean;
  v_final boolean;
  v_code text;
  v_ref text;
  v_state text;
  v_invoice uuid;
begin
  v_req := app.billing_job_request(p_job, p_lease);
  if v_req.id is null then
    return jsonb_build_object('status', 'stale');
  end if;
  if p_result is null or jsonb_typeof(p_result) <> 'object' or jsonb_typeof(p_result -> 'ok') is distinct from 'boolean'
     or coalesce(p_result ->> 'mode', '') not in ('charge', 'invoice') then
    raise exception 'the provider''s answer is ok or a failure' using errcode = '22023';
  end if;
  v_attempts := app.billing_job_attempts(p_job);
  v_mode := p_result ->> 'mode';
  v_ok := (p_result ->> 'ok')::boolean;
  v_final := jsonb_typeof(p_result -> 'final') = 'boolean' and (p_result ->> 'final')::boolean;
  v_code := coalesce(substring(coalesce(p_result ->> 'code', '') from '^[A-Za-z0-9_.:-]{1,64}$'), 'provider_error');

  if v_mode = 'invoice' then
    if v_req.status <> 'paid' then
      return jsonb_build_object('status', v_req.status);
    end if;
    if not v_ok then
      update app.billing_invoices i set error_code = v_code where i.request_id = v_req.id and i.status = 'pending';
      if v_final or v_attempts >= app.job_max_attempts() then
        -- kept pending, listed for platform staff (platform_billing shows it); the charge itself stands
        return jsonb_build_object('status', 'invoice_failed', 'code', v_code);
      end if;
      return jsonb_build_object('status', 'pending', 'code', v_code);
    end if;
    v_ref := p_result ->> 'provider_document_id';
    if v_ref is null or v_ref !~ '^[A-Za-z0-9_.:-]{1,128}$' then
      raise exception 'the invoice provider''s answer names its document' using errcode = '22023';
    end if;
    update app.billing_invoices i
       set status = 'issued', provider_document_id = v_ref, issued_at = now(), error_code = null,
           emailed_at = case when jsonb_typeof(p_result -> 'emailed') = 'boolean' and (p_result ->> 'emailed')::boolean then now() end
     where i.request_id = v_req.id and i.status = 'pending';
    return jsonb_build_object('status', 'issued');
  end if;

  -- charge
  if v_req.kind <> 'charge' or v_req.status <> 'pending' then
    return jsonb_build_object('status', v_req.status);
  end if;
  if not v_ok then
    if v_final then
      -- after an earlier try, a refusal now does not prove the earlier try charged nothing
      perform app.billing_charge_end(v_req, case when v_attempts > 1 then 'unrecorded' else 'failed' end, v_code);
      return jsonb_build_object('status', case when v_attempts > 1 then 'unrecorded' else 'failed' end, 'code', v_code);
    end if;
    if v_attempts >= app.job_max_attempts() then
      perform app.billing_charge_end(v_req, 'unrecorded', 'retries_spent');
      return jsonb_build_object('status', 'unrecorded', 'code', 'retries_spent');
    end if;
    update app.billing_requests r set error_code = v_code where r.id = v_req.id;
    return jsonb_build_object('status', 'pending', 'code', v_code);
  end if;
  v_ref := p_result ->> 'provider_payment_id';
  if v_ref is null or v_ref !~ '^[A-Za-z0-9_.:-]{1,128}$' then
    raise exception 'the provider''s answer names its payment' using errcode = '22023';
  end if;
  begin
    update app.billing_requests r set status = 'paid', provider_payment_id = v_ref, error_code = null, finished_at = now()
     where r.id = v_req.id;
    v_invoice := app.billing_apply_paid(v_req);
  exception when others then
    get stacked diagnostics v_state = returned_sqlstate;
    if v_state in ('40P01', '40001', '55P03') then
      raise;
    end if;
    -- the provider charged and the database could not apply it: kept with the provider's id, told, listed for staff
    update app.billing_requests r set provider_payment_id = v_ref where r.id = v_req.id;
    perform app.billing_charge_end(v_req, 'unrecorded', coalesce(substring(v_state from '^[A-Za-z0-9]{5}$'), 'not_applied'));
    return jsonb_build_object('status', 'unrecorded', 'code', 'not_applied');
  end;
  select * into v_req from app.billing_requests r where r.id = v_req.id;
  if v_invoice is null then
    return jsonb_build_object('status', 'paid');
  end if;
  return jsonb_build_object('status', 'invoice', 'invoice', app.billing_invoice_payload(v_req));
end;
$$;
revoke all on function public.billing_record(uuid, uuid, jsonb) from public, anon, authenticated;
grant execute on function public.billing_record(uuid, uuid, jsonb) to service_role;

-- ----------------------------------------------------------------------------
-- The provider's webhook (service_role; the route checked the signature first)
-- ----------------------------------------------------------------------------
-- p_event: {event_id, type: token.saved | charge.succeeded | charge.failed, request_id, provider_payment_id?, amount_agorot?,
-- currency?, token?: {ciphertext, last4, exp_month, exp_year}}. Answers {status: recorded | ignored | duplicate | invalid | busy}.
create or replace function public.billing_webhook(p_provider text, p_event jsonb) returns jsonb
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_event_id text;
  v_type text;
  v_request uuid;
  v_minute timestamptz := date_trunc('minute', now());
  v_hits integer;
  v_inserted boolean;
  v_req app.billing_requests;
  v_status text := 'ignored';
begin
  if p_event is null or jsonb_typeof(p_event) <> 'object' then
    return jsonb_build_object('status', 'invalid');
  end if;
  v_event_id := p_event ->> 'event_id';
  v_type := p_event ->> 'type';
  if v_event_id is null or v_event_id !~ '^[A-Za-z0-9_.:-]{1,128}$'
     or v_type is null or v_type not in ('token.saved', 'charge.succeeded', 'charge.failed')
     or coalesce(p_event ->> 'request_id', '') !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then
    return jsonb_build_object('status', 'invalid');
  end if;
  if not app.billing_provider_usable(p_provider) then
    return jsonb_build_object('status', 'ignored');
  end if;
  v_request := (p_event ->> 'request_id')::uuid;
  -- review 8: an invalid body never uses up its event id (a valid retry is taken)
  if v_type = 'token.saved' and not app.billing_token_ok(p_event -> 'token') then
    return jsonb_build_object('status', 'invalid');
  end if;

  insert into app.billing_webhook_minutes as m (slot, minute, hits)
  values (extract(minute from v_minute)::smallint, v_minute, 1)
  on conflict (slot) do update
     set hits = case when m.minute = excluded.minute then m.hits + 1 else 1 end, minute = excluded.minute
  returning hits into v_hits;
  if v_hits > 3000 then
    return jsonb_build_object('status', 'busy');
  end if;

  insert into app.billing_webhook_events (provider, event_id, request_id, status)
  values (p_provider, v_event_id, v_request, v_type)
  on conflict (provider, event_id) do nothing
  returning true into v_inserted;
  if v_inserted is null then
    return jsonb_build_object('status', 'duplicate');
  end if;

  select * into v_req from app.billing_requests r where r.id = v_request and r.provider = p_provider for update;
  if v_req.id is null then
    perform app.log_platform('billing.webhook_unknown', null, jsonb_build_object('type', v_type));
    return jsonb_build_object('status', 'ignored');
  end if;

  if v_type = 'token.saved' then
    if v_req.kind = 'setup' and v_req.status in ('pending', 'page_ready') and app.billing_org_open(v_req.organization_id) then
      if not app.billing_save_method(v_req, p_event -> 'token') then
        return jsonb_build_object('status', 'invalid');
      end if;
      v_status := 'recorded';
    end if;
  elsif v_req.kind = 'charge' and v_req.status = 'unrecorded' then
    update app.billing_requests r
       set provider_reported = case
             when v_type = 'charge.failed' then 'declined'
             when jsonb_typeof(p_event -> 'amount_agorot') <> 'number' or (p_event ->> 'amount_agorot')::numeric <> v_req.total_agorot
                  or (p_event ->> 'currency') is distinct from 'ILS' then 'amount_mismatch'
             else 'charged' end,
           provider_payment_id = coalesce(r.provider_payment_id,
             substring(coalesce(p_event ->> 'provider_payment_id', '') from '^[A-Za-z0-9_.:-]{1,128}$'))
     where r.id = v_req.id;
    v_status := 'recorded';
  end if;
  update app.billing_webhook_events e set status = v_type || ':' || v_status where e.provider = p_provider and e.event_id = v_event_id;
  return jsonb_build_object('status', v_status);
end;
$$;
revoke all on function public.billing_webhook(text, jsonb) from public, anon, authenticated;
grant execute on function public.billing_webhook(text, jsonb) to service_role;

-- ----------------------------------------------------------------------------
-- BIL-04: the daily renewal
-- ----------------------------------------------------------------------------
create or replace function app.queue_billing_renewals(p_limit integer default 500) returns integer
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_row record;
  v_plan public.plans;
  v_cycle text;
  v_seats integer;
  v_end date;
  v_net bigint;
  v_rate integer;
  v_id uuid;
  v_job uuid;
  v_count integer := 0;
  v_max integer;
  v_in_use integer;
begin
  if not exists (select 1 from app.job_kind_seen s
                  where s.kind = 'billing.charge' and s.last_claimed_at > now() - interval '1 day') then
    return 0;
  end if;
  if not pg_try_advisory_xact_lock(hashtextextended('billing_renewals', 0)) then
    return 0;
  end if;
  -- review 2: every condition is judged in the query, so businesses that cannot be renewed now never fill the window
  for v_row in
    select s.organization_id, s.plan_key, s.billing_cycle::text as cycle, s.seats, c.start,
           a.next_plan_key, a.next_seats, a.next_cycle, a.anchor_day, a.provider, t.counted
      from public.subscriptions s
      join app.billing_accounts a on a.organization_id = s.organization_id
      cross join lateral (select app.billing_day_of(s.organization_id, s.current_period_end) as start,
                                 app.billing_today(s.organization_id) as today) c
      cross join lateral (
        -- owner (458) ב, review 1: a cycle is tried at most 3 counted times (a customer's failure, or a try staff closed as
        -- not charged), once a business day; an open, paid or unrecorded try stops new tries
        select count(*) filter (where app.billing_try_counts(r.status, r.error_code)) as counted,
               coalesce(bool_or(r.status in ('pending', 'paid', 'unrecorded')), false) as stop,
               max(app.billing_day_of(s.organization_id, coalesce(r.closed_at, r.finished_at)))
                 filter (where r.status in ('failed', 'released')) as last_day
          from app.billing_requests r
         where r.organization_id = s.organization_id and r.purpose = 'renewal' and r.period_start = c.start) t
     where s.status = 'active' and s.provider is not null and not s.cancel_at_period_end
       and s.current_period_end is not null and s.current_period_end <= now() + interval '1 day'
       and a.token_ciphertext is not null
       and c.start <= c.today
       and not t.stop and t.counted < 3
       -- delta review NEW-1 (b), M1: 3 calendar days of failures on our side since staff's latest resume stop the cycle
       and app.billing_our_failure_days(s.organization_id, c.start) < 3
       and (t.last_day is null or t.last_day < c.today)
       and app.billing_provider_usable(a.provider)
       -- review 5: not a business staff closed by hand, deleted, cancelled or waiting for its deletion
       and app.billing_org_open(s.organization_id) and app.billing_status_ok(s.organization_id)
       and not exists (select 1 from app.billing_requests r
                        where r.organization_id = s.organization_id and r.kind = 'charge' and r.status in ('pending', 'unrecorded'))
     order by s.current_period_end
     limit least(greatest(coalesce(p_limit, 500), 0), 500)
  loop
    select * into v_plan from public.plans p where p.key = coalesce(v_row.next_plan_key, v_row.plan_key);
    if v_plan.key is null or (v_plan.availability = 'hidden' and v_plan.key <> v_row.plan_key) then
      select * into v_plan from public.plans p where p.key = v_row.plan_key;
    end if;
    v_cycle := coalesce(v_row.next_cycle, v_row.cycle);
    -- lead's choice: never fewer seats than are in use on the renewal day; review 6: a plan priced per business takes its
    -- max_users (else the seats in use), a seat plan never more than its max_users
    -- delta review LOW6 (lead's rule): never fewer seats than the active seats in use; above the plan's max_users the seats in
    -- use are charged and staff are warned
    v_max := case when jsonb_typeof(v_plan.limits -> 'max_users') = 'number' then (v_plan.limits ->> 'max_users')::integer end;
    v_in_use := app.billing_seats_in_use(v_row.organization_id);
    v_seats := greatest(coalesce(v_row.next_seats, v_row.seats, 1), 1);
    if v_plan.price_unit = 'org' then
      v_seats := coalesce(v_max, v_seats);
    elsif v_max is not null then
      v_seats := least(v_seats, v_max);
    end if;
    v_seats := greatest(v_seats, v_in_use, 1);
    v_end := app.billing_period_end(v_row.start, v_cycle, coalesce(v_row.anchor_day, extract(day from v_row.start)::integer));
    v_net := app.billing_price(v_plan.price_monthly_agorot, v_plan.price_annual_agorot, v_plan.price_unit, v_cycle, v_seats);
    begin
      v_rate := app.vat_rate_at(v_row.start);
    exception when others then
      v_rate := null;
    end;
    continue when v_net is null or v_rate is null;
    begin
      insert into app.billing_requests
        (organization_id, kind, purpose, attempt, status, plan_key, billing_cycle, seats, period_start, period_end,
         from_plan_key, from_seats, from_period_end, net_agorot, vat_rate_bp, vat_agorot, total_agorot, provider)
      values
        (v_row.organization_id, 'charge', 'renewal', least(v_row.counted + 1, 3), 'pending', v_plan.key, v_cycle, v_seats,
         v_row.start, v_end, v_row.plan_key, v_row.seats, v_row.start, v_net, v_rate, app.billing_vat(v_net, v_rate),
         v_net + app.billing_vat(v_net, v_rate), v_row.provider)
      returning id into v_id;
    exception when unique_violation then
      continue;
    end;
    -- delta review L6: logged once, for the request that was made
    if v_max is not null and v_in_use > v_max then
      perform app.log_platform('billing.seats_over_max', v_row.organization_id,
        jsonb_build_object('request_id', v_id, 'plan_key', v_plan.key, 'seats_in_use', v_in_use, 'max_users', v_max));
    end if;
    if v_net = 0 then
      update app.billing_requests r set status = 'paid', finished_at = now() where r.id = v_id;
      perform app.billing_apply_paid((select r from app.billing_requests r where r.id = v_id));
    else
      v_job := app.enqueue_job(v_row.organization_id, 'billing.charge', jsonb_build_object('request_id', v_id));
      update app.billing_requests r set job_id = v_job where r.id = v_id;
    end if;
    v_count := v_count + 1;
  end loop;
  return v_count;
end;
$$;
revoke all on function app.queue_billing_renewals(integer) from public, anon, authenticated, service_role;

do $$
begin
  if exists (select 1 from pg_extension where extname = 'pg_cron') then
    perform cron.schedule('crm-billing-renewals', '17 3 * * *', 'select app.queue_billing_renewals();');
  end if;
end;
$$;

-- ----------------------------------------------------------------------------
-- A request whose job ended without a record (hourly)
-- ----------------------------------------------------------------------------
-- The queue's last try can end without the worker's record (a lease that ran out, a crash): the job is dead or refused and
-- the request still pending, which would block every later charge (billing_requests_one_open_charge). A setup request
-- whose server call never answered fails after an hour (no money moves). A charge whose job was tried more than once, or died, may have reached the provider: it ends
-- `unrecorded` (told to the owners, listed for platform staff); a charge refused on its first try ends `failed`. pg_cron
-- `crm-billing-stale` (hourly :37).
create or replace function app.billing_mark_stale(p_limit integer default 1000) returns integer
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_row record;
  v_req app.billing_requests;
  v_count integer := 0;
begin
  for v_row in
    select r.id, (j.status = 'dead' or j.attempts > 1) as alarm
      from app.billing_requests r
      join app.jobs j on j.id = r.job_id
     where r.status = 'pending' and j.status in ('dead', 'refused')
     order by r.created_at
     limit greatest(coalesce(p_limit, 1000), 1)
       for update of r skip locked
  loop
    select * into v_req from app.billing_requests r where r.id = v_row.id;
    perform app.billing_charge_end(v_req, case when v_row.alarm then 'unrecorded' else 'failed' end,
                                   case when v_row.alarm then 'job_dead' else 'job_refused' end);
    v_count := v_count + 1;
  end loop;
  -- review 10: an invoice left pending after its job ended (tries spent, or an answer the record could not read) is queued
  -- again once
  for v_row in
    select i.id as invoice_id, r.id as request_id, r.organization_id
      from app.billing_invoices i
      join app.billing_requests r on r.id = i.request_id
      left join app.jobs j on j.id = r.job_id
     where i.status = 'pending' and i.requeued_at is null and i.created_at < now() - interval '1 hour'
       and r.status = 'paid' and (j.id is null or j.status in ('done', 'dead', 'refused'))
     order by i.created_at
     limit greatest(coalesce(p_limit, 1000), 1)
       for update of i skip locked
  loop
    update app.billing_requests r set job_id = app.enqueue_job(v_row.organization_id, 'billing.charge',
                                                               jsonb_build_object('request_id', v_row.request_id))
     where r.id = v_row.request_id;
    update app.billing_invoices i set requeued_at = now() where i.id = v_row.invoice_id;
    v_count := v_count + 1;
  end loop;
  -- a setup request whose server call never recorded an answer (billing_method_record takes it only for 30 minutes)
  update app.billing_requests r set status = 'failed', error_code = 'abandoned', finished_at = now()
   where r.kind = 'setup' and r.status = 'pending' and r.created_at < now() - interval '1 hour';
  return v_count;
end;
$$;
revoke all on function app.billing_mark_stale(integer) from public, anon, authenticated, service_role;

do $$
begin
  if exists (select 1 from pg_extension where extname = 'pg_cron') then
    perform cron.schedule('crm-billing-stale', '37 * * * *', 'select app.billing_mark_stale();');
  end if;
end;
$$;

-- ----------------------------------------------------------------------------
-- Platform staff (aal2 through app.require_platform; logged)
-- ----------------------------------------------------------------------------
create or replace function public.platform_billing(p_org uuid) returns jsonb
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_acc app.billing_accounts;
begin
  perform app.require_platform(array['support', 'finance', 'readonly']);
  select * into v_acc from app.billing_accounts a where a.organization_id = p_org;
  perform app.log_platform('billing.read', p_org, '{}'::jsonb);
  return jsonb_build_object(
    'method', case when v_acc.token_ciphertext is not null then
      jsonb_build_object('provider', v_acc.provider, 'last4', v_acc.card_last4, 'exp_month', v_acc.card_exp_month,
                         'exp_year', v_acc.card_exp_year, 'set_at', v_acc.token_set_at) end,
    'next', jsonb_build_object('plan_key', v_acc.next_plan_key, 'seats', v_acc.next_seats, 'billing_cycle', v_acc.next_cycle),
    -- review 4, 10: Mexuz-side failures in the last 7 days and invoices still waiting, for staff
    'warnings', jsonb_build_object(
      'our_failures', (select count(*) from app.billing_requests r
                        where r.organization_id = p_org and r.status = 'failed' and app.billing_our_code(r.error_code)
                          and r.finished_at > now() - interval '7 days'),
      'last_our_code', (select r.error_code from app.billing_requests r
                         where r.organization_id = p_org and r.status = 'failed' and app.billing_our_code(r.error_code)
                         order by r.finished_at desc nulls last limit 1),
      'invoices_pending', (select count(*) from app.billing_invoices i where i.organization_id = p_org and i.status = 'pending'),
      -- delta review NEW-1 (b), LOW6: a cycle stopped after 3 days of failures on our side, and seats above the plan's limit
      -- delta review M1: shown while the current cycle is stopped by failures on our side (until it is paid or resumed)
      'our_failure_alarm', coalesce((select app.billing_our_failure_days(p_org, app.billing_day_of(p_org, s.current_period_end)) >= 3
                                       from public.subscriptions s where s.organization_id = p_org and s.current_period_end is not null), false),
      'seats_over_max', exists (select 1 from app.platform_log l
                                 where l.organization_id = p_org and l.action = 'billing.seats_over_max'
                                   and l.created_at > now() - interval '40 days')),
    'requests', coalesce((select jsonb_agg(jsonb_build_object(
        'id', r.id, 'kind', r.kind, 'purpose', r.purpose, 'status', r.status, 'total_agorot', r.total_agorot,
        'period_start', r.period_start, 'error_code', r.error_code, 'provider_reported', r.provider_reported,
        'created_at', r.created_at) order by r.created_at desc)
      from (select * from app.billing_requests q where q.organization_id = p_org order by q.created_at desc limit 50) r), '[]'::jsonb),
    'invoices', coalesce((select jsonb_agg(jsonb_build_object(
        'number', i.number, 'issued_on', i.issued_on, 'total_agorot', i.total_agorot, 'status', i.status,
        'error_code', i.error_code, 'emailed', i.emailed_at is not null) order by i.number desc)
      from (select * from app.billing_invoices v where v.organization_id = p_org order by v.number desc limit 50) i), '[]'::jsonb));
end;
$$;
revoke all on function public.platform_billing(uuid) from public, anon;
grant execute on function public.platform_billing(uuid) to authenticated;

-- delta review M1: Mexuz staff (owner, finance; aal2) let a cycle stopped by failures on our side be tried again, after
-- fixing the cause: only our failures after this moment count toward the next stop. Logged.
create or replace function public.platform_billing_resume(p_org uuid) returns jsonb
language plpgsql volatile security definer
set search_path = ''
as $$
begin
  perform app.require_platform(array['finance']);
  if p_org is null or not exists (select 1 from public.organizations o where o.id = p_org) then
    raise exception 'no such business' using errcode = '22023';
  end if;
  insert into app.billing_accounts (organization_id) values (p_org) on conflict (organization_id) do nothing;
  update app.billing_accounts a set our_failures_resumed_at = now(), updated_at = now() where a.organization_id = p_org;
  perform app.log_platform('billing.resume', p_org, '{}'::jsonb);
  return jsonb_build_object('status', 'resumed');
end;
$$;
revoke all on function public.platform_billing_resume(uuid) from public, anon;
grant execute on function public.platform_billing_resume(uuid) to authenticated;

create or replace function public.platform_billing_unrecorded() returns jsonb
language plpgsql volatile security definer
set search_path = ''
as $$
begin
  perform app.require_platform(array['finance']);
  perform app.log_platform('billing.unrecorded_read', null, '{}'::jsonb);
  return coalesce((select jsonb_agg(jsonb_build_object(
      'id', r.id, 'organization_id', r.organization_id, 'business', (select o.name from public.organizations o where o.id = r.organization_id),
      'purpose', r.purpose, 'total_agorot', r.total_agorot, 'error_code', r.error_code, 'provider_reported', r.provider_reported,
      'created_at', r.created_at) order by r.created_at)
    from (select * from app.billing_requests q where q.status = 'unrecorded' order by q.created_at limit 200) r), '[]'::jsonb);
end;
$$;
revoke all on function public.platform_billing_unrecorded() from public, anon;
grant execute on function public.platform_billing_unrecorded() to authenticated;

-- p_outcome: charged (the provider did charge: it takes effect now, its invoice is queued) | not_charged (released)
create or replace function public.platform_billing_close(p_request uuid, p_outcome text, p_note text) returns jsonb
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_req app.billing_requests;
  v_invoice uuid;
  v_job uuid;
  v_note text := nullif(btrim(coalesce(p_note, '')), '');
begin
  perform app.require_platform(array['finance']);
  if p_outcome is null or p_outcome not in ('charged', 'not_charged') then
    raise exception 'charged or not' using errcode = '22023';
  end if;
  if v_note is null or char_length(v_note) > 500 then
    raise exception 'a note of up to 500 characters is required' using errcode = '22023';
  end if;
  -- review 9: the request row first, then the subscription (app.billing_apply_paid), as the worker's record takes them
  select * into v_req from app.billing_requests r where r.id = p_request for update;
  if v_req.id is null or v_req.status <> 'unrecorded' then
    raise exception 'only an unrecorded charge is closed' using errcode = 'P0001', hint = 'billing:closed_request';
  end if;
  if p_outcome = 'not_charged' then
    update app.billing_requests r set status = 'released', closed_by = auth.uid(), closed_at = now() where r.id = v_req.id;
    -- review 1: a renewal closed as not charged is a failed try of its cycle (the daily job tries again the next day)
    if v_req.purpose = 'renewal' and app.billing_try_counts('released', v_req.error_code) then
      perform app.billing_renewal_failed(v_req);
    end if;
  else
    update app.billing_requests r set status = 'paid', closed_by = auth.uid(), closed_at = now() where r.id = v_req.id;
    v_invoice := app.billing_apply_paid(v_req);
    if v_invoice is not null then
      v_job := app.enqueue_job(v_req.organization_id, 'billing.charge', jsonb_build_object('request_id', v_req.id));
      update app.billing_requests r set job_id = v_job where r.id = v_req.id;
    end if;
  end if;
  perform app.log_platform('billing.close', v_req.organization_id,
    jsonb_build_object('request_id', v_req.id, 'outcome', p_outcome, 'note', left(v_note, 500)));
  return jsonb_build_object('status', case when p_outcome = 'charged' then 'paid' else 'released' end);
end;
$$;
revoke all on function public.platform_billing_close(uuid, text, text) from public, anon;
grant execute on function public.platform_billing_close(uuid, text, text) to authenticated;

notify pgrst, 'reload schema';
