-- =============================================================================
-- BIL-02..BIL-07 (owner (419) א): Mexuz's own billing of the businesses, against a FAKE clearing provider. Part 1: tables
-- and the pure rules
-- =============================================================================
-- This is MEXUZ's billing of the business (plan, cycle, seats), never the business's own money (accounting_documents,
-- payments, payment links). Owner, 18 November 2026: the provider will be Grow, by tokens; until its keys exist only the
-- fake adapter runs (src/features/subscription-billing/providers/), refused on a Vercel production or preview deployment.
--
-- Tables (schema app, RLS on, no grants; read and written only through the definer functions of 021347-021348):
-- * app.billing_accounts: one row per business: the saved payment method (the provider's TOKEN as INT-02 ciphertext only,
--   the envelope made by the app with PROVIDER_SECRETS_KEY; the card's last four digits and expiry for display only), the
--   billing day of the month (anchor_day) and the change scheduled for the next cycle (BIL-05 fewer seats, BIL-06 a downgrade,
--   a cycle change).
-- * app.billing_requests: one row per thing asked of the provider: `setup` (the hosted page that saves a payment method,
--   BIL-03; owner (461) ב: made by a direct server call under the owner's own session, never through the queue) or `charge`
--   (BIL-04 renewal, a first purchase, BIL-05 added seats, BIL-06 upgrade). Owner (458) ב: a failed renewal is tried again,
--   3 tries within 3 days (`attempt`), each try its own request. The ROW'S ID is the provider's
--   idempotency key. At most one renewal per business and cycle that is not failed or released (partial unique index
--   billing_requests_one_renewal), and at most one open charge per business (billing_requests_one_open_charge), so the same
--   cycle is never charged twice. A charge that may have reached the provider ends `unrecorded` and is never tried again
--   blindly: platform staff close it after checking at the provider (public.platform_billing_close, 021348).
-- * app.billing_invoices: Mexuz's own invoice for every charge (BIL-07), numbered gap-free (app.billing_invoice_counter), with
--   a snapshot of the business's name and tax id. Kept when the business is deleted (BIL-11: no foreign key to the business,
--   so ADM-03's purge does not cascade into it).
-- * app.billing_webhook_events / app.billing_webhook_minutes: each provider event once; 3,000 events a minute in total.
--
-- Pure rules, mirrored in src/features/subscription-billing/rules.ts and checked against the shared fixture
-- tests/unit/fixtures/billing-rules.json by tests/unit/subscription-billing-rules.test.ts and tests/db/396:
-- * app.billing_price(monthly, annual, unit, cycle, seats): a full period, before VAT. monthly = the monthly price; annual =
--   12 x the annual price (plans.price_annual_agorot is the monthly figure when paid yearly, owner (338) ב); a `seat` plan
--   times the seats.
-- * app.billing_period_end(start, cycle, anchor_day): 1 or 12 months after the start, on the billing day (clamped to the
--   month's last day, so 31 January runs to 28 February and then 31 March).
-- * app.billing_prorate(full, total_days, days_left): lead's choice: whole days in the business's zone, the full period's
--   amount x days left / days in the period, rounded half up (agorot).
-- * app.billing_vat(net, rate_bp): VAT on the net, rounded half up once per charge (Mexuz charges VAT at
--   app.vat_rate_at(the charge's day)).
-- Every statement is safe to run twice. No drop statement, no row removal.

-- ----------------------------------------------------------------------------
-- The pure rules
-- ----------------------------------------------------------------------------
create or replace function app.billing_price(p_monthly bigint, p_annual bigint, p_unit text, p_cycle text, p_seats integer)
returns bigint
language sql immutable
set search_path = ''
as $$
  select case
    when p_monthly is null or p_annual is null or p_unit is null or p_cycle is null or p_seats is null or p_seats < 1
         or p_monthly < 0 or p_annual < 0 or p_unit not in ('org', 'seat') or p_cycle not in ('monthly', 'annual') then null
    else (case when p_cycle = 'monthly' then p_monthly else p_annual * 12 end) * (case when p_unit = 'seat' then p_seats else 1 end)
  end
$$;
revoke all on function app.billing_price(bigint, bigint, text, text, integer) from public, anon, authenticated, service_role;

create or replace function app.billing_period_end(p_start date, p_cycle text, p_anchor integer) returns date
language sql immutable
set search_path = ''
as $$
  select case
    when p_start is null or p_cycle is null or p_cycle not in ('monthly', 'annual') or p_anchor is null or p_anchor not between 1 and 31 then null
    else (x.m + (least(p_anchor, extract(day from (x.m + interval '1 month' - interval '1 day'))::integer) - 1))::date
  end
  from (select (date_trunc('month', p_start::timestamp) + make_interval(months => case when p_cycle = 'annual' then 12 else 1 end))::date as m) x
$$;
revoke all on function app.billing_period_end(date, text, integer) from public, anon, authenticated, service_role;

create or replace function app.billing_prorate(p_full bigint, p_total_days integer, p_days_left integer) returns bigint
language sql immutable
set search_path = ''
as $$
  select case
    when p_full is null or p_total_days is null or p_days_left is null or p_total_days < 1 or p_full < 0 then null
    else (p_full * greatest(least(p_days_left, p_total_days), 0) * 2 + p_total_days) / (2::bigint * p_total_days)
  end
$$;
revoke all on function app.billing_prorate(bigint, integer, integer) from public, anon, authenticated, service_role;

create or replace function app.billing_vat(p_net bigint, p_rate_bp integer) returns bigint
language sql immutable
set search_path = ''
as $$
  select case when p_net is null or p_rate_bp is null or p_net < 0 or p_rate_bp < 0 then null
              else (p_net * p_rate_bp * 2 + 10000) / 20000 end
$$;
revoke all on function app.billing_vat(bigint, integer) from public, anon, authenticated, service_role;

-- ----------------------------------------------------------------------------
-- Tables
-- ----------------------------------------------------------------------------
create table if not exists app.billing_accounts (
  organization_id  uuid primary key references public.organizations (id) on delete cascade,
  provider         text check (provider is null or provider in ('fake')),
  -- INT-02: the provider's token, encrypted by the app (envelope ps1.<version>.<iv>.<ciphertext>.<tag>); the database never
  -- sees it plain. The envelope's additional data names token_ref (the setup request that saved it).
  token_ciphertext text check (token_ciphertext is null
                               or (char_length(token_ciphertext) <= 12000
                                   and token_ciphertext ~ '^ps1\.[0-9]{1,4}\.[A-Za-z0-9_-]{16}\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]{22}$')),
  token_ref        uuid,
  card_last4       text check (card_last4 is null or card_last4 ~ '^[0-9]{4}$'),
  card_exp_month   smallint check (card_exp_month is null or card_exp_month between 1 and 12),
  card_exp_year    smallint check (card_exp_year is null or card_exp_year between 2000 and 2100),
  token_set_at     timestamptz,
  token_set_by     uuid,
  anchor_day       smallint check (anchor_day is null or anchor_day between 1 and 31),
  -- the change that starts with the next cycle (BIL-05 fewer seats, BIL-06 a downgrade, a cycle change)
  next_plan_key    text references public.plans (key),
  next_seats       integer check (next_seats is null or next_seats between 1 and 10000),
  next_cycle       text check (next_cycle is null or next_cycle in ('monthly', 'annual')),
  next_set_at      timestamptz,
  next_set_by      uuid,
  -- owner (459) ב: when billing itself closed the business (the last failed renewal try made it read-only); a payment opens
  -- it again only while no staff status assignment came after (app.billing_reopen)
  payment_closed_at timestamptz,
  -- delta review M1: when Mexuz staff asked billing to try a cycle again after failures on our side (platform_billing_resume);
  -- only our failures after it count toward the 3-day stop
  our_failures_resumed_at timestamptz,
  updated_at       timestamptz not null default now(),
  constraint billing_accounts_token_shape check (
    (token_ciphertext is null and token_ref is null and card_last4 is null and card_exp_month is null and card_exp_year is null)
    or (token_ciphertext is not null and provider is not null and token_ref is not null and token_set_at is not null))
);
create index if not exists billing_accounts_next_plan_idx on app.billing_accounts (next_plan_key);
alter table app.billing_accounts enable row level security;
revoke all on app.billing_accounts from public, anon, authenticated, service_role;

create table if not exists app.billing_requests (
  id                  uuid primary key default gen_random_uuid(),
  organization_id     uuid not null references public.organizations (id) on delete cascade,
  kind                text not null check (kind in ('setup', 'charge')),
  purpose             text not null check (purpose in ('method', 'purchase', 'seats', 'upgrade', 'renewal')),
  -- a person's request: one per key (a double submit or a reload answers the same request); a renewal has none
  idempotency_key     uuid,
  -- owner (458) ב: a renewal is tried up to 3 times within 3 days, each try its own request (its own idempotency key)
  attempt             smallint not null default 1 check (attempt between 1 and 3),
  status              text not null default 'pending'
                        check (status in ('pending', 'page_ready', 'saved', 'paid', 'failed', 'unrecorded', 'released')),
  -- what the charge buys (charge only)
  plan_key            text references public.plans (key),
  billing_cycle       text check (billing_cycle is null or billing_cycle in ('monthly', 'annual')),
  seats               integer check (seats is null or seats between 1 and 10000),
  period_start        date,
  period_end          date,
  -- the subscription the amount was computed from (a change in between ends the request `changed`)
  from_plan_key       text,
  from_seats          integer,
  from_period_end     date,
  net_agorot          bigint check (net_agorot is null or net_agorot >= 0),
  vat_rate_bp         integer check (vat_rate_bp is null or vat_rate_bp between 0 and 10000),
  vat_agorot          bigint check (vat_agorot is null or vat_agorot >= 0),
  total_agorot        bigint check (total_agorot is null or total_agorot >= 0),
  currency            text not null default 'ILS' check (currency = 'ILS'),
  provider            text check (provider is null or provider in ('fake')),
  provider_page_id    text check (provider_page_id is null or provider_page_id ~ '^[A-Za-z0-9_.:-]{1,128}$'),
  hosted_url          text check (hosted_url is null or (char_length(hosted_url) <= 2000 and hosted_url ~ '^https://[^\s]+$')),
  provider_payment_id text check (provider_payment_id is null or provider_payment_id ~ '^[A-Za-z0-9_.:-]{1,128}$'),
  error_code          text check (error_code is null or error_code ~ '^[A-Za-z0-9_.:-]{1,64}$'),
  -- what the provider's webhook said about an unrecorded charge (charged | declined | amount_mismatch), for platform staff
  provider_reported   text check (provider_reported is null or provider_reported in ('charged', 'declined', 'amount_mismatch')),
  requested_by        uuid references auth.users (id) on delete set null,
  job_id              uuid,
  created_at          timestamptz not null default now(),
  finished_at         timestamptz,
  closed_by           uuid references auth.users (id) on delete set null,
  closed_at           timestamptz,
  unique (organization_id, idempotency_key),
  constraint billing_requests_attempt_shape check (attempt = 1 or purpose = 'renewal'),
  constraint billing_requests_charge_shape check (
    kind = 'setup' and purpose = 'method' and plan_key is null and total_agorot is null
    or kind = 'charge' and purpose <> 'method' and plan_key is not null and billing_cycle is not null and seats is not null
       and period_start is not null and period_end is not null and period_end > period_start
       and net_agorot is not null and vat_rate_bp is not null and vat_agorot is not null
       and total_agorot = net_agorot + vat_agorot)
);
create index if not exists billing_requests_org_idx on app.billing_requests (organization_id, created_at desc);
create index if not exists billing_requests_plan_idx on app.billing_requests (plan_key);
create index if not exists billing_requests_job_idx on app.billing_requests (job_id);
create index if not exists billing_requests_requester_idx on app.billing_requests (requested_by);
create index if not exists billing_requests_closer_idx on app.billing_requests (closed_by);
create index if not exists billing_requests_unrecorded_idx on app.billing_requests (created_at) where status = 'unrecorded';
-- BIL-04: a cycle is renewed once: one renewal per business and cycle start that is not failed or released
create unique index if not exists billing_requests_one_renewal on app.billing_requests (organization_id, period_start)
  where purpose = 'renewal' and status not in ('failed', 'released');
-- one open charge per business at a time (pending, or unrecorded until staff close it)
create unique index if not exists billing_requests_one_open_charge on app.billing_requests (organization_id)
  where kind = 'charge' and status in ('pending', 'unrecorded');
alter table app.billing_requests enable row level security;
revoke all on app.billing_requests from public, anon, authenticated, service_role;

-- BIL-07: Mexuz's invoices. No foreign key to the business or the request on purpose (BIL-11: kept after the business is
-- deleted, as the law asks of Mexuz's own invoices).
create table if not exists app.billing_invoices (
  id                   uuid primary key default gen_random_uuid(),
  organization_id      uuid not null,
  request_id           uuid not null unique,
  number               integer not null unique check (number >= 1),
  issued_on            date not null,
  business_name        text not null check (char_length(business_name) between 1 and 200),
  business_tax_id      text check (business_tax_id is null or business_tax_id ~ '^[0-9]{5,12}$'),
  description          text not null check (char_length(description) between 1 and 200),
  net_agorot           bigint not null check (net_agorot >= 0),
  vat_rate_bp          integer not null check (vat_rate_bp between 0 and 10000),
  vat_agorot           bigint not null check (vat_agorot >= 0),
  total_agorot         bigint not null check (total_agorot = net_agorot + vat_agorot),
  currency             text not null default 'ILS' check (currency = 'ILS'),
  status               text not null default 'pending' check (status in ('pending', 'issued')),
  provider             text check (provider is null or provider in ('fake')),
  provider_document_id text check (provider_document_id is null or provider_document_id ~ '^[A-Za-z0-9_.:-]{1,128}$'),
  emailed_at           timestamptz,
  -- review 10: an invoice whose job ended without issuing it is queued again once by app.billing_mark_stale
  requeued_at          timestamptz,
  error_code           text check (error_code is null or error_code ~ '^[A-Za-z0-9_.:-]{1,64}$'),
  created_at           timestamptz not null default now(),
  issued_at            timestamptz
);
create index if not exists billing_invoices_org_idx on app.billing_invoices (organization_id, issued_on desc);
alter table app.billing_invoices enable row level security;
revoke all on app.billing_invoices from public, anon, authenticated, service_role;

create table if not exists app.billing_invoice_counter (
  id          boolean primary key default true check (id),
  last_number integer not null default 0 check (last_number >= 0)
);
insert into app.billing_invoice_counter (id, last_number) values (true, 0) on conflict (id) do nothing;
alter table app.billing_invoice_counter enable row level security;
revoke all on app.billing_invoice_counter from public, anon, authenticated, service_role;

create table if not exists app.billing_webhook_events (
  provider    text not null,
  event_id    text not null check (event_id ~ '^[A-Za-z0-9_.:-]{1,128}$'),
  request_id  uuid,
  status      text not null,
  received_at timestamptz not null default now(),
  primary key (provider, event_id)
);
create index if not exists billing_webhook_events_request_idx on app.billing_webhook_events (request_id);
alter table app.billing_webhook_events enable row level security;
revoke all on app.billing_webhook_events from public, anon, authenticated, service_role;

create table if not exists app.billing_webhook_minutes (
  slot   smallint primary key check (slot between 0 and 59),
  minute timestamptz not null,
  hits   integer not null default 0
);
alter table app.billing_webhook_minutes enable row level security;
revoke all on app.billing_webhook_minutes from public, anon, authenticated, service_role;

-- ----------------------------------------------------------------------------
-- Helpers (definer, no grants)
-- ----------------------------------------------------------------------------
-- The provider the database accepts: the fake only while app.settings `billing_fake` is 'on' (never set by a migration)
create or replace function app.billing_provider_usable(p_provider text) returns boolean
language sql stable security definer
set search_path = ''
as $$
  select p_provider = 'fake'
         and coalesce((select s.value from app.settings s where s.key = 'billing_fake'), '') = 'on'
$$;
revoke all on function app.billing_provider_usable(text) from public, anon, authenticated, service_role;

-- the business's today, in its own zone
create or replace function app.billing_today(p_org uuid) returns date
language sql stable security definer
set search_path = ''
as $$
  select (now() at time zone coalesce((select o.timezone from public.organizations o where o.id = p_org), 'Asia/Jerusalem'))::date
$$;
revoke all on function app.billing_today(uuid) from public, anon, authenticated, service_role;

-- a business date as the instant its day starts in the business's zone
create or replace function app.billing_day_start(p_org uuid, p_day date) returns timestamptz
language sql stable security definer
set search_path = ''
as $$
  select (p_day::timestamp) at time zone coalesce((select o.timezone from public.organizations o where o.id = p_org), 'Asia/Jerusalem')
$$;
revoke all on function app.billing_day_start(uuid, date) from public, anon, authenticated, service_role;

-- a subscription instant as the business's date
create or replace function app.billing_day_of(p_org uuid, p_at timestamptz) returns date
language sql stable security definer
set search_path = ''
as $$
  select (p_at at time zone coalesce((select o.timezone from public.organizations o where o.id = p_org), 'Asia/Jerusalem'))::date
$$;
revoke all on function app.billing_day_of(uuid, timestamptz) from public, anon, authenticated, service_role;

-- the business may be billed at all: not deleted, not cancelled, not waiting for its deletion (ADM-03). A suspended or
-- read-only business may: paying is the way back (BIL-09).
create or replace function app.billing_org_open(p_org uuid) returns boolean
language sql stable security definer
set search_path = ''
as $$
  select exists (select 1 from public.organizations o
                  where o.id = p_org and o.deleted_at is null and o.status <> 'cancelled')
         and not app.org_deletion_pending(p_org)
$$;
revoke all on function app.billing_org_open(uuid) from public, anon, authenticated, service_role;

-- the active full seats in use (a scheduled or bought seat count is never below it)
create or replace function app.billing_seats_in_use(p_org uuid) returns integer
language sql stable security definer
set search_path = ''
as $$
  select count(*)::integer from public.memberships m
   where m.organization_id = p_org and m.status = 'active' and m.seat_type = 'full'
$$;
revoke all on function app.billing_seats_in_use(uuid) from public, anon, authenticated, service_role;

-- one `system` notice to the business's active owners (no amount beyond the charge's own, never a card detail)
create or replace function app.billing_notice(p_org uuid, p_title text, p_body text) returns void
language sql volatile security definer
set search_path = ''
as $$
  insert into public.notifications (organization_id, user_id, type, title, body)
  select m.organization_id, m.user_id, 'system', p_title, p_body
    from public.memberships m
   where m.organization_id = p_org and m.status = 'active' and m.role = 'owner'
$$;
revoke all on function app.billing_notice(uuid, text, text) from public, anon, authenticated, service_role;

-- "₪ 1,234.56" of agorot, for a notice
create or replace function app.billing_amount_text(p_agorot bigint) returns text
language sql immutable
set search_path = ''
as $$
  select '₪ ' || to_char(coalesce(p_agorot, 0) / 100.0, 'FM999,999,999,990.00')
$$;
revoke all on function app.billing_amount_text(bigint) from public, anon, authenticated, service_role;

-- The line on the invoice (and the provider's charge): the plan, the cycle and the period, never a person's name
create or replace function app.billing_description(p_req app.billing_requests) returns text
language sql stable security definer
set search_path = ''
as $$
  select left(
    case p_req.purpose when 'seats' then 'מושבים נוספים, ' when 'upgrade' then 'שדרוג חבילה, ' else '' end
    || 'מנוי Mexuz, חבילה ' || coalesce((select p.name_he from public.plans p where p.key = p_req.plan_key), p_req.plan_key)
    || case when p_req.billing_cycle = 'annual' then ', שנתי' else ', חודשי' end
    || ', ' || p_req.seats || ' מושבים'
    || ', ' || to_char(p_req.period_start, 'DD/MM/YYYY') || '-' || to_char(p_req.period_end - 1, 'DD/MM/YYYY'), 200)
$$;
revoke all on function app.billing_description(app.billing_requests) from public, anon, authenticated, service_role;

-- a saved method as the database keeps it: an INT-02 envelope and the card's display details only
create or replace function app.billing_token_ok(p_token jsonb) returns boolean
language sql immutable
set search_path = ''
as $$
  select coalesce(p_token is not null and jsonb_typeof(p_token) = 'object'
     and char_length(coalesce(p_token ->> 'ciphertext', '')) <= 12000
     and coalesce(p_token ->> 'ciphertext', '') ~ '^ps1\.[0-9]{1,4}\.[A-Za-z0-9_-]{16}\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]{22}$'
     and coalesce(p_token ->> 'last4', '') ~ '^[0-9]{4}$'
     and jsonb_typeof(p_token -> 'exp_month') = 'number' and jsonb_typeof(p_token -> 'exp_year') = 'number'
     and (p_token ->> 'exp_month')::numeric between 1 and 12 and (p_token ->> 'exp_year')::numeric between 2000 and 2100, false)
$$;
revoke all on function app.billing_token_ok(jsonb) from public, anon, authenticated, service_role;

-- review 7: the hosts a provider's payment page may be on (the adapter declares the same list, providers/*.ts); a page on
-- any other host is never kept or shown
create or replace function app.billing_page_hosts(p_provider text) returns text[]
language sql immutable
set search_path = ''
as $$
  select case p_provider when 'fake' then array['pay.fake-billing.invalid'] else array[]::text[] end
$$;
revoke all on function app.billing_page_hosts(text) from public, anon, authenticated, service_role;

-- review 4: failure codes that are Mexuz's side (our key, our provider setting, our worker), never the customer's payment.
-- Such a failure is never counted as a renewal try, never told to the owner as a card failure, and is logged for staff.
-- 'billing:no_method' stays the customer's: a renewal is queued only while a method is saved, so it means the owner's method
-- is gone. Delta review NEW-1 / M2: a saved token is always one our server encrypted and bound, so a key version we lack
-- ('secret_key_missing') and an envelope that does not open with a key we hold ('token_unreadable': key material changed, or
-- tampering) are both ours: never counted, alarmed after 3 days, never a reason to close the business.
create or replace function app.billing_our_code(p_code text) returns boolean
language sql immutable
set search_path = ''
as $$
  select coalesce(p_code in ('secret_key_missing', 'token_unreadable', 'no_secret_key', 'provider_changed', 'billing:provider',
                             'job_refused'), false)
$$;
revoke all on function app.billing_our_code(text) from public, anon, authenticated, service_role;

-- owner (458) ב, review 1 and delta review NEW-2: a renewal request that counts as one of the cycle's 3 tries: a customer's
-- failure, or an unclear try that staff closed as not charged ('released'), but never a failure on our side or a refusal
-- because the subscription, the business or the requester changed
create or replace function app.billing_try_counts(p_status text, p_code text) returns boolean
language sql immutable
set search_path = ''
as $$
  select p_status in ('failed', 'released') and not app.billing_our_code(p_code)
         and coalesce(p_code, '') not in ('changed', 'billing:closed', 'requester_gone')
$$;

-- delta review NEW-1 (b), M1, L4: the calendar days (in the business's zone) of one cycle with a failure on our side, counted
-- from staff's latest resume (platform_billing_resume); at 3 the cycle is not tried again and staff are alarmed (the business
-- is never closed for our fault)
create or replace function app.billing_our_failure_days(p_org uuid, p_start date) returns integer
language sql stable security definer
set search_path = ''
as $$
  select count(distinct app.billing_day_of(p_org, r.finished_at))::integer
    from app.billing_requests r
   where r.organization_id = p_org and r.purpose = 'renewal' and r.period_start = p_start
     and r.status in ('failed', 'released') and app.billing_our_code(r.error_code) and r.finished_at is not null
     and r.finished_at > coalesce((select a.our_failures_resumed_at from app.billing_accounts a where a.organization_id = p_org),
                                  '-infinity'::timestamptz)
$$;
revoke all on function app.billing_our_failure_days(uuid, date) from public, anon, authenticated, service_role;

-- delta review NEW-1 (a): a token the owner's session hands over is kept only with the binding our server made in this
-- request: HMAC-SHA256 over the request id and the token as stored, under a sub-key derived from the shared server secret
-- (delta review L2: HMAC-SHA256(push_dispatch_secret, 'mexuz-billing-binding-v1'); app.settings push_dispatch_secret holds
-- the same value as the server's PUSH_DISPATCH_SECRET). The owner's session cannot make it. No secret = no token is kept
-- (fail closed). The provider's signed webhook needs no binding.
create or replace function app.billing_token_bound(p_request uuid, p_token jsonb) returns boolean
language plpgsql stable security definer
set search_path = ''
as $$
declare
  -- trimmed of spaces, tabs and line ends, as the server trims PUSH_DISPATCH_SECRET
  v_secret text := (select btrim(s.value, ' ' || chr(9) || chr(10) || chr(13)) from app.settings s where s.key = 'push_dispatch_secret');
  v_expected text;
begin
  if p_request is null or coalesce(v_secret, '') = '' or not app.billing_token_ok(p_token)
     or coalesce(p_token ->> 'binding', '') !~ '^[0-9a-f]{64}$' then
    return false;
  end if;
  v_expected := encode(extensions.hmac(
    convert_to('mexuz-billing-token|' || p_request::text || '|' || (p_token ->> 'ciphertext') || '|' || (p_token ->> 'last4')
               || '|' || (p_token ->> 'exp_month') || '|' || (p_token ->> 'exp_year'), 'UTF8'),
    extensions.hmac(convert_to('mexuz-billing-binding-v1', 'UTF8'), convert_to(v_secret, 'UTF8'), 'sha256'), 'sha256'), 'hex');
  return v_expected = (p_token ->> 'binding');
end;
$$;
revoke all on function app.billing_token_bound(uuid, jsonb) from public, anon, authenticated, service_role;
revoke all on function app.billing_try_counts(text, text) from public, anon, authenticated, service_role;

-- keeps a saved payment method (the owner's billing_method_record and the webhook's token.saved)
create or replace function app.billing_save_method(p_req app.billing_requests, p_token jsonb) returns boolean
language plpgsql volatile security definer
set search_path = ''
as $$
begin
  if not app.billing_token_ok(p_token) then
    return false;
  end if;
  insert into app.billing_accounts (organization_id) values (p_req.organization_id) on conflict (organization_id) do nothing;
  update app.billing_accounts a
     set provider = p_req.provider, token_ciphertext = p_token ->> 'ciphertext', token_ref = p_req.id,
         card_last4 = p_token ->> 'last4', card_exp_month = (p_token ->> 'exp_month')::smallint,
         card_exp_year = (p_token ->> 'exp_year')::smallint, token_set_at = now(), token_set_by = p_req.requested_by,
         -- delta review: a newly saved method resumes a cycle stopped by our failures (an unreadable token among them)
         our_failures_resumed_at = now(), updated_at = now()
   where a.organization_id = p_req.organization_id;
  update app.billing_requests r set status = 'saved', error_code = null, finished_at = now() where r.id = p_req.id;
  insert into public.audit_log (organization_id, actor_id, action, entity_type, entity_id, changes)
  values (p_req.organization_id, p_req.requested_by, 'billing_method_saved', 'subscriptions', p_req.organization_id,
          jsonb_build_object('request_id', p_req.id, 'last4', p_token ->> 'last4'));
  return true;
end;
$$;
revoke all on function app.billing_save_method(app.billing_requests, jsonb) from public, anon, authenticated, service_role;

-- ----------------------------------------------------------------------------
-- Owner (458) ב, (459) ב: closing a business for an unpaid renewal and opening it on payment (definer, no grants)
-- ----------------------------------------------------------------------------
-- After the last failed renewal try: the business becomes read-only (the server's write, never a person's), marked as
-- closed by billing. Only an active (or past-due) business is closed: a status staff set, a trial or a business already
-- closed is left as it is.
create or replace function app.billing_close_for_payment(p_org uuid) returns boolean
language plpgsql volatile security definer
set search_path = ''
as $$
begin
  update public.organizations o set status = 'read_only' where o.id = p_org and o.status in ('active', 'past_due');
  if not found then
    return false;
  end if;
  insert into app.billing_accounts (organization_id) values (p_org) on conflict (organization_id) do nothing;
  update app.billing_accounts a set payment_closed_at = now(), updated_at = now() where a.organization_id = p_org;
  perform app.log_platform('billing.read_only', p_org, '{}'::jsonb);
  return true;
end;
$$;
revoke all on function app.billing_close_for_payment(uuid) from public, anon, authenticated, service_role;

-- A business read-only or suspended BECAUSE OF PAYMENT: closed by billing (payment_closed_at) or by BIL-08's trial end
-- (app.trial_end_transitions.read_only_done_at, "closed until payment"), and no status was set by hand by Mexuz staff at or
-- after that closure. Review 3: judged by the append-only platform log (platform_set_org_status logs 'organization.status'
-- every time), never only by app.platform_assignments, whose one row per business a later hand plan change overwrites.
create or replace function app.billing_reopenable(p_org uuid) returns boolean
language plpgsql stable security definer
set search_path = ''
as $$
declare
  v_status public.org_status;
  v_since timestamptz;
begin
  select o.status into v_status from public.organizations o where o.id = p_org and o.deleted_at is null;
  if v_status is null or v_status not in ('read_only', 'suspended') then
    return false;
  end if;
  select greatest((select a.payment_closed_at from app.billing_accounts a where a.organization_id = p_org),
                  (select max(tr.read_only_done_at) from app.trial_end_transitions tr where tr.organization_id = p_org))
    into v_since;
  return v_since is not null
     and not exists (select 1 from app.platform_log l
                      where l.organization_id = p_org and l.action = 'organization.status' and l.created_at >= v_since)
     and not exists (select 1 from app.platform_assignments pa
                      where pa.organization_id = p_org and pa.kind = 'status' and pa.assigned_at >= v_since);
end;
$$;
revoke all on function app.billing_reopenable(uuid) from public, anon, authenticated, service_role;

-- review 5: the business's status lets billing charge it: a trial, active or past-due business, or one closed because of
-- payment (paying is its way back). A business staff suspended or made read-only by hand is never charged.
create or replace function app.billing_status_ok(p_org uuid) returns boolean
language sql stable security definer
set search_path = ''
as $$
  select exists (select 1 from public.organizations o
                  where o.id = p_org and o.deleted_at is null and o.status in ('trial', 'active', 'past_due'))
         or app.billing_reopenable(p_org)
$$;
revoke all on function app.billing_status_ok(uuid) from public, anon, authenticated, service_role;

-- A confirmed payment opens a business closed because of payment (app.billing_reopenable). An open trial-end transition is
-- ended ('manual'), as app.run_trial_end would on the subscription's change.
create or replace function app.billing_reopen(p_org uuid) returns boolean
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_status public.org_status;
begin
  select o.status into v_status from public.organizations o where o.id = p_org and o.deleted_at is null for update;
  if v_status is null or not app.billing_reopenable(p_org) then
    return false;
  end if;
  update public.organizations o set status = 'active' where o.id = p_org and o.status in ('read_only', 'suspended');
  update app.billing_accounts a set payment_closed_at = null, updated_at = now() where a.organization_id = p_org;
  update app.trial_end_transitions tr set ended_at = now(), ended_reason = 'manual'
   where tr.organization_id = p_org and tr.ended_at is null;
  perform app.log_platform('billing.reopened', p_org, jsonb_build_object('from', v_status::text));
  return true;
end;
$$;
revoke all on function app.billing_reopen(uuid) from public, anon, authenticated, service_role;

-- ----------------------------------------------------------------------------
-- A paid charge takes effect (the worker's record and staff's close; definer, no grants)
-- ----------------------------------------------------------------------------
-- purchase: the plan, cycle, seats and a new period from its start, the subscription active, a trial business active;
-- seats: the seats now; upgrade: the plan and seats now (a scheduled change is dropped); renewal: the next period with the
-- scheduled change. A business closed because of payment opens (app.billing_reopen, owner (459) ב). Then a pending invoice
-- (gap-free number). Returns the invoice's id. The subscription row is locked by
-- the caller's path (FOR UPDATE here).
create or replace function app.billing_apply_paid(p_req app.billing_requests) returns uuid
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_number integer;
  v_invoice uuid;
  v_name text;
  v_tax text;
begin
  perform 1 from public.subscriptions s where s.organization_id = p_req.organization_id for update;
  if p_req.purpose in ('purchase', 'renewal') then
    update public.subscriptions s
       set plan_key = p_req.plan_key, billing_cycle = p_req.billing_cycle::public.billing_cycle, seats = p_req.seats,
           status = 'active', cancel_at_period_end = false, provider = p_req.provider,
           current_period_start = app.billing_day_start(p_req.organization_id, p_req.period_start),
           current_period_end = app.billing_day_start(p_req.organization_id, p_req.period_end), updated_at = now()
     where s.organization_id = p_req.organization_id;
    insert into app.billing_accounts (organization_id, anchor_day)
    values (p_req.organization_id, extract(day from p_req.period_start)::smallint)
    on conflict (organization_id) do nothing;
    update app.billing_accounts a
       set next_plan_key = null, next_seats = null, next_cycle = null, next_set_at = null, next_set_by = null,
           anchor_day = case when p_req.purpose = 'purchase' then extract(day from p_req.period_start)::smallint else a.anchor_day end,
           updated_at = now()
     where a.organization_id = p_req.organization_id;
    if p_req.purpose = 'purchase' then
      update public.organizations o set status = 'active' where o.id = p_req.organization_id and o.status = 'trial';
    end if;
  elsif p_req.purpose = 'seats' then
    update public.subscriptions s set seats = p_req.seats, updated_at = now() where s.organization_id = p_req.organization_id;
  elsif p_req.purpose = 'upgrade' then
    update public.subscriptions s set plan_key = p_req.plan_key, seats = p_req.seats, updated_at = now()
     where s.organization_id = p_req.organization_id;
    update app.billing_accounts a
       set next_plan_key = null, next_seats = null, next_set_at = null, next_set_by = null, updated_at = now()
     where a.organization_id = p_req.organization_id;
  end if;

  -- delta review LOW12: a charge opens a business closed because of payment; a zero total does so only for a plan whose two
  -- prices are 0 (a free plan), never a zero-cost seat change or a prorated zero on a paid plan
  if coalesce(p_req.total_agorot, 0) > 0
     or exists (select 1 from public.plans p
                 where p.key = p_req.plan_key and p.price_monthly_agorot = 0 and p.price_annual_agorot = 0) then
    perform app.billing_reopen(p_req.organization_id);
  end if;

  if p_req.total_agorot is null or p_req.total_agorot = 0 then
    return null;
  end if;
  -- a request has one invoice; a second apply never takes a number (gap-free)
  select i.id into v_invoice from app.billing_invoices i where i.request_id = p_req.id;
  if v_invoice is not null then
    return v_invoice;
  end if;
  update app.billing_invoice_counter c set last_number = c.last_number + 1 where c.id returning c.last_number into v_number;
  select coalesce(nullif(btrim(ds.legal_name), ''), o.name), ds.tax_id into v_name, v_tax
    from public.organizations o
    left join public.org_document_settings ds on ds.organization_id = o.id
   where o.id = p_req.organization_id;
  insert into app.billing_invoices
    (organization_id, request_id, number, issued_on, business_name, business_tax_id, description,
     net_agorot, vat_rate_bp, vat_agorot, total_agorot, provider)
  values
    (p_req.organization_id, p_req.id, v_number, app.billing_today(p_req.organization_id), left(coalesce(v_name, 'עסק'), 200),
     case when v_tax ~ '^[0-9]{5,12}$' then v_tax end, app.billing_description(p_req),
     p_req.net_agorot, p_req.vat_rate_bp, p_req.vat_agorot, p_req.total_agorot, p_req.provider)
  returning id into v_invoice;
  return v_invoice;
end;
$$;
revoke all on function app.billing_apply_paid(app.billing_requests) from public, anon, authenticated, service_role;
