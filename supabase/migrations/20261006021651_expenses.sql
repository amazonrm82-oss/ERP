-- =============================================================================
-- EXP-01: expenses (owner, 26 December 2026, answer (903) ג: only expenses, a module with a switch per business; no
-- inventory and no purchasing; (902) ב: a plan key of its own, off in every plan until the owner assigns it)
-- =============================================================================
-- * Plan key `expenses` (flag): off in every plan and in app.plan_key_defaults (mirrored by PLAN_VALUES /
--   PLAN_KEY_FALLBACK in src/lib/plan-keys.ts); listed by public.plans_public after 'accountant_access' (a built capability
--   of PLAN_CAPABILITIES; test 344's pin).
-- * The module switch org_modules.expenses_enabled (default false, as orders): switching it on needs the key (hint
--   feature:expenses); off only hides the screens.
-- * public.expense_categories: a managed list (12 October rule), seeded with eight defaults (mirrored by
--   DEFAULT_EXPENSE_CATEGORIES in src/features/expenses/categories.ts) for new businesses and for existing ones whose list is
--   empty. Members read; owners and admins of a writable business write; 50 per business (hint expense_categories:max);
--   audited.
-- * public.expenses: one expense: the day it was paid, a category (composite FK, on delete set null of the column), the
--   supplier as a company OR a contact (composite FKs, set null of the column; at most one) or a free name (1..120), the
--   amount paid in agorot ILS (1..1e11) with its VAT part (0..amount; 0 = no VAT), a description (1..500), the supplier's
--   document number (1..60) and a deal (composite FK, set null of the column). No project link: projects (PRJ) are not
--   built yet; a nullable project column joins when they are.
--   Reading and writing follow the cost rights (app.can_view_costs: owners, admins and managers by role, or the PRM-01
--   grant view_costs, never a role that denies it): an expense IS a cost. Writing also needs a writable business
--   (app.expense_writable); adding or changing an expense needs the key (invoker trigger app.expenses_check, outsider guard
--   first, hint feature:expenses); deleting does not. A linked supplier or deal must be one the writer reads (the insert and
--   update policies read them under RLS) and not in the bin (hint expense:link); a picked category must be active (hint
--   expense:category). created_by / updated_by are server-kept. Audited.
-- * A receipt is a public.files row with files.expense_id (composite FK on delete cascade, so deleting the expense deletes
--   the row and files_after_delete queues its object for the nightly orphan cleanup), uploaded through the one upload path
--   (files_before_insert: the waiting mark, the waiting cap, the plan's storage_gb quota; PDF or an image only, as a
--   document's, checked again on the real object by public.confirm_file_upload and app.reconcile_pending_files). An expense
--   may hold several files. files_one_subject counts eleven columns; files_expense_shape: never on a note, never a version,
--   never a field file. Reading follows the expense; adding and removing need app.expense_writable (any expense writer
--   removes a receipt; its object goes with the orphan cleanup, as LIB-01's files).
-- * A contact or company merge moves the duplicate's expenses to the kept record (trigger activities_merge_expenses on the
--   `merged` entry). app.sample_untouched and app.import_record_worked count an expense naming the record as work.
-- Redefined from their latest bodies (read from a fresh build): app.plan_key_defaults and public.plans_public (021616),
-- app.files_before_insert (021155), public.confirm_file_upload (020955), app.reconcile_pending_files (021119),
-- app.sample_untouched (021636), app.import_record_worked (021447); the files_select policy and the storage policy
-- record_files_delete (021212), files_insert and files_delete (021155).
-- files_one_subject and files_expense_shape are added not valid (RVW-136) and validated in 20261006021654_expenses_files_validate.
-- No statement starts with drop; no row removal; no escaped code point. Every statement is safe to run twice.

-- ----------------------------------------------------------------------------
-- The plan key: off in every plan (owner (902) ב)
-- ----------------------------------------------------------------------------
with delta as (
  select e.key, e.value as v
    from jsonb_each($delta$
{
  "personal": { "limits": {}, "features": { "expenses": false } },
  "basic": { "limits": {}, "features": { "expenses": false } },
  "pro": { "limits": {}, "features": { "expenses": false } },
  "business": { "limits": {}, "features": { "expenses": false } }
}
$delta$::jsonb) e
)
update public.plans p
   set limits = p.limits || (d.v -> 'limits'),
       features = p.features || (d.v -> 'features')
  from delta d
 where p.key = d.key
   and not (coalesce(p.features, '{}'::jsonb) ? 'expenses');

-- Any other plan (the hidden free plan, a plan added in the admin panel) gets the key off; a plan's own value is kept.
update public.plans p
   set features = jsonb_build_object('expenses', false) || coalesce(p.features, '{}'::jsonb)
 where not (coalesce(p.features, '{}'::jsonb) ? 'expenses');

-- app.plan_key_defaults: 021616's body plus "expenses": false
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
    "expenses": false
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

-- public.plans_public: 021616's body plus 'expenses' in the closed landing list after 'accountant_access'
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
              'products', 'discounts', 'quotes', 'quote_reminders', 'documents', 'payments', 'collection', 'balances',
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
revoke all on function public.plans_public() from public;
grant execute on function public.plans_public() to anon, authenticated;

-- ----------------------------------------------------------------------------
-- The module switch (as orders: off by default, switched on only with the key)
-- ----------------------------------------------------------------------------
alter table public.org_modules add column if not exists expenses_enabled boolean not null default false;
grant insert (expenses_enabled) on public.org_modules to authenticated;
grant update (expenses_enabled) on public.org_modules to authenticated;

create or replace function app.org_modules_expenses_check() returns trigger
language plpgsql security definer
set search_path = ''
as $$
begin
  if auth.uid() is not null and not app.is_admin(new.organization_id) then
    return new;
  end if;
  if new.expenses_enabled and (tg_op = 'INSERT' or not old.expenses_enabled)
     and not app.org_has_feature(new.organization_id, 'expenses') then
    raise exception 'expenses are not in this plan' using errcode = 'P0001', hint = 'feature:expenses';
  end if;
  return new;
end;
$$;
revoke all on function app.org_modules_expenses_check() from public, anon, authenticated, service_role;

create or replace trigger org_modules_expenses_check before insert or update on public.org_modules
  for each row execute function app.org_modules_expenses_check();

-- ----------------------------------------------------------------------------
-- Who writes expenses: the cost rights, in a writable business
-- ----------------------------------------------------------------------------
create or replace function app.expense_writable(p_org uuid) returns boolean
language sql stable security definer
set search_path = ''
as $$
  select app.is_member(p_org) and app.can_view_costs(p_org) and app.org_writable(p_org)
$$;
revoke all on function app.expense_writable(uuid) from public, anon;
grant execute on function app.expense_writable(uuid) to authenticated, service_role;

-- ----------------------------------------------------------------------------
-- Categories (managed list)
-- ----------------------------------------------------------------------------
create table if not exists public.expense_categories (
  id              uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations (id) on delete cascade,
  name            text not null check (char_length(name) between 1 and 60 and name = btrim(name)),
  position        integer not null default 0,
  is_active       boolean not null default true,
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now(),
  unique (organization_id, id)
);
create unique index if not exists expense_categories_name_idx on public.expense_categories (organization_id, lower(name));

alter table public.expense_categories enable row level security;
revoke all on public.expense_categories from anon, authenticated;
grant select, delete on public.expense_categories to authenticated;
grant insert (organization_id, name, position, is_active) on public.expense_categories to authenticated;
grant update (name, position, is_active) on public.expense_categories to authenticated;

do $$
begin
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'expense_categories' and policyname = 'expense_categories_select') then
    create policy expense_categories_select on public.expense_categories for select to authenticated
      using (app.is_member(organization_id));
  end if;
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'expense_categories' and policyname = 'expense_categories_insert') then
    create policy expense_categories_insert on public.expense_categories for insert to authenticated
      with check (app.is_admin(organization_id) and app.org_writable(organization_id));
  end if;
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'expense_categories' and policyname = 'expense_categories_update') then
    create policy expense_categories_update on public.expense_categories for update to authenticated
      using (app.is_admin(organization_id) and app.org_writable(organization_id))
      with check (app.is_admin(organization_id) and app.org_writable(organization_id));
  end if;
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'expense_categories' and policyname = 'expense_categories_delete') then
    create policy expense_categories_delete on public.expense_categories for delete to authenticated
      using (app.is_admin(organization_id) and app.org_writable(organization_id));
  end if;
end;
$$;

create or replace trigger expense_categories_touch before update on public.expense_categories
  for each row execute function app.touch_row();
create or replace trigger expense_categories_audit after insert or update or delete on public.expense_categories
  for each row execute function app.audit_row();

create or replace function app.expense_categories_cap() returns trigger
language plpgsql security definer
set search_path = ''
as $$
begin
  -- an outsider gets RLS's plain refusal and learns nothing about the business
  if auth.uid() is not null and not app.is_admin(new.organization_id) then
    return new;
  end if;
  perform pg_advisory_xact_lock(hashtextextended('expense_categories:' || new.organization_id::text, 0));
  if (select count(*) from public.expense_categories c where c.organization_id = new.organization_id) >= 50 then
    raise exception 'too many expense categories' using errcode = 'P0001', hint = 'expense_categories:max';
  end if;
  return new;
end;
$$;
revoke all on function app.expense_categories_cap() from public, anon, authenticated;

create or replace trigger expense_categories_cap before insert on public.expense_categories
  for each row execute function app.expense_categories_cap();

-- Defaults: a business starts with these and renames or deletes them (DEFAULT_EXPENSE_CATEGORIES)
create or replace function app.seed_expense_categories(p_org uuid) returns void
language plpgsql security definer
set search_path = ''
as $$
begin
  insert into public.expense_categories (organization_id, name, position)
  select p_org, d.name, d.pos
    from (values ('חומרים וסחורה', 0), ('שכירות ואחזקה', 1), ('שיווק ופרסום', 2), ('רכב ונסיעות', 3),
                 ('ציוד ותוכנה', 4), ('שירותים מקצועיים', 5), ('משרד ותקשורת', 6), ('אחר', 7)) as d(name, pos)
   where not exists (select 1 from public.expense_categories c where c.organization_id = p_org)
   order by d.pos;
end;
$$;
revoke all on function app.seed_expense_categories(uuid) from public, anon, authenticated;

create or replace function app.organizations_seed_expense_categories() returns trigger
language plpgsql security definer
set search_path = ''
as $$
begin
  perform app.seed_expense_categories(new.id);
  return null;
end;
$$;
revoke all on function app.organizations_seed_expense_categories() from public, anon, authenticated;

create or replace trigger organizations_seed_expense_categories after insert on public.organizations
  for each row execute function app.organizations_seed_expense_categories();

-- existing businesses whose list is still empty
select app.seed_expense_categories(o.id)
  from public.organizations o
 where not exists (select 1 from public.expense_categories c where c.organization_id = o.id);

-- ----------------------------------------------------------------------------
-- Expenses
-- ----------------------------------------------------------------------------
create table if not exists public.expenses (
  id                  uuid primary key default gen_random_uuid(),
  organization_id     uuid not null references public.organizations (id) on delete cascade,
  spent_on            date not null,
  category_id         uuid,
  supplier_company_id uuid,
  supplier_contact_id uuid,
  supplier_name       text check (supplier_name is null or (char_length(supplier_name) between 1 and 120 and supplier_name = btrim(supplier_name))),
  amount_agorot       bigint not null check (amount_agorot between 1 and 100000000000),
  vat_agorot          bigint not null default 0,
  currency            text not null default 'ILS' check (currency = 'ILS'),
  description         text check (description is null or char_length(description) between 1 and 500),
  reference           text check (reference is null or (char_length(reference) between 1 and 60 and reference = btrim(reference))),
  deal_id             uuid,
  created_by          uuid references auth.users (id) on delete set null,
  updated_by          uuid references auth.users (id) on delete set null,
  created_at          timestamptz not null default now(),
  updated_at          timestamptz not null default now(),
  unique (organization_id, id),
  constraint expenses_vat_range check (vat_agorot between 0 and amount_agorot),
  constraint expenses_one_supplier check (num_nonnulls(supplier_company_id, supplier_contact_id) <= 1),
  constraint expenses_spent_on_range check (spent_on between date '2000-01-01' and date '2100-12-31')
);

do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'expenses_category_fk') then
    alter table public.expenses add constraint expenses_category_fk foreign key (organization_id, category_id)
      references public.expense_categories (organization_id, id) on delete set null (category_id);
  end if;
  if not exists (select 1 from pg_constraint where conname = 'expenses_supplier_company_fk') then
    alter table public.expenses add constraint expenses_supplier_company_fk foreign key (organization_id, supplier_company_id)
      references public.companies (organization_id, id) on delete set null (supplier_company_id);
  end if;
  if not exists (select 1 from pg_constraint where conname = 'expenses_supplier_contact_fk') then
    alter table public.expenses add constraint expenses_supplier_contact_fk foreign key (organization_id, supplier_contact_id)
      references public.contacts (organization_id, id) on delete set null (supplier_contact_id);
  end if;
  if not exists (select 1 from pg_constraint where conname = 'expenses_deal_fk') then
    alter table public.expenses add constraint expenses_deal_fk foreign key (organization_id, deal_id)
      references public.deals (organization_id, id) on delete set null (deal_id);
  end if;
end;
$$;

create index if not exists expenses_org_spent_idx on public.expenses (organization_id, spent_on desc, id);
create index if not exists expenses_category_idx on public.expenses (organization_id, category_id);
create index if not exists expenses_supplier_company_idx on public.expenses (organization_id, supplier_company_id);
create index if not exists expenses_supplier_contact_idx on public.expenses (organization_id, supplier_contact_id);
create index if not exists expenses_deal_idx on public.expenses (organization_id, deal_id);

alter table public.expenses enable row level security;
revoke all on public.expenses from anon, authenticated;
grant select, delete on public.expenses to authenticated;
grant insert (organization_id, spent_on, category_id, supplier_company_id, supplier_contact_id, supplier_name, amount_agorot,
              vat_agorot, currency, description, reference, deal_id) on public.expenses to authenticated;
grant update (spent_on, category_id, supplier_company_id, supplier_contact_id, supplier_name, amount_agorot, vat_agorot,
              description, reference, deal_id) on public.expenses to authenticated;

do $$
begin
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'expenses' and policyname = 'expenses_select') then
    create policy expenses_select on public.expenses for select to authenticated
      using (app.is_member(organization_id) and app.can_view_costs(organization_id));
  end if;
  -- a linked supplier or deal is one the writer reads (their own select policies decide)
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'expenses' and policyname = 'expenses_insert') then
    create policy expenses_insert on public.expenses for insert to authenticated
      with check (app.expense_writable(organization_id)
                  and (supplier_company_id is null
                       or exists (select 1 from public.companies c where c.organization_id = expenses.organization_id and c.id = expenses.supplier_company_id))
                  and (supplier_contact_id is null
                       or exists (select 1 from public.contacts c where c.organization_id = expenses.organization_id and c.id = expenses.supplier_contact_id))
                  and (deal_id is null
                       or exists (select 1 from public.deals d where d.organization_id = expenses.organization_id and d.id = expenses.deal_id)));
  end if;
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'expenses' and policyname = 'expenses_update') then
    create policy expenses_update on public.expenses for update to authenticated
      using (app.expense_writable(organization_id))
      with check (app.expense_writable(organization_id)
                  and (supplier_company_id is null
                       or exists (select 1 from public.companies c where c.organization_id = expenses.organization_id and c.id = expenses.supplier_company_id))
                  and (supplier_contact_id is null
                       or exists (select 1 from public.contacts c where c.organization_id = expenses.organization_id and c.id = expenses.supplier_contact_id))
                  and (deal_id is null
                       or exists (select 1 from public.deals d where d.organization_id = expenses.organization_id and d.id = expenses.deal_id)));
  end if;
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'expenses' and policyname = 'expenses_delete') then
    create policy expenses_delete on public.expenses for delete to authenticated
      using (app.expense_writable(organization_id));
  end if;
end;
$$;

create or replace trigger expenses_touch before update on public.expenses
  for each row execute function app.touch_row();
create or replace trigger expenses_audit after insert or update or delete on public.expenses
  for each row execute function app.audit_row();

-- invoker (current_user = the writer), so a linked record is looked at only as far as the writer reads it: a record the
-- writer cannot read gets the policy's plain 42501 (or the foreign key's refusal), never "in the recycle bin"
create or replace function app.expenses_check() returns trigger
language plpgsql security invoker
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
begin
  -- an outsider (or a person without the cost rights) gets RLS's plain 42501 and learns nothing about the business
  if current_user = 'authenticated' and not app.expense_writable(new.organization_id) then
    return new;
  end if;
  if tg_op = 'INSERT' then
    new.created_by := v_uid;
  else
    new.created_by := old.created_by;
  end if;
  new.updated_by := v_uid;
  -- the person rules judge a browser write only (current_user = authenticated); a server path (a merge moving the
  -- supplier, a purge's set-null) passes
  if current_user = 'authenticated' and not app.org_has_feature(new.organization_id, 'expenses') then
    raise exception 'expenses are not in the plan' using errcode = 'P0001', hint = 'feature:expenses';
  end if;
  -- a person picks only an active category, and links only a live supplier and deal (a stored one stays)
  if current_user = 'authenticated' then
    if new.category_id is not null and (tg_op = 'INSERT' or new.category_id is distinct from old.category_id)
       and exists (select 1 from public.expense_categories c
                    where c.organization_id = new.organization_id and c.id = new.category_id and not c.is_active) then
      raise exception 'pick an active expense category' using errcode = 'P0001', hint = 'expense:category';
    end if;
    -- (a missing record is the composite foreign key's refusal; only one in the bin is named here)
    if (new.deal_id is not null and (tg_op = 'INSERT' or new.deal_id is distinct from old.deal_id)
        and exists (select 1 from public.deals d
                     where d.organization_id = new.organization_id and d.id = new.deal_id and d.deleted_at is not null))
       or (new.supplier_company_id is not null and (tg_op = 'INSERT' or new.supplier_company_id is distinct from old.supplier_company_id)
        and exists (select 1 from public.companies c
                     where c.organization_id = new.organization_id and c.id = new.supplier_company_id and c.deleted_at is not null))
       or (new.supplier_contact_id is not null and (tg_op = 'INSERT' or new.supplier_contact_id is distinct from old.supplier_contact_id)
        and exists (select 1 from public.contacts c
                     where c.organization_id = new.organization_id and c.id = new.supplier_contact_id and c.deleted_at is not null)) then
      raise exception 'the linked record is in the recycle bin' using errcode = 'P0001', hint = 'expense:link';
    end if;
  end if;
  return new;
end;
$$;
revoke all on function app.expenses_check() from public, anon, authenticated;

create or replace trigger expenses_check before insert or update on public.expenses
  for each row execute function app.expenses_check();

-- ----------------------------------------------------------------------------
-- A contact or company merge moves the duplicate's expenses to the kept record (the `merged` entry is written before the
-- duplicate is deleted, which would otherwise empty the supplier)
-- ----------------------------------------------------------------------------
create or replace function app.merge_expenses() returns trigger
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
    update public.expenses x set supplier_contact_id = new.contact_id
     where x.organization_id = new.organization_id and x.supplier_contact_id = v_merged;
  elsif new.company_id is not null and v_merged <> new.company_id then
    update public.expenses x set supplier_company_id = new.company_id
     where x.organization_id = new.organization_id and x.supplier_company_id = v_merged;
  end if;
  return null;
end;
$$;
revoke all on function app.merge_expenses() from public, anon, authenticated, service_role;

create or replace trigger activities_merge_expenses after insert on public.activities
  for each row
  when (new.type = 'system' and (new.contact_id is not null or new.company_id is not null) and new.metadata ? 'merged_id')
  execute function app.merge_expenses();

-- ----------------------------------------------------------------------------
-- The receipt: a files row of its own subject
-- ----------------------------------------------------------------------------
alter table public.files add column if not exists expense_id uuid;
grant insert (expense_id) on public.files to authenticated;

do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'files_expense_fk') then
    alter table public.files add constraint files_expense_fk
      foreign key (organization_id, expense_id) references public.expenses (organization_id, id) on delete cascade;
  end if;
  if not exists (select 1 from pg_constraint where conname = 'files_expense_shape') then
    alter table public.files add constraint files_expense_shape
      check (expense_id is null or (activity_id is null and previous_id is null and custom_field_key is null)) not valid;
  end if;
end;
$$;

-- one subject each: a record, a document, a payment, a quote, an order, a library item, a signed document or an expense
alter table public.files drop constraint if exists files_one_subject;
alter table public.files add constraint files_one_subject
  check (num_nonnulls(lead_id, contact_id, company_id, deal_id, accounting_document_id, payment_id, quote_id, order_id,
                      library_item_id, signature_document_id, expense_id) = 1) not valid;

create index if not exists files_expense_idx on public.files (organization_id, expense_id);

-- policies: 021212's files_select, 021155's files_insert and files_delete, with the expense added
alter policy files_select on public.files
  using (app.is_member(organization_id)
         and case when accounting_document_id is not null
                  then exists (select 1 from public.accounting_documents d
                                where d.organization_id = files.organization_id and d.id = files.accounting_document_id)
                  when payment_id is not null
                  then exists (select 1 from public.payments pm
                                where pm.organization_id = files.organization_id and pm.id = files.payment_id)
                  when quote_id is not null
                  then exists (select 1 from public.quotes qu
                                where qu.organization_id = files.organization_id and qu.id = files.quote_id)
                       -- QUO-09: the signed PDF for owners and admins only
                       and (quote_signed is not true or app.is_admin(organization_id))
                  -- ORD-05: an order's PDF follows the order (orders_select)
                  when order_id is not null
                  then exists (select 1 from public.orders od
                                where od.organization_id = files.organization_id and od.id = files.order_id)
                  -- LIB-01: a library file follows its item (library_items_select)
                  when library_item_id is not null
                  then exists (select 1 from public.library_items li
                                where li.organization_id = files.organization_id and li.id = files.library_item_id)
                  -- SGN-02: a signed document's PDF: its document (signature_documents_select) and an owner or admin
                  when signature_document_id is not null
                  then app.is_admin(organization_id)
                       and exists (select 1 from public.signature_documents sd
                                    where sd.organization_id = files.organization_id and sd.id = files.signature_document_id)
                  -- EXP-01: a receipt follows its expense (expenses_select: the cost rights)
                  when expense_id is not null
                  then exists (select 1 from public.expenses ex
                                where ex.organization_id = files.organization_id and ex.id = files.expense_id)
                  else app.can_read_activity_subject(lead_id, contact_id, company_id, deal_id)
                       and (activity_id is null
                            or exists (select 1 from public.activities a
                                        where a.organization_id = files.organization_id and a.id = files.activity_id))
             end);

alter policy files_insert on public.files
  with check (app.can_write(organization_id)
              and uploaded_by = (select auth.uid())
              and case when accounting_document_id is not null
                       then app.can_record_documents(organization_id) and app.org_writable(organization_id)
                            and app.org_has_feature(organization_id, 'documents')
                            and exists (select 1 from public.accounting_documents d
                                         where d.organization_id = files.organization_id and d.id = files.accounting_document_id)
                       when payment_id is not null
                       then app.can_record_payments(organization_id) and app.org_writable(organization_id)
                            and app.org_has_feature(organization_id, 'payments')
                            and exists (select 1 from public.payments pm
                                         where pm.organization_id = files.organization_id and pm.id = files.payment_id)
                       -- QUO-06 (owner's answer 3) and ORD-05 (answer (1) ב): only the server writes these PDFs
                       when quote_id is not null or order_id is not null
                       then false
                       -- LIB-01: whoever writes the library, on an item of its business
                       when library_item_id is not null
                       then app.library_writable(organization_id)
                            and exists (select 1 from public.library_items li
                                         where li.organization_id = files.organization_id and li.id = files.library_item_id)
                       -- EXP-01: whoever writes expenses, on an expense of its business, with the key
                       when expense_id is not null
                       then app.expense_writable(organization_id)
                            and app.org_has_feature(organization_id, 'expenses')
                            and exists (select 1 from public.expenses ex
                                         where ex.organization_id = files.organization_id and ex.id = files.expense_id)
                       else app.can_read_activity_subject(lead_id, contact_id, company_id, deal_id)
                            and (activity_id is null
                                 or exists (select 1 from public.activities a
                                             where a.organization_id = files.organization_id and a.id = files.activity_id))
                  end);

alter policy files_delete on public.files
  using (app.can_write(organization_id)
         and case when library_item_id is not null
                  -- LIB-01: any library writer removes a library file (replacing it); its object goes with the orphan cleanup
                  then app.library_writable(organization_id)
                  -- EXP-01: any expense writer removes a receipt; its object goes with the orphan cleanup
                  when expense_id is not null
                  then app.expense_writable(organization_id)
                  else (uploaded_by = (select auth.uid()) or app.is_admin(organization_id))
                       and case when accounting_document_id is not null or payment_id is not null
                                -- never removed (owner); only the uploader's own upload that never arrived goes
                                then unconfirmed_since is not null and uploaded_by = (select auth.uid())
                                -- a quote's or an order's PDF: likewise, and an owner or admin also removes a server row that
                                -- never got its object (it would block the PDF for good); the prefix above already asks for one
                                when quote_id is not null or order_id is not null
                                then unconfirmed_since is not null
                                else app.can_read_activity_subject(lead_id, contact_id, company_id, deal_id)
                                     and (activity_id is null
                                          or exists (select 1 from public.activities a
                                                      where a.organization_id = files.organization_id and a.id = files.activity_id))
                           end
             end);

-- 021212's record_files_delete, plus: a receipt's object is removed only by whoever writes expenses
alter policy record_files_delete on storage.objects
  using (bucket_id = 'record-files'
         and exists (select 1 from public.files f
                      where f.storage_path = objects.name and app.can_write(f.organization_id)
                        and (f.uploaded_by = (select auth.uid()) or app.is_admin(f.organization_id))
                        and ((f.accounting_document_id is null and f.payment_id is null and f.quote_id is null and f.order_id is null
                              and f.signature_document_id is null)
                             or (f.unconfirmed_since is not null and f.uploaded_by = (select auth.uid()))
                             or ((f.quote_id is not null or f.order_id is not null) and f.unconfirmed_since is not null
                                 and app.is_admin(f.organization_id)))
                        and (f.custom_field_key is null or not app.field_file_in_use(f.organization_id, f.id))
                        and (f.library_item_id is null or app.library_writable(f.organization_id))
                        and (f.expense_id is null or app.expense_writable(f.organization_id))));

-- 021155's app.files_before_insert: the outsider guard adds the expense's write rule, and a receipt needs the key and is a
-- PDF or an image
CREATE OR REPLACE FUNCTION app.files_before_insert()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_gb  numeric := app.org_limit(new.organization_id, 'storage_gb');
  v_uid uuid := auth.uid();
begin
  new.storage_path := new.organization_id::text || '/' || new.id::text;
  new.uploaded_by := v_uid;
  new.upload_checked_at := null;
  -- RVW-23: a caller the write policy refuses gets RLS's plain 42501, never this business's quota or plan
  if auth.uid() is not null
     and not (app.can_write(new.organization_id)
              and (new.accounting_document_id is null
                   or (app.can_record_documents(new.organization_id) and app.org_writable(new.organization_id)))
              and (new.payment_id is null
                   or (app.can_record_payments(new.organization_id) and app.org_writable(new.organization_id)))
              and (new.library_item_id is null or app.library_writable(new.organization_id))
              -- EXP-01: an expense's receipt, whoever writes expenses
              and (new.expense_id is null or app.expense_writable(new.organization_id))) then
    return new;
  end if;
  -- a document's or a payment's file: the plan's flag, and PDF or an image only
  if new.accounting_document_id is not null and not app.org_has_feature(new.organization_id, 'documents') then
    raise exception 'accounting documents are not in the plan' using errcode = 'P0001', hint = 'feature:documents';
  end if;
  if new.payment_id is not null and not app.org_has_feature(new.organization_id, 'payments') then
    raise exception 'payments are not in the plan' using errcode = 'P0001', hint = 'feature:payments';
  end if;
  -- EXP-01: an expense's receipt: the plan's flag, and PDF or an image only (as a document's)
  if new.expense_id is not null and not app.org_has_feature(new.organization_id, 'expenses') then
    raise exception 'expenses are not in the plan' using errcode = 'P0001', hint = 'feature:expenses';
  end if;
  if (new.accounting_document_id is not null or new.payment_id is not null or new.expense_id is not null)
     and not (lower(coalesce(new.mime_type, '')) = any (app.document_file_types())) then
    raise exception 'a document''s or a payment''s file is a PDF or an image' using errcode = 'P0001', hint = 'file:document_type';
  end if;
  if v_uid is not null then
    -- FXS-07: a person's row waits until its upload is confirmed
    new.unconfirmed_since := now();
    perform pg_advisory_xact_lock(hashtextextended('files_pending:' || new.organization_id::text || ':' || v_uid::text, 0));
    if (select count(*) from public.files f
         where f.organization_id = new.organization_id and f.uploaded_by = v_uid
           and f.unconfirmed_since > now() - interval '1 hour') >= 20 then
      raise exception 'too many uploads are waiting for confirmation' using errcode = 'P0001', hint = 'file:pending_max';
    end if;
  end if;
  if v_gb is not null then
    perform pg_advisory_xact_lock(hashtextextended('files_quota:' || new.organization_id::text, 0));
    if not app.files_quota_ok(new.organization_id, new.size_bytes) then
      raise exception 'plan storage limit reached (% GB)', v_gb using errcode = 'P0001', hint = 'limit:storage_gb';
    end if;
  end if;
  return new;
end;
$function$;
revoke all on function app.files_before_insert() from public, anon, authenticated;

-- 020955's public.confirm_file_upload and 021119's app.reconcile_pending_files: a receipt's real object is a PDF or an image
CREATE OR REPLACE FUNCTION public.confirm_file_upload(p_org uuid, p_file uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_uid     uuid := auth.uid();
  v_file    public.files%rowtype;
  v_obj     record;
  v_problem text;
begin
  if v_uid is null or not app.is_member(p_org) then
    raise exception 'not permitted' using errcode = '42501';
  end if;
  perform pg_advisory_xact_lock(hashtextextended('files_quota:' || p_org::text, 0));
  select * into v_file from public.files f where f.organization_id = p_org and f.id = p_file for update;
  if not found or v_file.uploaded_by is distinct from v_uid then
    raise exception 'not permitted' using errcode = '42501';
  end if;
  if v_file.unconfirmed_since is null then
    return jsonb_build_object('ok', true);
  end if;
  select * into v_obj from app.record_file_object(v_file.storage_path);
  v_problem := app.file_upload_problem(v_obj.present, v_obj.size, v_obj.mimetype);
  if v_problem is null and (v_file.accounting_document_id is not null or v_file.payment_id is not null or v_file.expense_id is not null) and not (v_obj.mimetype = any (app.document_file_types())) then
    v_problem := 'type';
  end if;
  -- QUO-06 (review L2): a quote's PDF must really be a PDF; answered, never raised (files_quote_pdf_shape)
  if v_problem is null and v_file.quote_id is not null and v_obj.mimetype is distinct from 'application/pdf' then
    v_problem := 'type';
  end if;
  if v_problem is null and not app.files_quota_ok(p_org, v_obj.size, p_file) then
    v_problem := 'quota';
  end if;
  if v_problem is not null then
    -- the row keeps waiting (hidden); a larger real size counts against the cap until it is removed
    update public.files f
       set size_bytes = case when v_obj.size between 1 and 26214400 and v_obj.size > f.size_bytes then v_obj.size else f.size_bytes end,
           upload_checked_at = now()
     where f.organization_id = p_org and f.id = p_file;
    return jsonb_build_object('ok', false, 'reason', v_problem);
  end if;
  update public.files f
     set size_bytes = v_obj.size, mime_type = v_obj.mimetype, unconfirmed_since = null, upload_checked_at = now()
   where f.organization_id = p_org and f.id = p_file;
  return jsonb_build_object('ok', true);
end;
$function$;
revoke all on function public.confirm_file_upload(uuid, uuid) from public, anon;
grant execute on function public.confirm_file_upload(uuid, uuid) to authenticated, service_role;

CREATE OR REPLACE FUNCTION app.reconcile_pending_files(p_limit integer DEFAULT 500)
 RETURNS integer
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  r         record;
  v_obj     record;
  v_problem text;
  v_done    integer := 0;
begin
  for r in
    select f.organization_id, f.id, f.storage_path, f.accounting_document_id, f.payment_id, f.expense_id, f.quote_id
      from public.files f
     where f.unconfirmed_since is not null
       -- QUO-06 follow-up (review M2): a quote's PDF written by the server is confirmed by public.quote_pdf_store only
       and not (f.quote_id is not null and f.sha256 is not null)
       -- ORD-05: an order's PDF is written by the server alone and confirmed by public.order_pdf_store only
       and f.order_id is null
       and f.unconfirmed_since < now() - interval '10 minutes'
       and f.unconfirmed_since > now() - interval '14 days'
       and (f.upload_checked_at is null or f.upload_checked_at < now() - interval '1 hour')
     order by f.upload_checked_at nulls first, f.unconfirmed_since
     limit greatest(1, least(coalesce(p_limit, 500), 5000))
     for update skip locked
  loop
    begin
      perform pg_advisory_xact_lock(hashtextextended('files_quota:' || r.organization_id::text, 0));
      select * into v_obj from app.record_file_object(r.storage_path);
      v_problem := app.file_upload_problem(v_obj.present, v_obj.size, v_obj.mimetype);
      if v_problem is null and (r.accounting_document_id is not null or r.payment_id is not null or r.expense_id is not null) and not (v_obj.mimetype = any (app.document_file_types())) then
        v_problem := 'type';
      end if;
      if v_problem is null and r.quote_id is not null and v_obj.mimetype is distinct from 'application/pdf' then
        v_problem := 'type';
      end if;
      if v_problem is null and not app.files_quota_ok(r.organization_id, v_obj.size, r.id) then
        v_problem := 'quota';
      end if;
      if v_problem is null then
        update public.files f
           set size_bytes = v_obj.size, mime_type = v_obj.mimetype, unconfirmed_since = null, upload_checked_at = now()
         where f.organization_id = r.organization_id and f.id = r.id;
      else
        update public.files f
           set size_bytes = case when v_obj.size between 1 and 26214400 and v_obj.size > f.size_bytes then v_obj.size else f.size_bytes end,
               upload_checked_at = now()
         where f.organization_id = r.organization_id and f.id = r.id;
      end if;
      v_done := v_done + 1;
    exception when others then
      raise warning 'reconcile_pending_files: file % skipped: %', r.id, sqlerrm;
    end;
  end loop;
  return v_done;
end;
$function$;
revoke all on function app.reconcile_pending_files(integer) from public, anon, authenticated;

-- app.sample_untouched (021636's body): an expense naming the record is real work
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
revoke all on function app.sample_untouched(uuid, text, uuid, jsonb) from public, anon, authenticated;

-- app.import_record_worked (021447's body): an expense naming the record is work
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
        or exists (select 1 from app.prefill_links x where x.organization_id = p_org and x.lead_id = p_id);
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
        -- RVW-64 (COL-03): a payment promise is always recorded after the import: on the customer, or on one of its
        -- documents (the job's own opening balance included, which the document line above leaves out)
        or exists (select 1 from public.payment_promises x where x.organization_id = p_org and x.contact_id = p_id)
        or exists (select 1 from public.payment_promises x
                     join public.accounting_documents ad on ad.organization_id = x.organization_id and ad.id = x.document_id
                    where x.organization_id = p_org and ad.contact_id = p_id)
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
