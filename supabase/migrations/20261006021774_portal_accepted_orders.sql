-- =============================================================================
-- PTL-02 follow-up, owner's answer (955) ב (27 December 2026): the portal also lists, read-only, the customer's ACCEPTED quotes
-- and their orders ("הלקוח רוצה לראות מה אישר").
-- =============================================================================
-- Same scope rule (app.portal_in_scope), the same "no ids" and opaque refs, under the portal's key and each module's own key
-- (`quotes`, `orders`; without it the section is null):
-- * accepted_quotes: status accepted, the newest sent version of its chain (no newer non-draft version), the quote link rule
--   (app.quote_link_usable: public pages open, the key, the customer not erased) and not turned off by hand
--   (app.portal_quote_revoked): number, title, total with VAT as accepted, the day it was accepted (the customer's decision, in
--   the business zone; null for one accepted without a decision row). It opens through public.portal_open like an open quote,
--   with the SAME derived link (kind 'quote'), so quote_public shows its accepted view (021550's rule: full page with
--   accepted_on, no decision).
-- * orders: numbered and not cancelled (new, in_progress, partly_delivered, delivered), the customer not deleted, the order
--   link rule (app.order_link_usable): number, status, total with VAT, order date. An order has ONE link (app.order_links, a
--   single hash, one per order), so the portal opens it only where it can do so without touching anyone else's link
--   (app.portal_order_openable): the order has no link row yet, or its row holds this portal's derived hash, or a row the portal
--   itself made and that was ended with a portal link (no hash, made by nobody). An order whose link staff made (live or
--   turned off) is listed without a ref: the customer opens it from the link staff sent. Opening makes the row with the derived
--   hash (created_by null), noted in app.portal_item_links (kind 'order'), audited 'order_link' {link: created, via: portal};
--   the portal link's end clears that row's hash (app.portal_item_links_revoke). A link staff make later replaces it as before.
-- Review fixes (independent review of the lane): app.order_links keeps server-only revoked_at (set by public.order_link_revoke,
-- cleared by public.order_link_create) and made_by (staff | portal). A link staff turned off by hand is never made or brought
-- back by the portal; a link the portal made is READ-ONLY: public.order_public offers no decision (no fingerprint) and
-- public.order_public_decide answers 'closed' for it. No erasure path clears an order link (an erased customer's order answers
-- "not found" through app.order_link_usable's customer_deleted_at).
-- Redefined from 021708's bodies: app.portal_items, app.portal_item_links_revoke, public.portal_public, public.portal_open;
-- from 020625's: public.order_link_create, public.order_link_revoke; from 021674's: public.order_public (test 253's pin);
-- from 020650's: public.order_public_decide (021461's statement timeout set again after it).
-- app.portal_item_links.kind takes 'order' (constraint portal_item_links_kind_check, NOT VALID here, validated in 021775).
-- No destructive statement, no row removal, no escaped code point; every statement is safe to run twice.

-- review 1-2: an order link keeps whether staff turned it off by hand (revoked_at) and who made it (made_by staff | portal;
-- null = made before this file, read as staff's). Both server-only (schema app, no grants).
alter table app.order_links add column if not exists revoked_at timestamptz;
alter table app.order_links add column if not exists made_by text;
alter table app.order_links drop constraint if exists order_links_made_by_check;
alter table app.order_links add constraint order_links_made_by_check check (made_by is null or made_by in ('staff', 'portal')) not valid;

alter table app.portal_item_links
  drop constraint if exists portal_item_links_kind_check,
  add constraint portal_item_links_kind_check check (kind in ('quote', 'document', 'order')) not valid;

-- An order the portal may open: no link row, or (never while staff turned it off by hand) the row holds the portal's derived
-- hash, or a row a portal made before (no hash, made by nobody, marked 'portal', with a portal item link of the order)
create or replace function app.portal_order_openable(p_org uuid, p_order uuid, p_hash text) returns boolean
language sql stable security definer
set search_path = ''
as $$
  select not exists (select 1 from app.order_links l where l.order_id = p_order)
      or exists (select 1 from app.order_links l
                  where l.order_id = p_order and l.organization_id = p_org and l.revoked_at is null
                    and (l.token_hash = p_hash
                         -- a row with no hash and no maker is the portal's only when a portal made a link of it before
                         or (l.token_hash is null and l.created_by is null and l.made_by = 'portal'
                             and exists (select 1 from app.portal_item_links i where i.kind = 'order' and i.item_id = p_order))))
$$;
revoke all on function app.portal_order_openable(uuid, uuid, text) from public, anon, authenticated, service_role;

-- app.portal_items: 021708's body plus two sections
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
end;
$$;
revoke all on function app.portal_items(app.portal_links) from public, anon, authenticated, service_role;

-- app.portal_item_links_revoke: 021708's body plus orders
create or replace function app.portal_item_links_revoke(p_link uuid) returns void
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_hashes text[];
begin
  if p_link is null then
    return;
  end if;
  -- quotes: the quote's row first, then its tokens (the issuers' lock order)
  select coalesce(array_agg(i.token_hash), '{}'::text[]) into v_hashes
    from app.portal_item_links i where i.portal_link_id = p_link and i.kind = 'quote' and i.revoked_at is null;
  if cardinality(v_hashes) > 0 then
    perform 1 from app.quote_links l
     where l.quote_id in (select t.quote_id from app.quote_link_tokens t where t.token_hash = any (v_hashes))
     order by l.quote_id for update;
    update app.quote_link_tokens t set revoked_at = now() where t.token_hash = any (v_hashes) and t.revoked_at is null;
    update app.quote_links l
       set token_hash = (select t.token_hash from app.quote_link_tokens t
                          where t.organization_id = l.organization_id and t.quote_id = l.quote_id and t.revoked_at is null
                          order by t.seq desc limit 1)
     where l.quote_id in (select t.quote_id from app.quote_link_tokens t where t.token_hash = any (v_hashes));
  end if;
  -- documents
  select coalesce(array_agg(i.token_hash), '{}'::text[]) into v_hashes
    from app.portal_item_links i where i.portal_link_id = p_link and i.kind = 'document' and i.revoked_at is null;
  if cardinality(v_hashes) > 0 then
    perform 1 from app.document_links l
     where (l.organization_id, l.document_id) in (select t.organization_id, t.document_id from app.document_link_tokens t where t.token_hash = any (v_hashes))
     order by l.document_id for update;
    update app.document_link_tokens t set revoked_at = now() where t.token_hash = any (v_hashes) and t.revoked_at is null;
    update app.document_links l
       set token_hash = (select t.token_hash from app.document_link_tokens t
                          where t.organization_id = l.organization_id and t.document_id = l.document_id and t.revoked_at is null
                          order by t.seq desc limit 1)
     where (l.organization_id, l.document_id) in (select t.organization_id, t.document_id from app.document_link_tokens t where t.token_hash = any (v_hashes));
  end if;
  -- owner (955) ב: orders (one link per order: the order's own row loses the portal's hash, nothing else)
  select coalesce(array_agg(i.token_hash), '{}'::text[]) into v_hashes
    from app.portal_item_links i where i.portal_link_id = p_link and i.kind = 'order' and i.revoked_at is null;
  if cardinality(v_hashes) > 0 then
    update app.order_links l
       set token_hash = null, created_at = null, window_started_at = null, window_count = 0
     where l.token_hash = any (v_hashes);
  end if;
  update app.portal_item_links i set revoked_at = now() where i.portal_link_id = p_link and i.revoked_at is null;
end;
$$;
revoke all on function app.portal_item_links_revoke(uuid) from public, anon, authenticated, service_role;

-- public.portal_public: 021708's body plus two sections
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
           coalesce(jsonb_agg(case when r.kind = 'payment_link' then r.data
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
  foreach v_kind in array array['quotes', 'documents', 'payment_links', 'accepted_quotes', 'orders'] loop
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
    'built_with', v_built_with);
end;
$$;
revoke all on function public.portal_public(text, text) from public, anon, authenticated;
grant execute on function public.portal_public(text, text) to service_role;

-- public.portal_open: 021708's body plus accepted quotes and orders
create or replace function public.portal_open(p_token text, p_ref text, p_ip_hash text default null) returns jsonb
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_link app.portal_links;
  v_kind text;
  v_item uuid;
  v_token text;
  v_hash text;
  v_issued text;
  v_issued_hash text;
  v_revoked timestamptz;
  v_found boolean;
  v_live integer;
  v_oldest text;
  v_doc public.accounting_documents;
  v_order_link app.order_links;
  v_new boolean;
begin
  v_link := app.portal_take(p_token, p_ip_hash);
  if v_link.id is null then
    return jsonb_build_object('rate_limited', true);
  end if;
  if coalesce(p_ref, '') !~ '^[0-9a-f]{32}$' then
    return jsonb_build_object('gone', true);
  end if;

  -- the item among what the portal shows now (the newest 50 of each section, as the page)
  select x.kind, x.item_id into v_kind, v_item
    from (select t.kind, t.item_id, row_number() over (partition by t.kind order by t.sort_at desc, t.item_id) as n
            from app.portal_items(v_link) t where t.kind in ('quote', 'accepted_quote', 'document', 'order')) x
   where x.n <= 50 and app.portal_item_ref(v_link.id, x.kind, x.item_id) = p_ref
   limit 1;
  if v_item is null then
    return jsonb_build_object('gone', true);
  end if;

  -- owner (955) ב: an accepted quote opens through the same derived link as when it was on offer
  if v_kind = 'accepted_quote' then
    v_kind := 'quote';
  end if;

  v_token := app.portal_item_token(p_token, v_kind, v_item);
  v_hash := encode(sha256(convert_to(v_token, 'UTF8')), 'hex');

  if v_kind = 'quote' then
    -- the quote's row first (the issuer's lock order), made when the quote never had one, so a revoke by hand racing this open is
    -- judged under its lock
    insert into app.quote_links (quote_id, organization_id, token_hash) values (v_item, v_link.organization_id, null)
    on conflict (quote_id) do nothing;
    perform 1 from app.quote_links l where l.quote_id = v_item for update;
    if app.portal_quote_revoked(v_link.organization_id, v_item) then
      return jsonb_build_object('gone', true);
    end if;
    select t.revoked_at, true into v_revoked, v_found from app.quote_link_tokens t where t.token_hash = v_hash;
    if coalesce(v_found, false) then
      if v_revoked is not null then
        return jsonb_build_object('gone', true);
      end if;
      return jsonb_build_object('path', '/f/quote/' || v_token);
    end if;
    -- the portal never ends a link it did not make: at the cap, end the item's oldest live portal link, else make nothing
    select count(*) into v_live from app.quote_link_tokens t
     where t.organization_id = v_link.organization_id and t.quote_id = v_item and t.revoked_at is null;
    if v_live >= app.quote_link_max_live() then
      select t.token_hash into v_oldest from app.quote_link_tokens t
       where t.organization_id = v_link.organization_id and t.quote_id = v_item and t.revoked_at is null and t.made_by = 'portal'
       order by t.seq limit 1;
      if v_oldest is null then
        return jsonb_build_object('gone', true);
      end if;
      update app.quote_link_tokens t set revoked_at = now() where t.token_hash = v_oldest;
      update app.portal_item_links i set revoked_at = now() where i.token_hash = v_oldest and i.revoked_at is null;
    end if;
    -- one more live link of the quote, its hash then made the derived one
    v_issued := app.quote_link_token_issue(v_link.organization_id, v_item, null, 'portal', null);
    v_issued_hash := encode(sha256(convert_to(v_issued, 'UTF8')), 'hex');
    update app.quote_link_tokens t set token_hash = v_hash where t.token_hash = v_issued_hash;
    update app.quote_links l set token_hash = v_hash where l.quote_id = v_item and l.token_hash = v_issued_hash;
    insert into app.portal_item_links (portal_link_id, kind, item_id, token_hash)
    values (v_link.id, 'quote', v_item, v_hash)
    on conflict (portal_link_id, kind, item_id) do update set token_hash = excluded.token_hash, created_at = now(), revoked_at = null;
    insert into public.audit_log (organization_id, actor_id, action, entity_type, entity_id, changes)
    values (v_link.organization_id, null, 'quote_link', 'quotes', v_item, jsonb_build_object('link', 'created', 'via', 'portal'));
    return jsonb_build_object('path', '/f/quote/' || v_token);
  end if;

  -- owner (955) ב: an order has ONE link (app.order_links); the portal makes it only where nobody else did, and never
  -- replaces or brings back a link staff made or turned off
  if v_kind = 'order' then
    v_new := false;
    insert into app.order_links (order_id, organization_id, token_hash) values (v_item, v_link.organization_id, null)
    on conflict (order_id) do nothing
    returning true into v_new;
    select * into v_order_link from app.order_links l where l.order_id = v_item for update;
    -- review 1: a link staff turned off by hand stays off
    if v_order_link.revoked_at is not null then
      return jsonb_build_object('gone', true);
    end if;
    if v_order_link.token_hash = v_hash then
      return jsonb_build_object('path', '/f/order/' || v_token);
    end if;
    if v_order_link.token_hash is not null or v_order_link.created_by is not null
       or (not coalesce(v_new, false)
           and not (v_order_link.made_by = 'portal'
                    and exists (select 1 from app.portal_item_links i where i.kind = 'order' and i.item_id = v_item))) then
      return jsonb_build_object('gone', true);
    end if;
    -- review 2: marked as the portal's, so the order page offers no decision through it
    update app.order_links l
       set token_hash = v_hash, created_at = now(), window_started_at = null, window_count = 0,
           decide_window_started_at = null, decide_count = 0, made_by = 'portal'
     where l.order_id = v_item;
    insert into app.portal_item_links (portal_link_id, kind, item_id, token_hash)
    values (v_link.id, 'order', v_item, v_hash)
    on conflict (portal_link_id, kind, item_id) do update set token_hash = excluded.token_hash, created_at = now(), revoked_at = null;
    insert into public.audit_log (organization_id, actor_id, action, entity_type, entity_id, changes)
    values (v_link.organization_id, null, 'order_link', 'orders', v_item, jsonb_build_object('link', 'created', 'via', 'portal'));
    return jsonb_build_object('path', '/f/order/' || v_token);
  end if;

  -- a document
  select * into v_doc from public.accounting_documents d where d.organization_id = v_link.organization_id and d.id = v_item;
  -- the document's row first (the issuer's lock order), made when the document never had one
  insert into app.document_links (organization_id, document_id, token_hash) values (v_link.organization_id, v_item, null)
  on conflict (organization_id, document_id) do nothing;
  perform 1 from app.document_links l where l.organization_id = v_link.organization_id and l.document_id = v_item for update;
  if app.portal_document_revoked(v_link.organization_id, v_item) then
    return jsonb_build_object('gone', true);
  end if;
  select t.revoked_at, true into v_revoked, v_found from app.document_link_tokens t where t.token_hash = v_hash;
  if coalesce(v_found, false) then
    if v_revoked is not null then
      return jsonb_build_object('gone', true);
    end if;
    return jsonb_build_object('path', '/f/doc/' || v_token);
  end if;
  select count(*) into v_live from app.document_link_tokens t
   where t.organization_id = v_link.organization_id and t.document_id = v_item and t.revoked_at is null;
  if v_live >= app.document_link_max_live() then
    select t.token_hash into v_oldest from app.document_link_tokens t
     where t.organization_id = v_link.organization_id and t.document_id = v_item and t.revoked_at is null and t.made_by = 'portal'
     order by t.seq limit 1;
    if v_oldest is null then
      return jsonb_build_object('gone', true);
    end if;
    update app.document_link_tokens t set revoked_at = now() where t.token_hash = v_oldest;
    update app.portal_item_links i set revoked_at = now() where i.token_hash = v_oldest and i.revoked_at is null;
  end if;
  v_issued := app.document_link_token_issue(v_link.organization_id, v_item, null, 'portal', null);
  v_issued_hash := encode(sha256(convert_to(v_issued, 'UTF8')), 'hex');
  update app.document_link_tokens t set token_hash = v_hash where t.token_hash = v_issued_hash;
  update app.document_links l set token_hash = v_hash
   where l.organization_id = v_link.organization_id and l.document_id = v_item and l.token_hash = v_issued_hash;
  insert into app.portal_item_links (portal_link_id, kind, item_id, token_hash)
  values (v_link.id, 'document', v_item, v_hash)
  on conflict (portal_link_id, kind, item_id) do update set token_hash = excluded.token_hash, created_at = now(), revoked_at = null;
  insert into public.audit_log (organization_id, actor_id, action, entity_type, entity_id, changes)
  values (v_link.organization_id, null, 'document_link', 'accounting_documents', v_item,
          jsonb_build_object('link', 'created', 'via', 'portal', 'contact_id', v_doc.contact_id, 'deal_id', v_doc.deal_id,
                             'company_id', v_doc.company_id));
  return jsonb_build_object('path', '/f/doc/' || v_token);
end;
$$;
revoke all on function public.portal_open(text, text, text) from public, anon, authenticated;
grant execute on function public.portal_open(text, text, text) to service_role;

-- public.order_link_create: 020625's body; a person's new link clears the hand revoke and is staff's own
create or replace function public.order_link_create(p_org uuid, p_order uuid) returns text
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_order public.orders;
  v_token text;
begin
  v_order := app.order_link_order(p_org, p_order);
  if v_order.status = 'draft' then
    raise exception 'only a numbered order has a link' using errcode = 'P0001', hint = 'order_link:draft';
  end if;
  if v_order.status = 'cancelled' then
    raise exception 'the order was cancelled' using errcode = 'P0001', hint = 'order_link:cancelled';
  end if;
  if v_order.customer_deleted_at is not null then
    raise exception 'the customer of the order was deleted' using errcode = 'P0001', hint = 'order_link:customer_deleted';
  end if;

  -- 48 random bytes from three UUIDs, base64url: 64 characters
  v_token := translate(
    encode(decode(replace(gen_random_uuid()::text || gen_random_uuid()::text || gen_random_uuid()::text, '-', ''), 'hex'), 'base64'),
    E'+/=\n', '-_');

  insert into app.order_links as l (order_id, organization_id, token_hash, created_by, created_at, window_started_at, window_count)
  values (p_order, p_org, encode(sha256(convert_to(v_token, 'UTF8')), 'hex'), auth.uid(), now(), null, 0)
  on conflict (order_id) do update
    set token_hash = excluded.token_hash,
        created_by = excluded.created_by,
        created_at = excluded.created_at,
        window_started_at = null,
        window_count = 0,
        decide_window_started_at = null,
        decide_count = 0,
        -- review 1-2: a person's new link turns the order's links on again and is staff's own
        revoked_at = null,
        made_by = 'staff';

  insert into public.audit_log (organization_id, actor_id, action, entity_type, entity_id, changes)
  values (p_org, auth.uid(), 'order_link', 'orders', p_order, jsonb_build_object('link', 'created'));
  return v_token;
end;
$$;
revoke all on function public.order_link_create(uuid, uuid) from public, anon;
grant execute on function public.order_link_create(uuid, uuid) to authenticated;

-- public.order_link_revoke: 020625's body; the revoke sticks (revoked_at), also on a row with no live hash
create or replace function public.order_link_revoke(p_org uuid, p_order uuid) returns boolean
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_count integer;
begin
  perform app.order_link_order(p_org, p_order);
  select count(*) into v_count from app.order_links l
   where l.organization_id = p_org and l.order_id = p_order and l.token_hash is not null;
  -- review 1: turned off by hand, which sticks: the customer portal never makes or brings back a link of this order until a
  -- person makes a new one (public.order_link_create clears the mark)
  update app.order_links l
     set token_hash = null, created_at = null, window_started_at = null, window_count = 0, revoked_at = now()
   where l.organization_id = p_org and l.order_id = p_order;
  if v_count > 0 then
    insert into public.audit_log (organization_id, actor_id, action, entity_type, entity_id, changes)
    values (p_org, auth.uid(), 'order_link', 'orders', p_order, jsonb_build_object('link', 'revoked'));
  end if;
  return v_count > 0;
end;
$$;
revoke all on function public.order_link_revoke(uuid, uuid) from public, anon;
grant execute on function public.order_link_revoke(uuid, uuid) to authenticated;

-- public.order_public: 021674's body; no decision through a link the portal made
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
    -- owner (955) ב: a link the customer portal made is read-only: no decision is offered through it
    'fingerprint', case when v_order.status = 'new' and v_decision.id is null and v_link.made_by is distinct from 'portal'
                        then app.order_fingerprint(v_order) end,
    -- LNK-06 (owner (417) א): the provider's page of the newest pending link someone in the business made for this order
    'pay_url', app.payment_link_pay_url(v_order.organization_id, null, v_order.id, null),
    -- ORD-05 PDF (owner's answer (1) ב): the customer may download the order's stored PDF
    'pdf', exists (select 1 from public.files f
                    where f.organization_id = v_order.organization_id and f.order_id = v_order.id
                      and f.unconfirmed_since is null and f.sha256 is not null));
end;
$function$;

-- public.order_public_decide: 020650's body; refused through a link the portal made
create or replace function public.order_public_decide(
  p_token text, p_decision text, p_fingerprint text,
  p_signer_name text default null, p_id_number text default null,
  p_signature_kind text default null, p_signature_image text default null,
  p_wording_version text default null, p_agreed boolean default false,
  p_decline_reason text default null, p_ip text default null, p_user_agent text default null)
returns jsonb
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_link app.order_links;
  v_order public.orders;
  v_views integer;
  v_tries integer;
  v_name text := nullif(btrim(coalesce(p_signer_name, '')), '');
  v_id text := nullif(regexp_replace(coalesce(p_id_number, ''), '[^0-9]', '', 'g'), '');
  v_reason text := nullif(btrim(coalesce(p_decline_reason, '')), '');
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

  -- counted first, in the link's view window and in a window of its own (10 tries in 10 minutes)
  update app.order_links l
     set window_started_at = case when l.window_started_at > now() - interval '10 minutes' then l.window_started_at else now() end,
         window_count = case when l.window_started_at > now() - interval '10 minutes' then l.window_count + 1 else 1 end,
         decide_window_started_at = case when l.decide_window_started_at > now() - interval '10 minutes' then l.decide_window_started_at else now() end,
         decide_count = case when l.decide_window_started_at > now() - interval '10 minutes' then l.decide_count + 1 else 1 end
   where l.order_id = v_link.order_id
  returning l.window_count, l.decide_count into v_views, v_tries;
  if v_views > 120 or v_tries > 10 then
    return jsonb_build_object('status', 'rate_limited');
  end if;

  -- owner (955) ב: a link the customer portal made is read-only (order_public offers no decision through it)
  if v_link.made_by = 'portal' then
    return jsonb_build_object('status', 'closed');
  end if;

  -- locked against a second answer, and against a change of the order, in parallel
  select * into v_order from public.orders o where o.organization_id = v_order.organization_id and o.id = v_order.id for update;
  if exists (select 1 from public.order_decisions d where d.organization_id = v_order.organization_id and d.order_id = v_order.id) then
    return jsonb_build_object('status', 'already_decided');
  end if;
  if v_order.status <> 'new' then
    return jsonb_build_object('status', 'closed');
  end if;
  if p_fingerprint is distinct from app.order_fingerprint(v_order) then
    return jsonb_build_object('status', 'changed');
  end if;

  if p_decision = 'accepted' then
    if not coalesce(p_agreed, false) or v_name is null or char_length(v_name) not between 2 and 120
       or coalesce(p_wording_version, '') !~ '^[a-z0-9-]{1,40}$'
       or p_signature_kind not in ('drawn', 'typed')
       or (p_signature_kind = 'drawn' and (p_signature_image is null or char_length(p_signature_image) > 300000
                                           or p_signature_image !~ '^data:image/png;base64,[A-Za-z0-9+/]+=*$'))
       or (v_id is not null and not app.valid_israeli_id(v_id)) then
      return jsonb_build_object('status', 'invalid');
    end if;
    insert into public.order_decisions (organization_id, order_id, decision, signer_name, signer_id_number, signature_kind,
                                        signature_image, wording_version, content_sha256, ip, user_agent)
    values (v_order.organization_id, v_order.id, 'accepted', v_name, v_id, p_signature_kind,
            case when p_signature_kind = 'drawn' then p_signature_image end, p_wording_version, p_fingerprint,
            left(nullif(btrim(coalesce(p_ip, '')), ''), 64), left(nullif(btrim(coalesce(p_user_agent, '')), ''), 500));
  elsif p_decision = 'rejected' then
    if (v_reason is not null and char_length(v_reason) > 1000) or (v_name is not null and char_length(v_name) not between 2 and 120) then
      return jsonb_build_object('status', 'invalid');
    end if;
    insert into public.order_decisions (organization_id, order_id, decision, signer_name, content_sha256, ip, user_agent, decline_reason)
    values (v_order.organization_id, v_order.id, 'rejected', v_name, p_fingerprint,
            left(nullif(btrim(coalesce(p_ip, '')), ''), 64), left(nullif(btrim(coalesce(p_user_agent, '')), ''), 500), v_reason);
  else
    return jsonb_build_object('status', 'invalid');
  end if;

  -- ORD-05b (owner, 20 October 2026): one entry on the timeline of the order's deal and contact (else its company), a
  -- system entry with no author (activities_zz_order_answer_author), never "last contact", that no person writes or changes
  -- (app.activities_order_answer_guard). A decline carries its reason, which a privacy erasure removes.
  if num_nonnulls(v_order.deal_id, v_order.contact_id, v_order.company_id) > 0 then
    insert into public.activities (organization_id, type, deal_id, contact_id, company_id, body, metadata)
    values (v_order.organization_id, 'system', v_order.deal_id, v_order.contact_id,
            case when v_order.deal_id is null and v_order.contact_id is null then v_order.company_id end,
            case when p_decision = 'accepted' then 'הלקוח אישר בקישור את ההזמנה' else 'הלקוח דחה בקישור את ההזמנה' end
              || coalesce(' ' || v_order.number_display, '')
              || case when p_decision = 'rejected' and v_reason is not null then ' · סיבה: ' || v_reason else '' end,
            jsonb_build_object('kind', 'order_answer_' || p_decision, 'order_id', v_order.id, 'number', v_order.number_display));
  end if;

  -- the order's active owner (not a viewer), else the active owners and admins: the number, and a decline's reason (ORD-05b);
  -- no amounts
  insert into public.notifications (organization_id, user_id, type, title, body, entity_type, entity_id)
  select v_order.organization_id, r.user_id, 'system',
         case when p_decision = 'accepted' then 'הלקוח אישר את ההזמנה בקישור' else 'הלקוח דחה את ההזמנה בקישור' end,
         nullif(concat_ws(' · ',
                          case when v_order.number_display is not null then 'הזמנה ' || v_order.number_display end,
                          case when p_decision = 'rejected' and v_reason is not null then 'סיבה: ' || v_reason end), ''),
         'order', v_order.id
    from (select m.user_id from public.memberships m
           where m.organization_id = v_order.organization_id and m.user_id = v_order.owner_id
             and m.status = 'active' and m.role <> 'viewer'
          union
          select m.user_id from public.memberships m
           where m.organization_id = v_order.organization_id and m.status = 'active' and m.role in ('owner', 'admin')
             and not exists (select 1 from public.memberships o
                              where o.organization_id = v_order.organization_id and o.user_id = v_order.owner_id
                                and o.status = 'active' and o.role <> 'viewer')) r;
  return jsonb_build_object('status', p_decision);
end;
$$;
revoke all on function public.order_public_decide(text, text, text, text, text, text, text, text, boolean, text, text, text) from public, anon, authenticated;
grant execute on function public.order_public_decide(text, text, text, text, text, text, text, text, boolean, text, text, text) to service_role;
-- 021461 (owner (660) א): the answer's own statement timeout, set again after the redefinition
alter function public.order_public_decide(text, text, text, text, text, text, text, text, boolean, text, text, text)
  set statement_timeout = '60s';
