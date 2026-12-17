-- =============================================================================
-- SUB-06..SUB-09, part 1 of 3: automatic charge of a recurring billing through the business's clearing provider (owner (780) א,
-- 16 December 2026: a new OPS-04 job kind and a signed webhook of the clearing provider, against a FAKE provider, under the
-- conditions of BIL-02..07). Parts 021526-021528 run in name order.
-- =============================================================================
-- * Plan key `recurring_auto_charge` (lead's choice: pro and business, as every new capability from Pro up, owner (527) ב);
--   app.plan_key_defaults off. It needs `recurring_billing` and `payments` too. public.plans_public lists it (test 344's pin).
-- * public.recurring_charge_methods (one per billing, server-written): whether the billing is charged automatically, the
--   saved card for display ONLY (last 4 digits and expiry month/year; never a card number) and the state of the provider's
--   hosted page last made for the customer to save a card (SUB-07; its address only for payment recorders, part 3). The token itself is INT-02 ciphertext in app.recurring_charge_tokens
--   (no grants), kept only with our server's binding (HMAC under app.settings billing_method_signing_secret, the same
--   secret as BIL-03, with its own text 'mexuz-recurring-token|...'), as app.billing_token_bound does.
-- * public.recurring_charges (server-written): one row per charge attempt of a cycle (attempt 1 when the cycle is made, then
--   the retries of SUB-08 on days 1, 3 and 7 after the first failure, each its own row and so its own idempotency key: the
--   row's id is the provider's idempotency key, so a retried job never charges twice). pending | paid | failed | unrecorded
--   | cancelled. A charge that may have reached the provider without an answer ends `unrecorded`: never tried again
--   automatically; only owners and admins close it by hand as charged / not charged (audited).
-- * The job kind `recurring.charge` (payload {charge_id} or {setup_id} only: a charge, or the provider's hosted card page a
--   person asked for; the provider is called by the worker only, never from a person's request); its claim and record are
--   in part 2, pinned by md5 in tests/db/488-recurring-auto-charge.test.ts.
-- * The provider: `fake` only, usable only while app.settings `recurring_charge_fake` is 'on' (never set by a migration);
--   the app refuses the fake on a Vercel production or preview deployment (src/features/payment-links/providers/select.ts).
-- * SUB-09: org_document_settings.recurring_notice_days (default 30, 0 = off): the days before a commitment's last day or a
--   yearly renewal that a notice goes out (part 3).
-- Every statement is safe to run twice. No drop statement, no row removal, no escaped code points.

-- ----------------------------------------------------------------------------
-- The plan key
-- ----------------------------------------------------------------------------
with delta as (
  select e.key, e.value as v
    from jsonb_each($delta$
{
  "personal": { "features": { "recurring_auto_charge": false } },
  "basic": { "features": { "recurring_auto_charge": false } },
  "pro": { "features": { "recurring_auto_charge": true } },
  "business": { "features": { "recurring_auto_charge": true } }
}
$delta$::jsonb) e
)
update public.plans p
   set features = p.features || (d.v -> 'features')
  from delta d
 where p.key = d.key
   and p.features is distinct from (p.features || (d.v -> 'features'));

update public.plans p
   set features = coalesce(p.features, '{}'::jsonb) || '{"recurring_auto_charge": false}'::jsonb
 where not (coalesce(p.features, '{}'::jsonb) ? 'recurring_auto_charge');

-- app.plan_key_defaults: 021522's body plus "recurring_auto_charge": false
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
    "recurring_auto_charge": false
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

-- public.plans_public: 021515's body plus 'recurring_auto_charge' in the closed landing list after 'recurring_billing'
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

-- ----------------------------------------------------------------------------
-- SUB-09's setting
-- ----------------------------------------------------------------------------
alter table public.org_document_settings add column if not exists recurring_notice_days integer not null default 30;
do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'org_document_settings_recurring_notice_days_check'
                   and conrelid = 'public.org_document_settings'::regclass) then
    alter table public.org_document_settings add constraint org_document_settings_recurring_notice_days_check
      check (recurring_notice_days between 0 and 90);
  end if;
end;
$$;
grant select (recurring_notice_days) on public.org_document_settings to authenticated;
grant insert (recurring_notice_days) on public.org_document_settings to authenticated;
grant update (recurring_notice_days) on public.org_document_settings to authenticated;
comment on column public.org_document_settings.recurring_notice_days is
  'SUB-09: days before a recurring billing''s commitment end or yearly renewal that the owners and the rep are told (0 = off).';

-- ----------------------------------------------------------------------------
-- The provider (fake only, while app.settings `recurring_charge_fake` is 'on'), and the hosts its page may be on
-- ----------------------------------------------------------------------------
create or replace function app.recurring_charge_provider_usable(p_provider text) returns boolean
language sql stable security definer
set search_path = ''
as $$
  select coalesce(p_provider = 'fake'
                  and coalesce((select s.value from app.settings s where s.key = 'recurring_charge_fake'), '') = 'on', false)
$$;
revoke all on function app.recurring_charge_provider_usable(text) from public, anon, authenticated, service_role;

-- = pageHosts of the adapter (src/features/payment-links/providers/fake.ts); a page on any other host is never kept or shown
create or replace function app.recurring_charge_page_hosts(p_provider text) returns text[]
language sql immutable
set search_path = ''
as $$
  select case p_provider when 'fake' then array['pay.fake-payments.invalid'] else array[]::text[] end
$$;
revoke all on function app.recurring_charge_page_hosts(text) from public, anon, authenticated, service_role;

-- the three keys of an automatic charge
create or replace function app.recurring_charge_keys_ok(p_org uuid) returns boolean
language sql stable security definer
set search_path = ''
as $$
  select app.org_has_feature(p_org, 'recurring_billing') and app.org_has_feature(p_org, 'recurring_auto_charge')
         and app.org_has_feature(p_org, 'payments')
$$;
revoke all on function app.recurring_charge_keys_ok(uuid) from public, anon, authenticated, service_role;

-- ----------------------------------------------------------------------------
-- public.recurring_charge_methods: one per billing (server-written)
-- ----------------------------------------------------------------------------
create table if not exists public.recurring_charge_methods (
  id               uuid primary key default gen_random_uuid(),
  organization_id  uuid not null references public.organizations (id) on delete cascade,
  billing_id       uuid not null,
  provider         text not null check (provider in ('fake')),
  -- the billing is charged automatically each cycle (needs a saved card)
  enabled          boolean not null default false,
  -- the saved card, for display only (SUB-07: never the card number)
  card_last4       text check (card_last4 ~ '^[0-9]{4}$'),
  card_exp_month   smallint check (card_exp_month between 1 and 12),
  card_exp_year    smallint check (card_exp_year between 2000 and 2100),
  card_saved_at    timestamptz,
  -- the state of the provider's hosted page last made for the customer (a person's click, or the server after a failed
  -- charge); its address is never here (review 7: only payment recorders read it, through public.recurring_charge_page_link,
  -- from app.recurring_charge_setups, so it never reaches every member nor the audit log)
  page_status      text check (page_status in ('pending', 'ready', 'failed', 'saved')),
  page_at          timestamptz,
  enabled_at       timestamptz,
  enabled_by       uuid references auth.users (id) on delete set null,
  -- review 5: when a person last switched it off; a card saved from a page made before that never switches it back on
  disabled_at      timestamptz,
  created_at       timestamptz not null default now(),
  updated_at       timestamptz not null default now(),
  unique (organization_id, id),
  constraint recurring_charge_methods_one unique (organization_id, billing_id),
  constraint recurring_charge_methods_billing_fk foreign key (organization_id, billing_id)
    references public.recurring_billings (organization_id, id) on delete cascade,
  constraint recurring_charge_methods_card_shape
    check (num_nonnulls(card_last4, card_exp_month, card_exp_year, card_saved_at) in (0, 4)),
  constraint recurring_charge_methods_enabled_card check (not enabled or card_saved_at is not null)
);

alter table public.recurring_charge_methods enable row level security;
revoke all on public.recurring_charge_methods from anon, authenticated;
grant select on public.recurring_charge_methods to authenticated;

do $$
begin
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'recurring_charge_methods'
                   and policyname = 'recurring_charge_methods_select') then
    -- follows the billing (its own select policy: the customer the caller reads)
    create policy recurring_charge_methods_select on public.recurring_charge_methods for select to authenticated
      using (app.is_member(organization_id)
             and exists (select 1 from public.recurring_billings b
                          where b.organization_id = recurring_charge_methods.organization_id
                            and b.id = recurring_charge_methods.billing_id));
  end if;
end;
$$;

create or replace trigger recurring_charge_methods_touch before update on public.recurring_charge_methods
  for each row execute function app.touch_row();
create or replace trigger recurring_charge_methods_audit after insert or update or delete on public.recurring_charge_methods
  for each row execute function app.audit_row();

-- ----------------------------------------------------------------------------
-- The token (no grants): INT-02 ciphertext only, bound to the setup request that saved it (token_ref)
-- ----------------------------------------------------------------------------
create table if not exists app.recurring_charge_tokens (
  billing_id        uuid primary key,
  organization_id   uuid not null,
  provider          text not null,
  token_ciphertext  text not null check (char_length(token_ciphertext) <= 12000),
  token_ref         uuid not null,
  saved_at          timestamptz not null default now(),
  constraint recurring_charge_tokens_billing_fk foreign key (organization_id, billing_id)
    references public.recurring_billings (organization_id, id) on delete cascade
);
create index if not exists recurring_charge_tokens_billing_idx on app.recurring_charge_tokens (organization_id, billing_id);
alter table app.recurring_charge_tokens enable row level security;
revoke all on app.recurring_charge_tokens from public, anon, authenticated, service_role;

-- ----------------------------------------------------------------------------
-- The setup requests of the provider's hosted card page (no grants): the request's id is the provider's reference
-- ----------------------------------------------------------------------------
create table if not exists app.recurring_charge_setups (
  id                uuid primary key default gen_random_uuid(),
  organization_id   uuid not null,
  billing_id        uuid not null,
  -- the person who asked for the page (null = the server, after a failed charge)
  requested_by      uuid,
  idempotency_key   uuid,
  -- the failed charge a server page was made for
  charge_id         uuid,
  -- the job that makes a person's page (payload {setup_id})
  job_id            uuid,
  provider          text not null,
  status            text not null default 'pending' check (status in ('pending', 'page_ready', 'failed', 'saved')),
  provider_page_id  text check (provider_page_id is null or provider_page_id ~ '^[A-Za-z0-9_.:-]{1,128}$'),
  hosted_url        text check (hosted_url is null or (char_length(hosted_url) <= 2000 and hosted_url ~ '^https://')),
  error_code        text,
  created_at        timestamptz not null default now(),
  finished_at       timestamptz,
  constraint recurring_charge_setups_billing_fk foreign key (organization_id, billing_id)
    references public.recurring_billings (organization_id, id) on delete cascade
);
create index if not exists recurring_charge_setups_billing_idx on app.recurring_charge_setups (organization_id, billing_id, created_at);
create unique index if not exists recurring_charge_setups_key on app.recurring_charge_setups (organization_id, requested_by, idempotency_key)
  where idempotency_key is not null;
create unique index if not exists recurring_charge_setups_charge on app.recurring_charge_setups (charge_id) where charge_id is not null;
create index if not exists recurring_charge_setups_person_idx on app.recurring_charge_setups (requested_by, created_at);
alter table app.recurring_charge_setups enable row level security;
revoke all on app.recurring_charge_setups from public, anon, authenticated, service_role;

-- ----------------------------------------------------------------------------
-- public.recurring_charges: one row per charge attempt of a cycle (server-written)
-- ----------------------------------------------------------------------------
create table if not exists public.recurring_charges (
  id                  uuid primary key default gen_random_uuid(),
  organization_id     uuid not null references public.organizations (id) on delete cascade,
  billing_id          uuid not null,
  cycle_id            uuid not null,
  -- 1 = the cycle's charge; 2, 3, 4 = the retries on days 1, 3 and 7 after the first failure (SUB-08)
  attempt             smallint not null check (attempt between 1 and 4),
  status              text not null default 'pending' check (status in ('pending', 'paid', 'failed', 'unrecorded', 'cancelled')),
  amount_agorot       bigint not null check (amount_agorot > 0),
  currency            text not null default 'ILS' check (currency = 'ILS'),
  provider            text not null check (provider in ('fake')),
  -- the business day it is charged on
  run_on              date not null,
  job_id              uuid,
  provider_payment_id text check (provider_payment_id is null or provider_payment_id ~ '^[A-Za-z0-9_.:-]{1,128}$'),
  error_code          text check (error_code is null or error_code ~ '^[A-Za-z0-9_.:-]{1,64}$'),
  -- what the provider's webhook later said about an unrecorded charge (staff check it there)
  provider_reported   text check (provider_reported in ('charged', 'declined', 'amount_mismatch')),
  payment_id          uuid,
  -- SUB-08: the rep's collection task of the cycle's first failure
  task_id             uuid,
  failure_handled_at  timestamptz,
  closed_by           uuid references auth.users (id) on delete set null,
  closed_at           timestamptz,
  close_outcome       text check (close_outcome in ('charged', 'not_charged')),
  finished_at         timestamptz,
  created_at          timestamptz not null default now(),
  updated_at          timestamptz not null default now(),
  unique (organization_id, id),
  constraint recurring_charges_once unique (cycle_id, attempt),
  constraint recurring_charges_billing_fk foreign key (organization_id, billing_id)
    references public.recurring_billings (organization_id, id) on delete cascade,
  constraint recurring_charges_cycle_fk foreign key (organization_id, cycle_id)
    references public.recurring_billing_cycles (organization_id, id) on delete cascade,
  constraint recurring_charges_payment_fk foreign key (organization_id, payment_id)
    references public.payments (organization_id, id) on delete set null (payment_id),
  constraint recurring_charges_task_fk foreign key (organization_id, task_id)
    references public.tasks (organization_id, id) on delete set null (task_id),
  constraint recurring_charges_closed_shape check ((close_outcome is null) = (closed_at is null))
);
create index if not exists recurring_charges_billing_idx on public.recurring_charges (organization_id, billing_id, created_at);
create index if not exists recurring_charges_cycle_idx on public.recurring_charges (organization_id, cycle_id);
create index if not exists recurring_charges_payment_idx on public.recurring_charges (organization_id, payment_id);
create index if not exists recurring_charges_task_idx on public.recurring_charges (organization_id, task_id);
create index if not exists recurring_charges_open_idx on public.recurring_charges (status) where status in ('pending', 'unrecorded');

alter table public.recurring_charges enable row level security;
revoke all on public.recurring_charges from anon, authenticated;
grant select on public.recurring_charges to authenticated;

do $$
begin
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'recurring_charges'
                   and policyname = 'recurring_charges_select') then
    create policy recurring_charges_select on public.recurring_charges for select to authenticated
      using (app.is_member(organization_id)
             and exists (select 1 from public.recurring_billings b
                          where b.organization_id = recurring_charges.organization_id and b.id = recurring_charges.billing_id));
  end if;
end;
$$;

create or replace trigger recurring_charges_touch before update on public.recurring_charges
  for each row execute function app.touch_row();
create or replace trigger recurring_charges_audit after insert or update of status, close_outcome on public.recurring_charges
  for each row execute function app.audit_row();

-- ----------------------------------------------------------------------------
-- The webhook's events (each once) and its minute counter (no grants)
-- ----------------------------------------------------------------------------
create table if not exists app.recurring_charge_webhook_events (
  provider    text not null,
  event_id    text not null,
  type        text not null,
  outcome     text,
  created_at  timestamptz not null default now(),
  primary key (provider, event_id)
);
alter table app.recurring_charge_webhook_events enable row level security;
revoke all on app.recurring_charge_webhook_events from public, anon, authenticated, service_role;

create table if not exists app.recurring_charge_webhook_minutes (
  slot    smallint primary key,
  minute  timestamptz not null,
  hits    integer not null
);
alter table app.recurring_charge_webhook_minutes enable row level security;
revoke all on app.recurring_charge_webhook_minutes from public, anon, authenticated, service_role;

-- ----------------------------------------------------------------------------
-- SUB-09: each notice once per billing, kind and day (no grants; cascades with the billing)
-- ----------------------------------------------------------------------------
create table if not exists app.recurring_billing_notices (
  billing_id       uuid not null,
  organization_id  uuid not null,
  kind             text not null check (kind in ('commitment_end', 'yearly_renewal', 'card_expiry')),
  on_date          date not null,
  sent_at          timestamptz not null default now(),
  primary key (billing_id, kind, on_date),
  constraint recurring_billing_notices_billing_fk foreign key (organization_id, billing_id)
    references public.recurring_billings (organization_id, id) on delete cascade
);
create index if not exists recurring_billing_notices_billing_idx on app.recurring_billing_notices (organization_id, billing_id);
alter table app.recurring_billing_notices enable row level security;
revoke all on app.recurring_billing_notices from public, anon, authenticated, service_role;

-- ----------------------------------------------------------------------------
-- Review 1: a cycle a payment recorder collected by hand ("נגבה ידנית, לעצור ניסיונות"): no further automatic try of it is
-- opened or charged (no grants; ids only; cascades with the cycle)
-- ----------------------------------------------------------------------------
create table if not exists app.recurring_cycle_stops (
  organization_id  uuid not null,
  cycle_id         uuid not null,
  billing_id       uuid not null,
  stopped_by       uuid references auth.users (id) on delete set null,
  stopped_at       timestamptz not null default now(),
  primary key (organization_id, cycle_id),
  constraint recurring_cycle_stops_cycle_fk foreign key (organization_id, cycle_id)
    references public.recurring_billing_cycles (organization_id, id) on delete cascade,
  constraint recurring_cycle_stops_billing_fk foreign key (organization_id, billing_id)
    references public.recurring_billings (organization_id, id) on delete cascade
);
create index if not exists recurring_cycle_stops_billing_idx on app.recurring_cycle_stops (organization_id, billing_id);
alter table app.recurring_cycle_stops enable row level security;
revoke all on app.recurring_cycle_stops from public, anon, authenticated, service_role;

-- ----------------------------------------------------------------------------
-- The job kind: recurring.charge with {charge_id} only
-- ----------------------------------------------------------------------------
create or replace function app.job_kinds() returns text[]
language sql immutable
set search_path = ''
as $$ select array['message.send', 'import.run', 'export.run', 'digest.send', 'report.send', 'invite.send', 'invoice.issue',
                   'payment_link.create', 'payment_link.refund', 'signup.send', 'billing.charge',
                   'documents.pull', 'documents.import', 'waitlist.send', 'billing.notice',
                   'computed.refresh', 'computed.number', 'webhook.deliver', 'ai.step', 'whatsapp.media',
                   'ads.event', 'ads.spend', 'recurring.charge']::text[] $$;
revoke all on function app.job_kinds() from public, anon, authenticated;

insert into app.job_kind_seen (kind) select k from unnest(app.job_kinds()) k on conflict (kind) do nothing;

-- app.job_payload_ok: 021522's body plus one branch, exactly {charge_id} or {setup_id} for recurring.charge
CREATE OR REPLACE FUNCTION app.job_payload_ok(p_kind text, p_payload jsonb)
 RETURNS boolean
 LANGUAGE sql
 IMMUTABLE
 SET search_path TO ''
AS $function$
  select case
    when p_payload is null or jsonb_typeof(p_payload) <> 'object' then false
    when p_kind = 'message.send' then
      coalesce(
        (select bool_and(k in ('channel', 'lead_id', 'contact_id', 'event_at', 'message_type', 'template_id', 'punch_card_id',
                               'meeting_id', 'deal_id', 'file_ids', 'library_file_ids',
                               'reply_to_user_id', 'sent_by_user_id', 'automation_id', 'pressed_by_user_id',
                               'sender_check_id', 'signature_document_id', 'form_submission_id',
                               'collection_document_id', 'review_request_id', 'quote_id', 'document_id'))
           from jsonb_object_keys(p_payload) k), false)
      and jsonb_typeof(p_payload -> 'channel') = 'string'
      and (p_payload ->> 'channel') in ('email', 'sms', 'whatsapp')
      -- SMS-01b (owner (211) א): the code that verifies the business's sender number goes to the business's own phone, named by
      -- its check row (public.sms_sender_verify_start), never to a lead or a contact: sms, verification_code, nothing a record carries
      and (case when p_payload ? 'sender_check_id' then
             not (p_payload ? 'lead_id') and not (p_payload ? 'contact_id')
             and jsonb_typeof(p_payload -> 'sender_check_id') = 'string'
             and (p_payload ->> 'sender_check_id') ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
             and (p_payload ->> 'channel') = 'sms' and (p_payload ->> 'message_type') is not distinct from 'verification_code'
             and not (p_payload ?| array['template_id', 'punch_card_id', 'meeting_id', 'deal_id', 'event_at', 'sent_by_user_id',
                                         'automation_id', 'pressed_by_user_id', 'signature_document_id',
                                         'collection_document_id'])
           else
             -- review (7): on sms a verification code is only a sender check's
             ((p_payload ->> 'channel') <> 'sms' or (p_payload ->> 'message_type') is distinct from 'verification_code')
             and ((p_payload ? 'lead_id') <> (p_payload ? 'contact_id'))
             and jsonb_typeof(coalesce(p_payload -> 'lead_id', p_payload -> 'contact_id')) = 'string'
             and coalesce(p_payload ->> 'lead_id', p_payload ->> 'contact_id')
                 ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
           end)
      -- CNS-07: the message's type, from the closed list (enqueue_job requires it; a job queued before 021147 has none and is
      -- judged as marketing)
      and (not (p_payload ? 'message_type')
           or (jsonb_typeof(p_payload -> 'message_type') = 'string'
               and (p_payload ->> 'message_type') = any (app.message_types())))
      -- MSG-02 (103): the template the message is made from, so a refusal names it
      and (not (p_payload ? 'template_id')
           or (jsonb_typeof(p_payload -> 'template_id') = 'string'
               and (p_payload ->> 'template_id') ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'))
      -- PKG-03: the punch card a punch_card_notice is about (the sender fills its name, entries and date)
      and (not (p_payload ? 'punch_card_id')
           or (jsonb_typeof(p_payload -> 'punch_card_id') = 'string'
               and (p_payload ->> 'punch_card_id') ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'))
      -- CAL-12: the meeting a meeting_reminder is about (the sender re-reads it and fills its date, time and location)
      and (not (p_payload ? 'meeting_id')
           or (jsonb_typeof(p_payload -> 'meeting_id') = 'string'
               and (p_payload ->> 'meeting_id') ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'))
      -- SGN-03 (owner (249) א): the document for signature a requested_document reminder is about (the sender re-reads it)
      and (not (p_payload ? 'signature_document_id')
           or (jsonb_typeof(p_payload -> 'signature_document_id') = 'string'
               and (p_payload ->> 'signature_document_id') ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
               and (p_payload ->> 'message_type') is not distinct from 'requested_document'))
      -- COL-07: the debt document a collection reminder to the customer is about (the sender re-reads it); collection only,
      -- on a contact, by SMS or email
      and (not (p_payload ? 'collection_document_id')
           or (jsonb_typeof(p_payload -> 'collection_document_id') = 'string'
               and (p_payload ->> 'collection_document_id') ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
               and (p_payload ->> 'message_type') is not distinct from 'collection'
               and p_payload ? 'contact_id'
               and (p_payload ->> 'channel') in ('email', 'sms')))
      -- SPD-04 (owner (80) א): the form submission an instant reply answers (the sender re-reads the address typed there)
      and (not (p_payload ? 'form_submission_id')
           or (jsonb_typeof(p_payload -> 'form_submission_id') = 'string'
               and (p_payload ->> 'form_submission_id') ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
               and (p_payload ->> 'message_type') is not distinct from 'instant_reply'
               and not (p_payload ?| array['deal_id', 'file_ids', 'library_file_ids', 'reply_to_user_id', 'sent_by_user_id',
                                           'automation_id', 'pressed_by_user_id', 'sender_check_id'])))
      -- RET-02: the review request a message is (the sender re-reads it and the business's settings); review_request only, on a
      -- contact or (owner (309) ב) a lead, by SMS or email, with no files, reply-to person, sender or rule
      and (not (p_payload ? 'review_request_id')
           or (jsonb_typeof(p_payload -> 'review_request_id') = 'string'
               and (p_payload ->> 'review_request_id') ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
               and (p_payload ->> 'message_type') is not distinct from 'review_request'
               and (p_payload ? 'contact_id' or p_payload ? 'lead_id')
               and (p_payload ->> 'channel') in ('email', 'sms')
               and not (p_payload ?| array['file_ids', 'library_file_ids', 'reply_to_user_id', 'sent_by_user_id',
                                           'automation_id', 'pressed_by_user_id', 'sender_check_id'])))
      -- QUO-18: the quote a requested_document is (the sender re-reads it and mints its link); to a contact, by email or SMS,
      -- with no files, rule, button, sender check or other subject
      and (not (p_payload ? 'quote_id')
           or (jsonb_typeof(p_payload -> 'quote_id') = 'string'
               and (p_payload ->> 'quote_id') ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
               and (p_payload ->> 'message_type') is not distinct from 'requested_document'
               and p_payload ? 'contact_id'
               and (p_payload ->> 'channel') in ('email', 'sms')
               and not (p_payload ?| array['deal_id', 'file_ids', 'library_file_ids', 'automation_id', 'pressed_by_user_id',
                                           'sender_check_id', 'signature_document_id', 'collection_document_id',
                                           'form_submission_id', 'review_request_id', 'punch_card_id', 'meeting_id'])))
      -- DOC-15 part 3: the accounting document a requested_document is (the email composer re-reads it and mints its link);
      -- to a contact, by email (or, automatically, by SMS: owner (453) ב), with no files, rule, button, deal, event time,
      -- sender check or other subject
      and (not (p_payload ? 'document_id')
           or (jsonb_typeof(p_payload -> 'document_id') = 'string'
               and (p_payload ->> 'document_id') ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
               and (p_payload ->> 'message_type') is not distinct from 'requested_document'
               and p_payload ? 'contact_id'
               -- owner (453) ב: by email, or by SMS (automatic only: no person sends a document's SMS)
               and ((p_payload ->> 'channel') = 'email'
                    or ((p_payload ->> 'channel') = 'sms' and not (p_payload ? 'reply_to_user_id')))
               and not (p_payload ?| array['deal_id', 'file_ids', 'library_file_ids', 'automation_id', 'pressed_by_user_id',
                                           'sent_by_user_id', 'sender_check_id', 'signature_document_id', 'collection_document_id',
                                           'form_submission_id', 'review_request_id', 'punch_card_id', 'meeting_id', 'quote_id',
                                           'event_at'])))
      and (not (p_payload ? 'event_at')
           or (jsonb_typeof(p_payload -> 'event_at') = 'string'
               and (p_payload ->> 'event_at')
                   ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}(:[0-9]{2}([.][0-9]{1,6})?)?(Z|[+-][0-9]{2}:[0-9]{2})$'))
      -- EML-02: an email from a record's card: the deal it was sent from (with the deal's contact as the record), the record
      -- files attached and the person who sent it (the reply-to address), ids only and email only
      -- SMS-02: deal_id also on an SMS from a deal's card or a deal rule
      and (not (p_payload ? 'deal_id')
           or (jsonb_typeof(p_payload -> 'deal_id') = 'string'
               and (p_payload ->> 'deal_id') ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
               and p_payload ? 'contact_id'))
      and (not (p_payload ? 'reply_to_user_id')
           or (jsonb_typeof(p_payload -> 'reply_to_user_id') = 'string'
               and (p_payload ->> 'reply_to_user_id') ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'))
      and (not (p_payload ? 'file_ids')
           or (jsonb_typeof(p_payload -> 'file_ids') = 'array'
               and jsonb_array_length(p_payload -> 'file_ids') between 1 and 5
               and coalesce((select bool_and(jsonb_typeof(f) = 'string'
                                             and (f #>> '{}') ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$')
                               from jsonb_array_elements(p_payload -> 'file_ids') f), false)
               and (select count(distinct f #>> '{}') from jsonb_array_elements(p_payload -> 'file_ids') f)
                   = jsonb_array_length(p_payload -> 'file_ids')))
      and (not (p_payload ? 'library_file_ids')
           or (jsonb_typeof(p_payload -> 'library_file_ids') = 'array'
               and jsonb_array_length(p_payload -> 'library_file_ids') between 1 and 5
               and coalesce((select bool_and(jsonb_typeof(f) = 'string'
                                             and (f #>> '{}') ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$')
                               from jsonb_array_elements(p_payload -> 'library_file_ids') f), false)
               and (select count(distinct f #>> '{}') from jsonb_array_elements(p_payload -> 'library_file_ids') f)
                   = jsonb_array_length(p_payload -> 'library_file_ids')))
      -- the two kinds together: at most 5 files on one email
      and (case when jsonb_typeof(p_payload -> 'file_ids') = 'array' then jsonb_array_length(p_payload -> 'file_ids') else 0 end
           + case when jsonb_typeof(p_payload -> 'library_file_ids') = 'array' then jsonb_array_length(p_payload -> 'library_file_ids') else 0 end) <= 5
      and ((not (p_payload ? 'file_ids') and not (p_payload ? 'library_file_ids') and not (p_payload ? 'reply_to_user_id'))
           or (p_payload ->> 'channel') = 'email')
      -- WA-03 outbound: a person's WhatsApp from a deal's card names the deal too
      and (not (p_payload ? 'deal_id') or (p_payload ->> 'channel') in ('email', 'sms', 'whatsapp'))
      -- SMS-02: the person who sent an SMS from a card, or the rule that queued it; sms only, never both
      and (not (p_payload ? 'sent_by_user_id')
           or (jsonb_typeof(p_payload -> 'sent_by_user_id') = 'string'
               and (p_payload ->> 'sent_by_user_id') ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'))
      and (not (p_payload ? 'automation_id')
           or (jsonb_typeof(p_payload -> 'automation_id') = 'string'
               and (p_payload ->> 'automation_id') ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'))
      and not ((p_payload ? 'sent_by_user_id') and (p_payload ? 'automation_id'))
      -- review (7): the person who pressed a button rule's SMS (counted in their hourly cap); only with automation_id
      and (not (p_payload ? 'pressed_by_user_id')
           or ((p_payload ? 'automation_id') and jsonb_typeof(p_payload -> 'pressed_by_user_id') = 'string'
               and (p_payload ->> 'pressed_by_user_id') ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'))
      -- AUT-08: sent_by_user_id stays sms only; automation_id (and so pressed_by_user_id) on sms and email
      -- WA-03 outbound (owner (761) א): sent_by_user_id also names the person who sent a WhatsApp from a card
      and (not (p_payload ? 'sent_by_user_id') or (p_payload ->> 'channel') in ('sms', 'whatsapp'))
      and (not (p_payload ? 'automation_id') or (p_payload ->> 'channel') in ('sms', 'email'))
      -- AUT-08: an automation's email has no reply-to person and no attachments
      and not ((p_payload ? 'automation_id') and (p_payload ?| array['reply_to_user_id', 'file_ids', 'library_file_ids']))
    -- IMP-04 (owner (155) א): the order and the person who made it, nothing else
    -- (never null: a missing key is false, not unknown, so the check constraint and enqueue_job refuse it)
    when p_kind in ('import.run', 'export.run') then
      coalesce(
        coalesce((select bool_and(k in ('request_id', 'user_id')) from jsonb_object_keys(p_payload) k), false)
        and jsonb_typeof(p_payload -> 'request_id') = 'string'
        and jsonb_typeof(p_payload -> 'user_id') = 'string'
        and (p_payload ->> 'request_id') ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
        and (p_payload ->> 'user_id') ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$',
        false)
    -- USR-11 / WAB-03 (owner (267) א): the person, the business, the kind of summary and the business day, nothing else
    when p_kind = 'digest.send' then
      coalesce(
        coalesce((select bool_and(k in ('user_id', 'organization_id', 'digest_kind', 'day')) from jsonb_object_keys(p_payload) k), false)
        and (select count(*) from jsonb_object_keys(p_payload)) = 4
        and jsonb_typeof(p_payload -> 'user_id') = 'string'
        and jsonb_typeof(p_payload -> 'organization_id') = 'string'
        and jsonb_typeof(p_payload -> 'digest_kind') = 'string'
        and jsonb_typeof(p_payload -> 'day') = 'string'
        and (p_payload ->> 'user_id') ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
        and (p_payload ->> 'organization_id') ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
        and (p_payload ->> 'digest_kind') in ('manager', 'personal')
        and (p_payload ->> 'day') ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$',
        false)
    -- RPT-03 (owner (386) א): the schedule, the recipient and the business day, nothing else
    when p_kind = 'report.send' then
      coalesce(
        coalesce((select bool_and(k in ('schedule_id', 'user_id', 'day')) from jsonb_object_keys(p_payload) k), false)
        and (select count(*) from jsonb_object_keys(p_payload)) = 3
        and jsonb_typeof(p_payload -> 'schedule_id') = 'string'
        and jsonb_typeof(p_payload -> 'user_id') = 'string'
        and jsonb_typeof(p_payload -> 'day') = 'string'
        and (p_payload ->> 'schedule_id') ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
        and (p_payload ->> 'user_id') ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
        and (p_payload ->> 'day') ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$',
        false)
    -- USR-09 (owner (387) א): the invitation and the person who asked to send it, nothing else (never the token)
    when p_kind = 'invite.send' then
      coalesce(
        coalesce((select bool_and(k in ('invitation_id', 'requested_by')) from jsonb_object_keys(p_payload) k), false)
        and (select count(*) from jsonb_object_keys(p_payload)) = 2
        and jsonb_typeof(p_payload -> 'invitation_id') = 'string'
        and jsonb_typeof(p_payload -> 'requested_by') = 'string'
        and (p_payload ->> 'invitation_id') ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
        and (p_payload ->> 'requested_by') ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$',
        false)
    -- DOC-07 (owner (398) א): the issue request's id, nothing else (the request itself stays in its own table)
    when p_kind = 'invoice.issue' then
      coalesce(
        coalesce((select bool_and(k = 'request_id') from jsonb_object_keys(p_payload) k), false)
        and (select count(*) from jsonb_object_keys(p_payload)) = 1
        and jsonb_typeof(p_payload -> 'request_id') = 'string'
        and (p_payload ->> 'request_id') ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$',
        false)
    -- LNK-02 (owner (394) א): the payment link's id, nothing else (the link itself stays in its own table)
    when p_kind = 'payment_link.create' then
      coalesce(
        coalesce((select bool_and(k = 'link_id') from jsonb_object_keys(p_payload) k), false)
        and (select count(*) from jsonb_object_keys(p_payload)) = 1
        and jsonb_typeof(p_payload -> 'link_id') = 'string'
        and (p_payload ->> 'link_id') ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$',
        false)
    -- LNK-07 (owner (394) א): the refund request's id, nothing else (the request stays in its own table)
    when p_kind = 'payment_link.refund' then
      coalesce(
        coalesce((select bool_and(k = 'request_id') from jsonb_object_keys(p_payload) k), false)
        and (select count(*) from jsonb_object_keys(p_payload)) = 1
        and jsonb_typeof(p_payload -> 'request_id') = 'string'
        and (p_payload ->> 'request_id') ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$',
        false)
    -- WEB-05 (owner (418) ב): the business, its owner and which service email, nothing else (never an address or a text)
    when p_kind = 'signup.send' then
      coalesce(
        coalesce((select bool_and(k in ('organization_id', 'user_id', 'kind')) from jsonb_object_keys(p_payload) k), false)
        and (select count(*) from jsonb_object_keys(p_payload)) = 3
        and jsonb_typeof(p_payload -> 'organization_id') = 'string'
        and jsonb_typeof(p_payload -> 'user_id') = 'string'
        and jsonb_typeof(p_payload -> 'kind') = 'string'
        and (p_payload ->> 'organization_id') ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
        and (p_payload ->> 'user_id') ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
        and (p_payload ->> 'kind') in ('welcome', 'trial_ending'),
        false)
    -- BIL-04 (owner (419) א, (461) ב): one billing request (a charge, then its invoice), nothing else
    when p_kind = 'billing.charge' then
      coalesce(
        coalesce((select bool_and(k = 'request_id') from jsonb_object_keys(p_payload) k), false)
        and (select count(*) from jsonb_object_keys(p_payload)) = 1
        and jsonb_typeof(p_payload -> 'request_id') = 'string'
        and (p_payload ->> 'request_id') ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$',
        false)
    -- DOC-11 / DOC-12 (owner (270) (2) א): one pull of the provider's documents (its row id)
    when p_kind in ('documents.pull', 'documents.import') then
      coalesce(
        coalesce((select bool_and(k = 'pull_id') from jsonb_object_keys(p_payload) k), false)
        and (select count(*) from jsonb_object_keys(p_payload)) = 1
        and jsonb_typeof(p_payload -> 'pull_id') = 'string'
        and (p_payload ->> 'pull_id') ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$',
        false)
    -- LND-13 (owner (491) א): one row of the landing page's notify-me list (its id), nothing else (never the address)
    when p_kind = 'waitlist.send' then
      coalesce(
        coalesce((select bool_and(k = 'waitlist_id') from jsonb_object_keys(p_payload) k), false)
        and (select count(*) from jsonb_object_keys(p_payload)) = 1
        and jsonb_typeof(p_payload -> 'waitlist_id') = 'string'
        and (p_payload ->> 'waitlist_id') ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$',
        false)
    -- BIL-09 (owner (511) א): the failed billing request, the owner it goes to and which text, nothing else
    when p_kind = 'billing.notice' then
      coalesce(
        coalesce((select bool_and(k in ('request_id', 'user_id', 'kind')) from jsonb_object_keys(p_payload) k), false)
        and (select count(*) from jsonb_object_keys(p_payload)) = 3
        and jsonb_typeof(p_payload -> 'request_id') = 'string'
        and jsonb_typeof(p_payload -> 'user_id') = 'string'
        and jsonb_typeof(p_payload -> 'kind') = 'string'
        and (p_payload ->> 'request_id') ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
        and (p_payload ->> 'user_id') ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
        and (p_payload ->> 'kind') in ('charge_failed', 'renewal_failed', 'renewal_final'),
        false)
    -- FLD-12 (owner (542) ב): the record type to refresh, nothing else (the business is the job's own)
    when p_kind = 'computed.refresh' then
      coalesce(
        coalesce((select bool_and(k = 'object_type') from jsonb_object_keys(p_payload) k), false)
        and (select count(*) from jsonb_object_keys(p_payload)) = 1
        and jsonb_typeof(p_payload -> 'object_type') = 'string'
        and (p_payload ->> 'object_type') in ('lead', 'contact', 'company', 'deal'),
        false)
    -- FLD-12 (owner (540) ב): the numbering run's id, nothing else (the run itself stays in its own table)
    when p_kind = 'computed.number' then
      coalesce(
        coalesce((select bool_and(k = 'numbering_id') from jsonb_object_keys(p_payload) k), false)
        and (select count(*) from jsonb_object_keys(p_payload)) = 1
        and jsonb_typeof(p_payload -> 'numbering_id') = 'string'
        and (p_payload ->> 'numbering_id') ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$',
        false)
    -- API-04 (owner (636) א): one delivery of an outgoing webhook (its row id), nothing else (never the URL or the body)
    when p_kind = 'webhook.deliver' then
      coalesce(
        coalesce((select bool_and(k = 'delivery_id') from jsonb_object_keys(p_payload) k), false)
        and (select count(*) from jsonb_object_keys(p_payload)) = 1
        and jsonb_typeof(p_payload -> 'delivery_id') = 'string'
        and (p_payload ->> 'delivery_id') ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$',
        false)
    -- AUT-14 (owner (707) א): the rule, the run, the step (md5 of its JSON), the record type and the record, nothing else
    when p_kind = 'ai.step' then
      coalesce(
        coalesce((select bool_and(k in ('automation_id', 'run_id', 'step_key', 'entity_type', 'record_id'))
                    from jsonb_object_keys(p_payload) k), false)
        and (select count(*) from jsonb_object_keys(p_payload)) = 5
        and jsonb_typeof(p_payload -> 'automation_id') = 'string'
        and jsonb_typeof(p_payload -> 'run_id') = 'string'
        and jsonb_typeof(p_payload -> 'step_key') = 'string'
        and jsonb_typeof(p_payload -> 'entity_type') = 'string'
        and jsonb_typeof(p_payload -> 'record_id') = 'string'
        and (p_payload ->> 'automation_id') ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
        and (p_payload ->> 'run_id') ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
        and (p_payload ->> 'step_key') ~ '^[0-9a-f]{32}$'
        and (p_payload ->> 'entity_type') in ('lead', 'contact', 'deal')
        and (p_payload ->> 'record_id') ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$',
        false)
    -- WA-05 (owner (769) א): one inbound media item to download (its media row's id), nothing else
    when p_kind = 'whatsapp.media' then
      coalesce(
        coalesce((select bool_and(k = 'media_row_id') from jsonb_object_keys(p_payload) k), false)
        and (select count(*) from jsonb_object_keys(p_payload)) = 1
        and jsonb_typeof(p_payload -> 'media_row_id') = 'string'
        and (p_payload ->> 'media_row_id') ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$',
        false)
    -- ADS-02 .. ADS-05 (owner (781) א): one conversion event to an ad platform (its row id), nothing else
    when p_kind = 'ads.event' then
      coalesce(
        coalesce((select bool_and(k = 'event_id') from jsonb_object_keys(p_payload) k), false)
        and (select count(*) from jsonb_object_keys(p_payload)) = 1
        and jsonb_typeof(p_payload -> 'event_id') = 'string'
        and (p_payload ->> 'event_id') ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$',
        false)
    -- ADS-04 (owner (781) א): one day's spend pull of an ad account (its pull row id), nothing else
    when p_kind = 'ads.spend' then
      coalesce(
        coalesce((select bool_and(k = 'pull_id') from jsonb_object_keys(p_payload) k), false)
        and (select count(*) from jsonb_object_keys(p_payload)) = 1
        and jsonb_typeof(p_payload -> 'pull_id') = 'string'
        and (p_payload ->> 'pull_id') ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$',
        false)
    -- SUB-06 / SUB-07 (owner (780) א): one automatic charge of a recurring billing cycle (its charge row's id), or one hosted
    -- card page a person asked for (its setup request's id); exactly one of the two, nothing else
    when p_kind = 'recurring.charge' then
      coalesce(
        (select count(*) from jsonb_object_keys(p_payload)) = 1
        and ((jsonb_typeof(p_payload -> 'charge_id') = 'string'
              and (p_payload ->> 'charge_id') ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$')
             or (jsonb_typeof(p_payload -> 'setup_id') = 'string'
                 and (p_payload ->> 'setup_id') ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$')),
        false)
    else false
  end
$function$;
revoke all on function app.job_payload_ok(text, jsonb) from public, anon, authenticated;
