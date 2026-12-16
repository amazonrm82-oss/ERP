-- =============================================================================
-- SUB-06..SUB-08, part 2 of 3: the cycle's automatic charge, the worker's calls, the provider's webhook and the people's calls
-- =============================================================================
-- Hard rule 5, owner (780) א under BIL-02..07's conditions (pinned by md5 in tests/db/488-recurring-auto-charge.test.ts; a
-- change needs a fresh review):
-- * public.recurring_charge_claim(job, lease) and public.recurring_charge_record(job, lease, result) (service_role, the job's
--   live lease only; the job row, then the charge row, every path). A `recurring.charge` job is in one of two modes:
--     charge - charge the billing's saved token through the business's clearing provider; the charge row's id is the
--              idempotency key, so a retried job never charges twice. The claim judges everything again and answers the
--              token's ciphertext. A refusal of the claim on the job's first try cancels the charge (nothing reached the
--              provider; the rep gets a task to collect by hand); on a later try it ends `unrecorded`. A paid charge records
--              ONE confirmed credit payment on the billing's contact (and its live deal), and, when the business set
--              org_document_settings.recurring_cycle_document, a tax invoice-receipt naming that payment through SUB-02's
--              server path (app.recurring_cycle_issue_document, part 3; review 2). A cycle paid or collected by hand
--              meanwhile (app.recurring_cycle_settled; review 1) is never charged: the claim ends the charge without a task. Anything that may have reached the provider without an answer (a later
--              try's refusal, the last try's failure, a paid charge the database could not apply) ends `unrecorded`: never
--              tried again, told to the owners and admins, closed by hand only (public.recurring_charge_close).
--     page   - after a DECLINED charge (the provider's final refusal on the first try): the provider's hosted page where the
--              customer updates the card (SUB-08), made by the worker; then the failure is handled (app.recurring_charge_failure):
--              the next try on day 1, 3 or 7 after the first failure, the owners' notice and the rep's collection task (first
--              failure; the page's link stays on the billing's page for payment recorders, never in the task), and the
--              billing marked failed after the last try.
--   Delta review: a provider's "charged" for a charge no longer waiting (stopped, cancelled) ends it unrecorded
--   (charged_after_stop) with the provider's id kept and the owners told once; a paid charge's document is built from the
--   cycle's frozen figures, and when no document is asked for now a task (and, if none will be made, a notice) says so.
-- * public.recurring_charge_webhook(provider, event) (service_role): the route checks the provider's signature over the exact
--   body before it calls this, never logs the body, and encrypts and binds a token before it reaches the database. Each event
--   once, 3,000 a minute in total. token.saved keeps the card of a setup request still waiting (SUB-07: the token's ciphertext
--   and, for display, the last 4 digits and the expiry only; the token's business must be the setup's, review 6) and
--   switches the billing's automatic charge on, unless a person switched it off after that page was made (review 5), and a
--   server page (after a declined charge) never switches it on while a person's switch-off stands (delta review 8);
--   owner (788) ב: the card saved on a person's FIRST card page, or on a SUB-08 page made for a declined charge, also
--   charges the open cycle at once through app.recurring_charge_open (never a settled cycle, never one with a try pending
--   or unknown, only while the charge is automatic now; "first" = no card was ever kept); a cycle the business asked a SUB-02 document for keeps its
--   hand-made path (collecting against an issued invoice by token is a later follow-up); a try that waits untried is moved
--   to now instead;
--   charge.succeeded / charge.failed only NOTE what the provider says about an unrecorded charge.
--     page   - (also) a person's hosted card page (payload {setup_id}; SUB-07): made by the worker, kept on the billing's method
--              row only on one of the provider's declared hosts.
-- * People (their own session, no service key, no provider call; in part 3): public.recurring_charge_setup_begin (a payment recorder asks
--   for the provider's hosted card page; the worker makes it; refused while no worker asked for the kind, review 4), public.recurring_charge_set_enabled (switch on
--   needs a saved card that has not expired; switching off needs no plan key), public.recurring_charge_close (owners and
--   admins close an unrecorded charge as charged or not charged; audited by the table's audit trigger).
-- Every statement is safe to run twice. No drop statement, no row removal, no escaped code points.

-- ----------------------------------------------------------------------------
-- Helpers (no grants)
-- ----------------------------------------------------------------------------
-- the payer of a billing's charge: its live contact, and its live deal of the same customer (the draft order's rule); null
-- when neither exists (a payment belongs to a deal or a contact)
create or replace function app.recurring_charge_payer(p_org uuid, p_billing uuid) returns jsonb
language sql stable security definer
set search_path = ''
as $$
  select case when x.contact_id is null and x.deal_id is null then null
              else jsonb_build_object('contact_id', x.contact_id, 'deal_id', x.deal_id) end
    from (
      select (select c.id from public.contacts c
               where c.organization_id = p_org and c.id = b.contact_id and c.deleted_at is null) as contact_id,
             (select d.id from public.deals d
               where d.organization_id = p_org and d.id = b.deal_id and d.deleted_at is null
                 and d.contact_id is not distinct from b.contact_id
                 and (b.company_id is null or d.company_id = b.company_id)) as deal_id
        from public.recurring_billings b
       where b.organization_id = p_org and b.id = p_billing
    ) x
$$;
revoke all on function app.recurring_charge_payer(uuid, uuid) from public, anon, authenticated, service_role;

-- the last day of a card's expiry month
create or replace function app.recurring_card_last_day(p_year integer, p_month integer) returns date
language sql immutable
set search_path = ''
as $$
  select case when p_year is null or p_month is null then null
              else (make_date(p_year, p_month, 1) + interval '1 month')::date - 1 end
$$;
revoke all on function app.recurring_card_last_day(integer, integer) from public, anon, authenticated, service_role;

-- review 4: a worker asked for recurring.charge in the last day (the queue's own mark, app.job_kind_seen, stamped by
-- public.claim_jobs); else a charge or a page would only wait in the queue, so nothing is queued and the manual path runs
create or replace function app.recurring_charge_worker_asked() returns boolean
language sql stable security definer
set search_path = ''
as $$
  select exists (select 1 from app.job_kind_seen s
                  where s.kind = 'recurring.charge' and s.last_claimed_at > now() - interval '1 day')
$$;
revoke all on function app.recurring_charge_worker_asked() from public, anon, authenticated, service_role;

-- a billing is charged automatically now: the keys, the switch, a saved token that has not expired, a usable provider, a payer,
-- and a worker that takes the job (review 4)
create or replace function app.recurring_charge_auto_on(p_org uuid, p_billing uuid) returns boolean
language sql stable security definer
set search_path = ''
as $$
  select coalesce((
    select m.enabled
           and app.recurring_charge_keys_ok(p_org)
           and app.recurring_charge_provider_usable(t.provider)
           and t.provider = m.provider
           and app.recurring_card_last_day(m.card_exp_year, m.card_exp_month) >= app.recurring_today(p_org)
           and app.recurring_charge_payer(p_org, p_billing) is not null
           and app.recurring_charge_worker_asked()
      from public.recurring_charge_methods m
      join app.recurring_charge_tokens t on t.organization_id = m.organization_id and t.billing_id = m.billing_id
     where m.organization_id = p_org and m.billing_id = p_billing), false)
$$;
revoke all on function app.recurring_charge_auto_on(uuid, uuid) from public, anon, authenticated, service_role;

-- one `system` notice to the active owners and admins (never a customer's name)
create or replace function app.recurring_charge_notice(p_org uuid, p_title text, p_body text) returns void
language plpgsql volatile security definer
set search_path = ''
as $$
begin
  insert into public.notifications (organization_id, user_id, type, title, body)
  select m.organization_id, m.user_id, 'system', p_title, p_body
    from public.memberships m
   where m.organization_id = p_org and m.status = 'active' and m.role::text in ('owner', 'admin');
end;
$$;
revoke all on function app.recurring_charge_notice(uuid, text, text) from public, anon, authenticated, service_role;

-- a charge attempt of a cycle and its job (once per cycle and attempt); null when the cycle has nothing to charge or no token
create or replace function app.recurring_charge_open(p_org uuid, p_billing uuid, p_cycle uuid, p_attempt integer, p_run_on date,
                                                     p_run_at timestamptz) returns uuid
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_total bigint;
  v_provider text;
  v_id uuid;
begin
  select c.total_agorot into v_total from public.recurring_billing_cycles c
   where c.organization_id = p_org and c.id = p_cycle and c.billing_id = p_billing;
  select t.provider into v_provider from app.recurring_charge_tokens t where t.organization_id = p_org and t.billing_id = p_billing;
  if coalesce(v_total, 0) <= 0 or v_provider is null then
    return null;
  end if;
  insert into public.recurring_charges (organization_id, billing_id, cycle_id, attempt, amount_agorot, provider, run_on)
  values (p_org, p_billing, p_cycle, p_attempt, v_total, v_provider, p_run_on)
  on conflict (cycle_id, attempt) do nothing
  returning id into v_id;
  if v_id is null then
    return null;
  end if;
  update public.recurring_charges r
     set job_id = app.enqueue_job(p_org, 'recurring.charge', jsonb_build_object('charge_id', v_id), p_run_at)
   where r.id = v_id;
  return v_id;
end;
$$;
revoke all on function app.recurring_charge_open(uuid, uuid, uuid, integer, date, timestamptz) from public, anon, authenticated, service_role;

-- the live recurring.charge job, locked (null when the lease is not this job's live one)
create or replace function app.recurring_charge_live_job(p_job uuid, p_lease uuid) returns app.jobs
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_job app.jobs;
begin
  select * into v_job from app.jobs j where j.id = p_job for update;
  if v_job.id is null or v_job.kind <> 'recurring.charge' or v_job.status <> 'running' or v_job.lease_id is distinct from p_lease
     or v_job.locked_until is null or v_job.locked_until < now() or not app.job_payload_ok('recurring.charge', v_job.payload) then
    return null;
  end if;
  return v_job;
end;
$$;
revoke all on function app.recurring_charge_live_job(uuid, uuid) from public, anon, authenticated, service_role;

-- the charge of a live job, locked (the job row first)
create or replace function app.recurring_charge_job_row(p_job app.jobs) returns public.recurring_charges
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_charge public.recurring_charges;
begin
  select * into v_charge from public.recurring_charges r
   where r.organization_id = p_job.organization_id and r.id = (p_job.payload ->> 'charge_id')::uuid and r.job_id = p_job.id
   for update;
  return v_charge;
end;
$$;
revoke all on function app.recurring_charge_job_row(app.jobs) from public, anon, authenticated, service_role;

-- the setup request of a live job (a person's page), locked (the job row first)
create or replace function app.recurring_charge_job_setup(p_job app.jobs) returns app.recurring_charge_setups
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_setup app.recurring_charge_setups;
begin
  select * into v_setup from app.recurring_charge_setups s
   where s.organization_id = p_job.organization_id and s.id = (p_job.payload ->> 'setup_id')::uuid and s.job_id = p_job.id
   for update;
  return v_setup;
end;
$$;
revoke all on function app.recurring_charge_job_setup(app.jobs) from public, anon, authenticated, service_role;

-- the codes of a failure on OUR side (our key, our provider setting): never the customer's card, never counted as a decline
create or replace function app.recurring_charge_our_code(p_code text) returns boolean
language sql immutable
set search_path = ''
as $$ select coalesce(p_code in ('provider_changed', 'secret_key_missing', 'token_unreadable'), false) $$;
revoke all on function app.recurring_charge_our_code(text) from public, anon, authenticated, service_role;

-- a setup request's page answer from the worker: kept only on one of the provider's declared hosts; answers the kept page's
-- address (null = no page). The billing's method row shows the latest page.
create or replace function app.recurring_charge_page_keep(p_setup uuid, p_result jsonb) returns text
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_setup app.recurring_charge_setups;
  v_url text := p_result ->> 'hosted_url';
  v_ok boolean := jsonb_typeof(p_result -> 'ok') = 'boolean' and (p_result ->> 'ok')::boolean;
begin
  select * into v_setup from app.recurring_charge_setups s where s.id = p_setup for update;
  if v_setup.id is null or v_setup.status <> 'pending' then
    return null;
  end if;
  if v_ok and app.recurring_charge_page_ok(v_setup.provider, v_url) then
    update app.recurring_charge_setups s
       set status = 'page_ready', hosted_url = v_url, finished_at = now(),
           provider_page_id = substring(coalesce(p_result ->> 'provider_page_id', '') from '^[A-Za-z0-9_.:-]{1,128}$')
     where s.id = v_setup.id;
    update public.recurring_charge_methods m set page_status = 'ready', page_at = now()
     where m.organization_id = v_setup.organization_id and m.billing_id = v_setup.billing_id
       and m.page_status is distinct from 'saved';
    return v_url;
  end if;
  update app.recurring_charge_setups s
     set status = 'failed', finished_at = now(),
         error_code = case when v_ok then 'page_host'
                           else coalesce(substring(coalesce(p_result ->> 'code', '') from '^[A-Za-z0-9_.:-]{1,64}$'), 'provider_error') end
   where s.id = v_setup.id;
  update public.recurring_charge_methods m set page_status = 'failed', page_at = now()
   where m.organization_id = v_setup.organization_id and m.billing_id = v_setup.billing_id and m.page_status = 'pending';
  return null;
end;
$$;
revoke all on function app.recurring_charge_page_keep(uuid, jsonb) from public, anon, authenticated, service_role;

-- a task for the billing's rep (MNY-01's owner rule, app.recurring_billing_rep), on the billing's records
create or replace function app.recurring_charge_task(p_org uuid, p_billing uuid, p_title text, p_description text) returns uuid
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_b public.recurring_billings;
  v_task uuid;
begin
  select * into v_b from public.recurring_billings b where b.organization_id = p_org and b.id = p_billing;
  insert into public.tasks (organization_id, title, description, task_type, due_at, priority, owner_id, deal_id, contact_id, company_id)
  values (p_org, left(p_title, 300), left(p_description, 4000), 'todo', now(), 2, app.recurring_billing_rep(p_org, p_billing),
          (select dl.id from public.deals dl where dl.organization_id = p_org and dl.id = v_b.deal_id and dl.deleted_at is null),
          (select c.id from public.contacts c where c.organization_id = p_org and c.id = v_b.contact_id and c.deleted_at is null),
          (select co.id from public.companies co where co.organization_id = p_org and co.id = v_b.company_id and co.deleted_at is null))
  returning id into v_task;
  return v_task;
end;
$$;
revoke all on function app.recurring_charge_task(uuid, uuid, text, text) from public, anon, authenticated, service_role;

-- a charge ends without payment: failed (the provider declined it), unrecorded (it may have reached the provider) or
-- cancelled (it never reached the provider; the rep gets a task to collect the cycle by hand)
create or replace function app.recurring_charge_end(p_charge public.recurring_charges, p_status text, p_code text) returns void
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_name text;
begin
  update public.recurring_charges r
     set status = p_status, error_code = coalesce(substring(coalesce(p_code, '') from '^[A-Za-z0-9_.:-]{1,64}$'), 'provider_error'),
         finished_at = now()
   where r.id = p_charge.id and r.status = 'pending';
  if not found then
    return;
  end if;
  if p_status = 'unrecorded' then
    perform app.recurring_charge_notice(p_charge.organization_id, 'חיוב אוטומטי במצב לא ידוע',
      'חיוב אוטומטי של חיוב חוזר בסך ' || to_char(p_charge.amount_agorot / 100.0, 'FM999,999,990.00') || ' ש"ח אולי בוצע אצל ספק'
      || ' הסליקה ולא נרשם. הוא לא ינוסה שוב. בדקו אצל ספק הסליקה וסגרו אותו בדף החיוב החוזר: "חויב" או "לא חויב".');
  -- second review (fourth) 6: a cycle settled (paid, collected by hand, documented, skipped) needs no collecting by hand
  elsif p_status = 'cancelled' and not app.recurring_cycle_settled(p_charge.organization_id, p_charge.cycle_id)
        and (p_code in ('method_off', 'provider', 'no_payer', 'feature_off', 'no_token', 'job_refused',
                                               'job_stalled', 'job_missing') or app.recurring_charge_our_code(p_code)) then
    select b.name into v_name from public.recurring_billings b
     where b.organization_id = p_charge.organization_id and b.id = p_charge.billing_id;
    perform app.recurring_charge_task(p_charge.organization_id, p_charge.billing_id,
      'גבייה ידנית: ' || coalesce(v_name, 'חיוב חוזר'),
      'החיוב האוטומטי של המחזור לא בוצע (' || case p_code
        when 'method_off' then 'החיוב האוטומטי כבוי או שאין כרטיס שמור'
        when 'provider' then 'ספק הסליקה לא זמין'
        when 'no_payer' then 'אין איש קשר או עסקה לרשום עליהם את התשלום'
        when 'feature_off' then 'החבילה לא כוללת חיוב אוטומטי'
        when 'job_refused' then 'החיוב נעצר בתור'
        when 'job_stalled' then 'החיוב לא נשלח לספק הסליקה בזמן'
        when 'job_missing' then 'החיוב לא נשלח לספק הסליקה'
        when 'provider_changed' then 'ספק הסליקה הוחלף'
        else 'אין כרטיס שמור' end
      || '). לגבות מהלקוח ידנית, לרשום את התשלום ולהפיק את המסמך.');
  end if;
end;
$$;
revoke all on function app.recurring_charge_end(public.recurring_charges, text, text) from public, anon, authenticated, service_role;

-- ----------------------------------------------------------------------------
-- SUB-06: a paid charge. ONE confirmed credit payment on the billing's payer, the charge linked to it, the cycle's open
-- collection tasks closed, and, when the business set recurring_cycle_document, the cycle's document: a tax invoice-receipt
-- (a receipt for a business that charges no VAT) naming THIS payment (payment_ids, as LNK-04's payment_link_document), never a
-- proforma or a plain tax invoice after the payment (review 2; app.recurring_cycle_issue_document, part 3). The worker (no
-- session) asks for it at once; an owner's or admin's close (a session, which app.invoice_issue_open_server refuses) queues
-- it for the server-documents sweep (app.recurring_cycle_document_retries, run without a session; review 3). A session records
-- the payment as that person. Raises when the payment cannot be recorded (the caller decides what that means).
-- ----------------------------------------------------------------------------
create or replace function app.recurring_charge_paid(p_charge uuid, p_provider_payment_id text) returns uuid
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_c public.recurring_charges;
  v_cycle public.recurring_billing_cycles;
  v_payer jsonb;
  v_payment uuid;
  v_today date;
  v_rep uuid;
  v_doc text;
  v_out text;
  v_name text;
  v_amount text;
  v_task uuid;
  v_claims text;
  v_claim_sub text;
begin
  select * into v_c from public.recurring_charges r where r.id = p_charge for update;
  v_payer := app.recurring_charge_payer(v_c.organization_id, v_c.billing_id);
  if v_payer is null then
    raise exception 'the billing has no contact or deal to record the payment on' using errcode = 'P0001', hint = 'recurring_charge:no_payer';
  end if;
  v_today := app.recurring_today(v_c.organization_id);
  insert into public.payments (organization_id, deal_id, contact_id, amount_agorot, paid_on, method, installments, reference, note, status)
  values (v_c.organization_id, (v_payer ->> 'deal_id')::uuid, (v_payer ->> 'contact_id')::uuid, v_c.amount_agorot,
          coalesce(v_today, current_date), 'credit', 1, left(p_provider_payment_id, 100), 'חיוב אוטומטי של חיוב חוזר', 'confirmed')
  returning id into v_payment;
  update public.recurring_charges r
     set status = 'paid', payment_id = v_payment, provider_payment_id = coalesce(p_provider_payment_id, r.provider_payment_id),
         error_code = null, finished_at = coalesce(r.finished_at, now())
   where r.id = v_c.id;
  -- SUB-08: the cycle's collection task closes itself (delta review 6: the task rows locked in id order first)
  perform 1 from public.tasks t
   where t.organization_id = v_c.organization_id and t.status = 'open' and t.deleted_at is null
     and t.id in (select r.task_id from public.recurring_charges r
                   where r.organization_id = v_c.organization_id and r.cycle_id = v_c.cycle_id and r.task_id is not null
                  union
                  select c.task_id from public.recurring_billing_cycles c
                   where c.organization_id = v_c.organization_id and c.id = v_c.cycle_id and c.task_id is not null)
   order by t.id
     for update of t;
  update public.tasks t set status = 'done', outcome = 'נסגרה: החיוב האוטומטי עבר'
   where t.organization_id = v_c.organization_id and t.status = 'open' and t.deleted_at is null
     and t.id in (select r.task_id from public.recurring_charges r
                   where r.organization_id = v_c.organization_id and r.cycle_id = v_c.cycle_id and r.task_id is not null);
  -- review of 788: a cycle opened by hand (its task, maybe a draft order) is closed with its task; the draft order stays a draft
  select * into v_cycle from public.recurring_billing_cycles c where c.organization_id = v_c.organization_id and c.id = v_c.cycle_id;
  if v_cycle.task_id is not null then
    update public.tasks t
       set status = 'done',
           outcome = 'נגבה בחיוב האוטומטי' || case when v_cycle.order_id is not null
                                                  then ' · ההזמנה בטיוטה נשארה; אין צורך לגבות' else '' end
     where t.organization_id = v_c.organization_id and t.id = v_cycle.task_id and t.status = 'open' and t.deleted_at is null;
  end if;
  -- SUB-06: the cycle's document after the payment (SUB-02's server request; never raises but for a deadlock or the like).
  -- Delta review 2: money was received, so its outcome is never dropped: a request opened, a wait the sweep keeps (with the
  -- cycle's task, which the sweep rewrites if it ends without a document), or, when no document will be made (the setting
  -- is none, refused, off), a task for the rep to issue the receipt and a notice to the owners and admins.
  v_rep := app.recurring_billing_rep(v_c.organization_id, v_c.billing_id);
  select s.recurring_cycle_document into v_doc from public.org_document_settings s where s.organization_id = v_c.organization_id;
  perform set_config('app.recurring_document_refusal', '', true);
  if coalesce(v_doc, 'none') = 'none' then
    v_out := 'none';
  elsif auth.uid() is null then
    v_out := app.recurring_cycle_issue_document(v_c.organization_id, v_c.cycle_id, v_rep);
  else
    -- a person's close (a session, which app.invoice_issue_open_server refuses): the server-documents sweep asks for it
    v_out := 'queued';
  end if;
  select * into v_cycle from public.recurring_billing_cycles c where c.organization_id = v_c.organization_id and c.id = v_c.cycle_id;
  select b.name into v_name from public.recurring_billings b where b.organization_id = v_c.organization_id and b.id = v_c.billing_id;
  v_amount := to_char(v_c.amount_agorot / 100.0, 'FM999,999,990.00') || ' ש"ח';
  if v_out in ('queued', 'waiting', 'unavailable') then
    insert into app.recurring_cycle_document_retries (organization_id, cycle_id, billing_id, rep_id, next_at)
    values (v_c.organization_id, v_c.cycle_id, v_c.billing_id, v_rep,
            case when v_out = 'queued' then now() else now() + interval '15 minutes' end)
    on conflict (organization_id, cycle_id) do update
       set next_at = least(app.recurring_cycle_document_retries.next_at, excluded.next_at), done_at = null, outcome = null,
           tries = case when app.recurring_cycle_document_retries.done_at is null then app.recurring_cycle_document_retries.tries else 0 end,
           rep_id = excluded.rep_id;
  end if;
  if v_out in ('requested', 'queued', 'waiting', 'unavailable') then
    -- delta review 2 (second): the cycle's task whenever a request is opened or waits, its description EXACTLY 021391's
    -- "requested" text, so 021424's trigger (a failed server request) and 021392's sweep rewrite it to the manual text; the
    -- automatic charge is named in the title only
    if v_cycle.task_id is null
       or not exists (select 1 from public.tasks t where t.organization_id = v_c.organization_id and t.id = v_cycle.task_id
                        and t.status = 'open' and t.deleted_at is null) then
      v_task := app.recurring_charge_task(v_c.organization_id, v_c.billing_id,
        'חיוב חוזר: ' || coalesce(v_name, 'חיוב חוזר') || ' · מחזור ' || to_char(v_cycle.cycle_on, 'DD/MM/YYYY')
        || ' · החיוב האוטומטי עבר (' || v_amount || ')',
        'המסמך למחזור יופק דרך ספק החשבוניות. כשהמסמך יופק הוא יירשם במסמכים וישויך למחזור מעצמו. אם נוצרה טיוטת הזמנה, לבדוק ולאשר אותה.');
      -- a server write of the cycle (app.recurring_billing_cycles_check): a person's close sets the session's claims aside
      -- around this one update, and puts them back
      v_claims := current_setting('request.jwt.claims', true);
      v_claim_sub := current_setting('request.jwt.claim.sub', true);
      perform set_config('request.jwt.claims', '', true);
      perform set_config('request.jwt.claim.sub', '', true);
      update public.recurring_billing_cycles c set task_id = v_task
       where c.organization_id = v_c.organization_id and c.id = v_c.cycle_id;
      perform set_config('request.jwt.claims', coalesce(v_claims, ''), true);
      perform set_config('request.jwt.claim.sub', coalesce(v_claim_sub, ''), true);
    end if;
  elsif v_out in ('none', 'not_made', 'off')
        and v_cycle.status is distinct from 'documented' and v_cycle.accounting_document_id is null then
    perform app.recurring_charge_task(v_c.organization_id, v_c.billing_id,
      'להפיק קבלה / חשבונית מס קבלה לתשלום של ' || v_amount,
      'החיוב האוטומטי של ' || coalesce(v_name, 'חיוב חוזר') || ' עבר ונרשם תשלום של ' || v_amount || ', ולא הופק עבורו מסמך'
      || case when v_out = 'none' then ' (העסק לא הגדיר הפקת מסמכים למחזורים)'
              when current_setting('app.recurring_document_refusal', true) = 'amount_mismatch'
                then ' (סכום החיוב לא תאם את סכומי המחזור)'
              when current_setting('app.recurring_document_refusal', true) = 'vat_unknown'
                then ' (מצב המע"מ של העסק לא מוגדר בהגדרות המסמכים)'
              else ' דרך ספק החשבוניות' end
      || '. להפיק קבלה או חשבונית מס קבלה, לרשום אותה במסמכים ולשייך אותה למחזור בדף החיוב החוזר.');
    perform app.recurring_charge_notice(v_c.organization_id, 'לא הופק מסמך לתשלום של חיוב אוטומטי',
      'התקבל תשלום של ' || v_amount || ' בחיוב אוטומטי של חיוב חוזר, ולא הופק עבורו מסמך. לנציג נוצרה משימה להפיק קבלה או'
      || ' חשבונית מס קבלה.');
  end if;
  perform set_config('app.recurring_document_refusal', '', true);
  return v_payment;
end;
$$;
revoke all on function app.recurring_charge_paid(uuid, text) from public, anon, authenticated, service_role;

-- ----------------------------------------------------------------------------
-- Review 1: a cycle is settled when it no longer waits ('due'), when one of its charges was paid, when a payment recorder
-- stopped its tries after collecting by hand (app.recurring_cycle_stops), or when a recorded or confirmed payment is on the
-- cycle's draft order. A settled cycle is never charged or tried again.
-- ----------------------------------------------------------------------------
create or replace function app.recurring_cycle_settled(p_org uuid, p_cycle uuid) returns boolean
language sql stable security definer
set search_path = ''
as $$
  select coalesce((
    select c.status <> 'due'
           or exists (select 1 from public.recurring_charges r
                       where r.organization_id = c.organization_id and r.cycle_id = c.id
                         -- third review 3: the provider said a charge of the cycle went through (a hand close as not
                         -- charged notwithstanding): never charged again
                         and (r.status = 'paid' or r.provider_reported = 'charged'))
           or exists (select 1 from app.recurring_cycle_stops x where x.organization_id = c.organization_id and x.cycle_id = c.id)
           or (c.order_id is not null
               and exists (select 1 from public.payments p
                            where p.organization_id = c.organization_id and p.order_id = c.order_id
                              and p.status in ('recorded', 'confirmed')))
      from public.recurring_billing_cycles c where c.organization_id = p_org and c.id = p_cycle), true)
$$;
revoke all on function app.recurring_cycle_settled(uuid, uuid) from public, anon, authenticated, service_role;

-- ----------------------------------------------------------------------------
-- Delta review (second) 1 and 8: why a cycle is settled, for a charge about to be recorded on it (the charge itself not
-- counted): 'paid' (another charge of the cycle paid, or a recorded or confirmed payment on its draft order: money already
-- came), 'stopped' (collected by hand, app.recurring_cycle_stops), 'documented', 'skipped', 'billing_ended' (else); null =
-- not settled
-- ----------------------------------------------------------------------------
create or replace function app.recurring_cycle_settled_reason(p_org uuid, p_cycle uuid, p_charge uuid) returns text
language sql stable security definer
set search_path = ''
as $$
  select case
    when app.recurring_cycle_settled(p_org, p_cycle) then
      case
        when exists (select 1 from public.recurring_charges r
                      where r.organization_id = c.organization_id and r.cycle_id = c.id
                        and (r.status = 'paid' or r.provider_reported = 'charged')
                        and r.id is distinct from p_charge)
             or (c.order_id is not null
                 and exists (select 1 from public.payments p
                              where p.organization_id = c.organization_id and p.order_id = c.order_id
                                and p.status in ('recorded', 'confirmed'))) then 'paid'
        when exists (select 1 from app.recurring_cycle_stops x where x.organization_id = c.organization_id and x.cycle_id = c.id) then 'stopped'
        when c.status = 'documented' then 'documented'
        when c.status = 'skipped' then 'skipped'
        else 'billing_ended' end
    -- third review 2: a billing no longer active (paused, failed, cancelled, ended) is told too
    when (select b.status from public.recurring_billings b
           where b.organization_id = c.organization_id and b.id = c.billing_id) is distinct from 'active' then 'billing_ended'
  end
    from public.recurring_billing_cycles c where c.organization_id = p_org and c.id = p_cycle
$$;
revoke all on function app.recurring_cycle_settled_reason(uuid, uuid, uuid) from public, anon, authenticated, service_role;

-- a charge recorded as paid on a cycle that was already settled: one notice to the owners and admins and one task for the rep,
-- worded by the reason; "charged twice" only when money for the cycle really came already
create or replace function app.recurring_charge_settled_notice(p_charge uuid, p_reason text) returns void
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_c public.recurring_charges;
  v_amount text;
  v_name text;
  v_why text;
begin
  select * into v_c from public.recurring_charges r where r.id = p_charge;
  if v_c.id is null or p_reason is null then
    return;
  end if;
  v_amount := to_char(v_c.amount_agorot / 100.0, 'FM999,999,990.00') || ' ש"ח';
  select b.name into v_name from public.recurring_billings b where b.organization_id = v_c.organization_id and b.id = v_c.billing_id;
  v_why := case p_reason
    when 'paid' then 'המחזור כבר שולם. הלקוח חויב פעמיים, יש לשקול החזר.'
    when 'stopped' then 'המחזור סומן "נגבה ידנית". אם הלקוח כבר שילם בדרך אחרת, הוא שילם פעמיים ויש לשקול החזר.'
    when 'documented' then 'למחזור כבר נרשם מסמך. אם הלקוח כבר שילם עליו בנפרד, הוא שילם פעמיים ויש לשקול החזר.'
    when 'skipped' then 'המחזור סומן כמחזור שמדלגים עליו, והלקוח חויב בכל זאת. יש לשקול החזר או לשייך את התשלום.'
    else 'החיוב החוזר כבר לא פעיל, והלקוח חויב בכל זאת. יש לשקול החזר או לשייך את התשלום.' end;
  perform app.recurring_charge_notice(v_c.organization_id,
    case when p_reason = 'paid' then 'הלקוח חויב פעמיים' else 'חיוב אוטומטי במחזור שכבר טופל' end,
    'חיוב אוטומטי של ' || v_amount || ' נרשם כתשלום. ' || v_why || ' לנציג נוצרה משימה לבדוק.');
  perform app.recurring_charge_task(v_c.organization_id, v_c.billing_id,
    'בדיקת חיוב כפול: ' || coalesce(v_name, 'חיוב חוזר'),
    'חיוב אוטומטי של ' || v_amount || ' נרשם כתשלום. ' || v_why
    || ' לבדוק מול הלקוח ומול ספק הסליקה, ואם צריך לבצע החזר מדף התשלום.');
end;
$$;
revoke all on function app.recurring_charge_settled_notice(uuid, text) from public, anon, authenticated, service_role;

-- ----------------------------------------------------------------------------
-- SUB-08: a failed charge (the provider declined it, or an owner closed an unrecorded one as not charged). Once per charge.
-- The tries: the cycle's charge, then days 1, 3 and 7 after the FIRST failure (the business's days; review 8: after an owner's
-- "not charged" close, from the day of the close), each at 09:00 and only while the billing is active, charged automatically
-- and the cycle not settled (review 1). The first failure tells the owners and admins and makes the rep's collection task
-- (with the provider's page to update the card, when one was made, and the line to stop the tries before collecting by
-- hand); a try that is not opened although tries were left (automatic charge off, the card expired, no worker) tells the
-- owners and admins that the tries stopped (review 8); the failure of the day-7 try marks the billing failed (SUB-04's status)
-- and tells the owners and admins. A settled cycle ends here, without a notice or a task.
-- ----------------------------------------------------------------------------
create or replace function app.recurring_retry_days() returns integer[]
language sql immutable
set search_path = ''
as $$ select array[1, 3, 7] $$;
revoke all on function app.recurring_retry_days() from public, anon, authenticated, service_role;

create or replace function app.recurring_charge_failure(p_charge uuid, p_url text, p_from date default null) returns void
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_c public.recurring_charges;
  v_b public.recurring_billings;
  v_zone text;
  v_first date;
  v_on date;
  v_task uuid;
  v_amount text;
  -- review 6 (delta): whether the next try was really opened; the notices and the task are worded by it
  v_retry boolean := false;
begin
  select * into v_c from public.recurring_charges r where r.id = p_charge for update;
  if v_c.id is null or v_c.status <> 'failed' or v_c.failure_handled_at is not null then
    return;
  end if;
  update public.recurring_charges r set failure_handled_at = now() where r.id = v_c.id;
  -- review 1: collected by hand or paid otherwise: no further try, no notice, no task
  if app.recurring_cycle_settled(v_c.organization_id, v_c.cycle_id) then
    return;
  end if;
  select * into v_b from public.recurring_billings b where b.organization_id = v_c.organization_id and b.id = v_c.billing_id;
  v_zone := app.intake_zone((select o.timezone from public.organizations o where o.id = v_c.organization_id));
  if p_from is not null then
    v_first := p_from;
  else
    select (r.finished_at at time zone v_zone)::date into v_first from public.recurring_charges r
     where r.organization_id = v_c.organization_id and r.cycle_id = v_c.cycle_id and r.attempt = 1;
  end if;
  v_first := coalesce(v_first, app.recurring_today(v_c.organization_id));
  v_amount := to_char(v_c.amount_agorot / 100.0, 'FM999,999,990.00') || ' ש"ח';

  if v_c.attempt < 4 then
    -- fifth review 3: the cycle locked (as a saved card's path does) before its next try is judged; a next try that already
    -- waits (a card saved on the customer's page opened it) is the retry
    perform 1 from public.recurring_billing_cycles c where c.organization_id = v_c.organization_id and c.id = v_c.cycle_id
      for no key update;
    if exists (select 1 from public.recurring_charges r
                where r.organization_id = v_c.organization_id and r.cycle_id = v_c.cycle_id
                  and r.attempt = v_c.attempt + 1 and r.status = 'pending') then
      v_retry := true;
    elsif v_b.status = 'active' and app.recurring_charge_auto_on(v_c.organization_id, v_c.billing_id) then
      v_on := v_first + (app.recurring_retry_days())[v_c.attempt];
      v_retry := app.recurring_charge_open(v_c.organization_id, v_c.billing_id, v_c.cycle_id, v_c.attempt + 1, v_on,
                                           greatest(now(), (v_on + time '09:00') at time zone v_zone)) is not null;
    end if;
    if v_retry and v_c.attempt = 1 then
      perform app.recurring_charge_notice(v_c.organization_id, 'חיוב אוטומטי נכשל',
        'חיוב של ' || v_amount || ' בכרטיס השמור של חיוב חוזר לא עבר. ננסה שוב אחרי יום, 3 ימים ו-7 ימים.'
        || ' לנציג נוצרה משימת גבייה.');
    elsif not v_retry then
      perform app.recurring_charge_notice(v_c.organization_id, 'החיוב האוטומטי לא ינוסה שוב',
        'חיוב של ' || v_amount || ' בכרטיס השמור של חיוב חוזר לא עבר, והחיוב לא ינוסה שוב (החיוב האוטומטי כבוי, הכרטיס פג'
        || ' או שאין כרגע שירות שמחייב). יש לגבות את המחזור ידנית.'
        || case when v_c.attempt = 1 then ' לנציג נוצרה משימת גבייה.' else '' end);
    end if;
  else
    -- the last try failed: the billing is failed (its history says so through SUB-04's own trigger)
    perform set_config('app.recurring_billing_server', v_c.organization_id::text, true);
    update public.recurring_billings b set status = 'failed', make_up_until = null
     where b.organization_id = v_c.organization_id and b.id = v_c.billing_id and b.status = 'active';
    perform set_config('app.recurring_billing_server', '', true);
    perform app.recurring_charge_notice(v_c.organization_id, 'חיוב אוטומטי נכשל סופית',
      'גם הניסיון האחרון לחייב ' || v_amount || ' בכרטיס השמור נכשל, והחיוב החוזר סומן "נכשל". המשימה לנציג נשארת פתוחה.'
      || ' אחרי עדכון אמצעי התשלום אפשר לחדש את החיוב החוזר בדף שלו.');
  end if;

  if v_c.attempt = 1 then
    -- review 7 (delta): the customer's page is never written into the task (tasks are audited and read by every reader of
    -- the record); it stays on the billing's page, for payment recorders only (public.recurring_charge_page_link)
    v_task := app.recurring_charge_task(v_c.organization_id, v_c.billing_id,
      'גבייה: החיוב האוטומטי נכשל · ' || coalesce(v_b.name, 'חיוב חוזר'),
      'החיוב של ' || v_amount || ' בכרטיס השמור לא עבר. '
      || case when v_retry
           then 'ננסה לחייב שוב אחרי יום, 3 ימים ו-7 ימים; אם גם הניסיון האחרון ייכשל, החיוב החוזר יסומן "נכשל".'
                || E'\n\nגובים מהלקוח בדרך אחרת? לפני הגבייה לחצו בדף החיוב החוזר על "נגבה ידנית, לעצור ניסיונות", כדי שהכרטיס לא יחויב שוב.'
           else 'החיוב לא ינוסה שוב אוטומטית. יש לגבות מהלקוח ידנית, לרשום את התשלום ולהפיק את המסמך.' end
      || case when p_url is not null
           then E'\n\nקישור לעדכון אמצעי התשלום (דף מאובטח של ספק הסליקה) נמצא בדף החיוב החוזר, עם כפתור לשליחה ללקוח.'
           else E'\n\nלעדכון אמצעי התשלום: בדף החיוב החוזר, "שליחת דף תשלום ללקוח".' end);
    update public.recurring_charges r set task_id = v_task where r.id = v_c.id;
  end if;
end;
$$;
revoke all on function app.recurring_charge_failure(uuid, text, date) from public, anon, authenticated, service_role;

-- SUB-08: the provider's page for the customer after a declined charge: a server setup request (one per charge); answers the
-- worker's page work, or null when no page can be made now (the failure is then handled without one)
create or replace function app.recurring_charge_page_open(p_charge public.recurring_charges) returns jsonb
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_setup uuid;
begin
  if not (app.recurring_charge_keys_ok(p_charge.organization_id) and app.recurring_charge_provider_usable(p_charge.provider)
          and app.org_writable(p_charge.organization_id)) then
    return null;
  end if;
  insert into app.recurring_charge_setups (organization_id, billing_id, charge_id, provider)
  values (p_charge.organization_id, p_charge.billing_id, p_charge.id, p_charge.provider)
  on conflict (charge_id) where charge_id is not null do nothing;
  select s.id into v_setup from app.recurring_charge_setups s where s.charge_id = p_charge.id and s.status = 'pending';
  if v_setup is null then
    return null;
  end if;
  return jsonb_build_object('mode', 'page', 'charge_id', p_charge.id, 'setup_id', v_setup, 'provider', p_charge.provider,
                            'organization_id', p_charge.organization_id, 'title', 'עדכון אמצעי תשלום לחיוב חוזר');
end;
$$;
revoke all on function app.recurring_charge_page_open(public.recurring_charges) from public, anon, authenticated, service_role;

-- a hosted page is kept only on one of the provider's declared hosts
create or replace function app.recurring_charge_page_ok(p_provider text, p_url text) returns boolean
language sql immutable
set search_path = ''
as $$
  select coalesce(p_url is not null and char_length(p_url) <= 2000
                  and substring(p_url from '^https://([a-z0-9.-]+)(?:[/?#]|$)') = any (app.recurring_charge_page_hosts(p_provider)), false)
$$;
revoke all on function app.recurring_charge_page_ok(text, text) from public, anon, authenticated, service_role;

-- ----------------------------------------------------------------------------
-- The worker's claim (service_role, the job's live lease only)
-- ----------------------------------------------------------------------------
create or replace function public.recurring_charge_claim(p_job uuid, p_lease uuid) returns jsonb
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_c public.recurring_charges;
  v_b public.recurring_billings;
  v_m public.recurring_charge_methods;
  v_t app.recurring_charge_tokens;
  v_attempts integer;
  v_code text;
  v_page jsonb;
  v_job app.jobs;
  v_setup app.recurring_charge_setups;
begin
  v_job := app.recurring_charge_live_job(p_job, p_lease);
  if v_job.id is null then
    return jsonb_build_object('refused', 'stale');
  end if;
  v_attempts := coalesce(v_job.attempts, 0);
  -- SUB-07: a person's hosted card page
  if v_job.payload ? 'setup_id' then
    v_setup := app.recurring_charge_job_setup(v_job);
    if v_setup.id is null then
      return jsonb_build_object('refused', 'invalid');
    end if;
    if v_setup.status <> 'pending' then
      return jsonb_build_object('refused', 'finished');
    end if;
    select * into v_b from public.recurring_billings b where b.organization_id = v_setup.organization_id and b.id = v_setup.billing_id;
    v_code := case
      when v_setup.created_at < now() - interval '1 day' then 'expired'
      when v_b.status is null or v_b.status = 'cancelled' then 'billing_inactive'
      when not app.org_writable(v_setup.organization_id) then 'closed'
      when not app.recurring_charge_keys_ok(v_setup.organization_id) then 'feature_off'
      when not app.recurring_charge_provider_usable(v_setup.provider) then 'provider'
    end;
    if v_code is not null then
      perform app.recurring_charge_page_keep(v_setup.id, jsonb_build_object('ok', false, 'code', v_code));
      return jsonb_build_object('refused', v_code);
    end if;
    return jsonb_build_object('mode', 'page', 'charge_id', null, 'setup_id', v_setup.id, 'provider', v_setup.provider,
                              'organization_id', v_setup.organization_id, 'title', 'שמירת אמצעי תשלום לחיוב חוזר');
  end if;
  v_c := app.recurring_charge_job_row(v_job);
  if v_c.id is null then
    return jsonb_build_object('refused', 'invalid');
  end if;
  -- an earlier lease recorded the decline and ended before the customer's page was made: make it now
  if v_c.status = 'failed' and v_c.failure_handled_at is null then
    v_page := app.recurring_charge_page_open(v_c);
    if v_page is null then
      perform app.recurring_charge_failure(v_c.id, null);
      return jsonb_build_object('refused', 'finished');
    end if;
    return v_page;
  end if;
  if v_c.status <> 'pending' then
    return jsonb_build_object('refused', 'finished');
  end if;
  -- review 1: a cycle paid or collected by hand meanwhile is never charged; nothing reached the provider on this try (an earlier
  -- try of the SAME charge may have: then it stays for an owner to check)
  if app.recurring_cycle_settled(v_c.organization_id, v_c.cycle_id) then
    perform app.recurring_charge_end(v_c, case when v_attempts > 1 then 'unrecorded' else 'cancelled' end, 'cycle_settled');
    return jsonb_build_object('refused', 'cycle_settled');
  end if;

  select * into v_b from public.recurring_billings b where b.organization_id = v_c.organization_id and b.id = v_c.billing_id;
  select * into v_m from public.recurring_charge_methods m where m.organization_id = v_c.organization_id and m.billing_id = v_c.billing_id;
  select * into v_t from app.recurring_charge_tokens t where t.organization_id = v_c.organization_id and t.billing_id = v_c.billing_id;
  v_code := case
    when v_b.status is distinct from 'active' then 'billing_inactive'
    when not app.org_writable(v_c.organization_id) then 'closed'
    when not app.recurring_charge_keys_ok(v_c.organization_id) then 'feature_off'
    when v_m.id is null or not v_m.enabled then 'method_off'
    when v_t.billing_id is null then 'no_token'
    when not app.recurring_charge_provider_usable(v_t.provider) or v_t.provider <> v_c.provider then 'provider'
    when app.recurring_charge_payer(v_c.organization_id, v_c.billing_id) is null then 'no_payer'
  end;
  if v_code is not null then
    -- the first try cannot have reached the provider; a later one may have
    perform app.recurring_charge_end(v_c, case when v_attempts > 1 then 'unrecorded' else 'cancelled' end, v_code);
    return jsonb_build_object('refused', v_code);
  end if;
  return jsonb_build_object('mode', 'charge', 'charge_id', v_c.id, 'provider', v_c.provider,
                            'token_ciphertext', v_t.token_ciphertext, 'token_ref', v_t.token_ref,
                            'amount_agorot', v_c.amount_agorot, 'currency', v_c.currency,
                            'reference', 'recurring:' || v_c.id::text);
end;
$$;
revoke all on function public.recurring_charge_claim(uuid, uuid) from public, anon, authenticated;
grant execute on function public.recurring_charge_claim(uuid, uuid) to service_role;

-- ----------------------------------------------------------------------------
-- The worker's record (service_role, the job's live lease only)
-- ----------------------------------------------------------------------------
-- p_result: {mode: 'charge', ok: true, provider_payment_id} | {mode: 'charge', ok: false, code, final}
--         | {mode: 'page', setup_id, ok: true, provider_page_id, hosted_url} | {mode: 'page', setup_id, ok: false, code}.
-- Answers {status}: pending = the queue tries again; page = the charge was declined and the customer's page is the next step
-- (with the page's work); paid | failed | unrecorded | cancelled | stale otherwise.
create or replace function public.recurring_charge_record(p_job uuid, p_lease uuid, p_result jsonb) returns jsonb
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_c public.recurring_charges;
  v_attempts integer;
  v_ok boolean;
  v_final boolean;
  v_code text;
  v_ref text;
  v_state text;
  v_page jsonb;
  v_setup app.recurring_charge_setups;
  v_url text;
  v_job app.jobs;
  v_setup_id uuid;
  v_settled text;
  v_other record;
  v_other_status text;
  v_other_attempts integer;
  v_oc public.recurring_charges;
begin
  v_job := app.recurring_charge_live_job(p_job, p_lease);
  if v_job.id is null then
    return jsonb_build_object('status', 'stale');
  end if;
  if p_result is null or jsonb_typeof(p_result) <> 'object' or jsonb_typeof(p_result -> 'ok') is distinct from 'boolean'
     or coalesce(p_result ->> 'mode', '') not in ('charge', 'page') then
    raise exception 'the provider''s answer is ok or a failure' using errcode = '22023';
  end if;
  v_attempts := coalesce(v_job.attempts, 0);
  v_ok := (p_result ->> 'ok')::boolean;
  v_final := jsonb_typeof(p_result -> 'final') = 'boolean' and (p_result ->> 'final')::boolean;
  v_code := coalesce(substring(coalesce(p_result ->> 'code', '') from '^[A-Za-z0-9_.:-]{1,64}$'), 'provider_error');

  -- SUB-07: a person's hosted card page
  if v_job.payload ? 'setup_id' then
    v_setup := app.recurring_charge_job_setup(v_job);
    if v_setup.id is null or p_result ->> 'mode' <> 'page' then
      return jsonb_build_object('status', 'stale');
    end if;
    if v_setup.status <> 'pending' then
      return jsonb_build_object('status', v_setup.status);
    end if;
    if not v_ok and not v_final and v_attempts < app.job_max_attempts() then
      update app.recurring_charge_setups s set error_code = v_code where s.id = v_setup.id;
      return jsonb_build_object('status', 'pending', 'code', v_code);
    end if;
    v_url := app.recurring_charge_page_keep(v_setup.id, p_result);
    return jsonb_build_object('status', case when v_url is null then 'failed' else 'page_ready' end);
  end if;
  v_c := app.recurring_charge_job_row(v_job);
  if v_c.id is null then
    return jsonb_build_object('status', 'stale');
  end if;

  -- SUB-08: the customer's page after a decline, then the failure's handling
  if p_result ->> 'mode' = 'page' then
    if v_c.status <> 'failed' or v_c.failure_handled_at is not null then
      return jsonb_build_object('status', v_c.status);
    end if;
    select s.id into v_setup_id from app.recurring_charge_setups s
     where s.charge_id = v_c.id and s.id::text = coalesce(p_result ->> 'setup_id', '');
    v_url := case when v_setup_id is not null then app.recurring_charge_page_keep(v_setup_id, p_result) end;
    perform app.recurring_charge_failure(v_c.id, v_url);
    return jsonb_build_object('status', 'failed');
  end if;

  -- charge
  if v_c.status <> 'pending' then
    -- delta review 1: the provider charged a charge that is no longer waiting (its cycle was stopped, cancelled or ended
    -- meanwhile): the money is never dropped. The provider's id is kept, the charge ends unrecorded (charged_after_stop) and
    -- the owners and admins are told once; they check and close it by hand (public.recurring_charge_close).
    if v_ok and v_c.status <> 'paid' then
      v_ref := substring(coalesce(p_result ->> 'provider_payment_id', '') from '^[A-Za-z0-9_.:-]{1,128}$');
      -- delta review (second) 5: a charge a person already closed (as not charged) keeps its status; the provider's word is
      -- noted and the owners and admins are told once that the customer may have been charged twice
      if v_c.closed_at is not null then
        update public.recurring_charges r
           set provider_reported = 'charged', provider_payment_id = coalesce(r.provider_payment_id, v_ref)
         where r.id = v_c.id and r.provider_reported is distinct from 'charged';
        if found then
          -- third review 3: the cycle's other tries that wait (their jobs not running) are cancelled; one a worker holds
          -- now is left to its own claim, which finds the cycle settled
          for v_other in
            select r.id, r.job_id from public.recurring_charges r
             where r.organization_id = v_c.organization_id and r.cycle_id = v_c.cycle_id and r.status = 'pending'
               and r.id <> v_c.id
             order by r.attempt
          loop
            select j.status, j.attempts into v_other_status, v_other_attempts from app.jobs j
             where j.id = v_other.job_id for update skip locked;
            if not found then
              -- a job a worker holds now is left to its own claim; a job that is gone (or never named): never tried
              if v_other.job_id is not null and exists (select 1 from app.jobs j where j.id = v_other.job_id) then
                continue;
              end if;
              -- a named job that is gone may have tried (unrecorded); never a job named: never tried (cancelled)
              v_other_status := null;
              v_other_attempts := case when v_other.job_id is null then 0 else 1 end;
            end if;
            if v_other_status is distinct from 'running' then
              select * into v_oc from public.recurring_charges r where r.id = v_other.id for update;
              perform app.recurring_charge_end(v_oc, case when coalesce(v_other_attempts, 0) > 0 then 'unrecorded' else 'cancelled' end,
                                               'charged_after_close');
            end if;
          end loop;
          perform app.recurring_charge_notice(v_c.organization_id, 'ייתכן שהלקוח חויב פעמיים',
            'ספק הסליקה דיווח שחיוב אוטומטי של ' || to_char(v_c.amount_agorot / 100.0, 'FM999,999,990.00') || ' ש"ח, שנסגר'
            || ' כ"לא חויב", עבר בפועל. ייתכן שהלקוח חויב פעמיים. בדקו אצל ספק הסליקה ושקלו החזר.');
        end if;
        return jsonb_build_object('status', v_c.status, 'code', 'charged_after_close');
      end if;
      update public.recurring_charges r
         set status = 'unrecorded', error_code = 'charged_after_stop', provider_reported = 'charged',
             provider_payment_id = coalesce(r.provider_payment_id, v_ref), finished_at = coalesce(r.finished_at, now())
       where r.id = v_c.id and r.error_code is distinct from 'charged_after_stop';
      if found then
        perform app.recurring_charge_notice(v_c.organization_id, 'חיוב אוטומטי עבר אחרי שנעצר',
          'חיוב של ' || to_char(v_c.amount_agorot / 100.0, 'FM999,999,990.00') || ' ש"ח בכרטיס השמור של חיוב חוזר עבר אצל ספק'
          || ' הסליקה אחרי שהחיוב נעצר, ולא נרשם. ייתכן שהלקוח חויב פעמיים. בדקו אצל ספק הסליקה וסגרו אותו בדף החיוב החוזר:'
          || ' "חויב" או "לא חויב".');
      end if;
      return jsonb_build_object('status', 'unrecorded', 'code', 'charged_after_stop');
    end if;
    return jsonb_build_object('status', v_c.status);
  end if;
  if not v_ok then
    if v_final then
      -- after an earlier try, a refusal now does not prove the earlier try charged nothing
      if v_attempts > 1 then
        perform app.recurring_charge_end(v_c, 'unrecorded', v_code);
        return jsonb_build_object('status', 'unrecorded', 'code', v_code);
      end if;
      -- our side (our key, our provider): nothing reached the provider; never the customer's decline
      if app.recurring_charge_our_code(v_code) then
        perform app.recurring_charge_end(v_c, 'cancelled', v_code);
        return jsonb_build_object('status', 'cancelled', 'code', v_code);
      end if;
      perform app.recurring_charge_end(v_c, 'failed', v_code);
      select * into v_c from public.recurring_charges r where r.id = v_c.id;
      v_page := app.recurring_charge_page_open(v_c);
      if v_page is null then
        perform app.recurring_charge_failure(v_c.id, null);
        return jsonb_build_object('status', 'failed', 'code', v_code);
      end if;
      return jsonb_build_object('status', 'page', 'page', v_page);
    end if;
    if v_attempts >= app.job_max_attempts() then
      perform app.recurring_charge_end(v_c, 'unrecorded', 'retries_spent');
      return jsonb_build_object('status', 'unrecorded', 'code', 'retries_spent');
    end if;
    update public.recurring_charges r set error_code = v_code where r.id = v_c.id;
    return jsonb_build_object('status', 'pending', 'code', v_code);
  end if;
  v_ref := p_result ->> 'provider_payment_id';
  if v_ref is null or v_ref !~ '^[A-Za-z0-9_.:-]{1,128}$' then
    raise exception 'the provider''s answer names its payment' using errcode = '22023';
  end if;
  -- delta review (second) 1: judged BEFORE the payment (this charge not counted): a cycle already settled is still recorded
  -- (the money came), and the owners and admins are told with the rep's task, whatever the cycle's document
  v_settled := app.recurring_cycle_settled_reason(v_c.organization_id, v_c.cycle_id, v_c.id);
  begin
    perform app.recurring_charge_paid(v_c.id, v_ref);
    perform app.recurring_charge_settled_notice(v_c.id, v_settled);
  exception when others then
    get stacked diagnostics v_state = returned_sqlstate;
    if v_state in ('40P01', '40001', '55P03') then
      raise;
    end if;
    -- the provider charged and the database could not record it: kept with the provider's id, told, closed by hand
    update public.recurring_charges r set provider_payment_id = v_ref where r.id = v_c.id;
    perform app.recurring_charge_end(v_c, 'unrecorded', 'not_applied');
    return jsonb_build_object('status', 'unrecorded', 'code', 'not_applied');
  end;
  return jsonb_build_object('status', 'paid');
end;
$$;
revoke all on function public.recurring_charge_record(uuid, uuid, jsonb) from public, anon, authenticated;
grant execute on function public.recurring_charge_record(uuid, uuid, jsonb) to service_role;

-- ----------------------------------------------------------------------------
-- The token's binding: HMAC-SHA256 under app.settings billing_method_signing_secret (BIL-03's secret; the server's
-- BILLING_METHOD_SIGNING_SECRET) of 'mexuz-recurring-token|' business id | setup id | ciphertext | last4 | exp_month | exp_year. Missing or
-- shorter than 32 characters binds nothing (fail closed: no card is kept).
-- ----------------------------------------------------------------------------
create or replace function app.recurring_token_bound(p_org uuid, p_setup uuid, p_token jsonb) returns boolean
language plpgsql stable security definer
set search_path = ''
as $$
declare
  v_secret text := (select btrim(s.value, ' ' || chr(9) || chr(10) || chr(13)) from app.settings s
                     where s.key = 'billing_method_signing_secret');
  v_expected text;
begin
  if p_org is null or p_setup is null or coalesce(length(v_secret), 0) < 32 or not app.billing_token_ok(p_token)
     or coalesce(p_token ->> 'binding', '') !~ '^[0-9a-f]{64}$' then
    return false;
  end if;
  v_expected := encode(extensions.hmac(
    convert_to('mexuz-recurring-token|' || p_org::text || '|' || p_setup::text || '|' || (p_token ->> 'ciphertext') || '|' || (p_token ->> 'last4')
               || '|' || (p_token ->> 'exp_month') || '|' || (p_token ->> 'exp_year'), 'UTF8'),
    convert_to(v_secret, 'UTF8'), 'sha256'), 'hex');
  return v_expected = (p_token ->> 'binding');
end;
$$;
revoke all on function app.recurring_token_bound(uuid, uuid, jsonb) from public, anon, authenticated, service_role;

-- ----------------------------------------------------------------------------
-- The provider's webhook (service_role; the route checked the signature first)
-- ----------------------------------------------------------------------------
-- p_event: {event_id, type: token.saved | charge.succeeded | charge.failed, reference (the setup request's id for a token,
-- the charge's id for a charge), organization_id (token.saved: the business the provider was given), token?: {ciphertext, last4, exp_month, exp_year, binding}, provider_payment_id?,
-- amount_agorot?, currency?}. Answers {status: recorded | ignored | duplicate | invalid | busy}.
create or replace function public.recurring_charge_webhook(p_provider text, p_event jsonb) returns jsonb
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_event_id text;
  v_type text;
  v_ref uuid;
  v_minute timestamptz := date_trunc('minute', now());
  v_hits integer;
  v_inserted boolean;
  v_setup app.recurring_charge_setups;
  v_b public.recurring_billings;
  v_c public.recurring_charges;
  v_token jsonb;
  v_m public.recurring_charge_methods;
  v_on boolean;
  v_open_cycle uuid;
  v_open_attempt integer;
  v_wait_charge uuid;
  v_wait_job uuid;
  v_wait_status text;
  v_wait_attempts integer;
  v_first boolean;
  v_status text := 'ignored';
begin
  if p_event is null or jsonb_typeof(p_event) <> 'object' then
    return jsonb_build_object('status', 'invalid');
  end if;
  v_event_id := p_event ->> 'event_id';
  v_type := p_event ->> 'type';
  if v_event_id is null or v_event_id !~ '^[A-Za-z0-9_.:-]{1,128}$'
     or v_type is null or v_type not in ('token.saved', 'charge.succeeded', 'charge.failed')
     or coalesce(p_event ->> 'reference', '') !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then
    return jsonb_build_object('status', 'invalid');
  end if;
  if not app.recurring_charge_provider_usable(p_provider) then
    return jsonb_build_object('status', 'ignored');
  end if;
  v_ref := (p_event ->> 'reference')::uuid;
  v_token := p_event -> 'token';
  -- an invalid body never uses up its event id (a valid retry is taken)
  if v_type = 'token.saved' and (coalesce(p_event ->> 'organization_id', '') !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
                                 or not app.recurring_token_bound((p_event ->> 'organization_id')::uuid, v_ref, v_token)) then
    return jsonb_build_object('status', 'invalid');
  end if;

  insert into app.recurring_charge_webhook_minutes as m (slot, minute, hits)
  values (extract(minute from v_minute)::smallint, v_minute, 1)
  on conflict (slot) do update
     set hits = case when m.minute = excluded.minute then m.hits + 1 else 1 end, minute = excluded.minute
  returning hits into v_hits;
  if v_hits > 3000 then
    return jsonb_build_object('status', 'busy');
  end if;

  insert into app.recurring_charge_webhook_events (provider, event_id, type)
  values (p_provider, v_event_id, v_type)
  on conflict (provider, event_id) do nothing
  returning true into v_inserted;
  if v_inserted is null then
    return jsonb_build_object('status', 'duplicate');
  end if;

  if v_type = 'token.saved' then
    select * into v_setup from app.recurring_charge_setups s where s.id = v_ref and s.provider = p_provider for update;
    if v_setup.id is null or v_setup.organization_id::text <> (p_event ->> 'organization_id') then
      -- review 6: a token's ciphertext is bound to its business (INT-02's additional data); another business's never lands
      perform app.log_platform('recurring_charge.webhook_unknown', null, jsonb_build_object('type', v_type));
    else
      select * into v_b from public.recurring_billings b where b.organization_id = v_setup.organization_id and b.id = v_setup.billing_id;
      -- a page made in the last 14 days, still waiting, for a billing that is not cancelled, of a business that is not gone
      if v_setup.status in ('pending', 'page_ready') and v_setup.created_at > now() - interval '14 days'
         and v_b.status is distinct from 'cancelled'
         and exists (select 1 from public.organizations o where o.id = v_setup.organization_id and o.deleted_at is null
                       and o.status <> 'cancelled') then
        insert into app.recurring_charge_tokens (billing_id, organization_id, provider, token_ciphertext, token_ref, saved_at)
        values (v_setup.billing_id, v_setup.organization_id, p_provider, v_token ->> 'ciphertext', v_setup.id, now())
        on conflict (billing_id) do update
           set provider = excluded.provider, token_ciphertext = excluded.token_ciphertext, token_ref = excluded.token_ref,
               saved_at = excluded.saved_at;
        -- review 5 / delta review 8: whether the card switches the automatic charge on. A person's own page (charge_id null)
        -- switches it on unless a person switched it off after that page was made; a server page (after a declined charge)
        -- never switches it on while a person's switch-off stands
        select * into v_m from public.recurring_charge_methods m
         where m.organization_id = v_setup.organization_id and m.billing_id = v_setup.billing_id for update;
        v_on := v_m.id is null or v_m.enabled or v_m.disabled_at is null
                or (v_setup.charge_id is null and v_m.disabled_at < v_setup.created_at);
        insert into public.recurring_charge_methods (organization_id, billing_id, provider, enabled, card_last4, card_exp_month,
                                                     card_exp_year, card_saved_at, page_status, page_at, enabled_at, enabled_by)
        values (v_setup.organization_id, v_setup.billing_id, p_provider, v_on, v_token ->> 'last4',
                (v_token ->> 'exp_month')::smallint, (v_token ->> 'exp_year')::smallint, now(), 'saved', now(),
                case when v_on then now() end, case when v_on then v_setup.requested_by end)
        on conflict (organization_id, billing_id) do update
           set provider = excluded.provider,
               enabled = v_on,
               card_last4 = excluded.card_last4,
               card_exp_month = excluded.card_exp_month, card_exp_year = excluded.card_exp_year,
               card_saved_at = excluded.card_saved_at, page_status = 'saved', page_at = excluded.page_at,
               enabled_at = case when recurring_charge_methods.enabled or not v_on
                                 then recurring_charge_methods.enabled_at else excluded.enabled_at end,
               enabled_by = case when recurring_charge_methods.enabled or not v_on
                                 then recurring_charge_methods.enabled_by else excluded.enabled_by end;
        update app.recurring_charge_setups s set status = 'saved', finished_at = now() where s.id = v_setup.id;
        -- owner (788) ב: the card saved on a person's FIRST card page (no card was ever kept), or on a SUB-08 page made for
        -- a declined charge (its own cycle), also charges the open cycle at once: the declined charge's own cycle, else the
        -- billing's newest cycle that waits. A cycle the business asked a document for (SUB-02: a request of its key that
        -- did not fail, or a retry row) keeps its hand-made path. Only through app.recurring_charge_open, and only while the
        -- charge is automatic now (app.recurring_charge_auto_on: switch, keys, provider, card, payer, a worker), the
        -- business writable, the billing active, the cycle not settled, no try of it pending or unknown, and a try left (at
        -- most 4). Any page whose card switches the charge on also moves a try of that cycle that waits untried to now
        -- (never a second try).
        v_first := v_setup.charge_id is not null or v_m.id is null or v_m.card_saved_at is null;
        if v_on and app.org_writable(v_setup.organization_id) then
          select c.id, coalesce((select max(r.attempt) from public.recurring_charges r
                                  where r.organization_id = c.organization_id and r.cycle_id = c.id), 0) + 1
            into v_open_cycle, v_open_attempt
            from public.recurring_billing_cycles c
           where c.organization_id = v_setup.organization_id and c.billing_id = v_setup.billing_id and c.status = 'due'
             and (v_setup.charge_id is null
                  or c.id = (select r.cycle_id from public.recurring_charges r where r.id = v_setup.charge_id))
           order by c.cycle_on desc
           limit 1
             for no key update of c;
          -- a try that waits untried: charged now (its job skipped when a worker holds it)
          select r.id, r.job_id into v_wait_charge, v_wait_job from public.recurring_charges r
           where r.organization_id = v_setup.organization_id and r.cycle_id = v_open_cycle and r.status = 'pending'
           order by r.attempt desc limit 1;
          if v_wait_charge is not null then
            select j.status, j.attempts into v_wait_status, v_wait_attempts from app.jobs j
             where j.id = v_wait_job for update skip locked;
            if found and v_wait_status = 'queued' and coalesce(v_wait_attempts, 0) = 0 then
              update app.jobs j set next_run_at = now() where j.id = v_wait_job;
              update public.recurring_charges r set run_on = app.recurring_today(v_setup.organization_id)
               where r.id = v_wait_charge and r.status = 'pending';
            end if;
          elsif v_first and v_open_cycle is not null and v_open_attempt <= 4
             and v_b.status = 'active'
             and not app.recurring_cycle_settled(v_setup.organization_id, v_open_cycle)
             and not exists (select 1 from public.recurring_charges r
                              where r.organization_id = v_setup.organization_id and r.cycle_id = v_open_cycle
                                and r.status in ('pending', 'unrecorded'))
             and not exists (select 1 from app.invoice_issue_requests q
                              where q.organization_id = v_setup.organization_id
                                and q.idempotency_key = md5('recurring_cycle_document:' || v_open_cycle::text)::uuid
                                and q.status <> 'failed')
             and not exists (select 1 from app.recurring_cycle_document_retries d
                              where d.organization_id = v_setup.organization_id and d.cycle_id = v_open_cycle)
             and app.recurring_charge_auto_on(v_setup.organization_id, v_setup.billing_id) then
            perform app.recurring_charge_open(v_setup.organization_id, v_setup.billing_id, v_open_cycle, v_open_attempt,
                                              app.recurring_today(v_setup.organization_id), now());
          end if;
        end if;
        v_status := 'recorded';
      end if;
    end if;
  else
    select * into v_c from public.recurring_charges r where r.id = v_ref and r.provider = p_provider for update;
    if v_c.id is null then
      perform app.log_platform('recurring_charge.webhook_unknown', null, jsonb_build_object('type', v_type));
    elsif v_c.status = 'unrecorded' then
      update public.recurring_charges r
         set provider_reported = case
               when v_type = 'charge.failed' then 'declined'
               when jsonb_typeof(p_event -> 'amount_agorot') <> 'number' or (p_event ->> 'amount_agorot')::numeric <> v_c.amount_agorot
                    or (p_event ->> 'currency') is distinct from 'ILS' then 'amount_mismatch'
               else 'charged' end,
             provider_payment_id = coalesce(r.provider_payment_id,
               substring(coalesce(p_event ->> 'provider_payment_id', '') from '^[A-Za-z0-9_.:-]{1,128}$'))
       where r.id = v_c.id;
      v_status := 'recorded';
    end if;
  end if;
  update app.recurring_charge_webhook_events e set outcome = v_status where e.provider = p_provider and e.event_id = v_event_id;
  return jsonb_build_object('status', v_status);
end;
$$;
revoke all on function public.recurring_charge_webhook(text, jsonb) from public, anon, authenticated;
grant execute on function public.recurring_charge_webhook(text, jsonb) to service_role;


