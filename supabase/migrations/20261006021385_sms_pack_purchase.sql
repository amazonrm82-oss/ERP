-- =============================================================================
-- 021385 SMS-04 / BIL-13 (owner, 25 November 2026, answer (510) א): the owner buys an SMS pack from the plan screen
-- =============================================================================
-- Until now an SMS pack (SMS-06: 300 / 1,000 / 5,000 segments, app.sms_packs()) was loaded only by the platform owner by
-- hand (public.platform_sms_grant). Owner (510) א: the business's owner buys one inside the app, through Mexuz's own billing
-- layer (BIL-02..BIL-07), charged with the saved payment method like added seats or an upgrade; against the FAKE clearing
-- provider until Grow is connected. No new service-key use: the charge is the existing OPS-04 kind billing.charge, its worker
-- calls stay public.billing_claim() / public.billing_record() (pinned, test 396).
--
-- * app.billing_requests: purpose 'sms_pack' with sms_pack (300 | 1000 | 5000); such a charge names no plan, cycle, seats or
--   period (billing_requests_charge_shape, redefined). The three checks are added NOT VALID here (no long lock on a hosted
--   apply) and validated in their own file, 021387. One open charge per business still holds (the unique index).
-- * app.billing_sms_pack_refusal(org) (the one rule): the business is open to billing (app.billing_org_open /
--   app.billing_status_ok: not deleted, cancelled or waiting for its deletion), it can work (status trial, active or
--   past_due: a read-only or suspended business pays its subscription first, it cannot send SMS anyway), the plan holds the
--   'sms' flag (every sold plan does, (445) ב), and no BIL-10 cancel is scheduled ((504) ב's rule for paid changes:
--   billing:cancel_scheduled). Answers the refusal's hint, or null.
-- * public.billing_sms_pack_quote(org, pack) (definer, owners and admins read): the pack's price before VAT from
--   app.sms_packs(), the VAT at today's rate, the total; or {refused}.
-- * public.billing_sms_pack_begin(org, key, pack, shown_total) (definer; app.billing_owner_check: an active OWNER, never a
--   support session): the same lock order as public.billing_change_begin (an open charge, then the subscription), one request
--   per key (a double submit answers the same request), the price recomputed under the lock (billing:price_changed), a saved
--   method (billing:no_method), no other open charge (billing:busy); audit 'billing_sms_pack'; one billing.charge job.
-- * public.billing_claim (redefined from 021348, one line): a pack's charge is refused 'billing:closed' when the rule above no
--   longer holds (before the provider is asked).
-- * app.billing_apply_paid (redefined from 021346): a paid pack grants its segments ONCE (app.billing_sms_grants, one row per
--   request; then app.sms_balance_move(org, 'purchase', pack, ...), the same balance move platform_sms_grant uses, with the
--   requester as the actor; logged 'sms.purchase' with the pack and the balance after), never reopens a business (only a
--   subscription payment does), and makes Mexuz's own invoice like every other charge.
-- * app.billing_description (redefined from 021346): "חבילת SMS של Mexuz, <n> מקטעים".
-- * app.billing_charge_end (redefined from 021348; pinned): a failed, ours-failed or unclear pack charge tells the owners in a
--   pack's own words (DRAFT), never "the subscription".
-- * public.platform_billing_requests (redefined from 021366): the purpose filter takes 'sms_pack'; each row names its pack.
-- Both pinned bodies change only as said; tests 396 (pins) and 411 cover them. No line drops anything, no row is deleted,
-- nothing is granted to anon. Safe to run twice.

alter table app.billing_requests add column if not exists sms_pack integer;
alter table app.billing_requests drop constraint if exists billing_requests_sms_pack_known;
alter table app.billing_requests add constraint billing_requests_sms_pack_known
  check (sms_pack is null or sms_pack in (300, 1000, 5000)) not valid;
alter table app.billing_requests drop constraint if exists billing_requests_purpose_check;
alter table app.billing_requests add constraint billing_requests_purpose_check
  check (purpose in ('method', 'purchase', 'seats', 'upgrade', 'renewal', 'sms_pack')) not valid;
alter table app.billing_requests drop constraint if exists billing_requests_charge_shape;
alter table app.billing_requests add constraint billing_requests_charge_shape check (
  kind = 'setup' and purpose = 'method' and plan_key is null and total_agorot is null and sms_pack is null
  or kind = 'charge' and purpose not in ('method', 'sms_pack') and plan_key is not null and billing_cycle is not null
     and seats is not null and period_start is not null and period_end is not null and period_end > period_start
     and net_agorot is not null and vat_rate_bp is not null and vat_agorot is not null
     and total_agorot = net_agorot + vat_agorot and sms_pack is null
  or kind = 'charge' and purpose = 'sms_pack' and sms_pack is not null and plan_key is null and billing_cycle is null
     and seats is null and period_start is null and period_end is null
     and net_agorot is not null and vat_rate_bp is not null and vat_agorot is not null
     and total_agorot = net_agorot + vat_agorot and total_agorot > 0) not valid;

-- one grant per paid pack request (schema app: RLS on, no grants; cascades with the business)
create table if not exists app.billing_sms_grants (
  request_id      uuid primary key,
  organization_id uuid not null references public.organizations (id) on delete cascade,
  pack            integer not null check (pack in (300, 1000, 5000)),
  balance_after   integer,
  granted_at      timestamptz not null default now()
);
create index if not exists billing_sms_grants_org_idx on app.billing_sms_grants (organization_id, granted_at);
alter table app.billing_sms_grants enable row level security;
revoke all on app.billing_sms_grants from public, anon, authenticated, service_role;

-- ----------------------------------------------------------------------------
-- The rule and the price
-- ----------------------------------------------------------------------------
create or replace function app.billing_sms_pack_refusal(p_org uuid) returns text
language sql stable security definer
set search_path = ''
as $$
  select case
    when not app.billing_org_open(p_org) or not app.billing_status_ok(p_org) then 'billing:closed'
    when not exists (select 1 from public.organizations o
                      where o.id = p_org and o.deleted_at is null and o.status in ('trial', 'active', 'past_due'))
      then 'billing:sms_pack_closed'
    when not app.org_has_feature(p_org, 'sms') then 'feature:sms'
    when exists (select 1 from public.subscriptions s where s.organization_id = p_org and s.cancel_at_period_end)
      then 'billing:cancel_scheduled'
  end
$$;
revoke all on function app.billing_sms_pack_refusal(uuid) from public, anon, authenticated, service_role;

-- the pack's price before VAT (app.sms_packs(), = SMS_PACKS), or null for a size not sold
create or replace function app.billing_sms_pack_net(p_pack integer) returns bigint
language sql immutable
set search_path = ''
as $$
  select (e ->> 'price_agorot')::bigint from jsonb_array_elements(app.sms_packs()) e
   where (e ->> 'segments')::integer = p_pack
$$;
revoke all on function app.billing_sms_pack_net(integer) from public, anon, authenticated, service_role;

-- {pack, net_agorot, vat_rate_bp, vat_agorot, total_agorot} or {refused}
create or replace function app.billing_sms_pack_price(p_org uuid, p_pack integer) returns jsonb
language plpgsql stable security definer
set search_path = ''
as $$
declare
  v_net bigint := app.billing_sms_pack_net(p_pack);
  v_rate integer;
  v_refusal text := app.billing_sms_pack_refusal(p_org);
begin
  if v_net is null then
    return jsonb_build_object('refused', 'billing:sms_pack');
  end if;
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
  return jsonb_build_object('pack', p_pack, 'net_agorot', v_net, 'vat_rate_bp', v_rate,
    'vat_agorot', app.billing_vat(v_net, v_rate), 'total_agorot', v_net + app.billing_vat(v_net, v_rate));
end;
$$;
revoke all on function app.billing_sms_pack_price(uuid, integer) from public, anon, authenticated, service_role;

create or replace function public.billing_sms_pack_quote(p_org uuid, p_pack integer) returns jsonb
language plpgsql stable security definer
set search_path = ''
as $$
begin
  if auth.uid() is null or p_org is null or coalesce(app.membership_role(p_org)::text, '') not in ('owner', 'admin') then
    return jsonb_build_object('allowed', false);
  end if;
  return jsonb_build_object('allowed', true) || app.billing_sms_pack_price(p_org, p_pack);
end;
$$;
revoke all on function public.billing_sms_pack_quote(uuid, integer) from public, anon;
grant execute on function public.billing_sms_pack_quote(uuid, integer) to authenticated;

-- ----------------------------------------------------------------------------
-- The owner buys a pack (billing_change_begin's pattern)
-- ----------------------------------------------------------------------------
create or replace function public.billing_sms_pack_begin(p_org uuid, p_key uuid, p_pack integer, p_shown_total bigint)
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

  v_price := app.billing_sms_pack_price(p_org, p_pack);
  -- each refusal raises its own fixed hint (never a hint read from data)
  case v_price ->> 'refused'
    when 'billing:sms_pack' then
      raise exception 'this pack is not sold' using errcode = 'P0001', hint = 'billing:sms_pack';
    when 'billing:sms_pack_closed' then
      raise exception 'this business cannot buy a pack now' using errcode = 'P0001', hint = 'billing:sms_pack_closed';
    when 'feature:sms' then
      raise exception 'the plan has no SMS' using errcode = 'P0001', hint = 'feature:sms';
    when 'billing:cancel_scheduled' then
      raise exception 'a cancel is scheduled' using errcode = 'P0001', hint = 'billing:cancel_scheduled';
    when 'billing:vat' then
      raise exception 'this pack cannot be bought now' using errcode = 'P0001', hint = 'billing:vat';
    else
      if v_price ? 'refused' then
        raise exception 'this business cannot buy a pack now' using errcode = 'P0001', hint = 'billing:closed';
      end if;
  end case;
  if p_shown_total is null or (v_price ->> 'total_agorot')::bigint <> p_shown_total then
    raise exception 'the amount changed since it was shown' using errcode = 'P0001', hint = 'billing:price_changed';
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
      (organization_id, kind, purpose, idempotency_key, status, sms_pack, net_agorot, vat_rate_bp, vat_agorot, total_agorot,
       provider, requested_by)
    values
      (p_org, 'charge', 'sms_pack', p_key, 'pending', p_pack, (v_price ->> 'net_agorot')::bigint,
       (v_price ->> 'vat_rate_bp')::integer, (v_price ->> 'vat_agorot')::bigint, (v_price ->> 'total_agorot')::bigint,
       v_acc.provider, auth.uid())
    returning * into v_req;
  exception when unique_violation then
    raise exception 'another charge is still open' using errcode = 'P0001', hint = 'billing:busy';
  end;

  insert into public.audit_log (organization_id, actor_id, action, entity_type, entity_id, changes)
  values (p_org, auth.uid(), 'billing_sms_pack', 'subscriptions', p_org,
          jsonb_build_object('request_id', v_req.id, 'pack', p_pack, 'total_agorot', v_req.total_agorot));

  v_job := app.enqueue_job(p_org, 'billing.charge', jsonb_build_object('request_id', v_req.id));
  update app.billing_requests r set job_id = v_job where r.id = v_req.id;
  return jsonb_build_object('status', 'pending', 'request_id', v_req.id);
end;
$$;
revoke all on function public.billing_sms_pack_begin(uuid, uuid, integer, bigint) from public, anon;
grant execute on function public.billing_sms_pack_begin(uuid, uuid, integer, bigint) to authenticated;

-- ----------------------------------------------------------------------------
-- The invoice line (redefined from 021346)
-- ----------------------------------------------------------------------------
create or replace function app.billing_description(p_req app.billing_requests) returns text
language sql stable security definer
set search_path = ''
as $$
  select left(
    case when p_req.purpose = 'sms_pack' then
      'חבילת SMS של Mexuz, ' || p_req.sms_pack || ' מקטעים'
    else
    case p_req.purpose when 'seats' then 'מושבים נוספים, ' when 'upgrade' then 'שדרוג חבילה, ' else '' end
    || 'מנוי Mexuz, חבילה ' || coalesce((select p.name_he from public.plans p where p.key = p_req.plan_key), p_req.plan_key)
    || case when p_req.billing_cycle = 'annual' then ', שנתי' else ', חודשי' end
    || ', ' || p_req.seats || ' מושבים'
    || ', ' || to_char(p_req.period_start, 'DD/MM/YYYY') || '-' || to_char(p_req.period_end - 1, 'DD/MM/YYYY')
    end, 200)
$$;
revoke all on function app.billing_description(app.billing_requests) from public, anon, authenticated, service_role;

-- ----------------------------------------------------------------------------
-- A paid charge takes effect (redefined from 021346; pinned in test 396)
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
  end if;

  -- delta review LOW12: a charge opens a business closed because of payment; a zero total does so only for a plan whose two
  -- prices are 0 (a free plan), never a zero-cost seat change or a prorated zero on a paid plan. SMS-04: an SMS pack never
  -- opens a business (only a subscription payment does)
  if p_req.purpose is distinct from 'sms_pack'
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

-- ----------------------------------------------------------------------------
-- The worker's claim (redefined from 021348, one line: a pack's charge; pinned in test 396)
-- ----------------------------------------------------------------------------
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

-- ----------------------------------------------------------------------------
-- A failed pack charge's bell texts (redefined from 021348; pinned in test 396): a pack's own words, never "the subscription"
-- ----------------------------------------------------------------------------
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
  elsif p_status = 'failed' and p_req.purpose = 'sms_pack' then
    perform app.billing_notice(p_req.organization_id, 'החיוב על חבילת ה-SMS לא עבר',
      'החיוב של ' || app.billing_amount_text(p_req.total_agorot) || ' על חבילת SMS לא עבר, והחבילה לא נטענה. אפשר לעדכן את אמצעי התשלום ולנסות שוב במסך החבילה.');
  elsif p_status = 'failed' then
    perform app.billing_notice(p_req.organization_id, 'החיוב של המנוי לא עבר',
      'החיוב של ' || app.billing_amount_text(p_req.total_agorot) || ' על המנוי ב-Mexuz לא עבר. אפשר לעדכן את אמצעי התשלום ולנסות שוב במסך החבילה.');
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


-- ----------------------------------------------------------------------------
-- The platform billing list takes the pack purpose (redefined from 021366; one purpose and one field added)
-- ----------------------------------------------------------------------------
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
  if p_purpose is not null and p_purpose not in ('method', 'purchase', 'seats', 'upgrade', 'renewal', 'sms_pack') then
    raise exception 'unknown purpose' using errcode = '22023';
  end if;
  perform app.log_platform('billing.requests_read', p_org,
    jsonb_strip_nulls(jsonb_build_object('status', p_status, 'purpose', p_purpose)));

  select coalesce(jsonb_agg(jsonb_build_object(
           'id', r.id, 'organization_id', r.organization_id,
           'business', (select o.name from public.organizations o where o.id = r.organization_id),
           'kind', r.kind, 'purpose', r.purpose, 'attempt', r.attempt, 'status', r.status,
           'plan_key', r.plan_key, 'billing_cycle', r.billing_cycle, 'seats', r.seats, 'sms_pack', r.sms_pack,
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


notify pgrst, 'reload schema';
