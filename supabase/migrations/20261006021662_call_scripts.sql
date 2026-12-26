-- =============================================================================
-- PLB-02: call scripts and objection answers, shown on the deal card by stage
-- =============================================================================
-- "תסריטי שיחה ותשובות להתנגדויות, מוצגים בכרטיס לפי השלב".
--
-- * public.call_scripts: a managed list (12 October rule) of texts of two kinds, a call script ('script') or an answer to
--   an objection ('objection'): title 1..120, body 1..5,000 (plain text with line breaks, shown as text),
--   optional stage (composite FK cascading with the stage; none = every stage), position, active. Members read; owners and
--   admins of a writable business write; at most 200 a business (hint call_scripts:max); audited. The deal card shows the
--   active ones of the deal's current stage and those of every stage.
-- * Plan key `call_scripts` (a new capability of wave 5; OFF in every plan until the owner assigns it, question 902;
--   app.plan_key_defaults off). A person's insert or change needs it (hint feature:call_scripts, after the outsider
--   guard); removing never does. Without the key the card is hidden. Mirrored by PLAN_VALUES / PLAN_KEY_FALLBACK in
--   src/lib/plan-keys.ts.
-- * Defaults (DRAFT wording, mirrored by DEFAULT_CALL_SCRIPTS in src/features/call-scripts/defaults.ts): one opening script
--   and two objection answers for every stage, seeded for new businesses by trigger and once for existing businesses whose
--   list is empty. The seed runs inside the organizations trigger, so the key check (a person's direct write, trigger depth
--   1) lets it through at depth 2; a migration's seed has no session.
-- No destructive statement, no row removal, no escaped code point; every statement is safe to run twice.

-- ----------------------------------------------------------------------------
-- The plan key: off in every plan (question 902)
-- ----------------------------------------------------------------------------
with delta as (
  select e.key, e.value as v
    from jsonb_each($delta$
{
  "personal": { "limits": {}, "features": { "call_scripts": false } },
  "basic": { "limits": {}, "features": { "call_scripts": false } },
  "pro": { "limits": {}, "features": { "call_scripts": false } },
  "business": { "limits": {}, "features": { "call_scripts": false } }
}
$delta$::jsonb) e
)
update public.plans p
   set limits = p.limits || (d.v -> 'limits'),
       features = p.features || (d.v -> 'features')
  from delta d
 where p.key = d.key
   and not (coalesce(p.features, '{}'::jsonb) ? 'call_scripts');

update public.plans p
   set features = jsonb_build_object('call_scripts', false) || coalesce(p.features, '{}'::jsonb)
 where not (coalesce(p.features, '{}'::jsonb) ? 'call_scripts');

-- app.plan_key_defaults: 021661's body plus "call_scripts": false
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
    "call_scripts": false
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
-- The scripts
-- ----------------------------------------------------------------------------
create table if not exists public.call_scripts (
  id              uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations (id) on delete cascade,
  stage_id        uuid,
  kind            text not null default 'script' check (kind in ('script', 'objection')),
  title           text not null check (char_length(title) between 1 and 120 and title = btrim(title)),
  body            text not null check (char_length(body) between 1 and 5000),
  position        integer not null default 0 check (position between 0 and 100000),
  is_active       boolean not null default true,
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now(),
  unique (organization_id, id),
  constraint call_scripts_stage_fk foreign key (organization_id, stage_id)
    references public.stages (organization_id, id) on delete cascade
);
create index if not exists call_scripts_stage_idx on public.call_scripts (organization_id, stage_id);
create index if not exists call_scripts_org_idx on public.call_scripts (organization_id, position);

alter table public.call_scripts enable row level security;
revoke all on public.call_scripts from anon, authenticated;
grant select, delete on public.call_scripts to authenticated;
grant insert (organization_id, stage_id, kind, title, body, position, is_active) on public.call_scripts to authenticated;
grant update (stage_id, kind, title, body, position, is_active) on public.call_scripts to authenticated;

do $$
begin
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'call_scripts' and policyname = 'call_scripts_select') then
    create policy call_scripts_select on public.call_scripts for select to authenticated
      using (app.is_member(organization_id));
  end if;
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'call_scripts' and policyname = 'call_scripts_insert') then
    create policy call_scripts_insert on public.call_scripts for insert to authenticated
      with check (app.is_admin(organization_id) and app.org_writable(organization_id));
  end if;
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'call_scripts' and policyname = 'call_scripts_update') then
    create policy call_scripts_update on public.call_scripts for update to authenticated
      using (app.is_admin(organization_id) and app.org_writable(organization_id))
      with check (app.is_admin(organization_id));
  end if;
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'call_scripts' and policyname = 'call_scripts_delete') then
    create policy call_scripts_delete on public.call_scripts for delete to authenticated
      using (app.is_admin(organization_id) and app.org_writable(organization_id));
  end if;
end;
$$;

create or replace trigger call_scripts_touch before update on public.call_scripts
  for each row execute function app.touch_row();
create or replace trigger call_scripts_audit after insert or update or delete on public.call_scripts
  for each row execute function app.audit_row();

-- The key (a person's direct write) and the cap. An outsider gets RLS's plain refusal first.
create or replace function app.call_scripts_check() returns trigger
language plpgsql security definer
set search_path = ''
as $$
begin
  if auth.uid() is not null and not app.is_admin(new.organization_id) then
    return new;
  end if;
  if auth.uid() is not null and pg_trigger_depth() = 1 and not app.org_has_feature(new.organization_id, 'call_scripts') then
    raise exception 'call scripts are not in the plan' using errcode = 'P0001', hint = 'feature:call_scripts';
  end if;
  if tg_op = 'INSERT' then
    perform pg_advisory_xact_lock(hashtextextended('call_scripts:' || new.organization_id::text, 0));
    if (select count(*) from public.call_scripts s where s.organization_id = new.organization_id) >= 200 then
      raise exception 'at most 200 call scripts' using errcode = 'P0001', hint = 'call_scripts:max';
    end if;
  end if;
  return new;
end;
$$;
revoke all on function app.call_scripts_check() from public, anon, authenticated;

create or replace trigger call_scripts_check before insert or update on public.call_scripts
  for each row execute function app.call_scripts_check();

-- Defaults: a business starts with these and renames, changes or deletes them (DRAFT wording)
create or replace function app.seed_call_scripts(p_org uuid) returns void
language plpgsql security definer
set search_path = ''
as $$
begin
  insert into public.call_scripts (organization_id, kind, title, body, position)
  select p_org, d.kind, d.title, d.body, d.pos
    from (values
      ('script', 'פתיחת שיחה',
       E'שלום, מדבר/ת [שם] מ[העסק].\nפניתם אלינו לגבי [הנושא]. יש לכם שתי דקות?\nמה הביא אתכם לפנות דווקא עכשיו?', 0),
      ('objection', '"זה יקר לי"',
       E'מבינים. לעומת מה זה מרגיש יקר?\nבואו נבדוק יחד מה חשוב לכם ומה ייתן לכם את הערך הכי גדול.', 1),
      ('objection', '"אני צריך/ה לחשוב על זה"',
       E'בטח. מה עוד חסר לכם כדי להחליט?\nמתי נוח שנדבר שוב?', 2)
    ) as d(kind, title, body, pos)
   where not exists (select 1 from public.call_scripts s where s.organization_id = p_org)
   order by d.pos;
end;
$$;
revoke all on function app.seed_call_scripts(uuid) from public, anon, authenticated;

create or replace function app.organizations_seed_call_scripts() returns trigger
language plpgsql security definer
set search_path = ''
as $$
begin
  perform app.seed_call_scripts(new.id);
  return null;
end;
$$;
revoke all on function app.organizations_seed_call_scripts() from public, anon, authenticated;

create or replace trigger organizations_seed_call_scripts after insert on public.organizations
  for each row execute function app.organizations_seed_call_scripts();

-- existing businesses whose list is empty (managed lists rule)
select app.seed_call_scripts(o.id) from public.organizations o;

notify pgrst, 'reload schema';
