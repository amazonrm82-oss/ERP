-- Times public.customer_money_columns (PAY-03 / BAL-02 columns for payment recorders, backlog 14) on the newest business
-- made by scripts/perf/customer-debt.sql (20,000 contacts, one company of 2,000, 50 of 20, 4,000 invoices, 2,000
-- allocated payments). Not run by CI.
--   psql "$TEST_DATABASE_URL" -v ON_ERROR_STOP=1 -f scripts/perf/customer-debt.sql
--   psql "$TEST_DATABASE_URL" -v ON_ERROR_STOP=1 -f scripts/perf/recorder-money-columns-measure.sql
-- As a manager by role (role authenticated + JWT claims, so RLS applies as for a real caller), three runs each of: the first
-- contacts page (50 contacts without a company, each with an invoice), a page of 50 contacts of the big company (one
-- company worked out once), a page of 50 company contacts spread over the small companies, 200 contacts, and the 50
-- companies; then the same first page with team visibility, where the manager reads nothing (no rows). Rolled back.
\set QUIET on
\pset pager off
select current_database() like '%\_test' as is_test \gset
\if :is_test
\else
  \echo 'refusing: not a _test database'
  \quit
\endif
select id as org from public.organizations where name = 'perf debt business' order by created_at desc limit 1 \gset

begin;
with u as (insert into auth.users (email, raw_user_meta_data)
           values ('perf-mgr-' || gen_random_uuid() || '@example.test', '{"full_name":"perf manager"}') returning id)
select id as mgr from u \gset
insert into public.memberships (organization_id, user_id, role, status) values (:'org', :'mgr', 'manager', 'active');
select array_agg(id order by first_name) as plain50 from (select id, first_name from public.contacts where organization_id = :'org' and company_id is null and substr(first_name, 6)::int between 3001 and 3050) x \gset
select array_agg(id) as big50 from (select id from public.contacts where organization_id = :'org' and substr(first_name, 6)::int between 1 and 50) x \gset
select array_agg(id) as small50 from (select id from public.contacts where organization_id = :'org' and substr(first_name, 6)::int between 2001 and 2050) x \gset
select array_agg(id) as plain200 from (select id from public.contacts where organization_id = :'org' and substr(first_name, 6)::int between 3001 and 3200) x \gset
select array_agg(id) as cos50 from (select id from public.companies where organization_id = :'org' order by name limit 50) x \gset

select set_config('request.jwt.claims', json_build_object('sub', :'mgr', 'role', 'authenticated')::text, true) \g /dev/null
set local role authenticated;
\timing on
\echo '--- 50 contacts without a company x3'
select jsonb_array_length(public.customer_money_columns(:'org', 'contact', :'plain50') -> 'rows');
select jsonb_array_length(public.customer_money_columns(:'org', 'contact', :'plain50') -> 'rows');
select jsonb_array_length(public.customer_money_columns(:'org', 'contact', :'plain50') -> 'rows');
\echo '--- 50 contacts of the big company (2,000 contacts, 2,000 invoices) x3'
select jsonb_array_length(public.customer_money_columns(:'org', 'contact', :'big50') -> 'rows');
select jsonb_array_length(public.customer_money_columns(:'org', 'contact', :'big50') -> 'rows');
select jsonb_array_length(public.customer_money_columns(:'org', 'contact', :'big50') -> 'rows');
\echo '--- 50 contacts of small companies x3'
select jsonb_array_length(public.customer_money_columns(:'org', 'contact', :'small50') -> 'rows');
select jsonb_array_length(public.customer_money_columns(:'org', 'contact', :'small50') -> 'rows');
select jsonb_array_length(public.customer_money_columns(:'org', 'contact', :'small50') -> 'rows');
\echo '--- 200 contacts without a company x1'
select jsonb_array_length(public.customer_money_columns(:'org', 'contact', :'plain200') -> 'rows');
\echo '--- 50 companies (the big one included) x3'
select jsonb_array_length(public.customer_money_columns(:'org', 'company', :'cos50') -> 'rows');
select jsonb_array_length(public.customer_money_columns(:'org', 'company', :'cos50') -> 'rows');
select jsonb_array_length(public.customer_money_columns(:'org', 'company', :'cos50') -> 'rows');
\timing off
reset role;
update public.organizations set record_visibility = 'own' where id = :'org';
set local role authenticated;
\timing on
\echo '--- own visibility: the manager reads none of these rows x1'
select jsonb_array_length(public.customer_money_columns(:'org', 'contact', :'plain50') -> 'rows');
\timing off
rollback;
