-- RVW-76 perf check: public.claim_jobs with a big marketing backlog and a few service messages.
-- Run against the LOCAL throwaway test database only (psql -f), inside one transaction that is rolled back.
-- One business holds 50,000 due marketing message jobs (the oldest in the queue) and 5 due service jobs (its newest); 20 other businesses hold
-- 1,000 due marketing jobs each (70,005 jobs in all). Each claim takes 20 and is rolled back to a savepoint, so every
-- run sees the same queue; the plan is analyzed first.
\timing on
begin;
-- park whatever the test run left so only these jobs are due
update app.jobs set status = 'done', lease_id = null, locked_until = null where status in ('queued', 'failed', 'running');
-- 21 businesses of their own (rolled back with the rest)
create temp table perf_orgs on commit drop as select gen_random_uuid() as id, g as n from generate_series(1, 21) g;
insert into public.organizations (id, name, slug) select id, 'perf claim ' || n, 'perf-claim-' || replace(id::text, '-', '') from perf_orgs;
insert into app.jobs (organization_id, kind, payload, next_run_at)
select o.id, 'message.send',
       jsonb_build_object('channel', 'email', 'lead_id', gen_random_uuid(), 'message_type', 'marketing'),
       now() - interval '4 hours' + make_interval(secs => g)
  from perf_orgs o cross join generate_series(1, 50000) g where o.n = 1;
insert into app.jobs (organization_id, kind, payload, next_run_at)
select o.id, 'message.send',
       jsonb_build_object('channel', 'email', 'lead_id', gen_random_uuid(), 'message_type', 'meeting_reminder'),
       now() - make_interval(secs => g)
  from perf_orgs o cross join generate_series(1, 5) g where o.n = 1;
insert into app.jobs (organization_id, kind, payload, next_run_at)
select o.id, 'message.send',
       jsonb_build_object('channel', 'email', 'lead_id', gen_random_uuid(), 'message_type', 'marketing'),
       now() - interval '3 hours' + make_interval(secs => g)
  from perf_orgs o cross join generate_series(1, 1000) g where o.n > 1;
analyze app.jobs;
-- the claim: at limit 20 among 21 businesses the big business gets one place, and it must be a service job (not marketing)
savepoint s;
\echo claim
select count(*) filter (where (j ->> 'payload')::jsonb ->> 'message_type' = 'meeting_reminder') as service_claimed,
       count(*) as claimed
  from jsonb_array_elements(public.claim_jobs(array['message.send'], 20, 120, array['email'])) j
 where (j ->> 'organization_id')::uuid = (select id from perf_orgs where n = 1);
rollback to savepoint s;
\echo claim
select public.claim_jobs(array['message.send'], 20, 120, array['email']) is not null as ok;
rollback to savepoint s;
\echo claim
select public.claim_jobs(array['message.send'], 20, 120, array['email']) is not null as ok;
rollback to savepoint s;
\echo claim
select public.claim_jobs(array['message.send'], 100, 120, array['email']) is not null as ok_100;
rollback to savepoint s;
\echo claim
rollback;
