-- =============================================================================
-- GOL-05: forecast categories the rep sets on a deal, and a leaderboard for an office screen
-- =============================================================================
-- "קטגוריות תחזית שהנציג קובע לעסקה (בטוח, סביר, אפשרי), ולוח תוצאות לתצוגה על מסך במשרד".
--
-- * deals.forecast_category: null | commit (בטוח) | likely (סביר) | possible (אפשרי), set by whoever may edit the deal
--   (the deals policies decide; column grants). A person's new or changed non-null value needs the plan key (invoker trigger
--   deals_forecast_category, current_user = authenticated: a person's write only; hint feature:forecast_categories);
--   clearing never does. Server writers (automations, imports, merges) are not judged. Audited and emitted like every deal
--   column. Mirrored by FORECAST_CATEGORIES in src/features/forecast-categories/categories.ts.
-- * public.forecast_leaderboard(org, period month|quarter|year): security INVOKER, so RLS decides what is counted: the
--   deals the caller reads (custom roles, pipeline rules and shares included), never an amount they may not see. Per
--   owner: won deals and their value whose closed_at falls in the current period of the business zone (report_revenue's
--   won rule; keep in step), and the value of open deals by forecast category whose expected close date is before the
--   period's end or not set. `partial` is true when the caller reads fewer such deals than the business holds
--   (app.forecast_leaderboard_count, definer, members only, a count only; the screen then says the board shows only what
--   the caller may see; as COL-01's partial rule, that some rows are hidden is knowable, accepted). `{allowed:false}`
--   without the key or for a non-member. set jit = off (large invoker report under RLS).
-- * Plan key `forecast_categories` (a new capability of wave 5; OFF in every plan until the owner assigns it, question 902;
--   app.plan_key_defaults off). Mirrored by PLAN_VALUES / PLAN_KEY_FALLBACK in src/lib/plan-keys.ts.
-- No destructive statement, no row removal, no escaped code point; every statement is safe to run twice.

-- ----------------------------------------------------------------------------
-- The plan key: off in every plan (question 902)
-- ----------------------------------------------------------------------------
with delta as (
  select e.key, e.value as v
    from jsonb_each($delta$
{
  "personal": { "limits": {}, "features": { "forecast_categories": false } },
  "basic": { "limits": {}, "features": { "forecast_categories": false } },
  "pro": { "limits": {}, "features": { "forecast_categories": false } },
  "business": { "limits": {}, "features": { "forecast_categories": false } }
}
$delta$::jsonb) e
)
update public.plans p
   set limits = p.limits || (d.v -> 'limits'),
       features = p.features || (d.v -> 'features')
  from delta d
 where p.key = d.key
   and not (coalesce(p.features, '{}'::jsonb) ? 'forecast_categories');

update public.plans p
   set features = jsonb_build_object('forecast_categories', false) || coalesce(p.features, '{}'::jsonb)
 where not (coalesce(p.features, '{}'::jsonb) ? 'forecast_categories');

-- app.plan_key_defaults: 021662's body plus "forecast_categories": false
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
    "forecast_categories": false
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
-- The deal's category
-- ----------------------------------------------------------------------------
alter table public.deals add column if not exists forecast_category text;
-- added not valid here and validated in the next migration file (RVW-136: a validate in the same file scans under the
-- add's ACCESS EXCLUSIVE lock)
do $$
begin
  if not exists (select 1 from pg_constraint where conrelid = 'public.deals'::regclass and conname = 'deals_forecast_category_check') then
    alter table public.deals add constraint deals_forecast_category_check
      check (forecast_category is null or forecast_category in ('commit', 'likely', 'possible')) not valid;
  end if;
end;
$$;
grant insert (forecast_category), update (forecast_category) on public.deals to authenticated;

-- A person's new or changed category needs the key; clearing never does. Invoker: current_user tells a person's write.
create or replace function app.deals_forecast_category() returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if current_user = 'authenticated' and new.forecast_category is not null
     and (tg_op = 'INSERT' or new.forecast_category is distinct from old.forecast_category)
     and app.is_member(new.organization_id)
     and not app.org_has_feature(new.organization_id, 'forecast_categories') then
    raise exception 'forecast categories are not in the plan' using errcode = 'P0001', hint = 'feature:forecast_categories';
  end if;
  return new;
end;
$$;
revoke all on function app.deals_forecast_category() from public, anon;
grant execute on function app.deals_forecast_category() to authenticated;

create or replace trigger deals_forecast_category before insert or update of forecast_category on public.deals
  for each row execute function app.deals_forecast_category();

create index if not exists deals_forecast_open_idx on public.deals (organization_id, forecast_category)
  where status = 'open' and deleted_at is null and forecast_category is not null;

-- ----------------------------------------------------------------------------
-- The leaderboard
-- ----------------------------------------------------------------------------
-- How many deals the board would count for the whole business (a count only, for the partial rule). Members only. It takes
-- the period, not a window, and works out the same window as public.forecast_leaderboard (review: a member cannot slice
-- arbitrary windows); keep the two in step.
create or replace function app.forecast_leaderboard_count(p_org uuid, p_period text)
returns bigint
language sql stable security definer
set search_path = ''
as $$
  with w as (
    select date_trunc(p_period, now() at time zone tz.name) as start_at, tz.name
      from (select coalesce((select o.timezone from public.organizations o where o.id = p_org), 'Asia/Jerusalem') as name) tz
     where p_period in ('month', 'quarter', 'year')
  ), b as (
    select w.start_at at time zone w.name as from_at,
           (w.start_at + case p_period when 'month' then interval '1 month' when 'quarter' then interval '3 months' else interval '1 year' end) as next_at,
           w.name
      from w
  )
  select case when app.is_member(p_org) then (
    select count(*) from public.deals d, b
     where d.organization_id = p_org and d.deleted_at is null
       and ((d.status = 'won' and d.closed_at >= b.from_at and d.closed_at < b.next_at at time zone b.name)
         or (d.status = 'open' and d.forecast_category is not null and (d.expected_close_date is null or d.expected_close_date < b.next_at::date)))
  ) end
$$;
revoke all on function app.forecast_leaderboard_count(uuid, text) from public, anon;
grant execute on function app.forecast_leaderboard_count(uuid, text) to authenticated;

create or replace function public.forecast_leaderboard(p_org uuid, p_period text default 'month')
returns jsonb
language plpgsql stable
set search_path = ''
set jit = off
as $$
declare
  v_tz text;
  v_start timestamp;
  v_next timestamp;
  v_from timestamptz;
  v_to timestamptz;
  v_seen bigint;
  v_all bigint;
  v_rows jsonb;
begin
  if p_period is null or p_period not in ('month', 'quarter', 'year') then
    raise exception 'unknown period' using errcode = '22023', hint = 'leaderboard:period';
  end if;
  if not app.is_member(p_org) or not app.org_has_feature(p_org, 'forecast_categories') then
    return jsonb_build_object('allowed', false);
  end if;
  v_tz := coalesce((select o.timezone from public.organizations o where o.id = p_org), 'Asia/Jerusalem');
  v_start := date_trunc(p_period, now() at time zone v_tz);
  v_next := v_start + case p_period when 'month' then interval '1 month' when 'quarter' then interval '3 months' else interval '1 year' end;
  v_from := v_start at time zone v_tz;
  v_to := v_next at time zone v_tz;

  with scope as (
    select d.owner_id, d.status, d.amount_agorot, d.forecast_category
      from public.deals d
     where d.organization_id = p_org and d.deleted_at is null
       and ((d.status = 'won' and d.closed_at >= v_from and d.closed_at < v_to)
         or (d.status = 'open' and d.forecast_category is not null and (d.expected_close_date is null or d.expected_close_date < v_next::date)))
  ), per_owner as (
    select s.owner_id,
           count(*) filter (where s.status = 'won') as won_deals,
           coalesce(sum(s.amount_agorot) filter (where s.status = 'won'), 0) as won_amount,
           coalesce(sum(s.amount_agorot) filter (where s.status = 'open' and s.forecast_category = 'commit'), 0) as commit_amount,
           coalesce(sum(s.amount_agorot) filter (where s.status = 'open' and s.forecast_category = 'likely'), 0) as likely_amount,
           coalesce(sum(s.amount_agorot) filter (where s.status = 'open' and s.forecast_category = 'possible'), 0) as possible_amount,
           count(*) filter (where s.status = 'open') as open_deals,
           count(*) as counted
      from scope s
     group by s.owner_id
  )
  select coalesce(sum(o.counted), 0),
         coalesce(jsonb_agg(jsonb_build_object(
           'owner_id', o.owner_id,
           'name', p.full_name,
           'won_deals', o.won_deals,
           'won_amount', o.won_amount,
           'commit_amount', o.commit_amount,
           'likely_amount', o.likely_amount,
           'possible_amount', o.possible_amount,
           'open_deals', o.open_deals)
           order by o.won_amount desc, o.won_deals desc, o.commit_amount desc, p.full_name nulls last, o.owner_id), '[]'::jsonb)
    into v_seen, v_rows
    from per_owner o
    left join public.profiles p on p.id = o.owner_id;

  v_all := app.forecast_leaderboard_count(p_org, p_period);
  return jsonb_build_object(
    'allowed', true,
    'period', p_period,
    'period_start', v_start::date,
    'period_end', (v_next - interval '1 day')::date,
    'partial', coalesce(v_seen < v_all, false),
    'rows', v_rows);
end;
$$;
revoke all on function public.forecast_leaderboard(uuid, text) from public, anon;
grant execute on function public.forecast_leaderboard(uuid, text) to authenticated;

notify pgrst, 'reload schema';
