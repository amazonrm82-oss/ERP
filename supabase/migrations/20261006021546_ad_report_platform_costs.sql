-- =============================================================================
-- ADS-06, the owner's answers of 20 December 2026: "804 ב, לפלטפורמה בלבד, לא למודעה. 805 ב."
-- =============================================================================
-- (804) ב: the lead quality report (public.report_ad_performance) and the shared snapshot also give the cost per PLATFORM
--   (meta, google): the pulled spend of the period's days of that platform (public.ad_spend_days.platform), its cost per lead,
--   per relevant lead, per won deal and its ROI, by the same rules as the totals and the campaigns. Never per ad. 'other' (a
--   lead with no click id) has no account, so its cost is null. A platform with spend and no lead in the period is listed
--   (leads 0). The report answers the cost keys on every platform row, null without app.can_view_costs (its spend is empty
--   then), exactly as on the campaign rows.
-- (805) ב: the cost per RELEVANT lead (the report already computes it on the totals and per campaign; now per platform too) is
--   kept in a snapshot beside the cost per lead (app.ad_report_cost_keys adds `cost_per_relevant`).
-- 798's rule is unchanged: a snapshot keeps any cost key only when its maker holds app.can_view_costs at the store (judged in
--   app.ad_report_link_store, untouched here); public.ad_report_public (untouched) answers `costs_shown` only then. A snapshot
--   without costs keeps 021541's keys exactly (the platforms too: a platform without leads is left out there). Snapshots made
--   under 021542 keep their stored keys (no `cost_per_relevant`, no platform costs); the page reads both.
-- The order stays leads, won deals, label for campaigns and ads, and the platform key for platforms: never the cost.
-- Same signatures (create or replace). Every statement is safe to run twice. No drops, no row removal, no escaped code points.

-- ----------------------------------------------------------------------------
-- The report: 021522's body; spend_rows keeps the platform, by_platform meets the platform's spend
-- ----------------------------------------------------------------------------
create or replace function public.report_ad_performance(p_org uuid, p_from timestamptz, p_to timestamptz)
returns jsonb
language plpgsql stable
set search_path = ''
set jit = off
as $$
declare
  v_costs  boolean;
  v_result jsonb;
begin
  if not app.is_admin(p_org) or not app.org_has_feature(p_org, 'ad_platforms') then
    return jsonb_build_object('allowed', false);
  end if;
  if p_from is null or p_to is null or p_from > p_to or p_to - p_from > interval '3660 days' then
    raise exception 'invalid period' using errcode = '22023', hint = 'report:range';
  end if;
  v_costs := app.can_view_costs(p_org);

  with zone as (
    select coalesce((select o.timezone from public.organizations o where o.id = p_org), 'Asia/Jerusalem') as tz
  ),
  bounds as (
    select (p_from at time zone z.tz)::date as d_from, (p_to at time zone z.tz)::date as d_to from zone z
  ),
  leads_in as materialized (
    select l.id, l.converted_deal_id,
           coalesce(nullif(btrim(l.campaign), ''), nullif(btrim(l.utm ->> 'utm_campaign'), '')) as campaign,
           nullif(btrim(l.utm ->> 'utm_content'), '') as ad,
           case when l.meta_lead_id is not null or l.fbclid is not null then 'meta'
                when l.gclid is not null then 'google' else 'other' end as platform,
           -- owner (793) ג: the business's chosen statuses; none chosen = the default rule
           case when cardinality(rs.ids) > 0 then l.status_id = any (rs.ids)
                else (coalesce(s.kind::text, 'open') <> 'disqualified' and (l.converted_at is not null or l.last_contacted_at is not null))
           end as relevant
      from public.leads l
      cross join (select coalesce((select a.relevant_status_ids from public.ad_platform_settings a where a.organization_id = p_org),
                                  '{}'::uuid[]) as ids) rs
      left join public.lead_statuses s on s.organization_id = l.organization_id and s.id = l.status_id

     where l.organization_id = p_org and l.deleted_at is null and l.created_at >= p_from and l.created_at < p_to
  ),
  spend_rows as materialized (
    select a.platform, a.campaign_ref, btrim(a.campaign_name) as campaign_name, a.cost_agorot
      from public.ad_spend_days a, bounds b
     where a.organization_id = p_org and a.day >= b.d_from and a.day < b.d_to and v_costs
  ),
  -- one row per campaign id (lower case), its name as the key leads of that id are grouped by; met by one hash join
  spend_keys as materialized (
    select distinct on (lower(r.campaign_ref)) lower(r.campaign_ref) as rkey, lower(r.campaign_name) as ckey
      from spend_rows r order by lower(r.campaign_ref), r.campaign_name
  ),
  lead_rows as materialized (
    select li.campaign, li.ad, li.platform, li.relevant,
           coalesce(k.ckey, lower(li.campaign)) as gkey,
           (d.id is not null) as won, coalesce(d.amount_agorot, 0)::bigint as revenue
      from leads_in li
      left join spend_keys k on k.rkey = lower(li.campaign)

      left join public.deals d on d.organization_id = p_org and d.id = li.converted_deal_id
                              and d.deleted_at is null and d.status = 'won'
  ),
  facts as (
    select gkey, campaign, 1 as leads, relevant::int as relevant, won::int as deals, revenue, 0::bigint as cost from lead_rows
    union all
    select lower(campaign_name), campaign_name, 0, 0, 0, 0::bigint, cost_agorot from spend_rows
  ),
  by_campaign as (
    select f.gkey, min(f.campaign) as campaign, sum(f.leads)::bigint as leads, sum(f.relevant)::bigint as relevant,
           sum(f.deals)::bigint as deals, sum(f.revenue)::bigint as revenue, sum(f.cost)::bigint as cost
      from facts f group by f.gkey
  ),
  by_ad as (
    select min(r.campaign) as campaign, r.ad, count(*)::bigint as leads, count(*) filter (where r.relevant)::bigint as relevant,
           count(*) filter (where r.won)::bigint as deals, sum(r.revenue)::bigint as revenue
      from lead_rows r group by r.gkey, r.ad
  ),
  lead_platforms as (
    select r.platform, count(*)::bigint as leads, count(*) filter (where r.relevant)::bigint as relevant,
           count(*) filter (where r.won)::bigint as deals, sum(r.revenue)::bigint as revenue
      from lead_rows r group by r.platform
  ),
  -- (804) ב: the pulled spend per platform (meta, google; never per ad). Empty without the costs right (spend_rows is).
  spend_platforms as (
    select r.platform, sum(r.cost_agorot)::bigint as cost from spend_rows r group by r.platform
  ),
  by_platform as (
    select coalesce(lp.platform, sp.platform) as platform, coalesce(lp.leads, 0)::bigint as leads,
           coalesce(lp.relevant, 0)::bigint as relevant, coalesce(lp.deals, 0)::bigint as deals,
           coalesce(lp.revenue, 0)::bigint as revenue,
           -- 'other' has no ad account, so no cost; meta and google cost 0 when nothing was pulled for them
           case when coalesce(lp.platform, sp.platform) = 'other' then null else coalesce(sp.cost, 0) end::bigint as cost
      from lead_platforms lp full join spend_platforms sp on sp.platform = lp.platform
  ),
  totals as (
    select (select count(*) from lead_rows)::bigint as leads,
           (select count(*) from lead_rows where relevant)::bigint as relevant,
           (select count(*) from lead_rows where won)::bigint as deals,
           (select coalesce(sum(revenue), 0) from lead_rows)::bigint as revenue,
           (select coalesce(sum(cost_agorot), 0) from spend_rows)::bigint as cost,
           (select count(*) from spend_rows) as cost_entries
  )
  select jsonb_build_object(
    'allowed', true,
    'costs_shown', v_costs,
    'has_account', exists (select 1 from public.integrations i where i.organization_id = p_org
                            and i.provider in ('meta_ads', 'google_ads') and i.status in ('connected', 'error')),
    'totals', (
      select jsonb_build_object(
        'leads', t.leads, 'relevant', t.relevant, 'deals', t.deals, 'revenue', t.revenue,
        'cost', case when v_costs then t.cost end,
        'cost_entries', case when v_costs then t.cost_entries end,
        'cost_per_lead', case when v_costs and t.leads > 0 and t.cost > 0 then round(t.cost::numeric / t.leads) end,
        'cost_per_relevant', case when v_costs and t.relevant > 0 and t.cost > 0 then round(t.cost::numeric / t.relevant) end,
        'cost_per_deal', case when v_costs and t.deals > 0 and t.cost > 0 then round(t.cost::numeric / t.deals) end,
        'roi', case when v_costs and t.cost > 0 then round((t.revenue - t.cost)::numeric / t.cost, 4) end)
        from totals t),
    'by_campaign', coalesce((
      select jsonb_agg(jsonb_build_object(
               'campaign', r.campaign, 'leads', r.leads, 'relevant', r.relevant, 'deals', r.deals, 'revenue', r.revenue,
               'cost', case when v_costs then r.cost end,
               'cost_per_lead', case when v_costs and r.leads > 0 and r.cost > 0 then round(r.cost::numeric / r.leads) end,
               'cost_per_relevant', case when v_costs and r.relevant > 0 and r.cost > 0 then round(r.cost::numeric / r.relevant) end,
               'cost_per_deal', case when v_costs and r.deals > 0 and r.cost > 0 then round(r.cost::numeric / r.deals) end,
               'roi', case when v_costs and r.cost > 0 then round((r.revenue - r.cost)::numeric / r.cost, 4) end)
             order by r.cost desc, r.leads desc, r.campaign nulls last)
        from (select * from by_campaign order by cost desc, leads desc, campaign nulls last limit 500) r), '[]'::jsonb),
    'by_ad', coalesce((
      select jsonb_agg(jsonb_build_object('campaign', r.campaign, 'ad', r.ad, 'leads', r.leads, 'relevant', r.relevant,
                                          'deals', r.deals, 'revenue', r.revenue)
             order by r.leads desc, r.campaign nulls last, r.ad nulls last)
        from (select * from by_ad order by leads desc, campaign nulls last, ad nulls last limit 500) r), '[]'::jsonb),
    'by_platform', coalesce((
      select jsonb_agg(jsonb_build_object(
               'platform', r.platform, 'leads', r.leads, 'relevant', r.relevant, 'deals', r.deals, 'revenue', r.revenue,
               'cost', case when v_costs then r.cost end,
               'cost_per_lead', case when v_costs and r.leads > 0 and r.cost > 0 then round(r.cost::numeric / r.leads) end,
               'cost_per_relevant', case when v_costs and r.relevant > 0 and r.cost > 0 then round(r.cost::numeric / r.relevant) end,
               'cost_per_deal', case when v_costs and r.deals > 0 and r.cost > 0 then round(r.cost::numeric / r.deals) end,
               'roi', case when v_costs and r.cost > 0 then round((r.revenue - r.cost)::numeric / r.cost, 4) end)
             order by r.platform)
        from by_platform r), '[]'::jsonb))
    into v_result;
  return v_result;
end;
$$;
revoke all on function public.report_ad_performance(uuid, timestamptz, timestamptz) from public, anon;
grant execute on function public.report_ad_performance(uuid, timestamptz, timestamptz) to authenticated;

-- ----------------------------------------------------------------------------
-- The snapshot's cost keys and the snapshot (021542's bodies plus 804/805)
-- ----------------------------------------------------------------------------
-- The cost keys of one row of the report, rebuilt; {} without the costs
create or replace function app.ad_report_cost_keys(p_row jsonb, p_costs boolean) returns jsonb
language sql immutable
set search_path = ''
as $$
  select case when coalesce(p_costs, false) and jsonb_typeof(p_row) = 'object' then
           jsonb_build_object('cost', app.ad_report_amount(p_row -> 'cost'),
                              'cost_per_lead', app.ad_report_amount(p_row -> 'cost_per_lead'),
                              'cost_per_relevant', app.ad_report_amount(p_row -> 'cost_per_relevant'),
                              'cost_per_deal', app.ad_report_amount(p_row -> 'cost_per_deal'),
                              'roi', app.ad_report_roi(p_row -> 'roi'))
         else '{}'::jsonb end
$$;
revoke all on function app.ad_report_cost_keys(jsonb, boolean) from public, anon, authenticated, service_role;

-- The snapshot: rebuilt from the report's answer (021542's body; (804) ב the platforms carry the cost keys too), numbers and labels only (never an id or any other key it holds), and the
-- costs only when p_costs. Campaigns and ads are ordered by what the snapshot keeps (leads, then won deals, then the label,
-- empty last, then relevant leads and money), never by the report's own order, which follows the cost.
create or replace function app.ad_report_snapshot(p_report jsonb, p_costs boolean default false) returns jsonb
language sql immutable
set search_path = ''
as $$
  with campaigns as (
    select app.ad_report_label(r.value -> 'campaign') as campaign,
           app.ad_report_number(r.value -> 'leads') as leads,
           app.ad_report_number(r.value -> 'relevant') as relevant,
           app.ad_report_number(r.value -> 'deals') as deals,
           app.ad_report_number(r.value -> 'revenue') as revenue,
           app.ad_report_cost_keys(r.value, p_costs) as costs
      from jsonb_array_elements(case when jsonb_typeof(p_report -> 'by_campaign') = 'array' then p_report -> 'by_campaign' else '[]'::jsonb end)
           with ordinality as r(value, n)
     where r.n <= 500 and jsonb_typeof(r.value) = 'object'
  ),
  ads as (
    select app.ad_report_label(r.value -> 'campaign') as campaign,
           app.ad_report_label(r.value -> 'ad') as ad,
           app.ad_report_number(r.value -> 'leads') as leads,
           app.ad_report_number(r.value -> 'relevant') as relevant,
           app.ad_report_number(r.value -> 'deals') as deals,
           app.ad_report_number(r.value -> 'revenue') as revenue
      from jsonb_array_elements(case when jsonb_typeof(p_report -> 'by_ad') = 'array' then p_report -> 'by_ad' else '[]'::jsonb end)
           with ordinality as r(value, n)
     where r.n <= 500 and jsonb_typeof(r.value) = 'object'
  )
  select jsonb_build_object(
    'totals', jsonb_build_object(
      'leads', app.ad_report_number(p_report -> 'totals' -> 'leads'),
      'relevant', app.ad_report_number(p_report -> 'totals' -> 'relevant'),
      'deals', app.ad_report_number(p_report -> 'totals' -> 'deals'),
      'revenue', app.ad_report_number(p_report -> 'totals' -> 'revenue'))
      || app.ad_report_cost_keys(p_report -> 'totals', p_costs),
    'campaigns', coalesce((
      select jsonb_agg(jsonb_build_object('campaign', c.campaign, 'leads', c.leads, 'relevant', c.relevant, 'deals', c.deals,
                                          'revenue', c.revenue) || c.costs
             order by c.leads desc, c.deals desc, c.campaign collate "C" nulls last, c.relevant desc, c.revenue desc)
        from campaigns c
       where c.leads > 0 or (coalesce(p_costs, false) and coalesce((c.costs ->> 'cost')::bigint, 0) > 0)), '[]'::jsonb),
    'ads', coalesce((
      select jsonb_agg(jsonb_build_object('campaign', a.campaign, 'ad', a.ad, 'leads', a.leads, 'relevant', a.relevant,
                                          'deals', a.deals, 'revenue', a.revenue)
             order by a.leads desc, a.deals desc, a.campaign collate "C" nulls last, a.ad collate "C" nulls last, a.relevant desc,
                      a.revenue desc)
        from ads a), '[]'::jsonb),
    'platforms', coalesce((
      select jsonb_agg(jsonb_build_object(
               'platform', r.value ->> 'platform',
               'leads', app.ad_report_number(r.value -> 'leads'),
               'relevant', app.ad_report_number(r.value -> 'relevant'),
               'deals', app.ad_report_number(r.value -> 'deals'),
               'revenue', app.ad_report_number(r.value -> 'revenue')) || app.ad_report_cost_keys(r.value, p_costs)
             order by r.value ->> 'platform')
        from jsonb_array_elements(case when jsonb_typeof(p_report -> 'by_platform') = 'array' then p_report -> 'by_platform' else '[]'::jsonb end)
             as r(value)
       where jsonb_typeof(r.value) = 'object' and (r.value ->> 'platform') in ('meta', 'google', 'other')
         -- (804) ב: a platform with spend and no lead is kept only with the costs (021541 kept only platforms with leads)
         and (coalesce(app.ad_report_number(r.value -> 'leads'), 0) > 0
              or (coalesce(p_costs, false) and coalesce(app.ad_report_amount(r.value -> 'cost'), 0) > 0))), '[]'::jsonb))
$$;
revoke all on function app.ad_report_snapshot(jsonb, boolean) from public, anon, authenticated, service_role;
