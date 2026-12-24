-- =============================================================================
-- 021622 BIL-13 (owner, 23 December 2026, answer (822) א and its prices): AI credit packs, bought by the owner
-- =============================================================================
-- The owner buys, on the plan screen, a pack of AI credits beyond the plan's monthly quota, along SMS-04's path (021385) and
-- WA-06's (021492), against the FAKE clearing provider only. Storage packs are NOT here (owner: a separate monthly add-on on
-- the subscription, built later).
--
-- * app.ai_pack_prices (credits, price before VAT in whole agorot, null = not on sale; RLS on, no grants) STARTS EMPTY:
--   nothing is seeded. The platform owner fills it through public.platform_set_ai_pack_price (aal2, logged
--   'ai_pack.price'); the owner's intended prices are 200 credits 29 ₪, 1,000 credits 119 ₪, 5,000 credits 449 ₪ before VAT.
--   At most 10 sizes and 5 priced sizes; a size is never deleted, its price is cleared. Until a price is set the packs are
--   hidden and cannot be bought. Read by public.platform_ai_pack_prices (staff) and public.billing_ai_packs (owners/admins).
-- * Bought credits ACCUMULATE and never expire while the business lives: app.ai_credit_balances / app.ai_credit_movements,
--   SMS-06's / WA-06's shape in whole credits (grant | purchase | charge | refund | clear). app.ai_credit_move is the one
--   writer; the guard trigger ai_credit_balances_guard refuses any other change of the number; movements are frozen; `seq` is
--   taken under the balance row's lock. Schema app, RLS on, no grants.
-- * Consumption (owner): an AI action first uses the plan's included credits of its month, with the action's weight
--   (app.ai_action_credits, unchanged; every action weighs 1 today, so "one credit = one AI action of any kind"); when they
--   do not cover the action's weight, the whole weight is drawn from the bought balance (one rule for both).
--   public.ai_credit_take (021481's body) does it; the usage row says where it was paid from (ai_usage_log.paid_from
--   plan | bought; a bought row's month counter is not touched). A give-back (public.ai_usage_finish 'not_sent', app.ai_usage_expire) returns the
--   credit to where it was taken from: a bought credit to the balance (app.ai_credit_refund, once, never into a balance
--   cleared after the charge, judged by seq). The automations' cap (app.ai_automation_cap, AUT-14, pinned in test 470) is
--   unchanged and never draws from bought credits.
-- * Notices (owner (856) ג, (857) ג): one `system` notice to active owners when a charge takes the bought balance to 20% of
--   the last pack loaded or below, and one when it reaches 0, each once until the next load (app.ai_credit_notice, SMS-06 /
--   WA-06's pattern). The monthly 100% notice ("actions stop") goes only when the plan's included credits are used up AND
--   the bought balance is 0; while bought credits remain it is marked sent but not sent (also when an action is paid from
--   bought credits). A charge happens only when the included credits no longer cover the action, so the 0 notice uses the
--   stop wording. The 80% notice is unchanged.
-- * Cleared (a final 'clear' movement to 0) when the business is marked deleted or becomes cancelled, except BIL-10's own
--   closing step (the rule of app.organizations_whatsapp_balance_clear / RVW-139 for SMS): trigger
--   organizations_ai_credit_clear. Suspended and read-only keep the balance (AI is refused there anyway: ai:read_only).
-- * Buying: public.billing_ai_pack_quote(org, credits) (owners and admins) and public.billing_ai_pack_begin(org, key,
--   credits, shown_total) (app.billing_owner_check: an active OWNER); app.billing_requests purpose 'ai_pack' with
--   ai_pack_credits; the price read from app.ai_pack_prices and the VAT recomputed under the lock, the saved method, one open
--   charge; refused when the business cannot buy (billing:closed, billing:ai_pack_closed), while a BIL-10 cancel is scheduled
--   (billing:cancel_scheduled), before AI's subprocessor entry is in force (ai:not_yet) or on a plan without an AI cap
--   (billing:ai_unlimited). The checks are added NOT VALID here and validated in 021623. public.billing_claim,
--   app.billing_apply_paid, app.billing_charge_end, app.billing_description and public.platform_billing_requests are
--   redefined from 021492 with only the ai_pack lines (the first three pinned in test 396). A paid pack loads once
--   (app.billing_ai_grants) and never reopens a business.
-- No statement starts with drop; nothing is deleted. Every statement is safe to run twice.

-- ----------------------------------------------------------------------------
-- Tables (schema app, RLS on, no grants)
-- ----------------------------------------------------------------------------
create table if not exists app.ai_pack_prices (
  credits      integer primary key check (credits between 10 and 1000000),
  -- before VAT, whole agorot; null = not on sale (hidden)
  price_agorot bigint check (price_agorot is null or price_agorot between 100 and 10000000),
  updated_by   uuid,
  updated_at   timestamptz not null default now()
);
alter table app.ai_pack_prices enable row level security;
revoke all on app.ai_pack_prices from public, anon, authenticated, service_role;

create table if not exists app.ai_credit_balances (
  organization_id  uuid primary key references public.organizations (id) on delete cascade,
  balance          integer not null default 0 check (balance >= 0),
  loaded_at        timestamptz,
  last_movement_id uuid,
  cleared_at       timestamptz,
  updated_at       timestamptz not null default now()
);
-- (856) ג: the last load's size and the two notices, re-armed by the next load
alter table app.ai_credit_balances add column if not exists last_load_credits integer check (last_load_credits is null or last_load_credits > 0);
alter table app.ai_credit_balances add column if not exists low_notified_at timestamptz;
alter table app.ai_credit_balances add column if not exists zero_notified_at timestamptz;
alter table app.ai_credit_balances enable row level security;
revoke all on app.ai_credit_balances from public, anon, authenticated, service_role;

create table if not exists app.ai_credit_movements (
  id              uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations (id) on delete cascade,
  kind            text not null check (kind in ('grant', 'purchase', 'charge', 'refund', 'clear')),
  -- the change to the balance in credits
  amount          integer not null,
  balance_after   integer not null check (balance_after >= 0),
  -- a charge's and a give-back's AI usage row (public.ai_usage_log.id; no FK, the log is purged after 12 months)
  usage_id        uuid,
  actor_id        uuid,
  note            text check (note is null or char_length(note) between 1 and 200),
  seq             bigint generated always as identity,
  created_at      timestamptz not null default clock_timestamp(),
  constraint ai_credit_movements_shape check (
    (kind in ('grant', 'purchase') and amount > 0 and usage_id is null)
    or (kind = 'charge' and amount < 0 and usage_id is not null)
    or (kind = 'refund' and amount > 0 and usage_id is not null)
    or (kind = 'clear' and amount <= 0 and balance_after = 0 and usage_id is null))
);
create index if not exists ai_credit_movements_org_seq_idx on app.ai_credit_movements (organization_id, seq desc);
create index if not exists ai_credit_movements_org_clear_idx on app.ai_credit_movements (organization_id, seq) where kind = 'clear';
create index if not exists ai_credit_movements_org_usage_idx on app.ai_credit_movements (organization_id, usage_id, seq)
  where usage_id is not null;
alter table app.ai_credit_movements enable row level security;
revoke all on app.ai_credit_movements from public, anon, authenticated, service_role;

-- one load per paid AI pack request (cascades with the business)
create table if not exists app.billing_ai_grants (
  request_id      uuid primary key,
  organization_id uuid not null references public.organizations (id) on delete cascade,
  credits         integer not null check (credits > 0),
  balance_after   integer,
  granted_at      timestamptz not null default now()
);
create index if not exists billing_ai_grants_org_idx on app.billing_ai_grants (organization_id, granted_at);
alter table app.billing_ai_grants enable row level security;
revoke all on app.billing_ai_grants from public, anon, authenticated, service_role;

-- where an AI action was paid from (the check NOT VALID here, validated in 021623)
alter table public.ai_usage_log add column if not exists paid_from text not null default 'plan';
alter table public.ai_usage_log drop constraint if exists ai_usage_log_paid_from_check;
alter table public.ai_usage_log add constraint ai_usage_log_paid_from_check
  check (paid_from in ('plan', 'bought') and (paid_from = 'plan' or (credits > 0 and not by_automation))) not valid;
grant select (paid_from) on public.ai_usage_log to authenticated;

-- the billing request of an AI pack (the checks NOT VALID here, validated in 021623)
alter table app.billing_requests add column if not exists ai_pack_credits integer;
alter table app.billing_requests drop constraint if exists billing_requests_ai_pack_known;
alter table app.billing_requests add constraint billing_requests_ai_pack_known
  check (ai_pack_credits is null or ai_pack_credits between 10 and 1000000) not valid;
alter table app.billing_requests drop constraint if exists billing_requests_purpose_check;
alter table app.billing_requests add constraint billing_requests_purpose_check
  check (purpose in ('method', 'purchase', 'seats', 'upgrade', 'renewal', 'sms_pack', 'whatsapp_pack', 'ai_pack')) not valid;
alter table app.billing_requests drop constraint if exists billing_requests_charge_shape;
alter table app.billing_requests add constraint billing_requests_charge_shape check (
  kind = 'setup' and purpose = 'method' and plan_key is null and total_agorot is null and sms_pack is null
     and whatsapp_pack_agorot is null and ai_pack_credits is null
  or kind = 'charge' and purpose not in ('method', 'sms_pack', 'whatsapp_pack', 'ai_pack')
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
     and total_agorot = net_agorot + vat_agorot and total_agorot > 0) not valid;

-- ----------------------------------------------------------------------------
-- The balance changes only with a movement
-- ----------------------------------------------------------------------------
create or replace function app.ai_credit_balances_guard() returns trigger
language plpgsql security definer
set search_path = ''
as $$
begin
  if tg_op = 'INSERT' then
    if new.balance <> 0 or new.last_movement_id is not null then
      raise exception 'an AI credit balance starts at 0' using errcode = 'P0001', hint = 'ai_credit_balance:movement';
    end if;
    return new;
  end if;
  if new.organization_id <> old.organization_id then
    raise exception 'the business of an AI credit balance never changes' using errcode = 'P0001', hint = 'ai_credit_balance:movement';
  end if;
  if new.balance is distinct from old.balance
     and (new.last_movement_id is not distinct from old.last_movement_id
          or not exists (select 1 from app.ai_credit_movements m
                          where m.id = new.last_movement_id and m.organization_id = new.organization_id
                            and m.balance_after = new.balance and m.amount = new.balance - old.balance)) then
    raise exception 'an AI credit balance changes only with its movement' using errcode = 'P0001', hint = 'ai_credit_balance:movement';
  end if;
  new.updated_at := now();
  return new;
end;
$$;
revoke all on function app.ai_credit_balances_guard() from public, anon, authenticated, service_role;
create or replace trigger ai_credit_balances_guard
  before insert or update on app.ai_credit_balances
  for each row execute function app.ai_credit_balances_guard();

create or replace function app.ai_credit_movements_frozen() returns trigger
language plpgsql
set search_path = ''
as $$
begin
  raise exception 'an AI credit movement is never changed' using errcode = 'P0001', hint = 'ai_credit_balance:movement';
end;
$$;
revoke all on function app.ai_credit_movements_frozen() from public, anon, authenticated, service_role;
create or replace trigger ai_credit_movements_frozen
  before update on app.ai_credit_movements
  for each row execute function app.ai_credit_movements_frozen();

-- (856) ג: one `system` notice to the business's active owners (counts only). A lock or serialization failure (40P01, 40001,
-- 55P03) reaches the caller; any other error is a warning and sends nothing.
create or replace function app.ai_credit_notice(p_org uuid, p_kind text, p_balance integer) returns integer
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_title text;
  v_body text;
  v_count integer := 0;
begin
  if p_kind = 'low' then
    v_title := 'נשארו מעט קרדיטי AI שנרכשו';
    v_body := 'נשארו ' || p_balance || ' קרדיטי AI שנרכשו. כשהם והקרדיטים הכלולים בחבילה החודש נגמרים, פעולות ה-AI נעצרות. '
              || 'רכישת קרדיטים: "הגדרות > חבילה ושימוש".';
  elsif p_kind = 'zero' then
    -- delta review (857) ג: a charge happens only when the month's included credits no longer cover the action, so the
    -- bought balance reaching 0 means AI has stopped: the monthly stop wording, once (the month is marked by the take)
    v_title := 'קרדיטי ה-AI של החודש נגמרו';
    v_body := 'נגמרו גם הקרדיטים הכלולים בחבילה החודש וגם הקרדיטים שנרכשו, ולכן פעולות ה-AI נעצרות עד תחילת החודש הבא, '
              || 'עד רכישת קרדיטים או עד הגדלת החבילה: "הגדרות > חבילה ושימוש".';
  else
    return 0;
  end if;
  insert into public.notifications (organization_id, user_id, type, title, body)
  select m.organization_id, m.user_id, 'system', v_title, v_body
    from public.memberships m
   where m.organization_id = p_org and m.status = 'active' and m.role = 'owner';
  get diagnostics v_count = row_count;
  return v_count;
exception
  when deadlock_detected or serialization_failure or lock_not_available then
    raise;
  when others then
    raise warning 'ai_credit_notice: % (business %)', sqlstate, p_org;
    return 0;
end;
$$;
revoke all on function app.ai_credit_notice(uuid, text, integer) from public, anon, authenticated, service_role;

-- THE one writer of a balance: the movement row and the new balance together, under the balance row's lock; (856) ג the
-- notices of a charge that takes the balance to 20% of the last load, or to 0, once each until the next load. Answers the
-- balance after it.
create or replace function app.ai_credit_move(p_org uuid, p_kind text, p_amount integer, p_usage uuid, p_actor uuid, p_note text)
returns integer
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_row app.ai_credit_balances;
  v_new integer;
  v_movement uuid;
  v_load boolean := p_kind in ('grant', 'purchase');
  v_threshold numeric;
begin
  insert into app.ai_credit_balances (organization_id) values (p_org) on conflict (organization_id) do nothing;
  select * into v_row from app.ai_credit_balances b where b.organization_id = p_org for update;
  v_new := v_row.balance + p_amount;
  insert into app.ai_credit_movements (organization_id, kind, amount, balance_after, usage_id, actor_id, note)
  values (p_org, p_kind, p_amount, v_new, p_usage, p_actor, p_note)
  returning id into v_movement;
  update app.ai_credit_balances b
     set balance = v_new,
         last_movement_id = v_movement,
         loaded_at = case when v_load then coalesce(b.loaded_at, now()) when p_kind = 'clear' then null else b.loaded_at end,
         cleared_at = case when p_kind = 'clear' then now() when v_load then null else b.cleared_at end,
         last_load_credits = case when v_load then p_amount when p_kind = 'clear' then null else b.last_load_credits end,
         low_notified_at = case when v_load or p_kind = 'clear' then null else b.low_notified_at end,
         zero_notified_at = case when v_load or p_kind = 'clear' then null else b.zero_notified_at end
   where b.organization_id = p_org;
  if p_kind = 'charge' and v_row.loaded_at is not null then
    v_threshold := coalesce(v_row.last_load_credits, 0) / 5.0;
    if v_new <= 0 and v_row.balance > 0 and v_row.zero_notified_at is null then
      perform app.ai_credit_notice(p_org, 'zero', v_new);
      update app.ai_credit_balances b set zero_notified_at = now(), low_notified_at = coalesce(b.low_notified_at, now())
       where b.organization_id = p_org;
    elsif v_new > 0 and v_new <= v_threshold and v_row.balance > v_threshold and v_row.low_notified_at is null then
      perform app.ai_credit_notice(p_org, 'low', v_new);
      update app.ai_credit_balances b set low_notified_at = now() where b.organization_id = p_org;
    end if;
  end if;
  return v_new;
end;
$$;
revoke all on function app.ai_credit_move(uuid, text, integer, uuid, uuid, text) from public, anon, authenticated, service_role;

-- an AI action's weight from the bought balance: true when charged now (a balance of at least the weight), false otherwise.
-- The caller made the usage row; a usage row is charged at most once.
create or replace function app.ai_credit_draw(p_org uuid, p_usage uuid, p_credits integer) returns boolean
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_row app.ai_credit_balances;
begin
  if p_org is null or p_usage is null or p_credits is null or p_credits < 1 then
    return false;
  end if;
  select * into v_row from app.ai_credit_balances b where b.organization_id = p_org for update;
  if v_row.organization_id is null or v_row.balance < p_credits then
    return false;
  end if;
  if exists (select 1 from app.ai_credit_movements m where m.organization_id = p_org and m.usage_id = p_usage and m.kind = 'charge') then
    return true;
  end if;
  perform app.ai_credit_move(p_org, 'charge', -p_credits, p_usage, null, null);
  return true;
end;
$$;
revoke all on function app.ai_credit_draw(uuid, uuid, integer) from public, anon, authenticated, service_role;

-- a bought credit given back (nothing sent, an expired reservation): true when given back. Once per usage row, and never into a
-- balance cleared after the charge (judged by seq). Every read is scoped by the business.
create or replace function app.ai_credit_refund(p_org uuid, p_usage uuid) returns boolean
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_clear_seq bigint;
  v_open integer;
  v_charge integer;
begin
  if p_org is null or p_usage is null then
    return false;
  end if;
  perform 1 from app.ai_credit_balances b where b.organization_id = p_org for update;
  if not found then
    return false;
  end if;
  select coalesce(max(c.seq), 0) into v_clear_seq from app.ai_credit_movements c where c.organization_id = p_org and c.kind = 'clear';
  select count(*) filter (where m.kind = 'charge') - count(*) filter (where m.kind = 'refund') into v_open
    from app.ai_credit_movements m
   where m.organization_id = p_org and m.usage_id = p_usage and m.kind in ('charge', 'refund') and m.seq > v_clear_seq;
  if coalesce(v_open, 0) <= 0 then
    return false;
  end if;
  select -m.amount into v_charge from app.ai_credit_movements m
   where m.organization_id = p_org and m.usage_id = p_usage and m.kind = 'charge' and m.seq > v_clear_seq
   order by m.seq desc limit 1;
  perform app.ai_credit_move(p_org, 'refund', v_charge, p_usage, null, null);
  return true;
end;
$$;
revoke all on function app.ai_credit_refund(uuid, uuid) from public, anon, authenticated, service_role;

-- a business marked deleted, or cancelled (but by BIL-10's own closing step), loses its bought credits: one 'clear' movement
create or replace function app.ai_credit_clear(p_org uuid, p_reason text) returns boolean
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_row app.ai_credit_balances;
begin
  select * into v_row from app.ai_credit_balances b where b.organization_id = p_org for update;
  if v_row.organization_id is null or (v_row.balance = 0 and v_row.loaded_at is null) then
    return false;
  end if;
  perform app.ai_credit_move(p_org, 'clear', -v_row.balance, null, null, p_reason);
  return true;
end;
$$;
revoke all on function app.ai_credit_clear(uuid, text) from public, anon, authenticated, service_role;

create or replace function app.organizations_ai_credit_clear() returns trigger
language plpgsql security definer
set search_path = ''
as $$
begin
  if new.deleted_at is not null and old.deleted_at is null then
    perform app.ai_credit_clear(new.id, 'העסק נמחק');
  elsif new.status = 'cancelled' and old.status is distinct from 'cancelled'
        and coalesce(current_setting('app.billing_cancel_step', true), '') is distinct from new.id::text then
    perform app.ai_credit_clear(new.id, 'המנוי בוטל');
  end if;
  return null;
end;
$$;
revoke all on function app.organizations_ai_credit_clear() from public, anon, authenticated, service_role;
create or replace trigger organizations_ai_credit_clear
  after update of status, deleted_at on public.organizations
  for each row execute function app.organizations_ai_credit_clear();

-- ----------------------------------------------------------------------------
-- Prices (the platform owner)
-- ----------------------------------------------------------------------------
-- the sizes on sale with their price before VAT, ascending: [{credits, price_agorot}]
create or replace function app.ai_packs_on_sale() returns jsonb
language sql stable security definer
set search_path = ''
as $$
  select coalesce(jsonb_agg(jsonb_build_object('credits', a.credits, 'price_agorot', a.price_agorot) order by a.credits), '[]'::jsonb)
    from app.ai_pack_prices a where a.price_agorot is not null
$$;
revoke all on function app.ai_packs_on_sale() from public, anon, authenticated, service_role;

-- set (or clear, p_price null) one size's price; at most 10 sizes and 5 priced sizes
create or replace function public.platform_set_ai_pack_price(p_credits integer, p_price bigint) returns void
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_before bigint;
begin
  perform app.require_platform(array[]::text[]);
  if p_credits is null or p_credits < 10 or p_credits > 1000000 then
    raise exception 'pack size out of range' using errcode = '22023', hint = 'ai_pack:size';
  end if;
  if p_price is not null and (p_price < 100 or p_price > 10000000) then
    raise exception 'pack price out of range' using errcode = '22023', hint = 'ai_pack:price';
  end if;
  -- one writer at a time, so the counts below hold
  perform pg_advisory_xact_lock(hashtextextended('ai_pack_prices', 0));
  select a.price_agorot into v_before from app.ai_pack_prices a where a.credits = p_credits;
  if not found and (select count(*) from app.ai_pack_prices) >= 10 then
    raise exception 'too many pack sizes' using errcode = 'P0001', hint = 'ai_pack:max';
  end if;
  if p_price is not null and v_before is null
     and (select count(*) from app.ai_pack_prices a where a.price_agorot is not null) >= 5 then
    raise exception 'too many packs on sale' using errcode = 'P0001', hint = 'ai_pack:max';
  end if;
  insert into app.ai_pack_prices as a (credits, price_agorot, updated_by, updated_at)
  values (p_credits, p_price, auth.uid(), now())
  on conflict (credits) do update set price_agorot = excluded.price_agorot, updated_by = excluded.updated_by, updated_at = now();
  perform app.log_platform('ai_pack.price', null, jsonb_build_object(
    'credits', p_credits, 'price_before', v_before, 'price_after', p_price));
end;
$$;
revoke all on function public.platform_set_ai_pack_price(integer, bigint) from public, anon;
grant execute on function public.platform_set_ai_pack_price(integer, bigint) to authenticated;

-- staff: every size with its price (null = not on sale)
create or replace function public.platform_ai_pack_prices() returns jsonb
language plpgsql stable security definer
set search_path = ''
as $$
begin
  perform app.require_platform(array['finance', 'support', 'readonly']);
  return jsonb_build_object('packs', coalesce((
    select jsonb_agg(jsonb_build_object('credits', a.credits, 'price_agorot', a.price_agorot, 'updated_at', a.updated_at)
                     order by a.credits)
      from app.ai_pack_prices a), '[]'::jsonb));
end;
$$;
revoke all on function public.platform_ai_pack_prices() from public, anon;
grant execute on function public.platform_ai_pack_prices() to authenticated;

-- staff: one business's bought balance (the admin's organization card)
create or replace function public.platform_ai_credit_balance(p_org uuid) returns jsonb
language plpgsql stable security definer
set search_path = ''
as $$
begin
  perform app.require_platform(array['finance', 'support', 'readonly']);
  return jsonb_build_object(
    'balance', coalesce((select b.balance from app.ai_credit_balances b where b.organization_id = p_org), 0),
    'loaded', exists (select 1 from app.ai_credit_balances b where b.organization_id = p_org and b.loaded_at is not null));
end;
$$;
revoke all on function public.platform_ai_credit_balance(uuid) from public, anon;
grant execute on function public.platform_ai_credit_balance(uuid) to authenticated;

-- ----------------------------------------------------------------------------
-- The owner buys a pack (SMS-04's pattern)
-- ----------------------------------------------------------------------------
-- the one rule: billing open, a working business, no BIL-10 cancel scheduled, AI's subprocessor entry in force, a plan with an
-- AI cap. The refusal's hint or null
create or replace function app.billing_ai_pack_refusal(p_org uuid) returns text
language sql stable security definer
set search_path = ''
as $$
  select case
    when not app.billing_org_open(p_org) or not app.billing_status_ok(p_org) then 'billing:closed'
    when not exists (select 1 from public.organizations o
                      where o.id = p_org and o.deleted_at is null and o.status in ('trial', 'active', 'past_due'))
      then 'billing:ai_pack_closed'
    when exists (select 1 from public.subscriptions s where s.organization_id = p_org and s.cancel_at_period_end)
      then 'billing:cancel_scheduled'
    when not app.ai_processor_in_force() then 'ai:not_yet'
    when app.ai_credit_quota(p_org) is null then 'billing:ai_unlimited'
  end
$$;
revoke all on function app.billing_ai_pack_refusal(uuid) from public, anon, authenticated, service_role;

-- {credits, net_agorot, vat_rate_bp, vat_agorot, total_agorot} or {refused}
create or replace function app.billing_ai_pack_price(p_org uuid, p_credits integer) returns jsonb
language plpgsql stable security definer
set search_path = ''
as $$
declare
  v_net bigint;
  v_rate integer;
  v_refusal text;
begin
  select a.price_agorot into v_net from app.ai_pack_prices a where a.credits = p_credits and a.price_agorot is not null;
  if v_net is null then
    return jsonb_build_object('refused', 'billing:ai_pack');
  end if;
  v_refusal := app.billing_ai_pack_refusal(p_org);
  if v_refusal is not null then
    return jsonb_build_object('refused', v_refusal);
  end if;
  begin
    v_rate := app.vat_rate_at(app.billing_today(p_org));
  exception when others then
    v_rate := null;
  end;
  if v_rate is null then
    return jsonb_build_object('refused', 'billing:vat');
  end if;
  return jsonb_build_object('credits', p_credits, 'net_agorot', v_net, 'vat_rate_bp', v_rate,
    'vat_agorot', app.billing_vat(v_net, v_rate), 'total_agorot', v_net + app.billing_vat(v_net, v_rate));
end;
$$;
revoke all on function app.billing_ai_pack_price(uuid, integer) from public, anon, authenticated, service_role;

create or replace function public.billing_ai_pack_quote(p_org uuid, p_credits integer) returns jsonb
language plpgsql stable security definer
set search_path = ''
as $$
begin
  if auth.uid() is null or p_org is null or coalesce(app.membership_role(p_org)::text, '') not in ('owner', 'admin') then
    return jsonb_build_object('allowed', false);
  end if;
  return jsonb_build_object('allowed', true) || app.billing_ai_pack_price(p_org, p_credits);
end;
$$;
revoke all on function public.billing_ai_pack_quote(uuid, integer) from public, anon;
grant execute on function public.billing_ai_pack_quote(uuid, integer) to authenticated;

-- owners and admins: the packs on sale (empty = hidden), the bought balance, this month's included credits and use, and the
-- last 20 loads and clears (kind, amount, balance after, time; no usage id, actor or movement id; an action's charge and
-- give-back are not listed)
create or replace function public.billing_ai_packs(p_org uuid) returns jsonb
language plpgsql stable security definer
set search_path = ''
as $$
declare
  v_month date;
begin
  if auth.uid() is null or p_org is null or coalesce(app.membership_role(p_org)::text, '') not in ('owner', 'admin') then
    return jsonb_build_object('allowed', false);
  end if;
  v_month := app.ai_month(p_org);
  return jsonb_build_object(
    'allowed', true,
    'packs', app.ai_packs_on_sale(),
    'balance', coalesce((select b.balance from app.ai_credit_balances b where b.organization_id = p_org), 0),
    'month', v_month,
    'plan_quota', app.ai_credit_quota(p_org),
    'used', coalesce((select m.credits from app.ai_usage_months m where m.organization_id = p_org and m.month = v_month), 0),
    'movements', coalesce((
      select jsonb_agg(jsonb_build_object('kind', x.kind, 'amount', x.amount, 'balance_after', x.balance_after, 'at', x.created_at)
                       order by x.seq desc)
        from (select m.kind, m.amount, m.balance_after, m.created_at, m.seq
                from app.ai_credit_movements m
               where m.organization_id = p_org and m.kind in ('grant', 'purchase', 'clear')
               order by m.seq desc limit 20) x), '[]'::jsonb));
end;
$$;
revoke all on function public.billing_ai_packs(uuid) from public, anon;
grant execute on function public.billing_ai_packs(uuid) to authenticated;

create or replace function public.billing_ai_pack_begin(p_org uuid, p_key uuid, p_credits integer, p_shown_total bigint)
returns jsonb
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_old app.billing_requests;
  v_price jsonb;
  v_acc app.billing_accounts;
  v_req app.billing_requests;
  v_job uuid;
begin
  perform app.billing_owner_check(p_org);
  if p_key is null then
    raise exception 'a request key is required' using errcode = '22023';
  end if;
  -- one lock order everywhere: an open charge request first, then the subscription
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
    return jsonb_build_object('status', v_old.status, 'request_id', v_old.id);
  end if;

  v_price := app.billing_ai_pack_price(p_org, p_credits);
  -- each refusal raises its own fixed hint (never a hint read from data)
  case v_price ->> 'refused'
    when 'billing:ai_pack' then
      raise exception 'this pack is not sold' using errcode = 'P0001', hint = 'billing:ai_pack';
    when 'billing:ai_pack_closed' then
      raise exception 'this business cannot buy a pack now' using errcode = 'P0001', hint = 'billing:ai_pack_closed';
    when 'billing:cancel_scheduled' then
      raise exception 'a cancel is scheduled' using errcode = 'P0001', hint = 'billing:cancel_scheduled';
    when 'billing:ai_unlimited' then
      raise exception 'the plan has no AI cap' using errcode = 'P0001', hint = 'billing:ai_unlimited';
    when 'ai:not_yet' then
      raise exception 'AI is not open yet' using errcode = 'P0001', hint = 'ai:not_yet';
    when 'billing:vat' then
      raise exception 'the pack cannot be bought now' using errcode = 'P0001', hint = 'billing:vat';
    else
      if v_price ? 'refused' then
        raise exception 'this business cannot buy a pack now' using errcode = 'P0001', hint = 'billing:closed';
      end if;
  end case;
  if p_shown_total is null or (v_price ->> 'total_agorot')::bigint <> p_shown_total then
    raise exception 'the price changed since it was shown' using errcode = 'P0001', hint = 'billing:price_changed';
  end if;

  insert into app.billing_accounts (organization_id) values (p_org) on conflict (organization_id) do nothing;
  select * into v_acc from app.billing_accounts a where a.organization_id = p_org for update;
  if v_acc.token_ciphertext is null or not app.billing_provider_usable(v_acc.provider) then
    raise exception 'add a payment method first' using errcode = 'P0001', hint = 'billing:no_method';
  end if;
  if exists (select 1 from app.billing_requests r
              where r.organization_id = p_org and r.kind = 'charge' and r.status in ('pending', 'unrecorded')) then
    raise exception 'another charge is still open' using errcode = 'P0001', hint = 'billing:busy';
  end if;

  begin
    insert into app.billing_requests
      (organization_id, kind, purpose, idempotency_key, status, ai_pack_credits, net_agorot, vat_rate_bp, vat_agorot,
       total_agorot, provider, requested_by)
    values
      (p_org, 'charge', 'ai_pack', p_key, 'pending', p_credits, (v_price ->> 'net_agorot')::bigint,
       (v_price ->> 'vat_rate_bp')::integer, (v_price ->> 'vat_agorot')::bigint, (v_price ->> 'total_agorot')::bigint,
       v_acc.provider, auth.uid())
    returning * into v_req;
  exception when unique_violation then
    raise exception 'another charge is still open' using errcode = 'P0001', hint = 'billing:busy';
  end;

  insert into public.audit_log (organization_id, actor_id, action, entity_type, entity_id, changes)
  values (p_org, auth.uid(), 'billing_ai_pack', 'subscriptions', p_org,
          jsonb_build_object('request_id', v_req.id, 'credits', p_credits, 'total_agorot', v_req.total_agorot));

  v_job := app.enqueue_job(p_org, 'billing.charge', jsonb_build_object('request_id', v_req.id));
  update app.billing_requests r set job_id = v_job where r.id = v_req.id;
  return jsonb_build_object('status', 'pending', 'request_id', v_req.id);
end;
$$;
revoke all on function public.billing_ai_pack_begin(uuid, uuid, integer, bigint) from public, anon;
grant execute on function public.billing_ai_pack_begin(uuid, uuid, integer, bigint) to authenticated;

-- ----------------------------------------------------------------------------
-- The billing functions, redefined from 021492 with only the ai_pack lines
-- ----------------------------------------------------------------------------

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
    else
    case p_req.purpose when 'seats' then 'מושבים נוספים, ' when 'upgrade' then 'שדרוג חבילה, ' else '' end
    || 'מנוי Mexuz, חבילה ' || coalesce((select p.name_he from public.plans p where p.key = p_req.plan_key), p_req.plan_key)
    || case when p_req.billing_cycle = 'annual' then ', שנתי' else ', חודשי' end
    || ', ' || p_req.seats || ' מושבים'
    || ', ' || to_char(p_req.period_start, 'DD/MM/YYYY') || '-' || to_char(p_req.period_end - 1, 'DD/MM/YYYY')
    end, 200)
$$;
revoke all on function app.billing_description(app.billing_requests) from public, anon, authenticated, service_role;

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
  elsif p_req.purpose = 'ai_pack' then
    -- BIL-13 (021622, owner (822) א): the pack's credits, once per request, through the AI balance's one writer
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
  if p_req.purpose not in ('sms_pack', 'whatsapp_pack', 'ai_pack')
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
    -- BIL-13 (021622): an AI pack is charged only while the business may still buy one
    when v_req.purpose = 'ai_pack' and app.billing_ai_pack_refusal(v_req.organization_id) is not null then 'billing:closed'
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
    elsif p_req.purpose = 'ai_pack' then
      -- BIL-13 (021622): a pack's own words (DRAFT)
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
  if p_purpose is not null and p_purpose not in ('method', 'purchase', 'seats', 'upgrade', 'renewal', 'sms_pack', 'whatsapp_pack', 'ai_pack') then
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

-- ----------------------------------------------------------------------------
-- AI: included credits first, then the bought balance; a give-back returns credits to where they came from
-- ----------------------------------------------------------------------------
-- 021481's body; the bought-credit lines are marked BIL-13
create or replace function public.ai_credit_take(p_org uuid, p_action text, p_input_trimmed boolean default false) returns jsonb
language plpgsql security definer
set search_path = ''
as $$
declare
  v_role public.membership_role;
  v_credits integer;
  v_quota numeric;
  v_month date;
  v_row app.ai_usage_months%rowtype;
  v_used integer;
  v_id uuid;
  v_title text;
  v_token text;
  v_recent integer;
  v_bought boolean;
begin
  if auth.uid() is null then
    raise exception 'not signed in' using errcode = '42501';
  end if;
  v_role := app.membership_role(p_org);
  if v_role is null or v_role = 'viewer' then
    raise exception 'not permitted' using errcode = '42501';
  end if;
  if not app.org_writable(p_org) then
    raise exception 'the business is read-only' using errcode = 'P0001', hint = 'ai:read_only';
  end if;
  if not app.ai_enabled(p_org) then
    raise exception 'AI is switched off in this business' using errcode = 'P0001', hint = 'ai:off';
  end if;
  -- (714) ב: nothing runs before the AI subprocessor entry is in force
  if not app.ai_processor_in_force() then
    raise exception 'AI opens once its subprocessor entry is in force' using errcode = 'P0001', hint = 'ai:not_yet';
  end if;
  v_credits := (app.ai_action_credits() ->> coalesce(p_action, ''))::integer;
  if v_credits is null then
    raise exception 'unknown AI action' using errcode = '22023', hint = 'ai:action';
  end if;

  -- review L2: at most app.ai_rate_per_hour() actions a person an hour in a business (one decision per person); every
  -- row counts, an expired one included
  perform pg_advisory_xact_lock(hashtextextended('ai_rate:' || p_org::text || ':' || auth.uid()::text, 0));
  select count(*) into v_recent from public.ai_usage_log l
   where l.organization_id = p_org and l.user_id = auth.uid() and l.created_at > now() - interval '1 hour';
  if v_recent >= app.ai_rate_per_hour() then
    raise exception 'too many AI actions this hour' using errcode = 'P0001', hint = 'ai:rate';
  end if;

  -- (715) ב: the business's unfinished reservations older than 10 minutes go back to their months first
  perform app.ai_usage_expire(p_org, 200);

  v_quota := app.ai_credit_quota(p_org);
  v_month := app.ai_month(p_org);
  insert into app.ai_usage_months (organization_id, month) values (p_org, v_month)
  on conflict (organization_id, month) do nothing;
  select * into v_row from app.ai_usage_months
   where organization_id = p_org and month = v_month for update;

  -- BIL-13 (021622, owner (822) א): the plan's included credits of the month first, with the action's weight; when they do
  -- not cover it, the action's weight is drawn from the bought balance (below, once the usage row exists)
  v_bought := v_quota is not null and v_row.credits + v_credits > v_quota;
  if v_bought then
    v_used := v_row.credits;
  else
    update app.ai_usage_months set credits = credits + v_credits
     where organization_id = p_org and month = v_month
    returning credits into v_used;
  end if;

  -- review H1: a one-time token for the server's finish; only its SHA-256 is kept
  v_token := replace(gen_random_uuid()::text || gen_random_uuid()::text, '-', '');
  insert into public.ai_usage_log (organization_id, user_id, action, credits, month, input_trimmed, finish_token_sha256, paid_from)
  values (p_org, auth.uid(), p_action, v_credits, v_month, coalesce(p_input_trimmed, false),
          encode(sha256(convert_to(v_token, 'UTF8')), 'hex'), case when v_bought then 'bought' else 'plan' end)
  returning id into v_id;
  if v_bought and not app.ai_credit_draw(p_org, v_id, v_credits) then
    raise exception 'the monthly AI credits are used up' using errcode = 'P0001', hint = 'limit:ai_credits';
  end if;
  -- delta review: an action paid from bought credits means the month's included credits no longer cover it; the month is
  -- marked as warned (the 100% rule), and the stop notice goes from app.ai_credit_move only when the balance reaches 0 (857 ג).
  -- The month row is already held, so the lock order stays month row then balance row.
  if v_bought and v_row.warned_100_at is null then
    update app.ai_usage_months set warned_100_at = now(), warned_80_at = coalesce(warned_80_at, now())
     where organization_id = p_org and month = v_month;
  end if;

  -- the owners and admins hear once at 80% and once at 100% of the month's quota
  if not v_bought and v_quota is not null and v_quota > 0 then
    v_title := null;
    if v_used >= v_quota and v_row.warned_100_at is null then
      update app.ai_usage_months set warned_100_at = now(), warned_80_at = coalesce(warned_80_at, now())
       where organization_id = p_org and month = v_month;
      -- BIL-13 (857) ג: "actions stop" only when no bought credit is left either; else no notice (856's covers them)
      if coalesce((select b.balance from app.ai_credit_balances b where b.organization_id = p_org), 0) = 0 then
        v_title := 'קרדיטי ה-AI של החודש נגמרו';
      end if;
    elsif v_used >= ceil(v_quota * 0.8) and v_row.warned_80_at is null then
      update app.ai_usage_months set warned_80_at = now()
       where organization_id = p_org and month = v_month;
      v_title := 'נוצלו 80% מקרדיטי ה-AI של החודש';
    end if;
    if v_title is not null then
      insert into public.notifications (organization_id, user_id, type, title, body)
      select p_org, m.user_id, 'system', v_title,
             'נוצלו ' || v_used || ' מתוך ' || trunc(v_quota)::bigint || ' קרדיטים החודש. כשהם נגמרים, פעולות ה-AI נעצרות עד תחילת החודש הבא או עד הגדלת החבילה.'
        from public.memberships m
       where m.organization_id = p_org and m.status = 'active' and m.role in ('owner', 'admin');
    end if;
  end if;

  return jsonb_build_object(
    'ok', true,
    'usage_id', v_id,
    'finish_token', v_token,
    'credits', v_credits,
    'paid_from', case when v_bought then 'bought' else 'plan' end,
    'credits_left', case when v_quota is null then null else greatest(trunc(v_quota)::bigint - v_used, 0) end,
    'bought_left', coalesce((select b.balance from app.ai_credit_balances b where b.organization_id = p_org), 0));
end;
$$;
revoke all on function public.ai_credit_take(uuid, text, boolean) from public, anon;
grant execute on function public.ai_credit_take(uuid, text, boolean) to authenticated;

-- 021473's body; a bought credit goes back to the bought balance
create or replace function public.ai_usage_finish(
  p_org uuid, p_usage uuid, p_token text, p_outcome text, p_model text default null,
  p_input_tokens integer default null, p_output_tokens integer default null, p_output_cut boolean default false
) returns jsonb
language plpgsql security definer
set search_path = ''
as $$
declare
  v_row public.ai_usage_log%rowtype;
begin
  if auth.uid() is null then
    raise exception 'not signed in' using errcode = '42501';
  end if;
  if p_outcome is null or p_outcome not in ('ok', 'refused', 'provider_error', 'timeout', 'not_sent') then
    raise exception 'unknown outcome' using errcode = '22023', hint = 'ai:outcome';
  end if;
  if p_model is not null and p_model !~ '^[A-Za-z0-9._:-]{1,64}$' then
    p_model := null;
  end if;
  if p_input_tokens is not null and (p_input_tokens < 0 or p_input_tokens > 100000000) then
    p_input_tokens := null;
  end if;
  if p_output_tokens is not null and (p_output_tokens < 0 or p_output_tokens > 100000000) then
    p_output_tokens := null;
  end if;

  select * into v_row from public.ai_usage_log l
   where l.organization_id = p_org and l.id = p_usage and l.user_id = auth.uid()
   for update;
  -- review H1: without the right token nothing changes (the same answer as a missing row)
  if not found or not app.is_member(p_org) or p_token is null or p_token !~ '^[0-9a-f]{64}$'
     or v_row.finish_token_sha256 is null
     or v_row.finish_token_sha256 <> encode(sha256(convert_to(p_token, 'UTF8')), 'hex') then
    return jsonb_build_object('ok', false, 'reason', 'not_found');
  end if;
  if v_row.outcome <> 'pending' then
    return jsonb_build_object('ok', false, 'reason', 'finished');
  end if;

  update public.ai_usage_log
     set outcome = p_outcome, model = p_model, input_tokens = p_input_tokens, output_tokens = p_output_tokens,
         -- BIL-13 (021622): a bought credit counts as returned only when the refund below gives it back
         finished_at = now(), credits_returned = (p_outcome = 'not_sent' and credits > 0 and paid_from = 'plan'),
         output_cut = (p_outcome = 'ok' and coalesce(p_output_cut, false)),
         finish_token_sha256 = null
   where id = v_row.id;

  -- the provider was never reached, or refused before answering: the credits go back to the row's own month
  -- BIL-13 (021622): a bought credit goes back to the business's bought balance (once, never into a cleared one)
  if p_outcome = 'not_sent' and v_row.paid_from = 'bought' then
    if app.ai_credit_refund(p_org, v_row.id) then
      update public.ai_usage_log set credits_returned = true where id = v_row.id;
    end if;
  elsif p_outcome = 'not_sent' and v_row.credits > 0 then
    update app.ai_usage_months
       set credits = greatest(credits - v_row.credits, 0)
     where organization_id = p_org and month = v_row.month;
  end if;
  return jsonb_build_object('ok', true);
end;
$$;
revoke all on function public.ai_usage_finish(uuid, uuid, text, text, text, integer, integer, boolean) from public, anon;
grant execute on function public.ai_usage_finish(uuid, uuid, text, text, text, integer, integer, boolean) to authenticated;

-- 021483's body; a bought credit goes back to the bought balance
CREATE OR REPLACE FUNCTION app.ai_usage_expire(p_org uuid, p_limit integer DEFAULT 1000)
 RETURNS integer
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_n integer := 0;
  v_months date[];
  v_credits integer[];
  v_auto integer[];
  v_i integer;
  v_bought uuid[];
begin
  with picked as (
    select l.id
      from public.ai_usage_log l
     where l.organization_id = p_org and l.outcome = 'pending'
       and l.created_at < now() - make_interval(mins => app.ai_reservation_minutes())
     order by l.created_at, l.id
     limit greatest(coalesce(p_limit, 0), 0)
       for update skip locked
  ), done as (
    update public.ai_usage_log u
       set outcome = 'expired', finished_at = now(), credits_returned = (u.credits > 0 and u.paid_from = 'plan'),
           finish_token_sha256 = null
      from picked p
     where u.id = p.id
    returning u.id, u.month, u.credits, u.by_automation, u.paid_from
  ), kept as (
    -- BIL-13 (021622): a bought credit goes back to the bought balance, below; never to the month's counter
    select d.* from done d where d.paid_from = 'plan'
  ), by_month as (
    select d.month, sum(d.credits) filter (where not d.by_automation)::integer as credits,
           sum(d.credits) filter (where d.by_automation)::integer as auto_credits, count(*)::integer as n
      from kept d group by d.month
  ), bought as (
    select array_agg(d.id order by d.id) as ids, count(*)::integer as n from done d where d.paid_from = 'bought'
  )
  select coalesce(sum(b.n), 0)::integer + coalesce((select x.n from bought x), 0),
         (select x.ids from bought x),
         array_agg(b.month order by b.month) filter (where coalesce(b.credits, 0) > 0 or coalesce(b.auto_credits, 0) > 0),
         array_agg(coalesce(b.credits, 0) order by b.month) filter (where coalesce(b.credits, 0) > 0 or coalesce(b.auto_credits, 0) > 0),
         array_agg(coalesce(b.auto_credits, 0) order by b.month) filter (where coalesce(b.credits, 0) > 0 or coalesce(b.auto_credits, 0) > 0)
    into v_n, v_bought, v_months, v_credits, v_auto
    from by_month b;

  -- each row's credits go back to its own month (a person's to `credits`, an automation's to `automation_credits`), in
  -- ascending month order
  for v_i in 1 .. coalesce(array_length(v_months, 1), 0) loop
    update app.ai_usage_months
       set credits = greatest(credits - v_credits[v_i], 0),
           automation_credits = greatest(automation_credits - v_auto[v_i], 0)
     where organization_id = p_org and month = v_months[v_i];
  end loop;
  -- then each bought credit to the bought balance (after the months: the lock order of public.ai_credit_take)
  for v_i in 1 .. coalesce(array_length(v_bought, 1), 0) loop
    -- BIL-13: a bought row counts as returned only when the refund gave it back (never into a balance cleared after it)
    if app.ai_credit_refund(p_org, v_bought[v_i]) then
      update public.ai_usage_log set credits_returned = true where id = v_bought[v_i];
    end if;
  end loop;
  return v_n;
end;
$function$;

-- 021483's body plus the bought balance and its use this month
CREATE OR REPLACE FUNCTION public.ai_usage_summary(p_org uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_month date;
begin
  if not app.is_admin(p_org) then
    return jsonb_build_object('allowed', false);
  end if;
  v_month := app.ai_month(p_org);
  return jsonb_build_object(
    'allowed', true,
    'enabled', app.ai_enabled(p_org),
    'month', v_month,
    'quota', app.ai_credit_quota(p_org),
    -- BIL-13 (021622): the bought balance, and how many actions it paid for this month
    'bought_balance', coalesce((select b.balance from app.ai_credit_balances b where b.organization_id = p_org), 0),
    'bought_used', (select count(*)::integer from public.ai_usage_log l
                     where l.organization_id = p_org and l.month = v_month and l.paid_from = 'bought' and not l.credits_returned),
    'used', coalesce((select m.credits from app.ai_usage_months m where m.organization_id = p_org and m.month = v_month), 0),
    -- AUT-14 (701) ב: the automations' own cap and use
    'automation_cap', app.ai_automation_cap(p_org),
    'automation_used', coalesce((select m.automation_credits from app.ai_usage_months m
                                  where m.organization_id = p_org and m.month = v_month), 0),
    'by_user', coalesce((
      select jsonb_agg(jsonb_build_object('user_id', x.user_id, 'credits', x.credits, 'actions', x.actions)
                       order by x.credits desc, x.user_id)
        from (select l.user_id,
                     sum(case when l.credits_returned then 0 else l.credits end)::integer as credits,
                     count(*)::integer as actions
                from public.ai_usage_log l
               where l.organization_id = p_org and l.month = v_month and not l.by_automation
               group by l.user_id) x), '[]'::jsonb));
end;
$function$;

notify pgrst, 'reload schema';
