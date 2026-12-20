-- =============================================================================
-- SUB-06, owner's answer (803) ב (20 December 2026): a company's recurring billing whose deal has a contact is charged, and
-- the payment is recorded on the deal AND that deal's contact
-- =============================================================================
-- 021527's app.recurring_charge_payer took the billing's live contact and its live deal of the same customer: the deal's
-- contact had to equal the billing's contact (null for a company's billing), so a company's billing whose deal names a
-- contact had no payer (`no_payer`) and was never charged automatically, while that is the common B2B case. Now, ONLY for a
-- billing with no contact of its own, the live deal of the billing's company is the payer's deal whatever contact it names,
-- and that contact is the payer's contact while it is live; a binned deal contact leaves the deal alone (as 021527 already
-- does for a binned own contact, and as a deal with no contact already works). The ONE confirmed credit payment of a paid
-- charge (app.recurring_charge_paid, unchanged) therefore sits on the deal and the contact, as a contact's billing records it
-- on its contact and deal, so the rule "a payment sits with who paid" and PAY-02's same customer keep working. A billing with
-- a contact of its own is 021527's, unchanged; `no_payer` stays for a binned deal, a deal of another company, or no deal.
-- app.recurring_cycle_issue_document (021528's body) takes, after an automatic charge, the document's deal from the payment it
-- names (while live); for a billing with no contact of its own the document goes to the COMPANY (contact null, so it carries
-- the company's billing details and external_ref company:<id>, as a cycle collected by hand), while a contact's billing keeps
-- the payment's live contact (the same records as before). Without a paid charge it keeps 021391's rule. The claim, the
-- record, the close, the webhook, the setup and auto_on read the payer through app.recurring_charge_payer and are not
-- redefined. The card-update notice (021544) already goes to the deal's contact of a billing without one, the same person.
-- No new grant: both are definer functions no role may execute. No statement starts with drop; nothing is deleted; no
-- escaped code points; safe to run twice.

-- the payer of a billing's charge: its live contact and its live deal of the same customer; for a billing with no contact,
-- owner (803) ב, its live deal of the billing's company and that deal's contact while live (a binned one = the deal alone);
-- null when neither exists (a payment belongs to a deal or a contact)
create or replace function app.recurring_charge_payer(p_org uuid, p_billing uuid) returns jsonb
language sql stable security definer
set search_path = ''
as $$
  select case when x.contact_id is null and x.deal_id is null then null
              else jsonb_build_object('contact_id', x.contact_id, 'deal_id', x.deal_id) end
    from (
      select coalesce(
               (select c.id from public.contacts c
                 where c.organization_id = p_org and c.id = b.contact_id and c.deleted_at is null),
               case when b.contact_id is null then
                 (select c.id from public.contacts c
                   where c.organization_id = p_org and c.id = dd.contact_id and c.deleted_at is null) end) as contact_id,
             dd.id as deal_id
        from public.recurring_billings b
        left join lateral (
          select d.id, d.contact_id from public.deals d
           where d.organization_id = p_org and d.id = b.deal_id and d.deleted_at is null
             and (b.company_id is null or d.company_id = b.company_id)
             and (d.contact_id is not distinct from b.contact_id or b.contact_id is null)
        ) dd on true
       where b.organization_id = p_org and b.id = p_billing
    ) x
$$;
revoke all on function app.recurring_charge_payer(uuid, uuid) from public, anon, authenticated, service_role;

-- A cycle's server document: 021528's body; after an automatic charge the deal is the payment's, and a billing with no contact
-- of its own is invoiced to its company (owner (803) ב)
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
  if v_paid is null then
  -- the draft order's rule (app.recurring_cycle_order): the billing's live deal of the same customer
  select d.id into v_deal from public.deals d
   where d.organization_id = p_org and d.id = v_b.deal_id and d.deleted_at is null
     and d.contact_id is not distinct from v_b.contact_id
     and (v_b.company_id is null or d.company_id = v_b.company_id);
  select c.id into v_contact from public.contacts c
   where c.organization_id = p_org and c.id = v_b.contact_id and c.deleted_at is null;
  else
    -- owner (803) ב: after an automatic charge the document's deal is the payment's (while live), so the payment it names is
    -- the same customer's (PAY-02); a billing with no contact of its own is invoiced to its COMPANY (no contact: the
    -- company's billing details and external_ref company:<id>, as a cycle collected by hand), though its payment sits on the
    -- deal's contact too; a contact's billing keeps the payment's live contact
    select d.id into v_deal from public.deals d
      join public.payments p on p.organization_id = d.organization_id and p.deal_id = d.id
     where p.organization_id = p_org and p.id = v_paid and d.deleted_at is null;
    if v_b.contact_id is not null then
      select c.id into v_contact from public.contacts c
        join public.payments p on p.organization_id = c.organization_id and p.contact_id = c.id
       where p.organization_id = p_org and p.id = v_paid and c.deleted_at is null;
    end if;
  end if;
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
