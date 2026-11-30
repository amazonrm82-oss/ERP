-- =============================================================================
-- PRV-05 / PRK-03 / PRK-05 review and owner's answers 552-559: speed, the privacy officer's read, the view write's own read
-- check, and the monthly notice only when there is something to report
-- =============================================================================
-- Independent review of _sensitive_mode_view_log.sql, _personal_data_access_log.sql and _privacy_report.sql, and the
-- owner's answers of 30 November 2026 (552 א, 553 א, 554 א, 555 א, 557 א keep what was built; 556 ב, 558 ב, 559 ב below):
-- * M1 (speed): public.personal_data_access_log read record_views by first_at, which no index holds (1M rows, 30 days:
--   1.43 s; 366 days would pass the hosted 8 s limit). The views part is now bounded by the indexed `hour` column
--   (first_at stays as a filter: a row's hour is its first_at's hour) and each part takes only the first offset+limit+1
--   rows in index order (record_views (organization_id, hour desc); audit_log_access_idx) before the union, so a page
--   stops early. A person filter has its own index, record_views (organization_id, user_id, hour desc). Test 433 is the
--   bound (500,000 view rows and 100,000 audit entries, analyzed, 366 days).
-- * 559 ב: the audit part is NOT clamped to the plan's audit window (audit_log_days): the access log is a privacy
--   capability and shows up to 366 days on every plan.
-- * 556 ב: the business's ACTIVE privacy officer (PRK-06, app.privacy_officer) also reads the view log and the access log,
--   read only, and nothing else. app.is_privacy_officer(org) (definer, granted to authenticated for the policy; outsider
--   safe: false unless the caller has a role in the business by app.membership_role, so never in a support session, and
--   is the active officer) joins record_views_select. personal_data_access_log is now SECURITY DEFINER (the audit log stays
--   admin-only under its own RLS, so the officer reaches it only through this function): it checks first that the caller
--   is an owner or admin (app.is_admin) or the active officer, else {allowed:false}, and then reads only this business's
--   rows, of the listed actions, and only ids, codes, times and counts (the `rows`/`count` number of an entry's changes;
--   nothing else of audit_log.changes). A definer also skips audit_log_select's per-row is_admin.
-- * L1: app.record_view_write checks again, inside the definer, that the caller reads the record: the rule of the four
--   select policies (app.can_read_record on the record's owner and team, read by primary key, or app.deputy_readable),
--   and for a lead also app.unowned_lead_visible (the SPD-01 take-only read). A raw SQL call can no longer plant a row
--   for a record the caller does not read. The grant pattern is unchanged.
-- * 558 ב: the monthly privacy notice goes to the owners and admins only when at least one count is above zero; a month
--   with nothing to report sends nothing and is still marked done (app.send_privacy_reports redefined).
-- * Delta review (paging): many entries with one timestamp were skipped or repeated between pages. Each part is now
--   ordered by the full final key (time desc, kind, record id, person, then the row's own id as text, `tie`), the same
--   key as the final page order, so the per-part cut keeps exactly the rows the merged page needs (the index still leads;
--   the rest is an incremental sort).
-- * Re-running _sensitive_mode_view_log.sql (021412), _personal_data_access_log.sql (021414) or _privacy_report.sql
--   (021415) puts back their older bodies of app.record_view_write, public.personal_data_access_log,
--   app.send_privacy_reports and the record_views_select policy: this file must be re-run right after any of them.
-- Every statement is safe to run twice. No drops, no row removal.


create index if not exists record_views_user_time_idx on public.record_views (organization_id, user_id, hour desc);

create or replace function app.record_view_write(p_org uuid, p_type text, p_id uuid, p_kind text) returns boolean
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_user uuid := auth.uid();
  v_hour timestamptz := date_trunc('hour', now(), 'UTC');
  v_support boolean;
  v_owner uuid;
  v_team uuid;
  v_found boolean := false;
begin
  if v_user is null or p_org is null or p_id is null
     or p_type not in ('lead', 'contact', 'company', 'deal') or p_kind not in ('card', 'file') then
    return false;
  end if;
  if app.role_in(p_org) is null or not app.org_sensitive_mode(p_org) then
    return false;
  end if;

  -- the caller reads the record: the rule of its select policy, on the row read by primary key
  if p_type = 'lead' then
    select r.owner_id, r.team_id, true into v_owner, v_team, v_found from public.leads r where r.organization_id = p_org and r.id = p_id;
  elsif p_type = 'contact' then
    select r.owner_id, r.team_id, true into v_owner, v_team, v_found from public.contacts r where r.organization_id = p_org and r.id = p_id;
  elsif p_type = 'company' then
    select r.owner_id, r.team_id, true into v_owner, v_team, v_found from public.companies r where r.organization_id = p_org and r.id = p_id;
  else
    select r.owner_id, r.team_id, true into v_owner, v_team, v_found from public.deals r where r.organization_id = p_org and r.id = p_id;
  end if;
  if not coalesce(v_found, false) then
    return false;
  end if;
  if not (coalesce(app.can_read_record(p_org, v_owner, v_team), false)
          or exists (select 1 from app.deputy_readable(p_type) d where d.organization_id = p_org and d.id = p_id)
          or (p_type = 'lead' and coalesce(app.unowned_lead_visible(p_org, p_id), false))) then
    return false;
  end if;

  v_support := app.membership_role(p_org) is null and coalesce(app.support_session(p_org), false);

  -- a record already counted this hour: one more view on its row
  update public.record_views v
     set views = v.views + 1, last_at = now()
   where v.organization_id = p_org and v.user_id = v_user and v.hour = v_hour and v.kind = p_kind
     and v.entity_type = p_type and v.entity_id = p_id;
  if found then
    return true;
  end if;

  if (select count(*) from public.record_views v
       where v.organization_id = p_org and v.user_id = v_user and v.hour = v_hour and v.kind <> 'over_cap')
     >= app.record_view_hour_cap() then
    insert into public.record_views as v (organization_id, user_id, entity_type, entity_id, kind, hour, support)
    values (p_org, v_user, null, null, 'over_cap', v_hour, v_support)
    on conflict (organization_id, user_id, hour, kind, entity_type, entity_id)
      do update set views = v.views + 1, last_at = now();
    return true;
  end if;

  insert into public.record_views as v (organization_id, user_id, entity_type, entity_id, kind, hour, support)
  values (p_org, v_user, p_type, p_id, p_kind, v_hour, v_support)
  on conflict (organization_id, user_id, hour, kind, entity_type, entity_id)
    do update set views = v.views + 1, last_at = now();
  return true;
end;
$$;
revoke all on function app.record_view_write(uuid, text, uuid, text) from public, anon, service_role;
grant execute on function app.record_view_write(uuid, text, uuid, text) to authenticated;


-- ----------------------------------------------------------------------------
-- 556 ב: the active privacy officer reads the view log and the access log
-- ----------------------------------------------------------------------------
create or replace function app.is_privacy_officer(p_org uuid) returns boolean
language sql stable security definer
set search_path = ''
as $$
  select auth.uid() is not null and p_org is not null
     and app.membership_role(p_org) is not null
     and app.privacy_officer(p_org) is not distinct from auth.uid()
$$;
revoke all on function app.is_privacy_officer(uuid) from public, anon, service_role;
grant execute on function app.is_privacy_officer(uuid) to authenticated;

alter policy record_views_select on public.record_views
  using ((select app.is_admin(organization_id)) or (select app.is_privacy_officer(organization_id)));

create or replace function public.personal_data_access_log(
  p_org uuid,
  p_from timestamptz,
  p_to timestamptz,
  p_user uuid default null,
  p_type text default null,
  p_kind text default null,
  p_offset integer default 0,
  p_limit integer default 50
) returns jsonb
language plpgsql stable security definer
set search_path = ''
as $$
declare
  v_limit integer := least(greatest(coalesce(p_limit, 50), 1), 100);
  v_offset integer := least(greatest(coalesce(p_offset, 0), 0), 20000);
  v_take integer;
  v_items jsonb;
begin
  if auth.uid() is null or p_org is null
     or not (coalesce(app.is_admin(p_org), false) or coalesce(app.is_privacy_officer(p_org), false)) then
    return jsonb_build_object('allowed', false);
  end if;
  if p_from is null or p_to is null or p_to <= p_from or p_to - p_from > interval '366 days' then
    raise exception 'the period must be up to 366 days' using errcode = 'P0001', hint = 'access_log:range';
  end if;
  if p_type is not null and p_type not in ('lead', 'contact', 'company', 'deal') then
    raise exception 'unknown record type' using errcode = '22023';
  end if;
  if p_kind is not null and p_kind not in ('view', 'export', 'delete') then
    raise exception 'unknown kind' using errcode = '22023';
  end if;
  v_take := v_offset + v_limit + 1;

  with views as (
    select x.* from (
      select 'view'::text as kind, v.kind as action, v.first_at as at, v.last_at, v.user_id,
             v.entity_type, v.entity_id, v.views, v.support, null::bigint as rows, v.id::text as tie
        from public.record_views v
       where v.organization_id = p_org
         -- the indexed hour bounds the read; first_at (within the row's hour) is the exact filter
         and v.hour >= date_trunc('hour', p_from, 'UTC') and v.hour < p_to
         and v.first_at >= p_from and v.first_at < p_to
         and (p_user is null or v.user_id = p_user)
         and (p_type is null or v.entity_type = p_type)
         and (p_kind is null or p_kind = 'view')
       -- the final key ('view' is the part's one kind); the hour leads so the index is read in order
       order by v.hour desc, v.first_at desc, v.entity_id nulls last, v.user_id nulls last, v.id::text
       limit v_take) x
  ),
  audit as (
    select y.* from (
      select case when a.action in ('export', 'person_export') then 'export'
                  when a.action = 'support_open' then 'view'
                  else 'delete' end as kind,
             a.action, a.created_at as at, a.created_at as last_at, a.actor_id as user_id,
             case a.entity_type when 'leads' then 'lead' when 'contacts' then 'contact'
                                when 'companies' then 'company' when 'deals' then 'deal' else a.entity_type end as entity_type,
             a.entity_id, null::integer as views, a.action = 'support_open' as support,
             case when jsonb_typeof(a.changes -> 'rows') = 'number' then (a.changes ->> 'rows')::bigint
                  when jsonb_typeof(a.changes -> 'count') = 'number' then (a.changes ->> 'count')::bigint end as rows,
             a.id::text as tie
        from public.audit_log a
       where a.organization_id = p_org
         and a.created_at >= p_from and a.created_at < p_to
         -- the index's predicate, repeated so the planner proves it
         and a.action in ('export', 'person_export', 'trash', 'delete', 'erase', 'person_erase', 'retention', 'retention_purge', 'support_open')
         and (a.action not in ('trash', 'delete') or a.entity_type in ('leads', 'contacts', 'companies', 'deals'))
         and (p_user is null or a.actor_id = p_user)
         and (p_kind is null
              or (p_kind = 'export' and a.action in ('export', 'person_export'))
              or (p_kind = 'view' and a.action = 'support_open')
              or (p_kind = 'delete' and a.action in ('trash', 'delete', 'erase', 'person_erase', 'retention', 'retention_purge')))
         and (p_type is null
              or a.entity_type = case p_type when 'lead' then 'leads' when 'contact' then 'contacts'
                                             when 'company' then 'companies' else 'deals' end)
       -- the final key: time, kind, record, person, then the entry's own id
       order by a.created_at desc,
                case when a.action in ('export', 'person_export') then 'export'
                     when a.action = 'support_open' then 'view' else 'delete' end,
                a.entity_id nulls last, a.actor_id nulls last, a.id::text
       limit v_take) y
  ),
  everything as (
    select * from views
    union all
    select * from audit
  ),
  page as (
    select * from everything e
     order by e.at desc, e.kind, e.entity_id nulls last, e.user_id nulls last, e.tie
     offset v_offset limit v_limit + 1
  )
  select coalesce(jsonb_agg(jsonb_build_object(
           'kind', p.kind, 'action', p.action, 'at', p.at, 'last_at', p.last_at, 'user_id', p.user_id,
           'entity_type', p.entity_type, 'entity_id', p.entity_id, 'views', p.views, 'support', p.support, 'rows', p.rows)
           order by p.at desc, p.kind, p.entity_id nulls last, p.user_id nulls last, p.tie), '[]'::jsonb)
    into v_items
    from page p;

  return jsonb_build_object(
    'allowed', true,
    'items', case when jsonb_array_length(v_items) > v_limit
                  then (select jsonb_agg(x.value order by x.ordinality) from jsonb_array_elements(v_items) with ordinality x
                         where x.ordinality <= v_limit)
                  else v_items end,
    'more', jsonb_array_length(v_items) > v_limit);
end;
$$;
revoke all on function public.personal_data_access_log(uuid, timestamptz, timestamptz, uuid, text, text, integer, integer) from public, anon;
grant execute on function public.personal_data_access_log(uuid, timestamptz, timestamptz, uuid, text, text, integer, integer) to authenticated;

-- ----------------------------------------------------------------------------
-- 558 ב: the monthly notice only when a count is above zero (the month is marked done either way)
-- ----------------------------------------------------------------------------
create or replace function app.privacy_report_has_news(p_counts jsonb) returns boolean
language sql immutable
set search_path = ''
as $$
  select coalesce((p_counts ->> 'inactive')::bigint, 0) > 0
      or coalesce((p_counts ->> 'no_mfa')::bigint, 0) > 0
      or coalesce((p_counts ->> 'exports')::bigint, 0) > 0
      or coalesce((p_counts ->> 'retention_due')::bigint, 0) > 0
      or coalesce((p_counts ->> 'open_requests')::bigint, 0) > 0
$$;
revoke all on function app.privacy_report_has_news(jsonb) from public, anon, authenticated, service_role;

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
      if app.privacy_report_has_news(v_counts) then
        insert into public.notifications (organization_id, user_id, type, title, body, entity_type, entity_id)
        select m.organization_id, m.user_id, 'system', 'דוח פרטיות חודשי', app.privacy_report_body(v_counts),
               'privacy_report', v_row.organization_id
          from public.memberships m
         where m.organization_id = v_row.organization_id and m.status = 'active' and m.role in ('owner', 'admin');
        v_sent := v_sent + 1;
      end if;
      insert into app.privacy_report_months (organization_id, month, done_at, last_attempt_at)
      values (v_row.organization_id, v_row.month, now(), now())
      on conflict (organization_id, month) do update set done_at = excluded.done_at, last_attempt_at = excluded.last_attempt_at;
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

notify pgrst, 'reload schema';
