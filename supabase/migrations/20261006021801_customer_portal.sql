-- =============================================================================
-- PTL-02..PTL-04: the customer portal (owner, 26 December 2026, answer (904) ב; CLAUDE.md hard rule 5's approved pattern for
-- public secret-link pages). ONE secret-link page per customer (a contact, or a company) that gathers what the business sent
-- that customer and is still waiting for them: open quotes, accounting documents, documents waiting for a signature and pending
-- payment links. No sign-in, no portal users, no one-time codes (PTL-01 / PTL-05 are not in this wave).
-- =============================================================================
-- * Plan key `customer_portal`: a NEW key, off in every plan and in app.plan_key_defaults() until the owner assigns it; not in
--   public.plans_public (the landing page's closed list is unchanged).
-- * app.portal_links: one link per customer (no API access, no grants). Only the SHA-256 of the token is kept; the link is shown
--   once when it is made; a new link replaces the old one; turning it off clears the hash. The row goes with its contact or
--   company (cascade), so a purge or a merge's duplicate takes it along.
-- * Staff: public.portal_link_create / _revoke / _status (security definer) for owners and admins (app.is_admin, so never a
--   support session) of the business, for a customer they read (app.portal_customer_readable: app.user_can_read_record on the
--   record's owner and team). Create needs a writable business and the key; revoke and status need neither (turning off only
--   lessens access). Audited as action 'portal_link' on the contact or company, {"link": "created" | "revoked"}: never the
--   token or its hash.
-- * The one rule for a link (app.portal_link_usable): not found (P0002) for an unknown or revoked token, a business whose
--   public pages are closed (app.org_public_pages_open), a business without the key, and a customer in the recycle bin or gone.
-- * The customer's scope (app.portal_in_scope): an item that names a contact belongs to the customer only through that
--   contact (the link's contact, or a live contact of the link's company); one that names no contact through its deal (a live
--   deal of the link's contact or company); one that names neither through the link's company. So a company's portal shows its
--   contacts' items, and nothing names another customer.
-- * public.portal_public(token, ip_hash): service_role only. 120 views per link and, with the server's keyed IP hash (FXS-11,
--   scope "portal"), 60 per sender in 10 minutes (app.portal_link_view_counts, 1,024 reused buckets per link, no hash kept),
--   counted right after the token is looked up and judged usable, before any of the page's data is read. It answers the
--   business's display name, logo, colour and built-with line, the customer's name as documents name it (CON-08), and, each
--   section only while the business holds that section's plan key (else null):
--     quotes: sent or viewed, still on offer (app.quote_offer_open, app.quote_link_usable) and not replaced by a newer sent
--       version: number, title, total with VAT, validity date;
--     documents: active documents of DOC-15's types (app.document_link_types) whose records are live
--       (app.document_link_record_live): type, number, date, amount;
--     signatures: sent or viewed, not expired, not erased, whose record is live (app.signature_link_usable): title, sent date,
--       last day;
--     payment links: pending, before their last moment, with an https page of the provider, whose source is still open
--       (app.payment_link_source_open): title, amount, last day and the provider's page address.
--   At most 50 of each section (newest first) and `more` counts the rest. No ids. A quote, document or signature carries an
--   opaque `ref` (the first 32 hex of a SHA-256 of the link's row, the kind and the item), usable only through this portal.
-- * public.portal_open(token, ref, ip_hash): service_role only; the same lookup, rule and counters (an open counts as a view).
--   It finds the item by its ref among what the portal shows now and answers the item page's path: /f/quote/<t>, /f/doc/<t> or
--   /f/sign/<t>, else {gone: true}. The item's token is DERIVED from the portal's token (base64url of the first 48 bytes of
--   SHA-512 over the kind, the item and the portal token): the same portal link always opens the same item link, so no plain
--   token is stored and the portal adds at most one link per item. Only its SHA-256 is kept, in the item's own link tables:
--     quote: one more live link of app.quote_link_tokens (made_by 'portal', through app.quote_link_token_issue, so the cap of 10
--       live links holds; the issued hash is then replaced by the derived one);
--     document: one more live link of app.document_link_tokens (made_by 'portal', through app.document_link_token_issue);
--     signature: a document has ONE link (SGN-02), so the derived token REPLACES the document's link when it differs (lead's
--       choice; owner question). Its counters are kept, never reset.
--   A derived link that was revoked since (by hand, by the cap, by an erasure) is never revived: the answer is {gone: true}.
--   Every link the portal made is noted in app.portal_item_links (ids and the hash only) and revoked with the portal link (a new
--   portal link or turning it off). Audited on the item like the item's own link actions, with "via": "portal".
-- No destructive statement, no row removal, no escaped code point; every statement is safe to run twice.

-- ----------------------------------------------------------------------------
-- The plan key: off everywhere (owner (904) ב: the owner assigns it later)
-- ----------------------------------------------------------------------------
with delta as (
  select e.key, e.value as v
    from jsonb_each($delta$
{
  "personal": { "limits": {}, "features": { "customer_portal": false } },
  "basic": { "limits": {}, "features": { "customer_portal": false } },
  "pro": { "limits": {}, "features": { "customer_portal": false } },
  "business": { "limits": {}, "features": { "customer_portal": false } }
}
$delta$::jsonb) e
)
update public.plans p
   set limits = p.limits || (d.v -> 'limits'),
       features = p.features || (d.v -> 'features')
  from delta d
 where p.key = d.key
   and (p.limits, p.features) is distinct from (p.limits || (d.v -> 'limits'), p.features || (d.v -> 'features'));

-- Any other plan (the hidden free plan, a plan added in the admin panel) gets the key off; a plan's own value is kept.
update public.plans p
   set features = jsonb_build_object('customer_portal', false) || coalesce(p.features, '{}'::jsonb)
 where not (coalesce(p.features, '{}'::jsonb) ? 'customer_portal');

-- app.plan_key_defaults: 021675's body plus "customer_portal": false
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
    "order_delivery": false,
    "commissions": false,
    "customer_portal": false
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
-- The portal's own links that open an item: 'portal' beside the item tables' other makers (added not valid here, validated in
-- the next migration file, so this file never scans the token tables under the constraint's lock)
-- ----------------------------------------------------------------------------
alter table app.quote_link_tokens drop constraint if exists quote_link_tokens_made_by_check;
do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'quote_link_tokens_made_by_known' and conrelid = 'app.quote_link_tokens'::regclass) then
    alter table app.quote_link_tokens add constraint quote_link_tokens_made_by_known
      check (made_by in ('screen', 'message', 'reminder', 'migrated', 'portal')) not valid;
  end if;
end;
$$;
alter table app.document_link_tokens drop constraint if exists document_link_tokens_made_by_check;
do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'document_link_tokens_made_by_known' and conrelid = 'app.document_link_tokens'::regclass) then
    alter table app.document_link_tokens add constraint document_link_tokens_made_by_known
      check (made_by in ('screen', 'message', 'migrated', 'portal')) not valid;
  end if;
end;
$$;

-- ----------------------------------------------------------------------------
-- Tables (schema app: no API access, RLS on, no grants)
-- ----------------------------------------------------------------------------
create table if not exists app.portal_links (
  id                 uuid primary key default gen_random_uuid(),
  organization_id    uuid not null,
  contact_id         uuid,
  company_id         uuid,
  -- hex SHA-256 of the token; null = turned off
  token_hash         text unique,
  created_by         uuid,
  created_at         timestamptz,
  window_started_at  timestamptz,
  window_count       integer not null default 0,
  constraint portal_links_one check ((contact_id is null) <> (company_id is null)),
  constraint portal_links_contact_once unique (organization_id, contact_id),
  constraint portal_links_company_once unique (organization_id, company_id),
  constraint portal_links_contact_fk foreign key (organization_id, contact_id)
    references public.contacts (organization_id, id) on delete cascade,
  constraint portal_links_company_fk foreign key (organization_id, company_id)
    references public.companies (organization_id, id) on delete cascade
);
alter table app.portal_links enable row level security;
revoke all on app.portal_links from public, anon, authenticated, service_role;

-- Views per sender: 1,024 reused buckets per link (the scoped keyed IP hash picks one), each counting its 10-minute window
create table if not exists app.portal_link_view_counts (
  link_id       uuid not null references app.portal_links (id) on delete cascade,
  bucket        integer not null check (bucket between 0 and 1023),
  window_start  timestamptz not null,
  views         integer not null,
  primary key (link_id, bucket)
);
alter table app.portal_link_view_counts enable row level security;
revoke all on app.portal_link_view_counts from public, anon, authenticated, service_role;

-- The item links a portal link made (so they end with it). Ids and the hash only; never removed, marked when revoked.
create table if not exists app.portal_item_links (
  portal_link_id  uuid not null references app.portal_links (id) on delete cascade,
  kind            text not null check (kind in ('quote', 'document', 'signature')),
  item_id         uuid not null,
  token_hash      text not null,
  created_at      timestamptz not null default now(),
  revoked_at      timestamptz,
  primary key (portal_link_id, kind, item_id)
);
alter table app.portal_item_links enable row level security;
revoke all on app.portal_item_links from public, anon, authenticated, service_role;

-- ----------------------------------------------------------------------------
-- Rules
-- ----------------------------------------------------------------------------
-- The sender, scoped to one link: nothing matches across links or businesses
create or replace function app.portal_link_sender(p_link uuid, p_hash text) returns text
language sql immutable
set search_path = ''
as $$
  select case when p_hash is null or p_link is null then null
              else encode(sha256(convert_to('portal:' || p_link::text || ':' || p_hash, 'UTF8')), 'hex') end
$$;
revoke all on function app.portal_link_sender(uuid, text) from public, anon, authenticated, service_role;

-- The customer is live: a contact or a company of the business, not in the recycle bin
create or replace function app.portal_customer_live(p_org uuid, p_contact uuid, p_company uuid) returns boolean
language sql stable security definer
set search_path = ''
as $$
  select case
    when p_contact is not null and p_company is null then exists (
      select 1 from public.contacts c where c.organization_id = p_org and c.id = p_contact and c.deleted_at is null)
    when p_company is not null and p_contact is null then exists (
      select 1 from public.companies c where c.organization_id = p_org and c.id = p_company and c.deleted_at is null)
    else false end
$$;
revoke all on function app.portal_customer_live(uuid, uuid, uuid) from public, anon, authenticated, service_role;

-- The one rule for a link: anything else answers "not found"
create or replace function app.portal_link_usable(p_link app.portal_links) returns boolean
language sql stable security definer
set search_path = ''
as $$
  select p_link.id is not null
     and p_link.token_hash is not null
     and coalesce(app.org_public_pages_open(p_link.organization_id), false)
     and coalesce(app.org_has_feature(p_link.organization_id, 'customer_portal'), false)
     and app.portal_customer_live(p_link.organization_id, p_link.contact_id, p_link.company_id)
$$;
revoke all on function app.portal_link_usable(app.portal_links) from public, anon, authenticated, service_role;

-- The caller reads the customer (in the recycle bin too, so a binned customer's link can still be seen and turned off), by
-- app.user_can_read_record (the rule of app.can_read_record for a named user; keep in step) on the record's owner and team
create or replace function app.portal_customer_readable(p_org uuid, p_contact uuid, p_company uuid) returns boolean
language sql stable security definer
set search_path = ''
as $$
  select case
    when p_contact is not null and p_company is null then exists (
      select 1 from public.contacts c
       where c.organization_id = p_org and c.id = p_contact
         and app.user_can_read_record(p_org, auth.uid(), c.owner_id, c.team_id))
    when p_company is not null and p_contact is null then exists (
      select 1 from public.companies c
       where c.organization_id = p_org and c.id = p_company
         and app.user_can_read_record(p_org, auth.uid(), c.owner_id, c.team_id))
    else false end
$$;
revoke all on function app.portal_customer_readable(uuid, uuid, uuid) from public, anon, authenticated, service_role;

-- Who may manage a customer's portal link: owners and admins (the portal shows everything the business sent the customer),
-- for one customer they read; anything else answers 42501, so an outsider learns nothing
create or replace function app.portal_link_check(p_org uuid, p_contact uuid, p_company uuid) returns void
language plpgsql stable security definer
set search_path = ''
as $$
begin
  if (p_contact is null) = (p_company is null) then
    raise exception 'name a contact or a company' using errcode = '22023';
  end if;
  if not coalesce(app.is_admin(p_org), false) then
    raise exception 'not permitted' using errcode = '42501';
  end if;
  if not app.portal_customer_readable(p_org, p_contact, p_company) then
    raise exception 'not permitted' using errcode = '42501';
  end if;
end;
$$;
revoke all on function app.portal_link_check(uuid, uuid, uuid) from public, anon, authenticated, service_role;

-- An item is the customer's: through its contact when it names one, else through its deal, else through its company
create or replace function app.portal_in_scope(p_contact uuid, p_deal uuid, p_company uuid,
                                               p_contacts uuid[], p_deals uuid[], p_customer_company uuid) returns boolean
language sql immutable
set search_path = ''
as $$
  select case
    when p_contact is not null then p_contact = any (p_contacts)
    when p_deal is not null then p_deal = any (p_deals)
    when p_company is not null then p_customer_company is not null and p_company = p_customer_company
    else false end
$$;
revoke all on function app.portal_in_scope(uuid, uuid, uuid, uuid[], uuid[], uuid) from public, anon, authenticated, service_role;

-- The opaque reference of an item on this portal link (never an id; meaningless anywhere else)
create or replace function app.portal_item_ref(p_link uuid, p_kind text, p_item uuid) returns text
language sql immutable
set search_path = ''
as $$
  select left(encode(sha256(convert_to('portal-item:' || p_link::text || ':' || p_kind || ':' || p_item::text, 'UTF8')), 'hex'), 32)
$$;
revoke all on function app.portal_item_ref(uuid, text, uuid) from public, anon, authenticated, service_role;

-- The item's link token, derived from the portal's token: 48 bytes of SHA-512, base64url, 64 characters (the item pages' shape)
create or replace function app.portal_item_token(p_portal_token text, p_kind text, p_item uuid) returns text
language sql immutable
set search_path = ''
as $$
  select translate(
    encode(substring(sha512(convert_to('portal-item-token:' || p_kind || ':' || p_item::text || ':' || p_portal_token, 'UTF8')) from 1 for 48), 'base64'),
    E'+/=\n', '-_')
$$;
revoke all on function app.portal_item_token(text, text, uuid) from public, anon, authenticated, service_role;

-- Everything the portal shows now, ids included (callers strip them): kind, item, the order key and the public fields
create or replace function app.portal_items(p_link app.portal_links)
returns table (kind text, item_id uuid, sort_at timestamptz, data jsonb)
language plpgsql stable security definer
set search_path = ''
as $$
declare
  v_org uuid := p_link.organization_id;
  v_contacts uuid[];
  v_deals uuid[];
begin
  if p_link.contact_id is not null then
    v_contacts := array[p_link.contact_id];
  else
    select coalesce(array_agg(c.id), '{}'::uuid[]) into v_contacts
      from public.contacts c
     where c.organization_id = v_org and c.company_id = p_link.company_id and c.deleted_at is null;
  end if;
  select coalesce(array_agg(d.id), '{}'::uuid[]) into v_deals
    from public.deals d
   where d.organization_id = v_org and d.deleted_at is null
     and (d.contact_id = any (v_contacts) or (p_link.company_id is not null and d.company_id = p_link.company_id));

  -- quotes: on offer, the newest sent version of their chain
  if coalesce(app.org_has_feature(v_org, 'quotes'), false) then
    return query
      select 'quote'::text, q.id, coalesce(q.sent_at, q.created_at),
             jsonb_build_object('number', q.number_display, 'title', q.title, 'total_agorot', q.total_agorot,
                                'valid_until', q.valid_until)
        from public.quotes q
       where q.organization_id = v_org
         and q.status in ('sent', 'viewed')
         and app.portal_in_scope(q.contact_id, q.deal_id, q.company_id, v_contacts, v_deals, p_link.company_id)
         and app.quote_link_usable(q)
         and app.quote_offer_open(q)
         and not exists (select 1 from public.quotes n
                          where n.organization_id = q.organization_id and n.previous_id = q.id and n.status <> 'draft');
  end if;

  -- accounting documents: active, of DOC-15's types, records live
  if coalesce(app.org_has_feature(v_org, 'documents'), false) then
    return query
      select 'document'::text, d.id, d.doc_date::timestamp at time zone 'UTC',
             jsonb_build_object('type', d.doc_type, 'number', d.number, 'doc_date', d.doc_date, 'amount_agorot', d.amount_agorot)
        from public.accounting_documents d
       where d.organization_id = v_org
         and d.status = 'active'
         and d.doc_type = any (app.document_link_types())
         and app.portal_in_scope(d.contact_id, d.deal_id, d.company_id, v_contacts, v_deals, p_link.company_id)
         and app.document_link_record_live(d);
  end if;

  -- documents waiting for a signature
  if coalesce(app.org_has_feature(v_org, 'signatures'), false) then
    return query
      select 'signature'::text, s.id, coalesce(s.sent_at, s.created_at),
             jsonb_build_object('title', s.title, 'sent_at', s.sent_at, 'expires_at', s.expires_at)
        from public.signature_documents s
       where s.organization_id = v_org
         and s.status in ('sent', 'viewed')
         and s.expired_at is null
         and (s.expires_at is null or s.expires_at > now())
         and s.erased_at is null
         and s.customer_deleted_at is null
         and s.lead_id is null
         and app.portal_in_scope(s.contact_id, s.deal_id, s.company_id, v_contacts, v_deals, p_link.company_id)
         and app.signature_link_usable(s);
  end if;

  -- pending payment links: a free link of one of the customer's contacts, or one whose quote, order or document is theirs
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
            and l.contact_id = any (v_contacts))
           or (l.quote_id is not null and exists (
                 select 1 from public.quotes q where q.organization_id = v_org and q.id = l.quote_id
                    and app.portal_in_scope(q.contact_id, q.deal_id, q.company_id, v_contacts, v_deals, p_link.company_id)))
           or (l.order_id is not null and exists (
                 select 1 from public.orders o where o.organization_id = v_org and o.id = l.order_id
                    and app.portal_in_scope(o.contact_id, o.deal_id, o.company_id, v_contacts, v_deals, p_link.company_id)))
           or (l.accounting_document_id is not null and exists (
                 select 1 from public.accounting_documents d where d.organization_id = v_org and d.id = l.accounting_document_id
                    and app.portal_in_scope(d.contact_id, d.deal_id, d.company_id, v_contacts, v_deals, p_link.company_id))))
         and app.payment_link_source_open(v_org, l.quote_id, l.order_id, l.accounting_document_id, l.contact_id) is true;
  end if;
end;
$$;
revoke all on function app.portal_items(app.portal_links) from public, anon, authenticated, service_role;

-- The portal link behind a token, judged usable and counted (120 per link, 60 per sender in 10 minutes); P0002 otherwise.
-- Answers the row, or a row with a null id when the visitor is over a limit.
create or replace function app.portal_take(p_token text, p_ip_hash text) returns app.portal_links
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_link app.portal_links;
  v_none app.portal_links;
  v_count integer;
  v_bucket integer;
  v_views integer;
begin
  if coalesce(p_token, '') !~ '^[A-Za-z0-9_-]{64}$' then
    raise exception 'portal not found' using errcode = 'P0002';
  end if;
  select * into v_link from app.portal_links l where l.token_hash = encode(sha256(convert_to(p_token, 'UTF8')), 'hex');
  if not found or not app.portal_link_usable(v_link) then
    raise exception 'portal not found' using errcode = 'P0002';
  end if;
  update app.portal_links l
     set window_started_at = case when l.window_started_at > now() - interval '10 minutes' then l.window_started_at else now() end,
         window_count = case when l.window_started_at > now() - interval '10 minutes' then l.window_count + 1 else 1 end
   where l.id = v_link.id
  returning l.window_count into v_count;
  if v_count > 120 then
    return v_none;
  end if;
  if p_ip_hash is not null then
    v_bucket := ((hashtextextended(app.portal_link_sender(v_link.id, p_ip_hash), 0) % 1024) + 1024) % 1024;
    insert into app.portal_link_view_counts as vc (link_id, bucket, window_start, views)
    values (v_link.id, v_bucket, now(), 1)
    on conflict (link_id, bucket) do update
      set window_start = case when vc.window_start > now() - interval '10 minutes' then vc.window_start else now() end,
          views = case when vc.window_start > now() - interval '10 minutes' then vc.views + 1 else 1 end
    returning vc.views into v_views;
    if v_views > 60 then
      return v_none;
    end if;
  end if;
  return v_link;
end;
$$;
revoke all on function app.portal_take(text, text) from public, anon, authenticated, service_role;

-- Ends every item link a portal link made (a new portal link, or the link turned off); the item tables keep naming their
-- newest live link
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
  -- signatures: the document's one link, while it is still the portal's
  update app.signature_links s
     set token_hash = null
   where s.token_hash in (select i.token_hash from app.portal_item_links i
                           where i.portal_link_id = p_link and i.kind = 'signature' and i.revoked_at is null);
  update app.portal_item_links i set revoked_at = now() where i.portal_link_id = p_link and i.revoked_at is null;
end;
$$;
revoke all on function app.portal_item_links_revoke(uuid) from public, anon, authenticated, service_role;

-- ----------------------------------------------------------------------------
-- Staff
-- ----------------------------------------------------------------------------
create or replace function public.portal_link_create(p_org uuid, p_contact uuid default null, p_company uuid default null)
returns text
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_token text;
  v_hash text;
  v_link uuid;
begin
  perform app.portal_link_check(p_org, p_contact, p_company);
  if not app.org_writable(p_org) then
    raise exception 'the organization is read-only' using errcode = 'P0001', hint = 'org:read_only';
  end if;
  if not coalesce(app.org_has_feature(p_org, 'customer_portal'), false) then
    raise exception 'the customer portal is not in this plan' using errcode = 'P0001', hint = 'feature:customer_portal';
  end if;
  if not app.portal_customer_live(p_org, p_contact, p_company) then
    raise exception 'the customer is not live' using errcode = 'P0001', hint = 'portal_link:deleted';
  end if;

  -- 48 random bytes from three UUIDs, base64url: 64 characters
  v_token := translate(
    encode(decode(replace(gen_random_uuid()::text || gen_random_uuid()::text || gen_random_uuid()::text, '-', ''), 'hex'), 'base64'),
    E'+/=\n', '-_');
  v_hash := encode(sha256(convert_to(v_token, 'UTF8')), 'hex');

  if p_contact is not null then
    insert into app.portal_links as l (organization_id, contact_id, token_hash, created_by, created_at, window_started_at, window_count)
    values (p_org, p_contact, v_hash, auth.uid(), now(), null, 0)
    on conflict (organization_id, contact_id) do update
      set token_hash = excluded.token_hash, created_by = excluded.created_by, created_at = excluded.created_at,
          window_started_at = null, window_count = 0
    returning l.id into v_link;
  else
    insert into app.portal_links as l (organization_id, company_id, token_hash, created_by, created_at, window_started_at, window_count)
    values (p_org, p_company, v_hash, auth.uid(), now(), null, 0)
    on conflict (organization_id, company_id) do update
      set token_hash = excluded.token_hash, created_by = excluded.created_by, created_at = excluded.created_at,
          window_started_at = null, window_count = 0
    returning l.id into v_link;
  end if;
  -- the old portal link's item links end with it
  perform app.portal_item_links_revoke(v_link);
  insert into public.audit_log (organization_id, actor_id, action, entity_type, entity_id, changes)
  values (p_org, auth.uid(), 'portal_link', case when p_contact is not null then 'contacts' else 'companies' end,
          coalesce(p_contact, p_company), jsonb_build_object('link', 'created'));
  return v_token;
end;
$$;
revoke all on function public.portal_link_create(uuid, uuid, uuid) from public, anon;
grant execute on function public.portal_link_create(uuid, uuid, uuid) to authenticated;

-- Turning the link off only lessens access: no key, no writable business needed
create or replace function public.portal_link_revoke(p_org uuid, p_contact uuid default null, p_company uuid default null)
returns boolean
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_link uuid;
begin
  perform app.portal_link_check(p_org, p_contact, p_company);
  update app.portal_links l
     set token_hash = null, created_at = null, window_started_at = null, window_count = 0
   where l.organization_id = p_org and l.token_hash is not null
     and ((p_contact is not null and l.contact_id = p_contact) or (p_company is not null and l.company_id = p_company))
  returning l.id into v_link;
  if v_link is null then
    return false;
  end if;
  perform app.portal_item_links_revoke(v_link);
  insert into public.audit_log (organization_id, actor_id, action, entity_type, entity_id, changes)
  values (p_org, auth.uid(), 'portal_link', case when p_contact is not null then 'contacts' else 'companies' end,
          coalesce(p_contact, p_company), jsonb_build_object('link', 'revoked'));
  return true;
end;
$$;
revoke all on function public.portal_link_revoke(uuid, uuid, uuid) from public, anon;
grant execute on function public.portal_link_revoke(uuid, uuid, uuid) to authenticated;

-- Whether the customer has a working link, and since when (never the hash)
create or replace function public.portal_link_status(p_org uuid, p_contact uuid default null, p_company uuid default null)
returns jsonb
language plpgsql stable security definer
set search_path = ''
as $$
declare
  v_link app.portal_links;
begin
  perform app.portal_link_check(p_org, p_contact, p_company);
  select * into v_link from app.portal_links l
   where l.organization_id = p_org and l.token_hash is not null
     and ((p_contact is not null and l.contact_id = p_contact) or (p_company is not null and l.company_id = p_company));
  return jsonb_build_object('active', v_link.id is not null and app.portal_link_usable(v_link),
                            'exists', v_link.id is not null,
                            'created_at', v_link.created_at,
                            'feature', coalesce(app.org_has_feature(p_org, 'customer_portal'), false));
end;
$$;
revoke all on function public.portal_link_status(uuid, uuid, uuid) from public, anon;
grant execute on function public.portal_link_status(uuid, uuid, uuid) to authenticated;

-- ----------------------------------------------------------------------------
-- The customer's page
-- ----------------------------------------------------------------------------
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
                                   else r.data || jsonb_build_object('ref', app.portal_item_ref(v_link.id, r.kind, r.item_id)) end
                              order by r.n) filter (where r.n <= 50), '[]'::jsonb) as items,
           count(*) filter (where r.n > 50) as more
      from ranked r
     group by r.kind
  )
  select coalesce(jsonb_object_agg(g.kind || 's', jsonb_build_object('items', g.items, 'more', g.more)), '{}'::jsonb)
    into v_sections
    from grouped g;
  foreach v_kind in array array['quotes', 'documents', 'signatures', 'payment_links'] loop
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
    'signatures', case when coalesce(app.org_has_feature(v_link.organization_id, 'signatures'), false) then v_sections -> 'signatures' end,
    'payment_links', case when coalesce(app.org_has_feature(v_link.organization_id, 'payments'), false)
                               and coalesce(app.org_has_feature(v_link.organization_id, 'payment_links'), false)
                          then v_sections -> 'payment_links' end,
    'built_with', v_built_with);
end;
$$;
revoke all on function public.portal_public(text, text) from public, anon, authenticated;
grant execute on function public.portal_public(text, text) to service_role;

-- Opens one item of the portal: answers the item page's path (with the derived link), or {gone: true}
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
  v_doc public.accounting_documents;
  v_sig app.signature_links;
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
            from app.portal_items(v_link) t where t.kind in ('quote', 'document', 'signature')) x
   where x.n <= 50 and app.portal_item_ref(v_link.id, x.kind, x.item_id) = p_ref
   limit 1;
  if v_item is null then
    return jsonb_build_object('gone', true);
  end if;

  v_token := app.portal_item_token(p_token, v_kind, v_item);
  v_hash := encode(sha256(convert_to(v_token, 'UTF8')), 'hex');
  -- two opens of the same item, one after the other
  perform pg_advisory_xact_lock(hashtextextended('portal-item:' || v_hash, 0));

  if v_kind = 'quote' then
    select t.revoked_at, true into v_revoked, v_found from app.quote_link_tokens t where t.token_hash = v_hash;
    if coalesce(v_found, false) then
      if v_revoked is not null then
        return jsonb_build_object('gone', true);
      end if;
    else
      -- one more live link of the quote (the cap of 10 holds), its hash then made the derived one
      v_issued := app.quote_link_token_issue(v_link.organization_id, v_item, null, 'portal', null);
      v_issued_hash := encode(sha256(convert_to(v_issued, 'UTF8')), 'hex');
      update app.quote_link_tokens t set token_hash = v_hash where t.token_hash = v_issued_hash;
      update app.quote_links l set token_hash = v_hash where l.quote_id = v_item and l.token_hash = v_issued_hash;
      insert into app.portal_item_links (portal_link_id, kind, item_id, token_hash)
      values (v_link.id, 'quote', v_item, v_hash)
      on conflict (portal_link_id, kind, item_id) do update set token_hash = excluded.token_hash, created_at = now(), revoked_at = null;
      insert into public.audit_log (organization_id, actor_id, action, entity_type, entity_id, changes)
      values (v_link.organization_id, null, 'quote_link', 'quotes', v_item, jsonb_build_object('link', 'created', 'via', 'portal'));
      -- the issue's cap may have ended the link just made (never in practice: it ends the oldest first)
      if exists (select 1 from app.quote_link_tokens t where t.token_hash = v_hash and t.revoked_at is not null) then
        return jsonb_build_object('gone', true);
      end if;
    end if;
    return jsonb_build_object('path', '/f/quote/' || v_token);
  end if;

  if v_kind = 'document' then
    select * into v_doc from public.accounting_documents d where d.organization_id = v_link.organization_id and d.id = v_item;
    select t.revoked_at, true into v_revoked, v_found from app.document_link_tokens t where t.token_hash = v_hash;
    if coalesce(v_found, false) then
      if v_revoked is not null then
        return jsonb_build_object('gone', true);
      end if;
    else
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
    end if;
    return jsonb_build_object('path', '/f/doc/' || v_token);
  end if;

  -- a signature document: its one link becomes the derived one (lead's choice), never a link turned off
  select * into v_sig from app.signature_links s where s.document_id = v_item for update;
  if v_sig.document_id is not null and v_sig.token_hash is null then
    return jsonb_build_object('gone', true);
  end if;
  if v_sig.document_id is not null and v_sig.token_hash = v_hash then
    return jsonb_build_object('path', '/f/sign/' || v_token);
  end if;
  -- the derived hash was this portal's link once and was replaced since: never brought back
  if exists (select 1 from app.portal_item_links i
              where i.portal_link_id = v_link.id and i.kind = 'signature' and i.item_id = v_item and i.token_hash = v_hash) then
    return jsonb_build_object('gone', true);
  end if;
  if v_sig.document_id is null then
    insert into app.signature_links (document_id, organization_id, token_hash, created_by, created_at)
    values (v_item, v_link.organization_id, v_hash, null, now());
  else
    -- the counters are kept (never reset by the portal)
    update app.signature_links s set token_hash = v_hash, created_by = null, created_at = now() where s.document_id = v_item;
  end if;
  insert into app.portal_item_links (portal_link_id, kind, item_id, token_hash)
  values (v_link.id, 'signature', v_item, v_hash)
  on conflict (portal_link_id, kind, item_id) do update set token_hash = excluded.token_hash, created_at = now(), revoked_at = null;
  insert into public.audit_log (organization_id, actor_id, action, entity_type, entity_id, changes)
  values (v_link.organization_id, null, 'signature_document', 'signature_documents', v_item,
          jsonb_build_object('link', 'created', 'via', 'portal'));
  return jsonb_build_object('path', '/f/sign/' || v_token);
end;
$$;
revoke all on function public.portal_open(text, text, text) from public, anon, authenticated;
grant execute on function public.portal_open(text, text, text) to service_role;
