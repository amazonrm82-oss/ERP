-- =============================================================================
-- CMS-01..CMS-05 review fixes (lane w5-h, independent review)
-- =============================================================================
-- 1. A profit month needs every deal line's cost. deal_line_costs_select asks app.can_view_costs AND that the caller reads
--    the deal line, so an approver who reads only some of the deals (a manager and a split deal of another team) would read
--    only some costs: the profit would drop and a wrong amount would be locked. The INVOKER wrappers now count, under the
--    caller's own RLS, the cost lines (app.commission_cost_lines) the caller reads (app.commission_costs_complete): fewer
--    than all = the view shows no amounts (costs_pending, costs_partial) and approval is refused (hint
--    commission:costs_partial). No definer reads a cost table (test 120).
-- 2. An approved statement no longer hangs on the membership: its foreign key to memberships is removed (the organization
--    key stays), user_id is kept as data and a person who left is shown as "עובד שעזב". A split still cascades with its
--    membership, but offsets of an approved month are judged against the shares stored with that month
--    (commission_statements.deal_shares: every deal the month's basis touched, its share then, zeros included), so a split
--    removed or changed later (by a person or by a membership cascade) never makes an offset on an approved month; a deal
--    first seen later (won, paid or invoiced after the approval) takes the live share.
-- 3. commission_splits_select: a person sees their own split, the splits of people whose commissions they may see
--    (app.commission_may_see), and every split of a deal they may write splits on.
-- 4. A person without a current plan (plan removed or switched off, or the person left) still has their offsets: listed
--    while they have an approved statement in the last 24 months, and approvable when the month carries offsets (stored with
--    the plan '{}', read back as no plan).
-- 5. The payment and document bases leave out a payment or document whose deal is in the recycle bin, as the won-deal basis
--    leaves out a deal in the bin (moving the deal to the bin after approval is an offset, restoring it another).
-- 6. Approval of one's own statement: never by a manager; an owner or admin only when no other active owner or admin exists
--    (a single-owner business would otherwise be stuck; the audit entry names the approver). A manager writes splits only on
--    a deal app.can_edit_record AND app.my_record_edit_ok (PRM-03 custom role, PRM-04 pipeline) allow.
-- Accepted (review, recorded): a rep's statement shows the label (deal name) and revenue of every split deal, also one the
--   rep cannot read; on a profit plan the profit can be inferred from an approved line's amount and the plan's rate when the
--   rep knows the rate.
-- Redefined here (source): app.commission_may_approve (021676), app.commission_splits_writable (021675),
--   app.commission_month_items (021676; the 5-argument form retired as app.commission_month_items_021677_retired),
--   app.commission_cost_lines, app.commission_statement_data, app.commission_statement_for_caller, app.commission_people,
--   app.commission_statement_store, public.commission_statement_approve (all 021676); policy commission_splits_select
--   (021675).
-- No destructive statement, no row removal, no escaped code point; every statement is safe to run twice.

-- ----------------------------------------------------------------------------
-- 2. statements stand alone; the shares an approved month was judged with
-- ----------------------------------------------------------------------------
alter table public.commission_statements drop constraint if exists commission_statements_member_fkey;
alter table public.commission_statements add column if not exists deal_shares jsonb not null default '{}'::jsonb;
-- no client select grant on deal_shares (as plan_snapshot, items and adjustments)

-- ----------------------------------------------------------------------------
-- 6. approval of one's own statement
-- ----------------------------------------------------------------------------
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
    -- one's own statement only when nobody else could approve it
    return p_user <> auth.uid()
        or not exists (select 1 from public.memberships m
                        where m.organization_id = p_org and m.user_id <> auth.uid() and m.status = 'active'
                          and m.role in ('owner', 'admin'));
  end if;
  return v_role = 'manager' and p_user <> auth.uid() and app.commission_may_see(p_org, p_user);
end;
$$;
revoke all on function app.commission_may_approve(uuid, uuid) from public, anon;
grant execute on function app.commission_may_approve(uuid, uuid) to authenticated;

create or replace function app.commission_splits_writable(p_org uuid, p_deal uuid) returns boolean
language plpgsql stable security definer
set search_path = ''
as $$
declare
  v_role text := app.membership_role(p_org)::text;
  v_deal record;
begin
  if v_role is null or not app.org_writable(p_org) then
    return false;
  end if;
  select d.owner_id, d.team_id, d.created_by, d.pipeline_id, d.deleted_at into v_deal
    from public.deals d where d.organization_id = p_org and d.id = p_deal;
  if not found or v_deal.deleted_at is not null then
    return false;
  end if;
  if v_role in ('owner', 'admin') then
    return true;
  end if;
  return v_role = 'manager'
     and app.can_edit_record(p_org, v_deal.owner_id, v_deal.team_id)
     and app.my_record_edit_ok(p_org, 'deal', v_deal.owner_id, v_deal.team_id, v_deal.created_by, v_deal.pipeline_id);
end;
$$;
revoke all on function app.commission_splits_writable(uuid, uuid) from public, anon;
grant execute on function app.commission_splits_writable(uuid, uuid) to authenticated;

-- 3. who sees a split
alter policy commission_splits_select on public.commission_splits
  using (app.is_member(organization_id)
         and (user_id = (select auth.uid())
              or app.commission_may_see(organization_id, user_id)
              or app.commission_splits_writable(organization_id, deal_id)));

-- ----------------------------------------------------------------------------
-- The month's lines, with the stored shares of an approved month (2) and without binned deals (5)
-- ----------------------------------------------------------------------------
do $$
begin
  if to_regprocedure('app.commission_month_items(uuid, uuid, date, jsonb, jsonb)') is not null then
    alter function app.commission_month_items(uuid, uuid, date, jsonb, jsonb) rename to commission_month_items_021677_retired;
    revoke all on function app.commission_month_items_021677_retired(uuid, uuid, date, jsonb, jsonb)
      from public, anon, authenticated, service_role;
  end if;
end;
$$;

-- p_shares: the shares stored with an approved month ({deal id: share_bp}); null = live shares. A deal the map does not
-- name takes its live share.
create or replace function app.commission_month_items(p_org uuid, p_user uuid, p_month date, p_plan jsonb, p_costs jsonb,
                                                      p_shares jsonb)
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
  v_shares jsonb := coalesce(p_shares, '{}'::jsonb);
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
             coalesce((v_shares ->> d.id::text)::integer, app.commission_deal_share(p_org, d.id, d.owner_id, p_user)) as share_bp,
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
               case when dl.id is not null
                      then coalesce((v_shares ->> dl.id::text)::integer, app.commission_deal_share(p_org, dl.id, dl.owner_id, p_user))
                    when c.id is not null then case when c.owner_id = p_user then 10000 else 0 end
                    when co.id is not null then case when co.owner_id = p_user then 10000 else 0 end
                    else 0 end as share_bp
          from public.accounting_documents d
          left join public.deals dl on dl.organization_id = p_org and dl.id = d.deal_id
          left join public.contacts c on c.organization_id = p_org and c.id = d.contact_id
          left join public.companies co on co.organization_id = p_org and co.id = d.company_id
         where d.organization_id = p_org and d.status = 'active' and d.imported_at is null
           and d.doc_type in ('tax_invoice', 'tax_invoice_receipt', 'credit_invoice')
           and d.doc_date >= p_month and d.doc_date < v_end
           and (d.deal_id is null or (dl.id is not null and dl.deleted_at is null))) x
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
               case when dl.id is not null
                      then coalesce((v_shares ->> dl.id::text)::integer, app.commission_deal_share(p_org, dl.id, dl.owner_id, p_user))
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
          left join public.contacts c on c.organization_id = p_org and c.id = y.contact_id
         where y.deal_id is null or (dl.id is not null and dl.deleted_at is null)) x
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
revoke all on function app.commission_month_items(uuid, uuid, date, jsonb, jsonb, jsonb) from public, anon, authenticated;

-- The shares of every deal a month's basis touches (zeros included), kept with the approval. Ids and numbers only.
create or replace function app.commission_month_shares(p_org uuid, p_user uuid, p_month date, p_basis text) returns jsonb
language sql stable security definer
set search_path = ''
as $$
  with z as (
    select coalesce(o.timezone, 'Asia/Jerusalem') as zone from public.organizations o where o.id = p_org
  ), deals as (
    select d.id, d.owner_id from public.deals d, z
     where p_basis = 'won_deal' and d.organization_id = p_org and d.deleted_at is null and d.status = 'won'
       and d.closed_at >= (p_month::timestamp at time zone z.zone)
       and d.closed_at < ((p_month + interval '1 month')::date::timestamp at time zone z.zone)
    union
    select dl.id, dl.owner_id from public.accounting_documents a
      join public.deals dl on dl.organization_id = a.organization_id and dl.id = a.deal_id
     where p_basis = 'document' and a.organization_id = p_org
       and a.doc_date >= p_month and a.doc_date < (p_month + interval '1 month')::date
    union
    select dl.id, dl.owner_id from public.payments p
      join public.deals dl on dl.organization_id = p.organization_id and dl.id = p.deal_id
     where p_basis = 'payment' and p.organization_id = p_org
       and p.paid_on >= p_month and p.paid_on < (p_month + interval '1 month')::date
    union
    select dl.id, dl.owner_id from public.payment_refunds r
      join public.payments p on p.organization_id = r.organization_id and p.id = r.payment_id
      join public.deals dl on dl.organization_id = p.organization_id and dl.id = p.deal_id
     where p_basis = 'payment' and r.organization_id = p_org
       and r.refunded_on >= p_month and r.refunded_on < (p_month + interval '1 month')::date
  )
  select coalesce(jsonb_object_agg(d.id::text, app.commission_deal_share(p_org, d.id, d.owner_id, p_user)), '{}'::jsonb)
    from deals d
$$;
revoke all on function app.commission_month_shares(uuid, uuid, date, text) from public, anon, authenticated;

-- The cost lines: as 021676, with an approved month's stored shares
create or replace function app.commission_cost_lines(p_org uuid, p_user uuid, p_month date) returns uuid[]
language plpgsql stable security definer
set search_path = ''
as $$
declare
  v_zone text;
  v_plan jsonb;
  v_shares jsonb := '{}'::jsonb;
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
        select array_agg(distinct l.id)
          from public.deals d
          join public.deal_lines l on l.organization_id = d.organization_id and l.deal_id = d.id
         where d.organization_id = p_org and d.deleted_at is null and d.status = 'won'
           and d.closed_at >= (v_month::timestamp at time zone v_zone)
           and d.closed_at < ((v_month + interval '1 month')::date::timestamp at time zone v_zone)
           and coalesce((v_shares ->> d.id::text)::integer, app.commission_deal_share(p_org, d.id, d.owner_id, p_user)) > 0), '{}');
    end if;
    -- then each approved month right before it, with its own plan and shares (the offsets it may carry)
    v_month := (v_month - interval '1 month')::date;
    exit when v_month < (p_month - interval '24 months')::date;
    select s.plan_snapshot, s.deal_shares into v_plan, v_shares from public.commission_statements s
     where s.organization_id = p_org and s.user_id = p_user and s.month = v_month;
    exit when not found;
  end loop;
  return (select coalesce(array_agg(distinct x), '{}') from unnest(v_lines) x);
end;
$$;
revoke all on function app.commission_cost_lines(uuid, uuid, date) from public, anon;
grant execute on function app.commission_cost_lines(uuid, uuid, date) to authenticated;

-- ----------------------------------------------------------------------------
-- 1. whether the caller reads every cost line (INVOKER: the deal lines under the caller's own RLS; no cost is read)
-- ----------------------------------------------------------------------------
create or replace function app.commission_costs_complete(p_org uuid, p_lines uuid[]) returns boolean
language sql stable
set search_path = ''
as $$
  select coalesce(app.can_view_costs(p_org), false)
     and (select count(*) from public.deal_lines l
           where l.organization_id = p_org and l.id = any(coalesce(p_lines, '{}'::uuid[])))
         = coalesce(cardinality(p_lines), 0)
$$;
revoke all on function app.commission_costs_complete(uuid, uuid[]) from public, anon;
grant execute on function app.commission_costs_complete(uuid, uuid[]) to authenticated;

-- ----------------------------------------------------------------------------
-- A month's statement: an approved month's offsets judged with its stored shares (2); no plan read back as null (4)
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
      'status', 'approved', 'plan', nullif(v_row.plan_snapshot, '{}'::jsonb), 'items', v_row.items,
      'adjustments', v_row.adjustments, 'items_agorot', v_row.items_agorot, 'adjustments_agorot', v_row.adjustments_agorot,
      'total_agorot', v_row.total_agorot, 'approved_at', v_row.approved_at, 'approved_by', v_row.approved_by);
  end if;

  v_plan := app.commission_plan_config(p_org, p_user);
  v_items := app.commission_month_items(p_org, p_user, p_month, v_plan, p_costs, null);

  v_month := (p_month - interval '1 month')::date;
  loop
    exit when v_month < (p_month - interval '24 months')::date;
    select * into v_prev from public.commission_statements s
     where s.organization_id = p_org and s.user_id = p_user and s.month = v_month;
    exit when not found;
    v_live := app.commission_month_items(p_org, p_user, v_month, nullif(v_prev.plan_snapshot, '{}'::jsonb), p_costs,
                                         v_prev.deal_shares);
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
grant execute on function app.commission_statement_data(uuid, uuid, date, jsonb) to authenticated;

-- One statement as the caller may see it (1): no amounts while the caller lacks cost rights or reads only some cost lines
create or replace function app.commission_statement_for_caller(p_org uuid, p_user uuid, p_month date) returns jsonb
language plpgsql stable
set search_path = ''
as $$
declare
  v_lines uuid[];
  v_costs boolean := coalesce(app.can_view_costs(p_org), false);
  v_complete boolean;
  v_data jsonb;
begin
  v_lines := app.commission_cost_lines(p_org, p_user, p_month);
  v_complete := cardinality(v_lines) = 0 or app.commission_costs_complete(p_org, v_lines);
  v_data := app.commission_statement_data(p_org, p_user, p_month,
                                          case when v_costs and v_complete then app.commission_costs_for(p_org, v_lines)
                                               else '{}'::jsonb end);
  if not v_complete and v_data ->> 'status' = 'open' then
    -- the amounts of a profit plan need every cost: none are shown until an approver who reads them all approves the month
    return v_data || jsonb_build_object(
      'costs_pending', true,
      'costs_partial', v_costs,
      'items', coalesce((select jsonb_agg(i - 'basis_agorot' - 'rate_bp' - 'amount_agorot' order by n)
                           from jsonb_array_elements(v_data -> 'items') with ordinality e(i, n)), '[]'::jsonb),
      'adjustments', '[]'::jsonb,
      'items_agorot', null, 'adjustments_agorot', null, 'total_agorot', null,
      'plan', case when v_data -> 'plan' is null or jsonb_typeof(v_data -> 'plan') <> 'object' then v_data -> 'plan'
                   else (v_data -> 'plan') - 'rate_bp' - 'rules' end);
  end if;
  return app.commission_statement_redact(v_data, v_costs) || jsonb_build_object('costs_pending', false, 'costs_partial', false);
end;
$$;
revoke all on function app.commission_statement_for_caller(uuid, uuid, date) from public, anon;
grant execute on function app.commission_statement_for_caller(uuid, uuid, date) to authenticated;

-- The people listed for a month (4): a current plan, or an approved statement in the last 24 months up to the month. A
-- person who left (no membership) is listed as "עובד שעזב".
create or replace function app.commission_people(p_org uuid, p_month date) returns table (user_id uuid, name text)
language sql stable security definer
set search_path = ''
as $$
  select u.user_id,
         case when exists (select 1 from public.memberships m where m.organization_id = p_org and m.user_id = u.user_id)
              then coalesce(pr.full_name, '') else 'עובד שעזב' end as name
    from (select m.user_id from public.commission_plan_members m where m.organization_id = p_org
          union
          select s.user_id from public.commission_statements s
           where s.organization_id = p_org and s.month <= p_month and s.month >= (p_month - interval '24 months')::date) u
    left join public.profiles pr on pr.id = u.user_id
   where app.commission_may_see(p_org, u.user_id)
   order by 2, u.user_id
   limit 500
$$;
revoke all on function app.commission_people(uuid, date) from public, anon;
grant execute on function app.commission_people(uuid, date) to authenticated;

-- ----------------------------------------------------------------------------
-- Approval: the shares kept (2), no plan but offsets (4), every cost read (1)
-- ----------------------------------------------------------------------------
-- A re-run of this file after 021678 (tests 64 and 88 re-run it, rerunClosure) must not leave a second store: 021678
-- retires this boolean form as app.commission_statement_store_021678_retired, so a re-run first gives the retired copy its
-- name back, the create below replaces it, and 021678's re-run retires it again (wave 5 merge; a fresh build skips this).
do $$
begin
  if to_regprocedure('app.commission_statement_store_021678_retired(uuid, uuid, date, boolean, jsonb)') is not null
     and to_regprocedure('app.commission_statement_store(uuid, uuid, date, boolean, jsonb)') is null then
    alter function app.commission_statement_store_021678_retired(uuid, uuid, date, boolean, jsonb)
      rename to commission_statement_store;
  end if;
end;
$$;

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
  perform pg_advisory_xact_lock(hashtextextended('commission_statement:' || p_org::text || ':' || p_user::text, 0));
  if exists (select 1 from public.commission_statements s
              where s.organization_id = p_org and s.user_id = p_user and s.month = p_month) then
    return jsonb_build_object('ok', false, 'reason', 'approved');
  end if;
  v_plan := app.commission_plan_config(p_org, p_user);
  v_data := app.commission_statement_data(p_org, p_user, p_month, coalesce(p_costs, '{}'::jsonb));
  -- no current plan: approvable only to settle offsets of earlier approved months
  if v_plan is null and jsonb_array_length(v_data -> 'adjustments') = 0 then
    return jsonb_build_object('ok', false, 'reason', 'no_plan');
  end if;
  insert into public.commission_statements
    (organization_id, user_id, month, plan_snapshot, deal_shares, items, adjustments, items_agorot, adjustments_agorot,
     total_agorot, approved_by)
  values
    (p_org, p_user, p_month, coalesce(v_plan, '{}'::jsonb),
     case when v_plan is null then '{}'::jsonb else app.commission_month_shares(p_org, p_user, p_month, v_plan ->> 'basis') end,
     v_data -> 'items', v_data -> 'adjustments', (v_data ->> 'items_agorot')::bigint,
     (v_data ->> 'adjustments_agorot')::bigint, (v_data ->> 'total_agorot')::bigint, auth.uid())
  returning id into v_id;
  insert into public.audit_log (organization_id, actor_id, action, entity_type, entity_id, changes)
  values (p_org, auth.uid(), 'commission_approve', 'commission_statements', v_id,
          jsonb_build_object('user_id', p_user, 'month', p_month, 'total_agorot', (v_data ->> 'total_agorot')::bigint));
  return jsonb_build_object('ok', true, 'id', v_id, 'total_agorot', (v_data ->> 'total_agorot')::bigint);
end;
$$;
revoke all on function app.commission_statement_store(uuid, uuid, date, boolean, jsonb) from public, anon;
grant execute on function app.commission_statement_store(uuid, uuid, date, boolean, jsonb) to authenticated;

-- INVOKER: refuses a month whose cost lines the approver does not all read, then hands the costs to the store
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
  if cardinality(v_lines) > 0 and coalesce(app.can_view_costs(p_org), false)
     and not app.commission_costs_complete(p_org, v_lines) then
    raise exception 'the approver does not read every deal line of the month' using errcode = '42501',
      hint = 'commission:costs_partial';
  end if;
  return app.commission_statement_store(p_org, p_user, p_month, cardinality(v_lines) > 0,
                                        app.commission_costs_for(p_org, v_lines));
end;
$$;
revoke all on function public.commission_statement_approve(uuid, uuid, date) from public, anon;
grant execute on function public.commission_statement_approve(uuid, uuid, date) to authenticated;
