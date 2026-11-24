-- =============================================================================
-- ADM-02: the platform panel's billing screen, read-only over what BIL-02..BIL-07 (021345-021349) store.
--
-- Three platform reads, each a security definer function in public that starts with app.require_platform (aal2) and
-- logs the read in app.platform_log (ids and filter codes only):
-- * public.platform_billing_requests(status, purpose, org, limit): charges and setup requests of every business (or one),
--   newest first, with counts by status (and failures split by side: ours or the customer's). 'unrecorded' charges are the
--   ones waiting for staff (closed with the existing public.platform_billing_close).
-- * public.platform_billing_invoices(status, org, limit): Mexuz's own invoices (app.billing_invoices), newest number first,
--   with counts; an invoice of a deleted business stays listed (BIL-11).
-- * public.platform_billing_businesses(state, limit): each business with a billing account or request: its subscription,
--   whether a method is saved (yes/no and expired, never the card or the token), the open charge, counted failed tries of
--   the current cycle, the 3-day stop on our side (resumed with the existing public.platform_billing_resume), whether billing
--   closed it, invoices waiting, the scheduled change and the last payment.
-- Role rule (consistent with platform_billing_unrecorded, the existing cross-business billing read): finance, and the
-- platform owner through app.require_platform. Support and readonly keep the one-business view (public.platform_billing).
-- Never returned: the token, its ciphertext or binding, card digits or expiry, the hosted page link, the provider's page,
-- payment or document ids, idempotency keys, the business's tax id. Refunds and credits are not stored by BIL-02..BIL-07
-- (a charge is never refunded by the system), so there is nothing to list; coupons wait for BIL-12.
-- No table, no grant to anon, no pinned function changed. Every statement is safe to run twice.
-- =============================================================================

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
  if p_purpose is not null and p_purpose not in ('method', 'purchase', 'seats', 'upgrade', 'renewal') then
    raise exception 'unknown purpose' using errcode = '22023';
  end if;
  perform app.log_platform('billing.requests_read', p_org,
    jsonb_strip_nulls(jsonb_build_object('status', p_status, 'purpose', p_purpose)));

  select coalesce(jsonb_agg(jsonb_build_object(
           'id', r.id, 'organization_id', r.organization_id,
           'business', (select o.name from public.organizations o where o.id = r.organization_id),
           'kind', r.kind, 'purpose', r.purpose, 'attempt', r.attempt, 'status', r.status,
           'plan_key', r.plan_key, 'billing_cycle', r.billing_cycle, 'seats', r.seats,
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

create or replace function public.platform_billing_invoices(
  p_status text default null,
  p_org    uuid default null,
  p_limit  integer default 100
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
  if p_status is not null and p_status not in ('pending', 'issued') then
    raise exception 'unknown status' using errcode = '22023';
  end if;
  perform app.log_platform('billing.invoices_read', p_org, jsonb_strip_nulls(jsonb_build_object('status', p_status)));

  select coalesce(jsonb_agg(jsonb_build_object(
           'number', i.number, 'organization_id', i.organization_id,
           'business_name', i.business_name,
           'business_exists', exists (select 1 from public.organizations o where o.id = i.organization_id and o.deleted_at is null),
           'request_id', i.request_id,
           'purpose', (select r.purpose from app.billing_requests r where r.id = i.request_id),
           'issued_on', i.issued_on, 'description', i.description,
           'net_agorot', i.net_agorot, 'vat_rate_bp', i.vat_rate_bp, 'vat_agorot', i.vat_agorot, 'total_agorot', i.total_agorot,
           'status', i.status, 'error_code', i.error_code, 'emailed', i.emailed_at is not null,
           'requeued', i.requeued_at is not null, 'issued_at', i.issued_at) order by i.number desc), '[]'::jsonb),
         coalesce(count(*) > v_limit, false)
    into v_items, v_more
    from (select v.* from app.billing_invoices v
           where (p_org is null or v.organization_id = p_org)
             and (p_status is null or v.status = p_status)
           order by v.number desc
           limit v_limit + 1) i;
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
        'issued', count(*) filter (where c.status = 'issued'),
        'total_agorot', coalesce(sum(c.total_agorot), 0))
      from app.billing_invoices c where p_org is null or c.organization_id = p_org));
end;
$$;
revoke all on function public.platform_billing_invoices(text, uuid, integer) from public, anon;
grant execute on function public.platform_billing_invoices(text, uuid, integer) to authenticated;

-- p_state: null = every business with billing; attention = anything for staff to look at; unrecorded; failing (a counted
-- failed try in the current cycle); our_stop (3 days of failures on our side); payment_closed; no_method; invoices_pending
create or replace function public.platform_billing_businesses(
  p_state text default null,
  p_limit integer default 200
) returns jsonb
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_limit integer := least(greatest(coalesce(p_limit, 200), 1), 500);
  v_rows jsonb;
begin
  perform app.require_platform(array['finance']);
  if p_state is not null and p_state not in
     ('attention', 'unrecorded', 'failing', 'our_stop', 'payment_closed', 'no_method', 'invoices_pending') then
    raise exception 'unknown state' using errcode = '22023';
  end if;
  perform app.log_platform('billing.businesses_read', null, jsonb_strip_nulls(jsonb_build_object('state', p_state)));

  with orgs as (
    select a.organization_id from app.billing_accounts a
    union
    select distinct r.organization_id from app.billing_requests r
  ), facts as (
    select o.id, o.name, o.status::text as org_status, o.deleted_at,
           s.plan_key, s.status::text as sub_status, s.billing_cycle::text as billing_cycle, s.seats,
           s.current_period_end, s.cancel_at_period_end,
           a.token_ciphertext is not null as has_method,
           a.token_ciphertext is not null and make_date(a.card_exp_year, a.card_exp_month, 1) + interval '1 month'
             <= app.billing_today(o.id) as method_expired,
           a.next_plan_key, a.next_seats, a.next_cycle,
           a.payment_closed_at, a.our_failures_resumed_at,
           (select r.status from app.billing_requests r
             where r.organization_id = o.id and r.kind = 'charge' and r.status in ('pending', 'unrecorded')
             order by r.created_at desc limit 1) as open_charge,
           case when s.current_period_end is not null then
             (select count(*) from app.billing_requests r
               where r.organization_id = o.id and r.purpose = 'renewal'
                 and r.period_start = app.billing_day_of(o.id, s.current_period_end)
                 and app.billing_try_counts(r.status, r.error_code)) else 0 end as failed_tries,
           case when s.current_period_end is not null then
             app.billing_our_failure_days(o.id, app.billing_day_of(o.id, s.current_period_end)) >= 3 else false end as our_stop,
           (select count(*) from app.billing_invoices i where i.organization_id = o.id and i.status = 'pending') as invoices_pending,
           (select max(coalesce(r.closed_at, r.finished_at)) from app.billing_requests r
             where r.organization_id = o.id and r.kind = 'charge' and r.status = 'paid') as last_paid_at
      from orgs g
      join public.organizations o on o.id = g.organization_id
      left join public.subscriptions s on s.organization_id = o.id
      left join app.billing_accounts a on a.organization_id = o.id
  ), picked as (
    select f.*, row_number() over (order by (f.open_charge = 'unrecorded') desc nulls last, f.our_stop desc,
                                            (f.payment_closed_at is not null) desc, f.failed_tries desc, f.name, f.id) as n
      from facts f
     where p_state is null
        or (p_state = 'unrecorded' and f.open_charge = 'unrecorded')
        or (p_state = 'failing' and f.failed_tries > 0)
        or (p_state = 'our_stop' and f.our_stop)
        or (p_state = 'payment_closed' and f.payment_closed_at is not null)
        or (p_state = 'no_method' and not f.has_method)
        or (p_state = 'invoices_pending' and f.invoices_pending > 0)
        or (p_state = 'attention' and (f.open_charge = 'unrecorded' or f.failed_tries > 0 or f.our_stop
                                       or f.payment_closed_at is not null or f.invoices_pending > 0 or f.method_expired))
  )
  select coalesce(jsonb_agg(jsonb_build_object(
           'organization_id', p.id, 'business', p.name, 'org_status', p.org_status, 'deleted', p.deleted_at is not null,
           'plan_key', p.plan_key, 'subscription_status', p.sub_status, 'billing_cycle', p.billing_cycle, 'seats', p.seats,
           'period_end', p.current_period_end, 'cancel_at_period_end', coalesce(p.cancel_at_period_end, false),
           'has_method', p.has_method, 'method_expired', coalesce(p.method_expired, false),
           'next', case when p.next_plan_key is not null or p.next_seats is not null or p.next_cycle is not null then
             jsonb_build_object('plan_key', p.next_plan_key, 'seats', p.next_seats, 'billing_cycle', p.next_cycle) end,
           'open_charge', p.open_charge, 'failed_tries', p.failed_tries, 'our_stop', p.our_stop,
           'payment_closed_at', p.payment_closed_at, 'invoices_pending', p.invoices_pending,
           'last_paid_at', p.last_paid_at) order by p.n), '[]'::jsonb)
    into v_rows
    from picked p
   where p.n <= v_limit + 1;

  return jsonb_build_object(
    'items', (select coalesce(jsonb_agg(e order by n), '[]'::jsonb)
                from jsonb_array_elements(v_rows) with ordinality x(e, n) where n <= v_limit),
    'more', jsonb_array_length(v_rows) > v_limit);
end;
$$;
revoke all on function public.platform_billing_businesses(text, integer) from public, anon;
grant execute on function public.platform_billing_businesses(text, integer) to authenticated;

notify pgrst, 'reload schema';
