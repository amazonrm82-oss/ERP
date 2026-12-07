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
--   * Review F1: the customer a quote was sent for is kept (app.quote_sent_customers) and the accepted quote's win is
--     exempt only while the deal still holds that customer (details at that section).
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
-- RVW-157 (review F1): the customer a quote was sent for
-- ----------------------------------------------------------------------------
-- The win from an accepted quote is exempt from the deal's approval (app.quote_win, set only by public.quote_win_deal),
-- and app.quote_accept_deal's automatic win is a server write. Both trusted the quote's lines whatever customer the deal
-- holds by then: set A (a deep list) on the open deal, send a quote at A's prices, switch the deal to Y, and Y accepts.
-- Now the pinned customer (app.approval_customer) is kept when a quote leaves draft, in app.quote_sent_customers (ids
-- only; RLS on, no grants; cascades with the quote), and the exemption holds only while the deal's customer equals it
-- (app.quote_sent_customer_holds; no row = not held, fail closed): app.deal_won_refusal and app.deal_lines_guard
-- (021422's bodies) judge such a win as any other, and app.quote_accept_deal (020510's body) does not win the deal
-- automatically then (with the approvals key) but answers the 'ask' notice, so a person's win is judged. Quotes sent
-- before this file get the deal's customer as it stands now (one insert per quote, no row rewritten).
create table if not exists app.quote_sent_customers (
  organization_id uuid not null,
  quote_id        uuid not null,
  contact_id      uuid,
  company_id      uuid,
  created_at      timestamptz not null default now(),
  primary key (organization_id, quote_id),
  constraint quote_sent_customers_quote_fkey foreign key (organization_id, quote_id)
    references public.quotes (organization_id, id) on delete cascade
);
alter table app.quote_sent_customers enable row level security;
revoke all on app.quote_sent_customers from public, anon, authenticated, service_role;

create or replace function app.quote_sent_customer_note() returns trigger
language plpgsql security definer
set search_path = ''
as $$
begin
  insert into app.quote_sent_customers (organization_id, quote_id, contact_id, company_id)
  select new.organization_id, new.id, c.contact_id, c.company_id
    from app.approval_customer(new.organization_id, new.deal_id, new.contact_id, new.company_id) c
  on conflict (organization_id, quote_id) do nothing;
  return null;
end;
$$;
revoke all on function app.quote_sent_customer_note() from public, anon, authenticated, service_role;
create or replace trigger quotes_zz_sent_customer after update of status on public.quotes
  for each row when (old.status = 'draft' and new.status <> 'draft')
  execute function app.quote_sent_customer_note();

-- quotes that left draft before this file: the deal's customer as it stands now
insert into app.quote_sent_customers (organization_id, quote_id, contact_id, company_id)
select q.organization_id, q.id, c.contact_id, c.company_id
  from public.quotes q
  cross join lateral app.approval_customer(q.organization_id, q.deal_id, q.contact_id, q.company_id) c
 where q.status <> 'draft'
on conflict (organization_id, quote_id) do nothing;

-- whether the given customer (a deal's contact and company) is the one the quote was sent for
create or replace function app.quote_sent_customer_holds(p_org uuid, p_quote uuid, p_contact uuid, p_company uuid) returns boolean
language sql stable security definer
set search_path = ''
as $$
  select exists (select 1 from app.quote_sent_customers s
                  where s.organization_id = p_org and s.quote_id = p_quote
                    and s.contact_id is not distinct from p_contact and s.company_id is not distinct from p_company)
$$;
revoke all on function app.quote_sent_customer_holds(uuid, uuid, uuid, uuid) from public, anon, authenticated, service_role;

-- 021422's body; RVW-157 (F1) (marked)
create or replace function app.deal_won_refusal(p_org uuid, p_deal uuid, p_contact uuid, p_company uuid) returns text
language plpgsql stable security definer
set search_path = ''
as $$
declare
  v_quote text := nullif(current_setting('app.quote_win', true), '');
  v_parts record;
  v_steps jsonb;
begin
  if v_quote is not null and v_quote ~ '^[0-9a-f-]{36}$'
     and exists (select 1 from public.quotes q
                  where q.organization_id = p_org and q.id = v_quote::uuid and q.deal_id = p_deal and q.status = 'accepted'
                    -- RVW-157 (F1): only while the deal's customer is the one the quote was sent for
                    and app.quote_sent_customer_holds(p_org, q.id, p_contact, p_company)) then
    return null;
  end if;
  if coalesce(current_setting('app.quick_sale_deal', true), '') = p_deal::text then
    return null;
  end if;
  select * into v_parts from app.deal_discount_parts(p_org, p_deal, p_contact, p_company);
  v_steps := app.approval_rule_steps(p_org, app.membership_role(p_org)::text, v_parts.gross, v_parts.given, v_parts.net,
                                     v_parts.readable, false);
  if jsonb_array_length(v_steps) = 0
     or app.approval_valid(p_org, 'deal', p_deal, app.deal_approval_fingerprint(p_org, p_deal), v_steps) then
    return null;
  end if;
  return coalesce((select r.status from public.approval_requests r
                    where r.organization_id = p_org and r.deal_id = p_deal
                    order by r.created_at desc, r.id desc limit 1), 'none');
end;
$$;
revoke all on function app.deal_won_refusal(uuid, uuid, uuid, uuid) from public, anon, service_role;

-- 021422's body; RVW-157 (F1) (marked)
create or replace function app.deal_lines_guard(p_org uuid, p_deal uuid, p_corrective boolean) returns text
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_role text := app.membership_role(p_org)::text;
  v_deal record;
  v_quote text := nullif(current_setting('app.quote_win', true), '');
  v_parts record;
  v_steps jsonb;
begin
  if v_role is null or v_role not in ('manager', 'member') or not coalesce(app.org_has_feature(p_org, 'approvals'), false) then
    return null;
  end if;
  select d.status, d.contact_id, d.company_id into v_deal
    from public.deals d where d.organization_id = p_org and d.id = p_deal for share;
  if not found or v_deal.status is distinct from 'won' or coalesce(p_corrective, false) then
    return null;
  end if;
  -- app.deal_won_refusal's exemptions
  if v_quote is not null and v_quote ~ '^[0-9a-f-]{36}$'
     and exists (select 1 from public.quotes q
                  where q.organization_id = p_org and q.id = v_quote::uuid and q.deal_id = p_deal and q.status = 'accepted'
                    -- RVW-157 (F1): only while the deal's customer is the one the quote was sent for
                    and app.quote_sent_customer_holds(p_org, q.id, v_deal.contact_id, v_deal.company_id)) then
    return null;
  end if;
  if coalesce(current_setting('app.quick_sale_deal', true), '') = p_deal::text then
    return null;
  end if;
  select * into v_parts
    from app.deal_discount_parts_of(p_org, app.deal_lines_json(p_org, p_deal), v_deal.contact_id, v_deal.company_id);
  v_steps := app.approval_rule_steps(p_org, v_role, v_parts.gross, v_parts.given, v_parts.net, v_parts.readable, false);
  if jsonb_array_length(v_steps) = 0
     or app.approval_valid(p_org, 'deal', p_deal, app.deal_approval_fingerprint(p_org, p_deal), v_steps) then
    return null;
  end if;
  return coalesce((select r.status from public.approval_requests r
                    where r.organization_id = p_org and r.deal_id = p_deal
                    order by r.created_at desc, r.id desc limit 1), 'none');
end;
$$;
revoke all on function app.deal_lines_guard(uuid, uuid, boolean) from public, anon, service_role;

-- 020510's body; RVW-157 (F1) (marked)
create or replace function app.quote_accept_deal(p_quote public.quotes) returns text
language plpgsql security definer
set search_path = ''
as $$
declare
  v_mode text;
  v_deal public.deals;
  v_won uuid;
  v_lines_ok boolean := true;
begin
  if p_quote.deal_id is null or p_quote.addendum_of is not null then
    return null;
  end if;
  v_mode := coalesce((select s.quote_accept_deal from public.org_document_settings s
                       where s.organization_id = p_quote.organization_id), 'ask');
  if v_mode = 'none' then
    return null;
  end if;
  select * into v_deal from public.deals d
   where d.organization_id = p_quote.organization_id and d.id = p_quote.deal_id
   for update;
  if not found or v_deal.deleted_at is not null or v_deal.status <> 'open' then
    return null;
  end if;
  if v_mode = 'ask' then
    return 'להעביר את העסקה לזכייה ולעדכן את השורות?';
  end if;
  -- RVW-157 (F1): with approvals in the plan, the automatic win only while the deal's customer is the one the quote was
  -- sent for; otherwise the deal stays open and the notice asks, as in 'ask' (the person's win is then judged)
  if coalesce(app.org_has_feature(p_quote.organization_id, 'approvals'), false)
     and not app.quote_sent_customer_holds(p_quote.organization_id, p_quote.id, v_deal.contact_id, v_deal.company_id) then
    return 'להעביר את העסקה לזכייה ולעדכן את השורות?';
  end if;

  -- auto
  select s.id into v_won from public.stages s
   where s.organization_id = v_deal.organization_id and s.pipeline_id = v_deal.pipeline_id and s.kind = 'won'
   order by s.position, s.id
   limit 1;
  if v_won is null then
    return 'בתהליך המכירה של העסקה אין שלב זכייה, ולכן העסקה לא הועברה והשורות לא עודכנו.';
  end if;

  begin
    -- the lines first, so a deal whose value follows its lines is won at the quote's amount
    begin
      perform app.quote_deal_lines_replace(p_quote, v_deal.id);
    exception when others then
      v_lines_ok := false;
      raise warning 'QUO-13: deal % kept its lines; quote % could not replace them: % (%)', v_deal.id, p_quote.id, sqlerrm, sqlstate;
    end;
    -- the deal's amount is the quote's total before VAT, after its document discount (owner, 19 October 2026), marked
    -- with the quote (deals_amount_quote keeps the mark only while it is true)
    update public.deals d set stage_id = v_won, amount_agorot = p_quote.net_total_agorot, amount_quote_id = p_quote.id
     where d.organization_id = v_deal.organization_id and d.id = v_deal.id;
  exception when others then
    raise warning 'QUO-13: deal % was not moved to won for quote %: % (%)', v_deal.id, p_quote.id, sqlerrm, sqlstate;
    return 'העסקה לא הועברה לזכייה והשורות לא עודכנו. אפשר לעשות זאת מדף ההצעה.';
  end;
  return case when v_lines_ok then 'העסקה עברה לזכייה והשורות עודכנו לפי ההצעה.'
              else 'העסקה עברה לזכייה, אבל השורות לא עודכנו לפי ההצעה. אפשר לעדכן אותן בעסקה.' end;
end;
$$;
revoke all on function app.quote_accept_deal(public.quotes) from public, anon, authenticated, service_role;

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
