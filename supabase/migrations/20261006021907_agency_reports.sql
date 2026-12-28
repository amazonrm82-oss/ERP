-- =============================================================================
-- CHN-02: a monthly report to a client, in the agency's branding ("דוח חודשי ללקוח במיתוג הסוכנות: לידים, איכות, עסקאות
-- והחזר על הפרסום. תמונה שמורה של המספרים, שמנהל בארגון מאשר לפני שהיא יוצאת, כמו ב-ADS-06"; SPEC-ADDITIONS, wave 5)
-- =============================================================================
-- CHN-01 (agency access to client businesses) was declined (owner (529) ב), so the agency is the business using the system:
-- the report is the business's own numbers, under its own name, logo and colour (DSN-17), sent to whoever it reports to.
-- A NEW plan key `agency_reports`, off in every plan and in app.plan_key_defaults() until the owner assigns it (owner (902) ב;
-- PLAN_VALUES / PLAN_KEY_FALLBACK); not listed by public.plans_public. The numbers are ADS-04's lead quality report
-- (public.report_ad_performance, untouched), so making a report also needs `ad_platforms` (lead's choice, owner question).
--
-- Hard rule 5's approved secret-link pattern, exactly as ADS-06 (021541/021542/021546):
-- * app.agency_reports (no grants, RLS on): one row per monthly report of a business: the month (its first day), the period
--   (the month's first day to its last day, or today for the running month, in the business's zone), a status
--   draft | approved | discarded, and the SNAPSHOT: what app.ad_report_snapshot (021546's body, reused as is) rebuilds from the
--   report: whole numbers and cleaned labels only (totals, per campaign, per campaign and ad, per platform: leads, relevant
--   leads, won deals, won money in agorot) and the cost keys (cost, cost per lead / relevant lead / won deal, ROI) only when
--   the person who made it holds app.can_view_costs at the store (ADS-06 (798) ב). Never a lead, a person, an email or a phone.
-- * Made by an owner or admin (app.is_admin) of a writable business with both keys, in their OWN session:
--   public.agency_report_create(org, month) is security INVOKER and reads public.report_ad_performance under the caller's rights,
--   then hands the answer to app.agency_report_store (definer, granted to authenticated only for that wrapper; schema app is not
--   in the API, accepted as app.ad_report_link_store). The store judges the rights again and keeps only what the snapshot rule
--   rebuilds. A draft has NO link.
-- * Approval (the owner's "שמנהל בארגון מאשר"): public.agency_report_approve(org, report, days) by an owner or admin of a writable
--   business with the key, of a draft only; a snapshot that holds costs is approved only by someone who may see costs (hint
--   `agency_report:costs`). Only then is a token made (64 base64url characters, shown once; only its SHA-256 kept), living 30,
--   90 or 365 days (ADS-06's lifetimes, app.ad_report_link_days_ok; default 90). The maker may approve their own draft (lead's
--   choice, owner question). At most 20 live reports a business (drafts and approved reports whose link opens; hint
--   `agency_report:max`), judged under a per-business lock.
-- * public.agency_report_discard (a draft), public.agency_report_revoke (an approved report's link, final),
--   public.agency_reports_list and public.agency_report_preview (the snapshot for the app's preview, in the public page's shape;
--   a snapshot with costs only to someone who may see costs): owners and admins, no key and no writable business needed
--   (turning a link off or reading one's own business's draft only lessens access).
-- * The one rule for a link (app.agency_report_usable): not found (P0002) unless approved, with a live token, not revoked, not
--   expired, the business's public pages open (app.org_public_pages_open) and the `agency_reports` key held.
-- * public.agency_report_public(token, ip_hash): service_role only. 120 views per report and, with the server's keyed IP hash
--   (FXS-11, scope "agency"), 60 per sender, in 10 minutes (app.agency_report_view_counts: 1,024 reused buckets per report, no
--   hash stored; the sender scoped to the report by app.agency_report_sender). Counted right after the token is looked up and
--   judged usable. Past either: {"rate_limited": true}. Answers ad_report_public's keys (the business's display name, logo,
--   colour and built-with, the period, the day the snapshot was taken, its expiry day, the stored numbers, `costs_shown` only
--   with costs) plus the month and the approval day. No id of anything.
-- * Audited as action 'agency_report' on the report ({"report": created|approved|discarded|revoked, the month}); never the
--   token or its hash.
-- No destructive statement, no row removal (removing old snapshots is a follow-up: a hand-pasted delete), no escaped code
-- point; every statement is safe to run twice.

-- ----------------------------------------------------------------------------
-- The plan key: off everywhere (owner (902) ב)
-- ----------------------------------------------------------------------------
with delta as (
  select e.key, e.value as v
    from jsonb_each($delta$
{
  "personal": { "limits": {}, "features": { "agency_reports": false } },
  "basic": { "limits": {}, "features": { "agency_reports": false } },
  "pro": { "limits": {}, "features": { "agency_reports": false } },
  "business": { "limits": {}, "features": { "agency_reports": false } }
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
   set features = jsonb_build_object('agency_reports', false) || coalesce(p.features, '{}'::jsonb)
 where not (coalesce(p.features, '{}'::jsonb) ? 'agency_reports');

-- app.plan_key_defaults: 021716's body plus "agency_reports": false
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
    "agency_reports": false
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
-- The reports
-- ----------------------------------------------------------------------------
create table if not exists app.agency_reports (
  id                 uuid primary key default gen_random_uuid(),
  organization_id    uuid not null references public.organizations (id) on delete cascade,
  month              date not null,
  period_from        date not null,
  period_to          date not null,
  status             text not null default 'draft',
  snapshot           jsonb not null,
  -- the snapshot holds the cost keys (its maker could see costs)
  costs              boolean not null default false,
  created_by         uuid,
  created_at         timestamptz not null default now(),
  approved_by        uuid,
  approved_at        timestamptz,
  discarded_by       uuid,
  discarded_at       timestamptz,
  -- hex SHA-256 of the token; set only on approval, null again once the link is turned off
  token_hash         text unique,
  expires_at         timestamptz,
  revoked_at         timestamptz,
  revoked_by         uuid,
  window_started_at  timestamptz,
  window_count       integer not null default 0,
  constraint agency_reports_status check (status in ('draft', 'approved', 'discarded')),
  constraint agency_reports_month check (extract(day from month) = 1),
  constraint agency_reports_period check (period_from = month and period_from <= period_to
                                          and period_to < (month + interval '1 month')::date),
  constraint agency_reports_shape check (
    (status = 'draft' and approved_at is null and discarded_at is null and token_hash is null and expires_at is null
       and revoked_at is null)
    or (status = 'approved' and approved_at is not null and discarded_at is null and expires_at is not null
       and ((token_hash is null) = (revoked_at is not null)))
    or (status = 'discarded' and discarded_at is not null and approved_at is null and token_hash is null))
);
alter table app.agency_reports enable row level security;
revoke all on app.agency_reports from public, anon, authenticated, service_role;
create index if not exists agency_reports_org_idx on app.agency_reports (organization_id, created_at desc);

-- Views per sender: a fixed set of counters per report (1,024 buckets picked by the scoped keyed IP hash), each counting its
-- 10-minute window and reused by the next one (an update, never a delete). No hash is stored.
create table if not exists app.agency_report_view_counts (
  report_id     uuid not null references app.agency_reports (id) on delete cascade,
  bucket        integer not null check (bucket between 0 and 1023),
  window_start  timestamptz not null,
  views         integer not null,
  primary key (report_id, bucket)
);
alter table app.agency_report_view_counts enable row level security;
revoke all on app.agency_report_view_counts from public, anon, authenticated, service_role;

create or replace function app.agency_report_max() returns integer
language sql immutable
set search_path = ''
as $$ select 20 $$;
revoke all on function app.agency_report_max() from public, anon, authenticated, service_role;

-- The sender, scoped to one report: nothing matches across reports or businesses
create or replace function app.agency_report_sender(p_report uuid, p_hash text) returns text
language sql immutable
set search_path = ''
as $$
  select case when p_hash is null or p_report is null then null
              else encode(sha256(convert_to('agency:' || p_report::text || ':' || p_hash, 'UTF8')), 'hex') end
$$;
revoke all on function app.agency_report_sender(uuid, text) from public, anon, authenticated, service_role;

-- A month a report may be made for, in the business's zone: from 36 months back up to the running month
create or replace function app.agency_report_month_ok(p_org uuid, p_month date) returns boolean
language sql stable security definer
set search_path = ''
as $$
  with z as (
    select ((now() at time zone coalesce((select o.timezone from public.organizations o where o.id = p_org), 'Asia/Jerusalem'))::date) as today
  )
  select p_month is not null
     and extract(day from p_month) = 1
     and p_month <= z.today
     and p_month >= ((z.today - (extract(day from z.today)::integer - 1)) - interval '36 months')::date
    from z
$$;
revoke all on function app.agency_report_month_ok(uuid, date) from public, anon, authenticated, service_role;

-- The one rule for a link: anything else answers "not found"
create or replace function app.agency_report_usable(p_report app.agency_reports) returns boolean
language sql stable security definer
set search_path = ''
as $$
  select p_report.id is not null
     and p_report.status = 'approved'
     and p_report.token_hash is not null
     and p_report.revoked_at is null
     and p_report.expires_at > now()
     and coalesce(app.org_public_pages_open(p_report.organization_id), false)
     and coalesce(app.org_has_feature(p_report.organization_id, 'agency_reports'), false)
$$;
revoke all on function app.agency_report_usable(app.agency_reports) from public, anon, authenticated, service_role;

-- The store: the rights judged again (the costs too, for auth.uid()), the month judged again, the snapshot rebuilt. No link.
-- Granted to authenticated only for the invoker wrapper public.agency_report_create (schema app is not in the API).
create or replace function app.agency_report_store(p_org uuid, p_month date, p_report jsonb) returns uuid
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_tz text;
  v_today date;
  v_to date;
  v_live integer;
  v_id uuid;
  v_costs boolean;
begin
  if p_org is null or not coalesce(app.is_admin(p_org), false) then
    raise exception 'not permitted' using errcode = '42501';
  end if;
  if not coalesce(app.org_writable(p_org), false) then
    raise exception 'the organization is read-only' using errcode = 'P0001', hint = 'org:read_only';
  end if;
  if not coalesce(app.org_has_feature(p_org, 'agency_reports'), false) then
    raise exception 'agency reports are not in this plan' using errcode = 'P0001', hint = 'feature:agency_reports';
  end if;
  if not coalesce(app.org_has_feature(p_org, 'ad_platforms'), false) then
    raise exception 'ad platforms are not in this plan' using errcode = 'P0001', hint = 'feature:ad_platforms';
  end if;
  if not coalesce(app.agency_report_month_ok(p_org, p_month), false) then
    raise exception 'invalid month' using errcode = '22023', hint = 'agency_report:month';
  end if;
  if p_report is null or jsonb_typeof(p_report) <> 'object' or coalesce(p_report ->> 'allowed', '') <> 'true' then
    raise exception 'not permitted' using errcode = '42501';
  end if;
  -- ADS-06 (798) ב: the maker's own right, never the report's say
  v_costs := coalesce(app.can_view_costs(p_org), false);
  select coalesce(o.timezone, 'Asia/Jerusalem') into v_tz from public.organizations o where o.id = p_org;
  v_today := (now() at time zone v_tz)::date;
  v_to := least((p_month + interval '1 month')::date - 1, v_today);

  perform pg_advisory_xact_lock(hashtextextended('agency_reports:' || p_org::text, 0));
  select count(*) into v_live from app.agency_reports r
   where r.organization_id = p_org
     and (r.status = 'draft' or (r.status = 'approved' and r.token_hash is not null and r.expires_at > now()));
  if v_live >= app.agency_report_max() then
    raise exception 'too many live reports' using errcode = 'P0001', hint = 'agency_report:max';
  end if;

  insert into app.agency_reports (organization_id, month, period_from, period_to, status, snapshot, costs, created_by, created_at)
  values (p_org, p_month, p_month, v_to, 'draft', app.ad_report_snapshot(p_report, v_costs), v_costs, auth.uid(), now())
  returning id into v_id;
  insert into public.audit_log (organization_id, actor_id, action, entity_type, entity_id, changes)
  values (p_org, auth.uid(), 'agency_report', 'agency_reports', v_id,
          jsonb_build_object('report', 'created', 'month', p_month, 'costs', v_costs));
  return v_id;
end;
$$;
revoke all on function app.agency_report_store(uuid, date, jsonb) from public, anon, authenticated, service_role;
grant execute on function app.agency_report_store(uuid, date, jsonb) to authenticated;

-- A new draft for a month, in the owner's or admin's own session: the report is read under the caller's rights (security
-- INVOKER) for the month's bounds in the business's zone, then kept as a snapshot by the store
create or replace function public.agency_report_create(p_org uuid, p_month date) returns uuid
language plpgsql volatile security invoker
set search_path = ''
as $$
declare
  v_tz text;
  v_report jsonb;
begin
  if p_org is null or not coalesce(app.is_admin(p_org), false) then
    raise exception 'not permitted' using errcode = '42501';
  end if;
  if not coalesce(app.org_has_feature(p_org, 'agency_reports'), false) then
    raise exception 'agency reports are not in this plan' using errcode = 'P0001', hint = 'feature:agency_reports';
  end if;
  if p_month is null or extract(day from p_month) <> 1 then
    raise exception 'invalid month' using errcode = '22023', hint = 'agency_report:month';
  end if;
  select coalesce(o.timezone, 'Asia/Jerusalem') into v_tz from public.organizations o where o.id = p_org;
  v_tz := coalesce(v_tz, 'Asia/Jerusalem');
  v_report := public.report_ad_performance(p_org, (p_month::timestamp at time zone v_tz),
                                           ((p_month + interval '1 month')::timestamp at time zone v_tz));
  if coalesce(v_report ->> 'allowed', '') <> 'true' then
    if not coalesce(app.org_has_feature(p_org, 'ad_platforms'), false) then
      raise exception 'ad platforms are not in this plan' using errcode = 'P0001', hint = 'feature:ad_platforms';
    end if;
    raise exception 'not permitted' using errcode = '42501';
  end if;
  return app.agency_report_store(p_org, p_month, v_report);
end;
$$;
revoke all on function public.agency_report_create(uuid, date) from public, anon;
grant execute on function public.agency_report_create(uuid, date) to authenticated;

-- The approval: a draft becomes the report that goes out, and only now gets its link (shown once)
create or replace function public.agency_report_approve(p_org uuid, p_report uuid, p_days integer default 90) returns jsonb
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_row app.agency_reports;
  v_token text;
  v_expires timestamptz;
begin
  if p_org is null or p_report is null or not coalesce(app.is_admin(p_org), false) then
    raise exception 'not permitted' using errcode = '42501';
  end if;
  if not coalesce(app.org_writable(p_org), false) then
    raise exception 'the organization is read-only' using errcode = 'P0001', hint = 'org:read_only';
  end if;
  if not coalesce(app.org_has_feature(p_org, 'agency_reports'), false) then
    raise exception 'agency reports are not in this plan' using errcode = 'P0001', hint = 'feature:agency_reports';
  end if;
  if not coalesce(app.ad_report_link_days_ok(p_days), false) then
    raise exception 'invalid lifetime' using errcode = '22023', hint = 'ad_report_link:days';
  end if;
  select * into v_row from app.agency_reports r where r.organization_id = p_org and r.id = p_report for update;
  if v_row.id is null then
    raise exception 'report not found' using errcode = 'P0002';
  end if;
  if v_row.status <> 'draft' then
    raise exception 'the report is not a draft' using errcode = 'P0001', hint = 'agency_report:not_draft';
  end if;
  -- costs go out only with the approval of someone who may see them
  if v_row.costs and not coalesce(app.can_view_costs(p_org), false) then
    raise exception 'the report holds costs' using errcode = 'P0001', hint = 'agency_report:costs';
  end if;

  -- 48 random bytes from three UUIDs, base64url: 64 characters
  v_token := translate(
    encode(decode(replace(gen_random_uuid()::text || gen_random_uuid()::text || gen_random_uuid()::text, '-', ''), 'hex'), 'base64'),
    E'+/=\n', '-_');
  v_expires := now() + make_interval(days => p_days);
  update app.agency_reports r
     set status = 'approved', approved_by = auth.uid(), approved_at = now(),
         token_hash = encode(sha256(convert_to(v_token, 'UTF8')), 'hex'), expires_at = v_expires
   where r.id = v_row.id;
  insert into public.audit_log (organization_id, actor_id, action, entity_type, entity_id, changes)
  values (p_org, auth.uid(), 'agency_report', 'agency_reports', v_row.id,
          jsonb_build_object('report', 'approved', 'month', v_row.month, 'days', p_days, 'costs', v_row.costs));
  return jsonb_build_object('token', v_token, 'id', v_row.id, 'expires_at', v_expires);
end;
$$;
revoke all on function public.agency_report_approve(uuid, uuid, integer) from public, anon;
grant execute on function public.agency_report_approve(uuid, uuid, integer) to authenticated;

-- A draft set aside (never sent): owners and admins, whatever the plan or the business's state
create or replace function public.agency_report_discard(p_org uuid, p_report uuid) returns boolean
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_row app.agency_reports;
begin
  if p_org is null or p_report is null or not coalesce(app.is_admin(p_org), false) then
    raise exception 'not permitted' using errcode = '42501';
  end if;
  update app.agency_reports r
     set status = 'discarded', discarded_by = auth.uid(), discarded_at = now()
   where r.organization_id = p_org and r.id = p_report and r.status = 'draft'
  returning * into v_row;
  if v_row.id is null then
    return false;
  end if;
  insert into public.audit_log (organization_id, actor_id, action, entity_type, entity_id, changes)
  values (p_org, auth.uid(), 'agency_report', 'agency_reports', v_row.id, jsonb_build_object('report', 'discarded', 'month', v_row.month));
  return true;
end;
$$;
revoke all on function public.agency_report_discard(uuid, uuid) from public, anon;
grant execute on function public.agency_report_discard(uuid, uuid) to authenticated;

-- An approved report's link turned off, for good: owners and admins, whatever the link's state
create or replace function public.agency_report_revoke(p_org uuid, p_report uuid) returns boolean
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_row app.agency_reports;
begin
  if p_org is null or p_report is null or not coalesce(app.is_admin(p_org), false) then
    raise exception 'not permitted' using errcode = '42501';
  end if;
  update app.agency_reports r
     set token_hash = null, revoked_at = now(), revoked_by = auth.uid(), window_started_at = null, window_count = 0
   where r.organization_id = p_org and r.id = p_report and r.status = 'approved' and r.token_hash is not null
  returning * into v_row;
  if v_row.id is null then
    return false;
  end if;
  insert into public.audit_log (organization_id, actor_id, action, entity_type, entity_id, changes)
  values (p_org, auth.uid(), 'agency_report', 'agency_reports', v_row.id, jsonb_build_object('report', 'revoked', 'month', v_row.month));
  return true;
end;
$$;
revoke all on function public.agency_report_revoke(uuid, uuid) from public, anon;
grant execute on function public.agency_report_revoke(uuid, uuid) to authenticated;

-- The business's reports that were not set aside (the newest 50): the month, the period, the state, whether the link opens
-- and why not. Never the hash or the snapshot.
create or replace function public.agency_reports_list(p_org uuid) returns jsonb
language plpgsql stable security definer
set search_path = ''
as $$
begin
  if p_org is null or not coalesce(app.is_admin(p_org), false) then
    raise exception 'not permitted' using errcode = '42501';
  end if;
  return coalesce((
    select jsonb_agg(jsonb_build_object(
             'id', x.id, 'month', x.month, 'period_from', x.period_from, 'period_to', x.period_to, 'status', x.status,
             'costs', x.costs, 'created_at', x.created_at, 'approved_at', x.approved_at, 'expires_at', x.expires_at,
             'revoked', x.revoked_at is not null, 'usable', app.agency_report_usable(x),
             'reason', case
               when x.status <> 'approved' then null
               when x.revoked_at is not null then 'revoked'
               when x.expires_at <= now() then 'expired'
               when not coalesce(app.org_public_pages_open(p_org), false) then 'pages_closed'
               when not coalesce(app.org_has_feature(p_org, 'agency_reports'), false) then 'feature_off'
             end) order by x.created_at desc, x.id)
      from (select * from app.agency_reports r
             where r.organization_id = p_org and r.status <> 'discarded'
             order by r.created_at desc, r.id limit 50) x), '[]'::jsonb);
end;
$$;
revoke all on function public.agency_reports_list(uuid) from public, anon;
grant execute on function public.agency_reports_list(uuid) to authenticated;

-- The answer a report gives, in ad_report_public's shape plus the month and the approval day (shared by the page and the
-- app's preview)
create or replace function app.agency_report_answer(p_row app.agency_reports) returns jsonb
language plpgsql stable security definer
set search_path = ''
as $$
declare
  v_org public.organizations;
  v_tz text;
  v_built_with boolean;
begin
  select * into v_org from public.organizations o where o.id = p_row.organization_id;
  v_tz := coalesce(v_org.timezone, 'Asia/Jerusalem');
  begin
    v_built_with := coalesce(app.show_built_with(p_row.organization_id), true);
  exception when others then
    v_built_with := true;
  end;
  return jsonb_build_object(
    'business', jsonb_build_object('display_name', v_org.name),
    'brand', jsonb_build_object('logo', v_org.logo_path, 'color', v_org.brand_color),
    'built_with', v_built_with,
    'currency', 'ILS',
    'month', p_row.month,
    'period', jsonb_build_object('from', p_row.period_from, 'to', p_row.period_to),
    'taken_on', (p_row.created_at at time zone v_tz)::date,
    'approved_on', case when p_row.approved_at is not null then (p_row.approved_at at time zone v_tz)::date end,
    'expires_on', case when p_row.expires_at is not null then (p_row.expires_at at time zone v_tz)::date end,
    'totals', p_row.snapshot -> 'totals',
    'campaigns', coalesce(p_row.snapshot -> 'campaigns', '[]'::jsonb),
    'ads', coalesce(p_row.snapshot -> 'ads', '[]'::jsonb),
    'platforms', coalesce(p_row.snapshot -> 'platforms', '[]'::jsonb))
    || case when coalesce((p_row.snapshot -> 'totals') ? 'cost', false) then jsonb_build_object('costs_shown', true)
            else '{}'::jsonb end;
end;
$$;
revoke all on function app.agency_report_answer(app.agency_reports) from public, anon, authenticated, service_role;

-- The app's preview of one report (a draft before approval, or what went out): owners and admins; a snapshot with costs only
-- to someone who may see costs
create or replace function public.agency_report_preview(p_org uuid, p_report uuid) returns jsonb
language plpgsql stable security definer
set search_path = ''
as $$
declare
  v_row app.agency_reports;
begin
  if p_org is null or p_report is null or not coalesce(app.is_admin(p_org), false) then
    raise exception 'not permitted' using errcode = '42501';
  end if;
  select * into v_row from app.agency_reports r where r.organization_id = p_org and r.id = p_report and r.status <> 'discarded';
  if v_row.id is null then
    raise exception 'report not found' using errcode = 'P0002';
  end if;
  if v_row.costs and not coalesce(app.can_view_costs(p_org), false) then
    raise exception 'the report holds costs' using errcode = 'P0001', hint = 'agency_report:costs';
  end if;
  return app.agency_report_answer(v_row) || jsonb_build_object('status', v_row.status);
end;
$$;
revoke all on function public.agency_report_preview(uuid, uuid) from public, anon;
grant execute on function public.agency_report_preview(uuid, uuid) to authenticated;

-- ----------------------------------------------------------------------------
-- The page
-- ----------------------------------------------------------------------------
create or replace function public.agency_report_public(p_token text, p_ip_hash text default null) returns jsonb
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_row app.agency_reports;
  v_count integer;
  v_bucket integer;
  v_views integer;
begin
  if coalesce(p_token, '') !~ '^[A-Za-z0-9_-]{64}$' then
    raise exception 'report not found' using errcode = 'P0002';
  end if;
  select * into v_row from app.agency_reports r where r.token_hash = encode(sha256(convert_to(p_token, 'UTF8')), 'hex');
  if not found or not app.agency_report_usable(v_row) then
    raise exception 'report not found' using errcode = 'P0002';
  end if;

  -- 120 views per report in 10 minutes; counted (one row update) before anything else is read
  update app.agency_reports r
     set window_started_at = case when r.window_started_at > now() - interval '10 minutes' then r.window_started_at else now() end,
         window_count = case when r.window_started_at > now() - interval '10 minutes' then r.window_count + 1 else 1 end
   where r.id = v_row.id
  returning r.window_count into v_count;
  if v_count > 120 then
    return jsonb_build_object('rate_limited', true);
  end if;
  -- FXS-11: 60 views per sender in 10 minutes, by the server's keyed IP hash scoped to this report
  if p_ip_hash is not null then
    v_bucket := ((hashtextextended(app.agency_report_sender(v_row.id, p_ip_hash), 0) % 1024) + 1024) % 1024;
    insert into app.agency_report_view_counts as vc (report_id, bucket, window_start, views)
    values (v_row.id, v_bucket, now(), 1)
    on conflict (report_id, bucket) do update
      set window_start = case when vc.window_start > now() - interval '10 minutes' then vc.window_start else now() end,
          views = case when vc.window_start > now() - interval '10 minutes' then vc.views + 1 else 1 end
    returning vc.views into v_views;
    if v_views > 60 then
      return jsonb_build_object('rate_limited', true);
    end if;
  end if;

  return app.agency_report_answer(v_row);
end;
$$;
revoke all on function public.agency_report_public(text, text) from public, anon, authenticated;
grant execute on function public.agency_report_public(text, text) to service_role;
