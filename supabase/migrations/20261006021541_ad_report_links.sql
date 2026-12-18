-- =============================================================================
-- ADS-06 (owner, answer (790) א: "דף בקישור סודי, מספרים בלבד", on hard rule 5's conditions: one function for service_role,
-- numbers only, no names or ids): the lead quality report (ADS-04's public.report_ad_performance) shared with whoever runs
-- the ads, as a stored SNAPSHOT behind a secret link.
-- =============================================================================
-- The approved pattern (CLAUDE.md hard rule 5, the shape of BAL-04 / DOC-15 / LIB-02): the page's server file calls ONE
-- security definer function granted to service_role only, public.ad_report_public(token, ip_hash), which checks the token and
-- answers only the stored numbers; no table is reached directly with the service key.
--
-- * app.ad_report_links (no grants, RLS on): one row per shared snapshot. Only the SHA-256 of the token is kept (the link is
--   shown once, when it is made). The snapshot holds the report's numbers for the chosen period: totals, per campaign, per
--   campaign and ad, per platform (leads, relevant leads, won deals, won money in agorot) and the campaign / ad labels as the
--   business's leads carry them (marketing labels; lead's reading of "בלי שמות": no person, no customer, no id). No cost figure
--   (the shared numbers are the ones ADS-06 names; a question for the owner). Never a lead, a person, an email or a phone.
-- * Made by an owner or admin (app.is_admin) of a writable business with the `ad_platforms` key, in their OWN session:
--   public.ad_report_link_create(org, from, to) is security INVOKER and reads public.report_ad_performance under the caller's
--   rights, then hands the answer to app.ad_report_link_store (definer, granted to authenticated only for that wrapper; schema
--   app is not in the API, accepted as app.statement_link_issue / app.invoice_issue_open). The store judges the rights again and
--   keeps only the numbers and labels it rebuilds itself (app.ad_report_snapshot), never the answer as it came.
--   90 days to expire (app.ad_report_link_days()), at most 20 live links a business (app.ad_report_link_max(); hint
--   `ad_report_link:max`). Audited as action 'ad_report_link' on the link ({"link": "created"|"revoked", the period}); never
--   the token or its hash.
-- * public.ad_report_link_revoke(org, link) and public.ad_report_links_list(org): owners and admins, no key and no writable
--   business needed (turning a link off only lessens access; a link that does not open now can still be seen and turned off).
-- * The one rule for a link (app.ad_report_link_usable): not found (P0002) for an unknown, revoked or expired token, a business
--   whose public pages are closed (app.org_public_pages_open), or a business without the `ad_platforms` key.
-- * public.ad_report_public(token, ip_hash): service_role only. 120 views per link and, with the server's keyed IP hash
--   (FXS-11, scope "ads"), 60 per sender, in 10 minutes (app.ad_report_link_view_counts: 1,024 reused buckets per link, no hash
--   stored; the sender scoped to the link by app.ad_report_link_sender). Counted right after the token is looked up and judged
--   usable. Past either: {"rate_limited": true}. Answers the business's display name, logo, colour and built-with, the period,
--   the day the snapshot was taken, its expiry day and the stored numbers. No id of anything.
-- Every statement is safe to run twice. No drops, no row removal (removing expired snapshots is a follow-up: a hand-pasted
-- delete).

create table if not exists app.ad_report_links (
  id                 uuid primary key default gen_random_uuid(),
  organization_id    uuid not null references public.organizations (id) on delete cascade,
  -- hex SHA-256 of the token; null = turned off
  token_hash         text unique,
  created_by         uuid,
  created_at         timestamptz not null default now(),
  expires_at         timestamptz not null,
  revoked_at         timestamptz,
  revoked_by         uuid,
  period_from        date not null,
  period_to          date not null,
  snapshot           jsonb not null,
  window_started_at  timestamptz,
  window_count       integer not null default 0,
  constraint ad_report_links_period check (period_from <= period_to),
  constraint ad_report_links_revoked_shape check ((revoked_at is null) = (token_hash is not null))
);
alter table app.ad_report_links enable row level security;
revoke all on app.ad_report_links from public, anon, authenticated, service_role;
create index if not exists ad_report_links_org_idx on app.ad_report_links (organization_id, created_at desc);

-- Views per sender: a fixed set of counters per link (1,024 buckets picked by the scoped keyed IP hash), each counting its
-- 10-minute window and reused by the next one (an update, never a delete). No hash is stored.
create table if not exists app.ad_report_link_view_counts (
  link_id       uuid not null references app.ad_report_links (id) on delete cascade,
  bucket        integer not null check (bucket between 0 and 1023),
  window_start  timestamptz not null,
  views         integer not null,
  primary key (link_id, bucket)
);
alter table app.ad_report_link_view_counts enable row level security;
revoke all on app.ad_report_link_view_counts from public, anon, authenticated, service_role;

create or replace function app.ad_report_link_days() returns integer
language sql immutable
set search_path = ''
as $$ select 90 $$;
revoke all on function app.ad_report_link_days() from public, anon, authenticated, service_role;

create or replace function app.ad_report_link_max() returns integer
language sql immutable
set search_path = ''
as $$ select 20 $$;
revoke all on function app.ad_report_link_max() from public, anon, authenticated, service_role;

-- The sender, scoped to one link: nothing matches across links or businesses
create or replace function app.ad_report_link_sender(p_link uuid, p_hash text) returns text
language sql immutable
set search_path = ''
as $$
  select case when p_hash is null or p_link is null then null
              else encode(sha256(convert_to('ads:' || p_link::text || ':' || p_hash, 'UTF8')), 'hex') end
$$;
revoke all on function app.ad_report_link_sender(uuid, text) from public, anon, authenticated, service_role;

-- A label as the page may show it: one line, without invisible or direction characters (app.document_strip_invisible's class,
-- and the other format characters a label could hide behind: U+00AD, U+061C, U+180E, U+2060-U+2064, U+FEFF; written with chr(),
-- the connector rule), no control characters, at most 200 characters; empty = null
create or replace function app.ad_report_label(p_value jsonb) returns text
language sql immutable
set search_path = ''
as $$
  select nullif(btrim(left(regexp_replace(
           regexp_replace(app.document_strip_invisible(p_value #>> '{}'),
                          '[' || chr(173) || chr(1564) || chr(6158) || chr(8288) || '-' || chr(8292) || chr(65279) || ']', '', 'g'),
           '[[:cntrl:]]+', ' ', 'g'), 200)), '')
   where jsonb_typeof(p_value) = 'string'
$$;
revoke all on function app.ad_report_label(jsonb) from public, anon, authenticated, service_role;

-- A count or an amount as the page may show it: a whole number from 0 (anything else = 0)
create or replace function app.ad_report_number(p_value jsonb) returns bigint
language sql immutable
set search_path = ''
as $$
  select case when jsonb_typeof(p_value) = 'number' and (p_value #>> '{}') ~ '^[0-9]{1,15}$' then (p_value #>> '{}')::bigint else 0 end
$$;
revoke all on function app.ad_report_number(jsonb) from public, anon, authenticated, service_role;

-- The snapshot: rebuilt from the report's answer, numbers and labels only (never a cost, an id or any other key it holds).
-- Campaigns and ads are ordered by what the snapshot keeps (leads, then won deals, then the label, empty last, then relevant
-- leads and money), never by the report's own order, which follows the cost: the order on the page tells nothing of spend.
create or replace function app.ad_report_snapshot(p_report jsonb) returns jsonb
language sql immutable
set search_path = ''
as $$
  with campaigns as (
    select app.ad_report_label(r.value -> 'campaign') as campaign,
           app.ad_report_number(r.value -> 'leads') as leads,
           app.ad_report_number(r.value -> 'relevant') as relevant,
           app.ad_report_number(r.value -> 'deals') as deals,
           app.ad_report_number(r.value -> 'revenue') as revenue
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
      'revenue', app.ad_report_number(p_report -> 'totals' -> 'revenue')),
    'campaigns', coalesce((
      select jsonb_agg(jsonb_build_object('campaign', c.campaign, 'leads', c.leads, 'relevant', c.relevant, 'deals', c.deals,
                                          'revenue', c.revenue)
             order by c.leads desc, c.deals desc, c.campaign collate "C" nulls last, c.relevant desc, c.revenue desc)
        from campaigns c where c.leads > 0), '[]'::jsonb),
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
revoke all on function app.ad_report_snapshot(jsonb) from public, anon, authenticated, service_role;

-- The one rule for a link: anything else answers "not found"
create or replace function app.ad_report_link_usable(p_link app.ad_report_links) returns boolean
language sql stable security definer
set search_path = ''
as $$
  select p_link.id is not null
     and p_link.token_hash is not null
     and p_link.revoked_at is null
     and p_link.expires_at > now()
     and coalesce(app.org_public_pages_open(p_link.organization_id), false)
     and coalesce(app.org_has_feature(p_link.organization_id, 'ad_platforms'), false)
$$;
revoke all on function app.ad_report_link_usable(app.ad_report_links) from public, anon, authenticated, service_role;

-- The store: the rights judged again, the snapshot rebuilt, the token made. Granted to authenticated only for the invoker
-- wrapper public.ad_report_link_create (schema app is not in the API).
create or replace function app.ad_report_link_store(p_org uuid, p_from timestamptz, p_to timestamptz, p_report jsonb)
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
  if p_from is null or p_to is null or p_from >= p_to or p_to - p_from > interval '3660 days' then
    raise exception 'invalid period' using errcode = '22023', hint = 'report:range';
  end if;
  if p_report is null or jsonb_typeof(p_report) <> 'object' or coalesce(p_report ->> 'allowed', '') <> 'true' then
    raise exception 'not permitted' using errcode = '42501';
  end if;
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
  v_expires := now() + make_interval(days => app.ad_report_link_days());
  insert into app.ad_report_links (organization_id, token_hash, created_by, created_at, expires_at, period_from, period_to, snapshot)
  values (p_org, encode(sha256(convert_to(v_token, 'UTF8')), 'hex'), auth.uid(), now(), v_expires, v_from, v_to,
          app.ad_report_snapshot(p_report))
  returning id into v_id;
  insert into public.audit_log (organization_id, actor_id, action, entity_type, entity_id, changes)
  values (p_org, auth.uid(), 'ad_report_link', 'ad_report_links', v_id,
          jsonb_build_object('link', 'created', 'period_from', v_from, 'period_to', v_to));
  return jsonb_build_object('token', v_token, 'id', v_id, 'expires_at', v_expires);
end;
$$;
revoke all on function app.ad_report_link_store(uuid, timestamptz, timestamptz, jsonb) from public, anon, authenticated, service_role;
grant execute on function app.ad_report_link_store(uuid, timestamptz, timestamptz, jsonb) to authenticated;

-- A new link, in the owner's or admin's own session: the report is read under the caller's rights (security INVOKER), then
-- kept as a snapshot by the store
create or replace function public.ad_report_link_create(p_org uuid, p_from timestamptz, p_to timestamptz) returns jsonb
language plpgsql volatile security invoker
set search_path = ''
as $$
declare
  v_report jsonb;
begin
  if p_org is null or not coalesce(app.is_admin(p_org), false) then
    raise exception 'not permitted' using errcode = '42501';
  end if;
  v_report := public.report_ad_performance(p_org, p_from, p_to);
  if coalesce(v_report ->> 'allowed', '') <> 'true' then
    if not coalesce(app.org_has_feature(p_org, 'ad_platforms'), false) then
      raise exception 'ad platforms are not in this plan' using errcode = 'P0001', hint = 'feature:ad_platforms';
    end if;
    raise exception 'not permitted' using errcode = '42501';
  end if;
  return app.ad_report_link_store(p_org, p_from, p_to, v_report);
end;
$$;
revoke all on function public.ad_report_link_create(uuid, timestamptz, timestamptz) from public, anon;
grant execute on function public.ad_report_link_create(uuid, timestamptz, timestamptz) to authenticated;

-- Turning a link off: owners and admins, whatever the link's state (expired, the key off, closed public pages)
create or replace function public.ad_report_link_revoke(p_org uuid, p_link uuid) returns boolean
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_link app.ad_report_links;
begin
  if p_org is null or p_link is null or not coalesce(app.is_admin(p_org), false) then
    raise exception 'not permitted' using errcode = '42501';
  end if;
  update app.ad_report_links l
     set token_hash = null, revoked_at = now(), revoked_by = auth.uid(), window_started_at = null, window_count = 0
   where l.organization_id = p_org and l.id = p_link and l.token_hash is not null
  returning * into v_link;
  if v_link.id is null then
    return false;
  end if;
  insert into public.audit_log (organization_id, actor_id, action, entity_type, entity_id, changes)
  values (p_org, auth.uid(), 'ad_report_link', 'ad_report_links', v_link.id,
          jsonb_build_object('link', 'revoked', 'period_from', v_link.period_from, 'period_to', v_link.period_to));
  return true;
end;
$$;
revoke all on function public.ad_report_link_revoke(uuid, uuid) from public, anon;
grant execute on function public.ad_report_link_revoke(uuid, uuid) to authenticated;

-- The business's links that were not turned off (the newest 50): period, made, expires, whether it opens now and why not.
-- Never the hash or the snapshot.
create or replace function public.ad_report_links_list(p_org uuid) returns jsonb
language plpgsql stable security definer
set search_path = ''
as $$
begin
  if p_org is null or not coalesce(app.is_admin(p_org), false) then
    raise exception 'not permitted' using errcode = '42501';
  end if;
  return coalesce((
    select jsonb_agg(jsonb_build_object(
             'id', x.id, 'period_from', x.period_from, 'period_to', x.period_to, 'created_at', x.created_at,
             'expires_at', x.expires_at, 'usable', app.ad_report_link_usable(x),
             'reason', case
               when x.expires_at <= now() then 'expired'
               when not coalesce(app.org_public_pages_open(p_org), false) then 'pages_closed'
               when not coalesce(app.org_has_feature(p_org, 'ad_platforms'), false) then 'feature_off'
             end) order by x.created_at desc, x.id)
      from (select * from app.ad_report_links l
             where l.organization_id = p_org and l.token_hash is not null
             order by l.created_at desc, l.id limit 50) x), '[]'::jsonb);
end;
$$;
revoke all on function public.ad_report_links_list(uuid) from public, anon;
grant execute on function public.ad_report_links_list(uuid) to authenticated;

-- ----------------------------------------------------------------------------
-- The page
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
    'platforms', coalesce(v_link.snapshot -> 'platforms', '[]'::jsonb));
end;
$$;
revoke all on function public.ad_report_public(text, text) from public, anon, authenticated;
grant execute on function public.ad_report_public(text, text) to service_role;
