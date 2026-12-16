-- =============================================================================
-- CAP-14, EML-03, EML-04: inbound email, one path behind a provider layer (FAKE provider only)
-- =============================================================================
-- Owner, 26 November 2026, answer (524) ב: only the personal BCC address and reply capture (EML-03, EML-04), no mailbox
-- connection. CLAUDE.md hard rule 5, wave 3 use (2) (owner, 26 October 2026, approved): "one inbound webhook per provider,
-- refused before the database and without logging the body when the signature is not valid". The route
-- (src/features/inbound-email/webhook-server.ts, POST /api/email/inbound/<provider>) calls with the service role ONLY
-- public.email_inbound_rate_take() (first, its own short transaction) and public.email_inbound(); no table is read or
-- written directly. The real provider's inbound adapter (Resend) waits; only the fake exists (INBOUND_EMAIL_PROVIDER).
--
-- Three addresses on the deployment's inbound domain (INBOUND_EMAIL_DOMAIN, the app's; the database sees local parts only):
-- * leads-<32 hex>   CAP-14: one per business (owners/admins switch it on; a new address replaces the old one at once).
--                    An email to it makes or matches a lead through public.intake_submit with the business's own form of
--                    kind 'email' (made and locked by the server like 'whatsapp'; source "אימייל" of kind 'email', made
--                    once when missing; the usual distribution, notices and the leads-off contact path are intake's own).
--                    The sender is the Reply-To address when present, else From (lead's choice: a forwarded inquiry keeps
--                    its customer in Reply-To); the name is that address's display name; the message is subject + text.
--                    The email is also kept as an inbound message of the record (public.messages + public.email_messages),
--                    so the conversation inbox shows it.
-- * bcc-<32 hex>     EML-03: one per active non-viewer member per business. A message the person sent from any mail
--                    program with BCC to it is logged, only when its From equals the person's own sign-in address, as an
--                    `email` timeline entry by the person (it counts as contact like a logged email) on each live lead
--                    (not converted) or contact one of the To/Cc addresses belongs to (leads.email, contacts.email or a
--                    CON-01 further email), only on records the person may EDIT (app.email_bcc_edit_ok: the edit rule, a
--                    live REC-12 edit share, and the PRM-03 edit scope), at most 20, and only when the provider proved
--                    the From address (DMARC-aligned). Unmatched recipients make nothing.
-- * reply+<32 hex>   EML-04: a reply to one email the system sent. The token names an OPS-04 `message.send` job of channel
--                    email (only its SHA-256 is kept, app.email_reply_tokens), minted by public.email_reply_token_issue on
--                    the job's live lease (service_role; for the composer to put in Reply-To LATER: what outgoing emails
--                    carry today is unchanged, owner (8) ב). The reply is stored on the record of that job's message row
--                    (public.messages, channel email, outbound) as an inbound message with its text in
--                    public.email_messages; the conversation inbox's trigger on public.messages updates its state.
-- The plain local parts of the leads- and bcc- addresses are kept server-only (schema app, no grants; lead's choice: an
-- address must be shown again on its settings page, so a hash alone cannot serve; the protection is the rate limits, the plan
-- key and "a new address" which replaces the old one at once). Read only through definers for whoever may see each one.
--
-- Plan key `email_inbound` (new): off in the hidden free plan and in personal, on from basic up (as whatsapp_inbox); it gates
-- all three uses (lead's choice for CAP-14: one key for every inbound email). Without it nothing is taken in (`not_taken`).
-- Business: intake needs app.org_takes_leads; BCC and replies need app.org_writable.
--
-- Limits: public.email_inbound_rate_take takes 3,000 emails a minute in total and 120 per business, in its own short call
-- (app.email_inbound_counts); intake_submit keeps its 500 per form an hour. A provider message id is taken once per business,
-- provider and address (app.email_inbound_seen, inside the work, so a failed attempt can be tried again). Drops of a known
-- business are counted per business and UTC day (app.email_inbound_drop_days) and logged once a day in app.platform_log
-- ('email_inbound.dropped', counts only; pg_cron crm-email-inbound-drops).
--
-- public.email_messages: the subject (<= 255) and the plain text (<= 20,000 characters, HTML stripped by the app, never drawn
-- as HTML) of an inbound email, one row per public.messages row (composite FK cascade), on the same lead or contact
-- (composite FKs cascade: purge, erasure, retention); read by whoever reads the record (the rule of messages_select); NO client
-- writes; not audited. A conversion moves it to the contact (trigger leads_email_messages_convert) and a merge moves it with
-- the messages (app.merge_email_messages on the `merged` entry, 021494's shape). Attachments are NOT stored: only counted
-- (`attachment_count`).
--
-- Independent review of this file (16 December 2026):
-- * CAP-14 is approved (owner, 16 December 2026, answer (784) א: a new service-key use under hard rule 5's conditions; (785)
--   א: plan key email_inbound from basic up). The intake path stays behind ONE switch, app.email_lead_intake_on(), which
--   answers true; only a migration changes it. Were it false, an email to a leads- address would be dropped and counted
--   ('intake_closed'), no intake address could be switched on or renewed (hint email_intake:closed), and the screen would
--   show "בקרוב". Attachments are counted, never stored (storing them per ALLOWED_TYPES and the quota is a follow-up).
-- * The provider's authentication verdict (SPF / DKIM / DMARC) reaches this function as p_sender_aligned (true only for a
--   DMARC-aligned pass). BCC refuses an email that is not aligned ('unverified_sender', counted); a reply keeps it
--   (token-based) and stores public.email_messages.sender_verified; intake stores it too, and attaches the email to an
--   EXISTING lead or contact only when aligned (otherwise intake's own repeat path adds only its inquiry entry).
--   Alignment proves the From DOMAIN, not the mailbox: anyone who can send from that domain passes. p_sender_aligned must be
--   the provider's DMARC result for the same header From the payload carries as `from`, and is never assumed true (null =
--   false). For intake the sender counts as proven only when it is that From: no Reply-To, or a Reply-To equal to From;
--   anything else is unaligned, both for attaching and for sender_verified (delta review).
-- * An unproven intake email that intake matches to an existing record (its repeat path, status 'duplicate') is undone and
--   intake runs again with NO message, so that record gets only a bare inquiry entry and none of the sender's text.
-- * Reply tokens expire 180 days after created_at (judged in the routing). Seen message ids older than 30 days, expired
--   tokens and drop/unknown day counters older than 13 months are removed by the hand-pasted 021522
--   (app.email_inbound_purge_rows) through app.run_email_inbound_purge, which the nightly job crm-email-inbound-drops (01:02
--   UTC, app.run_email_inbound_nightly, after the drop log) calls; a no-op until pasted.
-- * Routing reads the envelope recipients only (the app), never the To/Cc headers.
-- * An email whose message row already exists (the same provider message id) answers duplicate and keeps nothing.
-- * BCC logs only on records the person may READ and EDIT (app.email_bcc_edit_ok: read rule or a live share under
--   record_sharing, the edit rule or a live edit share, and the PRM-03 view and edit scopes).
-- * Mail to an address nobody holds (unknown, switched off, renewed, an expired token) is counted once per UTC day for the
--   whole platform (app.email_inbound_unknown_days) and logged in app.platform_log ('email_inbound.unknown', counts only).
--
-- New check constraints are added NOT VALID here and validated in 021512 (RVW-136). No destructive statements, no row
-- removal, no escaped code points; every statement is safe to run twice.

-- ----------------------------------------------------------------------------
-- The plan key: off in free and personal, on from basic up
-- ----------------------------------------------------------------------------
-- read by tests/unit/plan-keys.test.ts
with delta as (
  select e.key, e.value as v
    from jsonb_each($delta$
{
  "personal": { "limits": {}, "features": { "email_inbound": false } },
  "basic": { "limits": {}, "features": { "email_inbound": true } },
  "pro": { "limits": {}, "features": { "email_inbound": true } },
  "business": { "limits": {}, "features": { "email_inbound": true } }
}
$delta$::jsonb) e
)
update public.plans p
   set limits = p.limits || (d.v -> 'limits'),
       features = p.features || (d.v -> 'features')
  from delta d
 where p.key = d.key
   and (p.limits, p.features) is distinct from (p.limits || (d.v -> 'limits'), p.features || (d.v -> 'features'));

update public.plans p set features = p.features || '{"email_inbound": false}'::jsonb
 where p.key = 'free' and p.features -> 'email_inbound' is distinct from 'false'::jsonb;

-- the value of a wave 2 key that a plan does not hold: the most restrictive (021490's body plus email_inbound)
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
    "email_inbound": false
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

-- ----------------------------------------------------------------------------
-- CAP-14's switch: on since the owner's approval (784) א. Only a migration changes this answer.
-- ----------------------------------------------------------------------------
create or replace function app.email_lead_intake_on() returns boolean
language sql stable
set search_path = ''
as $$
  select true
$$;
revoke all on function app.email_lead_intake_on() from public, anon, authenticated, service_role;

-- ----------------------------------------------------------------------------
-- The source "אימייל", found by kind, made again once when missing
-- ----------------------------------------------------------------------------
create or replace function app.email_lead_source(p_org uuid) returns uuid
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_source uuid;
begin
  if p_org is null then
    return null;
  end if;
  perform pg_advisory_xact_lock(hashtextextended('email_source:' || p_org::text, 0));
  select s.id into v_source from public.lead_sources s
   where s.organization_id = p_org
     and (s.kind = 'email' or btrim(s.name) = 'אימייל')
   order by s.is_active desc, (s.kind = 'email') desc, s.created_at
   limit 1;
  if v_source is null then
    insert into public.lead_sources (organization_id, name, kind)
    values (p_org, 'אימייל', 'email')
    returning id into v_source;
  end if;
  return v_source;
end;
$$;
revoke all on function app.email_lead_source(uuid) from public, anon, authenticated, service_role;

-- ----------------------------------------------------------------------------
-- The business's intake form of kind 'email' (made by the server only)
-- ----------------------------------------------------------------------------
do $$
begin
  if not exists (select 1 from pg_constraint where conrelid = 'public.forms'::regclass and conname = 'forms_kind_check'
                  and pg_get_constraintdef(oid) like '%''email''%') then
    alter table public.forms drop constraint if exists forms_kind_check;
    alter table public.forms add constraint forms_kind_check
      check (kind in ('form', 'webhook', 'card', 'widget', 'meta', 'page', 'whatsapp', 'email')) not valid;
  end if;
end;
$$;
create unique index if not exists forms_email_one on public.forms (organization_id) where kind = 'email';

-- app.guard_form: 021490's body plus the email branch (an email intake form is made only by app.email_intake_form)
create or replace function app.guard_form() returns trigger
language plpgsql security definer
set search_path = ''
as $$
declare
  v_limit numeric;
  v_count bigint;
begin
  if new.kind = 'card' then
    if coalesce(current_setting('app.card_form', true), '') <> 'on' then
      raise exception 'a card form is made with its card' using errcode = 'P0001', hint = 'form:card';
    end if;
    return new;
  end if;
  if new.kind = 'widget' then
    if coalesce(current_setting('app.widget_form', true), '') <> 'on' then
      raise exception 'a widget form is made with its widget' using errcode = 'P0001', hint = 'form:widget';
    end if;
    return new;
  end if;
  -- CAP-11 (021180): a Meta Lead Ads form is made and changed with its meta_lead_forms row
  if new.kind = 'meta' then
    if coalesce(current_setting('app.meta_form', true), '') <> 'on' then
      raise exception 'a Meta form is made with its page settings' using errcode = 'P0001', hint = 'form:meta';
    end if;
    return new;
  end if;
  -- BIZ-01 (021237): the business page's contact form is made with the page
  if new.kind = 'page' then
    if coalesce(current_setting('app.page_form', true), '') <> 'on' then
      raise exception 'a business page form is made with its page' using errcode = 'P0001', hint = 'form:page';
    end if;
    return new;
  end if;
  -- WA-03 (021490): the WhatsApp intake form is made by the server when a new number writes
  if new.kind = 'whatsapp' then
    if coalesce(current_setting('app.whatsapp_form', true), '') <> 'on' then
      raise exception 'a WhatsApp form is made by the system' using errcode = 'P0001', hint = 'form:whatsapp';
    end if;
    return new;
  end if;
  -- CAP-14 (021511): the email intake form is made by the server (app.email_intake_form)
  if new.kind = 'email' then
    if coalesce(current_setting('app.email_form', true), '') <> 'on' then
      raise exception 'an email intake form is made by the system' using errcode = 'P0001', hint = 'form:email';
    end if;
    return new;
  end if;
  -- RVW-23: a caller the write policy refuses gets RLS's plain 42501, never this business's quota
  if auth.uid() is not null and not app.is_admin(new.organization_id) then
    return new;
  end if;
  if new.kind = 'webhook' then
    if not app.org_has_feature(new.organization_id, 'webhook_intake') then
      raise exception 'webhooks are not included in this plan' using errcode = 'P0001', hint = 'feature:webhook_intake';
    end if;
    return new;
  end if;
  v_limit := app.org_limit(new.organization_id, 'max_forms');
  if v_limit is not null then
    select count(*) into v_count from public.forms f
      where f.organization_id = new.organization_id and f.kind = 'form' and f.id <> new.id;
    if v_count + 1 > v_limit then
      raise exception 'plan limit reached (max_forms = %)', v_limit using errcode = 'P0001', hint = 'limit:max_forms';
    end if;
  end if;
  return new;
end;
$$;

-- the landing page's price list: 021450's body with 'email_inbound' added to the closed list after 'meta_leads'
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
              'instant_reply', 'goals', 'campaign_costs', 'punch_cards', 'recurring_billing', 'segments', 'auto_reassign',
              'lead_distribution', 'meta_leads', 'email_inbound', 'meeting_reminders', 'signatures', 'sms', 'review_requests', 'orders', 'webhook_intake', 'api_access',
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

-- A person never changes or removes the email intake form (the business's own deletion cascades past it)
create or replace function app.forms_email_lock() returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if current_user = 'authenticated' and old.kind = 'email' then
    raise exception 'the email intake form is kept by the system' using errcode = 'P0001', hint = 'form:email';
  end if;
  return case when tg_op = 'DELETE' then old else new end;
end;
$$;
revoke all on function app.forms_email_lock() from public, anon, authenticated;

create or replace trigger forms_email_lock before update or delete on public.forms
  for each row execute function app.forms_email_lock();

-- The token of the business's email intake form, made once (round robin: the business's normal distribution, CAP-08); its
-- source follows the business's "אימייל" entry. Definer, no grants.
create or replace function app.email_intake_form(p_org uuid) returns text
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_form uuid;
  v_token text;
  v_source uuid;
begin
  perform pg_advisory_xact_lock(hashtextextended('email_form:' || p_org::text, 0));
  v_source := app.email_lead_source(p_org);
  select f.id, f.token into v_form, v_token from public.forms f
   where f.organization_id = p_org and f.kind = 'email';
  perform set_config('app.email_form', 'on', true);
  if v_form is null then
    insert into public.forms (organization_id, kind, name, title, assign_mode, source_id, is_active)
    values (p_org, 'email', 'אימייל', 'אימייל', 'round_robin', v_source, true)
    returning id, token into v_form, v_token;
  else
    update public.forms f set source_id = v_source, is_active = true
     where f.organization_id = p_org and f.id = v_form
       and (f.source_id is distinct from v_source or not f.is_active);
  end if;
  perform set_config('app.email_form', '', true);
  return v_token;
end;
$$;
revoke all on function app.email_intake_form(uuid) from public, anon, authenticated, service_role;

-- ----------------------------------------------------------------------------
-- The addresses: one intake address per business, one BCC address per member and business (schema app, no grants)
-- ----------------------------------------------------------------------------
create table if not exists app.email_inbound_addresses (
  local_part      text primary key,
  organization_id uuid not null references public.organizations (id) on delete cascade,
  kind            text not null,
  user_id         uuid,
  active          boolean not null default true,
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now(),
  constraint email_inbound_addresses_kind check (kind in ('intake', 'bcc')),
  constraint email_inbound_addresses_shape check (
    (kind = 'intake' and user_id is null and local_part ~ '^leads-[0-9a-f]{32}$')
    or (kind = 'bcc' and user_id is not null and local_part ~ '^bcc-[0-9a-f]{32}$')),
  constraint email_inbound_addresses_member_fk foreign key (organization_id, user_id)
    references public.memberships (organization_id, user_id) on delete cascade
);
create unique index if not exists email_inbound_addresses_intake_one on app.email_inbound_addresses (organization_id) where kind = 'intake';
create unique index if not exists email_inbound_addresses_bcc_one on app.email_inbound_addresses (organization_id, user_id) where kind = 'bcc';
create index if not exists email_inbound_addresses_member_idx on app.email_inbound_addresses (organization_id, user_id);
alter table app.email_inbound_addresses enable row level security;
revoke all on app.email_inbound_addresses from public, anon, authenticated, service_role;

-- EML-04: one reply token per sent email job, its SHA-256 only
create table if not exists app.email_reply_tokens (
  token_sha256    text primary key check (token_sha256 ~ '^[0-9a-f]{64}$'),
  organization_id uuid not null references public.organizations (id) on delete cascade,
  job_id          uuid not null unique,
  created_at      timestamptz not null default now()
);
create index if not exists email_reply_tokens_org_idx on app.email_reply_tokens (organization_id);
alter table app.email_reply_tokens enable row level security;
revoke all on app.email_reply_tokens from public, anon, authenticated, service_role;

-- a provider message id is taken once per business, provider and address
create table if not exists app.email_inbound_seen (
  organization_id     uuid not null references public.organizations (id) on delete cascade,
  provider            text not null,
  provider_message_id text not null,
  local_part          text not null,
  created_at          timestamptz not null default now(),
  primary key (organization_id, provider, provider_message_id, local_part)
);
alter table app.email_inbound_seen enable row level security;
revoke all on app.email_inbound_seen from public, anon, authenticated, service_role;

-- the webhook's limits
create table if not exists app.email_inbound_counts (
  scope   text primary key check (scope = 'all' or scope ~ '^org:[0-9a-f-]{36}$'),
  minute  timestamptz not null,
  n       integer not null
);
alter table app.email_inbound_counts enable row level security;
revoke all on app.email_inbound_counts from public, anon, authenticated, service_role;

-- drops of a known business, per UTC day (counts only)
create table if not exists app.email_inbound_drop_days (
  organization_id uuid not null references public.organizations (id) on delete cascade,
  day             date not null,
  not_taken       integer not null default 0,
  ignored         integer not null default 0,
  refused         integer not null default 0,
  failed          integer not null default 0,
  intake_closed   integer not null default 0,
  unverified      integer not null default 0,
  logged_at       timestamptz,
  primary key (organization_id, day)
);
alter table app.email_inbound_drop_days enable row level security;
revoke all on app.email_inbound_drop_days from public, anon, authenticated, service_role;

-- mail to an address nobody holds, one counter per UTC day for the whole platform (no business, no address)
create table if not exists app.email_inbound_unknown_days (
  day       date primary key,
  n         integer not null default 0,
  logged_at timestamptz
);
alter table app.email_inbound_unknown_days enable row level security;
revoke all on app.email_inbound_unknown_days from public, anon, authenticated, service_role;

-- ----------------------------------------------------------------------------
-- The text of an inbound email
-- ----------------------------------------------------------------------------
create table if not exists public.email_messages (
  id               uuid primary key default gen_random_uuid(),
  organization_id  uuid not null references public.organizations (id) on delete cascade,
  message_id       uuid not null,
  lead_id          uuid,
  contact_id       uuid,
  direction        text not null,
  subject          text,
  body             text,
  attachment_count integer not null default 0,
  -- the provider's verdict: the From address passed DMARC alignment (server-only; the inbox shows "שולח לא מאומת")
  sender_verified  boolean not null default false,
  occurred_at      timestamptz not null default now(),
  created_at       timestamptz not null default now(),
  updated_at       timestamptz not null default now(),
  unique (organization_id, id),
  constraint email_messages_message_unique unique (organization_id, message_id),
  constraint email_messages_one_record check (num_nonnulls(lead_id, contact_id) = 1),
  constraint email_messages_direction check (direction in ('inbound', 'outbound')),
  constraint email_messages_subject check (subject is null or char_length(subject) between 1 and 255),
  constraint email_messages_body check (body is null or char_length(body) between 1 and 20000),
  constraint email_messages_attachments check (attachment_count between 0 and 1000),
  constraint email_messages_message_fk foreign key (organization_id, message_id)
    references public.messages (organization_id, id) on delete cascade,
  constraint email_messages_lead_fk foreign key (organization_id, lead_id)
    references public.leads (organization_id, id) on delete cascade,
  constraint email_messages_contact_fk foreign key (organization_id, contact_id)
    references public.contacts (organization_id, id) on delete cascade
);

comment on table public.email_messages is
  'EML-04 / CAP-14: the subject and plain text of an inbound email kept with its public.messages row; read by whoever reads the record; server writes only; not audited';

-- full indexes, so they also cover the foreign keys (test 130)
create index if not exists email_messages_lead_idx on public.email_messages (organization_id, lead_id, occurred_at desc);
create index if not exists email_messages_contact_idx on public.email_messages (organization_id, contact_id, occurred_at desc);

alter table public.email_messages enable row level security;
revoke all on public.email_messages from anon, authenticated;
grant select on public.email_messages to authenticated;

do $$
begin
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'email_messages' and policyname = 'email_messages_select') then
    -- the rule of messages_select (and activities_select): whoever reads the lead or contact
    create policy email_messages_select on public.email_messages for select to authenticated
      using (app.is_member(organization_id)
             and app.can_read_activity_subject(lead_id, contact_id, null, null));
  end if;
end;
$$;

create or replace trigger email_messages_touch before update on public.email_messages
  for each row execute function app.touch_row();

-- A conversion moves the texts to the contact (the messages themselves move by leads_messages_convert)
create or replace function app.convert_lead_email_messages() returns trigger
language plpgsql security definer
set search_path = ''
as $$
begin
  if new.converted_at is null or new.converted_contact_id is null then
    return null;
  end if;
  update public.email_messages e set contact_id = new.converted_contact_id, lead_id = null
   where e.organization_id = new.organization_id and e.lead_id = new.id;
  return null;
end;
$$;
revoke all on function app.convert_lead_email_messages() from public, anon, authenticated, service_role;

create or replace trigger leads_email_messages_convert
  after update of converted_at, converted_contact_id on public.leads
  for each row
  when (new.converted_at is not null and new.converted_contact_id is not null)
  execute function app.convert_lead_email_messages();

-- A merge: the duplicate's texts go where its messages go (021494's app.merge_messages rule)
create or replace function app.merge_email_messages() returns trigger
language plpgsql security definer
set search_path = ''
as $$
declare
  v_merged uuid;
  v_contact uuid;
begin
  if (new.metadata ->> 'merged_id') !~ '^[0-9a-fA-F-]{36}$' then
    return null;
  end if;
  v_merged := (new.metadata ->> 'merged_id')::uuid;
  if new.lead_id is not null and v_merged <> new.lead_id then
    select l.converted_contact_id into v_contact
      from public.leads l
     where l.organization_id = new.organization_id and l.id = new.lead_id and l.converted_at is not null;
    if v_contact is not null then
      update public.email_messages e set contact_id = v_contact, lead_id = null
       where e.organization_id = new.organization_id and e.lead_id = v_merged;
    else
      update public.email_messages e set lead_id = new.lead_id
       where e.organization_id = new.organization_id and e.lead_id = v_merged;
    end if;
  elsif new.contact_id is not null and v_merged <> new.contact_id then
    update public.email_messages e set contact_id = new.contact_id
     where e.organization_id = new.organization_id and e.contact_id = v_merged;
  end if;
  return null;
end;
$$;
revoke all on function app.merge_email_messages() from public, anon, authenticated, service_role;

create or replace trigger activities_merge_email_messages after insert on public.activities
  for each row
  when (new.type = 'system' and (new.lead_id is not null or new.contact_id is not null) and new.metadata ? 'merged_id')
  execute function app.merge_email_messages();

-- ----------------------------------------------------------------------------
-- Small helpers (immutable, no grants)
-- ----------------------------------------------------------------------------
-- a plain email address, lower case; null when it is not one
create or replace function app.email_inbound_address(p_value jsonb) returns text
language sql immutable
set search_path = ''
as $$
  select v from (select lower(btrim(p_value #>> '{}')) as v where jsonb_typeof(p_value) = 'string') x
   where char_length(v) between 3 and 254
     and v ~ '^[^@[:space:][:cntrl:]<>",;]+@[^@[:space:][:cntrl:]<>",;]+[.][^@[:space:][:cntrl:]<>",;.]+$'
$$;
revoke all on function app.email_inbound_address(jsonb) from public, anon, authenticated, service_role;

-- a short line (a display name, a subject): control characters become spaces, cut, empty = null
create or replace function app.email_inbound_line(p_value jsonb, p_max integer) returns text
language sql immutable
set search_path = ''
as $$
  select nullif(btrim(left(regexp_replace(p_value #>> '{}', '[[:cntrl:]]+', ' ', 'g'), p_max)), '')
   where jsonb_typeof(p_value) = 'string'
$$;
revoke all on function app.email_inbound_line(jsonb, integer) from public, anon, authenticated, service_role;

-- the plain text: line breaks and tabs kept (CR LF folded), other control characters removed, at most p_max characters
create or replace function app.email_inbound_text(p_value jsonb, p_max integer) returns text
language sql immutable
set search_path = ''
as $$
  select nullif(btrim(left(regexp_replace(replace(replace(p_value #>> '{}', chr(13) || chr(10), chr(10)), chr(13), chr(10)),
                                          '[' || chr(1) || '-' || chr(8) || chr(11) || chr(12) || chr(14) || '-' || chr(31)
                                              || chr(127) || ']', '', 'g'), p_max)), '')
   where jsonb_typeof(p_value) = 'string'
$$;
revoke all on function app.email_inbound_text(jsonb, integer) from public, anon, authenticated, service_role;

-- the time an email says it was sent: an ISO time within the last 7 days, else now
create or replace function app.email_inbound_time(p_value text) returns timestamptz
language plpgsql stable
set search_path = ''
as $$
begin
  if p_value is null or p_value !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}(:[0-9]{2}([.][0-9]{1,6})?)?(Z|[+-][0-9]{2}:?[0-9]{2})$' then
    return now();
  end if;
  return least(now(), greatest(now() - interval '7 days', p_value::timestamptz));
exception when others then
  return now();
end;
$$;
revoke all on function app.email_inbound_time(text) from public, anon, authenticated, service_role;

-- how long a reply token is honoured (also the purge's bound in 021522)
create or replace function app.email_reply_token_lifetime() returns interval
language sql immutable
set search_path = ''
as $$
  select interval '180 days'
$$;
revoke all on function app.email_reply_token_lifetime() from public, anon, authenticated, service_role;

-- the record a local part names: kind intake | bcc | reply, the business, the member (bcc) or the job (reply); no row = none
create or replace function app.email_inbound_route(p_local_part text)
returns table (kind text, organization_id uuid, user_id uuid, job_id uuid, active boolean)
language plpgsql stable security definer
set search_path = ''
as $$
declare
  v_local text := lower(btrim(coalesce(p_local_part, '')));
begin
  if v_local ~ '^(leads|bcc)-[0-9a-f]{32}$' then
    return query
      select a.kind, a.organization_id, a.user_id, null::uuid, a.active
        from app.email_inbound_addresses a where a.local_part = v_local;
  elsif v_local ~ '^reply[+][0-9a-f]{32}$' then
    return query
      select 'reply'::text, t.organization_id, null::uuid, t.job_id, true
        from app.email_reply_tokens t
       where t.token_sha256 = encode(sha256(convert_to(substr(v_local, 7), 'UTF8')), 'hex')
         -- a reply token lives 180 days from when it was made
         and t.created_at > now() - app.email_reply_token_lifetime();
  end if;
end;
$$;
revoke all on function app.email_inbound_route(text) from public, anon, authenticated, service_role;

-- counts p_n in this minute for the scope; false once over the cap
create or replace function app.email_inbound_take(p_scope text, p_n integer, p_cap integer) returns boolean
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_minute timestamptz := date_trunc('minute', now());
  v_n integer;
begin
  insert into app.email_inbound_counts as c (scope, minute, n) values (p_scope, v_minute, p_n)
  on conflict (scope) do update
    set minute = excluded.minute, n = case when c.minute = excluded.minute then c.n + excluded.n else excluded.n end
  returning n into v_n;
  return v_n <= p_cap;
end;
$$;
revoke all on function app.email_inbound_take(text, integer, integer) from public, anon, authenticated, service_role;

-- The route's FIRST call, its own short transaction (the pattern of whatsapp_inbound_rate_take): 3,000 emails a minute in
-- total, then 120 a minute for the business the address names. Answers {ok: true}, {rate_limited: true} or
-- {refused: 'input'}; an address nobody holds is {ok: true} (public.email_inbound then answers unknown_address and stores
-- nothing). Definer, service_role only.
create or replace function public.email_inbound_rate_take(p_local_part text) returns jsonb
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_org uuid;
begin
  if p_local_part is null or lower(btrim(p_local_part)) !~ '^(leads-|bcc-|reply[+])[0-9a-f]{32}$' then
    return jsonb_build_object('refused', 'input');
  end if;
  if not app.email_inbound_take('all', 1, 3000) then
    return jsonb_build_object('rate_limited', true);
  end if;
  select r.organization_id into v_org from app.email_inbound_route(p_local_part) r limit 1;
  if v_org is not null and not app.email_inbound_take('org:' || v_org::text, 1, 120) then
    return jsonb_build_object('rate_limited', true);
  end if;
  return jsonb_build_object('ok', true);
end;
$$;
revoke all on function public.email_inbound_rate_take(text) from public, anon, authenticated;
grant execute on function public.email_inbound_rate_take(text) to service_role;

create or replace function app.email_inbound_drop_note(p_org uuid, p_kind text) returns void
language plpgsql volatile security definer
set search_path = ''
as $$
begin
  if p_org is null or p_kind not in ('not_taken', 'ignored', 'refused', 'failed', 'intake_closed', 'unverified') then
    return;
  end if;
  insert into app.email_inbound_drop_days as d (organization_id, day, not_taken, ignored, refused, failed, intake_closed, unverified)
  values (p_org, (now() at time zone 'UTC')::date, (p_kind = 'not_taken')::int, (p_kind = 'ignored')::int,
          (p_kind = 'refused')::int, (p_kind = 'failed')::int, (p_kind = 'intake_closed')::int, (p_kind = 'unverified')::int)
  on conflict (organization_id, day) do update
    set not_taken = d.not_taken + excluded.not_taken, ignored = d.ignored + excluded.ignored,
        refused = d.refused + excluded.refused, failed = d.failed + excluded.failed,
        intake_closed = d.intake_closed + excluded.intake_closed, unverified = d.unverified + excluded.unverified;
end;
$$;
revoke all on function app.email_inbound_drop_note(uuid, text) from public, anon, authenticated, service_role;

-- an address nobody holds: one counter per UTC day for the whole platform
create or replace function app.email_inbound_unknown_note() returns void
language plpgsql volatile security definer
set search_path = ''
as $$
begin
  insert into app.email_inbound_unknown_days as d (day, n) values ((now() at time zone 'UTC')::date, 1)
  on conflict (day) do update set n = d.n + 1;
end;
$$;
revoke all on function app.email_inbound_unknown_note() from public, anon, authenticated, service_role;

-- one line per business and ended day, and one line per ended day for unknown addresses; ids and counts only; safe to run
-- twice (logged_at)
create or replace function app.flush_email_inbound_drops() returns integer
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_n integer;
  v_u integer;
begin
  with taken as (
    select d.organization_id, d.day from app.email_inbound_drop_days d
     where d.logged_at is null and d.day < (now() at time zone 'UTC')::date
     order by d.day, d.organization_id
     limit 5000
     for update skip locked
  ), marked as (
    update app.email_inbound_drop_days d set logged_at = now()
      from taken t
     where d.organization_id = t.organization_id and d.day = t.day
    returning d.organization_id, d.day, d.not_taken, d.ignored, d.refused, d.failed, d.intake_closed, d.unverified
  ), logged as (
    insert into app.platform_log (actor_id, action, organization_id, details)
    select null, 'email_inbound.dropped', m.organization_id,
           jsonb_build_object('day', m.day, 'not_taken', m.not_taken, 'ignored', m.ignored, 'refused', m.refused,
                              'failed', m.failed, 'intake_closed', m.intake_closed, 'unverified', m.unverified,
                              'total', m.not_taken + m.ignored + m.refused + m.failed + m.intake_closed + m.unverified)
      from marked m
    returning 1
  )
  select count(*) into v_n from logged;

  with taken as (
    select d.day from app.email_inbound_unknown_days d
     where d.logged_at is null and d.day < (now() at time zone 'UTC')::date
     order by d.day
     limit 400
     for update skip locked
  ), marked as (
    update app.email_inbound_unknown_days d set logged_at = now()
      from taken t
     where d.day = t.day
    returning d.day, d.n
  ), logged as (
    insert into app.platform_log (actor_id, action, organization_id, details)
    select null, 'email_inbound.unknown', null, jsonb_build_object('day', m.day, 'count', m.n)
      from marked m
    returning 1
  )
  select count(*) into v_u from logged;
  return v_n + v_u;
end;
$$;
revoke all on function app.flush_email_inbound_drops() from public, anon, authenticated, service_role;


-- Retention: seen message ids after 30 days, expired reply tokens (180 days), day counters after 13 months. The delete lives
-- in the hand-pasted 021522 (app.email_inbound_purge_rows); this runner is a no-op until it exists.
create or replace function app.run_email_inbound_purge() returns integer
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_n integer := 0;
begin
  if to_regprocedure('app.email_inbound_purge_rows(integer)') is null then
    return 0;
  end if;
  execute 'select app.email_inbound_purge_rows($1)' into v_n using 20000;
  return coalesce(v_n, 0);
end;
$$;
revoke all on function app.run_email_inbound_purge() from public, anon, authenticated, service_role;

-- One nightly job for both (delta review: every night minute already starts 14 or 15 jobs against test 438's bound of 15,
-- so a second job would leave its minute at the bound): the counts are logged, then the retention runs in its own block,
-- so a failing purge never undoes the log lines.
create or replace function app.run_email_inbound_nightly() returns integer
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_n integer;
begin
  v_n := app.flush_email_inbound_drops();
  begin
    v_n := v_n + app.run_email_inbound_purge();
  exception when others then
    raise warning 'inbound email retention failed: %', sqlstate;
  end;
  return v_n;
end;
$$;
revoke all on function app.run_email_inbound_nightly() from public, anon, authenticated, service_role;

do $$
begin
  if exists (select 1 from pg_extension where extname = 'pg_cron') then
    perform cron.schedule('crm-email-inbound-drops', '2 1 * * *', 'select app.run_email_inbound_nightly();');
  end if;
end;
$$;

-- ----------------------------------------------------------------------------
-- EML-03: may the person EDIT the lead or contact (a BCC entry is a person's write on the record)? Edit never counts
-- without read (delta review): the person must READ it (app.user_can_read_record, or a live REC-12 share of either level,
-- honoured only while the plan holds record_sharing, as app.my_shares) AND may edit it (the rule of app.can_edit_record for a
-- named person: owners and admins, the record's owner, a manager of its team or a team above it; or a live edit share under
-- the same plan key), AND the PRM-03 custom role covers both view and edit (a share never passes a custom role). Active
-- non-viewer members of a writable business only. Definer, no grants.
-- ----------------------------------------------------------------------------
create or replace function app.email_bcc_edit_ok(p_org uuid, p_lead uuid, p_contact uuid, p_user uuid) returns boolean
language plpgsql stable security definer
set search_path = ''
as $$
declare
  v_role public.membership_role;
  v_owner uuid;
  v_team uuid;
  v_creator uuid;
  v_kind text;
  v_share text;
  v_read boolean;
  v_edit boolean;
begin
  if p_user is null or not app.org_writable(p_org) then
    return false;
  end if;
  select m.role into v_role from public.memberships m
   where m.organization_id = p_org and m.user_id = p_user and m.status = 'active';
  if v_role is null or v_role = 'viewer' then
    return false;
  end if;
  if p_lead is not null then
    v_kind := 'lead';
    select l.owner_id, l.team_id, l.created_by into v_owner, v_team, v_creator
      from public.leads l where l.organization_id = p_org and l.id = p_lead and l.deleted_at is null;
  elsif p_contact is not null then
    v_kind := 'contact';
    select c.owner_id, c.team_id, c.created_by into v_owner, v_team, v_creator
      from public.contacts c where c.organization_id = p_org and c.id = p_contact and c.deleted_at is null;
  else
    return false;
  end if;
  if not found then
    return false;
  end if;
  -- a live share of the person, only while the plan holds record_sharing ('edit' wins over 'view')
  if coalesce(app.org_has_feature(p_org, 'record_sharing'), false) then
    select case when bool_or(s.level = 'edit') then 'edit' when count(*) > 0 then 'view' end into v_share
      from public.record_shares s
     where s.organization_id = p_org and s.user_id = p_user
       and ((p_lead is not null and s.lead_id = p_lead) or (p_contact is not null and s.contact_id = p_contact))
       and (s.ends_on is null or s.ends_on >= app.org_zone_today(p_org));
  end if;
  v_read := coalesce(app.user_can_read_record(p_org, p_user, v_owner, v_team), false) or v_share is not null;
  if not v_read then
    return false;
  end if;
  v_edit := v_role in ('owner', 'admin')
        or (v_owner is not null and v_owner = p_user)
        or coalesce(v_share = 'edit', false)
        or (v_role = 'manager' and v_team is not null and exists (
             with recursive chain as (
               select t.id, t.parent_team_id, 1 as depth
                 from public.teams t where t.organization_id = p_org and t.id = v_team
               union all
               select t.id, t.parent_team_id, c.depth + 1
                 from public.teams t join chain c on t.organization_id = p_org and t.id = c.parent_team_id
                where c.depth < 10
             )
             select 1 from chain c join public.team_members tm on tm.team_id = c.id
              where tm.organization_id = p_org and tm.user_id = p_user and tm.is_manager));
  if not coalesce(v_edit, false) then
    return false;
  end if;
  return coalesce(app.user_role_scope_covers(p_org, p_user, v_kind, 'view', v_owner, v_team, v_creator), false)
     and coalesce(app.user_role_scope_covers(p_org, p_user, v_kind, 'edit', v_owner, v_team, v_creator), false);
end;
$$;
revoke all on function app.email_bcc_edit_ok(uuid, uuid, uuid, uuid) from public, anon, authenticated, service_role;

-- ----------------------------------------------------------------------------
-- The webhook's one function
-- ----------------------------------------------------------------------------
-- p_email: {id, from: {address, name}, reply_to: {address, name} | null, to: [address], cc: [address], subject, text,
-- date (ISO), attachments (a count)}; the app has already stripped HTML and routed by the envelope recipients.
-- p_sender_aligned: the provider's authentication verdict, true only for a DMARC-aligned pass of the From address (null =
-- false). Answers {status} with one of stored | duplicate | unknown_address | intake_closed | not_taken | unverified_sender |
-- ignored | refused | failed | retry, and for BCC the number of entries; never a record id, a name or an address.
-- Changing the signature without a drop (CLAUDE.md, Migrations): a 3-argument public.email_inbound, if one exists anywhere
-- (an earlier copy of this file), is renamed into schema app with every grant taken away; then the 4-argument one is made.
do $$
begin
  if to_regprocedure('public.email_inbound(text, text, jsonb)') is not null then
    alter function public.email_inbound(text, text, jsonb) rename to email_inbound_021511_retired;
    alter function public.email_inbound_021511_retired(text, text, jsonb) set schema app;
    revoke all on function app.email_inbound_021511_retired(text, text, jsonb) from public, anon, authenticated, service_role;
  end if;
end;
$$;

create or replace function public.email_inbound(p_provider text, p_local_part text, p_email jsonb, p_sender_aligned boolean)
returns jsonb
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_local text := lower(btrim(coalesce(p_local_part, '')));
  v_aligned boolean := coalesce(p_sender_aligned, false);
  v_provider text;
  v_route record;
  v_id text;
  v_from text;
  v_from_name text;
  v_reply text;
  v_reply_name text;
  v_sender text;
  v_name text;
  v_subject text;
  v_text text;
  v_at timestamptz;
  v_attachments integer;
  v_addresses text[];
  v_token text;
  v_result jsonb;
  v_lead uuid;
  v_contact uuid;
  v_message uuid;
  v_user_email text;
  v_rec record;
  v_entries integer := 0;
  v_n integer;
  v_state text;
  v_hint text;
  v_status text;
begin
  if p_provider is null or p_provider !~ '^[a-z0-9_-]{1,30}$' then
    return jsonb_build_object('status', 'refused', 'reason', 'provider');
  end if;
  v_provider := p_provider || '_inbound';
  if jsonb_typeof(p_email) is distinct from 'object' then
    return jsonb_build_object('status', 'refused', 'reason', 'input');
  end if;
  v_id := btrim(coalesce(p_email ->> 'id', ''));
  if v_id !~ '^[!-~]{1,200}$' then
    return jsonb_build_object('status', 'refused', 'reason', 'input');
  end if;
  -- the limits are taken before this call by public.email_inbound_rate_take, in its own short transaction

  select * into v_route from app.email_inbound_route(v_local) limit 1;
  if v_route.organization_id is null or not v_route.active then
    -- one counter for the whole platform (counts only)
    perform app.email_inbound_unknown_note();
    return jsonb_build_object('status', 'unknown_address');
  end if;

  -- CAP-14's switch: while it is off a leads- address takes nothing (counted)
  if v_route.kind = 'intake' and not app.email_lead_intake_on() then
    perform app.email_inbound_drop_note(v_route.organization_id, 'intake_closed');
    return jsonb_build_object('status', 'intake_closed');
  end if;

  -- the plan key and the business's state
  if not app.org_has_feature(v_route.organization_id, 'email_inbound')
     or (v_route.kind = 'intake' and not app.org_takes_leads(v_route.organization_id))
     or (v_route.kind <> 'intake' and not app.org_writable(v_route.organization_id)) then
    perform app.email_inbound_drop_note(v_route.organization_id, 'not_taken');
    return jsonb_build_object('status', 'not_taken');
  end if;

  -- EML-03: a BCC entry is written as the person, so its From must be proven (a From header alone is forgeable)
  if v_route.kind = 'bcc' and not v_aligned then
    perform app.email_inbound_drop_note(v_route.organization_id, 'unverified');
    return jsonb_build_object('status', 'unverified_sender');
  end if;

  v_from := app.email_inbound_address(p_email #> '{from,address}');
  v_from_name := app.email_inbound_line(p_email #> '{from,name}', 200);
  v_reply := app.email_inbound_address(p_email #> '{reply_to,address}');
  v_reply_name := app.email_inbound_line(p_email #> '{reply_to,name}', 200);
  v_subject := app.email_inbound_line(p_email -> 'subject', 255);
  v_text := app.email_inbound_text(p_email -> 'text', 20000);
  v_attachments := case when jsonb_typeof(p_email -> 'attachments') = 'number'
                        then least(1000::numeric, greatest(0::numeric, floor((p_email ->> 'attachments')::numeric)))::integer
                        else 0 end;
  v_at := app.email_inbound_time(p_email ->> 'date');

  begin
    -- once per business, provider, message and address (inside the block: a failed attempt can be tried again)
    insert into app.email_inbound_seen (organization_id, provider, provider_message_id, local_part)
    values (v_route.organization_id, v_provider, v_id, v_local)
    on conflict do nothing;
    get diagnostics v_n = row_count;
    if v_n = 0 then
      return jsonb_build_object('status', 'duplicate');
    end if;

    if v_route.kind = 'intake' then
      -- CAP-14: the sender is the Reply-To address when present (a forwarded inquiry), else From
      v_sender := coalesce(v_reply, v_from);
      v_name := case when v_reply is not null then v_reply_name else v_from_name end;
      if v_sender is null then
        raise exception 'email entry refused' using errcode = 'P0001', hint = 'email:refused';
      end if;
      -- the sender counts as proven only when it IS the aligned From address: no Reply-To, or a Reply-To equal to From
      -- (alignment proves the From domain, never a Reply-To); otherwise unaligned for the attach decision and the record
      v_aligned := v_aligned and v_from is not null and (v_reply is null or v_reply = v_from);
      v_token := app.email_intake_form(v_route.organization_id);
      if v_aligned then
        v_result := public.intake_submit(v_token, 'email',
                      jsonb_strip_nulls(jsonb_build_object(
                        'full_name', v_name,
                        'email', v_sender,
                        'message', nullif(btrim(concat_ws(chr(10) || chr(10), v_subject, v_text)), ''))),
                      null, 'email-inbound', false);
      else
        -- an unproven sender never attaches anything to an EXISTING lead or contact. Intake runs once with the text; when
        -- it answers 'duplicate' (its repeat path matched a record) that attempt is undone and intake runs again with no
        -- message, so the existing record gets only a bare inquiry entry and no text of the sender's
        begin
          v_result := public.intake_submit(v_token, 'email',
                        jsonb_strip_nulls(jsonb_build_object(
                          'full_name', v_name,
                          'email', v_sender,
                          'message', nullif(btrim(concat_ws(chr(10) || chr(10), v_subject, v_text)), ''))),
                        null, 'email-inbound', false);
          if v_result ->> 'status' = 'duplicate' then
            raise exception 'email intake again' using errcode = 'P0001', hint = 'email:bare_inquiry';
          end if;
        exception when others then
          get stacked diagnostics v_hint = pg_exception_hint;
          if v_hint is distinct from 'email:bare_inquiry' then
            raise;
          end if;
          v_result := public.intake_submit(v_token, 'email',
                        jsonb_strip_nulls(jsonb_build_object('full_name', v_name, 'email', v_sender)),
                        null, 'email-inbound', false);
          return jsonb_build_object('status', 'stored');
        end;
      end if;
      if v_result ->> 'contact_id' ~ '^[0-9a-f-]{36}$' then
        v_contact := (v_result ->> 'contact_id')::uuid;
      elsif v_result ->> 'lead_id' ~ '^[0-9a-f-]{36}$' then
        v_lead := (v_result ->> 'lead_id')::uuid;
      else
        raise exception 'email entry not stored' using errcode = 'P0001', hint = 'email:failed';
      end if;
      -- a record in the bin that intake answered gets nothing
      if (v_contact is not null and exists (select 1 from public.contacts c where c.organization_id = v_route.organization_id
                                               and c.id = v_contact and c.deleted_at is not null))
         or (v_contact is null and exists (select 1 from public.leads l where l.organization_id = v_route.organization_id
                                              and l.id = v_lead and l.deleted_at is not null)) then
        raise exception 'email entry refused' using errcode = 'P0001', hint = 'email:refused';
      end if;
    elsif v_route.kind = 'reply' then
      -- EML-04: the record of the sent email's message row (it moves with conversions and merges)
      select m.lead_id, m.contact_id into v_lead, v_contact from public.messages m
       where m.organization_id = v_route.organization_id and m.job_id = v_route.job_id
         and m.channel = 'email' and m.direction = 'outbound';
      if v_lead is null and v_contact is null then
        raise exception 'email entry ignored' using errcode = 'P0001', hint = 'email:ignored';
      end if;
      if (v_contact is not null and not exists (select 1 from public.contacts c where c.organization_id = v_route.organization_id
                                                  and c.id = v_contact and c.deleted_at is null))
         or (v_lead is not null and not exists (select 1 from public.leads l where l.organization_id = v_route.organization_id
                                                  and l.id = v_lead and l.deleted_at is null)) then
        raise exception 'email entry refused' using errcode = 'P0001', hint = 'email:refused';
      end if;
    else
      -- EML-03: only the person's own sent mail (From = their sign-in address, proven above), only while an active
      -- non-viewer member
      if not exists (select 1 from public.memberships m
                      where m.organization_id = v_route.organization_id and m.user_id = v_route.user_id
                        and m.status = 'active' and m.role <> 'viewer') then
        raise exception 'email entry refused' using errcode = 'P0001', hint = 'email:refused';
      end if;
      select lower(btrim(u.email)) into v_user_email from auth.users u where u.id = v_route.user_id;
      if v_from is null or v_user_email is null or v_from <> v_user_email then
        raise exception 'email entry refused' using errcode = 'P0001', hint = 'email:refused';
      end if;
      select coalesce(array_agg(distinct a), '{}') into v_addresses
        from (select app.email_inbound_address(x) as a
                from jsonb_array_elements(
                       case when jsonb_typeof(p_email -> 'to') = 'array' then p_email -> 'to' else '[]'::jsonb end
                       || case when jsonb_typeof(p_email -> 'cc') = 'array' then p_email -> 'cc' else '[]'::jsonb end) x
               limit 100) y
       where a is not null and a <> v_user_email;
      if cardinality(v_addresses) = 0 then
        raise exception 'email entry ignored' using errcode = 'P0001', hint = 'email:ignored';
      end if;
      for v_rec in
        select r.lead_id, r.contact_id from (
          select l.id as lead_id, null::uuid as contact_id, l.created_at from public.leads l
           where l.organization_id = v_route.organization_id and l.deleted_at is null and l.converted_at is null
             and lower(btrim(l.email)) = any (v_addresses)
          union
          select null::uuid, c.id, c.created_at from public.contacts c
           where c.organization_id = v_route.organization_id and c.deleted_at is null
             and (lower(btrim(c.email)) = any (v_addresses)
                  or c.id in (select ch.contact_id from public.contact_channels ch
                               where ch.organization_id = v_route.organization_id and ch.kind = 'email'
                                 and lower(btrim(ch.value)) = any (v_addresses)))
        ) r
        order by r.created_at desc, coalesce(r.lead_id, r.contact_id)
        limit 50
      loop
        exit when v_entries >= 20;
        -- a person's write on the record: only where the person may EDIT it (the edit rule, an edit share, the PRM-03
        -- edit scope)
        continue when not app.email_bcc_edit_ok(v_route.organization_id, v_rec.lead_id, v_rec.contact_id, v_route.user_id);
        insert into public.activities (organization_id, type, lead_id, contact_id, body, metadata, occurred_at, created_by)
        values (v_route.organization_id, 'email', v_rec.lead_id, v_rec.contact_id,
                left(app.ai_step_mention_plain(coalesce(
                  nullif(btrim(concat_ws(chr(10) || chr(10), v_subject, v_text)), ''), '(אימייל בלי תוכן)')), 10000),
                jsonb_build_object('kind', 'email_bcc', 'attachments', v_attachments),
                v_at, v_route.user_id);
        v_entries := v_entries + 1;
      end loop;
      if v_entries = 0 then
        raise exception 'email entry ignored' using errcode = 'P0001', hint = 'email:ignored';
      end if;
      return jsonb_build_object('status', 'stored', 'entries', v_entries);
    end if;

    -- intake and reply: the email as an inbound message of the record, with its text and the sender's verdict
    insert into public.messages (organization_id, lead_id, contact_id, channel, direction, status, provider,
                                 provider_message_id, occurred_at)
    values (v_route.organization_id, case when v_contact is null then v_lead end, v_contact, 'email', 'inbound', 'received',
            v_provider, v_id, v_at)
    on conflict on constraint messages_provider_unique do nothing
    returning id into v_message;
    if v_message is null then
      -- the same provider message is already kept (another of our addresses took it): undo this attempt, keep nothing
      raise exception 'email already kept' using errcode = 'P0001', hint = 'email:duplicate';
    end if;
    insert into public.email_messages (organization_id, message_id, lead_id, contact_id, direction, subject, body,
                                       attachment_count, sender_verified, occurred_at)
    values (v_route.organization_id, v_message, case when v_contact is null then v_lead end, v_contact, 'inbound',
            v_subject, v_text, v_attachments, v_aligned, v_at);
    return jsonb_build_object('status', 'stored');
  exception when others then
    get stacked diagnostics v_state = returned_sqlstate, v_hint = pg_exception_hint;
    if v_hint = 'email:duplicate' then
      return jsonb_build_object('status', 'duplicate');
    elsif v_hint = 'rate_limited' or v_state in ('40P01', '40001', '55P03') then
      v_status := 'retry';
    elsif v_hint = 'email:refused' then
      v_status := 'refused';
    elsif v_hint = 'email:ignored' then
      v_status := 'ignored';
    else
      v_status := 'failed';
      raise warning 'inbound email not stored (%): %', v_route.organization_id, v_state;
    end if;
  end;
  if v_status <> 'retry' then
    perform app.email_inbound_drop_note(v_route.organization_id, v_status);
  end if;
  return jsonb_build_object('status', v_status);
end;
$$;
revoke all on function public.email_inbound(text, text, jsonb, boolean) from public, anon, authenticated;
grant execute on function public.email_inbound(text, text, jsonb, boolean) to service_role;
-- lead intake's exception to the server role's 8 seconds (owner (660) א)
alter function public.email_inbound(text, text, jsonb, boolean) set statement_timeout = '60s';

-- ----------------------------------------------------------------------------
-- EML-04: a reply token for one email job, on its live lease (for the composer to use later; nothing calls it yet)
-- ----------------------------------------------------------------------------
-- Answers {local_part: 'reply+<32 hex>'} once (only the SHA-256 is kept; a second call for the same job replaces the token)
-- or {refused}. Definer, service_role only.
create or replace function public.email_reply_token_issue(p_job uuid, p_lease uuid) returns jsonb
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_job record;
  v_token text;
begin
  select j.id, j.organization_id, j.kind, j.status, j.lease_id, j.locked_until, j.payload into v_job
    from app.jobs j where j.id = p_job;
  if v_job.id is null or v_job.kind <> 'message.send' or v_job.status <> 'running' or p_lease is null
     or v_job.lease_id is distinct from p_lease or v_job.locked_until <= now()
     or v_job.organization_id is null or coalesce(v_job.payload ->> 'channel', '') <> 'email' then
    return jsonb_build_object('refused', 'lease');
  end if;
  v_token := encode(extensions.gen_random_bytes(16), 'hex');
  insert into app.email_reply_tokens as t (token_sha256, organization_id, job_id)
  values (encode(sha256(convert_to(v_token, 'UTF8')), 'hex'), v_job.organization_id, v_job.id)
  on conflict (job_id) do update set token_sha256 = excluded.token_sha256, created_at = now();
  return jsonb_build_object('local_part', 'reply+' || v_token);
end;
$$;
revoke all on function public.email_reply_token_issue(uuid, uuid) from public, anon, authenticated;
grant execute on function public.email_reply_token_issue(uuid, uuid) to service_role;

-- ----------------------------------------------------------------------------
-- The addresses for the screens (authenticated definers)
-- ----------------------------------------------------------------------------
-- CAP-14: the intake address of the business, for owners and admins: {open, in_plan, active, local_part | null}; while the
-- intake switch is off (app.email_lead_intake_on() false) the address is never shown
create or replace function public.email_intake_address(p_org uuid) returns jsonb
language plpgsql stable security definer
set search_path = ''
as $$
declare
  v_row record;
begin
  if not app.is_admin(p_org) then
    raise exception 'not permitted' using errcode = '42501';
  end if;
  select a.local_part, a.active into v_row from app.email_inbound_addresses a
   where a.organization_id = p_org and a.kind = 'intake';
  return jsonb_build_object('open', app.email_lead_intake_on(),
                            'in_plan', app.org_has_feature(p_org, 'email_inbound'),
                            'active', coalesce(v_row.active, false) and app.email_lead_intake_on(),
                            'local_part', case when coalesce(v_row.active, false) and app.email_lead_intake_on()
                                               then v_row.local_part end);
end;
$$;
revoke all on function public.email_intake_address(uuid) from public, anon;
grant execute on function public.email_intake_address(uuid) to authenticated;

-- CAP-14: switch the address on (made when missing), off, or make a new one that replaces the old at once ('renew').
-- Owners and admins of a writable business; on and renew need the plan key and the open intake (app.email_lead_intake_on),
-- switching off never does. Audited.
create or replace function public.email_intake_address_set(p_org uuid, p_action text) returns jsonb
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_local text;
begin
  if not app.is_admin(p_org) then
    raise exception 'not permitted' using errcode = '42501';
  end if;
  if p_action is null or p_action not in ('on', 'off', 'renew') then
    raise exception 'unknown action' using errcode = '22023';
  end if;
  if not app.org_writable(p_org) then
    raise exception 'the organization is read-only' using errcode = 'P0001', hint = 'org:read_only';
  end if;
  -- CAP-14's switch: while it is off nothing is switched on or renewed (switching off always works)
  if p_action <> 'off' and not app.email_lead_intake_on() then
    raise exception 'the lead intake address is not open yet' using errcode = 'P0001', hint = 'email_intake:closed';
  end if;
  if p_action <> 'off' and not app.org_has_feature(p_org, 'email_inbound') then
    raise exception 'inbound email is not included in this plan' using errcode = 'P0001', hint = 'feature:email_inbound';
  end if;
  perform pg_advisory_xact_lock(hashtextextended('email_intake_address:' || p_org::text, 0));
  if p_action = 'off' then
    update app.email_inbound_addresses a set active = false, updated_at = now()
     where a.organization_id = p_org and a.kind = 'intake';
  elsif p_action = 'on' then
    update app.email_inbound_addresses a set active = true, updated_at = now()
     where a.organization_id = p_org and a.kind = 'intake'
    returning a.local_part into v_local;
    if v_local is null then
      insert into app.email_inbound_addresses (local_part, organization_id, kind)
      values ('leads-' || encode(extensions.gen_random_bytes(16), 'hex'), p_org, 'intake');
    end if;
  else
    v_local := 'leads-' || encode(extensions.gen_random_bytes(16), 'hex');
    update app.email_inbound_addresses a set local_part = v_local, active = true, updated_at = now()
     where a.organization_id = p_org and a.kind = 'intake';
    if not found then
      insert into app.email_inbound_addresses (local_part, organization_id, kind) values (v_local, p_org, 'intake');
    end if;
  end if;
  -- never the address in the audit log
  insert into public.audit_log (organization_id, actor_id, action, entity_type, entity_id, changes)
  values (p_org, auth.uid(), 'email_intake_address', 'organizations', p_org, jsonb_build_object('action', p_action));
  return public.email_intake_address(p_org);
end;
$$;
revoke all on function public.email_intake_address_set(uuid, text) from public, anon;
grant execute on function public.email_intake_address_set(uuid, text) to authenticated;

-- EML-03: the caller's own BCC address in the business, made when missing ('renew' makes a new one that replaces the old).
-- An active non-viewer member with the plan key; answers {local_part} or {refused: 'member' | 'feature'}.
create or replace function public.email_bcc_address(p_org uuid, p_renew boolean default false) returns jsonb
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_user uuid := auth.uid();
  v_local text;
begin
  if v_user is null or app.membership_role(p_org) is null
     or app.membership_role(p_org) = 'viewer' or app.support_session(p_org) then
    return jsonb_build_object('refused', 'member');
  end if;
  if not app.org_has_feature(p_org, 'email_inbound') then
    return jsonb_build_object('refused', 'feature');
  end if;
  perform pg_advisory_xact_lock(hashtextextended('email_bcc_address:' || p_org::text || ':' || v_user::text, 0));
  select a.local_part into v_local from app.email_inbound_addresses a
   where a.organization_id = p_org and a.kind = 'bcc' and a.user_id = v_user;
  if v_local is null then
    v_local := 'bcc-' || encode(extensions.gen_random_bytes(16), 'hex');
    insert into app.email_inbound_addresses (local_part, organization_id, kind, user_id) values (v_local, p_org, 'bcc', v_user);
  elsif coalesce(p_renew, false) then
    v_local := 'bcc-' || encode(extensions.gen_random_bytes(16), 'hex');
    update app.email_inbound_addresses a set local_part = v_local, updated_at = now()
     where a.organization_id = p_org and a.kind = 'bcc' and a.user_id = v_user;
  end if;
  return jsonb_build_object('local_part', v_local);
end;
$$;
revoke all on function public.email_bcc_address(uuid, boolean) from public, anon;
grant execute on function public.email_bcc_address(uuid, boolean) to authenticated;

notify pgrst, 'reload schema';
