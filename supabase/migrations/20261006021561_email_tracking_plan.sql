-- =============================================================================
-- EML-06 follow-up, owner's answers (809) א and (810) ב (21 December 2026): open counts only, from the basic plan up
-- =============================================================================
-- (810) ב: "מעקב פתיחות מבסיסית ומעלה. מפתח חבילה משלו; בחינמית הכפתור מראה 'זמין מחבילה בסיסית'. לא נוגע בשום זכות פרטיות של
-- הלקוח." It is business information about customers, not a privacy right, so it may be locked by plan.
-- * Plan key `email_tracking` (flag): basic, pro and business on; personal (and the hidden free plan) off; app.plan_key_defaults
--   off. public.plans_public lists it after 'email_inbound' (a built capability of PLAN_CAPABILITIES; test 344's pin).
-- * Switching org_message_settings.email_tracking ON (an insert with it on, or false -> true) needs the key, for every writer
--   (trigger org_message_settings_email_tracking_key, the CAL-12 meeting key's shape: outsiders are left to RLS first; hint
--   `feature:email_tracking`). Switching off, and every other column, always pass.
-- * A business that switched it on before keeps its switch (no row is rewritten), but app.email_tracking_mint mints nothing
--   and public.email_track counts nothing while its plan lacks the key (021555's bodies plus that one condition each). A token
--   already minted still answers its GIF, and a click still goes to its stored target.
-- (809) א: opens only. Clicks stay as built: only the allow-listed review link, which a card email never carries, so no
-- click is counted today. Nothing changes there.
-- No destructive statement, no row removal, no escaped code point; every statement is safe to run twice.

-- ----------------------------------------------------------------------------
-- The plan key
-- ----------------------------------------------------------------------------
with delta as (
  select e.key, e.value as v
    from jsonb_each($delta$
{
  "personal": { "features": { "email_tracking": false } },
  "basic": { "features": { "email_tracking": true } },
  "pro": { "features": { "email_tracking": true } },
  "business": { "features": { "email_tracking": true } }
}
$delta$::jsonb) e
)
update public.plans p
   set features = p.features || (d.v -> 'features')
  from delta d
 where p.key = d.key
   and p.features is distinct from (p.features || (d.v -> 'features'));

update public.plans p
   set features = coalesce(p.features, '{}'::jsonb) || '{"email_tracking": false}'::jsonb
 where not (coalesce(p.features, '{}'::jsonb) ? 'email_tracking');

-- app.plan_key_defaults: 021526's body plus "email_tracking": false
create or replace function app.plan_key_defaults() returns jsonb
language sql immutable
set search_path = ''
as $$
  select $json$
{
  "features": {
    "products": false,
    "price_lists": false,
    "discounts": false,
    "quotes": false,
    "orders": false,
    "documents": false,
    "payments": false,
    "balances": false,
    "collection": false,
    "money_waiting": false,
    "consents": false,
    "segments": false,
    "goals": false,
    "granular_permissions": false,
    "booking_page": false,
    "business_card": false,
    "qr_codes": false,
    "site_widget": false,
    "retention": false,
    "remove_built_with": false,
    "payment_links": false,
    "instant_reply": false,
    "auto_reassign": false,
    "dashboards": false,
    "goals_per_rep": false,
    "booking_team_pages": false,
    "lead_distribution": false,
    "campaign_costs": false,
    "punch_cards": false,
    "meta_leads": false,
    "meeting_reminders": false,
    "signatures": false,
    "sms": false,
    "review_requests": false,
    "public_page": false,
    "money_waiting_actions": false,
    "recurring_billing": false,
    "prefill_links": false,
    "daily_digest": false,
    "quote_reminders": false,
    "validation_rules": false,
    "computed_fields": false,
    "branches": false,
    "automation_flows": false,
    "approvals": false,
    "record_sharing": false,
    "api_access": false,
    "webhook_intake": false,
    "whatsapp_inbox": false,
    "email_inbound": false,
    "ad_platforms": false,
    "recurring_auto_charge": false,
    "email_tracking": false
  },
  "limits": {
    "max_products": 0,
    "max_price_lists": 0,
    "max_quote_templates": 0,
    "max_booking_pages": 0,
    "max_booking_pages_per_user": 0,
    "max_segments": 0,
    "max_qr_codes": 0,
    "max_pdf_per_month": 0,
    "max_customer_emails_per_month": 0,
    "max_customer_emails_per_day": 0,
    "max_custom_reports": 0,
    "max_custom_objects": 0,
    "max_teams": 0,
    "max_whatsapp_numbers": 0,
    "view_seats_per_paid_seat": 0,
    "max_site_widgets": 0,
    "max_business_cards_per_user": 0,
    "max_booking_team_pages": 0,
    "ai_credits_per_month": 0,
    "ai_credits_per_user_per_month": 0,
    "max_signatures_per_month": 0,
    "max_sms_per_month": 0,
    "max_quotes_per_month": 0,
    "max_api_requests_per_minute": 0,
    "max_api_requests_per_day": 0
  }
}
$json$::jsonb
$$;
revoke all on function app.plan_key_defaults() from public, anon, authenticated;

-- public.plans_public: 021526's body plus 'email_tracking' in the closed landing list after 'email_inbound'
-- (built, non-core, PLAN_CAPABILITIES; test 344's pin)
create or replace function public.plans_public()
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce(
    jsonb_agg(
      jsonb_build_object(
        'key', p.key,
        'name', p.name_he,
        'price_monthly_agorot', p.price_monthly_agorot,
        'price_annual_agorot', p.price_annual_agorot,
        'price_unit', p.price_unit,
        'availability', p.availability,
        'position', p.position,
        'limits', (
          select coalesce(jsonb_object_agg(l.key, l.value), '{}'::jsonb)
            from jsonb_each(case when jsonb_typeof(p.limits) = 'object' then p.limits else '{}'::jsonb end) l
           where l.key in ('max_users', 'max_records', 'storage_gb')
             and jsonb_typeof(l.value) in ('number', 'null')
        ),
        'features', (
          select coalesce(jsonb_agg(c.key order by c.n), '[]'::jsonb)
            from unnest(array[
              -- landing-capabilities: built, non-core keys of PLAN_CAPABILITIES (unit test compares)
              'products', 'discounts', 'quotes', 'quote_reminders', 'documents', 'payments', 'collection', 'balances',
              'booking_page', 'booking_team_pages', 'business_card', 'public_page', 'prefill_links', 'qr_codes', 'site_widget', 'money_waiting',
              'daily_digest',
              'instant_reply', 'goals', 'campaign_costs', 'punch_cards', 'recurring_billing', 'recurring_auto_charge', 'segments', 'auto_reassign',
              'lead_distribution', 'meta_leads', 'email_inbound', 'email_tracking', 'meeting_reminders', 'signatures', 'sms', 'review_requests', 'orders', 'webhook_intake', 'api_access',
              'custom_reports', 'dashboards',
              'goals_per_rep', 'custom_roles', 'record_sharing', 'granular_permissions', 'validation_rules', 'computed_fields', 'approvals', 'branches', 'automation_flows', 'view_seats', 'remove_built_with'
              -- end landing-capabilities
            ]::text[]) with ordinality c(key, n)
           where jsonb_typeof(p.features) = 'object'
             and p.features -> c.key = 'true'::jsonb
        )
      )
      order by p.position, p.key
    ),
    '[]'::jsonb
  )
  from public.plans p
  where p.availability in ('available', 'coming_soon')
$$;
revoke all on function public.plans_public() from public, anon, authenticated, service_role;
grant execute on function public.plans_public() to anon, authenticated;


-- ----------------------------------------------------------------------------
-- Switching the counts on needs the key (every writer; switching off always passes)
-- ----------------------------------------------------------------------------
create or replace function app.org_message_settings_email_tracking_key() returns trigger
language plpgsql security definer
set search_path = ''
as $$
declare
  v_on boolean;
begin
  -- outsiders are left to the table's policies (RLS refuses them; nothing is told)
  if auth.uid() is not null and not app.is_admin(new.organization_id) then
    return new;
  end if;
  if tg_op = 'INSERT' then
    v_on := new.email_tracking;
  else
    v_on := new.email_tracking and not old.email_tracking;
  end if;
  if v_on and not coalesce(app.org_has_feature(new.organization_id, 'email_tracking'), false) then
    raise exception 'email open counts are not in the plan' using errcode = 'P0001', hint = 'feature:email_tracking';
  end if;
  return new;
end;
$$;
revoke all on function app.org_message_settings_email_tracking_key() from public, anon, authenticated, service_role;

create or replace trigger org_message_settings_email_tracking_key
  before insert or update of email_tracking on public.org_message_settings
  for each row execute function app.org_message_settings_email_tracking_key();

-- ----------------------------------------------------------------------------
-- app.email_tracking_mint: 021555's body plus the plan key (nothing minted without it)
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
begin
  select j.id, j.organization_id, j.kind, j.status, j.lease_id, j.locked_until, j.payload into v_job
    from app.jobs j where j.id = p_job;
  if v_job.id is null or v_job.kind <> 'message.send' or v_job.status <> 'running' or p_lease is null
     or v_job.lease_id is distinct from p_lease or v_job.locked_until <= now()
     or not app.email_tracking_card_job(v_job.payload) then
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

-- ----------------------------------------------------------------------------
-- public.email_track: 021555's body plus the plan key (nothing counted without it; the answer is unchanged)
-- ----------------------------------------------------------------------------
create or replace function public.email_track(p_token text, p_kind text, p_ip_hash text default null) returns jsonb
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_tok app.email_tracking_tokens;
  v_hits integer;
  v_bucket integer;
  v_on boolean;
  v_old boolean;
begin
  if p_kind is null or p_kind not in ('open', 'click') or coalesce(p_token, '') !~ '^[0-9a-f]{64}$' then
    return jsonb_build_object('status', 'not_found');
  end if;
  select * into v_tok from app.email_tracking_tokens t
   where t.token_sha256 = encode(sha256(convert_to(p_token, 'UTF8')), 'hex') and t.kind = p_kind
   for update;
  v_old := v_tok.created_at <= now() - interval '180 days';
  if v_tok.token_sha256 is null
     or (p_kind = 'open' and v_old)
     or not exists (select 1 from public.organizations o where o.id = v_tok.organization_id and o.deleted_at is null)
     or (p_kind = 'click' and app.qr_external_off(v_tok.organization_id)) then
    return jsonb_build_object('status', 'not_found');
  end if;
  -- the limits, after the lookup: 60 a token, then 300 a sender, in 10 minutes
  update app.email_tracking_tokens t
     set window_start = case when t.window_start > now() - interval '10 minutes' then t.window_start else now() end,
         window_hits = case when t.window_start > now() - interval '10 minutes' then t.window_hits + 1 else 1 end
   where t.token_sha256 = v_tok.token_sha256
  returning t.window_hits into v_hits;
  if v_hits > 60 then
    return jsonb_build_object('rate_limited', true);
  end if;
  if p_ip_hash is not null and p_ip_hash ~ '^[0-9a-f]{64}$' then
    -- review L2: the sender is re-scoped per business, so one business's pixels never spend another's budget
    v_bucket := ((hashtextextended('email-track:' || v_tok.organization_id::text || ':' || p_ip_hash, 0) % 4096) + 4096) % 4096;
    insert into app.email_tracking_counts as c (bucket, window_start, hits) values (v_bucket, now(), 1)
    on conflict (bucket) do update
      set window_start = case when c.window_start > now() - interval '10 minutes' then c.window_start else now() end,
          hits = case when c.window_start > now() - interval '10 minutes' then c.hits + 1 else 1 end
    returning c.hits into v_hits;
    if v_hits > 300 then
      return jsonb_build_object('rate_limited', true);
    end if;
  end if;
  -- counted only while the business keeps the switch on (turning it off stops the counting of emails already sent) and its
  -- plan holds the key `email_tracking` (owner (810) ב), and never for an email older than 180 days (its click still goes to
  -- the stored target, review L4)
  select s.email_tracking into v_on from public.org_message_settings s where s.organization_id = v_tok.organization_id;
  if coalesce(v_on, false) and not v_old and coalesce(app.org_has_feature(v_tok.organization_id, 'email_tracking'), false) then
    insert into app.email_tracking_stats as s (job_id, organization_id, lead_id, contact_id, email_at,
                                               opens, first_open_at, last_open_at, clicks, first_click_at, last_click_at)
    values (v_tok.job_id, v_tok.organization_id, v_tok.lead_id, v_tok.contact_id, v_tok.created_at,
            case when p_kind = 'open' then 1 else 0 end, case when p_kind = 'open' then now() end, case when p_kind = 'open' then now() end,
            case when p_kind = 'click' then 1 else 0 end, case when p_kind = 'click' then now() end, case when p_kind = 'click' then now() end)
    on conflict (job_id) do update
      set opens = s.opens + case when p_kind = 'open' then 1 else 0 end,
          first_open_at = case when p_kind = 'open' then coalesce(s.first_open_at, now()) else s.first_open_at end,
          last_open_at = case when p_kind = 'open' then now() else s.last_open_at end,
          clicks = s.clicks + case when p_kind = 'click' then 1 else 0 end,
          first_click_at = case when p_kind = 'click' then coalesce(s.first_click_at, now()) else s.first_click_at end,
          last_click_at = case when p_kind = 'click' then now() else s.last_click_at end;
  end if;
  if p_kind = 'click' then
    return jsonb_build_object('status', 'ok', 'url', v_tok.target_url);
  end if;
  return jsonb_build_object('status', 'ok');
end;
$$;
revoke all on function public.email_track(text, text, text) from public, anon, authenticated;
grant execute on function public.email_track(text, text, text) to service_role;
