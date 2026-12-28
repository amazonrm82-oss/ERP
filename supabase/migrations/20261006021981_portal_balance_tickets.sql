-- =============================================================================
-- PTL-02, owner's answer (1027) א (28 December 2026): the customer's balance and support tickets in the customer portal
-- =============================================================================
-- (a) The balance: the open debt, the part of it past due and the customer's credit, worked out exactly as BAL-04's
--     statement page does for that customer (public.statement_public; keep in step): BAL-02's scope (a contact without a
--     company = its own documents; a company = its own, its contacts' and its deals'), active tax invoices, proformas and
--     positive opening balances with a balance from public.money_allocation_state, a document of the provider's history
--     import (imported_at) never in a total, overdue = due before the business's today, and PAY-03's credit apart (never
--     netted). Totals only (the open documents are already listed in their own section). Null without the keys balances,
--     documents and payments (app.statement_keys), and for a contact that belongs to a company, whose debt is the company's
--     (BAL-04 refuses such a contact's statement, statement_link:company; lead's choice, owner question).
-- (b) The tickets: the customer's support tickets not in the recycle bin (plan key `tickets`, section null without it), by the
--     portal's own scope rule (app.portal_in_scope on the ticket's contact and company; a ticket has no deal), the newest 50
--     with `more`; per ticket only the subject, the status code, the day it was opened and, once resolved or closed, the day
--     it was closed, the number of replies logged and the day and channel of the newest 20. public.ticket_replies is a log a
--     person keeps of the answers given to the customer, and its optional note is an internal record (never shown); nothing
--     else of the ticket is answered: no description, category, priority, owner, team, number or id, and no ref (a ticket
--     does not open through the portal).
-- Every other part of the portal's answer is unchanged. Viewing still counts on the portal's own limits only.
-- Redefined from 021934's bodies: app.portal_items (one more block), public.portal_public (two more keys).
-- No destructive statement, no row removal, no escaped code point; every statement is safe to run twice.

-- The balance of the portal's customer (statement_public's figures; keep in step), or null
create or replace function app.portal_balance(p_link app.portal_links) returns jsonb
language plpgsql stable security definer
set search_path = ''
as $$
declare
  v_org uuid := p_link.organization_id;
  v_today date;
  v_docs uuid[];
  v_totals record;
  v_credit bigint;
begin
  if p_link.id is null or not app.statement_keys(v_org) then
    return null;
  end if;
  -- a contact of a company: the debt is the company's (BAL-04's statement_link:company)
  if p_link.contact_id is not null and not exists (
       select 1 from public.contacts c
        where c.organization_id = v_org and c.id = p_link.contact_id and c.company_id is null) then
    return null;
  end if;
  select (now() at time zone coalesce(o.timezone, 'Asia/Jerusalem'))::date into v_today
    from public.organizations o where o.id = v_org;

  -- BAL-02's scope, as public.statement_public (keep in step)
  select coalesce(array_agg(d.id), '{}'::uuid[]) into v_docs
    from public.accounting_documents d
   where d.organization_id = v_org
     and d.doc_type in ('tax_invoice', 'proforma', 'opening_balance') and d.status = 'active' and d.amount_agorot > 0
     and ((p_link.contact_id is not null and d.contact_id = p_link.contact_id)
          or (p_link.company_id is not null
              and (d.company_id = p_link.company_id
                   or d.contact_id in (select c.id from public.contacts c
                                        where c.organization_id = v_org and c.company_id = p_link.company_id)
                   or d.deal_id in (select x.id from public.deals x
                                     where x.organization_id = v_org and x.company_id = p_link.company_id))));

  with balances as (
    select (x ->> 'id')::uuid as id, coalesce((x ->> 'balance')::bigint, 0) as balance
      from jsonb_array_elements(public.money_allocation_state(v_org, v_docs, '{}'::uuid[]) -> 'documents') x
  )
  select coalesce(sum(b.balance) filter (where d.imported_at is null), 0)::bigint as open_agorot,
         coalesce(sum(b.balance) filter (where d.imported_at is null and d.due_date < v_today), 0)::bigint as overdue_agorot
    into v_totals
    from public.accounting_documents d
    join balances b on b.id = d.id
   where d.organization_id = v_org and d.id = any (v_docs) and b.balance > 0;

  -- PAY-03: the customer's credit, a separate figure
  v_credit := coalesce((public.money_customer_credit(v_org, null, p_link.contact_id, p_link.company_id) ->> 'total')::bigint, 0);

  return jsonb_build_object('open_agorot', coalesce(v_totals.open_agorot, 0),
                            'overdue_agorot', coalesce(v_totals.overdue_agorot, 0),
                            'credit_agorot', v_credit);
end;
$$;
revoke all on function app.portal_balance(app.portal_links) from public, anon, authenticated, service_role;

-- app.portal_items: 021934's body plus one block
create or replace function app.portal_items(p_link app.portal_links)
returns table (kind text, item_id uuid, sort_at timestamptz, data jsonb)
language plpgsql stable security definer
set search_path = ''
as $$
declare
  v_org uuid := p_link.organization_id;
  v_deals uuid[];
begin
  -- the live deals through which an item without a contact (a contact's portal) or any item with a deal (a company's) belongs
  select coalesce(array_agg(d.id), '{}'::uuid[]) into v_deals
    from public.deals d
   where d.organization_id = v_org and d.deleted_at is null
     and ((p_link.contact_id is not null and d.contact_id = p_link.contact_id)
          or (p_link.company_id is not null and d.company_id = p_link.company_id));

  -- quotes: on offer, the newest sent version of their chain, links not turned off by hand
  if coalesce(app.org_has_feature(v_org, 'quotes'), false) then
    return query
      select 'quote'::text, q.id, coalesce(q.sent_at, q.created_at),
             jsonb_build_object('number', q.number_display, 'title', q.title, 'total_agorot', q.total_agorot,
                                'valid_until', q.valid_until)
        from public.quotes q
       where q.organization_id = v_org
         and q.status in ('sent', 'viewed')
         and app.portal_in_scope(q.contact_id, q.deal_id, q.company_id, p_link.contact_id, p_link.company_id, v_deals)
         and app.quote_link_usable(q)
         and app.quote_offer_open(q)
         and not exists (select 1 from public.quotes n
                          where n.organization_id = q.organization_id and n.previous_id = q.id and n.status <> 'draft')
         and not app.portal_quote_revoked(q.organization_id, q.id);
  end if;

  -- owner (955) ב: accepted quotes, read-only (the newest sent version of their chain, links not turned off by hand)
  if coalesce(app.org_has_feature(v_org, 'quotes'), false) then
    return query
      select 'accepted_quote'::text, q.id,
             coalesce((select d.decided_at from public.quote_decisions d
                        where d.organization_id = q.organization_id and d.quote_id = q.id and d.decision = 'accepted'),
                      q.sent_at, q.created_at),
             jsonb_build_object('number', q.number_display, 'title', q.title, 'total_agorot', q.total_agorot,
                                'accepted_on', (select (d.decided_at at time zone coalesce(o.timezone, 'Asia/Jerusalem'))::date
                                                  from public.quote_decisions d
                                                  join public.organizations o on o.id = d.organization_id
                                                 where d.organization_id = q.organization_id and d.quote_id = q.id
                                                   and d.decision = 'accepted'))
        from public.quotes q
       where q.organization_id = v_org
         and q.status = 'accepted'
         and app.portal_in_scope(q.contact_id, q.deal_id, q.company_id, p_link.contact_id, p_link.company_id, v_deals)
         and app.quote_link_usable(q)
         and not exists (select 1 from public.quotes n
                          where n.organization_id = q.organization_id and n.previous_id = q.id and n.status <> 'draft')
         and not app.portal_quote_revoked(q.organization_id, q.id);
  end if;

  -- owner (955) ב: numbered orders that are not cancelled, read-only (status, number, total, date)
  if coalesce(app.org_has_feature(v_org, 'orders'), false) then
    return query
      select 'order'::text, o.id, coalesce(o.confirmed_at, o.order_date::timestamp at time zone 'UTC'),
             jsonb_build_object('number', o.number_display, 'status', o.status, 'total_agorot', o.total_agorot,
                                'order_date', o.order_date)
        from public.orders o
       where o.organization_id = v_org
         and o.status in ('new', 'in_progress', 'partly_delivered', 'delivered')
         and o.customer_deleted_at is null
         and app.portal_in_scope(o.contact_id, o.deal_id, o.company_id, p_link.contact_id, p_link.company_id, v_deals)
         and app.order_link_usable(o);
  end if;

  -- accounting documents: active, of DOC-15's types, records live, not of the provider's history import, links not turned off
  if coalesce(app.org_has_feature(v_org, 'documents'), false) then
    return query
      select 'document'::text, d.id, d.doc_date::timestamp at time zone 'UTC',
             jsonb_build_object('type', d.doc_type, 'number', d.number, 'doc_date', d.doc_date, 'amount_agorot', d.amount_agorot)
        from public.accounting_documents d
       where d.organization_id = v_org
         and d.status = 'active'
         and d.imported_at is null
         and d.doc_type = any (app.document_link_types())
         and app.portal_in_scope(d.contact_id, d.deal_id, d.company_id, p_link.contact_id, p_link.company_id, v_deals)
         and app.document_link_record_live(d)
         and not app.portal_document_revoked(d.organization_id, d.id);
  end if;

  -- pending payment links: a free link of the customer contact, or one whose quote, order or document is the customer's
  if coalesce(app.org_has_feature(v_org, 'payments'), false) and coalesce(app.org_has_feature(v_org, 'payment_links'), false) then
    return query
      select 'payment_link'::text, l.id, l.created_at,
             jsonb_build_object('title', l.title, 'amount_agorot', l.amount_agorot, 'expires_on', l.expires_on, 'url', l.hosted_url)
        from public.payment_links l
       where l.organization_id = v_org
         and l.status = 'pending' and l.expires_at > now()
         and l.customer_deleted_at is null
         and l.hosted_url is not null and l.hosted_url ~ '^https://[^\s]+$' and char_length(l.hosted_url) <= 2000
         and (
           (l.contact_id is not null and l.quote_id is null and l.order_id is null and l.accounting_document_id is null
            and app.portal_in_scope(l.contact_id, null, null, p_link.contact_id, p_link.company_id, v_deals))
           or (l.quote_id is not null and exists (
                 select 1 from public.quotes q where q.organization_id = v_org and q.id = l.quote_id
                    and app.portal_in_scope(q.contact_id, q.deal_id, q.company_id, p_link.contact_id, p_link.company_id, v_deals)))
           or (l.order_id is not null and exists (
                 select 1 from public.orders o where o.organization_id = v_org and o.id = l.order_id
                    and app.portal_in_scope(o.contact_id, o.deal_id, o.company_id, p_link.contact_id, p_link.company_id, v_deals)))
           or (l.accounting_document_id is not null and exists (
                 select 1 from public.accounting_documents d where d.organization_id = v_org and d.id = l.accounting_document_id
                    and app.portal_in_scope(d.contact_id, d.deal_id, d.company_id, p_link.contact_id, p_link.company_id, v_deals))))
         and app.payment_link_source_open(v_org, l.quote_id, l.order_id, l.accounting_document_id, l.contact_id) is true;
  end if;
  -- owner (1012) ב: the business's projects of this customer that have a LIVE status link (PRJ-07's own rule,
  -- app.project_status_link_usable), with only the fields the status page shows; never an id, a person, a cost or a task title
  if coalesce(app.org_has_feature(v_org, 'projects'), false) then
    return query
      select 'project'::text, p.id, coalesce(p.customer_status_note_at, p.created_at),
             jsonb_build_object(
               'name', p.name,
               'stage', s.name,
               'stage_done', coalesce(s.kind = 'done', false),
               'tasks_total', (select count(*) filter (where t.status <> 'cancelled') from public.tasks t
                                where t.organization_id = v_org and t.project_id = p.id and t.deleted_at is null),
               'tasks_done', (select count(*) filter (where t.status = 'done') from public.tasks t
                               where t.organization_id = v_org and t.project_id = p.id and t.deleted_at is null),
               'start_date', to_char(p.start_date, 'YYYY-MM-DD'),
               'due_date', to_char(p.due_date, 'YYYY-MM-DD'),
               'completed_on', to_char((p.completed_at at time zone coalesce(o.timezone, 'Asia/Jerusalem'))::date, 'YYYY-MM-DD'),
               'note', p.customer_status_note,
               'note_on', to_char((p.customer_status_note_at at time zone coalesce(o.timezone, 'Asia/Jerusalem'))::date, 'YYYY-MM-DD'))
        from public.projects p
        join public.organizations o on o.id = p.organization_id
        join app.project_status_links l on l.organization_id = p.organization_id and l.project_id = p.id
        left join public.project_stages s on s.organization_id = p.organization_id and s.id = p.stage_id
       where p.organization_id = v_org
         and app.portal_in_scope(p.contact_id, p.deal_id, p.company_id, p_link.contact_id, p_link.company_id, v_deals)
         and app.project_status_link_usable(l);
  end if;
  -- owner (1027) א: the customer's support tickets, only what the customer sees: subject, status, when it was opened and
  -- closed, and when and on which channel a reply was given to the customer. Never the description, a reply's note (an
  -- internal record of what a person answered), the category, priority, owner, team, number or any id.
  if coalesce(app.org_has_feature(v_org, 'tickets'), false) then
    return query
      select 'ticket'::text, t.id, t.created_at,
             jsonb_build_object(
               'subject', t.subject,
               'status', t.status,
               'opened_on', to_char((t.created_at at time zone coalesce(o.timezone, 'Asia/Jerusalem'))::date, 'YYYY-MM-DD'),
               'closed_on', case when t.status in ('resolved', 'closed')
                                 then to_char((coalesce(t.closed_at, t.resolved_at) at time zone coalesce(o.timezone, 'Asia/Jerusalem'))::date, 'YYYY-MM-DD') end,
               'replies_count', (select count(*) from public.ticket_replies r
                                  where r.organization_id = t.organization_id and r.ticket_id = t.id),
               'replies', coalesce((select jsonb_agg(jsonb_build_object(
                                             'on', to_char((x.created_at at time zone coalesce(o.timezone, 'Asia/Jerusalem'))::date, 'YYYY-MM-DD'),
                                             'channel', x.channel) order by x.created_at desc, x.id)
                                      from (select r.created_at, r.channel, r.id from public.ticket_replies r
                                             where r.organization_id = t.organization_id and r.ticket_id = t.id
                                             order by r.created_at desc, r.id limit 20) x), '[]'::jsonb))
        from public.tickets t
        join public.organizations o on o.id = t.organization_id
       where t.organization_id = v_org
         and t.deleted_at is null
         -- review: narrowed first through the contact and company indexes; the portal's scope rule still decides
         and ((p_link.contact_id is not null and t.contact_id = p_link.contact_id)
              or (p_link.company_id is not null and t.company_id = p_link.company_id))
         and app.portal_in_scope(t.contact_id, null, t.company_id, p_link.contact_id, p_link.company_id, v_deals);
  end if;
end;
$$;
revoke all on function app.portal_items(app.portal_links) from public, anon, authenticated, service_role;

-- public.portal_public: 021934's body plus two keys
create or replace function public.portal_public(p_token text, p_ip_hash text default null) returns jsonb
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_link app.portal_links;
  v_org public.organizations;
  v_design public.quote_designs;
  v_customer text;
  v_built_with boolean;
  v_sections jsonb := '{}'::jsonb;
  v_kind text;
begin
  v_link := app.portal_take(p_token, p_ip_hash);
  if v_link.id is null then
    return jsonb_build_object('rate_limited', true);
  end if;

  select * into v_org from public.organizations o where o.id = v_link.organization_id;
  select * into v_design from public.quote_designs d where d.organization_id = v_link.organization_id;
  if v_link.contact_id is not null then
    select coalesce(nullif(btrim(c.billing_name), ''), c.full_name) into v_customer
      from public.contacts c where c.organization_id = v_link.organization_id and c.id = v_link.contact_id;
  else
    select coalesce(nullif(btrim(c.billing_name), ''), c.name) into v_customer
      from public.companies c where c.organization_id = v_link.organization_id and c.id = v_link.company_id;
  end if;

  -- each section: the newest 50 (an opaque ref on what opens through the portal), and how many more
  with ranked as (
    select t.kind, t.item_id, t.data,
           row_number() over (partition by t.kind order by t.sort_at desc, t.item_id) as n
      from app.portal_items(v_link) t
  ),
  grouped as (
    select r.kind,
           coalesce(jsonb_agg(case when r.kind in ('payment_link', 'project', 'ticket') then r.data
                                   -- owner (955) ב: an order opens only where the portal may make or reuse its one link
                                   when r.kind = 'order' and not app.portal_order_openable(v_link.organization_id, r.item_id,
                                          encode(sha256(convert_to(app.portal_item_token(p_token, 'order', r.item_id), 'UTF8')), 'hex'))
                                     then r.data
                                   else r.data || jsonb_build_object('ref', app.portal_item_ref(v_link.id, r.kind, r.item_id)) end
                              order by r.n) filter (where r.n <= 50), '[]'::jsonb) as items,
           count(*) filter (where r.n > 50) as more
      from ranked r
     group by r.kind
  )
  select coalesce(jsonb_object_agg(g.kind || 's', jsonb_build_object('items', g.items, 'more', g.more)), '{}'::jsonb)
    into v_sections
    from grouped g;
  foreach v_kind in array array['quotes', 'documents', 'payment_links', 'accepted_quotes', 'orders', 'projects', 'tickets'] loop
    if not (v_sections ? v_kind) then
      v_sections := v_sections || jsonb_build_object(v_kind, jsonb_build_object('items', '[]'::jsonb, 'more', 0));
    end if;
  end loop;

  begin
    v_built_with := coalesce(app.show_built_with(v_link.organization_id), true);
  exception when others then
    v_built_with := true;
  end;

  return jsonb_build_object(
    'business', jsonb_build_object('name', v_org.name),
    'brand', jsonb_build_object('logo', case when coalesce(v_design.show_logo, true) then v_org.logo_path end,
                                'color', coalesce(v_design.accent_color, v_org.brand_color)),
    'customer', jsonb_build_object('name', v_customer),
    'currency', 'ILS',
    'quotes', case when coalesce(app.org_has_feature(v_link.organization_id, 'quotes'), false) then v_sections -> 'quotes' end,
    'documents', case when coalesce(app.org_has_feature(v_link.organization_id, 'documents'), false) then v_sections -> 'documents' end,
    'payment_links', case when coalesce(app.org_has_feature(v_link.organization_id, 'payments'), false)
                               and coalesce(app.org_has_feature(v_link.organization_id, 'payment_links'), false)
                          then v_sections -> 'payment_links' end,
    'accepted_quotes', case when coalesce(app.org_has_feature(v_link.organization_id, 'quotes'), false) then v_sections -> 'accepted_quotes' end,
    'orders', case when coalesce(app.org_has_feature(v_link.organization_id, 'orders'), false) then v_sections -> 'orders' end,
    -- owner (1012) ב: the customer's projects with a live status link (read-only, no ref)
    'projects', case when coalesce(app.org_has_feature(v_link.organization_id, 'projects'), false) then v_sections -> 'projects' end,
    -- owner (1027) א: the customer's support tickets (read-only, no ref) and the balance (totals only)
    'tickets', case when coalesce(app.org_has_feature(v_link.organization_id, 'tickets'), false) then v_sections -> 'tickets' end,
    'balance', app.portal_balance(v_link),
    'built_with', v_built_with);
end;
$$;
revoke all on function public.portal_public(text, text) from public, anon, authenticated;
grant execute on function public.portal_public(text, text) to service_role;

notify pgrst, 'reload schema';
