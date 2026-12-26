-- =============================================================================
-- CMS-02, CMS-04, CMS-05: commissions worked out per basis, the monthly statement, its approval, lock and offsets
-- =============================================================================
-- Owner (908) א: a rep sees only their own statement, a team manager those of the people in the teams they manage (and the
-- teams below), owners and admins every statement.
--
-- Design (lead's choices, recorded in DECISIONS.md):
-- * Worked out when read, never stored until approved. app.commission_month_items(org, person, month, plan, costs) is a
--   security definer function (no grants): a split may name a rep on a deal they cannot read. It NEVER reads a cost table
--   (test 120: no definer may hand a cost to someone the table would not). A percent-of-profit plan takes the deal lines'
--   costs as an argument, read by the public INVOKER wrappers under the caller's own RLS (PRD-06: app.can_view_costs), for
--   exactly the lines app.commission_cost_lines names. So a caller without cost rights gets no live amount on a profit
--   plan: the open statement says the amounts are worked out at approval (`costs_pending`), and only an approver with cost
--   rights approves it (hint commission:costs). An approved statement shows its stored amounts to the rep, never the profit
--   or the rate of a profit plan: those two keys are taken out of every line, the plan and its rules (amounts only).
-- * The month is the business's (organizations.timezone). Bases (CMS-02):
--     won_deal  a won deal, not in the bin, closed in the month: revenue = the deal's amount; with lines and product rules the
--               rate is the lines' weighted rate; profit = the lines' net (app.document_totals, as report_gross_profit) less
--               quantity x cost (the line costs handed in), uncosted lines left out and counted; a fixed amount per deal.
--     document  an active tax invoice or invoice-receipt (+), a credit invoice (-), not imported from a provider's history,
--               dated in the month; the amount before VAT when the document records it, else as recorded.
--     payment   a recorded or confirmed payment, or one refunded in full while it has an active refund (COL-06's rule),
--               paid in the month, in full; each active refund is a negative line in the month of its refunded_on.
--   A deal's commission goes to its splits and the rest to the deal's owner (CMS-03); a document or payment without a deal
--   goes to its contact's owner (a document of a company to the company's owner).
--   Tiers: the rate of the highest step the month's total (the person's share) reached, on the whole month.
--   Each line is rounded half up to whole agorot.
-- * Approval (CMS-04): public.commission_statement_approve stores one row per person and month in
--   public.commission_statements (server written, no client write grant: approved = locked) with the plan as it was, the
--   lines and the offsets. Owners and admins approve any statement, a manager (by role) a statement of a person in a team they
--   manage but never their own; only a month that has ended in the business's zone.
-- * Offsets (CMS-05): when a month was approved and something in it changed later (a deal moved out of won or to the bin, a
--   payment cancelled, a document cancelled, a split changed), the difference against what was approved (and against offsets
--   already taken) is an offset line in the first month after it that is not approved yet, worked out with the approved
--   month's own plan, so a later change of the plan never reopens an approved month. A refund or a credit invoice is its own
--   negative line in the month it happened.
-- No destructive statement, no row removal, no escaped code point; every statement is safe to run twice.

-- ----------------------------------------------------------------------------
-- Who may see and approve whose commissions
-- ----------------------------------------------------------------------------
create or replace function app.commission_may_see(p_org uuid, p_user uuid) returns boolean
language plpgsql stable security definer
set search_path = ''
as $$
declare
  v_role text := app.membership_role(p_org)::text;
begin
  if v_role is null or p_user is null then
    return false;
  end if;
  if p_user = auth.uid() or v_role in ('owner', 'admin') then
    return true;
  end if;
  -- a manager (by role) of a team the person belongs to, or of a team above it (app.manages_team walks up)
  return v_role = 'manager'
     and exists (select 1 from public.team_members tm
                  where tm.organization_id = p_org and tm.user_id = p_user and app.manages_team(tm.team_id));
end;
$$;
revoke all on function app.commission_may_see(uuid, uuid) from public, anon;
grant execute on function app.commission_may_see(uuid, uuid) to authenticated;

create or replace function app.commission_may_approve(p_org uuid, p_user uuid) returns boolean
language plpgsql stable security definer
set search_path = ''
as $$
declare
  v_role text := app.membership_role(p_org)::text;
begin
  if v_role is null or p_user is null or not app.org_writable(p_org) then
    return false;
  end if;
  if v_role in ('owner', 'admin') then
    return true;
  end if;
  return v_role = 'manager' and p_user <> auth.uid() and app.commission_may_see(p_org, p_user);
end;
$$;
revoke all on function app.commission_may_approve(uuid, uuid) from public, anon;
grant execute on function app.commission_may_approve(uuid, uuid) to authenticated;

-- ----------------------------------------------------------------------------
-- A person's current plan, with its rules, as one value (kept with an approved statement)
-- ----------------------------------------------------------------------------
create or replace function app.commission_plan_config(p_org uuid, p_user uuid) returns jsonb
language sql stable security definer
set search_path = ''
as $$
  select jsonb_build_object(
           'id', p.id, 'name', p.name, 'basis', p.basis, 'kind', p.kind, 'rate_bp', p.rate_bp,
           'fixed_agorot', p.fixed_agorot, 'tiers', p.tiers,
           'rules', coalesce((select jsonb_agg(jsonb_build_object('product_id', r.product_id, 'category_id', r.category_id,
                                                                  'rate_bp', r.rate_bp) order by r.id)
                                from public.commission_plan_rules r
                               where r.organization_id = p_org and r.plan_id = p.id), '[]'::jsonb))
    from public.commission_plan_members m
    join public.commission_plans p on p.organization_id = m.organization_id and p.id = m.plan_id
   where m.organization_id = p_org and m.user_id = p_user and p.is_active
$$;
revoke all on function app.commission_plan_config(uuid, uuid) from public, anon, authenticated;

-- A person's share of a deal in basis points: their split, plus what the splits leave when they own the deal
create or replace function app.commission_deal_share(p_org uuid, p_deal uuid, p_owner uuid, p_user uuid) returns integer
language sql stable security definer
set search_path = ''
as $$
  select (coalesce((select s.share_bp from public.commission_splits s
                     where s.organization_id = p_org and s.deal_id = p_deal and s.user_id = p_user), 0)
          + case when p_owner is not null and p_owner = p_user
                 then 10000 - coalesce((select sum(s.share_bp) from public.commission_splits s
                                         where s.organization_id = p_org and s.deal_id = p_deal), 0)
                 else 0 end)::integer
$$;
revoke all on function app.commission_deal_share(uuid, uuid, uuid, uuid) from public, anon, authenticated;

-- ----------------------------------------------------------------------------
-- The month's lines of one person under one plan (CMS-02)
-- ----------------------------------------------------------------------------
-- Each line: key (kind:id), kind deal|document|payment|refund, id, deal_id, label (the deal's name), date, doc_type, number,
-- method, revenue_agorot, basis_agorot, rate_bp, share_bp, amount_agorot, uncosted_lines. No line for a share of 0.
create or replace function app.commission_month_items(p_org uuid, p_user uuid, p_month date, p_plan jsonb, p_costs jsonb)
returns jsonb
language plpgsql stable security definer
set search_path = ''
set jit = off
as $$
declare
  v_zone text;
  v_end date;
  v_from timestamptz;
  v_to timestamptz;
  v_basis text := p_plan ->> 'basis';
  v_kind text := p_plan ->> 'kind';
  v_rate integer := (p_plan ->> 'rate_bp')::integer;
  v_fixed bigint := (p_plan ->> 'fixed_agorot')::bigint;
  v_rules jsonb := coalesce(p_plan -> 'rules', '[]'::jsonb);
  v_rows jsonb;
  v_total numeric;
  v_tier integer;
begin
  if p_plan is null or p_user is null or p_month is null then
    return '[]'::jsonb;
  end if;
  select coalesce(o.timezone, 'Asia/Jerusalem') into v_zone from public.organizations o where o.id = p_org;
  if v_zone is null then
    return '[]'::jsonb;
  end if;
  v_end := (p_month + interval '1 month')::date;
  v_from := p_month::timestamp at time zone v_zone;
  v_to := v_end::timestamp at time zone v_zone;

  if v_basis = 'won_deal' then
    with won as (
      select d.id, d.name, coalesce(d.amount_agorot, 0) as amount, d.closed_at,
             app.commission_deal_share(p_org, d.id, d.owner_id, p_user) as share_bp,
             case when app.org_charges_vat(p_org) is distinct from false
                  then coalesce(app.vat_rate_at((d.closed_at at time zone v_zone)::date), 0) else 0 end as vat_bp
        from public.deals d
       where d.organization_id = p_org and d.deleted_at is null and d.status = 'won'
         and d.closed_at >= v_from and d.closed_at < v_to
    ), mine as (
      select * from won where share_bp > 0
    ), lines as (
      select l.deal_id, l.product_id, pr.category_id, pc.parent_id,
             (app.document_totals(
                jsonb_build_array(jsonb_build_object(
                  'quantity', l.quantity, 'unit_price_agorot', l.unit_price_agorot, 'discount_bp', l.discount_bp,
                  'discount_agorot', l.discount_agorot, 'vat_exempt', l.vat_exempt)),
                case when l.price_includes_vat then m.vat_bp else 0 end,
                l.price_includes_vat, null, null) ->> 'net_total_agorot')::numeric as net,
             case when coalesce(p_costs, '{}'::jsonb) ->> l.id::text is null then null
                  else round(l.quantity * (p_costs ->> l.id::text)::numeric) end as cost
        from public.deal_lines l
        join mine m on m.id = l.deal_id
        left join public.products pr on pr.organization_id = p_org and pr.id = l.product_id
        left join public.product_categories pc on pc.organization_id = p_org and pc.id = pr.category_id
       where l.organization_id = p_org
    ), rated as (
      select ln.*,
             coalesce(
               (select (r ->> 'rate_bp')::integer from jsonb_array_elements(v_rules) r
                 where ln.product_id is not null and r ->> 'product_id' = ln.product_id::text limit 1),
               (select (r ->> 'rate_bp')::integer from jsonb_array_elements(v_rules) r
                 where ln.category_id is not null and r ->> 'category_id' = ln.category_id::text limit 1),
               (select (r ->> 'rate_bp')::integer from jsonb_array_elements(v_rules) r
                 where ln.parent_id is not null and r ->> 'category_id' = ln.parent_id::text limit 1),
               v_rate) as rate
        from lines ln
    ), per_deal as (
      select m.id, m.name, m.amount, m.closed_at, m.share_bp,
             count(r.deal_id) as line_count,
             coalesce(sum(r.net), 0) as net_sum,
             coalesce(sum(r.net * r.rate), 0) as net_rated,
             sum(r.net - r.cost) filter (where r.cost is not null) as profit,
             coalesce(sum((r.net - r.cost) * r.rate) filter (where r.cost is not null), 0) as profit_rated,
             count(r.deal_id) filter (where r.cost is null) as uncosted
        from mine m
        left join rated r on r.deal_id = m.id
       group by m.id, m.name, m.amount, m.closed_at, m.share_bp
    )
    select coalesce(jsonb_agg(jsonb_build_object(
             'key', 'deal:' || x.id, 'kind', 'deal', 'id', x.id, 'deal_id', x.id, 'label', x.name,
             'date', (x.closed_at at time zone v_zone)::date,
             'revenue_agorot', x.revenue, 'basis_agorot', x.basis, 'raw', x.raw, 'rate_bp', x.rate_bp,
             'share_bp', x.share_bp, 'uncosted_lines', x.uncosted) order by x.closed_at, x.id), '[]'::jsonb)
      into v_rows
      from (
        select d.id, d.name, d.closed_at, d.share_bp,
               case when v_kind = 'percent_profit' and d.line_count > 0 then d.net_sum else d.amount end as revenue,
               case when v_kind = 'percent_profit' then d.profit else d.amount end as basis,
               case v_kind
                 when 'percent_revenue' then case when d.net_sum > 0 then d.amount * d.net_rated / d.net_sum / 10000
                                                  else d.amount * v_rate / 10000.0 end
                 when 'percent_profit' then d.profit_rated / 10000
                 else null end as raw,
               case v_kind
                 when 'percent_revenue' then case when d.net_sum > 0 then round(d.net_rated / d.net_sum)::integer else v_rate end
                 when 'percent_profit' then case when coalesce(d.profit, 0) <> 0 then round(d.profit_rated / d.profit)::integer
                                                 else v_rate end
                 else null end as rate_bp,
               case when v_kind = 'percent_profit' then (case when d.line_count = 0 then 1 else d.uncosted end) else 0 end as uncosted
          from per_deal d) x;

  elsif v_basis = 'document' then
    select coalesce(jsonb_agg(jsonb_build_object(
             'key', 'document:' || x.id, 'kind', 'document', 'id', x.id, 'deal_id', x.deal_id, 'label', x.label,
             'date', x.doc_date, 'doc_type', x.doc_type, 'number', x.number,
             'revenue_agorot', x.basis, 'basis_agorot', x.basis,
             'raw', case when v_kind = 'percent_revenue' then x.basis * v_rate / 10000.0 else null end,
             'rate_bp', case when v_kind = 'percent_revenue' then v_rate else null end,
             'share_bp', x.share_bp, 'uncosted_lines', 0) order by x.doc_date, x.id), '[]'::jsonb)
      into v_rows
      from (
        select d.id, d.deal_id, dl.name as label, d.doc_date, d.doc_type, d.number,
               (case when d.doc_type = 'credit_invoice' then -1 else 1 end) * coalesce(d.net_agorot, d.amount_agorot) as basis,
               case when dl.id is not null then app.commission_deal_share(p_org, dl.id, dl.owner_id, p_user)
                    when c.id is not null then case when c.owner_id = p_user then 10000 else 0 end
                    when co.id is not null then case when co.owner_id = p_user then 10000 else 0 end
                    else 0 end as share_bp
          from public.accounting_documents d
          left join public.deals dl on dl.organization_id = p_org and dl.id = d.deal_id
          left join public.contacts c on c.organization_id = p_org and c.id = d.contact_id
          left join public.companies co on co.organization_id = p_org and co.id = d.company_id
         where d.organization_id = p_org and d.status = 'active' and d.imported_at is null
           and d.doc_type in ('tax_invoice', 'tax_invoice_receipt', 'credit_invoice')
           and d.doc_date >= p_month and d.doc_date < v_end) x
     where x.share_bp > 0;

  elsif v_basis = 'payment' then
    select coalesce(jsonb_agg(jsonb_build_object(
             'key', x.kind || ':' || x.id, 'kind', x.kind, 'id', x.id, 'deal_id', x.deal_id, 'label', x.label,
             'date', x.on_date, 'method', x.method,
             'revenue_agorot', x.basis, 'basis_agorot', x.basis,
             'raw', case when v_kind = 'percent_revenue' then x.basis * v_rate / 10000.0 else null end,
             'rate_bp', case when v_kind = 'percent_revenue' then v_rate else null end,
             'share_bp', x.share_bp, 'uncosted_lines', 0) order by x.on_date, x.kind, x.id), '[]'::jsonb)
      into v_rows
      from (
        select y.*,
               case when dl.id is not null then app.commission_deal_share(p_org, dl.id, dl.owner_id, p_user)
                    when c.id is not null then case when c.owner_id = p_user then 10000 else 0 end
                    else 0 end as share_bp,
               dl.name as label
          from (
            select 'payment'::text as kind, p.id, p.deal_id, p.contact_id, p.paid_on as on_date, p.method,
                   p.amount_agorot::numeric as basis
              from public.payments p
             where p.organization_id = p_org and p.paid_on >= p_month and p.paid_on < v_end
               and (p.status in ('recorded', 'confirmed')
                    or (p.status = 'refunded'
                        and exists (select 1 from public.payment_refunds r
                                     where r.organization_id = p.organization_id and r.payment_id = p.id and r.status = 'active')))
            union all
            select 'refund'::text, r.id, p.deal_id, p.contact_id, r.refunded_on, r.method, -r.amount_agorot::numeric
              from public.payment_refunds r
              join public.payments p on p.organization_id = r.organization_id and p.id = r.payment_id
             where r.organization_id = p_org and r.status = 'active'
               and r.refunded_on >= p_month and r.refunded_on < v_end
               and p.status in ('recorded', 'confirmed', 'refunded')) y
          left join public.deals dl on dl.organization_id = p_org and dl.id = y.deal_id
          left join public.contacts c on c.organization_id = p_org and c.id = y.contact_id) x
     where x.share_bp > 0;
  else
    return '[]'::jsonb;
  end if;

  -- tiers: the rate of the highest step the month's total (the person's share of every line) reached, on the whole month
  if v_kind = 'tiers' then
    select coalesce(sum((i ->> 'basis_agorot')::numeric * (i ->> 'share_bp')::numeric / 10000), 0)
      into v_total from jsonb_array_elements(v_rows) i;
    select (s ->> 'rate_bp')::integer into v_tier
      from jsonb_array_elements(p_plan -> 'tiers') s
     where (s ->> 'from_agorot')::numeric <= greatest(v_total, 0)
     order by (s ->> 'from_agorot')::numeric desc
     limit 1;
    v_tier := coalesce(v_tier, 0);
  end if;

  return coalesce((
    select jsonb_agg(
             (i - 'raw')
             || jsonb_build_object(
                  'rate_bp', case when v_kind = 'tiers' then to_jsonb(v_tier) else i -> 'rate_bp' end,
                  'amount_agorot',
                  case v_kind
                    when 'fixed_per_deal' then round(coalesce(v_fixed, 0) * (i ->> 'share_bp')::numeric / 10000)
                    when 'tiers' then round(coalesce((i ->> 'basis_agorot')::numeric, 0) * v_tier
                                            * (i ->> 'share_bp')::numeric / 100000000)
                    else round(coalesce((i ->> 'raw')::numeric, 0) * (i ->> 'share_bp')::numeric / 10000) end::bigint)
             order by n)
      from jsonb_array_elements(v_rows) with ordinality as e(i, n)), '[]'::jsonb);
end;
$$;
revoke all on function app.commission_month_items(uuid, uuid, date, jsonb, jsonb) from public, anon, authenticated;

-- The deal lines whose cost a statement needs: the lines of the person's won deals (share above 0) in the month under a
-- percent-of-profit plan, and in each approved month right before it under that month's own plan (at most 24). Ids only;
-- the INVOKER wrappers read those lines' costs under the caller's own RLS.
create or replace function app.commission_cost_lines(p_org uuid, p_user uuid, p_month date) returns uuid[]
language plpgsql stable security definer
set search_path = ''
as $$
declare
  v_zone text;
  v_plan jsonb;
  v_month date;
  v_lines uuid[] := '{}';
begin
  if not app.commission_may_see(p_org, p_user) then
    raise exception 'not permitted' using errcode = '42501';
  end if;
  -- an approved month keeps its stored lines: nothing is worked out again
  if exists (select 1 from public.commission_statements s
              where s.organization_id = p_org and s.user_id = p_user and s.month = p_month) then
    return v_lines;
  end if;
  select coalesce(o.timezone, 'Asia/Jerusalem') into v_zone from public.organizations o where o.id = p_org;
  v_month := p_month;
  v_plan := app.commission_plan_config(p_org, p_user);
  loop
    if v_plan ->> 'kind' = 'percent_profit' and v_plan ->> 'basis' = 'won_deal' then
      v_lines := v_lines || coalesce((
        select array_agg(l.id)
          from public.deals d
          join public.deal_lines l on l.organization_id = d.organization_id and l.deal_id = d.id
         where d.organization_id = p_org and d.deleted_at is null and d.status = 'won'
           and d.closed_at >= (v_month::timestamp at time zone v_zone)
           and d.closed_at < ((v_month + interval '1 month')::date::timestamp at time zone v_zone)
           and app.commission_deal_share(p_org, d.id, d.owner_id, p_user) > 0), '{}');
    end if;
    -- then each approved month right before it, with its own plan (the offsets it may carry)
    v_month := (v_month - interval '1 month')::date;
    exit when v_month < (p_month - interval '24 months')::date;
    select s.plan_snapshot into v_plan from public.commission_statements s
     where s.organization_id = p_org and s.user_id = p_user and s.month = v_month;
    exit when not found;
  end loop;
  return v_lines;
end;
$$;
revoke all on function app.commission_cost_lines(uuid, uuid, date) from public, anon;
-- for the invoker wrappers below (schema app is not in the API)
grant execute on function app.commission_cost_lines(uuid, uuid, date) to authenticated;

-- ----------------------------------------------------------------------------
-- Approved statements (CMS-04): server written, locked
-- ----------------------------------------------------------------------------
create table if not exists public.commission_statements (
  id                  uuid primary key default gen_random_uuid(),
  organization_id     uuid not null references public.organizations (id) on delete cascade,
  user_id             uuid not null,
  month               date not null check (extract(day from month) = 1),
  -- the plan as it was when approved (rates and rules: never selectable by a client)
  plan_snapshot       jsonb not null,
  items               jsonb not null default '[]'::jsonb check (jsonb_typeof(items) = 'array'),
  adjustments         jsonb not null default '[]'::jsonb check (jsonb_typeof(adjustments) = 'array'),
  items_agorot        bigint not null,
  adjustments_agorot  bigint not null,
  total_agorot        bigint not null,
  currency            text not null default 'ILS' check (currency = 'ILS'),
  approved_by         uuid references auth.users (id) on delete set null,
  approved_at         timestamptz not null default now(),
  created_at          timestamptz not null default now(),
  updated_at          timestamptz not null default now(),
  unique (organization_id, id),
  unique (organization_id, user_id, month),
  constraint commission_statements_member_fkey foreign key (organization_id, user_id)
    references public.memberships (organization_id, user_id) on delete cascade
);

comment on table public.commission_statements is
  'CMS-04: an approved (locked) monthly commission statement; written only by public.commission_statement_approve';

alter table public.commission_statements enable row level security;
revoke all on public.commission_statements from anon, authenticated;
-- the lines, the offsets and the plan are read only through public.commission_statement (which hides profit and rates)
grant select (id, organization_id, user_id, month, items_agorot, adjustments_agorot, total_agorot, currency, approved_by,
              approved_at, created_at, updated_at) on public.commission_statements to authenticated;

do $$
begin
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'commission_statements' and policyname = 'commission_statements_select') then
    create policy commission_statements_select on public.commission_statements for select to authenticated
      using (app.is_member(organization_id) and app.commission_may_see(organization_id, user_id));
  end if;
end;
$$;

create or replace trigger commission_statements_touch before update on public.commission_statements
  for each row execute function app.touch_row();

-- ----------------------------------------------------------------------------
-- A month's statement, approved or worked out now, with the offsets it carries (CMS-05)
-- ----------------------------------------------------------------------------
create or replace function app.commission_statement_data(p_org uuid, p_user uuid, p_month date, p_costs jsonb) returns jsonb
language plpgsql stable security definer
set search_path = ''
set jit = off
as $$
declare
  v_row public.commission_statements%rowtype;
  v_prev public.commission_statements%rowtype;
  v_plan jsonb;
  v_items jsonb;
  v_adj jsonb := '[]'::jsonb;
  v_part jsonb;
  v_live jsonb;
  v_month date;
begin
  if not app.commission_may_see(p_org, p_user) then
    raise exception 'not permitted' using errcode = '42501';
  end if;
  select * into v_row from public.commission_statements s
   where s.organization_id = p_org and s.user_id = p_user and s.month = p_month;
  if found then
    return jsonb_build_object(
      'status', 'approved', 'plan', v_row.plan_snapshot, 'items', v_row.items, 'adjustments', v_row.adjustments,
      'items_agorot', v_row.items_agorot, 'adjustments_agorot', v_row.adjustments_agorot, 'total_agorot', v_row.total_agorot,
      'approved_at', v_row.approved_at, 'approved_by', v_row.approved_by);
  end if;

  v_plan := app.commission_plan_config(p_org, p_user);
  v_items := app.commission_month_items(p_org, p_user, p_month, v_plan, p_costs);

  -- the approved months right before this one, back to the first month that is not approved (at most 24): their offsets
  -- land here
  v_month := (p_month - interval '1 month')::date;
  loop
    exit when v_month < (p_month - interval '24 months')::date;
    select * into v_prev from public.commission_statements s
     where s.organization_id = p_org and s.user_id = p_user and s.month = v_month;
    exit when not found;
    v_live := app.commission_month_items(p_org, p_user, v_month, v_prev.plan_snapshot, p_costs);
    with taken as (
      select i ->> 'key' as key, (i ->> 'amount_agorot')::bigint as amount, i as obj
        from jsonb_array_elements(v_prev.items) i
      union all
      select a ->> 'key', (a ->> 'amount_agorot')::bigint, a
        from public.commission_statements s2
        cross join lateral jsonb_array_elements(s2.adjustments) a
       where s2.organization_id = p_org and s2.user_id = p_user and s2.month > v_month and s2.month < p_month
         and (a ->> 'month')::date = v_month
    ), t as (
      select key, sum(amount) as amount, (array_agg(obj))[1] as obj from taken group by key
    ), l as (
      select i ->> 'key' as key, (i ->> 'amount_agorot')::bigint as amount, i as obj
        from jsonb_array_elements(v_live) i
    ), diff as (
      select coalesce(l.key, t.key) as key, coalesce(l.amount, 0) - coalesce(t.amount, 0) as delta,
             coalesce(l.obj, t.obj) as obj, l.key is null as gone
        from l full join t on t.key = l.key
    )
    select coalesce(jsonb_agg(jsonb_build_object(
             'month', v_month, 'key', d.key, 'kind', d.obj -> 'kind', 'id', d.obj -> 'id', 'deal_id', d.obj -> 'deal_id',
             'label', d.obj -> 'label', 'date', d.obj -> 'date', 'doc_type', d.obj -> 'doc_type', 'number', d.obj -> 'number',
             'method', d.obj -> 'method', 'reason', case when d.gone then 'removed' else 'changed' end,
             'amount_agorot', d.delta) order by d.key), '[]'::jsonb)
      into v_part
      from diff d
     where d.delta <> 0;
    v_adj := v_part || v_adj;
    v_month := (v_month - interval '1 month')::date;
  end loop;

  return jsonb_build_object(
    'status', 'open', 'plan', v_plan, 'items', v_items, 'adjustments', v_adj,
    'items_agorot', (select coalesce(sum((i ->> 'amount_agorot')::bigint), 0) from jsonb_array_elements(v_items) i),
    'adjustments_agorot', (select coalesce(sum((a ->> 'amount_agorot')::bigint), 0) from jsonb_array_elements(v_adj) a),
    'total_agorot', (select coalesce(sum((i ->> 'amount_agorot')::bigint), 0) from jsonb_array_elements(v_items) i)
                    + (select coalesce(sum((a ->> 'amount_agorot')::bigint), 0) from jsonb_array_elements(v_adj) a),
    'approved_at', null, 'approved_by', null);
end;
$$;
revoke all on function app.commission_statement_data(uuid, uuid, date, jsonb) from public, anon;
-- for the invoker wrappers below (schema app is not in the API); it asks app.commission_may_see itself
grant execute on function app.commission_statement_data(uuid, uuid, date, jsonb) to authenticated;

-- What a caller without cost rights may see of a statement: no profit and no rate of a profit plan (amounts only)
create or replace function app.commission_statement_redact(p_data jsonb, p_costs boolean) returns jsonb
language sql immutable
set search_path = ''
as $$
  select case
    when p_costs or coalesce(p_data -> 'plan' ->> 'kind', '') <> 'percent_profit' then p_data
    else p_data
      || jsonb_build_object(
           'plan', (p_data -> 'plan') - 'rate_bp'
                   || jsonb_build_object('rules', coalesce((select jsonb_agg(r - 'rate_bp')
                                                              from jsonb_array_elements(p_data -> 'plan' -> 'rules') r), '[]'::jsonb)),
           'items', coalesce((select jsonb_agg(i - 'basis_agorot' - 'rate_bp' order by n)
                                from jsonb_array_elements(p_data -> 'items') with ordinality e(i, n)), '[]'::jsonb))
  end
$$;
revoke all on function app.commission_statement_redact(jsonb, boolean) from public, anon;
-- pure; called by the invoker wrappers
grant execute on function app.commission_statement_redact(jsonb, boolean) to authenticated;

-- The month of a date as the first day, refused when it is not one
create or replace function app.commission_month_ok(p_month date) returns boolean
language sql immutable
set search_path = ''
as $$
  select p_month is not null and extract(day from p_month) = 1 and p_month between date '2000-01-01' and date '2100-12-01'
$$;
revoke all on function app.commission_month_ok(date) from public, anon;
-- pure; called by the invoker wrappers
grant execute on function app.commission_month_ok(date) to authenticated;

-- ----------------------------------------------------------------------------
-- The statement (CMS-04): whoever may see the person's commissions (owner (908) א)
-- ----------------------------------------------------------------------------
-- The costs of the lines a profit plan needs, read under the CALLER's RLS (PRD-06): nothing for a caller without cost
-- rights. INVOKER on purpose.
create or replace function app.commission_costs_for(p_org uuid, p_lines uuid[]) returns jsonb
language sql stable
set search_path = ''
as $$
  select coalesce(jsonb_object_agg(k.deal_line_id::text, k.cost_agorot), '{}'::jsonb)
    from public.deal_line_costs k
   where k.organization_id = p_org and k.deal_line_id = any(coalesce(p_lines, '{}'::uuid[]))
$$;
revoke all on function app.commission_costs_for(uuid, uuid[]) from public, anon;
grant execute on function app.commission_costs_for(uuid, uuid[]) to authenticated;

-- One statement as the caller may see it: the costs read with the caller's rights; an open month that needs costs the
-- caller may not read has no amounts yet (costs_pending); profit and the rate of a profit plan redacted without cost rights.
create or replace function app.commission_statement_for_caller(p_org uuid, p_user uuid, p_month date) returns jsonb
language plpgsql stable
set search_path = ''
as $$
declare
  v_lines uuid[];
  v_costs boolean := coalesce(app.can_view_costs(p_org), false);
  v_data jsonb;
begin
  v_lines := app.commission_cost_lines(p_org, p_user, p_month);
  v_data := app.commission_statement_data(p_org, p_user, p_month,
                                          case when v_costs then app.commission_costs_for(p_org, v_lines) else '{}'::jsonb end);
  if not v_costs and cardinality(v_lines) > 0 and v_data ->> 'status' = 'open' then
    -- the amounts of a profit plan are worked out only with the costs: none are shown until an approver with cost rights
    -- approves the month
    return v_data || jsonb_build_object(
      'costs_pending', true,
      'items', coalesce((select jsonb_agg(i - 'basis_agorot' - 'rate_bp' - 'amount_agorot' order by n)
                           from jsonb_array_elements(v_data -> 'items') with ordinality e(i, n)), '[]'::jsonb),
      'adjustments', '[]'::jsonb,
      'items_agorot', null, 'adjustments_agorot', null, 'total_agorot', null,
      'plan', (v_data -> 'plan') - 'rate_bp' - 'rules');
  end if;
  return app.commission_statement_redact(v_data, v_costs) || jsonb_build_object('costs_pending', false);
end;
$$;
revoke all on function app.commission_statement_for_caller(uuid, uuid, date) from public, anon;
grant execute on function app.commission_statement_for_caller(uuid, uuid, date) to authenticated;

create or replace function public.commission_statement(p_org uuid, p_user uuid, p_month date) returns jsonb
language plpgsql stable
set search_path = ''
set jit = off
as $$
declare
  v_zone text;
begin
  if not app.commission_may_see(p_org, p_user) then
    raise exception 'not permitted' using errcode = '42501';
  end if;
  if not app.commission_month_ok(p_month) then
    raise exception 'invalid month' using errcode = '22023', hint = 'commission:month';
  end if;
  if not coalesce(app.org_has_feature(p_org, 'commissions'), false) then
    raise exception 'commissions are not in the plan' using errcode = 'P0001', hint = 'feature:commissions';
  end if;
  select coalesce(o.timezone, 'Asia/Jerusalem') into v_zone from public.organizations o where o.id = p_org;
  return app.commission_statement_for_caller(p_org, p_user, p_month) || jsonb_build_object(
    'user_id', p_user, 'month', p_month,
    'month_ended', p_month < date_trunc('month', (now() at time zone v_zone))::date,
    'may_approve', app.commission_may_approve(p_org, p_user),
    'costs_shown', coalesce(app.can_view_costs(p_org), false));
end;
$$;
revoke all on function public.commission_statement(uuid, uuid, date) from public, anon;
grant execute on function public.commission_statement(uuid, uuid, date) to authenticated;

-- The people whose statements the caller may see this month: everyone with a plan or an approved statement then. Definer:
-- it reads the business's plan assignments and statements, and answers ids and names only.
create or replace function app.commission_people(p_org uuid, p_month date) returns table (user_id uuid, name text)
language sql stable security definer
set search_path = ''
as $$
  select u.user_id, coalesce(pr.full_name, '') as name
    from (select m.user_id from public.commission_plan_members m where m.organization_id = p_org
          union
          select s.user_id from public.commission_statements s where s.organization_id = p_org and s.month = p_month) u
    left join public.profiles pr on pr.id = u.user_id
   where app.commission_may_see(p_org, u.user_id)
   order by coalesce(pr.full_name, ''), u.user_id
   limit 500
$$;
revoke all on function app.commission_people(uuid, date) from public, anon;
grant execute on function app.commission_people(uuid, date) to authenticated;

-- The month's statements the caller may see (totals only; null while an open profit month waits for an approver)
create or replace function public.commission_overview(p_org uuid, p_month date) returns jsonb
language plpgsql stable
set search_path = ''
set jit = off
as $$
declare
  v_out jsonb := '[]'::jsonb;
  v_person record;
  v_data jsonb;
begin
  if app.membership_role(p_org) is null then
    raise exception 'not permitted' using errcode = '42501';
  end if;
  if not app.commission_month_ok(p_month) then
    raise exception 'invalid month' using errcode = '22023', hint = 'commission:month';
  end if;
  if not coalesce(app.org_has_feature(p_org, 'commissions'), false) then
    raise exception 'commissions are not in the plan' using errcode = 'P0001', hint = 'feature:commissions';
  end if;
  for v_person in select * from app.commission_people(p_org, p_month) loop
    v_data := app.commission_statement_for_caller(p_org, v_person.user_id, p_month);
    v_out := v_out || jsonb_build_array(jsonb_build_object(
      'user_id', v_person.user_id, 'name', v_person.name, 'status', v_data ->> 'status',
      'plan_name', v_data -> 'plan' ->> 'name',
      'lines', jsonb_array_length(v_data -> 'items') + jsonb_array_length(v_data -> 'adjustments'),
      'total_agorot', (v_data ->> 'total_agorot')::bigint,
      'may_approve', app.commission_may_approve(p_org, v_person.user_id)));
  end loop;
  return v_out;
end;
$$;
revoke all on function public.commission_overview(uuid, date) from public, anon;
grant execute on function public.commission_overview(uuid, date) to authenticated;

-- ----------------------------------------------------------------------------
-- Approval and lock (CMS-04)
-- ----------------------------------------------------------------------------
-- The store (definer: statements have no client write grant). Its one caller is public.commission_statement_approve, which
-- hands it the costs it read with the approver's own rights; the store judges every right again, and a month that needs
-- costs is approved only by someone who may read them (so the costs handed in give nothing the approver could not read).
create or replace function app.commission_statement_store(p_org uuid, p_user uuid, p_month date, p_needs_costs boolean,
                                                          p_costs jsonb) returns jsonb
language plpgsql volatile security definer
set search_path = ''
set jit = off
as $$
declare
  v_zone text;
  v_plan jsonb;
  v_data jsonb;
  v_id uuid;
begin
  if not app.commission_may_see(p_org, p_user) then
    raise exception 'not permitted' using errcode = '42501';
  end if;
  if not app.commission_may_approve(p_org, p_user) then
    raise exception 'not permitted to approve' using errcode = '42501', hint = 'commission:approve';
  end if;
  if not app.commission_month_ok(p_month) then
    raise exception 'invalid month' using errcode = '22023', hint = 'commission:month';
  end if;
  if not coalesce(app.org_has_feature(p_org, 'commissions'), false) then
    raise exception 'commissions are not in the plan' using errcode = 'P0001', hint = 'feature:commissions';
  end if;
  if (p_needs_costs or cardinality(app.commission_cost_lines(p_org, p_user, p_month)) > 0)
     and not coalesce(app.can_view_costs(p_org), false) then
    raise exception 'the month needs costs the approver may not see' using errcode = '42501', hint = 'commission:costs';
  end if;
  select coalesce(o.timezone, 'Asia/Jerusalem') into v_zone from public.organizations o where o.id = p_org;
  if p_month >= date_trunc('month', (now() at time zone v_zone))::date then
    raise exception 'the month has not ended' using errcode = 'P0001', hint = 'commission:month_open';
  end if;
  -- one approval at a time per person
  perform pg_advisory_xact_lock(hashtextextended('commission_statement:' || p_org::text || ':' || p_user::text, 0));
  if exists (select 1 from public.commission_statements s
              where s.organization_id = p_org and s.user_id = p_user and s.month = p_month) then
    return jsonb_build_object('ok', false, 'reason', 'approved');
  end if;
  v_plan := app.commission_plan_config(p_org, p_user);
  if v_plan is null then
    return jsonb_build_object('ok', false, 'reason', 'no_plan');
  end if;
  v_data := app.commission_statement_data(p_org, p_user, p_month, coalesce(p_costs, '{}'::jsonb));
  insert into public.commission_statements
    (organization_id, user_id, month, plan_snapshot, items, adjustments, items_agorot, adjustments_agorot, total_agorot,
     approved_by)
  values
    (p_org, p_user, p_month, v_plan, v_data -> 'items', v_data -> 'adjustments', (v_data ->> 'items_agorot')::bigint,
     (v_data ->> 'adjustments_agorot')::bigint, (v_data ->> 'total_agorot')::bigint, auth.uid())
  returning id into v_id;
  -- audited with the totals only (never the lines: a profit plan's lines hold profit)
  insert into public.audit_log (organization_id, actor_id, action, entity_type, entity_id, changes)
  values (p_org, auth.uid(), 'commission_approve', 'commission_statements', v_id,
          jsonb_build_object('user_id', p_user, 'month', p_month, 'total_agorot', (v_data ->> 'total_agorot')::bigint));
  return jsonb_build_object('ok', true, 'id', v_id, 'total_agorot', (v_data ->> 'total_agorot')::bigint);
end;
$$;
revoke all on function app.commission_statement_store(uuid, uuid, date, boolean, jsonb) from public, anon;
grant execute on function app.commission_statement_store(uuid, uuid, date, boolean, jsonb) to authenticated;

-- INVOKER: reads the costs with the approver's own rights, then hands them to the store
create or replace function public.commission_statement_approve(p_org uuid, p_user uuid, p_month date) returns jsonb
language plpgsql volatile
set search_path = ''
set jit = off
as $$
declare
  v_lines uuid[];
begin
  if not app.commission_may_see(p_org, p_user) then
    raise exception 'not permitted' using errcode = '42501';
  end if;
  if not app.commission_month_ok(p_month) then
    raise exception 'invalid month' using errcode = '22023', hint = 'commission:month';
  end if;
  v_lines := app.commission_cost_lines(p_org, p_user, p_month);
  return app.commission_statement_store(p_org, p_user, p_month, cardinality(v_lines) > 0,
                                        app.commission_costs_for(p_org, v_lines));
end;
$$;
revoke all on function public.commission_statement_approve(uuid, uuid, date) from public, anon;
grant execute on function public.commission_statement_approve(uuid, uuid, date) to authenticated;

-- ----------------------------------------------------------------------------
-- Export (CMS-04): the route logs before it answers; whoever may export (app.can_export) or the person's own statement
-- ----------------------------------------------------------------------------
create or replace function public.commission_statement_export_log(p_org uuid, p_user uuid, p_month date, p_rows integer,
                                                                  p_format text) returns void
language plpgsql volatile security definer
set search_path = ''
as $$
begin
  if not app.commission_may_see(p_org, p_user) then
    raise exception 'not permitted' using errcode = '42501';
  end if;
  if p_user is distinct from auth.uid() and not coalesce(app.can_export(p_org), false) then
    raise exception 'export is for owners, admins, team managers and members with the export permission' using errcode = '42501';
  end if;
  if not app.commission_month_ok(p_month) or p_rows is null or p_rows < 0 or p_rows > 100000
     or p_format is null or p_format not in ('csv', 'xlsx') then
    raise exception 'invalid export' using errcode = '22023';
  end if;
  if not coalesce(app.org_has_feature(p_org, 'commissions'), false) then
    raise exception 'commissions are not in the plan' using errcode = 'P0001', hint = 'feature:commissions';
  end if;
  insert into public.audit_log (organization_id, actor_id, action, entity_type, entity_id, changes)
  values (p_org, auth.uid(), 'export', 'commission_statements', null,
          jsonb_build_object('kind', 'commission_statement', 'user_id', p_user, 'month', p_month, 'rows', p_rows,
                             'format', p_format));
end;
$$;
revoke all on function public.commission_statement_export_log(uuid, uuid, date, integer, text) from public, anon;
grant execute on function public.commission_statement_export_log(uuid, uuid, date, integer, text) to authenticated;
