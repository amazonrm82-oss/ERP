-- Times OPS-11's job steps and the platform read on the data of scripts/perf/product-usage.sql (not run by CI).
--   psql "$TEST_DATABASE_URL" -v ON_ERROR_STOP=1 -f scripts/perf/product-usage-measure.sql
-- (a) the job's platform-wide sums of the last week and of 30 days (the longest catch-up of a new business);
-- (b) the job's range snapshot (7, 30, 90 days ending yesterday), with foreign keys off (made-up business ids);
-- (c) the read as support at aal2: 90 days by day with the business page (first and a late page), 30 days, 7 days, 365
--     days by month (kept sums only) and one business over 90 days; three runs each.
-- Everything runs in transactions that are rolled back, except (b), whose snapshot the reads need.
\set QUIET on
\pset pager off
select current_database() like '%\_test' as is_test \gset
\if :is_test
\else
  \echo 'refusing: not a _test database'
  \quit
\endif
set jit = off;
select u.id as staff from auth.users u where u.email = 'perf-usage-staff@example.test' \gset
select ((now() at time zone 'Asia/Jerusalem')::date - 1)::text as y \gset

\echo '=== (a) sums: the last week, then 30 days'
begin;
\timing on
select app.product_usage_key_days_refresh(:'y'::date - 6, :'y'::date);
select app.product_usage_key_days_refresh(:'y'::date - 29, :'y'::date);
\timing off
commit;
select app.product_usage_key_days_refresh(:'y'::date - 91, :'y'::date) \g /dev/null

\echo '=== (b) the range snapshot'
begin;
set local session_replication_role = replica;
\timing on
select app.product_usage_ranges_refresh(:'y'::date);
\timing off
commit;
analyze app.product_usage_org_ranges;

\echo '=== (c) reads as support at aal2, x3 each'
begin;
select set_config('request.jwt.claims', json_build_object('sub', :'staff', 'role', 'authenticated', 'aal', 'aal2')::text, true) \g /dev/null
set local role authenticated;
\timing on
select (u ->> 'business_total') as total, jsonb_array_length(u -> 'businesses') as page from (select public.platform_product_usage(:'y'::date - 89, :'y'::date, 'day', null, 50, 0) u) x;
select length(public.platform_product_usage(:'y'::date - 89, :'y'::date, 'day', null, 50, 0)::text) \g /dev/null
select length(public.platform_product_usage(:'y'::date - 89, :'y'::date, 'day', null, 50, 4900)::text) \g /dev/null
select length(public.platform_product_usage(:'y'::date - 29, :'y'::date, 'week', null, 50, 0)::text) \g /dev/null
select length(public.platform_product_usage(:'y'::date - 29, :'y'::date, 'week', null, 50, 0)::text) \g /dev/null
select length(public.platform_product_usage(:'y'::date - 6, :'y'::date, 'day', null, 50, 0)::text) \g /dev/null
select length(public.platform_product_usage(:'y'::date - 6, :'y'::date, 'day', null, 50, 0)::text) \g /dev/null
select length(public.platform_product_usage(greatest(:'y'::date - 364, date '2026-01-01'), :'y'::date, 'month', null, 50, 0)::text) \g /dev/null
select length(public.platform_product_usage(greatest(:'y'::date - 364, date '2026-01-01'), :'y'::date, 'month', null, 50, 0)::text) \g /dev/null
select length(public.platform_product_usage(:'y'::date - 89, :'y'::date, 'week', '00000000-0000-4000-9011-000000000007', 50, 0)::text) \g /dev/null
\timing off
rollback;
