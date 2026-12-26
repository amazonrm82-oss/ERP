-- =============================================================================
-- RET-03: a periodic recommendation survey (NPS), the score on the customer card, and its report
-- =============================================================================
-- Owner (902) ב, 23 December 2026: plan key `nps_surveys`, off in every plan until the owner assigns it (PLAN_VALUES /
-- PLAN_KEY_FALLBACK; listed by public.plans_public after 'hebrew_dates'; test 344's pin).
-- What is built (the internal parts; the customer's answer page and the message waiting for the owner, see below):
-- * public.nps_settings: one row per business (switch, period in months 1..24, default 6). Members read; owners/admins of a
--   writable business write through column grants; audited; no delete. Adding a row, switching on or changing the period
--   needs the key (definer trigger, outsider guard first, hint feature:nps_surveys); switching off never does.
-- * public.nps_responses: one score 0..10 of one contact, given on a day (not in the future, not before 2000), source
--   'manual' (a person recorded what the customer said; 'survey' is kept for the answer page). Read by whoever reads the
--   contact (the policy reads contacts under the caller's own RLS). Recorded by whoever may write in a writable business and
--   reads the live contact, with the key; recorder and source set by the server; never updated; removed by its recorder or
--   an owner/admin. Audited (score, day and ids only; no free text is kept). Cascades with the contact; a merge moves the
--   duplicate's scores to the kept contact (trigger activities_merge_nps_responses on the `merged` entry); a score keeps a
--   sample contact (app.sample_untouched, 021659's body, with EXP-01's and PL-04's lines, plus that line).
-- * public.nps_contact_summary(org, contact) (invoker): the latest score, its day and whether a new one is due.
-- * public.nps_report(org, from, to) (invoker, RLS decides; {allowed:false} without the key or to a non-member): responses
--   in the period by score group, NPS = %promoters (9-10) - %detractors (0-6) (null below 5 responses), by month.
-- * public.nps_due_contacts(org, limit) (invoker): live contacts the caller reads that have a won deal and no score within the
--   period, oldest score first (none first), at most 200.
-- * pg_cron 'crm-nps-reminders' (daily 06:41 UTC): app.send_nps_reminders() sends, once a month from the 1st, to the active
--   owners and admins of a writable business with the key and the switch on, one `system` notice with the count of customers
--   due (counts only; the count is the whole business's, read as the server); app.nps_reminder_months keeps the month sent.
-- Not built (owner questions): sending the survey to the customer through the OPS-04 queue (a new message type and a public
-- answer page under hard rule 5's secret-link pattern).
-- No destructive statement, no row removal, no escaped code point; every statement is safe to run twice.

-- ----------------------------------------------------------------------------
-- The plan key: off everywhere (owner (902) ב)
-- ----------------------------------------------------------------------------
with delta as (
  select e.key, e.value as v
    from jsonb_each($delta$
{
  "personal": { "limits": {}, "features": { "nps_surveys": false } },
  "basic": { "limits": {}, "features": { "nps_surveys": false } },
  "pro": { "limits": {}, "features": { "nps_surveys": false } },
  "business": { "limits": {}, "features": { "nps_surveys": false } }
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
   set features = jsonb_build_object('nps_surveys', false) || coalesce(p.features, '{}'::jsonb)
 where not (coalesce(p.features, '{}'::jsonb) ? 'nps_surveys');

-- app.plan_key_defaults: hebrew_dates' body plus "nps_surveys": false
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
    "nps_surveys": false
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

-- public.plans_public: hebrew_dates' body plus 'nps_surveys' after 'hebrew_dates'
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
              'lead_distribution', 'meta_leads', 'email_inbound', 'email_tracking', 'meeting_reminders', 'signatures', 'sms', 'review_requests', 'hebrew_dates', 'nps_surveys', 'orders', 'webhook_intake', 'api_access',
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
-- Settings: one row per business
-- ----------------------------------------------------------------------------
create table if not exists public.nps_settings (
  id               uuid primary key default gen_random_uuid(),
  organization_id  uuid not null references public.organizations (id) on delete cascade,
  enabled          boolean not null default false,
  interval_months  integer not null default 6 check (interval_months between 1 and 24),
  updated_by       uuid references auth.users (id) on delete set null,
  created_at       timestamptz not null default now(),
  updated_at       timestamptz not null default now(),
  unique (organization_id, id),
  unique (organization_id)
);

comment on table public.nps_settings is 'RET-03: one row per business; the NPS survey switch and its period in months';

alter table public.nps_settings enable row level security;
revoke all on public.nps_settings from anon, authenticated;
grant select on public.nps_settings to authenticated;
grant insert (organization_id, enabled, interval_months) on public.nps_settings to authenticated;
grant update (enabled, interval_months) on public.nps_settings to authenticated;

do $$
begin
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'nps_settings' and policyname = 'nps_settings_select') then
    create policy nps_settings_select on public.nps_settings for select to authenticated
      using (app.is_member(organization_id));
  end if;
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'nps_settings' and policyname = 'nps_settings_insert') then
    create policy nps_settings_insert on public.nps_settings for insert to authenticated
      with check (app.is_admin(organization_id) and app.org_writable(organization_id));
  end if;
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'nps_settings' and policyname = 'nps_settings_update') then
    create policy nps_settings_update on public.nps_settings for update to authenticated
      using (app.is_admin(organization_id) and app.org_writable(organization_id))
      with check (app.is_admin(organization_id) and app.org_writable(organization_id));
  end if;
end;
$$;

create or replace function app.nps_settings_check() returns trigger
language plpgsql security definer
set search_path = ''
as $$
begin
  -- an outsider gets RLS's plain refusal, and learns nothing about the plan
  -- a server write (no session) is never judged
  if auth.uid() is null or not app.is_admin(new.organization_id) then
    return new;
  end if;
  new.updated_by := auth.uid();
  if (tg_op = 'INSERT' or (new.enabled and not old.enabled) or new.interval_months is distinct from old.interval_months)
     and not app.org_has_feature(new.organization_id, 'nps_surveys') then
    raise exception 'the plan does not include NPS surveys' using errcode = 'P0001', hint = 'feature:nps_surveys';
  end if;
  return new;
end;
$$;
revoke all on function app.nps_settings_check() from public, anon, authenticated;

create or replace trigger nps_settings_check before insert or update on public.nps_settings
  for each row execute function app.nps_settings_check();
create or replace trigger nps_settings_touch before insert or update on public.nps_settings
  for each row execute function app.touch_row();
create or replace trigger nps_settings_audit after insert or update or delete on public.nps_settings
  for each row execute function app.audit_row();

-- ----------------------------------------------------------------------------
-- Scores
-- ----------------------------------------------------------------------------
create table if not exists public.nps_responses (
  id               uuid primary key default gen_random_uuid(),
  organization_id  uuid not null references public.organizations (id) on delete cascade,
  contact_id       uuid not null,
  score            integer not null check (score between 0 and 10),
  responded_on     date not null default current_date check (responded_on >= date '2000-01-01'),
  source           text not null default 'manual' check (source in ('manual', 'survey')),
  recorded_by      uuid references auth.users (id) on delete set null,
  created_at       timestamptz not null default now(),
  updated_at       timestamptz not null default now(),
  unique (organization_id, id),
  constraint nps_responses_contact_fk foreign key (organization_id, contact_id)
    references public.contacts (organization_id, id) on delete cascade
);

create index if not exists nps_responses_contact_idx on public.nps_responses (organization_id, contact_id, responded_on desc);
create index if not exists nps_responses_day_idx on public.nps_responses (organization_id, responded_on);

comment on table public.nps_responses is 'RET-03: a contact''s recommendation score (0..10) on a day; no free text';

alter table public.nps_responses enable row level security;
revoke all on public.nps_responses from anon, authenticated;
grant select on public.nps_responses to authenticated;
grant insert (organization_id, contact_id, score, responded_on) on public.nps_responses to authenticated;
grant delete on public.nps_responses to authenticated;

do $$
begin
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'nps_responses' and policyname = 'nps_responses_select') then
    create policy nps_responses_select on public.nps_responses for select to authenticated
      using (app.is_member(organization_id)
             and exists (select 1 from public.contacts c where c.organization_id = nps_responses.organization_id and c.id = nps_responses.contact_id));
  end if;
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'nps_responses' and policyname = 'nps_responses_insert') then
    create policy nps_responses_insert on public.nps_responses for insert to authenticated
      with check (app.can_write(organization_id) and app.org_writable(organization_id)
                  and exists (select 1 from public.contacts c
                               where c.organization_id = nps_responses.organization_id and c.id = nps_responses.contact_id
                                 and c.deleted_at is null));
  end if;
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'nps_responses' and policyname = 'nps_responses_delete') then
    create policy nps_responses_delete on public.nps_responses for delete to authenticated
      using (app.can_write(organization_id) and app.org_writable(organization_id)
             and (recorded_by = auth.uid() or app.is_admin(organization_id))
             and exists (select 1 from public.contacts c where c.organization_id = nps_responses.organization_id and c.id = nps_responses.contact_id));
  end if;
end;
$$;

create or replace function app.nps_responses_check() returns trigger
language plpgsql security definer
set search_path = ''
as $$
begin
  -- an outsider gets RLS's plain refusal, and learns nothing about the plan
  if auth.uid() is not null and not app.can_write(new.organization_id) then
    return new;
  end if;
  if auth.uid() is not null then
    new.recorded_by := auth.uid();
    new.source := 'manual';
    if not app.org_has_feature(new.organization_id, 'nps_surveys') then
      raise exception 'the plan does not include NPS surveys' using errcode = 'P0001', hint = 'feature:nps_surveys';
    end if;
  end if;
  if new.responded_on > (now() at time zone coalesce(
       (select app.intake_zone(o.timezone) from public.organizations o where o.id = new.organization_id), 'Asia/Jerusalem'))::date then
    raise exception 'a score cannot be given in the future' using errcode = 'P0001', hint = 'nps:future';
  end if;
  return new;
end;
$$;
revoke all on function app.nps_responses_check() from public, anon, authenticated;

create or replace trigger nps_responses_check before insert on public.nps_responses
  for each row execute function app.nps_responses_check();
create or replace trigger nps_responses_touch before insert or update on public.nps_responses
  for each row execute function app.touch_row();
create or replace trigger nps_responses_audit after insert or update or delete on public.nps_responses
  for each row execute function app.audit_row();

-- A merge moves the duplicate's scores to the kept contact (the `merged` timeline entry)
create or replace function app.merge_nps_responses() returns trigger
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
  if v_merged <> new.contact_id then
    update public.nps_responses r set contact_id = new.contact_id
     where r.organization_id = new.organization_id and r.contact_id = v_merged;
  end if;
  return null;
end;
$$;
revoke all on function app.merge_nps_responses() from public, anon, authenticated, service_role;

create or replace trigger activities_merge_nps_responses after insert on public.activities
  for each row
  when (new.type = 'system' and new.contact_id is not null and new.metadata ? 'merged_id')
  execute function app.merge_nps_responses();

-- ----------------------------------------------------------------------------
-- The card, the report and the due list (all invoker: RLS decides)
-- ----------------------------------------------------------------------------
create or replace function app.nps_interval_months(p_org uuid) returns integer
language sql stable security definer
set search_path = ''
as $$
  select coalesce((select s.interval_months from public.nps_settings s where s.organization_id = p_org), 6)
$$;
revoke all on function app.nps_interval_months(uuid) from public, anon, authenticated;
grant execute on function app.nps_interval_months(uuid) to authenticated;

create or replace function public.nps_contact_summary(p_org uuid, p_contact uuid) returns jsonb
language plpgsql stable
set search_path = ''
as $$
declare
  v_last record;
  v_months integer := app.nps_interval_months(p_org);
begin
  if not app.is_member(p_org) or not app.org_has_feature(p_org, 'nps_surveys') then
    return jsonb_build_object('allowed', false);
  end if;
  select r.score, r.responded_on into v_last
    from public.nps_responses r
   where r.organization_id = p_org and r.contact_id = p_contact
   order by r.responded_on desc, r.created_at desc
   limit 1;
  return jsonb_build_object(
    'allowed', true,
    'score', v_last.score,
    'responded_on', v_last.responded_on,
    'count', (select count(*) from public.nps_responses r where r.organization_id = p_org and r.contact_id = p_contact),
    'due', v_last.responded_on is null or v_last.responded_on <= current_date - make_interval(months => v_months));
end;
$$;
revoke all on function public.nps_contact_summary(uuid, uuid) from public, anon;
grant execute on function public.nps_contact_summary(uuid, uuid) to authenticated;

create or replace function public.nps_report(p_org uuid, p_from date, p_to date) returns jsonb
language plpgsql stable
set search_path = ''
as $$
declare
  v_totals record;
begin
  if not app.is_member(p_org) or not app.org_has_feature(p_org, 'nps_surveys') then
    return jsonb_build_object('allowed', false);
  end if;
  if p_from is null or p_to is null or p_to < p_from or p_to - p_from > 3660 then
    raise exception 'invalid period' using errcode = '22023', hint = 'report:period';
  end if;
  select count(*) as total,
         count(*) filter (where r.score >= 9) as promoters,
         count(*) filter (where r.score between 7 and 8) as passives,
         count(*) filter (where r.score <= 6) as detractors,
         round(avg(r.score)::numeric, 1) as average
    into v_totals
    from public.nps_responses r
   where r.organization_id = p_org and r.responded_on between p_from and p_to;
  return jsonb_build_object(
    'allowed', true,
    'total', v_totals.total,
    'promoters', v_totals.promoters,
    'passives', v_totals.passives,
    'detractors', v_totals.detractors,
    'average', v_totals.average,
    'nps', case when v_totals.total >= 5
                then round(100.0 * (v_totals.promoters - v_totals.detractors) / v_totals.total)::integer end,
    'by_month', coalesce((
      select jsonb_agg(jsonb_build_object(
               'month', to_char(m.month, 'YYYY-MM'),
               'total', m.total,
               'nps', case when m.total >= 5 then round(100.0 * (m.promoters - m.detractors) / m.total)::integer end)
             order by m.month)
        from (select date_trunc('month', r.responded_on)::date as month, count(*) as total,
                     count(*) filter (where r.score >= 9) as promoters,
                     count(*) filter (where r.score <= 6) as detractors
                from public.nps_responses r
               where r.organization_id = p_org and r.responded_on between p_from and p_to
               group by 1) m), '[]'::jsonb));
end;
$$;
revoke all on function public.nps_report(uuid, date, date) from public, anon;
grant execute on function public.nps_report(uuid, date, date) to authenticated;

create or replace function public.nps_due_contacts(p_org uuid, p_limit integer default 100)
returns table (contact_id uuid, full_name text, last_score integer, last_responded_on date)
language sql stable
set search_path = ''
as $$
  select c.id, c.full_name, l.score, l.responded_on
    from public.contacts c
    left join lateral (
      select r.score, r.responded_on from public.nps_responses r
       where r.organization_id = c.organization_id and r.contact_id = c.id
       order by r.responded_on desc, r.created_at desc limit 1) l on true
   where c.organization_id = p_org and c.deleted_at is null
     and app.is_member(p_org) and app.org_has_feature(p_org, 'nps_surveys')
     and exists (select 1 from public.deals d
                  where d.organization_id = c.organization_id and d.contact_id = c.id and d.status = 'won' and d.deleted_at is null)
     and (l.responded_on is null or l.responded_on <= current_date - make_interval(months => app.nps_interval_months(p_org)))
   order by l.responded_on nulls first, c.full_name, c.id
   limit least(greatest(coalesce(p_limit, 100), 1), 200)
$$;
revoke all on function public.nps_due_contacts(uuid, integer) from public, anon;
grant execute on function public.nps_due_contacts(uuid, integer) to authenticated;

-- ----------------------------------------------------------------------------
-- A monthly reminder to the owners and admins (counts only)
-- ----------------------------------------------------------------------------
create table if not exists app.nps_reminder_months (
  organization_id  uuid not null references public.organizations (id) on delete cascade,
  month            date not null,
  sent_at          timestamptz not null default now(),
  primary key (organization_id, month)
);
alter table app.nps_reminder_months enable row level security;
revoke all on app.nps_reminder_months from public, anon, authenticated;

create or replace function app.send_nps_reminders() returns integer
language plpgsql security definer
set search_path = ''
as $$
declare
  v_org record;
  v_month date;
  v_due integer;
  v_sent integer := 0;
begin
  for v_org in
    select s.organization_id, s.interval_months, coalesce(app.intake_zone(o.timezone), 'Asia/Jerusalem') as zone
      from public.nps_settings s
      join public.organizations o on o.id = s.organization_id
     where s.enabled and app.org_writable(s.organization_id) and app.org_has_feature(s.organization_id, 'nps_surveys')
     order by s.organization_id
     limit 2000
  loop
    begin
      v_month := date_trunc('month', (now() at time zone v_org.zone))::date;
      continue when exists (select 1 from app.nps_reminder_months m where m.organization_id = v_org.organization_id and m.month = v_month);
      select count(*) into v_due
        from public.contacts c
       where c.organization_id = v_org.organization_id and c.deleted_at is null
         and exists (select 1 from public.deals d where d.organization_id = c.organization_id and d.contact_id = c.id
                       and d.status = 'won' and d.deleted_at is null)
         and not exists (select 1 from public.nps_responses r where r.organization_id = c.organization_id and r.contact_id = c.id
                           and r.responded_on > (now() at time zone v_org.zone)::date - make_interval(months => v_org.interval_months));
      insert into app.nps_reminder_months (organization_id, month) values (v_org.organization_id, v_month)
        on conflict do nothing;
      if v_due > 0 then
        insert into public.notifications (organization_id, user_id, type, title, body, entity_type)
        select v_org.organization_id, m.user_id, 'system', 'סקר המלצה: ' || v_due || ' לקוחות שהגיע זמנם לסקר',
               'אפשר לראות אותם ולרשום ציון בדוח סקר ההמלצה.', 'nps'
          from public.memberships m
         where m.organization_id = v_org.organization_id and m.status = 'active' and m.role in ('owner', 'admin');
        v_sent := v_sent + 1;
      end if;
    exception when others then
      raise warning 'nps reminder for % failed: %', v_org.organization_id, sqlstate;
    end;
  end loop;
  return v_sent;
end;
$$;
revoke all on function app.send_nps_reminders() from public, anon, authenticated;

do $$
begin
  if exists (select 1 from pg_extension where extname = 'pg_cron') then
    perform cron.schedule('crm-nps-reminders', '41 6 * * *', 'select app.send_nps_reminders();');
  end if;
end;
$$;

-- ----------------------------------------------------------------------------
-- A score keeps a sample contact (021659's body plus the RET-03 line)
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
