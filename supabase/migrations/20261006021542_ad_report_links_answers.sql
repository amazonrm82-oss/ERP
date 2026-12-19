-- =============================================================================
-- ADS-06, the owner's answers of 19 December 2026: "797 א, אחרי ניקוי: escape מלא, קיצור ל-80 תווים, תווי בקרה ו-bidi מוסרים,
-- קישורים לא הופכים ללחיצים. 798 ב. 799 ג, ברירת מחדל 90 יום. 800 ב, מאשר; אדביק את קובץ ה-SQL."
-- =============================================================================
-- (797) א: campaign and ad labels are shown as the leads carry them, cleaned: control, bidi and invisible characters removed
--   (as before) and cut to 80 characters (was 200). The page renders them as plain text only (React escaping, never a link).
-- (798) ב: the snapshot also carries the costs when the person who makes the link may see costs (app.can_view_costs, judged in
--   the store for auth.uid(), never taken from the report it is handed): on the totals and per campaign, the cost, the cost per
--   lead, the cost per won deal and the ROI, as public.report_ad_performance computes them (the report computes no cost per ad
--   or per platform, so those rows carry none). Without the right the snapshot holds no cost key at all. Every value is rebuilt
--   strictly (whole agorot from 0, the ROI a decimal of at most 4 places, at least -1); anything else is null. The order of
--   campaigns and ads stays leads, won deals, label: never the cost. With costs, a campaign with spend and no lead is kept (it
--   lists last); without them it is left out as before.
-- (799) ג: a link lives 30, 90 or 365 days, chosen when it is made (default 90); anything else is refused, 22023 hint
--   `ad_report_link:days`. public.ad_report_link_create and app.ad_report_link_store take it as a last argument with a default:
--   the old signatures are retired into schema app without grants (CLAUDE.md "Changing a function's signature without drop"),
--   so the deployed code's three-argument call keeps working. app.ad_report_snapshot takes the costs switch the same way.
-- (800) ב: snapshots are removed 30 days after they expired or were turned off. The delete is the hand-pasted
--   20261006021543_ad_report_links_purge.sql (app.ad_report_links_purge_rows); app.run_ad_report_links_purge (pg_cron
--   'crm-ad-report-links-purge', 02:54 UTC) calls it once it exists and is a no-op until then.
-- public.ad_report_public answers `costs_shown: true` and the cost keys only when the snapshot holds them; a snapshot without
-- costs answers exactly 021541's shape (no `costs_shown` key), so the deployed page keeps reading it.
-- Every statement is safe to run twice. No drops, no row removal, no escaped code points.

-- ----------------------------------------------------------------------------
-- The retired signatures (only while they exist)
-- ----------------------------------------------------------------------------
do $$
begin
  if to_regprocedure('public.ad_report_link_create(uuid, timestamp with time zone, timestamp with time zone)') is not null then
    alter function public.ad_report_link_create(uuid, timestamptz, timestamptz) rename to ad_report_link_create_021542_retired;
    alter function public.ad_report_link_create_021542_retired(uuid, timestamptz, timestamptz) set schema app;
    revoke all on function app.ad_report_link_create_021542_retired(uuid, timestamptz, timestamptz)
      from public, anon, authenticated, service_role;
  end if;
  if to_regprocedure('app.ad_report_link_store(uuid, timestamp with time zone, timestamp with time zone, jsonb)') is not null then
    alter function app.ad_report_link_store(uuid, timestamptz, timestamptz, jsonb) rename to ad_report_link_store_021542_retired;
    revoke all on function app.ad_report_link_store_021542_retired(uuid, timestamptz, timestamptz, jsonb)
      from public, anon, authenticated, service_role;
  end if;
  if to_regprocedure('app.ad_report_snapshot(jsonb)') is not null then
    alter function app.ad_report_snapshot(jsonb) rename to ad_report_snapshot_021542_retired;
    revoke all on function app.ad_report_snapshot_021542_retired(jsonb) from public, anon, authenticated, service_role;
  end if;
end;
$$;

-- (799) ג: the lifetimes a link may have
create or replace function app.ad_report_link_days_ok(p_days integer) returns boolean
language sql immutable
set search_path = ''
as $$ select p_days is not null and p_days in (30, 90, 365) $$;
revoke all on function app.ad_report_link_days_ok(integer) from public, anon, authenticated, service_role;

-- (797) א: a label as the page may show it: one line, without invisible or direction characters (app.document_strip_invisible's
-- class and the other format characters: U+00AD, U+061C, U+180E, U+2060-U+2064, U+FEFF; written with chr(), the connector
-- rule), no control characters, at most 80 characters; empty = null
create or replace function app.ad_report_label(p_value jsonb) returns text
language sql immutable
set search_path = ''
as $$
  select nullif(btrim(left(btrim(regexp_replace(
           regexp_replace(app.document_strip_invisible(p_value #>> '{}'),
                          '[' || chr(173) || chr(1564) || chr(6158) || chr(8288) || '-' || chr(8292) || chr(65279) || ']', '', 'g'),
           '[[:cntrl:]]+', ' ', 'g')), 80)), '')
   where jsonb_typeof(p_value) = 'string'
$$;
revoke all on function app.ad_report_label(jsonb) from public, anon, authenticated, service_role;

-- (798) ב: an amount that may be missing: whole agorot from 0, else null (never 0: "no figure" is not "free")
create or replace function app.ad_report_amount(p_value jsonb) returns bigint
language sql immutable
set search_path = ''
as $$
  select case when jsonb_typeof(p_value) = 'number' and (p_value #>> '{}') ~ '^[0-9]{1,15}$' then (p_value #>> '{}')::bigint end
$$;
revoke all on function app.ad_report_amount(jsonb) from public, anon, authenticated, service_role;

-- (798) ב: the ROI as the report answers it, (revenue - cost) / cost rounded to 4 places: from -1, at most 4 decimals, else null
create or replace function app.ad_report_roi(p_value jsonb) returns numeric
language sql immutable
set search_path = ''
as $$
  select case when jsonb_typeof(p_value) = 'number' and (p_value #>> '{}') ~ '^-?[0-9]{1,12}(\.[0-9]{1,4})?$'
                   and (p_value #>> '{}')::numeric >= -1
              then (p_value #>> '{}')::numeric end
$$;
revoke all on function app.ad_report_roi(jsonb) from public, anon, authenticated, service_role;

-- The cost keys of one row of the report, rebuilt; {} without the costs
create or replace function app.ad_report_cost_keys(p_row jsonb, p_costs boolean) returns jsonb
language sql immutable
set search_path = ''
as $$
  select case when coalesce(p_costs, false) and jsonb_typeof(p_row) = 'object' then
           jsonb_build_object('cost', app.ad_report_amount(p_row -> 'cost'),
                              'cost_per_lead', app.ad_report_amount(p_row -> 'cost_per_lead'),
                              'cost_per_deal', app.ad_report_amount(p_row -> 'cost_per_deal'),
                              'roi', app.ad_report_roi(p_row -> 'roi'))
         else '{}'::jsonb end
$$;
revoke all on function app.ad_report_cost_keys(jsonb, boolean) from public, anon, authenticated, service_role;

-- The snapshot: rebuilt from the report's answer, numbers and labels only (never an id or any other key it holds), and the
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
               'revenue', app.ad_report_number(r.value -> 'revenue')) order by r.value ->> 'platform')
        from jsonb_array_elements(case when jsonb_typeof(p_report -> 'by_platform') = 'array' then p_report -> 'by_platform' else '[]'::jsonb end)
             as r(value)
       where jsonb_typeof(r.value) = 'object' and (r.value ->> 'platform') in ('meta', 'google', 'other')), '[]'::jsonb))
$$;
revoke all on function app.ad_report_snapshot(jsonb, boolean) from public, anon, authenticated, service_role;

-- The store: the rights judged again (the costs too, for auth.uid()), the snapshot rebuilt, the token made. Granted to
-- authenticated only for the invoker wrapper public.ad_report_link_create (schema app is not in the API).
create or replace function app.ad_report_link_store(p_org uuid, p_from timestamptz, p_to timestamptz, p_report jsonb,
                                                    p_days integer default 90)
returns jsonb
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_tz text;
  v_from date;
  v_to date;
  v_live integer;
  v_token text;
  v_id uuid;
  v_expires timestamptz;
  v_costs boolean;
begin
  if p_org is null or not coalesce(app.is_admin(p_org), false) then
    raise exception 'not permitted' using errcode = '42501';
  end if;
  if not coalesce(app.org_writable(p_org), false) then
    raise exception 'the organization is read-only' using errcode = 'P0001', hint = 'org:read_only';
  end if;
  if not coalesce(app.org_has_feature(p_org, 'ad_platforms'), false) then
    raise exception 'ad platforms are not in this plan' using errcode = 'P0001', hint = 'feature:ad_platforms';
  end if;
  if not app.ad_report_link_days_ok(p_days) then
    raise exception 'invalid lifetime' using errcode = '22023', hint = 'ad_report_link:days';
  end if;
  if p_from is null or p_to is null or p_from >= p_to or p_to - p_from > interval '3660 days' then
    raise exception 'invalid period' using errcode = '22023', hint = 'report:range';
  end if;
  if p_report is null or jsonb_typeof(p_report) <> 'object' or coalesce(p_report ->> 'allowed', '') <> 'true' then
    raise exception 'not permitted' using errcode = '42501';
  end if;
  -- (798) ב: the maker's own right, never the report's say
  v_costs := coalesce(app.can_view_costs(p_org), false);
  select coalesce(o.timezone, 'Asia/Jerusalem') into v_tz from public.organizations o where o.id = p_org;
  v_from := (p_from at time zone v_tz)::date;
  v_to := greatest(v_from, ((p_to - interval '1 microsecond') at time zone v_tz)::date);

  -- at most N live links a business, judged under a per-business lock
  perform pg_advisory_xact_lock(hashtextextended('ad_report_links:' || p_org::text, 0));
  select count(*) into v_live from app.ad_report_links l
   where l.organization_id = p_org and l.token_hash is not null and l.expires_at > now();
  if v_live >= app.ad_report_link_max() then
    raise exception 'too many live links' using errcode = 'P0001', hint = 'ad_report_link:max';
  end if;

  -- 48 random bytes from three UUIDs, base64url: 64 characters
  v_token := translate(
    encode(decode(replace(gen_random_uuid()::text || gen_random_uuid()::text || gen_random_uuid()::text, '-', ''), 'hex'), 'base64'),
    E'+/=\n', '-_');
  v_expires := now() + make_interval(days => p_days);
  insert into app.ad_report_links (organization_id, token_hash, created_by, created_at, expires_at, period_from, period_to, snapshot)
  values (p_org, encode(sha256(convert_to(v_token, 'UTF8')), 'hex'), auth.uid(), now(), v_expires, v_from, v_to,
          app.ad_report_snapshot(p_report, v_costs))
  returning id into v_id;
  insert into public.audit_log (organization_id, actor_id, action, entity_type, entity_id, changes)
  values (p_org, auth.uid(), 'ad_report_link', 'ad_report_links', v_id,
          jsonb_build_object('link', 'created', 'period_from', v_from, 'period_to', v_to, 'days', p_days, 'costs', v_costs));
  return jsonb_build_object('token', v_token, 'id', v_id, 'expires_at', v_expires);
end;
$$;
revoke all on function app.ad_report_link_store(uuid, timestamptz, timestamptz, jsonb, integer) from public, anon, authenticated, service_role;
grant execute on function app.ad_report_link_store(uuid, timestamptz, timestamptz, jsonb, integer) to authenticated;

-- A new link, in the owner's or admin's own session: the report is read under the caller's rights (security INVOKER), then
-- kept as a snapshot by the store. (799) ג: 30, 90 or 365 days.
create or replace function public.ad_report_link_create(p_org uuid, p_from timestamptz, p_to timestamptz, p_days integer default 90)
returns jsonb
language plpgsql volatile security invoker
set search_path = ''
as $$
declare
  v_report jsonb;
begin
  if p_org is null or not coalesce(app.is_admin(p_org), false) then
    raise exception 'not permitted' using errcode = '42501';
  end if;
  -- the store judges it again (app.ad_report_link_days_ok); asked here first so no report is read for nothing
  if not coalesce(p_days in (30, 90, 365), false) then
    raise exception 'invalid lifetime' using errcode = '22023', hint = 'ad_report_link:days';
  end if;
  v_report := public.report_ad_performance(p_org, p_from, p_to);
  if coalesce(v_report ->> 'allowed', '') <> 'true' then
    if not coalesce(app.org_has_feature(p_org, 'ad_platforms'), false) then
      raise exception 'ad platforms are not in this plan' using errcode = 'P0001', hint = 'feature:ad_platforms';
    end if;
    raise exception 'not permitted' using errcode = '42501';
  end if;
  return app.ad_report_link_store(p_org, p_from, p_to, v_report, p_days);
end;
$$;
revoke all on function public.ad_report_link_create(uuid, timestamptz, timestamptz, integer) from public, anon;
grant execute on function public.ad_report_link_create(uuid, timestamptz, timestamptz, integer) to authenticated;

-- ----------------------------------------------------------------------------
-- The page: as 021541, plus `costs_shown` and the cost keys only when the snapshot holds them
-- ----------------------------------------------------------------------------
create or replace function public.ad_report_public(p_token text, p_ip_hash text default null) returns jsonb
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_link app.ad_report_links;
  v_org public.organizations;
  v_count integer;
  v_bucket integer;
  v_views integer;
  v_tz text;
  v_built_with boolean;
begin
  if coalesce(p_token, '') !~ '^[A-Za-z0-9_-]{64}$' then
    raise exception 'report not found' using errcode = 'P0002';
  end if;
  select * into v_link from app.ad_report_links l where l.token_hash = encode(sha256(convert_to(p_token, 'UTF8')), 'hex');
  if not found or not app.ad_report_link_usable(v_link) then
    raise exception 'report not found' using errcode = 'P0002';
  end if;

  -- 120 views per link in 10 minutes; counted (one row update) before anything else is read
  update app.ad_report_links l
     set window_started_at = case when l.window_started_at > now() - interval '10 minutes' then l.window_started_at else now() end,
         window_count = case when l.window_started_at > now() - interval '10 minutes' then l.window_count + 1 else 1 end
   where l.id = v_link.id
  returning l.window_count into v_count;
  if v_count > 120 then
    return jsonb_build_object('rate_limited', true);
  end if;
  -- FXS-11: 60 views per sender in 10 minutes, by the server's keyed IP hash scoped to this link
  if p_ip_hash is not null then
    v_bucket := ((hashtextextended(app.ad_report_link_sender(v_link.id, p_ip_hash), 0) % 1024) + 1024) % 1024;
    insert into app.ad_report_link_view_counts as vc (link_id, bucket, window_start, views)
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
  v_tz := coalesce(v_org.timezone, 'Asia/Jerusalem');
  begin
    v_built_with := coalesce(app.show_built_with(v_link.organization_id), true);
  exception when others then
    v_built_with := true;
  end;
  return jsonb_build_object(
    'business', jsonb_build_object('display_name', v_org.name),
    'brand', jsonb_build_object('logo', v_org.logo_path, 'color', v_org.brand_color),
    'built_with', v_built_with,
    'currency', 'ILS',
    'period', jsonb_build_object('from', v_link.period_from, 'to', v_link.period_to),
    'taken_on', (v_link.created_at at time zone v_tz)::date,
    'expires_on', (v_link.expires_at at time zone v_tz)::date,
    'totals', v_link.snapshot -> 'totals',
    'campaigns', coalesce(v_link.snapshot -> 'campaigns', '[]'::jsonb),
    'ads', coalesce(v_link.snapshot -> 'ads', '[]'::jsonb),
    'platforms', coalesce(v_link.snapshot -> 'platforms', '[]'::jsonb))
    -- (798) ב: the snapshot holds the cost keys only when its maker could see costs; only then is `costs_shown` answered,
    -- so a snapshot without costs answers exactly 021541's shape (the deployed page's strict schema)
    || case when coalesce((v_link.snapshot -> 'totals') ? 'cost', false) then jsonb_build_object('costs_shown', true)
            else '{}'::jsonb end;
end;
$$;
revoke all on function public.ad_report_public(text, text) from public, anon, authenticated;
grant execute on function public.ad_report_public(text, text) to service_role;

-- ----------------------------------------------------------------------------
-- (800) ב: the purge lives in the hand-pasted 021543 (it deletes); a no-op until it is there
-- ----------------------------------------------------------------------------
create or replace function app.run_ad_report_links_purge() returns integer
language plpgsql security definer
set search_path = ''
as $$
declare
  v_n integer := 0;
begin
  if to_regprocedure('app.ad_report_links_purge_rows(integer)') is null then
    return 0;
  end if;
  execute 'select app.ad_report_links_purge_rows($1)' into v_n using 5000;
  return coalesce(v_n, 0);
end;
$$;
revoke all on function app.run_ad_report_links_purge() from public, anon, authenticated, service_role;

do $$
begin
  if exists (select 1 from pg_extension where extname = 'pg_cron') then
    -- 02:54 UTC (test 438's bound: a minute with room beside the nightly purges)
    perform cron.schedule('crm-ad-report-links-purge', '54 2 * * *', 'select app.run_ad_report_links_purge();');
  end if;
end;
$$;
