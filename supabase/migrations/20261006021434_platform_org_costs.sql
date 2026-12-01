-- =============================================================================
-- ADM-07: cost per business (SMS, WhatsApp, AI, storage) against what it paid, in the platform panel
-- =============================================================================
-- Only what the system already holds is counted; no new counter is added:
-- * SMS: segments the business used in the month, from SMS-06's movements (app.sms_balance_movements): charges less
--   give-backs, plus the segments of sender-number codes, which go out but are never deducted. Months before SMS-06 counted
--   messages, not segments (app.sms_quota_months), and are not read.
-- * WhatsApp: outbound WhatsApp messages the provider took in the month (public.messages, sent/delivered/read by sent_at,
--   the fake provider left out). Zero until a WhatsApp provider sends.
-- * AI: no usage is recorded yet, so always "no data" (quantity null).
-- * Storage: the bytes the business holds NOW (app.files_storage_used), priced as one month; the system keeps no history of it.
-- * Paid: Mexuz's own invoices to the business (app.billing_invoices) issued in the month, before VAT and with VAT. Invoices
--   of a business that was purged no longer have a business row and are not listed.
-- Unit prices are not in the system: app.platform_unit_prices (RLS on, no grants) holds one price per unit in agorot, up to
-- 4 decimals (a segment can cost 5.5 agorot), set only by the platform owner through public.platform_set_unit_price (aal2,
-- logged 'unit_price.set' with the key and the prices before and after); a null price clears it (the row stays). No price =
-- that cost is not shown and the total says which prices are missing. A cost is round(quantity x price) half up, in agorot.
-- Reads: public.platform_unit_prices() and public.platform_org_costs(month, org, limit) (finance and the platform owner, aal2,
-- like the billing screen; each read of the costs logged 'costs.read' with the month and whether one business was asked).
-- The month is a calendar month in Asia/Jerusalem (the platform's zone). Counts and agorot only, never a record.
-- No statement starts with drop; nothing is deleted. Every statement is safe to run twice.

create table if not exists app.platform_unit_prices (
  key          text primary key check (key in ('sms_segment', 'whatsapp_message', 'ai_credit', 'storage_gb_month')),
  price_agorot numeric(14, 4) check (price_agorot is null or (price_agorot >= 0 and price_agorot <= 100000000)),
  updated_by   uuid,
  updated_at   timestamptz not null default now()
);
alter table app.platform_unit_prices enable row level security;
revoke all on app.platform_unit_prices from public, anon, authenticated, service_role;

-- the closed list of units, in display order
create or replace function app.platform_unit_keys() returns text[]
language sql immutable
set search_path = ''
as $$
  select array['sms_segment', 'whatsapp_message', 'ai_credit', 'storage_gb_month']
$$;
revoke all on function app.platform_unit_keys() from public, anon, authenticated, service_role;

create or replace function public.platform_set_unit_price(p_key text, p_price numeric) returns void
language plpgsql security definer
set search_path = ''
as $$
declare
  v_before numeric;
begin
  perform app.require_platform(array[]::text[]);
  if p_key is null or not (p_key = any (app.platform_unit_keys())) then
    raise exception 'unknown unit' using errcode = '22023', hint = 'unit_price:key';
  end if;
  if p_price is not null and (p_price < 0 or p_price > 100000000 or p_price <> round(p_price, 4)) then
    raise exception 'price out of range' using errcode = '22023', hint = 'unit_price:value';
  end if;
  select u.price_agorot into v_before from app.platform_unit_prices u where u.key = p_key for update;
  insert into app.platform_unit_prices as u (key, price_agorot, updated_by, updated_at)
  values (p_key, p_price, auth.uid(), now())
  on conflict (key) do update set price_agorot = excluded.price_agorot, updated_by = excluded.updated_by, updated_at = now();
  perform app.log_platform('unit_price.set', null,
                           jsonb_build_object('key', p_key, 'before', v_before, 'after', p_price));
end;
$$;
revoke all on function public.platform_set_unit_price(text, numeric) from public, anon;
grant execute on function public.platform_set_unit_price(text, numeric) to authenticated;

-- [{key, price_agorot (null = not set), updated_at}] in display order
create or replace function public.platform_unit_prices() returns jsonb
language plpgsql stable security definer
set search_path = ''
as $$
begin
  perform app.require_platform(array['finance']);
  return (select jsonb_agg(jsonb_build_object('key', k.key, 'price_agorot', u.price_agorot, 'updated_at', u.updated_at)
                           order by k.n)
            from unnest(app.platform_unit_keys()) with ordinality as k(key, n)
            left join app.platform_unit_prices u on u.key = k.key);
end;
$$;
revoke all on function public.platform_unit_prices() from public, anon;
grant execute on function public.platform_unit_prices() to authenticated;

-- One business's usage and payments in a month (counts and agorot only). Prices are passed in so a list reads them once.
create or replace function app.platform_org_cost_row(
  p_org uuid, p_from timestamptz, p_until timestamptz, p_first date, p_next date,
  p_sms numeric, p_whatsapp numeric, p_ai numeric, p_storage numeric)
returns jsonb
language plpgsql stable security definer
set search_path = ''
as $$
declare
  v_segments bigint;
  v_whatsapp bigint;
  v_bytes bigint;
  v_paid_net bigint;
  v_paid_total bigint;
  v_invoices integer;
  v_sms_cost bigint;
  v_wa_cost bigint;
  v_storage_cost bigint;
  v_missing text[] := array[]::text[];
  v_cost bigint;
begin
  select coalesce(sum(case when m.kind in ('charge', 'refund') then -m.segments
                           when m.kind = 'verification' then coalesce(m.message_segments, 0)
                           else 0 end), 0)::bigint
    into v_segments
    from app.sms_balance_movements m
   where m.organization_id = p_org and m.created_at >= p_from and m.created_at < p_until
     and m.kind in ('charge', 'refund', 'verification');

  select count(*)::bigint into v_whatsapp
    from public.messages msg
   where msg.organization_id = p_org and msg.channel = 'whatsapp' and msg.direction = 'outbound'
     and msg.status in ('sent', 'delivered', 'read') and coalesce(msg.provider, '') <> 'fake'
     and msg.sent_at >= p_from and msg.sent_at < p_until;

  v_bytes := app.files_storage_used(p_org);

  select coalesce(sum(i.net_agorot), 0)::bigint, coalesce(sum(i.total_agorot), 0)::bigint, count(*)::integer
    into v_paid_net, v_paid_total, v_invoices
    from app.billing_invoices i
   where i.organization_id = p_org and i.issued_on >= p_first and i.issued_on < p_next;

  v_sms_cost := case when p_sms is not null then round(v_segments * p_sms)::bigint end;
  v_wa_cost := case when p_whatsapp is not null then round(v_whatsapp * p_whatsapp)::bigint end;
  v_storage_cost := case when p_storage is not null then round(v_bytes::numeric / 1073741824 * p_storage)::bigint end;
  if p_sms is null and v_segments <> 0 then v_missing := array_append(v_missing, 'sms_segment'); end if;
  if p_whatsapp is null and v_whatsapp <> 0 then v_missing := array_append(v_missing, 'whatsapp_message'); end if;
  if p_storage is null and v_bytes <> 0 then v_missing := array_append(v_missing, 'storage_gb_month'); end if;
  v_cost := coalesce(v_sms_cost, 0) + coalesce(v_wa_cost, 0) + coalesce(v_storage_cost, 0);

  return jsonb_build_object(
    'sms', jsonb_build_object('quantity', v_segments, 'cost_agorot', v_sms_cost),
    'whatsapp', jsonb_build_object('quantity', v_whatsapp, 'cost_agorot', v_wa_cost),
    'ai', jsonb_build_object('quantity', null, 'cost_agorot', null),
    'storage', jsonb_build_object('quantity', v_bytes, 'cost_agorot', v_storage_cost),
    'cost_agorot', v_cost,
    'missing_prices', to_jsonb(v_missing),
    'paid_net_agorot', v_paid_net,
    'paid_total_agorot', v_paid_total,
    'invoices', v_invoices,
    'margin_agorot', v_paid_net - v_cost);
end;
$$;
revoke all on function app.platform_org_cost_row(uuid, timestamptz, timestamptz, date, date, numeric, numeric, numeric, numeric)
  from public, anon, authenticated, service_role;

-- {month, prices, total, rows: [{id, name, status, plan_key, ...cost row}]}: one business (p_org), or every business that is
-- not deleted plus deleted ones with an invoice in the month, lowest margin first (at most p_limit, 1..500).
create or replace function public.platform_org_costs(p_month date, p_org uuid default null, p_limit integer default 200)
returns jsonb
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_first date;
  v_next date;
  v_from timestamptz;
  v_until timestamptz;
  v_sms numeric;
  v_wa numeric;
  v_ai numeric;
  v_storage numeric;
  v_limit integer := least(greatest(coalesce(p_limit, 200), 1), 500);
  v_result jsonb;
begin
  perform app.require_platform(array['finance']);
  if p_month is null or p_month < date '2026-01-01'
     or date_trunc('month', p_month) > date_trunc('month', (now() at time zone 'Asia/Jerusalem')::date) then
    raise exception 'month out of range' using errcode = '22023', hint = 'costs:month';
  end if;
  v_first := date_trunc('month', p_month)::date;
  v_next := (v_first + interval '1 month')::date;
  v_from := v_first::timestamp at time zone 'Asia/Jerusalem';
  v_until := v_next::timestamp at time zone 'Asia/Jerusalem';
  select max(u.price_agorot) filter (where u.key = 'sms_segment'),
         max(u.price_agorot) filter (where u.key = 'whatsapp_message'),
         max(u.price_agorot) filter (where u.key = 'ai_credit'),
         max(u.price_agorot) filter (where u.key = 'storage_gb_month')
    into v_sms, v_wa, v_ai, v_storage
    from app.platform_unit_prices u;

  with orgs as (
    select o.id, o.name, o.status::text as status, o.deleted_at, s.plan_key
      from public.organizations o
      left join public.subscriptions s on s.organization_id = o.id
     where (p_org is not null and o.id = p_org)
        or (p_org is null and (o.deleted_at is null
                               or exists (select 1 from app.billing_invoices i
                                           where i.organization_id = o.id and i.issued_on >= v_first and i.issued_on < v_next)))
  ), rows as (
    select jsonb_build_object('id', o.id, 'name', o.name, 'status', o.status, 'deleted', o.deleted_at is not null,
                              'plan_key', o.plan_key)
           || app.platform_org_cost_row(o.id, v_from, v_until, v_first, v_next, v_sms, v_wa, v_ai, v_storage) as r
      from orgs o
  )
  select jsonb_build_object(
           'month', v_first,
           'prices', jsonb_build_object('sms_segment', v_sms, 'whatsapp_message', v_wa, 'ai_credit', v_ai,
                                        'storage_gb_month', v_storage),
           'total', (select count(*) from rows),
           'rows', coalesce((select jsonb_agg(x.r order by (x.r ->> 'margin_agorot')::bigint, x.r ->> 'name')
                               from (select r from rows
                                      order by (rows.r ->> 'margin_agorot')::bigint, rows.r ->> 'name'
                                      limit v_limit) x), '[]'::jsonb))
    into v_result;
  perform app.log_platform('costs.read', p_org, jsonb_build_object('month', v_first, 'one_business', p_org is not null));
  return v_result;
end;
$$;
revoke all on function public.platform_org_costs(date, uuid, integer) from public, anon;
grant execute on function public.platform_org_costs(date, uuid, integer) to authenticated;
