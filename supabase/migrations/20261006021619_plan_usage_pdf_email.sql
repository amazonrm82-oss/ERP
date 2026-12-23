-- BIL-01 (completions of waves 1-4, item 7): the plan screen (/settings/plan) also shows the PDF quota of the month and the
-- customer email quotas.
--
-- public.org_plan_usage is 021613's body (the latest definition) plus three rows, each listed only while the plan caps it (a non-null limit, owner (847) ב, like the quotes row):
--   * max_pdf_per_month: this month's counted PDF files, exactly what app.pdf_take counts in app.pdf_months for the month of
--     app.automation_run_month (the business's zone): order and report PDFs only; a quote's PDF is never counted (021249);
--   * max_customer_emails_per_month / max_customer_emails_per_day: MARKETING email counted in app.message_usage_days this month
--     and today, the day in the business's zone (app.intake_zone, as public.job_message_may_send and public.message_usage count
--     it). Service email is never capped by the plan, so it is not shown against these quotas.
-- Nothing else changes; members read the same numbers as before (counts only). create or replace only, safe to run twice.

create or replace function public.org_plan_usage(p_org uuid) returns jsonb
language plpgsql stable security definer
set search_path = ''
as $$
declare
  v_result jsonb;
  v_zone text;
  v_today date;
begin
  if not app.is_member(p_org) then
    raise exception 'not a member of this organization' using errcode = '42501';
  end if;
  -- BIL-01: the business's day, as the email quota counts it
  select app.intake_zone(o.timezone) into v_zone from public.organizations o where o.id = p_org;
  v_today := (now() at time zone coalesce(v_zone, 'Asia/Jerusalem'))::date;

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
      -- teams quota: every team of the business, what app.teams_quota counts (null limit = no cap)
      jsonb_build_object('key', 'max_teams', 'limit', app.org_limit(p_org, 'max_teams'),
        'used', (select count(*) from public.teams tm where tm.organization_id = p_org)),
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
    -- BIL-01, owner (847) ב: this month's counted PDF files (order and report PDFs; app.pdf_take's count), only while the plan caps them
    || case when app.org_limit(p_org, 'max_pdf_per_month') is not null then jsonb_build_array(
         jsonb_build_object('key', 'max_pdf_per_month', 'limit', app.org_limit(p_org, 'max_pdf_per_month'),
           'used', coalesce((select pm.produced from app.pdf_months pm
                              where pm.organization_id = p_org and pm.month = app.automation_run_month(p_org)), 0)))
       else '[]'::jsonb end
    -- BIL-01, owner (847) ב: marketing email to customers this month and today (app.message_usage_days, the business's day), each
    -- only while the plan caps it
    || case when app.org_limit(p_org, 'max_customer_emails_per_month') is not null then jsonb_build_array(
         jsonb_build_object('key', 'max_customer_emails_per_month', 'limit', app.org_limit(p_org, 'max_customer_emails_per_month'),
           'used', coalesce((select sum(d.marketing) from app.message_usage_days d
                              where d.organization_id = p_org and d.channel = 'email'
                                and d.day >= date_trunc('month', v_today)::date and d.day <= v_today), 0)))
       else '[]'::jsonb end
    || case when app.org_limit(p_org, 'max_customer_emails_per_day') is not null then jsonb_build_array(
         jsonb_build_object('key', 'max_customer_emails_per_day', 'limit', app.org_limit(p_org, 'max_customer_emails_per_day'),
           'used', coalesce((select sum(d.marketing) from app.message_usage_days d
                              where d.organization_id = p_org and d.channel = 'email' and d.day = v_today), 0)))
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
