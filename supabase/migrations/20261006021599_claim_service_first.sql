-- RVW-76 (backlog follow-up of MSG-05/MSG-06): claim a business's due SERVICE messages before its marketing ones.
--
-- public.claim_jobs took each business's due jobs oldest first (20 per business, skip locked). Behind a big marketing
-- backlog a due meeting reminder (or any service type, app.service_message_types()) was not among the first 20, and once
-- the business reached its per-minute rate (public.job_message_may_send) the reminder waited a minute per check and could
-- lose the claim to the marketing jobs moved to the same next minute.
--
-- Now, inside the same per-business candidate pass (the businesses, their order by first due time, the 500 cap, the 20
-- per business, skip locked, leases, the last-try rule and the channel rule are all unchanged), a business's due
-- message.send jobs whose payload message_type is a service type rank first (by due time), then every due job by due time
-- as before. Each rank keeps the due time of the job the old order put at that rank, so the order between businesses
-- (rank, then that due time) and which businesses fit in the claim are as before. The claim's answer keeps its shape and its
-- order (rank, due, id): the worker handles a claim in that order, so a service message takes the business's minute of
-- rate before the marketing jobs of the same claim. Nothing in
-- public.job_message_may_send changes (its 'rate' move already never moves a service type). Other kinds rank as before.
--
-- The service candidates are read through a new partial index (organization_id, next_run_at, id) over message.send jobs of
-- a service type that are queued, failed or running, so a large marketing backlog is never sorted. The predicate names
-- app.service_message_types() (immutable): rows are judged by the list in force when they were written, so a later change
-- of the list should be followed by a reindex of jobs_service_due_idx. A stale row only changes a job's rank (an old job
-- of a newly listed type ranks by due time, an old job of a type taken off the list ranks first); the second read still
-- takes every due job, so nothing is lost or claimed twice (test 514).
--
-- Safe to run twice; no drop, no delete. Grants re-stated.

create index if not exists jobs_service_due_idx on app.jobs (organization_id, next_run_at, id)
  where kind = 'message.send'
    and (payload ->> 'message_type') = any (app.service_message_types())
    and status in ('queued', 'failed', 'running');

create or replace function public.claim_jobs(p_kinds text[], p_limit integer default 20, p_lease_seconds integer default 120,
                                             p_channels text[] default null)
returns jsonb
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_limit integer := least(greatest(coalesce(p_limit, 20), 1), 100);
  v_lease interval := make_interval(secs => least(greatest(coalesce(p_lease_seconds, 120), 30), 900));
  v_result jsonb;
begin
  if p_kinds is null or cardinality(p_kinds) = 0 then
    return '[]'::jsonb;
  end if;

  -- a worker asked for these kinds now (app.job_wake_kinds wakes it every minute for them); at most once a minute
  -- per kind, and never waiting on another worker's open claim (skip locked)
  update app.job_kind_seen s set last_claimed_at = now()
   where s.kind in (select x.kind from app.job_kind_seen x
                     where x.kind = any (p_kinds)
                       and (x.last_claimed_at is null or x.last_claimed_at < now() - interval '1 minute')
                     for update skip locked);

  -- PKG-03 (773) ג review 3: the message channels this worker has a provider for, at most once a minute per channel
  if 'message.send' = any (p_kinds) and p_channels is not null then
    -- (the three rows exist; never waiting on another worker's open claim, as the kinds above)
    update app.message_channels_asked a set last_asked_at = now()
     where a.channel in (select x.channel from app.message_channels_asked x
                          where x.channel = any (p_channels) and x.last_asked_at < now() - interval '1 minute'
                          for update skip locked);
  end if;

  -- a lease that ran out on the last try: the job is dead
  update app.jobs j
     set status = 'dead', lease_id = null, locked_until = null, finished_at = now(),
         last_error = 'lease expired'
   where j.id in (select x.id from app.jobs x
                   where x.status = 'running' and x.locked_until < now()
                     and x.attempts >= app.job_max_attempts() and x.kind = any (p_kinds)
                     and app.job_channel_asked(x.kind, x.payload, p_channels)
                   for update skip locked);

  with orgs as (
    select j.organization_id, min(j.next_run_at) as first_at
      from app.jobs j
     where j.kind = any (p_kinds)
       and ((j.status in ('queued', 'failed') and j.next_run_at <= now())
            or (j.status = 'running' and j.locked_until < now()))
       -- never past the last try (review L-b): such a job never takes a place another business's or job's turn needs
       and j.attempts < app.job_max_attempts()
       -- MSG-01: a message of a channel the worker has no provider for is not claimed; it waits, uncounted
       and app.job_channel_asked(j.kind, j.payload, p_channels)
     group by j.organization_id
     order by first_at
     limit 500
  ), cand as (
    select c.id, c.rn, c.next_run_at
      from orgs o
      cross join lateral (
        -- RVW-76: within the business, its due SERVICE messages (app.service_message_types(): a meeting reminder, a
        -- requested document, ...) come first, then everything by due time as before. Two bounded index reads (the service
        -- one through jobs_service_due_idx), never a sort of the whole backlog. Each rank keeps the due time the job at that
        -- rank had in the old order (its slot), so the order between businesses (rank, then due time) is exactly as before:
        -- a business's turn never moves because its service message is newer than its marketing backlog
        with s as (
          (select j.id, j.next_run_at, 0 as pri
             from app.jobs j
            where j.organization_id = o.organization_id
              and 'message.send' = any (p_kinds)
              and j.kind = 'message.send'
              and (j.payload ->> 'message_type') = any (app.service_message_types())
              and j.status in ('queued', 'failed', 'running')
              and ((j.status in ('queued', 'failed') and j.next_run_at <= now())
                   or (j.status = 'running' and j.locked_until < now()))
              and j.attempts < app.job_max_attempts()
              and app.job_channel_asked(j.kind, j.payload, p_channels)
            order by j.next_run_at, j.id
            limit v_limit)
          union all
          (select j.id, j.next_run_at, 1 as pri
             from app.jobs j
            where j.organization_id = o.organization_id
              and j.kind = any (p_kinds)
              and ((j.status in ('queued', 'failed') and j.next_run_at <= now())
                   or (j.status = 'running' and j.locked_until < now()))
              and j.attempts < app.job_max_attempts()
              and app.job_channel_asked(j.kind, j.payload, p_channels)
            order by j.next_run_at, j.id
            limit v_limit)
        ), u as (
          -- a service job is in both reads: it keeps its service rank
          select distinct on (s.id) s.id, s.next_run_at, s.pri from s order by s.id, s.pri
        ), r as (
          select u.id, row_number() over (order by u.pri, u.next_run_at, u.id) as rn from u
        ), t as (
          -- the old order's due times: the second read holds every due job up to the limit, so one slot per rank
          select s.next_run_at as slot_at, row_number() over (order by s.next_run_at, s.id) as k from s where s.pri = 1
        )
        select r.id, r.rn, t.slot_at as next_run_at
          from r join t on t.k = r.rn
      ) c
  ), picked as (
    select j.id, c.rn, c.next_run_at as due_at
      from app.jobs j
      join cand c on c.id = j.id
     where ((j.status in ('queued', 'failed') and j.next_run_at <= now())
            or (j.status = 'running' and j.locked_until < now()))
       -- never past the last try: a job the dead-on-last-try update skipped (locked) waits for the next claim
       and j.attempts < app.job_max_attempts()
       and app.job_channel_asked(j.kind, j.payload, p_channels)
     order by c.rn, c.next_run_at, c.id
     limit v_limit
     for update of j skip locked
  ), claimed as (
    update app.jobs j
       set status = 'running', attempts = j.attempts + 1, lease_id = gen_random_uuid(),
           locked_until = now() + v_lease, started_at = now()
      from picked p
     where j.id = p.id
    returning j.id, j.lease_id, j.kind, j.organization_id, j.payload, j.attempts, p.rn, p.due_at
  )
  select coalesce(jsonb_agg(jsonb_build_object(
           'id', c.id, 'lease', c.lease_id, 'kind', c.kind, 'organization_id', c.organization_id,
           'payload', c.payload, 'attempt', c.attempts) order by c.rn, c.due_at, c.id), '[]'::jsonb)
    into v_result
    from claimed c;
  return v_result;
end;
$$;
revoke all on function public.claim_jobs(text[], integer, integer, text[]) from public, anon, authenticated;
grant execute on function public.claim_jobs(text[], integer, integer, text[]) to service_role;
