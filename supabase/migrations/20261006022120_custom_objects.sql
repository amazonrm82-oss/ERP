-- =============================================================================
-- FLD-13 (wave 6, reduced form): custom objects (נכס, פוליסה, קורס, רכב) - a list, a card and fields only
-- =============================================================================
-- Owner, 1 January 2027, answer (1147) ב: "a list, a card and fields give a clinic a 'policy' and a studio a 'course';
-- automations and reports on a custom object are a project of their own". So: NO automations, NO reports, NO public page.
-- Plan keys: the owner's pricing of 13 October 2026 (014620) already holds `custom_objects` (pro and business) and the quota
-- `max_custom_objects` (0/0/3/20); no plan row is rewritten here. app.plan_key_defaults gains only the missing fallback
-- "custom_objects": false (off where a plan lacks the key; PLAN_KEY_FALLBACK mirrors it). The key is not listed by
-- public.plans_public yet (capabilities.ts keeps `custom_objects` built: false).
--
-- * public.custom_object_types: an object type the business defines (singular and plural Hebrew names, an optional icon
--   from a closed list of the app's icons, is_active, position). Members read; owners and admins of a writable business
--   write. Adding, changing and switching on need the key; switching off (nothing else changed) and removing never do. At
--   most app.org_limit(org, 'max_custom_objects') types (the plan's quota, per-business override; null = no cap), counted
--   under an advisory lock (hint limit:max_custom_objects). A type that still has records is not removed
--   (hint custom_object_type:in_use): it is switched off. Audited.
-- * Fields reuse the custom-field machinery: field_definitions.object_type takes 'custom:<type id>' (one namespace of keys
--   per type), with field_definitions.custom_object_type_id filled by the trigger below from object_type (composite FK
--   cascade: removing a type removes its fields; the check and the FK are added not valid and validated in
--   20261006022121_custom_objects_validate, RVW-136). A custom object field is of a plain type only, exactly as a product
--   field (PRD-01 follow-up): never user, record_link, file or a computed type, never unique, never conditional, never
--   moved to or from a custom object (trigger field_definitions_ab_custom_object_check, definer, outsider guard first;
--   hints custom_field:custom_object_type|custom_object_unique|custom_object_condition|type_locked). Adding a field or
--   changing an active one needs the key; switching a field off and removing one never do.
--   app.check_custom_fields and app.custom_fields_defined_recheck (021401's / 021362's bodies plus one mapping line) read
--   the record's own type for trigger argument 'custom_object'; app.custom_field_uses (021978's body plus the custom branch)
--   counts a custom object field's values, so a field in use is not removed (FLD's delete guard).
-- * public.custom_object_records: one record of a type (title 1..200, custom_fields, an optional contact and/or deal,
--   owner and team). Rights follow the linked deal, else the linked contact (the rule of quotes: reading = the caller reads
--   that deal / contact under its own RLS; writing and removing = app.custom_object_link_editable,
--   today app.quote_editable: "may edit that live deal / contact", shares and the PRM-03 edit scope included; wrapped so a
--   later change to the quote rule does not silently move these rights), else the business's visibility rules for an owned record
--   (app.can_read_record / can_edit_record / can_delete_record on owner and team, as projects). A person's write needs the
--   key and an active type (hints feature:custom_objects, custom_object_record:type_inactive) and links only a live deal /
--   contact the person reads (hint custom_object_record:link). No recycle bin: a removed record is gone (its audit entry
--   keeps the snapshot, erased with the contact, below). The contact link cascades (a purge or erasure of the person takes
--   their records with it); the deal link is set null (the record then follows its contact, else its owner).
--   A record with both a deal and a contact is judged by the deal alone (as a quote). A record whose linked deal or contact
--   is in the recycle bin cannot be edited or removed until the parent is restored (the rule asks for a live parent); it
--   is still read while the parent is readable.
--   The key is asked only of a person's own direct write (current_user = 'authenticated' and pg_trigger_depth() = 1): an FK
--   set-null (a deal purge, a team removal), the merge trigger and other server writes keep working after a downgrade.
--   A person who sets or changes owner_id names an active non-viewer member (hint custom_object_record:owner).
-- * Merge: a contact merge moves the duplicate's records to the kept contact through the `merged` entry (trigger
--   activities_merge_custom_object_records; app.merge_move_links is shared ground and stays as it is).
-- * Erasure: an `erase` audit entry of a contact erases the audit history of every custom object record that ever named it
--   (trigger audit_log_custom_object_records_erase; the records themselves went with the contact's purge). Out of
--   scope (accepted): a record linked to a deal only is not reached by the erasure of the deal's contact.
-- * app.sample_untouched and app.import_record_worked (021914's bodies plus one line per record type): a linked record is
--   real work.
-- No statement deletes rows or starts with the destructive keyword; every statement is safe to run twice.

-- app.plan_key_defaults: 021910's body (the latest) plus "custom_objects": false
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
    "custom_objects": false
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
-- The object types
-- ----------------------------------------------------------------------------
create table if not exists public.custom_object_types (
  id              uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations (id) on delete cascade,
  name_singular   text not null check (char_length(name_singular) between 1 and 40 and name_singular = btrim(name_singular) and name_singular !~ '[[:cntrl:]]'),
  name_plural     text not null check (char_length(name_plural) between 1 and 40 and name_plural = btrim(name_plural) and name_plural !~ '[[:cntrl:]]'),
  -- a closed list of the app's icons (CUSTOM_OBJECT_ICONS in src/features/custom-objects/model.ts)
  icon            text check (icon is null or icon in ('home', 'building', 'calendar', 'tag', 'form', 'order', 'quote', 'users', 'bolt', 'board', 'check')),
  is_active       boolean not null default true,
  position        integer not null default 0,
  created_by      uuid references auth.users (id) on delete set null,
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now(),
  unique (organization_id, id)
);
create unique index if not exists custom_object_types_plural_unique on public.custom_object_types (organization_id, lower(name_plural));

comment on table public.custom_object_types is 'FLD-13: an object type a business defines (a list, a card and fields; no automations or reports)';

alter table public.custom_object_types enable row level security;
revoke all on public.custom_object_types from anon, authenticated;
grant select, delete on public.custom_object_types to authenticated;
grant insert (organization_id, name_singular, name_plural, icon, is_active, position) on public.custom_object_types to authenticated;
grant update (name_singular, name_plural, icon, is_active, position) on public.custom_object_types to authenticated;

do $$
begin
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'custom_object_types' and policyname = 'custom_object_types_select') then
    create policy custom_object_types_select on public.custom_object_types for select to authenticated
      using (app.is_member(organization_id));
  end if;
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'custom_object_types' and policyname = 'custom_object_types_insert') then
    create policy custom_object_types_insert on public.custom_object_types for insert to authenticated
      with check (app.is_admin(organization_id) and app.org_writable(organization_id));
  end if;
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'custom_object_types' and policyname = 'custom_object_types_update') then
    create policy custom_object_types_update on public.custom_object_types for update to authenticated
      using (app.is_admin(organization_id) and app.org_writable(organization_id))
      with check (app.is_admin(organization_id) and app.org_writable(organization_id));
  end if;
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'custom_object_types' and policyname = 'custom_object_types_delete') then
    create policy custom_object_types_delete on public.custom_object_types for delete to authenticated
      using (app.is_admin(organization_id) and app.org_writable(organization_id));
  end if;
end;
$$;

create or replace function app.custom_object_types_guard() returns trigger
language plpgsql security definer
set search_path = ''
as $$
declare
  v_org uuid := coalesce(new.organization_id, old.organization_id);
  v_max numeric;
begin
  -- RVW-23: an outsider gets RLS's plain 42501 and learns nothing about another business
  if auth.uid() is not null and not app.is_admin(v_org) then
    return coalesce(new, old);
  end if;
  if tg_op = 'DELETE' then
    -- the business itself is going away (its records go with it)
    if not app.org_exists(old.organization_id) then
      return old;
    end if;
    -- a type that still has records is switched off, not removed (its records would be left without a type)
    if exists (select 1 from public.custom_object_records r where r.organization_id = old.organization_id and r.object_type_id = old.id) then
      raise exception 'the object type has records' using errcode = 'P0001', hint = 'custom_object_type:in_use';
    end if;
    return old;
  end if;
  if tg_op = 'UPDATE' and new.created_by is distinct from old.created_by then
    new.created_by := old.created_by;
  end if;
  if tg_op = 'INSERT' and auth.uid() is not null then
    new.created_by := auth.uid();
  end if;
  -- the key for adding, changing or switching on; switching one off (nothing else changed) never needs it
  if auth.uid() is not null and not coalesce(app.org_has_feature(new.organization_id, 'custom_objects'), false)
     and not (tg_op = 'UPDATE' and old.is_active and not new.is_active
              and row(new.name_singular, new.name_plural, new.icon, new.position)
                  is not distinct from row(old.name_singular, old.name_plural, old.icon, old.position)) then
    raise exception 'custom objects are not in the plan' using errcode = 'P0001', hint = 'feature:custom_objects';
  end if;
  if tg_op = 'INSERT' then
    perform pg_advisory_xact_lock(hashtextextended('custom_object_types:' || new.organization_id::text, 0));
    v_max := app.org_limit(new.organization_id, 'max_custom_objects');
    if v_max is not null
       and (select count(*) from public.custom_object_types t where t.organization_id = new.organization_id) >= v_max then
      raise exception 'plan limit reached: max_custom_objects' using errcode = 'P0001', hint = 'limit:max_custom_objects';
    end if;
  end if;
  return new;
end;
$$;
revoke all on function app.custom_object_types_guard() from public, anon, authenticated;

create or replace trigger custom_object_types_guard before insert or update or delete on public.custom_object_types
  for each row execute function app.custom_object_types_guard();
create or replace trigger custom_object_types_touch before update on public.custom_object_types
  for each row execute function app.touch_row();
create or replace trigger custom_object_types_audit after insert or update or delete on public.custom_object_types
  for each row execute function app.audit_row();

-- ----------------------------------------------------------------------------
-- Fields: field_definitions.object_type 'custom:<type id>'
-- ----------------------------------------------------------------------------
alter table public.field_definitions add column if not exists custom_object_type_id uuid;
do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'field_definitions_custom_object_type_fkey') then
    alter table public.field_definitions add constraint field_definitions_custom_object_type_fkey
      foreign key (organization_id, custom_object_type_id)
      references public.custom_object_types (organization_id, id) on delete cascade not valid;
  end if;
  if not exists (select 1 from pg_constraint where conname = 'field_definitions_custom_object_shape') then
    alter table public.field_definitions add constraint field_definitions_custom_object_shape
      check ((custom_object_type_id is null and object_type !~ '^custom:')
             or (custom_object_type_id is not null and object_type = 'custom:' || custom_object_type_id::text)) not valid;
  end if;
end;
$$;
create index if not exists field_definitions_custom_object_type_idx on public.field_definitions (organization_id, custom_object_type_id);

alter table public.field_definitions drop constraint if exists field_definitions_object_type_check;
alter table public.field_definitions add constraint field_definitions_object_type_check
  check (object_type in ('lead', 'contact', 'company', 'deal', 'product')
         or object_type ~ '^custom:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$') not valid;

create or replace function app.field_definitions_custom_object_check() returns trigger
language plpgsql security definer
set search_path = ''
as $$
begin
  -- the type id follows object_type (the app writes object_type only; no client grant on the column)
  if new.object_type ~ '^custom:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then
    new.custom_object_type_id := substr(new.object_type, 8)::uuid;
  else
    new.custom_object_type_id := null;
  end if;
  -- RVW-23: an outsider gets RLS's plain 42501 and learns nothing about another business
  if auth.uid() is not null and not app.is_admin(new.organization_id) then
    return new;
  end if;
  if tg_op = 'UPDATE' and new.object_type is distinct from old.object_type
     and (new.object_type like 'custom:%' or old.object_type like 'custom:%') then
    raise exception 'the record type of this field cannot change' using errcode = 'P0001', hint = 'custom_field:type_locked';
  end if;
  if new.custom_object_type_id is null then
    return new;
  end if;
  -- the key for adding a field or changing an active one; switching a field off never needs it
  if auth.uid() is not null and (tg_op = 'INSERT' or new.is_active)
     and not coalesce(app.org_has_feature(new.organization_id, 'custom_objects'), false) then
    raise exception 'custom objects are not in the plan' using errcode = 'P0001', hint = 'feature:custom_objects';
  end if;
  if new.field_type in ('user', 'record_link', 'file', 'formula', 'rollup', 'autonumber') then
    raise exception 'a custom object field cannot be of this type' using errcode = 'P0001', hint = 'custom_field:custom_object_type';
  end if;
  if new.is_unique then
    raise exception 'a custom object field cannot be unique' using errcode = 'P0001', hint = 'custom_field:custom_object_unique';
  end if;
  if new.condition is not null and jsonb_typeof(new.condition) <> 'null' then
    raise exception 'a custom object field has no condition' using errcode = 'P0001', hint = 'custom_field:custom_object_condition';
  end if;
  return new;
end;
$$;
revoke all on function app.field_definitions_custom_object_check() from public, anon, authenticated;

-- "ab": right after the product check, before the other checks of field_definitions (computed, condition, settings)
create or replace trigger field_definitions_ab_custom_object_check before insert or update on public.field_definitions
  for each row execute function app.field_definitions_custom_object_check();

-- ----------------------------------------------------------------------------
-- The records
-- ----------------------------------------------------------------------------
create table if not exists public.custom_object_records (
  id              uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations (id) on delete cascade,
  object_type_id  uuid not null,
  title           text not null check (char_length(title) between 1 and 200 and title = btrim(title) and title !~ '[[:cntrl:]]'),
  custom_fields   jsonb not null default '{}'::jsonb check (jsonb_typeof(custom_fields) = 'object'),
  contact_id      uuid,
  deal_id         uuid,
  owner_id        uuid,
  team_id         uuid,
  created_by      uuid references auth.users (id) on delete set null,
  updated_by      uuid references auth.users (id) on delete set null,
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now(),
  unique (organization_id, id),
  constraint custom_object_records_type_fkey foreign key (organization_id, object_type_id)
    references public.custom_object_types (organization_id, id),
  constraint custom_object_records_contact_fkey foreign key (organization_id, contact_id)
    references public.contacts (organization_id, id) on delete cascade,
  constraint custom_object_records_deal_fkey foreign key (organization_id, deal_id)
    references public.deals (organization_id, id) on delete set null (deal_id),
  constraint custom_object_records_owner_fkey foreign key (organization_id, owner_id)
    references public.memberships (organization_id, user_id),
  constraint custom_object_records_team_fkey foreign key (organization_id, team_id)
    references public.teams (organization_id, id) on delete set null (team_id)
);
create index if not exists custom_object_records_type_idx on public.custom_object_records (organization_id, object_type_id, created_at);
create index if not exists custom_object_records_type_fk_idx on public.custom_object_records (organization_id, object_type_id);
create index if not exists custom_object_records_contact_idx on public.custom_object_records (organization_id, contact_id);
create index if not exists custom_object_records_deal_idx on public.custom_object_records (organization_id, deal_id);
create index if not exists custom_object_records_owner_idx on public.custom_object_records (organization_id, owner_id);
create index if not exists custom_object_records_team_idx on public.custom_object_records (organization_id, team_id);

comment on table public.custom_object_records is 'FLD-13: a record of a custom object type; rights follow its deal, else its contact, else its owner and team';

-- Who may write a linked record: today exactly the quote rule ("may edit that live deal / contact"); its own name so a
-- quote-specific change does not silently move these rights
create or replace function app.custom_object_link_editable(p_org uuid, p_deal uuid, p_contact uuid) returns boolean
language sql stable security invoker
set search_path = ''
as $$
  select app.quote_editable(p_org, p_deal, p_contact)
$$;
revoke all on function app.custom_object_link_editable(uuid, uuid, uuid) from public, anon;
grant execute on function app.custom_object_link_editable(uuid, uuid, uuid) to authenticated;

alter table public.custom_object_records enable row level security;
revoke all on public.custom_object_records from anon, authenticated;
grant select, delete on public.custom_object_records to authenticated;
grant insert (organization_id, object_type_id, title, custom_fields, contact_id, deal_id, owner_id, team_id)
  on public.custom_object_records to authenticated;
grant update (title, custom_fields, contact_id, deal_id, owner_id, team_id) on public.custom_object_records to authenticated;

do $$
begin
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'custom_object_records' and policyname = 'custom_object_records_select') then
    create policy custom_object_records_select on public.custom_object_records for select to authenticated
      using (case when custom_object_records.deal_id is not null
                  then exists (select 1 from public.deals d where d.organization_id = custom_object_records.organization_id and d.id = custom_object_records.deal_id)
                  when custom_object_records.contact_id is not null
                  then exists (select 1 from public.contacts c where c.organization_id = custom_object_records.organization_id and c.id = custom_object_records.contact_id)
                  else app.can_read_record(custom_object_records.organization_id, custom_object_records.owner_id, custom_object_records.team_id)
             end);
  end if;
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'custom_object_records' and policyname = 'custom_object_records_insert') then
    create policy custom_object_records_insert on public.custom_object_records for insert to authenticated
      with check (app.can_write(organization_id)
                  and case when deal_id is not null or contact_id is not null
                           then app.custom_object_link_editable(organization_id, deal_id, contact_id)
                           else app.can_edit_record(organization_id, owner_id, team_id)
                      end);
  end if;
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'custom_object_records' and policyname = 'custom_object_records_update') then
    create policy custom_object_records_update on public.custom_object_records for update to authenticated
      using (app.can_write(organization_id)
             and case when deal_id is not null or contact_id is not null
                      then app.custom_object_link_editable(organization_id, deal_id, contact_id)
                      else app.can_edit_record(organization_id, owner_id, team_id)
                 end)
      with check (app.can_write(organization_id)
                  and case when deal_id is not null or contact_id is not null
                           then app.custom_object_link_editable(organization_id, deal_id, contact_id)
                           else app.can_edit_record(organization_id, owner_id, team_id)
                      end);
  end if;
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'custom_object_records' and policyname = 'custom_object_records_delete') then
    create policy custom_object_records_delete on public.custom_object_records for delete to authenticated
      using (app.can_write(organization_id)
             and case when deal_id is not null or contact_id is not null
                      then app.custom_object_link_editable(organization_id, deal_id, contact_id)
                      else app.can_delete_record(organization_id, owner_id, team_id)
                 end);
  end if;
end;
$$;

-- The key, an active type, and who wrote it (definer: it reads the type whoever writes)
create or replace function app.custom_object_records_guard() returns trigger
language plpgsql security definer
set search_path = ''
as $$
begin
  if auth.uid() is not null and not app.is_member(new.organization_id) then
    return new;
  end if;
  if tg_op = 'INSERT' then
    new.created_by := coalesce(auth.uid(), new.created_by);
  else
    new.created_by := old.created_by;
    new.object_type_id := old.object_type_id;
  end if;
  new.updated_by := coalesce(auth.uid(), new.updated_by);
  -- only a person's own direct write (depth 1: not an FK set-null, a merge trigger or any other server path) asks the key,
  -- an active type and a usable owner, so those server writes keep working after a downgrade
  if auth.uid() is not null and pg_trigger_depth() = 1 then
    -- (the writer themself, the default owner, is judged by RLS: a viewer cannot write at all)
    if new.owner_id is not null and new.owner_id is distinct from auth.uid()
       and (tg_op = 'INSERT' or new.owner_id is distinct from old.owner_id)
       and not exists (select 1 from public.memberships m
                        where m.organization_id = new.organization_id and m.user_id = new.owner_id
                          and m.status = 'active' and m.role <> 'viewer') then
      raise exception 'the owner is not an active member' using errcode = 'P0001', hint = 'custom_object_record:owner';
    end if;
    if not coalesce(app.org_has_feature(new.organization_id, 'custom_objects'), false) then
      raise exception 'custom objects are not in the plan' using errcode = 'P0001', hint = 'feature:custom_objects';
    end if;
    if tg_op = 'INSERT' and not exists (select 1 from public.custom_object_types t
                                         where t.organization_id = new.organization_id and t.id = new.object_type_id and t.is_active) then
      raise exception 'the object type is switched off' using errcode = 'P0001', hint = 'custom_object_record:type_inactive';
    end if;
  end if;
  return new;
end;
$$;
revoke all on function app.custom_object_records_guard() from public, anon, authenticated;

-- A person links only a live contact or deal they read (invoker: RLS reads them), and owns as an active member
create or replace function app.custom_object_records_links_check() returns trigger
language plpgsql
set search_path = ''
as $$
begin
  -- a server write, or an outsider (RLS answers the outsider with its plain 42501)
  if current_user <> 'authenticated' or not app.is_member(new.organization_id) then
    return new;
  end if;
  if new.deal_id is not null and (tg_op = 'INSERT' or new.deal_id is distinct from old.deal_id)
     and not exists (select 1 from public.deals d where d.organization_id = new.organization_id and d.id = new.deal_id and d.deleted_at is null) then
    raise exception 'the deal cannot be linked' using errcode = 'P0001', hint = 'custom_object_record:link';
  end if;
  if new.contact_id is not null and (tg_op = 'INSERT' or new.contact_id is distinct from old.contact_id)
     and not exists (select 1 from public.contacts c where c.organization_id = new.organization_id and c.id = new.contact_id and c.deleted_at is null) then
    raise exception 'the contact cannot be linked' using errcode = 'P0001', hint = 'custom_object_record:link';
  end if;
  return new;
end;
$$;
revoke all on function app.custom_object_records_links_check() from public, anon, authenticated;

-- A person's new record gets the defaults of its type's active fields (invoker: the person reads their business's fields)
create or replace function app.custom_object_custom_field_defaults() returns trigger
language plpgsql security invoker
set search_path = ''
as $$
begin
  if current_user not in ('authenticated', 'anon') then
    return new;
  end if;
  new.custom_fields := (app.custom_field_defaults_apply(new.organization_id, 'custom:' || new.object_type_id::text, new.custom_fields)).p_result;
  return new;
end;
$$;
revoke all on function app.custom_object_custom_field_defaults() from public, anon, authenticated;

create or replace trigger custom_object_records_default_owner before insert on public.custom_object_records
  for each row execute function app.default_owner();
create or replace trigger custom_object_records_guard before insert or update on public.custom_object_records
  for each row execute function app.custom_object_records_guard();
create or replace trigger custom_object_records_links_check before insert or update on public.custom_object_records
  for each row execute function app.custom_object_records_links_check();
-- "cf_defaults" < "cf_merge" < "custom_fields_check": the check sees the defaults and the merged object
create or replace trigger custom_object_records_cf_defaults before insert on public.custom_object_records
  for each row execute function app.custom_object_custom_field_defaults();
create or replace trigger custom_object_records_cf_merge before update of custom_fields on public.custom_object_records
  for each row execute function app.merge_custom_fields();
create or replace trigger custom_object_records_custom_fields_check before insert or update of custom_fields on public.custom_object_records
  for each row execute function app.check_custom_fields('custom_object');
create or replace trigger custom_object_records_cf_defined_recheck after insert or update of custom_fields on public.custom_object_records
  for each row execute function app.custom_fields_defined_recheck('custom_object');
create or replace trigger custom_object_records_touch before update on public.custom_object_records
  for each row execute function app.touch_row();
create or replace trigger custom_object_records_audit after insert or update or delete on public.custom_object_records
  for each row execute function app.audit_row();

-- ----------------------------------------------------------------------------
-- A contact merge moves the duplicate's records to the kept contact (through the `merged` entry)
-- ----------------------------------------------------------------------------
create or replace function app.merge_custom_object_records() returns trigger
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
    update public.custom_object_records r set contact_id = new.contact_id
     where r.organization_id = new.organization_id and r.contact_id = v_merged;
  end if;
  return null;
end;
$$;
revoke all on function app.merge_custom_object_records() from public, anon, authenticated, service_role;

create or replace trigger activities_merge_custom_object_records after insert on public.activities
  for each row
  when (new.type = 'system' and new.contact_id is not null and new.metadata ? 'merged_id')
  execute function app.merge_custom_object_records();

-- ----------------------------------------------------------------------------
-- A contact's erasure erases the history of every custom object record that ever named it
-- ----------------------------------------------------------------------------
create or replace function app.custom_object_records_erase() returns trigger
language plpgsql security definer
set search_path = ''
as $$
declare
  v_id text := new.entity_id::text;
begin
  update public.audit_log a set changes = '{"erased": true}'::jsonb
   where a.organization_id = new.organization_id and a.entity_type = 'custom_object_records'
     and a.changes <> '{"erased": true}'::jsonb
     and a.entity_id in (
       select x.entity_id from public.audit_log x
        where x.organization_id = new.organization_id and x.entity_type = 'custom_object_records'
          and (x.changes ->> 'contact_id' = v_id
               or x.changes -> 'contact_id' ->> 'old' = v_id
               or x.changes -> 'contact_id' ->> 'new' = v_id)
       union
       select r.id from public.custom_object_records r
        where r.organization_id = new.organization_id and r.contact_id = new.entity_id);
  return null;
end;
$$;
revoke all on function app.custom_object_records_erase() from public, anon, authenticated, service_role;

create or replace trigger audit_log_custom_object_records_erase after insert on public.audit_log
  for each row when (new.action = 'erase' and new.entity_type = 'contacts' and new.entity_id is not null)
  execute function app.custom_object_records_erase();

-- ----------------------------------------------------------------------------
-- Field machinery: the record's own type (one mapping line each), and the values a field holds
-- ----------------------------------------------------------------------------
-- app.check_custom_fields: 021401's body plus the FLD-13 mapping lines
create or replace function app.check_custom_fields() returns trigger
language plpgsql security invoker
set search_path = ''
as $$
declare
  v_object text := tg_argv[0];
  v_old jsonb := '{}'::jsonb;
  v_key text;
  v_value jsonb;
  v_type text;
  v_options jsonb;
  v_read_only boolean;
  v_label text;
  v_target text;
  v_id uuid;
  v_found boolean;
begin
  if current_user not in ('authenticated', 'anon') then
    return new;
  end if;
  -- FLD-13: a custom object record's fields are those of its own object type ('custom:<type id>'); read from the row as
  -- json, so the expression is valid on every table this trigger fires on
  if v_object = 'custom_object' then
    v_object := 'custom:' || (to_jsonb(new) ->> 'object_type_id');
  end if;
  if tg_op = 'UPDATE' then
    if new.custom_fields is not distinct from old.custom_fields then
      return new;
    end if;
    v_old := coalesce(old.custom_fields, '{}'::jsonb);
    -- FLD-07: a read-only value that is filled may not be cleared (nor removed with its key)
    select f.label into v_label
      from jsonb_each(v_old) e
      join public.field_definitions f
        on f.organization_id = new.organization_id and f.object_type = v_object and f.key = e.key
     where f.is_read_only and not app.custom_value_empty(e.value)
       and app.custom_value_empty(new.custom_fields -> e.key)
     limit 1;
    if v_label is not null then
      raise exception 'custom field is read-only' using errcode = 'P0001', hint = 'custom_field:read_only', detail = v_label;
    end if;
  end if;

  for v_key, v_value in select e.key, e.value from jsonb_each(new.custom_fields) e loop
    continue when v_old -> v_key is not distinct from v_value;
    v_type := null;
    select f.field_type, f.options, f.is_read_only, f.label, f.link_target into v_type, v_options, v_read_only, v_label, v_target
      from public.field_definitions f
     where f.organization_id = new.organization_id and f.object_type = v_object and f.key = v_key;
    if v_type is null then
      raise exception 'unknown custom field' using errcode = 'P0001', hint = 'custom_field:invalid';
    end if;
    -- FLD-12: a computed field (formula, roll-up, running number) is never written by a person
    if v_type in ('formula', 'rollup', 'autonumber') then
      raise exception 'custom field is computed' using errcode = 'P0001', hint = 'custom_field:computed', detail = v_label;
    end if;
    -- FLD-07 (owner, 13 October 2026): an empty read-only value may be filled once; a filled one is locked
    if tg_op = 'UPDATE' and v_read_only and not app.custom_value_empty(v_old -> v_key) then
      raise exception 'custom field is read-only' using errcode = 'P0001', hint = 'custom_field:read_only', detail = v_label;
    end if;
    if not app.custom_value_ok(v_type, v_options, v_value) then
      raise exception 'invalid value for custom field %', v_key using errcode = 'P0001', hint = 'custom_field:invalid';
    end if;
    -- a "user" field holds a member of the record's organization (RVW-14); the app offers every
    -- membership, a deactivated one included. custom_value_ok has no organization, so it is checked here,
    -- with the caller's rights (members read their organization's memberships). The value is a uuid by now.
    if v_type = 'user' and jsonb_typeof(v_value) = 'string' and not exists (
      select 1 from public.memberships m
       where m.organization_id = new.organization_id and m.user_id = (v_value #>> '{}')::uuid
    ) then
      raise exception 'invalid value for custom field %', v_key using errcode = 'P0001', hint = 'custom_field:invalid';
    end if;
    -- FLD-06 part B: a record link names a live record of the field's target type in this business that the
    -- writer reads (this function is security invoker: RLS decides what is found)
    if v_type = 'record_link' and jsonb_typeof(v_value) = 'string' then
      v_id := (v_value #>> '{}')::uuid;
      v_found := case v_target
        when 'lead' then exists (select 1 from public.leads x where x.organization_id = new.organization_id and x.id = v_id and x.deleted_at is null)
        when 'contact' then exists (select 1 from public.contacts x where x.organization_id = new.organization_id and x.id = v_id and x.deleted_at is null)
        when 'company' then exists (select 1 from public.companies x where x.organization_id = new.organization_id and x.id = v_id and x.deleted_at is null)
        when 'deal' then exists (select 1 from public.deals x where x.organization_id = new.organization_id and x.id = v_id and x.deleted_at is null)
        else false
      end;
      if not v_found then
        raise exception 'the linked record was not found' using errcode = 'P0001', hint = 'custom_field:record_link', detail = v_label;
      end if;
    end if;
    -- FLD-06 part B: a file field names a confirmed file of this record, uploaded for this field
    if v_type = 'file' and jsonb_typeof(v_value) = 'string' then
      v_id := (v_value #>> '{}')::uuid;
      if not exists (
        select 1 from public.files x
         where x.organization_id = new.organization_id and x.id = v_id and x.custom_field_key = v_key
           and x.unconfirmed_since is null
           and case v_object when 'lead' then x.lead_id = new.id when 'contact' then x.contact_id = new.id
                             when 'company' then x.company_id = new.id when 'deal' then x.deal_id = new.id else false end
      ) then
        raise exception 'the file was not found' using errcode = 'P0001', hint = 'custom_field:file', detail = v_label;
      end if;
    end if;
  end loop;
  return new;
end;
$$;
revoke all on function app.check_custom_fields() from public, anon, authenticated;

-- app.custom_fields_defined_recheck: 021362's body plus the FLD-13 mapping lines
create or replace function app.custom_fields_defined_recheck() returns trigger
language plpgsql security invoker
set search_path = ''
as $$
declare
  v_object text := tg_argv[0];
  v_old jsonb := '{}'::jsonb;
  v_key text;
begin
  if current_user not in ('authenticated', 'anon') then
    return null;
  end if;
  -- FLD-13: a custom object record's fields are those of its own object type ('custom:<type id>'); read from the row as
  -- json, so the expression is valid on every table this trigger fires on
  if v_object = 'custom_object' then
    v_object := 'custom:' || (to_jsonb(new) ->> 'object_type_id');
  end if;
  if tg_op = 'UPDATE' then
    if new.custom_fields is not distinct from old.custom_fields then
      return null;
    end if;
    v_old := coalesce(old.custom_fields, '{}'::jsonb);
  end if;
  if new.custom_fields is null or new.custom_fields = '{}'::jsonb then
    return null;
  end if;
  -- a field delete holds this lock exclusively until it commits; afterwards its row is gone
  perform pg_advisory_xact_lock_shared(hashtextextended('custom_unique:' || new.organization_id::text || ':' || v_object, 0));
  select e.key into v_key
    from jsonb_each(new.custom_fields) e
   where (v_old -> e.key) is distinct from e.value
     and not app.custom_value_empty(e.value)
     and not exists (
       select 1 from public.field_definitions f
        where f.organization_id = new.organization_id and f.object_type = v_object and f.key = e.key)
   limit 1;
  if v_key is not null then
    raise exception 'unknown custom field' using errcode = 'P0001', hint = 'custom_field:invalid';
  end if;
  return null;
end;
$$;
revoke all on function app.custom_fields_defined_recheck() from public, anon, authenticated;

-- app.custom_field_uses: 021978's body plus the FLD-13 branch (a custom object type's values)
create or replace function app.custom_field_uses(p_org uuid, p_object text, p_field uuid default null)
returns table (field_id uuid, reason text, uses bigint)
language plpgsql stable security definer
set search_path = ''
as $$
declare
  v_custom uuid;
begin
  -- an outsider learns nothing; a server call (no session) is the guard trigger's own path
  if auth.uid() is not null and not app.is_admin(p_org) then
    raise exception 'not permitted' using errcode = '42501';
  end if;
  -- FLD-13: a custom object type's fields ('custom:<type id>')
  if p_object ~ '^custom:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then
    v_custom := substr(p_object, 8)::uuid;
  elsif p_object is null or p_object not in ('lead', 'contact', 'company', 'deal', 'product') then
    return;
  end if;
  return query
  with f as (
    select d.id, d.key, '(^|[^a-z0-9_])cf:' || d.key || '([^a-z0-9_]|$)' as pat
      from public.field_definitions d
     where d.organization_id = p_org and d.object_type = p_object and (p_field is null or d.id = p_field)
  ),
  vals as (
    -- one field (the guard): its key only
    select f.key, count(*) as n
      from f join public.leads r on r.organization_id = p_org and r.custom_fields ? f.key
     where p_field is not null and p_object = 'lead' and not app.custom_value_empty(r.custom_fields -> f.key)
     group by f.key
    union all
    select f.key, count(*)
      from f join public.contacts r on r.organization_id = p_org and r.custom_fields ? f.key
     where p_field is not null and p_object = 'contact' and not app.custom_value_empty(r.custom_fields -> f.key)
     group by f.key
    union all
    select f.key, count(*)
      from f join public.companies r on r.organization_id = p_org and r.custom_fields ? f.key
     where p_field is not null and p_object = 'company' and not app.custom_value_empty(r.custom_fields -> f.key)
     group by f.key
    union all
    select f.key, count(*)
      from f join public.deals r on r.organization_id = p_org and r.custom_fields ? f.key
     where p_field is not null and p_object = 'deal' and not app.custom_value_empty(r.custom_fields -> f.key)
     group by f.key
    union all
    -- PRD-01 follow-up: a product's values (archived products included)
    select f.key, count(*)
      from f join public.products r on r.organization_id = p_org and r.custom_fields ? f.key
     where p_field is not null and p_object = 'product' and not app.custom_value_empty(r.custom_fields -> f.key)
     group by f.key
    union all
    -- FLD-13: a custom object record's values (the field's own type only)
    select f.key, count(*)
      from f join public.custom_object_records r on r.organization_id = p_org and r.object_type_id = v_custom and r.custom_fields ? f.key
     where p_field is not null and v_custom is not null and not app.custom_value_empty(r.custom_fields -> f.key)
     group by f.key
    union all
    -- every field of the record type (the page): each record's values expanded once
    select e.key, count(*)
      from public.leads r cross join lateral jsonb_each(r.custom_fields) e
     where p_field is null and p_object = 'lead' and r.organization_id = p_org and not app.custom_value_empty(e.value)
     group by e.key
    union all
    select e.key, count(*)
      from public.contacts r cross join lateral jsonb_each(r.custom_fields) e
     where p_field is null and p_object = 'contact' and r.organization_id = p_org and not app.custom_value_empty(e.value)
     group by e.key
    union all
    select e.key, count(*)
      from public.companies r cross join lateral jsonb_each(r.custom_fields) e
     where p_field is null and p_object = 'company' and r.organization_id = p_org and not app.custom_value_empty(e.value)
     group by e.key
    union all
    select e.key, count(*)
      from public.deals r cross join lateral jsonb_each(r.custom_fields) e
     where p_field is null and p_object = 'deal' and r.organization_id = p_org and not app.custom_value_empty(e.value)
     group by e.key
    union all
    select e.key, count(*)
      from public.products r cross join lateral jsonb_each(r.custom_fields) e
     where p_field is null and p_object = 'product' and r.organization_id = p_org and not app.custom_value_empty(e.value)
     group by e.key
    union all
    select e.key, count(*)
      from public.custom_object_records r cross join lateral jsonb_each(r.custom_fields) e
     where p_field is null and v_custom is not null and r.organization_id = p_org and r.object_type_id = v_custom
       and not app.custom_value_empty(e.value)
     group by e.key
  ),
  uses as (
    select f.id, 'values'::text as reason, v.n
      from f join vals v on v.key = f.key
    union all
    select f.id, 'values', (select count(*) from app.custom_unique_values u where u.field_id = f.id and u.norm_value is not null)
      from f
    union all
    select f.id, 'files', (
      select count(*) from public.files x
       where x.organization_id = p_org and x.custom_field_key = f.key
         and (x.unconfirmed_since is not null or app.field_file_in_use(p_org, x.id))
         and case p_object when 'lead' then x.lead_id is not null when 'contact' then x.contact_id is not null
                           when 'company' then x.company_id is not null when 'deal' then x.deal_id is not null else false end)
      from f
    union all
    select f.id, 'condition', (
      select count(*) from public.field_definitions o
       where o.organization_id = p_org and o.object_type = p_object and o.id <> f.id
         and o.condition is not null
         and (o.condition ->> 'field' in (f.key, 'cf:' || f.key) or o.condition -> 'or' ->> 'field' in (f.key, 'cf:' || f.key)))
      from f
    union all
    select f.id, 'lead_score', (
      select count(*) from public.lead_score_rules s
       where s.organization_id = p_org and s.field = 'cf:' || f.key)
      from f where p_object = 'lead'
    union all
    select f.id, 'automation', (
      select count(*) from public.automations a
       where a.organization_id = p_org
         and (a.trigger_config::text ~ f.pat or a.conditions::text ~ f.pat or a.actions::text ~ f.pat))
      from f where v_custom is null  -- FLD-13: automations never name a custom object field (a same key elsewhere is not a use)
    union all
    select f.id, 'conversion', (
      select count(*) from public.conversion_field_maps m
       where m.organization_id = p_org
         and m.lead_field_id = f.id and m.mode = 'field')
      from f where v_custom is null  -- FLD-13: conversion maps lead fields only
    union all
    select f.id, 'form', (
      select count(*) from public.forms x
       where x.organization_id = p_org and to_jsonb(x)::text ~ f.pat)
      from f where p_object = 'lead'
    union all
    select f.id, 'card_layout', (
      select count(*) from public.card_layouts x
       where x.organization_id = p_org and x.object_type = p_object and to_jsonb(x)::text ~ f.pat)
      from f
    union all
    select f.id, 'completeness', (
      select count(*) from public.completeness_settings x
       where x.organization_id = p_org and x.object_type = p_object and to_jsonb(x)::text ~ f.pat)
      from f
    union all
    select f.id, 'saved_view', (
      select count(*) from public.saved_views x
       where x.organization_id = p_org and x.object_type = p_object and x.scope <> 'private'
         and to_jsonb(x)::text ~ f.pat)
      from f
    union all
    select f.id, 'segment', (
      select count(*) from public.segments x
       where x.organization_id = p_org and x.object_type = p_object and to_jsonb(x)::text ~ f.pat)
      from f where p_object in ('lead', 'contact')
    union all
    select f.id, 'routing_rule', (
      select count(*) from public.lead_routing_rules x
       where x.organization_id = p_org and x.field_key = f.key)
      from f where p_object = 'lead'
  )
  select u.id, u.reason, sum(u.n)::bigint
    from uses u
   where u.n > 0
   group by u.id, u.reason;
end;
$$;

revoke all on function app.custom_field_uses(uuid, text, uuid) from public, anon;
-- the guard trigger (021194) is security invoker (it tells a person's delete by current_user), so a person runs it
grant execute on function app.custom_field_uses(uuid, text, uuid) to authenticated;

-- ----------------------------------------------------------------------------
-- A linked record is real work: app.sample_untouched and app.import_record_worked (021914's bodies plus one line per type)
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION app.sample_untouched(p_org uuid, p_type text, p_id uuid, p_snapshot jsonb)
 RETURNS boolean
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_col text := p_type || '_id';
  v_found boolean;
begin
  if app.sample_row(p_org, p_type, p_id) is distinct from p_snapshot then
    return false;
  end if;
  -- CAL-16: a waitlist entry of a sample lead or contact is real work
  if p_type = 'lead' and exists (select 1 from public.booking_waitlist_entries w where w.organization_id = p_org and w.lead_id = p_id) then
    return false;
  end if;
  if p_type = 'contact' and exists (select 1 from public.booking_waitlist_entries w where w.organization_id = p_org and w.contact_id = p_id) then
    return false;
  end if;
  -- PKG-05: a class enrollment of a sample lead or contact is real work
  if p_type = 'lead' and exists (select 1 from public.class_enrollments ce where ce.organization_id = p_org and ce.lead_id = p_id) then
    return false;
  end if;
  if p_type = 'contact' and exists (select 1 from public.class_enrollments ce where ce.organization_id = p_org and ce.contact_id = p_id) then
    return false;
  end if;
  -- BIZ-05: a prefill link sent to a sample lead or contact (schema app; only those two types have one)
  if p_type = 'lead' and exists (select 1 from app.prefill_links pl where pl.organization_id = p_org and pl.lead_id = p_id) then
    return false;
  end if;
  if p_type = 'contact' and exists (select 1 from app.prefill_links pl where pl.organization_id = p_org and pl.contact_id = p_id) then
    return false;
  end if;
  -- RET-03: a score recorded on a sample contact is real work
  if p_type = 'contact' and exists (select 1 from public.nps_responses r where r.organization_id = p_org and r.contact_id = p_id) then
    return false;
  end if;
  -- RET-03 (977) א: a survey sent to a sample contact is real work
  if p_type = 'contact' and exists (select 1 from app.nps_requests r where r.organization_id = p_org and r.contact_id = p_id) then
    return false;
  end if;
  -- RET-04: a referral link made for a sample contact is real work
  if p_type = 'contact' and exists (select 1 from public.referral_links l where l.organization_id = p_org and l.contact_id = p_id) then
    return false;
  end if;
  if p_type = 'task' then
    -- TASK-06: a sample task a person gave steps to is real work
    return not exists (select 1 from public.task_checklist_items i where i.organization_id = p_org and i.task_id = p_id)
       -- TASK-06 part B: a sub-task a person added under it (sample data makes none)
       and not exists (select 1 from public.tasks c where c.organization_id = p_org and c.parent_task_id = p_id);
  end if;
  -- notes, files and meetings are never sample data; nor a library link (LIB-02)
  execute format(
    'select exists (select 1 from public.activities where organization_id = $1 and %1$I = $2)
         or exists (select 1 from public.files where organization_id = $1 and %1$I = $2)
         or exists (select 1 from public.meetings where organization_id = $1 and %1$I = $2)
         or exists (select 1 from public.library_links where organization_id = $1 and %1$I = $2)
         -- REC-12: sample data shares nothing; a share a person made is real work
         or exists (select 1 from public.record_shares where organization_id = $1 and %1$I = $2)', v_col)
    into v_found using p_org, p_id;
  if v_found then
    return false;
  end if;
  -- a task that is not an unchanged sample task, or one a person gave steps to (TASK-06; removing the record would
  -- take such a task with it)
  execute format(
    'select exists (select 1 from public.tasks t where t.organization_id = $1 and t.%1$I = $2
                     and (not app.sample_pristine($1, ''task'', t.id)
                          or exists (select 1 from public.task_checklist_items i
                                      where i.organization_id = t.organization_id and i.task_id = t.id)))', v_col)
    into v_found using p_org, p_id;
  if v_found then
    return false;
  end if;
  if p_type = 'lead' then
    return not exists (select 1 from public.form_submissions f where f.organization_id = p_org and f.lead_id = p_id)
       -- CNS-01: sample data records no consent; one recorded is real work
       and not exists (select 1 from public.consents cn where cn.organization_id = p_org and cn.lead_id = p_id)
       -- CON-06: a referral by the lead
       and not exists (select 1 from public.contact_relations cr where cr.organization_id = p_org and cr.lead_id = p_id)
       -- SEG-01: put in a list by a person
       and not exists (select 1 from public.segment_members sm where sm.organization_id = p_org and sm.lead_id = p_id)
       -- MSG-03: sample data sends no messages; one sent or received is real
       and not exists (select 1 from public.messages ms where ms.organization_id = p_org and ms.lead_id = p_id)
       -- CMP-04: enrolled in a sequence by a person (sample data enrolls none)
       and not exists (select 1 from public.sequence_enrollments se where se.organization_id = p_org and se.lead_id = p_id);
  elsif p_type = 'contact' then
    return not exists (select 1 from public.deal_contacts dc where dc.organization_id = p_org and dc.contact_id = p_id)
       and not exists (select 1 from public.leads l where l.organization_id = p_org and l.converted_contact_id = p_id)
       and not exists (select 1 from public.deals d where d.organization_id = p_org and d.contact_id = p_id
                         and not app.sample_untouched_id(p_org, 'deal', d.id))
       -- CON-01: sample data adds no further phones or emails; one added is real work
       and not exists (select 1 from public.contact_channels ch where ch.organization_id = p_org and ch.contact_id = p_id)
       -- CNS-01: a consent recorded on it
       and not exists (select 1 from public.consents cn where cn.organization_id = p_org and cn.contact_id = p_id)
       -- CON-05: a further company, or a role at the primary one
       and not exists (select 1 from public.contact_companies cc where cc.organization_id = p_org and cc.contact_id = p_id
                         and (not cc.is_primary or cc.title is not null))
       -- CON-06: sample data makes no relations; one made is real work
       and not exists (select 1 from public.contact_relations cr where cr.organization_id = p_org and p_id in (cr.contact_id, cr.related_contact_id))
       -- QUO-01: sample data makes no quotes; one made is real work
       and not exists (select 1 from public.quotes qt where qt.organization_id = p_org and qt.contact_id = p_id)
       -- ORD-01: sample data makes no orders; one made is real work
       and not exists (select 1 from public.orders od where od.organization_id = p_org and p_id in (od.contact_id, od.delivery_contact_id))
       -- DOC-01: sample data records no documents; one recorded is real work
       and not exists (select 1 from public.accounting_documents ad where ad.organization_id = p_org and ad.contact_id = p_id)
       -- PAY-01: sample data records no payments; one recorded is real work
       and not exists (select 1 from public.payments pm where pm.organization_id = p_org and pm.contact_id = p_id)
       -- EXP-01: sample data records no expenses; one recorded with it as the supplier is real work
       and not exists (select 1 from public.expenses ex where ex.organization_id = p_org and ex.supplier_contact_id = p_id)
       -- LNK-02: sample data makes no payment links; one made is real work
       and not exists (select 1 from public.payment_links pl where pl.organization_id = p_org and pl.contact_id = p_id)
       -- COL-05: sample data holds nobody; a hold set is real work
       and not exists (select 1 from public.customer_holds ch where ch.organization_id = p_org and ch.contact_id = p_id)
       -- PL-04 (lane w5-a): a special price set for the customer is real work
       and not exists (select 1 from public.customer_prices cp where cp.organization_id = p_org and cp.contact_id = p_id)
       -- RVW-64 (COL-03): sample data makes no payment promises; one recorded on the customer is real work
       and not exists (select 1 from public.payment_promises pp where pp.organization_id = p_org and pp.contact_id = p_id)
       -- SEG-01: put in a list by a person
       and not exists (select 1 from public.segment_members sm where sm.organization_id = p_org and sm.contact_id = p_id)
       -- MSG-03
       and not exists (select 1 from public.messages ms where ms.organization_id = p_org and ms.contact_id = p_id)
       -- CMP-04: enrolled in a sequence by a person
       and not exists (select 1 from public.sequence_enrollments se where se.organization_id = p_org and se.contact_id = p_id)
       -- TKT-01: sample data opens no tickets; one opened is real work (it would lose its customer)
       and not exists (select 1 from public.tickets tk where tk.organization_id = p_org and tk.contact_id = p_id)
       -- PKG-01: a punch card opened by a person is real work (the card would go with the contact); VRT-03: the sample
       -- data's own card counts as sample while it is unchanged and unused (app.sample_punch_card_pristine)
       and not exists (select 1 from public.punch_cards pc where pc.organization_id = p_org and pc.contact_id = p_id
                         and not app.sample_punch_card_pristine(p_org, pc.id))
       -- PKG-06: named as the service recipient of a line, or the payer of a card
       and not exists (select 1 from public.quote_lines ql where ql.organization_id = p_org and ql.recipient_contact_id = p_id)
       and not exists (select 1 from public.order_lines ol where ol.organization_id = p_org and ol.recipient_contact_id = p_id)
       and not exists (select 1 from public.punch_cards pc where pc.organization_id = p_org and pc.payer_contact_id = p_id)
       -- SUB-01: sample data makes no recurring billing; one made is real work (it would go with the contact)
       and not exists (select 1 from public.recurring_billings rb where rb.organization_id = p_org and rb.contact_id = p_id)
       -- PRJ-01: sample data makes no projects; one made for the contact is real work
       and not exists (select 1 from public.projects pj where pj.organization_id = p_org and pj.contact_id = p_id)
       -- FLD-13: sample data makes no custom object records; one linked to the contact is real work
       and not exists (select 1 from public.custom_object_records co where co.organization_id = p_org and co.contact_id = p_id)
       -- RVW-128 (DOC-07): a live invoice issue request on the contact (pending, or unrecorded: it may exist at the provider)
       and not exists (select 1 from app.invoice_issue_requests ir where ir.organization_id = p_org
                     and ir.status in ('pending', 'unrecorded')
                     -- RVW-133: checked at the provider, closed before any try reached it, or released = done
                     and coalesce(ir.error_code, '') <> 'checked'
                     and not (coalesce(ir.error_code, '') = 'closed' and ir.provider_absent_at is not null)
                     and ir.credit_released_at is null
                     -- the source itself, or a quote's, order's or other record's request naming it (review)
                     and (ir.source ->> 'contact_id' = p_id::text or (ir.source ->> 'kind' = 'contact' and ir.source ->> 'id' = p_id::text)));
  elsif p_type = 'company' then
    return not exists (select 1 from public.leads l where l.organization_id = p_org and l.converted_company_id = p_id)
       and not exists (select 1 from public.companies c where c.organization_id = p_org and c.parent_company_id = p_id)
       and not exists (select 1 from public.contacts c where c.organization_id = p_org and c.company_id = p_id
                         and not app.sample_untouched_id(p_org, 'contact', c.id))
       and not exists (select 1 from public.deals d where d.organization_id = p_org and d.company_id = p_id
                         and not app.sample_untouched_id(p_org, 'deal', d.id))
       -- CON-05: someone linked to it as a further company, or given a role there
       and not exists (select 1 from public.contact_companies cc where cc.organization_id = p_org and cc.company_id = p_id
                         and (not cc.is_primary or cc.title is not null))
       -- QUO-01
       and not exists (select 1 from public.quotes qt where qt.organization_id = p_org and qt.company_id = p_id)
       -- ORD-01
       and not exists (select 1 from public.orders od where od.organization_id = p_org and od.company_id = p_id)
       -- COL-05
       and not exists (select 1 from public.customer_holds ch where ch.organization_id = p_org and ch.company_id = p_id)
       -- PL-04 (lane w5-a): a special price set for the customer is real work
       and not exists (select 1 from public.customer_prices cp where cp.organization_id = p_org and cp.company_id = p_id)
       -- TKT-01: a ticket of the company
       and not exists (select 1 from public.tickets tk where tk.organization_id = p_org and tk.company_id = p_id)
       -- RVW-64 (COL-03): a payment promise on the company, or on one of its own documents (an opening balance)
       and not exists (select 1 from public.payment_promises pp where pp.organization_id = p_org and pp.company_id = p_id)
       and not exists (select 1 from public.payment_promises pp
                         join public.accounting_documents ad on ad.organization_id = pp.organization_id and ad.id = pp.document_id
                        where pp.organization_id = p_org and ad.company_id = p_id)
       -- PKG-06: the company paid for a card someone else holds
       and not exists (select 1 from public.punch_cards pc where pc.organization_id = p_org and pc.payer_company_id = p_id)
       -- SUB-01: a recurring billing of the company
       and not exists (select 1 from public.recurring_billings rb where rb.organization_id = p_org and rb.company_id = p_id)
       -- EXP-01: an expense recorded with the company as the supplier
       and not exists (select 1 from public.expenses ex where ex.organization_id = p_org and ex.supplier_company_id = p_id)
       -- PRJ-01: a project of the company
       and not exists (select 1 from public.projects pj where pj.organization_id = p_org and pj.company_id = p_id)
       -- RVW-128 (DOC-07): a live invoice issue request whose customer is the company
       and not exists (select 1 from app.invoice_issue_requests ir where ir.organization_id = p_org
                     and ir.status in ('pending', 'unrecorded')
                     -- RVW-133: checked at the provider, closed before any try reached it, or released = done
                     and coalesce(ir.error_code, '') <> 'checked'
                     and not (coalesce(ir.error_code, '') = 'closed' and ir.provider_absent_at is not null)
                     and ir.credit_released_at is null and ir.source ->> 'company_id' = p_id::text);
  else -- deal
    return not exists (select 1 from public.deal_contacts dc where dc.organization_id = p_org and dc.deal_id = p_id)
       and not exists (select 1 from public.leads l where l.organization_id = p_org and l.converted_deal_id = p_id)
       -- DLI-01: sample data adds no product lines; one added is real work
       and not exists (select 1 from public.deal_lines dl where dl.organization_id = p_org and dl.deal_id = p_id)
       -- QUO-01
       and not exists (select 1 from public.quotes qt where qt.organization_id = p_org and qt.deal_id = p_id)
       -- ORD-01
       and not exists (select 1 from public.orders od where od.organization_id = p_org and od.deal_id = p_id)
       -- DOC-01
       and not exists (select 1 from public.accounting_documents ad where ad.organization_id = p_org and ad.deal_id = p_id)
       -- PAY-01
       and not exists (select 1 from public.payments pm where pm.organization_id = p_org and pm.deal_id = p_id)
       -- EXP-01: an expense recorded on the deal
       and not exists (select 1 from public.expenses ex where ex.organization_id = p_org and ex.deal_id = p_id)
       -- SUB-03: a recurring billing made from the deal
       and not exists (select 1 from public.recurring_billings rb where rb.organization_id = p_org and rb.deal_id = p_id)
       -- PRJ-01: a project made from the deal
       and not exists (select 1 from public.projects pj where pj.organization_id = p_org and pj.deal_id = p_id)
       -- FLD-13: a custom object record linked to the deal
       and not exists (select 1 from public.custom_object_records co where co.organization_id = p_org and co.deal_id = p_id)
       -- RVW-128 (DOC-07): a live invoice issue request on the deal
       and not exists (select 1 from app.invoice_issue_requests ir where ir.organization_id = p_org
                     and ir.status in ('pending', 'unrecorded')
                     -- RVW-133: checked at the provider, closed before any try reached it, or released = done
                     and coalesce(ir.error_code, '') <> 'checked'
                     and not (coalesce(ir.error_code, '') = 'closed' and ir.provider_absent_at is not null)
                     and ir.credit_released_at is null
                     -- the source itself, or a quote's, order's or other record's request naming it (review)
                     and (ir.source ->> 'deal_id' = p_id::text or (ir.source ->> 'kind' = 'deal' and ir.source ->> 'id' = p_id::text)));
  end if;
end;
$function$;
revoke all on function app.sample_untouched(uuid, text, uuid, jsonb) from public, anon, authenticated;

CREATE OR REPLACE FUNCTION app.import_record_worked(p_org uuid, p_type text, p_id uuid, p_since timestamp with time zone, p_job uuid)
 RETURNS boolean
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_col text := case p_type when 'lead' then 'lead_id' when 'contact' then 'contact_id'
                            when 'company' then 'company_id' when 'deal' then 'deal_id' end;
  v_found boolean;
begin
  -- RVW-36: an imported task is worked on when a checklist step was added after the import or any step is done
  if p_type = 'task' then
    return exists (select 1 from public.task_checklist_items x
                    where x.organization_id = p_org and x.task_id = p_id
                      and (x.created_at > p_since or x.done_at is not null))
        -- TASK-06 part B: a sub-task added under it (an import makes none)
        or exists (select 1 from public.tasks c where c.organization_id = p_org and c.parent_task_id = p_id);
  end if;
  -- no other records are linked to an imported task; its own row and its steps are the whole story
  if v_col is null then
    return false;
  end if;
  execute format(
    'select exists (select 1 from public.activities x where x.organization_id = $1 and x.%1$I = $2 and x.created_at > $3
                                          and not (x.type = ''import_note'' and coalesce(x.metadata ->> ''import_job_id'' = $4::text, false))
                                          -- GAP-12: the timeline entries of the opening balances of this import
                                          -- (null-safe like the line above: a system entry without a kind stays work)
                                          and not coalesce(x.type = ''system'' and x.metadata ->> ''kind'' in (''document_recorded'', ''document_cancelled'')
                                                   and exists (select 1 from public.accounting_documents ad
                                                                where ad.organization_id = $1 and ad.id::text = x.metadata ->> ''document_id''
                                                                  and ad.import_job_id = $4), false))
         or exists (select 1 from public.tasks x where x.organization_id = $1 and x.%1$I = $2 and x.created_at > $3
                                          -- COL-04: the reminder task of a document of this import (an opening balance)
                                          and not coalesce(exists (select 1 from public.accounting_documents ad
                                                                    where ad.organization_id = $1 and ad.id = x.collection_document_id
                                                                      and ad.import_job_id = $4), false))
         or exists (select 1 from public.meetings x where x.organization_id = $1 and x.%1$I = $2 and x.created_at > $3)
         or exists (select 1 from public.files x where x.organization_id = $1 and x.%1$I = $2 and x.created_at > $3)
         or exists (select 1 from public.record_followers x where x.organization_id = $1 and x.%1$I = $2 and x.created_at > $3)
         -- RVW-91 (LIB-02): a library link sent to it (an import makes none; undoing would kill the link sent to the customer)
         or exists (select 1 from public.library_links x where x.organization_id = $1 and x.%1$I = $2)
         -- RVW-163 (REC-12): shared with a member (an import shares nothing)
         or exists (select 1 from public.record_shares x where x.organization_id = $1 and x.%1$I = $2)',
    v_col)
    into v_found using p_org, p_id, p_since, p_job;
  if v_found then
    return true;
  end if;
  if p_type = 'lead' then
    -- CNS-05: the import's own consents are part of the import, not work on the record
    return exists (select 1 from public.consents x where x.organization_id = p_org and x.lead_id = p_id and x.created_at > p_since
                    and x.import_job_id is distinct from p_job)
        -- CON-06: a referral by the lead, made after the import
        or exists (select 1 from public.contact_relations x where x.organization_id = p_org and x.lead_id = p_id and x.created_at > p_since)
        -- SEG-01: put in a static segment after the import
        or exists (select 1 from public.segment_members x where x.organization_id = p_org and x.lead_id = p_id and x.created_at > p_since)
        -- RVW-91: a message sent or received (MSG-03), or a prefill link made for it (BIZ-05), as app.sample_untouched
        or exists (select 1 from public.messages x where x.organization_id = p_org and x.lead_id = p_id)
        or exists (select 1 from app.prefill_links x where x.organization_id = p_org and x.lead_id = p_id)
        -- RVW-245 (021721): put on a campaign's recipient list (any row but one the sweep skipped; an import makes none)
        or exists (select 1 from public.campaign_recipients x where x.organization_id = p_org and x.lead_id = p_id and x.status <> 'skipped')
        -- CMP-04: enrolled in a sequence (an import enrolls none)
        or exists (select 1 from public.sequence_enrollments x where x.organization_id = p_org and x.lead_id = p_id);
  elsif p_type = 'contact' then
    return exists (select 1 from public.quotes x where x.organization_id = p_org and x.contact_id = p_id)
        -- ORD-01: an order is always made after the import
        or exists (select 1 from public.orders x where x.organization_id = p_org and p_id in (x.contact_id, x.delivery_contact_id))
        -- DOC-01: a document is always recorded after the import
        or exists (select 1 from public.accounting_documents x where x.organization_id = p_org and x.contact_id = p_id
                     -- GAP-12: the job's own opening balance is part of the import
                     and x.import_job_id is distinct from p_job)
        -- PAY-01: a payment is always recorded after the import
        or exists (select 1 from public.payments x where x.organization_id = p_org and x.contact_id = p_id)
        -- EXP-01: an expense is always recorded after the import (it names the contact as its supplier)
        or exists (select 1 from public.expenses x where x.organization_id = p_org and x.supplier_contact_id = p_id)
        -- LNK-02: a payment link is always made after the import
        or exists (select 1 from public.payment_links x where x.organization_id = p_org and x.contact_id = p_id)
        -- COL-05: a hold is always set after the import
        or exists (select 1 from public.customer_holds x where x.organization_id = p_org and x.contact_id = p_id)
        -- PL-04 (lane w5-a): a special price is always set after the import
        or exists (select 1 from public.customer_prices x where x.organization_id = p_org and x.contact_id = p_id)
        -- RVW-64 (COL-03): a payment promise is always recorded after the import: on the customer, or on one of its
        -- documents (the job's own opening balance included, which the document line above leaves out)
        or exists (select 1 from public.payment_promises x where x.organization_id = p_org and x.contact_id = p_id)
        or exists (select 1 from public.payment_promises x
                     join public.accounting_documents ad on ad.organization_id = x.organization_id and ad.id = x.document_id
                    where x.organization_id = p_org and ad.contact_id = p_id)
        -- RET-04 / RET-03: a referral link or a recommendation score is always made after the import
        or exists (select 1 from public.referral_links x where x.organization_id = p_org and x.contact_id = p_id)
        or exists (select 1 from public.nps_responses x where x.organization_id = p_org and x.contact_id = p_id)
        -- RET-03 (977) א: a survey sent to the contact is always made after the import
        or exists (select 1 from app.nps_requests x where x.organization_id = p_org and x.contact_id = p_id)
        or exists (select 1 from public.consents x where x.organization_id = p_org and x.contact_id = p_id and x.created_at > p_since
                     and x.import_job_id is distinct from p_job)
        or exists (select 1 from public.contact_channels x where x.organization_id = p_org and x.contact_id = p_id and x.created_at > p_since)
        -- put on a deal later, or a deal from outside this import points at it
        or exists (select 1 from public.deal_contacts x where x.organization_id = p_org and x.contact_id = p_id and x.created_at > p_since)
        or exists (select 1 from public.deals x where x.organization_id = p_org and x.contact_id = p_id
                     and x.import_job_id is distinct from p_job)
        -- CON-05: a company linked, or a role changed, after the import
        or exists (select 1 from public.contact_companies x where x.organization_id = p_org and x.contact_id = p_id
                     and greatest(x.created_at, x.updated_at) > p_since)
        -- CON-06: a relation made after the import, on either side
        or exists (select 1 from public.contact_relations x where x.organization_id = p_org
                     and p_id in (x.contact_id, x.related_contact_id) and x.created_at > p_since)
        -- SEG-01: put in a static segment after the import
        or exists (select 1 from public.segment_members x where x.organization_id = p_org and x.contact_id = p_id and x.created_at > p_since)
        -- PKG-01 (review finding 7): a punch card opened for it (the card would go with the contact); GAP-12: the job's
        -- own imported card is part of the import until someone uses, moves or changes it (an imported entry is no use)
        or exists (select 1 from public.punch_cards x where x.organization_id = p_org and x.contact_id = p_id
                     and (x.import_job_id is null or x.import_job_id is distinct from p_job or x.status <> 'active' or x.transferred_at is not null
                          or x.updated_at <> x.created_at
                          or exists (select 1 from public.punch_card_uses u
                                      where u.organization_id = p_org and u.card_id = x.id and not u.imported)))
        -- PKG-06: named as the service recipient of a line, or the payer of a card
        or exists (select 1 from public.quote_lines x where x.organization_id = p_org and x.recipient_contact_id = p_id)
        or exists (select 1 from public.order_lines x where x.organization_id = p_org and x.recipient_contact_id = p_id)
        or exists (select 1 from public.punch_cards x where x.organization_id = p_org and x.payer_contact_id = p_id)
        -- SUB-01: a recurring billing of the contact
        or exists (select 1 from public.recurring_billings x where x.organization_id = p_org and x.contact_id = p_id)
        -- RVW-91: a message sent or received (MSG-03), or a prefill link made for it (BIZ-05), as app.sample_untouched
        or exists (select 1 from public.messages x where x.organization_id = p_org and x.contact_id = p_id)
        -- TKT-01: a ticket opened for it (an import opens none)
        or exists (select 1 from public.tickets x where x.organization_id = p_org and x.contact_id = p_id)
        -- RVW-245 (021721): a project opened for it, or put on a campaign's recipient list (an import makes neither)
        or exists (select 1 from public.projects x where x.organization_id = p_org and x.contact_id = p_id)
        -- FLD-13: a custom object record linked to it (an import makes none)
        or exists (select 1 from public.custom_object_records x where x.organization_id = p_org and x.contact_id = p_id)
        or exists (select 1 from public.campaign_recipients x where x.organization_id = p_org and x.contact_id = p_id and x.status <> 'skipped')
        -- CMP-04: enrolled in a sequence (an import enrolls none)
        or exists (select 1 from public.sequence_enrollments x where x.organization_id = p_org and x.contact_id = p_id)
        or exists (select 1 from app.prefill_links x where x.organization_id = p_org and x.contact_id = p_id)
        -- RVW-128 (DOC-07): a live invoice issue request on the contact (an import makes none)
        or exists (select 1 from app.invoice_issue_requests x where x.organization_id = p_org
                     and x.status in ('pending', 'unrecorded')
                     -- RVW-133: checked at the provider, closed before any try reached it, or released = done
                     and coalesce(x.error_code, '') <> 'checked'
                     and not (coalesce(x.error_code, '') = 'closed' and x.provider_absent_at is not null)
                     and x.credit_released_at is null
                     -- the source itself, or a quote's, order's or other record's request naming it (review)
                     and (x.source ->> 'contact_id' = p_id::text or (x.source ->> 'kind' = 'contact' and x.source ->> 'id' = p_id::text)));
  elsif p_type = 'company' then
    -- a contact, deal or company from outside this import points at it (made later, or moved onto it later)
    return exists (select 1 from public.quotes x where x.organization_id = p_org and x.company_id = p_id)
        or exists (select 1 from public.orders x where x.organization_id = p_org and x.company_id = p_id)
        or exists (select 1 from public.customer_holds x where x.organization_id = p_org and x.company_id = p_id)
        -- PL-04 (lane w5-a): a special price is always set after the import
        or exists (select 1 from public.customer_prices x where x.organization_id = p_org and x.company_id = p_id)
        -- TKT-01: a ticket of the company
        or exists (select 1 from public.tickets x where x.organization_id = p_org and x.company_id = p_id)
        -- RVW-245 (021721): a project of the company (an import makes none)
        or exists (select 1 from public.projects x where x.organization_id = p_org and x.company_id = p_id)
        -- RVW-64 (COL-03): a payment promise on the company, or on one of its documents (its opening balance included)
        or exists (select 1 from public.payment_promises x where x.organization_id = p_org and x.company_id = p_id)
        or exists (select 1 from public.payment_promises x
                     join public.accounting_documents ad on ad.organization_id = x.organization_id and ad.id = x.document_id
                    where x.organization_id = p_org and ad.company_id = p_id)
        -- GAP-12: a company's opening balance recorded outside this import
        or exists (select 1 from public.accounting_documents x where x.organization_id = p_org and x.company_id = p_id
                     and x.import_job_id is distinct from p_job)
        or exists (select 1 from public.contacts x where x.organization_id = p_org and x.company_id = p_id
                     and x.import_job_id is distinct from p_job)
        or exists (select 1 from public.deals x where x.organization_id = p_org and x.company_id = p_id
                     and x.import_job_id is distinct from p_job)
        or exists (select 1 from public.companies x where x.organization_id = p_org and x.parent_company_id = p_id
                     and x.import_job_id is distinct from p_job)
        -- CON-05: someone linked to it, or given a role there, after the import; links of this import's own contacts
        -- (written in a later chunk of it) are not work
        or exists (select 1 from public.contact_companies x where x.organization_id = p_org and x.company_id = p_id
                     and greatest(x.created_at, x.updated_at) > p_since
                     and not exists (select 1 from public.contacts k
                                      where k.organization_id = p_org and k.id = x.contact_id and k.import_job_id = p_job))
        -- SUB-01: a recurring billing of the company
        or exists (select 1 from public.recurring_billings x where x.organization_id = p_org and x.company_id = p_id)
        -- EXP-01: an expense naming the company as its supplier
        or exists (select 1 from public.expenses x where x.organization_id = p_org and x.supplier_company_id = p_id)
        -- RVW-128 (DOC-07): a live invoice issue request whose customer is the company
        or exists (select 1 from app.invoice_issue_requests x where x.organization_id = p_org
                     and x.status in ('pending', 'unrecorded')
                     -- RVW-133: checked at the provider, closed before any try reached it, or released = done
                     and coalesce(x.error_code, '') <> 'checked'
                     and not (coalesce(x.error_code, '') = 'closed' and x.provider_absent_at is not null)
                     and x.credit_released_at is null and x.source ->> 'company_id' = p_id::text);
  elsif p_type = 'deal' then
    return exists (select 1 from public.quotes x where x.organization_id = p_org and x.deal_id = p_id)
        or exists (select 1 from public.orders x where x.organization_id = p_org and x.deal_id = p_id)
        or exists (select 1 from public.accounting_documents x where x.organization_id = p_org and x.deal_id = p_id)
        or exists (select 1 from public.payments x where x.organization_id = p_org and x.deal_id = p_id)
        -- EXP-01: an expense recorded on the deal
        or exists (select 1 from public.expenses x where x.organization_id = p_org and x.deal_id = p_id)
        or exists (select 1 from public.deal_lines x where x.organization_id = p_org and x.deal_id = p_id and x.created_at > p_since)
        or exists (select 1 from public.deal_contacts x where x.organization_id = p_org and x.deal_id = p_id and x.created_at > p_since)
        -- a follow-up deal from outside this import points at it (DEAL-11)
        or exists (select 1 from public.deals x where x.organization_id = p_org and x.previous_deal_id = p_id
                     and x.import_job_id is distinct from p_job)
        -- SUB-03: a recurring billing made from the deal
        or exists (select 1 from public.recurring_billings x where x.organization_id = p_org and x.deal_id = p_id)
        -- RVW-245 (021721): a project opened from the deal, a stage checklist item ticked on it, or a commission split of it
        -- (an import makes none of them)
        or exists (select 1 from public.projects x where x.organization_id = p_org and x.deal_id = p_id)
        -- FLD-13: a custom object record linked to the deal
        or exists (select 1 from public.custom_object_records x where x.organization_id = p_org and x.deal_id = p_id)
        or exists (select 1 from public.deal_stage_checks x where x.organization_id = p_org and x.deal_id = p_id)
        or exists (select 1 from public.commission_splits x where x.organization_id = p_org and x.deal_id = p_id)
        -- RVW-128 (DOC-07): a live invoice issue request on the deal
        or exists (select 1 from app.invoice_issue_requests x where x.organization_id = p_org
                     and x.status in ('pending', 'unrecorded')
                     -- RVW-133: checked at the provider, closed before any try reached it, or released = done
                     and coalesce(x.error_code, '') <> 'checked'
                     and not (coalesce(x.error_code, '') = 'closed' and x.provider_absent_at is not null)
                     and x.credit_released_at is null
                     -- the source itself, or a quote's, order's or other record's request naming it (review)
                     and (x.source ->> 'deal_id' = p_id::text or (x.source ->> 'kind' = 'deal' and x.source ->> 'id' = p_id::text)));
  end if;
  return false;
end;
$function$;
revoke all on function app.import_record_worked(uuid, text, uuid, timestamptz, uuid) from public, anon, authenticated;

notify pgrst, 'reload schema';
