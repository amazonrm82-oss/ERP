-- RPT-04 follow-up (weekly review RVW-154 ג): the custom-reports quota on the plan page.
-- public.org_plan_usage is 021249's body (the latest definition) plus one row: `max_custom_reports` while the plan has the
-- `custom_reports` flag, as view seats are listed while the plan has `view_seats` (a null limit = no cap, shown as such).
-- `used` counts every public.custom_reports row of the business, exactly what the quota trigger app.custom_reports_quota
-- (021411) counts. Nothing else changes; create or replace only, safe to run twice; grants as 021249 states them.

-- ----------------------------------------------------------------------------
-- Plan and usage: 021249's body, plus the business's custom reports while the plan has them
-- ----------------------------------------------------------------------------
create or replace function public.org_plan_usage(p_org uuid) returns jsonb
language plpgsql stable security definer
set search_path = ''
as $$
declare
  v_result jsonb;
begin
  if not app.is_member(p_org) then
    raise exception 'not a member of this organization' using errcode = '42501';
  end if;

  select jsonb_build_object(
    'plan_key', s.plan_key,
    'plan_name', p.name_he,
    'status', s.status,
    'trial_ends_at', s.trial_ends_at,
    'seats', s.seats,
    'usage', jsonb_build_array(
      jsonb_build_object('key', 'max_users', 'limit', app.org_limit(p_org, 'max_users'),
        'used', (select count(*) from public.memberships m
                  where m.organization_id = p_org and m.status = 'active' and m.seat_type = 'full')),
      jsonb_build_object('key', 'max_records', 'limit', app.org_limit(p_org, 'max_records'),
        'used', coalesce((select u.records_count from public.org_usage u where u.organization_id = p_org), 0)),
      jsonb_build_object('key', 'max_pipelines', 'limit', app.org_limit(p_org, 'max_pipelines'),
        'used', (select count(*) from public.pipelines pl where pl.organization_id = p_org and pl.deleted_at is null)),
      jsonb_build_object('key', 'max_forms', 'limit', app.org_limit(p_org, 'max_forms'),
        'used', (select count(*) from public.forms f where f.organization_id = p_org and f.kind = 'form')),
      jsonb_build_object('key', 'max_active_automations', 'limit', app.org_limit(p_org, 'max_active_automations'),
        'used', (select count(*) from public.automations a where a.organization_id = p_org and a.is_active)),
      jsonb_build_object('key', 'storage_gb', 'limit', app.org_limit(p_org, 'storage_gb'),
        'used', round(coalesce((select sum(fl.size_bytes) from public.files fl where fl.organization_id = p_org), 0) / 1073741824.0, 3)),
      jsonb_build_object('key', 'max_products', 'limit', app.org_limit(p_org, 'max_products'),
        'used', (select count(*) from public.products pr where pr.organization_id = p_org)),
      jsonb_build_object('key', 'max_price_lists', 'limit', app.org_limit(p_org, 'max_price_lists'),
        'used', (select count(*) from public.price_lists pli where pli.organization_id = p_org)),
      -- AUT-07: this month's counted automation runs (the month in the business's time zone)
      jsonb_build_object('key', 'max_automation_runs_per_month', 'limit', app.org_limit(p_org, 'max_automation_runs_per_month'),
        'used', app.automation_runs_this_month(p_org))
    )
    -- PRM-02: view seats, while the plan has them (limit = per paid seat x active paid seats; null = no limit)
    || case when app.org_has_feature(p_org, 'view_seats') then jsonb_build_array(
         jsonb_build_object('key', 'view_seats', 'limit', app.view_seat_cap(p_org, null),
           'used', (select count(*) from public.memberships m
                     where m.organization_id = p_org and m.status = 'active' and m.seat_type = 'view')))
       else '[]'::jsonb end
    -- (331) א: this month's sent quotes, while the plan has quotes and caps them (no cap = no row)
    || case when app.org_has_feature(p_org, 'quotes') and app.org_limit(p_org, 'max_quotes_per_month') is not null then jsonb_build_array(
         jsonb_build_object('key', 'max_quotes_per_month', 'limit', app.org_limit(p_org, 'max_quotes_per_month'),
           'used', app.quotes_sent_this_month(p_org)))
       else '[]'::jsonb end
    -- RPT-04 (RVW-154 ג): custom reports, while the plan has them (null limit = no cap); counted as the quota trigger
    -- app.custom_reports_quota counts them: every row of the business
    || case when app.org_has_feature(p_org, 'custom_reports') then jsonb_build_array(
         jsonb_build_object('key', 'max_custom_reports', 'limit', app.org_limit(p_org, 'max_custom_reports'),
           'used', (select count(*) from public.custom_reports cr where cr.organization_id = p_org)))
       else '[]'::jsonb end
  )
  into v_result
  from public.subscriptions s
  join public.plans p on p.key = s.plan_key
  where s.organization_id = p_org;

  return v_result;
end;
$$;
revoke all on function public.org_plan_usage(uuid) from public, anon;
grant execute on function public.org_plan_usage(uuid) to authenticated;

notify pgrst, 'reload schema';
