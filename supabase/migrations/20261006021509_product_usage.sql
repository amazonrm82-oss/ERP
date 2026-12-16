-- =============================================================================
-- OPS-11 (owner (530) א): product usage analytics, counts kept in our own database only
-- =============================================================================
-- What the platform owner sees: which capabilities businesses actually use, as daily counts per business and capability,
-- never anything about a person or an end customer. No analytics vendor, no client writes, no new public route, no
-- service-role key use, never locked by plan (it is the platform's own measurement).
-- * The closed list of capabilities is app.product_usage_keys() (= PRODUCT_USAGE_KEYS in
--   src/features/platform/product-usage.ts; tests/unit/product-usage.test.ts reads this file). A new key is added there,
--   here (the list and one branch of app.product_usage_count_day) and in the screen's labels.
-- * The counts are DERIVED from tables the system already keeps, by a nightly job, for whole business days in
--   Asia/Jerusalem (one platform-wide day, so totals across businesses add up): app.product_usage_count_day(org, day)
--   counts what was created on that day and still exists when counted (a record binned before the night is not counted),
--   leaving out imported rows and sample data where the table marks them (imports are their own key).
-- * Storage: app.product_usage_days (business, day, key, count > 0; no row for 0). No person, no record id, no name, no
--   text. RLS on, no policies, no grants. Rows cascade with the business. Kept 25 months: the delete lives in its own small
--   file (_product_usage_purge.sql) that the owner pastes; until then app.run_product_usage_purge() does nothing (pg_cron
--   'crm-product-usage-purge', daily 02:04 UTC).
-- * The job: pg_cron 'crm-product-usage' (01:02, 02:02, 03:02, 04:02 UTC) runs app.run_product_usage(500, 45000): one run
--   at a time (try-lock), businesses that are not deleted in turns (the one counted longest ago first, by
--   app.product_usage_turns), each business in its own exception block, at most 500 businesses and 45 s a run. A business
--   is counted up to yesterday, catching up at most 7 missed days, never before the day it was made. A business whose
--   count fails 3 runs in a row skips to yesterday and writes one app.platform_log line 'product_usage.skipped' (day and
--   SQL state only).
-- * Read only through public.platform_product_usage(from, to, grain, org, limit, offset): the platform owner, support and
--   readonly at aal2 (app.require_platform); each read logged in app.platform_log as 'product_usage.read' with its filter
--   codes only. Answers per period and capability the count and the number of businesses using it, the totals, and one
--   page of businesses by business id only (never a name).
-- No statement starts with drop; nothing is deleted here. Every statement is safe to run twice.

-- ----------------------------------------------------------------------------
-- The closed list of capabilities
-- ----------------------------------------------------------------------------
create or replace function app.product_usage_keys() returns text[]
language sql immutable
set search_path = ''
as $$
  select array[
    'leads_created', 'contacts_created', 'companies_created', 'deals_created', 'tasks_created', 'meetings_created',
    'notes_logged', 'quotes_created', 'orders_created', 'documents_recorded', 'payments_recorded', 'automation_runs',
    'messages_email', 'messages_sms', 'messages_whatsapp', 'ai_actions', 'ai_automation_steps', 'imports',
    'form_submissions', 'signatures_sent', 'exports'
  ]::text[]
$$;
revoke all on function app.product_usage_keys() from public, anon, authenticated, service_role;

-- ----------------------------------------------------------------------------
-- Storage (schema app: RLS on, no policies, no grants)
-- ----------------------------------------------------------------------------
create table if not exists app.product_usage_days (
  organization_id uuid not null references public.organizations (id) on delete cascade,
  day             date not null,
  key             text not null check (key = any (app.product_usage_keys())),
  count           integer not null check (count > 0),
  primary key (organization_id, day, key)
);
alter table app.product_usage_days enable row level security;
revoke all on app.product_usage_days from public, anon, authenticated, service_role;
create index if not exists product_usage_days_day_idx on app.product_usage_days (day, key);

-- One row per business: the last day counted, and the failures of the day being counted.
create table if not exists app.product_usage_turns (
  organization_id uuid primary key references public.organizations (id) on delete cascade,
  counted_through date not null,
  failures        integer not null default 0 check (failures between 0 and 3),
  counted_at      timestamptz not null default now()
);
alter table app.product_usage_turns enable row level security;
revoke all on app.product_usage_turns from public, anon, authenticated, service_role;
create index if not exists product_usage_turns_order_idx on app.product_usage_turns (counted_through, organization_id);

-- Indexes the count reads through (a business's rows of one day; the other tables already have one)
create index if not exists meetings_org_created_idx on public.meetings (organization_id, created_at);
create index if not exists payments_org_created_idx on public.payments (organization_id, created_at);
create index if not exists accounting_documents_org_created_idx on public.accounting_documents (organization_id, created_at);
create index if not exists messages_org_created_idx on public.messages (organization_id, created_at);

-- ----------------------------------------------------------------------------
-- The count of one business and one day (Asia/Jerusalem)
-- ----------------------------------------------------------------------------
create or replace function app.product_usage_count_day(p_org uuid, p_day date) returns integer
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_from timestamptz := p_day::timestamp at time zone 'Asia/Jerusalem';
  v_to   timestamptz := (p_day + 1)::timestamp at time zone 'Asia/Jerusalem';
  v_n    integer;
begin
  if p_org is null or p_day is null then
    return 0;
  end if;
  insert into app.product_usage_days as u (organization_id, day, key, count)
  select p_org, p_day, v.k, v.n
    from (values
      ('leads_created', (select count(*) from public.leads l
                          where l.organization_id = p_org and l.deleted_at is null
                            and l.created_at >= v_from and l.created_at < v_to and l.import_job_id is null
                            and not exists (select 1 from app.sample_records sr where sr.organization_id = p_org and sr.lead_id = l.id))),
      ('contacts_created', (select count(*) from public.contacts c
                             where c.organization_id = p_org and c.deleted_at is null
                               and c.created_at >= v_from and c.created_at < v_to and c.import_job_id is null
                               and not exists (select 1 from app.sample_records sr where sr.organization_id = p_org and sr.contact_id = c.id))),
      ('companies_created', (select count(*) from public.companies c
                              where c.organization_id = p_org and c.deleted_at is null
                                and c.created_at >= v_from and c.created_at < v_to and c.import_job_id is null
                                and not exists (select 1 from app.sample_records sr where sr.organization_id = p_org and sr.company_id = c.id))),
      ('deals_created', (select count(*) from public.deals d
                          where d.organization_id = p_org and d.deleted_at is null
                            and d.created_at >= v_from and d.created_at < v_to and d.import_job_id is null
                            and not exists (select 1 from app.sample_records sr where sr.organization_id = p_org and sr.deal_id = d.id))),
      ('tasks_created', (select count(*) from public.tasks t
                          where t.organization_id = p_org and t.deleted_at is null
                            and t.created_at >= v_from and t.created_at < v_to and t.import_job_id is null
                            and not exists (select 1 from app.sample_records sr where sr.organization_id = p_org and sr.task_id = t.id))),
      ('meetings_created', (select count(*) from public.meetings m
                             where m.organization_id = p_org and m.created_at >= v_from and m.created_at < v_to and not m.is_block)),
      -- an entry a person logged (the six logged types); server entries have no author
      ('notes_logged', (select count(*) from public.activities a
                         where a.organization_id = p_org and a.created_at >= v_from and a.created_at < v_to
                           and a.created_by is not null and a.type::text = any (app.contact_types()))),
      ('quotes_created', (select count(*) from public.quotes q
                           where q.organization_id = p_org and q.created_at >= v_from and q.created_at < v_to)),
      ('orders_created', (select count(*) from public.orders o
                           where o.organization_id = p_org and o.created_at >= v_from and o.created_at < v_to)),
      ('documents_recorded', (select count(*) from public.accounting_documents d
                               where d.organization_id = p_org and d.created_at >= v_from and d.created_at < v_to
                                 and d.import_job_id is null)),
      ('payments_recorded', (select count(*) from public.payments p
                              where p.organization_id = p_org and p.created_at >= v_from and p.created_at < v_to)),
      ('automation_runs', (select count(*) from public.automations a
                             join public.automation_runs r on r.automation_id = a.id
                            where a.organization_id = p_org and r.organization_id = p_org
                              and r.created_at >= v_from and r.created_at < v_to)),
      ('messages_email', (select count(*) from public.messages m
                           where m.organization_id = p_org and m.created_at >= v_from and m.created_at < v_to
                             and m.direction = 'outbound' and m.channel = 'email')),
      ('messages_sms', (select count(*) from public.messages m
                         where m.organization_id = p_org and m.created_at >= v_from and m.created_at < v_to
                           and m.direction = 'outbound' and m.channel = 'sms')),
      ('messages_whatsapp', (select count(*) from public.messages m
                              where m.organization_id = p_org and m.created_at >= v_from and m.created_at < v_to
                                and m.direction = 'outbound' and m.channel = 'whatsapp')),
      ('ai_actions', (select count(*) from public.ai_usage_log g
                       where g.organization_id = p_org and g.created_at >= v_from and g.created_at < v_to
                         and not coalesce(g.by_automation, false))),
      ('ai_automation_steps', (select count(*) from public.ai_usage_log g
                                where g.organization_id = p_org and g.created_at >= v_from and g.created_at < v_to
                                  and coalesce(g.by_automation, false))),
      ('imports', (select count(*) from public.import_jobs j
                    where j.organization_id = p_org and j.created_at >= v_from and j.created_at < v_to)),
      ('form_submissions', (select count(*) from public.forms f
                              join public.form_submissions s on s.form_id = f.id
                             where f.organization_id = p_org and s.organization_id = p_org
                               and s.created_at >= v_from and s.created_at < v_to and s.status <> 'spam')),
      ('signatures_sent', (select count(*) from public.signature_documents sd
                            where sd.organization_id = p_org and sd.sent_at >= v_from and sd.sent_at < v_to)),
      ('exports', (select count(*) from public.audit_log al
                    where al.organization_id = p_org and al.action = 'export'
                      and al.created_at >= v_from and al.created_at < v_to))
    ) as v (k, n)
   where v.n > 0
  on conflict (organization_id, day, key) do update set count = excluded.count;
  get diagnostics v_n = row_count;
  return v_n;
end;
$$;
revoke all on function app.product_usage_count_day(uuid, date) from public, anon, authenticated, service_role;

-- ----------------------------------------------------------------------------
-- The nightly job
-- ----------------------------------------------------------------------------
-- Answers the number of businesses brought up to yesterday in this run.
create or replace function app.run_product_usage(p_limit integer default 500, p_budget_ms integer default 45000) returns integer
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_target date := (now() at time zone 'Asia/Jerusalem')::date - 1;
  v_started timestamptz := clock_timestamp();
  v_budget interval := make_interval(secs => greatest(coalesce(p_budget_ms, 45000), 0) / 1000.0);
  v_done integer := 0;
  r record;
  v_start date;
  v_day date;
  v_state text;
  v_failures integer;
begin
  if not pg_try_advisory_xact_lock(hashtext('app.run_product_usage')) then
    return 0;
  end if;
  for r in
    select o.id, (o.created_at at time zone 'Asia/Jerusalem')::date as made_on, t.counted_through
      from public.organizations o
      left join app.product_usage_turns t on t.organization_id = o.id
     where o.deleted_at is null
       and (t.counted_through is null or t.counted_through < v_target)
     order by t.counted_through nulls first, o.id
     limit least(greatest(coalesce(p_limit, 500), 0), 5000)
  loop
    exit when clock_timestamp() - v_started > v_budget;
    v_start := greatest(coalesce(r.counted_through + 1, v_target), v_target - 6, r.made_on);
    begin
      v_day := v_start;
      while v_day <= v_target loop
        perform app.product_usage_count_day(r.id, v_day);
        v_day := v_day + 1;
      end loop;
      insert into app.product_usage_turns as t (organization_id, counted_through, failures, counted_at)
      values (r.id, v_target, 0, now())
      on conflict (organization_id) do update set counted_through = v_target, failures = 0, counted_at = now();
      v_done := v_done + 1;
    exception when others then
      get stacked diagnostics v_state = returned_sqlstate;
      insert into app.product_usage_turns as t (organization_id, counted_through, failures, counted_at)
      values (r.id, coalesce(r.counted_through, v_start - 1), 1, now())
      on conflict (organization_id) do update set failures = least(t.failures + 1, 3), counted_at = now()
      returning t.failures into v_failures;
      if v_failures >= 3 then
        update app.product_usage_turns set counted_through = v_target, failures = 0, counted_at = now()
         where organization_id = r.id;
        perform app.log_platform('product_usage.skipped', r.id,
                                 jsonb_build_object('day', v_target, 'sqlstate', v_state));
      end if;
    end;
  end loop;
  return v_done;
end;
$$;
revoke all on function app.run_product_usage(integer, integer) from public, anon, authenticated, service_role;

-- Removal of counts older than 25 months: the delete lives in _product_usage_purge.sql, pasted by the owner.
create or replace function app.run_product_usage_purge() returns integer
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_n integer := 0;
begin
  if to_regprocedure('app.product_usage_purge_rows(integer)') is null then
    return 0;
  end if;
  execute 'select app.product_usage_purge_rows($1)' into v_n using 50000;
  return coalesce(v_n, 0);
end;
$$;
revoke all on function app.run_product_usage_purge() from public, anon, authenticated, service_role;

do $$
begin
  if exists (select 1 from pg_extension where extname = 'pg_cron') then
    perform cron.schedule('crm-product-usage', '2 1-4 * * *', 'select app.run_product_usage(500, 45000);');
    perform cron.schedule('crm-product-usage-purge', '4 2 * * *', 'select app.run_product_usage_purge();');
  end if;
end;
$$;

-- ----------------------------------------------------------------------------
-- Platform read
-- ----------------------------------------------------------------------------
-- {keys, from, to, grain, org, counted_through, waiting, series: [{period, key, count, businesses}],
--  totals: {key: {count, businesses}}, businesses: [{id, total, counts: {key: n}}], business_total, offset, limit,
--  next_offset}. grain day | week (from Sunday) | month; at most 366 days; the business page (by total, then id) only
-- when no business is named.
create or replace function public.platform_product_usage(
  p_from date, p_to date, p_grain text default 'day', p_org uuid default null,
  p_limit integer default 50, p_offset integer default 0)
returns jsonb
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_today date := (now() at time zone 'Asia/Jerusalem')::date;
  v_limit integer := least(greatest(coalesce(p_limit, 50), 1), 200);
  v_offset integer := least(greatest(coalesce(p_offset, 0), 0), 100000);
  v_grain text := coalesce(p_grain, 'day');
  v_series jsonb;
  v_totals jsonb;
  v_page jsonb := '[]'::jsonb;
  v_business_total bigint := 0;
  v_through date;
  v_waiting bigint;
begin
  perform app.require_platform(array['support', 'readonly']);
  if p_from is null or p_to is null or p_from > p_to or p_from < date '2026-01-01' or p_to > v_today
     or p_to - p_from > 365 then
    raise exception 'dates out of range' using errcode = '22023', hint = 'product_usage:range';
  end if;
  if v_grain not in ('day', 'week', 'month') then
    raise exception 'unknown grain' using errcode = '22023', hint = 'product_usage:grain';
  end if;

  with rows as (
    select u.organization_id, u.key, u.count,
           case v_grain
             when 'day' then u.day
             when 'week' then u.day - extract(dow from u.day)::integer
             else date_trunc('month', u.day)::date
           end as period
      from app.product_usage_days u
     where u.day >= p_from and u.day <= p_to
       and (p_org is null or u.organization_id = p_org)
  ), per_period as (
    select r.period, r.key, sum(r.count)::bigint as n, count(distinct r.organization_id)::bigint as b
      from rows r group by r.period, r.key
  ), per_key as (
    select r.key, sum(r.count)::bigint as n, count(distinct r.organization_id)::bigint as b
      from rows r group by r.key
  )
  select coalesce((select jsonb_agg(jsonb_build_object('period', p.period, 'key', p.key, 'count', p.n, 'businesses', p.b)
                                    order by p.period, p.key) from per_period p), '[]'::jsonb),
         coalesce((select jsonb_object_agg(k.key, jsonb_build_object('count', k.n, 'businesses', k.b)) from per_key k), '{}'::jsonb)
    into v_series, v_totals;

  if p_org is null then
    with per_org as (
      select u.organization_id, u.key, sum(u.count)::bigint as n
        from app.product_usage_days u
       where u.day >= p_from and u.day <= p_to
       group by u.organization_id, u.key
    ), orgs as (
      select o.organization_id, sum(o.n)::bigint as total, jsonb_object_agg(o.key, o.n) as counts
        from per_org o group by o.organization_id
    )
    select (select count(*) from orgs),
           coalesce((select jsonb_agg(jsonb_build_object('id', p.organization_id, 'total', p.total, 'counts', p.counts)
                                      order by p.total desc, p.organization_id)
                       from (select * from orgs order by total desc, organization_id limit v_limit offset v_offset) p), '[]'::jsonb)
      into v_business_total, v_page;
  end if;

  select min(t.counted_through) into v_through
    from public.organizations o
    join app.product_usage_turns t on t.organization_id = o.id
   where o.deleted_at is null;
  select count(*) into v_waiting
    from public.organizations o
    left join app.product_usage_turns t on t.organization_id = o.id
   where o.deleted_at is null and (t.counted_through is null or t.counted_through < v_today - 1);

  perform app.log_platform('product_usage.read', p_org,
                           jsonb_build_object('from', p_from, 'to', p_to, 'grain', v_grain, 'one_business', p_org is not null));
  return jsonb_build_object(
           'keys', to_jsonb(app.product_usage_keys()),
           'from', p_from, 'to', p_to, 'grain', v_grain, 'org', p_org,
           'counted_through', v_through, 'waiting', v_waiting,
           'series', v_series, 'totals', v_totals,
           'businesses', v_page, 'business_total', v_business_total,
           'offset', v_offset, 'limit', v_limit,
           'next_offset', case when p_org is null and v_offset + v_limit < v_business_total then v_offset + v_limit end);
end;
$$;
revoke all on function public.platform_product_usage(date, date, text, uuid, integer, integer) from public, anon;
grant execute on function public.platform_product_usage(date, date, text, uuid, integer, integer) to authenticated;
