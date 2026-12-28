-- =============================================================================
-- Owner (990) א: a campaign's email counts opens, only while the business's EML-06 switch is on
-- =============================================================================
-- An email campaign's message (CMP-02: channel email, type marketing, the campaign's and recipient's ids, CMP-05's optional
-- subject_variant) is now a job app.email_tracking_mint mints an open token for, beside a person's card email
-- (app.email_tracking_card_job, unchanged). Everything else of EML-06 holds: only while org_message_settings.email_tracking
-- is on and the plan holds `email_tracking`, on the live lease, one set per lease, the SHA-256 of the token only, counts
-- only, 180 days (public.email_track unchanged). No click token: a campaign lists no allow-listed link. CMP-05's subject test
-- decides by these opens (app.campaign_ab_by_opens); without the switch the owner or an admin picks.
-- app.email_tracking_mint is 021561's body plus one line. Safe to run twice; no statement starts with drop, no row is deleted.

create or replace function app.email_tracking_campaign_job(p_payload jsonb) returns boolean
language sql immutable
set search_path = ''
as $$
  select jsonb_typeof(p_payload) = 'object'
     and coalesce(p_payload ->> 'channel', '') = 'email'
     and coalesce(p_payload ->> 'message_type', '') = 'marketing'
     and coalesce(p_payload ->> 'campaign_id', '') ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
     and coalesce(p_payload ->> 'campaign_recipient_id', '') ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
     and (select bool_and(k in ('channel', 'message_type', 'template_id', 'campaign_id', 'campaign_recipient_id', 'lead_id',
                                'contact_id', 'subject_variant'))
            from jsonb_object_keys(p_payload) k)
$$;
revoke all on function app.email_tracking_campaign_job(jsonb) from public, anon, authenticated, service_role;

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
begin
  select j.id, j.organization_id, j.kind, j.status, j.lease_id, j.locked_until, j.payload into v_job
    from app.jobs j where j.id = p_job;
  if v_job.id is null or v_job.kind <> 'message.send' or v_job.status <> 'running' or p_lease is null
     or v_job.lease_id is distinct from p_lease or v_job.locked_until <= now()
     -- owner (990) א: a campaign's email is counted too (opens only: it lists no allow-listed link)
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
  return jsonb_build_object('open', v_open, 'links', v_links);
end;
$$;
revoke all on function app.email_tracking_mint(uuid, uuid, text, jsonb) from public, anon, authenticated, service_role;
