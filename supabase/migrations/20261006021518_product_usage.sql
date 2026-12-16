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
--   counts REAL use that was made on that day and still exists when counted (a record binned before the night is not
--   counted), leaving out imported rows and sample data where the table marks them (imports are their own key): messages
--   that did not fail, AI actions that answered, automation runs that were not skipped, the head of a meeting series only,
--   entries a person logged that are not a server mark (metadata.kind), documents typed here or issued through Mexuz
--   (never pulled from the provider or imported from its history).
-- * Storage: app.product_usage_days (business, day, key, count >= 0; a key is written once it is above 0, and a recount
--   that finds it at 0 keeps the row at 0). No person, no record id, no name, no text. RLS on, no policies, no grants.
--   Rows cascade with the business. Beside it, kept by the job: app.product_usage_key_days (day, key, count, businesses:
--   the platform-wide sum, no business id), which the platform read's series and totals use; app.product_usage_org_ranges
--   (one row per business and range of 7, 30 or 90 days ending on the snapshot's day: total and counts per key) and
--   app.product_usage_range_keys (per range and key, how many businesses used it), which the per-business part reads, so
--   that part costs one row per business whatever the range (a read over the daily rows grew with businesses x keys x
--   days); app.product_usage_state (one row: the earliest day whose sums still wait for a refresh, whether the range
--   snapshot waits, and its day). Kept 25 months: the delete lives in its own small file (_product_usage_purge.sql) that
--   the owner pastes; until then app.run_product_usage_purge() does nothing. The job calls it at the end of each run (no
--   cron job of its own: the night minutes are full, test 438).
-- * The job: pg_cron 'crm-product-usage' (every 30 minutes, 01:02-04:32 UTC) runs app.run_product_usage(500, 45000): one
--   run at a time (try-lock), businesses that are not deleted in turns (the one counted longest ago first, by
--   app.product_usage_turns), each business in its own exception block, at most 500 businesses and 45 s a run. A business
--   is counted up to yesterday: a new one from up to 30 days back (never before the day it was made), a known one catching
--   up at most 7 missed days; days it can no longer reach write one app.platform_log line 'product_usage.gap' (the first
--   and last day only). A business whose count fails 3 runs in a row skips to yesterday and writes one
--   'product_usage.skipped' line (the first and last day lost and the SQL state only); a lock or serialization conflict is
--   not counted as a failure, and neither is a cancel (query_canceled): it ends the run, without a raise, so the work
--   already done stays, and the sums, the snapshot and the purge wait for the next run. The failure bookkeeping has its
--   own exception block (a business purged mid-run never rolls the run back). After the businesses: the platform-wide
--   sums from the earliest day still waiting (at least the last week), then the range snapshot of yesterday when anything
--   was counted and no business waits for yesterday any more (or from the 04:30 UTC slot on), then the purge; each in its
--   own block (a cancel there also ends the run).
-- * Read only through public.platform_product_usage(from, to, grain, org, limit, offset): the platform owner, support,
--   readonly and finance (owner (787) ב) at aal2 (app.require_platform); each read logged in app.platform_log as 'product_usage.read' with its filter
--   codes only. Answers per period and capability the count and the most businesses using it on one day, the totals, the
--   earliest day counted and, for a range of exactly 7, 30 or 90 days ending on the day of the kept snapshot (the screen's
--   ranges end yesterday), the number of businesses per capability and one page of businesses by business id only (never
--   a name), with snapshot_complete (false while a business waits to be counted, the snapshot waits, or it is not of
--   yesterday: the screen then says the list is partial or old).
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
  count           integer not null check (count >= 0),
  primary key (organization_id, day, key)
);
alter table app.product_usage_days enable row level security;
revoke all on app.product_usage_days from public, anon, authenticated, service_role;
-- the sums and the range snapshot read a range of days across businesses through this index alone (index-only scan)
create index if not exists product_usage_days_day_cover_idx on app.product_usage_days (day, key) include (organization_id, count);

-- The platform-wide sum per day and capability, kept by the job (businesses = how many businesses used it that day).
create table if not exists app.product_usage_key_days (
  day          date not null,
  key          text not null check (key = any (app.product_usage_keys())),
  count        bigint not null check (count >= 0),
  businesses   integer not null check (businesses >= 0),
  refreshed_at timestamptz not null default now(),
  primary key (day, key)
);
alter table app.product_usage_key_days enable row level security;
revoke all on app.product_usage_key_days from public, anon, authenticated, service_role;

-- One row per business: the last day counted, whether its first 30 days were counted, and the failures of the day being
-- counted.
create table if not exists app.product_usage_turns (
  organization_id uuid primary key references public.organizations (id) on delete cascade,
  counted_through date not null,
  backfilled      boolean not null default false,
  failures        integer not null default 0 check (failures between 0 and 3),
  counted_at      timestamptz not null default now()
);
alter table app.product_usage_turns enable row level security;
revoke all on app.product_usage_turns from public, anon, authenticated, service_role;
create index if not exists product_usage_turns_order_idx on app.product_usage_turns (counted_through, organization_id);

-- The per-business snapshot of the ranges the screen offers (7, 30, 90 days ending on as_of), kept by the job. A business
-- that no longer used anything in a range keeps its row at total 0 (or an older as_of), which the read ignores; rows
-- cascade with the business. One row per business and range, so a read is bounded by the number of businesses.
create table if not exists app.product_usage_org_ranges (
  range_days      integer not null check (range_days in (7, 30, 90)),
  organization_id uuid not null references public.organizations (id) on delete cascade,
  as_of           date not null,
  total           bigint not null check (total >= 0),
  counts          jsonb not null,
  refreshed_at    timestamptz not null default now(),
  primary key (organization_id, range_days)
);
alter table app.product_usage_org_ranges enable row level security;
revoke all on app.product_usage_org_ranges from public, anon, authenticated, service_role;
create index if not exists product_usage_org_ranges_page_idx
  on app.product_usage_org_ranges (range_days, as_of, total desc, organization_id);

-- Per range and capability: how many businesses used it in the range ending on as_of (every key has a row each refresh).
create table if not exists app.product_usage_range_keys (
  range_days integer not null check (range_days in (7, 30, 90)),
  key        text not null check (key = any (app.product_usage_keys())),
  as_of      date not null,
  businesses integer not null check (businesses >= 0),
  primary key (range_days, key)
);
alter table app.product_usage_range_keys enable row level security;
revoke all on app.product_usage_range_keys from public, anon, authenticated, service_role;

-- One row: the earliest day whose platform-wide sums still wait for a refresh (null = none), and the range snapshot's state.
create table if not exists app.product_usage_state (
  id             boolean primary key default true check (id),
  sums_from      date,
  ranges_pending boolean not null default false,
  ranges_as_of   date
);
alter table app.product_usage_state enable row level security;
revoke all on app.product_usage_state from public, anon, authenticated, service_role;
insert into app.product_usage_state (id) values (true) on conflict (id) do nothing;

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
  v_keys text[];
begin
  if p_org is null or p_day is null then
    return 0;
  end if;
  with v (k, n) as (values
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
      -- a weekly series is one act of booking: only its head counts
      ('meetings_created', (select count(*) from public.meetings m
                             where m.organization_id = p_org and m.created_at >= v_from and m.created_at < v_to and not m.is_block
                               and (m.series_id is null or m.series_index = 1))),
      -- an entry a person logged (the six logged types); server entries have no author, and an entry the server marks with
      -- metadata.kind (a quote sent, a share note, an import note) is not a logged note
      ('notes_logged', (select count(*) from public.activities a
                         where a.organization_id = p_org and a.created_at >= v_from and a.created_at < v_to
                           and a.created_by is not null and a.type::text = any (app.contact_types())
                           and (a.metadata is null or not (a.metadata ? 'kind')))),
      ('quotes_created', (select count(*) from public.quotes q
                           where q.organization_id = p_org and q.created_at >= v_from and q.created_at < v_to)),
      ('orders_created', (select count(*) from public.orders o
                           where o.organization_id = p_org and o.created_at >= v_from and o.created_at < v_to)),
      -- typed here or issued through Mexuz; a document pulled from the provider (a provider id with no issue request of
      -- ours) or imported from its history is the provider's work, not use of this system
      ('documents_recorded', (select count(*) from public.accounting_documents d
                               where d.organization_id = p_org and d.created_at >= v_from and d.created_at < v_to
                                 and d.import_job_id is null and d.imported_at is null
                                 and (d.provider_document_id is null
                                      or exists (select 1 from app.invoice_issue_requests ir
                                                  where ir.organization_id = p_org and ir.document_id = d.id)))),
      ('payments_recorded', (select count(*) from public.payments p
                              where p.organization_id = p_org and p.created_at >= v_from and p.created_at < v_to)),
      ('automation_runs', (select count(*) from public.automations a
                             join public.automation_runs r on r.automation_id = a.id
                            where a.organization_id = p_org and r.organization_id = p_org
                              and r.created_at >= v_from and r.created_at < v_to and r.status <> 'skipped')),
      ('messages_email', (select count(*) from public.messages m
                           where m.organization_id = p_org and m.created_at >= v_from and m.created_at < v_to
                             and m.direction = 'outbound' and m.channel = 'email' and m.status <> 'failed')),
      ('messages_sms', (select count(*) from public.messages m
                         where m.organization_id = p_org and m.created_at >= v_from and m.created_at < v_to
                           and m.direction = 'outbound' and m.channel = 'sms' and m.status <> 'failed')),
      ('messages_whatsapp', (select count(*) from public.messages m
                              where m.organization_id = p_org and m.created_at >= v_from and m.created_at < v_to
                                and m.direction = 'outbound' and m.channel = 'whatsapp' and m.status <> 'failed')),
      ('ai_actions', (select count(*) from public.ai_usage_log g
                       where g.organization_id = p_org and g.created_at >= v_from and g.created_at < v_to
                         and g.outcome = 'ok' and not coalesce(g.by_automation, false))),
      ('ai_automation_steps', (select count(*) from public.ai_usage_log g
                                where g.organization_id = p_org and g.created_at >= v_from and g.created_at < v_to
                                  and g.outcome = 'ok' and coalesce(g.by_automation, false))),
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
  ), ins as (
    insert into app.product_usage_days as u (organization_id, day, key, count)
    select p_org, p_day, v.k, v.n from v where v.n > 0
    on conflict (organization_id, day, key) do update set count = excluded.count
    returning u.key
  )
  select coalesce(array_agg(ins.key), '{}'::text[]) into v_keys from ins;
  -- a recount that no longer finds a key (a record binned, a message that failed) keeps its row at 0
  update app.product_usage_days u set count = 0
   where u.organization_id = p_org and u.day = p_day and u.count > 0 and u.key <> all (v_keys);
  return cardinality(v_keys);
end;
$$;
revoke all on function app.product_usage_count_day(uuid, date) from public, anon, authenticated, service_role;

-- ----------------------------------------------------------------------------
-- The platform-wide sums of a range of days
-- ----------------------------------------------------------------------------
-- Answers the number of (day, key) rows written. A sum that fell to nothing keeps its row at 0 (the reader skips it).
create or replace function app.product_usage_key_days_refresh(p_from date, p_to date) returns integer
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_n integer;
  v_z integer;
begin
  if p_from is null or p_to is null or p_from > p_to then
    return 0;
  end if;
  insert into app.product_usage_key_days as k (day, key, count, businesses, refreshed_at)
  select u.day, u.key, sum(u.count)::bigint,
         (count(*) filter (where u.count > 0
                             and not exists (select 1 from public.organizations o
                                              where o.id = u.organization_id and o.deleted_at is not null)))::integer,
         now()
    from app.product_usage_days u
   where u.day >= p_from and u.day <= p_to
   group by u.day, u.key
  on conflict (day, key) do update
     set count = excluded.count, businesses = excluded.businesses, refreshed_at = excluded.refreshed_at;
  get diagnostics v_n = row_count;
  update app.product_usage_key_days k
     set count = 0, businesses = 0, refreshed_at = now()
   where k.day >= p_from and k.day <= p_to and k.count > 0
     and not exists (select 1 from app.product_usage_days u where u.day = k.day and u.key = k.key and u.count > 0);
  get diagnostics v_z = row_count;
  return v_n + v_z;
end;
$$;
revoke all on function app.product_usage_key_days_refresh(date, date) from public, anon, authenticated, service_role;

-- ----------------------------------------------------------------------------
-- The per-business snapshot of the screen's ranges (7, 30, 90 days ending on p_day)
-- ----------------------------------------------------------------------------
-- One pass over the 90 days through product_usage_days_day_cover_idx. Answers the number of rows written.
create or replace function app.product_usage_ranges_refresh(p_day date) returns integer
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_n integer;
  v_z integer;
  v_stamp timestamptz := clock_timestamp();
begin
  if p_day is null then
    return 0;
  end if;
  with per as (
    select u.organization_id, u.key,
           (sum(u.count) filter (where u.day >= p_day - 6))::bigint as n7,
           (sum(u.count) filter (where u.day >= p_day - 29))::bigint as n30,
           sum(u.count)::bigint as n90
      from app.product_usage_days u
     where u.day >= p_day - 89 and u.day <= p_day and u.count > 0
       -- a business in deletion is not listed (its rows go with it)
       and not exists (select 1 from public.organizations o where o.id = u.organization_id and o.deleted_at is not null)
     group by u.organization_id, u.key
  ), flat as (
    select r.days, p.organization_id, p.key,
           case r.days when 7 then p.n7 when 30 then p.n30 else p.n90 end as n
      from per p cross join (values (7), (30), (90)) as r (days)
  ), used as (
    select f.days, f.organization_id, f.key, f.n from flat f where f.n > 0
  ), orgs as (
    insert into app.product_usage_org_ranges as o (range_days, organization_id, as_of, total, counts, refreshed_at)
    select u.days, u.organization_id, p_day, sum(u.n)::bigint, jsonb_object_agg(u.key, u.n), v_stamp
      from used u group by u.days, u.organization_id
    on conflict (organization_id, range_days) do update
       set as_of = excluded.as_of, total = excluded.total, counts = excluded.counts, refreshed_at = excluded.refreshed_at
    returning 1
  ), keys as (
    insert into app.product_usage_range_keys as k (range_days, key, as_of, businesses)
    select r.days, kk.key, p_day, coalesce(c.b, 0)
      from unnest(app.product_usage_keys()) as kk (key)
     cross join (values (7), (30), (90)) as r (days)
      left join (select u.days, u.key, count(*)::integer as b from used u group by u.days, u.key) c
        on c.days = r.days and c.key = kk.key
    on conflict (range_days, key) do update set as_of = excluded.as_of, businesses = excluded.businesses
    returning 1
  )
  select (select count(*) from orgs) + (select count(*) from keys) into v_n;
  -- a business listed for this day by an earlier refresh that this one no longer finds (a recount to 0, a deletion)
  update app.product_usage_org_ranges o
     set total = 0, counts = '{}'::jsonb, refreshed_at = v_stamp
   where o.as_of = p_day and o.refreshed_at < v_stamp and o.total > 0;
  get diagnostics v_z = row_count;
  return v_n + v_z;
end;
$$;
revoke all on function app.product_usage_ranges_refresh(date) from public, anon, authenticated, service_role;

-- ----------------------------------------------------------------------------
-- The nightly job
-- ----------------------------------------------------------------------------
-- Answers the number of businesses brought up to yesterday in this run.
-- A lock or serialization conflict (40P01, 40001, 55P03) is not re-raised: re-raising would roll back every business
-- already counted in this run, while the business is simply counted again in 30 minutes; it is not a failure either. A
-- cancel (query_canceled, 57014: the statement timeout) is not a failure of the business: it ends the run without a raise,
-- so what was counted stays; the sums, the snapshot and the purge wait for the next run (the pending day is kept).
create or replace function app.run_product_usage(p_limit integer default 500, p_budget_ms integer default 45000,
                                                 p_snapshot_from time default time '04:30') returns integer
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
  v_stop boolean := false;
  v_min_day date;
  v_sums_from date;
  v_pending boolean;
  v_as_of date;
begin
  if not pg_try_advisory_xact_lock(hashtext('app.run_product_usage')) then
    return 0;
  end if;
  for r in
    select o.id, (o.created_at at time zone 'Asia/Jerusalem')::date as made_on, t.counted_through,
           coalesce(t.backfilled, false) as backfilled
      from public.organizations o
      left join app.product_usage_turns t on t.organization_id = o.id
     where o.deleted_at is null
       and (t.counted_through is null or t.counted_through < v_target)
     order by t.counted_through nulls first, o.id
     limit least(greatest(coalesce(p_limit, 500), 0), 5000)
  loop
    exit when v_stop or clock_timestamp() - v_started > v_budget;
    -- a business whose first days were never counted reaches back 30 days; later, at most 7 missed days
    v_start := greatest(coalesce(r.counted_through + 1, v_target - 29),
                        case when r.backfilled then v_target - 6 else v_target - 29 end,
                        r.made_on);
    v_state := null;
    begin
      v_day := v_start;
      while v_day <= v_target loop
        perform app.product_usage_count_day(r.id, v_day);
        v_day := v_day + 1;
      end loop;
      insert into app.product_usage_turns as t (organization_id, counted_through, backfilled, failures, counted_at)
      values (r.id, v_target, true, 0, now())
      on conflict (organization_id) do update set counted_through = v_target, backfilled = true, failures = 0, counted_at = now();
      if r.counted_through is not null and r.counted_through + 1 < v_start then
        perform app.log_platform('product_usage.gap', r.id,
                                 jsonb_build_object('from', r.counted_through + 1, 'to', v_start - 1));
      end if;
      v_done := v_done + 1;
      v_min_day := least(coalesce(v_min_day, v_start), v_start);
    exception
      when query_canceled then
        v_stop := true;
      when others then
        get stacked diagnostics v_state = returned_sqlstate;
    end;
    if v_state is not null and v_state not in ('40P01', '40001', '55P03', '57014') then
      -- its own block: a business purged since the loop began (23503 here) must not roll back the whole run
      begin
        insert into app.product_usage_turns as t (organization_id, counted_through, backfilled, failures, counted_at)
        values (r.id, coalesce(r.counted_through, v_start - 1), false, 1, now())
        on conflict (organization_id) do update set failures = least(t.failures + 1, 3), counted_at = now()
        returning t.failures into v_failures;
        if v_failures >= 3 then
          update app.product_usage_turns set counted_through = v_target, backfilled = true, failures = 0, counted_at = now()
           where organization_id = r.id;
          -- the days this business will never be counted for, so a lost range is never silent
          perform app.log_platform('product_usage.skipped', r.id,
                                   jsonb_build_object('from', coalesce(r.counted_through + 1, v_start), 'to', v_target,
                                                      'sqlstate', v_state));
        end if;
      exception
        when query_canceled then
          v_stop := true;
        when others then
          null;
      end;
    end if;
  end loop;

  -- remember what waits, before anything below can fail
  update app.product_usage_state s
     set sums_from = case when v_min_day is null then s.sums_from else least(coalesce(s.sums_from, v_min_day), v_min_day) end,
         ranges_pending = s.ranges_pending or v_done > 0
   where s.id
  returning s.sums_from, s.ranges_pending, s.ranges_as_of into v_sums_from, v_pending, v_as_of;
  if v_stop then
    return v_done;
  end if;

  -- the platform-wide sums from the earliest day still waiting, and always the last week
  begin
    perform app.product_usage_key_days_refresh(least(coalesce(v_sums_from, v_target - 6), v_target - 6), v_target);
    update app.product_usage_state set sums_from = null where id;
  exception
    when query_canceled then
      perform app.log_platform('product_usage.sums_failed', null, jsonb_build_object('sqlstate', '57014'));
      return v_done;
    when others then
      get stacked diagnostics v_state = returned_sqlstate;
      perform app.log_platform('product_usage.sums_failed', null, jsonb_build_object('sqlstate', v_state));
  end;

  -- the per-business snapshot of yesterday's ranges, when anything was counted since it was made, and only once no
  -- business waits to be counted for yesterday (a partial snapshot is never made), or from the night's last slot
  -- (p_snapshot_from, 04:30 UTC; tests pass a later time), so a platform too large for one night still gets one (the read
  -- then says it is not complete)
  if (coalesce(v_pending, false) or v_as_of is distinct from v_target)
     and (not exists (select 1 from public.organizations o
                        left join app.product_usage_turns t on t.organization_id = o.id
                       where o.deleted_at is null and (t.counted_through is null or t.counted_through < v_target))
          or (now() at time zone 'UTC')::time >= coalesce(p_snapshot_from, time '04:30')) then
    begin
      perform app.product_usage_ranges_refresh(v_target);
      update app.product_usage_state set ranges_pending = false, ranges_as_of = v_target where id;
    exception
      when query_canceled then
        perform app.log_platform('product_usage.ranges_failed', null, jsonb_build_object('sqlstate', '57014'));
        return v_done;
      when others then
        get stacked diagnostics v_state = returned_sqlstate;
        perform app.log_platform('product_usage.ranges_failed', null, jsonb_build_object('sqlstate', v_state));
    end;
  end if;

  -- counts older than 25 months (a no-op until the owner pastes _product_usage_purge.sql)
  begin
    perform app.run_product_usage_purge();
  exception
    when query_canceled then
      return v_done;
    when others then
      get stacked diagnostics v_state = returned_sqlstate;
      perform app.log_platform('product_usage.purge_failed', null, jsonb_build_object('sqlstate', v_state));
  end;
  return v_done;
end;
$$;
revoke all on function app.run_product_usage(integer, integer, time) from public, anon, authenticated, service_role;

-- Removal of counts older than 25 months: the delete lives in _product_usage_purge.sql, pasted by the owner. Called by
-- app.run_product_usage at the end of each run (no cron job of its own).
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
    perform cron.schedule('crm-product-usage', '2,32 1-4 * * *', 'select app.run_product_usage(500, 45000);');
  end if;
end;
$$;

-- ----------------------------------------------------------------------------
-- Platform read
-- ----------------------------------------------------------------------------
-- {keys, from, to, grain, org, counted_through, waiting, first_day, by_business, snapshot_complete,
--  series: [{period, key, count, peak_businesses}], totals: {key: {count, peak_businesses, businesses}},
--  businesses: [{id, total, counts: {key: n}}], business_total, offset, limit, next_offset}.
-- grain day | week (from Sunday) | month; at most 366 days. Without a business the series and totals come from the kept
-- sums (peak_businesses = the most businesses on one day of the period); the number of distinct businesses per capability
-- and the business page (by total, then id) from the kept snapshot, only for a range of exactly 7, 30 or 90 days ending on
-- the snapshot's day (by_business true), else null and [].
-- For one business everything comes from its own rows.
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
  v_by_business boolean;
  v_range integer;
  v_series jsonb;
  v_totals jsonb;
  v_distinct jsonb := '{}'::jsonb;
  v_page jsonb := '[]'::jsonb;
  v_business_total bigint;
  v_through date;
  v_waiting bigint;
  v_first date;
  v_complete boolean;
begin
  perform app.require_platform(array['support', 'readonly', 'finance']);
  if p_from is null or p_to is null or p_from > p_to or p_from < date '2026-01-01' or p_to > v_today
     or p_to - p_from > 365 then
    raise exception 'dates out of range' using errcode = '22023', hint = 'product_usage:range';
  end if;
  if v_grain not in ('day', 'week', 'month') then
    raise exception 'unknown grain' using errcode = '22023', hint = 'product_usage:grain';
  end if;
  v_range := p_to - p_from + 1;
  -- the per-business part only for the ranges the job keeps (7, 30, 90 days) ending on the snapshot's day
  v_by_business := p_org is null and v_range in (7, 30, 90)
                   and exists (select 1 from app.product_usage_range_keys k where k.range_days = v_range and k.as_of = p_to);

  if p_org is null then
    with rows as (
      select k.key, k.count, k.businesses,
             case v_grain
               when 'day' then k.day
               when 'week' then k.day - extract(dow from k.day)::integer
               else date_trunc('month', k.day)::date
             end as period
        from app.product_usage_key_days k
       where k.day >= p_from and k.day <= p_to and k.count > 0
    ), per_period as (
      select r.period, r.key, sum(r.count)::bigint as n, max(r.businesses)::bigint as b
        from rows r group by r.period, r.key
    ), per_key as (
      select r.key, sum(r.count)::bigint as n, max(r.businesses)::bigint as b
        from rows r group by r.key
    )
    select coalesce((select jsonb_agg(jsonb_build_object('period', p.period, 'key', p.key, 'count', p.n, 'peak_businesses', p.b)
                                      order by p.period, p.key) from per_period p), '[]'::jsonb),
           coalesce((select jsonb_object_agg(k.key, jsonb_build_object('count', k.n, 'peak_businesses', k.b)) from per_key k), '{}'::jsonb)
      into v_series, v_totals;
  else
    with rows as (
      select u.key, u.count,
             case v_grain
               when 'day' then u.day
               when 'week' then u.day - extract(dow from u.day)::integer
               else date_trunc('month', u.day)::date
             end as period
        from app.product_usage_days u
       where u.organization_id = p_org and u.day >= p_from and u.day <= p_to and u.count > 0
    ), per_period as (
      select r.period, r.key, sum(r.count)::bigint as n from rows r group by r.period, r.key
    ), per_key as (
      select r.key, sum(r.count)::bigint as n from rows r group by r.key
    )
    select coalesce((select jsonb_agg(jsonb_build_object('period', p.period, 'key', p.key, 'count', p.n, 'peak_businesses', 1)
                                      order by p.period, p.key) from per_period p), '[]'::jsonb),
           coalesce((select jsonb_object_agg(k.key, jsonb_build_object('count', k.n, 'peak_businesses', 1, 'businesses', 1))
                       from per_key k), '{}'::jsonb)
      into v_series, v_totals;
  end if;

  if v_by_business then
    -- one row per business from the kept snapshot (product_usage_org_ranges_page_idx), whatever the number of keys or
    -- days; the count, the page and the distinct counts in one statement, so they come from one snapshot of the tables
    with snap as (
      select o.organization_id, o.total, o.counts
        from app.product_usage_org_ranges o
       where o.range_days = v_range and o.as_of = p_to and o.total > 0
    )
    select (select count(*) from snap),
           coalesce((select jsonb_agg(jsonb_build_object('id', p.organization_id, 'total', p.total, 'counts', p.counts)
                                      order by p.total desc, p.organization_id)
                       from (select * from snap order by total desc, organization_id limit v_limit offset v_offset) p),
                    '[]'::jsonb),
           coalesce((select jsonb_object_agg(k.key, k.businesses)
                       from app.product_usage_range_keys k
                      where k.range_days = v_range and k.as_of = p_to and k.businesses > 0), '{}'::jsonb)
      into v_business_total, v_page, v_distinct;
    select coalesce(jsonb_object_agg(t.key, t.value || jsonb_build_object('businesses', coalesce(v_distinct -> t.key, '0'::jsonb))), '{}'::jsonb)
      into v_totals
      from jsonb_each(v_totals) t;
  end if;

  select min(t.counted_through) into v_through
    from public.organizations o
    join app.product_usage_turns t on t.organization_id = o.id
   where o.deleted_at is null;
  select count(*) into v_waiting
    from public.organizations o
    left join app.product_usage_turns t on t.organization_id = o.id
   where o.deleted_at is null and (t.counted_through is null or t.counted_through < v_today - 1);
  select min(k.day) into v_first from app.product_usage_key_days k where k.count > 0;
  -- the snapshot holds every business's counts of yesterday: nothing waits to be counted or summed into it
  select coalesce(not s.ranges_pending and s.ranges_as_of = v_today - 1, false) and v_waiting = 0
    into v_complete
    from app.product_usage_state s where s.id;

  perform app.log_platform('product_usage.read', p_org,
                           jsonb_build_object('from', p_from, 'to', p_to, 'grain', v_grain, 'one_business', p_org is not null));
  return jsonb_build_object(
           'keys', to_jsonb(app.product_usage_keys()),
           'from', p_from, 'to', p_to, 'grain', v_grain, 'org', p_org,
           'counted_through', v_through, 'waiting', v_waiting, 'first_day', v_first,
           'snapshot_complete', coalesce(v_complete, false),
           'by_business', v_by_business,
           'series', v_series, 'totals', v_totals,
           'businesses', v_page, 'business_total', v_business_total,
           'offset', v_offset, 'limit', v_limit,
           'next_offset', case when v_by_business and v_offset + v_limit < v_business_total then v_offset + v_limit end);
end;
$$;
revoke all on function public.platform_product_usage(date, date, text, uuid, integer, integer) from public, anon;
grant execute on function public.platform_product_usage(date, date, text, uuid, integer, integer) to authenticated;
