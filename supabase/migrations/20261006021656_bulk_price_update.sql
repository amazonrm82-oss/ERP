-- =============================================================================
-- Bulk price update by percent, with a preview (PL-05, wave 5)
-- =============================================================================
-- SPEC-ADDITIONS 4.3: "a bulk price update: a raise by percent for a category or a price list, with a preview".
--
-- Two INVOKER functions, so the caller's own rights, RLS, column grants and every trigger decide exactly as for a price typed
-- by hand: the audit log (the product's price history, PRD-07), the price-list approval stamps and the catalog restamp
-- (APR-01, app.price_list_lines_pricing_stamp / app.products_price_list_restamp), the lock of a list's VAT setting.
--
--   public.price_bulk_preview(org, target, target_id, percent_bp, rounding) -> jsonb
--     {count, more, fingerprint, skipped_discount, rows: [{id, name, product_id, min_quantity, old_agorot, new_agorot}]}
--   public.price_bulk_apply(org, target, target_id, percent_bp, rounding, fingerprint) -> jsonb {updated}
--
--   target     'category': the products of a category and its sub-categories (two levels, PRD-04) that are not archived;
--              their own price (products.price_agorot). 'price_list': the FIXED-price lines of a price list
--              (price_list_lines.price_agorot); a line that is a percentage off the product's price is left as it is
--              (counted in skipped_discount: it follows the product's price by itself).
--   percent_bp the change in basis points, -5000..10000 (-50% .. +100%), not 0 (hint 'price_bulk:percent').
--   rounding   'agora': new = old x (10000 + bp) / 10000, half up to the agora; 'shekel': then half up to the whole shekel.
--              A price of 0 stays 0; a price that would pass 1,000,000,000,000 agorot is refused (hint 'price_bulk:too_high').
--
-- The preview answers the first 200 rows (`more` when there are others) and a fingerprint of every row it would change
-- (md5 of id:old price, ordered by id). The apply recomputes it first and refuses when the set changed since the preview
-- (hint 'price_bulk:changed'), then updates each row with the caller's session (rows the caller cannot update are refused by
-- RLS: the apply checks that every row changed, else it fails whole, hint 'price_bulk:forbidden'). At most 2,000 rows a call
-- (hint 'price_bulk:too_many'). Rows whose new price equals the old one are left out of both.
--
-- Who: owners, admins and catalog editors (app.can_edit_catalog) of a writable business (42501 otherwise, before anything is
-- read), with the plan key `bulk_price_update` (hint 'feature:bulk_price_update'; OFF in every plan until the owner assigns
-- it, owner question 902), and for a price list also `price_lists`. A category or list of another business answers
-- 'price_bulk:target' like a missing one.
--
-- No destructive statement, no row removal, no escaped code point; every statement is safe to run twice.

-- ----------------------------------------------------------------------------
-- The plan key `bulk_price_update` (PL-05): OFF in every plan until the owner assigns it (owner question 902)
-- ----------------------------------------------------------------------------
with delta as (
  select e.key, e.value as v
    from jsonb_each($delta$
{
  "personal": { "limits": {}, "features": { "bulk_price_update": false } },
  "basic": { "limits": {}, "features": { "bulk_price_update": false } },
  "pro": { "limits": {}, "features": { "bulk_price_update": false } },
  "business": { "limits": {}, "features": { "bulk_price_update": false } }
}
$delta$::jsonb) e
)
update public.plans p
   set limits = p.limits || (d.v -> 'limits'),
       features = p.features || (d.v -> 'features')
  from delta d
 where p.key = d.key
   and not (coalesce(p.features, '{}'::jsonb) ? 'bulk_price_update');

-- Any other plan (the hidden free plan, a plan added in the admin panel) gets the key off; a plan's own value is kept.
update public.plans p
   set features = jsonb_build_object('bulk_price_update', false) || coalesce(p.features, '{}'::jsonb)
 where not (coalesce(p.features, '{}'::jsonb) ? 'bulk_price_update');

-- app.plan_key_defaults: 021655's body plus "bulk_price_update": false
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
    "bulk_price_update": false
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

-- public.plans_public: 021655's body plus 'bulk_price_update' in the closed landing list after 'customer_prices'
-- (built, non-core, PLAN_CAPABILITIES; test 344's pin)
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
              'products', 'discounts', 'customer_prices', 'bulk_price_update', 'quotes', 'quote_reminders', 'documents', 'payments', 'collection', 'balances',
              'booking_page', 'booking_team_pages', 'business_card', 'public_page', 'prefill_links', 'qr_codes', 'site_widget', 'money_waiting',
              'daily_digest',
              'instant_reply', 'goals', 'campaign_costs', 'punch_cards', 'recurring_billing', 'recurring_auto_charge', 'segments', 'auto_reassign',
              'lead_distribution', 'meta_leads', 'email_inbound', 'email_tracking', 'meeting_reminders', 'signatures', 'sms', 'review_requests', 'orders', 'webhook_intake', 'api_access',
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
-- The rule (pure): the new price of one row; = bulkPrice() in src/features/price-lists/bulk.ts (shared fixture
-- tests/unit/fixtures/bulk-prices.json)
-- ----------------------------------------------------------------------------
create or replace function app.price_bulk_new(p_old bigint, p_percent_bp integer, p_rounding text) returns bigint
language sql immutable
set search_path = ''
as $$
  select case
           when p_old is null or p_old < 0 or p_percent_bp is null or p_rounding not in ('agora', 'shekel') then null
           when p_rounding = 'shekel'
             then (floor((floor((p_old::numeric * (10000 + p_percent_bp) * 2 + 10000) / 20000) * 2 + 100) / 200) * 100)::bigint
           else floor((p_old::numeric * (10000 + p_percent_bp) * 2 + 10000) / 20000)::bigint
         end
$$;
revoke all on function app.price_bulk_new(bigint, integer, text) from public, anon;
grant execute on function app.price_bulk_new(bigint, integer, text) to authenticated;

-- ----------------------------------------------------------------------------
-- The rows a call changes, under the caller's RLS (invoker): id, name, product, tier, old and new price
-- ----------------------------------------------------------------------------
create or replace function app.price_bulk_rows(p_org uuid, p_target text, p_target_id uuid, p_percent_bp integer, p_rounding text)
returns table (id uuid, name text, product_id uuid, min_quantity numeric, old_agorot bigint, new_agorot bigint)
language sql stable security invoker
set search_path = ''
as $$
  select x.id, x.name, x.product_id, x.min_quantity, x.old_agorot, x.new_agorot
    from (select p.id, p.name, p.id as product_id, null::numeric as min_quantity, p.price_agorot as old_agorot,
                 app.price_bulk_new(p.price_agorot, p_percent_bp, p_rounding) as new_agorot
            from public.products p
           where p_target = 'category'
             and p.organization_id = p_org and p.archived_at is null
             and p.category_id in (select c.id from public.product_categories c
                                    where c.organization_id = p_org and (c.id = p_target_id or c.parent_id = p_target_id))
          union all
          select l.id, p.name, l.product_id, l.min_quantity, l.price_agorot,
                 app.price_bulk_new(l.price_agorot, p_percent_bp, p_rounding)
            from public.price_list_lines l
            join public.products p on p.organization_id = l.organization_id and p.id = l.product_id
           where p_target = 'price_list'
             and l.organization_id = p_org and l.price_list_id = p_target_id and l.price_agorot is not null) x
   where x.new_agorot is distinct from x.old_agorot
$$;
revoke all on function app.price_bulk_rows(uuid, text, uuid, integer, text) from public, anon;
grant execute on function app.price_bulk_rows(uuid, text, uuid, integer, text) to authenticated;

-- the checks both functions make first, in this order: rights, plan keys, arguments, the target
create or replace function app.price_bulk_check(p_org uuid, p_target text, p_target_id uuid, p_percent_bp integer, p_rounding text)
returns void
language plpgsql stable security invoker
set search_path = ''
as $$
begin
  if p_org is null or not (app.can_edit_catalog(p_org) and app.org_writable(p_org)) then
    raise exception 'not permitted' using errcode = '42501';
  end if;
  if not app.org_has_feature(p_org, 'bulk_price_update') then
    raise exception 'bulk price updates are not in this plan' using errcode = 'P0001', hint = 'feature:bulk_price_update';
  end if;
  if p_target = 'price_list' and not app.org_has_feature(p_org, 'price_lists') then
    raise exception 'price lists are not in this plan' using errcode = 'P0001', hint = 'feature:price_lists';
  end if;
  if p_percent_bp is null or p_percent_bp = 0 or p_percent_bp < -5000 or p_percent_bp > 10000 then
    raise exception 'the percent is out of range' using errcode = 'P0001', hint = 'price_bulk:percent';
  end if;
  if p_rounding is null or p_rounding not in ('agora', 'shekel') or p_target is null or p_target not in ('category', 'price_list') then
    raise exception 'invalid arguments' using errcode = '22023', hint = 'price_bulk:arguments';
  end if;
  if p_target = 'category' and not exists (select 1 from public.product_categories c where c.organization_id = p_org and c.id = p_target_id) then
    raise exception 'no such category' using errcode = 'P0001', hint = 'price_bulk:target';
  end if;
  if p_target = 'price_list' and not exists (select 1 from public.price_lists l where l.organization_id = p_org and l.id = p_target_id) then
    raise exception 'no such price list' using errcode = 'P0001', hint = 'price_bulk:target';
  end if;
end;
$$;
revoke all on function app.price_bulk_check(uuid, text, uuid, integer, text) from public, anon;
grant execute on function app.price_bulk_check(uuid, text, uuid, integer, text) to authenticated;

create or replace function public.price_bulk_preview(p_org uuid, p_target text, p_target_id uuid, p_percent_bp integer, p_rounding text)
returns jsonb
language plpgsql stable security invoker
set search_path = ''
as $$
declare
  v_count integer;
  v_fingerprint text;
  v_rows jsonb;
  v_too_high boolean;
  v_skipped integer := 0;
begin
  perform app.price_bulk_check(p_org, p_target, p_target_id, p_percent_bp, p_rounding);
  select count(*), md5(coalesce(string_agg(r.id::text || ':' || r.old_agorot::text, ',' order by r.id), '')),
         coalesce(bool_or(r.new_agorot > 1000000000000), false)
    into v_count, v_fingerprint, v_too_high
    from app.price_bulk_rows(p_org, p_target, p_target_id, p_percent_bp, p_rounding) r;
  select coalesce(jsonb_agg(jsonb_build_object('id', r.id, 'name', r.name, 'product_id', r.product_id, 'min_quantity', r.min_quantity,
                                               'old_agorot', r.old_agorot, 'new_agorot', r.new_agorot)
                            order by r.name, r.min_quantity nulls first, r.id), '[]'::jsonb)
    into v_rows
    from (select * from app.price_bulk_rows(p_org, p_target, p_target_id, p_percent_bp, p_rounding) r
           order by r.name, r.min_quantity nulls first, r.id limit 200) r;
  if p_target = 'price_list' then
    select count(*) into v_skipped from public.price_list_lines l
     where l.organization_id = p_org and l.price_list_id = p_target_id and l.discount_bp is not null;
  end if;
  return jsonb_build_object('count', v_count, 'more', v_count > 200, 'fingerprint', v_fingerprint, 'too_high', v_too_high,
                            'too_many', v_count > 2000, 'skipped_discount', v_skipped, 'rows', v_rows);
end;
$$;
revoke all on function public.price_bulk_preview(uuid, text, uuid, integer, text) from public, anon;
grant execute on function public.price_bulk_preview(uuid, text, uuid, integer, text) to authenticated;

create or replace function public.price_bulk_apply(p_org uuid, p_target text, p_target_id uuid, p_percent_bp integer, p_rounding text,
                                                   p_fingerprint text)
returns jsonb
language plpgsql security invoker
set search_path = ''
as $$
declare
  v_count integer;
  v_fingerprint text;
  v_too_high boolean;
  v_updated integer;
begin
  perform app.price_bulk_check(p_org, p_target, p_target_id, p_percent_bp, p_rounding);
  -- one bulk update at a time per business and target; a row a person changed meanwhile is not updated, and then the
  -- row count tells (price_bulk:forbidden), so the call fails whole
  perform pg_advisory_xact_lock(hashtextextended('price_bulk:' || p_org::text || ':' || p_target_id::text, 0));
  select count(*), md5(coalesce(string_agg(r.id::text || ':' || r.old_agorot::text, ',' order by r.id), '')),
         coalesce(bool_or(r.new_agorot > 1000000000000), false)
    into v_count, v_fingerprint, v_too_high
    from app.price_bulk_rows(p_org, p_target, p_target_id, p_percent_bp, p_rounding) r;
  if p_fingerprint is null or v_fingerprint is distinct from p_fingerprint then
    raise exception 'the prices changed since the preview' using errcode = 'P0001', hint = 'price_bulk:changed';
  end if;
  if v_count = 0 then
    return jsonb_build_object('updated', 0);
  end if;
  if v_count > 2000 then
    raise exception 'too many prices in one update' using errcode = 'P0001', hint = 'price_bulk:too_many';
  end if;
  if v_too_high then
    raise exception 'a new price is too high' using errcode = 'P0001', hint = 'price_bulk:too_high';
  end if;
  if p_target = 'category' then
    update public.products p set price_agorot = r.new_agorot
      from app.price_bulk_rows(p_org, p_target, p_target_id, p_percent_bp, p_rounding) r
     where p.organization_id = p_org and p.id = r.id and p.price_agorot = r.old_agorot;
  else
    update public.price_list_lines l set price_agorot = r.new_agorot
      from app.price_bulk_rows(p_org, p_target, p_target_id, p_percent_bp, p_rounding) r
     where l.organization_id = p_org and l.id = r.id and l.price_agorot = r.old_agorot;
  end if;
  get diagnostics v_updated = row_count;
  if v_updated <> v_count then
    raise exception 'some prices could not be updated' using errcode = 'P0001', hint = 'price_bulk:forbidden';
  end if;
  return jsonb_build_object('updated', v_updated);
end;
$$;
revoke all on function public.price_bulk_apply(uuid, text, uuid, integer, text, text) from public, anon;
grant execute on function public.price_bulk_apply(uuid, text, uuid, integer, text, text) to authenticated;
