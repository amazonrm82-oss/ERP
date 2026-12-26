-- =============================================================================
-- ORD-07 review fixes (an independent review of 021663)
-- =============================================================================
-- 1. A delivery that left (shipped, delivered, returned) never goes back to pending (hint order_delivery:status); before, the
--    move cleared its stamps and reopened its lines.
-- 2. The deliveries of a cancelled order: app.order_delivery_writable (adds, lines, any change) now also needs an order that is
--    not cancelled; app.order_delivery_manageable (the same rights without that condition) lets a person still cancel a
--    delivery (nothing else changed, hint order_delivery:order_cancelled otherwise) and delete a pending one. The update and
--    delete policies of public.order_deliveries move to it (alter policy).
-- 3. public.order_public answers no tracking link while the platform's outside-link switch holds the business
--    (app.qr_external_off), as the QR codes and library links (test 253's pin changed).
-- 4. app.order_delivery_counters (RLS on, no grants; one row per order, cascades with it): the last number given, so a
--    deleted pending delivery's number is never reused. Orders made before start from their highest seq on the next add.
-- app.order_deliveries_check is 021663's body with these lines. No destructive statement, no row removal, no escaped code
-- point; every statement is safe to run twice.

create table if not exists app.order_delivery_counters (
  organization_id uuid not null,
  order_id        uuid not null,
  last_seq        integer not null check (last_seq >= 1),
  primary key (organization_id, order_id),
  constraint order_delivery_counters_order_fk foreign key (organization_id, order_id)
    references public.orders (organization_id, id) on delete cascade
);
alter table app.order_delivery_counters enable row level security;
revoke all on app.order_delivery_counters from public, anon, authenticated, service_role;

create or replace function app.order_delivery_writable(p_org uuid, p_order uuid) returns boolean
language sql stable security definer
set search_path = ''
as $$
  select exists (select 1 from public.orders o
                  where o.organization_id = p_org and o.id = p_order and o.status not in ('draft', 'cancelled')
                    and app.org_writable(p_org)
                    and app.order_editable(o.organization_id, o.deal_id, o.contact_id, o.company_id));
$$;
revoke all on function app.order_delivery_writable(uuid, uuid) from public, anon;
grant execute on function app.order_delivery_writable(uuid, uuid) to authenticated;

-- the same rights on a cancelled order too: only for cancelling a delivery and deleting a pending one
create or replace function app.order_delivery_manageable(p_org uuid, p_order uuid) returns boolean
language sql stable security definer
set search_path = ''
as $$
  select exists (select 1 from public.orders o
                  where o.organization_id = p_org and o.id = p_order and o.status <> 'draft'
                    and app.org_writable(p_org)
                    and app.order_editable(o.organization_id, o.deal_id, o.contact_id, o.company_id));
$$;
revoke all on function app.order_delivery_manageable(uuid, uuid) from public, anon;
grant execute on function app.order_delivery_manageable(uuid, uuid) to authenticated;

alter policy order_deliveries_update on public.order_deliveries
  using (app.order_delivery_manageable(order_deliveries.organization_id, order_deliveries.order_id))
  with check (app.order_delivery_manageable(order_deliveries.organization_id, order_deliveries.order_id));
alter policy order_deliveries_delete on public.order_deliveries
  using (order_deliveries.status = 'pending' and app.order_delivery_manageable(order_deliveries.organization_id, order_deliveries.order_id));

create or replace function app.order_deliveries_check() returns trigger
language plpgsql security definer
set search_path = ''
as $$
declare
  v_order public.orders;
begin
  if tg_op = 'DELETE' then
    return old;
  end if;
  select * into v_order from public.orders o where o.organization_id = new.organization_id and o.id = new.order_id;
  -- outsider guard: RLS refuses (42501) a person who may not write the order's deliveries
  if auth.uid() is not null and not app.order_delivery_manageable(new.organization_id, new.order_id) then
    return new;
  end if;
  if not found then
    return new;
  end if;

  if tg_op = 'UPDATE' then
    new.organization_id := old.organization_id;
    new.order_id := old.order_id;
    new.seq := old.seq;
    new.number_display := old.number_display;
    new.created_by := old.created_by;
    new.created_at := old.created_at;
    if old.status = 'cancelled' and new is distinct from old then
      raise exception 'a cancelled delivery does not change' using errcode = 'P0001', hint = 'order_delivery:cancelled';
    end if;
    -- review 1: a delivery that left never goes back to preparation (its stamps and lines stay as they were)
    if old.status <> 'pending' and new.status = 'pending' then
      raise exception 'a delivery that left does not go back to preparation' using errcode = 'P0001', hint = 'order_delivery:status';
    end if;
    -- review 2: on a cancelled order a delivery may only be cancelled, nothing else changes
    if v_order.status = 'cancelled' and new is distinct from old
       and not (new.status = 'cancelled'
                and (new.carrier, new.tracking_number, new.tracking_url) is not distinct from (old.carrier, old.tracking_number, old.tracking_url)) then
      raise exception 'the deliveries of a cancelled order are only cancelled' using errcode = 'P0001', hint = 'order_delivery:order_cancelled';
    end if;
  end if;

  -- the key: adding, and any change but cancelling (a business that lost it still cancels)
  if auth.uid() is not null and not app.org_has_feature(new.organization_id, 'order_delivery')
     and not (tg_op = 'UPDATE' and new.status = 'cancelled'
              and (new.carrier, new.tracking_number, new.tracking_url) is not distinct from (old.carrier, old.tracking_number, old.tracking_url)) then
    raise exception 'deliveries are not in this plan' using errcode = 'P0001', hint = 'feature:order_delivery';
  end if;

  if tg_op = 'INSERT' then
    if v_order.status in ('draft', 'cancelled') then
      raise exception 'a delivery is added only to a numbered order that is not cancelled' using errcode = 'P0001', hint = 'order_delivery:order';
    end if;
    perform pg_advisory_xact_lock(hashtextextended('order_deliveries:' || new.order_id::text, 0));
    -- review 5: a per-order counter, so a deleted pending delivery's number is never given again
    insert into app.order_delivery_counters as c (organization_id, order_id, last_seq)
    values (new.organization_id, new.order_id,
            coalesce((select max(d.seq) from public.order_deliveries d
                       where d.organization_id = new.organization_id and d.order_id = new.order_id), 0) + 1)
    on conflict (organization_id, order_id) do update set last_seq = greatest(c.last_seq, excluded.last_seq - 1) + 1
    returning c.last_seq into new.seq;
    if new.seq > 1000 then
      raise exception 'at most 1000 deliveries in an order' using errcode = 'P0001', hint = 'order_delivery:max';
    end if;
    new.number_display := coalesce(v_order.number_display, '') || '/' || new.seq::text;
    new.created_by := auth.uid();
    new.shipped_at := null;
    new.delivered_at := null;
  end if;

  new.carrier := nullif(btrim(coalesce(new.carrier, '')), '');
  new.tracking_number := nullif(btrim(coalesce(new.tracking_number, '')), '');
  new.tracking_url := nullif(btrim(coalesce(new.tracking_url, '')), '');
  if new.carrier ~ '[[:cntrl:]]' then
    raise exception 'the carrier holds a control character' using errcode = 'P0001', hint = 'order_delivery:carrier';
  end if;
  if new.tracking_url is not null and (tg_op = 'INSERT' or new.tracking_url is distinct from old.tracking_url)
     and not app.qr_target_url_ok(new.tracking_url) then
    raise exception 'the tracking link is not a valid https link' using errcode = 'P0001', hint = 'order_delivery:url';
  end if;

  -- the server's stamps: shipped when it left, delivered when it arrived; back to pending clears both
  if tg_op = 'INSERT' or new.status is distinct from old.status then
    if new.status = 'pending' then
      new.shipped_at := null;
      new.delivered_at := null;
    elsif new.status = 'shipped' then
      new.shipped_at := coalesce(case when tg_op = 'UPDATE' then old.shipped_at end, now());
      new.delivered_at := null;
    elsif new.status = 'delivered' then
      new.shipped_at := coalesce(case when tg_op = 'UPDATE' then old.shipped_at end, now());
      new.delivered_at := now();
    end if;
  elsif tg_op = 'UPDATE' then
    new.shipped_at := old.shipped_at;
    new.delivered_at := old.delivered_at;
  end if;
  return new;
end;
$$;

-- public.order_public: 021663's body; the tracking link is null while app.qr_external_off holds the business
create or replace function public.order_public(p_token text, p_ip_hash text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_link app.order_links;
  v_order public.orders;
  v_count integer;
  v_bucket integer;
  v_views integer;
  v_design public.quote_designs;
  v_settings public.org_document_settings;
  v_org public.organizations;
  v_decision public.order_decisions;
  v_show_details boolean;
  v_show_logo boolean;
  -- TAX-02: the bank details stored on the order when it was numbered, when the design shows them
  v_show_bank boolean;
  v_lines jsonb;
  v_schedule jsonb;
  v_built_with boolean;
  -- ORD-07: the order's deliveries (status and tracking), while the plan holds the key
  v_deliveries jsonb;
begin
  if coalesce(p_token, '') !~ '^[A-Za-z0-9_-]{64}$' then
    raise exception 'order not found' using errcode = 'P0002';
  end if;
  select * into v_link from app.order_links l where l.token_hash = encode(sha256(convert_to(p_token, 'UTF8')), 'hex');
  if not found then
    raise exception 'order not found' using errcode = 'P0002';
  end if;
  select * into v_order from public.orders o where o.organization_id = v_link.organization_id and o.id = v_link.order_id;
  if not found or not app.order_link_usable(v_order) then
    raise exception 'order not found' using errcode = 'P0002';
  end if;

  -- 120 views per link in 10 minutes; counted first, so the limit holds under parallel load
  update app.order_links l
     set window_started_at = case when l.window_started_at > now() - interval '10 minutes' then l.window_started_at else now() end,
         window_count = case when l.window_started_at > now() - interval '10 minutes' then l.window_count + 1 else 1 end
   where l.order_id = v_link.order_id
  returning l.window_count into v_count;
  if v_count > 120 then
    return jsonb_build_object('rate_limited', true);
  end if;
  -- FXS-11: 60 views per sender in 10 minutes, by the server's keyed IP hash scoped to this order
  if p_ip_hash is not null then
    v_bucket := ((hashtextextended(app.order_link_sender(v_order.id, p_ip_hash), 0) % 1024) + 1024) % 1024;
    insert into app.order_link_view_counts as vc (order_id, bucket, window_start, views)
    values (v_order.id, v_bucket, now(), 1)
    on conflict (order_id, bucket) do update
      set window_start = case when vc.window_start > now() - interval '10 minutes' then vc.window_start else now() end,
          views = case when vc.window_start > now() - interval '10 minutes' then vc.views + 1 else 1 end
    returning vc.views into v_views;
    if v_views > 60 then
      return jsonb_build_object('rate_limited', true);
    end if;
  end if;

  select * into v_org from public.organizations o where o.id = v_order.organization_id;
  select * into v_design from public.quote_designs d where d.organization_id = v_order.organization_id;
  select * into v_settings from public.org_document_settings s where s.organization_id = v_order.organization_id;
  -- QUO-05: no design row = the defaults (logo and business details shown)
  v_show_details := coalesce(v_design.show_business_details, true);
  v_show_logo := coalesce(v_design.show_logo, true);
  v_show_bank := coalesce(v_design.show_bank_details_order, true);

  -- a cancelled order: its state only, no prices or lines (the one rule for a sent link)
  if v_order.status = 'cancelled' then
    return jsonb_build_object('locale', app.customer_locale_kept(v_order.organization_id, v_order.contact_id, null, v_order.deal_id, v_link.customer_locale), 'status_page', jsonb_build_object(
      'state', 'cancelled',
      'number', v_order.number_display,
      -- documents use the registered name when set (owner)
      'business', coalesce(nullif(btrim(v_settings.legal_name), ''), v_org.name),
      'logo', case when v_show_logo then v_org.logo_path end,
      'color', coalesce(v_design.accent_color, v_org.brand_color),
      'phone', coalesce(nullif(btrim(v_settings.phone), ''), nullif(btrim(v_org.phone), ''))));
  end if;

  select coalesce(jsonb_agg(jsonb_build_object(
           'position', l.position,
           'kind', l.kind,
           'name', l.name,
           'description', l.description,
           'unit_name', l.unit_name,
           'quantity', l.quantity,
           'unit_price_agorot', l.unit_price_agorot,
           'discount_bp', l.discount_bp,
           'discount_agorot', l.discount_agorot,
           'vat_exempt', l.vat_exempt,
           'billing', l.billing,
           'total_agorot', l.total_agorot,
           -- PRD-09: an itemised bundle lists its parts as kept on the line when it was added (names and quantities, no prices)
           'components', case when l.bundle_display = 'itemised' then l.bundle_items end,
           -- PKG-06 (owner (156) א): a punch card line's service recipient, the name as sent (null on every other line)
           'recipient', l.recipient_name) order by l.position, l.id), '[]'::jsonb)
    into v_lines
    from public.order_lines l
   where l.organization_id = v_order.organization_id and l.order_id = v_order.id;

  -- ORD-04: each step with its share of the total (cumulative shares, half up, = scheduleAmounts())
  select coalesce(jsonb_agg(jsonb_build_object(
           'name', r.name,
           'percent_bp', r.percent_bp,
           'due_date', r.due_date,
           'milestone', r.milestone,
           'amount_agorot', round(v_order.total_agorot::numeric * r.cum / 10000) - round(v_order.total_agorot::numeric * (r.cum - r.percent_bp) / 10000))
         order by r.position, r.id), '[]'::jsonb)
    into v_schedule
    from (select s.id, s.position, s.name, s.percent_bp, s.due_date, s.milestone,
                 sum(s.percent_bp) over (order by s.position, s.id) as cum
            from public.order_payment_steps s
           where s.organization_id = v_order.organization_id and s.order_id = v_order.id) r;

  select * into v_decision from public.order_decisions d where d.organization_id = v_order.organization_id and d.order_id = v_order.id;

  if app.org_has_feature(v_order.organization_id, 'order_delivery') then
    select jsonb_agg(jsonb_build_object(
             'number', d.number_display,
             'status', d.status,
             'carrier', d.carrier,
             'tracking_number', d.tracking_number,
             -- review 3: no outside link while the platform's switch holds the business
             'tracking_url', case when app.qr_external_off(v_order.organization_id) then null else d.tracking_url end,
             'shipped_on', (d.shipped_at at time zone app.intake_zone(v_org.timezone))::date,
             'delivered_on', (d.delivered_at at time zone app.intake_zone(v_org.timezone))::date) order by d.seq)
      into v_deliveries
      from public.order_deliveries d
     where d.organization_id = v_order.organization_id and d.order_id = v_order.id and d.status <> 'cancelled';
  end if;

  begin
    v_built_with := coalesce(app.show_built_with(v_order.organization_id), true);
  exception when others then
    v_built_with := true;
  end;

  return jsonb_build_object(
    'locale', app.customer_locale_kept(v_order.organization_id, v_order.contact_id, null, v_order.deal_id, v_link.customer_locale),
    'order', jsonb_build_object(
      'number', v_order.number_display,
      'status', v_order.status,
      'order_date', v_order.order_date,
      'delivery_date', v_order.delivery_date,
      'shipping_address', v_order.shipping_address,
      'notes', v_order.notes,
      'prices_include_vat', v_order.prices_include_vat,
      'no_vat_reason', v_order.no_vat_reason,
      'no_vat_note', v_order.no_vat_note,
      'discount_bp', v_order.discount_bp,
      'discount_agorot', v_order.discount_agorot,
      'vat_rate_bp', v_order.vat_rate_bp,
      'subtotal_agorot', v_order.subtotal_agorot,
      'discount_total_agorot', v_order.discount_total_agorot,
      'net_total_agorot', v_order.net_total_agorot,
      'vat_agorot', v_order.vat_agorot,
      'total_agorot', v_order.total_agorot,
      'currency', v_order.currency),
    -- the customer as named when the order was numbered (ORD-03); never the live record
    'customer', jsonb_build_object('name', v_order.customer_name),
    'lines', v_lines,
    'schedule', v_schedule,
    -- ORD-07: each delivery's number, status, carrier and tracking, and its days in the business's zone; never its lines'
    -- ids (null while the plan lacks `order_delivery` or the order has none)
    'deliveries', v_deliveries,
    'business', jsonb_build_object(
      'name', coalesce(nullif(btrim(v_settings.legal_name), ''), v_org.name),
      'tax_id', case when v_show_details then v_settings.tax_id end,
      'address_line', case when v_show_details then v_settings.address_line end,
      'city', case when v_show_details then v_settings.city end,
      'postal_code', case when v_show_details then v_settings.postal_code end,
      'phone', case when v_show_details then v_settings.phone end,
      'email', case when v_show_details then v_settings.email end),
    'design', jsonb_build_object(
      'header_text', v_design.header_text,
      'footer_text', v_design.footer_text,
      'show_logo', v_show_logo,
      'show_business_details', v_show_details,
      'show_bank_details_order', v_show_bank,
      'accent_color', v_design.accent_color),
    'brand', jsonb_build_object('logo', case when v_show_logo then v_org.logo_path end, 'color', v_org.brand_color),
    'built_with', v_built_with,
    -- TAX-02: the business's bank details for a transfer, as stored on the order when it was numbered (never the live
    -- settings); only when the design shows them and the order has them
    'bank', case when v_show_bank and v_order.bank_details is not null then jsonb_build_object(
                   'bank_name', v_order.bank_details ->> 'bank_name',
                   'bank_branch', v_order.bank_details ->> 'bank_branch',
                   'bank_account', v_order.bank_details ->> 'bank_account',
                   'bank_account_name', v_order.bank_details ->> 'bank_account_name') end,
    -- the customer's answer: what and when only
    'decision', case when v_decision.id is not null
                     then jsonb_build_object('decision', v_decision.decision, 'decided_at', v_decision.decided_at) end,
    -- what an answer must name, while the order waits for one
    'fingerprint', case when v_order.status = 'new' and v_decision.id is null then app.order_fingerprint(v_order) end,
    -- LNK-06 (owner (417) א): the provider's page of the newest pending link someone in the business made for this order
    'pay_url', app.payment_link_pay_url(v_order.organization_id, null, v_order.id, null),
    -- ORD-05 PDF (owner's answer (1) ב): the customer may download the order's stored PDF
    'pdf', exists (select 1 from public.files f
                    where f.organization_id = v_order.organization_id and f.order_id = v_order.id
                      and f.unconfirmed_since is null and f.sha256 is not null));
end;
$function$;


