-- =============================================================================
-- FSM-01: assets installed at a customer (field service, wave 6)
-- =============================================================================
-- SPEC-ADDITIONS 19.2 FSM-01: an asset installed at a customer: product, serial number, installation date, address and the
-- end of its warranty, linked to the customer and to the deal.
--
-- * Owner (902) ב: every new capability gets its own plan key, OFF in every plan and in app.plan_key_defaults() until the
--   owner assigns it. New flag `field_service` (off everywhere; mirrored by PLAN_VALUES / PLAN_KEY_FALLBACK in
--   src/lib/plan-keys.ts, unit test plan-keys reads this file). It is NOT added to public.plans_public's closed landing list:
--   PLAN_CAPABILITIES marks it built: false until the owner assigns it (flipping it needs public.plans_public redefined).
--   Writing an asset (insert, update) needs the key (hint feature:field_service); reading existing rows and removing one
--   never do.
-- * public.assets: name, the product from the catalog (composite FK with no delete action, as document lines: a used product
--   is archived, never removed), serial number, installation date, address, warranty end, notes, and the customer: a contact
--   and/or a company, optional deal (composite FKs set null of the column). Rights follow the linked customer record, in
--   this order: the contact, else the company, else the deal (app.field_service_editable; the orders' rule): reading is
--   reading that record under its own RLS (custom roles and pipeline rules included); writing is app.can_edit_record on it
--   and app.my_record_edit_ok (PRM-03 / PRM-04), in a writable business. An asset left with no record (its customer purged)
--   is read by owners, admins and managers by role and written by owners and admins.
--   A record in the recycle bin makes its assets read-only for everyone, owners and admins too (review L3: as quotes and
--   orders, app.quote_editable / app.order_editable judge only a live parent); restoring the record opens them again, and
--   a purge detaches them (former_contact_id / former_company_id), after which owners and admins write them.
-- * A person's write (invoker app.assets_links_check): a new asset names a contact or a company (hint asset:customer);
--   every record it links is live and read by the person (hint asset:link); a newly picked product is an active,
--   unarchived product of the business (hint asset:product).
-- * Privacy: BEFORE DELETE triggers contacts_assets_detach / companies_assets_detach keep the purged record's id in the
--   server-only former_contact_id / former_company_id (the tickets' pattern, skipped while the business itself is deleted).
--   When the contact or company is erased (an `erase` audit entry: PRV-03, PRV-01), trigger audit_log_assets_erase
--   (app.assets_erase, definer, no grants) renames its assets to a neutral name, empties their address and notes, and erases
--   their audit entries and those of deleted assets whose entries named the record.
-- * A merge moves the duplicate contact's or company's assets to the kept record (trigger activities_merge_assets on the
--   `merged` entry, as app.merge_tickets).
-- No destructive statement, no row removal, no escaped code point; every statement is safe to run twice.

-- ----------------------------------------------------------------------------
-- The plan key: off in every plan (owner (902) ב)
-- ----------------------------------------------------------------------------
with delta as (
  select e.key, e.value as v
    from jsonb_each($delta$
{
  "personal": { "limits": {}, "features": { "field_service": false } },
  "basic": { "limits": {}, "features": { "field_service": false } },
  "pro": { "limits": {}, "features": { "field_service": false } },
  "business": { "limits": {}, "features": { "field_service": false } }
}
$delta$::jsonb) e
)
update public.plans p
   set limits = p.limits || (d.v -> 'limits'),
       features = p.features || (d.v -> 'features')
  from delta d
 where p.key = d.key
   and not (coalesce(p.features, '{}'::jsonb) ? 'field_service');

-- Any other plan (the hidden free plan, a plan added in the admin panel) gets the key off; a plan's own value is kept.
update public.plans p
   set features = jsonb_build_object('field_service', false) || coalesce(p.features, '{}'::jsonb)
 where not (coalesce(p.features, '{}'::jsonb) ? 'field_service');

-- app.plan_key_defaults: _calendar_resources.sql's body (the latest) plus "field_service": false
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
    "projects": false,
    "time_tracking": false,
    "tickets": false,
    "knowledge_base": false,
    "campaigns": false,
    "customer_portal": false,
    "group_balance": false,
    "booking_waitlist": false,
    "booking_deposits": false,
    "cancellation_policy": false,
    "group_classes": false,
    "agency_reports": false,
    "shared_inbox": false,
    "custom_objects": false,
    "calendar_resources": false,
    "field_service": false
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
-- Assets
-- ----------------------------------------------------------------------------
create table if not exists public.assets (
  id                uuid primary key default gen_random_uuid(),
  organization_id   uuid not null references public.organizations (id) on delete cascade,
  name              text not null check (char_length(name) between 1 and 200 and name = btrim(name) and name !~ '[[:cntrl:]]'),
  product_id        uuid,
  serial_number     text check (serial_number is null or (char_length(serial_number) between 1 and 100 and serial_number = btrim(serial_number) and serial_number !~ '[[:cntrl:]]')),
  installed_on      date,
  address           text check (address is null or (char_length(address) between 1 and 500 and address !~ '[[:cntrl:]]')),
  warranty_ends_on  date,
  notes             text check (notes is null or char_length(notes) between 1 and 2000),
  contact_id        uuid,
  company_id        uuid,
  deal_id           uuid,
  -- server only: the contact / company this asset named when that record was purged (privacy erasure finds it by them)
  former_contact_id uuid,
  former_company_id uuid,
  created_by        uuid references auth.users (id) on delete set null,
  updated_by        uuid references auth.users (id) on delete set null,
  created_at        timestamptz not null default now(),
  updated_at        timestamptz not null default now(),
  unique (organization_id, id),
  constraint assets_warranty_after_install check (warranty_ends_on is null or installed_on is null or warranty_ends_on >= installed_on),
  constraint assets_product_fkey foreign key (organization_id, product_id)
    references public.products (organization_id, id),
  constraint assets_contact_fkey foreign key (organization_id, contact_id)
    references public.contacts (organization_id, id) on delete set null (contact_id),
  constraint assets_company_fkey foreign key (organization_id, company_id)
    references public.companies (organization_id, id) on delete set null (company_id),
  constraint assets_deal_fkey foreign key (organization_id, deal_id)
    references public.deals (organization_id, id) on delete set null (deal_id)
);
create index if not exists assets_product_idx on public.assets (organization_id, product_id);
create index if not exists assets_contact_idx on public.assets (organization_id, contact_id);
create index if not exists assets_company_idx on public.assets (organization_id, company_id);
create index if not exists assets_deal_idx on public.assets (organization_id, deal_id);
create index if not exists assets_former_contact_idx on public.assets (organization_id, former_contact_id) where former_contact_id is not null;
create index if not exists assets_former_company_idx on public.assets (organization_id, former_company_id) where former_company_id is not null;
create index if not exists assets_org_created_idx on public.assets (organization_id, created_at desc);

comment on table public.assets is 'FSM-01: an asset installed at a customer; rights follow its contact, else company, else deal';
comment on column public.assets.former_contact_id is 'server only: the contact this asset named when the contact was purged';
comment on column public.assets.former_company_id is 'server only: the company this asset named when the company was purged';

alter table public.assets enable row level security;
revoke all on public.assets from anon, authenticated;
grant select, delete on public.assets to authenticated;
grant insert (organization_id, name, product_id, serial_number, installed_on, address, warranty_ends_on, notes, contact_id, company_id, deal_id)
  on public.assets to authenticated;
grant update (name, product_id, serial_number, installed_on, address, warranty_ends_on, notes, contact_id, company_id, deal_id)
  on public.assets to authenticated;

-- ----------------------------------------------------------------------------
-- Who may write a field service row: the one who may edit its contact, else its company, else its deal (PRM-03 / PRM-04
-- narrowing included), in a writable business; a row with no record is the owners' and admins'.
-- ----------------------------------------------------------------------------
create or replace function app.field_service_editable(p_org uuid, p_contact uuid, p_company uuid, p_deal uuid) returns boolean
language sql stable security definer
set search_path = ''
as $$
  select coalesce(app.org_writable(p_org), false) and case
    when p_contact is not null then exists (
      select 1 from public.contacts c
       where c.organization_id = p_org and c.id = p_contact and c.deleted_at is null
         and app.can_edit_record(c.organization_id, c.owner_id, c.team_id)
         and app.my_record_edit_ok(c.organization_id, 'contact', c.owner_id, c.team_id, c.created_by, null))
    when p_company is not null then exists (
      select 1 from public.companies c
       where c.organization_id = p_org and c.id = p_company and c.deleted_at is null
         and app.can_edit_record(c.organization_id, c.owner_id, c.team_id)
         and app.my_record_edit_ok(c.organization_id, 'company', c.owner_id, c.team_id, c.created_by, null))
    when p_deal is not null then exists (
      select 1 from public.deals d
       where d.organization_id = p_org and d.id = p_deal and d.deleted_at is null
         and app.can_edit_record(d.organization_id, d.owner_id, d.team_id)
         and app.my_record_edit_ok(d.organization_id, 'deal', d.owner_id, d.team_id, d.created_by, d.pipeline_id))
    else coalesce(app.is_admin(p_org), false)
  end;
$$;
revoke all on function app.field_service_editable(uuid, uuid, uuid, uuid) from public, anon;
grant execute on function app.field_service_editable(uuid, uuid, uuid, uuid) to authenticated, service_role;

do $$
begin
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'assets' and policyname = 'assets_select') then
    create policy assets_select on public.assets for select to authenticated
      using (case when assets.contact_id is not null
                  then exists (select 1 from public.contacts c where c.organization_id = assets.organization_id and c.id = assets.contact_id)
                  when assets.company_id is not null
                  then exists (select 1 from public.companies c where c.organization_id = assets.organization_id and c.id = assets.company_id)
                  when assets.deal_id is not null
                  then exists (select 1 from public.deals d where d.organization_id = assets.organization_id and d.id = assets.deal_id)
                  else coalesce(app.role_in(assets.organization_id) in ('owner', 'admin', 'manager'), false)
             end);
  end if;
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'assets' and policyname = 'assets_insert') then
    create policy assets_insert on public.assets for insert to authenticated
      with check (app.field_service_editable(organization_id, contact_id, company_id, deal_id));
  end if;
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'assets' and policyname = 'assets_update') then
    create policy assets_update on public.assets for update to authenticated
      using (app.field_service_editable(organization_id, contact_id, company_id, deal_id))
      with check (app.field_service_editable(organization_id, contact_id, company_id, deal_id));
  end if;
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'assets' and policyname = 'assets_delete') then
    create policy assets_delete on public.assets for delete to authenticated
      using (app.field_service_editable(organization_id, contact_id, company_id, deal_id));
  end if;
end;
$$;

create or replace trigger assets_touch before update on public.assets
  for each row execute function app.touch_row();
create or replace trigger assets_audit after insert or update or delete on public.assets
  for each row execute function app.audit_row();

-- The plan key for a person's write (definer: an outsider gets RLS's plain 42501 first). A server write made inside another
-- trigger (a purge's set-null, the detach, a merge, an erasure: pg_trigger_depth() > 1) never needs it.
create or replace function app.field_service_key_check() returns trigger
language plpgsql security definer
set search_path = ''
as $$
begin
  if auth.uid() is null or pg_trigger_depth() > 1 or not app.is_member(new.organization_id) then
    return new;
  end if;
  if not coalesce(app.org_has_feature(new.organization_id, 'field_service'), false) then
    raise exception 'field service is not in the plan' using errcode = 'P0001', hint = 'feature:field_service';
  end if;
  return new;
end;
$$;
revoke all on function app.field_service_key_check() from public, anon, authenticated, service_role;
create or replace trigger assets_key_check before insert or update on public.assets
  for each row execute function app.field_service_key_check();

-- A person names a customer and links only live records they read, and an offerable product (invoker: RLS reads them)
create or replace function app.assets_links_check() returns trigger
language plpgsql
set search_path = ''
as $$
begin
  -- a server write, or an outsider (RLS answers the outsider with its plain 42501)
  if current_user <> 'authenticated' or not app.is_member(new.organization_id) then
    return new;
  end if;
  if new.contact_id is null and new.company_id is null
     and (tg_op = 'INSERT' or old.contact_id is not null or old.company_id is not null) then
    raise exception 'an asset needs a customer' using errcode = 'P0001', hint = 'asset:customer';
  end if;
  if new.contact_id is not null and (tg_op = 'INSERT' or new.contact_id is distinct from old.contact_id)
     and not exists (select 1 from public.contacts c where c.organization_id = new.organization_id and c.id = new.contact_id and c.deleted_at is null) then
    raise exception 'the contact cannot be linked' using errcode = 'P0001', hint = 'asset:link';
  end if;
  if new.company_id is not null and (tg_op = 'INSERT' or new.company_id is distinct from old.company_id)
     and not exists (select 1 from public.companies c where c.organization_id = new.organization_id and c.id = new.company_id and c.deleted_at is null) then
    raise exception 'the company cannot be linked' using errcode = 'P0001', hint = 'asset:link';
  end if;
  if new.deal_id is not null and (tg_op = 'INSERT' or new.deal_id is distinct from old.deal_id)
     and not exists (select 1 from public.deals d where d.organization_id = new.organization_id and d.id = new.deal_id and d.deleted_at is null) then
    raise exception 'the deal cannot be linked' using errcode = 'P0001', hint = 'asset:link';
  end if;
  if new.product_id is not null and (tg_op = 'INSERT' or new.product_id is distinct from old.product_id)
     and not exists (select 1 from public.products p where p.organization_id = new.organization_id and p.id = new.product_id
                        and p.is_active and p.archived_at is null) then
    raise exception 'the product cannot be picked' using errcode = 'P0001', hint = 'asset:product';
  end if;
  return new;
end;
$$;
revoke all on function app.assets_links_check() from public, anon;
grant execute on function app.assets_links_check() to authenticated;
create or replace trigger assets_links_check before insert or update of contact_id, company_id, deal_id, product_id on public.assets
  for each row execute function app.assets_links_check();

-- ----------------------------------------------------------------------------
-- Privacy: a purged contact or company is remembered, and its erasure reaches the assets
-- ----------------------------------------------------------------------------
create or replace function app.assets_detach() returns trigger
language plpgsql security definer
set search_path = ''
as $$
begin
  -- the business itself is being deleted: everything goes by the cascade
  if not app.org_exists(old.organization_id) then
    return old;
  end if;
  if tg_table_name = 'contacts' then
    update public.assets a set former_contact_id = old.id
     where a.organization_id = old.organization_id and a.contact_id = old.id;
  elsif tg_table_name = 'companies' then
    update public.assets a set former_company_id = old.id
     where a.organization_id = old.organization_id and a.company_id = old.id;
  end if;
  return old;
end;
$$;
revoke all on function app.assets_detach() from public, anon, authenticated, service_role;

create or replace trigger contacts_assets_detach before delete on public.contacts
  for each row execute function app.assets_detach();
create or replace trigger companies_assets_detach before delete on public.companies
  for each row execute function app.assets_detach();

create or replace function app.assets_erase() returns trigger
language plpgsql security definer
set search_path = ''
as $$
declare
  v_col text := case new.entity_type when 'contacts' then 'contact_id' else 'company_id' end;
  v_ids uuid[];
begin
  with erased as (
    update public.assets a
       set name = 'נכס (פרטי הלקוח נמחקו)', address = null, notes = null
     where a.organization_id = new.organization_id
       and ((new.entity_type = 'contacts' and (a.contact_id = new.entity_id or a.former_contact_id = new.entity_id))
         or (new.entity_type = 'companies' and (a.company_id = new.entity_id or a.former_company_id = new.entity_id)))
    returning a.id)
  select coalesce(array_agg(e.id), '{}'::uuid[]) into v_ids from erased e;
  -- the history of those assets (and the entry the update above just wrote), and of deleted assets that named the record
  update public.audit_log a set changes = '{"erased": true}'::jsonb
   where a.organization_id = new.organization_id and a.entity_type = 'assets'
     and (a.entity_id = any (v_ids)
          or a.changes ->> v_col = new.entity_id::text
          or a.changes -> v_col ->> 'old' = new.entity_id::text
          or a.changes -> v_col ->> 'new' = new.entity_id::text);
  return null;
end;
$$;
revoke all on function app.assets_erase() from public, anon, authenticated, service_role;

create or replace trigger audit_log_assets_erase after insert on public.audit_log
  for each row when (new.action = 'erase' and new.entity_type in ('contacts', 'companies') and new.entity_id is not null)
  execute function app.assets_erase();

-- ----------------------------------------------------------------------------
-- A merge moves the duplicate's assets to the kept record (through the `merged` entry)
-- ----------------------------------------------------------------------------
create or replace function app.merge_assets() returns trigger
language plpgsql security definer
set search_path = ''
as $$
declare
  v_merged uuid;
begin
  if (new.metadata ->> 'merged_id') !~ '^[0-9a-fA-F-]{36}$' then
    return null;
  end if;
  v_merged := (new.metadata ->> 'merged_id')::uuid;
  if new.contact_id is not null and v_merged <> new.contact_id then
    update public.assets a set contact_id = new.contact_id
     where a.organization_id = new.organization_id and a.contact_id = v_merged;
  elsif new.company_id is not null and v_merged <> new.company_id then
    update public.assets a set company_id = new.company_id
     where a.organization_id = new.organization_id and a.company_id = v_merged;
  end if;
  return null;
end;
$$;
revoke all on function app.merge_assets() from public, anon, authenticated, service_role;

create or replace trigger activities_merge_assets after insert on public.activities
  for each row
  when (new.type = 'system' and (new.contact_id is not null or new.company_id is not null) and new.metadata ? 'merged_id')
  execute function app.merge_assets();

notify pgrst, 'reload schema';
