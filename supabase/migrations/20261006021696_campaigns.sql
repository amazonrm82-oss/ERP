-- =============================================================================
-- CMP-01 / MSG-08: campaigns (a marketing message to a segment, with a count after consent, a cost estimate and an approval)
-- =============================================================================
-- Owner's answer (905) א of 26 December 2026: campaigns go through the EXISTING send queue (OPS-04), marketing only with a
-- recorded consent, with a cost estimate (wallet / caps) and an owner's or admin's approval before anything is sent; the
-- rates stay 60/30/20 a minute; WhatsApp only with templates Meta approved. (902) ב: a plan key `campaigns`, OFF in every plan
-- and in app.plan_key_defaults() until the owner assigns it (PLAN_VALUES / PLAN_KEY_FALLBACK, src/lib/plan-keys.ts), listed
-- by public.plans_public after 'segments' (a built capability of PLAN_CAPABILITIES; test 344's pin).
--
-- This file is CMP-01 (the campaign, its recipients, the estimate, the approval and the cancel). The sending is CMP-02 (the
-- next file), WhatsApp WA-07, the report CMP-03.
--
-- * public.campaigns: a name, a channel (email | sms | whatsapp, fixed by the template shape), a SEG-01 segment (dynamic or
--   static; a filtered list is saved as a dynamic segment first, lead's choice), a template (a MSG-02 template of type
--   'marketing' and of the campaign's channel, with no system mark; for WhatsApp an approved WA-04 Cloud template of category
--   marketing, with no system mark, and one field key per template variable from WA's closed list), a send time (null = as
--   soon as approved) and the days a won deal is attributed to it (CMP-03). Status draft -> approved -> sending -> done, or
--   cancelled; only the server moves it. Readers: owners, admins and managers (app.campaigns_readable); writers of a draft:
--   owners, admins and managers of a writable business (app.campaigns_writable, SEG-01's rule; lead's choice); approval and
--   cancel: owners and admins only. Audited. The plan key gates adding and changing a draft (the person's trigger), never
--   reading or cancelling.
-- * public.campaign_recipients: one row per lead or contact the campaign is for, written only by the definers here and by
--   the sweep (CMP-02); clients read them with the campaign. The list is worked out by the app with the preparing person's
--   own session (a dynamic segment's filter is the app's, as SEG-01), and every id is judged again here: a live record of the
--   segment's type in the business that the caller reads (app.can_read_record and the PRM-03 view scope), and for a static
--   segment a member of it. At most 10,000 a campaign (as a static segment). A new preparation marks the old pending rows
--   'removed' (never a delete). Any change of the channel, segment, template or fields of a draft drops the preparation.
-- * public.campaign_estimate: before the approval, the count after consent and blocklist filtering (an address, then
--   app.consent_suppressed false and app.consent_granted true, both fail closed, the rule the queue applies at send time:
--   CNS-06/CNS-07) and the cost: SMS segments against the prepaid balance (SMS-06), the WhatsApp marketing price against the
--   wallet (WA-06), email against what is left of the month's marketing cap (MSG-05). Counts and amounts only.
-- * public.campaign_approve: an owner or admin of a writable business with the key; the preparation must exist, the
--   template must be sendable now, and the count of eligible recipients must not be above the count the approver saw
--   (hint campaign:estimate_changed), and above 0 (campaign:no_recipients). The estimate is kept on the row.
-- * public.campaign_cancel: owners and admins, also in a business that cannot write (cancelling sends nothing): pending
--   recipients end 'cancelled', waiting jobs are refused (CMP-02).
-- No statement starts with drop, no row is deleted; every statement is safe to run twice.

-- ----------------------------------------------------------------------------
-- The plan key (902) ב: off in every plan until the owner assigns it
-- ----------------------------------------------------------------------------
with delta as (
  select e.key, e.value as v
    from jsonb_each($delta$
{
  "personal": { "limits": {}, "features": { "campaigns": false } },
  "basic": { "limits": {}, "features": { "campaigns": false } },
  "pro": { "limits": {}, "features": { "campaigns": false } },
  "business": { "limits": {}, "features": { "campaigns": false } }
}
$delta$::jsonb) e
)
update public.plans p
   set limits = p.limits || (d.v -> 'limits'),
       features = p.features || (d.v -> 'features')
  from delta d
 where p.key = d.key
   and (p.limits, p.features) is distinct from (p.limits || (d.v -> 'limits'), p.features || (d.v -> 'features'));

-- Any other plan (the hidden free plan, a plan added in the admin panel) gets the key off; a plan's own value is kept.
update public.plans p
   set features = jsonb_build_object('campaigns', false) || coalesce(p.features, '{}'::jsonb)
 where not (coalesce(p.features, '{}'::jsonb) ? 'campaigns');

-- app.plan_key_defaults: 021691's body (the latest) plus "campaigns": false
CREATE OR REPLACE FUNCTION app.plan_key_defaults()
 RETURNS jsonb
 LANGUAGE sql
 IMMUTABLE
 SET search_path TO ''
AS $function$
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
    "email_tracking": false,
    "accountant_access": false,
    "expenses": false,
    "customer_prices": false,
    "bulk_price_update": false,
    "coupons": false,
    "stage_checklists": false,
    "call_scripts": false,
    "forecast_categories": false,
    "hebrew_dates": false,
    "nps_surveys": false,
    "referral_links": false,
    "quote_alternatives": false,
    "order_delivery": false,
    "commissions": false,
    "projects": false,
    "time_tracking": false,
    "tickets": false,
    "knowledge_base": false,
    "campaigns": false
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
$function$;
revoke all on function app.plan_key_defaults() from public, anon, authenticated;

-- public.plans_public: 021691's body (the latest) plus 'campaigns' in the closed landing list after 'segments'
-- (built, non-core, PLAN_CAPABILITIES; test 344's pin)
CREATE OR REPLACE FUNCTION public.plans_public()
 RETURNS jsonb
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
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
              'products', 'discounts', 'customer_prices', 'bulk_price_update', 'coupons', 'quotes', 'quote_reminders', 'documents', 'payments', 'collection', 'balances',
              'booking_page', 'booking_team_pages', 'business_card', 'public_page', 'prefill_links', 'qr_codes', 'site_widget', 'money_waiting',
              'daily_digest',
              'instant_reply', 'goals', 'campaign_costs', 'punch_cards', 'recurring_billing', 'recurring_auto_charge', 'segments', 'campaigns', 'auto_reassign', 'lead_distribution', 'meta_leads', 'email_inbound', 'email_tracking', 'meeting_reminders', 'signatures', 'sms', 'review_requests', 'hebrew_dates', 'nps_surveys', 'referral_links', 'orders', 'projects', 'time_tracking', 'webhook_intake', 'api_access',
              'lead_distribution', 'meta_leads', 'email_inbound', 'email_tracking', 'meeting_reminders', 'signatures', 'sms', 'review_requests', 'hebrew_dates', 'nps_surveys', 'referral_links', 'orders', 'projects', 'time_tracking', 'webhook_intake', 'api_access',
              'custom_reports', 'dashboards',
              'goals_per_rep', 'custom_roles', 'record_sharing', 'accountant_access', 'expenses', 'commissions', 'tickets', 'knowledge_base', 'granular_permissions', 'validation_rules', 'computed_fields', 'approvals', 'branches', 'automation_flows', 'view_seats', 'remove_built_with'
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
$function$;
revoke all on function public.plans_public() from public, anon, authenticated, service_role;
grant execute on function public.plans_public() to anon, authenticated;

-- ----------------------------------------------------------------------------
-- Who reads and who writes
-- ----------------------------------------------------------------------------
-- readers: owners, admins and managers (a plain membership role; a support session has none)
create or replace function app.campaigns_readable(p_org uuid) returns boolean
language sql stable security definer
set search_path = ''
as $$
  select coalesce(app.membership_role(p_org)::text in ('owner', 'admin', 'manager'), false)
$$;
revoke all on function app.campaigns_readable(uuid) from public, anon;
grant execute on function app.campaigns_readable(uuid) to authenticated, service_role;

-- writers of a draft: owners, admins and managers of a writable business (SEG-01's rule)
create or replace function app.campaigns_writable(p_org uuid) returns boolean
language sql stable security definer
set search_path = ''
as $$
  select app.can_write(p_org)
     and (app.is_admin(p_org) or coalesce(app.membership_role(p_org)::text = 'manager', false))
$$;
revoke all on function app.campaigns_writable(uuid) from public, anon;
grant execute on function app.campaigns_writable(uuid) to authenticated, service_role;

-- WA's closed field list (= WHATSAPP_AUTOMATION_FIELDS) minus deal_name (a campaign has no deal)
create or replace function app.campaign_whatsapp_field_keys() returns text[]
language sql immutable
set search_path = ''
as $$
  select array['first_name', 'full_name', 'business_name', 'business_phone', 'owner_name', 'today']::text[]
$$;
revoke all on function app.campaign_whatsapp_field_keys() from public, anon, authenticated, service_role;

-- ----------------------------------------------------------------------------
-- Campaigns
-- ----------------------------------------------------------------------------
create table if not exists public.campaigns (
  id                     uuid primary key default gen_random_uuid(),
  organization_id        uuid not null references public.organizations (id) on delete cascade,
  name                   text not null check (char_length(name) between 1 and 120 and name = btrim(name)),
  channel                text not null check (channel in ('email', 'sms', 'whatsapp')),
  segment_id             uuid,
  message_template_id    uuid,
  whatsapp_template_id   uuid,
  whatsapp_fields        text[],
  scheduled_at           timestamptz,
  attribution_days       integer not null default 30 check (attribution_days between 1 and 365),
  status                 text not null default 'draft' check (status in ('draft', 'approved', 'sending', 'done', 'cancelled')),
  recipients_prepared_at timestamptz,
  recipients_prepared_by uuid references auth.users (id) on delete set null,
  recipient_count        integer not null default 0 check (recipient_count between 0 and 10000),
  estimate               jsonb,
  approved_by            uuid references auth.users (id) on delete set null,
  approved_at            timestamptz,
  started_at             timestamptz,
  finished_at            timestamptz,
  cancelled_by           uuid references auth.users (id) on delete set null,
  cancelled_at           timestamptz,
  last_batch_at          timestamptz,
  created_by             uuid default auth.uid() references auth.users (id) on delete set null,
  updated_by             uuid references auth.users (id) on delete set null,
  created_at             timestamptz not null default now(),
  updated_at             timestamptz not null default now(),
  unique (organization_id, id),
  constraint campaigns_segment_fk foreign key (organization_id, segment_id)
    references public.segments (organization_id, id) on delete set null (segment_id),
  constraint campaigns_message_template_fk foreign key (organization_id, message_template_id)
    references public.message_templates (organization_id, id) on delete set null (message_template_id),
  constraint campaigns_whatsapp_template_fk foreign key (organization_id, whatsapp_template_id)
    references public.whatsapp_cloud_templates (organization_id, id) on delete set null (whatsapp_template_id),
  constraint campaigns_template_shape check (
    (channel = 'whatsapp' and message_template_id is null)
    or (channel <> 'whatsapp' and whatsapp_template_id is null and whatsapp_fields is null)),
  constraint campaigns_fields_shape check (
    whatsapp_fields is null
    or (cardinality(whatsapp_fields) between 1 and 3
        and whatsapp_fields <@ array['first_name', 'full_name', 'business_name', 'business_phone', 'owner_name', 'today']::text[])),
  constraint campaigns_status_shape check (
    (status = 'draft' or (approved_at is not null))
    and ((status = 'cancelled') = (cancelled_at is not null))),
  constraint campaigns_estimate_shape check (estimate is null or jsonb_typeof(estimate) = 'object')
);
create index if not exists campaigns_org_idx on public.campaigns (organization_id, created_at desc);
create index if not exists campaigns_segment_idx on public.campaigns (organization_id, segment_id);
create index if not exists campaigns_message_template_idx on public.campaigns (organization_id, message_template_id);
create index if not exists campaigns_whatsapp_template_idx on public.campaigns (organization_id, whatsapp_template_id);
create index if not exists campaigns_active_idx on public.campaigns (status, last_batch_at) where status in ('approved', 'sending');

comment on table public.campaigns is
  'CMP-01 / MSG-08: a marketing message to a segment through the send queue, approved by an owner or admin; plan key campaigns';

alter table public.campaigns enable row level security;
revoke all on public.campaigns from anon, authenticated;
grant select, delete on public.campaigns to authenticated;
grant insert (organization_id, name, channel, segment_id, message_template_id, whatsapp_template_id, whatsapp_fields,
              scheduled_at, attribution_days) on public.campaigns to authenticated;
grant update (name, channel, segment_id, message_template_id, whatsapp_template_id, whatsapp_fields, scheduled_at,
              attribution_days) on public.campaigns to authenticated;

do $$
begin
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'campaigns' and policyname = 'campaigns_select') then
    create policy campaigns_select on public.campaigns for select to authenticated
      using (app.campaigns_readable(organization_id));
  end if;
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'campaigns' and policyname = 'campaigns_insert') then
    create policy campaigns_insert on public.campaigns for insert to authenticated
      with check (app.campaigns_writable(organization_id) and status = 'draft');
  end if;
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'campaigns' and policyname = 'campaigns_update') then
    -- a draft only: an approved, sending, finished or cancelled campaign is changed by nobody but the server
    create policy campaigns_update on public.campaigns for update to authenticated
      using (app.campaigns_writable(organization_id) and status = 'draft')
      with check (app.campaigns_writable(organization_id) and status = 'draft');
  end if;
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'campaigns' and policyname = 'campaigns_delete') then
    create policy campaigns_delete on public.campaigns for delete to authenticated
      using (app.campaigns_writable(organization_id) and status = 'draft');
  end if;
end;
$$;

create or replace trigger campaigns_touch before insert or update on public.campaigns
  for each row execute function app.touch_row();
create or replace trigger campaigns_audit after insert or update or delete on public.campaigns
  for each row execute function app.audit_row();

-- The template rule (null = fine), read by the person's trigger, the approval and the sweep. p_strict: also judged as it
-- would be sent now (the MSG-02 send rule; WhatsApp: approved by Meta, one field key per variable)
create or replace function app.campaign_template_problem(p_org uuid, p_channel text, p_message_template uuid,
                                                         p_whatsapp_template uuid, p_fields text[], p_strict boolean)
returns text
language plpgsql stable security definer
set search_path = ''
as $$
declare
  v_tpl public.message_templates;
  v_wa public.whatsapp_cloud_templates;
begin
  if p_channel in ('email', 'sms') then
    if p_message_template is null then
      return 'no_template';
    end if;
    select * into v_tpl from public.message_templates t where t.organization_id = p_org and t.id = p_message_template;
    if v_tpl.id is null then
      return 'no_template';
    end if;
    if v_tpl.channel <> p_channel or v_tpl.message_type <> 'marketing' or v_tpl.notice_kind is not null then
      return 'template_kind';
    end if;
    if p_strict then
      if not v_tpl.is_active then
        return 'inactive';
      end if;
      return app.message_template_sendable(p_org, v_tpl.id);
    end if;
    return null;
  elsif p_channel = 'whatsapp' then
    if p_whatsapp_template is null then
      return 'no_template';
    end if;
    select * into v_wa from public.whatsapp_cloud_templates t where t.organization_id = p_org and t.id = p_whatsapp_template;
    if v_wa.id is null then
      return 'no_template';
    end if;
    if v_wa.category <> 'marketing' or v_wa.punch_card_kind is not null or v_wa.automatic_kind is not null
       or v_wa.meeting_link_button then
      return 'template_kind';
    end if;
    if p_strict then
      if v_wa.status <> 'approved' then
        return 'template_not_approved';
      end if;
      if coalesce(cardinality(p_fields), 0) <> v_wa.variables then
        return 'template_fields';
      end if;
      if app.whatsapp_marketing_envelope_problem(v_wa.body) is not null then
        return 'marketing_envelope';
      end if;
    end if;
    return null;
  end if;
  return 'channel';
end;
$$;
revoke all on function app.campaign_template_problem(uuid, text, uuid, uuid, text[], boolean) from public, anon, authenticated, service_role;
-- the person's (invoker) trigger reads it: it answers a code for the caller's own business only
grant execute on function app.campaign_template_problem(uuid, text, uuid, uuid, text[], boolean) to authenticated;

-- A person's write of a draft (invoker: current_user tells a browser write from a definer's)
create or replace function app.campaigns_person_check() returns trigger
language plpgsql
set search_path = ''
as $$
declare
  v_problem text;
begin
  if current_user <> 'authenticated' then
    return new;
  end if;
  -- an outsider is refused by RLS right after (plain 42501)
  if not app.campaigns_writable(new.organization_id) then
    return new;
  end if;
  if not coalesce(app.org_has_feature(new.organization_id, 'campaigns'), false) then
    raise exception 'campaigns are not in the plan' using errcode = 'P0001', hint = 'feature:campaigns';
  end if;
  if tg_op = 'INSERT' then
    new.status := 'draft';
    new.recipients_prepared_at := null;
    new.recipients_prepared_by := null;
    new.recipient_count := 0;
    new.estimate := null;
  end if;
  if new.scheduled_at is not null and (tg_op = 'INSERT' or new.scheduled_at is distinct from old.scheduled_at)
     and (new.scheduled_at < now() - interval '5 minutes' or new.scheduled_at > now() + interval '366 days') then
    raise exception 'the send time is in the past or too far ahead' using errcode = 'P0001', hint = 'campaign:scheduled_at';
  end if;
  if tg_op = 'INSERT' or new.channel is distinct from old.channel
     or new.message_template_id is distinct from old.message_template_id
     or new.whatsapp_template_id is distinct from old.whatsapp_template_id
     or new.whatsapp_fields is distinct from old.whatsapp_fields then
    -- a template may be picked later; a picked one must fit the channel and be a marketing template of the business
    if new.message_template_id is not null or new.whatsapp_template_id is not null then
      v_problem := app.campaign_template_problem(new.organization_id, new.channel, new.message_template_id,
                                                 new.whatsapp_template_id, new.whatsapp_fields, false);
      if v_problem is not null then
        raise exception 'the template does not fit the campaign' using errcode = 'P0001', hint = 'campaign:template';
      end if;
    end if;
  end if;
  -- a change of who or what is sent drops the preparation (and its estimate)
  if tg_op = 'UPDATE' and (new.channel is distinct from old.channel or new.segment_id is distinct from old.segment_id
                           or new.message_template_id is distinct from old.message_template_id
                           or new.whatsapp_template_id is distinct from old.whatsapp_template_id
                           or new.whatsapp_fields is distinct from old.whatsapp_fields) then
    new.recipients_prepared_at := null;
    new.recipient_count := 0;
    new.estimate := null;
  end if;
  return new;
end;
$$;
revoke all on function app.campaigns_person_check() from public, anon, authenticated;

create or replace trigger campaigns_person_check before insert or update on public.campaigns
  for each row execute function app.campaigns_person_check();

-- ----------------------------------------------------------------------------
-- Recipients
-- ----------------------------------------------------------------------------
create table if not exists public.campaign_recipients (
  id              uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations (id) on delete cascade,
  campaign_id     uuid not null,
  lead_id         uuid,
  contact_id      uuid,
  status          text not null default 'pending' check (status in ('pending', 'queued', 'skipped', 'removed', 'cancelled')),
  skip_reason     text check (skip_reason is null or skip_reason ~ '^[a-z_]{1,40}$'),
  job_id          uuid,
  queued_at       timestamptz,
  created_at      timestamptz not null default now(),
  unique (organization_id, id),
  constraint campaign_recipients_one_record check (num_nonnulls(lead_id, contact_id) = 1),
  constraint campaign_recipients_queued_shape check ((status = 'queued') = (job_id is not null and queued_at is not null)),
  constraint campaign_recipients_campaign_fk foreign key (organization_id, campaign_id)
    references public.campaigns (organization_id, id) on delete cascade,
  constraint campaign_recipients_lead_fk foreign key (organization_id, lead_id)
    references public.leads (organization_id, id) on delete cascade,
  constraint campaign_recipients_contact_fk foreign key (organization_id, contact_id)
    references public.contacts (organization_id, id) on delete cascade
);
create unique index if not exists campaign_recipients_lead_once on public.campaign_recipients (campaign_id, lead_id) where lead_id is not null;
create unique index if not exists campaign_recipients_contact_once on public.campaign_recipients (campaign_id, contact_id) where contact_id is not null;
create index if not exists campaign_recipients_campaign_idx on public.campaign_recipients (organization_id, campaign_id);
create index if not exists campaign_recipients_lead_idx on public.campaign_recipients (organization_id, lead_id) where lead_id is not null;
create index if not exists campaign_recipients_contact_idx on public.campaign_recipients (organization_id, contact_id) where contact_id is not null;
create index if not exists campaign_recipients_pending_idx on public.campaign_recipients (campaign_id, id) where status = 'pending';
create unique index if not exists campaign_recipients_job_idx on public.campaign_recipients (job_id) where job_id is not null;

comment on table public.campaign_recipients is
  'CMP-01: the leads or contacts a campaign is for (ids and codes only); written by the campaign definers and the sweep';

alter table public.campaign_recipients enable row level security;
revoke all on public.campaign_recipients from anon, authenticated;
grant select on public.campaign_recipients to authenticated;

do $$
begin
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'campaign_recipients' and policyname = 'campaign_recipients_select') then
    create policy campaign_recipients_select on public.campaign_recipients for select to authenticated
      using (app.campaigns_readable(organization_id));
  end if;
end;
$$;

-- ----------------------------------------------------------------------------
-- Preparing the recipients (the app sends the ids it found with the person's own session, at most 1,000 a call)
-- ----------------------------------------------------------------------------
create or replace function public.campaign_set_recipients(p_org uuid, p_campaign uuid, p_ids uuid[], p_first boolean,
                                                          p_last boolean)
returns jsonb
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_c public.campaigns;
  v_segment public.segments;
  v_added integer := 0;
  v_total integer;
begin
  if p_org is null or p_campaign is null or not app.campaigns_writable(p_org) then
    raise exception 'not permitted' using errcode = '42501';
  end if;
  if not coalesce(app.org_has_feature(p_org, 'campaigns'), false) then
    raise exception 'campaigns are not in the plan' using errcode = 'P0001', hint = 'feature:campaigns';
  end if;
  if coalesce(cardinality(p_ids), 0) > 1000 then
    raise exception 'at most 1,000 at a time' using errcode = '22023', hint = 'campaign:too_many';
  end if;
  select * into v_c from public.campaigns c where c.organization_id = p_org and c.id = p_campaign for update;
  if v_c.id is null then
    raise exception 'campaign not found' using errcode = 'P0001', hint = 'campaign:not_found';
  end if;
  if v_c.status <> 'draft' then
    raise exception 'the campaign is not a draft' using errcode = 'P0001', hint = 'campaign:not_draft';
  end if;
  select * into v_segment from public.segments s where s.organization_id = p_org and s.id = v_c.segment_id;
  if v_segment.id is null then
    raise exception 'the campaign has no segment' using errcode = 'P0001', hint = 'campaign:no_segment';
  end if;

  if p_first then
    update public.campaign_recipients r set status = 'removed', skip_reason = null
     where r.organization_id = p_org and r.campaign_id = p_campaign and r.status = 'pending';
    update public.campaigns c set recipients_prepared_at = null, recipient_count = 0, estimate = null
     where c.id = p_campaign;
  end if;

  -- each id judged again: a live record of the segment's type in this business that the caller reads, and for a static
  -- segment one of its members
  if v_segment.object_type = 'lead' then
    with picked as (
      select distinct l.id
        from unnest(coalesce(p_ids, '{}'::uuid[])) x(id)
        join public.leads l on l.organization_id = p_org and l.id = x.id and l.deleted_at is null
       where app.can_read_record(p_org, l.owner_id, l.team_id)
         and app.my_record_scope_ok(p_org, 'lead', 'view', l.owner_id, l.team_id, l.created_by, null)
         and (v_segment.kind = 'dynamic'
              or exists (select 1 from public.segment_members m
                          where m.organization_id = p_org and m.segment_id = v_segment.id and m.lead_id = l.id))
    ), ins as (
      insert into public.campaign_recipients (organization_id, campaign_id, lead_id)
      select p_org, p_campaign, p.id from picked p
      on conflict (campaign_id, lead_id) where lead_id is not null
        do update set status = 'pending', skip_reason = null
          where public.campaign_recipients.status in ('removed', 'pending')
      returning 1
    )
    select count(*)::integer into v_added from ins;
  else
    with picked as (
      select distinct c.id
        from unnest(coalesce(p_ids, '{}'::uuid[])) x(id)
        join public.contacts c on c.organization_id = p_org and c.id = x.id and c.deleted_at is null
       where app.can_read_record(p_org, c.owner_id, c.team_id)
         and app.my_record_scope_ok(p_org, 'contact', 'view', c.owner_id, c.team_id, c.created_by, null)
         and (v_segment.kind = 'dynamic'
              or exists (select 1 from public.segment_members m
                          where m.organization_id = p_org and m.segment_id = v_segment.id and m.contact_id = c.id))
    ), ins as (
      insert into public.campaign_recipients (organization_id, campaign_id, contact_id)
      select p_org, p_campaign, p.id from picked p
      on conflict (campaign_id, contact_id) where contact_id is not null
        do update set status = 'pending', skip_reason = null
          where public.campaign_recipients.status in ('removed', 'pending')
      returning 1
    )
    select count(*)::integer into v_added from ins;
  end if;

  select count(*)::integer into v_total from public.campaign_recipients r
   where r.organization_id = p_org and r.campaign_id = p_campaign and r.status = 'pending';
  if v_total > 10000 then
    raise exception 'at most 10,000 recipients' using errcode = 'P0001', hint = 'campaign:too_many_recipients';
  end if;
  if p_last then
    update public.campaigns c
       set recipients_prepared_at = now(), recipients_prepared_by = auth.uid(), recipient_count = v_total, estimate = null
     where c.id = p_campaign;
  end if;
  return jsonb_build_object('added', v_added, 'total', v_total);
end;
$$;
revoke all on function public.campaign_set_recipients(uuid, uuid, uuid[], boolean, boolean) from public, anon;
grant execute on function public.campaign_set_recipients(uuid, uuid, uuid[], boolean, boolean) to authenticated;

-- ----------------------------------------------------------------------------
-- The estimate (counts and amounts only)
-- ----------------------------------------------------------------------------
-- one recipient's address on the campaign's channel, and whether a marketing message may go to it now (the queue's rule:
-- no opt-out and a recorded grant, business-wide by the address; cannot check = no)
create or replace function app.campaign_recipient_address(p_org uuid, p_channel text, p_lead uuid, p_contact uuid)
returns text
language sql stable security definer
set search_path = ''
as $$
  select nullif(btrim(case when p_channel = 'email' then r.email else r.phone end), '')
    from (select l.email, l.phone from public.leads l
           where p_lead is not null and l.organization_id = p_org and l.id = p_lead and l.deleted_at is null
          union all
          select c.email, c.phone from public.contacts c
           where p_contact is not null and c.organization_id = p_org and c.id = p_contact and c.deleted_at is null) r
   limit 1
$$;
revoke all on function app.campaign_recipient_address(uuid, text, uuid, uuid) from public, anon, authenticated, service_role;

create or replace function app.campaign_consent_ok(p_org uuid, p_channel text, p_address text) returns boolean
language sql stable security definer
set search_path = ''
as $$
  select p_address is not null
     and app.consent_suppressed(p_org, p_channel, p_address) is false
     and app.consent_granted(p_org, p_channel, p_address) is true
$$;
revoke all on function app.campaign_consent_ok(uuid, text, text) from public, anon, authenticated, service_role;

create or replace function app.campaign_estimate_of(p_org uuid, p_campaign uuid) returns jsonb
language plpgsql stable security definer
set search_path = ''
as $$
declare
  v_c public.campaigns;
  v_recipients integer := 0;
  v_eligible integer := 0;
  v_no_address integer := 0;
  v_no_consent integer := 0;
  v_address text;
  r record;
  v_cost jsonb := '{}'::jsonb;
  v_body text;
  v_segments integer;
  v_balance numeric;
  v_loaded boolean;
  v_price numeric;
  v_cap integer;
  v_used integer;
  v_zone text;
  v_today date;
begin
  select * into v_c from public.campaigns c where c.organization_id = p_org and c.id = p_campaign;
  if v_c.id is null then
    return null;
  end if;
  for r in select x.lead_id, x.contact_id from public.campaign_recipients x
            where x.organization_id = p_org and x.campaign_id = p_campaign and x.status = 'pending' loop
    v_recipients := v_recipients + 1;
    v_address := app.campaign_recipient_address(p_org, v_c.channel, r.lead_id, r.contact_id);
    if v_address is null then
      v_no_address := v_no_address + 1;
    elsif app.campaign_consent_ok(p_org, v_c.channel, v_address) then
      v_eligible := v_eligible + 1;
    else
      v_no_consent := v_no_consent + 1;
    end if;
  end loop;

  if v_c.channel = 'sms' then
    select t.body into v_body from public.message_templates t where t.organization_id = p_org and t.id = v_c.message_template_id;
    -- the marketing envelope added, the unsubscribe link counted at its length (about 45) and every other field at 12
    -- characters: an estimate; the composer charges the real count of each filled text
    v_body := app.sms_marketing_envelope(coalesce(v_body, ''));
    v_body := replace(v_body, '{קישור הסרה}', repeat('x', 45));
    v_body := regexp_replace(v_body, '[{][^{}]{1,40}[}]', repeat('x', 12), 'g');
    v_segments := greatest(app.sms_segments(v_body), 1);
    select b.balance, b.loaded_at is not null and b.cleared_at is null into v_balance, v_loaded
      from app.sms_balances b where b.organization_id = p_org;
    v_cost := jsonb_build_object('unit', 'sms_segments', 'per_message', v_segments, 'total', v_segments * v_eligible,
                                 'balance', case when coalesce(v_loaded, false) then v_balance end,
                                 'enough', coalesce(v_loaded, false) and v_balance >= v_segments * v_eligible);
  elsif v_c.channel = 'whatsapp' then
    select p.price_agorot into v_price from app.whatsapp_prices p where p.category = 'marketing';
    select b.balance_agorot, b.loaded_at is not null and b.cleared_at is null into v_balance, v_loaded
      from app.whatsapp_balances b where b.organization_id = p_org;
    v_cost := jsonb_build_object('unit', 'agorot', 'per_message', v_price,
                                 'total', case when v_price is not null then ceil(v_price * v_eligible) end,
                                 'balance', case when coalesce(v_loaded, false) then floor(v_balance) end,
                                 'enough', v_price is not null and coalesce(v_loaded, false) and v_balance >= v_price * v_eligible);
  else
    -- email: the month's marketing cap in force (the business's, or the plan's quota) less what was counted this month
    select app.intake_zone(o.timezone) into v_zone from public.organizations o where o.id = p_org;
    v_today := (now() at time zone coalesce(v_zone, 'Asia/Jerusalem'))::date;
    v_cap := least(app.message_business_cap(p_org, 'email'), app.message_plan_cap(p_org, 'email', 'month'));
    select coalesce(sum(u.marketing), 0)::integer into v_used from app.message_usage_days u
     where u.organization_id = p_org and u.channel = 'email'
       and u.day >= date_trunc('month', v_today)::date and u.day <= v_today;
    v_cost := jsonb_build_object('unit', 'emails', 'per_message', 1, 'total', v_eligible, 'cap', v_cap, 'used', v_used,
                                 'left', case when v_cap is not null then greatest(v_cap - v_used, 0) end,
                                 'day_cap', app.message_plan_cap(p_org, 'email', 'day'),
                                 'enough', v_cap is null or v_cap - v_used >= v_eligible);
  end if;
  return jsonb_build_object('recipients', v_recipients, 'eligible', v_eligible, 'no_address', v_no_address,
                            'no_consent', v_no_consent, 'channel', v_c.channel, 'cost', v_cost,
                            'paused', coalesce(app.customer_sending_paused(p_org), false), 'at', now());
end;
$$;
revoke all on function app.campaign_estimate_of(uuid, uuid) from public, anon, authenticated, service_role;

create or replace function public.campaign_estimate(p_org uuid, p_campaign uuid) returns jsonb
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_answer jsonb;
begin
  if p_org is null or p_campaign is null or not app.campaigns_readable(p_org) then
    raise exception 'not permitted' using errcode = '42501';
  end if;
  v_answer := app.campaign_estimate_of(p_org, p_campaign);
  if v_answer is null then
    raise exception 'campaign not found' using errcode = 'P0001', hint = 'campaign:not_found';
  end if;
  -- a prepared draft keeps its latest estimate, so the page shows it again (counts and amounts only)
  update public.campaigns c set estimate = v_answer
   where c.organization_id = p_org and c.id = p_campaign and c.status = 'draft' and c.recipients_prepared_at is not null;
  return v_answer;
end;
$$;
revoke all on function public.campaign_estimate(uuid, uuid) from public, anon;
grant execute on function public.campaign_estimate(uuid, uuid) to authenticated;

-- ----------------------------------------------------------------------------
-- The approval (owners and admins) and the cancel
-- ----------------------------------------------------------------------------
create or replace function public.campaign_approve(p_org uuid, p_campaign uuid, p_seen_eligible integer) returns jsonb
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_c public.campaigns;
  v_problem text;
  v_estimate jsonb;
begin
  if p_org is null or p_campaign is null or not app.is_admin(p_org) or not app.can_write(p_org) then
    raise exception 'not permitted' using errcode = '42501';
  end if;
  if not coalesce(app.org_has_feature(p_org, 'campaigns'), false) then
    raise exception 'campaigns are not in the plan' using errcode = 'P0001', hint = 'feature:campaigns';
  end if;
  select * into v_c from public.campaigns c where c.organization_id = p_org and c.id = p_campaign for update;
  if v_c.id is null then
    raise exception 'campaign not found' using errcode = 'P0001', hint = 'campaign:not_found';
  end if;
  if v_c.status <> 'draft' then
    raise exception 'the campaign is not a draft' using errcode = 'P0001', hint = 'campaign:not_draft';
  end if;
  if v_c.recipients_prepared_at is null then
    raise exception 'the recipients were not prepared' using errcode = 'P0001', hint = 'campaign:not_prepared';
  end if;
  if v_c.scheduled_at is not null and v_c.scheduled_at < now() - interval '5 minutes' then
    raise exception 'the send time passed' using errcode = 'P0001', hint = 'campaign:scheduled_at';
  end if;
  v_problem := app.campaign_template_problem(p_org, v_c.channel, v_c.message_template_id, v_c.whatsapp_template_id,
                                             v_c.whatsapp_fields, true);
  if v_problem is not null then
    raise exception 'the template cannot be sent' using errcode = 'P0001', hint = 'campaign:template', detail = v_problem;
  end if;
  v_estimate := app.campaign_estimate_of(p_org, p_campaign);
  if coalesce((v_estimate ->> 'eligible')::integer, 0) = 0 then
    raise exception 'no recipient may get the message' using errcode = 'P0001', hint = 'campaign:no_recipients';
  end if;
  if p_seen_eligible is null or (v_estimate ->> 'eligible')::integer > p_seen_eligible then
    raise exception 'the estimate changed' using errcode = 'P0001', hint = 'campaign:estimate_changed';
  end if;
  update public.campaigns c
     set status = 'approved', approved_by = auth.uid(), approved_at = now(), estimate = v_estimate
   where c.id = p_campaign;
  return v_estimate;
end;
$$;
revoke all on function public.campaign_approve(uuid, uuid, integer) from public, anon;
grant execute on function public.campaign_approve(uuid, uuid, integer) to authenticated;

-- cancelling sends nothing, so it works also in a business that cannot write
create or replace function public.campaign_cancel(p_org uuid, p_campaign uuid) returns jsonb
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_c public.campaigns;
  v_recipients integer;
  v_jobs integer := 0;
begin
  if p_org is null or p_campaign is null or not app.is_admin(p_org) then
    raise exception 'not permitted' using errcode = '42501';
  end if;
  select * into v_c from public.campaigns c where c.organization_id = p_org and c.id = p_campaign for update;
  if v_c.id is null then
    raise exception 'campaign not found' using errcode = 'P0001', hint = 'campaign:not_found';
  end if;
  if v_c.status not in ('approved', 'sending') then
    raise exception 'only an approved or sending campaign is cancelled' using errcode = 'P0001', hint = 'campaign:not_cancellable';
  end if;
  update public.campaigns c set status = 'cancelled', cancelled_by = auth.uid(), cancelled_at = now() where c.id = p_campaign;
  with x as (
    update public.campaign_recipients r set status = 'cancelled'
     where r.organization_id = p_org and r.campaign_id = p_campaign and r.status = 'pending'
    returning 1
  )
  select count(*)::integer into v_recipients from x;
  v_jobs := app.campaign_cancel_jobs(p_org, p_campaign);
  return jsonb_build_object('recipients', v_recipients, 'jobs', v_jobs);
end;
$$;
revoke all on function public.campaign_cancel(uuid, uuid) from public, anon;
grant execute on function public.campaign_cancel(uuid, uuid) to authenticated;

-- The waiting jobs of a cancelled campaign (CMP-02 makes them; until then there are none). A job a worker holds right now
-- is left alone: its send check refuses it (app.campaign_job_refusal)
create or replace function app.campaign_cancel_jobs(p_org uuid, p_campaign uuid) returns integer
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_count integer;
begin
  with taken as (
    select j.id from public.campaign_recipients r
      join app.jobs j on j.id = r.job_id
     where r.organization_id = p_org and r.campaign_id = p_campaign and r.status = 'queued'
       and j.organization_id = p_org and j.kind = 'message.send' and j.status in ('queued', 'failed')
     order by j.id
       for update of j skip locked
  ), cancelled as (
    update app.jobs j set status = 'refused', lease_id = null, locked_until = null, finished_at = now(),
                          last_error = 'refused:campaign_cancelled'
      from taken t
     where j.id = t.id
    returning 1
  )
  select count(*)::integer into v_count from cancelled;
  if v_count > 0 then
    insert into app.job_cancel_counts (organization_id, reason, pending)
    values (p_org, 'campaign_cancelled', v_count)
    on conflict (organization_id, reason) do update set pending = app.job_cancel_counts.pending + excluded.pending;
  end if;
  return v_count;
end;
$$;
revoke all on function app.campaign_cancel_jobs(uuid, uuid) from public, anon, authenticated, service_role;
