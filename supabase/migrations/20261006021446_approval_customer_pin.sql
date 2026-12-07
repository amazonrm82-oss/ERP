-- =============================================================================
-- Weekly review of 7 December 2026: RVW-157, RVW-165, RVW-168 (approvals)
-- =============================================================================
-- RVW-157 (medium): a line's reference price is its customer's own approved list (app.approval_customer_list), and the
-- customer was read from the document's own columns. A draft quote's or order's contact and company are columns the
-- person writes, and a deal's contact and company may change at any time, also after the win. So a rep could name
-- another customer who holds a deep list, price the lines from that list, and send or win with no approval (or switch the
-- won deal back to the real customer afterwards). Fixed by pinning the customer:
--   * app.approval_customer(org, deal, contact, company): the customer a document's lines are judged against: on a deal,
--     the deal's own contact and company (never the document's columns); without a deal, the document's own. The deal is
--     read as it stands (a missing deal = no customer, so the catalog price).
--   * app.quote_line_reference_price and app.order_discount_parts (021422's bodies) judge through it.
--   * The fingerprints are unchanged (pricing inputs only, owner (563) ב: a change of customer keeps an approval). The
--     pin closes the hole without them: a quote's or order's own customer columns no longer move the measure, and a won
--     deal's customer change is judged below.
--   * A person's change of a WON deal's contact or company is judged like a change of its lines (trigger
--     deals_zz_customer_approval, invoker, AFTER UPDATE OF contact_id, company_id, so the guard reads the new customer):
--     app.deal_lines_guard (unchanged) refuses (approval:deal_required) when the deal as it now stands needs a step and
--     holds no approval of its current lines. Owners, admins, server writes and businesses without the key are
--     not judged (the guard's own rules); a change that needs no step (the new customer's list gives the same prices, or
--     the lines hold no discount over a rule) passes.
-- RVW-165 (low): a person may ask for at most 20 approvals an hour in a business (trigger approval_requests_rate, definer,
-- before insert, one advisory lock per business and person; hint approval:rate). The RPCs are unchanged.
-- RVW-168 (low): approval_requests_select reads auth.uid() once per statement ((select auth.uid())), 021422's policy otherwise.
-- Every statement is safe to run twice; no statement deletes.

-- ----------------------------------------------------------------------------
-- RVW-157: the pinned customer
-- ----------------------------------------------------------------------------
create or replace function app.approval_customer(p_org uuid, p_deal uuid, p_contact uuid, p_company uuid,
                                                 out contact_id uuid, out company_id uuid)
language sql stable security definer
set search_path = ''
as $$
  select case when p_deal is null then p_contact else d.contact_id end,
         case when p_deal is null then p_company else d.company_id end
    from (select 1) one
    left join public.deals d on p_deal is not null and d.organization_id = p_org and d.id = p_deal
$$;
revoke all on function app.approval_customer(uuid, uuid, uuid, uuid) from public, anon, authenticated, service_role;

-- 021422's body; RVW-157: the customer is the pinned one (marked)
create or replace function app.quote_line_reference_price(p_quote public.quotes, p_line public.quote_lines) returns bigint
language sql stable security definer
set search_path = ''
as $$
  select app.approval_reference_price(p_quote.organization_id, p_line.product_id, p_line.price_list_id, p_line.quantity,
                                      p_line.unit_price_agorot,
                                      (now() at time zone app.intake_zone((select o.timezone from public.organizations o
                                                                           where o.id = p_quote.organization_id)))::date,
                                      p_quote.prices_include_vat,
                                      -- RVW-157: the deal's customer on a deal's quote
                                      greatest(coalesce(p_quote.vat_rate_bp, 0), 0), c.contact_id, c.company_id)
    from app.approval_customer(p_quote.organization_id, p_quote.deal_id, p_quote.contact_id, p_quote.company_id) c
$$;
revoke all on function app.quote_line_reference_price(public.quotes, public.quote_lines) from public, anon, authenticated, service_role;

-- 021422's body; RVW-157: the customer is the pinned one (marked)
create or replace function app.order_discount_parts(p_order public.orders, out gross numeric, out given numeric,
                                                    out below numeric, out net numeric, out readable boolean)
language plpgsql stable security definer
set search_path = ''
as $$
declare
  v_lines jsonb;
  v_totals jsonb;
  -- second review, item 5: a list's validity is judged on the day of the check (today in the business's zone)
  v_day date := (now() at time zone app.intake_zone((select o.timezone from public.organizations o
                                                     where o.id = p_order.organization_id)))::date;
  -- RVW-157: the deal's customer on a deal's order
  v_customer record;
begin
  gross := 0; given := 0; below := 0; net := 0; readable := false;
  -- RVW-157
  select * into v_customer from app.approval_customer(p_order.organization_id, p_order.deal_id, p_order.contact_id, p_order.company_id);
  select coalesce(jsonb_agg(jsonb_build_object(
           'quantity', l.quantity, 'unit_price_agorot', l.unit_price_agorot, 'discount_bp', l.discount_bp,
           'discount_agorot', l.discount_agorot, 'vat_exempt', l.vat_exempt) order by l.position, l.id), '[]'::jsonb),
         coalesce(sum(greatest(round((coalesce(app.approval_reference_price(p_order.organization_id, l.product_id, l.price_list_id,
                                                                            l.quantity, l.unit_price_agorot, v_day,
                                                                            p_order.prices_include_vat, p_order.vat_rate_bp,
                                                                            v_customer.contact_id, v_customer.company_id),
                                               l.unit_price_agorot) - l.unit_price_agorot)::numeric * l.quantity), 0)), 0)
    into v_lines, below
    from public.order_lines l
   where l.organization_id = p_order.organization_id and l.order_id = p_order.id and l.kind = 'item';
  begin
    v_totals := app.document_totals(v_lines, greatest(coalesce(p_order.vat_rate_bp, 0), 0), p_order.prices_include_vat,
                                    p_order.discount_bp, p_order.discount_agorot);
  exception when sqlstate '22023' then
    return;
  end;
  select coalesce(sum((e.value ->> 'amount_agorot')::numeric), 0) into gross from jsonb_array_elements(v_totals -> 'lines') e;
  given := greatest(gross - ((v_totals ->> 'subtotal_agorot')::numeric - (v_totals ->> 'document_discount_agorot')::numeric), 0)
           + below;
  gross := gross + below;
  net := (v_totals ->> 'net_total_agorot')::numeric;
  readable := true;
end;
$$;
revoke all on function app.order_discount_parts(public.orders) from public, anon, authenticated, service_role;

-- A person's change of a won deal's customer is judged like a change of its lines (invoker: current_user tells a person;
-- AFTER, so app.deal_lines_guard reads the customer the write left)
create or replace function app.deals_customer_approval() returns trigger
language plpgsql security invoker
set search_path = ''
as $$
declare
  v_refusal text;
begin
  if current_user <> 'authenticated' or old.status is distinct from 'won' or new.status is distinct from 'won'
     or (new.contact_id is not distinct from old.contact_id and new.company_id is not distinct from old.company_id) then
    return null;
  end if;
  v_refusal := app.deal_lines_guard(new.organization_id, new.id, false);
  if v_refusal is not null then
    raise exception 'the won deal''s customer needs a discount approval' using errcode = 'P0001',
      hint = 'approval:deal_required', detail = v_refusal;
  end if;
  return null;
end;
$$;
revoke all on function app.deals_customer_approval() from public, anon, authenticated, service_role;
create or replace trigger deals_zz_customer_approval after update of contact_id, company_id on public.deals
  for each row execute function app.deals_customer_approval();

-- ----------------------------------------------------------------------------
-- RVW-165: 20 new approval requests an hour per person and business
-- ----------------------------------------------------------------------------
create or replace function app.approval_requests_rate() returns trigger
language plpgsql security definer
set search_path = ''
as $$
begin
  if new.requested_by is null then
    return new;
  end if;
  perform pg_advisory_xact_lock(hashtextextended('approval_rate:' || new.organization_id::text || ':' || new.requested_by::text, 0));
  -- approval_requests_requester_idx (organization_id, requested_by, created_at)
  if (select count(*) from public.approval_requests r
       where r.organization_id = new.organization_id and r.requested_by = new.requested_by
         and r.created_at > now() - interval '1 hour') >= 20 then
    raise exception 'too many approval requests in an hour' using errcode = 'P0001', hint = 'approval:rate';
  end if;
  return new;
end;
$$;
revoke all on function app.approval_requests_rate() from public, anon, authenticated, service_role;
create or replace trigger approval_requests_rate before insert on public.approval_requests
  for each row execute function app.approval_requests_rate();

-- ----------------------------------------------------------------------------
-- RVW-168: 021422's policy, auth.uid() as an initplan
-- ----------------------------------------------------------------------------
alter policy approval_requests_select on public.approval_requests
  using (app.is_member(organization_id)
         and (requested_by = (select auth.uid())
              or app.is_admin(organization_id)
              or exists (select 1 from public.quotes q
                          where q.organization_id = approval_requests.organization_id and q.id = approval_requests.quote_id)
              or exists (select 1 from public.orders o
                          where o.organization_id = approval_requests.organization_id and o.id = approval_requests.order_id)
              or exists (select 1 from public.deals d
                          where d.organization_id = approval_requests.organization_id and d.id = approval_requests.deal_id)
              or (approval_requests.price_list_id is not null
                  and (app.can_edit_catalog(organization_id)
                       or app.approval_request_approver(organization_id, approval_requests.steps, approval_requests.requested_by)))));
