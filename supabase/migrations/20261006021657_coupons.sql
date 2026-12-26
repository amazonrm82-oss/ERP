-- =============================================================================
-- Coupons and discount codes for the business's customers (DSC-03, wave 5)
-- =============================================================================
-- SPEC-ADDITIONS 4.4: "coupons and discount codes for the organization's customers".
--
-- public.coupons: a business's codes. code (2..40 of A-Z 0-9 - _, stored upper case, unique per business), name (1..80),
-- a document discount of EXACTLY one kind, a percent (discount_bp 1..10000) or an amount (discount_agorot), optional dates
-- (inclusive, the business's days), an optional cap on uses (max_uses 1..1,000,000), active switch, a note. Members read;
-- owners, admins and catalog editors (app.can_edit_catalog) of a writable business write. A new or changed coupon needs the
-- plan key `coupons` (OFF in every plan until the owner assigns it, owner question 902); switching one off or removing it
-- never does. A coupon a document carries is never removed (the documents' foreign key has no on delete action): it is
-- switched off. At most 500 coupons a business (hint 'coupons:max'). Audited.
--
-- Using a code: public.coupon_apply(org, kind quote|order, document, code) (definer) puts the coupon's discount on a DRAFT
-- quote or order as its document discount (DSC-01's discount_bp / discount_agorot) and records server-only coupon_id on it.
-- Checked first, in order: the caller may edit the document (app.quote_editable / app.order_editable, the documents' own
-- rule, PRM-03 included), the business is writable, the plan keys `coupons` and `discounts`; then the code (a code of
-- another business, unknown, switched off, outside its dates or used up answers one neutral 'coupon:invalid'; used up =
-- max_uses documents that carry it and are not cancelled, counted under a per-coupon advisory lock). The document's own
-- check trigger runs as for a person's typed discount, and the approval rules (APR-01 / DSC-02) judge the document discount
-- when the document is sent or confirmed, exactly as a typed one: a coupon above the role's ceiling needs the same approval.
-- public.coupon_remove(org, kind, document) takes the coupon and its discount off a draft. A person who changes the
-- document discount by hand drops the coupon mark (BEFORE UPDATE triggers quotes_zzzz_coupon / orders_zzzz_coupon); a copy
-- (version, duplicate, order from quote) never carries the mark (they name their columns).
--
-- The two documents' foreign keys are added not valid here and validated in 20261006021658_coupons_validate.sql.
--
-- No destructive statement, no row removal, no escaped code point; every statement is safe to run twice.

-- ----------------------------------------------------------------------------
-- The plan key `coupons` (DSC-03): OFF in every plan until the owner assigns it (owner question 902)
-- ----------------------------------------------------------------------------
with delta as (
  select e.key, e.value as v
    from jsonb_each($delta$
{
  "personal": { "limits": {}, "features": { "coupons": false } },
  "basic": { "limits": {}, "features": { "coupons": false } },
  "pro": { "limits": {}, "features": { "coupons": false } },
  "business": { "limits": {}, "features": { "coupons": false } }
}
$delta$::jsonb) e
)
update public.plans p
   set limits = p.limits || (d.v -> 'limits'),
       features = p.features || (d.v -> 'features')
  from delta d
 where p.key = d.key
   and not (coalesce(p.features, '{}'::jsonb) ? 'coupons');

-- Any other plan (the hidden free plan, a plan added in the admin panel) gets the key off; a plan's own value is kept.
update public.plans p
   set features = jsonb_build_object('coupons', false) || coalesce(p.features, '{}'::jsonb)
 where not (coalesce(p.features, '{}'::jsonb) ? 'coupons');

-- app.plan_key_defaults: 021656's body plus "coupons": false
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
    "coupons": false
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

-- public.plans_public: 021656's body plus 'coupons' in the closed landing list after 'bulk_price_update'
-- (built, non-core, PLAN_CAPABILITIES; test 344's pin)
CREATE OR REPLACE FUNCTION public.plans_public()
 RETURNS jsonb
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
  select coalesce(
    jsonb_agg(
      jsonb_build_object(
        'key', p.key,
        'name', p.name_he,
        'price_monthly_agorot', p.price_monthly_agorot,
        'price_annual_agorot', p.price_annual_agorot,
        'price_unit', p.price_unit,
        'availability', p.availability,
        'position', p.position,
        'limits', (
          select coalesce(jsonb_object_agg(l.key, l.value), '{}'::jsonb)
            from jsonb_each(case when jsonb_typeof(p.limits) = 'object' then p.limits else '{}'::jsonb end) l
           where l.key in ('max_users', 'max_records', 'storage_gb')
             and jsonb_typeof(l.value) in ('number', 'null')
        ),
        'features', (
          select coalesce(jsonb_agg(c.key order by c.n), '[]'::jsonb)
            from unnest(array[
              -- landing-capabilities: built, non-core keys of PLAN_CAPABILITIES (unit test compares)
              'products', 'discounts', 'customer_prices', 'bulk_price_update', 'coupons', 'quotes', 'quote_reminders', 'documents', 'payments', 'collection', 'balances',
              'booking_page', 'booking_team_pages', 'business_card', 'public_page', 'prefill_links', 'qr_codes', 'site_widget', 'money_waiting',
              'daily_digest',
              'instant_reply', 'goals', 'campaign_costs', 'punch_cards', 'recurring_billing', 'recurring_auto_charge', 'segments', 'auto_reassign',
              'lead_distribution', 'meta_leads', 'email_inbound', 'email_tracking', 'meeting_reminders', 'signatures', 'sms', 'review_requests', 'orders', 'webhook_intake', 'api_access',
              'custom_reports', 'dashboards',
              'goals_per_rep', 'custom_roles', 'record_sharing', 'accountant_access', 'expenses', 'granular_permissions', 'validation_rules', 'computed_fields', 'approvals', 'branches', 'automation_flows', 'view_seats', 'remove_built_with'
              -- end landing-capabilities
            ]::text[]) with ordinality c(key, n)
           where jsonb_typeof(p.features) = 'object'
             and p.features -> c.key = 'true'::jsonb
        )
      )
      order by p.position, p.key
    ),
    '[]'::jsonb
  )
  from public.plans p
  where p.availability in ('available', 'coming_soon')
$function$;
revoke all on function public.plans_public() from public, anon, authenticated, service_role;
grant execute on function public.plans_public() to anon, authenticated;

-- ----------------------------------------------------------------------------
-- The table
-- ----------------------------------------------------------------------------
create table if not exists public.coupons (
  id               uuid primary key default gen_random_uuid(),
  organization_id  uuid not null references public.organizations (id) on delete cascade,
  code             text not null check (code ~ '^[A-Z0-9_-]{2,40}$'),
  name             text not null check (char_length(name) between 1 and 80 and name !~ '[[:cntrl:]]'),
  discount_bp      integer check (discount_bp is null or discount_bp between 1 and 10000),
  discount_agorot  bigint check (discount_agorot is null or discount_agorot between 1 and 1000000000000),
  valid_from       date,
  valid_to         date,
  max_uses         integer check (max_uses is null or max_uses between 1 and 1000000),
  is_active        boolean not null default true,
  note             text check (note is null or (char_length(note) between 1 and 200 and note !~ '[[:cntrl:]]')),
  currency         text not null default 'ILS' check (currency = 'ILS'),
  created_by       uuid references auth.users (id) on delete set null,
  created_at       timestamptz not null default now(),
  updated_at       timestamptz not null default now(),
  unique (organization_id, id),
  constraint coupons_one_discount check ((discount_bp is null) <> (discount_agorot is null)),
  constraint coupons_dates check (valid_from is null or valid_to is null or valid_to >= valid_from),
  constraint coupons_code_unique unique (organization_id, code)
);

alter table public.coupons enable row level security;

revoke all on public.coupons from anon, authenticated;
grant select, delete on public.coupons to authenticated;
grant insert (organization_id, code, name, discount_bp, discount_agorot, valid_from, valid_to, max_uses, is_active, note, currency)
  on public.coupons to authenticated;
grant update (name, discount_bp, discount_agorot, valid_from, valid_to, max_uses, is_active, note) on public.coupons to authenticated;

do $$
begin
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'coupons' and policyname = 'coupons_select') then
    create policy coupons_select on public.coupons for select to authenticated
      using (app.is_member(organization_id));
  end if;
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'coupons' and policyname = 'coupons_insert') then
    create policy coupons_insert on public.coupons for insert to authenticated
      with check (app.can_edit_catalog(organization_id) and app.org_writable(organization_id)
                  and app.org_has_feature(organization_id, 'coupons'));
  end if;
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'coupons' and policyname = 'coupons_update') then
    create policy coupons_update on public.coupons for update to authenticated
      using (app.can_edit_catalog(organization_id) and app.org_writable(organization_id))
      with check (app.can_edit_catalog(organization_id) and app.org_writable(organization_id));
  end if;
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'coupons' and policyname = 'coupons_delete') then
    create policy coupons_delete on public.coupons for delete to authenticated
      using (app.can_edit_catalog(organization_id) and app.org_writable(organization_id));
  end if;
end;
$$;

-- the plan key (insert, change, switch-on; never switching off), the code's shape, the maker and the cap (every writer)
create or replace function app.coupons_check() returns trigger
language plpgsql security definer
set search_path = ''
as $$
begin
  -- outsider guard: RLS refuses (42501) a person who may not write here, before the plan state is told
  if auth.uid() is not null and not (app.can_edit_catalog(new.organization_id) and app.org_writable(new.organization_id)) then
    return new;
  end if;
  new.name := btrim(coalesce(new.name, ''));
  new.note := nullif(btrim(coalesce(new.note, '')), '');
  if tg_op = 'INSERT' then
    new.code := upper(btrim(coalesce(new.code, '')));
    new.created_by := coalesce(auth.uid(), new.created_by);
  end if;
  -- switching off alone (or touching nothing) is allowed without the key
  if not (tg_op = 'UPDATE'
          and row(new.name, new.discount_bp, new.discount_agorot, new.valid_from, new.valid_to, new.max_uses, new.note)
              is not distinct from row(old.name, old.discount_bp, old.discount_agorot, old.valid_from, old.valid_to, old.max_uses, old.note)
          and (not new.is_active or old.is_active))
     and not app.org_has_feature(new.organization_id, 'coupons') then
    raise exception 'coupons are not in this plan' using errcode = 'P0001', hint = 'feature:coupons';
  end if;
  if tg_op = 'INSERT' then
    perform pg_advisory_xact_lock(hashtextextended('coupons:' || new.organization_id::text, 0));
    if (select count(*) from public.coupons c where c.organization_id = new.organization_id) >= 500 then
      raise exception 'at most 500 coupons a business' using errcode = 'P0001', hint = 'coupons:max';
    end if;
  end if;
  return new;
end;
$$;
revoke all on function app.coupons_check() from public, anon, authenticated, service_role;

create or replace trigger coupons_check before insert or update on public.coupons
  for each row execute function app.coupons_check();
create or replace trigger coupons_touch before update on public.coupons
  for each row execute function app.touch_row();
create or replace trigger coupons_audit after insert or update or delete on public.coupons
  for each row execute function app.audit_row();

-- ----------------------------------------------------------------------------
-- The documents' mark (server only: no client grant)
-- ----------------------------------------------------------------------------
alter table public.quotes add column if not exists coupon_id uuid;
alter table public.orders add column if not exists coupon_id uuid;
do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'quotes_coupon_fk') then
    -- no action: a coupon a document carries is switched off, never removed
    alter table public.quotes add constraint quotes_coupon_fk foreign key (organization_id, coupon_id)
      references public.coupons (organization_id, id) not valid;
  end if;
  if not exists (select 1 from pg_constraint where conname = 'orders_coupon_fk') then
    alter table public.orders add constraint orders_coupon_fk foreign key (organization_id, coupon_id)
      references public.coupons (organization_id, id) not valid;
  end if;
end;
$$;
create index if not exists quotes_coupon_idx on public.quotes (organization_id, coupon_id);
create index if not exists orders_coupon_idx on public.orders (organization_id, coupon_id);

-- a person's change of the document discount drops the coupon mark; only coupon_apply / coupon_remove (the transaction
-- setting app.coupon_apply names the document) set or keep it while the discount changes
create or replace function app.document_coupon_keep() returns trigger
language plpgsql security invoker
set search_path = ''
as $$
begin
  if new.coupon_id is distinct from old.coupon_id
     and coalesce(current_setting('app.coupon_apply', true), '') <> new.id::text then
    new.coupon_id := old.coupon_id;
  end if;
  if (new.discount_bp is distinct from old.discount_bp or new.discount_agorot is distinct from old.discount_agorot)
     and coalesce(current_setting('app.coupon_apply', true), '') <> new.id::text then
    new.coupon_id := null;
  end if;
  return new;
end;
$$;
revoke all on function app.document_coupon_keep() from public, anon;
grant execute on function app.document_coupon_keep() to authenticated, service_role;

create or replace trigger quotes_zzzz_coupon before update on public.quotes
  for each row execute function app.document_coupon_keep();
create or replace trigger orders_zzzz_coupon before update on public.orders
  for each row execute function app.document_coupon_keep();

-- ----------------------------------------------------------------------------
-- Using and removing a code
-- ----------------------------------------------------------------------------
-- the documents that carry the coupon and are not cancelled
create or replace function app.coupon_uses(p_org uuid, p_coupon uuid) returns integer
language sql stable security definer
set search_path = ''
as $$
  select ((select count(*) from public.quotes q where q.organization_id = p_org and q.coupon_id = p_coupon and q.status <> 'cancelled')
        + (select count(*) from public.orders o where o.organization_id = p_org and o.coupon_id = p_coupon and o.status <> 'cancelled'))::integer
$$;
revoke all on function app.coupon_uses(uuid, uuid) from public, anon, authenticated, service_role;

-- the draft document the caller may edit, locked; raises 42501 otherwise (one answer for missing, hidden and not editable)
create or replace function app.coupon_document(p_org uuid, p_kind text, p_document uuid, out o_id uuid, out o_status text)
language plpgsql security definer
set search_path = ''
as $$
declare
  v_deal uuid;
  v_contact uuid;
  v_company uuid;
  v_ok boolean := false;
begin
  if p_org is null or auth.uid() is null or not app.org_writable(p_org) then
    raise exception 'not permitted' using errcode = '42501';
  end if;
  if p_kind = 'quote' then
    select q.id, q.status, q.deal_id, q.contact_id into o_id, o_status, v_deal, v_contact
      from public.quotes q where q.organization_id = p_org and q.id = p_document for update;
    v_ok := found and app.quote_editable(p_org, v_deal, v_contact);
  elsif p_kind = 'order' then
    select o.id, o.status, o.deal_id, o.contact_id, o.company_id into o_id, o_status, v_deal, v_contact, v_company
      from public.orders o where o.organization_id = p_org and o.id = p_document for update;
    v_ok := found and app.order_editable(p_org, v_deal, v_contact, v_company);
  else
    raise exception 'invalid arguments' using errcode = '22023', hint = 'coupon:arguments';
  end if;
  if not coalesce(v_ok, false) then
    raise exception 'not permitted' using errcode = '42501';
  end if;
  if o_status <> 'draft' then
    raise exception 'a coupon is used on a draft only' using errcode = 'P0001', hint = 'coupon:not_draft';
  end if;
end;
$$;
revoke all on function app.coupon_document(uuid, text, uuid) from public, anon, authenticated, service_role;

create or replace function public.coupon_apply(p_org uuid, p_kind text, p_document uuid, p_code text) returns jsonb
language plpgsql security definer
set search_path = ''
as $$
declare
  v_doc record;
  v_coupon public.coupons%rowtype;
  v_zone text;
  v_today date;
  v_found boolean;
begin
  select * into v_doc from app.coupon_document(p_org, p_kind, p_document);
  if not app.org_has_feature(p_org, 'coupons') then
    raise exception 'coupons are not in this plan' using errcode = 'P0001', hint = 'feature:coupons';
  end if;
  if not app.org_has_feature(p_org, 'discounts') then
    raise exception 'discounts are not in this plan' using errcode = 'P0001', hint = 'feature:discounts';
  end if;
  select c.* into v_coupon from public.coupons c
   where c.organization_id = p_org and c.code = upper(btrim(coalesce(p_code, '')));
  v_found := found;
  if v_found then
    perform pg_advisory_xact_lock(hashtextextended('coupon_uses:' || v_coupon.id::text, 0));
    select o.timezone into v_zone from public.organizations o where o.id = p_org;
    v_today := (now() at time zone app.intake_zone(v_zone))::date;
  end if;
  if not v_found
     or not v_coupon.is_active
     or (v_coupon.valid_from is not null and v_coupon.valid_from > v_today)
     or (v_coupon.valid_to is not null and v_coupon.valid_to < v_today)
     or (v_coupon.max_uses is not null
         and app.coupon_uses(p_org, v_coupon.id)
             - (case when p_kind = 'quote'
                     then (select count(*) from public.quotes q where q.organization_id = p_org and q.id = p_document and q.coupon_id = v_coupon.id)
                     else (select count(*) from public.orders o where o.organization_id = p_org and o.id = p_document and o.coupon_id = v_coupon.id)
                end) >= v_coupon.max_uses) then
    raise exception 'the code cannot be used' using errcode = 'P0001', hint = 'coupon:invalid';
  end if;
  perform set_config('app.coupon_apply', p_document::text, true);
  if p_kind = 'quote' then
    update public.quotes q set discount_bp = v_coupon.discount_bp, discount_agorot = v_coupon.discount_agorot, coupon_id = v_coupon.id
     where q.organization_id = p_org and q.id = p_document;
  else
    update public.orders o set discount_bp = v_coupon.discount_bp, discount_agorot = v_coupon.discount_agorot, coupon_id = v_coupon.id
     where o.organization_id = p_org and o.id = p_document;
  end if;
  perform set_config('app.coupon_apply', '', true);
  return jsonb_build_object('coupon_id', v_coupon.id, 'name', v_coupon.name, 'discount_bp', v_coupon.discount_bp,
                            'discount_agorot', v_coupon.discount_agorot);
end;
$$;
revoke all on function public.coupon_apply(uuid, text, uuid, text) from public, anon;
grant execute on function public.coupon_apply(uuid, text, uuid, text) to authenticated;

create or replace function public.coupon_remove(p_org uuid, p_kind text, p_document uuid) returns jsonb
language plpgsql security definer
set search_path = ''
as $$
declare
  v_doc record;
begin
  select * into v_doc from app.coupon_document(p_org, p_kind, p_document);
  perform set_config('app.coupon_apply', p_document::text, true);
  if p_kind = 'quote' then
    update public.quotes q set discount_bp = null, discount_agorot = null, coupon_id = null
     where q.organization_id = p_org and q.id = p_document and q.coupon_id is not null;
  else
    update public.orders o set discount_bp = null, discount_agorot = null, coupon_id = null
     where o.organization_id = p_org and o.id = p_document and o.coupon_id is not null;
  end if;
  perform set_config('app.coupon_apply', '', true);
  return jsonb_build_object('ok', true);
end;
$$;
revoke all on function public.coupon_remove(uuid, text, uuid) from public, anon;
grant execute on function public.coupon_remove(uuid, text, uuid) to authenticated;

-- the uses of the business's coupons (members; counts only)
create or replace function public.coupon_use_counts(p_org uuid) returns jsonb
language sql stable security definer
set search_path = ''
as $$
  select case when not app.is_member(p_org) then '{}'::jsonb
         else coalesce((select jsonb_object_agg(c.id::text, app.coupon_uses(p_org, c.id))
                          from public.coupons c where c.organization_id = p_org), '{}'::jsonb) end
$$;
revoke all on function public.coupon_use_counts(uuid) from public, anon;
grant execute on function public.coupon_use_counts(uuid) to authenticated;
