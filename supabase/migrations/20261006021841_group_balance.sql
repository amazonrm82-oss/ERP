-- =============================================================================
-- BAL-05: combined balance of a company with its branches and subsidiaries (CON-07's "שייכת ל" tree)
-- =============================================================================
-- Spec (SPEC-ADDITIONS, BAL-05, wave 5). A NEW plan key `group_balance` (flag), OFF in every plan and in
-- app.plan_key_defaults() until the owner assigns it (mirrored by PLAN_VALUES / PLAN_KEY_FALLBACK in src/lib/plan-keys.ts;
-- unit test plan-keys reads this file). Not in public.plans_public (no capability card yet; test 344's pin unchanged).
--
-- Design (lead's choices):
-- * The group = the company and every company under it through companies.parent_company_id (CON-07; at most 10 levels
--   below it), companies in the recycle bin left out below the root (as the card's list of companies under it).
-- * Each company's scope is BAL-01's (public.customer_ledger; keep in step): the company's own documents, and the documents
--   and payments of its contacts (primary company) and of its deals. The group's scope is the union, so a document or
--   payment is counted once. Debt = BAL-02's rule (public.customer_debt_summary; keep in step): active tax invoices,
--   proformas and positive opening balances with a balance from public.money_allocation_state, history-import documents
--   left out (DOC-12); overdue = due before today in the business zone; BAL-03's buckets. Credit = PAY-03's (a payment's
--   public.payment_credit, recorded/confirmed) plus GAP-12's negative opening balances (app.opening_credit_left).
-- * Per company, each row is shown under ONE company of the group: the document's own company, else its contact's company,
--   else its deal's company, the first that is in the group (a payment: its contact's company, else its deal's), so the
--   rows add up to the totals.
-- * Rights and keys: BAL-01's (app.can_record_payments; `balances`, `documents`, `payments`) and the new `group_balance`.
-- * Partial rule (BAL-01's answer (3) ב): when the caller does not read every company of the group or every money row of
--   its scope (counted by the definer app.company_group_counts, counts only), the answer is partial: the names of the
--   companies the caller reads and no figure of any kind.
-- * At most 200 companies in a group (else `too_many`, no figures).
-- public.company_group_balance is security INVOKER (RLS decides) with jit off, like every large money report.
-- No destructive statement, no row removal, no escaped code point; every statement is safe to run twice.

-- ----------------------------------------------------------------------------
-- The plan key: off everywhere
-- ----------------------------------------------------------------------------
with delta as (
  select e.key, e.value as v
    from jsonb_each($delta$
{
  "personal": { "limits": {}, "features": { "group_balance": false } },
  "basic": { "limits": {}, "features": { "group_balance": false } },
  "pro": { "limits": {}, "features": { "group_balance": false } },
  "business": { "limits": {}, "features": { "group_balance": false } }
}
$delta$::jsonb) e
)
update public.plans p
   set limits = p.limits || (d.v -> 'limits'),
       features = p.features || (d.v -> 'features')
  from delta d
 where p.key = d.key
   and (p.limits, p.features) is distinct from (p.limits || (d.v -> 'limits'), p.features || (d.v -> 'features'));

-- Any other plan (the hidden free plan, a plan added in the admin panel) gets the key off; a plan's own value is kept.
update public.plans p
   set features = jsonb_build_object('group_balance', false) || coalesce(p.features, '{}'::jsonb)
 where not (coalesce(p.features, '{}'::jsonb) ? 'group_balance');

-- app.plan_key_defaults: 021675's body (commissions) plus "group_balance": false
CREATE OR REPLACE FUNCTION app.plan_key_defaults()
 RETURNS jsonb
 LANGUAGE sql
 IMMUTABLE
 SET search_path TO ''
AS $function$
  select $json$
{
  "features": {
    "products": false,
    "price_lists": false,
    "discounts": false,
    "quotes": false,
    "orders": false,
    "documents": false,
    "payments": false,
    "balances": false,
    "collection": false,
    "money_waiting": false,
    "consents": false,
    "segments": false,
    "goals": false,
    "granular_permissions": false,
    "booking_page": false,
    "business_card": false,
    "qr_codes": false,
    "site_widget": false,
    "retention": false,
    "remove_built_with": false,
    "payment_links": false,
    "instant_reply": false,
    "auto_reassign": false,
    "dashboards": false,
    "goals_per_rep": false,
    "booking_team_pages": false,
    "lead_distribution": false,
    "campaign_costs": false,
    "punch_cards": false,
    "meta_leads": false,
    "meeting_reminders": false,
    "signatures": false,
    "sms": false,
    "review_requests": false,
    "public_page": false,
    "money_waiting_actions": false,
    "recurring_billing": false,
    "prefill_links": false,
    "daily_digest": false,
    "quote_reminders": false,
    "validation_rules": false,
    "computed_fields": false,
    "branches": false,
    "automation_flows": false,
    "approvals": false,
    "record_sharing": false,
    "api_access": false,
    "webhook_intake": false,
    "whatsapp_inbox": false,
    "email_inbound": false,
    "ad_platforms": false,
    "recurring_auto_charge": false,
    "email_tracking": false,
    "accountant_access": false,
    "expenses": false,
    "customer_prices": false,
    "bulk_price_update": false,
    "coupons": false,
    "stage_checklists": false,
    "call_scripts": false,
    "forecast_categories": false,
    "hebrew_dates": false,
    "nps_surveys": false,
    "referral_links": false,
    "quote_alternatives": false,
    "order_delivery": false,
    "commissions": false,
    "group_balance": false
  },
  "limits": {
    "max_products": 0,
    "max_price_lists": 0,
    "max_quote_templates": 0,
    "max_booking_pages": 0,
    "max_booking_pages_per_user": 0,
    "max_segments": 0,
    "max_qr_codes": 0,
    "max_pdf_per_month": 0,
    "max_customer_emails_per_month": 0,
    "max_customer_emails_per_day": 0,
    "max_custom_reports": 0,
    "max_custom_objects": 0,
    "max_teams": 0,
    "max_whatsapp_numbers": 0,
    "view_seats_per_paid_seat": 0,
    "max_site_widgets": 0,
    "max_business_cards_per_user": 0,
    "max_booking_team_pages": 0,
    "ai_credits_per_month": 0,
    "ai_credits_per_user_per_month": 0,
    "max_signatures_per_month": 0,
    "max_sms_per_month": 0,
    "max_quotes_per_month": 0,
    "max_api_requests_per_minute": 0,
    "max_api_requests_per_day": 0
  }
}
$json$::jsonb
$function$;
revoke all on function app.plan_key_defaults() from public, anon, authenticated;

-- ----------------------------------------------------------------------------
-- The full counts of a group (definer, counts only): its companies and the money rows of its scope
-- ----------------------------------------------------------------------------
create or replace function app.company_group_counts(p_org uuid, p_company uuid)
returns jsonb
language plpgsql stable security definer
set search_path = ''
as $$
declare
  v_fam uuid[];
  v_contacts uuid[];
  v_deals uuid[];
  v_rows bigint;
begin
  if p_org is null or p_company is null or not app.can_record_payments(p_org) then
    return null;
  end if;
  -- the group without RLS: the root and every live company under it, 10 levels at most (CON-07's tree depth)
  with recursive fam(id, depth) as (
    select c.id, 0 from public.companies c where c.organization_id = p_org and c.id = p_company
    union
    select k.id, f.depth + 1
      from public.companies k join fam f on k.parent_company_id = f.id
     where k.organization_id = p_org and k.deleted_at is null and f.depth < 10
  )
  select coalesce(array_agg(distinct id), '{}') into v_fam from fam;
  if cardinality(v_fam) = 0 or cardinality(v_fam) > 200 then
    return jsonb_build_object('companies', cardinality(v_fam), 'rows', null);
  end if;
  v_contacts := array(select c.id from public.contacts c where c.organization_id = p_org and c.company_id = any (v_fam));
  v_deals := array(select d.id from public.deals d where d.organization_id = p_org and d.company_id = any (v_fam));
  select (select count(*) from public.accounting_documents d
           where d.organization_id = p_org
             and (d.company_id = any (v_fam) or d.contact_id = any (v_contacts) or d.deal_id = any (v_deals)))
       + (select count(*) from public.payments p
           where p.organization_id = p_org
             and (p.contact_id = any (v_contacts) or p.deal_id = any (v_deals)))
    into v_rows;
  return jsonb_build_object('companies', cardinality(v_fam), 'rows', v_rows);
end;
$$;
revoke all on function app.company_group_counts(uuid, uuid) from public, anon, authenticated, service_role;
-- public.company_group_balance is invoker, so the caller runs this
grant execute on function app.company_group_counts(uuid, uuid) to authenticated;

-- ----------------------------------------------------------------------------
-- BAL-05: the group's combined balance (invoker: RLS decides)
-- ----------------------------------------------------------------------------
create or replace function public.company_group_balance(p_org uuid, p_company uuid)
returns jsonb
language plpgsql stable security invoker
set search_path = ''
set jit = off
as $$
declare
  v_counts jsonb;
  v_fam uuid[];
  v_contacts uuid[];
  v_deals uuid[];
  v_seen bigint;
  v_today date;
  v_out jsonb;
begin
  if not app.can_record_payments(p_org)
     or not (app.org_has_feature(p_org, 'balances') and app.org_has_feature(p_org, 'documents')
             and app.org_has_feature(p_org, 'payments')) then
    return jsonb_build_object('allowed', false);
  end if;
  if not app.org_has_feature(p_org, 'group_balance') then
    return jsonb_build_object('allowed', false, 'feature', false);
  end if;
  -- the root as the caller reads it
  if not exists (select 1 from public.companies c where c.organization_id = p_org and c.id = p_company) then
    return jsonb_build_object('allowed', false);
  end if;

  v_counts := app.company_group_counts(p_org, p_company);
  if v_counts is null then
    return jsonb_build_object('allowed', false);
  end if;
  if (v_counts ->> 'companies')::int > 200 then
    return jsonb_build_object('allowed', true, 'partial', false, 'too_many', true,
                              'companies_count', (v_counts ->> 'companies')::int);
  end if;

  -- the group as the caller reads it (a hidden company also hides what is under it)
  with recursive fam(id, depth) as (
    select c.id, 0 from public.companies c where c.organization_id = p_org and c.id = p_company
    union
    select k.id, f.depth + 1
      from public.companies k join fam f on k.parent_company_id = f.id
     where k.organization_id = p_org and k.deleted_at is null and f.depth < 10
  )
  select coalesce(array_agg(distinct id), '{}') into v_fam from fam;
  v_contacts := array(select c.id from public.contacts c where c.organization_id = p_org and c.company_id = any (v_fam));
  v_deals := array(select d.id from public.deals d where d.organization_id = p_org and d.company_id = any (v_fam));
  select (select count(*) from public.accounting_documents d
           where d.organization_id = p_org
             and (d.company_id = any (v_fam) or d.contact_id = any (v_contacts) or d.deal_id = any (v_deals)))
       + (select count(*) from public.payments p
           where p.organization_id = p_org
             and (p.contact_id = any (v_contacts) or p.deal_id = any (v_deals)))
    into v_seen;

  if cardinality(v_fam) < (v_counts ->> 'companies')::int or v_seen < coalesce((v_counts ->> 'rows')::bigint, 0) then
    -- partial (BAL-01's answer (3) ב): the companies the caller reads, no figure of any kind
    return jsonb_build_object(
      'allowed', true,
      'partial', true,
      'companies', coalesce((
        select jsonb_agg(jsonb_build_object('id', c.id, 'name', c.name, 'parent_id', c.parent_company_id)
                         order by c.id = p_company desc, lower(c.name), c.id)
          from public.companies c where c.organization_id = p_org and c.id = any (v_fam)), '[]'::jsonb));
  end if;

  select (now() at time zone coalesce(o.timezone, 'Asia/Jerusalem'))::date into v_today
    from public.organizations o where o.id = p_org;

  with docs as (
    -- BAL-02's debt documents (customer_debt_summary; keep in step), once each, under one company of the group
    select d.id, d.due_date,
           coalesce(case when d.company_id = any (v_fam) then d.company_id end, ct.company_id, dl.company_id) as owner_company
      from public.accounting_documents d
      left join public.contacts ct
        on ct.organization_id = p_org and ct.id = d.contact_id and ct.company_id = any (v_fam)
      left join public.deals dl
        on dl.organization_id = p_org and dl.id = d.deal_id and dl.company_id = any (v_fam)
     where d.organization_id = p_org
       and d.doc_type in ('tax_invoice', 'proforma', 'opening_balance') and d.status = 'active' and d.amount_agorot > 0
       and d.imported_at is null
       and (d.company_id = any (v_fam) or d.contact_id = any (v_contacts) or d.deal_id = any (v_deals))
  ),
  open_docs as (
    select d.id, d.owner_company, d.due_date, s.balance, (v_today - d.due_date) as days_late
      from docs d
      join (select (x ->> 'id')::uuid as id, coalesce((x ->> 'balance')::bigint, 0) as balance
              from jsonb_array_elements(public.money_allocation_state(p_org, (select coalesce(array_agg(id), '{}'::uuid[]) from docs),
                                                                      '{}'::uuid[]) -> 'documents') x) s on s.id = d.id
     where s.balance > 0
  ),
  credits as (
    -- PAY-03's payment credit, under the payment's contact's company, else its deal's
    select coalesce(ct.company_id, dl.company_id) as owner_company, public.payment_credit(p) as credit
      from public.payments p
      left join public.contacts ct
        on ct.organization_id = p_org and ct.id = p.contact_id and ct.company_id = any (v_fam)
      left join public.deals dl
        on dl.organization_id = p_org and dl.id = p.deal_id and dl.company_id = any (v_fam)
     where p.organization_id = p_org and p.status in ('recorded', 'confirmed')
       and (p.contact_id = any (v_contacts) or p.deal_id = any (v_deals))
    union all
    -- GAP-12's negative opening balances
    select coalesce(case when d.company_id = any (v_fam) then d.company_id end, ct.company_id, dl.company_id),
           app.opening_credit_left(p_org, d.id)
      from public.accounting_documents d
      left join public.contacts ct
        on ct.organization_id = p_org and ct.id = d.contact_id and ct.company_id = any (v_fam)
      left join public.deals dl
        on dl.organization_id = p_org and dl.id = d.deal_id and dl.company_id = any (v_fam)
     where d.organization_id = p_org and d.doc_type = 'opening_balance' and d.status = 'active' and d.amount_agorot < 0
       and (d.company_id = any (v_fam) or d.contact_id = any (v_contacts) or d.deal_id = any (v_deals))
  ),
  credit_pos as (
    select c.owner_company, c.credit::bigint as credit from credits c where c.credit > 0
  ),
  per_company as (
    select c.id, c.name, c.parent_company_id,
           coalesce((select sum(o.balance) from open_docs o where o.owner_company = c.id), 0)::bigint as open_debt,
           coalesce((select sum(o.balance) from open_docs o where o.owner_company = c.id and o.due_date < v_today), 0)::bigint
             as overdue_debt,
           coalesce((select sum(k.credit) from credit_pos k where k.owner_company = c.id), 0)::bigint as credit
      from public.companies c
     where c.organization_id = p_org and c.id = any (v_fam)
  )
  select jsonb_build_object(
    'allowed', true,
    'partial', false,
    'today', v_today,
    'companies_count', cardinality(v_fam),
    'open_debt', coalesce((select sum(o.balance) from open_docs o), 0)::bigint,
    'open_documents', (select count(*) from open_docs),
    'overdue_debt', coalesce((select sum(o.balance) from open_docs o where o.due_date < v_today), 0)::bigint,
    'overdue_documents', (select count(*) from open_docs o where o.due_date < v_today),
    'credit', coalesce((select sum(k.credit) from credit_pos k), 0)::bigint,
    'aging', (select jsonb_build_object(
      'current', coalesce(sum(o.balance) filter (where o.days_late is null or o.days_late <= 0), 0)::bigint,
      'd1_30', coalesce(sum(o.balance) filter (where o.days_late between 1 and 30), 0)::bigint,
      'd31_60', coalesce(sum(o.balance) filter (where o.days_late between 31 and 60), 0)::bigint,
      'd61_90', coalesce(sum(o.balance) filter (where o.days_late between 61 and 90), 0)::bigint,
      'd91_plus', coalesce(sum(o.balance) filter (where o.days_late > 90), 0)::bigint) from open_docs o),
    'companies', coalesce((
      select jsonb_agg(jsonb_build_object('id', p.id, 'name', p.name, 'parent_id', p.parent_company_id,
                                          'open_debt', p.open_debt, 'overdue_debt', p.overdue_debt, 'credit', p.credit)
                       order by p.id = p_company desc, lower(p.name), p.id)
        from per_company p), '[]'::jsonb)
  ) into v_out;
  return v_out;
end;
$$;
revoke all on function public.company_group_balance(uuid, uuid) from public, anon;
grant execute on function public.company_group_balance(uuid, uuid) to authenticated;
