-- =============================================================================
-- Wave 5 plan keys (owner's answer (967), 27 December 2026)
-- =============================================================================
-- (967) א: Hebrew dates (`hebrew_dates`) in every plan (the hidden free plan too: a display capability).
-- (967) ב, basic and up: bulk_price_update, coupons, stage_checklists, call_scripts, nps_surveys, referral_links, expenses,
--   quote_alternatives, knowledge_base, campaigns, booking_waitlist, booking_deposits, cancellation_policy, group_classes.
-- (967) ג, pro and up: customer_prices, forecast_categories, order_delivery, commissions, projects, time_tracking, tickets,
--   customer_portal, group_balance.
-- app.plan_key_defaults() is unchanged (each of these keys stays false for a plan that does not hold it; its latest body is
-- 021716's). The unit test plan-keys reads this file's delta (PLAN_VALUES).
-- public.plans_public: 021696's body (the latest) with the closed landing list following PLAN_CAPABILITIES' built, non-core
-- keys again: quote_alternatives, group_balance, order_delivery (new capability entries), stage_checklists, call_scripts,
-- forecast_categories, customer_portal, booking_waitlist, cancellation_policy, group_classes (flipped to built). Nothing else
-- changed (no new field, table, argument or grant; the grants re-asserted). booking_deposits stays off the list while payment
-- links wait for a real provider (lead's choice).
-- Plan rows are platform configuration (a few rows). No destructive statement, no escaped code point; safe to run twice.

with delta as (
  select e.key, e.value as v
    from jsonb_each($delta$
{
  "personal": {
    "limits": {},
    "features": {
      "hebrew_dates": true,
      "bulk_price_update": false,
      "coupons": false,
      "stage_checklists": false,
      "call_scripts": false,
      "nps_surveys": false,
      "referral_links": false,
      "expenses": false,
      "quote_alternatives": false,
      "knowledge_base": false,
      "campaigns": false,
      "booking_waitlist": false,
      "booking_deposits": false,
      "cancellation_policy": false,
      "group_classes": false,
      "customer_prices": false,
      "forecast_categories": false,
      "order_delivery": false,
      "commissions": false,
      "projects": false,
      "time_tracking": false,
      "tickets": false,
      "customer_portal": false,
      "group_balance": false
    }
  },
  "basic": {
    "limits": {},
    "features": {
      "hebrew_dates": true,
      "bulk_price_update": true,
      "coupons": true,
      "stage_checklists": true,
      "call_scripts": true,
      "nps_surveys": true,
      "referral_links": true,
      "expenses": true,
      "quote_alternatives": true,
      "knowledge_base": true,
      "campaigns": true,
      "booking_waitlist": true,
      "booking_deposits": true,
      "cancellation_policy": true,
      "group_classes": true,
      "customer_prices": false,
      "forecast_categories": false,
      "order_delivery": false,
      "commissions": false,
      "projects": false,
      "time_tracking": false,
      "tickets": false,
      "customer_portal": false,
      "group_balance": false
    }
  },
  "pro": {
    "limits": {},
    "features": {
      "hebrew_dates": true,
      "bulk_price_update": true,
      "coupons": true,
      "stage_checklists": true,
      "call_scripts": true,
      "nps_surveys": true,
      "referral_links": true,
      "expenses": true,
      "quote_alternatives": true,
      "knowledge_base": true,
      "campaigns": true,
      "booking_waitlist": true,
      "booking_deposits": true,
      "cancellation_policy": true,
      "group_classes": true,
      "customer_prices": true,
      "forecast_categories": true,
      "order_delivery": true,
      "commissions": true,
      "projects": true,
      "time_tracking": true,
      "tickets": true,
      "customer_portal": true,
      "group_balance": true
    }
  },
  "business": {
    "limits": {},
    "features": {
      "hebrew_dates": true,
      "bulk_price_update": true,
      "coupons": true,
      "stage_checklists": true,
      "call_scripts": true,
      "nps_surveys": true,
      "referral_links": true,
      "expenses": true,
      "quote_alternatives": true,
      "knowledge_base": true,
      "campaigns": true,
      "booking_waitlist": true,
      "booking_deposits": true,
      "cancellation_policy": true,
      "group_classes": true,
      "customer_prices": true,
      "forecast_categories": true,
      "order_delivery": true,
      "commissions": true,
      "projects": true,
      "time_tracking": true,
      "tickets": true,
      "customer_portal": true,
      "group_balance": true
    }
  }
}
$delta$::jsonb) e
)
update public.plans p
   set limits = p.limits || (d.v -> 'limits'),
       features = p.features || (d.v -> 'features')
  from delta d
 where p.key = d.key
   and (p.limits, p.features) is distinct from (p.limits || (d.v -> 'limits'), p.features || (d.v -> 'features'));

-- (967) א: the hidden free plan holds Hebrew dates too
update public.plans p
   set features = coalesce(p.features, '{}'::jsonb) || '{"hebrew_dates": true}'::jsonb
 where p.key = 'free'
   and coalesce(p.features, '{}'::jsonb) is distinct from coalesce(p.features, '{}'::jsonb) || '{"hebrew_dates": true}'::jsonb;

-- public.plans_public: 021696's body; the closed landing list re-ordered to PLAN_CAPABILITIES with the keys named above
-- (test 344's pin)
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
              'products', 'discounts', 'customer_prices', 'bulk_price_update', 'coupons', 'quotes', 'quote_reminders',
              'quote_alternatives', 'documents', 'payments', 'collection', 'balances', 'group_balance', 'booking_page',
              'booking_team_pages', 'business_card', 'public_page', 'prefill_links', 'qr_codes', 'site_widget', 'money_waiting',
              'daily_digest', 'instant_reply', 'goals', 'campaign_costs', 'punch_cards', 'recurring_billing', 'recurring_auto_charge',
              'segments', 'campaigns', 'auto_reassign', 'lead_distribution', 'meta_leads', 'email_inbound', 'email_tracking',
              'meeting_reminders', 'signatures', 'sms', 'review_requests', 'hebrew_dates', 'nps_surveys', 'referral_links', 'orders',
              'order_delivery', 'projects', 'time_tracking', 'webhook_intake', 'api_access', 'custom_reports', 'dashboards',
              'goals_per_rep', 'custom_roles', 'record_sharing', 'accountant_access', 'expenses', 'stage_checklists', 'call_scripts',
              'forecast_categories', 'commissions', 'tickets', 'knowledge_base', 'customer_portal', 'booking_waitlist',
              'cancellation_policy', 'group_classes', 'granular_permissions', 'validation_rules', 'computed_fields', 'approvals',
              'branches', 'automation_flows', 'view_seats', 'remove_built_with'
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
