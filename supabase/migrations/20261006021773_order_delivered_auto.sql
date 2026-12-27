-- =============================================================================
-- ORD-07 follow-up, owner's answer (928) ב (27 December 2026): an order moves to "delivered" by itself once every item line
-- was delivered ("כשהכול נמסר אין סיבה שהצוות יזכור לעדכן").
-- =============================================================================
-- * The rule (app.order_fully_delivered): a numbered order with at least one item line, where for EVERY item line (group
--   lines are headings and are left out) the quantity on its deliveries whose status is 'delivered' reaches the line's
--   quantity. Shipped, pending, returned and cancelled deliveries do not count.
-- * When (trigger order_deliveries_delivered_status, AFTER UPDATE OF status on public.order_deliveries, only when a delivery's
--   status changes to 'delivered'): app.order_delivery_status_sync locks the order row and, only while the order is new,
--   in_progress or partly_delivered (never a draft, never a cancelled order, never one already delivered) and the business can
--   write, moves it to 'delivered'. Lines change only while a delivery is pending (021673), so a status change is the only moment
--   the rule can start to hold.
-- * Forward only (lead's choice, the safe side): a delivery returned after the order became delivered does not move the order
--   back; staff decide what a return means (a replacement, a refund) and move the order themselves, as before.
-- * A server change: written under app.order_server = 'on' with the JWT claims set aside around the update, so the order's
--   audit entry has no actor (the delivery's own audit entry names the person) and app.orders_check judges it as the server.
--   Its own exception block (40P01, 40001, 55P03 raised again, anything else one warning): the delivery's change never fails
--   because of it.
-- No destructive statement, no row removal, no escaped code point; every statement is safe to run twice.

create or replace function app.order_fully_delivered(p_org uuid, p_order uuid) returns boolean
language sql stable security definer
set search_path = ''
as $$
  select exists (select 1 from public.order_lines l
                  where l.organization_id = p_org and l.order_id = p_order and l.kind = 'item')
     and not exists (
       select 1 from public.order_lines l
        where l.organization_id = p_org and l.order_id = p_order and l.kind = 'item'
          and coalesce((select sum(dl.quantity)
                          from public.order_delivery_lines dl
                          join public.order_deliveries d on d.organization_id = dl.organization_id and d.id = dl.delivery_id
                         where dl.organization_id = p_org and dl.order_line_id = l.id
                           and d.order_id = p_order and d.status = 'delivered'), 0) < l.quantity)
$$;
revoke all on function app.order_fully_delivered(uuid, uuid) from public, anon, authenticated, service_role;

create or replace function app.order_delivery_status_sync(p_org uuid, p_order uuid) returns boolean
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_status text;
  v_claims text;
  v_sub text;
  v_server text;
  v_moved boolean := false;
begin
  select o.status into v_status from public.orders o where o.organization_id = p_org and o.id = p_order for update;
  if v_status is null or v_status not in ('new', 'in_progress', 'partly_delivered') then
    return false;
  end if;
  if not coalesce(app.org_writable(p_org), false) or not app.order_fully_delivered(p_org, p_order) then
    return false;
  end if;
  v_claims := current_setting('request.jwt.claims', true);
  v_sub := current_setting('request.jwt.claim.sub', true);
  v_server := current_setting('app.order_server', true);
  perform set_config('request.jwt.claims', '', true);
  perform set_config('request.jwt.claim.sub', '', true);
  perform set_config('app.order_server', 'on', true);
  begin
    update public.orders o set status = 'delivered'
     where o.organization_id = p_org and o.id = p_order and o.status in ('new', 'in_progress', 'partly_delivered');
    v_moved := found;
  exception when others then
    perform set_config('request.jwt.claims', coalesce(v_claims, ''), true);
    perform set_config('request.jwt.claim.sub', coalesce(v_sub, ''), true);
    perform set_config('app.order_server', coalesce(v_server, ''), true);
    raise;
  end;
  perform set_config('request.jwt.claims', coalesce(v_claims, ''), true);
  perform set_config('request.jwt.claim.sub', coalesce(v_sub, ''), true);
  perform set_config('app.order_server', coalesce(v_server, ''), true);
  return v_moved;
end;
$$;
revoke all on function app.order_delivery_status_sync(uuid, uuid) from public, anon, authenticated, service_role;

create or replace function app.order_deliveries_delivered_status() returns trigger
language plpgsql security definer
set search_path = ''
as $$
begin
  if new.status = 'delivered' and old.status is distinct from 'delivered' then
    begin
      perform app.order_delivery_status_sync(new.organization_id, new.order_id);
    exception
      when deadlock_detected or serialization_failure or lock_not_available then
        raise;
      when others then
        raise warning 'order delivered status for order % failed: %', new.order_id, sqlstate;
    end;
  end if;
  return null;
end;
$$;
revoke all on function app.order_deliveries_delivered_status() from public, anon, authenticated, service_role;

create or replace trigger order_deliveries_delivered_status after update of status on public.order_deliveries
  for each row execute function app.order_deliveries_delivered_status();
