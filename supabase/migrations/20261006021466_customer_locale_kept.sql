-- =============================================================================
-- HEB-07, owner's answer (675) ב (10 December 2026): a customer's page stays in the customer's language after the
-- customer is erased or purged
-- =============================================================================
-- (675) ב. app.customer_locale (021464) reads the live person: the named contact, else the deal's contact, else the lead.
-- When that person is purged (or erased after a purge) its page can still open (a quote, an order or a document on a deal
-- that stays, a signature document on such a deal, a booking link whose meeting stays), and the page fell back to Hebrew.
-- Now each link keeps the language its customer had: a server-only column `customer_locale` ('he' | 'en', null = not
-- known yet) on app.quote_links, app.order_links, app.signature_links, app.document_links and app.booking_manage_links
-- (schema app, no grants, so no client reads or writes it). A BEFORE INSERT OR UPDATE trigger on each sets it from the live
-- person whenever one is found (app.customer_locale_live, the rule of app.customer_locale, null when nobody is found), and
-- otherwise keeps what it held. It runs only when it can matter (review 4): when the link is made (the customer is live
-- then), on an update while the link holds no language yet, and when the person's language changes: an AFTER UPDATE OF
-- preferred_locale trigger on contacts and leads (app.customer_locale_refresh_links, review 3) touches that person's link
-- rows (at most 200 per link table, scoped by business) under the transaction setting app.customer_locale_refresh, which
-- makes the link triggers look again. A view of the page (which updates the link's window) reads nothing more. Chosen over
-- refreshing in the purge path because a purge reaches the links through several cascades and detach triggers, while a
-- change of language has one place; the cost of the language change is small and rare. Accepted: a link whose record
-- changes its customer (a deal's contact replaced) keeps the old customer's language until the new one's language changes;
-- while either is live, the live person wins on the page. The refresh reads the 200 newest records per table through the
-- contact, deal and lead indexes, waits at most 2 s for a link row (lock_timeout) and, on any error there (a lock wait,
-- a deadlock, a serialization failure), skips with one warning instead of failing the person's save (review N5).
-- The five page functions (bodies of 021464, one call each changed) answer app.customer_locale_kept: the live person's
-- language while one is found, else the link's kept one, else Hebrew. Nothing else in their answers changes. Statement links
-- cascade with their record, so statement_public is not changed. Links made before this file hold no language until their
-- next update (no rows are rewritten here; a one-time fill is a question for the owner).
-- Only the language is kept, never a name or an address (owner (675) ב).
--
-- No statement starts with drop; nothing is deleted; every statement is safe to run twice.

-- ----------------------------------------------------------------------------
-- (675) ב: the live person's language, or null when nobody is found (the rule of app.customer_locale; keep in step)
-- ----------------------------------------------------------------------------
create or replace function app.customer_locale_live(p_org uuid, p_contact uuid, p_lead uuid, p_deal uuid)
returns text
language sql
stable
security definer
set search_path = ''
as $$
  select case when p.locale = 'en' then 'en' else 'he' end
    from (
      select 1 as rank, c.preferred_locale as locale
        from public.contacts c where c.organization_id = p_org and c.id = p_contact
      union all
      select 2, c.preferred_locale
        from public.deals d
        join public.contacts c on c.organization_id = d.organization_id and c.id = d.contact_id
       where d.organization_id = p_org and d.id = p_deal
      union all
      select 3, l.preferred_locale
        from public.leads l where l.organization_id = p_org and l.id = p_lead
    ) p
   order by p.rank
   limit 1
$$;
revoke all on function app.customer_locale_live(uuid, uuid, uuid, uuid) from public, anon, authenticated, service_role;

-- the page's language: the live person's, else the language the link kept, else Hebrew
create or replace function app.customer_locale_kept(p_org uuid, p_contact uuid, p_lead uuid, p_deal uuid, p_kept text)
returns text
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce(app.customer_locale_live(p_org, p_contact, p_lead, p_deal),
                  case when p_kept = 'en' then 'en' end,
                  'he')
$$;
revoke all on function app.customer_locale_kept(uuid, uuid, uuid, uuid, text) from public, anon, authenticated, service_role;

alter table app.quote_links add column if not exists customer_locale text check (customer_locale in ('he', 'en'));
alter table app.order_links add column if not exists customer_locale text check (customer_locale in ('he', 'en'));
alter table app.signature_links add column if not exists customer_locale text check (customer_locale in ('he', 'en'));
alter table app.document_links add column if not exists customer_locale text check (customer_locale in ('he', 'en'));
alter table app.booking_manage_links add column if not exists customer_locale text check (customer_locale in ('he', 'en'));

create or replace function app.quote_links_keep_locale() returns trigger
language plpgsql security definer
set search_path = ''
as $$
begin
  new.customer_locale := coalesce(
    (select app.customer_locale_live(q.organization_id, q.contact_id, null, q.deal_id)
       from public.quotes q where q.organization_id = new.organization_id and q.id = new.quote_id),
    new.customer_locale);
  return new;
end;
$$;
revoke all on function app.quote_links_keep_locale() from public, anon, authenticated, service_role;
create or replace trigger quote_links_keep_locale before insert or update on app.quote_links
  for each row when (new.customer_locale is null or current_setting('app.customer_locale_refresh', true) = 'on')
  execute function app.quote_links_keep_locale();

create or replace function app.order_links_keep_locale() returns trigger
language plpgsql security definer
set search_path = ''
as $$
begin
  new.customer_locale := coalesce(
    (select app.customer_locale_live(o.organization_id, o.contact_id, null, o.deal_id)
       from public.orders o where o.organization_id = new.organization_id and o.id = new.order_id),
    new.customer_locale);
  return new;
end;
$$;
revoke all on function app.order_links_keep_locale() from public, anon, authenticated, service_role;
create or replace trigger order_links_keep_locale before insert or update on app.order_links
  for each row when (new.customer_locale is null or current_setting('app.customer_locale_refresh', true) = 'on')
  execute function app.order_links_keep_locale();

create or replace function app.signature_links_keep_locale() returns trigger
language plpgsql security definer
set search_path = ''
as $$
begin
  new.customer_locale := coalesce(
    (select app.customer_locale_live(d.organization_id, d.contact_id, d.lead_id, d.deal_id)
       from public.signature_documents d where d.organization_id = new.organization_id and d.id = new.document_id),
    new.customer_locale);
  return new;
end;
$$;
revoke all on function app.signature_links_keep_locale() from public, anon, authenticated, service_role;
create or replace trigger signature_links_keep_locale before insert or update on app.signature_links
  for each row when (new.customer_locale is null or current_setting('app.customer_locale_refresh', true) = 'on')
  execute function app.signature_links_keep_locale();

create or replace function app.document_links_keep_locale() returns trigger
language plpgsql security definer
set search_path = ''
as $$
begin
  new.customer_locale := coalesce(
    (select app.customer_locale_live(d.organization_id, d.contact_id, null, d.deal_id)
       from public.accounting_documents d where d.organization_id = new.organization_id and d.id = new.document_id),
    new.customer_locale);
  return new;
end;
$$;
revoke all on function app.document_links_keep_locale() from public, anon, authenticated, service_role;
create or replace trigger document_links_keep_locale before insert or update on app.document_links
  for each row when (new.customer_locale is null or current_setting('app.customer_locale_refresh', true) = 'on')
  execute function app.document_links_keep_locale();

create or replace function app.booking_manage_links_keep_locale() returns trigger
language plpgsql security definer
set search_path = ''
as $$
begin
  new.customer_locale := coalesce(
    (select app.customer_locale_live(m.organization_id, m.contact_id, m.lead_id, m.deal_id)
       from public.meetings m where m.organization_id = new.organization_id and m.id = new.meeting_id),
    new.customer_locale);
  return new;
end;
$$;
revoke all on function app.booking_manage_links_keep_locale() from public, anon, authenticated, service_role;
create or replace trigger booking_manage_links_keep_locale before insert or update on app.booking_manage_links
  for each row when (new.customer_locale is null or current_setting('app.customer_locale_refresh', true) = 'on')
  execute function app.booking_manage_links_keep_locale();

-- ----------------------------------------------------------------------------
-- (675) ב, review 3: a person's language changed: their link rows look again (at most 200 per link table)
-- ----------------------------------------------------------------------------
create or replace function app.customer_locale_refresh_links(p_org uuid, p_contact uuid, p_lead uuid) returns void
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_deals uuid[];
  v_lock_timeout text := current_setting('lock_timeout');
begin
  -- the deals whose contact the person is (a link on such a deal reads that contact); an array, so each table is read
  -- through its (organization_id, contact_id) and (organization_id, deal_id) indexes (a BitmapOr), never scanned
  v_deals := case when p_contact is null then '{}'::uuid[]
                  else array(select d.id from public.deals d where d.organization_id = p_org and d.contact_id = p_contact) end;
  perform set_config('app.customer_locale_refresh', 'on', true);
  -- review N5: the refresh never waits long on a link row and never fails the person's save
  perform set_config('lock_timeout', '2s', true);
  begin
    if p_contact is not null then
      update app.quote_links l set customer_locale = l.customer_locale
       where l.organization_id = p_org and l.quote_id in (
         select q.id from public.quotes q
          where q.organization_id = p_org and (q.contact_id = p_contact or q.deal_id = any (v_deals))
          order by q.created_at desc
          limit 200);
      update app.order_links l set customer_locale = l.customer_locale
       where l.organization_id = p_org and l.order_id in (
         select o.id from public.orders o
          where o.organization_id = p_org and (o.contact_id = p_contact or o.deal_id = any (v_deals))
          order by o.created_at desc
          limit 200);
      update app.document_links l set customer_locale = l.customer_locale
       where l.organization_id = p_org and l.document_id in (
         select ad.id from public.accounting_documents ad
          where ad.organization_id = p_org and (ad.contact_id = p_contact or ad.deal_id = any (v_deals))
          order by ad.created_at desc
          limit 200);
    end if;
    update app.signature_links l set customer_locale = l.customer_locale
     where l.organization_id = p_org and l.document_id in (
       select sd.id from public.signature_documents sd
        where sd.organization_id = p_org
          and (sd.contact_id = p_contact or sd.lead_id = p_lead or sd.deal_id = any (v_deals))
        order by sd.created_at desc
        limit 200);
    update app.booking_manage_links l set customer_locale = l.customer_locale
     where l.organization_id = p_org and l.meeting_id in (
       select m.id from public.meetings m
        where m.organization_id = p_org
          and (m.contact_id = p_contact or m.lead_id = p_lead or m.deal_id = any (v_deals))
        order by m.created_at desc
        limit 200);
  exception
    when others then
      -- review N5: any failure here (a lock wait past 2 s, a deadlock) skips the refresh and keeps the person's save;
      -- the live person still decides on the page, and the kept language follows on the next change
      raise warning 'customer_locale_refresh_links: % (business %)', sqlstate, p_org;
  end;
  perform set_config('lock_timeout', v_lock_timeout, true);
  perform set_config('app.customer_locale_refresh', '', true);
end;
$$;
revoke all on function app.customer_locale_refresh_links(uuid, uuid, uuid) from public, anon, authenticated, service_role;

create or replace function app.contacts_customer_locale_links() returns trigger
language plpgsql security definer
set search_path = ''
as $$
begin
  perform app.customer_locale_refresh_links(new.organization_id, new.id, null);
  return null;
end;
$$;
revoke all on function app.contacts_customer_locale_links() from public, anon, authenticated, service_role;
create or replace trigger contacts_zz_customer_locale_links after update of preferred_locale on public.contacts
  for each row when (old.preferred_locale is distinct from new.preferred_locale)
  execute function app.contacts_customer_locale_links();

create or replace function app.leads_customer_locale_links() returns trigger
language plpgsql security definer
set search_path = ''
as $$
begin
  perform app.customer_locale_refresh_links(new.organization_id, null, new.id);
  return null;
end;
$$;
revoke all on function app.leads_customer_locale_links() from public, anon, authenticated, service_role;
create or replace trigger leads_zz_customer_locale_links after update of preferred_locale on public.leads
  for each row when (old.preferred_locale is distinct from new.preferred_locale)
  execute function app.leads_customer_locale_links();

-- ----------------------------------------------------------------------------
-- (675) ב: the five page functions, bodies of 021464 with only the language call changed (the kept language beside the
-- live person's)
-- ----------------------------------------------------------------------------

-- the body of 021464; (675) ב: the language kept on the link when the customer is gone
create or replace function public.quote_public(p_token text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_link app.quote_links;
  v_quote public.quotes;
  v_count integer;
  v_design public.quote_designs;
  v_settings public.org_document_settings;
  v_org public.organizations;
  v_show_details boolean;
  v_show_logo boolean;
  -- TAX-02: the bank details stored on the quote when it was sent, when the design shows them
  v_show_bank boolean;
  v_lines jsonb;
  v_built_with boolean;
  v_schedule jsonb;
  -- QUO-12: the quote the link was made for, when the page shows a newer version of it
  v_opened public.quotes;
  v_next public.quotes;
  -- OPS-02 (owner (41) ב): the per-sender view limit
  v_sender text;
  v_bucket integer;
begin
  if coalesce(p_token, '') !~ '^[A-Za-z0-9_-]{64}$' then
    raise exception 'quote not found' using errcode = 'P0002';
  end if;
  -- QUO-08 / owner (385) ב: the token is one of the quote's live links (app.quote_link_tokens); the counters stay on the quote's row
  select l.* into v_link from app.quote_link_tokens t
    join app.quote_links l on l.organization_id = t.organization_id and l.quote_id = t.quote_id
   where t.token_hash = encode(sha256(convert_to(p_token, 'UTF8')), 'hex') and t.revoked_at is null
     and l.token_hash is not null;
  if not found then
    raise exception 'quote not found' using errcode = 'P0002';
  end if;
  select * into v_quote from public.quotes q where q.organization_id = v_link.organization_id and q.id = v_link.quote_id;

  -- owner, 19 October 2026: the link of a quote that was sent never answers not found. Not found only for a token that does
  -- not exist or was revoked (its hash cleared), a draft, a customer erased or purged (customer_deleted_at), a business whose
  -- public pages are closed, or one without quotes
  if not app.quote_link_usable(v_quote) then
    raise exception 'quote not found' using errcode = 'P0002';
  end if;

  -- 120 views per link in 10 minutes; counted first, so the limit holds under parallel load
  update app.quote_links l
     set window_started_at = case when l.window_started_at > now() - interval '10 minutes' then l.window_started_at else now() end,
         window_count = case when l.window_started_at > now() - interval '10 minutes' then l.window_count + 1 else 1 end
   where l.quote_id = v_link.quote_id
  returning l.window_count into v_count;
  if v_count > 120 then
    return jsonb_build_object('rate_limited', true);
  end if;
  -- OPS-02 (owner, 2 November 2026, answer (41) ב): 60 views per sender in 10 minutes, as order_public and statement_public,
  -- counted after the token lookup and the link's window. The sender is the server's keyed IP hash (FXS-11 scope 'quote'),
  -- handed over in the request header x-crm-sender (app.public_sender_header, 021127) and scoped to the link's quote by
  -- app.quote_link_sender; no header = not counted (the signed PDF's own read, quote_public_answer, a page older than this file).
  -- Only a bucket number is kept, never the hash.
  v_sender := app.quote_link_sender(v_link.quote_id, app.public_sender_header());
  if v_sender is not null then
    v_bucket := ((hashtextextended(v_sender, 0) % 1024) + 1024) % 1024;
    insert into app.quote_link_view_counts as vc (organization_id, quote_id, bucket, window_start, views)
    values (v_link.organization_id, v_link.quote_id, v_bucket, now(), 1)
    on conflict (quote_id, bucket) do update
      set window_start = case when vc.window_start > now() - interval '10 minutes' then vc.window_start else now() end,
          views = case when vc.window_start > now() - interval '10 minutes' then vc.views + 1 else 1 end
    returning vc.views into v_count;
    if v_count > 60 then
      return jsonb_build_object('rate_limited', true);
    end if;
  end if;

  -- the newest version of the chain that was ever sent (QUO-12, the QUO-11 review rule), whether or not it has a link of its
  -- own; never an older one
  v_next := app.quote_shown_version(v_quote);
  if v_next.customer_deleted_at is not null then
    raise exception 'quote not found' using errcode = 'P0002';
  end if;
  if v_next.id is distinct from v_quote.id then
    v_opened := v_quote;
    v_quote := v_next;
  end if;

  -- declined, cancelled, or past its date: a status page with no prices, lines or a way to sign (owner, 19 October 2026: an
  -- accepted quote is shown in full, with the day it was accepted and no way to decide)
  if not app.quote_offer_open(v_quote) and v_quote.status <> 'accepted' then
    select * into v_org from public.organizations o where o.id = v_quote.organization_id;
    select * into v_design from public.quote_designs d where d.organization_id = v_quote.organization_id;
    select * into v_settings from public.org_document_settings s where s.organization_id = v_quote.organization_id;
    return jsonb_build_object('locale', app.customer_locale_kept(v_quote.organization_id, v_quote.contact_id, null, v_quote.deal_id, v_link.customer_locale), 'status_page', jsonb_build_object(
      'state', case when v_quote.status in ('rejected', 'cancelled') then v_quote.status else 'expired' end,
      'number', v_quote.number_display,
      'title', v_quote.title,
      'valid_until', v_quote.valid_until,
      -- documents use the registered name when set (owner)
      'business', coalesce(nullif(btrim(v_settings.legal_name), ''), v_org.name),
      'logo', case when coalesce(v_design.show_logo, true) then v_org.logo_path end,
      'color', coalesce(v_design.accent_color, v_org.brand_color),
      'phone', coalesce(nullif(btrim(v_settings.phone), ''), nullif(btrim(v_org.phone), '')),
      'replaced', case when v_opened.id is not null then jsonb_build_object('number', v_opened.number_display) end,
      -- a newer version is being prepared (QUO-12 answer 7)
      'draft_version', exists (select 1 from public.quotes d
                                where d.organization_id = v_quote.organization_id and d.previous_id = v_quote.id
                                  and d.status = 'draft')));
  end if;

  -- QUO-10: the customer opened the quote shown; count the view, and the first one marks it viewed and tells its owner
  if app.quote_mark_viewed(v_quote) then
    v_quote.status := 'viewed';
  end if;

  select * into v_org from public.organizations o where o.id = v_quote.organization_id;
  select * into v_design from public.quote_designs d where d.organization_id = v_quote.organization_id;
  select * into v_settings from public.org_document_settings s where s.organization_id = v_quote.organization_id;
  -- QUO-05: no design row = the defaults (logo and business details shown)
  v_show_details := coalesce(v_design.show_business_details, true);
  v_show_logo := coalesce(v_design.show_logo, true);
  v_show_bank := coalesce(v_design.show_bank_details_quote, true);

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
           'is_optional', l.is_optional,
           'optional_selected', l.optional_selected,
           'total_agorot', l.total_agorot,
           -- PRD-09: an itemised bundle lists its parts as kept on the line when it was added (names and quantities, no prices)
           'components', case when l.bundle_display = 'itemised' then l.bundle_items end,
           -- PKG-06 (owner (156) א): a punch card line's service recipient, the name as sent (null on every other line)
           'recipient', l.recipient_name) order by l.position, l.id), '[]'::jsonb)
    into v_lines
    from public.quote_lines l
   where l.organization_id = v_quote.organization_id and l.quote_id = v_quote.id;

  -- GAP-09: the payment schedule, with each row's share of the total (the shares add up to the total)
  v_schedule := app.quote_schedule(v_quote.organization_id, v_quote.id, v_quote.total_agorot);

  begin
    v_built_with := coalesce(app.show_built_with(v_quote.organization_id), true);
  exception when others then
    v_built_with := true;
  end;

  return jsonb_build_object(
    'locale', app.customer_locale_kept(v_quote.organization_id, v_quote.contact_id, null, v_quote.deal_id, v_link.customer_locale),
    'quote', jsonb_build_object(
      'number', v_quote.number_display,
      'title', v_quote.title,
      'status', v_quote.status,
      'quote_date', v_quote.quote_date,
      'valid_until', v_quote.valid_until,
      'sent_at', v_quote.sent_at,
      'prices_include_vat', v_quote.prices_include_vat,
      'no_vat_reason', v_quote.no_vat_reason,
      'no_vat_note', v_quote.no_vat_note,
      'discount_bp', v_quote.discount_bp,
      'discount_agorot', v_quote.discount_agorot,
      'notes', v_quote.notes,
      'terms', v_quote.terms,
      'vat_rate_bp', v_quote.vat_rate_bp,
      'subtotal_agorot', v_quote.subtotal_agorot,
      'discount_total_agorot', v_quote.discount_total_agorot,
      'net_total_agorot', v_quote.net_total_agorot,
      'vat_agorot', v_quote.vat_agorot,
      'total_agorot', v_quote.total_agorot,
      'currency', v_quote.currency),
    -- the customer as printed when the quote was sent (QUO-07); never the live record
    'customer', jsonb_build_object('name', v_quote.customer_name, 'contact', v_quote.customer_contact_name),
    'lines', v_lines,
    'schedule', v_schedule,
    -- documents use the registered name when set (owner); the rest only when the design shows the details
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
      'show_bank_details_quote', v_show_bank,
      'accent_color', v_design.accent_color),
    'brand', jsonb_build_object('logo', case when v_show_logo then v_org.logo_path end, 'color', v_org.brand_color),
    'built_with', v_built_with,
    -- TAX-02: the business's bank details for a transfer, as stored on the quote when it was sent (never the live settings);
    -- only when the design shows them and the quote has them
    'bank', case when v_show_bank and v_quote.bank_details is not null then jsonb_build_object(
                   'bank_name', v_quote.bank_details ->> 'bank_name',
                   'bank_branch', v_quote.bank_details ->> 'bank_branch',
                   'bank_account', v_quote.bank_details ->> 'bank_account',
                   'bank_account_name', v_quote.bank_details ->> 'bank_account_name') end,
    -- QUO-12: the number the customer's link was made for, when this is a newer version of it (else null)
    'replaced', case when v_opened.id is not null then jsonb_build_object('number', v_opened.number_display) end,
    -- owner, 19 October 2026: the day an accepted quote was accepted, in the business's zone (null otherwise)
    'accepted_on', case when v_quote.status = 'accepted' then
                     (select (d.decided_at at time zone app.intake_zone(v_org.timezone))::date
                        from public.quote_decisions d
                       where d.organization_id = v_quote.organization_id and d.quote_id = v_quote.id and d.decision = 'accepted') end,
    -- QUO-12 (owner, 19 October 2026): a newer version is being prepared (a draft after the quote shown); no id or content
    'draft_version', exists (select 1 from public.quotes d
                              where d.organization_id = v_quote.organization_id and d.previous_id = v_quote.id
                                and d.status = 'draft'),
    -- GAP-10: the quote this one adds to (its number), and the accepted addenda of this one; numbers, titles and totals only
    'addendum', (select jsonb_build_object('number', o.number_display) from public.quotes o
                  where v_quote.addendum_of is not null and o.organization_id = v_quote.organization_id and o.id = v_quote.addendum_of),
    -- QUO-06 (owner's answer 1): the customer may download the stored PDF of the version shown
    'pdf', exists (select 1 from public.files f
                    where f.organization_id = v_quote.organization_id and f.quote_id = v_quote.id
                      and f.unconfirmed_since is null and f.sha256 is not null),
    -- LNK-06 (owner (417) א): the provider's page of the newest pending link someone in the business made for this quote
    'pay_url', app.payment_link_pay_url(v_quote.organization_id, v_quote.id, null, null),
    'addenda', coalesce((select jsonb_agg(jsonb_build_object('number', a.number_display, 'title', a.title, 'total_agorot', a.total_agorot)
                                          order by a.sent_at, a.number)
                           from public.quotes a
                          where a.organization_id = v_quote.organization_id and a.addendum_of = v_quote.id and a.status = 'accepted'),
                        '[]'::jsonb));
end;
$function$;

-- the body of 021464; (675) ב: the language kept on the link when the customer is gone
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

-- the body of 021464; (675) ב: the language kept on the link when the customer is gone
create or replace function public.signature_public(p_token text, p_ip_hash text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_doc public.signature_documents := app.signature_token_document(p_token);
  v_count integer;
  v_bucket integer;
  v_views integer;
  v_org public.organizations;
  v_settings public.org_document_settings;
  v_phone text;
  v_built_with boolean;
  v_expired boolean;
begin
  -- 120 views per link in 10 minutes, counted first
  update app.signature_links l
     set window_started_at = case when l.window_started_at > now() - interval '10 minutes' then l.window_started_at else now() end,
         window_count = case when l.window_started_at > now() - interval '10 minutes' then l.window_count + 1 else 1 end
   where l.document_id = v_doc.id
  returning l.window_count into v_count;
  if v_count > 120 then
    return jsonb_build_object('rate_limited', true);
  end if;
  -- FXS-11: 60 views per sender in 10 minutes (keyed IP hash, scope "signature", scoped to this document)
  if p_ip_hash is not null then
    v_bucket := ((hashtextextended(app.signature_link_sender(v_doc.id, p_ip_hash), 0) % 1024) + 1024) % 1024;
    insert into app.signature_link_view_counts as vc (document_id, bucket, window_start, views)
    values (v_doc.id, v_bucket, now(), 1)
    on conflict (document_id, bucket) do update
      set window_start = case when vc.window_start > now() - interval '10 minutes' then vc.window_start else now() end,
          views = case when vc.window_start > now() - interval '10 minutes' then vc.views + 1 else 1 end
    returning vc.views into v_views;
    if v_views > 60 then
      return jsonb_build_object('rate_limited', true);
    end if;
  end if;

  select * into v_org from public.organizations o where o.id = v_doc.organization_id;
  select * into v_settings from public.org_document_settings s where s.organization_id = v_doc.organization_id;
  v_phone := coalesce(nullif(btrim(v_settings.phone), ''), nullif(btrim(v_org.phone), ''));
  v_expired := v_doc.status in ('sent', 'viewed') and v_doc.expires_at is not null and v_doc.expires_at <= now();

  if v_doc.status = 'cancelled' or v_expired then
    return jsonb_build_object('locale', app.customer_locale_kept(v_doc.organization_id, v_doc.contact_id, v_doc.lead_id, v_doc.deal_id, (select l.customer_locale from app.signature_links l where l.document_id = v_doc.id)), 'status_page', jsonb_build_object(
      'state', case when v_doc.status = 'cancelled' then 'cancelled' else 'expired' end,
      'title', v_doc.title,
      'business', v_org.name,
      'logo', v_org.logo_path,
      'color', v_org.brand_color,
      'phone', v_phone));
  end if;

  -- the first view of a document that waits for its signature
  if v_doc.status = 'sent' then
    update public.signature_documents d set status = 'viewed', viewed_at = now()
     where d.organization_id = v_doc.organization_id and d.id = v_doc.id and d.status = 'sent'
    returning * into v_doc;
  end if;

  begin
    v_built_with := coalesce(app.show_built_with(v_doc.organization_id), true);
  exception when others then
    v_built_with := true;
  end;

  return jsonb_build_object(
    'locale', app.customer_locale_kept(v_doc.organization_id, v_doc.contact_id, v_doc.lead_id, v_doc.deal_id, (select l.customer_locale from app.signature_links l where l.document_id = v_doc.id)),
    'document', jsonb_build_object(
      'title', v_doc.title,
      'body', v_doc.body,
      'status', v_doc.status,
      'sent_at', v_doc.sent_at,
      'signed_at', v_doc.signed_at,
      'expires_at', v_doc.expires_at,
      -- (234) ב: a signed document whose text an erasure changed says so on the page
      'text_erased', v_doc.status = 'signed' and v_doc.text_erased_at is not null,
      -- SGN-05: the fields the signer fills in (never their target), while the document waits for its signature
      'fields', case when v_doc.status in ('sent', 'viewed') then app.signer_fields_shown(v_doc.signer_fields) else '[]'::jsonb end),
    'business', jsonb_build_object('name', v_org.name, 'phone', v_phone),
    'brand', jsonb_build_object('logo', v_org.logo_path, 'color', v_org.brand_color),
    -- review 6: the page writes its dates in the business's zone
    'time_zone', app.intake_zone(v_org.timezone),
    'built_with', v_built_with,
    -- what a signature must name, while the document waits for one
    'fingerprint', case when v_doc.status in ('sent', 'viewed') then v_doc.content_sha256 end);
end;
$function$;

-- the body of 021464; (675) ב: the language kept on the link when the customer is gone
create or replace function public.document_public(p_token text, p_ip_hash text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_link app.document_links;
  v_doc public.accounting_documents;
  v_org public.organizations;
  v_design public.quote_designs;
  v_today date;
  v_brand jsonb;
  v_built_with boolean;
  v_state jsonb;
  v_pay text;
  v_balance bigint;
  v_lines jsonb;
  v_file public.files;
  v_legal text;
begin
  v_link := app.document_link_take(p_token, p_ip_hash);
  if v_link.id is null then
    return jsonb_build_object('rate_limited', true);
  end if;
  select * into v_doc from public.accounting_documents d where d.organization_id = v_link.organization_id and d.id = v_link.document_id;
  select * into v_org from public.organizations o where o.id = v_link.organization_id;
  select * into v_design from public.quote_designs d where d.organization_id = v_link.organization_id;
  -- TAX-01's rule: documents use the registered name when set; the display name stays for the logo's alt text
  select nullif(btrim(s.legal_name), '') into v_legal from public.org_document_settings s where s.organization_id = v_link.organization_id;
  v_today := (now() at time zone coalesce(v_org.timezone, 'Asia/Jerusalem'))::date;
  -- QUO-05: no design row = the defaults (logo shown)
  v_brand := jsonb_build_object('logo', case when coalesce(v_design.show_logo, true) then v_org.logo_path end,
                                'color', coalesce(v_design.accent_color, v_org.brand_color));
  begin
    v_built_with := coalesce(app.show_built_with(v_link.organization_id), true);
  exception when others then
    v_built_with := true;
  end;

  -- a cancelled document: its type and number only, no amounts or lines
  if v_doc.status <> 'active' then
    return jsonb_build_object(
      'locale', app.customer_locale_kept(v_doc.organization_id, v_doc.contact_id, null, v_doc.deal_id, v_link.customer_locale),
      'status_page', jsonb_build_object('cancelled', true, 'type', v_doc.doc_type, 'number', v_doc.number),
      'business', jsonb_build_object('name', coalesce(v_legal, v_org.name), 'display_name', v_org.name),
      'brand', v_brand,
      'built_with', v_built_with);
  end if;

  -- a debt document's pay state and balance (PAY-02's rule); the money function runs as this function's owner, so every
  -- row of THIS document counts (the page is not a person)
  if v_doc.doc_type in ('tax_invoice', 'proforma') and v_doc.amount_agorot > 0 then
    select x.value into v_state
      from jsonb_array_elements(public.money_allocation_state(v_doc.organization_id, array[v_doc.id], '{}'::uuid[]) -> 'documents') as x(value)
     limit 1;
    v_pay := v_state ->> 'state';
    v_balance := coalesce((v_state ->> 'balance')::bigint, 0);
  elsif v_doc.doc_type = 'tax_invoice_receipt' then
    v_pay := 'paid_on_issue';
    v_balance := 0;
  end if;

  select coalesce(jsonb_agg(jsonb_build_object(
           'description', l.description,
           'quantity', l.quantity,
           'unit_price_agorot', l.unit_price_agorot,
           'discount_agorot', l.discount_agorot,
           'vat_exempt', l.vat_exempt,
           'total_agorot', l.total_agorot) order by l.position), '[]'::jsonb)
    into v_lines
    from public.accounting_document_lines l
   where l.organization_id = v_doc.organization_id and l.document_id = v_doc.id;

  v_file := app.document_link_file(v_doc);

  return jsonb_build_object(
    'locale', app.customer_locale_kept(v_doc.organization_id, v_doc.contact_id, null, v_doc.deal_id, v_link.customer_locale),
    'business', jsonb_build_object('name', coalesce(v_legal, v_org.name), 'display_name', v_org.name),
    'brand', v_brand,
    'today', v_today,
    'currency', 'ILS',
    'document', jsonb_build_object(
      'type', v_doc.doc_type,
      'number', v_doc.number,
      'doc_date', v_doc.doc_date,
      'due_date', case when v_doc.doc_type in ('tax_invoice', 'proforma') then v_doc.due_date end,
      'amount_agorot', v_doc.amount_agorot,
      'net_agorot', v_doc.net_agorot,
      'vat_agorot', v_doc.vat_agorot,
      'vat_rate_bp', v_doc.vat_rate_bp,
      'allocation_number', case when v_doc.doc_type in ('tax_invoice', 'tax_invoice_receipt') then v_doc.allocation_number end,
      'pay_state', v_pay,
      'balance_agorot', v_balance,
      'overdue_days', case when v_pay in ('unpaid', 'partial') and v_doc.imported_at is null and v_doc.due_date < v_today
                            then v_today - v_doc.due_date else 0 end),
    'lines', v_lines,
    'file', v_file.id is not null,
    'built_with', v_built_with);
end;
$function$;

-- the body of 021464; (675) ב: the language kept on the link when the customer is gone
create or replace function public.booking_manage_public(p_token text, p_from date DEFAULT NULL::date, p_ip_hash text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_link app.booking_manage_links;
  v_meeting public.meetings;
  v_page public.booking_pages;
  v_zone text;
  v_today date;
  v_from date;
  v_hours integer;
  v_open boolean;
  v_change jsonb;
  v_status text;
  v_bucket integer;
  v_views integer;
  v_result jsonb;
begin
  v_link := app.booking_manage_link(p_token);
  p_ip_hash := app.booking_sender(v_link.page_id, p_ip_hash);
  select * into v_meeting from public.meetings m where m.organization_id = v_link.organization_id and m.id = v_link.meeting_id;
  if v_meeting.id is null or not app.org_public_pages_open(v_meeting.organization_id) then
    raise exception 'booking link not found' using errcode = 'P0002';
  end if;
  if not app.org_writable(v_meeting.organization_id) then
    return jsonb_build_object('unavailable', true);
  end if;
  -- the view limit of the page (CAL-10): 60 per sender in 10 minutes, counted first
  if p_ip_hash is not null then
    v_bucket := ((hashtextextended(p_ip_hash, 0) % 1024) + 1024) % 1024;
    insert into app.booking_view_counts as vc (page_id, bucket, window_start, views)
    values (v_link.page_id, v_bucket, now(), 1)
    on conflict (page_id, bucket) do update
      set window_start = case when vc.window_start > now() - interval '10 minutes' then vc.window_start else now() end,
          views = case when vc.window_start > now() - interval '10 minutes' then vc.views + 1 else 1 end
    returning vc.views into v_views;
    if v_views > 60 then
      return jsonb_build_object('rate_limited', true);
    end if;
  end if;

  select * into v_page from public.booking_pages b where b.organization_id = v_meeting.organization_id and b.id = v_link.page_id;
  v_hours := coalesce(v_page.cancel_notice_hours, 24);
  v_open := app.booking_manage_open(v_meeting, v_hours);
  select app.intake_zone(o.timezone) into v_zone from public.organizations o where o.id = v_meeting.organization_id;
  v_status := case when v_meeting.status = 'planned' and v_meeting.ends_at <= now() then 'past'
                   when v_meeting.status = 'planned' then 'planned'
                   when v_meeting.status = 'cancelled' then 'cancelled'
                   else 'past' end;

  -- a change: the page still open and not closed for the hour; a week of its times, the meeting itself not blocking
  if v_open and v_page.id is not null and app.booking_page_state(v_page) = 'open'
     and not exists (select 1 from app.booking_page_closures c where c.page_id = v_page.id and c.closed_until > now()) then
    v_today := (now() at time zone v_zone)::date;
    v_from := least(greatest(coalesce(p_from, v_today), v_today), v_today + v_page.max_days_ahead);
    v_change := jsonb_build_object(
      'today', v_today,
      'last_day', v_today + v_page.max_days_ahead,
      'from', v_from,
      'slots', coalesce((select jsonb_agg(s order by s)
                           from app.booking_slots(v_page.id, v_from, 7, null, v_meeting.id) s
                          where s <> v_meeting.starts_at), '[]'::jsonb));
  end if;

  -- only what the page shows: no ids, no notes, nothing of the customer
  select jsonb_build_object(
           'status', v_status,
           'starts_at', v_meeting.starts_at,
           'ends_at', v_meeting.ends_at,
           'time_zone', v_zone,
           'meeting', jsonb_build_object('name', coalesce(t.name, 'פגישה'),
                                         'format', coalesce(v_meeting.meeting_type, 'in_person'),
                                         'location', v_meeting.location),
           'rep', coalesce(nullif(btrim(p.full_name), ''), o.name),
           'business', o.name,
           'brand', jsonb_build_object('logo', o.logo_path, 'color', o.brand_color),
           'built_with', app.show_built_with(o.id),
           'notice_hours', v_hours,
           'can_cancel', v_open,
           -- too late to do it here: call the business, when its phone is set
           'call_phone', case when v_status = 'planned' and not v_open then nullif(btrim(o.phone), '') end,
           'change', v_change)
    into v_result
    from public.organizations o
    left join public.meeting_types t on t.organization_id = o.id and t.id = v_meeting.meeting_type_id
    left join public.profiles p on p.id = v_meeting.owner_id
   where o.id = v_meeting.organization_id;
  -- HEB-07: the customer's language (he or en only): the meeting's contact, else its deal's contact, else its lead
  return v_result || jsonb_build_object('locale', app.customer_locale_kept(v_meeting.organization_id, v_meeting.contact_id, v_meeting.lead_id, v_meeting.deal_id, v_link.customer_locale));
end;
$function$;
