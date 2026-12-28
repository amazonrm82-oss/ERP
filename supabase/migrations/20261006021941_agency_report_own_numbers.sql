-- =============================================================================
-- CHN-02, the owner's answers of 28 December 2026: (1000) ב and (1002) ב
-- =============================================================================
-- (1000) ב: the monthly report needs only its own plan key `agency_reports`, never `ad_platforms`, and its numbers work without
--   ad platforms. They no longer come from ADS-04's report (public.report_ad_performance, which answers {allowed:false} without
--   `ad_platforms`; untouched here) but from app.agency_report_numbers (below): the business's own leads, relevant leads, won
--   deals and won money, by ADS-04's rules exactly (a lead created in the period; campaign = the lead's campaign, else its
--   utm_campaign; ad = utm_content; platform by meta_lead_id / fbclid / gclid, else 'other'; relevant by the business's chosen
--   statuses in public.ad_platform_settings when it has any, else not disqualified and converted or contacted; won = the lead's
--   converted deal, live and won, its amount). Same answer shape, so app.ad_report_snapshot (021546's body) keeps it unchanged.
-- (1002) ב: the cost is the pulled spend of the period's days (public.ad_spend_days, only when there is any) PLUS the campaign
--   costs entered by hand (public.campaign_costs, SEG-03's rules as public.report_campaign_roi: the months whose first day is in
--   the period, an amount typed with VAT turned before VAT by app.amount_before_vat at the VAT rate of its month's first day).
--   A hand cost with a campaign meets that campaign's row (its name ignoring case and outer spaces, ADS-04's grouping); one with
--   only a source counts in the totals only (the snapshot has no source rows). Hand costs never count per platform or per ad.
--   Whatever was entered counts, whether or not the business still holds `campaign_costs` (lead's choice: its own data). Costs
--   only with app.can_view_costs (both tables' select policies are that rule, and the function asks it again), and the
--   snapshot keeps them only when its maker holds it at the store, as before.
-- app.agency_report_numbers is security INVOKER (RLS decides; owners and admins only, else {allowed:false}), `jit = off` (a
-- large invoker report under RLS), granted to authenticated for public.agency_report_create only (schema app is not in the
-- API); it reads no app table. public.agency_report_create and app.agency_report_store are redefined from 021907 without the
-- `ad_platforms` check (same signatures and grants). Every statement is safe to run twice. No drop, no row removal, no escaped
-- code point.

-- ----------------------------------------------------------------------------
-- The numbers: ADS-04's lead rules, the pulled spend and the hand costs
-- ----------------------------------------------------------------------------
create or replace function app.agency_report_numbers(p_org uuid, p_from timestamptz, p_to timestamptz)
returns jsonb
language plpgsql stable
set search_path = ''
set jit = off
as $$
declare
  v_costs  boolean;
  v_result jsonb;
begin
  if p_org is null or not coalesce(app.is_admin(p_org), false) then
    return jsonb_build_object('allowed', false);
  end if;
  if p_from is null or p_to is null or p_from > p_to or p_to - p_from > interval '3660 days' then
    raise exception 'invalid period' using errcode = '22023', hint = 'report:range';
  end if;
  v_costs := coalesce(app.can_view_costs(p_org), false);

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
           case when cardinality(rs.ids) > 0 then l.status_id = any (rs.ids)
                else (coalesce(s.kind::text, 'open') <> 'disqualified' and (l.converted_at is not null or l.last_contacted_at is not null))
           end as relevant
      from public.leads l
      cross join (select coalesce((select a.relevant_status_ids from public.ad_platform_settings a where a.organization_id = p_org),
                                  '{}'::uuid[]) as ids) rs
      left join public.lead_statuses s on s.organization_id = l.organization_id and s.id = l.status_id
     where l.organization_id = p_org and l.deleted_at is null and l.created_at >= p_from and l.created_at < p_to
  ),
  -- the pulled spend of the period's days (none without a connected ad account)
  spend_rows as materialized (
    select a.platform, a.campaign_ref, btrim(a.campaign_name) as campaign_name, a.cost_agorot
      from public.ad_spend_days a, bounds b
     where a.organization_id = p_org and a.day >= b.d_from and a.day < b.d_to and v_costs
  ),
  -- (1002) ב: the hand costs of the months whose first day is in the period, before VAT (report_campaign_roi's rule)
  hand_rows as materialized (
    select nullif(btrim(c.campaign), '') as campaign,
           case when c.amount_includes_vat
                then coalesce(app.amount_before_vat(c.amount_agorot, app.vat_rate_at(c.month)), c.amount_agorot)
                else c.amount_agorot end::bigint as cost_agorot
      from public.campaign_costs c, bounds b
     where c.organization_id = p_org and c.month >= b.d_from and c.month < b.d_to and v_costs
  ),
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
    union all
    select lower(campaign), campaign, 0, 0, 0, 0::bigint, cost_agorot from hand_rows where campaign is not null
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
  spend_platforms as (
    select r.platform, sum(r.cost_agorot)::bigint as cost from spend_rows r group by r.platform
  ),
  by_platform as (
    select coalesce(lp.platform, sp.platform) as platform, coalesce(lp.leads, 0)::bigint as leads,
           coalesce(lp.relevant, 0)::bigint as relevant, coalesce(lp.deals, 0)::bigint as deals,
           coalesce(lp.revenue, 0)::bigint as revenue,
           case when coalesce(lp.platform, sp.platform) = 'other' then null else coalesce(sp.cost, 0) end::bigint as cost
      from lead_platforms lp full join spend_platforms sp on sp.platform = lp.platform
  ),
  totals as (
    select (select count(*) from lead_rows)::bigint as leads,
           (select count(*) from lead_rows where relevant)::bigint as relevant,
           (select count(*) from lead_rows where won)::bigint as deals,
           (select coalesce(sum(revenue), 0) from lead_rows)::bigint as revenue,
           ((select coalesce(sum(cost_agorot), 0) from spend_rows) + (select coalesce(sum(cost_agorot), 0) from hand_rows))::bigint as cost
  )
  select jsonb_build_object(
    'allowed', true,
    'costs_shown', v_costs,
    'totals', (
      select jsonb_build_object(
        'leads', t.leads, 'relevant', t.relevant, 'deals', t.deals, 'revenue', t.revenue,
        'cost', case when v_costs then t.cost end,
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
             order by r.leads desc, r.cost desc, r.campaign nulls last)
        from (select * from by_campaign order by leads desc, cost desc, campaign nulls last limit 500) r), '[]'::jsonb),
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
revoke all on function app.agency_report_numbers(uuid, timestamptz, timestamptz) from public, anon, authenticated, service_role;
grant execute on function app.agency_report_numbers(uuid, timestamptz, timestamptz) to authenticated;

-- ----------------------------------------------------------------------------
-- The store: 021907's body without the ad_platforms check
-- ----------------------------------------------------------------------------
create or replace function app.agency_report_store(p_org uuid, p_month date, p_report jsonb) returns uuid
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_tz text;
  v_today date;
  v_to date;
  v_live integer;
  v_id uuid;
  v_costs boolean;
begin
  if p_org is null or not coalesce(app.is_admin(p_org), false) then
    raise exception 'not permitted' using errcode = '42501';
  end if;
  if not coalesce(app.org_writable(p_org), false) then
    raise exception 'the organization is read-only' using errcode = 'P0001', hint = 'org:read_only';
  end if;
  if not coalesce(app.org_has_feature(p_org, 'agency_reports'), false) then
    raise exception 'agency reports are not in this plan' using errcode = 'P0001', hint = 'feature:agency_reports';
  end if;
  if not coalesce(app.agency_report_month_ok(p_org, p_month), false) then
    raise exception 'invalid month' using errcode = '22023', hint = 'agency_report:month';
  end if;
  if p_report is null or jsonb_typeof(p_report) <> 'object' or coalesce(p_report ->> 'allowed', '') <> 'true' then
    raise exception 'not permitted' using errcode = '42501';
  end if;
  -- ADS-06 (798) ב: the maker's own right, never the report's say
  v_costs := coalesce(app.can_view_costs(p_org), false);
  select coalesce(o.timezone, 'Asia/Jerusalem') into v_tz from public.organizations o where o.id = p_org;
  v_today := (now() at time zone v_tz)::date;
  v_to := least((p_month + interval '1 month')::date - 1, v_today);

  perform pg_advisory_xact_lock(hashtextextended('agency_reports:' || p_org::text, 0));
  select count(*) into v_live from app.agency_reports r
   where r.organization_id = p_org
     and (r.status = 'draft' or (r.status = 'approved' and r.token_hash is not null and r.expires_at > now()));
  if v_live >= app.agency_report_max() then
    raise exception 'too many live reports' using errcode = 'P0001', hint = 'agency_report:max';
  end if;

  insert into app.agency_reports (organization_id, month, period_from, period_to, status, snapshot, costs, created_by, created_at)
  values (p_org, p_month, p_month, v_to, 'draft', app.ad_report_snapshot(p_report, v_costs), v_costs, auth.uid(), now())
  returning id into v_id;
  insert into public.audit_log (organization_id, actor_id, action, entity_type, entity_id, changes)
  values (p_org, auth.uid(), 'agency_report', 'agency_reports', v_id,
          jsonb_build_object('report', 'created', 'month', p_month, 'costs', v_costs));
  return v_id;
end;
$$;
revoke all on function app.agency_report_store(uuid, date, jsonb) from public, anon, authenticated, service_role;
grant execute on function app.agency_report_store(uuid, date, jsonb) to authenticated;

-- ----------------------------------------------------------------------------
-- A new draft for a month (021907's body): the numbers are read under the caller's rights by app.agency_report_numbers (security
-- INVOKER) for the month's bounds in the business's zone, then kept as a snapshot by the store. Only `agency_reports` is asked.
-- ----------------------------------------------------------------------------
create or replace function public.agency_report_create(p_org uuid, p_month date) returns uuid
language plpgsql volatile security invoker
set search_path = ''
as $$
declare
  v_tz text;
  v_report jsonb;
begin
  if p_org is null or not coalesce(app.is_admin(p_org), false) then
    raise exception 'not permitted' using errcode = '42501';
  end if;
  if not coalesce(app.org_has_feature(p_org, 'agency_reports'), false) then
    raise exception 'agency reports are not in this plan' using errcode = 'P0001', hint = 'feature:agency_reports';
  end if;
  if p_month is null or extract(day from p_month) <> 1 then
    raise exception 'invalid month' using errcode = '22023', hint = 'agency_report:month';
  end if;
  select coalesce(o.timezone, 'Asia/Jerusalem') into v_tz from public.organizations o where o.id = p_org;
  v_tz := coalesce(v_tz, 'Asia/Jerusalem');
  v_report := app.agency_report_numbers(p_org, (p_month::timestamp at time zone v_tz),
                                        ((p_month + interval '1 month')::timestamp at time zone v_tz));
  if coalesce(v_report ->> 'allowed', '') <> 'true' then
    raise exception 'not permitted' using errcode = '42501';
  end if;
  return app.agency_report_store(p_org, p_month, v_report);
end;
$$;
revoke all on function public.agency_report_create(uuid, date) from public, anon;
grant execute on function public.agency_report_create(uuid, date) to authenticated;
