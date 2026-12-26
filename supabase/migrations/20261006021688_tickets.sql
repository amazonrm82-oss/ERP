-- =============================================================================
-- Support tickets (TKT-01, TKT-02 part one)
-- =============================================================================
-- SPEC-ADDITIONS TKT-01: a ticket with subject, description, customer (a contact and/or a company), channel, category (a
-- managed list), priority, status, owner and team. TKT-02 part one: tickets are opened by hand only (a person in the app);
-- opening one from a web form, an email, WhatsApp or a portal goes through the intake / inbound service-key paths and is a
-- follow-up (each needs its own "In use" line in CLAUDE.md hard rule 5).
--
-- * Owner (902) ב: every wave 5 capability has its own plan key, OFF in every plan and in app.plan_key_defaults() until the
--   owner assigns it. New flag `tickets` (off everywhere; mirrored by PLAN_VALUES / PLAN_KEY_FALLBACK in
--   src/lib/plan-keys.ts, unit test) and 'tickets' in public.plans_public's closed landing list after 'accountant_access'
--   (a built capability of PLAN_CAPABILITIES; test 344's pin). Opening a ticket needs the key (hint feature:tickets); a
--   business that lost it keeps reading and working its tickets.
-- * org_modules.tickets_enabled: off by default (as orders); switching it on needs the key (hint feature:tickets). Off only
--   hides the screens.
-- * public.ticket_categories: a managed list (members read; owners and admins of a writable business write; 50; audited;
--   four DRAFT defaults seeded for every business, = DEFAULT_TICKET_CATEGORIES).
-- * public.tickets: visibility follows the records' rule (app.can_read_record on owner and team, as tasks), plus its
--   creator; any writer opens one; whoever may edit it (app.can_edit_record, or its creator) changes it; deleting is
--   app.can_delete_record (owners, admins, the team's managers). A running number per business, the opening path and the
--   response / resolution stamps are the server's (definer app.tickets_check). First response = the first time the
--   ticket leaves 'new' (lead's choice, owner question); resolved_at = the last time it entered resolved or closed. A
--   person links only a live contact or company they read (invoker app.tickets_customer_check, hint ticket:customer).
--   Owner = an active non-viewer member (hint ticket:owner; a person's insert without one gets themself). The new owner is
--   told once (kind 'ticket', mutable) when someone else gives it to them.
-- * A purged contact or company leaves the ticket without it (composite FKs set null of the column); a merge moves the
--   duplicate's tickets to the kept record (trigger activities_merge_tickets, as app.merge_customer_holds).
-- * app.sample_untouched (021680's body, the latest) and app.import_record_worked (021670's body, the latest) count a ticket on a contact or a
--   company as work (two lines each).
-- * The notification kinds constraints: 021593's lists plus 'ticket', NOT VALID here, validated in the next file.
-- No destructive statement, no row removal, no escaped code point; every statement is safe to run twice.

-- ----------------------------------------------------------------------------
-- The plan key: off in every plan (owner (902) ב)
-- ----------------------------------------------------------------------------
with delta as (
  select e.key, e.value as v
    from jsonb_each($delta$
{
  "personal": { "limits": {}, "features": { "tickets": false } },
  "basic": { "limits": {}, "features": { "tickets": false } },
  "pro": { "limits": {}, "features": { "tickets": false } },
  "business": { "limits": {}, "features": { "tickets": false } }
}
$delta$::jsonb) e
)
update public.plans p
   set limits = p.limits || (d.v -> 'limits'),
       features = p.features || (d.v -> 'features')
  from delta d
 where p.key = d.key
   and not (coalesce(p.features, '{}'::jsonb) ? 'tickets');

-- Any other plan (the hidden free plan, a plan added in the admin panel) gets the key off; a plan's own value is kept.
update public.plans p
   set features = jsonb_build_object('tickets', false) || coalesce(p.features, '{}'::jsonb)
 where not (coalesce(p.features, '{}'::jsonb) ? 'tickets');

-- app.plan_key_defaults: 021683's body (the latest) plus "tickets": false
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
    "tickets": false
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

-- public.plans_public: 021683's body (the latest) plus 'tickets' in the closed landing list after 'commissions'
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
              'lead_distribution', 'meta_leads', 'email_inbound', 'email_tracking', 'meeting_reminders', 'signatures', 'sms', 'review_requests', 'hebrew_dates', 'nps_surveys', 'referral_links', 'orders', 'projects', 'time_tracking', 'webhook_intake', 'api_access',
              'custom_reports', 'dashboards',
              'goals_per_rep', 'custom_roles', 'record_sharing', 'accountant_access', 'expenses', 'commissions', 'tickets', 'granular_permissions', 'validation_rules', 'computed_fields', 'approvals', 'branches', 'automation_flows', 'view_seats', 'remove_built_with'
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
-- The module switch: off by default (as orders); switching it on needs the plan key
-- ----------------------------------------------------------------------------
alter table public.org_modules add column if not exists tickets_enabled boolean not null default false;
grant insert (tickets_enabled) on public.org_modules to authenticated;
grant update (tickets_enabled) on public.org_modules to authenticated;

create or replace function app.org_modules_tickets_check() returns trigger
language plpgsql security definer
set search_path = ''
as $$
begin
  -- an outsider gets RLS's plain refusal and learns nothing about the plan
  if auth.uid() is not null and not app.is_admin(new.organization_id) then
    return new;
  end if;
  if new.tickets_enabled and (tg_op = 'INSERT' or not old.tickets_enabled)
     and not app.org_has_feature(new.organization_id, 'tickets') then
    raise exception 'support tickets are not in this plan' using errcode = 'P0001', hint = 'feature:tickets';
  end if;
  return new;
end;
$$;
revoke all on function app.org_modules_tickets_check() from public, anon, authenticated, service_role;

create or replace trigger org_modules_tickets_check before insert or update on public.org_modules
  for each row execute function app.org_modules_tickets_check();

-- ----------------------------------------------------------------------------
-- Ticket categories: a managed list (12 October rule), seeded for every business
-- ----------------------------------------------------------------------------
create table if not exists public.ticket_categories (
  id              uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations (id) on delete cascade,
  name            text not null check (char_length(name) between 1 and 60 and name = btrim(name)),
  position        integer not null default 0,
  is_active       boolean not null default true,
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now(),
  unique (organization_id, id)
);

create unique index if not exists ticket_categories_name_idx on public.ticket_categories (organization_id, lower(name));
create index if not exists ticket_categories_org_idx on public.ticket_categories (organization_id, position);

alter table public.ticket_categories enable row level security;

revoke all on public.ticket_categories from anon, authenticated;
grant select, delete on public.ticket_categories to authenticated;
grant insert (organization_id, name, position, is_active) on public.ticket_categories to authenticated;
grant update (name, position, is_active) on public.ticket_categories to authenticated;

do $$
begin
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'ticket_categories' and policyname = 'ticket_categories_select') then
    create policy ticket_categories_select on public.ticket_categories for select to authenticated
      using (app.is_member(organization_id));
  end if;
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'ticket_categories' and policyname = 'ticket_categories_insert') then
    create policy ticket_categories_insert on public.ticket_categories for insert to authenticated
      with check (app.is_admin(organization_id) and app.org_writable(organization_id));
  end if;
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'ticket_categories' and policyname = 'ticket_categories_update') then
    create policy ticket_categories_update on public.ticket_categories for update to authenticated
      using (app.is_admin(organization_id) and app.org_writable(organization_id))
      with check (app.is_admin(organization_id));
  end if;
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'ticket_categories' and policyname = 'ticket_categories_delete') then
    create policy ticket_categories_delete on public.ticket_categories for delete to authenticated
      using (app.is_admin(organization_id) and app.org_writable(organization_id));
  end if;
end;
$$;

create or replace trigger ticket_categories_touch before update on public.ticket_categories
  for each row execute function app.touch_row();
create or replace trigger ticket_categories_audit after insert or update or delete on public.ticket_categories
  for each row execute function app.audit_row();

create or replace function app.ticket_categories_cap() returns trigger
language plpgsql security definer
set search_path = ''
as $$
begin
  -- an outsider gets RLS's plain refusal and learns nothing about the organization
  if auth.uid() is not null and not app.is_admin(new.organization_id) then
    return new;
  end if;
  perform pg_advisory_xact_lock(hashtextextended('ticket_categories:' || new.organization_id::text, 0));
  if (select count(*) from public.ticket_categories t where t.organization_id = new.organization_id) >= 50 then
    raise exception 'too many ticket categories' using errcode = 'P0001', hint = 'ticket_categories:max';
  end if;
  return new;
end;
$$;
revoke all on function app.ticket_categories_cap() from public, anon, authenticated, service_role;

create or replace trigger ticket_categories_cap before insert on public.ticket_categories
  for each row execute function app.ticket_categories_cap();

-- the defaults, mirrored by DEFAULT_TICKET_CATEGORIES in src/features/tickets/model.ts (unit test)
create or replace function app.seed_ticket_categories(p_org uuid) returns void
language plpgsql security definer
set search_path = ''
as $$
begin
  insert into public.ticket_categories (organization_id, name, position)
  select p_org, d.name, d.pos
    from (values ('שאלה כללית', 0),
                 ('תקלה', 1),
                 ('חיוב ותשלום', 2),
                 ('בקשה לשינוי', 3)) as d(name, pos)
   where not exists (select 1 from public.ticket_categories t where t.organization_id = p_org)
   order by d.pos;
end;
$$;
revoke all on function app.seed_ticket_categories(uuid) from public, anon, authenticated, service_role;

create or replace function app.organizations_seed_ticket_categories() returns trigger
language plpgsql security definer
set search_path = ''
as $$
begin
  perform app.seed_ticket_categories(new.id);
  return null;
end;
$$;
revoke all on function app.organizations_seed_ticket_categories() from public, anon, authenticated, service_role;

create or replace trigger organizations_seed_ticket_categories after insert on public.organizations
  for each row execute function app.organizations_seed_ticket_categories();

-- ----------------------------------------------------------------------------
-- Tickets
-- ----------------------------------------------------------------------------
create table if not exists public.tickets (
  id                uuid primary key default gen_random_uuid(),
  organization_id   uuid not null references public.organizations (id) on delete cascade,
  -- the business's running number, given by the server (app.tickets_check)
  number            bigint not null,
  subject           text not null check (char_length(btrim(subject)) between 1 and 200),
  description       text check (description is null or char_length(description) <= 10000),
  contact_id        uuid,
  company_id        uuid,
  -- how the customer reached the business (a person's choice; TKT-02 part one opens tickets by hand only)
  channel           text not null default 'phone' check (channel in ('phone', 'email', 'whatsapp', 'in_person', 'web', 'other')),
  -- who opened the ticket: a person (server only; a form, email or WhatsApp path adds its own value later)
  opened_via        text not null default 'manual' check (opened_via in ('manual')),
  category_id       uuid,
  priority          text not null default 'normal' check (priority in ('low', 'normal', 'high', 'urgent')),
  status            text not null default 'new' check (status in ('new', 'open', 'waiting', 'resolved', 'closed')),
  owner_id          uuid,
  team_id           uuid,
  -- server only: the first time the ticket left 'new', the time it was last resolved and last closed
  first_response_at timestamptz,
  resolved_at       timestamptz,
  closed_at         timestamptz,
  created_by        uuid references auth.users (id) on delete set null,
  updated_by        uuid references auth.users (id) on delete set null,
  created_at        timestamptz not null default now(),
  updated_at        timestamptz not null default now(),
  unique (organization_id, id),
  unique (organization_id, number),
  constraint tickets_owner_fk foreign key (organization_id, owner_id) references public.memberships (organization_id, user_id),
  constraint tickets_team_fk foreign key (organization_id, team_id) references public.teams (organization_id, id) on delete set null (team_id),
  constraint tickets_contact_fk foreign key (organization_id, contact_id) references public.contacts (organization_id, id) on delete set null (contact_id),
  constraint tickets_company_fk foreign key (organization_id, company_id) references public.companies (organization_id, id) on delete set null (company_id),
  constraint tickets_category_fk foreign key (organization_id, category_id) references public.ticket_categories (organization_id, id) on delete set null (category_id)
);

create index if not exists tickets_owner_idx on public.tickets (organization_id, owner_id);
create index if not exists tickets_team_idx on public.tickets (organization_id, team_id);
create index if not exists tickets_contact_idx on public.tickets (organization_id, contact_id);
create index if not exists tickets_company_idx on public.tickets (organization_id, company_id);
create index if not exists tickets_category_idx on public.tickets (organization_id, category_id);
create index if not exists tickets_org_created_idx on public.tickets (organization_id, created_at desc);
create index if not exists tickets_open_idx on public.tickets (organization_id, status) where status in ('new', 'open', 'waiting');

alter table public.tickets enable row level security;

revoke all on public.tickets from anon, authenticated;
grant select, delete on public.tickets to authenticated;
grant insert (organization_id, subject, description, contact_id, company_id, channel, category_id, priority, status, owner_id, team_id)
  on public.tickets to authenticated;
grant update (subject, description, contact_id, company_id, channel, category_id, priority, status, owner_id, team_id)
  on public.tickets to authenticated;

-- Visibility follows the records' rule (owner / team / the business's record_visibility, as tasks): whoever reads the
-- ticket's owner and team reads it, and its creator does. Any writer may open a ticket and hand it to a colleague; whoever
-- may edit it (the owner, the team's managers, owners and admins, and its creator) changes it; deleting is for owners,
-- admins and the team's managers (app.can_delete_record).
do $$
begin
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'tickets' and policyname = 'tickets_select') then
    create policy tickets_select on public.tickets for select to authenticated
      using (app.can_read_record(organization_id, owner_id, team_id)
             or (created_by = (select auth.uid()) and app.is_member(organization_id)));
  end if;
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'tickets' and policyname = 'tickets_insert') then
    create policy tickets_insert on public.tickets for insert to authenticated
      with check (app.can_write(organization_id));
  end if;
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'tickets' and policyname = 'tickets_update') then
    create policy tickets_update on public.tickets for update to authenticated
      using (app.can_edit_record(organization_id, owner_id, team_id)
             or (created_by = (select auth.uid()) and app.can_write(organization_id)))
      with check (app.can_write(organization_id));
  end if;
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'tickets' and policyname = 'tickets_delete') then
    create policy tickets_delete on public.tickets for delete to authenticated
      using (app.can_delete_record(organization_id, owner_id, team_id));
  end if;
end;
$$;

-- The server's part of every write: the running number and the plan key on insert, a usable owner, an active category
-- for a person's pick, and the response / resolution stamps.
create or replace function app.tickets_check() returns trigger
language plpgsql security definer
set search_path = ''
as $$
declare
  v_role   public.membership_role;
  v_status text;
  v_active boolean;
begin
  if tg_op = 'INSERT' then
    -- an outsider gets RLS's plain refusal next and learns nothing about the plan or the numbers
    if auth.uid() is not null and not app.is_member(new.organization_id) then
      new.number := 0;
      return new;
    end if;
    if not app.org_has_feature(new.organization_id, 'tickets') then
      raise exception 'support tickets are not in this plan' using errcode = 'P0001', hint = 'feature:tickets';
    end if;
    perform pg_advisory_xact_lock(hashtextextended('tickets:' || new.organization_id::text, 0));
    select coalesce(max(t.number), 0) + 1 into new.number from public.tickets t where t.organization_id = new.organization_id;
    new.opened_via := 'manual';
    new.first_response_at := null;
    new.resolved_at := null;
    new.closed_at := null;
  else
    new.number := old.number;
    new.opened_via := old.opened_via;
    new.created_at := old.created_at;
  end if;

  -- the owner: an active member who is not a viewer
  if new.owner_id is not null and (tg_op = 'INSERT' or new.owner_id is distinct from old.owner_id) then
    select m.role, m.status::text into v_role, v_status
      from public.memberships m where m.organization_id = new.organization_id and m.user_id = new.owner_id;
    if v_role is null or v_role = 'viewer' or v_status <> 'active' then
      raise exception 'this person cannot own a ticket' using errcode = 'P0001', hint = 'ticket:owner';
    end if;
  end if;

  -- a person picks only an active category (a hidden one stays on the tickets that have it)
  if new.category_id is not null and auth.uid() is not null
     and (tg_op = 'INSERT' or new.category_id is distinct from old.category_id) then
    select c.is_active into v_active from public.ticket_categories c
     where c.organization_id = new.organization_id and c.id = new.category_id;
    if not coalesce(v_active, false) then
      raise exception 'this category is not on the list' using errcode = 'P0001', hint = 'ticket:category';
    end if;
  end if;

  -- first response: the first time the ticket leaves 'new' (never cleared)
  if new.status <> 'new' and (tg_op = 'INSERT' or old.first_response_at is null) then
    new.first_response_at := now();
  elsif tg_op = 'UPDATE' then
    new.first_response_at := old.first_response_at;
  end if;
  -- resolved: set when the ticket enters resolved or closed, cleared when it is opened again
  if new.status in ('resolved', 'closed') then
    if tg_op = 'INSERT' or old.status not in ('resolved', 'closed') then
      new.resolved_at := now();
    else
      new.resolved_at := old.resolved_at;
    end if;
  else
    new.resolved_at := null;
  end if;
  if new.status = 'closed' then
    if tg_op = 'INSERT' or old.status <> 'closed' then
      new.closed_at := now();
    else
      new.closed_at := old.closed_at;
    end if;
  else
    new.closed_at := null;
  end if;
  return new;
end;
$$;
revoke all on function app.tickets_check() from public, anon, authenticated, service_role;

create or replace trigger tickets_a_check before insert or update on public.tickets
  for each row execute function app.tickets_check();

-- A person links only a live contact or company they read (security invoker: the read runs under their own RLS; a
-- server write, the purge's set null and a merge pass).
create or replace function app.tickets_customer_check() returns trigger
language plpgsql security invoker
set search_path = ''
as $$
begin
  if current_user <> 'authenticated' then
    return new;
  end if;
  if new.contact_id is not null and (tg_op = 'INSERT' or new.contact_id is distinct from old.contact_id)
     and not exists (select 1 from public.contacts c
                      where c.organization_id = new.organization_id and c.id = new.contact_id and c.deleted_at is null) then
    raise exception 'this contact cannot be linked' using errcode = 'P0001', hint = 'ticket:customer';
  end if;
  if new.company_id is not null and (tg_op = 'INSERT' or new.company_id is distinct from old.company_id)
     and not exists (select 1 from public.companies c
                      where c.organization_id = new.organization_id and c.id = new.company_id and c.deleted_at is null) then
    raise exception 'this company cannot be linked' using errcode = 'P0001', hint = 'ticket:customer';
  end if;
  return new;
end;
$$;
revoke all on function app.tickets_customer_check() from public, anon, service_role;
grant execute on function app.tickets_customer_check() to authenticated;

create or replace trigger tickets_customer_check before insert or update of contact_id, company_id on public.tickets
  for each row execute function app.tickets_customer_check();

create or replace trigger tickets_default_owner before insert on public.tickets
  for each row execute function app.default_owner();
create or replace trigger tickets_touch before insert or update on public.tickets
  for each row execute function app.touch_row();
create or replace trigger tickets_audit after insert or update or delete on public.tickets
  for each row execute function app.audit_row();

-- The new owner hears of a ticket given to them by someone else (kind 'ticket', mutable)
create or replace function app.tickets_notify_owner() returns trigger
language plpgsql security definer
set search_path = ''
as $$
begin
  if new.owner_id is null or new.owner_id is not distinct from auth.uid() then
    return null;
  end if;
  if tg_op = 'UPDATE' and new.owner_id is not distinct from old.owner_id then
    return null;
  end if;
  insert into public.notifications (organization_id, user_id, type, title, body, entity_type, entity_id)
  values (new.organization_id, new.owner_id, 'ticket', 'הועברה אליך פנייה',
          left('#' || new.number || ' · ' || new.subject, 500), 'ticket', new.id);
  return null;
end;
$$;
revoke all on function app.tickets_notify_owner() from public, anon, authenticated, service_role;

create or replace trigger tickets_notify_owner after insert or update of owner_id on public.tickets
  for each row execute function app.tickets_notify_owner();

-- ----------------------------------------------------------------------------
-- A merge keeps the duplicate's tickets (from the `merged` timeline entry, as app.merge_customer_holds): they move to the
-- kept contact or company before the duplicate is deleted.
-- ----------------------------------------------------------------------------
create or replace function app.merge_tickets() returns trigger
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
    update public.tickets t set contact_id = new.contact_id
     where t.organization_id = new.organization_id and t.contact_id = v_merged;
  elsif new.company_id is not null and v_merged <> new.company_id then
    update public.tickets t set company_id = new.company_id
     where t.organization_id = new.organization_id and t.company_id = v_merged;
  end if;
  return null;
end;
$$;
revoke all on function app.merge_tickets() from public, anon, authenticated, service_role;

create or replace trigger activities_merge_tickets after insert on public.activities
  for each row
  when (new.type = 'system' and (new.contact_id is not null or new.company_id is not null) and new.metadata ? 'merged_id')
  execute function app.merge_tickets();

-- ----------------------------------------------------------------------------
-- The notification kind 'ticket' (mutable): 021593's lists plus 'ticket', NOT VALID here and validated in the next file
-- ----------------------------------------------------------------------------
alter table public.notifications
  drop constraint if exists notifications_kinds,
  add constraint notifications_kinds check (type in (
    'system', 'assigned', 'task_reminder', 'inquiry', 'automation',
    'lead_new', 'mention', 'follow', 'meeting_scheduled', 'meeting_reminder', 'meeting_cancelled',
    'automation_failed', 'quote', 'quote_viewed', 'payment', 'response_overdue', 'punch_card', 'signature_reminder',
    'library_viewed', 'approval', 'record_shared', 'conversation_assigned', 'email_reply', 'ticket')) not valid;

alter table public.notification_settings
  drop constraint if exists notification_settings_kinds,
  add constraint notification_settings_kinds check (
    muted <@ array['assigned', 'task_reminder', 'inquiry', 'automation',
                   'lead_new', 'mention', 'follow', 'meeting_scheduled', 'meeting_reminder', 'meeting_cancelled',
                   'automation_failed', 'quote', 'quote_viewed', 'payment', 'response_overdue', 'punch_card', 'signature_reminder',
                   'library_viewed', 'approval', 'record_shared', 'conversation_assigned', 'email_reply', 'ticket']
    and no_push <@ array['assigned', 'task_reminder', 'inquiry', 'automation',
                         'lead_new', 'mention', 'follow', 'meeting_scheduled', 'meeting_reminder', 'meeting_cancelled',
                         'automation_failed', 'quote', 'quote_viewed', 'payment', 'response_overdue', 'punch_card', 'signature_reminder',
                         'library_viewed', 'approval', 'record_shared', 'conversation_assigned', 'email_reply', 'ticket']) not valid;

-- ----------------------------------------------------------------------------
-- app.sample_untouched: 021680's body (the latest) plus the TKT-01 lines (contact, company)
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

-- ----------------------------------------------------------------------------
-- app.import_record_worked: 021670's body (the latest) plus the TKT-01 lines (contact, company)
-- ----------------------------------------------------------------------------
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

-- existing businesses whose list is empty: once (managed lists rule)
select app.seed_ticket_categories(o.id) from public.organizations o;

notify pgrst, 'reload schema';
