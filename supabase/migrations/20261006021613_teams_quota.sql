-- Plan quota `max_teams` (plans.limits since 014620: personal 0, basic 2, pro and business no cap; a wave 2 key, so a plan
-- that does not hold it falls back to app.plan_key_defaults() = 0). Until now nothing enforced it.
--
-- app.teams_quota (definer, BEFORE INSERT on public.teams): the outsider guard first (RVW-23: a caller the teams write
-- policy refuses, i.e. not app.is_admin, gets RLS's plain 42501 and learns nothing of the plan); a null limit = no cap;
-- else, under a per-business advisory lock, every team of the business is counted and the insert is refused at the limit
-- with P0001 hint `limit:max_teams` (message in src/lib/errors.ts). Only inserts are judged: teams that already exist over
-- the limit (a downgrade, or made before this migration) stay, can be renamed, moved and deleted. A write with no session
-- (server, migration) is judged too, as app.enforce_count_limit judges it.
--
-- public.org_plan_usage is 021597's body (the latest definition) plus one row `max_teams` (always listed, like pipelines).
-- create or replace only, safe to run twice.

create or replace function app.teams_quota()
 returns trigger
 language plpgsql
 security definer
 set search_path to ''
as $function$
declare
  v_limit numeric;
begin
  -- RVW-23: a caller the write policy refuses gets RLS's plain 42501, never this business's quota
  if auth.uid() is not null and not app.is_admin(new.organization_id) then
    return new;
  end if;
  v_limit := app.org_limit(new.organization_id, 'max_teams');
  if v_limit is null then
    return new;
  end if;
  perform pg_advisory_xact_lock(hashtextextended('teams_quota:' || new.organization_id::text, 0));
  if (select count(*) from public.teams t where t.organization_id = new.organization_id) + 1 > v_limit then
    raise exception 'plan limit reached (max_teams = %)', v_limit using errcode = 'P0001', hint = 'limit:max_teams';
  end if;
  return new;
end;
$function$;
revoke all on function app.teams_quota() from public, anon, authenticated;

create or replace trigger teams_quota
  before insert on public.teams
  for each row execute function app.teams_quota();

-- ----------------------------------------------------------------------------
-- Plan and usage: 021597's body, plus the business's teams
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
