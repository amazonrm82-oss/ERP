-- =============================================================================
-- RVW-198 (weekly review of 15 December 2026): AI step and WhatsApp drop upkeep
-- =============================================================================
-- (א) app.ai_step_tags (021486) follow a merge. public.merge_records joins the duplicate's tags into the kept record, so the
--   tag an AI classification step put on the duplicate now sits on the kept record; without its row it would read as a
--   person's tag and the next classification of that field would never remove it (rule (723) ג). From the `merged` timeline
--   entry (trigger activities_merge_ai_step_tags, as app.merge_external_id, 021458), app.merge_ai_step_tags moves each LIVE
--   row (released_at null) of the duplicate lead or contact to the kept record, only while the kept record holds that tag and
--   has no row of the same field and tag; a released row of the kept record for the same field and tag is made live again
--   instead (the kept record holds the tag because of the duplicate's step). Every other row of the duplicate goes with it
--   (on delete cascade), as before. Deals are never merged. Lock order: the kept record (locked by merge_records), then the
--   tag rows of both records.
--   Accepted (review): a merge can revive the kept record's released row while a person had put that tag back by hand.
-- (ב) a step row left `queued` whose OPS-04 job ended (done, dead or refused) without recording it, or whose job row is gone,
--   ends `failed` with code `job_ended`; one still queued past the step's 25-hour backstop (app.ai_step_wait_hours) while its
--   job is not running (or runs on a lease that expired) ends `failed` with code `timeout`, the code the waits job uses for the same case. Both through
--   app.ai_step_mark (the run's log entry too) and app.ai_step_release (a run waiting for the result goes on at the waits
--   job's next pass). app.sweep_ai_step_jobs: step rows skip locked (the worker locks the job row first, then the step row;
--   the sweep takes no job row), 500 a run; pg_cron crm-ai-step-jobs-sweep (hourly at :17). A row is never touched while its
--   job runs on a live lease: compose and record judge such a row under their own locks; a lease that expired past the
--   backstop is no longer a running job. A job waiting for its retry (failed) is left alone until the backstop.
--   Ended step rows are removed 13 months after they ended by app.ai_step_jobs_purge_rows, defined in its own small file
--   (_ai_step_jobs_purge.sql, pasted by hand by the owner: it holds a delete), through app.run_ai_step_jobs_purge (pg_cron
--   crm-ai-step-jobs-purge, 02:37 UTC), a no-op until the file is pasted. A row any AUT-11 wait names, ended or not, is
--   kept (the wait's FK cascades, and ended waits are never removed).
-- (ג) app.whatsapp_drop_days rows already logged are removed 13 months after their day by app.whatsapp_drop_days_purge_rows,
--   in its own small file (_whatsapp_drop_days_purge.sql, pasted by hand), through app.run_whatsapp_drop_days_purge, called by
--   the existing pg_cron job crm-whatsapp-drops (00:53 UTC, unchanged minute) through app.run_whatsapp_drops_nightly: the
--   counts are logged first (app.flush_whatsapp_drops, 021490, unchanged), then the retention runs in its own block, so a
--   failing purge never undoes the log lines (the app.run_email_inbound_nightly pattern).
-- No pinned function is redefined. No statement starts with drop; no row is removed by this file. Safe to run twice.

-- ----------------------------------------------------------------------------
-- (א) the AI step's tags follow a merge
-- ----------------------------------------------------------------------------
create or replace function app.merge_ai_step_tags() returns trigger
language plpgsql security definer
set search_path = ''
as $$
declare
  v_merged uuid;
  v_keep   uuid;
  v_type   text;
  v_tags   uuid[];
begin
  if (new.metadata ->> 'merged_id') !~ '^[0-9a-fA-F-]{36}$' then
    return null;
  end if;
  v_merged := (new.metadata ->> 'merged_id')::uuid;
  if new.lead_id is not null then
    v_type := 'lead';
    v_keep := new.lead_id;
    select l.tag_ids into v_tags from public.leads l where l.organization_id = new.organization_id and l.id = v_keep;
  elsif new.contact_id is not null then
    v_type := 'contact';
    v_keep := new.contact_id;
    select c.tag_ids into v_tags from public.contacts c where c.organization_id = new.organization_id and c.id = v_keep;
  else
    return null;
  end if;
  if v_merged = v_keep or coalesce(cardinality(v_tags), 0) = 0 then
    return null;
  end if;

  -- a released row of the kept record for the same field and tag: live again
  update app.ai_step_tags k set released_at = null, added_at = least(k.added_at, m.added_at)
    from app.ai_step_tags m
   where k.organization_id = new.organization_id and k.entity_type = v_type and k.record_id = v_keep
     and k.released_at is not null
     and m.organization_id = new.organization_id and m.entity_type = v_type and m.record_id = v_merged
     and m.released_at is null and m.field_key = k.field_key and m.tag_id = k.tag_id
     and k.tag_id = any (v_tags);

  -- the duplicate's live rows move to the kept record where it has none of the same field and tag
  update app.ai_step_tags m
     set record_id = v_keep,
         lead_id = case when v_type = 'lead' then v_keep end,
         contact_id = case when v_type = 'contact' then v_keep end
   where m.organization_id = new.organization_id and m.entity_type = v_type and m.record_id = v_merged
     and m.released_at is null and m.tag_id = any (v_tags)
     and not exists (select 1 from app.ai_step_tags k
                      where k.organization_id = new.organization_id and k.entity_type = v_type and k.record_id = v_keep
                        and k.field_key = m.field_key and k.tag_id = m.tag_id);
  return null;
end;
$$;
revoke all on function app.merge_ai_step_tags() from public, anon, authenticated, service_role;

create or replace trigger activities_merge_ai_step_tags after insert on public.activities
  for each row
  when (new.type = 'system' and (new.lead_id is not null or new.contact_id is not null) and new.metadata ? 'merged_id')
  execute function app.merge_ai_step_tags();

-- ----------------------------------------------------------------------------
-- (ב) a queued step whose job ended, or that passed its backstop
-- ----------------------------------------------------------------------------
create index if not exists ai_step_jobs_queued_idx on app.ai_step_jobs (created_at) where state = 'queued';
create index if not exists ai_step_jobs_finished_idx on app.ai_step_jobs (finished_at) where state <> 'queued';

create or replace function app.sweep_ai_step_jobs(p_limit integer default 500) returns integer
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_row record;
  v_n integer := 0;
begin
  for v_row in
    select s.organization_id, s.run_id, s.step_key,
           case when j.id is null or j.status in ('done', 'dead', 'refused') then 'job_ended' else 'timeout' end as code
      from app.ai_step_jobs s
      left join app.jobs j on j.id = s.job_id
     where s.state = 'queued'
       and ((j.id is null and s.created_at < now() - interval '10 minutes')
            or j.status in ('done', 'dead', 'refused')
            or (s.created_at < now() - make_interval(hours => app.ai_step_wait_hours())
                and (j.status is distinct from 'running' or j.locked_until < now())))
     order by s.created_at
     limit greatest(coalesce(p_limit, 0), 0)
     for update of s skip locked
  loop
    perform app.ai_step_mark(v_row.organization_id, v_row.run_id, v_row.step_key, 'failed', v_row.code);
    perform app.ai_step_release(v_row.organization_id, v_row.run_id, v_row.step_key);
    v_n := v_n + 1;
  end loop;
  return v_n;
end;
$$;
revoke all on function app.sweep_ai_step_jobs(integer) from public, anon, authenticated, service_role;

-- the retention: a no-op until the owner pastes _ai_step_jobs_purge.sql
create or replace function app.run_ai_step_jobs_purge() returns integer
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_n integer := 0;
begin
  if to_regprocedure('app.ai_step_jobs_purge_rows(integer)') is null then
    return 0;
  end if;
  execute 'select app.ai_step_jobs_purge_rows($1)' into v_n using 20000;
  return coalesce(v_n, 0);
end;
$$;
revoke all on function app.run_ai_step_jobs_purge() from public, anon, authenticated, service_role;

do $$
begin
  if exists (select 1 from pg_extension where extname = 'pg_cron') then
    perform cron.schedule('crm-ai-step-jobs-sweep', '17 * * * *', 'select app.sweep_ai_step_jobs(500);');
    perform cron.schedule('crm-ai-step-jobs-purge', '37 2 * * *', 'select app.run_ai_step_jobs_purge();');
  end if;
end;
$$;

-- ----------------------------------------------------------------------------
-- (ג) the WhatsApp drop counters' retention, beside their nightly log
-- ----------------------------------------------------------------------------
create or replace function app.run_whatsapp_drop_days_purge() returns integer
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_n integer := 0;
begin
  if to_regprocedure('app.whatsapp_drop_days_purge_rows(integer)') is null then
    return 0;
  end if;
  execute 'select app.whatsapp_drop_days_purge_rows($1)' into v_n using 20000;
  return coalesce(v_n, 0);
end;
$$;
revoke all on function app.run_whatsapp_drop_days_purge() from public, anon, authenticated, service_role;

create or replace function app.run_whatsapp_drops_nightly() returns integer
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_n integer;
begin
  v_n := app.flush_whatsapp_drops();
  begin
    v_n := v_n + app.run_whatsapp_drop_days_purge();
  exception when others then
    raise warning 'whatsapp drop counters retention failed: %', sqlstate;
  end;
  return v_n;
end;
$$;
revoke all on function app.run_whatsapp_drops_nightly() from public, anon, authenticated, service_role;

do $$
begin
  if exists (select 1 from pg_extension where extname = 'pg_cron') then
    perform cron.schedule('crm-whatsapp-drops', '53 0 * * *', 'select app.run_whatsapp_drops_nightly();');
  end if;
end;
$$;
