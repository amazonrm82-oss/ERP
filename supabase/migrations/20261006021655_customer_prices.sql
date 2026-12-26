-- =============================================================================
-- Special price for a customer on one product (PL-04, wave 5)
-- =============================================================================
-- SPEC-ADDITIONS 4.3: "a special price for a customer for a single product".
--
-- public.customer_prices: one row per (customer, product). The customer is a contact OR a company (exactly one,
-- customer_prices_one_customer), like a price list's owner (PL-03). One special price per customer and product
-- (customer_prices_contact_product / customer_prices_company_product); a price has optional dates (inclusive, the business's
-- days) and is used only within them.
--
--   price_agorot,        a fixed unit price, stored as typed with its mode, exactly like products.price_agorot /
--   price_includes_vat   price_includes_vat (TAX-04). "Including VAT" is meaningful only for a taxable product: the check
--                        trigger stores false for any other product.
--   note                 optional, one line, at most 200 characters.
--
-- How a document line uses it (src/features/price-lists/customer-price.ts, unit tested): a product line whose price box is
-- left empty takes, before any price list, the first special price that applies today of: the document's contact, that
-- contact's company, the document's own company (PL-03's order). The line stores it as the person's price (price_source
-- 'manual', no price list), so the approval rules (APR-01 / DSC-02) judge it against the product's CATALOG price, exactly as a
-- typed discount: a special price below the catalog needs the same approval a line discount of the same size needs.
--
-- Who: every member who reads the customer reads its special prices; owners, admins and holders of the catalog-edit permission
-- (app.can_edit_catalog, the rule of who gives a customer a price list, owner (575) ב) of a writable business write them, on a
-- live customer they read. A new or changed special price needs the plan key `customer_prices` (OFF in every plan until the
-- owner assigns it, owner question 902); removing one never does. At most 2,000 special prices per customer (hint
-- 'customer_prices:max'), under a per-customer advisory lock. The product: composite FK with no on delete action (a product a
-- special price names is archived, not removed, like price_list_lines); only an offerable product (active, not archived) is
-- given a new special price (hint 'customer_price:product'). Contacts and companies: composite FKs cascade. A merge moves the
-- duplicate's special prices to the kept record where it has none for that product (app.merge_customer_prices, on the
-- `merged` entry, like app.merge_customer_holds); the rest go with the duplicate. Audited. Exported in the full export.
--
-- No destructive statement, no row removal, no escaped code point; every statement is safe to run twice.

-- ----------------------------------------------------------------------------
-- The plan key `customer_prices` (PL-04): OFF in every plan until the owner assigns it (owner question 902)
-- ----------------------------------------------------------------------------
with delta as (
  select e.key, e.value as v
    from jsonb_each($delta$
{
  "personal": { "limits": {}, "features": { "customer_prices": false } },
  "basic": { "limits": {}, "features": { "customer_prices": false } },
  "pro": { "limits": {}, "features": { "customer_prices": false } },
  "business": { "limits": {}, "features": { "customer_prices": false } }
}
$delta$::jsonb) e
)
update public.plans p
   set limits = p.limits || (d.v -> 'limits'),
       features = p.features || (d.v -> 'features')
  from delta d
 where p.key = d.key
   and not (coalesce(p.features, '{}'::jsonb) ? 'customer_prices');

-- Any other plan (the hidden free plan, a plan added in the admin panel) gets the key off; a plan's own value is kept.
update public.plans p
   set features = jsonb_build_object('customer_prices', false) || coalesce(p.features, '{}'::jsonb)
 where not (coalesce(p.features, '{}'::jsonb) ? 'customer_prices');

-- app.plan_key_defaults: 021651's body (EXP-01) plus "customer_prices": false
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
    "customer_prices": false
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

-- public.plans_public: 021651's body (EXP-01) plus 'customer_prices' in the closed landing list after 'discounts'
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
              'products', 'discounts', 'customer_prices', 'quotes', 'quote_reminders', 'documents', 'payments', 'collection', 'balances',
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
create table if not exists public.customer_prices (
  id                 uuid primary key default gen_random_uuid(),
  organization_id    uuid not null references public.organizations (id) on delete cascade,
  product_id         uuid not null,
  contact_id         uuid,
  company_id         uuid,
  price_agorot       bigint not null check (price_agorot between 0 and 1000000000000),
  price_includes_vat boolean not null default false,
  valid_from         date,
  valid_to           date,
  note               text check (note is null or (char_length(note) between 1 and 200 and note !~ '[[:cntrl:]]')),
  currency           text not null default 'ILS' check (currency = 'ILS'),
  created_by         uuid references auth.users (id) on delete set null,
  created_at         timestamptz not null default now(),
  updated_at         timestamptz not null default now(),
  unique (organization_id, id),
  -- no action: a product a special price names cannot be removed, only archived
  constraint customer_prices_product_fk foreign key (organization_id, product_id)
    references public.products (organization_id, id),
  constraint customer_prices_contact_fk foreign key (organization_id, contact_id)
    references public.contacts (organization_id, id) on delete cascade,
  constraint customer_prices_company_fk foreign key (organization_id, company_id)
    references public.companies (organization_id, id) on delete cascade,
  constraint customer_prices_one_customer check (num_nonnulls(contact_id, company_id) = 1),
  constraint customer_prices_dates check (valid_from is null or valid_to is null or valid_to >= valid_from)
);

create index if not exists customer_prices_product_idx on public.customer_prices (organization_id, product_id);
create index if not exists customer_prices_contact_idx on public.customer_prices (organization_id, contact_id);
create index if not exists customer_prices_company_idx on public.customer_prices (organization_id, company_id);
create unique index if not exists customer_prices_contact_product on public.customer_prices (organization_id, contact_id, product_id)
  where contact_id is not null;
create unique index if not exists customer_prices_company_product on public.customer_prices (organization_id, company_id, product_id)
  where company_id is not null;

alter table public.customer_prices enable row level security;

revoke all on public.customer_prices from anon, authenticated;
grant select, delete on public.customer_prices to authenticated;
grant insert (organization_id, product_id, contact_id, company_id, price_agorot, price_includes_vat, valid_from, valid_to, note, currency)
  on public.customer_prices to authenticated;
grant update (price_agorot, price_includes_vat, valid_from, valid_to, note) on public.customer_prices to authenticated;

-- the customer the caller reads (its own select policy, under the caller's RLS)
do $$
begin
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'customer_prices' and policyname = 'customer_prices_select') then
    create policy customer_prices_select on public.customer_prices for select to authenticated
      using (app.is_member(organization_id)
             and case when customer_prices.contact_id is not null
                      then exists (select 1 from public.contacts c
                                    where c.organization_id = customer_prices.organization_id and c.id = customer_prices.contact_id)
                      else exists (select 1 from public.companies c
                                    where c.organization_id = customer_prices.organization_id and c.id = customer_prices.company_id)
                 end);
  end if;
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'customer_prices' and policyname = 'customer_prices_insert') then
    create policy customer_prices_insert on public.customer_prices for insert to authenticated
      with check (app.can_edit_catalog(organization_id) and app.org_writable(organization_id)
                  and app.org_has_feature(organization_id, 'customer_prices')
                  and (contact_id is null or exists (select 1 from public.contacts c
                                                      where c.organization_id = customer_prices.organization_id
                                                        and c.id = customer_prices.contact_id and c.deleted_at is null))
                  and (company_id is null or exists (select 1 from public.companies c
                                                      where c.organization_id = customer_prices.organization_id
                                                        and c.id = customer_prices.company_id and c.deleted_at is null)));
  end if;
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'customer_prices' and policyname = 'customer_prices_update') then
    create policy customer_prices_update on public.customer_prices for update to authenticated
      using (app.can_edit_catalog(organization_id) and app.org_writable(organization_id)
             and case when customer_prices.contact_id is not null
                      then exists (select 1 from public.contacts c
                                    where c.organization_id = customer_prices.organization_id and c.id = customer_prices.contact_id)
                      else exists (select 1 from public.companies c
                                    where c.organization_id = customer_prices.organization_id and c.id = customer_prices.company_id)
                 end)
      with check (app.can_edit_catalog(organization_id) and app.org_writable(organization_id));
  end if;
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'customer_prices' and policyname = 'customer_prices_delete') then
    create policy customer_prices_delete on public.customer_prices for delete to authenticated
      using (app.can_edit_catalog(organization_id) and app.org_writable(organization_id)
             and case when customer_prices.contact_id is not null
                      then exists (select 1 from public.contacts c
                                    where c.organization_id = customer_prices.organization_id and c.id = customer_prices.contact_id)
                      else exists (select 1 from public.companies c
                                    where c.organization_id = customer_prices.organization_id and c.id = customer_prices.company_id)
                 end);
  end if;
end;
$$;

-- The plan key, the product, the VAT mode, the maker and the cap (every writer)
create or replace function app.customer_prices_check() returns trigger
language plpgsql security definer
set search_path = ''
as $$
declare
  v_kind text;
  v_offerable boolean;
begin
  -- outsider guard: RLS refuses (42501) a person who may not write here, before the plan state is told
  if auth.uid() is not null and not (app.can_edit_catalog(new.organization_id) and app.org_writable(new.organization_id)) then
    return new;
  end if;
  -- a merge moves a row to the kept customer (app.merge_customer_prices sets the flag for its own updates only)
  if tg_op = 'UPDATE' and current_setting('app.customer_price_merge', true) = 'on'
     and row(new.organization_id, new.product_id, new.price_agorot, new.price_includes_vat, new.valid_from, new.valid_to, new.note)
         is not distinct from
         row(old.organization_id, old.product_id, old.price_agorot, old.price_includes_vat, old.valid_from, old.valid_to, old.note) then
    return new;
  end if;
  if not app.org_has_feature(new.organization_id, 'customer_prices') then
    raise exception 'special customer prices are not in this plan' using errcode = 'P0001', hint = 'feature:customer_prices';
  end if;
  if tg_op = 'UPDATE' and row(new.organization_id, new.product_id, new.contact_id, new.company_id, new.created_by, new.created_at)
                          is distinct from
                          row(old.organization_id, old.product_id, old.contact_id, old.company_id, old.created_by, old.created_at) then
    raise exception 'a special price keeps its customer and product' using errcode = 'P0001', hint = 'customer_price:fixed';
  end if;
  select p.vat_kind, p.is_active and p.archived_at is null into v_kind, v_offerable
    from public.products p where p.organization_id = new.organization_id and p.id = new.product_id;
  if not found then
    -- the foreign key answers
    return new;
  end if;
  if tg_op = 'INSERT' and not v_offerable then
    raise exception 'the product is not offered' using errcode = 'P0001', hint = 'customer_price:product';
  end if;
  if v_kind is distinct from 'taxable' then
    new.price_includes_vat := false;
  end if;
  new.note := nullif(btrim(coalesce(new.note, '')), '');
  if tg_op = 'INSERT' then
    new.created_by := coalesce(auth.uid(), new.created_by);
    perform pg_advisory_xact_lock(hashtextextended('customer_prices:' || new.organization_id::text || ':'
                                                   || coalesce(new.contact_id, new.company_id)::text, 0));
    if (select count(*) from public.customer_prices c
         where c.organization_id = new.organization_id
           and (c.contact_id = new.contact_id or c.company_id = new.company_id)) >= 2000 then
      raise exception 'at most 2,000 special prices per customer' using errcode = 'P0001', hint = 'customer_prices:max';
    end if;
  end if;
  return new;
end;
$$;
revoke all on function app.customer_prices_check() from public, anon, authenticated, service_role;

create or replace trigger customer_prices_check before insert or update on public.customer_prices
  for each row execute function app.customer_prices_check();
create or replace trigger customer_prices_touch before update on public.customer_prices
  for each row execute function app.touch_row();
create or replace trigger customer_prices_audit after insert or update or delete on public.customer_prices
  for each row execute function app.audit_row();

-- ----------------------------------------------------------------------------
-- A merge moves the duplicate's special prices to the kept contact or company (through the `merged` entry, written before
-- the duplicate is deleted), product by product where the kept record has none; the rest go with the duplicate (cascade).
-- ----------------------------------------------------------------------------
create or replace function app.merge_customer_prices() returns trigger
language plpgsql security definer
set search_path = ''
as $$
declare
  v_merged uuid;
  v_flag text;
begin
  if (new.metadata ->> 'merged_id') !~ '^[0-9a-fA-F-]{36}$' then
    return null;
  end if;
  v_merged := (new.metadata ->> 'merged_id')::uuid;
  v_flag := current_setting('app.customer_price_merge', true);
  perform set_config('app.customer_price_merge', 'on', true);
  if new.contact_id is not null and v_merged <> new.contact_id then
    update public.customer_prices c set contact_id = new.contact_id
     where c.organization_id = new.organization_id and c.contact_id = v_merged
       and not exists (select 1 from public.customer_prices k
                        where k.organization_id = new.organization_id and k.contact_id = new.contact_id
                          and k.product_id = c.product_id);
  elsif new.company_id is not null and v_merged <> new.company_id then
    update public.customer_prices c set company_id = new.company_id
     where c.organization_id = new.organization_id and c.company_id = v_merged
       and not exists (select 1 from public.customer_prices k
                        where k.organization_id = new.organization_id and k.company_id = new.company_id
                          and k.product_id = c.product_id);
  end if;
  perform set_config('app.customer_price_merge', coalesce(v_flag, ''), true);
  return null;
end;
$$;
revoke all on function app.merge_customer_prices() from public, anon, authenticated, service_role;

create or replace trigger activities_merge_customer_prices after insert on public.activities
  for each row
  when (new.type = 'system' and (new.contact_id is not null or new.company_id is not null) and new.metadata ? 'merged_id')
  execute function app.merge_customer_prices();
