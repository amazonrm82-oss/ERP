-- =============================================================================
-- SUB-06..SUB-09, part 3 of 3: the people's calls, the cycle and its document, and the hourly upkeep
-- =============================================================================
-- * app.recurring_billing_make_cycle (021391's body plus the lines marked SUB-06): a billing charged automatically makes its
--   cycle and the cycle's charge; no task, no draft order and no document request then (the document comes after payment).
-- * app.recurring_cycle_issue_document (021391's body plus the lines marked SUB-06; review 2): after a paid automatic charge,
--   a tax invoice-receipt (a receipt where no VAT is charged) naming that payment; never a proforma or a plain tax invoice
--   after payment. The worker asks at once; a person's close queues it for the server-documents sweep (review 3).
-- * People (their own session, no service key, no provider call): public.recurring_charge_setup_begin,
--   public.recurring_charge_set_enabled, public.recurring_charge_close (owners and admins; "not charged" counts the next
--   tries from the close day, review 8), public.recurring_charge_stop ("נגבה ידנית, לעצור ניסיונות", payment recorders,
--   review 1) and public.recurring_charge_page_link (the customer's page, payment recorders only, review 7).
-- * pg_cron `crm-recurring-charge-upkeep` (at :53 every hour but 00 and 02 UTC, the minutes with room in test 438) runs
--   app.run_recurring_charge_upkeep():
--   - A charge whose job died or was refused before it recorded anything: refused on the first try = cancelled (nothing
--     reached the provider; the rep gets a task to collect by hand), else unrecorded (it may have reached the provider; told
--     to the owners and admins, closed by hand). As BIL-04's app.billing_mark_stale. Review 4: a charge whose job is still
--     queued and untried 6 hours after it was due (no worker takes the kind) is cancelled with the rep's task, its job ended;
--     delta review 5: one tried and then stranded in the queue 6 hours ends unrecorded (job_stalled), its job ended.
-- * Delta review: the stop locks the cycle's job rows before its charges and judges them from the locked rows; closing an
--   unknown charge as charged on a cycle already settled tells the owners and admins of a double charge, with a rep's task.
-- * Second delta review: a pending charge whose job row is gone ends unrecorded (job_missing) in the stop and the sweep (the
--   stop never calls it busy); a job whose lease ran out 6 hours ago ends job_stalled and is refused; the stop and the paid
--   path lock the cycle's task rows in id order; the notice of a charge recorded on a settled cycle is worded by the reason
--   (app.recurring_cycle_settled_reason); a cycle mixing exempt and taxable lines gets a taxable and an exempt line from its
--   frozen figures, an unknown VAT status its own code (recurring_charge:vat_unknown); the people's calls are never the
--   service key's.
--   - SUB-09 (lead's choice, owner question pending): from 08:00 in the business's zone, for active billings of writable
--     businesses with `recurring_billing`, ONE `system` notice to the active owners and admins and ONE task for the billing's
--     rep, once per billing, kind and date (app.recurring_billing_notices):
--       commitment_end  - org_document_settings.recurring_notice_days (default 30; 0 = off) before the commitment's last day;
--       yearly_renewal  - the same days before the next cycle of a yearly billing that has had a cycle already;
--       card_expiry     - 30 days before the end of the saved card's expiry month, for a billing charged automatically (with
--                         `recurring_auto_charge`).
--     Notices hold dates and amounts only, never a customer's name; the rep's task names the billing.
--     At most 500 notices a run.
-- Every statement is safe to run twice. No drop statement, no row removal, no escaped code points.

-- ----------------------------------------------------------------------------
-- Fourth review 4: a cycle's exempt net, frozen when it is made (the proof of a mixed receipt after an automatic charge);
-- server only (no client grant beyond the table's select); null on a cycle made before this column
-- ----------------------------------------------------------------------------
alter table public.recurring_billing_cycles add column if not exists exempt_agorot bigint;
do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'recurring_billing_cycles_exempt_agorot_check'
                   and conrelid = 'public.recurring_billing_cycles'::regclass) then
    alter table public.recurring_billing_cycles add constraint recurring_billing_cycles_exempt_agorot_check
      check (exempt_agorot is null or exempt_agorot >= 0);
  end if;
end;
$$;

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
                                                 total_agorot, vat_rate_bp, exempt_agorot)
    values (p_org, p_billing, p_on, v_end,
            (v_totals ->> 'net_total_agorot')::bigint, (v_totals ->> 'vat_agorot')::bigint, (v_totals ->> 'total_agorot')::bigint,
            case when (v_totals ->> 'rate_known')::boolean then (v_totals ->> 'rate_bp')::integer end,
            -- fourth review 4 (SUB-06): the exempt net, frozen
            (v_totals ->> 'exempt_agorot')::bigint)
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
  -- review 4: no worker takes the job now, so the page would only wait
  if not app.recurring_charge_worker_asked() then
    raise exception 'payment pages are not available now' using errcode = 'P0001', hint = 'recurring_charge:unavailable';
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
  on conflict (organization_id, billing_id) do update set page_status = 'pending', page_at = excluded.page_at;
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
revoke all on function public.recurring_charge_setup_begin(uuid, uuid, uuid, text) from public, anon, service_role;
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
      update public.recurring_charge_methods m set enabled = false, disabled_at = now() where m.id = v_m.id;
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
revoke all on function public.recurring_charge_set_enabled(uuid, uuid, boolean) from public, anon, service_role;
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
  v_settled text;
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
  -- delta review 4 (and second 8): judged BEFORE the payment is recorded (the charge itself is not paid yet, so it does not
  -- count); the notice is worded by why the cycle is settled
  v_settled := app.recurring_cycle_settled_reason(p_org, v_c.cycle_id, v_c.id);
  update public.recurring_charges r set closed_by = auth.uid(), closed_at = now(), close_outcome = p_outcome where r.id = v_c.id;
  if p_outcome = 'charged' then
    perform app.recurring_charge_paid(v_c.id, v_c.provider_payment_id);
    perform app.recurring_charge_settled_notice(v_c.id, v_settled);
  else
    update public.recurring_charges r set status = 'failed', finished_at = coalesce(r.finished_at, now()) where r.id = v_c.id;
    -- review 8: the next tries count from the day of the close
    perform app.recurring_charge_failure(v_c.id, null, app.recurring_today(p_org));
  end if;
  return jsonb_build_object('status', case when p_outcome = 'charged' then 'paid' else 'failed' end);
end;
$$;
revoke all on function public.recurring_charge_close(uuid, uuid, text) from public, anon, service_role;
grant execute on function public.recurring_charge_close(uuid, uuid, text) to authenticated;

-- ----------------------------------------------------------------------------
-- A cycle's server document: 021391's body plus the lines marked SUB-06 (review 2): after an automatic charge was paid, a tax
-- invoice-receipt naming the payment (payment_ids), once per payment (its own idempotency key), still only while the business
-- set recurring_cycle_document; the sweep (app.retry_server_documents) runs it too (review 3).
-- ----------------------------------------------------------------------------
create or replace function app.recurring_cycle_issue_document(p_org uuid, p_cycle uuid, p_rep uuid) returns text
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_type text;
  v_provider text;
  v_cycle public.recurring_billing_cycles;
  v_b public.recurring_billings;
  v_deal uuid;
  v_contact uuid;
  v_company uuid;
  v_lines jsonb;
  v_res jsonb;
  v_status text;
  v_code text;
  v_paid uuid;
  v_paid_amount bigint;
  v_rate integer;
  v_desc text;
  v_gross boolean;
  v_try jsonb;
  v_calc jsonb;
  v_mismatch boolean := false;
begin
  -- final: the business is cancelled or deleted, the setting is off, or the cycle no longer waits (handled, or its billing
  -- not active)
  if exists (select 1 from public.organizations o where o.id = p_org and (o.deleted_at is not null or o.status = 'cancelled')) then
    return 'off';
  end if;
  select s.recurring_cycle_document into v_type from public.org_document_settings s where s.organization_id = p_org;
  if coalesce(v_type, 'none') not in ('tax_invoice', 'proforma') then
    return 'off';
  end if;
  select * into v_cycle from public.recurring_billing_cycles c where c.organization_id = p_org and c.id = p_cycle;
  if v_cycle.id is null then
    return 'off';
  end if;
  select * into v_b from public.recurring_billings b where b.organization_id = p_org and b.id = v_cycle.billing_id;
  if v_cycle.status <> 'due' or v_cycle.accounting_document_id is not null or v_b.status is distinct from 'active' then
    return 'off';
  end if;
  -- SUB-06 (review 2): a cycle paid by its automatic charge gets a tax invoice-receipt (a receipt where no VAT is charged)
  -- naming that payment, as LNK-04's payment_link_document; never a proforma or a plain tax invoice after the payment
  select r.payment_id into v_paid from public.recurring_charges r
   where r.organization_id = p_org and r.cycle_id = p_cycle and r.status = 'paid' and r.payment_id is not null
   order by r.attempt limit 1;
  if v_paid is not null then
    if not exists (select 1 from public.payments p
                    where p.organization_id = p_org and p.id = v_paid and p.status in ('recorded', 'confirmed')) then
      return 'off';
    end if;
    if not app.org_has_feature(p_org, 'payments') then
      return 'unavailable';
    end if;
    v_type := case when app.org_charges_vat(p_org) is false then 'receipt' else 'tax_invoice_receipt' end;
  end if;
  -- delta review 2 M-2: for now only (the business cannot write, a key is missing, the provider is not usable): the job asks
  -- nothing new; a cycle the sweep holds keeps waiting
  if not (app.org_writable(p_org) and app.org_has_feature(p_org, 'documents') and app.org_has_feature(p_org, 'recurring_billing')) then
    return 'unavailable';
  end if;
  v_provider := app.invoice_provider_of(p_org);
  if v_provider is null or not app.invoice_provider_usable(v_provider) then
    return 'unavailable';
  end if;
  -- the draft order's rule (app.recurring_cycle_order): the billing's live deal of the same customer
  select d.id into v_deal from public.deals d
   where d.organization_id = p_org and d.id = v_b.deal_id and d.deleted_at is null
     and d.contact_id is not distinct from v_b.contact_id
     and (v_b.company_id is null or d.company_id = v_b.company_id);
  select c.id into v_contact from public.contacts c
   where c.organization_id = p_org and c.id = v_b.contact_id and c.deleted_at is null;
  select co.id into v_company from public.companies co
   where co.organization_id = p_org and co.id = v_b.company_id and co.deleted_at is null;
  if v_company is null and v_contact is not null then
    select co.id into v_company from public.contacts c
      join public.companies co on co.organization_id = c.organization_id and co.id = c.company_id and co.deleted_at is null
     where c.organization_id = p_org and c.id = v_contact;
  end if;
  v_gross := v_b.prices_include_vat;
  if v_paid is null then
  -- the billing's lines; a percentage discount in agorot by app.document_totals' own half-up rounding
  select coalesce(jsonb_agg(jsonb_build_object(
           'description', left(btrim(l.description), 500), 'quantity', l.quantity, 'unit_price_agorot', l.unit_price_agorot,
           'discount_agorot', case
             when l.discount_agorot is not null then l.discount_agorot
             when l.discount_bp is not null
               then div(2 * div(2 * l.unit_price_agorot * (l.quantity * 1000) + 1000, 2000) * l.discount_bp + 10000, 20000)::bigint
             else 0 end,
           'vat_exempt', l.vat_exempt)
           || case when l.product_id is not null then jsonb_build_object('product_id', l.product_id) else '{}'::jsonb end
           order by l.position, l.id), '[]'::jsonb)
    into v_lines
    from public.recurring_billing_lines l where l.organization_id = p_org and l.billing_id = v_b.id;
  else
    -- delta review 3: after an automatic charge the document is the money charged, built from the cycle's own frozen figures
    -- (net, VAT, rate, total), never from the billing's lines as they are now: ONE line naming the billing and the period,
    -- in the form whose totals (app.document_totals, the issue request's own rule, at the rate of the document's day) equal
    -- the cycle's exactly, and the payment's amount. Otherwise refused (code amount_mismatch): the payer's task says so.
    select p.amount_agorot into v_paid_amount from public.payments p where p.organization_id = p_org and p.id = v_paid;
    v_desc := left(btrim(regexp_replace('חיוב חוזר: ' || coalesce(v_b.name, '') || ' · ' || to_char(v_cycle.cycle_on, 'DD/MM/YYYY')
                                        || ' - ' || to_char(v_cycle.period_end, 'DD/MM/YYYY'), '[[:cntrl:]]+', ' ', 'g')), 500);
    v_rate := case when v_type = 'receipt' then 0
                   else app.org_document_vat_rate(p_org, (now() at time zone app.intake_zone(
                          (select o.timezone from public.organizations o where o.id = p_org)))::date) end;
    v_mismatch := true;
    if v_rate is not null then
      for v_try in
        select x from jsonb_array_elements(case
          -- a receipt is the money received; a cycle with no VAT is one exempt line of its total
          when v_rate = 0 or v_cycle.vat_agorot = 0 then
            jsonb_build_array(jsonb_build_object('gross', false, 'lines', jsonb_build_array(jsonb_build_object(
              'description', v_desc, 'quantity', 1, 'unit_price_agorot', v_cycle.total_agorot, 'discount_agorot', 0,
              'vat_exempt', v_rate > 0))))
          -- a taxable cycle: its net before VAT, else its total with VAT included
          else jsonb_build_array(
            jsonb_build_object('gross', false, 'lines', jsonb_build_array(jsonb_build_object(
              'description', v_desc, 'quantity', 1, 'unit_price_agorot', v_cycle.net_agorot, 'discount_agorot', 0, 'vat_exempt', false))),
            jsonb_build_object('gross', true, 'lines', jsonb_build_array(jsonb_build_object(
              'description', v_desc, 'quantity', 1, 'unit_price_agorot', v_cycle.total_agorot, 'discount_agorot', 0, 'vat_exempt', false))))
            -- delta review (second) 4, third and fourth review: ONLY a cycle proved mixed, by its own exempt net frozen
            -- when it was made (recurring_billing_cycles.exempt_agorot), else, for a cycle made before that column, by the
            -- billing's lines on the cycle's day (app.recurring_billing_totals): a taxable line of the rest of the net plus
            -- an exempt line of exactly that exempt net; a fully taxable cycle is never split
            || coalesce((
              select jsonb_build_array(jsonb_build_object('gross', false, 'lines', jsonb_build_array(
                       jsonb_build_object('description', v_desc, 'quantity', 1,
                                          'unit_price_agorot', v_cycle.net_agorot - m.exempt, 'discount_agorot', 0, 'vat_exempt', false),
                       jsonb_build_object('description', left(v_desc, 480) || ' (פטור ממע"מ)', 'quantity', 1,
                                          'unit_price_agorot', m.exempt, 'discount_agorot', 0, 'vat_exempt', true))))
                from (select v_cycle.exempt_agorot as exempt
                       where v_cycle.exempt_agorot is not null
                      union all
                      select (bt ->> 'exempt_agorot')::bigint
                        from app.recurring_billing_totals(p_org, v_b.id, v_cycle.cycle_on) bt
                       where v_cycle.exempt_agorot is null) m
               where m.exempt > 0 and m.exempt < v_cycle.net_agorot), '[]'::jsonb)
          end) x
      loop
        v_calc := app.document_totals(v_try -> 'lines', v_rate, (v_try ->> 'gross')::boolean);
        if (v_calc ->> 'total_agorot')::bigint = v_cycle.total_agorot
           and (v_calc ->> 'total_agorot')::bigint = v_paid_amount
           and (v_type = 'receipt'
                or ((v_calc ->> 'vat_agorot')::bigint = v_cycle.vat_agorot
                    and (v_calc ->> 'net_total_agorot')::bigint = v_cycle.net_agorot
                    and (v_cycle.vat_agorot = 0 or v_cycle.vat_rate_bp = v_rate))) then
          v_lines := v_try -> 'lines';
          v_gross := (v_try ->> 'gross')::boolean;
          v_mismatch := false;
          exit;
        end if;
      end loop;
    end if;
  end if;

  -- delta review (second) 4: the business's VAT status is not set: its own code and task text
  if v_mismatch and v_paid is not null and v_rate is null then
    perform set_config('app.recurring_document_refusal', 'vat_unknown', true);
    raise warning 'crm-recurring-billings: cycle % document not made (vat_unknown)', p_cycle;
    v_res := jsonb_build_object('status', 'refused', 'code', 'recurring_charge:vat_unknown');
  elsif v_mismatch then
    perform set_config('app.recurring_document_refusal', 'amount_mismatch', true);
    raise warning 'crm-recurring-billings: cycle % document not made (amount_mismatch)', p_cycle;
    v_res := jsonb_build_object('status', 'refused', 'code', 'recurring_charge:amount_mismatch');
  else
  v_res := app.auto_invoice_issue(
    p_org, md5(case when v_paid is not null then 'recurring_charge_document:' || v_paid::text
                    else 'recurring_cycle_document:' || p_cycle::text end)::uuid,
    jsonb_build_object('kind', 'recurring_cycle', 'id', p_cycle, 'deal_id', v_deal, 'contact_id', v_contact,
                       'company_id', v_company, 'order_id', null, 'quote_id', null),
    jsonb_build_object('doc_type', v_type, 'prices_include_vat', v_gross, 'lines', v_lines)
      || case when v_paid is not null then jsonb_build_object('payment_ids', jsonb_build_array(v_paid)) else '{}'::jsonb end,
    'recurring_cycle', p_rep);
  end if;
  v_status := v_res ->> 'status';
  if v_status in ('pending', 'issued') then
    insert into public.recurring_billing_events (organization_id, billing_id, kind, effective_on)
    values (p_org, v_b.id, 'document_requested', v_cycle.cycle_on);
    update app.recurring_cycle_document_retries r set done_at = now(), outcome = 'requested'
     where r.organization_id = p_org and r.cycle_id = p_cycle and r.done_at is null;
    return 'requested';
  end if;
  v_code := coalesce(v_res ->> 'code', v_status);
  -- delta review M-a/M-b: a cap is temporary; the sweep asks again with the same key
  if v_code in ('invoice_issue:rate', 'invoice_issue:daily') then
    insert into app.recurring_cycle_document_retries (organization_id, cycle_id, billing_id, rep_id, next_at)
    values (p_org, p_cycle, v_b.id, p_rep, now() + interval '15 minutes')
    on conflict (organization_id, cycle_id) do nothing;
    return 'waiting';
  end if;
  insert into public.recurring_billing_events (organization_id, billing_id, kind, effective_on)
  values (p_org, v_b.id, 'document_not_made', v_cycle.cycle_on);
  update app.recurring_cycle_document_retries r set done_at = now(), outcome = 'not_made'
   where r.organization_id = p_org and r.cycle_id = p_cycle and r.done_at is null;
  -- delta review 2 L-3: counted for the run's one summary notice (rolled back with the billing's block)
  perform set_config('app.recurring_documents_not_made',
    (coalesce(nullif(current_setting('app.recurring_documents_not_made', true), '')::jsonb, '{}'::jsonb)
     || jsonb_build_object(p_org::text,
          coalesce((nullif(current_setting('app.recurring_documents_not_made', true), '')::jsonb ->> p_org::text)::integer, 0) + 1))::text,
    true);
  return 'not_made';
exception when others then
  -- lead's review L1: the job's per-billing block retries a deadlock, a serialization failure or a lock not taken
  if sqlstate in ('40P01', '40001', '55P03') then
    raise;
  end if;
  raise warning 'crm-recurring-billings: cycle % document request not made (SQLSTATE %)', p_cycle, sqlstate;
  return 'off';
end;
$$;
revoke all on function app.recurring_cycle_issue_document(uuid, uuid, uuid) from public, anon, authenticated, service_role;

-- ----------------------------------------------------------------------------
-- Review 1: "נגבה ידנית, לעצור ניסיונות". A payment recorder of a writable business who reads the billing stops the automatic
-- tries of a cycle collected by hand: the cycle is marked (app.recurring_cycle_stops), each charge of it that no try reached
-- yet is cancelled (code collected_by_hand), one a try may have reached ends unrecorded for an owner to check at the provider,
-- and the cycle's collection tasks close. Refused while a try is running now (hint recurring_charge:busy). Audited through
-- the charges' own audit trigger. The invoker wrapper reads the billing under the caller's RLS first.
-- ----------------------------------------------------------------------------
create or replace function app.recurring_charge_stop_cycle(p_org uuid, p_cycle uuid) returns jsonb
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_cycle public.recurring_billing_cycles;
  v_row record;
  v_c public.recurring_charges;
  v_stopped integer := 0;
  v_jobs uuid[];
  v_job_status text;
  v_job_attempts integer;
begin
  if auth.uid() is null or not (app.can_record_payments(p_org) and app.org_writable(p_org)) then
    raise exception 'not permitted' using errcode = '42501';
  end if;
  select * into v_cycle from public.recurring_billing_cycles c where c.organization_id = p_org and c.id = p_cycle;
  if v_cycle.id is null then
    raise exception 'not found' using errcode = 'P0001', hint = 'recurring_billing:not_found';
  end if;
  -- delta review 1: the job rows first, locked FOR UPDATE, then the charges (the worker's order: job, then charge). Under READ
  -- COMMITTED a locked read returns the job row as last committed, and waits for a claim that holds it, so a try that started
  -- is seen running (refused) and a try that was made is seen in attempts (the charge then ends unrecorded, for an owner to
  -- check at the provider). Never judged from an unlocked read of the job.
  select coalesce(array_agg(x.id), '{}') into v_jobs
    from (select j.id from app.jobs j
           where j.id in (select r.job_id from public.recurring_charges r
                           where r.organization_id = p_org and r.cycle_id = p_cycle and r.status = 'pending' and r.job_id is not null)
           order by j.id
             for update of j) x;
  -- the cycle is marked stopped first, so no try ended below asks the rep to collect by hand (fourth review 6)
  insert into app.recurring_cycle_stops (organization_id, cycle_id, billing_id, stopped_by)
  values (p_org, p_cycle, v_cycle.billing_id, auth.uid())
  on conflict (organization_id, cycle_id) do nothing;
  for v_row in
    select r.id, r.job_id
      from public.recurring_charges r
     where r.organization_id = p_org and r.cycle_id = p_cycle and r.status = 'pending'
     order by r.attempt
       for update of r
  loop
    select * into v_c from public.recurring_charges r where r.id = v_row.id;
    -- delta review (second) 3: a charge whose job row is gone: nothing tells whether it reached the provider; never busy
    if v_row.job_id is null or not exists (select 1 from app.jobs j where j.id = v_row.job_id) then
      -- third review 4: no job was ever named, so no try was made: cancelled; a named job that is gone may have tried
      perform app.recurring_charge_end(v_c, case when v_row.job_id is null then 'cancelled' else 'unrecorded' end, 'job_missing');
      v_stopped := v_stopped + 1;
      continue;
    end if;
    if not (v_row.job_id = any (v_jobs)) then
      -- a try opened after the jobs were locked: ask again
      raise exception 'a charge of this cycle is running now' using errcode = 'P0001', hint = 'recurring_charge:busy';
    end if;
    select j.status, j.attempts into v_job_status, v_job_attempts from app.jobs j where j.id = v_row.job_id;
    if v_job_status = 'running' then
      raise exception 'a charge of this cycle is running now' using errcode = 'P0001', hint = 'recurring_charge:busy';
    end if;
    perform app.recurring_charge_end(v_c, case when coalesce(v_job_attempts, 0) > 0 then 'unrecorded' else 'cancelled' end,
                                     'collected_by_hand');
    v_stopped := v_stopped + 1;
  end loop;
  -- delta review (second) 6: the task rows locked in id order first
  perform 1 from public.tasks t
   where t.organization_id = p_org and t.status = 'open' and t.deleted_at is null
     and t.id in (select r.task_id from public.recurring_charges r
                   where r.organization_id = p_org and r.cycle_id = p_cycle and r.task_id is not null)
   order by t.id
     for update of t;
  update public.tasks t set status = 'done', outcome = 'נסגרה: נגבה ידנית'
   where t.organization_id = p_org and t.status = 'open' and t.deleted_at is null
     and t.id in (select r.task_id from public.recurring_charges r
                   where r.organization_id = p_org and r.cycle_id = p_cycle and r.task_id is not null);
  return jsonb_build_object('stopped', v_stopped);
end;
$$;
revoke all on function app.recurring_charge_stop_cycle(uuid, uuid) from public, anon, service_role;
-- granted to authenticated for its invoker wrapper only (schema app is not in the API)
grant execute on function app.recurring_charge_stop_cycle(uuid, uuid) to authenticated;

create or replace function public.recurring_charge_stop(p_org uuid, p_cycle uuid) returns jsonb
language plpgsql volatile security invoker
set search_path = ''
as $$
begin
  if not exists (select 1 from public.recurring_billing_cycles c
                   join public.recurring_billings b on b.organization_id = c.organization_id and b.id = c.billing_id
                  where c.organization_id = p_org and c.id = p_cycle) then
    raise exception 'not found' using errcode = 'P0001', hint = 'recurring_billing:not_found';
  end if;
  return app.recurring_charge_stop_cycle(p_org, p_cycle);
end;
$$;
revoke all on function public.recurring_charge_stop(uuid, uuid) from public, anon, service_role;
grant execute on function public.recurring_charge_stop(uuid, uuid) to authenticated;

-- ----------------------------------------------------------------------------
-- Review 7: the provider's hosted page for the customer, read by payment recorders only (it lets anyone who holds it save a
-- card on the billing). The newest ready page of the billing while the method row says ready. The invoker wrapper reads the
-- billing under the caller's RLS first.
-- ----------------------------------------------------------------------------
create or replace function app.recurring_charge_page_link_of(p_org uuid, p_billing uuid) returns text
language plpgsql stable security definer
set search_path = ''
as $$
begin
  if auth.uid() is null or not app.can_record_payments(p_org) then
    return null;
  end if;
  return (select s.hosted_url from app.recurring_charge_setups s
           where s.organization_id = p_org and s.billing_id = p_billing and s.status = 'page_ready' and s.hosted_url is not null
             and exists (select 1 from public.recurring_charge_methods m
                          where m.organization_id = p_org and m.billing_id = p_billing and m.page_status = 'ready')
           order by s.finished_at desc nulls last, s.created_at desc
           limit 1);
end;
$$;
revoke all on function app.recurring_charge_page_link_of(uuid, uuid) from public, anon, service_role;
grant execute on function app.recurring_charge_page_link_of(uuid, uuid) to authenticated;

create or replace function public.recurring_charge_page_link(p_org uuid, p_billing uuid) returns text
language plpgsql stable security invoker
set search_path = ''
as $$
begin
  if not exists (select 1 from public.recurring_billings b where b.organization_id = p_org and b.id = p_billing) then
    return null;
  end if;
  return app.recurring_charge_page_link_of(p_org, p_billing);
end;
$$;
revoke all on function public.recurring_charge_page_link(uuid, uuid) from public, anon, service_role;
grant execute on function public.recurring_charge_page_link(uuid, uuid) to authenticated;

create or replace function app.recurring_charges_mark_stale(p_limit integer default 500) returns integer
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_row record;
  v_c public.recurring_charges;
  v_count integer := 0;
begin
  -- the job rows first, then the charges (the worker's order); a row the worker holds is skipped
  for v_row in
    select r.id,
           case when j.status in ('queued', 'failed') and coalesce(j.attempts, 0) = 0 then 'stalled'
                -- delta review 5: tried, then stranded in the queue (or, second 3, its lease ran out 6 hours ago and no
                -- worker took it back): the try may have reached the provider
                when j.status in ('queued', 'failed', 'running') then 'stalled_tried'
                when j.status = 'dead' or j.attempts > 1 then 'alarm' else 'refused' end as kind
      from public.recurring_charges r
      join app.jobs j on j.id = r.job_id
     where r.status = 'pending'
       and (j.status in ('dead', 'refused')
            -- review 4: still waiting in the queue 6 hours after it was due: no worker takes it (delta review 5: also one
            -- tried once and then stranded)
            or (j.status in ('queued', 'failed') and j.next_run_at < now() - interval '6 hours')
            or (j.status = 'running' and j.locked_until < now() - interval '6 hours'))
     order by r.created_at
     limit greatest(coalesce(p_limit, 500), 1)
       for update of j, r skip locked
  loop
    select * into v_c from public.recurring_charges r where r.id = v_row.id;
    perform app.recurring_charge_end(v_c, case when v_row.kind in ('alarm', 'stalled_tried') then 'unrecorded' else 'cancelled' end,
                                     case v_row.kind when 'alarm' then 'job_dead' when 'refused' then 'job_refused' else 'job_stalled' end);
    -- a stalled job is ended too, so no worker takes it later
    if v_row.kind in ('stalled', 'stalled_tried') then
      update app.jobs j set status = 'refused', finished_at = now(), last_error = 'refused:job_stalled', lease_id = null,
                            locked_until = null
       where j.id = v_c.job_id and j.status in ('queued', 'failed', 'running');
    end if;
    v_count := v_count + 1;
  end loop;
  -- delta review (second) 3: a pending charge whose job row is gone (older than an hour, so never one being made now): it
  -- may have reached the provider; unrecorded, for an owner to check
  for v_row in
    select r.id from public.recurring_charges r
     where r.status = 'pending' and r.created_at < now() - interval '1 hour'
       and (r.job_id is null or not exists (select 1 from app.jobs j where j.id = r.job_id))
     order by r.created_at
     limit greatest(coalesce(p_limit, 500), 1)
       for update of r skip locked
  loop
    select * into v_c from public.recurring_charges r where r.id = v_row.id;
    -- third review 4: never a job named = never tried: cancelled
    perform app.recurring_charge_end(v_c, case when v_c.job_id is null then 'cancelled' else 'unrecorded' end, 'job_missing');
    v_count := v_count + 1;
  end loop;
  return v_count;
end;
$$;
revoke all on function app.recurring_charges_mark_stale(integer) from public, anon, authenticated, service_role;

-- one notice and one rep task, once per billing, kind and date; true when sent now
create or replace function app.recurring_billing_notice_once(p_org uuid, p_billing uuid, p_kind text, p_on date, p_title text,
                                                            p_body text, p_task_title text, p_task text) returns boolean
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_new boolean;
begin
  insert into app.recurring_billing_notices (billing_id, organization_id, kind, on_date)
  values (p_billing, p_org, p_kind, p_on)
  on conflict (billing_id, kind, on_date) do nothing
  returning true into v_new;
  if v_new is null then
    return false;
  end if;
  perform app.recurring_charge_notice(p_org, p_title, p_body);
  perform app.recurring_charge_task(p_org, p_billing, p_task_title, p_task);
  return true;
end;
$$;
revoke all on function app.recurring_billing_notice_once(uuid, uuid, text, date, text, text, text, text) from public, anon, authenticated, service_role;

create or replace function app.send_recurring_billing_notices(p_orgs uuid[] default null, p_limit integer default 500) returns integer
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_row record;
  v_sent integer := 0;
  v_end date;
  v_card date;
begin
  for v_row in
    select b.organization_id, b.id, b.name, b.cycle, b.start_date, b.end_date, b.commitment_months, b.next_cycle_on,
           t0.today, coalesce(s.recurring_notice_days, 30) as days,
           m.enabled, m.card_exp_month, m.card_exp_year,
           exists (select 1 from public.recurring_billing_cycles c
                    where c.organization_id = b.organization_id and c.billing_id = b.id) as has_cycle
      from public.recurring_billings b
      join public.organizations o on o.id = b.organization_id
      cross join lateral (select app.intake_zone(o.timezone) as zone, (now() at time zone app.intake_zone(o.timezone))::date as today) t0
      left join public.org_document_settings s on s.organization_id = b.organization_id
      left join public.recurring_charge_methods m on m.organization_id = b.organization_id and m.billing_id = b.id
     where (p_orgs is null or b.organization_id = any (p_orgs))
       and b.status = 'active'
       and (now() at time zone t0.zone)::time >= time '08:00'
       and app.org_writable(b.organization_id)
       and app.org_has_feature(b.organization_id, 'recurring_billing')
     order by b.organization_id, b.id
  loop
    exit when v_sent >= greatest(coalesce(p_limit, 500), 1);
    -- the commitment's last day
    if v_row.days > 0 and v_row.commitment_months > 0 then
      v_end := (v_row.start_date + make_interval(months => v_row.commitment_months))::date - 1;
      if v_row.today between v_end - v_row.days and v_end
         and app.recurring_billing_notice_once(v_row.organization_id, v_row.id, 'commitment_end', v_end,
               'התחייבות של חיוב חוזר מסתיימת',
               'תקופת ההתחייבות של חיוב חוזר מסתיימת ב-' || to_char(v_end, 'DD/MM/YYYY') || '. לנציג נוצרה משימה לדבר עם הלקוח.',
               'סוף התחייבות: ' || v_row.name,
               'תקופת ההתחייבות מסתיימת ב-' || to_char(v_end, 'DD/MM/YYYY') || '. לדבר עם הלקוח על המשך החיוב.') then
        v_sent := v_sent + 1;
      end if;
    end if;
    -- a yearly renewal (a billing that already had a cycle)
    if v_row.days > 0 and v_row.cycle = 'yearly' and v_row.has_cycle and v_row.next_cycle_on is not null
       and (v_row.end_date is null or v_row.next_cycle_on <= v_row.end_date)
       and v_row.today between v_row.next_cycle_on - v_row.days and v_row.next_cycle_on - 1
       and app.recurring_billing_notice_once(v_row.organization_id, v_row.id, 'yearly_renewal', v_row.next_cycle_on,
             'חידוש שנתי של חיוב חוזר',
             'חיוב חוזר שנתי מתחדש ב-' || to_char(v_row.next_cycle_on, 'DD/MM/YYYY') || '. לנציג נוצרה משימה לעדכן את הלקוח.',
             'חידוש שנתי: ' || v_row.name,
             'החיוב השנתי מתחדש ב-' || to_char(v_row.next_cycle_on, 'DD/MM/YYYY') || '. לעדכן את הלקוח לפני החידוש.') then
      v_sent := v_sent + 1;
    end if;
    -- the saved card's expiry (a billing charged automatically)
    if coalesce(v_row.enabled, false) and v_row.card_exp_year is not null
       and app.org_has_feature(v_row.organization_id, 'recurring_auto_charge') then
      v_card := app.recurring_card_last_day(v_row.card_exp_year, v_row.card_exp_month);
      if v_row.today between v_card - 30 and v_card
         and app.recurring_billing_notice_once(v_row.organization_id, v_row.id, 'card_expiry', v_card,
               'כרטיס אשראי של חיוב חוזר עומד לפוג',
               'הכרטיס השמור של חיוב חוזר בחיוב אוטומטי בתוקף עד ' || lpad(v_row.card_exp_month::text, 2, '0') || '/'
               || v_row.card_exp_year::text || '. לנציג נוצרה משימה לבקש מהלקוח לעדכן אותו.',
               'כרטיס עומד לפוג: ' || v_row.name,
               'הכרטיס השמור לחיוב האוטומטי בתוקף עד ' || lpad(v_row.card_exp_month::text, 2, '0') || '/' || v_row.card_exp_year::text
               || '. לשלוח ללקוח דף תשלום לעדכון הכרטיס מדף החיוב החוזר ("שליחת דף תשלום ללקוח").') then
        v_sent := v_sent + 1;
      end if;
    end if;
  end loop;
  return v_sent;
end;
$$;
revoke all on function app.send_recurring_billing_notices(uuid[], integer) from public, anon, authenticated, service_role;

create or replace function app.run_recurring_charge_upkeep() returns integer
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_count integer := 0;
begin
  if not pg_try_advisory_xact_lock(hashtextextended('recurring_charge_upkeep', 0)) then
    return 0;
  end if;
  v_count := app.recurring_charges_mark_stale();
  v_count := v_count + app.send_recurring_billing_notices();
  return v_count;
end;
$$;
revoke all on function app.run_recurring_charge_upkeep() from public, anon, authenticated, service_role;

do $$
begin
  if exists (select 1 from pg_extension where extname = 'pg_cron') then
    perform cron.schedule('crm-recurring-charge-upkeep', '53 1,3-23 * * *', 'select app.run_recurring_charge_upkeep();');
  end if;
end;
$$;
