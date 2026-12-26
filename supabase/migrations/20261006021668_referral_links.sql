-- =============================================================================
-- RET-04: "bring a friend": a personal referral link per customer, and the leads that came through it (CON-06)
-- =============================================================================
-- Owner (902) ב, 23 December 2026: plan key `referral_links`, off in every plan until the owner assigns it (PLAN_VALUES /
-- PLAN_KEY_FALLBACK; listed by public.plans_public after 'nps_surveys'; test 344's pin).
-- No new public page and no new service-key use: the link is an EXISTING public web form of the business (`/f/<form token>`,
-- intake_submit's path, unchanged) with campaign parameters the form already keeps: utm_source=referral and utm_id=<code>
-- (utm_id is one of CAP-02's extra keys, kept in leads.utm.extra / contacts.utm.extra by app.intake_attribution).
-- * public.referral_links: one contact's code (16 lowercase hex, made by the server, unique per business) and the web form
--   it points at (composite FK set null). One live link per contact. Read by whoever reads the contact. A person who may
--   write in a writable business and reads the live contact makes one (column grants: business, contact, form; the form
--   must be an active web form of kind 'form', judged by the server, hint referral_link:form), with the key; revoked (revoked_at, once, never undone) by its maker or an
--   owner/admin; no delete (the contact's purge cascades). Audited (the code is not personal).
-- * leads.referral_link_id / contacts.referral_link_id (server only: no client grant; composite FKs set null): a record
--   made WITHOUT a session (a public form, a webhook, a booking) whose own utm says utm_source=referral and holds the code
--   of a live link of the same business, while the key holds, is marked by the BEFORE INSERT triggers
--   *_referral_link_mark (definer). The referrer's own contact is never marked as referred by itself.
-- * CON-06: a marked contact gets the relation "referral" (first side the referrer, second side the new contact), made by
--   the server: at once for a contact made by intake (leads off), and for a lead when it is converted (trigger
--   leads_referral_relation on converted_contact_id). Each in its own exception block: a missing or hidden "referral" type,
--   a relation already there or any error never fails the intake or the conversion. report_referrals counts it as before.
-- * public.referral_link_summary(org, contact) (invoker, RLS decides): the live link's code and form, and how many leads and
--   contacts the caller reads that came through any of the contact's links. public.referral_forms(org) (definer, members):
--   the active web forms' id, name and public token (members do not read forms; a web form's address is public anyway).
-- * A merge moves the duplicate's links to the kept contact (a live one is revoked when the kept contact has its own);
--   a link keeps a sample contact (app.sample_untouched, nps_surveys' body plus that line).
-- Visitor-controlled: anyone may type utm_id=<code> into the form's address; the only effect is the mark and the relation
-- (accepted, as the QR source of 021093). Codes are 64 random bits, so guessing one is impractical.
-- No destructive statement, no row removal, no escaped code point; every statement is safe to run twice.

-- ----------------------------------------------------------------------------
-- The plan key: off everywhere (owner (902) ב)
-- ----------------------------------------------------------------------------
with delta as (
  select e.key, e.value as v
    from jsonb_each($delta$
{
  "personal": { "limits": {}, "features": { "referral_links": false } },
  "basic": { "limits": {}, "features": { "referral_links": false } },
  "pro": { "limits": {}, "features": { "referral_links": false } },
  "business": { "limits": {}, "features": { "referral_links": false } }
}
$delta$::jsonb) e
)
update public.plans p
   set limits = p.limits || (d.v -> 'limits'),
       features = p.features || (d.v -> 'features')
  from delta d
 where p.key = d.key
   and (p.limits, p.features) is distinct from (p.limits || (d.v -> 'limits'), p.features || (d.v -> 'features'));

update public.plans p
   set features = jsonb_build_object('referral_links', false) || coalesce(p.features, '{}'::jsonb)
 where not (coalesce(p.features, '{}'::jsonb) ? 'referral_links');

-- app.plan_key_defaults: nps_surveys' body plus "referral_links": false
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
    "referral_links": false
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

-- public.plans_public: nps_surveys' body plus 'referral_links' after 'nps_surveys'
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
              'lead_distribution', 'meta_leads', 'email_inbound', 'email_tracking', 'meeting_reminders', 'signatures', 'sms', 'review_requests', 'hebrew_dates', 'nps_surveys', 'referral_links', 'orders', 'webhook_intake', 'api_access',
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
-- The links
-- ----------------------------------------------------------------------------
create table if not exists public.referral_links (
  id               uuid primary key default gen_random_uuid(),
  organization_id  uuid not null references public.organizations (id) on delete cascade,
  contact_id       uuid not null,
  form_id          uuid,
  code             text not null default encode(extensions.gen_random_bytes(8), 'hex') check (code ~ '^[0-9a-f]{16}$'),
  created_by       uuid references auth.users (id) on delete set null,
  revoked_at       timestamptz,
  revoked_by       uuid references auth.users (id) on delete set null,
  created_at       timestamptz not null default now(),
  updated_at       timestamptz not null default now(),
  unique (organization_id, id),
  unique (organization_id, code),
  constraint referral_links_contact_fk foreign key (organization_id, contact_id)
    references public.contacts (organization_id, id) on delete cascade,
  constraint referral_links_form_fk foreign key (organization_id, form_id)
    references public.forms (organization_id, id) on delete set null (form_id)
);

create unique index if not exists referral_links_live_idx on public.referral_links (organization_id, contact_id) where revoked_at is null;
create index if not exists referral_links_contact_idx on public.referral_links (organization_id, contact_id);
create index if not exists referral_links_form_idx on public.referral_links (organization_id, form_id);

comment on table public.referral_links is 'RET-04: a customer''s personal referral code on a public web form (utm_source=referral&utm_id=<code>)';

alter table public.referral_links enable row level security;
revoke all on public.referral_links from anon, authenticated;
grant select on public.referral_links to authenticated;
grant insert (organization_id, contact_id, form_id) on public.referral_links to authenticated;
grant update (revoked_at) on public.referral_links to authenticated;

do $$
begin
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'referral_links' and policyname = 'referral_links_select') then
    create policy referral_links_select on public.referral_links for select to authenticated
      using (app.is_member(organization_id)
             and exists (select 1 from public.contacts c where c.organization_id = referral_links.organization_id and c.id = referral_links.contact_id));
  end if;
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'referral_links' and policyname = 'referral_links_insert') then
    create policy referral_links_insert on public.referral_links for insert to authenticated
      with check (app.can_write(organization_id) and app.org_writable(organization_id)
                  and exists (select 1 from public.contacts c
                               where c.organization_id = referral_links.organization_id and c.id = referral_links.contact_id
                                 and c.deleted_at is null));
  end if;
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'referral_links' and policyname = 'referral_links_update') then
    create policy referral_links_update on public.referral_links for update to authenticated
      using (app.can_write(organization_id) and (created_by = auth.uid() or app.is_admin(organization_id))
             and exists (select 1 from public.contacts c where c.organization_id = referral_links.organization_id and c.id = referral_links.contact_id))
      with check (app.can_write(organization_id) and (created_by = auth.uid() or app.is_admin(organization_id)));
  end if;
end;
$$;

create or replace function app.referral_links_check() returns trigger
language plpgsql security definer
set search_path = ''
as $$
begin
  if tg_op = 'UPDATE' then
    -- a revoke is final; nothing else changes (column grants allow only revoked_at)
    if old.revoked_at is not null and new.revoked_at is distinct from old.revoked_at then
      raise exception 'a revoked link stays revoked' using errcode = 'P0001', hint = 'referral_link:revoked';
    end if;
    if old.revoked_at is null and new.revoked_at is not null then
      new.revoked_at := now();
      new.revoked_by := auth.uid();
    end if;
    return new;
  end if;
  -- a server write (no session) is never judged; an outsider gets RLS's plain refusal and learns nothing about the plan
  if auth.uid() is null or not app.can_write(new.organization_id) then
    return new;
  end if;
  if not app.org_has_feature(new.organization_id, 'referral_links') then
    raise exception 'the plan does not include referral links' using errcode = 'P0001', hint = 'feature:referral_links';
  end if;
  -- the link points at an active web form of the business (members do not read forms, so the check is the server's)
  if not exists (select 1 from public.forms f
                  where f.organization_id = new.organization_id and f.id = new.form_id and f.kind = 'form' and f.is_active) then
    raise exception 'the link needs an active web form of the business' using errcode = 'P0001', hint = 'referral_link:form';
  end if;
  new.code := encode(extensions.gen_random_bytes(8), 'hex');
  new.created_by := auth.uid();
  new.revoked_at := null;
  new.revoked_by := null;
  return new;
end;
$$;
revoke all on function app.referral_links_check() from public, anon, authenticated;

create or replace trigger referral_links_check before insert or update on public.referral_links
  for each row execute function app.referral_links_check();
create or replace trigger referral_links_touch before insert or update on public.referral_links
  for each row execute function app.touch_row();
create or replace trigger referral_links_audit after insert or update or delete on public.referral_links
  for each row execute function app.audit_row();

-- ----------------------------------------------------------------------------
-- The mark on a lead or contact the server made from a referral link
-- ----------------------------------------------------------------------------
alter table public.leads add column if not exists referral_link_id uuid;
alter table public.contacts add column if not exists referral_link_id uuid;
alter table public.leads drop constraint if exists leads_referral_link_fk;
alter table public.leads add constraint leads_referral_link_fk foreign key (organization_id, referral_link_id)
  references public.referral_links (organization_id, id) on delete set null (referral_link_id) not valid;
alter table public.contacts drop constraint if exists contacts_referral_link_fk;
alter table public.contacts add constraint contacts_referral_link_fk foreign key (organization_id, referral_link_id)
  references public.referral_links (organization_id, id) on delete set null (referral_link_id) not valid;
create index if not exists leads_referral_link_idx on public.leads (organization_id, referral_link_id) where referral_link_id is not null;
create index if not exists contacts_referral_link_idx on public.contacts (organization_id, referral_link_id) where referral_link_id is not null;

-- the live link a record's own campaign parameters name, or null
create or replace function app.referral_link_of(p_org uuid, p_utm jsonb) returns uuid
language sql stable security definer
set search_path = ''
as $$
  select l.id
    from public.referral_links l
   where l.organization_id = p_org and l.revoked_at is null
     and p_utm ->> 'utm_source' = 'referral'
     and (p_utm -> 'extra' ->> 'utm_id') ~ '^[0-9a-f]{16}$'
     and l.code = p_utm -> 'extra' ->> 'utm_id'
     and app.org_has_feature(p_org, 'referral_links')
$$;
revoke all on function app.referral_link_of(uuid, jsonb) from public, anon, authenticated;

create or replace function app.referral_link_mark() returns trigger
language plpgsql security definer
set search_path = ''
as $$
begin
  -- only a record the server made (no session); a person never marks one
  new.referral_link_id := null;
  if auth.uid() is null and jsonb_typeof(new.utm) = 'object' then
    new.referral_link_id := app.referral_link_of(new.organization_id, new.utm);
  end if;
  return new;
end;
$$;
revoke all on function app.referral_link_mark() from public, anon, authenticated;

create or replace trigger leads_referral_link_mark before insert on public.leads
  for each row execute function app.referral_link_mark();
create or replace trigger contacts_referral_link_mark before insert on public.contacts
  for each row execute function app.referral_link_mark();

-- the CON-06 "referral" relation from the link's contact to a referred contact; never fails the caller
create or replace function app.referral_relation_add(p_org uuid, p_link uuid, p_contact uuid) returns void
language plpgsql security definer
set search_path = ''
as $$
declare
  v_referrer uuid;
  v_type uuid;
begin
  select l.contact_id into v_referrer from public.referral_links l where l.organization_id = p_org and l.id = p_link;
  select t.id into v_type from public.contact_relation_types t where t.organization_id = p_org and t.key = 'referral' and t.is_active;
  if v_referrer is null or v_type is null or p_contact is null or v_referrer = p_contact then
    return;
  end if;
  begin
    insert into public.contact_relations (organization_id, contact_id, related_contact_id, type_id)
    values (p_org, v_referrer, p_contact, v_type)
    on conflict do nothing;
  exception when sqlstate '40P01' or sqlstate '40001' or sqlstate '55P03' then
    raise;
  when others then
    raise warning 'referral relation for link % not made: %', p_link, sqlstate;
  end;
end;
$$;
revoke all on function app.referral_relation_add(uuid, uuid, uuid) from public, anon, authenticated;

create or replace function app.contacts_referral_relation() returns trigger
language plpgsql security definer
set search_path = ''
as $$
begin
  perform app.referral_relation_add(new.organization_id, new.referral_link_id, new.id);
  return null;
end;
$$;
revoke all on function app.contacts_referral_relation() from public, anon, authenticated;

create or replace trigger contacts_referral_relation after insert on public.contacts
  for each row when (new.referral_link_id is not null)
  execute function app.contacts_referral_relation();

create or replace function app.leads_referral_relation() returns trigger
language plpgsql security definer
set search_path = ''
as $$
begin
  perform app.referral_relation_add(new.organization_id, new.referral_link_id, new.converted_contact_id);
  return null;
end;
$$;
revoke all on function app.leads_referral_relation() from public, anon, authenticated;

create or replace trigger leads_referral_relation after update of converted_contact_id on public.leads
  for each row
  when (new.referral_link_id is not null and new.converted_contact_id is not null
        and old.converted_contact_id is distinct from new.converted_contact_id)
  execute function app.leads_referral_relation();

-- ----------------------------------------------------------------------------
-- A merge moves the duplicate's links to the kept contact (the `merged` timeline entry)
-- ----------------------------------------------------------------------------
create or replace function app.merge_referral_links() returns trigger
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
  if v_merged = new.contact_id then
    return null;
  end if;
  -- one live link per contact: the duplicate's live link ends when the kept contact has its own
  if exists (select 1 from public.referral_links l where l.organization_id = new.organization_id and l.contact_id = new.contact_id and l.revoked_at is null) then
    update public.referral_links l set revoked_at = now()
     where l.organization_id = new.organization_id and l.contact_id = v_merged and l.revoked_at is null;
  end if;
  update public.referral_links l set contact_id = new.contact_id
   where l.organization_id = new.organization_id and l.contact_id = v_merged;
  return null;
end;
$$;
revoke all on function app.merge_referral_links() from public, anon, authenticated, service_role;

create or replace trigger activities_merge_referral_links after insert on public.activities
  for each row
  when (new.type = 'system' and new.contact_id is not null and new.metadata ? 'merged_id')
  execute function app.merge_referral_links();

-- ----------------------------------------------------------------------------
-- The card (invoker: RLS decides) and the web forms a link may point at
-- ----------------------------------------------------------------------------
-- the business's active web forms, name and public token only (a web form's address is public anyway), for any member
create or replace function public.referral_forms(p_org uuid)
returns table (id uuid, name text, token text)
language sql stable security definer
set search_path = ''
as $$
  select f.id, f.name, f.token
    from public.forms f
   where f.organization_id = p_org and f.kind = 'form' and f.is_active
     and app.is_member(p_org)
   order by f.name, f.id
   limit 100
$$;
revoke all on function public.referral_forms(uuid) from public, anon;
grant execute on function public.referral_forms(uuid) to authenticated;

create or replace function public.referral_link_summary(p_org uuid, p_contact uuid) returns jsonb
language plpgsql stable
set search_path = ''
as $$
declare
  v_link record;
begin
  if not app.is_member(p_org) or not app.org_has_feature(p_org, 'referral_links') then
    return jsonb_build_object('allowed', false);
  end if;
  select l.id, l.code, l.form_id, l.created_at into v_link
    from public.referral_links l
   where l.organization_id = p_org and l.contact_id = p_contact and l.revoked_at is null;
  return jsonb_build_object(
    'allowed', true,
    'link_id', v_link.id,
    'code', v_link.code,
    'form_id', v_link.form_id,
    'created_at', v_link.created_at,
    'leads', (select count(*) from public.leads x
               where x.organization_id = p_org and x.deleted_at is null
                 and x.referral_link_id in (select l.id from public.referral_links l where l.organization_id = p_org and l.contact_id = p_contact)),
    'contacts', (select count(*) from public.contacts x
                  where x.organization_id = p_org and x.deleted_at is null
                    and x.referral_link_id in (select l.id from public.referral_links l where l.organization_id = p_org and l.contact_id = p_contact)));
end;
$$;
revoke all on function public.referral_link_summary(uuid, uuid) from public, anon;
grant execute on function public.referral_link_summary(uuid, uuid) to authenticated;

-- ----------------------------------------------------------------------------
-- A link keeps a sample contact (nps_surveys' body plus the RET-04 line)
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
       and not exists (select 1 from public.messages ms where ms.organization_id = p_org and ms.lead_id = p_id);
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

notify pgrst, 'reload schema';
