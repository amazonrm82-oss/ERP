-- =============================================================================
-- USR-15 (owner's answers (1137) א, (1151) ג, (1153) א, 1 January 2027): sign-in hours of a business
-- =============================================================================
-- Only the sign-in hours are built now; the IP restriction waits (owner (1151) ג: later, by a header our server signs).
--
-- * A NEW plan key `access_restrictions`, off in every plan and in app.plan_key_defaults() until the owner assigns it (owner
--   (1133) א; PLAN_VALUES / PLAN_KEY_FALLBACK); not listed by public.plans_public.
-- * public.org_sign_in_hours: one row per business. `hours` is CAP-09's weekly hours shape (app.working_hours_ok, not empty;
--   null = no restriction, the default), read in the business's zone (app.intake_zone(organizations.timezone)). A SEPARATE
--   setting from the business's working hours (owner (1153) א: working hours are scheduling, sign-in hours a security control);
--   the settings page offers "העתק משעות העבודה של העסק" as a starting point. Members read the row; owners and admins of a
--   writable business write `hours` through column grants; no delete (clear instead). Setting or changing hours needs the key
--   (hint `feature:access_restrictions`); clearing never does (definer check trigger, outsider guard first, hint
--   `sign_in_hours:invalid` for a bad or empty week). Audited (app.audit_row), `updated_by` stamped by app.touch_row.
-- * The rule lives in app.membership_role() (the one place every RLS rule asks): a manager, member or viewer of a business whose
--   sign-in hours are set, while the business holds the key, gets NO ROLE outside those hours (database time, now()). Owners and
--   admins are exempt (owner (1153) א), and so is a background session of IMP-04 (the `crm_background` claim of the person's
--   short token; its own checks stay in app.background_refusal). The hours are joined in the same statement, so a business
--   without hours pays nothing more; the check is app.sign_in_hours_allowed (definer, no grants). app.completeness_keys keeps
--   its inlined copy of the rule in step; app.my_record_orgs and app.my_read_teams (OPS-09) ask app.membership_role itself, so
--   their sets follow once per statement. Holidays and rest days are not read (weekday windows only).
-- * A member's public API key (API-02) runs with the member's claims, so outside the hours its reads return nothing and its
--   writes are refused by RLS, like every other session of that member. Job workers (service_role, no person) are untouched.
-- * public.sign_in_hours_blocked_orgs() (definer, authenticated): the caller's businesses closed to them by the hours right now
--   (id, name, hours, zone), for the app's "outside sign-in hours" screen; an existing session is cut at its next page load.
-- app.membership_role (021280's body), app.completeness_keys (0171's body) and app.plan_key_defaults (_field_service.sql's body) are
-- redefined here. No destructive statement, no escaped code point; every statement is safe to run twice.

-- ----------------------------------------------------------------------------
-- The plan key: off in every plan until the owner assigns it
-- ----------------------------------------------------------------------------
with delta as (
  select e.key, e.value as v
    from jsonb_each($delta$
{
  "personal": { "limits": {}, "features": { "access_restrictions": false } },
  "basic": { "limits": {}, "features": { "access_restrictions": false } },
  "pro": { "limits": {}, "features": { "access_restrictions": false } },
  "business": { "limits": {}, "features": { "access_restrictions": false } }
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
   set features = jsonb_build_object('access_restrictions', false) || coalesce(p.features, '{}'::jsonb)
 where not (coalesce(p.features, '{}'::jsonb) ? 'access_restrictions');

-- app.plan_key_defaults: _field_service.sql's body (the latest) plus "access_restrictions": false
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
    "custom_objects": false,
    "calendar_resources": false,
    "field_service": false,
    "access_restrictions": false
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
revoke all on function app.plan_key_defaults() from public, anon, authenticated;

-- ----------------------------------------------------------------------------
-- The setting
-- ----------------------------------------------------------------------------
create table if not exists public.org_sign_in_hours (
  id               uuid primary key default gen_random_uuid(),
  organization_id  uuid not null references public.organizations (id) on delete cascade,
  hours            jsonb,
  created_by       uuid references auth.users (id) on delete set null,
  updated_by       uuid references auth.users (id) on delete set null,
  created_at       timestamptz not null default now(),
  updated_at       timestamptz not null default now(),
  unique (organization_id, id),
  unique (organization_id),
  -- CAP-09's weekly hours, at least one day; null = no restriction
  constraint org_sign_in_hours_shape check (
    hours is null or (app.working_hours_ok(hours) and jsonb_typeof(hours) = 'object' and hours <> '{}'::jsonb)
  )
);

comment on table public.org_sign_in_hours is
  'USR-15: one row per business; outside these weekly hours (business zone) managers, members and viewers get no role (app.membership_role); owners, admins and background sessions are exempt';

alter table public.org_sign_in_hours enable row level security;
revoke all on public.org_sign_in_hours from anon, authenticated;
grant select on public.org_sign_in_hours to authenticated;
grant insert (organization_id, hours) on public.org_sign_in_hours to authenticated;
grant update (hours) on public.org_sign_in_hours to authenticated;

do $$
begin
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'org_sign_in_hours' and policyname = 'org_sign_in_hours_select') then
    create policy org_sign_in_hours_select on public.org_sign_in_hours for select to authenticated
      using (app.is_member(organization_id));
  end if;
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'org_sign_in_hours' and policyname = 'org_sign_in_hours_insert') then
    create policy org_sign_in_hours_insert on public.org_sign_in_hours for insert to authenticated
      with check (app.is_admin(organization_id) and app.org_writable(organization_id));
  end if;
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'org_sign_in_hours' and policyname = 'org_sign_in_hours_update') then
    create policy org_sign_in_hours_update on public.org_sign_in_hours for update to authenticated
      using (app.is_admin(organization_id) and app.org_writable(organization_id))
      with check (app.is_admin(organization_id) and app.org_writable(organization_id));
  end if;
end;
$$;

-- setting or changing hours needs the key; clearing never does (definer: the plan is read as the server)
create or replace function app.org_sign_in_hours_check() returns trigger
language plpgsql security definer
set search_path = ''
as $$
begin
  -- an outsider gets RLS's plain 42501 and learns nothing about the business's plan
  if auth.uid() is not null and not app.is_admin(new.organization_id) then
    return new;
  end if;
  if new.hours is not null and (tg_op = 'INSERT' or new.hours is distinct from old.hours)
     and not app.org_has_feature(new.organization_id, 'access_restrictions') then
    raise exception 'access restrictions are not in the plan' using errcode = 'P0001', hint = 'feature:access_restrictions';
  end if;
  if new.hours is not null
     and not (app.working_hours_ok(new.hours) and jsonb_typeof(new.hours) = 'object' and new.hours <> '{}'::jsonb) then
    raise exception 'invalid sign-in hours' using errcode = 'P0001', hint = 'sign_in_hours:invalid';
  end if;
  return new;
end;
$$;
revoke all on function app.org_sign_in_hours_check() from public, anon, authenticated;

create or replace trigger org_sign_in_hours_check before insert or update on public.org_sign_in_hours
  for each row execute function app.org_sign_in_hours_check();
create or replace trigger org_sign_in_hours_touch before insert or update on public.org_sign_in_hours
  for each row execute function app.touch_row();
create or replace trigger org_sign_in_hours_audit after insert or update or delete on public.org_sign_in_hours
  for each row execute function app.audit_row();

-- ----------------------------------------------------------------------------
-- The rule: may the caller hold a role of this business now, by its sign-in hours? (the hours are set; owners and admins are
-- judged before this is asked)
-- ----------------------------------------------------------------------------
create or replace function app.sign_in_hours_allowed(p_org uuid, p_hours jsonb, p_zone text) returns boolean
language plpgsql stable security definer
set search_path = ''
as $$
begin
  if p_hours is null then
    return true;
  end if;
  -- IMP-04: a background job's short token runs under its own checks (app.background_refusal)
  if coalesce(nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'crm_background', '') <> '' then
    return true;
  end if;
  -- the rule holds only while the business holds the key (a plan change lifts it, never locks anyone out)
  if not app.org_has_feature(p_org, 'access_restrictions') then
    return true;
  end if;
  return app.hours_cover(p_hours, (now() at time zone app.intake_zone(p_zone)));
end;
$$;
revoke all on function app.sign_in_hours_allowed(uuid, jsonb, text) from public, anon, authenticated;

-- 021280's body plus the sign-in hours line (USR-15)
create or replace function app.membership_role(p_org uuid) returns public.membership_role
language plpgsql stable security definer
set search_path = ''
as $$
declare
  v_role public.membership_role;
begin
  select m.role into v_role from public.memberships m
    join public.organizations o on o.id = m.organization_id
    left join public.org_sign_in_hours h on h.organization_id = o.id
   where m.organization_id = p_org and m.user_id = auth.uid() and m.status = 'active'
     and (app.session_aal() = 'aal2' or (not o.require_mfa and not app.has_verified_factor()))
     and (m.role = 'owner' or not app.org_status_closed(o.status))
     -- USR-15: outside the business's sign-in hours a manager, member or viewer has no role
     and (m.role in ('owner', 'admin') or h.hours is null or app.sign_in_hours_allowed(o.id, h.hours, o.timezone));
  return v_role;
end;
$$;

-- 0171's body plus the sign-in hours line (USR-15); keep in step with app.membership_role
create or replace function app.completeness_keys(p_org uuid, p_type text) returns text[]
language sql stable security definer
set search_path = ''
as $$
  select case
    -- the condition of app.membership_role() (migration 0014), written out so it runs as part of
    -- this one statement (calling it costs about 0.2 ms a row); keep the two in step
    when not (exists (select 1
                        from public.memberships m
                        join public.organizations o on o.id = m.organization_id
                        left join public.org_sign_in_hours h on h.organization_id = o.id
                       where m.organization_id = p_org and m.user_id = auth.uid() and m.status = 'active'
                         and (coalesce(current_setting('request.jwt.claims', true)::jsonb ->> 'aal', '') = 'aal2'
                              or (not o.require_mfa
                                  and not exists (select 1 from auth.mfa_factors f
                                                   where f.user_id = auth.uid() and f.status::text = 'verified')))
                         -- 0161: in a closed business (suspended, cancelled) only the owner has a role
                         and (m.role = 'owner' or o.status not in ('suspended', 'cancelled'))
                         -- USR-15: outside the sign-in hours a manager, member or viewer has no role
                         and (m.role in ('owner', 'admin') or h.hours is null
                              or app.sign_in_hours_allowed(o.id, h.hours, o.timezone)))
              or app.support_session(p_org)) then null
    else (
      -- custom field keys are checked against field_definitions only when the list has one
      select case
               when not exists (select 1 from unnest(s.fields) as k where k like 'cf:%') then s.fields
               else array(select f.k
                            from unnest(s.fields) with ordinality as f(k, n)
                           where f.k not like 'cf:%'
                              or exists (select 1 from public.field_definitions d
                                          where d.organization_id = p_org and d.object_type = p_type
                                            and d.key = substr(f.k, 4) and d.is_active)
                           order by f.n)
             end
        from public.completeness_settings s
       where s.organization_id = p_org and s.object_type = p_type)
  end
$$;
revoke all on function app.completeness_keys(uuid, text) from public, anon;
grant execute on function app.completeness_keys(uuid, text) to authenticated, service_role;

-- ----------------------------------------------------------------------------
-- For the app's screen: the caller's businesses closed to them by the sign-in hours right now
-- ----------------------------------------------------------------------------
create or replace function public.sign_in_hours_blocked_orgs() returns jsonb
language sql stable security definer
set search_path = ''
as $$
  select coalesce(jsonb_agg(jsonb_build_object('id', o.id, 'name', o.name, 'hours', h.hours,
                                               'time_zone', app.intake_zone(o.timezone))
                            order by m.created_at, o.id), '[]'::jsonb)
    from public.memberships m
    join public.organizations o on o.id = m.organization_id and o.deleted_at is null
    join public.org_sign_in_hours h on h.organization_id = o.id and h.hours is not null
   where m.user_id = auth.uid() and m.status = 'active'
     and m.role not in ('owner', 'admin')
     and not app.org_status_closed(o.status)
     and (app.session_aal() = 'aal2' or (not o.require_mfa and not app.has_verified_factor()))
     and not app.sign_in_hours_allowed(o.id, h.hours, o.timezone);
$$;
revoke all on function public.sign_in_hours_blocked_orgs() from public, anon;
grant execute on function public.sign_in_hours_blocked_orgs() to authenticated;

notify pgrst, 'reload schema';
