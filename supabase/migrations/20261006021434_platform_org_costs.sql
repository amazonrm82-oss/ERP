-- =============================================================================
-- ADM-07: cost per business (SMS, WhatsApp, AI, storage) against what it paid, in the platform panel
-- =============================================================================
-- Only what the system already holds is counted; no new counter is added:
-- * SMS: segments the business used in the month, from SMS-06's movements (app.sms_balance_movements): the month's charges
--   less the give-backs OF THOSE CHARGES (joined by job_id, whatever day the give-back came, so a give-back in a later month
--   never makes that month negative), plus the segments of sender-number codes, which go out but are never deducted; never
--   below 0. Months before SMS-06 counted messages, not segments (app.sms_quota_months), and are not read.
-- * WhatsApp: outbound WhatsApp messages the provider took in the month (public.messages, sent/delivered/read by sent_at,
--   the fake provider left out), through the partial index messages_whatsapp_sent_idx. Zero until a WhatsApp provider sends.
-- * AI: no usage is recorded yet, so always "no data" (quantity null).
-- * Storage (owner (606) ב): the month's own snapshot in app.storage_month_snapshots (one row per business and month, the
--   bytes of app.files_storage_used when the snapshot was taken), priced as one month; a month with no snapshot has no data.
--   pg_cron 'crm-storage-snapshots' (hourly :13, app.take_storage_snapshots) takes the current month's snapshot of every
--   business that is not deleted and has none yet, 500 a run, so the first run of a month (and the first run after this
--   migration) takes it early in the month; taking it again changes nothing.
-- * Paid: Mexuz's own invoices to the business (app.billing_invoices) of the month with status 'issued', before VAT and with
--   VAT; invoices still 'pending' (charged, not yet issued) are their own figure and are not in the margin. Invoices of a
--   business that was purged no longer have a business row and are not listed.
-- Unit prices are not in the system: app.platform_unit_prices (RLS on, no grants) holds one price per unit in agorot, up to
-- 4 decimals (a segment can cost 5.5 agorot), set only by the platform owner through public.platform_set_unit_price (aal2,
-- logged 'unit_price.set' with the key and the prices before and after); a null price clears it (the row stays). No price =
-- that cost is not shown and the row names the missing prices (and sorts after the rows with a full cost). A cost is
-- round(quantity x price) half up, in agorot.
-- Reads: public.platform_unit_prices() and public.platform_org_costs(month, org, limit, offset, months) (finance and the
-- platform owner, aal2, like the billing screen; each call logged once as 'costs.read' with the month, the number of months
-- and whether one business was asked). The list is paged by business name (at most 200 businesses a call, default 100);
-- one business may ask for up to 3 months back from the month in one call (its card shows two).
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

-- The storage each business held in a month (owner (606) ב): bytes only, one row per business and month.
create table if not exists app.storage_month_snapshots (
  organization_id uuid not null references public.organizations (id) on delete cascade,
  month           date not null check (month = date_trunc('month', month)::date),
  bytes           bigint not null check (bytes >= 0),
  taken_at        timestamptz not null default now(),
  primary key (organization_id, month)
);
alter table app.storage_month_snapshots enable row level security;
revoke all on app.storage_month_snapshots from public, anon, authenticated, service_role;

-- Takes the current month's snapshot (Asia/Jerusalem) of up to p_limit businesses that are not deleted and have none yet;
-- answers how many it took. Idempotent: a business already taken this month is never taken again.
create or replace function app.take_storage_snapshots(p_limit integer default 500) returns integer
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_month date := date_trunc('month', (now() at time zone 'Asia/Jerusalem')::date)::date;
  v_n integer;
begin
  insert into app.storage_month_snapshots (organization_id, month, bytes)
  select o.id, v_month, app.files_storage_used(o.id)
    from public.organizations o
   where o.deleted_at is null
     and not exists (select 1 from app.storage_month_snapshots sn where sn.organization_id = o.id and sn.month = v_month)
   order by o.created_at, o.id
   limit least(greatest(coalesce(p_limit, 500), 1), 5000)
  on conflict (organization_id, month) do nothing;
  get diagnostics v_n = row_count;
  return v_n;
end;
$$;
revoke all on function app.take_storage_snapshots(integer) from public, anon, authenticated, service_role;

do $$
begin
  if exists (select 1 from pg_extension where extname = 'pg_cron') then
    perform cron.schedule('crm-storage-snapshots', '13 * * * *', 'select app.take_storage_snapshots(500);');
  end if;
end;
$$;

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
  v_pending_net bigint;
  v_pending_total bigint;
  v_pending integer;
  v_sms_cost bigint;
  v_wa_cost bigint;
  v_storage_cost bigint;
  v_missing text[] := array[]::text[];
  v_cost bigint;
begin
  with charges as (
    select m.job_id, -m.segments as segments
      from app.sms_balance_movements m
     where m.organization_id = p_org and m.kind = 'charge' and m.created_at >= p_from and m.created_at < p_until
  )
  select greatest(
           coalesce((select sum(c.segments) from charges c), 0)
           - coalesce((select sum(r.segments) from app.sms_balance_movements r
                        where r.organization_id = p_org and r.kind = 'refund' and r.job_id in (select c.job_id from charges c)), 0)
           + coalesce((select sum(v.message_segments) from app.sms_balance_movements v
                        where v.organization_id = p_org and v.kind = 'verification'
                          and v.created_at >= p_from and v.created_at < p_until), 0),
           0)::bigint
    into v_segments;

  select count(*)::bigint into v_whatsapp
    from public.messages msg
   where msg.organization_id = p_org and msg.channel = 'whatsapp' and msg.direction = 'outbound'
     and msg.status in ('sent', 'delivered', 'read') and coalesce(msg.provider, '') <> 'fake'
     and msg.sent_at >= p_from and msg.sent_at < p_until;

  select sn.bytes into v_bytes from app.storage_month_snapshots sn where sn.organization_id = p_org and sn.month = p_first;

  select coalesce(sum(i.net_agorot) filter (where i.status = 'issued'), 0)::bigint,
         coalesce(sum(i.total_agorot) filter (where i.status = 'issued'), 0)::bigint,
         (count(*) filter (where i.status = 'issued'))::integer,
         coalesce(sum(i.net_agorot) filter (where i.status = 'pending'), 0)::bigint,
         coalesce(sum(i.total_agorot) filter (where i.status = 'pending'), 0)::bigint,
         (count(*) filter (where i.status = 'pending'))::integer
    into v_paid_net, v_paid_total, v_invoices, v_pending_net, v_pending_total, v_pending
    from app.billing_invoices i
   where i.organization_id = p_org and i.issued_on >= p_first and i.issued_on < p_next;

  v_sms_cost := case when p_sms is not null then round(v_segments * p_sms)::bigint end;
  v_wa_cost := case when p_whatsapp is not null then round(v_whatsapp * p_whatsapp)::bigint end;
  v_storage_cost := case when p_storage is not null and v_bytes is not null then round(v_bytes::numeric / 1073741824 * p_storage)::bigint end;
  if p_sms is null and v_segments <> 0 then v_missing := array_append(v_missing, 'sms_segment'); end if;
  if p_whatsapp is null and v_whatsapp <> 0 then v_missing := array_append(v_missing, 'whatsapp_message'); end if;
  if p_storage is null and coalesce(v_bytes, 0) <> 0 then v_missing := array_append(v_missing, 'storage_gb_month'); end if;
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
    'pending_net_agorot', v_pending_net,
    'pending_total_agorot', v_pending_total,
    'pending_invoices', v_pending,
    'margin_agorot', v_paid_net - v_cost);
end;
$$;
revoke all on function app.platform_org_cost_row(uuid, timestamptz, timestamptz, date, date, numeric, numeric, numeric, numeric)
  from public, anon, authenticated, service_role;

-- {month, months: [{month, rows}], rows (= the first month's), prices, total, offset, limit, next_offset}: one business
-- (p_org; up to 3 months ending with p_month) or one page of the businesses that are not deleted plus deleted ones with an
-- invoice in the month (by name; one month). Rows of a page: a full cost first, then those missing a price; lowest margin first.
create or replace function public.platform_org_costs(
  p_month date, p_org uuid default null, p_limit integer default 100, p_offset integer default 0, p_months integer default 1)
returns jsonb
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_first date;
  v_next date;
  v_sms numeric;
  v_wa numeric;
  v_ai numeric;
  v_storage numeric;
  v_limit integer := least(greatest(coalesce(p_limit, 100), 1), 200);
  v_offset integer := greatest(coalesce(p_offset, 0), 0);
  v_months integer := coalesce(p_months, 1);
  v_ids uuid[];
  v_total bigint;
  v_list jsonb := '[]'::jsonb;
  v_rows jsonb;
  v_m integer;
  v_month date;
begin
  perform app.require_platform(array['finance']);
  if p_month is null or p_month < date '2026-01-01'
     or date_trunc('month', p_month) > date_trunc('month', (now() at time zone 'Asia/Jerusalem')::date) then
    raise exception 'month out of range' using errcode = '22023', hint = 'costs:month';
  end if;
  if v_months < 1 or v_months > 3 or (p_org is null and v_months <> 1) then
    raise exception 'months out of range' using errcode = '22023', hint = 'costs:months';
  end if;
  v_first := date_trunc('month', p_month)::date;
  v_next := (v_first + interval '1 month')::date;
  select max(u.price_agorot) filter (where u.key = 'sms_segment'),
         max(u.price_agorot) filter (where u.key = 'whatsapp_message'),
         max(u.price_agorot) filter (where u.key = 'ai_credit'),
         max(u.price_agorot) filter (where u.key = 'storage_gb_month')
    into v_sms, v_wa, v_ai, v_storage
    from app.platform_unit_prices u;

  if p_org is not null then
    v_ids := array(select o.id from public.organizations o where o.id = p_org);
    v_total := cardinality(v_ids);
  else
    with listed as (
      select o.id, o.name
        from public.organizations o
       where o.deleted_at is null
          or exists (select 1 from app.billing_invoices i
                      where i.organization_id = o.id and i.issued_on >= v_first and i.issued_on < v_next)
    )
    select (select count(*) from listed),
           array(select l.id from listed l order by l.name, l.id limit v_limit offset v_offset)
      into v_total, v_ids;
  end if;

  for v_m in 0 .. v_months - 1 loop
    v_month := (v_first - make_interval(months => v_m))::date;
    with rows as (
      select jsonb_build_object('id', o.id, 'name', o.name, 'status', o.status::text, 'deleted', o.deleted_at is not null,
                                'plan_key', s.plan_key)
             || app.platform_org_cost_row(o.id, v_month::timestamp at time zone 'Asia/Jerusalem',
                                          (v_month + interval '1 month')::timestamp at time zone 'Asia/Jerusalem',
                                          v_month, (v_month + interval '1 month')::date,
                                          v_sms, v_wa, v_ai, v_storage) as r
        from public.organizations o
        left join public.subscriptions s on s.organization_id = o.id
       where o.id = any (v_ids)
    )
    select coalesce(jsonb_agg(rows.r order by jsonb_array_length(rows.r -> 'missing_prices') > 0,
                                              (rows.r ->> 'margin_agorot')::bigint, rows.r ->> 'name', rows.r ->> 'id'), '[]'::jsonb)
      into v_rows
      from rows;
    v_list := v_list || jsonb_build_array(jsonb_build_object('month', v_month, 'rows', v_rows));
  end loop;

  perform app.log_platform('costs.read', p_org,
                           jsonb_build_object('month', v_first, 'months', v_months, 'one_business', p_org is not null));
  return jsonb_build_object(
           'month', v_first,
           'months', v_list,
           'rows', v_list -> 0 -> 'rows',
           'prices', jsonb_build_object('sms_segment', v_sms, 'whatsapp_message', v_wa, 'ai_credit', v_ai,
                                        'storage_gb_month', v_storage),
           'total', v_total, 'offset', v_offset, 'limit', v_limit,
           'next_offset', case when p_org is null and v_offset + v_limit < v_total then v_offset + v_limit end);
end;
$$;
revoke all on function public.platform_org_costs(date, uuid, integer, integer, integer) from public, anon;
grant execute on function public.platform_org_costs(date, uuid, integer, integer, integer) to authenticated;

-- WhatsApp sends of a business in a month are read through this index (public.messages has none by sent_at)
create index if not exists messages_whatsapp_sent_idx on public.messages (organization_id, sent_at)
  where channel = 'whatsapp' and direction = 'outbound';
