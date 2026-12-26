-- =============================================================================
-- CMS-01, CMS-02, CMS-03: commission plans, their basis, per-product rules, assignment to people and splits on a deal
-- =============================================================================
-- Owner (902) ב: a NEW plan key `commissions`, off in every plan and in app.plan_key_defaults() until the owner assigns it
-- (mirrored by PLAN_VALUES / PLAN_KEY_FALLBACK in src/lib/plan-keys.ts; unit test plan-keys reads this file) and listed by
-- public.plans_public after 'expenses' (a built capability of PLAN_CAPABILITIES; test 344's pin).
-- Owner (908) א: a rep sees only their own commissions, a team manager the team's, owners and admins all.
--
-- Design (lead's choices, recorded in DECISIONS.md):
-- * public.commission_plans: one plan = a basis (CMS-02: won_deal | document | payment) and a kind (CMS-01: percent_revenue,
--   percent_profit, fixed_per_deal, tiers). Percent of profit and a fixed amount per deal exist only on the won-deal basis
--   (costs and deals live on deal lines); tiers are percent of revenue by the month's total (the rate of the highest tier the
--   month reached applies to the whole month). Owners and admins read and write plans (a rep never reads a rate: with a
--   profit plan the rate and the amount would give the profit away).
-- * public.commission_plan_rules: a rate per product or per category (a top category covers its sub-categories; product
--   first, then the product's category, then its parent, then the plan's rate), only on percent plans of the won-deal basis.
-- * public.commission_plan_members: one plan per person (owners and admins assign; the person reads their own row).
-- * public.commission_splits (CMS-03): shares of a deal's commission for other people; whatever the shares leave goes to
--   the deal's owner; no split = the owner takes it all. Read by whoever reads the deal; written by owners and admins, and
--   by a manager (by role) who may edit the deal (the deal's team or a parent team).
-- * Writes need the plan key, except switching a plan off and removing (the safe side). Every quota/cap trigger starts with
--   the outsider guard (RVW-23).
-- No destructive statement, no row removal, no escaped code point; every statement is safe to run twice.

-- ----------------------------------------------------------------------------
-- The plan key: off everywhere (owner (902) ב)
-- ----------------------------------------------------------------------------
with delta as (
  select e.key, e.value as v
    from jsonb_each($delta$
{
  "personal": { "limits": {}, "features": { "commissions": false } },
  "basic": { "limits": {}, "features": { "commissions": false } },
  "pro": { "limits": {}, "features": { "commissions": false } },
  "business": { "limits": {}, "features": { "commissions": false } }
}
$delta$::jsonb) e
)
update public.plans p
   set limits = p.limits || (d.v -> 'limits'),
       features = p.features || (d.v -> 'features')
  from delta d
 where p.key = d.key
   and (p.limits, p.features) is distinct from (p.limits || (d.v -> 'limits'), p.features || (d.v -> 'features'));

-- Any other plan (the hidden free plan, a plan added in the admin panel) gets the key off; a plan's own value is kept.
update public.plans p
   set features = jsonb_build_object('commissions', false) || coalesce(p.features, '{}'::jsonb)
 where not (coalesce(p.features, '{}'::jsonb) ? 'commissions');

-- app.plan_key_defaults: 021673's body plus "commissions": false (wave 5 merge: main's latest body, then this lane's key)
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
    "commissions": false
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

-- public.plans_public: 021668's body (referral_links) plus 'commissions' in the closed landing list after 'expenses' (wave 5 merge)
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
-- Tiers: 1..10 steps {from_agorot, rate_bp}, the first from 0, strictly rising
-- ----------------------------------------------------------------------------
create or replace function app.commission_tiers_ok(p_tiers jsonb) returns boolean
language plpgsql immutable
set search_path = ''
as $$
declare
  v_step jsonb;
  v_prev bigint := -1;
  v_n integer := 0;
begin
  if p_tiers is null then
    return true;
  end if;
  if jsonb_typeof(p_tiers) <> 'array' or jsonb_array_length(p_tiers) not between 1 and 10 then
    return false;
  end if;
  for v_step in select e from jsonb_array_elements(p_tiers) e loop
    v_n := v_n + 1;
    if jsonb_typeof(v_step) <> 'object'
       or (select count(*) from jsonb_object_keys(v_step) k where k not in ('from_agorot', 'rate_bp')) > 0
       or jsonb_typeof(v_step -> 'from_agorot') <> 'number' or jsonb_typeof(v_step -> 'rate_bp') <> 'number' then
      return false;
    end if;
    if (v_step ->> 'from_agorot') !~ '^[0-9]{1,13}$' or (v_step ->> 'rate_bp') !~ '^[0-9]{1,5}$' then
      return false;
    end if;
    if (v_step ->> 'rate_bp')::integer > 10000 then
      return false;
    end if;
    if v_n = 1 and (v_step ->> 'from_agorot')::bigint <> 0 then
      return false;
    end if;
    if (v_step ->> 'from_agorot')::bigint <= v_prev then
      return false;
    end if;
    v_prev := (v_step ->> 'from_agorot')::bigint;
  end loop;
  return true;
end;
$$;
revoke all on function app.commission_tiers_ok(jsonb) from public, anon;
grant execute on function app.commission_tiers_ok(jsonb) to authenticated;

-- ----------------------------------------------------------------------------
-- Plans
-- ----------------------------------------------------------------------------
create table if not exists public.commission_plans (
  id              uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations (id) on delete cascade,
  name            text not null check (char_length(name) between 1 and 80 and name = btrim(name) and name !~ '[[:cntrl:]]'),
  basis           text not null check (basis in ('won_deal', 'document', 'payment')),
  kind            text not null check (kind in ('percent_revenue', 'percent_profit', 'fixed_per_deal', 'tiers')),
  rate_bp         integer check (rate_bp is null or rate_bp between 0 and 10000),
  fixed_agorot    bigint check (fixed_agorot is null or fixed_agorot between 0 and 1000000000000),
  tiers           jsonb check (app.commission_tiers_ok(tiers)),
  currency        text not null default 'ILS' check (currency = 'ILS'),
  is_active       boolean not null default true,
  created_by      uuid references auth.users (id) on delete set null,
  updated_by      uuid references auth.users (id) on delete set null,
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now(),
  unique (organization_id, id),
  constraint commission_plans_shape check (
    (kind in ('percent_revenue', 'percent_profit') and rate_bp is not null and fixed_agorot is null and tiers is null)
    or (kind = 'fixed_per_deal' and fixed_agorot is not null and rate_bp is null and tiers is null)
    or (kind = 'tiers' and tiers is not null and rate_bp is null and fixed_agorot is null)),
  -- percent of profit and a fixed amount per deal exist only on won deals (costs and deals live on deal lines)
  constraint commission_plans_basis_kind check (kind not in ('percent_profit', 'fixed_per_deal') or basis = 'won_deal')
);
create unique index if not exists commission_plans_org_name_key on public.commission_plans (organization_id, lower(name));

comment on table public.commission_plans is
  'CMS-01/CMS-02: a commission plan (basis and kind); owners and admins only; plan key commissions';

alter table public.commission_plans enable row level security;
revoke all on public.commission_plans from anon, authenticated;
grant select, delete on public.commission_plans to authenticated;
grant insert (organization_id, name, basis, kind, rate_bp, fixed_agorot, tiers, is_active) on public.commission_plans to authenticated;
grant update (name, basis, kind, rate_bp, fixed_agorot, tiers, is_active) on public.commission_plans to authenticated;

do $$
begin
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'commission_plans' and policyname = 'commission_plans_select') then
    create policy commission_plans_select on public.commission_plans for select to authenticated
      using (app.is_admin(organization_id));
  end if;
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'commission_plans' and policyname = 'commission_plans_insert') then
    create policy commission_plans_insert on public.commission_plans for insert to authenticated
      with check (app.is_admin(organization_id) and app.org_writable(organization_id));
  end if;
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'commission_plans' and policyname = 'commission_plans_update') then
    create policy commission_plans_update on public.commission_plans for update to authenticated
      using (app.is_admin(organization_id) and app.org_writable(organization_id))
      with check (app.is_admin(organization_id) and app.org_writable(organization_id));
  end if;
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'commission_plans' and policyname = 'commission_plans_delete') then
    create policy commission_plans_delete on public.commission_plans for delete to authenticated
      using (app.is_admin(organization_id) and app.org_writable(organization_id));
  end if;
end;
$$;

create or replace trigger commission_plans_touch before update on public.commission_plans
  for each row execute function app.touch_row();
create or replace trigger commission_plans_audit after insert or update or delete on public.commission_plans
  for each row execute function app.audit_row();

-- The plan key, the cap and the rules' fit (definer: it counts the business's rows)
create or replace function app.commission_plans_guard() returns trigger
language plpgsql security definer
set search_path = ''
as $$
begin
  -- RVW-23: an outsider gets RLS's plain 42501 and learns nothing about another business
  if auth.uid() is not null and not app.is_admin(new.organization_id) then
    return new;
  end if;
  -- a person needs the key to add, change or switch on a plan; switching one OFF (nothing else changed) never does
  if auth.uid() is not null and not coalesce(app.org_has_feature(new.organization_id, 'commissions'), false)
     and not (tg_op = 'UPDATE'
              and old.is_active and not new.is_active
              and row(new.name, new.basis, new.kind, new.rate_bp, new.fixed_agorot, new.tiers)
                  is not distinct from row(old.name, old.basis, old.kind, old.rate_bp, old.fixed_agorot, old.tiers)) then
    raise exception 'commissions are not in the plan' using errcode = 'P0001', hint = 'feature:commissions';
  end if;
  -- a plan with rules keeps a kind and a basis the rules fit
  if tg_op = 'UPDATE' and (new.kind not in ('percent_revenue', 'percent_profit') or new.basis <> 'won_deal')
     and exists (select 1 from public.commission_plan_rules r
                  where r.organization_id = new.organization_id and r.plan_id = new.id) then
    raise exception 'the plan has product rules' using errcode = 'P0001', hint = 'commission_plan:has_rules';
  end if;
  if tg_op = 'INSERT' then
    perform pg_advisory_xact_lock(hashtextextended('commission_plans:' || new.organization_id::text, 0));
    if (select count(*) from public.commission_plans p where p.organization_id = new.organization_id) >= 50 then
      raise exception 'too many commission plans' using errcode = 'P0001', hint = 'commission_plans:max';
    end if;
  end if;
  return new;
end;
$$;
revoke all on function app.commission_plans_guard() from public, anon, authenticated;

-- ----------------------------------------------------------------------------
-- Rules: a rate per product or per category (percent plans of won deals only)
-- ----------------------------------------------------------------------------
create table if not exists public.commission_plan_rules (
  id              uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations (id) on delete cascade,
  plan_id         uuid not null,
  product_id      uuid,
  category_id     uuid,
  rate_bp         integer not null check (rate_bp between 0 and 10000),
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now(),
  unique (organization_id, id),
  constraint commission_plan_rules_plan_fkey foreign key (organization_id, plan_id)
    references public.commission_plans (organization_id, id) on delete cascade,
  constraint commission_plan_rules_product_fkey foreign key (organization_id, product_id)
    references public.products (organization_id, id) on delete cascade,
  constraint commission_plan_rules_category_fkey foreign key (organization_id, category_id)
    references public.product_categories (organization_id, id) on delete cascade,
  constraint commission_plan_rules_target check ((product_id is null) <> (category_id is null))
);
create index if not exists commission_plan_rules_plan_idx on public.commission_plan_rules (organization_id, plan_id);
create index if not exists commission_plan_rules_product_idx on public.commission_plan_rules (organization_id, product_id);
create index if not exists commission_plan_rules_category_idx on public.commission_plan_rules (organization_id, category_id);
create unique index if not exists commission_plan_rules_product_key on public.commission_plan_rules (plan_id, product_id) where product_id is not null;
create unique index if not exists commission_plan_rules_category_key on public.commission_plan_rules (plan_id, category_id) where category_id is not null;

comment on table public.commission_plan_rules is
  'CMS-01: a commission rate per product or category inside a percent plan of won deals; owners and admins only';

alter table public.commission_plan_rules enable row level security;
revoke all on public.commission_plan_rules from anon, authenticated;
grant select, delete on public.commission_plan_rules to authenticated;
grant insert (organization_id, plan_id, product_id, category_id, rate_bp) on public.commission_plan_rules to authenticated;
grant update (rate_bp) on public.commission_plan_rules to authenticated;

do $$
begin
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'commission_plan_rules' and policyname = 'commission_plan_rules_select') then
    create policy commission_plan_rules_select on public.commission_plan_rules for select to authenticated
      using (app.is_admin(organization_id));
  end if;
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'commission_plan_rules' and policyname = 'commission_plan_rules_insert') then
    create policy commission_plan_rules_insert on public.commission_plan_rules for insert to authenticated
      with check (app.is_admin(organization_id) and app.org_writable(organization_id));
  end if;
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'commission_plan_rules' and policyname = 'commission_plan_rules_update') then
    create policy commission_plan_rules_update on public.commission_plan_rules for update to authenticated
      using (app.is_admin(organization_id) and app.org_writable(organization_id))
      with check (app.is_admin(organization_id) and app.org_writable(organization_id));
  end if;
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'commission_plan_rules' and policyname = 'commission_plan_rules_delete') then
    create policy commission_plan_rules_delete on public.commission_plan_rules for delete to authenticated
      using (app.is_admin(organization_id) and app.org_writable(organization_id));
  end if;
end;
$$;

create or replace trigger commission_plan_rules_touch before update on public.commission_plan_rules
  for each row execute function app.touch_row();
create or replace trigger commission_plan_rules_audit after insert or update or delete on public.commission_plan_rules
  for each row execute function app.audit_row();

create or replace function app.commission_plan_rules_guard() returns trigger
language plpgsql security definer
set search_path = ''
as $$
declare
  v_plan public.commission_plans%rowtype;
begin
  if auth.uid() is not null and not app.is_admin(new.organization_id) then
    return new;
  end if;
  if auth.uid() is not null and not coalesce(app.org_has_feature(new.organization_id, 'commissions'), false) then
    raise exception 'commissions are not in the plan' using errcode = 'P0001', hint = 'feature:commissions';
  end if;
  -- the plan, taken FOR SHARE against a concurrent change of its kind
  select * into v_plan from public.commission_plans p
   where p.organization_id = new.organization_id and p.id = new.plan_id
   for share;
  if found and (v_plan.kind not in ('percent_revenue', 'percent_profit') or v_plan.basis <> 'won_deal') then
    raise exception 'product rules fit only percent plans of won deals' using errcode = 'P0001', hint = 'commission_rule:plan_kind';
  end if;
  if tg_op = 'INSERT' then
    perform pg_advisory_xact_lock(hashtextextended('commission_plan_rules:' || new.plan_id::text, 0));
    if (select count(*) from public.commission_plan_rules r
         where r.organization_id = new.organization_id and r.plan_id = new.plan_id) >= 200 then
      raise exception 'too many rules' using errcode = 'P0001', hint = 'commission_rules:max';
    end if;
  end if;
  return new;
end;
$$;
revoke all on function app.commission_plan_rules_guard() from public, anon, authenticated;
create or replace trigger commission_plan_rules_guard before insert or update on public.commission_plan_rules
  for each row execute function app.commission_plan_rules_guard();

-- the plans' guard reads the rules table, so it is attached once both exist
create or replace trigger commission_plans_guard before insert or update on public.commission_plans
  for each row execute function app.commission_plans_guard();

-- ----------------------------------------------------------------------------
-- Members: one plan per person
-- ----------------------------------------------------------------------------
create table if not exists public.commission_plan_members (
  id              uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations (id) on delete cascade,
  plan_id         uuid not null,
  user_id         uuid not null,
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now(),
  unique (organization_id, id),
  unique (organization_id, user_id),
  constraint commission_plan_members_plan_fkey foreign key (organization_id, plan_id)
    references public.commission_plans (organization_id, id) on delete cascade,
  constraint commission_plan_members_member_fkey foreign key (organization_id, user_id)
    references public.memberships (organization_id, user_id) on delete cascade
);
create index if not exists commission_plan_members_plan_idx on public.commission_plan_members (organization_id, plan_id);

comment on table public.commission_plan_members is
  'CMS-01: the commission plan a person is on (one per person); owners and admins assign, the person reads their own row';

alter table public.commission_plan_members enable row level security;
revoke all on public.commission_plan_members from anon, authenticated;
grant select, delete on public.commission_plan_members to authenticated;
grant insert (organization_id, plan_id, user_id) on public.commission_plan_members to authenticated;
grant update (plan_id) on public.commission_plan_members to authenticated;

do $$
begin
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'commission_plan_members' and policyname = 'commission_plan_members_select') then
    create policy commission_plan_members_select on public.commission_plan_members for select to authenticated
      using (app.is_admin(organization_id) or (user_id = (select auth.uid()) and app.is_member(organization_id)));
  end if;
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'commission_plan_members' and policyname = 'commission_plan_members_insert') then
    create policy commission_plan_members_insert on public.commission_plan_members for insert to authenticated
      with check (app.is_admin(organization_id) and app.org_writable(organization_id));
  end if;
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'commission_plan_members' and policyname = 'commission_plan_members_update') then
    create policy commission_plan_members_update on public.commission_plan_members for update to authenticated
      using (app.is_admin(organization_id) and app.org_writable(organization_id))
      with check (app.is_admin(organization_id) and app.org_writable(organization_id));
  end if;
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'commission_plan_members' and policyname = 'commission_plan_members_delete') then
    create policy commission_plan_members_delete on public.commission_plan_members for delete to authenticated
      using (app.is_admin(organization_id) and app.org_writable(organization_id));
  end if;
end;
$$;

create or replace trigger commission_plan_members_touch before update on public.commission_plan_members
  for each row execute function app.touch_row();
create or replace trigger commission_plan_members_audit after insert or update or delete on public.commission_plan_members
  for each row execute function app.audit_row();

create or replace function app.commission_plan_members_guard() returns trigger
language plpgsql security definer
set search_path = ''
as $$
begin
  if auth.uid() is not null and not app.is_admin(new.organization_id) then
    return new;
  end if;
  if auth.uid() is not null and not coalesce(app.org_has_feature(new.organization_id, 'commissions'), false) then
    raise exception 'commissions are not in the plan' using errcode = 'P0001', hint = 'feature:commissions';
  end if;
  -- an active member who sells (never a viewer) when a person assigns them; a later change keeps the stored row
  if auth.uid() is not null and tg_op = 'INSERT'
     and not exists (select 1 from public.memberships m
                      where m.organization_id = new.organization_id and m.user_id = new.user_id
                        and m.status = 'active' and m.role <> 'viewer') then
    raise exception 'not an active member' using errcode = 'P0001', hint = 'commission_member:member';
  end if;
  return new;
end;
$$;
revoke all on function app.commission_plan_members_guard() from public, anon, authenticated;
create or replace trigger commission_plan_members_guard before insert or update on public.commission_plan_members
  for each row execute function app.commission_plan_members_guard();

-- ----------------------------------------------------------------------------
-- CMS-03: splits of a deal's commission
-- ----------------------------------------------------------------------------
-- Who may split a deal: owners and admins, or a manager (by role) who may edit the deal (its team or a parent team); in a
-- writable business. Definer: it reads the deal by id.
create or replace function app.commission_splits_writable(p_org uuid, p_deal uuid) returns boolean
language plpgsql stable security definer
set search_path = ''
as $$
declare
  v_role text := app.membership_role(p_org)::text;
  v_deal record;
begin
  if v_role is null or not app.org_writable(p_org) then
    return false;
  end if;
  select d.owner_id, d.team_id, d.deleted_at into v_deal from public.deals d where d.organization_id = p_org and d.id = p_deal;
  if not found or v_deal.deleted_at is not null then
    return false;
  end if;
  if v_role in ('owner', 'admin') then
    return true;
  end if;
  return v_role = 'manager' and app.can_edit_record(p_org, v_deal.owner_id, v_deal.team_id);
end;
$$;
revoke all on function app.commission_splits_writable(uuid, uuid) from public, anon;
grant execute on function app.commission_splits_writable(uuid, uuid) to authenticated;

create table if not exists public.commission_splits (
  id              uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations (id) on delete cascade,
  deal_id         uuid not null,
  user_id         uuid not null,
  share_bp        integer not null check (share_bp between 1 and 10000),
  created_by      uuid references auth.users (id) on delete set null,
  updated_by      uuid references auth.users (id) on delete set null,
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now(),
  unique (organization_id, id),
  unique (organization_id, deal_id, user_id),
  constraint commission_splits_deal_fkey foreign key (organization_id, deal_id)
    references public.deals (organization_id, id) on delete cascade,
  constraint commission_splits_member_fkey foreign key (organization_id, user_id)
    references public.memberships (organization_id, user_id) on delete cascade
);
create index if not exists commission_splits_deal_idx on public.commission_splits (organization_id, deal_id);
create index if not exists commission_splits_member_idx on public.commission_splits (organization_id, user_id);

comment on table public.commission_splits is
  'CMS-03: a share of a deal''s commission for a person; the rest goes to the deal''s owner; plan key commissions';

alter table public.commission_splits enable row level security;
revoke all on public.commission_splits from anon, authenticated;
grant select, delete on public.commission_splits to authenticated;
grant insert (organization_id, deal_id, user_id, share_bp) on public.commission_splits to authenticated;
grant update (share_bp) on public.commission_splits to authenticated;

do $$
begin
  -- whoever reads the deal (the deals select policy, run with the caller's rights) reads its splits
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'commission_splits' and policyname = 'commission_splits_select') then
    create policy commission_splits_select on public.commission_splits for select to authenticated
      using (app.is_member(organization_id)
             and exists (select 1 from public.deals d
                          where d.organization_id = commission_splits.organization_id and d.id = commission_splits.deal_id));
  end if;
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'commission_splits' and policyname = 'commission_splits_insert') then
    create policy commission_splits_insert on public.commission_splits for insert to authenticated
      with check (app.commission_splits_writable(organization_id, deal_id));
  end if;
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'commission_splits' and policyname = 'commission_splits_update') then
    create policy commission_splits_update on public.commission_splits for update to authenticated
      using (app.commission_splits_writable(organization_id, deal_id))
      with check (app.commission_splits_writable(organization_id, deal_id));
  end if;
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'commission_splits' and policyname = 'commission_splits_delete') then
    create policy commission_splits_delete on public.commission_splits for delete to authenticated
      using (app.commission_splits_writable(organization_id, deal_id));
  end if;
end;
$$;

create or replace trigger commission_splits_touch before update on public.commission_splits
  for each row execute function app.touch_row();
create or replace trigger commission_splits_audit after insert or update or delete on public.commission_splits
  for each row execute function app.audit_row();

create or replace function app.commission_splits_guard() returns trigger
language plpgsql security definer
set search_path = ''
as $$
begin
  if auth.uid() is not null and not app.commission_splits_writable(new.organization_id, new.deal_id) then
    return new;
  end if;
  if auth.uid() is not null and not coalesce(app.org_has_feature(new.organization_id, 'commissions'), false) then
    raise exception 'commissions are not in the plan' using errcode = 'P0001', hint = 'feature:commissions';
  end if;
  if auth.uid() is not null and tg_op = 'INSERT'
     and not exists (select 1 from public.memberships m
                      where m.organization_id = new.organization_id and m.user_id = new.user_id
                        and m.status = 'active' and m.role <> 'viewer') then
    raise exception 'not an active member' using errcode = 'P0001', hint = 'commission_split:member';
  end if;
  -- one writer at a time per deal, so two cannot both pass the sum
  perform pg_advisory_xact_lock(hashtextextended('commission_splits:' || new.deal_id::text, 0));
  if tg_op = 'INSERT' and (select count(*) from public.commission_splits s
                            where s.organization_id = new.organization_id and s.deal_id = new.deal_id) >= 20 then
    raise exception 'too many splits' using errcode = 'P0001', hint = 'commission_splits:max';
  end if;
  if coalesce((select sum(s.share_bp) from public.commission_splits s
                where s.organization_id = new.organization_id and s.deal_id = new.deal_id and s.id <> new.id), 0)
     + new.share_bp > 10000 then
    raise exception 'the shares pass 100%%' using errcode = 'P0001', hint = 'commission_split:over';
  end if;
  return new;
end;
$$;
revoke all on function app.commission_splits_guard() from public, anon, authenticated;
create or replace trigger commission_splits_guard before insert or update on public.commission_splits
  for each row execute function app.commission_splits_guard();
