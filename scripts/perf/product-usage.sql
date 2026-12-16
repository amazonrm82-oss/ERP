-- Performance probe for OPS-11 product usage (delta review; not run by CI).
--
-- Run ONLY against your own local throwaway test database (a database built by `npm run test:db`, name ending in _test):
--   psql "$TEST_DATABASE_URL" -v ON_ERROR_STOP=1 -f scripts/perf/product-usage.sql
-- It loads 5,000 made-up businesses x 15 capabilities x 92 days ending yesterday (6,900,000 daily counts, every business
-- using every capability every day: the worst case) into app.product_usage_days, with foreign keys off, and one support
-- user (perf-usage-staff@example.test). Then run scripts/perf/product-usage-measure.sql. The next test:db rebuilds the
-- database.
\set QUIET on
\pset pager off
select current_database() like '%\_test' as is_test \gset
\if :is_test
\else
  \echo 'refusing: not a _test database'
  \quit
\endif

begin;
set local session_replication_role = replica;
insert into app.product_usage_days (organization_id, day, key, count)
select ('00000000-0000-4000-9011-' || lpad(to_hex(b), 12, '0'))::uuid, (now() at time zone 'Asia/Jerusalem')::date - d, k,
       1 + (b * 7 + d) % 23
  from generate_series(1, 5000) b
 cross join generate_series(1, 92) d
 cross join unnest((app.product_usage_keys())[1:15]) k
on conflict do nothing;
with u as (insert into auth.users (email) values ('perf-usage-staff@example.test') on conflict do nothing returning id)
insert into app.platform_staff (user_id, role) select id, 'support' from u on conflict (user_id) do nothing;
commit;
vacuum analyze app.product_usage_days;
\echo 'loaded'
