-- =============================================================================
-- EML-06, owner's answer (1058) ב (29 December 2026): clicks in card emails by the campaign rule
-- =============================================================================
-- One rule for click counting. An email sent from a record card (app.email_tracking_card_job) now gets EML-06 click tokens by
-- exactly the rule CMP-03 (021946, owner (1028) א) gave campaign emails: only while the business's tracking switch
-- (org_message_settings.email_tracking) is on and its plan holds `email_tracking`, only for a link the composer lists as
-- clickable that is on the business's own closed list (org_message_settings.campaign_click_links) or, while
-- campaign_click_site is on, on its own website's domain; never our own site's host or any subdomain of it, never while the
-- platform's outside-link switch holds the business (app.qr_external_off), at most 10 an email, every filter before the cap.
-- This replaces (809) א ("opens only") for card emails. New for both kinds: a link the business keeps as a payment page
-- (public.payment_links.hosted_url) or a provider's card-update page (app.recurring_charge_setups.hosted_url) is never wrapped,
-- even when listed. The review link of a review request keeps its own rule (review M1). The redirect is the existing route
-- through public.email_track (unchanged), only to the stored target.
-- The exclusion is an exact string match of the stored page (accepted: the same page written another way, e.g. another case or
-- a trailing slash, is not recognized; such a link is wrapped only when the business listed it). It reads the two tables through
-- the partial indexes payment_links_hosted_url_md5_idx / recurring_charge_setups_hosted_url_md5_idx (organization_id,
-- md5(hosted_url)) where hosted_url is not null, so no email scans a business's links.
-- app.email_tracking_mint: 021946's body plus the card condition and the two exclusions. No other function changes.
-- No destructive statement, no row removal, no escaped code point; every statement is safe to run twice.

create index if not exists payment_links_hosted_url_md5_idx on public.payment_links (organization_id, md5(hosted_url))
  where hosted_url is not null;
create index if not exists recurring_charge_setups_hosted_url_md5_idx on app.recurring_charge_setups (organization_id, md5(hosted_url))
  where hosted_url is not null;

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
  -- owner (1058) ב (29 December 2026): one rule for click counting: a card email (EML-06) gets click tokens by the SAME closed
  -- list and the SAME own-site switch as a campaign email (this replaces (809) א for card emails); a link the business keeps as a
  -- payment page (payment_links) or a provider's card page (recurring_charge_setups) is never wrapped, listed or not
  if (app.email_tracking_campaign_job(v_job.payload) or app.email_tracking_card_job(v_job.payload)) and jsonb_typeof(p_links) = 'array'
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
         and not (v_links ? u)
         -- delta review: through the partial md5 indexes below, never a scan of the business's links
         and not exists (select 1 from public.payment_links pl
                          where pl.organization_id = v_job.organization_id and pl.hosted_url is not null
                            and md5(pl.hosted_url) = md5(u) and pl.hosted_url = u)
         and not exists (select 1 from app.recurring_charge_setups rs
                          where rs.organization_id = v_job.organization_id and rs.hosted_url is not null
                            and md5(rs.hosted_url) = md5(u) and rs.hosted_url = u)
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
