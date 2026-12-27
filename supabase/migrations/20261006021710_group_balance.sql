-- =============================================================================
-- BAL-05: combined balance of a company with its branches and subsidiaries (CON-07's "שייכת ל" tree)
-- =============================================================================
-- Spec (SPEC-ADDITIONS, BAL-05, wave 5). A NEW plan key `group_balance` (flag), OFF in every plan and in
-- app.plan_key_defaults() until the owner assigns it (mirrored by PLAN_VALUES / PLAN_KEY_FALLBACK in src/lib/plan-keys.ts;
-- unit test plan-keys reads this file). Not in public.plans_public (no capability card yet; test 344's pin unchanged).
--
-- Design (lead's choices):
-- * The group = the company and every company under it through companies.parent_company_id (CON-07; at most 10 levels
--   below it). Companies in the recycle bin below the root are walked through but left out themselves (their own rows
--   too), so a live company under a binned one still counts (review item 2); its parent_id in the answer is its nearest
--   live ancestor in the group, so the card nests it there.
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
--   its scope (counted by the definer app.company_group_counts, counts only, and only for a root the caller reads by
--   companies_select's rule), the answer is partial: the names of the companies the caller reads and no figure of any kind.
-- * At most 200 companies in a group (else `too_many`, no figures; the number only to a caller who reads them all).
-- public.company_group_balance is security INVOKER (RLS decides) with jit off and nested loops off, like every large money
-- report: the documents' balances and the payments' credit come from ONE public.money_allocation_state call (its
-- set-based credit is public.payment_credit's rule, test 260), grouped by company once. Test 581 is its speed bound
-- (200 companies, 2,000 contacts, 6,000 invoices, 4,000 payments: about 0.4 s locally).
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

-- app.plan_key_defaults: 021708's body (customer_portal) plus "group_balance": false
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
    "projects": false,
    "time_tracking": false,
    "tickets": false,
    "knowledge_base": false,
    "campaigns": false,
    "customer_portal": false,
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
-- The full counts of a group (definer, counts only): its live companies and the money rows of its scope
-- ----------------------------------------------------------------------------
create or replace function app.company_group_counts(p_org uuid, p_company uuid)
returns jsonb
language plpgsql stable security definer
set search_path = ''
as $$
declare
  v_live uuid[];
  v_contacts uuid[];
  v_deals uuid[];
  v_rows bigint;
begin
  if p_org is null or p_company is null or not app.can_record_payments(p_org) then
    return null;
  end if;
  -- only for a root the caller reads (companies_select's rule: the record rule, a deputy's reading, a live share; and the
  -- PRM-03 custom-role limit)
  if not exists (
    select 1 from public.companies c
     where c.organization_id = p_org and c.id = p_company
       and (app.can_read_record(p_org, c.owner_id, c.team_id)
            or (c.organization_id, c.id) in (select r.organization_id, r.id from app.deputy_readable('company') r)
            or (c.organization_id, c.id) in (select s.organization_id, s.id from app.my_shares('company', 'view') s))
       -- PRM-03: the custom role's view scope (the restrictive companies_role_limit_select's rule)
       and app.my_record_scope_ok(p_org, 'company', 'view', c.owner_id, c.team_id, c.created_by, null)) then
    return null;
  end if;
  -- the group without RLS: the walk goes through companies in the bin (so live companies under them count), the group is
  -- the root and the live companies; 10 levels at most below the root (CON-07's tree depth)
  with recursive fam(id, live, depth) as (
    select c.id, true, 0 from public.companies c where c.organization_id = p_org and c.id = p_company
    union
    select k.id, k.deleted_at is null, f.depth + 1
      from public.companies k join fam f on k.parent_company_id = f.id
     where k.organization_id = p_org and f.depth < 10
  )
  select coalesce(array_agg(distinct id) filter (where live), '{}') into v_live from fam;
  if cardinality(v_live) > 200 then
    return jsonb_build_object('companies', cardinality(v_live), 'rows', null);
  end if;
  v_contacts := array(select c.id from public.contacts c where c.organization_id = p_org and c.company_id = any (v_live));
  v_deals := array(select d.id from public.deals d where d.organization_id = p_org and d.company_id = any (v_live));
  select (select count(*) from public.accounting_documents d
           where d.organization_id = p_org
             and (d.company_id = any (v_live) or d.contact_id = any (v_contacts) or d.deal_id = any (v_deals)))
       + (select count(*) from public.payments p
           where p.organization_id = p_org
             and (p.contact_id = any (v_contacts) or p.deal_id = any (v_deals)))
    into v_rows;
  return jsonb_build_object('companies', cardinality(v_live), 'rows', v_rows);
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
-- the jsonb element lists are estimated at a few rows; a nested loop over 6,000 of them took 15 s (review item 1)
set enable_nestloop = off
as $$
declare
  v_counts jsonb;
  v_full int;
  v_live uuid[];
  v_parents uuid[];
  v_contacts uuid[];
  v_deals uuid[];
  v_docs uuid[];
  v_pays uuid[];
  v_state jsonb;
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
  v_full := (v_counts ->> 'companies')::int;

  -- the group as the caller reads it (a hidden company also hides what is under it; companies in the bin are walked
  -- through and left out)
  -- (each live company keeps its nearest live ancestor in the group as its parent, so the card nests it there)
  with recursive fam(id, live, live_parent, depth) as (
    select c.id, true, null::uuid, 0 from public.companies c where c.organization_id = p_org and c.id = p_company
    union
    select k.id, k.deleted_at is null, case when f.live then f.id else f.live_parent end, f.depth + 1
      from public.companies k join fam f on k.parent_company_id = f.id
     where k.organization_id = p_org and f.depth < 10
  )
  select coalesce(array_agg(id order by id) filter (where live), '{}'),
         coalesce(array_agg(live_parent order by id) filter (where live), '{}')
    into v_live, v_parents
    from fam;

  if v_full > 200 then
    -- the number only to a caller who reads every company of the group
    if cardinality(v_live) = v_full then
      return jsonb_build_object('allowed', true, 'partial', false, 'too_many', true, 'companies_count', v_full);
    end if;
    return jsonb_build_object('allowed', true, 'partial', false, 'too_many', true);
  end if;

  v_contacts := array(select c.id from public.contacts c where c.organization_id = p_org and c.company_id = any (v_live));
  v_deals := array(select d.id from public.deals d where d.organization_id = p_org and d.company_id = any (v_live));
  select (select count(*) from public.accounting_documents d
           where d.organization_id = p_org
             and (d.company_id = any (v_live) or d.contact_id = any (v_contacts) or d.deal_id = any (v_deals)))
       + (select count(*) from public.payments p
           where p.organization_id = p_org
             and (p.contact_id = any (v_contacts) or p.deal_id = any (v_deals)))
    into v_seen;

  if cardinality(v_live) < v_full or v_seen < coalesce((v_counts ->> 'rows')::bigint, 0) then
    -- partial (BAL-01's answer (3) ב): the companies the caller reads, no figure of any kind
    return jsonb_build_object(
      'allowed', true,
      'partial', true,
      'companies', coalesce((
        select jsonb_agg(jsonb_build_object('id', c.id, 'name', c.name, 'parent_id', lp.parent)
                         order by c.id = p_company desc, lower(c.name), c.id)
          from unnest(v_live, v_parents) as lp(id, parent)
          join public.companies c on c.organization_id = p_org and c.id = lp.id), '[]'::jsonb));
  end if;

  select (now() at time zone coalesce(o.timezone, 'Asia/Jerusalem'))::date into v_today
    from public.organizations o where o.id = p_org;

  -- BAL-02's debt documents (customer_debt_summary; keep in step) and PAY-03's payments of the scope, each once
  v_docs := array(
    select d.id from public.accounting_documents d
     where d.organization_id = p_org
       and d.doc_type in ('tax_invoice', 'proforma', 'opening_balance') and d.status = 'active' and d.amount_agorot > 0
       and d.imported_at is null
       and (d.company_id = any (v_live) or d.contact_id = any (v_contacts) or d.deal_id = any (v_deals)));
  v_pays := array(
    select p.id from public.payments p
     where p.organization_id = p_org and p.status in ('recorded', 'confirmed')
       and (p.contact_id = any (v_contacts) or p.deal_id = any (v_deals)));
  -- one set-based call: the documents' balances and the payments' credit (public.payment_credit's rule, test 260)
  v_state := public.money_allocation_state(p_org, v_docs, v_pays);

  with doc_state as (
    select (x ->> 'id')::uuid as id, coalesce((x ->> 'balance')::bigint, 0) as balance
      from jsonb_array_elements(v_state -> 'documents') x
  ),
  pay_state as (
    select (x ->> 'id')::uuid as id, coalesce((x ->> 'credit')::bigint, 0) as credit
      from jsonb_array_elements(v_state -> 'payments') x
  ),
  -- each row under ONE company of the group: its own company, else its contact's, else its deal's
  open_docs as (
    select coalesce(case when d.company_id = any (v_live) then d.company_id end, ct.company_id, dl.company_id) as owner_company,
           d.due_date, s.balance, (v_today - d.due_date) as days_late
      from doc_state s
      join public.accounting_documents d on d.organization_id = p_org and d.id = s.id
      left join public.contacts ct on ct.organization_id = p_org and ct.id = d.contact_id and ct.company_id = any (v_live)
      left join public.deals dl on dl.organization_id = p_org and dl.id = d.deal_id and dl.company_id = any (v_live)
     where s.balance > 0
  ),
  credits as (
    select coalesce(ct.company_id, dl.company_id) as owner_company, s.credit
      from pay_state s
      join public.payments p on p.organization_id = p_org and p.id = s.id
      left join public.contacts ct on ct.organization_id = p_org and ct.id = p.contact_id and ct.company_id = any (v_live)
      left join public.deals dl on dl.organization_id = p_org and dl.id = p.deal_id and dl.company_id = any (v_live)
     where s.credit > 0
    union all
    -- GAP-12's negative opening balances (few)
    select coalesce(case when d.company_id = any (v_live) then d.company_id end, ct.company_id, dl.company_id),
           app.opening_credit_left(p_org, d.id)
      from public.accounting_documents d
      left join public.contacts ct on ct.organization_id = p_org and ct.id = d.contact_id and ct.company_id = any (v_live)
      left join public.deals dl on dl.organization_id = p_org and dl.id = d.deal_id and dl.company_id = any (v_live)
     where d.organization_id = p_org and d.doc_type = 'opening_balance' and d.status = 'active' and d.amount_agorot < 0
       and (d.company_id = any (v_live) or d.contact_id = any (v_contacts) or d.deal_id = any (v_deals))
  ),
  debt_by as (
    select o.owner_company, sum(o.balance)::bigint as open_debt,
           coalesce(sum(o.balance) filter (where o.due_date < v_today), 0)::bigint as overdue_debt
      from open_docs o group by o.owner_company
  ),
  credit_by as (
    select k.owner_company, sum(k.credit)::bigint as credit from credits k where k.credit > 0 group by k.owner_company
  ),
  totals as (
    select coalesce(sum(o.balance), 0)::bigint as open_debt,
           count(*) as open_documents,
           coalesce(sum(o.balance) filter (where o.due_date < v_today), 0)::bigint as overdue_debt,
           count(*) filter (where o.due_date < v_today) as overdue_documents,
           coalesce(sum(o.balance) filter (where o.days_late is null or o.days_late <= 0), 0)::bigint as a_current,
           coalesce(sum(o.balance) filter (where o.days_late between 1 and 30), 0)::bigint as a_30,
           coalesce(sum(o.balance) filter (where o.days_late between 31 and 60), 0)::bigint as a_60,
           coalesce(sum(o.balance) filter (where o.days_late between 61 and 90), 0)::bigint as a_90,
           coalesce(sum(o.balance) filter (where o.days_late > 90), 0)::bigint as a_more
      from open_docs o
  )
  select jsonb_build_object(
    'allowed', true,
    'partial', false,
    'today', v_today,
    'companies_count', cardinality(v_live),
    'open_debt', t.open_debt,
    'open_documents', t.open_documents,
    'overdue_debt', t.overdue_debt,
    'overdue_documents', t.overdue_documents,
    'credit', coalesce((select sum(k.credit) from credit_by k), 0)::bigint,
    'aging', jsonb_build_object('current', t.a_current, 'd1_30', t.a_30, 'd31_60', t.a_60, 'd61_90', t.a_90, 'd91_plus', t.a_more),
    'companies', coalesce((
      select jsonb_agg(jsonb_build_object('id', c.id, 'name', c.name, 'parent_id', lp.parent,
                                          'open_debt', coalesce(db.open_debt, 0), 'overdue_debt', coalesce(db.overdue_debt, 0),
                                          'credit', coalesce(cb.credit, 0))
                       order by c.id = p_company desc, lower(c.name), c.id)
        from unnest(v_live, v_parents) as lp(id, parent)
        join public.companies c on c.organization_id = p_org and c.id = lp.id
        left join debt_by db on db.owner_company = c.id
        left join credit_by cb on cb.owner_company = c.id), '[]'::jsonb)
  ) into v_out
    from totals t;
  return v_out;
end;
$$;
revoke all on function public.company_group_balance(uuid, uuid) from public, anon;
grant execute on function public.company_group_balance(uuid, uuid) to authenticated;
