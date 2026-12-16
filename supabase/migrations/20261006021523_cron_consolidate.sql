-- =============================================================================
-- Cron headroom (RVW-152 follow-up): four every-minute sweeps run as one job
-- =============================================================================
-- pg_cron starts every job of a minute at once, and test 438 bounds the starts per minute (14 by day, 15 in
-- 01:00-04:59). Nine jobs ran every minute, so almost every minute was already at the bound and new jobs had no room.
-- Four of the every-minute jobs now run inside one job, `crm-minute-sweeps`, which frees three starts in every minute
-- of the day (day maximum 14 -> 11, night maximum 15 -> 12).
--
-- Combined (each command copied from its latest definition, called with the same arguments):
--   crm-absence-return     select app.return_absence_leads();           (018700)
--   crm-rotation-waiting   select app.assign_waiting_rotation_leads();  (016100)
--   crm-response-target    select app.check_lead_responses();           (016700; function last redefined in 019600)
--   crm-computed-fields    select app.queue_computed_jobs();            (021410)
-- Why these four are safe in one transaction: none calls pg_net or anything that must commit before the next one runs;
-- none relies on now() being fresh beyond a few seconds (each judges due rows by now() and moves them by minutes);
-- each already handles its rows one by one in its own exception block and never raises over a row; each reads a small
-- queue (due rows only, capped per business and per run). The only locks held longer are the few lead rows a step
-- locked and the computed-jobs advisory lock (a try-lock, so a parallel run only skips).
-- Order: return_absence_leads, assign_waiting_rotation_leads (both may wait on a lead row lock: `for update`), then
-- check_lead_responses (`for update nowait`) and queue_computed_jobs (a try-lock), which never wait. So a lock wait never
-- prolongs a lock that the response check or the computed queue took (they run after every possible wait).
-- lock_timeout: the absence step runs with lock_timeout 5s (restored after it, also on the exception path). Its
-- per-row block catches 55P03 (a `when others`), rolls back that row and moves it 10 minutes on; its fallback update
-- has its own block, so a timeout never loses more than that row. The rotation step runs without one: its per-row
-- handler's own fallback update (`app.rotation_waiting_leads` set next_check_at) is not in a nested block, so a 55P03
-- there (the waiting row locked by a lead purge's cascade or a business reset longer than 5 s) would end the whole
-- step's run for that minute; it keeps today's behaviour (it waits, as the single job did).
-- The hosted `postgres` role, which pg_cron runs jobs as, has no statement_timeout (checked by the lead).
-- Each step runs in its own block: a failure logs one warning with its SQL state and never stops the others. A query
-- cancel is not caught by `when others`, so it would end the whole job's transaction, as it ended the single job
-- before.
--
-- Kept as their own jobs on purpose:
--   crm-notifications, crm-meeting-reminders, crm-jobs-wake   call pg_net (app.dispatch_push, app.wake_job_worker),
--                                                              whose request is sent only at commit;
--   crm-process-outbox                                        loops in rounds within its own transaction and is the
--                                                              heaviest every-minute job (the automation engine);
--   crm-lead-scores                                           locks up to 5,000 lead rows per run; joining it would hold
--                                                              the other steps' locks and commits behind it.
--
-- The old jobs are removed only when they exist; cron.schedule with an existing name replaces it. Safe to run twice.
-- No pg_cron in the local test database: the guard skips the cron calls there, as every other migration does.

create or replace function app.run_minute_sweeps() returns void
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_lock_timeout text := current_setting('lock_timeout');
begin
  begin
    perform set_config('lock_timeout', '5s', true);
    perform app.return_absence_leads();
  exception when others then
    raise warning 'minute sweep return_absence_leads failed: %', sqlstate;
  end;
  perform set_config('lock_timeout', v_lock_timeout, true);
  begin
    perform app.assign_waiting_rotation_leads();
  exception when others then
    raise warning 'minute sweep assign_waiting_rotation_leads failed: %', sqlstate;
  end;
  begin
    perform app.check_lead_responses();
  exception when others then
    raise warning 'minute sweep check_lead_responses failed: %', sqlstate;
  end;
  begin
    perform app.queue_computed_jobs();
  exception when others then
    raise warning 'minute sweep queue_computed_jobs failed: %', sqlstate;
  end;
end;
$$;
revoke all on function app.run_minute_sweeps() from public, anon, authenticated, service_role;

do $$
begin
  if exists (select 1 from pg_extension where extname = 'pg_cron') then
    if exists (select 1 from cron.job where jobname = 'crm-computed-fields') then
      perform cron.unschedule('crm-computed-fields');
    end if;
    if exists (select 1 from cron.job where jobname = 'crm-response-target') then
      perform cron.unschedule('crm-response-target');
    end if;
    if exists (select 1 from cron.job where jobname = 'crm-rotation-waiting') then
      perform cron.unschedule('crm-rotation-waiting');
    end if;
    if exists (select 1 from cron.job where jobname = 'crm-absence-return') then
      perform cron.unschedule('crm-absence-return');
    end if;
    perform cron.schedule('crm-minute-sweeps', '* * * * *', 'select app.run_minute_sweeps();');
  end if;
end;
$$;
