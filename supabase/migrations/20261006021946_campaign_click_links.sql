-- =============================================================================
-- CMP-03, owner's answer (1028) א (28 December 2026): clicks in campaign emails, only on the business's closed list of links
-- =============================================================================
-- A campaign email's link counts clicks only while the business's EML-06 switch is on and its plan holds `email_tracking`
-- (app.email_tracking_mint's existing rules: the live lease, one set per lease, the SHA-256 of each token only), and only for a
-- link on a closed list the business keeps:
--   org_message_settings.campaign_click_links: up to 20 exact https links (app.qr_target_url_ok, 2,048 characters, no
--     duplicates; hints campaign_links:invalid|max), owners and admins through column grants (the table's own policies),
--     audited with the row;
--   org_message_settings.campaign_click_site: while on, any link to the business's own website domain
--     (app.website_domain(organizations.website) and every host under it, app.message_host_own's rule).
-- A link the email lists as clickable (the composer's `links`: a marketing template's button links and links its fields
-- fill) is minted an EML-06 click token when it is on the list, never one of our own pages (the unsubscribe link), never
-- while the platform's outside-link switch holds the business (app.qr_external_off), at most 10 an email. The redirect is
-- the existing route /api/email/c/<token> through public.email_track (unchanged), so it goes only to the stored target;
-- a click counts only while the switch is still on, and an email older than 180 days still redirects uncounted.
-- The campaign report (public.campaign_report, invoker) answers opened and clicked through the new definer
-- app.campaign_tracking_counts (counts only, the campaign's readers), `tracked` = an open token was minted for a message of
-- the campaign, `clicks_tracked` = a click token was; the A/B card's counts (app.campaign_ab_counts) carry `clicked` beside
-- `opened` (the subject test still decides by opens, (990) א).
-- app.email_tracking_mint: 021918's body plus one block. app.campaign_ab_counts: 021916's body plus one count.
-- public.campaign_report: 021701's body plus the counts.
-- No destructive statement, no row removal, no escaped code point; every statement is safe to run twice.

-- ----------------------------------------------------------------------------
-- The closed list
-- ----------------------------------------------------------------------------
alter table public.org_message_settings add column if not exists campaign_click_site boolean not null default false;
alter table public.org_message_settings add column if not exists campaign_click_links text[] not null default '{}'::text[];
comment on column public.org_message_settings.campaign_click_site is
  'CMP-03 (1028) א: count clicks in campaign emails on links to the business''s own website domain';
comment on column public.org_message_settings.campaign_click_links is
  'CMP-03 (1028) א: up to 20 exact https links whose clicks in campaign emails are counted';

grant select (campaign_click_site, campaign_click_links), insert (campaign_click_site, campaign_click_links),
      update (campaign_click_site, campaign_click_links) on public.org_message_settings to authenticated;

-- every writer: a new or changed list holds only plain https links of the QR rule, each once, at most 20
create or replace function app.org_message_settings_click_links_check() returns trigger
language plpgsql security invoker
set search_path = ''
as $$
begin
  if tg_op = 'INSERT' or new.campaign_click_links is distinct from old.campaign_click_links then
    if new.campaign_click_links is null then
      new.campaign_click_links := '{}'::text[];
    end if;
    if cardinality(new.campaign_click_links) > 20 then
      raise exception 'up to 20 links' using errcode = '22023', hint = 'campaign_links:max';
    end if;
    if exists (select 1 from unnest(new.campaign_click_links) u
                where u is null or char_length(u) > 2048 or u !~ '^https://[^[:space:]<>"'']+$'
                   or not coalesce(app.qr_target_url_ok(u), false))
       or (select count(distinct u) from unnest(new.campaign_click_links) u) <> cardinality(new.campaign_click_links) then
      raise exception 'a link is not valid' using errcode = '22023', hint = 'campaign_links:invalid';
    end if;
  end if;
  return new;
end;
$$;
revoke all on function app.org_message_settings_click_links_check() from public, anon, service_role;
grant execute on function app.org_message_settings_click_links_check() to authenticated;

create or replace trigger org_message_settings_click_links_check
  before insert or update of campaign_click_links on public.org_message_settings
  for each row execute function app.org_message_settings_click_links_check();

-- ----------------------------------------------------------------------------
-- app.email_tracking_mint: 021918's body plus the campaign's click tokens
-- ----------------------------------------------------------------------------
create or replace function app.email_tracking_mint(p_job uuid, p_lease uuid, p_site text, p_links jsonb) returns jsonb
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_job record;
  v_site text;
  v_token text;
  v_lead uuid;
  v_contact uuid;
  v_review text;
  v_links jsonb := '{}'::jsonb;
  v_open text;
  v_uuid constant text := '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$';
  v_click_site boolean;
  v_click_links text[];
  v_own text;
  v_url text;
  v_site_host text;
begin
  select j.id, j.organization_id, j.kind, j.status, j.lease_id, j.locked_until, j.payload into v_job
    from app.jobs j where j.id = p_job;
  if v_job.id is null or v_job.kind <> 'message.send' or v_job.status <> 'running' or p_lease is null
     or v_job.lease_id is distinct from p_lease or v_job.locked_until <= now()
     -- owner (990) א: a campaign's email is counted too; owner (1028) א: and its clicks on the business's own closed list
     or not (app.email_tracking_card_job(v_job.payload) or app.email_tracking_campaign_job(v_job.payload)) then
    return null;
  end if;
  if not coalesce((select s.email_tracking from public.org_message_settings s where s.organization_id = v_job.organization_id), false) then
    return null;
  end if;
  -- owner (810) ב: the plan key `email_tracking` (basic and up); a business that switched it on before keeps the switch,
  -- but nothing is minted while its plan lacks the key
  if not coalesce(app.org_has_feature(v_job.organization_id, 'email_tracking'), false) then
    return null;
  end if;
  -- the core's rule for the site address (a plain https origin, or the local stack)
  v_site := case when p_site ~ '^https://[a-z0-9.-]+(:[0-9]{1,5})?$'
                   or p_site ~ '^http://(localhost|127[.]0[.]0[.]1)(:[0-9]{1,5})?$'
                 then p_site end;
  if v_site is null then
    return null;
  end if;
  -- the person the email is for: the card's lead, else its contact (a deal's email names the deal's contact)
  if coalesce(v_job.payload ->> 'lead_id', '') ~ v_uuid then
    select l.id into v_lead from public.leads l
     where l.organization_id = v_job.organization_id and l.id = (v_job.payload ->> 'lead_id')::uuid
     for key share;
  elsif coalesce(v_job.payload ->> 'contact_id', '') ~ v_uuid then
    select c.id into v_contact from public.contacts c
     where c.organization_id = v_job.organization_id and c.id = (v_job.payload ->> 'contact_id')::uuid
     for key share;
  end if;
  if v_lead is null and v_contact is null then
    return null;
  end if;
  -- one set per lease (the composer answers once a lease)
  if exists (select 1 from app.email_tracking_tokens t where t.job_id = v_job.id and t.lease_id = p_lease) then
    return null;
  end if;
  v_token := encode(extensions.gen_random_bytes(32), 'hex');
  insert into app.email_tracking_tokens (token_sha256, organization_id, job_id, lease_id, lead_id, contact_id, kind)
  values (encode(sha256(convert_to(v_token, 'UTF8')), 'hex'), v_job.organization_id, v_job.id, p_lease, v_lead, v_contact, 'open');
  v_open := v_site || '/api/email/o/' || v_token;
  -- review M1: a click token only for an allow-listed link: the business's stored review link in a review request. Never
  -- SUB-08's card-update link, a payment page, our own pages or any other link the composer listed.
  if (v_job.payload ->> 'message_type') = 'review_request' then
    select r.review_url into v_review from public.review_request_settings r where r.organization_id = v_job.organization_id;
    if v_review is not null and char_length(v_review) <= 2048 and v_review ~ '^https://[^[:space:]<>"'']+$'
       and coalesce(app.qr_target_url_ok(v_review), false)
       and jsonb_typeof(p_links) = 'array' and p_links @> jsonb_build_array(v_review) then
      v_token := encode(extensions.gen_random_bytes(32), 'hex');
      insert into app.email_tracking_tokens (token_sha256, organization_id, job_id, lease_id, lead_id, contact_id, kind, target_url)
      values (encode(sha256(convert_to(v_token, 'UTF8')), 'hex'), v_job.organization_id, v_job.id, p_lease, v_lead, v_contact,
              'click', v_review);
      v_links := jsonb_build_object(v_review, v_site || '/api/email/c/' || v_token);
    end if;
  end if;
  -- owner (1028) א: a campaign's email gets a click token only for a link on the business's own closed list (the links it
  -- keeps in org_message_settings.campaign_click_links, and, while campaign_click_site is on, links to its own website's
  -- domain), never one of our own pages (the unsubscribe link), never while the platform's outside-link switch holds the
  -- business, at most 10 an email; the redirect goes only to the stored target (public.email_track, unchanged)
  if app.email_tracking_campaign_job(v_job.payload) and jsonb_typeof(p_links) = 'array'
     and not coalesce(app.qr_external_off(v_job.organization_id), true) then
    select coalesce(s.campaign_click_site, false), coalesce(s.campaign_click_links, '{}'::text[])
      into v_click_site, v_click_links
      from public.org_message_settings s where s.organization_id = v_job.organization_id;
    if v_click_site then
      select app.website_domain(o.website) into v_own from public.organizations o where o.id = v_job.organization_id;
    end if;
    -- review: every filter before the limit, so the listed links are the ones counted however many others the email holds;
    -- our own pages are left out by host (any port, case, path or query of our site's host, and any subdomain of it), and by
    -- prefix as well; only the site address in force is known here (another live address of ours carries no token of this email)
    v_site_host := app.website_domain(v_site);
    for v_url in
      select u from (select distinct u from jsonb_array_elements_text(p_links) u) x
       where char_length(u) <= 2048 and u ~ '^https://[^[:space:]<>"'']+$'
         and lower(left(u, char_length(v_site) + 1)) <> lower(v_site) || '/' and lower(u) <> lower(v_site)
         and (v_site_host is null or (app.website_domain(u) is distinct from v_site_host
              and coalesce(right(app.website_domain(u), char_length(v_site_host) + 1) <> '.' || v_site_host, true)))
         and coalesce(app.qr_target_url_ok(u), false)
         and (u = any (v_click_links)
              or (v_own is not null and coalesce(app.message_host_own(app.website_domain(u), v_own), false)))
       order by u
       limit 10
    loop
      v_token := encode(extensions.gen_random_bytes(32), 'hex');
      insert into app.email_tracking_tokens (token_sha256, organization_id, job_id, lease_id, lead_id, contact_id, kind, target_url)
      values (encode(sha256(convert_to(v_token, 'UTF8')), 'hex'), v_job.organization_id, v_job.id, p_lease, v_lead, v_contact,
              'click', v_url);
      v_links := v_links || jsonb_build_object(v_url, v_site || '/api/email/c/' || v_token);
    end loop;
  end if;
  return jsonb_build_object('open', v_open, 'links', v_links);
end;
$$;
revoke all on function app.email_tracking_mint(uuid, uuid, text, jsonb) from public, anon, authenticated, service_role;

-- ----------------------------------------------------------------------------
-- The counts of a campaign's messages EML-06 counted (counts only; the campaign's readers)
-- ----------------------------------------------------------------------------
create or replace function app.campaign_tracking_counts(p_org uuid, p_campaign uuid) returns jsonb
language sql stable security definer
set search_path = ''
as $$
  select case when not coalesce(app.campaigns_readable(p_org), false) then null else (
    select jsonb_build_object(
             'tracked', exists (select 1 from public.campaign_recipients r
                                  join app.email_tracking_tokens t on t.job_id = r.job_id and t.organization_id = r.organization_id
                                 where r.organization_id = p_org and r.campaign_id = p_campaign and r.job_id is not null
                                   and t.kind = 'open'),
             'clicks_tracked', exists (select 1 from public.campaign_recipients r
                                         join app.email_tracking_tokens t on t.job_id = r.job_id and t.organization_id = r.organization_id
                                        where r.organization_id = p_org and r.campaign_id = p_campaign and r.job_id is not null
                                          and t.kind = 'click'),
             'opened', count(*) filter (where s.opens > 0),
             'clicked', count(*) filter (where s.clicks > 0))
      from public.campaign_recipients r
      join app.email_tracking_stats s on s.job_id = r.job_id and s.organization_id = r.organization_id
     where r.organization_id = p_org and r.campaign_id = p_campaign and r.status = 'queued') end
$$;
revoke all on function app.campaign_tracking_counts(uuid, uuid) from public, anon, authenticated, service_role;
grant execute on function app.campaign_tracking_counts(uuid, uuid) to authenticated;

-- ----------------------------------------------------------------------------
-- app.campaign_ab_counts: 021916's body plus `clicked`
-- ----------------------------------------------------------------------------
create or replace function app.campaign_ab_counts(p_org uuid, p_campaign uuid) returns jsonb
language sql stable security definer
set search_path = ''
as $$
  select jsonb_object_agg(v.variant, jsonb_build_object(
           'queued', coalesce(c.queued, 0), 'sent', coalesce(c.sent, 0), 'opened', coalesce(c.opened, 0),
           'clicked', coalesce(c.clicked, 0)))
    from (values ('a'), ('b')) v(variant)
    left join (
      select r.variant,
             count(*) filter (where r.status = 'queued')::integer as queued,
             count(*) filter (where m.status in ('sent', 'delivered', 'read'))::integer as sent,
             count(*) filter (where s.opens > 0)::integer as opened,
             -- owner (1028) א: clicks on the business's own closed list of links (shown beside the opens; the test still
             -- decides by opens)
             count(*) filter (where s.clicks > 0)::integer as clicked
        from public.campaign_recipients r
        left join public.messages m on m.organization_id = r.organization_id and m.job_id = r.job_id
        left join app.email_tracking_stats s on s.job_id = r.job_id and s.organization_id = r.organization_id
       where r.organization_id = p_org and r.campaign_id = p_campaign and r.variant is not null
       group by r.variant
    ) c on c.variant = v.variant
$$;
revoke all on function app.campaign_ab_counts(uuid, uuid) from public, anon, authenticated, service_role;

-- ----------------------------------------------------------------------------
-- public.campaign_report: 021701's body plus the opens and clicks
-- ----------------------------------------------------------------------------
create or replace function public.campaign_report(p_org uuid, p_campaign uuid) returns jsonb
language plpgsql stable security invoker
set search_path = ''
as $$
declare
  v_c public.campaigns;
  v_counts jsonb;
  v_unsubscribed integer;
  v_deals integer;
  v_revenue bigint;
  v_track jsonb;
begin
  if p_org is null or p_campaign is null or not app.campaigns_readable(p_org) then
    return jsonb_build_object('allowed', false);
  end if;
  select * into v_c from public.campaigns c where c.organization_id = p_org and c.id = p_campaign;
  if v_c.id is null then
    return jsonb_build_object('allowed', true, 'found', false);
  end if;
  v_counts := app.campaign_send_counts(p_org, p_campaign);
  -- owner (1028) א: opens and clicks, counts only, where EML-06 counted them
  v_track := app.campaign_tracking_counts(p_org, p_campaign);

  select count(*)::integer into v_unsubscribed
    from public.campaign_recipients r
   where r.organization_id = p_org and r.campaign_id = p_campaign and r.status = 'queued'
     and exists (select 1 from public.consents k
                  where k.organization_id = r.organization_id
                    and k.channel = v_c.channel
                    and k.state in ('withdrawn', 'denied')
                    and k.source in ('unsubscribe', 'preferences', 'preferences_staff_link')
                    and k.created_at >= r.queued_at
                    and ((r.lead_id is not null and k.lead_id = r.lead_id)
                         or (r.contact_id is not null and k.contact_id = r.contact_id)));

  -- review finding 5: two semi-joins (the recipient's contact, or a lead's converted deal) joined by union, each deal once
  with rr as (
    select r.queued_at, coalesce(r.contact_id, l.converted_contact_id) as contact_id, l.converted_deal_id as deal_id
      from public.campaign_recipients r
      left join public.leads l on l.organization_id = r.organization_id and l.id = r.lead_id
     where r.organization_id = p_org and r.campaign_id = p_campaign and r.status = 'queued'
  ), won as (
    select d.id, coalesce(d.amount_agorot, 0) as amount
      from public.deals d
     where d.organization_id = p_org and d.deleted_at is null and d.status = 'won' and d.closed_at is not null
       and exists (select 1 from rr
                    where d.contact_id = rr.contact_id
                      and d.closed_at >= rr.queued_at
                      and d.closed_at < rr.queued_at + make_interval(days => v_c.attribution_days))
    union
    select d.id, coalesce(d.amount_agorot, 0) as amount
      from public.deals d
     where d.organization_id = p_org and d.deleted_at is null and d.status = 'won' and d.closed_at is not null
       and exists (select 1 from rr
                    where d.id = rr.deal_id
                      and d.closed_at >= rr.queued_at
                      and d.closed_at < rr.queued_at + make_interval(days => v_c.attribution_days))
  )
  select count(*)::integer, coalesce(sum(amount), 0)::bigint into v_deals, v_revenue from won;

  return jsonb_build_object(
    'allowed', true,
    'found', true,
    'status', v_c.status,
    'channel', v_c.channel,
    'counts', coalesce(v_counts, '{}'::jsonb),
    'tracked', coalesce((v_track ->> 'tracked')::boolean, false),
    'opened', case when coalesce((v_track ->> 'tracked')::boolean, false) then (v_track ->> 'opened')::integer end,
    'clicks_tracked', coalesce((v_track ->> 'clicks_tracked')::boolean, false),
    'clicked', case when coalesce((v_track ->> 'tracked')::boolean, false) then (v_track ->> 'clicked')::integer end,
    'unsubscribed', v_unsubscribed,
    'won_deals', v_deals,
    'revenue_agorot', v_revenue,
    'attribution_days', v_c.attribution_days);
end;
$$;
revoke all on function public.campaign_report(uuid, uuid) from public, anon;
grant execute on function public.campaign_report(uuid, uuid) to authenticated;

notify pgrst, 'reload schema';
