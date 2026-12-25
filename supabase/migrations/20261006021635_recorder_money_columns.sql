-- =============================================================================
-- PAY-03 / BAL-02 follow-up (backlog item 14): the contacts' and companies' credit and debt columns also for payment
-- recorders (app.can_record_payments: managers by role and PRM-01 `record_payments` grantees), not only owners and admins.
-- =============================================================================
-- * Owners and admins keep the server-kept totals (public.credit_balance / debt_balance / overdue_debt and the has_*
--   filters over app.customer_credit_of / app.customer_debt_of, unchanged): they read every document and payment, so a
--   business-wide total is exactly what their cards show, and only a kept value can be sorted and filtered over the whole
--   list.
-- * A recorder who is not an owner or admin may not read every money row (deals and contacts by team or owner), so a kept
--   business-wide total could tell them about money they do not read. For them the columns are worked out when read, for
--   the rows of one page only: public.customer_money_columns(org, kind, ids) (INVOKER, so RLS decides every row it reads;
--   at most 200 ids, hint `money_columns:too_many`) answers, per readable contact or company, exactly what its cards answer
--   to the same person:
--     - the debt is public.customer_debt_summary's open_debt and overdue_debt (BAL-02's card: its document scope and
--       filters copied, keep in step; the balances from ONE public.money_allocation_state call over every document of the
--       page's customers, since a document's balance does not depend on the other documents asked about), and
--     - the credit is public.money_customer_credit's total (PAY-03's card, 021077's body: its payments and opening credits
--       copied, keep in step).
--   BAL-01's partial rule covers BOTH columns (as public.statement_staff_view, 021154): when the customer has a document
--   or a payment the caller does not read (app.customer_money_rows against what RLS shows, the ledger's scope), the row is
--   {partial: true} with no amount of any kind. Note the difference from the cards: the debt card applies the same rule,
--   but the credit card (money_customer_credit) has no partial rule and shows the sum of the payments the person reads;
--   the list holds the credit back too, so one row never shows a credit beside a hidden debt (open question to the owner).
--   So a recorder never sees a figure that rows they do not read went into, and never a business-wide total. Test 545
--   compares every non-partial row with the two card functions called one by one.
--   Why not call the cards one by one: money_allocation_state is set-based (jit and nested loops off) and costs about
--   0.1 s a call whatever its size, so 50 rows took 7-9 s on 20,000 contacts. Set-based as here, with every read of
--   documents and payments an index probe per scope row (lateral, never a hash join that runs RLS over the whole table),
--   50 rows take 0.17-0.2 s (50 companies 0.25 s, 200 contacts 0.39 s), measured locally with
--   scripts/perf/customer-debt.sql + scripts/perf/recorder-money-columns-measure.sql as a manager by role. The list
--   export of such a person stops at 5,000 rows when it carries these columns (the app's MAX_ROWS_PAGE_MONEY).
--   A contact with a company is PAY-02's customer = its company: the card's answer for (contact, null) and for (null,
--   company) is the same set of rows (same_contacts, same_deals and origin_companies are the company's; the credit's
--   company part is payment_credit_companies of the company, which holds the contact's own payments too), so each
--   company is worked out once per call and its contacts take its answer.
--   Rights and keys as the cards: {allowed: false} unless app.can_record_payments; the debt only with balances, documents
--   and payments (else null), the credit only with payments and documents (else null).
-- * Not for recorders (stays owner/admin-only, said in the app): sorting by these columns and the filters has_credit,
--   has_debt, has_overdue_debt. A sort or filter evaluates every row of the list; a per-person exact value for every row
--   would need either a kept amount per person (every permission change, team move and share would rewrite them) or the
--   card's computation over the whole list (seconds per page on a large business). The has_* computed fields keep
--   answering false to non-admins.
-- Every statement is safe to run twice. No object or row is removed.

create or replace function public.customer_money_columns(p_org uuid, p_kind text, p_ids uuid[])
returns jsonb
language plpgsql stable security invoker
set search_path = ''
set jit = off
as $$
declare
  v_debt_on boolean;
  v_credit_on boolean;
  v_today date;
  v_keys text[];
  v_cts uuid[];
  v_cos uuid[];
  v_partial text[] := '{}';
  v_answers jsonb;
  i integer;
begin
  if p_kind is null or p_kind not in ('contact', 'company') then
    raise exception 'the kind is contact or company' using errcode = '22023', hint = 'money_columns:kind';
  end if;
  if coalesce(cardinality(p_ids), 0) > 200 then
    raise exception 'at most 200 records a call' using errcode = '22023', hint = 'money_columns:too_many';
  end if;
  if not app.can_record_payments(p_org) then
    return jsonb_build_object('allowed', false);
  end if;
  v_credit_on := app.org_has_feature(p_org, 'payments') and app.org_has_feature(p_org, 'documents');
  v_debt_on := v_credit_on and app.org_has_feature(p_org, 'balances');
  if not v_credit_on then
    return jsonb_build_object('allowed', false);
  end if;
  if coalesce(cardinality(p_ids), 0) = 0 then
    return jsonb_build_object('allowed', true, 'rows', '[]'::jsonb);
  end if;
  select (now() at time zone coalesce(o.timezone, 'Asia/Jerusalem'))::date into v_today
    from public.organizations o where o.id = p_org;

  -- the customers of the page's readable rows (RLS decides): a contact without a company is its own customer; a contact
  -- with a company is the company (PAY-02's customer: the cards' scope for (contact, null) and (null, company) is the same)
  select array_agg(k order by k), array_agg(ct order by k), array_agg(co order by k)
    into v_keys, v_cts, v_cos
    from (select distinct coalesce('co:' || x.co::text, 'ct:' || x.ct::text) as k, x.ct, x.co
            from (select case when c.company_id is null then c.id end as ct, c.company_id as co
                    from public.contacts c
                   where p_kind = 'contact' and c.organization_id = p_org and c.id = any(p_ids)
                  union all
                  select null::uuid, co.id
                    from public.companies co
                   where p_kind = 'company' and co.organization_id = p_org and co.id = any(p_ids)) x) y;
  if v_keys is null then
    return jsonb_build_object('allowed', true, 'rows', '[]'::jsonb);
  end if;

  -- BAL-01's partial rule and scope (customer_debt_summary / customer_ledger; keep in step): the money rows the caller reads
  -- per customer, against app.customer_money_rows' count of every row
  with cust as (
    select u.k, u.ct, u.co from unnest(v_keys, v_cts, v_cos) as u(k, ct, co)
  ),
  scope_contacts as (
    select c.k, c.ct as id from cust c where c.ct is not null
    union
    select c.k, x.id from cust c join public.contacts x on x.organization_id = p_org and x.company_id = c.co
  ),
  scope_deals as (
    select c.k, e.id from cust c join public.deals e on e.organization_id = p_org and e.company_id = c.co
  ),
  seen_docs as (
    select s.k, d.id from scope_contacts s cross join lateral (select d.id from public.accounting_documents d where d.organization_id = p_org and d.contact_id = s.id offset 0) d
    union
    select s.k, d.id from scope_deals s cross join lateral (select d.id from public.accounting_documents d where d.organization_id = p_org and d.deal_id = s.id offset 0) d
    union
    select c.k, d.id from cust c cross join lateral (select d.id from public.accounting_documents d where d.organization_id = p_org and d.company_id = c.co offset 0) d
  ),
  seen_pays as (
    select s.k, p.id from scope_contacts s cross join lateral (select p.id from public.payments p where p.organization_id = p_org and p.contact_id = s.id offset 0) p
    union
    select s.k, p.id from scope_deals s cross join lateral (select p.id from public.payments p where p.organization_id = p_org and p.deal_id = s.id offset 0) p
  ),
  -- one grouped pass over each set (never a count per customer over the whole set); every read of documents and payments
  -- above is an index probe per scope row (lateral, offset 0 keeps it from being flattened into a hash join that would
  -- run RLS over the business's whole table: measured 7 s on 4,000 documents)
  doc_counts as (select d.k, count(*) as n from seen_docs d group by d.k),
  pay_counts as (select p.k, count(*) as n from seen_pays p group by p.k),
  seen as (
    select c.k, c.ct, c.co, coalesce(dc.n, 0) + coalesce(pc.n, 0) as n
      from cust c
      left join doc_counts dc on dc.k = c.k
      left join pay_counts pc on pc.k = c.k
  )
  select coalesce(array_agg(s.k), '{}') into v_partial
    from seen s
   where coalesce(app.customer_money_rows(p_org, s.ct, s.co), 0) > s.n;

  with cust as (
    select u.k, u.ct, u.co from unnest(v_keys, v_cts, v_cos) as u(k, ct, co) where not (u.k = any(v_partial))
  ),
  scope_contacts as (
    select c.k, c.ct as id from cust c where c.ct is not null
    union
    select c.k, x.id from cust c join public.contacts x on x.organization_id = p_org and x.company_id = c.co
  ),
  scope_deals as (
    select c.k, e.id from cust c join public.deals e on e.organization_id = p_org and e.company_id = c.co
  ),
  -- BAL-02's card: active tax invoices, proformas and positive opening balances, not of the history import
  debt_found as (
    select s.k, d.id, d.due_date from scope_contacts s
     cross join lateral (select d.id, d.due_date from public.accounting_documents d
                          where d.organization_id = p_org and d.contact_id = s.id
                            and d.doc_type in ('tax_invoice', 'proforma', 'opening_balance') and d.status = 'active'
                            and d.amount_agorot > 0 and d.imported_at is null offset 0) d
    union
    select s.k, d.id, d.due_date from scope_deals s
     cross join lateral (select d.id, d.due_date from public.accounting_documents d
                          where d.organization_id = p_org and d.deal_id = s.id
                            and d.doc_type in ('tax_invoice', 'proforma', 'opening_balance') and d.status = 'active'
                            and d.amount_agorot > 0 and d.imported_at is null offset 0) d
    union
    select c.k, d.id, d.due_date from cust c
     cross join lateral (select d.id, d.due_date from public.accounting_documents d
                          where d.organization_id = p_org and d.company_id = c.co
                            and d.doc_type in ('tax_invoice', 'proforma', 'opening_balance') and d.status = 'active'
                            and d.amount_agorot > 0 and d.imported_at is null offset 0) d
  ),
  debt_docs as (
    select f.k, f.id, f.due_date from debt_found f where v_debt_on
  ),
  state as (
    select (x ->> 'id')::uuid as id, coalesce((x ->> 'balance')::bigint, 0) as balance
      from jsonb_array_elements(
             case when exists (select 1 from debt_docs)
                  then public.money_allocation_state(p_org, (select array_agg(distinct id) from debt_docs), '{}'::uuid[]) -> 'documents'
                  else '[]'::jsonb end) x
  ),
  debt as (
    select d.k, coalesce(sum(s.balance), 0)::bigint as open_debt,
           coalesce(sum(s.balance) filter (where d.due_date < v_today), 0)::bigint as overdue_debt
      from debt_docs d join state s on s.id = d.id and s.balance > 0
     group by d.k
  ),
  -- PAY-03's card (money_customer_credit with no deal): the customer's recorded and confirmed payments' credit (a contact's
  -- own, and the company part from the server's list), and its active negative opening balances
  -- a customer is either a contact without a company (its own payments) or a company (its payments from the server's
  -- list, one row per payment and company), so the two parts never meet
  pay_rows as (
    select c.k, p.credit from cust c
     cross join lateral (select public.payment_credit(p) as credit from public.payments p
                          where p.organization_id = p_org and p.contact_id = c.ct and p.status in ('recorded', 'confirmed') offset 0) p
    union all
    select c.k, p.credit
      from cust c
      cross join lateral (select t.payment_id from public.payment_credit_companies t
                           where t.organization_id = p_org and t.company_id = c.co and t.credit_agorot > 0 offset 0) t
      cross join lateral (select public.payment_credit(p) as credit from public.payments p
                           where p.organization_id = p_org and p.id = t.payment_id and p.status in ('recorded', 'confirmed') offset 0) p
  ),
  pay_credit as (
    select r.k, coalesce(sum(greatest(r.credit, 0)), 0)::bigint as credit from pay_rows r group by r.k
  ),
  opening as (
    select c.k, d.id from cust c
     cross join lateral (select d.id from public.accounting_documents d
                          where d.organization_id = p_org and d.contact_id = c.ct
                            and d.doc_type = 'opening_balance' and d.status = 'active' and d.amount_agorot < 0 offset 0) d
    union
    select c.k, d.id from cust c
     cross join lateral (select d.id from public.accounting_documents d
                          where d.organization_id = p_org and d.company_id = c.co
                            and d.doc_type = 'opening_balance' and d.status = 'active' and d.amount_agorot < 0 offset 0) d
    union
    select c.k, d.id
      from cust c
      join public.contacts k on k.organization_id = p_org and k.company_id = c.co
      cross join lateral (select d.id from public.accounting_documents d
                           where d.organization_id = p_org and d.contact_id = k.id
                             and d.doc_type = 'opening_balance' and d.status = 'active' and d.amount_agorot < 0 offset 0) d
  ),
  open_credit as (
    select o.k, coalesce(sum(greatest(app.opening_credit_left(p_org, o.id), 0)), 0)::bigint as credit
      from opening o group by o.k
  )
  select coalesce(jsonb_object_agg(c.k, jsonb_build_object(
           'partial', false,
           'debt', case when v_debt_on then coalesce(d.open_debt, 0) end,
           'overdue_debt', case when v_debt_on then coalesce(d.overdue_debt, 0) end,
           'credit', coalesce(pc.credit, 0) + coalesce(oc.credit, 0))), '{}'::jsonb)
    into v_answers
    from cust c
    left join debt d on d.k = c.k
    left join pay_credit pc on pc.k = c.k
    left join open_credit oc on oc.k = c.k;

  if cardinality(v_partial) > 0 then
    for i in 1 .. cardinality(v_partial) loop
      v_answers := v_answers || jsonb_build_object(v_partial[i],
        jsonb_build_object('partial', true, 'debt', null, 'overdue_debt', null, 'credit', null));
    end loop;
  end if;

  return jsonb_build_object('allowed', true, 'rows', coalesce((
    select jsonb_agg(jsonb_build_object('id', x.id) || (v_answers -> x.k) order by x.id)
      from (select c.id, coalesce('co:' || c.company_id::text, 'ct:' || c.id::text) as k
              from public.contacts c
             where p_kind = 'contact' and c.organization_id = p_org and c.id = any(p_ids)
            union all
            select co.id, 'co:' || co.id::text
              from public.companies co
             where p_kind = 'company' and co.organization_id = p_org and co.id = any(p_ids)) x), '[]'::jsonb));
end;
$$;
revoke all on function public.customer_money_columns(uuid, text, uuid[]) from public, anon;
grant execute on function public.customer_money_columns(uuid, text, uuid[]) to authenticated;
