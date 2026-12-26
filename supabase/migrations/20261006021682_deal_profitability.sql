-- =============================================================================
-- EXP-02: deal profitability: revenue, less the product costs, less the deal's direct expenses (EXP-01)
-- =============================================================================
-- Owner, 26 December 2026, answer (903) ג: expenses feed the gross profit and the existing profit report. Built as two new
-- invoker functions beside public.report_gross_profit (PRD-06, 021112's text), which stays as it is:
-- * app.deal_profit_rows(org, deal ids) (invoker, so RLS decides what is counted: the deals, their lines, the line costs
--   (deal_line_costs, cost rights) and the expenses (cost rights)): per deal, revenue = the net (before VAT) of its lines by
--   report_gross_profit's rule (each line through app.document_totals at the VAT rate of the day the deal closed, today for
--   an open deal; an accepted quote's document discount split between the lines by app.discount_split while the lines are
--   still the quote's; keep the two in step), else, for a deal without lines, its amount (revenue_source 'amount'); product
--   cost = the costed lines' quantity x their kept cost (lines without a cost are counted apart); expenses = the deal's
--   expenses, each before VAT in a business that charges VAT (amount less its VAT part), else as paid; profit = revenue less
--   both. At most 500 deals a call (hint deal_profit:too_many).
-- * public.deal_profit_report(org, from, to, pipeline, owner) (invoker, jit off): {allowed:false} without the cost
--   rights (app.can_view_costs) or the `expenses` key; else the won deals of the period (report_gross_profit's won rule;
--   the latest 500, `more` when there are over 500), totals and up to 200 rows, the least profitable first, and the period's expenses not on any deal (counted apart, never
--   in a deal's profit).
-- * public.deal_profitability(org, deal) (invoker): the same figures for one deal (open, won or lost), for the deal card.
-- No statement starts with drop; no row removal. Every statement is safe to run twice.

create or replace function app.deal_profit_rows(p_org uuid, p_deals uuid[])
returns table (deal_id uuid, revenue bigint, revenue_source text, lines integer, costed_lines integer, product_cost bigint,
               expenses bigint, expense_count integer, profit bigint)
language plpgsql stable
set search_path = ''
as $$
begin
  if cardinality(coalesce(p_deals, '{}')) > 500 then
    raise exception 'too many deals' using errcode = 'P0001', hint = 'deal_profit:too_many';
  end if;
  return query
  with deal as (
    select d.id, d.amount_quote_id, d.amount_agorot,
           -- the rate a line priced with VAT is brought back to its net amount at: the day the deal closed (today while open)
           case when app.org_charges_vat(p_org) is distinct from false
                then coalesce(app.vat_rate_at((coalesce(d.closed_at, now()) at time zone coalesce(o.timezone, 'Asia/Jerusalem'))::date), 0)
                else 0 end as rate_bp
      from public.deals d
      join public.organizations o on o.id = d.organization_id
     where d.organization_id = p_org and d.id = any (p_deals) and d.deleted_at is null
  ), split as (
    -- DSC-01 (report_gross_profit's rule): an accepted quote's document discount split between the deal's lines
    select g.deal_id, g.ids, app.discount_split(g.totals, g.discount) as shares
      from (
        select l.deal_id, q.discount_total_agorot as discount, q.subtotal_agorot as subtotal,
               sum(l.total_agorot) as line_sum,
               array_agg(l.id order by l.position, l.id) as ids,
               array_agg(l.total_agorot order by l.position, l.id) as totals,
               bool_and(l.price_includes_vat = q.prices_include_vat) as same_mode
          from public.deal_lines l
          join deal w on w.id = l.deal_id
          join public.quotes q on q.organization_id = p_org and q.id = w.amount_quote_id and q.deal_id = w.id
                              and q.status = 'accepted'
         where l.organization_id = p_org and q.discount_total_agorot > 0
         group by l.deal_id, q.discount_total_agorot, q.subtotal_agorot) g
     where g.same_mode and g.line_sum = g.subtotal
  ), shares as (
    select s.line_id, s.share
      from split x
      cross join lateral unnest(x.ids, x.shares) as s(line_id, share)
     where x.shares is not null
  ), line as (
    select l.deal_id,
           (app.document_totals(
              jsonb_build_array(jsonb_build_object(
                'quantity', l.quantity, 'unit_price_agorot', l.unit_price_agorot, 'discount_bp', l.discount_bp,
                'discount_agorot', l.discount_agorot, 'vat_exempt', l.vat_exempt)),
              case when l.price_includes_vat then w.rate_bp else 0 end,
              l.price_includes_vat, null, sh.share) ->> 'net_total_agorot')::bigint as net,
           case when k.cost_agorot is null then null else round(l.quantity * k.cost_agorot)::bigint end as cost
      from public.deal_lines l
      join deal w on w.id = l.deal_id
      left join shares sh on sh.line_id = l.id
      left join public.deal_line_costs k on k.organization_id = l.organization_id and k.deal_line_id = l.id
     where l.organization_id = p_org
  ), per_deal as (
    select x.deal_id, count(*)::integer as n, count(x.cost)::integer as costed, sum(x.net)::bigint as net,
           coalesce(sum(x.cost), 0)::bigint as cost
      from line x
     group by x.deal_id
  ), spent as (
    select e.deal_id, count(*)::integer as n,
           sum(case when app.org_charges_vat(p_org) is distinct from false then e.amount_agorot - e.vat_agorot
                    else e.amount_agorot end)::bigint as amount
      from public.expenses e
     where e.organization_id = p_org and e.deal_id = any (p_deals)
     group by e.deal_id
  )
  select d.id,
         coalesce(pd.net, d.amount_agorot, 0)::bigint,
         case when pd.deal_id is not null then 'lines' when d.amount_agorot is not null then 'amount' else 'none' end,
         coalesce(pd.n, 0), coalesce(pd.costed, 0), coalesce(pd.cost, 0)::bigint,
         coalesce(s.amount, 0)::bigint, coalesce(s.n, 0),
         (coalesce(pd.net, d.amount_agorot, 0) - coalesce(pd.cost, 0) - coalesce(s.amount, 0))::bigint
    from deal d
    left join per_deal pd on pd.deal_id = d.id
    left join spent s on s.deal_id = d.id;
end;
$$;
revoke all on function app.deal_profit_rows(uuid, uuid[]) from public, anon;
grant execute on function app.deal_profit_rows(uuid, uuid[]) to authenticated;

create or replace function public.deal_profit_report(
  p_org uuid, p_from timestamptz, p_to timestamptz, p_pipeline uuid default null, p_owner uuid default null)
returns jsonb
language sql stable
set search_path = ''
set jit = off
as $$
  with allowed as (
    select app.can_view_costs(p_org) and app.org_has_feature(p_org, 'expenses') as ok
  ), won as (
    -- report_gross_profit's won rule (keep in step)
    select d.id, d.name, row_number() over (order by d.closed_at desc, d.id) as n
      from public.deals d
     where (select ok from allowed)
       and d.organization_id = p_org and d.deleted_at is null and d.status = 'won'
       and d.closed_at >= p_from and d.closed_at < p_to
       and (p_pipeline is null or d.pipeline_id = p_pipeline)
       and (p_owner is null or d.owner_id = p_owner)
     order by d.closed_at desc, d.id
     limit 501
  ), r as (
    select x.*, w.name
      from app.deal_profit_rows(p_org, (select coalesce(array_agg(id), '{}') from won where n <= 500)) x
      join won w on w.id = x.deal_id and w.n <= 500
  ), loose as (
    -- the period's expenses not on any deal (in the business's zone), counted apart
    select count(*) as n,
           coalesce(sum(case when app.org_charges_vat(p_org) is distinct from false then e.amount_agorot - e.vat_agorot
                             else e.amount_agorot end), 0) as amount
      from public.expenses e
      join public.organizations o on o.id = e.organization_id
     where (select ok from allowed)
       and e.organization_id = p_org and e.deal_id is null
       and e.spent_on >= (p_from at time zone coalesce(o.timezone, 'Asia/Jerusalem'))::date
       and e.spent_on < (p_to at time zone coalesce(o.timezone, 'Asia/Jerusalem'))::date
  )
  select case when not (select ok from allowed) then jsonb_build_object('allowed', false) else jsonb_build_object(
    'allowed', true,
    'totals', jsonb_build_object(
      'deals', (select count(*) from r),
      'more', (select count(*) from won) > 500,
      'revenue', (select coalesce(sum(revenue), 0) from r),
      'product_cost', (select coalesce(sum(product_cost), 0) from r),
      'expenses', (select coalesce(sum(expenses), 0) from r),
      'profit', (select coalesce(sum(profit), 0) from r),
      'uncosted_lines', (select coalesce(sum(lines - costed_lines), 0) from r),
      'deals_by_amount', (select count(*) from r where revenue_source = 'amount'),
      'expenses_without_deal', (select amount from loose),
      'expenses_without_deal_count', (select n from loose)),
    'rows', coalesce((
      select jsonb_agg(jsonb_build_object(
               'deal_id', t.deal_id, 'name', t.name, 'revenue', t.revenue, 'revenue_source', t.revenue_source,
               'lines', t.lines, 'costed_lines', t.costed_lines, 'product_cost', t.product_cost, 'expenses', t.expenses,
               'expense_count', t.expense_count, 'profit', t.profit,
               'margin_bp', case when t.revenue = 0 then null else round(t.profit * 10000.0 / t.revenue)::integer end)
             order by t.profit, t.name, t.deal_id)
        from (select * from r order by profit, name, deal_id limit 200) t), '[]'::jsonb)) end;
$$;
revoke all on function public.deal_profit_report(uuid, timestamptz, timestamptz, uuid, uuid) from public, anon;
grant execute on function public.deal_profit_report(uuid, timestamptz, timestamptz, uuid, uuid) to authenticated;

create or replace function public.deal_profitability(p_org uuid, p_deal uuid)
returns jsonb
language sql stable
set search_path = ''
as $$
  select case when not (app.can_view_costs(p_org) and app.org_has_feature(p_org, 'expenses'))
              then jsonb_build_object('allowed', false)
              else coalesce((
                select jsonb_build_object(
                         'allowed', true, 'deal_id', x.deal_id, 'revenue', x.revenue, 'revenue_source', x.revenue_source,
                         'lines', x.lines, 'costed_lines', x.costed_lines, 'product_cost', x.product_cost,
                         'expenses', x.expenses, 'expense_count', x.expense_count, 'profit', x.profit,
                         'margin_bp', case when x.revenue = 0 then null else round(x.profit * 10000.0 / x.revenue)::integer end)
                  from app.deal_profit_rows(p_org, array[p_deal]) x), jsonb_build_object('allowed', true, 'deal_id', null)) end;
$$;
revoke all on function public.deal_profitability(uuid, uuid) from public, anon;
grant execute on function public.deal_profitability(uuid, uuid) to authenticated;
