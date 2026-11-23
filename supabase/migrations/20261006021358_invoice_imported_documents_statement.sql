-- =============================================================================
-- DOC-12, owner (472) ג (review of the DOC-11/12 branch): an imported document stays out of every open, overdue and
-- balance figure, also on the statement, the documents list's pay state, the customer's document page and the ledger
-- =============================================================================
-- Lead's choice: the statement and the ledger still LIST an imported document, marked `imported`, but no open, overdue or
-- balance total counts it. Each function is its latest body plus the imported condition only:
-- * public.statement_public (021337) and public.statement_staff_view (021154): a row carries `imported`; its overdue days
--   are 0; open_agorot and overdue_agorot leave it out (kept in step; test 275 compares the two).
-- * app.document_pay_rows (021105): an imported document keeps its pay state (paid, partial, open) but is judged with no
--   due date (never "overdue", so never in the overdue filter of public.documents_by_pay_state) and answers no balance (so
--   public.documents_pay_summary's open and overdue totals and public.documents_pay_rows leave it out). The two callers
--   and app.document_pay_state are unchanged.
-- * public.document_public (021324): no days overdue for an imported document.
-- * public.customer_ledger (021154): an imported document's line is listed with `imported` and moves no debit, credit,
--   running balance, opening or closing figure; open_debt leaves it out. The same for what follows from it (lead's choice,
--   delta review): an invoice that bills an imported proforma counts in full; a proforma billed by an imported invoice
--   moves nothing; the part of a payment allocated to an imported document, and of an opening credit offset onto one,
--   moves no figure (the line answers it as `imported_share`), so the closing balance equals open_debt less the credit.
--   Each counted allocation is judged by its effective document, as public.money_allocation_state counts it: an active
--   proforma billed by an active tax invoice by that invoice's mark, any other document by its own.
-- Every statement is safe to run twice. No drop statement, no row removal, no escaped code points.

-- public.statement_public
create or replace function public.statement_public(p_token text, p_ip_hash text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_link app.statement_links;
  v_org public.organizations;
  v_design public.quote_designs;
  v_settings public.org_document_settings;
  v_count integer;
  v_bucket integer;
  v_views integer;
  v_today date;
  v_customer text;
  v_show_details boolean;
  v_show_logo boolean;
  v_docs uuid[];
  v_rows jsonb;
  v_totals record;
  v_credit bigint;
  v_built_with boolean;
  v_pays record;
  v_bank jsonb;
begin
  if coalesce(p_token, '') !~ '^[A-Za-z0-9_-]{64}$' then
    raise exception 'statement not found' using errcode = 'P0002';
  end if;
  select * into v_link from app.statement_links l where l.token_hash = encode(sha256(convert_to(p_token, 'UTF8')), 'hex');
  if not found or not app.statement_link_usable(v_link) then
    raise exception 'statement not found' using errcode = 'P0002';
  end if;

  -- 120 views per link in 10 minutes; counted (one row update) before the page's data is read, so the limit holds under
  -- parallel load
  update app.statement_links l
     set window_started_at = case when l.window_started_at > now() - interval '10 minutes' then l.window_started_at else now() end,
         window_count = case when l.window_started_at > now() - interval '10 minutes' then l.window_count + 1 else 1 end
   where l.id = v_link.id
  returning l.window_count into v_count;
  if v_count > 120 then
    return jsonb_build_object('rate_limited', true);
  end if;
  -- FXS-11: 60 views per sender in 10 minutes, by the server's keyed IP hash scoped to this link
  if p_ip_hash is not null then
    v_bucket := ((hashtextextended(app.statement_link_sender(v_link.id, p_ip_hash), 0) % 1024) + 1024) % 1024;
    insert into app.statement_link_view_counts as vc (link_id, bucket, window_start, views)
    values (v_link.id, v_bucket, now(), 1)
    on conflict (link_id, bucket) do update
      set window_start = case when vc.window_start > now() - interval '10 minutes' then vc.window_start else now() end,
          views = case when vc.window_start > now() - interval '10 minutes' then vc.views + 1 else 1 end
    returning vc.views into v_views;
    if v_views > 60 then
      return jsonb_build_object('rate_limited', true);
    end if;
  end if;

  select * into v_org from public.organizations o where o.id = v_link.organization_id;
  select * into v_design from public.quote_designs d where d.organization_id = v_link.organization_id;
  select * into v_settings from public.org_document_settings s where s.organization_id = v_link.organization_id;
  -- QUO-05: no design row = the defaults (logo and business details shown)
  v_show_details := coalesce(v_design.show_business_details, true);
  v_show_logo := coalesce(v_design.show_logo, true);
  v_today := (now() at time zone coalesce(v_org.timezone, 'Asia/Jerusalem'))::date;

  -- the customer as documents name it (CON-08): the billing name, else the name
  if v_link.contact_id is not null then
    select coalesce(nullif(btrim(c.billing_name), ''), c.full_name) into v_customer
      from public.contacts c where c.organization_id = v_link.organization_id and c.id = v_link.contact_id;
  else
    select coalesce(nullif(btrim(c.billing_name), ''), c.name) into v_customer
      from public.companies c where c.organization_id = v_link.organization_id and c.id = v_link.company_id;
  end if;

  -- BAL-02's scope (public.customer_debt_summary / public.customer_ledger; keep in step): a contact without a company =
  -- its own documents; a company = its own, its contacts' and its deals'
  select coalesce(array_agg(d.id), '{}'::uuid[]) into v_docs
    from public.accounting_documents d
   where d.organization_id = v_link.organization_id
     and d.doc_type in ('tax_invoice', 'proforma', 'opening_balance') and d.status = 'active' and d.amount_agorot > 0
     and ((v_link.contact_id is not null and d.contact_id = v_link.contact_id)
          or (v_link.company_id is not null
              and (d.company_id = v_link.company_id
                   or d.contact_id in (select c.id from public.contacts c
                                        where c.organization_id = v_link.organization_id and c.company_id = v_link.company_id)
                   or d.deal_id in (select x.id from public.deals x
                                     where x.organization_id = v_link.organization_id and x.company_id = v_link.company_id))));

  with balances as (
    select (x ->> 'id')::uuid as id, coalesce((x ->> 'balance')::bigint, 0) as balance
      from jsonb_array_elements(public.money_allocation_state(v_link.organization_id, v_docs, '{}'::uuid[]) -> 'documents') x
  ),
  open_docs as (
    select d.doc_type, d.number, d.doc_date, d.due_date, d.amount_agorot, b.balance, d.created_at, d.id,
           -- owner (472) ג: an imported document is listed, marked, and never overdue or in a total
           d.imported_at is not null as imported,
           case when d.imported_at is null and d.due_date < v_today then v_today - d.due_date else 0 end as overdue_days
      from public.accounting_documents d
      join balances b on b.id = d.id
     where d.organization_id = v_link.organization_id and d.id = any (v_docs) and b.balance > 0
  ),
  ranked as (
    select o.*, row_number() over (order by o.due_date nulls last, o.doc_date, o.created_at, o.id) as n from open_docs o
  )
  select coalesce(sum(r.balance) filter (where not r.imported), 0)::bigint as open_agorot,
         coalesce(sum(r.balance) filter (where r.due_date < v_today and not r.imported), 0)::bigint as overdue_agorot,
         count(*) filter (where r.n > 500) as more,
         coalesce(jsonb_agg(jsonb_build_object(
           'type', r.doc_type,
           'number', r.number,
           'doc_date', r.doc_date,
           'due_date', r.due_date,
           'amount_agorot', r.amount_agorot,
           'balance_agorot', r.balance,
           'overdue_days', r.overdue_days,
           'imported', r.imported) order by r.n) filter (where r.n <= 500), '[]'::jsonb) as rows,
         -- LNK-06: the ids of the rows shown, for 'pay_links' below
         coalesce(array_agg(r.id order by r.n) filter (where r.n <= 500), '{}'::uuid[]) as shown_ids
    into v_totals
    from ranked r;
  v_rows := v_totals.rows;

  -- PAY-03: the customer's credit, a separate figure (never netted into the debt here)
  v_credit := coalesce((public.money_customer_credit(v_link.organization_id, null, v_link.contact_id, v_link.company_id) ->> 'total')::bigint, 0);

  -- BAL-04 answer (2) (ב): payments received in the last 12 months (paid_on in the business's zone), the same customer
  -- scope as the documents and BAL-01's ledger (keep in step): a contact without a company = its own payments; a company =
  -- its contacts' and its deals' payments. Recorded or confirmed only; the date, the method code and the amount only.
  with pays as (
    -- PAY-08: a partly refunded payment shows its amount less its active refunds (keep in step)
    select p.paid_on, p.method, greatest(p.amount_agorot - coalesce((select sum(r.amount_agorot) from public.payment_refunds r where r.organization_id = p.organization_id and r.payment_id = p.id and r.status = 'active'), 0), 0) as amount_agorot, p.created_at, p.id
      from public.payments p
     where p.organization_id = v_link.organization_id
       and p.status in ('recorded', 'confirmed')
       and p.paid_on > (v_today - interval '12 months')::date and p.paid_on <= v_today
       -- PAY-08: a payment its refunds took to nothing is not listed (keep in step)
       and greatest(p.amount_agorot - coalesce((select sum(r.amount_agorot) from public.payment_refunds r where r.organization_id = p.organization_id and r.payment_id = p.id and r.status = 'active'), 0), 0) > 0
       and ((v_link.contact_id is not null and p.contact_id = v_link.contact_id)
            or (v_link.company_id is not null
                and (p.contact_id in (select c.id from public.contacts c
                                       where c.organization_id = v_link.organization_id and c.company_id = v_link.company_id)
                     or p.deal_id in (select x.id from public.deals x
                                       where x.organization_id = v_link.organization_id and x.company_id = v_link.company_id))))
  ),
  ranked_pays as (
    select y.*, row_number() over (order by y.paid_on desc, y.created_at desc, y.id) as n from pays y
  )
  select count(*) filter (where r.n > 500) as more,
         coalesce(jsonb_agg(jsonb_build_object(
           'paid_on', r.paid_on,
           'method', r.method,
           'amount_agorot', r.amount_agorot) order by r.n) filter (where r.n <= 500), '[]'::jsonb) as rows
    into v_pays
    from ranked_pays r;

  -- BAL-04 answer (4) (ב): the business's bank details, read now (nothing stored), while the statement's TAX-02 switch is
  -- on (no design row = on)
  if coalesce(v_design.show_bank_details_statement, true) then
    v_bank := app.document_bank_snapshot(v_link.organization_id);
  end if;

  begin
    v_built_with := coalesce(app.show_built_with(v_link.organization_id), true);
  exception when others then
    v_built_with := true;
  end;

  return jsonb_build_object(
    'business', jsonb_build_object(
      -- the display name (customer-facing communication); the registered one with the details, as on documents
      'name', v_org.name,
      'legal_name', case when v_show_details then nullif(btrim(v_settings.legal_name), '') end,
      'tax_id', case when v_show_details then v_settings.tax_id end,
      'address_line', case when v_show_details then v_settings.address_line end,
      'city', case when v_show_details then v_settings.city end,
      'postal_code', case when v_show_details then v_settings.postal_code end,
      'phone', case when v_show_details then v_settings.phone end,
      'email', case when v_show_details then v_settings.email end),
    'brand', jsonb_build_object('logo', case when v_show_logo then v_org.logo_path end,
                                'color', coalesce(v_design.accent_color, v_org.brand_color)),
    'customer', jsonb_build_object('name', v_customer),
    'today', v_today,
    'currency', 'ILS',
    'documents', v_rows,
    -- LNK-06 (owner (417) א): per document row shown (open, balance above 0, at most 500) that has one, the provider's
    -- page of its newest pending link (type and number only, to put the button on that row)
    'pay_links', coalesce((select jsonb_agg(jsonb_build_object('type', x.doc_type, 'number', x.number, 'url', x.url)
                                            order by x.due_date nulls last, x.doc_date, x.created_at, x.id)
                             from (select d.doc_type, d.number, d.due_date, d.doc_date, d.created_at, d.id,
                                          -- delta review: the helper (and its open check, which reads the balance) runs only
                                          -- for a shown document that has a pending link with a page, once per document (a
                                          -- CASE fixes the order; OFFSET 0 keeps the subquery whole, so the call is not repeated)
                                          case when exists (select 1 from public.payment_links pl
                                                             where pl.organization_id = d.organization_id
                                                               and pl.accounting_document_id = d.id
                                                               and pl.status = 'pending' and pl.hosted_url is not null)
                                               then app.payment_link_pay_url(d.organization_id, null, null, d.id) end as url
                                     from public.accounting_documents d
                                    where d.organization_id = v_link.organization_id and d.id = any (v_totals.shown_ids)
                                   offset 0) x
                            where x.url is not null), '[]'::jsonb),
    'more', v_totals.more,
    'payments', v_pays.rows,
    'payments_more', v_pays.more,
    'bank', v_bank,
    'totals', jsonb_build_object('open_agorot', v_totals.open_agorot, 'overdue_agorot', v_totals.overdue_agorot,
                                 'credit_agorot', v_credit),
    'built_with', v_built_with);
end;
$function$;

-- public.statement_staff_view
create or replace function public.statement_staff_view(p_org uuid, p_contact uuid, p_company uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE
 SET search_path TO ''
 SET jit TO 'off'
AS $function$
declare
  v_summary jsonb;
  v_org public.organizations;
  v_design public.quote_designs;
  v_settings public.org_document_settings;
  v_today date;
  v_customer text;
  v_company uuid;
  v_live boolean;
  v_show_details boolean;
  v_show_logo boolean;
  v_switch boolean;
  v_admin boolean;
  v_show_bank boolean;
  v_docs uuid[];
  v_rows jsonb;
  v_totals record;
  v_credit bigint;
  v_pays record;
  v_bank jsonb;
begin
  if (p_contact is null) = (p_company is null) then
    raise exception 'one customer: a contact or a company' using errcode = '22023';
  end if;

  -- BAL-01's rights and keys
  v_summary := public.customer_debt_summary(p_org, p_contact, p_company);
  if not coalesce((v_summary ->> 'allowed')::boolean, false) then
    return jsonb_build_object('allowed', false);
  end if;

  -- the customer as the link's rule takes it (app.statement_customer_live): live, and a contact without a company;
  -- read under RLS, so a customer the caller does not read is not found
  if p_contact is not null then
    select coalesce(nullif(btrim(c.billing_name), ''), c.full_name), c.company_id, c.deleted_at is null
      into v_customer, v_company, v_live
      from public.contacts c where c.organization_id = p_org and c.id = p_contact;
  else
    select coalesce(nullif(btrim(c.billing_name), ''), c.name), null::uuid, c.deleted_at is null
      into v_customer, v_company, v_live
      from public.companies c where c.organization_id = p_org and c.id = p_company;
  end if;
  if not coalesce(v_live, false) then
    return jsonb_build_object('allowed', true, 'partial', false, 'refused', 'not_found');
  end if;
  if v_company is not null then
    return jsonb_build_object('allowed', true, 'partial', false, 'refused', 'company');
  end if;

  -- BAL-01's partial rule (customer_debt_summary): nothing of a view that misses a row of the customer
  if coalesce((v_summary ->> 'partial')::boolean, true) then
    return jsonb_build_object('allowed', true, 'partial', true);
  end if;

  select * into v_org from public.organizations o where o.id = p_org;
  select * into v_design from public.quote_designs d where d.organization_id = p_org;
  select * into v_settings from public.org_document_settings s where s.organization_id = p_org;
  -- QUO-05: no design row = the defaults (logo and business details shown)
  v_show_details := coalesce(v_design.show_business_details, true);
  v_show_logo := coalesce(v_design.show_logo, true);
  v_today := (now() at time zone coalesce(v_org.timezone, 'Asia/Jerusalem'))::date;

  -- public.statement_public's selection from here on (keep in step): BAL-02's scope, a contact without a company = its own
  -- documents; a company = its own, its contacts' and its deals'
  select coalesce(array_agg(d.id), '{}'::uuid[]) into v_docs
    from public.accounting_documents d
   where d.organization_id = p_org
     and d.doc_type in ('tax_invoice', 'proforma', 'opening_balance') and d.status = 'active' and d.amount_agorot > 0
     and ((p_contact is not null and d.contact_id = p_contact)
          or (p_company is not null
              and (d.company_id = p_company
                   or d.contact_id in (select c.id from public.contacts c
                                        where c.organization_id = p_org and c.company_id = p_company)
                   or d.deal_id in (select x.id from public.deals x
                                     where x.organization_id = p_org and x.company_id = p_company))));

  with balances as (
    select (x ->> 'id')::uuid as id, coalesce((x ->> 'balance')::bigint, 0) as balance
      from jsonb_array_elements(public.money_allocation_state(p_org, v_docs, '{}'::uuid[]) -> 'documents') x
  ),
  open_docs as (
    select d.doc_type, d.number, d.doc_date, d.due_date, d.amount_agorot, b.balance, d.created_at, d.id,
           -- owner (472) ג: an imported document is listed, marked, and never overdue or in a total
           d.imported_at is not null as imported,
           case when d.imported_at is null and d.due_date < v_today then v_today - d.due_date else 0 end as overdue_days
      from public.accounting_documents d
      join balances b on b.id = d.id
     where d.organization_id = p_org and d.id = any (v_docs) and b.balance > 0
  ),
  ranked as (
    select o.*, row_number() over (order by o.due_date nulls last, o.doc_date, o.created_at, o.id) as n from open_docs o
  )
  select coalesce(sum(r.balance) filter (where not r.imported), 0)::bigint as open_agorot,
         coalesce(sum(r.balance) filter (where r.due_date < v_today and not r.imported), 0)::bigint as overdue_agorot,
         count(*) filter (where r.n > 500) as more,
         coalesce(jsonb_agg(jsonb_build_object(
           'type', r.doc_type,
           'number', r.number,
           'doc_date', r.doc_date,
           'due_date', r.due_date,
           'amount_agorot', r.amount_agorot,
           'balance_agorot', r.balance,
           'overdue_days', r.overdue_days,
           'imported', r.imported) order by r.n) filter (where r.n <= 500), '[]'::jsonb) as rows
    into v_totals
    from ranked r;
  v_rows := v_totals.rows;

  -- PAY-03: the customer's credit, a separate figure (never netted into the debt here)
  v_credit := coalesce((public.money_customer_credit(p_org, null, p_contact, p_company) ->> 'total')::bigint, 0);

  -- payments received in the last 12 months (paid_on in the business's zone), the documents' customer scope; recorded or
  -- confirmed only; the date, the method code and the amount only
  with pays as (
    -- PAY-08: a partly refunded payment shows its amount less its active refunds (keep in step)
    select p.paid_on, p.method, greatest(p.amount_agorot - coalesce((select sum(r.amount_agorot) from public.payment_refunds r where r.organization_id = p.organization_id and r.payment_id = p.id and r.status = 'active'), 0), 0) as amount_agorot, p.created_at, p.id
      from public.payments p
     where p.organization_id = p_org
       and p.status in ('recorded', 'confirmed')
       and p.paid_on > (v_today - interval '12 months')::date and p.paid_on <= v_today
       -- PAY-08: a payment its refunds took to nothing is not listed (keep in step)
       and greatest(p.amount_agorot - coalesce((select sum(r.amount_agorot) from public.payment_refunds r where r.organization_id = p.organization_id and r.payment_id = p.id and r.status = 'active'), 0), 0) > 0
       and ((p_contact is not null and p.contact_id = p_contact)
            or (p_company is not null
                and (p.contact_id in (select c.id from public.contacts c
                                       where c.organization_id = p_org and c.company_id = p_company)
                     or p.deal_id in (select x.id from public.deals x
                                       where x.organization_id = p_org and x.company_id = p_company))))
  ),
  ranked_pays as (
    select y.*, row_number() over (order by y.paid_on desc, y.created_at desc, y.id) as n from pays y
  )
  select count(*) filter (where r.n > 500) as more,
         coalesce(jsonb_agg(jsonb_build_object(
           'paid_on', r.paid_on,
           'method', r.method,
           'amount_agorot', r.amount_agorot) order by r.n) filter (where r.n <= 500), '[]'::jsonb) as rows
    into v_pays
    from ranked_pays r;

  -- BAL-04 answer (35) (א): the bank details for owners and admins only, while the statement's switch is on; read under
  -- RLS (org_bank_details_select = app.is_admin), in app.document_bank_snapshot's shape (keep in step)
  v_switch := coalesce(v_design.show_bank_details_statement, true);
  v_admin := app.is_admin(p_org);
  v_show_bank := v_switch and v_admin;
  if v_show_bank then
    select jsonb_build_object(
             'bank_name', b.bank_name,
             'bank_branch', b.bank_branch,
             'bank_account', b.bank_account,
             'bank_account_name', b.bank_account_name)
      into v_bank
      from public.org_bank_details b
     where b.organization_id = p_org and b.bank_account is not null;
  end if;

  return jsonb_build_object(
    'allowed', true,
    'partial', false,
    'business', jsonb_build_object(
      'name', v_org.name,
      'legal_name', case when v_show_details then nullif(btrim(v_settings.legal_name), '') end,
      'tax_id', case when v_show_details then v_settings.tax_id end,
      'address_line', case when v_show_details then v_settings.address_line end,
      'city', case when v_show_details then v_settings.city end,
      'postal_code', case when v_show_details then v_settings.postal_code end,
      'phone', case when v_show_details then v_settings.phone end,
      'email', case when v_show_details then v_settings.email end),
    'brand', jsonb_build_object('logo', case when v_show_logo then v_org.logo_path end,
                                'color', coalesce(v_design.accent_color, v_org.brand_color)),
    'customer', jsonb_build_object('name', v_customer),
    'today', v_today,
    'currency', 'ILS',
    'documents', v_rows,
    'more', v_totals.more,
    'payments', v_pays.rows,
    'payments_more', v_pays.more,
    'bank', v_bank,
    'bank_elsewhere', v_switch and not v_admin,
    'totals', jsonb_build_object('open_agorot', v_totals.open_agorot, 'overdue_agorot', v_totals.overdue_agorot,
                                 'credit_agorot', v_credit),
    'built_with', false);
end;
$function$;

-- app.document_pay_rows
create or replace function app.document_pay_rows(p_org uuid, p_ids uuid[], p_money boolean)
 RETURNS TABLE(id uuid, doc_type text, status text, amount_agorot bigint, pay_state text, balance bigint)
 LANGUAGE sql
 STABLE
 SET search_path TO ''
AS $function$
  with d as materialized (
    select d.id, d.doc_type, d.status, d.amount_agorot, d.due_date, d.imported_at
      from public.accounting_documents d
     where d.organization_id = p_org and d.id = any (coalesce(p_ids, '{}'))
  ),
  owed as materialized (
    -- the documents that can carry a balance (PAY-02, BAL-02): only these are asked about
    select x.id from d x
     where p_money and x.status = 'active'
       and (x.doc_type in ('tax_invoice', 'proforma') or (x.doc_type = 'opening_balance' and x.amount_agorot > 0))
  ),
  s as (
    select x.id, x.state, x.balance
      from jsonb_to_recordset(
             case when exists (select 1 from owed)
                  then public.money_allocation_state(p_org, array(select o.id from owed o), '{}'::uuid[]) -> 'documents'
                  else '[]'::jsonb end) as x(id uuid, state text, balance bigint)
  ),
  today as (
    select (now() at time zone coalesce(o.timezone, 'Asia/Jerusalem'))::date as day from public.organizations o where o.id = p_org
  )
  select d.id, d.doc_type, d.status, d.amount_agorot,
         app.document_pay_state(d.status,
                                case when d.status <> 'active' then 'none'
                                     when d.doc_type = 'tax_invoice_receipt' then 'paid_on_issue'
                                     else s.state end,
                                -- owner (472) ג: an imported document is never overdue and its balance counts in no total
                                case when d.imported_at is null then d.due_date end, (select t.day from today t)),
         case when d.status = 'active' and d.imported_at is null and s.state in ('unpaid', 'partial') then s.balance end
    from d left join s on s.id = d.id
$function$;

-- public.document_public
create or replace function public.document_public(p_token text, p_ip_hash text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_link app.document_links;
  v_doc public.accounting_documents;
  v_org public.organizations;
  v_design public.quote_designs;
  v_today date;
  v_brand jsonb;
  v_built_with boolean;
  v_state jsonb;
  v_pay text;
  v_balance bigint;
  v_lines jsonb;
  v_file public.files;
  v_legal text;
begin
  v_link := app.document_link_take(p_token, p_ip_hash);
  if v_link.id is null then
    return jsonb_build_object('rate_limited', true);
  end if;
  select * into v_doc from public.accounting_documents d where d.organization_id = v_link.organization_id and d.id = v_link.document_id;
  select * into v_org from public.organizations o where o.id = v_link.organization_id;
  select * into v_design from public.quote_designs d where d.organization_id = v_link.organization_id;
  -- TAX-01's rule: documents use the registered name when set; the display name stays for the logo's alt text
  select nullif(btrim(s.legal_name), '') into v_legal from public.org_document_settings s where s.organization_id = v_link.organization_id;
  v_today := (now() at time zone coalesce(v_org.timezone, 'Asia/Jerusalem'))::date;
  -- QUO-05: no design row = the defaults (logo shown)
  v_brand := jsonb_build_object('logo', case when coalesce(v_design.show_logo, true) then v_org.logo_path end,
                                'color', coalesce(v_design.accent_color, v_org.brand_color));
  begin
    v_built_with := coalesce(app.show_built_with(v_link.organization_id), true);
  exception when others then
    v_built_with := true;
  end;

  -- a cancelled document: its type and number only, no amounts or lines
  if v_doc.status <> 'active' then
    return jsonb_build_object(
      'status_page', jsonb_build_object('cancelled', true, 'type', v_doc.doc_type, 'number', v_doc.number),
      'business', jsonb_build_object('name', coalesce(v_legal, v_org.name), 'display_name', v_org.name),
      'brand', v_brand,
      'built_with', v_built_with);
  end if;

  -- a debt document's pay state and balance (PAY-02's rule); the money function runs as this function's owner, so every
  -- row of THIS document counts (the page is not a person)
  if v_doc.doc_type in ('tax_invoice', 'proforma') and v_doc.amount_agorot > 0 then
    select x.value into v_state
      from jsonb_array_elements(public.money_allocation_state(v_doc.organization_id, array[v_doc.id], '{}'::uuid[]) -> 'documents') as x(value)
     limit 1;
    v_pay := v_state ->> 'state';
    v_balance := coalesce((v_state ->> 'balance')::bigint, 0);
  elsif v_doc.doc_type = 'tax_invoice_receipt' then
    v_pay := 'paid_on_issue';
    v_balance := 0;
  end if;

  select coalesce(jsonb_agg(jsonb_build_object(
           'description', l.description,
           'quantity', l.quantity,
           'unit_price_agorot', l.unit_price_agorot,
           'discount_agorot', l.discount_agorot,
           'vat_exempt', l.vat_exempt,
           'total_agorot', l.total_agorot) order by l.position), '[]'::jsonb)
    into v_lines
    from public.accounting_document_lines l
   where l.organization_id = v_doc.organization_id and l.document_id = v_doc.id;

  v_file := app.document_link_file(v_doc);

  return jsonb_build_object(
    'business', jsonb_build_object('name', coalesce(v_legal, v_org.name), 'display_name', v_org.name),
    'brand', v_brand,
    'today', v_today,
    'currency', 'ILS',
    'document', jsonb_build_object(
      'type', v_doc.doc_type,
      'number', v_doc.number,
      'doc_date', v_doc.doc_date,
      'due_date', case when v_doc.doc_type in ('tax_invoice', 'proforma') then v_doc.due_date end,
      'amount_agorot', v_doc.amount_agorot,
      'net_agorot', v_doc.net_agorot,
      'vat_agorot', v_doc.vat_agorot,
      'vat_rate_bp', v_doc.vat_rate_bp,
      'allocation_number', case when v_doc.doc_type in ('tax_invoice', 'tax_invoice_receipt') then v_doc.allocation_number end,
      'pay_state', v_pay,
      'balance_agorot', v_balance,
      'overdue_days', case when v_pay in ('unpaid', 'partial') and v_doc.imported_at is null and v_doc.due_date < v_today
                            then v_today - v_doc.due_date else 0 end),
    'lines', v_lines,
    'file', v_file.id is not null,
    'built_with', v_built_with);
end;
$function$;

-- public.customer_ledger
create or replace function public.customer_ledger(p_org uuid, p_contact uuid, p_company uuid, p_from date, p_to date)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE
 SET search_path TO ''
AS $function$
declare
  v_out jsonb;
  v_partial boolean;
begin
  if p_from is null or p_to is null or p_from > p_to then
    raise exception 'a ledger needs a period' using errcode = '22023', hint = 'ledger:period';
  end if;
  if not app.can_record_payments(p_org)
     or not (app.org_has_feature(p_org, 'balances') and app.org_has_feature(p_org, 'documents')
             and app.org_has_feature(p_org, 'payments')) then
    return jsonb_build_object('allowed', false);
  end if;

  -- partial when the customer has a row the caller does not read (answer 3 ב): compare the full count with what RLS shows
  with origin_companies as (
    select p_company as company_id where p_company is not null
    union
    select c.company_id from public.contacts c
     where c.organization_id = p_org and c.id = p_contact and c.company_id is not null
  ),
  same_contacts as (
    select p_contact as id where p_contact is not null
    union
    select c.id from public.contacts c where c.organization_id = p_org and c.company_id in (select company_id from origin_companies)
  ),
  same_deals as (
    select d.id from public.deals d where d.organization_id = p_org and d.company_id in (select company_id from origin_companies)
  )
  select coalesce(app.customer_money_rows(p_org, p_contact, p_company), 0) >
         (select count(*) from public.accounting_documents d
           where d.organization_id = p_org
             and (d.contact_id in (select id from same_contacts) or d.deal_id in (select id from same_deals)
             or d.company_id in (select company_id from origin_companies)))
         + (select count(*) from public.payments p
             where p.organization_id = p_org
               and (p.contact_id in (select id from same_contacts) or p.deal_id in (select id from same_deals)))
    into v_partial;

  if v_partial then
    with origin_companies as (
      select p_company as company_id where p_company is not null
      union
      select c.company_id from public.contacts c
       where c.organization_id = p_org and c.id = p_contact and c.company_id is not null
    ),
    same_contacts as (
      select p_contact as id where p_contact is not null
      union
      select c.id from public.contacts c where c.organization_id = p_org and c.company_id in (select company_id from origin_companies)
    ),
    same_deals as (
      select d.id from public.deals d where d.organization_id = p_org and d.company_id in (select company_id from origin_companies)
    ),
    lines as (
      -- each line's own effect only (no balance), by the rule of the full view below; RLS decides which invoice or proforma
      -- the caller reads (an unread proforma is never netted out of an invoice, so its amount is never shown)
      select 'document'::text as kind, d.id, d.doc_date as on_date, d.created_at, d.doc_type as type, d.number as label,
             d.status, case when i.doc_date <= p_to then i.number end as invoice_number, f.number as proforma_number,
             case when d.status <> 'active' or d.imported_at is not null then 0
                  when d.doc_type = 'tax_invoice' then greatest(d.amount_agorot - coalesce(f.amount_agorot, 0), 0)
                  when d.doc_type = 'tax_invoice_receipt' then d.amount_agorot
                  -- GAP-12: an opening balance is a debit when positive, a credit when negative
                  when d.doc_type = 'opening_balance' then greatest(d.amount_agorot, 0)
                  -- billed by an invoice of this ledger dated before it: billed from its own date
                  -- review: billed by an imported invoice, the debt went with it out of every figure
                  when d.doc_type = 'proforma' then case when i.imported or (i.in_ledger and i.doc_date < d.doc_date) then 0 else d.amount_agorot end
                  else 0 end::bigint as debit,
             case when d.status <> 'active' or d.imported_at is not null then 0
                  when d.doc_type in ('tax_invoice_receipt', 'credit_invoice') then d.amount_agorot
                  when d.doc_type = 'opening_balance' then greatest(-d.amount_agorot - oc.amount, 0)
                  when d.doc_type = 'tax_invoice' then greatest(coalesce(f.amount_agorot, 0) - d.amount_agorot, 0)
                  else 0 end::bigint as credit,
             d.amount_agorot as amount, d.imported_at is not null as imported,
             case when d.status = 'active' then oc.amount else 0 end::bigint as imported_share
        from public.accounting_documents d
        left join lateral (
          select v.number, v.doc_date,
                 (v.contact_id in (select id from same_contacts) or v.deal_id in (select id from same_deals)) is true as in_ledger,
                 v.imported_at is not null as imported
            from public.accounting_documents v
           where v.organization_id = p_org and v.proforma_id = d.id and v.status = 'active' and v.doc_type = 'tax_invoice'
             and d.doc_type = 'proforma' and d.status = 'active'
           order by v.doc_date, v.id limit 1) i on true
        left join lateral (
          -- only a proforma that is itself a line of this ledger, dated on or before the invoice
          select v.number, v.amount_agorot from public.accounting_documents v
           where v.organization_id = p_org and v.id = d.proforma_id and v.status = 'active' and v.doc_type = 'proforma'
             and v.doc_date <= d.doc_date
             and (v.contact_id in (select id from same_contacts) or v.deal_id in (select id from same_deals))
             -- review: an imported proforma moved no figure, so the invoice that bills it counts in full
             and v.imported_at is null
             and d.doc_type = 'tax_invoice' and d.status = 'active') f on true
        left join lateral (
          -- review: the part of an opening credit offset onto an imported document moves no figure, as the document
          select coalesce(sum(o.amount_agorot), 0)::bigint as amount from public.opening_credit_allocations o
            join public.accounting_documents x on x.organization_id = o.organization_id and x.id = o.document_id
           where o.organization_id = p_org and o.credit_document_id = d.id and o.removed_at is null and o.released_at is null
             and coalesce((select v.imported_at is not null from public.accounting_documents v where v.organization_id = x.organization_id and v.proforma_id = x.id and v.status = 'active' and v.doc_type = 'tax_invoice' and x.doc_type = 'proforma' and x.status = 'active' limit 1), x.imported_at is not null) and d.doc_type = 'opening_balance' and d.amount_agorot < 0) oc on true
       where d.organization_id = p_org
         and (d.contact_id in (select id from same_contacts) or d.deal_id in (select id from same_deals)
             or d.company_id in (select company_id from origin_companies))
      union all
      select 'payment'::text, p.id, p.paid_on, p.created_at, p.method, p.reference, p.status, null::text, null::text,
             0::bigint,
             -- PAY-08: a partly refunded payment counts its amount less its active refunds; review: less the part allocated to
             -- an imported document, which moves no figure
             (pc.counted - pc.imported_share)::bigint,
             p.amount_agorot, false, pc.imported_share::bigint
        from public.payments p
        cross join lateral (
          select c.counted, least(c.counted, coalesce((select sum(a.amount_agorot) from public.payment_allocations a
                                    join public.accounting_documents x on x.organization_id = a.organization_id and x.id = a.document_id
                                   where a.organization_id = p.organization_id and a.payment_id = p.id
                                     and a.removed_at is null and a.released_at is null and coalesce((select v.imported_at is not null from public.accounting_documents v where v.organization_id = x.organization_id and v.proforma_id = x.id and v.status = 'active' and v.doc_type = 'tax_invoice' and x.doc_type = 'proforma' and x.status = 'active' limit 1), x.imported_at is not null)), 0)) as imported_share
            from (select case when p.status in ('recorded', 'confirmed') then greatest(p.amount_agorot - coalesce((select sum(r.amount_agorot) from public.payment_refunds r where r.organization_id = p.organization_id and r.payment_id = p.id and r.status = 'active'), 0), 0) else 0 end::bigint as counted) c) pc
       where p.organization_id = p_org
         and (p.contact_id in (select id from same_contacts) or p.deal_id in (select id from same_deals))
    ),
    period as (
      select l.*, row_number() over (order by l.on_date desc, l.created_at desc, l.id desc) as from_end
        from lines l
       where l.on_date between p_from and p_to
    )
    select jsonb_build_object(
      'allowed', true,
      'partial', true,
      'from', p_from,
      'to', p_to,
      'truncated', exists (select 1 from period where from_end > 500),
      'lines', coalesce((
        select jsonb_agg(jsonb_build_object(
                 'kind', s.kind, 'id', s.id, 'date', s.on_date, 'type', s.type, 'label', s.label, 'status', s.status,
                 'invoice_number', s.invoice_number, 'proforma_number', s.proforma_number, 'amount', s.amount, 'debit', s.debit, 'credit', s.credit,
                 'imported', s.imported, 'imported_share', s.imported_share)
                 order by s.on_date, s.created_at, s.id)
          from period s where s.from_end <= 500), '[]'::jsonb)
    ) into v_out;
    return v_out;
  end if;

  with origin_companies as (
    select p_company as company_id where p_company is not null
    union
    select c.company_id from public.contacts c
     where c.organization_id = p_org and c.id = p_contact and c.company_id is not null
  ),
  same_contacts as (
    select p_contact as id where p_contact is not null
    union
    select c.id from public.contacts c where c.organization_id = p_org and c.company_id in (select company_id from origin_companies)
  ),
  same_deals as (
    select d.id from public.deals d where d.organization_id = p_org and d.company_id in (select company_id from origin_companies)
  ),
  docs as (
    select d.id, d.doc_type, d.number, d.doc_date, d.created_at, d.amount_agorot, d.status, d.proforma_id, d.imported_at
      from public.accounting_documents d
     where d.organization_id = p_org
       and (d.contact_id in (select id from same_contacts) or d.deal_id in (select id from same_deals)
             or d.company_id in (select company_id from origin_companies))
  ),
  doc_state as (
    select (x ->> 'id')::uuid as id, x ->> 'state' as state, x ->> 'invoice_number' as invoice_number,
           coalesce((x ->> 'balance')::bigint, 0) as balance,
           -- GAP-12 credit: a negative opening balance's credit left
           coalesce((x ->> 'credit')::bigint, 0) as credit
      from jsonb_array_elements(public.money_allocation_state(p_org, (select coalesce(array_agg(id), '{}') from docs), '{}')
                                 -> 'documents') x
  ),
  pays as (
    select p.id, p.method, p.reference, p.paid_on, p.created_at, p.amount_agorot, p.status, public.payment_credit(p) as credit,
           case when p.status in ('recorded', 'confirmed') then greatest(p.amount_agorot - coalesce((select sum(r.amount_agorot) from public.payment_refunds r where r.organization_id = p.organization_id and r.payment_id = p.id and r.status = 'active'), 0), 0) else 0 end::bigint as counted,
           -- review: the part allocated to an imported document (counted allocations), which moves no ledger figure
           coalesce((select sum(a.amount_agorot) from public.payment_allocations a
                       join public.accounting_documents x on x.organization_id = a.organization_id and x.id = a.document_id
                      where a.organization_id = p.organization_id and a.payment_id = p.id
                        and a.removed_at is null and a.released_at is null and coalesce((select v.imported_at is not null from public.accounting_documents v where v.organization_id = x.organization_id and v.proforma_id = x.id and v.status = 'active' and v.doc_type = 'tax_invoice' and x.doc_type = 'proforma' and x.status = 'active' limit 1), x.imported_at is not null)), 0)::bigint as imported_alloc
      from public.payments p
     where p.organization_id = p_org
       and (p.contact_id in (select id from same_contacts) or p.deal_id in (select id from same_deals))
  ),
  lines as (
    -- a proforma is a debit on its own date; the active tax invoice that bills it takes over from the invoice's date: the
    -- invoice's line carries only the difference (BAL-01, lead's decision of 26 October 2026), so a period that ends before
    -- the invoice shows the debt as it stood then, and a later one the invoice's amount once
    select 'document'::text as kind, d.id, d.doc_date as on_date, d.created_at, d.doc_type as type, d.number as label,
           d.status, case when i.doc_date <= p_to then i.number end as invoice_number, f.number as proforma_number,
           case when d.status <> 'active' or d.imported_at is not null then 0
                when d.doc_type = 'tax_invoice' then greatest(d.amount_agorot - coalesce(f.amount_agorot, 0), 0)
                when d.doc_type = 'tax_invoice_receipt' then d.amount_agorot
                -- GAP-12: an opening balance is a debit when positive, a credit when negative
                when d.doc_type = 'opening_balance' then greatest(d.amount_agorot, 0)
                -- billed by an invoice of this ledger dated before it: billed from its own date
                -- review: billed by an imported invoice, the debt went with it out of every figure
                when d.doc_type = 'proforma' then case when i.imported or (i.in_ledger and i.doc_date < d.doc_date) then 0 else d.amount_agorot end
                else 0 end::bigint as debit,
           case when d.status <> 'active' or d.imported_at is not null then 0
                when d.doc_type in ('tax_invoice_receipt', 'credit_invoice') then d.amount_agorot
                when d.doc_type = 'opening_balance' then greatest(-d.amount_agorot - oc.amount, 0)
                when d.doc_type = 'tax_invoice' then greatest(coalesce(f.amount_agorot, 0) - d.amount_agorot, 0)
                else 0 end::bigint as credit,
           d.amount_agorot as amount, d.imported_at is not null as imported,
           case when d.status = 'active' then oc.amount else 0 end::bigint as imported_share
      from docs d
      left join lateral (
        select v.number, v.doc_date, v.id in (select x.id from docs x) as in_ledger, v.imported_at is not null as imported
          from public.accounting_documents v
         where v.organization_id = p_org and v.proforma_id = d.id and v.status = 'active' and v.doc_type = 'tax_invoice'
           and d.doc_type = 'proforma' and d.status = 'active'
         order by v.doc_date, v.id limit 1) i on true
      left join lateral (
        -- only a proforma that is itself a line of this ledger, dated on or before the invoice
        select v.number, v.amount_agorot from docs v
         where v.id = d.proforma_id and v.status = 'active' and v.doc_type = 'proforma' and v.doc_date <= d.doc_date
           -- review: an imported proforma moved no figure, so the invoice that bills it counts in full
           and v.imported_at is null
           and d.doc_type = 'tax_invoice' and d.status = 'active') f on true
      left join lateral (
        -- review: the part of an opening credit offset onto an imported document moves no figure, as the document
        select coalesce(sum(o.amount_agorot), 0)::bigint as amount from public.opening_credit_allocations o
          join public.accounting_documents x on x.organization_id = o.organization_id and x.id = o.document_id
         where o.organization_id = p_org and o.credit_document_id = d.id and o.removed_at is null and o.released_at is null
           and coalesce((select v.imported_at is not null from public.accounting_documents v where v.organization_id = x.organization_id and v.proforma_id = x.id and v.status = 'active' and v.doc_type = 'tax_invoice' and x.doc_type = 'proforma' and x.status = 'active' limit 1), x.imported_at is not null) and d.doc_type = 'opening_balance' and d.amount_agorot < 0) oc on true
    union all
    select 'payment'::text, p.id, p.paid_on, p.created_at, p.method, p.reference, p.status, null::text, null::text,
           0::bigint,
           -- PAY-08: a partly refunded payment counts its amount less its active refunds; review: less the part allocated to an
           -- imported document
           p.counted - least(p.counted, p.imported_alloc),
           p.amount_agorot, false, least(p.counted, p.imported_alloc)
      from pays p
  ),
  opening as (
    select coalesce(sum(l.debit - l.credit), 0)::bigint as v from lines l where l.on_date < p_from
  ),
  period as (
    select l.*,
           (select v from opening) + sum(l.debit - l.credit) over (order by l.on_date, l.created_at, l.id
                                                               rows between unbounded preceding and current row) as balance,
           row_number() over (order by l.on_date desc, l.created_at desc, l.id desc) as from_end
      from lines l
     where l.on_date between p_from and p_to
  ),
  shown as (
    select * from period where from_end <= 500
  )
  select jsonb_build_object(
    'allowed', true,
    'partial', false,
    'from', p_from,
    'to', p_to,
    'opening', (select v from opening),
    'shown_opening', coalesce((select s.balance - (s.debit - s.credit) from shown s order by s.from_end desc limit 1),
                              (select v from opening)),
    'truncated', exists (select 1 from period where from_end > 500),
    'debit', coalesce((select sum(debit) from period), 0)::bigint,
    'credit', coalesce((select sum(credit) from period), 0)::bigint,
    'closing', (select v from opening) + coalesce((select sum(debit - credit) from period), 0)::bigint,
    'open_debt', coalesce((select sum(s.balance) from doc_state s
                            where s.id not in (select x.id from docs x where x.imported_at is not null)), 0)::bigint,
    'credit_balance', (coalesce((select sum(p.credit) from pays p), 0) + coalesce((select sum(s.credit) from doc_state s), 0))::bigint,
    'lines', coalesce((
      select jsonb_agg(jsonb_build_object(
               'kind', s.kind, 'id', s.id, 'date', s.on_date, 'type', s.type, 'label', s.label, 'status', s.status,
               'invoice_number', s.invoice_number, 'proforma_number', s.proforma_number, 'amount', s.amount, 'debit', s.debit, 'credit', s.credit,
               'balance', s.balance, 'imported', s.imported, 'imported_share', s.imported_share) order by s.on_date, s.created_at, s.id)
        from shown s), '[]'::jsonb)
  ) into v_out;
  return v_out;
end;
$function$;
