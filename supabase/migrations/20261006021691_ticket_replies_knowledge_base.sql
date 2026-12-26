-- =============================================================================
-- Canned replies and the internal knowledge base (TKT-04)
-- =============================================================================
-- SPEC-ADDITIONS TKT-04: canned replies and a knowledge base. Owner (907) ב: the knowledge base is INTERNAL only (no public
-- page, no service-key use).
--
-- * public.ticket_canned_replies: a managed list (name 1..80, body 1..2000, position, is_active); members read; owners and
--   admins of a writable business write; 100 a business (hint ticket_canned_replies:max); audited; three DRAFT defaults
--   seeded for every business (= DEFAULT_CANNED_REPLIES in src/features/tickets/model.ts, unit test). A reply is copied or
--   opened in wa.me by a person; nothing is sent from here.
-- * Owner (902) ב: a new plan key `knowledge_base`, OFF in every plan and in app.plan_key_defaults(); 'knowledge_base' in
--   public.plans_public's closed landing list after 'tickets' (test 344's pin).
-- * public.kb_categories: a managed list (members read; owners, admins and managers by role of a writable business write;
--   50; audited; three DRAFT defaults seeded = DEFAULT_KB_CATEGORIES).
-- * public.kb_articles: title 1..200, body cleaned Markdown 1..20000 (rendered only through NoteText), an optional
--   category, is_published. Members read published articles; writers (app.kb_writer: owner, admin or manager by role,
--   app.role_in, so a support session never writes) read drafts too and write in a writable business. Adding one needs
--   the `knowledge_base` key (hint feature:knowledge_base); a business that lost it keeps reading, editing and removing.
--   A person picks only an active category (hint kb_article:category); 2,000 a business (hint kb_articles:max); audited.
-- No destructive statement, no row removal, no escaped code point; every statement is safe to run twice.

-- ----------------------------------------------------------------------------
-- The plan key: off in every plan (owner (902) ב)
-- ----------------------------------------------------------------------------
with delta as (
  select e.key, e.value as v
    from jsonb_each($delta$
{
  "personal": { "limits": {}, "features": { "knowledge_base": false } },
  "basic": { "limits": {}, "features": { "knowledge_base": false } },
  "pro": { "limits": {}, "features": { "knowledge_base": false } },
  "business": { "limits": {}, "features": { "knowledge_base": false } }
}
$delta$::jsonb) e
)
update public.plans p
   set limits = p.limits || (d.v -> 'limits'),
       features = p.features || (d.v -> 'features')
  from delta d
 where p.key = d.key
   and not (coalesce(p.features, '{}'::jsonb) ? 'knowledge_base');

update public.plans p
   set features = jsonb_build_object('knowledge_base', false) || coalesce(p.features, '{}'::jsonb)
 where not (coalesce(p.features, '{}'::jsonb) ? 'knowledge_base');

-- app.plan_key_defaults: 021688's body plus "knowledge_base": false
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
    "knowledge_base": false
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

-- public.plans_public: 021688's body plus 'knowledge_base' in the closed landing list after 'tickets'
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
              'goals_per_rep', 'custom_roles', 'record_sharing', 'accountant_access', 'expenses', 'commissions', 'tickets', 'knowledge_base', 'granular_permissions', 'validation_rules', 'computed_fields', 'approvals', 'branches', 'automation_flows', 'view_seats', 'remove_built_with'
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
-- Canned replies
-- ----------------------------------------------------------------------------
create table if not exists public.ticket_canned_replies (
  id              uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations (id) on delete cascade,
  name            text not null check (char_length(name) between 1 and 80 and name = btrim(name)),
  body            text not null check (char_length(btrim(body)) between 1 and 2000),
  position        integer not null default 0,
  is_active       boolean not null default true,
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now(),
  unique (organization_id, id)
);

create unique index if not exists ticket_canned_replies_name_idx on public.ticket_canned_replies (organization_id, lower(name));
create index if not exists ticket_canned_replies_org_idx on public.ticket_canned_replies (organization_id, position);

alter table public.ticket_canned_replies enable row level security;

revoke all on public.ticket_canned_replies from anon, authenticated;
grant select, delete on public.ticket_canned_replies to authenticated;
grant insert (organization_id, name, body, position, is_active) on public.ticket_canned_replies to authenticated;
grant update (name, body, position, is_active) on public.ticket_canned_replies to authenticated;

do $$
begin
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'ticket_canned_replies' and policyname = 'ticket_canned_replies_select') then
    create policy ticket_canned_replies_select on public.ticket_canned_replies for select to authenticated
      using (app.is_member(organization_id));
  end if;
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'ticket_canned_replies' and policyname = 'ticket_canned_replies_insert') then
    create policy ticket_canned_replies_insert on public.ticket_canned_replies for insert to authenticated
      with check (app.is_admin(organization_id) and app.org_writable(organization_id));
  end if;
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'ticket_canned_replies' and policyname = 'ticket_canned_replies_update') then
    create policy ticket_canned_replies_update on public.ticket_canned_replies for update to authenticated
      using (app.is_admin(organization_id) and app.org_writable(organization_id))
      with check (app.is_admin(organization_id));
  end if;
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'ticket_canned_replies' and policyname = 'ticket_canned_replies_delete') then
    create policy ticket_canned_replies_delete on public.ticket_canned_replies for delete to authenticated
      using (app.is_admin(organization_id) and app.org_writable(organization_id));
  end if;
end;
$$;

create or replace trigger ticket_canned_replies_touch before update on public.ticket_canned_replies
  for each row execute function app.touch_row();
create or replace trigger ticket_canned_replies_audit after insert or update or delete on public.ticket_canned_replies
  for each row execute function app.audit_row();

create or replace function app.ticket_canned_replies_cap() returns trigger
language plpgsql security definer
set search_path = ''
as $$
begin
  if auth.uid() is not null and not app.is_admin(new.organization_id) then
    return new;
  end if;
  perform pg_advisory_xact_lock(hashtextextended('ticket_canned_replies:' || new.organization_id::text, 0));
  if (select count(*) from public.ticket_canned_replies t where t.organization_id = new.organization_id) >= 100 then
    raise exception 'too many canned replies' using errcode = 'P0001', hint = 'ticket_canned_replies:max';
  end if;
  return new;
end;
$$;
revoke all on function app.ticket_canned_replies_cap() from public, anon, authenticated, service_role;

create or replace trigger ticket_canned_replies_cap before insert on public.ticket_canned_replies
  for each row execute function app.ticket_canned_replies_cap();

-- ----------------------------------------------------------------------------
-- Knowledge base
-- ----------------------------------------------------------------------------
-- owners, admins and managers by role (a support session is a viewer); the writable check sits in the policies
create or replace function app.kb_writer(p_org uuid) returns boolean
language sql stable security definer
set search_path = ''
as $$ select coalesce(app.role_in(p_org) in ('owner', 'admin', 'manager'), false) $$;
revoke all on function app.kb_writer(uuid) from public, anon, service_role;
grant execute on function app.kb_writer(uuid) to authenticated;

create table if not exists public.kb_categories (
  id              uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations (id) on delete cascade,
  name            text not null check (char_length(name) between 1 and 60 and name = btrim(name)),
  position        integer not null default 0,
  is_active       boolean not null default true,
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now(),
  unique (organization_id, id)
);

create unique index if not exists kb_categories_name_idx on public.kb_categories (organization_id, lower(name));
create index if not exists kb_categories_org_idx on public.kb_categories (organization_id, position);

alter table public.kb_categories enable row level security;

revoke all on public.kb_categories from anon, authenticated;
grant select, delete on public.kb_categories to authenticated;
grant insert (organization_id, name, position, is_active) on public.kb_categories to authenticated;
grant update (name, position, is_active) on public.kb_categories to authenticated;

do $$
begin
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'kb_categories' and policyname = 'kb_categories_select') then
    create policy kb_categories_select on public.kb_categories for select to authenticated
      using (app.is_member(organization_id));
  end if;
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'kb_categories' and policyname = 'kb_categories_insert') then
    create policy kb_categories_insert on public.kb_categories for insert to authenticated
      with check (app.kb_writer(organization_id) and app.org_writable(organization_id));
  end if;
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'kb_categories' and policyname = 'kb_categories_update') then
    create policy kb_categories_update on public.kb_categories for update to authenticated
      using (app.kb_writer(organization_id) and app.org_writable(organization_id))
      with check (app.kb_writer(organization_id));
  end if;
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'kb_categories' and policyname = 'kb_categories_delete') then
    create policy kb_categories_delete on public.kb_categories for delete to authenticated
      using (app.kb_writer(organization_id) and app.org_writable(organization_id));
  end if;
end;
$$;

create or replace trigger kb_categories_touch before update on public.kb_categories
  for each row execute function app.touch_row();
create or replace trigger kb_categories_audit after insert or update or delete on public.kb_categories
  for each row execute function app.audit_row();

create or replace function app.kb_categories_cap() returns trigger
language plpgsql security definer
set search_path = ''
as $$
begin
  if auth.uid() is not null and not app.kb_writer(new.organization_id) then
    return new;
  end if;
  perform pg_advisory_xact_lock(hashtextextended('kb_categories:' || new.organization_id::text, 0));
  if (select count(*) from public.kb_categories t where t.organization_id = new.organization_id) >= 50 then
    raise exception 'too many knowledge base categories' using errcode = 'P0001', hint = 'kb_categories:max';
  end if;
  return new;
end;
$$;
revoke all on function app.kb_categories_cap() from public, anon, authenticated, service_role;

create or replace trigger kb_categories_cap before insert on public.kb_categories
  for each row execute function app.kb_categories_cap();

create table if not exists public.kb_articles (
  id              uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations (id) on delete cascade,
  title           text not null check (char_length(btrim(title)) between 1 and 200),
  body            text not null check (char_length(btrim(body)) between 1 and 20000),
  category_id     uuid,
  is_published    boolean not null default false,
  created_by      uuid references auth.users (id) on delete set null,
  updated_by      uuid references auth.users (id) on delete set null,
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now(),
  unique (organization_id, id),
  constraint kb_articles_category_fk foreign key (organization_id, category_id)
    references public.kb_categories (organization_id, id) on delete set null (category_id)
);

create index if not exists kb_articles_category_idx on public.kb_articles (organization_id, category_id);
create index if not exists kb_articles_org_updated_idx on public.kb_articles (organization_id, updated_at desc);

alter table public.kb_articles enable row level security;

revoke all on public.kb_articles from anon, authenticated;
grant select, delete on public.kb_articles to authenticated;
grant insert (organization_id, title, body, category_id, is_published) on public.kb_articles to authenticated;
grant update (title, body, category_id, is_published) on public.kb_articles to authenticated;

do $$
begin
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'kb_articles' and policyname = 'kb_articles_select') then
    create policy kb_articles_select on public.kb_articles for select to authenticated
      using (app.is_member(organization_id) and (is_published or app.kb_writer(organization_id)));
  end if;
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'kb_articles' and policyname = 'kb_articles_insert') then
    create policy kb_articles_insert on public.kb_articles for insert to authenticated
      with check (app.kb_writer(organization_id) and app.org_writable(organization_id));
  end if;
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'kb_articles' and policyname = 'kb_articles_update') then
    create policy kb_articles_update on public.kb_articles for update to authenticated
      using (app.kb_writer(organization_id) and app.org_writable(organization_id))
      with check (app.kb_writer(organization_id));
  end if;
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'kb_articles' and policyname = 'kb_articles_delete') then
    create policy kb_articles_delete on public.kb_articles for delete to authenticated
      using (app.kb_writer(organization_id) and app.org_writable(organization_id));
  end if;
end;
$$;

create or replace trigger kb_articles_touch before insert or update on public.kb_articles
  for each row execute function app.touch_row();
create or replace trigger kb_articles_audit after insert or update or delete on public.kb_articles
  for each row execute function app.audit_row();

-- the key and the cap on insert, an active category for a person's pick
create or replace function app.kb_articles_check() returns trigger
language plpgsql security definer
set search_path = ''
as $$
declare
  v_active boolean;
begin
  -- an outsider gets RLS's plain refusal and learns nothing about the plan
  if auth.uid() is not null and not app.kb_writer(new.organization_id) then
    return new;
  end if;
  if tg_op = 'INSERT' then
    if not app.org_has_feature(new.organization_id, 'knowledge_base') then
      raise exception 'the knowledge base is not in this plan' using errcode = 'P0001', hint = 'feature:knowledge_base';
    end if;
    perform pg_advisory_xact_lock(hashtextextended('kb_articles:' || new.organization_id::text, 0));
    if (select count(*) from public.kb_articles a where a.organization_id = new.organization_id) >= 2000 then
      raise exception 'too many articles' using errcode = 'P0001', hint = 'kb_articles:max';
    end if;
  end if;
  if new.category_id is not null and auth.uid() is not null
     and (tg_op = 'INSERT' or new.category_id is distinct from old.category_id) then
    select c.is_active into v_active from public.kb_categories c
     where c.organization_id = new.organization_id and c.id = new.category_id;
    if not coalesce(v_active, false) then
      raise exception 'this category is not on the list' using errcode = 'P0001', hint = 'kb_article:category';
    end if;
  end if;
  return new;
end;
$$;
revoke all on function app.kb_articles_check() from public, anon, authenticated, service_role;

create or replace trigger kb_articles_check before insert or update on public.kb_articles
  for each row execute function app.kb_articles_check();

-- ----------------------------------------------------------------------------
-- Defaults (managed lists rule)
-- ----------------------------------------------------------------------------
create or replace function app.seed_ticket_canned_replies(p_org uuid) returns void
language plpgsql security definer
set search_path = ''
as $$
begin
  insert into public.ticket_canned_replies (organization_id, name, body, position)
  select p_org, d.name, d.body, d.pos
    from (values ('קיבלנו את הפנייה', 'שלום, קיבלנו את הפנייה שלך ואנחנו מטפלים בה. נחזור אליך בהקדם.', 0),
                 ('צריך עוד פרטים', 'שלום, כדי שנוכל לעזור נשמח לעוד כמה פרטים. אפשר לענות להודעה הזו.', 1),
                 ('הפנייה טופלה', 'שלום, הפנייה שלך טופלה. אם משהו עדיין לא מסתדר, אפשר לפנות אלינו שוב.', 2)) as d(name, body, pos)
   where not exists (select 1 from public.ticket_canned_replies t where t.organization_id = p_org)
   order by d.pos;
end;
$$;
revoke all on function app.seed_ticket_canned_replies(uuid) from public, anon, authenticated, service_role;

create or replace function app.seed_kb_categories(p_org uuid) returns void
language plpgsql security definer
set search_path = ''
as $$
begin
  insert into public.kb_categories (organization_id, name, position)
  select p_org, d.name, d.pos
    from (values ('שאלות נפוצות', 0),
                 ('נהלים', 1),
                 ('מדריכים', 2)) as d(name, pos)
   where not exists (select 1 from public.kb_categories t where t.organization_id = p_org)
   order by d.pos;
end;
$$;
revoke all on function app.seed_kb_categories(uuid) from public, anon, authenticated, service_role;

create or replace function app.organizations_seed_ticket_lists() returns trigger
language plpgsql security definer
set search_path = ''
as $$
begin
  perform app.seed_ticket_canned_replies(new.id);
  perform app.seed_kb_categories(new.id);
  return null;
end;
$$;
revoke all on function app.organizations_seed_ticket_lists() from public, anon, authenticated, service_role;

create or replace trigger organizations_seed_ticket_lists after insert on public.organizations
  for each row execute function app.organizations_seed_ticket_lists();

select app.seed_ticket_canned_replies(o.id) from public.organizations o;
select app.seed_kb_categories(o.id) from public.organizations o;

notify pgrst, 'reload schema';
