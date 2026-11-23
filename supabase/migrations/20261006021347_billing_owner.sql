-- =============================================================================
-- BIL-02, BIL-03, BIL-05, BIL-06 (owner (419) א): what the business's owner does on the billing screen. Part 2
-- =============================================================================
-- Everything here is a security definer function. The subscription and the business's status stay server-only (no client
-- grant changes); the owner acts only through these functions, and only an active OWNER by app.membership_role (so the
-- two-step rule of a business that requires it, or of a person with a verified factor, holds: without aal2 there is no role).
-- A support session never acts (membership_role is the plain membership). A business that is deleted, cancelled or waiting
-- for its deletion (ADM-03) is refused; a suspended or read-only one may pay (paying is the way back).
--
-- * public.billing_summary(org): owners and admins read the plan, the period, the payment method (last four digits and
--   expiry only), the scheduled change, the requests and the invoices; anyone else gets {allowed:false}.
-- * public.billing_quote(org, plan, cycle, seats): owners and admins see what a change would do and cost BEFORE confirming
--   (BIL-05, BIL-06): a purchase (no paid period yet), added seats or an upgrade now with a prorated charge, or a change that
--   starts with the next cycle (fewer seats, a downgrade, another cycle). Nothing is written.
-- * public.billing_change_begin(org, key, plan, cycle, seats, shown_total): the owner confirms. The amount is computed again
--   under the subscription's row lock and must equal the one shown (hint billing:price_changed); a charge is a request and a
--   `billing.charge` job ({request_id} only); a next-cycle change is kept on app.billing_accounts; a zero charge takes effect
--   at once. One request per key (a reload answers the same request).
-- * public.billing_scheduled_cancel(org): the owner drops the scheduled change.
-- * public.billing_method_begin(org, key, provider) and public.billing_method_record(org, request, result): owner (461) ב, the
--   provider's hosted page that saves (or replaces) a payment method (BIL-03), made by a direct server call at the click under
--   the owner's own session (no queue, no service key). No card field exists in the app.
-- Every statement is safe to run twice. No drop statement, no row removal.

-- the owner who may act on the business's billing, or an error (42501, hint billing:owner / billing:closed)
create or replace function app.billing_owner_check(p_org uuid) returns void
language plpgsql stable security definer
set search_path = ''
as $$
begin
  if auth.uid() is null or p_org is null or app.membership_role(p_org) is distinct from 'owner' then
    raise exception 'only the business''s owner manages its billing' using errcode = '42501', hint = 'billing:owner';
  end if;
  -- review 5: a business staff suspended or made read-only by hand is not billed (one closed because of payment is)
  if not app.billing_org_open(p_org) or not app.billing_status_ok(p_org) then
    raise exception 'this business cannot be billed now' using errcode = 'P0001', hint = 'billing:closed';
  end if;
end;
$$;
revoke all on function app.billing_owner_check(uuid) from public, anon, authenticated, service_role;

-- ----------------------------------------------------------------------------
-- What a change does and costs (definer, no grants; the quote and the begin both read it)
-- ----------------------------------------------------------------------------
-- Answers {action, refused?, ...}. action: purchase | seats | upgrade | schedule | none. A refusal names a hint:
-- billing:plan (unknown or not available), billing:seats (below the seats in use, or outside 1..10000), billing:cycle,
-- billing:one_change (a plan change and the opposite seat change together, or a cycle change with anything else),
-- billing:seats_max (review 6: more seats than the plan's max_users). A plan priced per business takes no seat choice: its
-- seats are the plan's max_users, else the seats in use (review 6). The answer's `seats` is the count the change uses.
create or replace function app.billing_plan_change(p_org uuid, p_plan text, p_cycle text, p_seats integer) returns jsonb
language plpgsql stable security definer
set search_path = ''
as $$
declare
  v_sub public.subscriptions;
  v_cur public.plans;
  v_new public.plans;
  v_acc app.billing_accounts;
  v_today date := app.billing_today(p_org);
  v_in_use integer := app.billing_seats_in_use(p_org);
  v_rate integer;
  v_start date;
  v_end date;
  v_paid boolean;
  v_total_days integer;
  v_days_left integer;
  v_old_full bigint;
  v_new_full bigint;
  v_net bigint;
  v_action text;
  v_out jsonb;
  v_max integer;
begin
  select * into v_sub from public.subscriptions s where s.organization_id = p_org;
  if v_sub.organization_id is null then
    return jsonb_build_object('refused', 'billing:closed');
  end if;
  select * into v_new from public.plans p where p.key = p_plan;
  if v_new.key is null or (v_new.availability <> 'available' and v_new.key is distinct from v_sub.plan_key) then
    return jsonb_build_object('refused', 'billing:plan');
  end if;
  if p_cycle is null or p_cycle not in ('monthly', 'annual') then
    return jsonb_build_object('refused', 'billing:cycle');
  end if;
  v_max := case when jsonb_typeof(v_new.limits -> 'max_users') = 'number' then (v_new.limits ->> 'max_users')::integer end;
  if v_new.price_unit = 'org' then
    p_seats := coalesce(v_max, greatest(v_in_use, 1));
  elsif v_max is not null and p_seats > v_max then
    return jsonb_build_object('refused', 'billing:seats_max', 'seats_max', v_max);
  end if;
  if p_seats is null or p_seats not between 1 and 10000 or p_seats < v_in_use then
    return jsonb_build_object('refused', 'billing:seats', 'seats_in_use', v_in_use);
  end if;
  select * into v_cur from public.plans p where p.key = v_sub.plan_key;
  select * into v_acc from app.billing_accounts a where a.organization_id = p_org;
  begin
    v_rate := app.vat_rate_at(v_today);
  exception when others then
    v_rate := null;
  end;
  if v_rate is null then
    return jsonb_build_object('refused', 'billing:vat');
  end if;

  -- a paid period runs now: the subscription is active with a provider and its period has not ended
  v_paid := v_sub.status = 'active' and v_sub.provider is not null and v_sub.current_period_start is not null
            and v_sub.current_period_end is not null and app.billing_day_of(p_org, v_sub.current_period_end) > v_today;
  v_out := jsonb_build_object('plan_key', v_new.key, 'billing_cycle', p_cycle, 'seats', p_seats, 'vat_rate_bp', v_rate,
                              'from_plan_key', v_sub.plan_key, 'from_seats', v_sub.seats, 'seats_in_use', v_in_use,
                              'next_period_net', app.billing_price(v_new.price_monthly_agorot, v_new.price_annual_agorot,
                                                                   v_new.price_unit, p_cycle, p_seats));

  if not v_paid then
    v_start := v_today;
    v_end := app.billing_period_end(v_start, p_cycle, extract(day from v_start)::integer);
    v_net := app.billing_price(v_new.price_monthly_agorot, v_new.price_annual_agorot, v_new.price_unit, p_cycle, p_seats);
    return v_out || jsonb_build_object('action', 'purchase', 'period_start', v_start, 'period_end', v_end,
      'net_agorot', v_net, 'vat_agorot', app.billing_vat(v_net, v_rate), 'total_agorot', v_net + app.billing_vat(v_net, v_rate),
      'from_period_end', null);
  end if;

  v_start := app.billing_day_of(p_org, v_sub.current_period_start);
  v_end := app.billing_day_of(p_org, v_sub.current_period_end);
  v_out := v_out || jsonb_build_object('from_period_end', v_end, 'current_cycle', v_sub.billing_cycle::text);
  if p_cycle <> v_sub.billing_cycle::text then
    if p_plan is distinct from v_sub.plan_key and v_new.position > v_cur.position then
      return jsonb_build_object('refused', 'billing:one_change');
    end if;
    if p_seats > coalesce(v_sub.seats, v_in_use) then
      return jsonb_build_object('refused', 'billing:one_change');
    end if;
    return v_out || jsonb_build_object('action', 'schedule', 'period_start', v_start, 'period_end', v_end, 'starts_on', v_end,
      'net_agorot', 0, 'vat_agorot', 0, 'total_agorot', 0);
  end if;

  v_total_days := v_end - v_start;
  v_days_left := v_end - v_today;
  v_old_full := app.billing_price(v_cur.price_monthly_agorot, v_cur.price_annual_agorot, v_cur.price_unit, p_cycle,
                                  coalesce(v_sub.seats, v_in_use, 1));
  v_new_full := app.billing_price(v_new.price_monthly_agorot, v_new.price_annual_agorot, v_new.price_unit, p_cycle, p_seats);

  if p_plan = v_sub.plan_key then
    if p_seats > coalesce(v_sub.seats, 0) then
      v_action := 'seats';
    elsif p_seats < coalesce(v_sub.seats, 0) then
      v_action := 'schedule';
    else
      v_action := 'none';
    end if;
  elsif v_new.position > v_cur.position then
    if p_seats < coalesce(v_sub.seats, p_seats) then
      return jsonb_build_object('refused', 'billing:one_change');
    end if;
    v_action := 'upgrade';
  else
    if p_seats > coalesce(v_sub.seats, p_seats) then
      return jsonb_build_object('refused', 'billing:one_change');
    end if;
    v_action := 'schedule';
  end if;

  if v_action in ('seats', 'upgrade') then
    v_net := app.billing_prorate(greatest(v_new_full - v_old_full, 0), v_total_days, v_days_left);
    return v_out || jsonb_build_object('action', v_action, 'period_start', v_start, 'period_end', v_end,
      'total_days', v_total_days, 'days_left', v_days_left,
      'net_agorot', v_net, 'vat_agorot', app.billing_vat(v_net, v_rate), 'total_agorot', v_net + app.billing_vat(v_net, v_rate));
  end if;
  return v_out || jsonb_build_object('action', v_action, 'period_start', v_start, 'period_end', v_end,
    'starts_on', case when v_action = 'schedule' then v_end end, 'net_agorot', 0, 'vat_agorot', 0, 'total_agorot', 0);
end;
$$;
revoke all on function app.billing_plan_change(uuid, text, text, integer) from public, anon, authenticated, service_role;

-- ----------------------------------------------------------------------------
-- The billing screen's read (owners and admins)
-- ----------------------------------------------------------------------------
create or replace function public.billing_summary(p_org uuid) returns jsonb
language plpgsql stable security definer
set search_path = ''
as $$
declare
  v_sub public.subscriptions;
  v_acc app.billing_accounts;
begin
  if auth.uid() is null or p_org is null or coalesce(app.membership_role(p_org)::text, '') not in ('owner', 'admin') then
    return jsonb_build_object('allowed', false);
  end if;
  select * into v_sub from public.subscriptions s where s.organization_id = p_org;
  select * into v_acc from app.billing_accounts a where a.organization_id = p_org;
  return jsonb_build_object(
    'allowed', true,
    'owner', app.membership_role(p_org) = 'owner',
    'open', app.billing_org_open(p_org),
    'today', app.billing_today(p_org),
    'seats_in_use', app.billing_seats_in_use(p_org),
    'subscription', jsonb_build_object(
      'plan_key', v_sub.plan_key, 'status', v_sub.status, 'billing_cycle', v_sub.billing_cycle, 'seats', v_sub.seats,
      'paid', v_sub.provider is not null,
      'period_start', case when v_sub.current_period_start is not null then app.billing_day_of(p_org, v_sub.current_period_start) end,
      'period_end', case when v_sub.current_period_end is not null then app.billing_day_of(p_org, v_sub.current_period_end) end),
    'method', case when v_acc.token_ciphertext is not null then
      jsonb_build_object('last4', v_acc.card_last4, 'exp_month', v_acc.card_exp_month, 'exp_year', v_acc.card_exp_year,
                         'set_at', v_acc.token_set_at) end,
    'next', case when v_acc.next_plan_key is not null or v_acc.next_seats is not null or v_acc.next_cycle is not null then
      jsonb_build_object('plan_key', v_acc.next_plan_key, 'seats', v_acc.next_seats, 'billing_cycle', v_acc.next_cycle) end,
    'requests', coalesce((select jsonb_agg(jsonb_build_object(
        'id', r.id, 'kind', r.kind, 'purpose', r.purpose, 'status', r.status, 'total_agorot', r.total_agorot,
        'period_start', r.period_start, 'period_end', r.period_end, 'plan_key', r.plan_key, 'seats', r.seats,
        'hosted_url', case when r.status = 'page_ready' then r.hosted_url end, 'error_code', r.error_code,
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

-- what a change would do and cost (owners and admins; nothing is written)
create or replace function public.billing_quote(p_org uuid, p_plan text, p_cycle text, p_seats integer) returns jsonb
language plpgsql stable security definer
set search_path = ''
as $$
begin
  if auth.uid() is null or p_org is null or coalesce(app.membership_role(p_org)::text, '') not in ('owner', 'admin') then
    return jsonb_build_object('allowed', false);
  end if;
  return jsonb_build_object('allowed', true) || app.billing_plan_change(p_org, p_plan, p_cycle, p_seats);
end;
$$;
revoke all on function public.billing_quote(uuid, text, text, integer) from public, anon;
grant execute on function public.billing_quote(uuid, text, text, integer) to authenticated;

-- ----------------------------------------------------------------------------
-- The owner confirms a change
-- ----------------------------------------------------------------------------
-- Answers {status: pending, request_id} (a charge waits for the worker), {status: scheduled}, {status: applied} (nothing to
-- charge), {status: unchanged}, or the earlier answer of the same key.
create or replace function public.billing_change_begin(p_org uuid, p_key uuid, p_plan text, p_cycle text, p_seats integer,
                                                        p_shown_total bigint)
returns jsonb
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_old app.billing_requests;
  v_change jsonb;
  v_acc app.billing_accounts;
  v_req app.billing_requests;
  v_job uuid;
begin
  perform app.billing_owner_check(p_org);
  if p_key is null then
    raise exception 'a request key is required' using errcode = '22023';
  end if;
  -- delta review NEW-3: one lock order everywhere, an open charge request first, then the subscription (as the worker's
  -- record and staff's close take them); the subscription's row lock serializes every change of the business's billing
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

  v_change := app.billing_plan_change(p_org, p_plan, p_cycle, p_seats);
  -- each refusal raises its own fixed hint (never a hint read from data)
  case v_change ->> 'refused'
    when 'billing:closed' then
      raise exception 'this change cannot be made' using errcode = 'P0001', hint = 'billing:closed';
    when 'billing:plan' then
      raise exception 'this change cannot be made' using errcode = 'P0001', hint = 'billing:plan';
    when 'billing:cycle' then
      raise exception 'this change cannot be made' using errcode = 'P0001', hint = 'billing:cycle';
    when 'billing:seats' then
      raise exception 'this change cannot be made' using errcode = 'P0001', hint = 'billing:seats';
    when 'billing:seats_max' then
      raise exception 'this change cannot be made' using errcode = 'P0001', hint = 'billing:seats_max';
    when 'billing:one_change' then
      raise exception 'this change cannot be made' using errcode = 'P0001', hint = 'billing:one_change';
    when 'billing:vat' then
      raise exception 'this change cannot be made' using errcode = 'P0001', hint = 'billing:vat';
    else
      if v_change ? 'refused' then
        raise exception 'this change cannot be made' using errcode = 'P0001', hint = 'billing:closed';
      end if;
  end case;
  if p_shown_total is null or (v_change ->> 'total_agorot')::bigint <> p_shown_total then
    raise exception 'the amount changed since it was shown' using errcode = 'P0001', hint = 'billing:price_changed';
  end if;

  if v_change ->> 'action' = 'none' then
    return jsonb_build_object('status', 'unchanged');
  end if;
  -- review 6: the seat count the change uses (a plan priced per business takes none)
  p_seats := (v_change ->> 'seats')::integer;

  insert into app.billing_accounts (organization_id) values (p_org) on conflict (organization_id) do nothing;
  select * into v_acc from app.billing_accounts a where a.organization_id = p_org for update;

  if v_change ->> 'action' = 'schedule' then
    update app.billing_accounts a
       set next_plan_key = case when p_plan is distinct from (v_change ->> 'from_plan_key') then p_plan end,
           next_seats = case when p_seats is distinct from (v_change ->> 'from_seats')::integer then p_seats end,
           next_cycle = case when p_cycle is distinct from (v_change ->> 'current_cycle') then p_cycle end,
           next_set_at = now(), next_set_by = auth.uid(), updated_at = now()
     where a.organization_id = p_org;
    insert into public.audit_log (organization_id, actor_id, action, entity_type, entity_id, changes)
    values (p_org, auth.uid(), 'billing_schedule', 'subscriptions', p_org,
            jsonb_build_object('plan_key', p_plan, 'seats', p_seats, 'billing_cycle', p_cycle, 'starts_on', v_change ->> 'starts_on'));
    return jsonb_build_object('status', 'scheduled', 'starts_on', v_change ->> 'starts_on');
  end if;

  if (v_change ->> 'total_agorot')::bigint > 0 then
    if v_acc.token_ciphertext is null or not app.billing_provider_usable(v_acc.provider) then
      raise exception 'add a payment method first' using errcode = 'P0001', hint = 'billing:no_method';
    end if;
    if exists (select 1 from app.billing_requests r
                where r.organization_id = p_org and r.kind = 'charge' and r.status in ('pending', 'unrecorded')) then
      raise exception 'another charge is still open' using errcode = 'P0001', hint = 'billing:busy';
    end if;
  end if;

  -- a zero charge is paid at once (never 'pending', so it does not meet the one-open-charge index); review 9: a charge
  -- opened at the same moment by another session meets that index, answered as busy
  begin
  insert into app.billing_requests
    (organization_id, kind, purpose, idempotency_key, status, plan_key, billing_cycle, seats, period_start, period_end,
     from_plan_key, from_seats, from_period_end, net_agorot, vat_rate_bp, vat_agorot, total_agorot, provider, requested_by,
     finished_at)
  values
    (p_org, 'charge', v_change ->> 'action', p_key,
     case when (v_change ->> 'total_agorot')::bigint = 0 then 'paid' else 'pending' end, p_plan, p_cycle, p_seats,
     (v_change ->> 'period_start')::date, (v_change ->> 'period_end')::date,
     v_change ->> 'from_plan_key', (v_change ->> 'from_seats')::integer, (v_change ->> 'from_period_end')::date,
     (v_change ->> 'net_agorot')::bigint, (v_change ->> 'vat_rate_bp')::integer, (v_change ->> 'vat_agorot')::bigint,
     (v_change ->> 'total_agorot')::bigint, v_acc.provider, auth.uid(),
     case when (v_change ->> 'total_agorot')::bigint = 0 then now() end)
  returning * into v_req;
  exception when unique_violation then
    raise exception 'another charge is still open' using errcode = 'P0001', hint = 'billing:busy';
  end;

  insert into public.audit_log (organization_id, actor_id, action, entity_type, entity_id, changes)
  values (p_org, auth.uid(), 'billing_change', 'subscriptions', p_org,
          jsonb_build_object('request_id', v_req.id, 'purpose', v_req.purpose, 'plan_key', p_plan, 'seats', p_seats,
                             'billing_cycle', p_cycle, 'total_agorot', v_req.total_agorot));

  if v_req.total_agorot = 0 then
    -- nothing to charge (a free plan, or an upgrade that costs nothing more): it takes effect now, no invoice
    perform app.billing_apply_paid(v_req);
    return jsonb_build_object('status', 'applied', 'request_id', v_req.id);
  end if;
  v_job := app.enqueue_job(p_org, 'billing.charge', jsonb_build_object('request_id', v_req.id));
  update app.billing_requests r set job_id = v_job where r.id = v_req.id;
  return jsonb_build_object('status', 'pending', 'request_id', v_req.id);
end;
$$;
revoke all on function public.billing_change_begin(uuid, uuid, text, text, integer, bigint) from public, anon;
grant execute on function public.billing_change_begin(uuid, uuid, text, text, integer, bigint) to authenticated;

create or replace function public.billing_scheduled_cancel(p_org uuid) returns jsonb
language plpgsql volatile security definer
set search_path = ''
as $$
begin
  perform app.billing_owner_check(p_org);
  update app.billing_accounts a
     set next_plan_key = null, next_seats = null, next_cycle = null, next_set_at = null, next_set_by = null, updated_at = now()
   where a.organization_id = p_org
     and (a.next_plan_key is not null or a.next_seats is not null or a.next_cycle is not null);
  if found then
    insert into public.audit_log (organization_id, actor_id, action, entity_type, entity_id, changes)
    values (p_org, auth.uid(), 'billing_schedule_cancel', 'subscriptions', p_org, '{}'::jsonb);
  end if;
  return jsonb_build_object('status', 'cancelled');
end;
$$;
revoke all on function public.billing_scheduled_cancel(uuid) from public, anon;
grant execute on function public.billing_scheduled_cancel(uuid) to authenticated;

-- ----------------------------------------------------------------------------
-- BIL-03 (owner (461) ב): the payment-method page, by a direct server call under the owner's own session
-- ----------------------------------------------------------------------------
-- No queue and no service key: the owner's session opens the setup request here (its id is the provider's idempotency
-- key), the app's server module (src/features/subscription-billing/method-server.ts) calls the provider, and the provider's
-- answer is kept by public.billing_method_record below, again under the same owner's session, for that request only.
-- p_provider: the provider this deployment offers (the app's select.ts); the database accepts it only while usable.
create or replace function public.billing_method_begin(p_org uuid, p_key uuid, p_provider text) returns jsonb
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_old app.billing_requests;
  v_id uuid;
begin
  perform app.billing_owner_check(p_org);
  if p_key is null then
    raise exception 'a request key is required' using errcode = '22023';
  end if;
  if not app.billing_provider_usable(p_provider) then
    raise exception 'no payment provider is available' using errcode = 'P0001', hint = 'billing:provider';
  end if;
  perform 1 from public.subscriptions s where s.organization_id = p_org for update;
  select * into v_old from app.billing_requests r where r.organization_id = p_org and r.idempotency_key = p_key;
  if v_old.id is not null then
    return jsonb_build_object('status', v_old.status, 'request_id', v_old.id);
  end if;
  -- at most 5 pages an hour for a business (a page is free, but each one is a call to the provider)
  if (select count(*) from app.billing_requests r
       where r.organization_id = p_org and r.kind = 'setup' and r.created_at > now() - interval '1 hour') >= 5 then
    raise exception 'too many payment pages in an hour' using errcode = 'P0001', hint = 'billing:rate';
  end if;
  insert into app.billing_requests (organization_id, kind, purpose, idempotency_key, provider, requested_by)
  values (p_org, 'setup', 'method', p_key, p_provider, auth.uid())
  returning id into v_id;
  insert into public.audit_log (organization_id, actor_id, action, entity_type, entity_id, changes)
  values (p_org, auth.uid(), 'billing_method', 'subscriptions', p_org, jsonb_build_object('request_id', v_id));
  return jsonb_build_object('status', 'pending', 'request_id', v_id);
end;
$$;
revoke all on function public.billing_method_begin(uuid, uuid, text) from public, anon;
grant execute on function public.billing_method_begin(uuid, uuid, text) to authenticated;

-- The provider's answer to a setup request, kept under the owner's own session. Only a pending setup request of this
-- business that the same person opened in the last 30 minutes, while they are still its active owner and the provider is
-- usable. p_result: {ok: true, provider_page_id, hosted_url} (the page to open) or {ok: true, provider_page_id, token:
-- {ciphertext, last4, exp_month, exp_year, binding}} (the provider saved a method at once; the token is INT-02 ciphertext made
-- by the server with PROVIDER_SECRETS_KEY, which the database cannot read, and `binding` is the server's HMAC of it for this
-- request, app.billing_token_bound, so a ciphertext the owner's session made is never kept) or {ok: false, code}. Answers
-- {status}; 'unavailable' when saving a method cannot work now (no binding secret, or an unbound token), logged for staff.
create or replace function public.billing_method_record(p_org uuid, p_request uuid, p_result jsonb) returns jsonb
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_req app.billing_requests;
  v_ref text;
  v_code text;
begin
  perform app.billing_owner_check(p_org);
  if p_request is null or p_result is null or jsonb_typeof(p_result) <> 'object'
     or jsonb_typeof(p_result -> 'ok') is distinct from 'boolean' then
    raise exception 'the provider''s answer is ok or a failure' using errcode = '22023';
  end if;
  select * into v_req from app.billing_requests r
   where r.id = p_request and r.organization_id = p_org and r.kind = 'setup' and r.requested_by = auth.uid()
   for update;
  if v_req.id is null or v_req.status <> 'pending' or v_req.created_at < now() - interval '30 minutes' then
    return jsonb_build_object('status', coalesce(v_req.status, 'not_found'));
  end if;
  if not app.billing_provider_usable(v_req.provider) then
    update app.billing_requests r set status = 'failed', error_code = 'billing:provider', finished_at = now() where r.id = v_req.id;
    return jsonb_build_object('status', 'failed');
  end if;
  if not (p_result ->> 'ok')::boolean then
    v_code := coalesce(substring(coalesce(p_result ->> 'code', '') from '^[A-Za-z0-9_.:-]{1,64}$'), 'provider_error');
    update app.billing_requests r set status = 'failed', error_code = v_code, finished_at = now() where r.id = v_req.id;
    -- delta review L1: the server has no binding secret
    if v_code = 'no_binding_secret' then
      perform app.log_platform('billing.method_unbound', p_org, jsonb_build_object('code', v_code));
      return jsonb_build_object('status', 'unavailable');
    end if;
    return jsonb_build_object('status', 'failed');
  end if;
  v_ref := p_result ->> 'provider_page_id';
  if v_ref is null or v_ref !~ '^[A-Za-z0-9_.:-]{1,128}$' then
    raise exception 'the provider''s answer names its page' using errcode = '22023';
  end if;
  update app.billing_requests r set provider_page_id = v_ref where r.id = v_req.id;
  if p_result ? 'token' then
    -- delta review NEW-1: only a token our server encrypted and bound for this request
    if not app.billing_token_bound(v_req.id, p_result -> 'token') then
      update app.billing_requests r set status = 'failed', error_code = 'token_unbound', finished_at = now() where r.id = v_req.id;
      perform app.log_platform('billing.method_unbound', p_org, jsonb_build_object('code', 'token_unbound'));
      return jsonb_build_object('status', 'unavailable');
    end if;
    if not app.billing_save_method(v_req, p_result -> 'token') then
      raise exception 'the saved method is a ciphertext with display details only' using errcode = '22023';
    end if;
    return jsonb_build_object('status', 'saved');
  end if;
  if char_length(coalesce(p_result ->> 'hosted_url', '')) > 2000 or coalesce(p_result ->> 'hosted_url', '') !~ '^https://[^\s]+$' then
    raise exception 'the provider''s page is an https address' using errcode = '22023';
  end if;
  -- review 7: only a page on a host the provider declares (app.billing_page_hosts); any other is never kept or shown
  if coalesce(lower(substring(p_result ->> 'hosted_url' from '^https://([^/:?#]+)')), '') <> all (app.billing_page_hosts(v_req.provider)) then
    update app.billing_requests r set status = 'failed', error_code = 'page_host', finished_at = now() where r.id = v_req.id;
    return jsonb_build_object('status', 'failed');
  end if;
  update app.billing_requests r set status = 'page_ready', hosted_url = p_result ->> 'hosted_url' where r.id = v_req.id;
  return jsonb_build_object('status', 'page_ready');
end;
$$;
revoke all on function public.billing_method_record(uuid, uuid, jsonb) from public, anon;
grant execute on function public.billing_method_record(uuid, uuid, jsonb) to authenticated;
