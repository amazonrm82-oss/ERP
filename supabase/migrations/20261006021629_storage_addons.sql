-- =============================================================================
-- 021629 BIL-13 (owner, backlog item 20א): storage add-ons, a monthly line on the subscription's renewal
-- =============================================================================
-- Owner's decision: "חבילות אחסון: תוספת חודשית שמצטרפת לחידוש המנוי הרגיל (billing.charge, לא חבילה חד-פעמית מהארנק), לפני
-- מע"מ: +10 GB 19 ₪, +50 GB 59 ₪, +200 GB 149 ₪ לחודש. ניתנת להוספה/הסרה מדף החבילה על ידי הבעלים, נכנסת לתוקף מיד, חיוב יחסי
-- במחזור הנוכחי אם זה פשוט — אחרת מהמחזור הבא. הסרה: אם השימוש מעל המכסה החדשה, העלאות חדשות נחסמות ("אין מקום") עד שמפנים,
-- בלי מחיקה. המחירים בטבלה שהפלטפורמה עורכת. עד שתי הטבלאות ממולאות — מוסתר."
--
-- * app.storage_addon_prices (size in GB, monthly price before VAT in whole agorot, null = not on sale; RLS on, no grants)
--   STARTS EMPTY. Only public.platform_set_storage_addon_price writes it (platform owner, aal2, logged 'storage_addon.price');
--   at most 10 sizes and 5 on sale; a size is never deleted, its price is cleared. Staff read public.platform_storage_addon_prices.
--   The owner's intended prices: 10 GB 19 ₪, 50 GB 59 ₪, 200 GB 149 ₪ a month. Until a size is priced the add-on is hidden and
--   cannot be chosen.
-- * One add-on at a time (lead's choice: simpler than stacking, and the three sizes already cover the steps): app.storage_addons,
--   one row per business (RLS on, no grants; cascades with the business): the size held and its monthly price AS CHOSEN (a later
--   change of the price table applies to new choices only, and a size taken off sale keeps its holders). Removing clears both.
-- * Effective at once: app.org_limit (the one reader of every limit; files_quota_ok, files_before_insert, org_plan_usage and the
--   rest read through it) answers storage_gb = the plan's value (or the business's override) PLUS the held add-on's GB, only
--   while the base is a number (null = no cap, and then an add-on cannot be chosen). Every other key is answered as in 014600.
-- * Charged from the NEXT cycle (lead's choice; the owner allowed it): the renewal (app.queue_billing_renewals, test 396's pin)
--   adds the held add-on's monthly price times the months of the renewed cycle (1, or 12 for annual) to the plan's net, and
--   keeps the add-on's GB and amount on the request (nothing is added while the plan has no storage cap, where the add-on has
--   no effect) (billing_requests.storage_addon_gb / storage_addon_agorot; the invoice line
--   names it through app.billing_description). Nothing is charged for the rest of the current cycle: proration would need a new
--   charge purpose through every pinned billing function and a failure path for an add-on already in force.
-- * Removing never deletes a file: a business over its new limit keeps every file and new uploads are refused with the existing
--   'limit:storage_gb' message until it frees space.
-- * Changed only by the business's active owner (app.membership_role = owner) through public.billing_storage_addon_set:
--   choosing or changing a size needs app.billing_owner_check (an open business), a running paid period
--   (billing:storage_unpaid), no BIL-10 cancel scheduled (billing:cancel_scheduled), a plan with a storage cap
--   (billing:storage_unlimited), the size on sale at the price shown (billing:storage_addon, billing:price_changed) and a
--   saved method (billing:no_method); removing needs only the owner of a business not deleted. Both are refused while a charge
--   is open (billing:busy), so a renewal is never charged for an add-on the owner changed after it was computed. Lock order is
--   public.billing_ai_pack_begin's: the open charge requests, then the subscription row; the renewal takes the subscription row
--   FOR SHARE before it reads the add-on. Audited 'billing_storage_addon' (sizes and price only).
-- * public.billing_storage_addons(org) feeds the plan screen (owners and admins): the sizes on sale, the held add-on, the plan's
--   own GB, the bytes in use, the next renewal and what the add-on adds to it. public.billing_summary (021395's body) answers
--   'storage_addon', and public.billing_quote (021347's body) answers 'storage_addon_net' for the next period of the quoted cycle.
-- The check on app.billing_requests is added NOT VALID here and validated in 021630.
-- No statement starts with drop; nothing is deleted. Every statement is safe to run twice.

-- ----------------------------------------------------------------------------
-- Tables (schema app, RLS on, no grants)
-- ----------------------------------------------------------------------------
create table if not exists app.storage_addon_prices (
  gb           integer primary key check (gb between 1 and 10000),
  -- a month, before VAT, whole agorot; null = not on sale (hidden)
  price_agorot bigint check (price_agorot is null or price_agorot between 100 and 10000000),
  updated_by   uuid,
  updated_at   timestamptz not null default now()
);
alter table app.storage_addon_prices enable row level security;
revoke all on app.storage_addon_prices from public, anon, authenticated, service_role;

create table if not exists app.storage_addons (
  organization_id uuid primary key references public.organizations (id) on delete cascade,
  gb              integer check (gb is null or gb between 1 and 10000),
  -- the monthly price before VAT as chosen
  monthly_agorot  bigint check (monthly_agorot is null or monthly_agorot between 100 and 10000000),
  set_at          timestamptz,
  set_by          uuid,
  updated_at      timestamptz not null default now(),
  constraint storage_addons_shape check ((gb is null) = (monthly_agorot is null))
);
alter table app.storage_addons enable row level security;
revoke all on app.storage_addons from public, anon, authenticated, service_role;

-- the add-on a renewal charged (the check NOT VALID here, validated in 021630)
alter table app.billing_requests add column if not exists storage_addon_gb integer;
alter table app.billing_requests add column if not exists storage_addon_agorot bigint;
alter table app.billing_requests drop constraint if exists billing_requests_storage_addon_shape;
alter table app.billing_requests add constraint billing_requests_storage_addon_shape check (
  (storage_addon_gb is null and storage_addon_agorot is null)
  or (purpose = 'renewal' and storage_addon_gb between 1 and 10000 and storage_addon_agorot >= 0
      and storage_addon_agorot <= net_agorot)) not valid;

-- ----------------------------------------------------------------------------
-- The one reader of limits: storage_gb adds the held add-on
-- ----------------------------------------------------------------------------
create or replace function app.org_limit(p_org uuid, p_key text) returns numeric
language sql stable security definer
set search_path = ''
as $$
  select case
    when p_key = 'storage_gb' and v.base is not null
      then v.base + coalesce((select a.gb from app.storage_addons a where a.organization_id = p_org and a.gb is not null), 0)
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
-- The platform owner's price table
-- ----------------------------------------------------------------------------
create or replace function app.storage_addons_on_sale() returns jsonb
language sql stable security definer
set search_path = ''
as $$
  select coalesce(jsonb_agg(jsonb_build_object('gb', a.gb, 'price_agorot', a.price_agorot) order by a.gb), '[]'::jsonb)
    from app.storage_addon_prices a where a.price_agorot is not null
$$;
revoke all on function app.storage_addons_on_sale() from public, anon, authenticated, service_role;

-- set (or clear, p_price null) one size's monthly price; at most 10 sizes and 5 on sale
create or replace function public.platform_set_storage_addon_price(p_gb integer, p_price bigint) returns void
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_before bigint;
begin
  perform app.require_platform(array[]::text[]);
  if p_gb is null or p_gb < 1 or p_gb > 10000 then
    raise exception 'add-on size out of range' using errcode = '22023', hint = 'storage_addon:size';
  end if;
  if p_price is not null and (p_price < 100 or p_price > 10000000) then
    raise exception 'add-on price out of range' using errcode = '22023', hint = 'storage_addon:price';
  end if;
  perform pg_advisory_xact_lock(hashtextextended('storage_addon_prices', 0));
  select a.price_agorot into v_before from app.storage_addon_prices a where a.gb = p_gb;
  if not found and (select count(*) from app.storage_addon_prices) >= 10 then
    raise exception 'too many add-on sizes' using errcode = 'P0001', hint = 'storage_addon:max';
  end if;
  if p_price is not null and v_before is null
     and (select count(*) from app.storage_addon_prices a where a.price_agorot is not null) >= 5 then
    raise exception 'too many add-ons on sale' using errcode = 'P0001', hint = 'storage_addon:max';
  end if;
  insert into app.storage_addon_prices as a (gb, price_agorot, updated_by, updated_at)
  values (p_gb, p_price, auth.uid(), now())
  on conflict (gb) do update set price_agorot = excluded.price_agorot, updated_by = excluded.updated_by, updated_at = now();
  perform app.log_platform('storage_addon.price', null, jsonb_build_object(
    'gb', p_gb, 'price_before', v_before, 'price_after', p_price));
end;
$$;
revoke all on function public.platform_set_storage_addon_price(integer, bigint) from public, anon;
grant execute on function public.platform_set_storage_addon_price(integer, bigint) to authenticated;

-- staff: every size with its price (null = not on sale) and how many businesses hold each size
create or replace function public.platform_storage_addon_prices() returns jsonb
language plpgsql stable security definer
set search_path = ''
as $$
begin
  perform app.require_platform(array['finance', 'support', 'readonly']);
  return jsonb_build_object('sizes', coalesce((
    select jsonb_agg(jsonb_build_object('gb', a.gb, 'price_agorot', a.price_agorot, 'updated_at', a.updated_at,
                                        'holders', (select count(*) from app.storage_addons h where h.gb = a.gb))
                     order by a.gb)
      from app.storage_addon_prices a), '[]'::jsonb));
end;
$$;
revoke all on function public.platform_storage_addon_prices() from public, anon;
grant execute on function public.platform_storage_addon_prices() to authenticated;

-- ----------------------------------------------------------------------------
-- The owner's choice
-- ----------------------------------------------------------------------------
-- why a size cannot be chosen now (the hint) or null; removal is judged apart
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
  -- a paid period runs now (app.billing_plan_change's rule), so a renewal will carry the add-on
  if not (v_sub.status = 'active' and v_sub.provider is not null and v_sub.current_period_start is not null
          and v_sub.current_period_end is not null
          and app.billing_day_of(p_org, v_sub.current_period_end) > app.billing_today(p_org)) then
    return 'billing:storage_unpaid';
  end if;
  if app.storage_base_gb(p_org) is null then
    return 'billing:storage_unlimited';
  end if;
  return null;
end;
$$;
revoke all on function app.storage_addon_refusal(uuid) from public, anon, authenticated, service_role;

-- the held add-on's amount for one renewed cycle (monthly price x 1, or x 12 for annual); 0 without an add-on
create or replace function app.storage_addon_cycle_net(p_monthly bigint, p_cycle text) returns bigint
language sql immutable
set search_path = ''
as $$
  select case when p_monthly is null or p_monthly <= 0 then 0
              when p_cycle = 'annual' then p_monthly * 12 else p_monthly end
$$;
revoke all on function app.storage_addon_cycle_net(bigint, text) from public, anon, authenticated, service_role;

-- owners and admins: the sizes on sale (empty = hidden), the held add-on, the plan's storage, the bytes in use, the next
-- renewal and what the add-on adds to it, and whether the reader may change it now (the refusal's hint, or null)
create or replace function public.billing_storage_addons(p_org uuid) returns jsonb
language plpgsql stable security definer
set search_path = ''
as $$
declare
  v_sub public.subscriptions;
  v_acc app.billing_accounts;
  v_add app.storage_addons;
  v_cycle text;
begin
  if auth.uid() is null or p_org is null or coalesce(app.membership_role(p_org)::text, '') not in ('owner', 'admin') then
    return jsonb_build_object('allowed', false);
  end if;
  select * into v_sub from public.subscriptions s where s.organization_id = p_org;
  select * into v_acc from app.billing_accounts a where a.organization_id = p_org;
  select * into v_add from app.storage_addons a where a.organization_id = p_org and a.gb is not null;
  v_cycle := coalesce(v_acc.next_cycle, v_sub.billing_cycle::text);
  return jsonb_build_object(
    'allowed', true,
    'owner', app.membership_role(p_org) = 'owner',
    'sizes', app.storage_addons_on_sale(),
    'addon', case when v_add.gb is not null then
      jsonb_build_object('gb', v_add.gb, 'monthly_agorot', v_add.monthly_agorot, 'set_at', v_add.set_at) end,
    'plan_gb', app.storage_base_gb(p_org),
    'limit_gb', app.org_limit(p_org, 'storage_gb'),
    'used_bytes', app.files_storage_used(p_org, null),
    'renews_on', case when v_sub.current_period_end is not null and v_sub.provider is not null and not v_sub.cancel_at_period_end
                      then app.billing_day_of(p_org, v_sub.current_period_end) end,
    'renewal_cycle', v_cycle,
    -- review: 0 while the plan has no storage cap (the renewal adds nothing then, app.queue_billing_renewals)
    'renewal_addon_net', case when app.storage_base_gb(p_org) is null then 0
                              else app.storage_addon_cycle_net(v_add.monthly_agorot, v_cycle) end,
    'refused', app.storage_addon_refusal(p_org),
    'busy', exists (select 1 from app.billing_requests r
                     where r.organization_id = p_org and r.kind = 'charge' and r.status in ('pending', 'unrecorded')));
end;
$$;
revoke all on function public.billing_storage_addons(uuid) from public, anon;
grant execute on function public.billing_storage_addons(uuid) to authenticated;

-- The owner chooses a size (p_gb) at the monthly price shown, or removes the add-on (p_gb null; p_shown_monthly ignored).
-- Answers {status: set|removed|unchanged, gb, over_limit}.
create or replace function public.billing_storage_addon_set(p_org uuid, p_gb integer, p_shown_monthly bigint) returns jsonb
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_add app.storage_addons;
  v_price bigint;
  v_refusal text;
  v_acc app.billing_accounts;
  v_limit numeric;
begin
  if auth.uid() is null or p_org is null or app.membership_role(p_org) is distinct from 'owner' then
    raise exception 'only the business''s owner manages its billing' using errcode = '42501', hint = 'billing:owner';
  end if;
  if p_gb is not null then
    perform app.billing_owner_check(p_org);
  elsif not exists (select 1 from public.organizations o where o.id = p_org and o.deleted_at is null) then
    raise exception 'this business cannot be billed now' using errcode = 'P0001', hint = 'billing:closed';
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
  if exists (select 1 from app.billing_requests r
              where r.organization_id = p_org and r.kind = 'charge' and r.status in ('pending', 'unrecorded')) then
    raise exception 'another charge is still open' using errcode = 'P0001', hint = 'billing:busy';
  end if;
  insert into app.storage_addons (organization_id) values (p_org) on conflict (organization_id) do nothing;
  select * into v_add from app.storage_addons a where a.organization_id = p_org for update;

  if p_gb is null then
    if v_add.gb is null then
      return jsonb_build_object('status', 'unchanged', 'gb', null, 'over_limit', false);
    end if;
    update app.storage_addons a set gb = null, monthly_agorot = null, set_at = now(), set_by = auth.uid(), updated_at = now()
     where a.organization_id = p_org;
  else
    v_refusal := app.storage_addon_refusal(p_org);
    case v_refusal
      when 'billing:cancel_scheduled' then
        raise exception 'a cancel is scheduled' using errcode = 'P0001', hint = 'billing:cancel_scheduled';
      when 'billing:storage_unpaid' then
        raise exception 'no paid period runs now' using errcode = 'P0001', hint = 'billing:storage_unpaid';
      when 'billing:storage_unlimited' then
        raise exception 'the plan has no storage cap' using errcode = 'P0001', hint = 'billing:storage_unlimited';
      else
        if v_refusal is not null then
          raise exception 'this business cannot be billed now' using errcode = 'P0001', hint = 'billing:closed';
        end if;
    end case;
    select a.price_agorot into v_price from app.storage_addon_prices a where a.gb = p_gb and a.price_agorot is not null;
    if v_price is null then
      raise exception 'this add-on is not sold' using errcode = 'P0001', hint = 'billing:storage_addon';
    end if;
    if p_shown_monthly is null or p_shown_monthly <> v_price then
      raise exception 'the price changed since it was shown' using errcode = 'P0001', hint = 'billing:price_changed';
    end if;
    select * into v_acc from app.billing_accounts a where a.organization_id = p_org;
    if v_acc.token_ciphertext is null or not app.billing_provider_usable(v_acc.provider) then
      raise exception 'add a payment method first' using errcode = 'P0001', hint = 'billing:no_method';
    end if;
    if v_add.gb = p_gb and v_add.monthly_agorot = v_price then
      return jsonb_build_object('status', 'unchanged', 'gb', p_gb, 'over_limit', false);
    end if;
    update app.storage_addons a set gb = p_gb, monthly_agorot = v_price, set_at = now(), set_by = auth.uid(), updated_at = now()
     where a.organization_id = p_org;
  end if;

  insert into public.audit_log (organization_id, actor_id, action, entity_type, entity_id, changes)
  values (p_org, auth.uid(), 'billing_storage_addon', 'subscriptions', p_org,
          jsonb_build_object('gb_before', v_add.gb, 'gb_after', p_gb, 'monthly_agorot', v_price));
  v_limit := app.org_limit(p_org, 'storage_gb');
  return jsonb_build_object('status', case when p_gb is null then 'removed' else 'set' end, 'gb', p_gb,
    'over_limit', v_limit is not null and app.files_storage_used(p_org, null) > v_limit * 1024 * 1024 * 1024);
end;
$$;
revoke all on function public.billing_storage_addon_set(uuid, integer, bigint) from public, anon;
grant execute on function public.billing_storage_addon_set(uuid, integer, bigint) to authenticated;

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
  -- BIL-13 (021629): the held storage add-on
  select * into v_add from app.storage_addons a where a.organization_id = p_org and a.gb is not null;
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
    'storage_addon', case when v_add.gb is not null then
      jsonb_build_object('gb', v_add.gb, 'monthly_agorot', v_add.monthly_agorot,
                         'renewal_net', case when app.storage_base_gb(p_org) is null then 0
                                             else app.storage_addon_cycle_net(v_add.monthly_agorot,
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

-- what a change would do and cost (owners and admins; nothing is written); BIL-13 (021629): 'storage_addon_net' is what the
-- held storage add-on adds to the next period of the quoted cycle (0 without one, or while the plan has no storage cap)
create or replace function public.billing_quote(p_org uuid, p_plan text, p_cycle text, p_seats integer) returns jsonb
language plpgsql stable security definer
set search_path = ''
as $$
begin
  if auth.uid() is null or p_org is null or coalesce(app.membership_role(p_org)::text, '') not in ('owner', 'admin') then
    return jsonb_build_object('allowed', false);
  end if;
  return jsonb_build_object('allowed', true) || app.billing_plan_change(p_org, p_plan, p_cycle, p_seats)
         || jsonb_build_object('storage_addon_net', app.storage_addon_cycle_net(
              (select a.monthly_agorot from app.storage_addons a
                where a.organization_id = p_org and a.gb is not null and app.storage_base_gb(p_org) is not null), p_cycle));
end;
$$;
revoke all on function public.billing_quote(uuid, text, text, integer) from public, anon;
grant execute on function public.billing_quote(uuid, text, text, integer) to authenticated;

-- the invoice line (021627's body plus the add-on on a renewal)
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
    -- BIL-13 (021629): the held storage add-on joins the renewal, its monthly price times the cycle's months. The subscription
    -- row is taken FOR SHARE first: public.billing_storage_addon_set takes it FOR UPDATE, so an owner's change either lands
    -- before this read or waits and then sees this request open (billing:busy)
    perform 1 from public.subscriptions s where s.organization_id = v_row.organization_id for share;
    -- review: never billed while the plan has no storage cap (the add-on then has no effect)
    select a.gb, app.storage_addon_cycle_net(a.monthly_agorot, v_cycle) into v_addon_gb, v_addon_net
      from app.storage_addons a where a.organization_id = v_row.organization_id and a.gb is not null
       and app.storage_base_gb(v_row.organization_id) is not null;
    if v_addon_gb is null then
      v_addon_net := null;
    else
      v_net := v_net + v_addon_net;
    end if;
    begin
      insert into app.billing_requests
        (organization_id, kind, purpose, attempt, status, plan_key, billing_cycle, seats, period_start, period_end,
         from_plan_key, from_seats, from_period_end, net_agorot, vat_rate_bp, vat_agorot, total_agorot, provider,
         storage_addon_gb, storage_addon_agorot)
      values
        (v_row.organization_id, 'charge', 'renewal', least(v_row.counted + 1, 3), 'pending', v_plan.key, v_cycle, v_seats,
         v_row.start, v_end, v_row.plan_key, v_row.seats, v_row.start, v_net, v_rate, app.billing_vat(v_net, v_rate),
         v_net + app.billing_vat(v_net, v_rate), v_row.provider, v_addon_gb, v_addon_net)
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
