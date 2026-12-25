-- =============================================================================
-- 021632 BIL-13 (owner, backlog item 20א; answers (862) ג, (863) א, (864) א, (865) ב): storage add-ons on the subscription
-- =============================================================================
-- Owner's decision: a monthly storage add-on that joins the subscription's renewal (billing.charge, never a one-off pack from
-- a wallet), before VAT: +10 GB 19 ₪, +50 GB 59 ₪, +200 GB 149 ₪ a month; prices in a table the platform edits; hidden until
-- priced. Answers of 24 December 2026:
-- (862) ג adding is charged at once, prorated for the days left of the paid period, through billing.charge from the saved
--       method; without a method, or when the charge fails, the add-on does NOT take effect. Removing takes effect at the end of
--       the paid period, no refund.
-- (863) א an annual subscription pays 12 x the monthly price, prorated for the days left of the year when added in the middle.
-- (864) א one size at a time; a larger size = a prorated charge on the difference; a smaller size = at the end of the period.
-- (865) ב a price change reaches holders from a later renewal, with a notice to the owners 30 days before, with a way to remove.
-- This migration (with 021633) has never been applied anywhere: every table and column starts empty, so no backfill is needed
-- (an existing row with a null paid_through simply does not count).
--
-- * Prices: app.storage_addon_prices (size in GB; the LIST price before VAT in whole agorot; on_sale) STARTS EMPTY. Only
--   public.platform_set_storage_addon_price writes it (platform owner, aal2, logged 'storage_addon.price'); a null price takes
--   the size off sale and keeps its price for holders; at most 10 sizes and 5 on sale. The list price is what a new choice and
--   an upgrade pay. What a HOLDER's renewal pays is app.storage_addon_price_history (one row per change, effective_from):
--   app.storage_addon_price_at(gb, at) = the newest change (by when it was made) in force at that moment that no later change
--   superseded; a first price or a drop is in force for every moment ('-infinity'). Reading of
--   (865) ב, the simplest one that guarantees 30 days: a RISE takes effect at the later of the start of the Israel day 31 days
--   after the change and the change + 30 days rounded up to an Israel day start (app.storage_addon_rise_from); a renewal pays the price in force when its period starts
--   (the business day's start). The active owners of every business the size reaches (app.storage_addon_holders: the size in
--   force, a scheduled smaller size, an open charge for it) get one `system` notice at the change, linking to the plan screen,
--   with the first renewal day that pays it in the business's zone (app.storage_addon_first_day); a drop or a first price takes
--   effect at once, no notice. Every new change supersedes changes that have not taken effect yet; the businesses told of a
--   rise are kept (app.storage_addon_rise_notices), and a rise replaced without another rise is told as cancelled to them.
-- * The business's add-on: app.storage_addons (one row per business; RLS on, no grants; cascades): `gb` in force, and a
--   smaller size or a removal scheduled for the end of the paid period (`next_gb`, 0 = removal, and `next_from` = the period's
--   end day). The scheduled value is in force from next_from (app.storage_addon_effective_gb) and is folded into `gb` when the
--   renewal of a period starting on or after next_from is paid. Reviews of f720ff13 and be4ae4af: an add-on counts by its
--   paid-through day (`paid_through`, set by a paid add-on charge and by a paid renewal that billed it): until 3 days after it,
--   then only while the renewal of that period (period_start within a day of it, for a time zone change) is open or failed only
--   on Mexuz's side, never from 30 days after (app.storage_addon_in_force). Owner (877) ב: it is BILLED by a renewal only while
--   in force under the normal grace (before paid_through + 3 days, app.storage_addon_billable), never automatically after a
--   lapse; a paid renewal or purchase that did not bill it clears it (it must be chosen again; the active owners are told once
--   when it passes its grace, a Mexuz-caused lapse with the day it stops counting and a link to add it again, pg_cron
--   crm-storage-addon-stops, app.storage_addon_tell_stopped; the purchase quote names it,
--   'storage_addon_dropped_gb'). Files are never deleted. `paid_monthly_agorot` keeps the monthly price actually paid for the
--   held size in the current period (the add-on charge's list price, or the paid renewal's storage line,
--   billing_requests.storage_addon_monthly_agorot); an upgrade credits it (delta review 1).
-- * The limit: app.org_limit (the one reader of every limit) answers storage_gb = the plan's value (or the override) PLUS the
--   effective add-on, only while the base is a number; every other key is answered as in 014600.
-- * Choosing: public.billing_storage_addon_set(org, key, gb, shown_total), the active owner only (app.membership_role):
--   - a larger size than the one in force (or a first one) needs app.billing_owner_check, a running paid period
--     (billing:storage_unpaid), no BIL-10 cancel (billing:cancel_scheduled), a capped plan (billing:storage_unlimited), the size
--     on sale (billing:storage_addon), a saved method (billing:no_method) and the total shown (billing:price_changed): it makes
--     a billing request of purpose 'storage_addon' (prorated net = app.billing_prorate((the new size's list price - what the
--     held size's holders pay now; owner question 870 (א)) x the cycle's
--     months, days in the period, days left)) and a billing.charge job; NOTHING changes until the charge is paid
--     (app.billing_apply_paid, once per request through app.billing_storage_grants); a failed or refused charge changes nothing;
--     a zero total takes effect at once. The request keeps the size in force when asked (storage_addon_from_gb) and the period
--     end; public.billing_claim refuses it as 'changed' when either moved, and as 'billing:closed' when the business may no
--     longer choose. It never reopens a business.
--   - a smaller size or none (gb null or 0) is scheduled for the end of the paid period (no refund); with no paid period
--     running it takes effect at once.
--   - the size in force again cancels a scheduled change (under the adding rules).
--   - every choice is refused while a charge is open (billing:busy). Lock order is public.billing_ai_pack_begin's: the open
--     charge requests, then the subscription row. Audited 'billing_storage_addon' (sizes and amounts only).
-- * Renewal: app.queue_billing_renewals (test 396's pin) takes the subscription row FOR UPDATE, bills the size that will be in
--   force in the renewed period (the scheduled one when next_from <= the period's start) at app.storage_addon_price_at(size,
--   the period's start) x the cycle's months, only while the plan has a storage cap, and keeps the size and amount on the request.
-- * Reads: public.billing_storage_addons (owners and admins; the plan screen), public.billing_storage_addon_quote (the total
--   with VAT before choosing), public.billing_summary ('storage_addon') and public.billing_quote ('storage_addon_net').
--   public.billing_claim, app.billing_apply_paid, app.billing_charge_end (test 396's pins), app.billing_description and
--   public.platform_billing_requests are redefined from 021627 with only the storage add-on lines.
-- The checks on app.billing_requests are added NOT VALID here and validated in 021633.
-- No statement starts with drop; nothing is deleted. Every statement is safe to run twice.

-- ----------------------------------------------------------------------------
-- Tables (schema app, RLS on, no grants)
-- ----------------------------------------------------------------------------
create table if not exists app.storage_addon_prices (
  gb           integer primary key check (gb between 1 and 10000),
  -- the list price, a month, before VAT, whole agorot (kept when taken off sale)
  price_agorot bigint check (price_agorot is null or price_agorot between 100 and 10000000),
  on_sale      boolean not null default false,
  updated_by   uuid,
  updated_at   timestamptz not null default now(),
  constraint storage_addon_prices_sale check (not on_sale or price_agorot is not null)
);
alter table app.storage_addon_prices enable row level security;
revoke all on app.storage_addon_prices from public, anon, authenticated, service_role;

-- what holders' renewals pay, and from when ((865) ב)
create table if not exists app.storage_addon_price_history (
  id             uuid primary key default gen_random_uuid(),
  gb             integer not null references app.storage_addon_prices (gb),
  price_agorot   bigint not null check (price_agorot between 100 and 10000000),
  effective_from timestamptz not null,
  superseded_at  timestamptz,
  created_by     uuid,
  created_at     timestamptz not null default clock_timestamp()
);
create index if not exists storage_addon_price_history_gb_idx on app.storage_addon_price_history (gb, effective_from desc);
alter table app.storage_addon_price_history enable row level security;
revoke all on app.storage_addon_price_history from public, anon, authenticated, service_role;

create table if not exists app.storage_addons (
  organization_id uuid primary key references public.organizations (id) on delete cascade,
  gb              integer check (gb is null or gb between 1 and 10000),
  -- a smaller size (or 0 = none) from the end of the paid period
  next_gb         integer check (next_gb is null or next_gb between 0 and 10000),
  next_from       date,
  set_at          timestamptz,
  set_by          uuid,
  -- delta review 1: the monthly price actually paid for `gb` in the current paid period (the mid-period charge's list price,
  -- or the paid renewal's storage line); an upgrade credits this, prorated
  paid_monthly_agorot bigint check (paid_monthly_agorot is null or paid_monthly_agorot >= 0),
  -- review of f720ff13: the end day of the period the add-on was last paid for (a paid add-on charge: the current period's
  -- end; a paid renewal that billed it: the renewed period's end); server only
  paid_through    date,
  -- review of be4ae4af: the paid_through whose end of counting the owners were told of (once per paid period)
  stop_told_for   date,
  -- review of 61e7f4f2: what they were told (cleared|ended|billable|chosen); a change of it is told again
  stop_told_kind  text,
  updated_at      timestamptz not null default now(),
  constraint storage_addons_next_shape check ((next_gb is null) = (next_from is null)
                                              and (next_gb is null or next_gb < coalesce(gb, 0)))
);
alter table app.storage_addons enable row level security;
revoke all on app.storage_addons from public, anon, authenticated, service_role;

alter table app.storage_addons add column if not exists paid_monthly_agorot bigint;
alter table app.storage_addons add column if not exists paid_through date;
alter table app.storage_addons add column if not exists stop_told_for date;
alter table app.storage_addons add column if not exists stop_told_kind text;
-- review of e0e41819: a named check, added by a guarded block so a re-run adds it too (021632 was never applied anywhere; a
-- belt-and-braces guard). The table is new and empty here, so no NOT VALID step is needed.
do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'storage_addons_stop_told_kind'
                    and conrelid = 'app.storage_addons'::regclass) then
    alter table app.storage_addons add constraint storage_addons_stop_told_kind
      check (stop_told_kind is null or stop_told_kind in ('cleared', 'ended', 'chosen', 'mexuz', 'lapsed'));
  end if;
end;
$$;
-- review of 61e7f4f2: the hourly sweep reads only held add-ons
create index if not exists storage_addons_held_idx on app.storage_addons (paid_through)
  where paid_through is not null and (gb is not null or next_gb is not null);

-- delta review 5: the businesses told of each announced rise, so a cancelled rise is told to the same businesses
create table if not exists app.storage_addon_rise_notices (
  history_id      uuid not null references app.storage_addon_price_history (id) on delete cascade,
  organization_id uuid not null references public.organizations (id) on delete cascade,
  primary key (history_id, organization_id)
);
create index if not exists storage_addon_rise_notices_org_idx on app.storage_addon_rise_notices (organization_id);
alter table app.storage_addon_rise_notices enable row level security;
revoke all on app.storage_addon_rise_notices from public, anon, authenticated, service_role;

-- one change per paid storage add-on request (cascades with the business)
create table if not exists app.billing_storage_grants (
  request_id      uuid primary key,
  organization_id uuid not null references public.organizations (id) on delete cascade,
  gb              integer not null check (gb between 1 and 10000),
  granted_at      timestamptz not null default now()
);
create index if not exists billing_storage_grants_org_idx on app.billing_storage_grants (organization_id, granted_at);
alter table app.billing_storage_grants enable row level security;
revoke all on app.billing_storage_grants from public, anon, authenticated, service_role;

-- the billing request: a renewal's add-on, or a storage add-on charge (the checks NOT VALID here, validated in 021633)
alter table app.billing_requests add column if not exists storage_addon_gb integer;
alter table app.billing_requests add column if not exists storage_addon_agorot bigint;
alter table app.billing_requests add column if not exists storage_addon_from_gb integer;
-- delta review 1: the add-on's monthly price this request pays (the list price of a mid-period charge, the price in force
-- at a renewal's period start); server only, like the other columns
alter table app.billing_requests add column if not exists storage_addon_monthly_agorot bigint;
alter table app.billing_requests drop constraint if exists billing_requests_storage_addon_shape;
alter table app.billing_requests add constraint billing_requests_storage_addon_shape check (
  (storage_addon_gb is null and storage_addon_agorot is null and storage_addon_from_gb is null)
  or (purpose = 'renewal' and storage_addon_gb between 1 and 10000 and storage_addon_agorot >= 0
      and storage_addon_agorot <= net_agorot and storage_addon_from_gb is null)
  or (purpose = 'storage_addon' and storage_addon_gb between 1 and 10000 and storage_addon_agorot = net_agorot
      and (storage_addon_from_gb is null or storage_addon_from_gb between 1 and 10000)
      and storage_addon_gb > coalesce(storage_addon_from_gb, 0))) not valid;
alter table app.billing_requests drop constraint if exists billing_requests_purpose_check;
alter table app.billing_requests add constraint billing_requests_purpose_check
  check (purpose in ('method', 'purchase', 'seats', 'upgrade', 'renewal', 'sms_pack', 'whatsapp_pack', 'ai_pack',
                     'storage_addon')) not valid;
alter table app.billing_requests drop constraint if exists billing_requests_charge_shape;
alter table app.billing_requests add constraint billing_requests_charge_shape check (
  kind = 'setup' and purpose = 'method' and plan_key is null and total_agorot is null and sms_pack is null
     and whatsapp_pack_agorot is null and ai_pack_credits is null
  or kind = 'charge' and purpose not in ('method', 'sms_pack', 'whatsapp_pack', 'ai_pack', 'storage_addon')
     and plan_key is not null and billing_cycle is not null
     and seats is not null and period_start is not null and period_end is not null and period_end > period_start
     and net_agorot is not null and vat_rate_bp is not null and vat_agorot is not null
     and total_agorot = net_agorot + vat_agorot and sms_pack is null and whatsapp_pack_agorot is null and ai_pack_credits is null
  or kind = 'charge' and purpose = 'sms_pack' and sms_pack is not null and plan_key is null and billing_cycle is null
     and seats is null and period_start is null and period_end is null
     and net_agorot is not null and vat_rate_bp is not null and vat_agorot is not null
     and total_agorot = net_agorot + vat_agorot and total_agorot > 0 and whatsapp_pack_agorot is null and ai_pack_credits is null
  or kind = 'charge' and purpose = 'whatsapp_pack' and whatsapp_pack_agorot is not null and sms_pack is null
     and plan_key is null and billing_cycle is null and seats is null and period_start is null and period_end is null
     and net_agorot is not null and total_agorot is not null
     and net_agorot = whatsapp_pack_agorot and vat_rate_bp is not null and vat_agorot is not null
     and total_agorot = net_agorot + vat_agorot and total_agorot > 0 and ai_pack_credits is null
  or kind = 'charge' and purpose = 'ai_pack' and ai_pack_credits is not null and sms_pack is null
     and whatsapp_pack_agorot is null
     and plan_key is null and billing_cycle is null and seats is null and period_start is null and period_end is null
     and net_agorot is not null and vat_rate_bp is not null and vat_agorot is not null
     and total_agorot = net_agorot + vat_agorot and total_agorot > 0
  or kind = 'charge' and purpose = 'storage_addon' and storage_addon_gb is not null and sms_pack is null
     and whatsapp_pack_agorot is null and ai_pack_credits is null
     and plan_key is null and billing_cycle is not null and seats is null
     and period_start is not null and period_end is not null and period_end > period_start
     and net_agorot is not null and vat_rate_bp is not null and vat_agorot is not null
     and total_agorot = net_agorot + vat_agorot and total_agorot > 0) not valid;

-- ----------------------------------------------------------------------------
-- The add-on in force, and the one reader of limits
-- ----------------------------------------------------------------------------
-- review (medium), delta review 2 and the review of f720ff13: an add-on counts by an explicit paid-through day, never by
-- inference. It counts while today <= paid_through + 3 days (owner (458) ב: 3 tries in 3 days); beyond that only while the
-- renewal of exactly that period is open (pending or unrecorded) or every failure of it so far was on Mexuz's side (none
-- counts by app.billing_try_counts), and never past paid_through + 30 days. A paid renewal or purchase that did not bill the
-- add-on clears it (app.billing_apply_paid), so a lapsed add-on never comes back free. Files are never deleted.
create or replace function app.storage_addon_grace_days() returns integer
language sql immutable
set search_path = ''
as $$ select 3 $$;
revoke all on function app.storage_addon_grace_days() from public, anon, authenticated, service_role;

create or replace function app.storage_addon_outage_days() returns integer
language sql immutable
set search_path = ''
as $$ select 30 $$;
revoke all on function app.storage_addon_outage_days() from public, anon, authenticated, service_role;

-- the renewal of the period paid through: matched within a day either side, so a change of the business's time zone (which
-- moves app.billing_day_of of the same moment) still finds it (review of be4ae4af, 3)
create or replace function app.storage_addon_renewal_of(p_org uuid, p_through date, p_counted boolean, p_open boolean)
returns boolean
language sql stable security definer
set search_path = ''
as $$
  select exists (select 1 from app.billing_requests r
                  where r.organization_id = p_org and r.purpose = 'renewal'
                    and r.period_start between p_through - 1 and p_through + 1
                    and (p_counted is null or app.billing_try_counts(r.status, r.error_code) = p_counted)
                    and (not p_open or r.status in ('pending', 'unrecorded')))
$$;
revoke all on function app.storage_addon_renewal_of(uuid, date, boolean, boolean) from public, anon, authenticated, service_role;

-- review of 706a4cc3: a business that runs normally (not deleted, waiting for deletion, read-only, suspended or cancelled)
-- with no cancel scheduled (the stop notice's wording)
create or replace function app.storage_addon_running(p_org uuid) returns boolean
language sql stable security definer
set search_path = ''
as $$
  select exists (select 1 from public.organizations o
                  join public.subscriptions s on s.organization_id = o.id
                 where o.id = p_org and o.deleted_at is null and o.status in ('trial', 'active', 'past_due')
                   and not s.cancel_at_period_end)
         and not app.org_deletion_pending(p_org)
$$;
revoke all on function app.storage_addon_running(uuid) from public, anon, authenticated, service_role;

-- review of 5b5949c9 (2): a lapse of Mexuz's making (owner (877) ב: 30 days of grace). No failure of the renewal of the period
-- paid through counted against the customer, and either such a renewal exists (open, or failed only on Mexuz's side) or none
-- was queued although the business runs normally with a usable saved method (so the renewal run held it back on our side,
-- e.g. a missing VAT rate or price)
create or replace function app.storage_addon_our_fault(p_org uuid, p_through date) returns boolean
language sql stable security definer
set search_path = ''
as $$
  select not app.storage_addon_renewal_of(p_org, p_through, true, false)
         and (app.storage_addon_renewal_of(p_org, p_through, null, false)
              or (app.storage_addon_running(p_org)
                  -- review of 16c69c6e: only a subscription the renewal run would have queued (active, billed through a
                  -- provider); a hand-billed or inactive subscription is not a lapse of Mexuz's making
                  and exists (select 1 from public.subscriptions s
                               where s.organization_id = p_org and s.status = 'active' and s.provider is not null)
                  and exists (select 1 from app.billing_accounts b
                               where b.organization_id = p_org and b.token_ciphertext is not null
                                 and app.billing_provider_usable(b.provider))))
$$;
revoke all on function app.storage_addon_our_fault(uuid, date) from public, anon, authenticated, service_role;

-- counting toward the limit: before paid_through + 3 days (exactly BIL-09's 3 tries in 3 days); beyond that only while the
-- renewal of that period is open or the lapse is of Mexuz's making (app.storage_addon_our_fault); never from paid_through + 30
create or replace function app.storage_addon_in_force(p_org uuid) returns boolean
language sql stable security definer
set search_path = ''
as $$
  select coalesce((
    select v.today < a.paid_through + app.storage_addon_grace_days()
           or (v.today < a.paid_through + app.storage_addon_outage_days()
               and (app.storage_addon_renewal_of(p_org, a.paid_through, null, true)
                    or app.storage_addon_our_fault(p_org, a.paid_through)))
      from app.storage_addons a
      cross join lateral (select app.billing_today(p_org) as today) v
     where a.organization_id = p_org and a.paid_through is not null), false)
$$;
revoke all on function app.storage_addon_in_force(uuid) from public, anon, authenticated, service_role;


-- owner (877) ב: billed at the next renewal only while it is in force under the normal grace (before paid_through + 3 days);
-- never automatically after a lapse, whoever caused it. A lapse of Mexuz's making keeps it counting for 30 days
-- (app.storage_addon_in_force), but the renewal after it bills without it and app.billing_apply_paid clears it; the owner adds
-- it again (one notice with a link to the plan screen)
create or replace function app.storage_addon_billable(p_org uuid) returns boolean
language sql stable security definer
set search_path = ''
as $$
  select coalesce((select app.billing_today(p_org) < a.paid_through + app.storage_addon_grace_days()
                     from app.storage_addons a where a.organization_id = p_org and a.paid_through is not null), false)
$$;
revoke all on function app.storage_addon_billable(uuid) from public, anon, authenticated, service_role;

-- the size held (a scheduled smaller size or removal from its day), counting or not; 0 = none
create or replace function app.storage_addon_held_gb(p_org uuid) returns integer
language sql stable security definer
set search_path = ''
as $$
  select coalesce((
    select case when a.next_from is not null and app.billing_today(p_org) >= a.next_from then a.next_gb else a.gb end
      from app.storage_addons a where a.organization_id = p_org), 0)
$$;
revoke all on function app.storage_addon_held_gb(uuid) from public, anon, authenticated, service_role;

-- what the owners should know about a held add-on past its grace (owner (877) ב): 'ended' (a cancel scheduled, or the
-- business does not run normally), 'chosen' (the customer's failed renewal) or 'mexuz' (a lapse of Mexuz's making: it keeps
-- counting up to 30 days but is not billed again; the owner adds it again). 'cleared' is told by app.billing_apply_paid when
-- it clears the add-on.
create or replace function app.storage_addon_stop_kind(p_org uuid) returns text
language sql stable security definer
set search_path = ''
as $$
  -- review of 5b5949c9 (2): 'mexuz' exactly when app.storage_addon_in_force grants the 30 days; no renewal and no usable
  -- method is 'lapsed'
  select case when not app.storage_addon_running(p_org) then 'ended'
              when exists (select 1 from app.storage_addons a
                            where a.organization_id = p_org and a.paid_through is not null
                              and app.storage_addon_renewal_of(p_org, a.paid_through, true, false)) then 'chosen'
              when exists (select 1 from app.storage_addons a
                            where a.organization_id = p_org and a.paid_through is not null
                              and app.storage_addon_our_fault(p_org, a.paid_through)) then 'mexuz'
              else 'lapsed' end
$$;
revoke all on function app.storage_addon_stop_kind(uuid) from public, anon, authenticated, service_role;

-- The active owners are told once when a held add-on passes its grace (it is no longer billed), and again whenever what they
-- should know changes within the same paid period (kept as stop_told_for + stop_told_kind); anything -> cleared says it ended.
-- p_ended = app.billing_apply_paid's clear (the row is taken normally, after the locks apply_paid already holds: the same row
-- its next statement updates, so no new lock order); the sweep skips a locked row and tries it next hour.
create or replace function app.storage_addon_tell_stopped(p_org uuid, p_ended boolean default false) returns boolean
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_add app.storage_addons;
  v_gb integer;
  v_kind text;
  v_title text;
  v_body text;
begin
  if coalesce(p_ended, false) then
    select * into v_add from app.storage_addons a where a.organization_id = p_org for update;
  else
    select * into v_add from app.storage_addons a where a.organization_id = p_org for update skip locked;
  end if;
  if v_add.organization_id is null or v_add.paid_through is null
     or (not coalesce(p_ended, false) and app.storage_addon_billable(p_org)) then
    return false;
  end if;
  v_kind := case when coalesce(p_ended, false) then 'cleared' else app.storage_addon_stop_kind(p_org) end;
  if v_add.stop_told_for is not distinct from v_add.paid_through and v_add.stop_told_kind is not distinct from v_kind then
    return false;
  end if;
  v_gb := nullif(app.storage_addon_held_gb(p_org), 0);
  if v_gb is null then
    update app.storage_addons a set stop_told_for = v_add.paid_through, stop_told_kind = v_kind, updated_at = now()
     where a.organization_id = p_org;
    return false;
  end if;
  if v_kind = 'mexuz' then
    -- owner (877) ב: counted up to 30 days, never billed again automatically; the notice links to the plan screen
    v_title := 'תוספת האחסון הופסקה';
    v_body := 'התוספת הופסקה בגלל תקלה אצלנו בחידוש המנוי. היא ממשיכה להיחשב עד '
              || to_char(v_add.paid_through + app.storage_addon_outage_days() - 1, 'DD/MM/YYYY')
              || ' (30 יום); '
              || case when exists (select 1 from app.storage_addon_prices p where p.gb = v_gb and p.on_sale)
                      then 'כדי להמשיך, הוסיפו אותה שוב במסך החבילה אחרי שהמנוי יחודש.'
                      else 'הגודל הזה ירד מהמכירה; אפשר לבחור תוספת אחרת במסך החבילה אחרי שהמנוי יחודש.' end;
  else
    v_title := 'תוספת האחסון לא נחשבת כרגע';
    v_body := 'תוספת האחסון של ' || v_gb || ' GB לא נכללת יותר במכסת האחסון. הקבצים לא נמחקו. ' || case v_kind
      when 'cleared' then 'התוספת הסתיימה. אפשר לבחור אותה שוב במסך החבילה כשהמנוי פעיל.'
      when 'ended' then 'התוספת הסתיימה כי המנוי מתוכנן להתבטל או שהעסק אינו פעיל. אפשר לבחור אותה שוב במסך החבילה כשהמנוי פעיל.'
      when 'lapsed' then 'התוספת הסתיימה כי המנוי לא חודש. אפשר לבחור אותה שוב במסך החבילה אחרי שהמנוי יחודש.'
      else 'החידוש לא עבר, ולכן היא לא תחויב בחידוש הבא. כדי להחזיר אותה, בחרו אותה שוב במסך החבילה.' end;
  end if;
  update app.storage_addons a set stop_told_for = v_add.paid_through, stop_told_kind = v_kind, updated_at = now()
   where a.organization_id = p_org;
  insert into public.notifications (organization_id, user_id, type, title, body, entity_type, entity_id)
  select m.organization_id, m.user_id, 'system', v_title, v_body, 'subscription', m.organization_id
    from public.memberships m
   where m.organization_id = p_org and m.status = 'active' and m.role = 'owner';
  return true;
end;
$$;

-- pg_cron crm-storage-addon-stops (hourly): every held add-on that stopped counting and was not told yet
create or replace function app.run_storage_addon_stop_notices(p_limit integer default 500) returns integer
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_org uuid;
  v_count integer := 0;
begin
  for v_org in
    select a.organization_id from app.storage_addons a
     where a.paid_through is not null and (a.gb is not null or a.next_gb is not null)
       -- only rows past their grace (no longer billed, owner (877) ב) whose told state is not the current one
       and not app.storage_addon_billable(a.organization_id)
       and (a.stop_told_for is distinct from a.paid_through
            or a.stop_told_kind is distinct from app.storage_addon_stop_kind(a.organization_id))
     order by a.paid_through
     limit greatest(coalesce(p_limit, 500), 1)
  loop
    begin
      if app.storage_addon_tell_stopped(v_org) then
        v_count := v_count + 1;
      end if;
    exception when others then
      if sqlstate in ('40P01', '40001', '55P03', '57014') then
        raise;
      end if;
      raise warning 'storage add-on stop notice failed (%): %', v_org, sqlstate;
    end;
  end loop;
  return v_count;
end;
$$;

-- the add-on's GB in force now; 0 = none, or not paid for
create or replace function app.storage_addon_effective_gb(p_org uuid) returns integer
language sql stable security definer
set search_path = ''
as $$
  select case when app.storage_addon_in_force(p_org) then app.storage_addon_held_gb(p_org) else 0 end
$$;
revoke all on function app.storage_addon_effective_gb(uuid) from public, anon, authenticated, service_role;

create or replace function app.org_limit(p_org uuid, p_key text) returns numeric
language sql stable security definer
set search_path = ''
as $$
  select case
    when p_key = 'storage_gb' and v.base is not null then v.base + coalesce(app.storage_addon_effective_gb(p_org), 0)
    else v.base
  end
  from (
    select case
      when s.limit_overrides ? p_key then (s.limit_overrides ->> p_key)::numeric
      when p.limits ? p_key then (p.limits ->> p_key)::numeric
      else (app.plan_key_defaults() -> 'limits' ->> p_key)::numeric
    end as base
    from public.subscriptions s
    join public.plans p on p.key = s.plan_key
    where s.organization_id = p_org
  ) v
$$;

-- the plan's own storage (overrides included), without the add-on; null = no cap
create or replace function app.storage_base_gb(p_org uuid) returns numeric
language sql stable security definer
set search_path = ''
as $$
  select case
    when s.limit_overrides ? 'storage_gb' then (s.limit_overrides ->> 'storage_gb')::numeric
    when p.limits ? 'storage_gb' then (p.limits ->> 'storage_gb')::numeric
    else (app.plan_key_defaults() -> 'limits' ->> 'storage_gb')::numeric
  end
  from public.subscriptions s
  join public.plans p on p.key = s.plan_key
  where s.organization_id = p_org
$$;
revoke all on function app.storage_base_gb(uuid) from public, anon, authenticated, service_role;

-- ----------------------------------------------------------------------------
-- Prices
-- ----------------------------------------------------------------------------
-- the price a holder's renewal pays at a moment ((865) ב); null = never priced
create or replace function app.storage_addon_price_at(p_gb integer, p_at timestamptz) returns bigint
language sql stable security definer
set search_path = ''
as $$
  select h.price_agorot from app.storage_addon_price_history h
   where h.gb = p_gb and h.effective_from <= p_at and h.superseded_at is null
   order by h.created_at desc, h.effective_from desc limit 1
$$;
revoke all on function app.storage_addon_price_at(integer, timestamptz) from public, anon, authenticated, service_role;

-- review (865 boundary): a rise takes effect at the start of the Israel day 31 days after today (so at least 30 days after
-- the change); a business's renewal pays it when its period starts (the business day's start) at or after that moment
create or replace function app.storage_addon_rise_from(p_at timestamptz) returns timestamptz
language sql stable
set search_path = ''
as $$
  -- delta review 3: the later of the Israel day 31 ahead and p_at + 30 days, rounded up to an Israel day start (a clock change
  -- can put p_at + 30 days past that midnight)
  select greatest(
    (((p_at at time zone 'Asia/Jerusalem')::date + 31)::timestamp) at time zone 'Asia/Jerusalem',
    case when ((p_at + interval '30 days') at time zone 'Asia/Jerusalem')::time = '00:00'
         then p_at + interval '30 days'
         else ((((p_at + interval '30 days') at time zone 'Asia/Jerusalem')::date + 1)::timestamp) at time zone 'Asia/Jerusalem' end)
$$;
revoke all on function app.storage_addon_rise_from(timestamptz) from public, anon, authenticated, service_role;

-- the first business day whose start is at or after p_at (the first renewal day that pays a change taking effect then)
create or replace function app.storage_addon_first_day(p_org uuid, p_at timestamptz) returns date
language sql stable security definer
set search_path = ''
as $$
  select case when app.billing_day_start(p_org, app.billing_day_of(p_org, p_at)) >= p_at then app.billing_day_of(p_org, p_at)
              else app.billing_day_of(p_org, p_at) + 1 end
$$;
revoke all on function app.storage_addon_first_day(uuid, timestamptz) from public, anon, authenticated, service_role;

-- the businesses a price change of a size reaches: the size in force (a scheduled change folded), a scheduled smaller size,
-- or an open charge for it (review 5)
create or replace function app.storage_addon_holders(p_gb integer) returns setof uuid
language sql stable security definer
set search_path = ''
as $$
  select a.organization_id from app.storage_addons a
   where (app.storage_addon_held_gb(a.organization_id) = p_gb and app.storage_addon_billable(a.organization_id))
      or (a.next_gb = p_gb and a.next_from > app.billing_today(a.organization_id))
  union
  select r.organization_id from app.billing_requests r
   where r.purpose = 'storage_addon' and r.status in ('pending', 'unrecorded') and r.storage_addon_gb = p_gb
$$;
revoke all on function app.storage_addon_holders(integer) from public, anon, authenticated, service_role;

-- the sizes on sale with their list price, ascending
create or replace function app.storage_addons_on_sale() returns jsonb
language sql stable security definer
set search_path = ''
as $$
  select coalesce(jsonb_agg(jsonb_build_object('gb', a.gb, 'price_agorot', a.price_agorot) order by a.gb), '[]'::jsonb)
    from app.storage_addon_prices a where a.on_sale
$$;
revoke all on function app.storage_addons_on_sale() from public, anon, authenticated, service_role;

-- the add-on amount of one renewed cycle (a monthly price x 1, or x 12 for annual); 0 without one
create or replace function app.storage_addon_cycle_net(p_monthly bigint, p_cycle text) returns bigint
language sql immutable
set search_path = ''
as $$
  select case when p_monthly is null or p_monthly <= 0 then 0
              when p_cycle = 'annual' then p_monthly * 12 else p_monthly end
$$;
revoke all on function app.storage_addon_cycle_net(bigint, text) from public, anon, authenticated, service_role;

-- Set (or take off sale, p_price null) one size's list price; at most 10 sizes and 5 on sale. A rise reaches holders' renewals
-- 30 days later, with a notice to their owners now; a drop at once.
create or replace function public.platform_set_storage_addon_price(p_gb integer, p_price bigint) returns void
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_row app.storage_addon_prices;
  v_ref bigint;
  v_from timestamptz;
  v_superseded uuid[];
  v_rise uuid;
begin
  perform app.require_platform(array[]::text[]);
  if p_gb is null or p_gb < 1 or p_gb > 10000 then
    raise exception 'add-on size out of range' using errcode = '22023', hint = 'storage_addon:size';
  end if;
  if p_price is not null and (p_price < 100 or p_price > 10000000) then
    raise exception 'add-on price out of range' using errcode = '22023', hint = 'storage_addon:price';
  end if;
  perform pg_advisory_xact_lock(hashtextextended('storage_addon_prices', 0));
  select * into v_row from app.storage_addon_prices a where a.gb = p_gb;
  if v_row.gb is null and (select count(*) from app.storage_addon_prices) >= 10 then
    raise exception 'too many add-on sizes' using errcode = 'P0001', hint = 'storage_addon:max';
  end if;
  if p_price is not null and not coalesce(v_row.on_sale, false)
     and (select count(*) from app.storage_addon_prices a where a.on_sale) >= 5 then
    raise exception 'too many add-ons on sale' using errcode = 'P0001', hint = 'storage_addon:max';
  end if;
  insert into app.storage_addon_prices as a (gb, price_agorot, on_sale, updated_by, updated_at)
  values (p_gb, p_price, p_price is not null, auth.uid(), now())
  on conflict (gb) do update
     set price_agorot = coalesce(excluded.price_agorot, a.price_agorot), on_sale = excluded.on_sale,
         updated_by = excluded.updated_by, updated_at = now();
  if p_price is not null then
    v_ref := app.storage_addon_price_at(p_gb, now());
    -- a change that has not taken effect yet is superseded by this one
    with s as (
      update app.storage_addon_price_history h set superseded_at = now()
       where h.gb = p_gb and h.effective_from > now() and h.superseded_at is null
      returning h.id)
    select coalesce(array_agg(s.id), '{}') into v_superseded from s;
    if v_ref is null or p_price < v_ref then
      -- a first price or a drop holds for every renewal priced from now on, whatever day its period starts
      insert into app.storage_addon_price_history (gb, price_agorot, effective_from, created_by)
      values (p_gb, p_price, '-infinity', auth.uid());
      -- owner (871) ג: a drop applies at once, with one notice to the owners of the businesses holding the size (in force or
      -- scheduled) and of those told of a rise it replaces
      if v_ref is not null then
        insert into public.notifications (organization_id, user_id, type, title, body, entity_type, entity_id)
        select m.organization_id, m.user_id, 'system', 'מחיר תוספת האחסון ירד',
               'המחיר של תוספת האחסון ' || p_gb || ' GB ירד ל-' || app.billing_amount_text(p_price)
               || ' לחודש לפני מע"מ. המחיר החדש חל מעכשיו, כבר בחיוב החידוש הבא של המנוי.',
               'subscription', m.organization_id
          from (select h.org from app.storage_addon_holders(p_gb) h(org)
                union
                select n.organization_id from app.storage_addon_rise_notices n where n.history_id = any (v_superseded)) t
          join public.memberships m on m.organization_id = t.org and m.status = 'active' and m.role = 'owner';
      end if;
    elsif p_price > v_ref then
      v_from := app.storage_addon_rise_from(now());
      insert into app.storage_addon_price_history (gb, price_agorot, effective_from, created_by)
      values (p_gb, p_price, v_from, auth.uid())
      returning id into v_rise;
      -- the businesses told, kept so a later cancel reaches the same ones (delta review 5); a business told of a rise this one
      -- replaces is told again with the new price
      insert into app.storage_addon_rise_notices (history_id, organization_id)
      select v_rise, h.org from app.storage_addon_holders(p_gb) h(org)
      union
      select v_rise, n.organization_id from app.storage_addon_rise_notices n where n.history_id = any (v_superseded)
      on conflict do nothing;
      -- (865) ב: the owners of every business the size reaches are told now, at least 30 days before
      insert into public.notifications (organization_id, user_id, type, title, body, entity_type, entity_id)
      select m.organization_id, m.user_id, 'system', 'מחיר תוספת האחסון משתנה',
             'המחיר של תוספת האחסון ' || p_gb || ' GB יהיה ' || app.billing_amount_text(p_price)
             || ' לחודש לפני מע"מ, בכל חידוש של המנוי שמתחיל ב-'
             || to_char(app.storage_addon_first_day(m.organization_id, v_from), 'DD/MM/YYYY')
             || ' או אחריו. אפשר להסיר או להקטין את התוספת במסך החבילה.',
             'subscription', m.organization_id
        from app.storage_addon_rise_notices n
        join public.memberships m on m.organization_id = n.organization_id and m.status = 'active' and m.role = 'owner'
       where n.history_id = v_rise;
    end if;
    -- review 5: an announced rise that this change replaces without another rise is told as cancelled
    if cardinality(v_superseded) > 0 and (v_ref is null or p_price = v_ref) then
      insert into public.notifications (organization_id, user_id, type, title, body, entity_type, entity_id)
      select m.organization_id, m.user_id, 'system', 'העלאת המחיר של תוספת האחסון בוטלה',
             'העלאת המחיר שהודענו עליה לתוספת האחסון ' || p_gb || ' GB בוטלה. המחיר בחידושים הבאים: '
             || app.billing_amount_text(p_price) || ' לחודש לפני מע"מ.',
             'subscription', m.organization_id
        from (select distinct n.organization_id from app.storage_addon_rise_notices n where n.history_id = any (v_superseded)) n
        join public.memberships m on m.organization_id = n.organization_id and m.status = 'active' and m.role = 'owner';
    end if;
  end if;
  perform app.log_platform('storage_addon.price', null, jsonb_build_object(
    'gb', p_gb, 'price_before', v_row.price_agorot, 'price_after', p_price, 'effective_from', v_from));
end;
$$;
revoke all on function public.platform_set_storage_addon_price(integer, bigint) from public, anon;
grant execute on function public.platform_set_storage_addon_price(integer, bigint) to authenticated;

-- staff: every size with its list price, whether on sale, the price holders pay now, a change waiting to take effect and how
-- many businesses hold it
create or replace function public.platform_storage_addon_prices() returns jsonb
language plpgsql stable security definer
set search_path = ''
as $$
begin
  perform app.require_platform(array['finance', 'support', 'readonly']);
  return jsonb_build_object('sizes', coalesce((
    select jsonb_agg(jsonb_build_object(
             'gb', a.gb, 'price_agorot', a.price_agorot, 'on_sale', a.on_sale, 'updated_at', a.updated_at,
             'holder_price_agorot', app.storage_addon_price_at(a.gb, now()),
             'pending', (select jsonb_build_object('price_agorot', h.price_agorot, 'effective_from', h.effective_from)
                           from app.storage_addon_price_history h
                          where h.gb = a.gb and h.effective_from > now() and h.superseded_at is null
                          order by h.created_at desc limit 1),
             'holders', (select count(*) from app.storage_addons s
                          where app.storage_addon_held_gb(s.organization_id) = a.gb and app.storage_addon_billable(s.organization_id)))
           order by a.gb)
      from app.storage_addon_prices a), '[]'::jsonb));
end;
$$;
revoke all on function public.platform_storage_addon_prices() from public, anon;
grant execute on function public.platform_storage_addon_prices() to authenticated;

-- ----------------------------------------------------------------------------
-- The owner's choice
-- ----------------------------------------------------------------------------
-- why a larger size cannot be chosen now (the hint) or null
create or replace function app.storage_addon_refusal(p_org uuid) returns text
language plpgsql stable security definer
set search_path = ''
as $$
declare
  v_sub public.subscriptions;
begin
  if not app.billing_org_open(p_org) or not app.billing_status_ok(p_org) then
    return 'billing:closed';
  end if;
  select * into v_sub from public.subscriptions s where s.organization_id = p_org;
  if v_sub.organization_id is null then
    return 'billing:closed';
  end if;
  if v_sub.cancel_at_period_end then
    return 'billing:cancel_scheduled';
  end if;
  if not app.storage_addon_paid_period(p_org) then
    return 'billing:storage_unpaid';
  end if;
  if app.storage_base_gb(p_org) is null then
    return 'billing:storage_unlimited';
  end if;
  return null;
end;
$$;
revoke all on function app.storage_addon_refusal(uuid) from public, anon, authenticated, service_role;

-- a paid period runs now (app.billing_plan_change's rule)
create or replace function app.storage_addon_paid_period(p_org uuid) returns boolean
language sql stable security definer
set search_path = ''
as $$
  select coalesce((select s.status = 'active' and s.provider is not null and s.current_period_start is not null
                          and s.current_period_end is not null
                          and app.billing_day_of(p_org, s.current_period_end) > app.billing_today(p_org)
                     from public.subscriptions s where s.organization_id = p_org), false)
$$;
revoke all on function app.storage_addon_paid_period(uuid) from public, anon, authenticated, service_role;

-- What choosing p_gb does now and costs (nothing written): {action: add|upgrade|schedule|unschedule|unchanged|apply, gb,
-- from_gb, net_agorot, vat_rate_bp, vat_agorot, total_agorot, period_start, period_end, total_days, days_left, cycle} or
-- {refused}. add|upgrade are charged (a zero total takes effect at once); schedule waits for the period's end; apply = a
-- smaller size or none with no paid period running (at once).
create or replace function app.storage_addon_change(p_org uuid, p_gb integer) returns jsonb
language plpgsql stable security definer
set search_path = ''
as $$
declare
  v_add app.storage_addons;
  v_sub public.subscriptions;
  v_held integer;
  v_target integer := coalesce(p_gb, 0);
  v_new bigint;
  v_old bigint;
  v_refusal text;
  v_rate integer;
  v_start date;
  v_end date;
  v_today date := app.billing_today(p_org);
  v_net bigint;
  v_cycle text;
begin
  if v_target < 0 or v_target > 10000 then
    return jsonb_build_object('refused', 'billing:storage_addon');
  end if;
  select * into v_add from app.storage_addons a where a.organization_id = p_org;
  select * into v_sub from public.subscriptions s where s.organization_id = p_org;
  -- the size in force (a scheduled change whose day came acts as it until the renewal folds it; 0 when not paid for)
  v_held := app.storage_addon_effective_gb(p_org);
  -- review of 5b5949c9 (1): a smaller size must exist and be on sale (only the size held stays with an off-sale price)
  if v_target > 0 and v_target < v_held
     and not exists (select 1 from app.storage_addon_prices p where p.gb = v_target and p.on_sale) then
    return jsonb_build_object('refused', case when exists (select 1 from app.storage_addon_prices p where p.gb = v_target)
                                              then 'billing:storage_addon_off_sale' else 'billing:storage_addon' end);
  end if;
  if v_target < v_held then
    return jsonb_build_object('gb', nullif(v_target, 0), 'from_gb', nullif(v_held, 0),
      'action', case when app.storage_addon_paid_period(p_org) then 'schedule' else 'apply' end,
      'starts_on', case when app.storage_addon_paid_period(p_org) then app.billing_day_of(p_org, v_sub.current_period_end) end,
      'net_agorot', 0, 'vat_agorot', 0, 'total_agorot', 0);
  end if;
  if v_target = v_held then
    return jsonb_build_object('gb', nullif(v_target, 0), 'from_gb', nullif(v_held, 0),
      'action', case when v_add.next_from is not null and v_today < v_add.next_from then 'unschedule' else 'unchanged' end,
      'net_agorot', 0, 'vat_agorot', 0, 'total_agorot', 0)
      || case when v_add.next_from is not null and v_today < v_add.next_from and app.storage_addon_refusal(p_org) is not null
              then jsonb_build_object('refused', app.storage_addon_refusal(p_org)) else '{}'::jsonb end;
  end if;
  -- a larger size: charged at once for the days left of the paid period
  v_refusal := app.storage_addon_refusal(p_org);
  if v_refusal is not null then
    return jsonb_build_object('refused', v_refusal);
  end if;
  select a.price_agorot into v_new from app.storage_addon_prices a where a.gb = v_target and a.on_sale;
  if v_new is null then
    -- owner (872) א: a size taken off sale stays with whoever holds it, but cannot be chosen again once removed or lapsed
    return jsonb_build_object('refused', case when exists (select 1 from app.storage_addon_prices a
                                                             where a.gb = v_target and not a.on_sale)
                                              then 'billing:storage_addon_off_sale' else 'billing:storage_addon' end);
  end if;
  -- review 2: the new size at its list price (owner question 870 (א): new choices pay the list price at once), the held size
  -- at the price its holders pay now
  -- delta review 1: the held size is credited at what this period's add-on actually cost (paid_monthly_agorot), else at the
  -- price its holders pay now
  v_old := case when v_held = 0 then 0
                when v_held = coalesce(v_add.gb, 0) and v_add.paid_monthly_agorot is not null then v_add.paid_monthly_agorot
                else coalesce(app.storage_addon_price_at(v_held, now()),
                              (select a.price_agorot from app.storage_addon_prices a where a.gb = v_held), 0) end;
  begin
    v_rate := app.vat_rate_at(v_today);
  exception when others then
    v_rate := null;
  end;
  if v_rate is null then
    return jsonb_build_object('refused', 'billing:vat');
  end if;
  v_cycle := v_sub.billing_cycle::text;
  v_start := app.billing_day_of(p_org, v_sub.current_period_start);
  v_end := app.billing_day_of(p_org, v_sub.current_period_end);
  v_net := app.billing_prorate(app.storage_addon_cycle_net(greatest(v_new - v_old, 0), v_cycle), v_end - v_start, v_end - v_today);
  return jsonb_build_object('action', case when v_held = 0 then 'add' else 'upgrade' end, 'gb', v_target,
    'from_gb', nullif(v_held, 0), 'price_agorot', v_new, 'cycle', v_cycle,
    'period_start', v_today, 'period_end', v_end, 'total_days', v_end - v_start, 'days_left', v_end - v_today,
    'net_agorot', v_net, 'vat_rate_bp', v_rate, 'vat_agorot', app.billing_vat(v_net, v_rate),
    'total_agorot', v_net + app.billing_vat(v_net, v_rate));
end;
$$;
revoke all on function app.storage_addon_change(uuid, integer) from public, anon, authenticated, service_role;

-- owners and admins: what choosing a size does and costs (nothing written)
create or replace function public.billing_storage_addon_quote(p_org uuid, p_gb integer) returns jsonb
language plpgsql stable security definer
set search_path = ''
as $$
begin
  if auth.uid() is null or p_org is null or coalesce(app.membership_role(p_org)::text, '') not in ('owner', 'admin') then
    return jsonb_build_object('allowed', false);
  end if;
  return jsonb_build_object('allowed', true) || app.storage_addon_change(p_org, p_gb);
end;
$$;
revoke all on function public.billing_storage_addon_quote(uuid, integer) from public, anon;
grant execute on function public.billing_storage_addon_quote(uuid, integer) to authenticated;

-- the size a renewal of the period starting p_start bills (the scheduled one when its day came); 0 = none
create or replace function app.storage_addon_renewal_gb(p_org uuid, p_start date) returns integer
language sql stable security definer
set search_path = ''
as $$
  -- delta review 4, review of be4ae4af 1: nothing after a lapse that was the customer's fault (it must be chosen again)
  select case when app.storage_addon_billable(p_org) then coalesce((
    select case when a.next_from is not null and a.next_from <= p_start then a.next_gb else a.gb end
      from app.storage_addons a where a.organization_id = p_org), 0) else 0 end
$$;
revoke all on function app.storage_addon_renewal_gb(uuid, date) from public, anon, authenticated, service_role;

-- owners and admins: the sizes on sale (empty = hidden), the add-on in force and any scheduled change, the plan's storage,
-- the bytes in use, the next renewal and what the add-on adds to it, a price change waiting to reach it, an open charge for a
-- larger size, and the refusal for a larger size (or null)
create or replace function public.billing_storage_addons(p_org uuid) returns jsonb
language plpgsql stable security definer
set search_path = ''
as $$
declare
  v_sub public.subscriptions;
  v_acc app.billing_accounts;
  v_add app.storage_addons;
  v_cycle text;
  v_renews date;
  v_size integer;
  v_price bigint;
  v_pending jsonb;
begin
  if auth.uid() is null or p_org is null or coalesce(app.membership_role(p_org)::text, '') not in ('owner', 'admin') then
    return jsonb_build_object('allowed', false);
  end if;
  select * into v_sub from public.subscriptions s where s.organization_id = p_org;
  select * into v_acc from app.billing_accounts a where a.organization_id = p_org;
  select * into v_add from app.storage_addons a where a.organization_id = p_org;
  v_cycle := coalesce(v_acc.next_cycle, v_sub.billing_cycle::text);
  v_renews := case when v_sub.current_period_end is not null and v_sub.provider is not null and not v_sub.cancel_at_period_end
                   then app.billing_day_of(p_org, v_sub.current_period_end) end;
  v_size := case when v_renews is not null then app.storage_addon_renewal_gb(p_org, v_renews) else 0 end;
  -- review: nothing is added to a renewal while the plan has no storage cap
  v_price := case when v_size > 0 and app.storage_base_gb(p_org) is not null
                  then app.storage_addon_price_at(v_size, app.billing_day_start(p_org, v_renews)) end;
  if v_size > 0 then
    select jsonb_build_object('gb', h.gb, 'price_agorot', h.price_agorot,
                              'effective_on', app.storage_addon_first_day(p_org, h.effective_from))
      into v_pending
      from app.storage_addon_price_history h
     where h.gb = v_size and h.effective_from > now() and h.superseded_at is null
     order by h.created_at desc limit 1;
  end if;
  return jsonb_build_object(
    'allowed', true,
    'owner', app.membership_role(p_org) = 'owner',
    'sizes', app.storage_addons_on_sale(),
    'addon', case when app.storage_addon_effective_gb(p_org) > 0 or v_add.next_gb is not null then jsonb_build_object(
      'gb', nullif(app.storage_addon_effective_gb(p_org), 0),
      'next_gb', case when v_add.next_from is not null and app.billing_today(p_org) < v_add.next_from then v_add.next_gb end,
      'next_from', case when v_add.next_from is not null and app.billing_today(p_org) < v_add.next_from then v_add.next_from end,
      'monthly_agorot', app.storage_addon_price_at(nullif(app.storage_addon_effective_gb(p_org), 0), now())) end,
    'plan_gb', app.storage_base_gb(p_org),
    'limit_gb', app.org_limit(p_org, 'storage_gb'),
    'used_bytes', app.files_storage_used(p_org, null),
    -- delta review 4: an add-on that ended because its period was not renewed (cleared by the next purchase)
    'lapsed_gb', case when not app.storage_addon_in_force(p_org) then nullif(coalesce(v_add.gb, 0), 0) end,
    'renews_on', v_renews,
    'renewal_cycle', v_cycle,
    'renewal_gb', nullif(v_size, 0),
    'renewal_addon_net', case when v_price is null then 0 else app.storage_addon_cycle_net(v_price, v_cycle) end,
    'price_change', v_pending,
    'pending_gb', (select r.storage_addon_gb from app.billing_requests r
                    where r.organization_id = p_org and r.purpose = 'storage_addon' and r.status in ('pending', 'unrecorded')
                    order by r.created_at desc limit 1),
    'refused', app.storage_addon_refusal(p_org),
    'busy', exists (select 1 from app.billing_requests r
                     where r.organization_id = p_org and r.kind = 'charge' and r.status in ('pending', 'unrecorded')));
end;
$$;
revoke all on function public.billing_storage_addons(uuid) from public, anon;
grant execute on function public.billing_storage_addons(uuid) to authenticated;

-- The owner chooses p_gb (null or 0 = none) at the total shown. Answers {status: pending|set|scheduled|unscheduled|removed|
-- unchanged, request_id?, gb, over_limit?} or the earlier answer of the same key.
create or replace function public.billing_storage_addon_set(p_org uuid, p_key uuid, p_gb integer, p_shown_total bigint)
returns jsonb
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_old app.billing_requests;
  v_change jsonb;
  v_acc app.billing_accounts;
  v_add app.storage_addons;
  v_req app.billing_requests;
  v_job uuid;
  v_limit numeric;
  v_action text;
  v_gb integer := nullif(p_gb, 0);
begin
  if auth.uid() is null or p_org is null or app.membership_role(p_org) is distinct from 'owner' then
    raise exception 'only the business''s owner manages its billing' using errcode = '42501', hint = 'billing:owner';
  end if;
  if not exists (select 1 from public.organizations o where o.id = p_org and o.deleted_at is null) then
    raise exception 'this business cannot be billed now' using errcode = 'P0001', hint = 'billing:closed';
  end if;
  if p_key is null then
    raise exception 'a request key is required' using errcode = '22023';
  end if;
  -- one lock order everywhere (public.billing_ai_pack_begin's): an open charge request first, then the subscription
  begin
    perform 1 from app.billing_requests r
     where r.organization_id = p_org and r.kind = 'charge' and r.status in ('pending', 'unrecorded')
     order by r.id for update;
    perform 1 from public.subscriptions s where s.organization_id = p_org for update;
  exception when deadlock_detected then
    raise exception 'another charge is still open' using errcode = 'P0001', hint = 'billing:busy';
  end;
  select * into v_old from app.billing_requests r where r.organization_id = p_org and r.idempotency_key = p_key;
  if v_old.id is not null then
    return jsonb_build_object('status', v_old.status, 'request_id', v_old.id, 'gb', v_old.storage_addon_gb);
  end if;
  if exists (select 1 from app.billing_requests r
              where r.organization_id = p_org and r.kind = 'charge' and r.status in ('pending', 'unrecorded')) then
    raise exception 'another charge is still open' using errcode = 'P0001', hint = 'billing:busy';
  end if;
  insert into app.storage_addons (organization_id) values (p_org) on conflict (organization_id) do nothing;
  select * into v_add from app.storage_addons a where a.organization_id = p_org for update;

  v_change := app.storage_addon_change(p_org, v_gb);
  v_action := v_change ->> 'action';
  if v_action in ('add', 'upgrade', 'unschedule') then
    perform app.billing_owner_check(p_org);
  end if;
  case v_change ->> 'refused'
    when 'billing:cancel_scheduled' then
      raise exception 'a cancel is scheduled' using errcode = 'P0001', hint = 'billing:cancel_scheduled';
    when 'billing:storage_unpaid' then
      raise exception 'no paid period runs now' using errcode = 'P0001', hint = 'billing:storage_unpaid';
    when 'billing:storage_unlimited' then
      raise exception 'the plan has no storage cap' using errcode = 'P0001', hint = 'billing:storage_unlimited';
    when 'billing:storage_addon' then
      raise exception 'this add-on is not sold' using errcode = 'P0001', hint = 'billing:storage_addon';
    when 'billing:storage_addon_off_sale' then
      raise exception 'this add-on is no longer sold' using errcode = 'P0001', hint = 'billing:storage_addon_off_sale';
    when 'billing:vat' then
      raise exception 'the add-on cannot be bought now' using errcode = 'P0001', hint = 'billing:vat';
    else
      if v_change ? 'refused' then
        raise exception 'this business cannot be billed now' using errcode = 'P0001', hint = 'billing:closed';
      end if;
  end case;

  if v_action in ('add', 'upgrade') then
    if p_shown_total is null or (v_change ->> 'total_agorot')::bigint <> p_shown_total then
      raise exception 'the price changed since it was shown' using errcode = 'P0001', hint = 'billing:price_changed';
    end if;
    select * into v_acc from app.billing_accounts a where a.organization_id = p_org for update;
    if v_acc.token_ciphertext is null or not app.billing_provider_usable(v_acc.provider) then
      raise exception 'add a payment method first' using errcode = 'P0001', hint = 'billing:no_method';
    end if;
    if (v_change ->> 'total_agorot')::bigint = 0 then
      update app.storage_addons a set gb = v_gb, next_gb = null, next_from = null, set_at = now(), set_by = auth.uid(),
                                      paid_monthly_agorot = coalesce(a.paid_monthly_agorot, (v_change ->> 'price_agorot')::bigint),
                                      paid_through = (v_change ->> 'period_end')::date, updated_at = now()
       where a.organization_id = p_org;
      v_action := 'set';
    else
      begin
        insert into app.billing_requests
          (organization_id, kind, purpose, idempotency_key, status, billing_cycle, period_start, period_end, from_period_end,
           net_agorot, vat_rate_bp, vat_agorot, total_agorot, provider, requested_by,
           storage_addon_gb, storage_addon_agorot, storage_addon_from_gb, storage_addon_monthly_agorot)
        values
          (p_org, 'charge', 'storage_addon', p_key, 'pending', v_change ->> 'cycle', (v_change ->> 'period_start')::date,
           (v_change ->> 'period_end')::date, (v_change ->> 'period_end')::date, (v_change ->> 'net_agorot')::bigint,
           (v_change ->> 'vat_rate_bp')::integer, (v_change ->> 'vat_agorot')::bigint, (v_change ->> 'total_agorot')::bigint,
           v_acc.provider, auth.uid(), v_gb, (v_change ->> 'net_agorot')::bigint, (v_change ->> 'from_gb')::integer,
           (v_change ->> 'price_agorot')::bigint)
        returning * into v_req;
      exception when unique_violation then
        raise exception 'another charge is still open' using errcode = 'P0001', hint = 'billing:busy';
      end;
      v_job := app.enqueue_job(p_org, 'billing.charge', jsonb_build_object('request_id', v_req.id));
      update app.billing_requests r set job_id = v_job where r.id = v_req.id;
      v_action := 'pending';
    end if;
  elsif v_action = 'schedule' then
    update app.storage_addons a set next_gb = coalesce(v_gb, 0), next_from = (v_change ->> 'starts_on')::date,
                                    set_at = now(), set_by = auth.uid(), updated_at = now()
     where a.organization_id = p_org;
    v_action := 'scheduled';
  elsif v_action = 'apply' then
    update app.storage_addons a set gb = v_gb, next_gb = null, next_from = null, set_at = now(), set_by = auth.uid(),
                                    paid_monthly_agorot = null, updated_at = now()
     where a.organization_id = p_org;
    v_action := case when v_gb is null then 'removed' else 'set' end;
  elsif v_action = 'unschedule' then
    update app.storage_addons a set next_gb = null, next_from = null, set_at = now(), set_by = auth.uid(), updated_at = now()
     where a.organization_id = p_org;
    v_action := 'unscheduled';
  else
    return jsonb_build_object('status', 'unchanged', 'gb', v_gb);
  end if;

  insert into public.audit_log (organization_id, actor_id, action, entity_type, entity_id, changes)
  values (p_org, auth.uid(), 'billing_storage_addon', 'subscriptions', p_org,
          jsonb_strip_nulls(jsonb_build_object('status', v_action, 'gb_before', v_change -> 'from_gb', 'gb_after', v_gb,
                                               'starts_on', v_change -> 'starts_on', 'request_id', v_req.id,
                                               'total_agorot', v_req.total_agorot)));
  v_limit := app.org_limit(p_org, 'storage_gb');
  return jsonb_build_object('status', v_action, 'request_id', v_req.id, 'gb', v_gb,
    'starts_on', v_change -> 'starts_on',
    'over_limit', v_limit is not null and app.files_storage_used(p_org, null) > v_limit * 1024 * 1024 * 1024);
end;
$$;
revoke all on function public.billing_storage_addon_set(uuid, uuid, integer, bigint) from public, anon;
grant execute on function public.billing_storage_addon_set(uuid, uuid, integer, bigint) to authenticated;

-- ----------------------------------------------------------------------------
-- The billing screen's reads, with the add-on
-- ----------------------------------------------------------------------------
create or replace function public.billing_summary(p_org uuid) returns jsonb
language plpgsql stable security definer
set search_path = ''
as $$
declare
  v_sub public.subscriptions;
  v_acc app.billing_accounts;
  v_can app.billing_cancellations;
  v_today date;
  v_end date;
  v_state text;
  v_add app.storage_addons;
begin
  if auth.uid() is null or p_org is null or coalesce(app.membership_role(p_org)::text, '') not in ('owner', 'admin') then
    return jsonb_build_object('allowed', false);
  end if;
  select * into v_sub from public.subscriptions s where s.organization_id = p_org;
  select * into v_acc from app.billing_accounts a where a.organization_id = p_org;
  select * into v_can from app.billing_cancellations c where c.organization_id = p_org and c.ended_at is null;
  -- BIL-13 (021632): the held storage add-on
  select * into v_add from app.storage_addons a where a.organization_id = p_org;
  v_today := app.billing_today(p_org);
  v_end := case when v_sub.current_period_end is not null then app.billing_day_of(p_org, v_sub.current_period_end) end;
  v_state := case when v_can.closed_at is not null then 'closed'
                  when v_can.read_only_at is not null then 'read_only'
                  when v_can.id is not null or v_sub.cancel_at_period_end then 'scheduled' end;
  return jsonb_build_object(
    'allowed', true,
    'owner', app.membership_role(p_org) = 'owner',
    'open', app.billing_org_open(p_org),
    'today', v_today,
    'seats_in_use', app.billing_seats_in_use(p_org),
    'subscription', jsonb_build_object(
      'plan_key', v_sub.plan_key, 'status', v_sub.status, 'billing_cycle', v_sub.billing_cycle, 'seats', v_sub.seats,
      'paid', v_sub.provider is not null,
      'period_start', case when v_sub.current_period_start is not null then app.billing_day_of(p_org, v_sub.current_period_start) end,
      'period_end', v_end),
    -- BIL-10: the scheduled cancel, the end date and the read-only period
    'can_cancel', app.membership_role(p_org) = 'owner' and v_state is null and v_sub.status = 'active'
                  and v_sub.provider is not null and v_end is not null and v_end > v_today
                  and app.billing_org_open(p_org) and app.billing_status_ok(p_org),
    'cancellation', case when v_state is not null then jsonb_build_object(
      'state', v_state,
      'automatic', v_can.id is not null,
      'period_end', case when v_can.id is not null then app.billing_day_of(p_org, v_can.period_end) else v_end end,
      'closes_on', case when v_can.closes_at is not null then app.billing_day_of(p_org, v_can.closes_at) end,
      'can_withdraw', app.membership_role(p_org) = 'owner' and v_state = 'scheduled' and v_sub.cancel_at_period_end
                      and v_sub.status = 'active' and v_end is not null and v_end > v_today) end,
    'method', case when v_acc.token_ciphertext is not null then
      jsonb_build_object('last4', v_acc.card_last4, 'exp_month', v_acc.card_exp_month, 'exp_year', v_acc.card_exp_year,
                         'set_at', v_acc.token_set_at) end,
    'next', case when v_acc.next_plan_key is not null or v_acc.next_seats is not null or v_acc.next_cycle is not null then
      jsonb_build_object('plan_key', v_acc.next_plan_key, 'seats', v_acc.next_seats, 'billing_cycle', v_acc.next_cycle) end,
    -- BIL-13 (021632): the add-on in force, a scheduled change, and what the next renewal adds (0 on an uncapped plan)
    -- delta review 4: an add-on that ended unpaid; the next purchase does not carry it over
    'storage_addon_lapsed_gb', case when not app.storage_addon_in_force(p_org) then nullif(coalesce(v_add.gb, 0), 0) end,
    'storage_addon', case when app.storage_addon_effective_gb(p_org) > 0
                               or (v_add.next_gb is not null and app.storage_addon_in_force(p_org)) then
      jsonb_build_object('gb', nullif(app.storage_addon_effective_gb(p_org), 0),
                         'next_gb', case when v_add.next_from > v_today then v_add.next_gb end,
                         'next_from', case when v_add.next_from > v_today then v_add.next_from end,
                         'renewal_net', case when app.storage_base_gb(p_org) is null or v_end is null then 0
                                             else app.storage_addon_cycle_net(
                                                    app.storage_addon_price_at(nullif(app.storage_addon_renewal_gb(p_org, v_end), 0),
                                                                               app.billing_day_start(p_org, v_end)),
                                                    coalesce(v_acc.next_cycle, v_sub.billing_cycle::text)) end) end,
    'requests', coalesce((select jsonb_agg(jsonb_build_object(
        'id', r.id, 'kind', r.kind, 'purpose', r.purpose, 'status', r.status, 'total_agorot', r.total_agorot,
        'period_start', r.period_start, 'period_end', r.period_end, 'plan_key', r.plan_key, 'seats', r.seats,
        -- RVW-141: the provider's page is the owner's only
        'hosted_url', case when r.status = 'page_ready' and app.membership_role(p_org) = 'owner' then r.hosted_url end,
        'error_code', r.error_code,
        'created_at', r.created_at) order by r.created_at desc)
      from (select * from app.billing_requests q where q.organization_id = p_org order by q.created_at desc limit 20) r), '[]'::jsonb),
    'invoices', coalesce((select jsonb_agg(jsonb_build_object(
        'number', i.number, 'issued_on', i.issued_on, 'description', i.description, 'net_agorot', i.net_agorot,
        'vat_rate_bp', i.vat_rate_bp, 'vat_agorot', i.vat_agorot, 'total_agorot', i.total_agorot, 'status', i.status,
        'emailed', i.emailed_at is not null) order by i.number desc)
      from (select * from app.billing_invoices v where v.organization_id = p_org order by v.number desc limit 50) i), '[]'::jsonb));
end;
$$;
revoke all on function public.billing_summary(uuid) from public, anon;
grant execute on function public.billing_summary(uuid) to authenticated;


-- what a change would do and cost (owners and admins; nothing is written); BIL-13 (021632): 'storage_addon_net' is what the
-- storage add-on adds to the next period of the quoted cycle (0 without one, or while the plan has no storage cap)
create or replace function public.billing_quote(p_org uuid, p_plan text, p_cycle text, p_seats integer) returns jsonb
language plpgsql stable security definer
set search_path = ''
as $$
declare
  v_end date;
  v_change jsonb;
begin
  if auth.uid() is null or p_org is null or coalesce(app.membership_role(p_org)::text, '') not in ('owner', 'admin') then
    return jsonb_build_object('allowed', false);
  end if;
  select app.billing_day_of(p_org, s.current_period_end) into v_end from public.subscriptions s where s.organization_id = p_org;
  v_change := app.billing_plan_change(p_org, p_plan, p_cycle, p_seats);
  -- delta review 4: a purchase never carries an add-on over (app.billing_apply_paid clears it); the size that ends is named
  if v_change ->> 'action' = 'purchase' then
    return jsonb_build_object('allowed', true) || v_change
           || jsonb_build_object('storage_addon_net', 0, 'storage_addon_dropped_gb',
                (select coalesce(nullif(a.gb, 0), nullif(a.next_gb, 0)) from app.storage_addons a where a.organization_id = p_org));
  end if;
  return jsonb_build_object('allowed', true) || v_change
         || jsonb_build_object('storage_addon_net', case when app.storage_base_gb(p_org) is null or v_end is null then 0
              else app.storage_addon_cycle_net(app.storage_addon_price_at(nullif(app.storage_addon_renewal_gb(p_org, v_end), 0),
                                                                          app.billing_day_start(p_org, v_end)), p_cycle) end);
end;
$$;
revoke all on function public.billing_quote(uuid, text, text, integer) from public, anon;
grant execute on function public.billing_quote(uuid, text, text, integer) to authenticated;

-- the invoice line (021627's body plus the storage add-on lines)
create or replace function app.billing_description(p_req app.billing_requests) returns text
language sql stable security definer
set search_path = ''
as $$
  select left(
    case when p_req.purpose = 'sms_pack' then
      'חבילת SMS של Mexuz, ' || p_req.sms_pack || ' מקטעים'
    when p_req.purpose = 'whatsapp_pack' then
      'טעינת ארנק הודעות WhatsApp של Mexuz, ' || app.billing_amount_text(p_req.whatsapp_pack_agorot)
    when p_req.purpose = 'ai_pack' then
      'חבילת קרדיטי AI של Mexuz, ' || p_req.ai_pack_credits || ' קרדיטים'
    when p_req.purpose = 'storage_addon' then
      'תוספת אחסון של Mexuz, ' || p_req.storage_addon_gb || ' GB'
      || case when p_req.storage_addon_from_gb is not null then ' (במקום ' || p_req.storage_addon_from_gb || ' GB)' else '' end
      || ', חלק יחסי, ' || to_char(p_req.period_start, 'DD/MM/YYYY') || '-' || to_char(p_req.period_end - 1, 'DD/MM/YYYY')
    else
    case p_req.purpose when 'seats' then 'מושבים נוספים, ' when 'upgrade' then 'שדרוג חבילה, ' else '' end
    || 'מנוי Mexuz, חבילה ' || coalesce((select p.name_he from public.plans p where p.key = p_req.plan_key), p_req.plan_key)
    || case when p_req.billing_cycle = 'annual' then ', שנתי' else ', חודשי' end
    || ', ' || p_req.seats || ' מושבים'
    || case when p_req.storage_addon_gb is not null then ', אחסון נוסף ' || p_req.storage_addon_gb || ' GB' else '' end
    || ', ' || to_char(p_req.period_start, 'DD/MM/YYYY') || '-' || to_char(p_req.period_end - 1, 'DD/MM/YYYY')
    end, 200)
$$;
revoke all on function app.billing_description(app.billing_requests) from public, anon, authenticated, service_role;

-- ----------------------------------------------------------------------------
-- The renewal (021348's body; only the add-on lines are new)
-- ----------------------------------------------------------------------------
create or replace function app.queue_billing_renewals(p_limit integer default 500) returns integer
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_row record;
  v_plan public.plans;
  v_cycle text;
  v_seats integer;
  v_end date;
  v_net bigint;
  v_rate integer;
  v_id uuid;
  v_job uuid;
  v_count integer := 0;
  v_max integer;
  v_in_use integer;
  v_addon_gb integer;
  v_addon_net bigint;
  v_addon_monthly bigint;
begin
  if not exists (select 1 from app.job_kind_seen s
                  where s.kind = 'billing.charge' and s.last_claimed_at > now() - interval '1 day') then
    return 0;
  end if;
  if not pg_try_advisory_xact_lock(hashtextextended('billing_renewals', 0)) then
    return 0;
  end if;
  -- review 2: every condition is judged in the query, so businesses that cannot be renewed now never fill the window
  for v_row in
    select s.organization_id, s.plan_key, s.billing_cycle::text as cycle, s.seats, c.start,
           a.next_plan_key, a.next_seats, a.next_cycle, a.anchor_day, a.provider, t.counted
      from public.subscriptions s
      join app.billing_accounts a on a.organization_id = s.organization_id
      cross join lateral (select app.billing_day_of(s.organization_id, s.current_period_end) as start,
                                 app.billing_today(s.organization_id) as today) c
      cross join lateral (
        -- owner (458) ב, review 1: a cycle is tried at most 3 counted times (a customer's failure, or a try staff closed as
        -- not charged), once a business day; an open, paid or unrecorded try stops new tries
        select count(*) filter (where app.billing_try_counts(r.status, r.error_code)) as counted,
               coalesce(bool_or(r.status in ('pending', 'paid', 'unrecorded')), false) as stop,
               max(app.billing_day_of(s.organization_id, coalesce(r.closed_at, r.finished_at)))
                 filter (where r.status in ('failed', 'released')) as last_day
          from app.billing_requests r
         where r.organization_id = s.organization_id and r.purpose = 'renewal' and r.period_start = c.start) t
     where s.status = 'active' and s.provider is not null and not s.cancel_at_period_end
       and s.current_period_end is not null and s.current_period_end <= now() + interval '1 day'
       and a.token_ciphertext is not null
       and c.start <= c.today
       and not t.stop and t.counted < 3
       -- delta review NEW-1 (b), M1: 3 calendar days of failures on our side since staff's latest resume stop the cycle
       and app.billing_our_failure_days(s.organization_id, c.start) < 3
       and (t.last_day is null or t.last_day < c.today)
       and app.billing_provider_usable(a.provider)
       -- review 5: not a business staff closed by hand, deleted, cancelled or waiting for its deletion
       and app.billing_org_open(s.organization_id) and app.billing_status_ok(s.organization_id)
       and not exists (select 1 from app.billing_requests r
                        where r.organization_id = s.organization_id and r.kind = 'charge' and r.status in ('pending', 'unrecorded'))
     order by s.current_period_end
     limit least(greatest(coalesce(p_limit, 500), 0), 500)
  loop
    select * into v_plan from public.plans p where p.key = coalesce(v_row.next_plan_key, v_row.plan_key);
    if v_plan.key is null or (v_plan.availability = 'hidden' and v_plan.key <> v_row.plan_key) then
      select * into v_plan from public.plans p where p.key = v_row.plan_key;
    end if;
    v_cycle := coalesce(v_row.next_cycle, v_row.cycle);
    -- lead's choice: never fewer seats than are in use on the renewal day; review 6: a plan priced per business takes its
    -- max_users (else the seats in use), a seat plan never more than its max_users
    -- delta review LOW6 (lead's rule): never fewer seats than the active seats in use; above the plan's max_users the seats in
    -- use are charged and staff are warned
    v_max := case when jsonb_typeof(v_plan.limits -> 'max_users') = 'number' then (v_plan.limits ->> 'max_users')::integer end;
    v_in_use := app.billing_seats_in_use(v_row.organization_id);
    v_seats := greatest(coalesce(v_row.next_seats, v_row.seats, 1), 1);
    if v_plan.price_unit = 'org' then
      v_seats := coalesce(v_max, v_seats);
    elsif v_max is not null then
      v_seats := least(v_seats, v_max);
    end if;
    v_seats := greatest(v_seats, v_in_use, 1);
    v_end := app.billing_period_end(v_row.start, v_cycle, coalesce(v_row.anchor_day, extract(day from v_row.start)::integer));
    v_net := app.billing_price(v_plan.price_monthly_agorot, v_plan.price_annual_agorot, v_plan.price_unit, v_cycle, v_seats);
    begin
      v_rate := app.vat_rate_at(v_row.start);
    exception when others then
      v_rate := null;
    end;
    continue when v_net is null or v_rate is null;
    -- BIL-13 (021632): the add-on in force in the renewed period (the scheduled size when its day came) joins the renewal at
    -- the price holders pay now ((865) ב) times the cycle's months, never while the plan has no storage cap. The subscription
    -- row is taken FOR UPDATE first (review 4: the lock app.billing_apply_paid takes for a zero total, so no share-to-update
    -- upgrade): public.billing_storage_addon_set takes it FOR UPDATE too, so an owner's change either lands before this read
    -- or waits and then sees this request open (billing:busy)
    perform 1 from public.subscriptions s where s.organization_id = v_row.organization_id for update;
    v_addon_gb := nullif(app.storage_addon_renewal_gb(v_row.organization_id, v_row.start), 0);
    if v_addon_gb is not null and app.storage_base_gb(v_row.organization_id) is not null then
      -- review 3: the price in force when the renewed period starts (the business day's start)
      v_addon_monthly := app.storage_addon_price_at(v_addon_gb, app.billing_day_start(v_row.organization_id, v_row.start));
      v_addon_net := app.storage_addon_cycle_net(v_addon_monthly, v_cycle);
      if v_addon_net = 0 then
        v_addon_gb := null;
      end if;
    else
      v_addon_gb := null;
    end if;
    if v_addon_gb is null then
      v_addon_net := null;
      v_addon_monthly := null;
    else
      v_net := v_net + v_addon_net;
    end if;
    begin
      insert into app.billing_requests
        (organization_id, kind, purpose, attempt, status, plan_key, billing_cycle, seats, period_start, period_end,
         from_plan_key, from_seats, from_period_end, net_agorot, vat_rate_bp, vat_agorot, total_agorot, provider,
         storage_addon_gb, storage_addon_agorot, storage_addon_monthly_agorot)
      values
        (v_row.organization_id, 'charge', 'renewal', least(v_row.counted + 1, 3), 'pending', v_plan.key, v_cycle, v_seats,
         v_row.start, v_end, v_row.plan_key, v_row.seats, v_row.start, v_net, v_rate, app.billing_vat(v_net, v_rate),
         v_net + app.billing_vat(v_net, v_rate), v_row.provider, v_addon_gb, v_addon_net, v_addon_monthly)
      returning id into v_id;
    exception when unique_violation then
      continue;
    end;
    -- delta review L6: logged once, for the request that was made
    if v_max is not null and v_in_use > v_max then
      perform app.log_platform('billing.seats_over_max', v_row.organization_id,
        jsonb_build_object('request_id', v_id, 'plan_key', v_plan.key, 'seats_in_use', v_in_use, 'max_users', v_max));
    end if;
    if v_net = 0 then
      update app.billing_requests r set status = 'paid', finished_at = now() where r.id = v_id;
      perform app.billing_apply_paid((select r from app.billing_requests r where r.id = v_id));
    else
      v_job := app.enqueue_job(v_row.organization_id, 'billing.charge', jsonb_build_object('request_id', v_id));
      update app.billing_requests r set job_id = v_job where r.id = v_id;
    end if;
    v_count := v_count + 1;
  end loop;
  return v_count;
end;
$$;
revoke all on function app.queue_billing_renewals(integer) from public, anon, authenticated, service_role;


-- ----------------------------------------------------------------------------
-- The billing functions, redefined from 021627 with only the storage add-on lines
-- ----------------------------------------------------------------------------
create or replace function app.billing_apply_paid(p_req app.billing_requests) returns uuid
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_number integer;
  v_invoice uuid;
  v_name text;
  v_tax text;
  v_balance integer;
  v_wa_balance numeric;
  v_ai_balance integer;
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
    -- BIL-13 storage add-ons (021632): a purchase starts a new paid period after a lapse (or none): an add-on held from before
    -- was not paid through the gap and ends; it must be chosen again (review, medium)
    if p_req.purpose = 'purchase' then
      perform app.storage_addon_tell_stopped(p_req.organization_id, true);
      update app.storage_addons a set gb = null, next_gb = null, next_from = null, paid_monthly_agorot = null, paid_through = null,
                                      updated_at = now()
       where a.organization_id = p_req.organization_id
         and (a.gb is not null or a.next_gb is not null or a.paid_through is not null);
    end if;
    -- BIL-13 storage add-ons (021632): a smaller size or a removal scheduled for this period's start takes its place
    if p_req.purpose = 'renewal' then
      if p_req.storage_addon_gb is null then
        -- review of f720ff13: a renewal that did not bill the add-on ends it (a lapsed add-on never comes back free)
        perform app.storage_addon_tell_stopped(p_req.organization_id, true);
        update app.storage_addons a set gb = null, next_gb = null, next_from = null, paid_monthly_agorot = null,
                                        paid_through = null, updated_at = now()
         where a.organization_id = p_req.organization_id
           and (a.gb is not null or a.next_gb is not null or a.paid_through is not null);
      else
        update app.storage_addons a set gb = nullif(a.next_gb, 0), next_gb = null, next_from = null, updated_at = now()
         where a.organization_id = p_req.organization_id and a.next_from is not null and a.next_from <= p_req.period_start;
        -- delta review 1: what the renewed period's add-on cost a month, and the day it is paid through
        update app.storage_addons a set paid_monthly_agorot = p_req.storage_addon_monthly_agorot,
                                        paid_through = p_req.period_end, updated_at = now()
         where a.organization_id = p_req.organization_id;
      end if;
    end if;
  elsif p_req.purpose = 'seats' then
    update public.subscriptions s set seats = p_req.seats, updated_at = now() where s.organization_id = p_req.organization_id;
  elsif p_req.purpose = 'upgrade' then
    update public.subscriptions s set plan_key = p_req.plan_key, seats = p_req.seats, updated_at = now()
     where s.organization_id = p_req.organization_id;
    update app.billing_accounts a
       set next_plan_key = null, next_seats = null, next_set_at = null, next_set_by = null, updated_at = now()
     where a.organization_id = p_req.organization_id;
  elsif p_req.purpose = 'sms_pack' then
    -- SMS-04 / BIL-13 (owner (510) א): the pack's segments, once per request, through SMS-06's one balance writer
    insert into app.billing_sms_grants (request_id, organization_id, pack)
    values (p_req.id, p_req.organization_id, p_req.sms_pack)
    on conflict (request_id) do nothing;
    if found then
      v_balance := app.sms_balance_move(p_req.organization_id, 'purchase', p_req.sms_pack, null, p_req.sms_pack,
                                        p_req.requested_by, null);
      update app.billing_sms_grants g set balance_after = v_balance where g.request_id = p_req.id;
      perform app.log_platform('sms.purchase', p_req.organization_id,
        jsonb_build_object('pack', p_req.sms_pack, 'balance_after', v_balance, 'request_id', p_req.id));
    end if;
  elsif p_req.purpose = 'whatsapp_pack' then
    -- WA-06 (021492, owner (751) א): the pack's amount, once per request, through the wallet's one balance writer
    insert into app.billing_whatsapp_grants (request_id, organization_id, amount_agorot)
    values (p_req.id, p_req.organization_id, p_req.whatsapp_pack_agorot)
    on conflict (request_id) do nothing;
    if found then
      v_wa_balance := app.whatsapp_balance_move(p_req.organization_id, 'purchase', p_req.whatsapp_pack_agorot, null, null,
                                                p_req.requested_by, null);
      update app.billing_whatsapp_grants g set balance_after = v_wa_balance where g.request_id = p_req.id;
      perform app.log_platform('whatsapp.purchase', p_req.organization_id,
        jsonb_build_object('amount_agorot', p_req.whatsapp_pack_agorot, 'balance_after', v_wa_balance, 'request_id', p_req.id));
    end if;
  elsif p_req.purpose = 'storage_addon' then
    -- BIL-13 storage add-ons (021632): the paid size takes effect, once per request; a scheduled smaller size is dropped
    insert into app.billing_storage_grants (request_id, organization_id, gb)
    values (p_req.id, p_req.organization_id, p_req.storage_addon_gb)
    on conflict (request_id) do nothing;
    if found then
      insert into app.storage_addons (organization_id) values (p_req.organization_id) on conflict (organization_id) do nothing;
      update app.storage_addons a set gb = p_req.storage_addon_gb, next_gb = null, next_from = null, set_at = now(),
                                      set_by = p_req.requested_by, paid_monthly_agorot = p_req.storage_addon_monthly_agorot,
                                      paid_through = p_req.period_end, updated_at = now()
       where a.organization_id = p_req.organization_id;
      perform app.log_platform('storage_addon.purchase', p_req.organization_id,
        jsonb_build_object('gb', p_req.storage_addon_gb, 'from_gb', p_req.storage_addon_from_gb, 'request_id', p_req.id));
    end if;
  elsif p_req.purpose = 'ai_pack' then
    -- BIL-13 (021627, owner (822) א): the pack's credits, once per request, through the AI balance's one writer
    insert into app.billing_ai_grants (request_id, organization_id, credits)
    values (p_req.id, p_req.organization_id, p_req.ai_pack_credits)
    on conflict (request_id) do nothing;
    if found then
      v_ai_balance := app.ai_credit_move(p_req.organization_id, 'purchase', p_req.ai_pack_credits, null, p_req.requested_by, null);
      update app.billing_ai_grants g set balance_after = v_ai_balance where g.request_id = p_req.id;
      perform app.log_platform('ai.purchase', p_req.organization_id,
        jsonb_build_object('credits', p_req.ai_pack_credits, 'balance_after', v_ai_balance, 'request_id', p_req.id));
    end if;
  end if;

  -- delta review LOW12: a charge opens a business closed because of payment; a zero total does so only for a plan whose two
  -- prices are 0 (a free plan), never a zero-cost seat change or a prorated zero on a paid plan. SMS-04: an SMS pack never
  -- opens a business (only a subscription payment does); nor does a WhatsApp wallet pack (WA-06), nor an AI pack (BIL-13)
  -- nor a storage add-on (021632)
  if p_req.purpose not in ('sms_pack', 'whatsapp_pack', 'ai_pack', 'storage_addon')
     and (coalesce(p_req.total_agorot, 0) > 0
          or exists (select 1 from public.plans p
                      where p.key = p_req.plan_key and p.price_monthly_agorot = 0 and p.price_annual_agorot = 0)) then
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


create or replace function public.billing_claim(p_job uuid, p_lease uuid) returns jsonb
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_req app.billing_requests;
  v_sub public.subscriptions;
  v_acc app.billing_accounts;
  v_attempts integer;
  v_code text;
begin
  v_req := app.billing_job_request(p_job, p_lease);
  if v_req.id is null then
    return jsonb_build_object('refused', case when exists (select 1 from app.jobs j where j.id = p_job and j.kind = 'billing.charge'
                                                              and j.status = 'running' and j.lease_id = p_lease
                                                              and j.locked_until >= now())
                                              then 'invalid' else 'stale' end);
  end if;
  v_attempts := app.billing_job_attempts(p_job);

  -- owner (461) ב: a setup request is never queued (billing_method_record keeps its answer)
  if v_req.kind = 'setup' then
    return jsonb_build_object('refused', 'finished');
  end if;

  if v_req.status = 'paid' then
    if exists (select 1 from app.billing_invoices i where i.request_id = v_req.id and i.status = 'pending') then
      return app.billing_invoice_payload(v_req);
    end if;
    return jsonb_build_object('refused', 'finished');
  end if;
  if v_req.status <> 'pending' then
    return jsonb_build_object('refused', 'finished');
  end if;

  select * into v_sub from public.subscriptions s where s.organization_id = v_req.organization_id;
  select * into v_acc from app.billing_accounts a where a.organization_id = v_req.organization_id;
  v_code := case
    when not app.billing_org_open(v_req.organization_id) or not app.billing_status_ok(v_req.organization_id) then 'billing:closed'
    when v_acc.token_ciphertext is null then 'billing:no_method'
    when not app.billing_provider_usable(v_acc.provider) or v_acc.provider is distinct from v_req.provider then 'billing:provider'
    when v_req.purpose <> 'renewal' and (v_req.requested_by is null
         or app.membership_role_of(v_req.organization_id, v_req.requested_by) is distinct from 'owner') then 'requester_gone'
    -- SMS-04 / BIL-13 (021385): a pack is charged only while the business may still buy one
    when v_req.purpose = 'sms_pack' and app.billing_sms_pack_refusal(v_req.organization_id) is not null then 'billing:closed'
    -- WA-06 (021492): a WhatsApp wallet pack is charged only while the business may still buy one
    when v_req.purpose = 'whatsapp_pack' and app.billing_whatsapp_pack_refusal(v_req.organization_id) is not null then 'billing:closed'
    -- BIL-13 (021627): an AI pack is charged only while the business may still buy one
    when v_req.purpose = 'ai_pack' and app.billing_ai_pack_refusal(v_req.organization_id) is not null then 'billing:closed'
    -- BIL-13 storage add-ons (021632): charged only while the business may still choose a larger size, the period and the
    -- size in force are those the amount was computed from
    when v_req.purpose = 'storage_addon' and app.storage_addon_refusal(v_req.organization_id) is not null then 'billing:closed'
    when v_req.purpose = 'storage_addon' and (v_sub.current_period_end is null
         or app.billing_day_of(v_req.organization_id, v_sub.current_period_end) is distinct from v_req.from_period_end
         or v_req.from_period_end <= app.billing_today(v_req.organization_id)
         or nullif(app.storage_addon_effective_gb(v_req.organization_id), 0) is distinct from v_req.storage_addon_from_gb) then 'changed'
    when v_req.purpose = 'renewal' and (v_sub.status <> 'active' or v_sub.cancel_at_period_end
         or v_sub.current_period_end is null
         or app.billing_day_of(v_req.organization_id, v_sub.current_period_end) <> v_req.period_start) then 'changed'
    when v_req.purpose in ('seats', 'upgrade') and (v_sub.plan_key is distinct from v_req.from_plan_key
         or v_sub.seats is distinct from v_req.from_seats or v_sub.current_period_end is null
         or app.billing_day_of(v_req.organization_id, v_sub.current_period_end) is distinct from v_req.from_period_end
         or v_req.from_period_end <= app.billing_today(v_req.organization_id)) then 'changed'
    when v_req.purpose = 'purchase' and v_sub.plan_key is distinct from v_req.from_plan_key then 'changed'
  end;
  if v_code is not null then
    -- the first try cannot have reached the provider; a later one may have
    perform app.billing_charge_end(v_req, case when v_attempts > 1 then 'unrecorded' else 'failed' end, v_code);
    return jsonb_build_object('refused', v_code);
  end if;
  return jsonb_build_object('mode', 'charge', 'request_id', v_req.id, 'provider', v_req.provider,
                            'token_ciphertext', v_acc.token_ciphertext, 'token_ref', v_acc.token_ref,
                            'amount_agorot', v_req.total_agorot, 'currency', v_req.currency,
                            'description', app.billing_description(v_req));
end;
$$;
revoke all on function public.billing_claim(uuid, uuid) from public, anon, authenticated;
grant execute on function public.billing_claim(uuid, uuid) to service_role;


create or replace function app.billing_charge_end(p_req app.billing_requests, p_status text, p_code text) returns void
language plpgsql volatile security definer
set search_path = ''
as $$
begin
  update app.billing_requests r set status = p_status, error_code = p_code, finished_at = now() where r.id = p_req.id;
  if p_status = 'failed' and app.billing_our_code(p_code) then
    perform app.log_platform('billing.our_failure', p_req.organization_id,
      jsonb_build_object('request_id', p_req.id, 'purpose', p_req.purpose, 'code', p_code));
    -- delta review NEW-1 (b), L3, L4: the third calendar day of our failures on one cycle stops its tries and alarms staff,
    -- once per cycle and resume
    if p_req.purpose = 'renewal' and app.billing_our_failure_days(p_req.organization_id, p_req.period_start) >= 3
       and not exists (select 1 from app.platform_log l
                        where l.organization_id = p_req.organization_id and l.action = 'billing.our_failure_alarm'
                          and (l.details ->> 'period_start')::date = p_req.period_start
                          and l.created_at > coalesce((select a.our_failures_resumed_at from app.billing_accounts a
                                                        where a.organization_id = p_req.organization_id), '-infinity'::timestamptz)) then
      perform app.log_platform('billing.our_failure_alarm', p_req.organization_id,
        jsonb_build_object('period_start', p_req.period_start, 'code', p_code));
    end if;
    if p_req.purpose = 'sms_pack' then
      -- SMS-04 (021385): a pack's own words (DRAFT)
      perform app.billing_notice(p_req.organization_id, 'חבילת ה-SMS לא נרכשה',
        'בגלל תקלה אצלנו לא ביצענו את החיוב של ' || app.billing_amount_text(p_req.total_agorot) || ' על חבילת SMS. לא חויבתם. נסו שוב מאוחר יותר במסך החבילה.');
    elsif p_req.purpose = 'storage_addon' then
      -- BIL-13 storage add-ons (021632): the add-on's own words (DRAFT)
      perform app.billing_notice(p_req.organization_id, 'תוספת האחסון לא נוספה',
        'בגלל תקלה אצלנו לא ביצענו את החיוב של ' || app.billing_amount_text(p_req.total_agorot) || ' על תוספת אחסון. לא חויבתם, והמכסה לא השתנתה. נסו שוב מאוחר יותר במסך החבילה.');
    elsif p_req.purpose = 'ai_pack' then
      -- BIL-13 (021627): a pack's own words (DRAFT)
      perform app.billing_notice(p_req.organization_id, 'חבילת קרדיטי ה-AI לא נרכשה',
        'בגלל תקלה אצלנו לא ביצענו את החיוב של ' || app.billing_amount_text(p_req.total_agorot) || ' על חבילת קרדיטי AI. לא חויבתם. נסו שוב מאוחר יותר במסך החבילה.');
    elsif p_req.purpose = 'whatsapp_pack' then
      -- WA-06 (021492): a wallet pack's own words (DRAFT)
      perform app.billing_notice(p_req.organization_id, 'ארנק ה-WhatsApp לא נטען',
        'בגלל תקלה אצלנו לא ביצענו את החיוב של ' || app.billing_amount_text(p_req.total_agorot) || ' על טעינת ארנק ה-WhatsApp. לא חויבתם. נסו שוב מאוחר יותר במסך החבילה.');
    elsif p_req.purpose <> 'renewal' then
      perform app.billing_notice(p_req.organization_id, 'החיוב של המנוי לא בוצע',
        'בגלל תקלה אצלנו לא ביצענו את החיוב של ' || app.billing_amount_text(p_req.total_agorot) || '. לא חויבתם. נסו שוב מאוחר יותר במסך החבילה.');
    end if;
  elsif p_status = 'failed' and p_req.purpose = 'renewal' then
    if app.billing_try_counts(p_status, p_code) then
      perform app.billing_renewal_failed(p_req);
    end if;
  elsif p_status = 'failed' and coalesce(p_code, '') in ('changed', 'billing:closed', 'requester_gone') then
    -- refused before the provider because the subscription, the business or the requester changed: no card failure
    null;
  elsif p_status = 'failed' and p_req.purpose = 'storage_addon' then
    perform app.billing_notice(p_req.organization_id, 'החיוב על תוספת האחסון לא עבר',
      'החיוב של ' || app.billing_amount_text(p_req.total_agorot) || ' על תוספת אחסון לא עבר, והמכסה לא השתנתה. אפשר לעדכן את אמצעי התשלום ולנסות שוב במסך החבילה.');
  elsif p_status = 'failed' and p_req.purpose = 'ai_pack' then
    perform app.billing_notice(p_req.organization_id, 'החיוב על חבילת קרדיטי ה-AI לא עבר',
      'החיוב של ' || app.billing_amount_text(p_req.total_agorot) || ' על חבילת קרדיטי AI לא עבר, והקרדיטים לא נוספו. אפשר לעדכן את אמצעי התשלום ולנסות שוב במסך החבילה.');
  elsif p_status = 'failed' and p_req.purpose = 'whatsapp_pack' then
    perform app.billing_notice(p_req.organization_id, 'החיוב על טעינת ארנק ה-WhatsApp לא עבר',
      'החיוב של ' || app.billing_amount_text(p_req.total_agorot) || ' על טעינת ארנק ה-WhatsApp לא עבר, והסכום לא נטען. אפשר לעדכן את אמצעי התשלום ולנסות שוב במסך החבילה.');
  elsif p_status = 'failed' and p_req.purpose = 'sms_pack' then
    perform app.billing_notice(p_req.organization_id, 'החיוב על חבילת ה-SMS לא עבר',
      'החיוב של ' || app.billing_amount_text(p_req.total_agorot) || ' על חבילת SMS לא עבר, והחבילה לא נטענה. אפשר לעדכן את אמצעי התשלום ולנסות שוב במסך החבילה.');
  elsif p_status = 'failed' then
    perform app.billing_notice(p_req.organization_id, 'החיוב של המנוי לא עבר',
      'החיוב של ' || app.billing_amount_text(p_req.total_agorot) || ' על המנוי ב-Mexuz לא עבר. אפשר לעדכן את אמצעי התשלום ולנסות שוב במסך החבילה.');
  elsif p_req.purpose = 'storage_addon' then
    perform app.billing_notice(p_req.organization_id, 'אנחנו בודקים חיוב של תוספת אחסון',
      'לא קיבלנו תשובה ברורה מספק הסליקה על החיוב של ' || app.billing_amount_text(p_req.total_agorot) || ' על תוספת אחסון. אנחנו בודקים מולו, והמכסה תשתנה רק כשהחיוב יאושר. לא תחויבו פעמיים.');
  elsif p_req.purpose = 'ai_pack' then
    perform app.billing_notice(p_req.organization_id, 'אנחנו בודקים חיוב של חבילת קרדיטי AI',
      'לא קיבלנו תשובה ברורה מספק הסליקה על החיוב של ' || app.billing_amount_text(p_req.total_agorot) || ' על חבילת קרדיטי AI. אנחנו בודקים מולו. לא תחויבו פעמיים.');
  elsif p_req.purpose = 'whatsapp_pack' then
    perform app.billing_notice(p_req.organization_id, 'אנחנו בודקים חיוב של טעינת ארנק WhatsApp',
      'לא קיבלנו תשובה ברורה מספק הסליקה על החיוב של ' || app.billing_amount_text(p_req.total_agorot) || ' על טעינת ארנק ה-WhatsApp. אנחנו בודקים מולו. לא תחויבו פעמיים.');
  elsif p_req.purpose = 'sms_pack' then
    perform app.billing_notice(p_req.organization_id, 'אנחנו בודקים חיוב של חבילת SMS',
      'לא קיבלנו תשובה ברורה מספק הסליקה על החיוב של ' || app.billing_amount_text(p_req.total_agorot) || ' על חבילת SMS. אנחנו בודקים מולו. לא תחויבו פעמיים.');
  else
    perform app.billing_notice(p_req.organization_id, 'אנחנו בודקים חיוב של המנוי',
      'לא קיבלנו תשובה ברורה מספק הסליקה על החיוב של ' || app.billing_amount_text(p_req.total_agorot) || '. אנחנו בודקים מולו. לא תחויבו פעמיים.');
  end if;
end;
$$;
revoke all on function app.billing_charge_end(app.billing_requests, text, text) from public, anon, authenticated, service_role;


create or replace function public.platform_billing_requests(
  p_status  text default null,
  p_purpose text default null,
  p_org     uuid default null,
  p_limit   integer default 100
) returns jsonb
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_limit integer := least(greatest(coalesce(p_limit, 100), 1), 500);
  v_items jsonb;
  v_more boolean;
begin
  perform app.require_platform(array['finance']);
  if p_status is not null and p_status not in ('pending', 'page_ready', 'saved', 'paid', 'failed', 'unrecorded', 'released') then
    raise exception 'unknown status' using errcode = '22023';
  end if;
  if p_purpose is not null and p_purpose not in ('method', 'purchase', 'seats', 'upgrade', 'renewal', 'sms_pack', 'whatsapp_pack', 'ai_pack',
                                                 'storage_addon') then
    raise exception 'unknown purpose' using errcode = '22023';
  end if;
  perform app.log_platform('billing.requests_read', p_org,
    jsonb_strip_nulls(jsonb_build_object('status', p_status, 'purpose', p_purpose)));

  select coalesce(jsonb_agg(jsonb_build_object(
           'id', r.id, 'organization_id', r.organization_id,
           'business', (select o.name from public.organizations o where o.id = r.organization_id),
           'kind', r.kind, 'purpose', r.purpose, 'attempt', r.attempt, 'status', r.status,
           'plan_key', r.plan_key, 'billing_cycle', r.billing_cycle, 'seats', r.seats, 'sms_pack', r.sms_pack,
           'whatsapp_pack_agorot', r.whatsapp_pack_agorot, 'ai_pack_credits', r.ai_pack_credits,
           'storage_addon_gb', r.storage_addon_gb,
           'period_start', r.period_start, 'period_end', r.period_end,
           'net_agorot', r.net_agorot, 'vat_agorot', r.vat_agorot, 'total_agorot', r.total_agorot,
           'error_code', r.error_code,
           'our_side', r.status in ('failed', 'released') and app.billing_our_code(r.error_code),
           'provider_reported', r.provider_reported,
           'created_at', r.created_at, 'finished_at', r.finished_at, 'closed_at', r.closed_at,
           'closed_by_staff', r.closed_by is not null) order by r.created_at desc, r.id), '[]'::jsonb),
         coalesce(count(*) > v_limit, false)
    into v_items, v_more
    from (select q.* from app.billing_requests q
           where (p_org is null or q.organization_id = p_org)
             and (p_status is null or q.status = p_status)
             and (p_purpose is null or q.purpose = p_purpose)
           order by q.created_at desc, q.id
           limit v_limit + 1) r;
  if v_more then
    v_items := (select coalesce(jsonb_agg(e order by n), '[]'::jsonb)
                  from jsonb_array_elements(v_items) with ordinality x(e, n) where n <= v_limit);
  end if;

  return jsonb_build_object(
    'items', v_items,
    'more', v_more,
    'counts', (select jsonb_build_object(
        'total', count(*),
        'pending', count(*) filter (where c.status = 'pending'),
        'page_ready', count(*) filter (where c.status = 'page_ready'),
        'saved', count(*) filter (where c.status = 'saved'),
        'paid', count(*) filter (where c.status = 'paid'),
        'failed', count(*) filter (where c.status = 'failed'),
        'failed_ours', count(*) filter (where c.status in ('failed', 'released') and app.billing_our_code(c.error_code)),
        'unrecorded', count(*) filter (where c.status = 'unrecorded'),
        'released', count(*) filter (where c.status = 'released'))
      from app.billing_requests c where p_org is null or c.organization_id = p_org));
end;
$$;
revoke all on function public.platform_billing_requests(text, text, uuid, integer) from public, anon;
grant execute on function public.platform_billing_requests(text, text, uuid, integer) to authenticated;


-- review of be4ae4af: the stop notices (definer, no grants) and their hourly sweep
revoke all on function app.storage_addon_tell_stopped(uuid, boolean) from public, anon, authenticated, service_role;
revoke all on function app.run_storage_addon_stop_notices(integer) from public, anon, authenticated, service_role;
do $$
begin
  if exists (select 1 from pg_extension where extname = 'pg_cron') then
    perform cron.schedule('crm-storage-addon-stops', '26 * * * *', 'select app.run_storage_addon_stop_notices();');
  end if;
end;
$$;
