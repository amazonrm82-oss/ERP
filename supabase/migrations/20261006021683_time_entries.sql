-- =============================================================================
-- PRJ-04: time entries (user, project or task, date, duration, description, billable) and a stopwatch
-- =============================================================================
-- Owner (906) ב: hours, no usage-based billing (PRJ-05 billable hours to a document is not built here). Owner (902) ב: a
-- new plan key `time_tracking`, off in every plan and in app.plan_key_defaults until the owner assigns it (its own key:
-- hours can be sold apart from projects, a task needs no project). Mirrored by PLAN_VALUES / PLAN_KEY_FALLBACK; added to
-- public.plans_public's closed list (test 344's pin).
--
-- * public.time_entries: one entry of one person (`user_id`, composite FK to memberships, on delete set null of the column,
--   so a removed member's hours stay, unnamed) on a project and/or a task (composite FKs, on delete cascade: hours belong
--   to their work; a task's own entry also names the task's project, filled by the server), a date, minutes 1..1440, a
--   description (<= 500) and a billable mark. A running stopwatch is an entry with `running_since` and no minutes (one
--   running entry per person and business); public.time_entry_stop (invoker) ends it with the minutes the database counts.
--   `running_since` is always the server's now() when a person starts one, and a person can only clear it.
-- * Rights (lead's choice, recorded in DECISIONS.md): a person reads and writes their own entries; owners and admins every
--   entry of the business; a manager (role) the entries of people in a team they manage (app.manages_team, its sub-teams);
--   writes need app.can_write. app.time_entry_access (definer) is that rule. A person's write needs the key
--   (feature:time_tracking), names an active non-viewer member (hint time_entry:user), and links only a project and a task
--   the writer reads (invoker trigger, hint time_entry:link). Audited.
-- No statement deletes; every statement is safe to run twice.

-- ----------------------------------------------------------------------------
-- The plan key: off everywhere until the owner assigns it (902 ב)
-- ----------------------------------------------------------------------------
with delta as (
  select e.key, e.value as v
    from jsonb_each($delta$
{
  "personal": { "limits": {}, "features": { "time_tracking": false } },
  "basic": { "limits": {}, "features": { "time_tracking": false } },
  "pro": { "limits": {}, "features": { "time_tracking": false } },
  "business": { "limits": {}, "features": { "time_tracking": false } }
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
   set features = jsonb_build_object('time_tracking', false) || coalesce(p.features, '{}'::jsonb)
 where not (coalesce(p.features, '{}'::jsonb) ? 'time_tracking');

-- app.plan_key_defaults: 021679's body plus "time_tracking": false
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
    "time_tracking": false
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

-- public.plans_public: 021679's body plus 'time_tracking' in the closed landing list after 'projects'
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
              'lead_distribution', 'meta_leads', 'email_inbound', 'email_tracking', 'meeting_reminders', 'signatures', 'sms', 'review_requests', 'hebrew_dates', 'nps_surveys', 'referral_links', 'orders', 'projects', 'time_tracking', 'webhook_intake', 'api_access',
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
-- Who may see and write an entry of a person
-- ----------------------------------------------------------------------------
create or replace function app.time_entry_access(p_org uuid, p_user uuid) returns boolean
language plpgsql stable security definer
set search_path = ''
as $$
declare
  v_role public.membership_role := app.role_in(p_org);
begin
  if v_role is null then
    return false;
  end if;
  if v_role in ('owner', 'admin') then
    return true;
  end if;
  if p_user is not null and p_user = auth.uid() then
    return true;
  end if;
  if v_role = 'manager' and p_user is not null then
    return exists (select 1 from public.team_members tm
                    join public.teams t on t.id = tm.team_id and t.organization_id = p_org
                   where tm.user_id = p_user and app.manages_team(tm.team_id));
  end if;
  return false;
end;
$$;
revoke all on function app.time_entry_access(uuid, uuid) from public, anon;
grant execute on function app.time_entry_access(uuid, uuid) to authenticated;

-- ----------------------------------------------------------------------------
-- Entries
-- ----------------------------------------------------------------------------
create table if not exists public.time_entries (
  id              uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations (id) on delete cascade,
  user_id         uuid,
  project_id      uuid,
  task_id         uuid,
  entry_date      date not null default current_date,
  minutes         integer check (minutes is null or minutes between 1 and 1440),
  running_since   timestamptz,
  description     text check (description is null or (char_length(description) between 1 and 500)),
  billable        boolean not null default false,
  created_by      uuid references auth.users (id) on delete set null,
  updated_by      uuid references auth.users (id) on delete set null,
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now(),
  unique (organization_id, id),
  constraint time_entries_subject check (project_id is not null or task_id is not null),
  constraint time_entries_running_shape check ((running_since is null) = (minutes is not null)),
  constraint time_entries_user_fkey foreign key (organization_id, user_id)
    references public.memberships (organization_id, user_id) on delete set null (user_id),
  constraint time_entries_project_fkey foreign key (organization_id, project_id)
    references public.projects (organization_id, id) on delete cascade,
  constraint time_entries_task_fkey foreign key (organization_id, task_id)
    references public.tasks (organization_id, id) on delete cascade
);
create index if not exists time_entries_user_idx on public.time_entries (organization_id, user_id, entry_date desc);
create index if not exists time_entries_project_idx on public.time_entries (organization_id, project_id);
create index if not exists time_entries_task_idx on public.time_entries (organization_id, task_id);
create unique index if not exists time_entries_one_running on public.time_entries (organization_id, user_id) where running_since is not null;

comment on table public.time_entries is 'PRJ-04: hours of a person on a project or task; a running entry is a stopwatch';

alter table public.time_entries enable row level security;
revoke all on public.time_entries from anon, authenticated;
grant select, delete on public.time_entries to authenticated;
grant insert (organization_id, user_id, project_id, task_id, entry_date, minutes, running_since, description, billable)
  on public.time_entries to authenticated;
grant update (project_id, task_id, entry_date, minutes, running_since, description, billable) on public.time_entries to authenticated;

do $$
begin
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'time_entries' and policyname = 'time_entries_select') then
    create policy time_entries_select on public.time_entries for select to authenticated
      using (app.time_entry_access(organization_id, user_id));
  end if;
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'time_entries' and policyname = 'time_entries_insert') then
    create policy time_entries_insert on public.time_entries for insert to authenticated
      with check (user_id is not null and app.can_write(organization_id) and app.time_entry_access(organization_id, user_id));
  end if;
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'time_entries' and policyname = 'time_entries_update') then
    create policy time_entries_update on public.time_entries for update to authenticated
      using (app.can_write(organization_id) and app.time_entry_access(organization_id, user_id))
      with check (app.can_write(organization_id) and app.time_entry_access(organization_id, user_id));
  end if;
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'time_entries' and policyname = 'time_entries_delete') then
    create policy time_entries_delete on public.time_entries for delete to authenticated
      using (app.can_write(organization_id) and app.time_entry_access(organization_id, user_id));
  end if;
end;
$$;

create or replace trigger time_entries_touch before update on public.time_entries
  for each row execute function app.touch_row();
create or replace trigger time_entries_audit after insert or update or delete on public.time_entries
  for each row execute function app.audit_row();

-- The key, the person, the stopwatch's clock and the task's project (definer)
create or replace function app.time_entries_guard() returns trigger
language plpgsql security definer
set search_path = ''
as $$
declare
  v_zone text;
begin
  if auth.uid() is not null and not app.is_member(new.organization_id) then
    return new;
  end if;
  if auth.uid() is not null then
    if not coalesce(app.org_has_feature(new.organization_id, 'time_tracking'), false) then
      raise exception 'time tracking is not in the plan' using errcode = 'P0001', hint = 'feature:time_tracking';
    end if;
    if tg_op = 'INSERT' and not exists (select 1 from public.memberships m
                                         where m.organization_id = new.organization_id and m.user_id = new.user_id
                                           and m.status = 'active' and m.role <> 'viewer') then
      raise exception 'the person is not an active member' using errcode = 'P0001', hint = 'time_entry:user';
    end if;
    -- a person starts a stopwatch only now, and only stops one
    if tg_op = 'INSERT' then
      if new.running_since is not null then
        new.running_since := now();
        new.minutes := null;
        select o.timezone into v_zone from public.organizations o where o.id = new.organization_id;
        new.entry_date := (now() at time zone coalesce(v_zone, 'Asia/Jerusalem'))::date;
      end if;
    elsif new.running_since is not null and new.running_since is distinct from old.running_since then
      raise exception 'a stopwatch cannot be moved' using errcode = 'P0001', hint = 'time_entry:running';
    end if;
  end if;
  -- an entry of a project task names the task's project
  if new.task_id is not null and (tg_op = 'INSERT' or new.task_id is distinct from old.task_id) then
    select coalesce(new.project_id, t.project_id) into new.project_id
      from public.tasks t where t.organization_id = new.organization_id and t.id = new.task_id;
  end if;
  return new;
end;
$$;
revoke all on function app.time_entries_guard() from public, anon, authenticated, service_role;
create or replace trigger time_entries_guard before insert or update on public.time_entries
  for each row execute function app.time_entries_guard();

-- A person links only a project and a task they read (invoker; runs after the guard by name)
create or replace function app.time_entries_links_check() returns trigger
language plpgsql
set search_path = ''
as $$
begin
  -- a server write, or an outsider (RLS answers the outsider with its plain 42501)
  if current_user <> 'authenticated' or not app.is_member(new.organization_id) then
    return new;
  end if;
  if new.project_id is not null and (tg_op = 'INSERT' or new.project_id is distinct from old.project_id)
     and not exists (select 1 from public.projects p where p.organization_id = new.organization_id and p.id = new.project_id) then
    raise exception 'the project cannot be linked' using errcode = 'P0001', hint = 'time_entry:link';
  end if;
  if new.task_id is not null and (tg_op = 'INSERT' or new.task_id is distinct from old.task_id)
     and not exists (select 1 from public.tasks t where t.organization_id = new.organization_id and t.id = new.task_id and t.deleted_at is null) then
    raise exception 'the task cannot be linked' using errcode = 'P0001', hint = 'time_entry:link';
  end if;
  return new;
end;
$$;
revoke all on function app.time_entries_links_check() from public, anon;
grant execute on function app.time_entries_links_check() to authenticated;
create or replace trigger time_entries_zz_links_check before insert or update of project_id, task_id on public.time_entries
  for each row execute function app.time_entries_links_check();

-- Stopping the stopwatch: the database counts the minutes (invoker: RLS decides)
create or replace function public.time_entry_stop(p_org uuid, p_id uuid) returns integer
language plpgsql
set search_path = ''
as $$
declare
  v_minutes integer;
begin
  update public.time_entries e
     set minutes = least(1440, greatest(1, ceil(extract(epoch from (now() - e.running_since)) / 60)::integer)),
         running_since = null
   where e.organization_id = p_org and e.id = p_id and e.running_since is not null
  returning e.minutes into v_minutes;
  return v_minutes;
end;
$$;
revoke all on function public.time_entry_stop(uuid, uuid) from public, anon;
grant execute on function public.time_entry_stop(uuid, uuid) to authenticated;

notify pgrst, 'reload schema';
