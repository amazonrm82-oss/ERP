-- =============================================================================
-- APR / DSC-02 continued: the discount ceiling also binds order drafts and deal lines (owner (572) ב, (574) א)
-- =============================================================================
-- Owner, 30 November 2026: (572) ב the quote_discount rules (the ceiling by role) apply to ORDER drafts and to DEAL lines
-- too; (574) א closing a deal as won is BLOCKED until an approval is given (board drag, bulk change, the won window, the
-- stage menu and table cell), winning from an accepted quote is exempt, and the refusal points to the request.
--
-- public.approval_requests (021421) now has one subject of four: quote_id | order_id | deal_id | price_list_id (exactly
-- one, matching subject_type; composite FKs on delete cascade, full indexes; one pending request per subject).
--
-- The measure, the same rule as quotes (021421; owner (561) א, (575) ב): every item line before line and document
-- discounts against after them, plus what a product line typed below its reference price takes off. ONE reference
-- everywhere (owner (575) ב, app.approval_reference_price): the product's CATALOG price carried into the subject's VAT
-- mode; only when the line names the subject's CUSTOMER'S OWN list (PL-03's order: the contact's, its company's, the
-- subject's company's; active and valid on the day), that list is APPROVED now, and the line's unit price is not below
-- its price for the product and quantity tier, the reference is the list price. Any other list leaves the catalog price. Orders and deals have no optional lines, so the worst accepted set (delta review H-1) is every line.
-- Price-list approval (owner (575) ב): a list is approved once (subject 'price_list'); its measure is the largest
-- discount among the lines a non-admin last changed (every line when a non-admin last changed the list's own fields);
-- discount rules only; one that needs no step is approved; any change of its lines' pricing, its products' catalog prices,
-- its dates, VAT mode or switching it on again voids the approval; who changed it since its last approval does not decide
-- it; its requests are read by the requester, owners, admins, catalog editors and the approvers its steps name.
-- Second review: an owner's or admin's edit never replaces a non-admin's stamp (line or list) that the list was not
-- approved after, and on a line only a change of price, discount or VAT mode replaces one; a non-admin's change of a
-- product's catalog price stamps every list line of it (app.products_price_list_restamp); everyone who changed the
-- list since its last approval is kept in app.price_list_changers (lines, list fields, removals, catalog prices) and none
-- of them decides it (owners and admins aside). The stamps are trusted only from inside a trigger (pg_trigger_depth).
-- Follow-up (third review, accepted for now): app.audit_row records the server's stamp columns on price_lists and
-- price_list_lines as ordinary changes, so a stamp or a catalog restamp adds audit entries. Who sets a customer's list (owner (575) ב): a person's write of contacts.price_list_id or
-- companies.price_list_id (clearing included) needs app.is_admin or app.can_edit_catalog (hint customer_price_list:forbidden).
--   order  lines of public.order_lines and the order's document discount, in the order's VAT mode at its stored rate;
--          day = order_date. Orders have no optional lines. Rules: quote_discount AND quote_amount (net before VAT, owner (560) ב) both apply.
--   deal   public.deal_lines (no document discount), in the deal's one VAT mode (DLI-01) at the business's rate today;
--          day = the business's today. Rules: only
--          quote_discount (lead's choice: the amount rule is about what is sent to the customer, and a deal's amount is a
--          forecast; owner may widen it).
-- Owners and admins never need an approval (569 ב); without the plan key no rule applies (567 א).
-- Fingerprints (pricing inputs only, as quotes, owner (563) ב):
--   order  each item line's product, quantity, unit price, line discount, vat_exempt, billing; the document discount;
--          the VAT mode.
--   deal   each line's product, quantity, unit price, line discount, vat_exempt, billing, price_includes_vat.
--
-- Enforcement:
--   public.order_confirm (latest body 020620, plus the marked lines): numbering a manual draft is refused (hint
--     approval:order_required) without an approved order request of the order's current fingerprint covering the rules.
--   public.order_from_deal (latest body 020585, plus the marked lines): refused (hint approval:deal_required) unless the
--     deal's current lines need no approval for the caller or hold an approved deal request (the order copies them).
--   public.order_from_quote: unchanged (the quote was judged when sent).
--   deals: trigger deals_sync_stage_won_approval (BEFORE UPDATE, named to fire after deals_sync_stage, _close, _entered
--     and _loss; security INVOKER so current_user tells a person's write): a person's ('authenticated') move of a deal
--     into won is refused (P0001, hint approval:deal_required, DETAIL = the deal's latest request status: none | pending |
--     declined | withdrawn | voided | approved) unless app.deal_won_refusal answers null. Not blocked: server writes
--     (automations run app.run_automation_actions as definer, imports' and merges' server paths, sample data, the
--     customer's quote decision), public.quote_win_deal (021422 redefines 020510's body to set the transaction setting
--     app.quote_win = the quote; honoured only for an ACCEPTED quote of that very deal) and public.quick_sale (its own
--     setting app.quick_sale_deal = the deal, set since 021374).
--
-- RPCs: public.approval_state(org, subject_type, id) and public.approval_request(org, subject_type, id, note) for
-- orders and deals (quotes keep public.quote_approval_state / approval_request_quote). public.approval_decide,
-- public.approval_withdraw and public.approval_inbox (021421's bodies) are redefined for the three subjects.
-- Erasure: app.approval_requests_erase (021421's body) also reaches order requests (live and former links of a deal,
-- contact or company); and trigger approval_requests_zz_strip_notes strips note and decision_note from every audit entry
-- of a request deleted by its subject's purge (cascade), since an erasure can no longer find it.
-- A contact's erasure also reaches the requests of the deals that were the contact's (review F3), made at or before the
-- deal's unlink from the contact (second review, item 4).
-- Review F1: a person's insert of a deal straight into won is judged too (today a no-op, since a person's deal has no
-- lines when inserted; kept as defence), and a person's write to a WON deal's lines is allowed only when it is purely
-- corrective or leaves the deal needing no approval it lacks (third review; statement triggers
-- deal_lines_zz_won_approval_ins/_upd/_del).
--
-- Redefined from their latest bodies: public.order_confirm (020620), public.order_from_deal (020585),
-- public.quote_win_deal (020510), public.approval_decide, public.approval_withdraw, public.approval_inbox and
-- app.approval_requests_erase (021421).
-- Every statement is safe to run twice. No statement starts with drop; no row removal.

-- ----------------------------------------------------------------------------
-- The subjects
-- ----------------------------------------------------------------------------
alter table public.approval_requests alter column quote_id drop not null;
alter table public.approval_requests add column if not exists order_id uuid;
alter table public.approval_requests add column if not exists deal_id uuid;
alter table public.approval_requests add column if not exists price_list_id uuid;
alter table public.approval_requests
  drop constraint if exists approval_requests_subject_type_check,
  drop constraint if exists approval_requests_subject_kinds,
  add constraint approval_requests_subject_kinds check (subject_type in ('quote', 'order', 'deal', 'price_list')),
  drop constraint if exists approval_requests_one_subject,
  add constraint approval_requests_one_subject check (
    (subject_type = 'quote' and quote_id is not null and order_id is null and deal_id is null and price_list_id is null)
    or (subject_type = 'order' and order_id is not null and quote_id is null and deal_id is null and price_list_id is null)
    or (subject_type = 'deal' and deal_id is not null and quote_id is null and order_id is null and price_list_id is null)
    or (subject_type = 'price_list' and price_list_id is not null and quote_id is null and order_id is null and deal_id is null));

do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'approval_requests_order_fkey' and conrelid = 'public.approval_requests'::regclass) then
    alter table public.approval_requests add constraint approval_requests_order_fkey foreign key (organization_id, order_id)
      references public.orders (organization_id, id) on delete cascade;
  end if;
  if not exists (select 1 from pg_constraint where conname = 'approval_requests_deal_fkey' and conrelid = 'public.approval_requests'::regclass) then
    alter table public.approval_requests add constraint approval_requests_deal_fkey foreign key (organization_id, deal_id)
      references public.deals (organization_id, id) on delete cascade;
  end if;
  if not exists (select 1 from pg_constraint where conname = 'approval_requests_price_list_fkey' and conrelid = 'public.approval_requests'::regclass) then
    alter table public.approval_requests add constraint approval_requests_price_list_fkey foreign key (organization_id, price_list_id)
      references public.price_lists (organization_id, id) on delete cascade;
  end if;
end;
$$;
create index if not exists approval_requests_order_idx on public.approval_requests (organization_id, order_id);
create index if not exists approval_requests_deal_idx on public.approval_requests (organization_id, deal_id);
create unique index if not exists approval_requests_one_pending_order on public.approval_requests (organization_id, order_id)
  where status = 'pending' and order_id is not null;
create unique index if not exists approval_requests_one_pending_deal on public.approval_requests (organization_id, deal_id)
  where status = 'pending' and deal_id is not null;
create index if not exists approval_requests_price_list_idx on public.approval_requests (organization_id, price_list_id);
create unique index if not exists approval_requests_one_pending_price_list on public.approval_requests (organization_id, price_list_id)
  where status = 'pending' and price_list_id is not null;

-- ----------------------------------------------------------------------------
-- Price-list approval (owner (575) ב): a discounted list is approved ONCE, for the list
-- ----------------------------------------------------------------------------
-- Who last changed the pricing is kept server-side (no client grant), per list and per line (review of 575 ב, item 2):
--   public.price_lists.pricing_changed_by / _role / _at: the list's own pricing fields, stamped by a person's insert, a
--     change of its validity dates or VAT mode, switching it on again, and a non-admin's removal of one of its lines;
--   public.price_list_lines.pricing_changed_by / _role / _at: the line, stamped by a person's insert or change of its
--     product, tier, price, discount or VAT mode.
-- The list's measure (app.price_list_discount) is the largest discount against the catalog among the lines a non-admin
-- last changed, or among all its lines when a non-admin last changed the list's own fields (null = not known = measured);
-- so a list an owner or admin wrote alone needs no request (569 ב), and an admin's later edit never approves a catalog
-- editor's lines. Only discount rules apply. The approval is a request of subject 'price_list' (021421's flow: request,
-- decide, withdraw, inbox, count); its fingerprint (app.price_list_fingerprint) covers the lines' products, tiers, prices,
-- discounts and VAT modes, the catalog price inputs of those products (item 5), the validity dates, the VAT mode and the
-- list's pricing_changed_at, so any such change, switching the list off and on included, voids it. A rename does not.
alter table public.price_lists add column if not exists pricing_changed_by uuid;
alter table public.price_lists add column if not exists pricing_changed_role text;
alter table public.price_lists add column if not exists pricing_changed_at timestamptz;
alter table public.price_list_lines add column if not exists pricing_changed_by uuid;
alter table public.price_list_lines add column if not exists pricing_changed_role text;
alter table public.price_list_lines add column if not exists pricing_changed_at timestamptz;
do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'price_lists_pricing_changed_role_check' and conrelid = 'public.price_lists'::regclass) then
    alter table public.price_lists add constraint price_lists_pricing_changed_role_check
      check (pricing_changed_role is null or pricing_changed_role in ('owner', 'admin', 'manager', 'member', 'viewer'));
  end if;
  if not exists (select 1 from pg_constraint where conname = 'price_list_lines_pricing_changed_role_check' and conrelid = 'public.price_list_lines'::regclass) then
    alter table public.price_list_lines add constraint price_list_lines_pricing_changed_role_check
      check (pricing_changed_role is null or pricing_changed_role in ('owner', 'admin', 'manager', 'member', 'viewer'));
  end if;
end;
$$;

-- Review of 575 ב (second review, item 4): every person who changed a list's pricing since its last approval, kept as a
-- set (one row per list and person, the latest time): a line's writer, a writer of the list's own fields, a non-admin's
-- line removal, and a catalog editor who changed the catalog price of one of the list's products (item 3). Server only.
create table if not exists app.price_list_changers (
  organization_id uuid not null,
  price_list_id uuid not null,
  user_id uuid not null,
  changed_at timestamptz not null,
  primary key (organization_id, price_list_id, user_id),
  foreign key (organization_id, price_list_id) references public.price_lists (organization_id, id) on delete cascade
);
alter table app.price_list_changers enable row level security;
revoke all on table app.price_list_changers from public, anon, authenticated, service_role;

-- the list's last approved decision (-infinity when none)
create or replace function app.price_list_last_approval(p_org uuid, p_list uuid) returns timestamptz
language sql stable security definer
set search_path = ''
as $$
  select coalesce(max(r.decided_at), '-infinity'::timestamptz)
    from public.approval_requests r
   where r.organization_id = p_org and r.price_list_id = p_list and r.status = 'approved'
$$;
revoke all on function app.price_list_last_approval(uuid, uuid) from public, anon, authenticated, service_role;

-- notes p_user as a changer of the list now
create or replace function app.price_list_changer_note(p_org uuid, p_list uuid, p_user uuid) returns void
language sql volatile security definer
set search_path = ''
as $$
  insert into app.price_list_changers (organization_id, price_list_id, user_id, changed_at)
  select p_org, p_list, p_user, clock_timestamp()
   where p_user is not null
     and exists (select 1 from public.price_lists l where l.organization_id = p_org and l.id = p_list)
  on conflict (organization_id, price_list_id, user_id) do update set changed_at = excluded.changed_at
$$;
revoke all on function app.price_list_changer_note(uuid, uuid, uuid) from public, anon, authenticated, service_role;

-- whether a stamp may be replaced by an owner's or admin's write (second review, item 2): an owner's or admin's stamp
-- always; a non-admin's (or an unknown, null) stamp only once the list was approved after it
create or replace function app.price_list_stamp_replaceable(p_org uuid, p_list uuid, p_role text, p_at timestamptz) returns boolean
language sql stable security definer
set search_path = ''
as $$
  select coalesce(p_role in ('owner', 'admin'), false)
      or coalesce(p_at, '-infinity'::timestamptz) < app.price_list_last_approval(p_org, p_list)
$$;
revoke all on function app.price_list_stamp_replaceable(uuid, uuid, text, timestamptz) from public, anon, authenticated, service_role;

-- the list row: server-kept stamps; a person's pricing change of the list itself stamps them
create or replace function app.price_lists_pricing_stamp() returns trigger
language plpgsql security definer
set search_path = ''
as $$
declare
  v_role text;
begin
  if tg_op = 'UPDATE' then
    -- a non-admin's line removal (app.price_list_lines_pricing_stamp) names this list while it stamps it
    if pg_trigger_depth() > 1 and coalesce(current_setting('app.price_list_stamp', true), '') = new.id::text then
      return new;
    end if;
    new.pricing_changed_by := old.pricing_changed_by;
    new.pricing_changed_role := old.pricing_changed_role;
    new.pricing_changed_at := old.pricing_changed_at;
  else
    new.pricing_changed_by := null;
    new.pricing_changed_role := null;
    new.pricing_changed_at := null;
  end if;
  if auth.uid() is not null
     and (tg_op = 'INSERT'
          or new.valid_from is distinct from old.valid_from
          or new.valid_to is distinct from old.valid_to
          or new.prices_include_vat is distinct from old.prices_include_vat
          or (new.is_active and not old.is_active)) then
    v_role := app.membership_role(new.organization_id)::text;
    if tg_op = 'UPDATE' then
      perform app.price_list_changer_note(new.organization_id, new.id, auth.uid());
    end if;
    -- an owner's or admin's edit does not replace a non-admin's stamp the list was not approved after (item 2)
    if tg_op = 'INSERT' or coalesce(v_role, '') not in ('owner', 'admin')
       or app.price_list_stamp_replaceable(new.organization_id, new.id, old.pricing_changed_role, old.pricing_changed_at) then
      new.pricing_changed_by := auth.uid();
      new.pricing_changed_role := v_role;
      new.pricing_changed_at := clock_timestamp();
    end if;
  end if;
  return new;
end;
$$;
revoke all on function app.price_lists_pricing_stamp() from public, anon, authenticated, service_role;
create or replace trigger price_lists_zz_pricing_stamp before insert or update on public.price_lists
  for each row execute function app.price_lists_pricing_stamp();

create or replace function app.price_lists_note_creator() returns trigger
language plpgsql security definer
set search_path = ''
as $$
begin
  if auth.uid() is not null then
    perform app.price_list_changer_note(new.organization_id, new.id, auth.uid());
  end if;
  return null;
end;
$$;
revoke all on function app.price_lists_note_creator() from public, anon, authenticated, service_role;
create or replace trigger price_lists_zz_note_creator after insert on public.price_lists
  for each row execute function app.price_lists_note_creator();

-- a line row: server-kept stamps; a person's insert or pricing change stamps the line itself (named to fire after
-- price_list_lines_vat, which sets the line's VAT mode)
create or replace function app.price_list_lines_line_stamp() returns trigger
language plpgsql security definer
set search_path = ''
as $$
declare
  v_role text;
  v_price boolean;
begin
  if tg_op = 'UPDATE' then
    -- a catalog editor's price change of the line's product (app.products_price_list_restamp) stamps it as given
    if pg_trigger_depth() > 1 and coalesce(current_setting('app.price_list_line_restamp', true), '') = new.product_id::text then
      return new;
    end if;
    new.pricing_changed_by := old.pricing_changed_by;
    new.pricing_changed_role := old.pricing_changed_role;
    new.pricing_changed_at := old.pricing_changed_at;
  else
    new.pricing_changed_by := null;
    new.pricing_changed_role := null;
    new.pricing_changed_at := null;
  end if;
  if auth.uid() is null then
    return new;
  end if;
  if tg_op = 'UPDATE'
     and (new.product_id, new.min_quantity, new.price_agorot, new.discount_bp, new.price_includes_vat, new.price_list_id)
         is not distinct from (old.product_id, old.min_quantity, old.price_agorot, old.discount_bp, old.price_includes_vat,
                               old.price_list_id) then
    return new;
  end if;
  v_role := app.membership_role(new.organization_id)::text;
  perform app.price_list_changer_note(new.organization_id, new.price_list_id, auth.uid());
  if tg_op = 'UPDATE' and coalesce(v_role, '') in ('owner', 'admin') then
    -- second review, item 2: an owner's or admin's edit keeps a non-admin's stamp unless it changes the price, the
    -- discount or the VAT mode AND the list was approved after that stamp (or the stamp is an owner's or admin's)
    v_price := (new.price_agorot, new.discount_bp, new.price_includes_vat)
               is distinct from (old.price_agorot, old.discount_bp, old.price_includes_vat);
    if not v_price
       or not app.price_list_stamp_replaceable(new.organization_id, new.price_list_id, old.pricing_changed_role,
                                               old.pricing_changed_at) then
      return new;
    end if;
  end if;
  new.pricing_changed_by := auth.uid();
  new.pricing_changed_role := v_role;
  new.pricing_changed_at := clock_timestamp();
  return new;
end;
$$;
revoke all on function app.price_list_lines_line_stamp() from public, anon, authenticated, service_role;
create or replace trigger price_list_lines_zz_line_stamp before insert or update on public.price_list_lines
  for each row execute function app.price_list_lines_line_stamp();

-- a person's removal of a line: the fingerprint changes (the approval is void); a non-admin's removal also stamps the
-- list's own fields, so every remaining line is measured again
create or replace function app.price_list_lines_pricing_stamp() returns trigger
language plpgsql security definer
set search_path = ''
as $$
declare
  v_role text;
begin
  if auth.uid() is null or tg_op <> 'DELETE' then
    return null;
  end if;
  perform app.price_list_changer_note(old.organization_id, old.price_list_id, auth.uid());
  v_role := app.membership_role(old.organization_id)::text;
  if v_role in ('owner', 'admin') then
    return null;
  end if;
  perform set_config('app.price_list_stamp', old.price_list_id::text, true);
  update public.price_lists l
     set pricing_changed_by = auth.uid(),
         pricing_changed_role = v_role,
         pricing_changed_at = clock_timestamp()
   where l.organization_id = old.organization_id and l.id = old.price_list_id;
  perform set_config('app.price_list_stamp', '', true);
  return null;
end;
$$;
revoke all on function app.price_list_lines_pricing_stamp() from public, anon, authenticated, service_role;
create or replace trigger price_list_lines_pricing_stamp after delete on public.price_list_lines
  for each row execute function app.price_list_lines_pricing_stamp();

-- second review, item 3: a person's change of a product's catalog price inputs (price, price_includes_vat, vat_kind) notes
-- them as a changer of every list holding the product, and a non-admin's change also stamps those lines as theirs, so the
-- lines are measured again (a fixed price an admin set at the old catalog price may now be a deep discount)
create or replace function app.products_price_list_restamp() returns trigger
language plpgsql security definer
set search_path = ''
as $$
declare
  v_role text;
  v_list uuid;
begin
  if auth.uid() is null
     or (new.price_agorot, new.price_includes_vat, new.vat_kind)
        is not distinct from (old.price_agorot, old.price_includes_vat, old.vat_kind) then
    return null;
  end if;
  v_role := app.membership_role(new.organization_id)::text;
  -- the affected lists for share (a decision holds its list for update), then the changer notes
  perform 1 from public.price_lists l
   where l.organization_id = new.organization_id
     and l.id in (select t.price_list_id from public.price_list_lines t
                   where t.organization_id = new.organization_id and t.product_id = new.id)
   order by l.id
     for share;
  for v_list in
    select distinct t.price_list_id from public.price_list_lines t
     where t.organization_id = new.organization_id and t.product_id = new.id
  loop
    perform app.price_list_changer_note(new.organization_id, v_list, auth.uid());
  end loop;
  if coalesce(v_role, '') not in ('owner', 'admin') then
    perform set_config('app.price_list_line_restamp', new.id::text, true);
    update public.price_list_lines t
       set pricing_changed_by = auth.uid(),
           pricing_changed_role = v_role,
           pricing_changed_at = clock_timestamp()
     where t.organization_id = new.organization_id and t.product_id = new.id;
    perform set_config('app.price_list_line_restamp', '', true);
  end if;
  return null;
end;
$$;
revoke all on function app.products_price_list_restamp() from public, anon, authenticated, service_role;
create or replace trigger products_zz_price_list_restamp after update of price_agorot, price_includes_vat, vat_kind
  on public.products for each row execute function app.products_price_list_restamp();

-- the list's pricing, for its approval: its own fields, its lines and the catalog price inputs of their products
create or replace function app.price_list_fingerprint(p_org uuid, p_list uuid) returns text
language sql stable security definer
set search_path = ''
as $$
  select encode(sha256(convert_to(jsonb_build_object(
    'list', (select jsonb_build_array(l.valid_from, l.valid_to, l.prices_include_vat, l.pricing_changed_at)
               from public.price_lists l where l.organization_id = p_org and l.id = p_list),
    'lines', coalesce((select jsonb_agg(jsonb_build_array(t.product_id, t.min_quantity, t.price_agorot, t.discount_bp,
                                                         t.price_includes_vat, p.price_agorot, p.price_includes_vat, p.vat_kind)
                                        order by t.product_id, t.min_quantity, t.id)
                         from public.price_list_lines t
                         left join public.products p on p.organization_id = t.organization_id and p.id = t.product_id
                        where t.organization_id = p_org and t.price_list_id = p_list), '[]'::jsonb)
  )::text, 'UTF8')), 'hex');
$$;
revoke all on function app.price_list_fingerprint(uuid, uuid) from public, anon, authenticated, service_role;

-- the list's measured discount, in basis points (not rounded): the largest any of its MEASURED lines gives against the
-- product's catalog price (a discount line: its bp; a fixed price: the gap to the catalog price carried into the line's
-- VAT mode at the business's rate today). Measured: every line when a non-admin (or nobody known) last changed the list's
-- own fields, else the lines a non-admin (or nobody known) last changed.
create or replace function app.price_list_discount(p_org uuid, p_list uuid) returns numeric
language sql stable security definer
set search_path = ''
as $$
  select coalesce(max(case when t.discount_bp is not null then t.discount_bp::numeric
                           when c.catalog > 0 and t.price_agorot < c.catalog then (c.catalog - t.price_agorot)::numeric * 10000 / c.catalog
                           else 0 end), 0)
    from public.price_lists l
    join public.price_list_lines t on t.organization_id = l.organization_id and t.price_list_id = l.id
    join public.products p on p.organization_id = t.organization_id and p.id = t.product_id
    cross join lateral (select app.product_line_price(p.price_agorot, p.vat_kind = 'taxable' and coalesce(p.price_includes_vat, false),
                                                      p.vat_kind, t.price_includes_vat,
                                                      greatest(coalesce(app.org_document_vat_rate(p_org,
                                                        (now() at time zone app.intake_zone((select o.timezone from public.organizations o
                                                                                              where o.id = p_org)))::date), 0), 0))
                          as catalog) c
   where l.organization_id = p_org and l.id = p_list
     and (coalesce(l.pricing_changed_role, '') not in ('owner', 'admin')
          or coalesce(t.pricing_changed_role, '') not in ('owner', 'admin'))
$$;
revoke all on function app.price_list_discount(uuid, uuid) from public, anon, authenticated, service_role;

-- the discount rules a list's measured discount passes (any sender role: the approval is for the list, not a person);
-- [] without the key, or when nothing a non-admin wrote is measured (569 ב)
create or replace function app.price_list_steps(p_org uuid, p_list uuid) returns jsonb
language plpgsql stable security definer
set search_path = ''
as $$
declare
  v_bp numeric;
begin
  if not coalesce(app.org_has_feature(p_org, 'approvals'), false) then
    return '[]'::jsonb;
  end if;
  v_bp := app.price_list_discount(p_org, p_list);
  return coalesce((
    select jsonb_agg(jsonb_build_object(
             'rule_id', r.id, 'kind', r.kind, 'threshold_bp', r.threshold_bp, 'threshold_agorot', r.threshold_agorot,
             'approver_kind', r.approver_kind, 'approver_role', r.approver_role, 'approver_user_id', r.approver_user_id,
             'approved_by', null, 'approved_at', null) order by r.created_at, r.id)
      from public.approval_rules r
     where r.organization_id = p_org and r.is_active and r.kind = 'quote_discount' and v_bp > r.threshold_bp), '[]'::jsonb);
end;
$$;
revoke all on function app.price_list_steps(uuid, uuid) from public, anon, authenticated, service_role;

-- approved now: no step needed, or an approved request of its current fingerprint
create or replace function app.price_list_approved(p_org uuid, p_list uuid) returns boolean
language plpgsql stable security definer
set search_path = ''
as $$
declare
  v_steps jsonb := app.price_list_steps(p_org, p_list);
begin
  return jsonb_array_length(v_steps) = 0
      or app.approval_valid(p_org, 'price_list', p_list, app.price_list_fingerprint(p_org, p_list), v_steps);
end;
$$;
revoke all on function app.price_list_approved(uuid, uuid) from public, anon, authenticated, service_role;

-- review of 575 ב, item 3 (second review, item 4): whether p_user is in the set of the list's changers since its last
-- approval (app.price_list_changers: lines, the list's own fields, removals, its products' catalog prices); an owner or
-- admin is never held back
create or replace function app.price_list_changed_by(p_org uuid, p_list uuid, p_user uuid) returns boolean
language sql stable security definer
set search_path = ''
as $$
  select p_user is not null
     and not exists (select 1 from public.memberships m
                      where m.organization_id = p_org and m.user_id = p_user and m.status = 'active'
                        and m.role in ('owner', 'admin'))
     and exists (select 1 from app.price_list_changers c
                  where c.organization_id = p_org and c.price_list_id = p_list and c.user_id = p_user
                    and c.changed_at > app.price_list_last_approval(p_org, p_list))
$$;
revoke all on function app.price_list_changed_by(uuid, uuid, uuid) from public, anon, authenticated, service_role;

-- who may decide a step of a given request: app.approval_may_decide, and for a price list never someone who changed it
-- since its last approval (item 3)
create or replace function app.approval_user_may_decide(p_org uuid, p_type text, p_list uuid, p_step jsonb, p_requester uuid,
                                                        p_user uuid) returns boolean
language sql stable security definer
set search_path = ''
as $$
  select app.approval_may_decide(p_org, p_step, p_requester, p_user)
     and not (p_type = 'price_list' and app.price_list_changed_by(p_org, p_list, p_user))
$$;
revoke all on function app.approval_user_may_decide(uuid, text, uuid, jsonb, uuid, uuid) from public, anon, authenticated, service_role;

-- for the select policy of approval_requests (item 4): whether the caller is an approver any step of a request names
-- (whether or not that step is decided). Definer, granted to authenticated for the policy; answers for auth.uid() only.
create or replace function app.approval_request_approver(p_org uuid, p_steps jsonb, p_requester uuid) returns boolean
language sql stable security definer
set search_path = ''
as $$
  select auth.uid() is not null
     and exists (select 1 from jsonb_array_elements(case when jsonb_typeof(p_steps) = 'array' then p_steps else '[]'::jsonb end) s
                  where app.approval_may_decide(p_org, s.value - 'approved_by', p_requester, auth.uid()))
$$;
revoke all on function app.approval_request_approver(uuid, jsonb, uuid) from public, anon;
grant execute on function app.approval_request_approver(uuid, jsonb, uuid) to authenticated;

-- ----------------------------------------------------------------------------
-- The one reference price (owner (575) ב), for quote, order and deal lines
-- ----------------------------------------------------------------------------
-- A product line's reference is the product's CATALOG price, carried into the document's VAT mode at its rate
-- (app.product_line_price, PL-03's productPriceFor); the customer's list never lowers it. Except: when the line names the
-- subject's CUSTOMER'S OWN list (app.approval_customer_list: PL-03's order, the contact's list, else that contact's
-- company's, else the subject's company's; active and valid on the day; review of 575 ב, item 1: only owners, admins and
-- catalog editors decide which customer gets which list), that list is approved now (app.price_list_approved), and the
-- line's unit price is not below what the list gives for the product and quantity (the tier with the largest min_quantity
-- not above it: a fixed price in its own VAT mode, or a discount off the product's price), the reference is that list
-- price. Any other list on the line leaves the catalog reference. Null for a free line. For quotes, orders and deals the
-- day is the day of the check, today in the business's zone (second review, item 5). The customer's tiers leave out
-- records in the bin, and the subject's company counts only without a contact or as that contact's own company (item 1).
create or replace function app.approval_customer_list(p_org uuid, p_contact uuid, p_company uuid, p_day date) returns uuid
language sql stable security definer
set search_path = ''
as $$
  select l.id
    from (select 1 as n, c.price_list_id as id
            from public.contacts c
           where c.organization_id = p_org and c.id = p_contact and c.deleted_at is null
          union all
          select 2, co.price_list_id
            from public.contacts c
            join public.companies co on co.organization_id = c.organization_id and co.id = c.company_id
           where c.organization_id = p_org and c.id = p_contact and c.deleted_at is null and co.deleted_at is null
          union all
          -- the subject's company only when the subject has no contact, or it is the live (not binned) contact's own
          -- company (second review, item 1: a company a person put on a draft never lends its list; a binned contact
          -- lends none)
          select 3, co.price_list_id
            from public.companies co
           where co.organization_id = p_org and co.id = p_company and co.deleted_at is null
             and (p_contact is null
                  or exists (select 1 from public.contacts c
                              where c.organization_id = p_org and c.id = p_contact and c.company_id = p_company
                                and c.deleted_at is null))) x
    join public.price_lists l on l.organization_id = p_org and l.id = x.id
   where l.is_active
     and (l.valid_from is null or l.valid_from <= p_day)
     and (l.valid_to is null or l.valid_to >= p_day)
   order by x.n
   limit 1
$$;
revoke all on function app.approval_customer_list(uuid, uuid, uuid, date) from public, anon, authenticated, service_role;

create or replace function app.approval_reference_price(p_org uuid, p_product uuid, p_line_list uuid, p_quantity numeric,
                                                        p_unit bigint, p_day date, p_mode boolean, p_rate integer,
                                                        p_contact uuid, p_company uuid) returns bigint
language plpgsql stable security definer
set search_path = ''
as $$
declare
  v_base bigint;
  v_base_incl boolean;
  v_kind text;
  v_rate integer := greatest(coalesce(p_rate, 0), 0);
  v_mode boolean := coalesce(p_mode, false);
  v_catalog bigint;
  v_tier record;
  v_list_price bigint;
begin
  if p_product is null then
    return null;
  end if;
  select p.price_agorot, p.price_includes_vat, p.vat_kind into v_base, v_base_incl, v_kind
    from public.products p where p.organization_id = p_org and p.id = p_product;
  if not found or v_base is null then
    return null;
  end if;
  v_base_incl := v_kind = 'taxable' and coalesce(v_base_incl, false);
  v_catalog := app.product_line_price(v_base, v_base_incl, v_kind, v_mode, v_rate);
  if p_line_list is null or not app.org_has_feature(p_org, 'price_lists')
     or p_line_list is distinct from app.approval_customer_list(p_org, p_contact, p_company, p_day) then
    return v_catalog;
  end if;
  select t.price_agorot, t.discount_bp, t.price_includes_vat into v_tier
    from public.price_list_lines t
   where t.organization_id = p_org and t.price_list_id = p_line_list
     and t.product_id = p_product and t.min_quantity <= p_quantity
   order by t.min_quantity desc, t.id
   limit 1;
  if not found then
    return v_catalog;
  end if;
  if v_tier.price_agorot is not null then
    v_list_price := app.product_line_price(v_tier.price_agorot, v_kind = 'taxable' and coalesce(v_tier.price_includes_vat, false),
                                           v_kind, v_mode, v_rate);
  elsif v_tier.discount_bp is not null then
    v_list_price := app.product_line_price(app.price_list_discounted(v_base, v_tier.discount_bp), v_base_incl, v_kind, v_mode, v_rate);
  else
    return v_catalog;
  end if;
  if p_unit >= v_list_price and app.price_list_approved(p_org, p_line_list) then
    return v_list_price;
  end if;
  return v_catalog;
end;
$$;
revoke all on function app.approval_reference_price(uuid, uuid, uuid, numeric, bigint, date, boolean, integer, uuid, uuid)
  from public, anon, authenticated, service_role;

-- 021421's quote reference, now the one rule
create or replace function app.quote_line_reference_price(p_quote public.quotes, p_line public.quote_lines) returns bigint
language sql stable security definer
set search_path = ''
as $$
  select app.approval_reference_price(p_quote.organization_id, p_line.product_id, p_line.price_list_id, p_line.quantity,
                                      p_line.unit_price_agorot,
                                      (now() at time zone app.intake_zone((select o.timezone from public.organizations o
                                                                           where o.id = p_quote.organization_id)))::date,
                                      p_quote.prices_include_vat,
                                      greatest(coalesce(p_quote.vat_rate_bp, 0), 0), p_quote.contact_id, p_quote.company_id)
$$;
revoke all on function app.quote_line_reference_price(public.quotes, public.quote_lines) from public, anon, authenticated, service_role;

-- read: the requester, owners and admins, and whoever reads the subject (its own select policy, under the caller's RLS);
-- a price-list request (review of 575 ב, item 4) only the requester, owners and admins, catalog editors
-- (app.can_edit_catalog) and the approvers its steps name (app.approval_request_approver)
alter policy approval_requests_select on public.approval_requests
  using (app.is_member(organization_id)
         and (requested_by = auth.uid()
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

-- ----------------------------------------------------------------------------
-- Who sets a customer's price list (owner (575) ב): owners, admins and holders of the catalog-edit permission
-- ----------------------------------------------------------------------------
-- A person's insert with a price list, or change of it (clearing included), on a contact or company; invoker (current_user
-- tells a person; a server write, a merge, is not judged); an outsider is left to RLS.
create or replace function app.customer_price_list_rights() returns trigger
language plpgsql security invoker
set search_path = ''
as $$
begin
  if current_user <> 'authenticated' or not app.is_member(new.organization_id) then
    return new;
  end if;
  if (tg_op = 'INSERT' and new.price_list_id is not null)
     or (tg_op = 'UPDATE' and new.price_list_id is distinct from old.price_list_id) then
    if not (app.is_admin(new.organization_id) or app.can_edit_catalog(new.organization_id)) then
      raise exception 'only owners, admins and catalog editors set a customer''s price list' using errcode = 'P0001',
        hint = 'customer_price_list:forbidden';
    end if;
  end if;
  return new;
end;
$$;
revoke all on function app.customer_price_list_rights() from public, anon, authenticated, service_role;
create or replace trigger contacts_price_list_rights before insert or update of price_list_id on public.contacts
  for each row execute function app.customer_price_list_rights();
create or replace trigger companies_price_list_rights before insert or update of price_list_id on public.companies
  for each row execute function app.customer_price_list_rights();

-- ----------------------------------------------------------------------------
-- The measures: gross, given (with below), below, net, readable (as app.quote_discount_parts)
-- ----------------------------------------------------------------------------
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
begin
  gross := 0; given := 0; below := 0; net := 0; readable := false;
  select coalesce(jsonb_agg(jsonb_build_object(
           'quantity', l.quantity, 'unit_price_agorot', l.unit_price_agorot, 'discount_bp', l.discount_bp,
           'discount_agorot', l.discount_agorot, 'vat_exempt', l.vat_exempt) order by l.position, l.id), '[]'::jsonb),
         coalesce(sum(greatest(round((coalesce(app.approval_reference_price(p_order.organization_id, l.product_id, l.price_list_id,
                                                                            l.quantity, l.unit_price_agorot, v_day,
                                                                            p_order.prices_include_vat, p_order.vat_rate_bp,
                                                                            p_order.contact_id, p_order.company_id),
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

-- A deal's measure over a given set of lines (p_lines: [{product_id, price_list_id, quantity, unit_price_agorot,
-- discount_bp, discount_agorot, vat_exempt, price_includes_vat, n}]). p_contact / p_company: the deal's customer, whose
-- own approved list is the only list a line may be priced from without counting (app.approval_reference_price).
create or replace function app.deal_discount_parts_of(p_org uuid, p_lines jsonb, p_contact uuid, p_company uuid,
                                                      out gross numeric, out given numeric, out below numeric, out net numeric,
                                                      out readable boolean)
language plpgsql stable security definer
set search_path = ''
as $$
declare
  v_lines jsonb;
  v_totals jsonb;
  v_mode boolean;
  v_day date;
  v_rate integer;
begin
  gross := 0; given := 0; below := 0; net := 0; readable := false;
  v_day := (now() at time zone app.intake_zone((select o.timezone from public.organizations o where o.id = p_org)))::date;
  v_rate := coalesce(app.org_document_vat_rate(p_org, v_day), 0);
  select coalesce(bool_or((e.value ->> 'price_includes_vat')::boolean), false) into v_mode
    from jsonb_array_elements(coalesce(p_lines, '[]'::jsonb)) e;
  select coalesce(jsonb_agg(jsonb_build_object(
           'quantity', (e.value ->> 'quantity')::numeric, 'unit_price_agorot', (e.value ->> 'unit_price_agorot')::bigint,
           'discount_bp', (e.value ->> 'discount_bp')::integer, 'discount_agorot', (e.value ->> 'discount_agorot')::bigint,
           'vat_exempt', coalesce((e.value ->> 'vat_exempt')::boolean, false)) order by (e.value ->> 'n')::numeric), '[]'::jsonb),
         coalesce(sum(greatest(round((coalesce(app.approval_reference_price(p_org, (e.value ->> 'product_id')::uuid,
                                                                            (e.value ->> 'price_list_id')::uuid,
                                                                            (e.value ->> 'quantity')::numeric,
                                                                            (e.value ->> 'unit_price_agorot')::bigint,
                                                                            v_day, v_mode, v_rate, p_contact, p_company),
                                               (e.value ->> 'unit_price_agorot')::bigint)
                                      - (e.value ->> 'unit_price_agorot')::bigint)::numeric
                                     * (e.value ->> 'quantity')::numeric), 0)), 0)
    into v_lines, below
    from jsonb_array_elements(coalesce(p_lines, '[]'::jsonb)) e;
  begin
    v_totals := app.document_totals(v_lines, v_rate, v_mode, null, null);
  exception when sqlstate '22023' then
    return;
  end;
  select coalesce(sum((e.value ->> 'amount_agorot')::numeric), 0) into gross from jsonb_array_elements(v_totals -> 'lines') e;
  given := greatest(gross - (v_totals ->> 'subtotal_agorot')::numeric, 0) + below;
  gross := gross + below;
  net := (v_totals ->> 'net_total_agorot')::numeric;
  readable := true;
end;
$$;
revoke all on function app.deal_discount_parts_of(uuid, jsonb, uuid, uuid) from public, anon, authenticated, service_role;

-- a deal's lines as app.deal_discount_parts_of reads them
create or replace function app.deal_lines_json(p_org uuid, p_deal uuid) returns jsonb
language sql stable security definer
set search_path = ''
as $$
  select coalesce(jsonb_agg(jsonb_build_object(
           'id', l.id, 'product_id', l.product_id, 'price_list_id', l.price_list_id, 'quantity', l.quantity,
           'unit_price_agorot', l.unit_price_agorot, 'discount_bp', l.discount_bp, 'discount_agorot', l.discount_agorot,
           'vat_exempt', l.vat_exempt, 'price_includes_vat', l.price_includes_vat, 'n', l.position::numeric * 1e9)
         order by l.position, l.id), '[]'::jsonb)
    from public.deal_lines l
   where l.organization_id = p_org and l.deal_id = p_deal
$$;
revoke all on function app.deal_lines_json(uuid, uuid) from public, anon, authenticated, service_role;

-- p_contact / p_company: the deal's customer as the write that judges it leaves it (a won move may change the contact)
create or replace function app.deal_discount_parts(p_org uuid, p_deal uuid, p_contact uuid, p_company uuid,
                                                   out gross numeric, out given numeric, out below numeric, out net numeric,
                                                   out readable boolean)
language sql stable security definer
set search_path = ''
as $$
  select p.gross, p.given, p.below, p.net, p.readable
    from app.deal_discount_parts_of(p_org, app.deal_lines_json(p_org, p_deal), p_contact, p_company) p
$$;
revoke all on function app.deal_discount_parts(uuid, uuid, uuid, uuid) from public, anon, authenticated, service_role;

-- The steps (rule snapshots) that apply to a subject measured so, for a sender of this role: [] without the key, for an
-- owner, admin, viewer or nobody (569 ב). p_amount: whether quote_amount rules apply (orders yes, deals no).
create or replace function app.approval_rule_steps(p_org uuid, p_role text, p_gross numeric, p_given numeric, p_net numeric,
                                                   p_readable boolean, p_amount boolean) returns jsonb
language sql stable security definer
set search_path = ''
as $$
  select case
    when p_role is null or p_role not in ('manager', 'member') or not coalesce(app.org_has_feature(p_org, 'approvals'), false)
      then '[]'::jsonb
    else coalesce((
      select jsonb_agg(jsonb_build_object(
               'rule_id', r.id, 'kind', r.kind, 'threshold_bp', r.threshold_bp, 'threshold_agorot', r.threshold_agorot,
               'approver_kind', r.approver_kind, 'approver_role', r.approver_role, 'approver_user_id', r.approver_user_id,
               'approved_by', null, 'approved_at', null) order by r.kind, r.created_at, r.id)
        from public.approval_rules r
       where r.organization_id = p_org and r.is_active and p_role = any (r.requester_roles)
         and (r.kind = 'quote_discount' or p_amount)
         and ((r.kind = 'quote_discount' and p_gross > 0 and p_given * 10000 > r.threshold_bp::numeric * p_gross)
              or (r.kind = 'quote_amount' and p_net > r.threshold_agorot)
              or not coalesce(p_readable, false))), '[]'::jsonb)
  end
$$;
revoke all on function app.approval_rule_steps(uuid, text, numeric, numeric, numeric, boolean, boolean)
  from public, anon, authenticated, service_role;

-- ----------------------------------------------------------------------------
-- The fingerprints (pricing inputs only, owner (563) ב)
-- ----------------------------------------------------------------------------
create or replace function app.order_approval_fingerprint(p_order public.orders) returns text
language sql stable security definer
set search_path = ''
as $$
  select encode(sha256(convert_to(jsonb_build_object(
    'mode', jsonb_build_array(p_order.prices_include_vat, p_order.no_vat_reason),
    'discount', jsonb_build_array(p_order.discount_bp, p_order.discount_agorot),
    'lines', coalesce((select jsonb_agg(jsonb_build_array(l.id, l.product_id, l.quantity, l.unit_price_agorot, l.discount_bp,
                                                         l.discount_agorot, l.vat_exempt, l.billing) order by l.id)
                         from public.order_lines l
                        where l.organization_id = p_order.organization_id and l.order_id = p_order.id
                          and l.kind = 'item'), '[]'::jsonb)
  )::text, 'UTF8')), 'hex');
$$;
revoke all on function app.order_approval_fingerprint(public.orders) from public, anon, authenticated, service_role;

create or replace function app.deal_approval_fingerprint(p_org uuid, p_deal uuid) returns text
language sql stable security definer
set search_path = ''
as $$
  select encode(sha256(convert_to(jsonb_build_object(
    'lines', coalesce((select jsonb_agg(jsonb_build_array(l.id, l.product_id, l.quantity, l.unit_price_agorot, l.discount_bp,
                                                         l.discount_agorot, l.vat_exempt, l.billing, l.price_includes_vat)
                                        order by l.id)
                         from public.deal_lines l
                        where l.organization_id = p_org and l.deal_id = p_deal), '[]'::jsonb)
  )::text, 'UTF8')), 'hex');
$$;
revoke all on function app.deal_approval_fingerprint(uuid, uuid) from public, anon, authenticated, service_role;

-- ----------------------------------------------------------------------------
-- One view of a subject: {found, open, editable, discount_bp, amount_agorot, below_list, steps, fingerprint}
-- ----------------------------------------------------------------------------
-- open: a quote or order still a draft; a deal not in the bin and not lost; a price list always. editable: the caller may
-- edit the subject (a price list: app.can_edit_catalog).
create or replace function app.approval_subject(p_org uuid, p_type text, p_id uuid, p_role text) returns jsonb
language plpgsql stable security definer
set search_path = ''
as $$
declare
  v_quote public.quotes;
  v_order public.orders;
  v_deal public.deals;
  v_need jsonb;
  v_parts record;
  v_bp numeric;
begin
  if p_type = 'quote' then
    select * into v_quote from public.quotes q where q.organization_id = p_org and q.id = p_id;
    if not found then
      return jsonb_build_object('found', false);
    end if;
    v_need := app.quote_approval_needs(v_quote, p_role);
    return v_need || jsonb_build_object('found', true, 'open', v_quote.status = 'draft',
      'editable', app.quote_editable(p_org, v_quote.deal_id, v_quote.contact_id),
      'fingerprint', app.quote_approval_fingerprint(v_quote));
  elsif p_type = 'order' then
    select * into v_order from public.orders o where o.organization_id = p_org and o.id = p_id;
    if not found then
      return jsonb_build_object('found', false);
    end if;
    select * into v_parts from app.order_discount_parts(v_order);
    return jsonb_build_object('found', true, 'open', v_order.status = 'draft',
      'editable', app.order_editable(p_org, v_order.deal_id, v_order.contact_id, v_order.company_id),
      'discount_bp', case when v_parts.gross > 0 then least(round(v_parts.given * 10000 / v_parts.gross), 10000)::integer else 0 end,
      'amount_agorot', v_parts.net::bigint, 'below_list', v_parts.below > 0,
      'steps', app.approval_rule_steps(p_org, p_role, v_parts.gross, v_parts.given, v_parts.net, v_parts.readable, true),
      'fingerprint', app.order_approval_fingerprint(v_order));
  elsif p_type = 'deal' then
    select * into v_deal from public.deals d where d.organization_id = p_org and d.id = p_id;
    if not found then
      return jsonb_build_object('found', false);
    end if;
    select * into v_parts from app.deal_discount_parts(p_org, p_id, v_deal.contact_id, v_deal.company_id);
    return jsonb_build_object('found', true, 'open', v_deal.deleted_at is null and v_deal.status <> 'lost',
      'editable', app.quote_editable(p_org, p_id, null),
      'discount_bp', case when v_parts.gross > 0 then least(round(v_parts.given * 10000 / v_parts.gross), 10000)::integer else 0 end,
      'amount_agorot', v_parts.net::bigint, 'below_list', v_parts.below > 0,
      'steps', app.approval_rule_steps(p_org, p_role, v_parts.gross, v_parts.given, v_parts.net, v_parts.readable, false),
      'fingerprint', app.deal_approval_fingerprint(p_org, p_id));
  elsif p_type = 'price_list' then
    -- owner (575) ב: the list itself; asked by whoever edits the catalog; no amount
    if not exists (select 1 from public.price_lists l where l.organization_id = p_org and l.id = p_id) then
      return jsonb_build_object('found', false);
    end if;
    v_bp := app.price_list_discount(p_org, p_id);
    return jsonb_build_object('found', true, 'open', true,
      'editable', coalesce(app.can_edit_catalog(p_org), false),
      'discount_bp', least(round(v_bp), 10000)::integer, 'amount_agorot', 0, 'below_list', false,
      'steps', app.price_list_steps(p_org, p_id),
      'fingerprint', app.price_list_fingerprint(p_org, p_id));
  end if;
  return jsonb_build_object('found', false);
end;
$$;
revoke all on function app.approval_subject(uuid, text, uuid, text) from public, anon, authenticated, service_role;

-- an approved request of this subject and fingerprint whose steps name every rule of p_steps
create or replace function app.approval_valid(p_org uuid, p_type text, p_id uuid, p_fingerprint text, p_steps jsonb) returns boolean
language sql stable security definer
set search_path = ''
as $$
  select exists (
    select 1 from public.approval_requests r
     where r.organization_id = p_org and r.status = 'approved' and r.subject_type = p_type
       and ((p_type = 'quote' and r.quote_id = p_id) or (p_type = 'order' and r.order_id = p_id)
            or (p_type = 'deal' and r.deal_id = p_id) or (p_type = 'price_list' and r.price_list_id = p_id))
       and r.fingerprint = p_fingerprint
       and not exists (
         select 1 from jsonb_array_elements(coalesce(p_steps, '[]'::jsonb)) s
          where not exists (select 1 from jsonb_array_elements(r.steps) a where a.value ->> 'rule_id' = s.value ->> 'rule_id')))
$$;
revoke all on function app.approval_valid(uuid, text, uuid, text, jsonb) from public, anon, authenticated, service_role;

-- the request's subject: its type and id
create or replace function app.approval_request_subject(p_request public.approval_requests) returns uuid
language sql immutable
set search_path = ''
as $$
  select coalesce(p_request.quote_id, p_request.order_id, p_request.deal_id, p_request.price_list_id)
$$;
revoke all on function app.approval_request_subject(public.approval_requests) from public, anon, authenticated, service_role;

-- ----------------------------------------------------------------------------
-- Orders: confirming a manual draft (020620's body plus the marked lines)
-- ----------------------------------------------------------------------------
create or replace function public.order_confirm(p_org uuid, p_order uuid) returns jsonb
language plpgsql security definer
set search_path = ''
as $$
declare
  v_order public.orders;
  v_need jsonb;
begin
  select * into v_order from public.orders o where o.organization_id = p_org and o.id = p_order for update;
  if not found or not app.order_editable(p_org, v_order.deal_id, v_order.contact_id, v_order.company_id) then
    raise exception 'not permitted' using errcode = '42501';
  end if;
  if not app.org_has_feature(p_org, 'orders') then
    raise exception 'orders are not in this plan' using errcode = 'P0001', hint = 'feature:orders';
  end if;
  if v_order.status <> 'draft' then
    raise exception 'the order was already confirmed' using errcode = 'P0001', hint = 'order:frozen';
  end if;
  -- ORD-04: a payment schedule, when the order has one, adds up to exactly 100% when it is confirmed (quote_send's rule)
  if exists (select 1 from public.order_payment_steps s where s.organization_id = p_org and s.order_id = p_order)
     and (select sum(s.percent_bp) from public.order_payment_steps s where s.organization_id = p_org and s.order_id = p_order) <> 10000 then
    raise exception 'the payment schedule must add up to 100%%' using errcode = 'P0001', hint = 'order:schedule_total';
  end if;
  -- APR / DSC-02 (owner (572) ב): a draft above the sender's ceiling is numbered only with an approval of its current pricing
  v_need := app.approval_subject(p_org, 'order', p_order, app.membership_role(p_org)::text);
  if jsonb_array_length(v_need -> 'steps') > 0
     and not app.approval_valid(p_org, 'order', p_order, v_need ->> 'fingerprint', v_need -> 'steps') then
    raise exception 'the order needs an approval before it is confirmed' using errcode = 'P0001', hint = 'approval:order_required';
  end if;
  return jsonb_build_object('number', app.order_number(p_org, p_order));
end;
$$;
revoke all on function public.order_confirm(uuid, uuid) from public, anon;
grant execute on function public.order_confirm(uuid, uuid) to authenticated;

-- ----------------------------------------------------------------------------
-- Orders from a won deal (020585's body plus the marked lines): the deal's lines are copied, so the deal's approval counts
-- ----------------------------------------------------------------------------
create or replace function public.order_from_deal(p_org uuid, p_deal uuid) returns uuid
language plpgsql security definer
set search_path = ''
as $$
declare
  v_deal public.deals;
  v_new uuid;
  v_include boolean;
  v_need jsonb;
begin
  select * into v_deal from public.deals d where d.organization_id = p_org and d.id = p_deal for share;
  if not found or not app.quote_editable(p_org, p_deal, null) then
    raise exception 'not permitted' using errcode = '42501';
  end if;
  if not app.org_has_feature(p_org, 'orders') then
    raise exception 'orders are not in this plan' using errcode = 'P0001', hint = 'feature:orders';
  end if;
  if v_deal.status <> 'won' then
    raise exception 'an order is made from a won deal' using errcode = 'P0001', hint = 'order:deal_not_won';
  end if;
  -- a deal with an accepted quote is ordered through that quote
  if exists (select 1 from public.quotes q where q.organization_id = p_org and q.deal_id = p_deal and q.status = 'accepted') then
    raise exception 'the deal has an accepted quote' using errcode = 'P0001', hint = 'order:use_quote';
  end if;
  perform pg_advisory_xact_lock(hashtextextended('order_from_deal:' || p_deal::text, 0));
  -- one order from the deal while it is not cancelled (a second click makes nothing)
  if exists (select 1 from public.orders o
              where o.organization_id = p_org and o.deal_id = p_deal and o.source = 'deal' and o.status <> 'cancelled') then
    raise exception 'the deal already has an order' using errcode = 'P0001', hint = 'order:exists';
  end if;
  if v_deal.contact_id is null and v_deal.company_id is null then
    raise exception 'an order needs a contact or a company' using errcode = 'P0001', hint = 'order:customer';
  end if;
  if not exists (select 1 from public.deal_lines l where l.organization_id = p_org and l.deal_id = p_deal) then
    raise exception 'an order needs a line' using errcode = 'P0001', hint = 'order:empty';
  end if;
  -- APR / DSC-02 (owner (572) ב): the deal's lines above the caller's ceiling need an approval of the deal's current lines
  v_need := app.approval_subject(p_org, 'deal', p_deal, app.membership_role(p_org)::text);
  if jsonb_array_length(v_need -> 'steps') > 0
     and not app.approval_valid(p_org, 'deal', p_deal, v_need ->> 'fingerprint', v_need -> 'steps') then
    raise exception 'the deal needs an approval' using errcode = 'P0001', hint = 'approval:deal_required',
      detail = coalesce((select r.status from public.approval_requests r
                          where r.organization_id = p_org and r.deal_id = p_deal
                          order by r.created_at desc, r.id desc limit 1), 'none');
  end if;
  -- the deal's one VAT mode (DLI-01)
  select bool_or(l.price_includes_vat) into v_include from public.deal_lines l where l.organization_id = p_org and l.deal_id = p_deal;

  perform set_config('app.order_server', 'on', true);
  insert into public.orders (organization_id, status, source, deal_id, contact_id, company_id, prices_include_vat, currency)
  values (p_org, 'draft', 'deal', p_deal, v_deal.contact_id, v_deal.company_id, coalesce(v_include, false), 'ILS')
  returning id into v_new;
  insert into public.order_lines (organization_id, order_id, position, kind, product_id, name, quantity, unit_price_agorot,
                                  discount_bp, discount_agorot, vat_exempt, billing, price_source, price_list_id,
                                  price_list_name, currency, unit_name)
  select l.organization_id, v_new, l.position, 'item', l.product_id,
         -- the deal line's description is the order line's name: trimmed first (a name holds 1..300 characters
         -- that are not all blank), else the product's name, else a neutral one
         coalesce(nullif(btrim(left(btrim(l.description), 300)), ''),
                  nullif(btrim(left((select p.name from public.products p
                                      where p.organization_id = l.organization_id and p.id = l.product_id), 300)), ''),
                  'שורה'),
         l.quantity, l.unit_price_agorot,
         l.discount_bp, l.discount_agorot, l.vat_exempt, coalesce(l.billing, 'one_time'), l.price_source,
         case when l.price_source = 'price_list' then l.price_list_id end, l.price_list_name,
         l.currency,
         (select u.name from public.products p join public.product_units u on u.organization_id = p.organization_id and u.id = p.unit_id
           where p.organization_id = l.organization_id and p.id = l.product_id)
    from public.deal_lines l
   where l.organization_id = p_org and l.deal_id = p_deal
   order by l.position, l.id;
  perform set_config('app.order_server', '', true);
  perform app.order_number(p_org, v_new);
  return v_new;
end;
$$;
revoke all on function public.order_from_deal(uuid, uuid) from public, anon;
grant execute on function public.order_from_deal(uuid, uuid) to authenticated;

-- ----------------------------------------------------------------------------
-- Winning a deal (owner (574) א)
-- ----------------------------------------------------------------------------
-- null = may win; else the status of the deal's latest request (or 'none'). Exempt: an accepted quote of this deal named
-- by app.quote_win (set only by public.quote_win_deal), the quick sale's own deal (app.quick_sale_deal, set by
-- public.quick_sale since 021374). Granted to authenticated for the invoker trigger below (schema app is not in the API).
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
                  where q.organization_id = p_org and q.id = v_quote::uuid and q.deal_id = p_deal and q.status = 'accepted') then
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
grant execute on function app.deal_won_refusal(uuid, uuid, uuid, uuid) to authenticated;

-- invoker: current_user says whether a person writes (a definer server path runs as the owner and is not judged)
create or replace function app.deals_won_approval() returns trigger
language plpgsql security invoker
set search_path = ''
as $$
declare
  v_refusal text;
begin
  if current_user <> 'authenticated' or new.status is distinct from 'won' or (tg_op = 'UPDATE' and old.status = 'won') then
    return new;
  end if;
  v_refusal := app.deal_won_refusal(new.organization_id, new.id, new.contact_id, new.company_id);
  if v_refusal is not null then
    raise exception 'the deal needs a discount approval before it is won' using errcode = 'P0001',
      hint = 'approval:deal_required', detail = v_refusal;
  end if;
  return new;
end;
$$;
revoke all on function app.deals_won_approval() from public, anon, authenticated, service_role;
-- after deals_sync_stage, _close, _entered and _loss by name (the status is the stage's by then)
create or replace trigger deals_sync_stage_won_approval before insert or update on public.deals
  for each row execute function app.deals_won_approval();

-- A person's write to a WON deal's lines (third review; replaces the ratio rule of the second review):
--   * not judged: a server write (current_user is not authenticated), an owner or admin, a business without the key, a deal
--     that is not won (read FOR SHARE, so a concurrent win is waited for), and an update that changed no column the measure
--     or the fingerprint reads (description, position, unit name ...). An FK action (a deleted price list's set-null) runs
--     as the outer user and is judged like any update: it only clears price_list_id, which is corrective (below);
--   * allowed: a purely corrective statement: no insert and no delete, and every updated row changes only in the improving
--     direction: discount_bp and discount_agorot not raised (null = 0), unit_price_agorot not lowered, price_list_id
--     unchanged or cleared, and quantity, product_id, vat_exempt, billing and price_includes_vat unchanged;
--   * allowed: the deal as it now stands needs no rule step, or holds a valid approval of its current lines (the one
--     measure of owner (575) ב, the same as approval_state / approval_request); the quote_win and quick-sale exemptions
--     of app.deal_won_refusal hold too;
--   * anything else is refused: approval:deal_required, DETAIL the latest request's status.
-- app.deal_lines_guard (definer, granted to authenticated for the invoker statement triggers below; schema app is not in
-- the API) holds the judgement; the triggers tell whether the statement is corrective from the transition tables.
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
                  where q.organization_id = p_org and q.id = v_quote::uuid and q.deal_id = p_deal and q.status = 'accepted') then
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
grant execute on function app.deal_lines_guard(uuid, uuid, boolean) to authenticated;

-- Statement triggers (one per operation, with transition tables): invoker, so current_user tells a person's write.
create or replace function app.deal_lines_won_approval() returns trigger
language plpgsql security invoker
set search_path = ''
as $$
declare
  v_row record;
  v_refusal text;
begin
  if current_user <> 'authenticated' then
    return null;
  end if;
  if tg_op = 'INSERT' then
    for v_row in select distinct n.organization_id as org, n.deal_id as deal from new_rows n loop
      v_refusal := app.deal_lines_guard(v_row.org, v_row.deal, false);
      exit when v_refusal is not null;
    end loop;
  elsif tg_op = 'UPDATE' then
    for v_row in
      select n.organization_id as org, n.deal_id as deal,
             -- corrective: every changed row only improves the price (see the comment above)
             bool_and(n.deal_id = o.deal_id
                      and coalesce(n.discount_bp, 0) <= coalesce(o.discount_bp, 0)
                      and coalesce(n.discount_agorot, 0) <= coalesce(o.discount_agorot, 0)
                      and n.unit_price_agorot >= o.unit_price_agorot
                      and (n.price_list_id is not distinct from o.price_list_id or n.price_list_id is null)
                      and n.quantity = o.quantity
                      and n.product_id is not distinct from o.product_id
                      and n.vat_exempt = o.vat_exempt
                      and n.billing is not distinct from o.billing
                      and n.price_includes_vat = o.price_includes_vat) as corrective
        from new_rows n
        join old_rows o on o.id = n.id
       -- only the columns the measure and the fingerprint read
       where (n.deal_id, n.product_id, n.price_list_id, n.quantity, n.unit_price_agorot, n.discount_bp, n.discount_agorot,
              n.vat_exempt, n.billing, n.price_includes_vat)
             is distinct from (o.deal_id, o.product_id, o.price_list_id, o.quantity, o.unit_price_agorot, o.discount_bp,
                               o.discount_agorot, o.vat_exempt, o.billing, o.price_includes_vat)
       group by n.organization_id, n.deal_id
    loop
      v_refusal := app.deal_lines_guard(v_row.org, v_row.deal, v_row.corrective);
      exit when v_refusal is not null;
    end loop;
  else
    for v_row in select distinct o.organization_id as org, o.deal_id as deal from old_rows o loop
      v_refusal := app.deal_lines_guard(v_row.org, v_row.deal, false);
      exit when v_refusal is not null;
    end loop;
  end if;
  if v_refusal is not null then
    raise exception 'the won deal''s lines need a discount approval' using errcode = 'P0001',
      hint = 'approval:deal_required', detail = v_refusal;
  end if;
  return null;
end;
$$;
revoke all on function app.deal_lines_won_approval() from public, anon, authenticated, service_role;
create or replace trigger deal_lines_zz_won_approval_ins after insert on public.deal_lines
  referencing new table as new_rows for each statement execute function app.deal_lines_won_approval();
create or replace trigger deal_lines_zz_won_approval_upd after update on public.deal_lines
  referencing old table as old_rows new table as new_rows for each statement execute function app.deal_lines_won_approval();
create or replace trigger deal_lines_zz_won_approval_del after delete on public.deal_lines
  referencing old table as old_rows for each statement execute function app.deal_lines_won_approval();

-- public.quote_win_deal (020510's body plus the marked lines): names the accepted quote so the won move is not judged again
create or replace function public.quote_win_deal(p_org uuid, p_quote uuid, p_stage uuid, p_amount_agorot bigint,
                                                 p_closed_at timestamptz, p_custom_fields jsonb default null,
                                                 p_columns jsonb default null)
returns jsonb
language plpgsql security invoker
set search_path = ''
as $$
declare
  v_deal uuid;
  v_lines text := 'updated';
  v_hint text;
  v_count integer;
  v_close_date date;
begin
  -- DEAL-05: only the two built-in fields the won window may ask besides the amount
  if p_columns is not null then
    if jsonb_typeof(p_columns) <> 'object' then
      raise exception 'only the expected close date and the contact may be sent' using errcode = '22023', hint = 'quote_win:columns';
    end if;
    if exists (select 1 from jsonb_object_keys(p_columns) k where k not in ('expected_close_date', 'contact_id')) then
      raise exception 'only the expected close date and the contact may be sent' using errcode = '22023', hint = 'quote_win:columns';
    end if;
    -- a calendar date only, as YYYY-MM-DD: never null, 'today', 'infinity' or an impossible day
    if p_columns ? 'expected_close_date' then
      if jsonb_typeof(p_columns -> 'expected_close_date') <> 'string'
         or (p_columns ->> 'expected_close_date') !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' then
        raise exception 'the expected close date is not a date' using errcode = '22023', hint = 'quote_win:columns';
      end if;
      begin
        v_close_date := (p_columns ->> 'expected_close_date')::date;
      exception when invalid_datetime_format or datetime_field_overflow then
        raise exception 'the expected close date is not a date' using errcode = '22023', hint = 'quote_win:columns';
      end;
    end if;
  end if;
  select q.deal_id into v_deal from public.quotes q where q.organization_id = p_org and q.id = p_quote;
  if v_deal is null then
    raise exception 'the quote has no deal to update' using errcode = 'P0001', hint = 'quote_deal:no_deal';
  end if;
  begin
    perform public.quote_lines_to_deal(p_org, p_quote);
  exception when sqlstate 'P0001' then
    get stacked diagnostics v_hint = pg_exception_hint;
    if v_hint like 'deal_lines:%' or v_hint in ('feature:products', 'feature:discounts', 'feature:price_lists') then
      v_lines := v_hint;
    else
      raise;
    end if;
  end;
  -- APR (owner (574) א): winning from an accepted quote is exempt from the deal's discount approval (app.deal_won_refusal
  -- honours this only for an accepted quote of this very deal)
  -- review F2: only when the quote's lines really replaced the deal's; otherwise the move is judged as any other
  if v_lines = 'updated' then
    perform set_config('app.quote_win', p_quote::text, true);
  end if;
  update public.deals d
     set stage_id = p_stage,
         amount_agorot = p_amount_agorot,
         closed_at = p_closed_at,
         expected_close_date = case when p_columns ? 'expected_close_date' then v_close_date else d.expected_close_date end,
         contact_id = case when p_columns ? 'contact_id' then (p_columns ->> 'contact_id')::uuid else d.contact_id end,
         custom_fields = case when p_custom_fields is null then d.custom_fields else p_custom_fields end,
         -- the mark "by quote N": kept by deals_amount_quote only when the amount is that quote's total
         amount_quote_id = p_quote
   where d.organization_id = p_org and d.id = v_deal and d.deleted_at is null and d.status = 'open';
  get diagnostics v_count = row_count;
  perform set_config('app.quote_win', '', true);
  if v_count = 0 then
    raise exception 'the deal is no longer open' using errcode = 'P0001', hint = 'quote_deal:closed';
  end if;
  return jsonb_build_object('deal', v_deal, 'lines', v_lines);
end;
$$;
revoke all on function public.quote_win_deal(uuid, uuid, uuid, bigint, timestamptz, jsonb, jsonb) from public, anon;
grant execute on function public.quote_win_deal(uuid, uuid, uuid, bigint, timestamptz, jsonb, jsonb) to authenticated;

-- ----------------------------------------------------------------------------
-- What the order and deal screens show; asking
-- ----------------------------------------------------------------------------
create or replace function public.approval_state(p_org uuid, p_type text, p_id uuid) returns jsonb
language plpgsql stable security definer
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
  v_role text := app.membership_role(p_org)::text;
  v_subject jsonb;
  v_request public.approval_requests;
  v_can_decide boolean := false;
  v_step jsonb;
begin
  if v_uid is null or v_role is null or p_type is null or p_type not in ('order', 'deal', 'price_list') then
    return jsonb_build_object('allowed', false);
  end if;
  v_subject := app.approval_subject(p_org, p_type, p_id, v_role);
  if not (v_subject ->> 'found')::boolean then
    return jsonb_build_object('allowed', false);
  end if;
  select * into v_request from public.approval_requests r
   where r.organization_id = p_org and r.subject_type = p_type
     and ((p_type = 'order' and r.order_id = p_id) or (p_type = 'deal' and r.deal_id = p_id)
          or (p_type = 'price_list' and r.price_list_id = p_id))
   order by r.created_at desc, r.id desc limit 1;
  if found and v_request.status = 'pending' and v_role <> 'viewer' then
    for v_step in select s.value from jsonb_array_elements(v_request.steps) s loop
      if v_step ->> 'approved_by' is null
         and app.approval_user_may_decide(p_org, v_request.subject_type, v_request.price_list_id, v_step, v_request.requested_by, v_uid) then
        v_can_decide := true;
      end if;
    end loop;
  end if;
  if not (v_subject ->> 'editable')::boolean and not v_can_decide
     and (v_request.id is null or v_request.requested_by is distinct from v_uid) then
    return jsonb_build_object('allowed', false);
  end if;
  return jsonb_build_object(
    'allowed', true,
    'key', coalesce(app.org_has_feature(p_org, 'approvals'), false),
    'status', case when (v_subject ->> 'open')::boolean then 'draft' else 'closed' end,
    'editable', (v_subject ->> 'editable')::boolean and (v_subject ->> 'open')::boolean,
    'discount_bp', v_subject -> 'discount_bp',
    'amount_agorot', v_subject -> 'amount_agorot',
    'below_list', v_subject -> 'below_list',
    'steps', v_subject -> 'steps',
    'needed', jsonb_array_length(v_subject -> 'steps') > 0,
    'approved', jsonb_array_length(v_subject -> 'steps') > 0
                and app.approval_valid(p_org, p_type, p_id, v_subject ->> 'fingerprint', v_subject -> 'steps'),
    'can_decide', v_can_decide,
    'request', case when v_request.id is null then null else jsonb_build_object(
      'id', v_request.id, 'status', v_request.status, 'mine', v_request.requested_by = v_uid,
      'requested_by', v_request.requested_by, 'created_at', v_request.created_at, 'note', v_request.note,
      'decided_by', v_request.decided_by, 'decided_at', v_request.decided_at, 'decision_note', v_request.decision_note,
      'discount_bp', v_request.discount_bp, 'amount_agorot', v_request.amount_agorot,
      'changed', v_request.fingerprint is distinct from (v_subject ->> 'fingerprint'),
      'steps', v_request.steps) end);
end;
$$;
revoke all on function public.approval_state(uuid, text, uuid) from public, anon;
grant execute on function public.approval_state(uuid, text, uuid) to authenticated;

create or replace function public.approval_request(p_org uuid, p_type text, p_id uuid, p_note text default null) returns jsonb
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
  v_role text := app.membership_role(p_org)::text;
  v_subject jsonb;
  v_steps jsonb;
  v_step jsonb;
  v_approvers uuid[] := '{}';
  v_one uuid[];
  v_note text;
  v_id uuid;
  v_body text;
begin
  if v_uid is null or v_role is null or v_role = 'viewer' or p_type is null or p_type not in ('order', 'deal', 'price_list') then
    raise exception 'not permitted' using errcode = '42501';
  end if;
  -- the subject's row, locked against a concurrent request (and an order's numbering)
  if p_type = 'order' then
    perform 1 from public.orders o where o.organization_id = p_org and o.id = p_id for update;
  elsif p_type = 'price_list' then
    perform 1 from public.price_lists l where l.organization_id = p_org and l.id = p_id for update;
  else
    perform 1 from public.deals d where d.organization_id = p_org and d.id = p_id for update;
  end if;
  v_subject := app.approval_subject(p_org, p_type, p_id, v_role);
  if not (v_subject ->> 'found')::boolean or not (v_subject ->> 'editable')::boolean then
    raise exception 'not permitted' using errcode = '42501';
  end if;
  if not (v_subject ->> 'open')::boolean and p_type = 'order' then
    raise exception 'the order was already confirmed' using errcode = 'P0001', hint = 'order:frozen';
  end if;
  if not (v_subject ->> 'open')::boolean then
    raise exception 'the deal is lost or in the bin' using errcode = 'P0001', hint = 'approval:deal_closed';
  end if;
  if not coalesce(app.org_has_feature(p_org, 'approvals'), false) then
    raise exception 'approvals are not in the plan' using errcode = 'P0001', hint = 'feature:approvals';
  end if;
  v_note := app.approval_note(p_note);
  v_steps := v_subject -> 'steps';
  if jsonb_array_length(v_steps) = 0 then
    return jsonb_build_object('status', 'not_needed');
  end if;
  if app.approval_valid(p_org, p_type, p_id, v_subject ->> 'fingerprint', v_steps) then
    return jsonb_build_object('status', 'approved');
  end if;
  if exists (select 1 from public.approval_requests r
              where r.organization_id = p_org and r.status = 'pending'
                and ((p_type = 'order' and r.order_id = p_id) or (p_type = 'deal' and r.deal_id = p_id)
                     or (p_type = 'price_list' and r.price_list_id = p_id))) then
    raise exception 'an approval was already asked' using errcode = 'P0001', hint = 'approval:pending';
  end if;
  for v_step in select s.value from jsonb_array_elements(v_steps) s loop
    v_one := app.approval_step_approvers(p_org, v_step, v_uid);
    if cardinality(v_one) = 0 then
      raise exception 'nobody can approve this' using errcode = 'P0001', hint = 'approval:no_approver';
    end if;
    v_approvers := v_approvers || v_one;
  end loop;

  insert into public.approval_requests (organization_id, subject_type, order_id, deal_id, price_list_id, requested_by,
                                        requester_role, fingerprint, discount_bp, amount_agorot, steps, status, note)
  values (p_org, p_type, case when p_type = 'order' then p_id end, case when p_type = 'deal' then p_id end,
          case when p_type = 'price_list' then p_id end, v_uid, v_role,
          v_subject ->> 'fingerprint', (v_subject ->> 'discount_bp')::integer, (v_subject ->> 'amount_agorot')::bigint,
          v_steps, 'pending', v_note)
  returning id into v_id;

  v_body := 'הנחה: ' || trim(to_char(coalesce((v_subject ->> 'discount_bp')::numeric, 0) / 100, 'FM990.99')) || '%'
            || ' · סכום לפני מע"מ: ' || app.payment_amount_text(coalesce((v_subject ->> 'amount_agorot')::bigint, 0));
  insert into public.notifications (organization_id, user_id, type, title, body, entity_type, entity_id)
  select distinct p_org, a.user_id, 'approval',
         case when p_type = 'order' then 'בקשה לאשר הנחה בהזמנה'
              when p_type = 'price_list' then 'בקשה לאשר הנחה במחירון'
              else 'בקשה לאשר הנחה לפני סגירה כזכייה' end,
         v_body, 'approval_request', v_id
    from unnest(v_approvers) as a(user_id)
   where a.user_id is distinct from v_uid;
  return jsonb_build_object('status', 'pending', 'id', v_id);
end;
$$;
revoke all on function public.approval_request(uuid, text, uuid, text) from public, anon;
grant execute on function public.approval_request(uuid, text, uuid, text) to authenticated;

-- ----------------------------------------------------------------------------
-- Deciding, withdrawing, the approvals page (021421's bodies, for the three subjects)
-- ----------------------------------------------------------------------------
create or replace function public.approval_decide(p_org uuid, p_request uuid, p_decision text, p_note text default null)
returns jsonb
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
  v_role text := app.membership_role(p_org)::text;
  v_request public.approval_requests;
  v_subject jsonb;
  v_note text;
  v_steps jsonb := '[]'::jsonb;
  v_step jsonb;
  v_mine boolean := false;
  v_left integer := 0;
  v_status text;
begin
  if v_uid is null or v_role is null or v_role = 'viewer' or not app.org_writable(p_org) then
    raise exception 'not permitted' using errcode = '42501';
  end if;
  if p_decision is null or p_decision not in ('approve', 'decline') then
    raise exception 'unknown decision' using errcode = '22023';
  end if;
  select * into v_request from public.approval_requests r where r.organization_id = p_org and r.id = p_request for update;
  if not found then
    raise exception 'not permitted' using errcode = '42501';
  end if;
  if v_request.requested_by = v_uid then
    raise exception 'a request is not approved by who asked for it' using errcode = 'P0001', hint = 'approval:self';
  end if;
  for v_step in select s.value from jsonb_array_elements(v_request.steps) s loop
    if v_step ->> 'approved_by' is null
       and app.approval_user_may_decide(p_org, v_request.subject_type, v_request.price_list_id, v_step, v_request.requested_by, v_uid) then
      v_mine := true;
    end if;
  end loop;
  if v_request.status <> 'pending' then
    if v_mine or app.is_admin(p_org) then
      return jsonb_build_object('status', v_request.status, 'closed', true);
    end if;
    raise exception 'not permitted' using errcode = '42501';
  end if;
  if not v_mine then
    -- item 3: an approver who changed the list since its last approval may not approve it
    if v_request.subject_type = 'price_list'
       and exists (select 1 from jsonb_array_elements(v_request.steps) s
                    where s.value ->> 'approved_by' is null
                      and app.approval_may_decide(p_org, s.value, v_request.requested_by, v_uid)) then
      raise exception 'a price list is not approved by who changed it' using errcode = 'P0001', hint = 'approval:own_change';
    end if;
    raise exception 'not an approver of this request' using errcode = 'P0001', hint = 'approval:not_approver';
  end if;
  v_note := app.approval_note(p_note);
  if p_decision = 'decline' and v_note is null then
    raise exception 'a decline needs a note' using errcode = 'P0001', hint = 'approval:decline_note';
  end if;

  -- the subject as it is now: a change of its pricing since the request voids it (the role does not matter here)
  if v_request.subject_type = 'quote' then
    perform 1 from public.quotes q where q.organization_id = p_org and q.id = v_request.quote_id for share;
  elsif v_request.subject_type = 'order' then
    perform 1 from public.orders o where o.organization_id = p_org and o.id = v_request.order_id for share;
  elsif v_request.subject_type = 'price_list' then
    -- third review: for update, so a stamp or a changer note (which take the list for share) waits for the decision
    perform 1 from public.price_lists l where l.organization_id = p_org and l.id = v_request.price_list_id for update;
  else
    perform 1 from public.deals d where d.organization_id = p_org and d.id = v_request.deal_id for share;
  end if;
  v_subject := app.approval_subject(p_org, v_request.subject_type, app.approval_request_subject(v_request), null);
  if not (v_subject ->> 'found')::boolean or not (v_subject ->> 'open')::boolean
     or (v_subject ->> 'fingerprint') <> v_request.fingerprint then
    update public.approval_requests r
       set status = 'voided', decided_by = v_uid, decided_at = now()
     where r.organization_id = p_org and r.id = p_request;
    if v_request.requested_by is not null then
      insert into public.notifications (organization_id, user_id, type, title, body, entity_type, entity_id)
      values (p_org, v_request.requested_by, 'approval', 'הבקשה לאישור בוטלה',
              'המחירים השתנו אחרי הבקשה. אפשר לבקש אישור מחדש.', 'approval_request', p_request);
    end if;
    return jsonb_build_object('status', 'voided');
  end if;

  if p_decision = 'decline' then
    v_status := 'declined';
  else
    for v_step in select s.value from jsonb_array_elements(v_request.steps) s loop
      if v_step ->> 'approved_by' is null
         and app.approval_user_may_decide(p_org, v_request.subject_type, v_request.price_list_id, v_step, v_request.requested_by, v_uid) then
        v_step := v_step || jsonb_build_object('approved_by', v_uid, 'approved_at', now());
      end if;
      if v_step ->> 'approved_by' is null then
        v_left := v_left + 1;
      end if;
      v_steps := v_steps || jsonb_build_array(v_step);
    end loop;
    v_status := case when v_left = 0 then 'approved' else 'pending' end;
  end if;

  update public.approval_requests r
     set status = v_status,
         steps = case when p_decision = 'approve' then v_steps else r.steps end,
         decided_by = case when v_status = 'pending' then r.decided_by else v_uid end,
         -- a price list's decision on the clock of its stamps and changers (clock_timestamp), so a change made in the
         -- decision's own transaction time window is never taken as before it (third review)
         decided_at = case when v_status = 'pending' then r.decided_at
                           when r.subject_type = 'price_list' then clock_timestamp() else now() end,
         decision_note = case when v_status = 'pending' then r.decision_note else v_note end
   where r.organization_id = p_org and r.id = p_request;

  if v_status <> 'pending' and v_request.requested_by is not null then
    insert into public.notifications (organization_id, user_id, type, title, body, entity_type, entity_id)
    values (p_org, v_request.requested_by, 'approval',
            case when v_status = 'approved' and v_request.subject_type = 'quote' then 'ההצעה אושרה לשליחה'
                 when v_status = 'approved' then 'הבקשה לאישור אושרה'
                 else 'הבקשה לאישור נדחתה' end,
            case when v_status = 'approved' and v_request.subject_type = 'quote' then 'אפשר לסמן את ההצעה כנשלחה.'
                 when v_status = 'approved' then 'אפשר להמשיך.'
                 else 'הסיבה מופיעה בדף הבקשות.' end,
            'approval_request', p_request);
  end if;
  return jsonb_build_object('status', v_status, 'left', v_left);
end;
$$;
revoke all on function public.approval_decide(uuid, uuid, text, text) from public, anon;
grant execute on function public.approval_decide(uuid, uuid, text, text) to authenticated;

create or replace function public.approval_withdraw(p_org uuid, p_request uuid) returns jsonb
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
  v_role text := app.membership_role(p_org)::text;
  v_request public.approval_requests;
  v_subject jsonb;
begin
  if v_uid is null or v_role is null or v_role = 'viewer' or not app.org_writable(p_org) then
    raise exception 'not permitted' using errcode = '42501';
  end if;
  select * into v_request from public.approval_requests r where r.organization_id = p_org and r.id = p_request for update;
  if not found then
    raise exception 'not permitted' using errcode = '42501';
  end if;
  v_subject := app.approval_subject(p_org, v_request.subject_type, app.approval_request_subject(v_request), null);
  if v_request.requested_by is distinct from v_uid
     and not coalesce((v_subject ->> 'editable')::boolean, false) then
    raise exception 'not permitted' using errcode = '42501';
  end if;
  if v_request.status <> 'pending' then
    return jsonb_build_object('status', v_request.status, 'closed', true);
  end if;
  update public.approval_requests r
     set status = 'withdrawn', decided_by = v_uid, decided_at = now()
   where r.organization_id = p_org and r.id = p_request;
  return jsonb_build_object('status', 'withdrawn');
end;
$$;
revoke all on function public.approval_withdraw(uuid, uuid) from public, anon;
grant execute on function public.approval_withdraw(uuid, uuid) to authenticated;

-- waiting: pending requests (newest 200) the caller may decide now, with subject_type and subject_id; no subject title
-- (review L1: the page reads titles under the caller's own RLS). mine: the caller's own of the last 30 days (50).
create or replace function public.approval_inbox(p_org uuid) returns jsonb
language plpgsql stable security definer
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
  v_role text := app.membership_role(p_org)::text;
  v_waiting jsonb := '[]'::jsonb;
  v_mine jsonb;
  v_row record;
  v_step jsonb;
  v_may boolean;
  v_subject jsonb;
begin
  if v_uid is null or v_role is null then
    return jsonb_build_object('allowed', false);
  end if;
  if v_role <> 'viewer' then
    for v_row in
      select r.*, p.full_name as requester_name
        from public.approval_requests r
        left join public.profiles p on p.id = r.requested_by
       where r.organization_id = p_org and r.status = 'pending' and r.requested_by is distinct from v_uid
       order by r.created_at desc, r.id desc
       limit 200
    loop
      v_may := false;
      for v_step in select s.value from jsonb_array_elements(v_row.steps) s loop
        if v_step ->> 'approved_by' is null
           and app.approval_user_may_decide(p_org, v_row.subject_type, v_row.price_list_id, v_step, v_row.requested_by, v_uid) then
          v_may := true;
        end if;
      end loop;
      if v_may then
        v_subject := app.approval_subject(p_org, v_row.subject_type, coalesce(v_row.quote_id, v_row.order_id, v_row.deal_id, v_row.price_list_id), null);
        v_waiting := v_waiting || jsonb_build_array(jsonb_build_object(
          'id', v_row.id,
          'subject_type', v_row.subject_type,
          'subject_id', coalesce(v_row.quote_id, v_row.order_id, v_row.deal_id, v_row.price_list_id),
          'quote_id', v_row.quote_id,
          'changed', not coalesce((v_subject ->> 'open')::boolean, false)
                     or (v_subject ->> 'fingerprint') is distinct from v_row.fingerprint,
          'requester_name', v_row.requester_name,
          'created_at', v_row.created_at,
          'note', v_row.note,
          'discount_bp', v_row.discount_bp,
          'amount_agorot', v_row.amount_agorot,
          'steps', v_row.steps));
      end if;
    end loop;
  end if;
  select coalesce(jsonb_agg(jsonb_build_object(
           'id', x.id,
           'subject_type', x.subject_type,
           'subject_id', coalesce(x.quote_id, x.order_id, x.deal_id, x.price_list_id),
           'quote_id', x.quote_id,
           'status', x.status,
           'created_at', x.created_at,
           'decided_at', x.decided_at,
           'decision_note', x.decision_note,
           'discount_bp', x.discount_bp,
           'amount_agorot', x.amount_agorot) order by x.created_at desc, x.id desc), '[]'::jsonb)
    into v_mine
    from (select r.id, r.subject_type, r.quote_id, r.order_id, r.deal_id, r.price_list_id, r.status, r.created_at, r.decided_at,
                 r.decision_note, r.discount_bp, r.amount_agorot
            from public.approval_requests r
           where r.organization_id = p_org and r.requested_by = v_uid and r.created_at > now() - interval '30 days'
           order by r.created_at desc, r.id desc
           limit 50) x;
  return jsonb_build_object('allowed', true, 'waiting', v_waiting, 'mine', v_mine);
end;
$$;
revoke all on function public.approval_inbox(uuid) from public, anon;
grant execute on function public.approval_inbox(uuid) to authenticated;

-- ----------------------------------------------------------------------------
-- Erasure (021421's body plus orders), and notes of requests deleted with their subject
-- ----------------------------------------------------------------------------
create or replace function app.approval_requests_erase() returns trigger
language plpgsql security definer
set search_path = ''
as $$
declare
  v_ids uuid[];
begin
  with erased as (
    update public.approval_requests r
       set note = null, decision_note = null
     where r.organization_id = new.organization_id
       and (exists (select 1 from public.quotes q
                     where q.organization_id = r.organization_id and q.id = r.quote_id
                       and ((new.entity_type = 'deals' and (q.deal_id = new.entity_id or q.former_deal_id = new.entity_id))
                         or (new.entity_type = 'contacts' and (q.contact_id = new.entity_id or q.former_contact_id = new.entity_id))))
         -- review F3: a deal request whose deal was the contact's (now, or unlinked: by the purge's FK set-null or by hand,
         -- found by the deal's audit entries, as RVW-45 does for documents and payments)
         -- (second review, item 4) only a request made while the deal was still the contact's: at or before the entry that
         -- unlinked the contact. A contact is purged before it is erased, so no deal still names it (that branch is dead).
         or (new.entity_type = 'contacts' and r.deal_id is not null
             and exists (select 1 from public.audit_log a
                          where a.organization_id = r.organization_id and a.entity_type = 'deals' and a.entity_id = r.deal_id
                            and a.action = 'update' and a.changes -> 'contact_id' ->> 'old' = new.entity_id::text
                            and r.created_at <= a.created_at))
         or exists (select 1 from public.orders o
                     where o.organization_id = r.organization_id and o.id = r.order_id
                       and ((new.entity_type = 'deals' and (o.deal_id = new.entity_id or o.former_deal_id = new.entity_id))
                         or (new.entity_type = 'contacts' and (o.contact_id = new.entity_id or o.former_contact_id = new.entity_id))
                         or (new.entity_type = 'companies' and (o.company_id = new.entity_id or o.former_company_id = new.entity_id)))))
    returning r.id)
  select coalesce(array_agg(e.id), '{}'::uuid[]) into v_ids from erased e;
  if cardinality(v_ids) > 0 then
    update public.audit_log a set changes = '{"erased": true}'::jsonb
     where a.organization_id = new.organization_id and a.entity_type = 'approval_requests' and a.entity_id = any (v_ids);
  end if;
  return null;
end;
$$;
revoke all on function app.approval_requests_erase() from public, anon, authenticated, service_role;

create or replace trigger audit_log_approval_requests_erase after insert on public.audit_log
  for each row when (new.action = 'erase' and new.entity_type in ('deals', 'contacts', 'companies') and new.entity_id is not null)
  execute function app.approval_requests_erase();

-- A request goes only with its subject (cascade on purge); its free-text notes leave the audit log with it (the delete
-- entry audit_row just wrote, and earlier decision entries), so a later erasure, which cannot find it, has nothing left.
create or replace function app.approval_requests_strip_notes() returns trigger
language plpgsql security definer
set search_path = ''
as $$
begin
  update public.audit_log a
     set changes = a.changes - 'note' - 'decision_note'
   where a.organization_id = old.organization_id and a.entity_type = 'approval_requests' and a.entity_id = old.id
     and (a.changes ? 'note' or a.changes ? 'decision_note');
  return null;
end;
$$;
revoke all on function app.approval_requests_strip_notes() from public, anon, authenticated, service_role;
-- after approval_requests_audit by name
create or replace trigger approval_requests_zz_strip_notes after delete on public.approval_requests
  for each row execute function app.approval_requests_strip_notes();

-- ----------------------------------------------------------------------------
-- Merge picks of a customer's price list (owner (575) ב, coordinator's follow-up)
-- ----------------------------------------------------------------------------
-- app.merge_pick_check: the body of 20261006021060_source_attribution.sql with one added rule: a person's merge pick
-- that changes the kept contact's or company's price_list_id needs app.is_admin or app.can_edit_catalog (hint
-- customer_price_list:forbidden), the same right as a direct write. merge_records runs as definer, so the column
-- trigger app.customer_price_list_rights never sees the pick; this check runs first, with the person's claims.
create or replace function app.merge_pick_check(p_org uuid, p_type text, p_keep jsonb, p_merge jsonb, p_cols text[])
returns void
language plpgsql
set search_path = ''
as $$
declare
  v_value   uuid;
  v_tax     text;
  v_country text;
begin
  if 'preferred_channel_source' = any (p_cols) and not 'preferred_channel' = any (p_cols) then
    raise exception 'field preferred_channel_source is merged only with preferred_channel' using errcode = '22023';
  end if;

  -- SEG-02 / DQL-04 (owner, 26 October 2026, answer 1 (א)): a merge pick never changes a locked first source for anyone
  -- but owners and admins. The kept record's first source is locked once any part of it is set (app.first_source_empty);
  -- picking the duplicate's source (leads and contacts) or campaign (leads) then needs app.is_admin. A pick of the same
  -- value changes nothing and passes.
  if p_type in ('lead', 'contact')
     and not app.first_source_empty((p_keep ->> 'source_id')::uuid, p_keep ->> 'campaign', p_keep -> 'utm')
     and not app.is_admin(p_org)
     and (('source_id' = any (p_cols) and (p_merge ->> 'source_id') is distinct from (p_keep ->> 'source_id'))
          or ('campaign' = any (p_cols)
              and nullif(btrim(p_merge ->> 'campaign'), '') is distinct from nullif(btrim(p_keep ->> 'campaign'), ''))) then
    if p_type = 'contact' then
      raise exception 'the first source of a contact is locked' using errcode = 'P0001', hint = 'contact:first_source_locked';
    end if;
    raise exception 'the first source of a lead is locked' using errcode = 'P0001', hint = 'lead:first_source_locked';
  end if;

  if p_type = 'company' and ('tax_id' = any (p_cols) or 'country' = any (p_cols)) then
    v_tax := case when 'tax_id' = any (p_cols) then p_merge ->> 'tax_id' else p_keep ->> 'tax_id' end;
    v_country := case when 'country' = any (p_cols) then p_merge ->> 'country' else p_keep ->> 'country' end;
    if v_tax is not null
       and (v_tax is distinct from p_keep ->> 'tax_id' or v_country is distinct from p_keep ->> 'country') then
      if v_country is distinct from 'IL' then
        if btrim(v_tax, E' \t\r\n') !~ '^[A-Za-z0-9 ./-]{2,30}$' then
          raise exception 'invalid company number' using errcode = 'P0001', hint = 'tax_id:invalid_foreign';
        end if;
      elsif not app.valid_israeli_id(v_tax) then
        raise exception 'invalid company number' using errcode = 'P0001', hint = 'tax_id:invalid';
      end if;
    end if;
  end if;

  -- owner (575) ב: a merge pick of the duplicate's price list follows the right of a direct write
  -- (app.customer_price_list_rights): only owners, admins and catalog editors change a customer's list. A pick of the
  -- same value changes nothing and passes.
  if p_type in ('contact', 'company') and 'price_list_id' = any (p_cols)
     and (p_merge ->> 'price_list_id')::uuid is distinct from (p_keep ->> 'price_list_id')::uuid
     and not (app.is_admin(p_org) or app.can_edit_catalog(p_org)) then
    raise exception 'only owners, admins and catalog editors set a customer''s price list' using errcode = 'P0001',
      hint = 'customer_price_list:forbidden';
  end if;

  if p_type in ('contact', 'company') and 'type_id' = any (p_cols) then
    v_value := (p_merge ->> 'type_id')::uuid;
    if v_value is not null and v_value is distinct from (p_keep ->> 'type_id')::uuid
       and not exists (select 1 from public.record_type_options r
                        where r.organization_id = p_org and r.id = v_value and r.object_type = p_type and r.is_active) then
      raise exception 'pick a type from the list' using errcode = 'P0001', hint = 'record_type:invalid';
    end if;
  end if;

  if p_type = 'lead' and 'requested_product_id' = any (p_cols) then
    v_value := (p_merge ->> 'requested_product_id')::uuid;
    if v_value is not null and v_value is distinct from (p_keep ->> 'requested_product_id')::uuid then
      if not exists (select 1 from public.products p
                      where p.organization_id = p_org and p.id = v_value and p.is_active and p.archived_at is null) then
        raise exception 'the requested product is not available' using errcode = 'P0001', hint = 'lead:requested_product';
      end if;
      if not app.org_has_feature(p_org, 'products') then
        raise exception 'products are not in this plan' using errcode = 'P0001', hint = 'feature:products';
      end if;
    end if;
  end if;
end;
$$;
revoke all on function app.merge_pick_check(uuid, text, jsonb, jsonb, text[]) from public, anon, authenticated, service_role;

-- ----------------------------------------------------------------------------
-- The menu count (021421's body): a price-list request is not counted for someone who changed the list since its last
-- approval (review of 575 ב, item 3)
-- ----------------------------------------------------------------------------
create or replace function public.approval_waiting_count(p_org uuid) returns integer
language plpgsql stable security definer
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
  v_role text := app.membership_role(p_org)::text;
  v_count integer := 0;
  v_row record;
begin
  if v_uid is null or v_role is null or v_role = 'viewer' then
    return 0;
  end if;
  for v_row in
    select r.steps, r.requested_by, r.subject_type, r.price_list_id
      from public.approval_requests r
     where r.organization_id = p_org and r.status = 'pending' and r.requested_by is distinct from v_uid
     order by r.created_at desc, r.id desc
     limit 200
  loop
    if exists (select 1 from jsonb_array_elements(v_row.steps) s
                where s.value ->> 'approved_by' is null
                  and app.approval_user_may_decide(p_org, v_row.subject_type, v_row.price_list_id, s.value,
                                                   v_row.requested_by, v_uid)) then
      v_count := v_count + 1;
      exit when v_count >= 100;
    end if;
  end loop;
  return v_count;
end;
$$;
revoke all on function public.approval_waiting_count(uuid) from public, anon;
grant execute on function public.approval_waiting_count(uuid) to authenticated;
