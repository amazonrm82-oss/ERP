-- =============================================================================
-- PRJ-01: projects made from a won deal, by hand or automatically, from a template
-- =============================================================================
-- Wave 5. Owner, 26 December 2026, answer (906) ב: projects and hours, no usage-based billing. Answer (902) ב: every new
-- capability gets its own plan key, OFF in every plan and in app.plan_key_defaults until the owner assigns it. New key
-- `projects` (flag). Mirrored by PLAN_VALUES / PLAN_KEY_FALLBACK in src/lib/plan-keys.ts (unit test plan-keys reads this
-- file) and added to public.plans_public's closed list (a built capability of PLAN_CAPABILITIES; test 344's pin).
--
-- * org_modules.projects_enabled (default false): the business's module switch, as orders. Switching it on needs the key
--   (trigger org_modules_projects_check, hint feature:projects); off only hides screens.
-- * public.project_stages: the board's columns, one business-wide managed list (name, position, kind open|done, palette
--   colour). Seeded with four defaults for every new business and once for existing ones (managed-lists rule). Members
--   read; owners and admins of a writable business write; at most 30; a stage a project uses cannot be removed (hint
--   project_stage:in_use); audited.
-- * public.project_templates: a managed list (owners/admins): name, start stage, the project's due date in days from its
--   start, and the task list (jsonb, up to 50 items {title, days 0..365, owner project|deal|<member id>, type
--   todo|call|meeting}; app.project_template_tasks_ok). `auto_on_won` + optional `auto_pipeline_id`: a deal that becomes
--   won makes a project from it. A person's insert, change or switch-on needs the key; switching one off and removing one
--   never do. One DRAFT default template seeded the same way. At most 50; audited.
-- * public.projects: name, deal / contact / company (composite FKs set null of the column), stage (no delete action),
--   template (set null), owner and team (the deals' shape), start and due dates, description, server-only completed_at
--   (set while the stage is of kind done) and template_applied_at. Rights mirror deals: read app.can_read_record, insert
--   and update app.can_edit_record, delete app.can_delete_record (no recycle bin: a project holds no customer data of its
--   own). A person's write needs the key (feature:projects) and links only records the person reads (invoker trigger,
--   hint project:link); the owner defaults to the writer (app.default_owner). Audited.
-- * public.tasks.project_id: composite FK set null of the column (not valid here, validated in the next validate file);
--   a person links a task only to a project they read (invoker trigger tasks_project_check, hint task:project).
-- * public.project_create (invoker: RLS decides the insert) takes a won deal the caller reads (hint project:deal_not_won),
--   copies its name, contact, company, owner and team, and applies a template through app.project_apply_template
--   (definer, granted to authenticated for this wrapper only; it checks again that the caller may edit the project and
--   that no template was applied yet). The template's tasks are written as the server (JWT claims put aside): owner by
--   its rule (an active non-viewer member, else the project's owner), due at 09:00 in the business zone on the start
--   date plus its days, moved to the next working day (app.add_business_days).
-- * Automatic: trigger deals_zz_project_auto (after insert or update: status is set by a BEFORE trigger, so a column list
--   would miss it; returns at once unless the deal just became won) makes one project as the server while the
--   business holds the key, switched the module on, has an active auto template (its pipeline first, else one without a
--   pipeline) and the deal has no project yet. Its own exception block: a failure only warns (40P01/40001/55P03 raised),
--   so a deal's win never fails because of it.
-- Merge (app.merge_move_links, shared ground) does not move projects yet: a merged duplicate contact or company leaves its
-- projects without that link (follow-up). No statement deletes; every statement is safe to run twice.

-- ----------------------------------------------------------------------------
-- The plan key: off everywhere until the owner assigns it (902 ב)
-- ----------------------------------------------------------------------------
with delta as (
  select e.key, e.value as v
    from jsonb_each($delta$
{
  "personal": { "limits": {}, "features": { "projects": false } },
  "basic": { "limits": {}, "features": { "projects": false } },
  "pro": { "limits": {}, "features": { "projects": false } },
  "business": { "limits": {}, "features": { "projects": false } }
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
   set features = jsonb_build_object('projects', false) || coalesce(p.features, '{}'::jsonb)
 where not (coalesce(p.features, '{}'::jsonb) ? 'projects');

-- app.plan_key_defaults: 021675's body (the base's latest) plus "projects": false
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
    "projects": false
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

-- public.plans_public: 021675's body (the base's latest) plus 'projects' in the closed landing list after 'orders'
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
              'lead_distribution', 'meta_leads', 'email_inbound', 'email_tracking', 'meeting_reminders', 'signatures', 'sms', 'review_requests', 'hebrew_dates', 'nps_surveys', 'referral_links', 'orders', 'projects', 'webhook_intake', 'api_access',
              'custom_reports', 'dashboards',
              'goals_per_rep', 'custom_roles', 'record_sharing', 'accountant_access', 'expenses', 'commissions', 'granular_permissions', 'validation_rules', 'computed_fields', 'approvals', 'branches', 'automation_flows', 'view_seats', 'remove_built_with'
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
-- The module switch (off by default, as orders)
-- ----------------------------------------------------------------------------
alter table public.org_modules add column if not exists projects_enabled boolean not null default false;
grant insert (projects_enabled) on public.org_modules to authenticated;
grant update (projects_enabled) on public.org_modules to authenticated;

create or replace function app.org_modules_projects_check() returns trigger
language plpgsql security definer
set search_path = ''
as $$
begin
  if auth.uid() is not null and not app.is_admin(new.organization_id) then
    return new;
  end if;
  if new.projects_enabled and (tg_op = 'INSERT' or not old.projects_enabled)
     and not app.org_has_feature(new.organization_id, 'projects') then
    raise exception 'projects are not in this plan' using errcode = 'P0001', hint = 'feature:projects';
  end if;
  return new;
end;
$$;
revoke all on function app.org_modules_projects_check() from public, anon, authenticated, service_role;

create or replace trigger org_modules_projects_check before insert or update on public.org_modules
  for each row execute function app.org_modules_projects_check();

-- ----------------------------------------------------------------------------
-- Stages (the board's columns)
-- ----------------------------------------------------------------------------
create table if not exists public.project_stages (
  id              uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations (id) on delete cascade,
  name            text not null check (char_length(name) between 1 and 60 and name = btrim(name) and name !~ '[[:cntrl:]]'),
  position        integer not null default 0,
  kind            text not null default 'open' check (kind in ('open', 'done')),
  color           text check (color is null or color in ('accent', 'success', 'warning', 'danger', 'neutral')),
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now(),
  unique (organization_id, id)
);
create unique index if not exists project_stages_name_key on public.project_stages (organization_id, lower(name));
create index if not exists project_stages_org_idx on public.project_stages (organization_id, position);

comment on table public.project_stages is 'PRJ-01: the stages of projects (board columns); a managed list of owners and admins';

alter table public.project_stages enable row level security;
revoke all on public.project_stages from anon, authenticated;
grant select, delete on public.project_stages to authenticated;
grant insert (organization_id, name, position, kind, color) on public.project_stages to authenticated;
grant update (name, position, kind, color) on public.project_stages to authenticated;

do $$
begin
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'project_stages' and policyname = 'project_stages_select') then
    create policy project_stages_select on public.project_stages for select to authenticated
      using (app.is_member(organization_id));
  end if;
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'project_stages' and policyname = 'project_stages_insert') then
    create policy project_stages_insert on public.project_stages for insert to authenticated
      with check (app.is_admin(organization_id) and app.org_writable(organization_id));
  end if;
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'project_stages' and policyname = 'project_stages_update') then
    create policy project_stages_update on public.project_stages for update to authenticated
      using (app.is_admin(organization_id) and app.org_writable(organization_id))
      with check (app.is_admin(organization_id) and app.org_writable(organization_id));
  end if;
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'project_stages' and policyname = 'project_stages_delete') then
    create policy project_stages_delete on public.project_stages for delete to authenticated
      using (app.is_admin(organization_id) and app.org_writable(organization_id));
  end if;
end;
$$;

create or replace trigger project_stages_touch before update on public.project_stages
  for each row execute function app.touch_row();
create or replace trigger project_stages_audit after insert or update or delete on public.project_stages
  for each row execute function app.audit_row();

create or replace function app.project_stages_guard() returns trigger
language plpgsql security definer
set search_path = ''
as $$
begin
  if tg_op = 'DELETE' then
    -- a stage a project stands in cannot go (the projects' FK has no delete action; a clear message first)
    if auth.uid() is not null and app.is_admin(old.organization_id) and app.org_exists(old.organization_id)
       and exists (select 1 from public.projects p where p.organization_id = old.organization_id and p.stage_id = old.id) then
      raise exception 'the stage is in use' using errcode = 'P0001', hint = 'project_stage:in_use';
    end if;
    return old;
  end if;
  if auth.uid() is not null and not app.is_admin(new.organization_id) then
    return new;
  end if;
  if tg_op = 'INSERT' then
    perform pg_advisory_xact_lock(hashtextextended('project_stages:' || new.organization_id::text, 0));
    if (select count(*) from public.project_stages s where s.organization_id = new.organization_id) >= 30 then
      raise exception 'too many project stages' using errcode = 'P0001', hint = 'project_stages:max';
    end if;
  end if;
  return new;
end;
$$;
revoke all on function app.project_stages_guard() from public, anon, authenticated;

-- ----------------------------------------------------------------------------
-- Templates
-- ----------------------------------------------------------------------------
-- The task list's shape (pure): up to 50 items {title 1..200, days 0..365, owner project|deal|<uuid>, type}.
create or replace function app.project_template_tasks_ok(p_tasks jsonb) returns boolean
language plpgsql immutable
set search_path = ''
as $$
declare
  v_item jsonb;
begin
  if p_tasks is null or jsonb_typeof(p_tasks) <> 'array' or jsonb_array_length(p_tasks) > 50 then
    return false;
  end if;
  for v_item in select value from jsonb_array_elements(p_tasks) loop
    if jsonb_typeof(v_item) <> 'object'
       or exists (select 1 from jsonb_object_keys(v_item) k where k not in ('title', 'days', 'owner', 'type'))
       or jsonb_typeof(v_item -> 'title') is distinct from 'string'
       or char_length(v_item ->> 'title') not between 1 and 200
       or (v_item ->> 'title') <> btrim(v_item ->> 'title')
       or (v_item ->> 'title') ~ '[[:cntrl:]]'
       or jsonb_typeof(v_item -> 'days') is distinct from 'number'
       or (v_item ->> 'days') !~ '^[0-9]{1,3}$'
       or (v_item ->> 'days')::integer > 365
       or jsonb_typeof(v_item -> 'owner') is distinct from 'string'
       or not ((v_item ->> 'owner') in ('project', 'deal')
               or (v_item ->> 'owner') ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$')
       or jsonb_typeof(v_item -> 'type') is distinct from 'string'
       or (v_item ->> 'type') not in ('todo', 'call', 'meeting') then
      return false;
    end if;
  end loop;
  return true;
end;
$$;
revoke all on function app.project_template_tasks_ok(jsonb) from public, anon;
grant execute on function app.project_template_tasks_ok(jsonb) to authenticated;

create table if not exists public.project_templates (
  id               uuid primary key default gen_random_uuid(),
  organization_id  uuid not null references public.organizations (id) on delete cascade,
  name             text not null check (char_length(name) between 1 and 80 and name = btrim(name) and name !~ '[[:cntrl:]]'),
  description      text check (description is null or char_length(description) between 1 and 1000),
  stage_id         uuid,
  due_days         integer check (due_days is null or due_days between 0 and 730),
  tasks            jsonb not null default '[]'::jsonb check (app.project_template_tasks_ok(tasks)),
  auto_on_won      boolean not null default false,
  auto_pipeline_id uuid,
  is_active        boolean not null default true,
  created_at       timestamptz not null default now(),
  updated_at       timestamptz not null default now(),
  unique (organization_id, id),
  constraint project_templates_stage_fkey foreign key (organization_id, stage_id)
    references public.project_stages (organization_id, id) on delete set null (stage_id),
  constraint project_templates_pipeline_fkey foreign key (organization_id, auto_pipeline_id)
    references public.pipelines (organization_id, id) on delete set null (auto_pipeline_id)
);
create unique index if not exists project_templates_name_key on public.project_templates (organization_id, lower(name));
create index if not exists project_templates_stage_idx on public.project_templates (organization_id, stage_id);
create index if not exists project_templates_pipeline_idx on public.project_templates (organization_id, auto_pipeline_id);

comment on table public.project_templates is 'PRJ-01: project templates (start stage, due days, tasks with relative days and owners); owners and admins';

alter table public.project_templates enable row level security;
revoke all on public.project_templates from anon, authenticated;
grant select, delete on public.project_templates to authenticated;
grant insert (organization_id, name, description, stage_id, due_days, tasks, auto_on_won, auto_pipeline_id, is_active) on public.project_templates to authenticated;
grant update (name, description, stage_id, due_days, tasks, auto_on_won, auto_pipeline_id, is_active) on public.project_templates to authenticated;

do $$
begin
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'project_templates' and policyname = 'project_templates_select') then
    create policy project_templates_select on public.project_templates for select to authenticated
      using (app.is_member(organization_id));
  end if;
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'project_templates' and policyname = 'project_templates_insert') then
    create policy project_templates_insert on public.project_templates for insert to authenticated
      with check (app.is_admin(organization_id) and app.org_writable(organization_id));
  end if;
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'project_templates' and policyname = 'project_templates_update') then
    create policy project_templates_update on public.project_templates for update to authenticated
      using (app.is_admin(organization_id) and app.org_writable(organization_id))
      with check (app.is_admin(organization_id) and app.org_writable(organization_id));
  end if;
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'project_templates' and policyname = 'project_templates_delete') then
    create policy project_templates_delete on public.project_templates for delete to authenticated
      using (app.is_admin(organization_id) and app.org_writable(organization_id));
  end if;
end;
$$;

create or replace trigger project_templates_touch before update on public.project_templates
  for each row execute function app.touch_row();
create or replace trigger project_templates_audit after insert or update or delete on public.project_templates
  for each row execute function app.audit_row();

create or replace function app.project_templates_guard() returns trigger
language plpgsql security definer
set search_path = ''
as $$
declare
  v_owner text;
begin
  if auth.uid() is not null and not app.is_admin(new.organization_id) then
    return new;
  end if;
  -- the key for adding, changing or switching on; switching one off (nothing else changed) never needs it
  if auth.uid() is not null and not coalesce(app.org_has_feature(new.organization_id, 'projects'), false)
     and not (tg_op = 'UPDATE' and old.is_active and not new.is_active
              and row(new.name, new.description, new.stage_id, new.due_days, new.tasks, new.auto_on_won, new.auto_pipeline_id)
                  is not distinct from row(old.name, old.description, old.stage_id, old.due_days, old.tasks, old.auto_on_won, old.auto_pipeline_id)) then
    raise exception 'projects are not in the plan' using errcode = 'P0001', hint = 'feature:projects';
  end if;
  -- a named task owner is an active non-viewer member when a person writes it (a later change keeps it; it falls back
  -- to the project's owner when the template is applied)
  if auth.uid() is not null and (tg_op = 'INSERT' or new.tasks is distinct from old.tasks) then
    for v_owner in select t ->> 'owner' from jsonb_array_elements(new.tasks) t where (t ->> 'owner') not in ('project', 'deal') loop
      if not exists (select 1 from public.memberships m
                      where m.organization_id = new.organization_id and m.user_id = v_owner::uuid
                        and m.status = 'active' and m.role <> 'viewer') then
        raise exception 'a task owner is not an active member' using errcode = 'P0001', hint = 'project_template:owner';
      end if;
    end loop;
  end if;
  if tg_op = 'INSERT' then
    perform pg_advisory_xact_lock(hashtextextended('project_templates:' || new.organization_id::text, 0));
    if (select count(*) from public.project_templates t where t.organization_id = new.organization_id) >= 50 then
      raise exception 'too many project templates' using errcode = 'P0001', hint = 'project_templates:max';
    end if;
  end if;
  return new;
end;
$$;
revoke all on function app.project_templates_guard() from public, anon, authenticated;
create or replace trigger project_templates_guard before insert or update on public.project_templates
  for each row execute function app.project_templates_guard();

-- ----------------------------------------------------------------------------
-- Projects
-- ----------------------------------------------------------------------------
create table if not exists public.projects (
  id                  uuid primary key default gen_random_uuid(),
  organization_id     uuid not null references public.organizations (id) on delete cascade,
  name                text not null check (char_length(name) between 1 and 200 and name = btrim(name) and name !~ '[[:cntrl:]]'),
  description         text check (description is null or char_length(description) between 1 and 5000),
  deal_id             uuid,
  contact_id          uuid,
  company_id          uuid,
  stage_id            uuid not null,
  template_id         uuid,
  owner_id            uuid,
  team_id             uuid,
  start_date          date not null default current_date,
  due_date            date,
  completed_at        timestamptz,
  template_applied_at timestamptz,
  created_by          uuid references auth.users (id) on delete set null,
  updated_by          uuid references auth.users (id) on delete set null,
  created_at          timestamptz not null default now(),
  updated_at          timestamptz not null default now(),
  unique (organization_id, id),
  constraint projects_due_after_start check (due_date is null or due_date >= start_date),
  constraint projects_deal_fkey foreign key (organization_id, deal_id)
    references public.deals (organization_id, id) on delete set null (deal_id),
  constraint projects_contact_fkey foreign key (organization_id, contact_id)
    references public.contacts (organization_id, id) on delete set null (contact_id),
  constraint projects_company_fkey foreign key (organization_id, company_id)
    references public.companies (organization_id, id) on delete set null (company_id),
  constraint projects_stage_fkey foreign key (organization_id, stage_id)
    references public.project_stages (organization_id, id),
  constraint projects_template_fkey foreign key (organization_id, template_id)
    references public.project_templates (organization_id, id) on delete set null (template_id),
  constraint projects_owner_fkey foreign key (organization_id, owner_id)
    references public.memberships (organization_id, user_id),
  constraint projects_team_fkey foreign key (organization_id, team_id)
    references public.teams (organization_id, id) on delete set null (team_id)
);
create index if not exists projects_deal_idx on public.projects (organization_id, deal_id);
create index if not exists projects_contact_idx on public.projects (organization_id, contact_id);
create index if not exists projects_company_idx on public.projects (organization_id, company_id);
create index if not exists projects_stage_idx on public.projects (organization_id, stage_id);
create index if not exists projects_template_idx on public.projects (organization_id, template_id);
create index if not exists projects_owner_idx on public.projects (organization_id, owner_id);
create index if not exists projects_team_idx on public.projects (organization_id, team_id);

comment on table public.projects is 'PRJ-01: a project (work after a won deal); rights follow deals (owner, team, role)';

alter table public.projects enable row level security;
revoke all on public.projects from anon, authenticated;
grant select, delete on public.projects to authenticated;
grant insert (organization_id, name, description, deal_id, contact_id, company_id, stage_id, template_id, owner_id, team_id, start_date, due_date)
  on public.projects to authenticated;
grant update (name, description, deal_id, contact_id, company_id, stage_id, owner_id, team_id, start_date, due_date)
  on public.projects to authenticated;

do $$
begin
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'projects' and policyname = 'projects_select') then
    create policy projects_select on public.projects for select to authenticated
      using (app.can_read_record(organization_id, owner_id, team_id));
  end if;
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'projects' and policyname = 'projects_insert') then
    create policy projects_insert on public.projects for insert to authenticated
      with check (app.can_edit_record(organization_id, owner_id, team_id));
  end if;
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'projects' and policyname = 'projects_update') then
    create policy projects_update on public.projects for update to authenticated
      using (app.can_edit_record(organization_id, owner_id, team_id))
      with check (app.can_edit_record(organization_id, owner_id, team_id));
  end if;
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'projects' and policyname = 'projects_delete') then
    create policy projects_delete on public.projects for delete to authenticated
      using (app.can_delete_record(organization_id, owner_id, team_id));
  end if;
end;
$$;

create or replace trigger projects_default_owner before insert on public.projects
  for each row execute function app.default_owner();
create or replace trigger projects_touch before update on public.projects
  for each row execute function app.touch_row();
create or replace trigger projects_audit after insert or update or delete on public.projects
  for each row execute function app.audit_row();

-- The key, the default stage and completed_at (definer: it reads the stage list whoever writes)
create or replace function app.projects_guard() returns trigger
language plpgsql security definer
set search_path = ''
as $$
declare
  v_kind text;
begin
  if auth.uid() is not null and not app.is_member(new.organization_id) then
    return new;
  end if;
  if auth.uid() is not null and not coalesce(app.org_has_feature(new.organization_id, 'projects'), false) then
    raise exception 'projects are not in the plan' using errcode = 'P0001', hint = 'feature:projects';
  end if;
  if new.stage_id is null then
    select s.id into new.stage_id from public.project_stages s
     where s.organization_id = new.organization_id and s.kind = 'open'
     order by s.position, s.created_at, s.id limit 1;
  end if;
  select s.kind into v_kind from public.project_stages s where s.organization_id = new.organization_id and s.id = new.stage_id;
  if v_kind = 'done' then
    if tg_op = 'INSERT' or old.completed_at is null then
      new.completed_at := now();
    else
      new.completed_at := old.completed_at;
    end if;
  else
    new.completed_at := null;
  end if;
  -- completed_at and template_applied_at have no client grant: only the server writes them
  return new;
end;
$$;
revoke all on function app.projects_guard() from public, anon, authenticated;
create or replace trigger projects_guard before insert or update on public.projects
  for each row execute function app.projects_guard();

-- A person links only records they read, not in the bin (invoker: RLS reads them)
create or replace function app.projects_links_check() returns trigger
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
    raise exception 'the deal cannot be linked' using errcode = 'P0001', hint = 'project:link';
  end if;
  if new.contact_id is not null and (tg_op = 'INSERT' or new.contact_id is distinct from old.contact_id)
     and not exists (select 1 from public.contacts c where c.organization_id = new.organization_id and c.id = new.contact_id and c.deleted_at is null) then
    raise exception 'the contact cannot be linked' using errcode = 'P0001', hint = 'project:link';
  end if;
  if new.company_id is not null and (tg_op = 'INSERT' or new.company_id is distinct from old.company_id)
     and not exists (select 1 from public.companies c where c.organization_id = new.organization_id and c.id = new.company_id and c.deleted_at is null) then
    raise exception 'the company cannot be linked' using errcode = 'P0001', hint = 'project:link';
  end if;
  return new;
end;
$$;
revoke all on function app.projects_links_check() from public, anon;
grant execute on function app.projects_links_check() to authenticated;
create or replace trigger projects_links_check before insert or update of deal_id, contact_id, company_id on public.projects
  for each row execute function app.projects_links_check();

-- ----------------------------------------------------------------------------
-- Tasks of a project
-- ----------------------------------------------------------------------------
alter table public.tasks add column if not exists project_id uuid;
do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'tasks_project_fkey' and conrelid = 'public.tasks'::regclass) then
    alter table public.tasks add constraint tasks_project_fkey foreign key (organization_id, project_id)
      references public.projects (organization_id, id) on delete set null (project_id) not valid;
  end if;
end;
$$;
create index if not exists tasks_project_idx on public.tasks (organization_id, project_id);
grant insert (project_id), update (project_id) on public.tasks to authenticated;

create or replace function app.tasks_project_check() returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if current_user = 'authenticated' and new.project_id is not null
     and (tg_op = 'INSERT' or new.project_id is distinct from old.project_id)
     and app.is_member(new.organization_id)
     and not exists (select 1 from public.projects p where p.organization_id = new.organization_id and p.id = new.project_id) then
    raise exception 'the project cannot be linked' using errcode = 'P0001', hint = 'task:project';
  end if;
  return new;
end;
$$;
revoke all on function app.tasks_project_check() from public, anon;
grant execute on function app.tasks_project_check() to authenticated;
create or replace trigger tasks_project_check before insert or update of project_id on public.tasks
  for each row execute function app.tasks_project_check();

-- ----------------------------------------------------------------------------
-- Applying a template (the server writes the tasks)
-- ----------------------------------------------------------------------------
create or replace function app.project_apply_template_core(p_org uuid, p_project uuid, p_template uuid) returns integer
language plpgsql security definer
set search_path = ''
as $$
declare
  v_project public.projects%rowtype;
  v_template public.project_templates%rowtype;
  v_deal_owner uuid;
  v_zone text;
  v_item jsonb;
  v_owner uuid;
  v_day date;
  v_claims text := current_setting('request.jwt.claims', true);
  v_count integer := 0;
begin
  select * into v_project from public.projects p where p.organization_id = p_org and p.id = p_project for update;
  if not found or v_project.template_applied_at is not null then
    return 0;
  end if;
  select * into v_template from public.project_templates t where t.organization_id = p_org and t.id = p_template and t.is_active;
  if not found then
    return 0;
  end if;
  select d.owner_id into v_deal_owner from public.deals d where d.organization_id = p_org and d.id = v_project.deal_id;
  select o.timezone into v_zone from public.organizations o where o.id = p_org;
  if v_claims is not null and v_claims <> '' then
    perform set_config('request.jwt.claims', '', true);
  end if;
  for v_item in select value from jsonb_array_elements(v_template.tasks) loop
    v_owner := case v_item ->> 'owner'
                 when 'project' then v_project.owner_id
                 when 'deal' then coalesce(v_deal_owner, v_project.owner_id)
                 else (v_item ->> 'owner')::uuid
               end;
    if v_owner is not null and not exists (select 1 from public.memberships m
                                            where m.organization_id = p_org and m.user_id = v_owner
                                              and m.status = 'active' and m.role <> 'viewer') then
      v_owner := v_project.owner_id;
      if v_owner is not null and not exists (select 1 from public.memberships m
                                              where m.organization_id = p_org and m.user_id = v_owner
                                                and m.status = 'active' and m.role <> 'viewer') then
        v_owner := null;
      end if;
    end if;
    v_day := app.add_business_days(p_org, v_project.start_date + (v_item ->> 'days')::integer, 0);
    insert into public.tasks (organization_id, title, task_type, due_at, owner_id, team_id, deal_id, contact_id, company_id, project_id)
    values (p_org, v_item ->> 'title', v_item ->> 'type',
            (v_day + time '09:00') at time zone coalesce(v_zone, 'Asia/Jerusalem'),
            v_owner, v_project.team_id, v_project.deal_id, v_project.contact_id, v_project.company_id, p_project);
    v_count := v_count + 1;
  end loop;
  update public.projects p
     set template_applied_at = now(),
         template_id = p_template,
         due_date = coalesce(p.due_date, case when v_template.due_days is not null then p.start_date + v_template.due_days end)
   where p.organization_id = p_org and p.id = p_project;
  if v_claims is not null and v_claims <> '' then
    perform set_config('request.jwt.claims', v_claims, true);
  end if;
  return v_count;
end;
$$;
revoke all on function app.project_apply_template_core(uuid, uuid, uuid) from public, anon, authenticated, service_role;

-- The wrapper's step: the caller may edit the project; once per project
create or replace function app.project_apply_template(p_org uuid, p_project uuid, p_template uuid) returns integer
language plpgsql security definer
set search_path = ''
as $$
declare
  v_owner uuid;
  v_team uuid;
  v_applied timestamptz;
begin
  select p.owner_id, p.team_id, p.template_applied_at into v_owner, v_team, v_applied
    from public.projects p where p.organization_id = p_org and p.id = p_project;
  if not found or not app.can_edit_record(p_org, v_owner, v_team) then
    raise exception 'not permitted' using errcode = '42501';
  end if;
  if not coalesce(app.org_has_feature(p_org, 'projects'), false) then
    raise exception 'projects are not in the plan' using errcode = 'P0001', hint = 'feature:projects';
  end if;
  if v_applied is not null then
    raise exception 'a template was applied already' using errcode = 'P0001', hint = 'project:template_applied';
  end if;
  return app.project_apply_template_core(p_org, p_project, p_template);
end;
$$;
revoke all on function app.project_apply_template(uuid, uuid, uuid) from public, anon, service_role;
grant execute on function app.project_apply_template(uuid, uuid, uuid) to authenticated;

-- Making a project by hand (invoker: the insert is the caller's own and RLS decides it)
create or replace function public.project_create(
  p_org uuid, p_name text default null, p_deal uuid default null, p_template uuid default null,
  p_owner uuid default null, p_start date default null
) returns uuid
language plpgsql
set search_path = ''
as $$
declare
  v_deal_name text;
  v_deal_status text;
  v_contact uuid;
  v_company uuid;
  v_team uuid;
  v_stage uuid;
  v_due_days integer;
  v_zone text;
  v_start date;
  v_id uuid;
begin
  if p_deal is not null then
    select d.name, d.status::text, d.contact_id, d.company_id, d.team_id into v_deal_name, v_deal_status, v_contact, v_company, v_team
      from public.deals d where d.organization_id = p_org and d.id = p_deal and d.deleted_at is null;
    if not found then
      raise exception 'the deal cannot be linked' using errcode = 'P0001', hint = 'project:link';
    end if;
    if v_deal_status <> 'won' then
      raise exception 'only a won deal makes a project' using errcode = 'P0001', hint = 'project:deal_not_won';
    end if;
  end if;
  if p_template is not null then
    select t.stage_id, t.due_days into v_stage, v_due_days
      from public.project_templates t where t.organization_id = p_org and t.id = p_template and t.is_active;
    if not found then
      raise exception 'the template is not available' using errcode = 'P0001', hint = 'project:template';
    end if;
  end if;
  select o.timezone into v_zone from public.organizations o where o.id = p_org;
  v_start := coalesce(p_start, (now() at time zone coalesce(v_zone, 'Asia/Jerusalem'))::date);
  insert into public.projects (organization_id, name, deal_id, contact_id, company_id, stage_id, template_id, owner_id, team_id, start_date, due_date)
  values (p_org,
          left(coalesce(nullif(btrim(p_name), ''), v_deal_name), 200),
          p_deal, v_contact, v_company, v_stage, p_template,
          coalesce(p_owner, auth.uid()),
          v_team, v_start,
          case when v_due_days is not null then v_start + v_due_days end)
  returning id into v_id;
  if p_template is not null then
    perform app.project_apply_template(p_org, v_id, p_template);
  end if;
  return v_id;
end;
$$;
revoke all on function public.project_create(uuid, text, uuid, uuid, uuid, date) from public, anon;
grant execute on function public.project_create(uuid, text, uuid, uuid, uuid, date) to authenticated;

-- ----------------------------------------------------------------------------
-- Automatic: a deal that becomes won
-- ----------------------------------------------------------------------------
create or replace function app.deals_project_auto() returns trigger
language plpgsql security definer
set search_path = ''
as $$
declare
  v_template record;
  v_zone text;
  v_start date;
  v_owner uuid;
  v_id uuid;
  v_claims text;
begin
  if new.status <> 'won' or (tg_op = 'UPDATE' and old.status = 'won') or new.deleted_at is not null then
    return null;
  end if;
  begin
    if not coalesce(app.org_has_feature(new.organization_id, 'projects'), false)
       or not exists (select 1 from public.org_modules m where m.organization_id = new.organization_id and m.projects_enabled)
       or exists (select 1 from public.projects p where p.organization_id = new.organization_id and p.deal_id = new.id) then
      return null;
    end if;
    select t.id, t.stage_id, t.due_days into v_template
      from public.project_templates t
     where t.organization_id = new.organization_id and t.is_active and t.auto_on_won
       and (t.auto_pipeline_id is null or t.auto_pipeline_id = new.pipeline_id)
     order by (t.auto_pipeline_id is null), t.created_at, t.id
     limit 1;
    if not found then
      return null;
    end if;
    select o.timezone into v_zone from public.organizations o where o.id = new.organization_id;
    v_start := (now() at time zone coalesce(v_zone, 'Asia/Jerusalem'))::date;
    v_owner := new.owner_id;
    if v_owner is not null and not exists (select 1 from public.memberships m
                                            where m.organization_id = new.organization_id and m.user_id = v_owner
                                              and m.status = 'active' and m.role <> 'viewer') then
      v_owner := null;
    end if;
    v_claims := current_setting('request.jwt.claims', true);
    if v_claims is not null and v_claims <> '' then
      perform set_config('request.jwt.claims', '', true);
    end if;
    insert into public.projects (organization_id, name, deal_id, contact_id, company_id, stage_id, template_id, owner_id, team_id, start_date, due_date)
    values (new.organization_id, left(new.name, 200), new.id, new.contact_id, new.company_id, v_template.stage_id, v_template.id,
            v_owner, new.team_id, v_start, case when v_template.due_days is not null then v_start + v_template.due_days end)
    returning id into v_id;
    perform app.project_apply_template_core(new.organization_id, v_id, v_template.id);
    if v_claims is not null and v_claims <> '' then
      perform set_config('request.jwt.claims', v_claims, true);
    end if;
  exception when others then
    if sqlstate in ('40P01', '40001', '55P03') then
      raise;
    end if;
    raise warning 'project auto-create failed for deal %: %', new.id, sqlstate;
  end;
  return null;
end;
$$;
revoke all on function app.deals_project_auto() from public, anon, authenticated, service_role;

create or replace trigger deals_zz_project_auto after insert or update on public.deals
  for each row execute function app.deals_project_auto();

-- ----------------------------------------------------------------------------
-- Defaults (managed lists): four stages and one DRAFT template
-- ----------------------------------------------------------------------------
create or replace function app.seed_project_lists(p_org uuid) returns void
language plpgsql security definer
set search_path = ''
as $$
declare
  v_stage uuid;
begin
  insert into public.project_stages (organization_id, name, position, kind, color)
  select p_org, d.name, (d.n - 1)::integer, d.kind, d.color
    from (values (1, 'לפני התחלה', 'open', 'neutral'), (2, 'בביצוע', 'open', 'accent'),
                 (3, 'ממתין ללקוח', 'open', 'warning'), (4, 'הושלם', 'done', 'success')) as d(n, name, kind, color)
   where not exists (select 1 from public.project_stages s where s.organization_id = p_org)
   order by d.n;
  if not exists (select 1 from public.project_templates t where t.organization_id = p_org) then
    select s.id into v_stage from public.project_stages s
     where s.organization_id = p_org and s.kind = 'open' order by s.position, s.id limit 1;
    insert into public.project_templates (organization_id, name, description, stage_id, due_days, tasks)
    values (p_org, 'פרויקט בסיסי', 'תבנית לדוגמה: שיחת פתיחה, תכנון ומסירה. אפשר לשנות או למחוק.', v_stage, 21,
            '[{"title": "שיחת פתיחה עם הלקוח", "days": 0, "owner": "project", "type": "call"},
              {"title": "תכנון העבודה", "days": 2, "owner": "project", "type": "todo"},
              {"title": "בדיקה ומסירה ללקוח", "days": 14, "owner": "project", "type": "todo"}]'::jsonb);
  end if;
end;
$$;
revoke all on function app.seed_project_lists(uuid) from public, anon, authenticated, service_role;

create or replace function app.organizations_seed_project_lists() returns trigger
language plpgsql security definer
set search_path = ''
as $$
begin
  perform app.seed_project_lists(new.id);
  return null;
end;
$$;
revoke all on function app.organizations_seed_project_lists() from public, anon, authenticated, service_role;

create or replace trigger organizations_seed_project_lists after insert on public.organizations
  for each row execute function app.organizations_seed_project_lists();

-- the stage guard reads projects, so it is attached once the table exists
create or replace trigger project_stages_guard before insert or update or delete on public.project_stages
  for each row execute function app.project_stages_guard();

-- existing businesses whose lists are still empty
do $$
declare
  v_org uuid;
begin
  for v_org in select o.id from public.organizations o
                where not exists (select 1 from public.project_stages s where s.organization_id = o.id) loop
    perform app.seed_project_lists(v_org);
  end loop;
end;
$$;

notify pgrst, 'reload schema';
