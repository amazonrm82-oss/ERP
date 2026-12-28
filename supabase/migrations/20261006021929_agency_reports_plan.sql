-- =============================================================================
-- CHN-02 plan key, the owner's answer of 28 December 2026: (1014) ב
-- =============================================================================
-- (1014) ב: `agency_reports` (the monthly report to a client) in pro and business; off in personal and basic (and in the hidden
-- free plan, which keeps 021907's false). app.plan_key_defaults() is unchanged (false for a plan that does not hold it; its
-- latest body is _shared_inbox.sql's). The unit test plan-keys reads this file's delta (PLAN_VALUES).
-- public.plans_public: 021925's body (the latest: 021851's with 'shared_inbox' after 'email_inbound') with 'agency_reports' added
-- to the closed landing list after 'group_classes',
-- where PLAN_CAPABILITIES lists it (now built). Nothing else changed (no new field, table, argument or grant; the grants
-- re-asserted). Limited to this one key so it combines with the other wave 5 keys.
-- Plan rows are platform configuration (a few rows). No destructive statement, no escaped code point; safe to run twice.

with delta as (
  select e.key, e.value as v
    from jsonb_each($delta$
{
  "personal": { "limits": {}, "features": { "agency_reports": false } },
  "basic": { "limits": {}, "features": { "agency_reports": false } },
  "pro": { "limits": {}, "features": { "agency_reports": true } },
  "business": { "limits": {}, "features": { "agency_reports": true } }
}
$delta$::jsonb) e
)
update public.plans p
   set limits = p.limits || (d.v -> 'limits'),
       features = p.features || (d.v -> 'features')
  from delta d
 where p.key = d.key
   and (p.limits, p.features) is distinct from (p.limits || (d.v -> 'limits'), p.features || (d.v -> 'features'));

-- public.plans_public: 021851's body; 'agency_reports' added to the closed landing list (test 344's pin)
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
              'segments', 'campaigns', 'auto_reassign', 'lead_distribution', 'meta_leads', 'email_inbound', 'shared_inbox', 'email_tracking',
              'meeting_reminders', 'signatures', 'sms', 'review_requests', 'hebrew_dates', 'nps_surveys', 'referral_links', 'orders',
              'order_delivery', 'projects', 'time_tracking', 'webhook_intake', 'api_access', 'custom_reports', 'dashboards',
              'goals_per_rep', 'custom_roles', 'record_sharing', 'accountant_access', 'expenses', 'stage_checklists', 'call_scripts',
              'forecast_categories', 'commissions', 'tickets', 'knowledge_base', 'customer_portal', 'booking_waitlist',
              'cancellation_policy', 'group_classes', 'agency_reports', 'granular_permissions', 'validation_rules', 'computed_fields', 'approvals',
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
