-- =============================================================================
-- USR-15 (owner's answers (1137) א, (1151) ג, (1153) א, 1 January 2027): sign-in hours of a business
-- =============================================================================
-- Only the sign-in hours are built now; the IP restriction waits (owner (1151) ג: later, by a header our server signs).
--
-- * A NEW plan key `access_restrictions`, off in every plan and in app.plan_key_defaults() until the owner assigns it (owner
--   (1133) א; PLAN_VALUES / PLAN_KEY_FALLBACK); not listed by public.plans_public.
-- * public.org_sign_in_hours: one row per business. `hours` is CAP-09's weekly hours shape (app.working_hours_ok, not empty;
--   null = no restriction, the default), read in the business's zone (organizations.timezone as stored; hours are refused
--   while that zone is not a real one, hint org:timezone). A SEPARATE
--   setting from the business's working hours (owner (1153) א: working hours are scheduling, sign-in hours a security control);
--   the settings page offers "העתק משעות העבודה של העסק" as a starting point. Members read the row; owners and admins write
--   `hours` through column grants while the business is not closed or waiting for deletion (read-only too, like HEB-09); no delete (clear instead). Setting or changing hours needs the key
--   (hint `feature:access_restrictions`); clearing never does (definer check trigger, outsider guard first, hint
--   `sign_in_hours:invalid` for a bad or empty week). Audited (app.audit_row), `updated_by` stamped by app.touch_row.
-- * The rule lives in app.membership_role() (the one place every RLS rule asks): a manager, member or viewer of a business whose
--   sign-in hours are set, while the business holds the key, gets NO ROLE outside those hours (database time, now()). Owners and
--   admins are exempt (owner (1153) א), and so is a background session of IMP-04 (the `crm_background` claim of the person's
--   short token; its own checks stay in app.background_refusal). The hours are joined in the same statement, so a business
--   without hours pays nothing more; the check is app.sign_in_hours_allowed (definer, no grants). app.completeness_keys keeps
--   its inlined copy of the rule in step; app.my_record_orgs and app.my_read_teams (OPS-09) ask app.membership_role itself, so
--   their sets follow once per statement. Holidays and rest days are not read (weekday windows only).
-- * The same cut where a person is judged other than by app.membership_role (app.sign_in_hours_blocks, definer, no grants):
--   the notification read (app.org_open_to_me, 0171's body plus the hours, now plpgsql; notifications_select and realtime),
--   the push queue (public.claim_push_notifications, 021276's body plus one line: not claimed while outside; pushed once the
--   hours open while the notice is still fresh, else only the bell shows it), the calendar feed (public.calendar_feed_events,
--   010200's body plus a branch: no events while outside) and the public API (app.api_key_check, 021964's body plus one
--   refusal: 403 outside_sign_in_hours; test 449's pin). Job workers (service_role, no person) are untouched.
-- * public.sign_in_hours_blocked_orgs() (definer, authenticated): the caller's businesses closed to them by the hours right now
--   (id, name, hours, zone), for the app's "outside sign-in hours" screen; an existing session is cut at its next page load.
-- app.membership_role (021280's body), app.completeness_keys (0171's body), app.plan_key_defaults (_field_service.sql's body),
-- app.org_open_to_me, public.claim_push_notifications, public.calendar_feed_events and app.api_key_check are redefined here. No destructive statement, no escaped code point; every statement is safe to run twice.

-- ----------------------------------------------------------------------------
-- The plan key: off in every plan until the owner assigns it (added where a plan does not hold it yet)
-- ----------------------------------------------------------------------------
-- the sold plans from the delta the plan-keys unit test reads, then any other plan (the hidden free plan); a plan that already
-- holds the key keeps its value
update public.plans p
   set features = (d.value -> 'features') || coalesce(p.features, '{}'::jsonb)
  from jsonb_each($delta$
{
  "personal": { "limits": {}, "features": { "access_restrictions": false } },
  "basic": { "limits": {}, "features": { "access_restrictions": false } },
  "pro": { "limits": {}, "features": { "access_restrictions": false } },
  "business": { "limits": {}, "features": { "access_restrictions": false } }
}
$delta$::jsonb) d
 where p.key = d.key
   and not (coalesce(p.features, '{}'::jsonb) ? 'access_restrictions');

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
      with check (app.is_admin(organization_id) and not app.org_write_blocked(organization_id));
  end if;
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'org_sign_in_hours' and policyname = 'org_sign_in_hours_update') then
    create policy org_sign_in_hours_update on public.org_sign_in_hours for update to authenticated
      using (app.is_admin(organization_id) and not app.org_write_blocked(organization_id))
      with check (app.is_admin(organization_id) and not app.org_write_blocked(organization_id));
  end if;
end;
$$;

-- setting or changing hours needs the key; clearing never does (definer: the plan is read as the server)
create or replace function app.org_sign_in_hours_check() returns trigger
language plpgsql security definer
set search_path = ''
as $$
begin
  -- an outsider gets RLS's plain 42501 and learns nothing about the business's plan (the table's own write rule)
  if auth.uid() is not null
     and not (app.is_admin(new.organization_id) and not app.org_write_blocked(new.organization_id)) then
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
  -- the rule reads organizations.timezone as it is (M3): hours are kept only while the business's zone is a real one
  if new.hours is not null and not exists (
       select 1 from public.organizations o join pg_catalog.pg_timezone_names z on z.name = o.timezone
        where o.id = new.organization_id) then
    raise exception 'the business time zone is not valid' using errcode = 'P0001', hint = 'org:timezone';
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
declare
  v_open boolean;
begin
  if p_hours is null then
    return true;
  end if;
  -- one statement, planned once per session (plpgsql keeps it): the background claim (IMP-04's short token runs under its
  -- own checks, app.background_refusal) and the plan key (app.org_has_feature's body written out; keep in step: the rule
  -- holds only while the business holds the key, so a plan change lifts it and never locks anyone out)
  select coalesce(nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'crm_background', '') <> ''
      or not coalesce((
           select case
                    when s.feature_overrides ? 'access_restrictions' then (s.feature_overrides ->> 'access_restrictions')::boolean
                    when pl.features ? 'access_restrictions' then (pl.features ->> 'access_restrictions')::boolean
                    else (app.plan_key_defaults() -> 'features' ->> 'access_restrictions')::boolean
                  end
             from public.subscriptions s
             join public.plans pl on pl.key = s.plan_key
            where s.organization_id = p_org), false)
    into v_open;
  if coalesce(v_open, false) then
    return true;
  end if;
  -- the week in the business's zone as stored (organizations.timezone, checked by its trigger and when hours are saved).
  -- Never raises: a zone the server no longer knows (a tzdata change) lets everyone in rather than failing every read of
  -- the business and the push queue for everyone. Only a business using the hours reaches this block (reading
  -- pg_timezone_names on every call would read the whole zone database each time).
  begin
    return app.hours_cover(p_hours, (now() at time zone coalesce(p_zone, 'Asia/Jerusalem')));
  exception
    when invalid_parameter_value then
      return true;
  end;
end;
$$;
revoke all on function app.sign_in_hours_allowed(uuid, jsonb, text) from public, anon, authenticated;

-- ----------------------------------------------------------------------------
-- Is this person (a manager, member or viewer) closed out of this business by its sign-in hours now? For the places that
-- judge a person other than by app.membership_role: the notification read, the push queue, the calendar feed and the API.
-- ----------------------------------------------------------------------------
create or replace function app.sign_in_hours_blocks(p_org uuid, p_user uuid) returns boolean
language plpgsql stable security definer
set search_path = ''
as $$
begin
  return exists (
    select 1
      from public.org_sign_in_hours h
      join public.memberships m on m.organization_id = h.organization_id and m.user_id = p_user
      join public.organizations o on o.id = h.organization_id
     where h.organization_id = p_org and h.hours is not null
       and m.status = 'active' and m.role not in ('owner', 'admin')
       and not app.sign_in_hours_allowed(o.id, h.hours, o.timezone));
end;
$$;
revoke all on function app.sign_in_hours_blocks(uuid, uuid) from public, anon, authenticated;

-- 0171's body plus the sign-in hours (as plpgsql, so its plan is kept for the session: the notifications policy asks it per
-- row): true unless the business is closed to the caller, or its sign-in hours close it to them now
create or replace function app.org_open_to_me(p_org uuid) returns boolean
language plpgsql stable security definer
set search_path = ''
as $$
begin
  return (not exists (select 1 from public.organizations o where o.id = p_org and app.org_status_closed(o.status))
          or app.membership_role(p_org) is not null)
     and not app.sign_in_hours_blocks(p_org, auth.uid());
end;
$$;
revoke all on function app.org_open_to_me(uuid) from public, anon;
grant execute on function app.org_open_to_me(uuid) to authenticated, service_role;

-- 021276's body plus the sign-in hours line (USR-15)
create or replace function public.claim_push_notifications(p_limit integer default 200)
returns jsonb
language plpgsql security definer
set search_path = ''
as $$
declare
  v_result jsonb;
begin
  with batch as (
    select n.id
      from public.notifications n
     where n.pushed_at is null and n.read_at is null
       -- USR-11: a push held by quiet hours waits for push_after, then is fresh for an hour
       and ((n.push_after is null and n.created_at > now() - interval '1 hour')
            or (n.push_after <= now() and n.push_after > now() - interval '1 hour'))
       and exists (select 1 from public.push_subscriptions p where p.user_id = n.user_id)
       -- 0163: a closed business pushes only the system notices to its owner (stored before the closing: none)
       and (not exists (select 1 from public.organizations o2
                         where o2.id = n.organization_id and app.org_status_closed(o2.status))
            or (n.type = 'system' and exists (
                  select 1 from public.memberships m
                   where m.organization_id = n.organization_id and m.user_id = n.user_id
                     and m.status = 'active' and m.role = 'owner')))
       -- USR-15: not pushed while the person is outside the business's sign-in hours (kept unpushed; pushed once the hours
       -- open while it is still fresh, else only the bell shows it)
       and not app.sign_in_hours_blocks(n.organization_id, n.user_id)
     order by n.created_at
     limit least(greatest(coalesce(p_limit, 200), 1), 500)
     for update skip locked
  ), claimed as (
    update public.notifications n
       set pushed_at = now()
      from batch
     where n.id = batch.id
    returning n.id, n.organization_id, n.user_id, n.type, n.title, n.body, n.entity_type, n.entity_id
  )
  select coalesce(jsonb_agg(jsonb_build_object(
           'id', c.id, 'organization_id', c.organization_id, 'user_id', c.user_id,
           'title', c.title, 'body', c.body, 'entity_type', c.entity_type, 'entity_id', c.entity_id,
           'organization_name', o.name,
           'type', c.type,
           -- FLD-10 part three: the business's term keys, so the push says its own words (null = today's words)
           'terms', jsonb_build_object('contact_term', t.contact_term, 'lead_term', t.lead_term, 'deal_term', t.deal_term),
           'lead_actions', c.entity_type = 'lead' and c.entity_id is not null
             and c.type in ('lead_new', 'assigned')
             and exists (
               select 1 from public.leads l
                where l.organization_id = c.organization_id and l.id = c.entity_id
                  and l.deleted_at is null and l.converted_at is null
                  and (c.type = 'lead_new'
                       or (l.created_at > now() - interval '1 hour'
                           and exists (select 1 from public.form_submissions fs
                                        where fs.organization_id = c.organization_id and fs.lead_id = c.entity_id
                                          and fs.status = 'accepted'))))
         )), '[]'::jsonb)
    into v_result
    from claimed c
    join public.organizations o on o.id = c.organization_id
    left join public.org_terms t on t.organization_id = c.organization_id;
  return v_result;
end;
$$;
revoke all on function public.claim_push_notifications(integer) from public, anon, authenticated;
grant execute on function public.claim_push_notifications(integer) to service_role;

-- 010200's body plus the sign-in hours branch (USR-15)
create or replace function public.calendar_feed_events(p_token text) returns jsonb
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_feed app.calendar_feeds;
  v_org public.organizations;
  v_events jsonb;
begin
  if p_token is null or p_token !~ '^[A-Za-z0-9_-]{64}$' then
    return jsonb_build_object('ok', false);
  end if;

  -- count the fetch (and find the link) in one statement
  update app.calendar_feeds f
     set window_started_at = case when f.window_started_at is null or f.window_started_at <= now() - interval '10 minutes'
                                  then now() else f.window_started_at end,
         window_count = case when f.window_started_at is null or f.window_started_at <= now() - interval '10 minutes'
                             then 1 else f.window_count + 1 end,
         last_used_at = now()
   where f.token_hash = encode(sha256(convert_to(p_token, 'UTF8')), 'hex')
  returning f.* into v_feed;

  if v_feed.user_id is null then
    return jsonb_build_object('ok', false);
  end if;

  if not exists (
    select 1 from public.memberships m
     where m.organization_id = v_feed.organization_id and m.user_id = v_feed.user_id and m.status = 'active'
  ) then
    return jsonb_build_object('ok', false);
  end if;

  select * into v_org
    from public.organizations o
   where o.id = v_feed.organization_id and o.deleted_at is null
     and o.status in ('trial', 'active', 'past_due', 'read_only');
  if v_org.id is null then
    return jsonb_build_object('ok', false);
  end if;

  if v_feed.window_count > 60 then
    return jsonb_build_object('ok', false, 'reason', 'rate');
  end if;

  -- USR-15: outside the business's sign-in hours the feed shows no events (owners and admins are exempt, as everywhere)
  if app.sign_in_hours_blocks(v_feed.organization_id, v_feed.user_id) then
    return jsonb_build_object(
      'ok', true,
      'calendar', jsonb_build_object('name', v_org.name, 'time_zone', v_org.timezone),
      'events', '[]'::jsonb
    );
  end if;

  select coalesce(jsonb_agg(jsonb_build_object(
           'id', e.id,
           'title', e.title,
           'starts_at', e.starts_at,
           'ends_at', e.ends_at,
           'location', e.location,
           'video_url', e.video_url,
           'status', e.status,
           'updated_at', e.updated_at
         ) order by e.starts_at, e.id), '[]'::jsonb)
    into v_events
    from (
      select mt.id, mt.title, mt.starts_at, mt.ends_at, mt.location, mt.video_url, mt.status, mt.updated_at
        from public.meetings mt
       where mt.organization_id = v_feed.organization_id
         and mt.starts_at >= now() - interval '30 days'
         and mt.starts_at < now() + interval '365 days'
         and (mt.owner_id = v_feed.user_id
              or exists (select 1 from public.meeting_participants mp
                          where mp.organization_id = mt.organization_id and mp.meeting_id = mt.id
                            and mp.user_id = v_feed.user_id))
       order by mt.starts_at, mt.id
       limit 2000
    ) e;

  return jsonb_build_object(
    'ok', true,
    'calendar', jsonb_build_object('name', v_org.name, 'time_zone', v_org.timezone),
    'events', v_events
  );
end;
$$;
revoke all on function public.calendar_feed_events(text) from public, anon, authenticated;
grant execute on function public.calendar_feed_events(text) to service_role;

-- 021964's body plus the sign-in hours refusal (USR-15; test 449's pin changed)
create or replace function app.api_key_check(p_token_sha256 text, p_object text, p_write boolean) returns jsonb
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_key    public.api_keys;
  v_member public.memberships;
  v_org    public.organizations;
  v_lock   text;
  v_found  boolean;
  v_unauth jsonb := app.api_error(401, 'unauthorized', 'A valid API key is required.', null,
                                  jsonb_build_object('WWW-Authenticate', 'Bearer'));
begin
  if p_token_sha256 is null or p_token_sha256 !~ '^[0-9a-f]{64}$' then
    return jsonb_build_object('ok', false, 'answer', v_unauth);
  end if;
  select k.* into v_key
    from app.api_key_secrets s
    join public.api_keys k on k.organization_id = s.organization_id and k.id = s.api_key_id
   where s.key_sha256 = p_token_sha256;
  if not found or v_key.revoked_at is not null or (v_key.expires_at is not null and v_key.expires_at <= now()) then
    return jsonb_build_object('ok', false, 'answer', v_unauth);
  end if;
  -- API-04 follow-up: a write holds its member's row and then its key's row FOR KEY SHARE until the call ends (the order
  -- the membership's cascade takes them), so the key cannot vanish under the write: a removal of the membership already
  -- under way finishes first and the key then answers 401 here; one that starts later waits for the call (a few seconds
  -- at most), and the write's webhook event keeps a key id that is still there, never a foreign-key error
  -- (review) the two lock waits are bounded like the work's (lock_timeout 3 s, the previous value put back) and a lock wait
  -- or a deadlock answers app.api_call's retryable 503, never a raw error
  if p_write then
    v_lock := current_setting('lock_timeout', true);
    perform set_config('lock_timeout', '3000', true);
    begin
      perform 1 from public.memberships m where m.organization_id = v_key.organization_id and m.user_id = v_key.user_id
        for key share;
      select k.* into v_key from public.api_keys k where k.organization_id = v_key.organization_id and k.id = v_key.id
        for key share;
      v_found := found;
    exception
      when lock_not_available or deadlock_detected then
        perform set_config('lock_timeout', coalesce(v_lock, '0'), true);
        return jsonb_build_object('ok', false, 'answer',
          app.api_error(503, 'timeout', 'The request took too long. Try again.', null, jsonb_build_object('Retry-After', '5')));
    end;
    perform set_config('lock_timeout', coalesce(v_lock, '0'), true);
    if not v_found or v_key.revoked_at is not null or (v_key.expires_at is not null and v_key.expires_at <= now()) then
      return jsonb_build_object('ok', false, 'answer', v_unauth);
    end if;
  end if;
  select * into v_member from public.memberships m where m.organization_id = v_key.organization_id and m.user_id = v_key.user_id;
  select * into v_org from public.organizations o where o.id = v_key.organization_id;
  -- a member who is not active (or left: the key went with the membership) or a deleted business stops the key at once
  if v_member.user_id is null or v_member.status <> 'active' or v_org.id is null or v_org.deleted_at is not null then
    return jsonb_build_object('ok', false, 'answer', v_unauth);
  end if;
  if app.org_status_closed(v_org.status) then
    return jsonb_build_object('ok', false, 'answer',
      app.api_error(403, 'business_closed', 'The business is closed; the API is not available.'));
  end if;
  -- USR-15: a key of a manager, member or viewer outside the business's sign-in hours is refused like their other sessions
  if app.sign_in_hours_blocks(v_org.id, v_member.user_id) then
    return jsonb_build_object('ok', false, 'answer',
      app.api_error(403, 'outside_sign_in_hours', 'The key''s member is outside the business''s sign-in hours.'));
  end if;
  if not coalesce(app.org_has_feature(v_org.id, 'api_access'), false) then
    return jsonb_build_object('ok', false, 'answer',
      app.api_error(403, 'plan_without_api', 'The business''s plan does not include the API.', 'feature:api_access'));
  end if;
  if p_object is not null then
    if not p_object = any(app.api_objects()) then
      return jsonb_build_object('ok', false, 'answer', app.api_error(404, 'unknown_object', 'This object is not served.'));
    end if;
    if not p_object = any(v_key.objects) then
      return jsonb_build_object('ok', false, 'answer', app.api_error(403, 'object_not_allowed', 'This key does not cover this object.'));
    end if;
  end if;
  if p_write then
    if v_key.read_only then
      return jsonb_build_object('ok', false, 'answer', app.api_error(403, 'read_only_key', 'This key may only read.'));
    end if;
    if v_member.role = 'viewer' then
      return jsonb_build_object('ok', false, 'answer', app.api_error(403, 'forbidden', 'The key''s member may not write.'));
    end if;
    if not app.org_writable(v_org.id) then
      return jsonb_build_object('ok', false, 'answer', app.api_error(403, 'business_read_only', 'The business cannot be changed now.'));
    end if;
  end if;
  return jsonb_build_object('ok', true, 'key', v_key.id, 'user', v_key.user_id, 'org', v_org.id,
                            'last_used_at', v_key.last_used_at);
end;
$$;
revoke all on function app.api_key_check(text, text, boolean) from public, anon, authenticated;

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
                                               'time_zone', o.timezone)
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
