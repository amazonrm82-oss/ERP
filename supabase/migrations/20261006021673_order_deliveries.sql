-- =============================================================================
-- ORD-07: delivery notes, delivery status and a tracking number on orders
-- =============================================================================
-- Spec (SPEC-ADDITIONS, ORD-07, wave 5). Owner question 902 is open: a NEW plan key `order_delivery` (flag), OFF in every
-- plan and in app.plan_key_defaults until the owner assigns it (mirrored by PLAN_VALUES / PLAN_KEY_FALLBACK in
-- src/lib/plan-keys.ts). Not in public.plans_public.
--
-- Design (lead's choices, recorded in DECISIONS.md):
-- * public.order_deliveries: one delivery (shipment) of a NUMBERED order; a delivery note is drawn from it. A running number
--   per order (seq, server only), shown as "<order number>/<seq>"; status pending | shipped | delivered | returned | cancelled;
--   carrier (1..60), tracking number (1..60, letters, digits, spaces and - / . only) and an https tracking link (the QR rule,
--   app.qr_target_url_ok, at most 300 characters). shipped_at / delivered_at are stamped by the server on the move (cleared on
--   a move back to pending). No free text and no person's name, so a privacy erasure has nothing here to empty.
-- * public.order_delivery_lines: what the delivery holds, one row per order item line, a quantity above 0; across the order's
--   deliveries that are not cancelled a line is never delivered above its quantity (hint order_delivery:over). Lines change
--   only while the delivery is pending (hint order_delivery:frozen).
-- * Rights follow the order (orders_select reads, app.order_editable writes) in a writable business; a delivery is added only
--   to a numbered order that is not cancelled (hint order_delivery:order); the key gates adding, any change but cancelling and
--   the lines (feature:order_delivery); a delivery is deleted only while pending (else cancelled). The order's own status is
--   NOT moved by a delivery: staff move it, as today (owner's question in DECISIONS.md).
-- * The customer's order page (public.order_public) also answers the deliveries' number, status, carrier, tracking and days,
--   while the key holds (test 253's pin changed). Audited; both tables cascade with their order.
-- No destructive statement, no row removal, no escaped code point; every statement is safe to run twice.

with delta as (
  select e.key, e.value as v
    from jsonb_each($delta$
{
  "personal": { "limits": {}, "features": { "order_delivery": false } },
  "basic": { "limits": {}, "features": { "order_delivery": false } },
  "pro": { "limits": {}, "features": { "order_delivery": false } },
  "business": { "limits": {}, "features": { "order_delivery": false } }
}
$delta$::jsonb) e
)
update public.plans p
   set limits = p.limits || (d.v -> 'limits'),
       features = p.features || (d.v -> 'features')
  from delta d
 where p.key = d.key
   and (p.limits, p.features) is distinct from (p.limits || (d.v -> 'limits'), p.features || (d.v -> 'features'));

update public.plans p
   set features = jsonb_build_object('order_delivery', false) || coalesce(p.features, '{}'::jsonb)
 where not (coalesce(p.features, '{}'::jsonb) ? 'order_delivery');

-- app.plan_key_defaults: 021671's body plus "order_delivery": false (wave 5 merge: main's latest body, then this lane's key)
CREATE OR REPLACE FUNCTION app.plan_key_defaults()
 RETURNS jsonb
 LANGUAGE sql
 IMMUTABLE
 SET search_path TO ''
AS $function$
  select $json$
{
  "features": {
    "products": false,
    "price_lists": false,
    "discounts": false,
    "quotes": false,
    "orders": false,
    "documents": false,
    "payments": false,
    "balances": false,
    "collection": false,
    "money_waiting": false,
    "consents": false,
    "segments": false,
    "goals": false,
    "granular_permissions": false,
    "booking_page": false,
    "business_card": false,
    "qr_codes": false,
    "site_widget": false,
    "retention": false,
    "remove_built_with": false,
    "payment_links": false,
    "instant_reply": false,
    "auto_reassign": false,
    "dashboards": false,
    "goals_per_rep": false,
    "booking_team_pages": false,
    "lead_distribution": false,
    "campaign_costs": false,
    "punch_cards": false,
    "meta_leads": false,
    "meeting_reminders": false,
    "signatures": false,
    "sms": false,
    "review_requests": false,
    "public_page": false,
    "money_waiting_actions": false,
    "recurring_billing": false,
    "prefill_links": false,
    "daily_digest": false,
    "quote_reminders": false,
    "validation_rules": false,
    "computed_fields": false,
    "branches": false,
    "automation_flows": false,
    "approvals": false,
    "record_sharing": false,
    "api_access": false,
    "webhook_intake": false,
    "whatsapp_inbox": false,
    "email_inbound": false,
    "ad_platforms": false,
    "recurring_auto_charge": false,
    "email_tracking": false,
    "accountant_access": false,
    "expenses": false,
    "customer_prices": false,
    "bulk_price_update": false,
    "coupons": false,
    "stage_checklists": false,
    "call_scripts": false,
    "forecast_categories": false,
    "hebrew_dates": false,
    "nps_surveys": false,
    "referral_links": false,
    "quote_alternatives": false,
    "order_delivery": false
  },
  "limits": {
    "max_products": 0,
    "max_price_lists": 0,
    "max_quote_templates": 0,
    "max_booking_pages": 0,
    "max_booking_pages_per_user": 0,
    "max_segments": 0,
    "max_qr_codes": 0,
    "max_pdf_per_month": 0,
    "max_customer_emails_per_month": 0,
    "max_customer_emails_per_day": 0,
    "max_custom_reports": 0,
    "max_custom_objects": 0,
    "max_teams": 0,
    "max_whatsapp_numbers": 0,
    "view_seats_per_paid_seat": 0,
    "max_site_widgets": 0,
    "max_business_cards_per_user": 0,
    "max_booking_team_pages": 0,
    "ai_credits_per_month": 0,
    "ai_credits_per_user_per_month": 0,
    "max_signatures_per_month": 0,
    "max_sms_per_month": 0,
    "max_quotes_per_month": 0,
    "max_api_requests_per_minute": 0,
    "max_api_requests_per_day": 0
  }
}
$json$::jsonb
$function$;
revoke all on function app.plan_key_defaults() from public, anon, authenticated;

-- ----------------------------------------------------------------------------
-- Tables
-- ----------------------------------------------------------------------------
create table if not exists public.order_deliveries (
  id               uuid primary key default gen_random_uuid(),
  organization_id  uuid not null references public.organizations (id) on delete cascade,
  order_id         uuid not null,
  seq              integer not null default 0 check (seq between 0 and 1000),
  number_display   text,
  status           text not null default 'pending'
                   check (status in ('pending', 'shipped', 'delivered', 'returned', 'cancelled')),
  carrier          text check (carrier is null or char_length(carrier) between 1 and 60),
  tracking_number  text check (tracking_number is null or tracking_number ~ '^[A-Za-z0-9][A-Za-z0-9 ./-]{0,59}$'),
  tracking_url     text check (tracking_url is null or char_length(tracking_url) between 1 and 300),
  shipped_at       timestamptz,
  delivered_at     timestamptz,
  created_by       uuid references auth.users (id) on delete set null,
  created_at       timestamptz not null default now(),
  updated_at       timestamptz not null default now(),
  unique (organization_id, id),
  constraint order_deliveries_order_fk foreign key (organization_id, order_id)
    references public.orders (organization_id, id) on delete cascade
);
create index if not exists order_deliveries_order_idx on public.order_deliveries (organization_id, order_id, seq);

create table if not exists public.order_delivery_lines (
  id               uuid primary key default gen_random_uuid(),
  organization_id  uuid not null references public.organizations (id) on delete cascade,
  delivery_id      uuid not null,
  order_line_id    uuid not null,
  quantity         numeric(12, 3) not null check (quantity > 0 and quantity <= 9999999),
  created_at       timestamptz not null default now(),
  updated_at       timestamptz not null default now(),
  unique (organization_id, id),
  unique (delivery_id, order_line_id),
  constraint order_delivery_lines_delivery_fk foreign key (organization_id, delivery_id)
    references public.order_deliveries (organization_id, id) on delete cascade,
  constraint order_delivery_lines_line_fk foreign key (organization_id, order_line_id)
    references public.order_lines (organization_id, id) on delete cascade
);
create index if not exists order_delivery_lines_delivery_idx on public.order_delivery_lines (organization_id, delivery_id);
create index if not exists order_delivery_lines_line_idx on public.order_delivery_lines (organization_id, order_line_id);

alter table public.order_deliveries enable row level security;
alter table public.order_delivery_lines enable row level security;

revoke all on public.order_deliveries from anon, authenticated;
revoke all on public.order_delivery_lines from anon, authenticated;
grant select, delete on public.order_deliveries to authenticated;
grant insert (organization_id, order_id, status, carrier, tracking_number, tracking_url) on public.order_deliveries to authenticated;
grant update (status, carrier, tracking_number, tracking_url) on public.order_deliveries to authenticated;
grant select, delete on public.order_delivery_lines to authenticated;
grant insert (organization_id, delivery_id, order_line_id, quantity) on public.order_delivery_lines to authenticated;
grant update (quantity) on public.order_delivery_lines to authenticated;

-- one rule for writing: the order is numbered and editable by the caller in a writable business
create or replace function app.order_delivery_writable(p_org uuid, p_order uuid) returns boolean
language sql stable security definer
set search_path = ''
as $$
  select exists (select 1 from public.orders o
                  where o.organization_id = p_org and o.id = p_order and o.status <> 'draft'
                    and app.org_writable(p_org)
                    and app.order_editable(o.organization_id, o.deal_id, o.contact_id, o.company_id));
$$;
revoke all on function app.order_delivery_writable(uuid, uuid) from public, anon;
grant execute on function app.order_delivery_writable(uuid, uuid) to authenticated;

do $$
begin
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'order_deliveries' and policyname = 'order_deliveries_select') then
    create policy order_deliveries_select on public.order_deliveries for select to authenticated
      using (exists (select 1 from public.orders o where o.organization_id = order_deliveries.organization_id and o.id = order_deliveries.order_id));
  end if;
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'order_deliveries' and policyname = 'order_deliveries_insert') then
    create policy order_deliveries_insert on public.order_deliveries for insert to authenticated
      with check (app.order_delivery_writable(order_deliveries.organization_id, order_deliveries.order_id));
  end if;
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'order_deliveries' and policyname = 'order_deliveries_update') then
    create policy order_deliveries_update on public.order_deliveries for update to authenticated
      using (app.order_delivery_writable(order_deliveries.organization_id, order_deliveries.order_id))
      with check (app.order_delivery_writable(order_deliveries.organization_id, order_deliveries.order_id));
  end if;
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'order_deliveries' and policyname = 'order_deliveries_delete') then
    create policy order_deliveries_delete on public.order_deliveries for delete to authenticated
      using (order_deliveries.status = 'pending' and app.order_delivery_writable(order_deliveries.organization_id, order_deliveries.order_id));
  end if;
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'order_delivery_lines' and policyname = 'order_delivery_lines_select') then
    create policy order_delivery_lines_select on public.order_delivery_lines for select to authenticated
      using (exists (select 1 from public.order_deliveries d
                      where d.organization_id = order_delivery_lines.organization_id and d.id = order_delivery_lines.delivery_id));
  end if;
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'order_delivery_lines' and policyname = 'order_delivery_lines_insert') then
    create policy order_delivery_lines_insert on public.order_delivery_lines for insert to authenticated
      with check (exists (select 1 from public.order_deliveries d
                           where d.organization_id = order_delivery_lines.organization_id and d.id = order_delivery_lines.delivery_id
                             and d.status = 'pending' and app.order_delivery_writable(d.organization_id, d.order_id)));
  end if;
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'order_delivery_lines' and policyname = 'order_delivery_lines_update') then
    create policy order_delivery_lines_update on public.order_delivery_lines for update to authenticated
      using (exists (select 1 from public.order_deliveries d
                      where d.organization_id = order_delivery_lines.organization_id and d.id = order_delivery_lines.delivery_id
                        and d.status = 'pending' and app.order_delivery_writable(d.organization_id, d.order_id)))
      with check (exists (select 1 from public.order_deliveries d
                           where d.organization_id = order_delivery_lines.organization_id and d.id = order_delivery_lines.delivery_id
                             and d.status = 'pending' and app.order_delivery_writable(d.organization_id, d.order_id)));
  end if;
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'order_delivery_lines' and policyname = 'order_delivery_lines_delete') then
    create policy order_delivery_lines_delete on public.order_delivery_lines for delete to authenticated
      using (exists (select 1 from public.order_deliveries d
                      where d.organization_id = order_delivery_lines.organization_id and d.id = order_delivery_lines.delivery_id
                        and d.status = 'pending' and app.order_delivery_writable(d.organization_id, d.order_id)));
  end if;
end;
$$;

-- ----------------------------------------------------------------------------
-- A delivery: numbered per order, the key, the order's state, the tracking link, the server's stamps
-- ----------------------------------------------------------------------------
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
  if auth.uid() is not null and not app.order_delivery_writable(new.organization_id, new.order_id) then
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
    new.seq := coalesce((select max(d.seq) from public.order_deliveries d
                          where d.organization_id = new.organization_id and d.order_id = new.order_id), 0) + 1;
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
revoke all on function app.order_deliveries_check() from public, anon, authenticated, service_role;

create or replace trigger order_deliveries_check before insert or update on public.order_deliveries
  for each row execute function app.order_deliveries_check();
create or replace trigger order_deliveries_touch before insert or update on public.order_deliveries
  for each row execute function app.touch_row();
create or replace trigger order_deliveries_audit after insert or update or delete on public.order_deliveries
  for each row execute function app.audit_row();

-- ----------------------------------------------------------------------------
-- A delivery's lines: an item line of the same order, never above what is left of it, only while the delivery is pending
-- ----------------------------------------------------------------------------
create or replace function app.order_delivery_lines_check() returns trigger
language plpgsql security definer
set search_path = ''
as $$
declare
  v_row public.order_delivery_lines;
  v_delivery public.order_deliveries;
  v_line public.order_lines;
  v_other numeric;
begin
  -- a delete cascading from the delivery, the order line or the business (a nested trigger) is never refused
  if tg_op = 'DELETE' and pg_trigger_depth() > 1 then
    return old;
  end if;
  v_row := case when tg_op = 'DELETE' then old else new end;
  select * into v_delivery from public.order_deliveries d
   where d.organization_id = v_row.organization_id and d.id = v_row.delivery_id;
  -- outsider guard: RLS refuses (42501) a person who may not write the order's deliveries
  if auth.uid() is not null and (not found or not app.order_delivery_writable(v_delivery.organization_id, v_delivery.order_id)) then
    return case when tg_op = 'DELETE' then old else new end;
  end if;
  if not found then
    return case when tg_op = 'DELETE' then old else new end;
  end if;
  if v_delivery.status <> 'pending' then
    raise exception 'the lines of a delivery that left do not change' using errcode = 'P0001', hint = 'order_delivery:frozen';
  end if;
  if tg_op = 'DELETE' then
    return old;
  end if;
  if auth.uid() is not null and not app.org_has_feature(new.organization_id, 'order_delivery') then
    raise exception 'deliveries are not in this plan' using errcode = 'P0001', hint = 'feature:order_delivery';
  end if;
  if tg_op = 'UPDATE' then
    new.organization_id := old.organization_id;
    new.delivery_id := old.delivery_id;
    new.order_line_id := old.order_line_id;
  end if;

  -- the line is an item line of the delivery's own order; taken FOR SHARE so its quantity holds for the sum below
  select * into v_line from public.order_lines l
   where l.organization_id = new.organization_id and l.id = new.order_line_id and l.order_id = v_delivery.order_id
   for share;
  if not found or v_line.kind <> 'item' then
    raise exception 'the line is not an item of this order' using errcode = 'P0001', hint = 'order_delivery:line';
  end if;
  -- one order at a time: deliveries of the same order wait for each other here
  perform pg_advisory_xact_lock(hashtextextended('order_deliveries:' || v_delivery.order_id::text, 0));
  select coalesce(sum(dl.quantity), 0) into v_other
    from public.order_delivery_lines dl
    join public.order_deliveries d on d.organization_id = dl.organization_id and d.id = dl.delivery_id
   where dl.organization_id = new.organization_id and dl.order_line_id = new.order_line_id
     and d.status <> 'cancelled' and dl.id <> new.id;
  if v_other + new.quantity > v_line.quantity then
    raise exception 'more than the order line holds' using errcode = 'P0001', hint = 'order_delivery:over';
  end if;
  return new;
end;
$$;
revoke all on function app.order_delivery_lines_check() from public, anon, authenticated, service_role;

create or replace trigger order_delivery_lines_check before insert or update or delete on public.order_delivery_lines
  for each row execute function app.order_delivery_lines_check();
create or replace trigger order_delivery_lines_touch before insert or update on public.order_delivery_lines
  for each row execute function app.touch_row();
create or replace trigger order_delivery_lines_audit after insert or update or delete on public.order_delivery_lines
  for each row execute function app.audit_row();

-- ----------------------------------------------------------------------------
-- public.order_public: 021466's body plus the deliveries (while the plan holds the key) on the full page; the status page and
-- every not-found, unavailable and rate-limited branch are unchanged
-- ----------------------------------------------------------------------------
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
             'tracking_url', d.tracking_url,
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

