-- =============================================================================
-- EXP-02: project profitability: revenue, less the product costs, less the direct expenses
-- =============================================================================
-- Spec (EXP-02): "רווחיות עסקה ופרויקט: הכנסה, פחות עלות המוצרים, פחות הוצאות ישירות". The deal part was built in 021652
-- (app.deal_profit_rows, public.deal_profitability); PRJ-06 (021903) gave a project budget vs actual but no profit figure.
-- public.project_profitability(org, project) (INVOKER: RLS decides what is counted) answers the same figures for a project,
-- by deal profitability's rules exactly:
-- * {allowed:false} unless the caller reads the project, the business holds `projects` and `expenses`, and the caller has
--   the cost rights (app.can_view_costs): costs are never shown without them (as public.deal_profitability).
-- * revenue, revenue_source, lines, costed_lines and product_cost come from app.deal_profit_rows for the project's deal
--   (revenue = its lines' net before VAT by report_gross_profit's rule, else its amount, else 'none' for a deal with neither;
--   product cost = the costed lines' quantity x their kept cost). A project without a deal has no revenue
--   (revenue_source 'no_deal'); a deal the caller does
--   not read, or one in the recycle bin, answers revenue_source 'hidden' with revenue, product cost and profit null, so a
--   partial figure is never shown as the profit.
-- * expenses = the expenses linked to the project (project_id), the same set PRJ-06's budget card counts, so the page holds
--   one rule and the figure does not depend on who looks. Before VAT in a business that charges VAT (amount less its VAT
--   part), else as paid (EXP-02).
-- * profit = revenue - product cost - expenses; margin_bp as deal profitability. The hours are a sale price (PRJ-06's
--   hourly rate), not a cost, so they are not subtracted.
-- No statement starts with drop; nothing is deleted; safe to run twice.

create or replace function public.project_profitability(p_org uuid, p_project uuid) returns jsonb
language plpgsql stable security invoker
set search_path = ''
as $$
declare
  v_deal uuid;
  v_found boolean;
  v_row record;
  v_has_row boolean := false;
  v_expenses bigint;
  v_expense_count integer;
  v_revenue bigint;
  v_cost bigint;
  v_source text;
  v_profit bigint;
begin
  select p.deal_id, true into v_deal, v_found
    from public.projects p where p.organization_id = p_org and p.id = p_project;
  if not coalesce(v_found, false)
     or not coalesce(app.org_has_feature(p_org, 'projects'), false)
     or not coalesce(app.org_has_feature(p_org, 'expenses'), false)
     or not coalesce(app.can_view_costs(p_org), false) then
    return jsonb_build_object('allowed', false);
  end if;

  if v_deal is not null then
    select * into v_row from app.deal_profit_rows(p_org, array[v_deal]) x;
    v_has_row := found;
  end if;

  select coalesce(sum(case when app.org_charges_vat(p_org) is distinct from false then x.amount_agorot - x.vat_agorot
                           else x.amount_agorot end), 0)::bigint,
         count(*)::integer
    into v_expenses, v_expense_count
    from public.expenses x
   where x.organization_id = p_org
     and x.project_id = p_project;

  if v_deal is null then
    v_source := 'no_deal';
    v_revenue := 0;
    v_cost := 0;
  elsif v_has_row then
    v_source := v_row.revenue_source;
    v_revenue := v_row.revenue;
    v_cost := v_row.product_cost;
  else
    v_source := 'hidden';
  end if;
  if v_revenue is not null then
    v_profit := v_revenue - v_cost - v_expenses;
  end if;

  return jsonb_build_object(
    'allowed', true,
    'project_id', p_project,
    'deal_id', case when v_has_row then v_deal end,
    'revenue', v_revenue,
    'revenue_source', v_source,
    'lines', case when v_has_row then v_row.lines else 0 end,
    'costed_lines', case when v_has_row then v_row.costed_lines else 0 end,
    'product_cost', v_cost,
    'expenses', v_expenses,
    'expense_count', v_expense_count,
    'profit', v_profit,
    'margin_bp', case when v_profit is null or v_revenue = 0 then null else round(v_profit * 10000.0 / v_revenue)::integer end,
    'currency', 'ILS');
end;
$$;
revoke all on function public.project_profitability(uuid, uuid) from public, anon;
grant execute on function public.project_profitability(uuid, uuid) to authenticated;

notify pgrst, 'reload schema';
