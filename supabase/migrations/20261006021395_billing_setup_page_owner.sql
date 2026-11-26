-- =============================================================================
-- RVW-141 (weekly review 25 November 2026): the provider's hosted page of a payment-method setup is the owner's.
--  * public.billing_summary (021371's body) answers a `page_ready` request's hosted_url only to the business's owner
--    (an admin still sees that a setup is waiting, never the link).
--  * public.billing_webhook (021348's body) records `token.saved` for a setup request only while it is at most an hour
--    old and its requester is still an active owner of the business; otherwise the request ends failed (`abandoned` or
--    `requester_not_owner`) and nothing is saved.
--  * app.billing_mark_stale (021348's body) also ends `page_ready` setup requests older than an hour.
-- Every statement is safe to run twice. billing_webhook and billing_mark_stale are pinned by md5 in test 396.
-- =============================================================================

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
begin
  if auth.uid() is null or p_org is null or coalesce(app.membership_role(p_org)::text, '') not in ('owner', 'admin') then
    return jsonb_build_object('allowed', false);
  end if;
  select * into v_sub from public.subscriptions s where s.organization_id = p_org;
  select * into v_acc from app.billing_accounts a where a.organization_id = p_org;
  select * into v_can from app.billing_cancellations c where c.organization_id = p_org and c.ended_at is null;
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

create or replace function public.billing_webhook(p_provider text, p_event jsonb) returns jsonb
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_event_id text;
  v_type text;
  v_request uuid;
  v_minute timestamptz := date_trunc('minute', now());
  v_hits integer;
  v_inserted boolean;
  v_req app.billing_requests;
  v_status text := 'ignored';
begin
  if p_event is null or jsonb_typeof(p_event) <> 'object' then
    return jsonb_build_object('status', 'invalid');
  end if;
  v_event_id := p_event ->> 'event_id';
  v_type := p_event ->> 'type';
  if v_event_id is null or v_event_id !~ '^[A-Za-z0-9_.:-]{1,128}$'
     or v_type is null or v_type not in ('token.saved', 'charge.succeeded', 'charge.failed')
     or coalesce(p_event ->> 'request_id', '') !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then
    return jsonb_build_object('status', 'invalid');
  end if;
  if not app.billing_provider_usable(p_provider) then
    return jsonb_build_object('status', 'ignored');
  end if;
  v_request := (p_event ->> 'request_id')::uuid;
  -- review 8: an invalid body never uses up its event id (a valid retry is taken)
  if v_type = 'token.saved' and not app.billing_token_ok(p_event -> 'token') then
    return jsonb_build_object('status', 'invalid');
  end if;

  insert into app.billing_webhook_minutes as m (slot, minute, hits)
  values (extract(minute from v_minute)::smallint, v_minute, 1)
  on conflict (slot) do update
     set hits = case when m.minute = excluded.minute then m.hits + 1 else 1 end, minute = excluded.minute
  returning hits into v_hits;
  if v_hits > 3000 then
    return jsonb_build_object('status', 'busy');
  end if;

  insert into app.billing_webhook_events (provider, event_id, request_id, status)
  values (p_provider, v_event_id, v_request, v_type)
  on conflict (provider, event_id) do nothing
  returning true into v_inserted;
  if v_inserted is null then
    return jsonb_build_object('status', 'duplicate');
  end if;

  select * into v_req from app.billing_requests r where r.id = v_request and r.provider = p_provider for update;
  if v_req.id is null then
    perform app.log_platform('billing.webhook_unknown', null, jsonb_build_object('type', v_type));
    return jsonb_build_object('status', 'ignored');
  end if;

  if v_type = 'token.saved' then
    if v_req.kind = 'setup' and v_req.status in ('pending', 'page_ready') and app.billing_org_open(v_req.organization_id) then
      -- RVW-141: a setup page is good for an hour, and only while the person who opened it is still an active owner
      if v_req.created_at < now() - interval '1 hour'
         or not exists (select 1 from public.memberships m
                         where m.organization_id = v_req.organization_id and m.user_id = v_req.requested_by
                           and m.status = 'active' and m.role = 'owner') then
        update app.billing_requests r
           set status = 'failed', finished_at = now(),
               error_code = case when r.created_at < now() - interval '1 hour' then 'abandoned' else 'requester_not_owner' end
         where r.id = v_req.id;
        update app.billing_webhook_events e set status = v_type || ':refused' where e.provider = p_provider and e.event_id = v_event_id;
        return jsonb_build_object('status', 'ignored');
      end if;
      if not app.billing_save_method(v_req, p_event -> 'token') then
        return jsonb_build_object('status', 'invalid');
      end if;
      v_status := 'recorded';
    end if;
  elsif v_req.kind = 'charge' and v_req.status = 'unrecorded' then
    update app.billing_requests r
       set provider_reported = case
             when v_type = 'charge.failed' then 'declined'
             when jsonb_typeof(p_event -> 'amount_agorot') <> 'number' or (p_event ->> 'amount_agorot')::numeric <> v_req.total_agorot
                  or (p_event ->> 'currency') is distinct from 'ILS' then 'amount_mismatch'
             else 'charged' end,
           provider_payment_id = coalesce(r.provider_payment_id,
             substring(coalesce(p_event ->> 'provider_payment_id', '') from '^[A-Za-z0-9_.:-]{1,128}$'))
     where r.id = v_req.id;
    v_status := 'recorded';
  end if;
  update app.billing_webhook_events e set status = v_type || ':' || v_status where e.provider = p_provider and e.event_id = v_event_id;
  return jsonb_build_object('status', v_status);
end;
$$;
revoke all on function public.billing_webhook(text, jsonb) from public, anon, authenticated;
grant execute on function public.billing_webhook(text, jsonb) to service_role;

create or replace function app.billing_mark_stale(p_limit integer default 1000) returns integer
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_row record;
  v_req app.billing_requests;
  v_count integer := 0;
begin
  for v_row in
    select r.id, (j.status = 'dead' or j.attempts > 1) as alarm
      from app.billing_requests r
      join app.jobs j on j.id = r.job_id
     where r.status = 'pending' and j.status in ('dead', 'refused')
     order by r.created_at
     limit greatest(coalesce(p_limit, 1000), 1)
       for update of r skip locked
  loop
    select * into v_req from app.billing_requests r where r.id = v_row.id;
    perform app.billing_charge_end(v_req, case when v_row.alarm then 'unrecorded' else 'failed' end,
                                   case when v_row.alarm then 'job_dead' else 'job_refused' end);
    v_count := v_count + 1;
  end loop;
  -- review 10: an invoice left pending after its job ended (tries spent, or an answer the record could not read) is queued
  -- again once
  for v_row in
    select i.id as invoice_id, r.id as request_id, r.organization_id
      from app.billing_invoices i
      join app.billing_requests r on r.id = i.request_id
      left join app.jobs j on j.id = r.job_id
     where i.status = 'pending' and i.requeued_at is null and i.created_at < now() - interval '1 hour'
       and r.status = 'paid' and (j.id is null or j.status in ('done', 'dead', 'refused'))
     order by i.created_at
     limit greatest(coalesce(p_limit, 1000), 1)
       for update of i skip locked
  loop
    update app.billing_requests r set job_id = app.enqueue_job(v_row.organization_id, 'billing.charge',
                                                               jsonb_build_object('request_id', v_row.request_id))
     where r.id = v_row.request_id;
    update app.billing_invoices i set requeued_at = now() where i.id = v_row.invoice_id;
    v_count := v_count + 1;
  end loop;
  -- a setup request whose server call never recorded an answer (billing_method_record takes it only for 30 minutes), and
  -- RVW-141: a provider page nobody finished within the hour (the webhook no longer takes its token)
  update app.billing_requests r set status = 'failed', error_code = 'abandoned', finished_at = now()
   where r.kind = 'setup' and r.status in ('pending', 'page_ready') and r.created_at < now() - interval '1 hour';
  return v_count;
end;
$$;
revoke all on function app.billing_mark_stale(integer) from public, anon, authenticated, service_role;
