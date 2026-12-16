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
--              org_document_settings.recurring_cycle_document, the cycle's document through SUB-02's server path
--              (app.recurring_cycle_issue_document). Anything that may have reached the provider without an answer (a later
--              try's refusal, the last try's failure, a paid charge the database could not apply) ends `unrecorded`: never
--              tried again, told to the owners and admins, closed by hand only (public.recurring_charge_close).
--     page   - after a DECLINED charge (the provider's final refusal on the first try): the provider's hosted page where the
--              customer updates the card (SUB-08), made by the worker; then the failure is handled (app.recurring_charge_failure):
--              the next try on day 1, 3 or 7 after the first failure, the owners' notice and the rep's collection task with the
--              page's link (first failure), and the billing marked failed after the last try.
-- * public.recurring_charge_webhook(provider, event) (service_role): the route checks the provider's signature over the exact
--   body before it calls this, never logs the body, and encrypts and binds a token before it reaches the database. Each event
--   once, 3,000 a minute in total. token.saved keeps the card of a setup request still waiting (SUB-07: the token's ciphertext
--   and, for display, the last 4 digits and the expiry only) and switches the billing's automatic charge on;
--   charge.succeeded / charge.failed only NOTE what the provider says about an unrecorded charge.
--     page   - (also) a person's hosted card page (payload {setup_id}; SUB-07): made by the worker, kept on the billing's method
--              row only on one of the provider's declared hosts.
-- * People (their own session, no service key, no provider call): public.recurring_charge_setup_begin (a payment recorder asks
--   for the provider's hosted card page; the worker makes it), public.recurring_charge_set_enabled (switch on
--   needs a saved card that has not expired; switching off needs no plan key), public.recurring_charge_close (owners and
--   admins close an unrecorded charge as charged or not charged; audited by the table's audit trigger).
-- * app.recurring_billing_make_cycle (021391's body plus the lines marked SUB-06): a billing charged automatically makes its
--   cycle and the cycle's charge; no task, no draft order and no document request then (the document comes after payment).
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

-- a billing is charged automatically now: the keys, the switch, a saved token that has not expired, a usable provider, a payer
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
    update public.recurring_charge_methods m set page_status = 'ready', page_url = v_url, page_at = now()
     where m.organization_id = v_setup.organization_id and m.billing_id = v_setup.billing_id
       and m.page_status is distinct from 'saved';
    return v_url;
  end if;
  update app.recurring_charge_setups s
     set status = 'failed', finished_at = now(),
         error_code = case when v_ok then 'page_host'
                           else coalesce(substring(coalesce(p_result ->> 'code', '') from '^[A-Za-z0-9_.:-]{1,64}$'), 'provider_error') end
   where s.id = v_setup.id;
  update public.recurring_charge_methods m set page_status = 'failed', page_url = null, page_at = now()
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
  elsif p_status = 'cancelled' and (p_code in ('method_off', 'provider', 'no_payer', 'feature_off', 'no_token', 'job_refused') or app.recurring_charge_our_code(p_code)) then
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
        when 'provider_changed' then 'ספק הסליקה הוחלף'
        else 'אין כרטיס שמור' end
      || '). לגבות מהלקוח ידנית, לרשום את התשלום ולהפיק את המסמך.');
  end if;
end;
$$;
revoke all on function app.recurring_charge_end(public.recurring_charges, text, text) from public, anon, authenticated, service_role;

-- ----------------------------------------------------------------------------
-- SUB-06: a paid charge. ONE confirmed credit payment on the billing's payer, the charge linked to it, the cycle's open
-- collection tasks closed, and the cycle's document through SUB-02's server path when the business set one. A session (an
-- owner's or admin's close) records the payment as that person; the worker's has no person. Raises when the payment cannot be
-- recorded (the caller decides what that means).
-- ----------------------------------------------------------------------------
create or replace function app.recurring_charge_paid(p_charge uuid, p_provider_payment_id text) returns uuid
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_c public.recurring_charges;
  v_payer jsonb;
  v_payment uuid;
  v_today date;
  v_rep uuid;
  v_doc text;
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
  -- SUB-08: the cycle's collection task closes itself
  update public.tasks t set status = 'done', outcome = 'נסגרה: החיוב האוטומטי עבר'
   where t.organization_id = v_c.organization_id and t.status = 'open' and t.deleted_at is null
     and t.id in (select r.task_id from public.recurring_charges r
                   where r.organization_id = v_c.organization_id and r.cycle_id = v_c.cycle_id and r.task_id is not null);
  -- SUB-06: the cycle's document after the payment (SUB-02's server request; never raises but for a deadlock or the like)
  select s.recurring_cycle_document into v_doc from public.org_document_settings s where s.organization_id = v_c.organization_id;
  if coalesce(v_doc, 'none') <> 'none' then
    v_rep := app.recurring_billing_rep(v_c.organization_id, v_c.billing_id);
    perform app.recurring_cycle_issue_document(v_c.organization_id, v_c.cycle_id, v_rep);
  end if;
  return v_payment;
end;
$$;
revoke all on function app.recurring_charge_paid(uuid, text) from public, anon, authenticated, service_role;

-- ----------------------------------------------------------------------------
-- SUB-08: a failed charge (the provider declined it, or an owner closed an unrecorded one as not charged). Once per charge.
-- The tries: the cycle's charge, then days 1, 3 and 7 after the FIRST failure (the business's days), each at 09:00 and only
-- while the billing is active and charged automatically. The first failure tells the owners and admins and makes the rep's
-- collection task (with the provider's page to update the card, when one was made); the failure of the day-7 try marks the
-- billing failed (SUB-04's status) and tells the owners and admins.
-- ----------------------------------------------------------------------------
create or replace function app.recurring_retry_days() returns integer[]
language sql immutable
set search_path = ''
as $$ select array[1, 3, 7] $$;
revoke all on function app.recurring_retry_days() from public, anon, authenticated, service_role;

create or replace function app.recurring_charge_failure(p_charge uuid, p_url text) returns void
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
begin
  select * into v_c from public.recurring_charges r where r.id = p_charge for update;
  if v_c.id is null or v_c.status <> 'failed' or v_c.failure_handled_at is not null then
    return;
  end if;
  update public.recurring_charges r set failure_handled_at = now() where r.id = v_c.id;
  select * into v_b from public.recurring_billings b where b.organization_id = v_c.organization_id and b.id = v_c.billing_id;
  v_zone := app.intake_zone((select o.timezone from public.organizations o where o.id = v_c.organization_id));
  select (r.finished_at at time zone v_zone)::date into v_first from public.recurring_charges r
   where r.organization_id = v_c.organization_id and r.cycle_id = v_c.cycle_id and r.attempt = 1;
  v_first := coalesce(v_first, app.recurring_today(v_c.organization_id));
  v_amount := to_char(v_c.amount_agorot / 100.0, 'FM999,999,990.00') || ' ש"ח';

  if v_c.attempt < 4 then
    if v_b.status = 'active' and app.recurring_charge_auto_on(v_c.organization_id, v_c.billing_id) then
      v_on := v_first + (app.recurring_retry_days())[v_c.attempt];
      perform app.recurring_charge_open(v_c.organization_id, v_c.billing_id, v_c.cycle_id, v_c.attempt + 1, v_on,
                                        greatest(now(), (v_on + time '09:00') at time zone v_zone));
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
    perform app.recurring_charge_notice(v_c.organization_id, 'חיוב אוטומטי נכשל',
      'חיוב של ' || v_amount || ' בכרטיס השמור של חיוב חוזר לא עבר. ננסה שוב אחרי יום, 3 ימים ו-7 ימים.'
      || ' לנציג נוצרה משימת גבייה עם קישור לעדכון אמצעי התשלום.');
    v_task := app.recurring_charge_task(v_c.organization_id, v_c.billing_id,
      'גבייה: החיוב האוטומטי נכשל · ' || coalesce(v_b.name, 'חיוב חוזר'),
      'החיוב של ' || v_amount || ' בכרטיס השמור לא עבר. ננסה לחייב שוב אחרי יום, 3 ימים ו-7 ימים; אם גם הניסיון האחרון ייכשל,'
      || ' החיוב החוזר יסומן "נכשל".'
      || case when p_url is not null
           then E'\n\nקישור לעדכון אמצעי התשלום (דף מאובטח של ספק הסליקה): ' || p_url
                || E'\n\nהודעה ללקוח ב-WhatsApp: שלום, החיוב החודשי בכרטיס האשראי לא עבר. אפשר לעדכן את אמצעי התשלום כאן: ' || p_url
           else E'\n\nלעדכון אמצעי התשלום: בדף החיוב החוזר, "שליחת דף תשלום ללקוח".' end);
    update public.recurring_charges r set task_id = v_task where r.id = v_c.id;
  end if;
end;
$$;
revoke all on function app.recurring_charge_failure(uuid, text) from public, anon, authenticated, service_role;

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
  begin
    perform app.recurring_charge_paid(v_c.id, v_ref);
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
-- BILLING_METHOD_SIGNING_SECRET) of 'mexuz-recurring-token|' setup id | ciphertext | last4 | exp_month | exp_year. Missing or
-- shorter than 32 characters binds nothing (fail closed: no card is kept).
-- ----------------------------------------------------------------------------
create or replace function app.recurring_token_bound(p_setup uuid, p_token jsonb) returns boolean
language plpgsql stable security definer
set search_path = ''
as $$
declare
  v_secret text := (select btrim(s.value, ' ' || chr(9) || chr(10) || chr(13)) from app.settings s
                     where s.key = 'billing_method_signing_secret');
  v_expected text;
begin
  if p_setup is null or coalesce(length(v_secret), 0) < 32 or not app.billing_token_ok(p_token)
     or coalesce(p_token ->> 'binding', '') !~ '^[0-9a-f]{64}$' then
    return false;
  end if;
  v_expected := encode(extensions.hmac(
    convert_to('mexuz-recurring-token|' || p_setup::text || '|' || (p_token ->> 'ciphertext') || '|' || (p_token ->> 'last4')
               || '|' || (p_token ->> 'exp_month') || '|' || (p_token ->> 'exp_year'), 'UTF8'),
    convert_to(v_secret, 'UTF8'), 'sha256'), 'hex');
  return v_expected = (p_token ->> 'binding');
end;
$$;
revoke all on function app.recurring_token_bound(uuid, jsonb) from public, anon, authenticated, service_role;

-- ----------------------------------------------------------------------------
-- The provider's webhook (service_role; the route checked the signature first)
-- ----------------------------------------------------------------------------
-- p_event: {event_id, type: token.saved | charge.succeeded | charge.failed, reference (the setup request's id for a token,
-- the charge's id for a charge), token?: {ciphertext, last4, exp_month, exp_year, binding}, provider_payment_id?,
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
  if v_type = 'token.saved' and not app.recurring_token_bound(v_ref, v_token) then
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
    if v_setup.id is null then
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
        insert into public.recurring_charge_methods (organization_id, billing_id, provider, enabled, card_last4, card_exp_month,
                                                     card_exp_year, card_saved_at, page_status, page_at, enabled_at, enabled_by)
        values (v_setup.organization_id, v_setup.billing_id, p_provider, true, v_token ->> 'last4',
                (v_token ->> 'exp_month')::smallint, (v_token ->> 'exp_year')::smallint, now(), 'saved', now(), now(),
                v_setup.requested_by)
        on conflict (organization_id, billing_id) do update
           set provider = excluded.provider, enabled = true, card_last4 = excluded.card_last4,
               card_exp_month = excluded.card_exp_month, card_exp_year = excluded.card_exp_year,
               card_saved_at = excluded.card_saved_at, page_status = 'saved', page_at = excluded.page_at,
               enabled_at = case when recurring_charge_methods.enabled then recurring_charge_methods.enabled_at else excluded.enabled_at end,
               enabled_by = case when recurring_charge_methods.enabled then recurring_charge_methods.enabled_by else excluded.enabled_by end;
        update app.recurring_charge_setups s set status = 'saved', finished_at = now() where s.id = v_setup.id;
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

-- ----------------------------------------------------------------------------
-- SUB-07: a payment recorder asks for the provider's hosted card page (their own session). The page is made by the worker
-- (a recurring.charge job with {setup_id}); the billing's method row shows it when it is ready. The invoker wrapper reads the
-- billing under the caller's RLS first.
-- ----------------------------------------------------------------------------
create or replace function app.recurring_charge_setup_open(p_org uuid, p_billing uuid, p_key uuid, p_provider text) returns jsonb
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_user uuid := auth.uid();
  v_b public.recurring_billings;
  v_old app.recurring_charge_setups;
  v_id uuid;
begin
  if v_user is null or not app.recurring_billing_writer(p_org) then
    raise exception 'not permitted' using errcode = '42501';
  end if;
  if not app.org_has_feature(p_org, 'recurring_auto_charge') then
    raise exception 'automatic charge is not in this plan' using errcode = 'P0001', hint = 'feature:recurring_auto_charge';
  end if;
  if not app.org_has_feature(p_org, 'payments') then
    raise exception 'payments are not in this plan' using errcode = 'P0001', hint = 'feature:payments';
  end if;
  if p_key is null then
    raise exception 'a request has a key' using errcode = '22023';
  end if;
  select * into v_b from public.recurring_billings b where b.organization_id = p_org and b.id = p_billing for update;
  if v_b.id is null then
    raise exception 'not found' using errcode = 'P0001', hint = 'recurring_billing:not_found';
  end if;
  select * into v_old from app.recurring_charge_setups s
   where s.organization_id = p_org and s.requested_by = v_user and s.idempotency_key = p_key;
  if v_old.id is not null then
    return jsonb_build_object('status', v_old.status, 'setup_id', v_old.id);
  end if;
  if v_b.status = 'cancelled' then
    raise exception 'the billing is cancelled' using errcode = 'P0001', hint = 'recurring_charge:billing_cancelled';
  end if;
  if app.recurring_charge_payer(p_org, p_billing) is null then
    raise exception 'no contact or deal to record payments on' using errcode = 'P0001', hint = 'recurring_charge:no_payer';
  end if;
  if not app.recurring_charge_provider_usable(p_provider) then
    raise exception 'no clearing provider' using errcode = 'P0001', hint = 'recurring_charge:provider';
  end if;
  if (select count(*) from app.recurring_charge_setups s
       where s.organization_id = p_org and s.billing_id = p_billing and s.created_at > now() - interval '1 hour') >= 10
     or (select count(*) from app.recurring_charge_setups s
          where s.requested_by = v_user and s.created_at > now() - interval '1 hour') >= 30 then
    raise exception 'too many payment pages' using errcode = 'P0001', hint = 'recurring_charge:rate';
  end if;
  insert into app.recurring_charge_setups (organization_id, billing_id, requested_by, idempotency_key, provider)
  values (p_org, p_billing, v_user, p_key, p_provider)
  returning id into v_id;
  -- the provider is called by the worker, never from a person's request
  update app.recurring_charge_setups s
     set job_id = app.enqueue_job(p_org, 'recurring.charge', jsonb_build_object('setup_id', v_id))
   where s.id = v_id;
  insert into public.recurring_charge_methods (organization_id, billing_id, provider, page_status, page_at)
  values (p_org, p_billing, p_provider, 'pending', now())
  on conflict (organization_id, billing_id) do update set page_status = 'pending', page_url = null, page_at = excluded.page_at;
  return jsonb_build_object('status', 'pending', 'setup_id', v_id);
end;
$$;
revoke all on function app.recurring_charge_setup_open(uuid, uuid, uuid, text) from public, anon, service_role;
-- granted to authenticated for its invoker wrapper only (schema app is not in the API)
grant execute on function app.recurring_charge_setup_open(uuid, uuid, uuid, text) to authenticated;

create or replace function public.recurring_charge_setup_begin(p_org uuid, p_billing uuid, p_key uuid, p_provider text) returns jsonb
language plpgsql volatile security invoker
set search_path = ''
as $$
begin
  -- the billing the caller reads (its own RLS: the customer the caller reads)
  if not exists (select 1 from public.recurring_billings b where b.organization_id = p_org and b.id = p_billing) then
    raise exception 'not found' using errcode = 'P0001', hint = 'recurring_billing:not_found';
  end if;
  return app.recurring_charge_setup_open(p_org, p_billing, p_key, p_provider);
end;
$$;
revoke all on function public.recurring_charge_setup_begin(uuid, uuid, uuid, text) from public, anon;
grant execute on function public.recurring_charge_setup_begin(uuid, uuid, uuid, text) to authenticated;

-- ----------------------------------------------------------------------------
-- SUB-06: the switch. On: a payment recorder of a writable business with the keys, a saved card that has not expired, a
-- billing that is not cancelled. Off: any payment recorder of a writable business (no plan key needed).
-- ----------------------------------------------------------------------------
create or replace function app.recurring_charge_enabled_set(p_org uuid, p_billing uuid, p_enabled boolean) returns jsonb
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_m public.recurring_charge_methods;
  v_status text;
begin
  if auth.uid() is null or not (app.can_record_payments(p_org) and app.org_writable(p_org)) then
    raise exception 'not permitted' using errcode = '42501';
  end if;
  select b.status into v_status from public.recurring_billings b where b.organization_id = p_org and b.id = p_billing for update;
  select * into v_m from public.recurring_charge_methods m where m.organization_id = p_org and m.billing_id = p_billing for update;
  if not coalesce(p_enabled, false) then
    if v_m.id is not null and v_m.enabled then
      update public.recurring_charge_methods m set enabled = false where m.id = v_m.id;
    end if;
    return jsonb_build_object('enabled', false);
  end if;
  if not app.recurring_charge_keys_ok(p_org) then
    raise exception 'automatic charge is not in this plan' using errcode = 'P0001', hint = 'feature:recurring_auto_charge';
  end if;
  if v_status is null or v_status = 'cancelled' then
    raise exception 'the billing is cancelled' using errcode = 'P0001', hint = 'recurring_charge:billing_cancelled';
  end if;
  if v_m.id is null or v_m.card_saved_at is null
     or not exists (select 1 from app.recurring_charge_tokens t where t.organization_id = p_org and t.billing_id = p_billing) then
    raise exception 'no saved card' using errcode = 'P0001', hint = 'recurring_charge:no_card';
  end if;
  if app.recurring_card_last_day(v_m.card_exp_year, v_m.card_exp_month) < app.recurring_today(p_org) then
    raise exception 'the saved card has expired' using errcode = 'P0001', hint = 'recurring_charge:card_expired';
  end if;
  if not v_m.enabled then
    update public.recurring_charge_methods m set enabled = true, enabled_at = now(), enabled_by = auth.uid() where m.id = v_m.id;
  end if;
  return jsonb_build_object('enabled', true);
end;
$$;
revoke all on function app.recurring_charge_enabled_set(uuid, uuid, boolean) from public, anon, service_role;
-- granted to authenticated for its invoker wrapper only (schema app is not in the API)
grant execute on function app.recurring_charge_enabled_set(uuid, uuid, boolean) to authenticated;

create or replace function public.recurring_charge_set_enabled(p_org uuid, p_billing uuid, p_enabled boolean) returns jsonb
language plpgsql volatile security invoker
set search_path = ''
as $$
begin
  if not exists (select 1 from public.recurring_billings b where b.organization_id = p_org and b.id = p_billing) then
    raise exception 'not found' using errcode = 'P0001', hint = 'recurring_billing:not_found';
  end if;
  return app.recurring_charge_enabled_set(p_org, p_billing, p_enabled);
end;
$$;
revoke all on function public.recurring_charge_set_enabled(uuid, uuid, boolean) from public, anon;
grant execute on function public.recurring_charge_set_enabled(uuid, uuid, boolean) to authenticated;

-- ----------------------------------------------------------------------------
-- An unrecorded charge, closed by hand by an owner or admin after checking at the provider (audited by the table's audit
-- trigger with the person as actor). charged = the payment is recorded now as that person (and the cycle's document);
-- not_charged = a failed try (SUB-08: the next try, the notices and the task as for a decline).
-- ----------------------------------------------------------------------------
create or replace function public.recurring_charge_close(p_org uuid, p_charge uuid, p_outcome text) returns jsonb
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_c public.recurring_charges;
begin
  if auth.uid() is null or not app.is_admin(p_org) then
    raise exception 'not permitted' using errcode = '42501';
  end if;
  if p_outcome is null or p_outcome not in ('charged', 'not_charged') then
    raise exception 'charged or not charged' using errcode = '22023';
  end if;
  select * into v_c from public.recurring_charges r where r.organization_id = p_org and r.id = p_charge for update;
  if v_c.id is null then
    raise exception 'not found' using errcode = 'P0001', hint = 'recurring_charge:not_found';
  end if;
  if v_c.status <> 'unrecorded' then
    raise exception 'only a charge in an unknown state is closed by hand' using errcode = 'P0001', hint = 'recurring_charge:not_unrecorded';
  end if;
  if not app.org_writable(p_org) then
    raise exception 'the business is read only' using errcode = 'P0001', hint = 'recurring_charge:closed';
  end if;
  update public.recurring_charges r set closed_by = auth.uid(), closed_at = now(), close_outcome = p_outcome where r.id = v_c.id;
  if p_outcome = 'charged' then
    perform app.recurring_charge_paid(v_c.id, v_c.provider_payment_id);
  else
    update public.recurring_charges r set status = 'failed', finished_at = coalesce(r.finished_at, now()) where r.id = v_c.id;
    perform app.recurring_charge_failure(v_c.id, null);
  end if;
  return jsonb_build_object('status', case when p_outcome = 'charged' then 'paid' else 'failed' end);
end;
$$;
revoke all on function public.recurring_charge_close(uuid, uuid, text) from public, anon;
grant execute on function public.recurring_charge_close(uuid, uuid, text) to authenticated;

-- ----------------------------------------------------------------------------
-- One cycle of a billing on a day: 021391's body plus the lines marked SUB-06
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION app.recurring_billing_make_cycle(p_org uuid, p_billing uuid, p_on date)
 RETURNS date
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_b public.recurring_billings;
  v_zone text;
  v_next date;
  v_end date;
  v_totals jsonb;
  v_cycle uuid;
  v_task uuid;
  v_order uuid;
  v_rep uuid;
  v_requested text := 'off';
begin
  select * into v_b from public.recurring_billings b where b.organization_id = p_org and b.id = p_billing;
  v_zone := app.intake_zone((select o.timezone from public.organizations o where o.id = p_org));
  v_next := app.recurring_next_cycle(v_b.start_date, v_b.cycle, v_b.billing_day, p_on + 1);
  v_end := v_next - 1;
  if v_b.end_date is not null and v_end > v_b.end_date then
    v_end := v_b.end_date;
  end if;
  if not exists (select 1 from public.recurring_billing_lines l where l.organization_id = p_org and l.billing_id = p_billing) then
    -- review L3: a billing with no lines makes no cycle and no task; it says so once (until a cycle is made again)
    if not exists (select 1 from public.recurring_billing_events e
                    where e.organization_id = p_org and e.billing_id = p_billing and e.kind = 'no_lines'
                      and e.created_at > coalesce((select max(c.created_at) from public.recurring_billing_cycles c
                                                    where c.organization_id = p_org and c.billing_id = p_billing), '-infinity')) then
      insert into public.recurring_billing_events (organization_id, billing_id, kind, effective_on)
      values (p_org, p_billing, 'no_lines', p_on);
    end if;
  else
    v_totals := app.recurring_billing_totals(p_org, p_billing, p_on);
    insert into public.recurring_billing_cycles (organization_id, billing_id, cycle_on, period_end, net_agorot, vat_agorot,
                                                 total_agorot, vat_rate_bp)
    values (p_org, p_billing, p_on, v_end,
            (v_totals ->> 'net_total_agorot')::bigint, (v_totals ->> 'vat_agorot')::bigint, (v_totals ->> 'total_agorot')::bigint,
            case when (v_totals ->> 'rate_known')::boolean then (v_totals ->> 'rate_bp')::integer end)
    on conflict (billing_id, cycle_on) do nothing
    returning id into v_cycle;
  end if;

  -- SUB-06: a billing charged automatically: the cycle's charge (the document comes after the payment); no task, no draft
  -- order and no document request now
  if v_cycle is not null and app.recurring_charge_auto_on(p_org, p_billing) then
    perform app.recurring_charge_open(p_org, p_billing, v_cycle, 1, p_on, now());
    insert into public.recurring_billing_events (organization_id, billing_id, kind, new_amount_agorot, effective_on)
    values (p_org, p_billing, 'cycle_due', (v_totals ->> 'net_total_agorot')::bigint, p_on);
    v_cycle := null;
  end if;

  if v_cycle is not null then
    v_rep := app.recurring_billing_rep(p_org, p_billing);
    -- SUB-02: the cycle's document through the invoice provider, when the business turned it on (never raises)
    v_requested := app.recurring_cycle_issue_document(p_org, v_cycle, v_rep);
    insert into public.tasks (organization_id, title, description, task_type, due_at, priority, owner_id, deal_id, contact_id, company_id)
    values (p_org,
            left('חיוב חוזר: ' || v_b.name || ' · מחזור ' || to_char(p_on, 'DD/MM/YYYY'), 300),
            case when v_requested in ('requested', 'waiting')
              -- SUB-02
              then 'המסמך למחזור יופק דרך ספק החשבוניות. כשהמסמך יופק הוא יירשם במסמכים וישויך למחזור מעצמו. אם נוצרה טיוטת הזמנה, לבדוק ולאשר אותה.'
              else 'להפיק מסמך ללקוח במערכת החשבונות, לרשום אותו במסמכים ולשייך אותו למחזור בדף החיוב החוזר. אם נוצרה טיוטת הזמנה, לבדוק ולאשר אותה.' end,
            'todo', greatest(now(), (p_on + time '12:00') at time zone v_zone), 2, v_rep,
            (select dl.id from public.deals dl where dl.organization_id = p_org and dl.id = v_b.deal_id and dl.deleted_at is null),
            v_b.contact_id, v_b.company_id)
    returning id into v_task;
    -- owner (352) ב: the cycle's draft order, in its own block (a refused order leaves the cycle and the task)
    begin
      v_order := app.recurring_cycle_order(p_org, p_billing, v_rep);
    exception when others then
      v_order := null;
      perform set_config('app.order_server', '', true);
      insert into public.recurring_billing_events (organization_id, billing_id, kind, effective_on)
      values (p_org, p_billing, 'order_not_made', p_on);
      raise warning 'crm-recurring-billings: billing % cycle % order not made (SQLSTATE %)', p_billing, p_on, sqlstate;
    end;
    update public.recurring_billing_cycles c set task_id = v_task, order_id = v_order
     where c.organization_id = p_org and c.id = v_cycle;
    insert into public.recurring_billing_events (organization_id, billing_id, kind, new_amount_agorot, effective_on)
    values (p_org, p_billing, 'cycle_due', (v_totals ->> 'net_total_agorot')::bigint, p_on);
  end if;
  return case when v_b.end_date is not null and v_next > v_b.end_date then null else v_next end;
end;
$function$;
revoke all on function app.recurring_billing_make_cycle(uuid, uuid, date) from public, anon, authenticated, service_role;
