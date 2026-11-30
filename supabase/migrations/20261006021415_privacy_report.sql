-- =============================================================================
-- PRK-05: the periodic privacy report for owners ("דוח פרטיות")
-- =============================================================================
-- Spec (SPEC-ADDITIONS 18.9, PRK-05, wave 4): a periodic report to the business's owners: people with access who have not
-- signed in for a long time, people without two-step verification, the exports made in the period, leads past the retention
-- period (PRV-01) and open privacy requests (PRK-02). Privacy, so every plan, no plan key. In the app only, never by email.
--
-- * The report itself is a page (/settings/privacy/report) for owners and admins, made when they open it, with their own
--   session: members and their two-step verification (listMembers, org_members_mfa), exports (audit_log, RLS: admins),
--   the retention policy's own preview (lead_retention_status / lead_retention_preview, admins), privacy requests (RLS:
--   admins). Only the last sign-in time lives in Supabase Auth, where no session reads it, so it comes through one narrow
--   definer: public.privacy_report_inactive_members(org, days) answers owners and admins only (app.is_admin; anyone else
--   42501), and only the user ids of the business's ACTIVE members whose last sign-in is older than `days` (7..365; default
--   60), with that sign-in's time (null = never signed in). Nothing else of auth.users.
-- * Once a month, a `system` notice to every active owner and admin with five counts only (no names, no record words), the
--   link going to the page (entity_type privacy_report, entity_id the business). The spec's line on sends without a session
--   (SPEC-ADDITIONS 21, "computed for each recipient under their rights") is met because the recipients are owners and
--   admins only, who read every source of the report in full under RLS: the counts are made once per business by the
--   definer app.privacy_report_counts(org) (no grants), over the whole business, which is exactly what each recipient would
--   count with their own session. That function reads: active memberships and auth.users.last_sign_in_at (inactive for 60
--   days or never signed in), auth.mfa_factors (active members without a verified factor), audit_log exports in the last 30
--   days (export, person_export), app.lead_retention_candidates at the business's months while its policy is on (null while
--   off: the notice then leaves that count out), and privacy requests new / verifying / in_progress.
-- * pg_cron crm-privacy-report (hourly at :17) runs app.send_privacy_reports(): the notice is due from 09:00 on the 1st of
--   the month in the business's zone and stays due through the 7th (so a deploy late in a month sends nothing until the next
--   1st); once per business and month in app.privacy_report_months; businesses that are deleted or closed (suspended,
--   cancelled) are skipped; served longest ago first, 200 a run (setting app.privacy_report_limit), a 60 s budget judged
--   after each business, 3 failures a month then skipped with a warning line.
-- Every statement is safe to run twice. No drops, no row removal.

create or replace function public.privacy_report_inactive_members(p_org uuid, p_days integer default 60) returns jsonb
language plpgsql stable security definer
set search_path = ''
as $$
begin
  if auth.uid() is null or p_org is null or not coalesce(app.is_admin(p_org), false) then
    raise exception 'owners and admins only' using errcode = '42501';
  end if;
  if p_days is null or p_days < 7 or p_days > 365 then
    raise exception 'days out of range' using errcode = '22023';
  end if;
  return coalesce((
    select jsonb_agg(jsonb_build_object('user_id', m.user_id, 'last_sign_in_at', u.last_sign_in_at)
                     order by u.last_sign_in_at nulls first, m.user_id)
      from public.memberships m
      left join auth.users u on u.id = m.user_id
     where m.organization_id = p_org and m.status = 'active'
       and (u.last_sign_in_at is null or u.last_sign_in_at < now() - make_interval(days => p_days))), '[]'::jsonb);
end;
$$;
revoke all on function public.privacy_report_inactive_members(uuid, integer) from public, anon;
grant execute on function public.privacy_report_inactive_members(uuid, integer) to authenticated;

-- The notice's counts, over the whole business (see the header for why this equals each recipient's own count)
create or replace function app.privacy_report_counts(p_org uuid) returns jsonb
language plpgsql stable security definer
set search_path = ''
as $$
declare
  v_retention app.lead_retention_settings;
  v_due bigint;
begin
  select * into v_retention from app.lead_retention_settings s where s.organization_id = p_org;
  if coalesce(v_retention.enabled, false) then
    select count(*) into v_due from app.lead_retention_candidates(p_org, now() - make_interval(months => v_retention.months));
  end if;
  return jsonb_build_object(
    'inactive', (select count(*) from public.memberships m left join auth.users u on u.id = m.user_id
                  where m.organization_id = p_org and m.status = 'active'
                    and (u.last_sign_in_at is null or u.last_sign_in_at < now() - interval '60 days')),
    'no_mfa', (select count(*) from public.memberships m
                where m.organization_id = p_org and m.status = 'active'
                  and not exists (select 1 from auth.mfa_factors f where f.user_id = m.user_id and f.status::text = 'verified')),
    'exports', (select count(*) from public.audit_log a
                 where a.organization_id = p_org and a.created_at >= now() - interval '30 days'
                   and a.action in ('export', 'person_export')),
    'retention_due', v_due,
    'open_requests', (select count(*) from public.privacy_requests r
                       where r.organization_id = p_org and r.status in ('new', 'verifying', 'in_progress')));
end;
$$;
revoke all on function app.privacy_report_counts(uuid) from public, anon, authenticated, service_role;

-- The notice's body: counts only
create or replace function app.privacy_report_body(p_counts jsonb) returns text
language sql immutable
set search_path = ''
as $$
  select concat_ws(' · ',
    'לא נכנסו 60 יום: ' || coalesce(p_counts ->> 'inactive', '0'),
    'בלי אימות דו-שלבי: ' || coalesce(p_counts ->> 'no_mfa', '0'),
    'ייצואים ב-30 יום: ' || coalesce(p_counts ->> 'exports', '0'),
    case when p_counts ->> 'retention_due' is not null then 'עברו את תקופת השמירה: ' || (p_counts ->> 'retention_due') end,
    'בקשות פרטיות פתוחות: ' || coalesce(p_counts ->> 'open_requests', '0'))
$$;
revoke all on function app.privacy_report_body(jsonb) from public, anon, authenticated, service_role;

create table if not exists app.privacy_report_months (
  organization_id uuid not null references public.organizations (id) on delete cascade,
  month           date not null,
  done_at         timestamptz,
  failures        integer not null default 0,
  last_attempt_at timestamptz,
  primary key (organization_id, month)
);
alter table app.privacy_report_months enable row level security;
revoke all on app.privacy_report_months from public, anon, authenticated;

create or replace function app.privacy_report_limit() returns integer
language sql stable
set search_path = ''
as $$
  select coalesce(nullif(current_setting('app.privacy_report_limit', true), '')::integer, 200)
$$;
revoke all on function app.privacy_report_limit() from public, anon, authenticated, service_role;

-- The month a business's notice is due for at its local time: from 09:00 on the 1st through the 7th, else null
create or replace function app.privacy_report_month_due(p_local timestamp) returns date
language sql immutable
set search_path = ''
as $$
  select case when extract(day from p_local) between 1 and 7
               and (extract(day from p_local) > 1 or p_local::time >= time '09:00')
              then date_trunc('month', p_local)::date end
$$;
revoke all on function app.privacy_report_month_due(timestamp) from public, anon, authenticated, service_role;

-- p_now: the moment the job judges "due" by (tests only; the cron passes nothing)
create or replace function app.send_privacy_reports(p_orgs uuid[] default null, p_now timestamptz default null) returns integer
language plpgsql security definer
set search_path = ''
as $$
declare
  v_row record;
  v_counts jsonb;
  v_sent integer := 0;
  v_started timestamptz := clock_timestamp();
begin
  for v_row in
    select o.id as organization_id, d.month
      from public.organizations o
      cross join lateral (select app.privacy_report_month_due(coalesce(p_now, now()) at time zone app.intake_zone(o.timezone)) as month) d
      left join app.privacy_report_months s on s.organization_id = o.id and s.month = d.month
      left join lateral (
        select max(x.last_attempt_at) as served_at from app.privacy_report_months x where x.organization_id = o.id) last on true
     where (p_orgs is null or o.id = any (p_orgs))
       and d.month is not null
       and (s.organization_id is null or (s.done_at is null and s.failures < 3))
       and o.deleted_at is null and not app.org_status_closed(o.status)
     order by last.served_at nulls first, o.id
     limit app.privacy_report_limit()
  loop
    begin
      v_counts := app.privacy_report_counts(v_row.organization_id);
      insert into public.notifications (organization_id, user_id, type, title, body, entity_type, entity_id)
      select m.organization_id, m.user_id, 'system', 'דוח פרטיות חודשי', app.privacy_report_body(v_counts),
             'privacy_report', v_row.organization_id
        from public.memberships m
       where m.organization_id = v_row.organization_id and m.status = 'active' and m.role in ('owner', 'admin');
      insert into app.privacy_report_months (organization_id, month, done_at, last_attempt_at)
      values (v_row.organization_id, v_row.month, now(), now())
      on conflict (organization_id, month) do update set done_at = excluded.done_at, last_attempt_at = excluded.last_attempt_at;
      v_sent := v_sent + 1;
    exception when others then
      insert into app.privacy_report_months (organization_id, month, failures, last_attempt_at)
      values (v_row.organization_id, v_row.month, 1, now())
      on conflict (organization_id, month)
        do update set failures = app.privacy_report_months.failures + 1, last_attempt_at = excluded.last_attempt_at;
      raise warning 'privacy report failed for organization %: %', v_row.organization_id, sqlerrm;
    end;
    exit when clock_timestamp() - v_started > interval '60 seconds';
  end loop;
  return v_sent;
end;
$$;
revoke all on function app.send_privacy_reports(uuid[], timestamptz) from public, anon, authenticated, service_role;

do $$
begin
  if exists (select 1 from pg_extension where extname = 'pg_cron') then
    perform cron.schedule('crm-privacy-report', '17 * * * *', 'select app.send_privacy_reports();');
  end if;
end;
$$;

notify pgrst, 'reload schema';
