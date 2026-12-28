-- =============================================================================
-- Delta review of the CMP-04 / CMP-05 review (021810, 021812)
-- =============================================================================
-- 1. A sequence ending with a message step marks the enrollment completed while that job may still wait (sending hours, a
--    cap). Pausing now refuses the waiting jobs of active AND completed enrollments, resuming collects them for both, and
--    the runner takes a completed enrollment holding resend_steps only to send those messages again (it stays completed;
--    app.sequence_step_one). A resend that fails, or a stop reason, empties resend_steps so it is never taken again.
-- 2. A resume can race a worker's send check that still saw 'paused' (the job ends refused after the resume collected).
--    app.run_sequences first sweeps refused:sequence_paused jobs of the last 2 days (partial index jobs_sequence_paused_idx)
--    held by an active or completed enrollment of an active sequence, and gives their steps back once.
-- 3. One rule for collecting, app.sequence_collect_paused: every refused:sequence_paused job in job_ids leaves job_ids and
--    its step joins resend_steps (distinct), used by pause, resume and the sweep, so no refused job is dropped without its
--    step.
-- 4. The subject test: when no test message was sent within the wait from the test's start, nothing is decided
--    automatically; public.campaign_ab_status answers nothing_sent and the card says the owner picks the winner.
-- 5. app.email_compose_core: the button links' outside-link check holds only while the blocks are used (well formed and in
--    step with the body), as the blocks themselves.
-- 6. The runner's due query is two index-driven parts (sequence_enrollments_due_idx and the new partial
--    sequence_enrollments_resend_idx), never an OR that defeats the index.
-- Second delta review: a failing resend of a completed enrollment empties its resend_steps (else taken on every run); a
-- pause and a resume judge only enrollments their sequence's open or pause-refused jobs name (jobs_sequence_open_idx), in
-- id order; the race sweep locks in id order with skip locked.
-- Safe to run twice; no statement starts with drop, no row is deleted.

create index if not exists sequence_enrollments_resend_idx on public.sequence_enrollments (organization_id)
  where status in ('active', 'completed') and cardinality(resend_steps) > 0;
create index if not exists jobs_sequence_paused_idx on app.jobs (finished_at)
  where status = 'refused' and last_error = 'refused:sequence_paused';
-- second delta review 2: a pause and a resume find the enrollments to judge from their sequence's jobs that still wait or
-- were refused by a pause, never by walking every completed enrollment
create index if not exists jobs_sequence_open_idx on app.jobs (organization_id, (payload ->> 'sequence_id'))
  where kind = 'message.send' and payload ? 'sequence_id'
    and (status in ('queued', 'failed', 'running') or (status = 'refused' and last_error = 'refused:sequence_paused'));

create or replace function app.sequence_collect_paused(p_enrollment uuid) returns integer
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_enr public.sequence_enrollments;
  v_steps smallint[];
  v_jobs uuid[];
begin
  select * into v_enr from public.sequence_enrollments e where e.id = p_enrollment for update;
  if v_enr.id is null or cardinality(v_enr.job_ids) = 0 then
    return 0;
  end if;
  select coalesce(array_agg(j.id), '{}'),
         coalesce(array_agg((j.payload ->> 'sequence_step')::smallint)
                    filter (where coalesce(j.payload ->> 'sequence_step', '') ~ '^[0-9]{1,2}$'), '{}')
    into v_jobs, v_steps
    from app.jobs j
   where j.id = any (v_enr.job_ids) and j.organization_id = v_enr.organization_id
     and j.status = 'refused' and j.last_error = 'refused:sequence_paused';
  if cardinality(v_jobs) = 0 then
    return 0;
  end if;
  update public.sequence_enrollments e
     set resend_steps = (select coalesce(array_agg(distinct x order by x), '{}') from unnest(e.resend_steps || v_steps) x),
         job_ids = (select coalesce(array_agg(x), '{}') from unnest(e.job_ids) x where not (x = any (v_jobs)))
   where e.id = v_enr.id;
  return cardinality(v_jobs);
end;
$$;
revoke all on function app.sequence_collect_paused(uuid) from public, anon, authenticated, service_role;

create or replace function app.sequence_step_one(p_seq public.sequences, p_enr public.sequence_enrollments) returns text
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_org uuid := p_enr.organization_id;
  v_index integer := p_enr.step_index;
  v_count integer := jsonb_array_length(p_seq.steps);
  v_step jsonb;
  v_kind text;
  v_reason text;
  v_owner uuid;
  v_guard integer := 0;
  v_resend smallint;
begin
  v_reason := app.sequence_stop_reason(p_seq, p_enr);
  if v_reason is not null then
    perform app.sequence_stop(p_enr, v_reason);
    -- a completed enrollment keeps its status; nothing is left to send again
    update public.sequence_enrollments e set resend_steps = '{}' where e.id = p_enr.id and cardinality(e.resend_steps) > 0;
    return v_reason;
  end if;
  -- review 4: the messages a pause refused go again first, each once, from their own step (the pointer never moves back,
  -- so no other step runs twice)
  if cardinality(p_enr.resend_steps) > 0 then
    foreach v_resend in array p_enr.resend_steps loop
      v_reason := app.sequence_queue_message(p_seq, p_enr, v_resend);
      if v_reason not in ('queued', 'not_message') then
        -- delta review 1: never left to be taken again (a stopped enrollment is not run; a completed one would be)
        update public.sequence_enrollments e set resend_steps = '{}' where e.id = p_enr.id;
        return v_reason;
      end if;
    end loop;
    update public.sequence_enrollments e set resend_steps = '{}' where e.id = p_enr.id;
    -- delta review 1: a completed enrollment only sends its refused messages again; it stays completed
    if p_enr.status = 'completed' then
      return 'resent';
    end if;
    -- a wait still running keeps its time: the resent messages went, the next step comes when it is due
    if p_enr.next_run_at > now() then
      return 'resent';
    end if;
  end if;
  while v_index < v_count loop
    v_guard := v_guard + 1;
    exit when v_guard > 20;
    v_step := p_seq.steps -> v_index;
    v_kind := v_step ->> 'kind';
    if v_kind = 'wait' then
      update public.sequence_enrollments e
         set step_index = v_index + 1, next_run_at = now() + make_interval(days => (v_step ->> 'days')::integer)
       where e.id = p_enr.id;
      return 'waiting';
    elsif v_kind = 'task' then
      if p_enr.lead_id is not null then
        select l.owner_id into v_owner from public.leads l where l.organization_id = v_org and l.id = p_enr.lead_id;
      else
        select c.owner_id into v_owner from public.contacts c where c.organization_id = v_org and c.id = p_enr.contact_id;
      end if;
      select m.user_id into v_owner from public.memberships m
       where m.organization_id = v_org and m.user_id = v_owner and m.status = 'active' and m.role <> 'viewer';
      insert into public.tasks (organization_id, title, task_type, due_at, owner_id, contact_id, lead_id)
      values (v_org, left(btrim(v_step ->> 'title'), 200), 'todo',
              now() + make_interval(days => (v_step ->> 'due_days')::integer), v_owner, p_enr.contact_id, p_enr.lead_id);
    else
      -- a message step (app.sequence_queue_message: the address, a marketing consent of it now, the template sendable
      -- now; anything else stops the enrollment). The step pointer moves past it only once its job is queued.
      v_reason := app.sequence_queue_message(p_seq, p_enr, v_index);
      if v_reason <> 'queued' then
        return v_reason;
      end if;
    end if;
    v_index := v_index + 1;
  end loop;
  update public.sequence_enrollments e
     set step_index = least(v_index, 20),
         status = case when v_index >= v_count then 'completed' else e.status end,
         ended_at = case when v_index >= v_count then now() else e.ended_at end,
         next_run_at = now()
   where e.id = p_enr.id;
  return case when v_index >= v_count then 'completed' else 'more' end;
end;
$$;
revoke all on function app.sequence_step_one(public.sequences, public.sequence_enrollments) from public, anon, authenticated, service_role;

create or replace function app.run_sequences(p_budget_ms integer default 20000) returns integer
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_deadline timestamptz := clock_timestamp() + make_interval(secs => greatest(coalesce(p_budget_ms, 20000), 0) / 1000.0);
  v_max integer := app.sequence_run_max();
  v_per integer := app.sequence_business_max();
  v_total integer := 0;
  v_org uuid;
  v_taken integer;
  v_enr public.sequence_enrollments;
  v_seq public.sequences;
begin
  if not pg_try_advisory_xact_lock(hashtextextended('sequences:sweep', 0)) then
    return 0;
  end if;
  -- delta review 2: a resume can race a worker's send check that still saw 'paused'; such a job ends refused after the
  -- resume collected. An enrollment of an active sequence holding one gets its step back once (app.sequence_collect_paused
  -- takes the job out of job_ids, so it is never found again).
  -- second delta review 3: in id order and skip locked, so it never waits on (or deadlocks with) a person's pause or resume
  for v_enr in
    select e.* from public.sequence_enrollments e
      join public.sequences s on s.organization_id = e.organization_id and s.id = e.sequence_id and s.status = 'active'
     where e.status in ('active', 'completed')
       and e.id in (select (j.payload ->> 'sequence_enrollment_id')::uuid from app.jobs j
                     where j.status = 'refused' and j.last_error = 'refused:sequence_paused'
                       and j.finished_at > now() - interval '2 days'
                       and coalesce(j.payload ->> 'sequence_enrollment_id', '')
                           ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$')
       and exists (select 1 from app.jobs j
                    where j.id = any (e.job_ids) and j.status = 'refused' and j.last_error = 'refused:sequence_paused')
     order by e.id
     limit 500
       for update of e skip locked
  loop
    perform app.sequence_collect_paused(v_enr.id);
  end loop;
  -- review 1: businesses take turns, the one served longest ago first (app.sequence_business_turns), so one business with
  -- many due enrollments never holds the others back
  for v_org in
    select o.organization_id
      -- delta review 6: two index-driven parts (sequence_enrollments_due_idx, sequence_enrollments_resend_idx)
      from (select e.organization_id from public.sequence_enrollments e
             where e.status = 'active' and e.next_run_at <= now()
            union
            select e.organization_id from public.sequence_enrollments e
             where e.status in ('active', 'completed') and cardinality(e.resend_steps) > 0) o
      left join app.sequence_business_turns tn on tn.organization_id = o.organization_id
     order by tn.served_at nulls first, o.organization_id
  loop
    exit when v_total >= v_max or clock_timestamp() > v_deadline;
    -- the business waits (nothing is skipped) while it cannot write, lost the key or its sending is paused
    continue when not coalesce(app.org_writable(v_org), false)
              or not coalesce(app.org_has_feature(v_org, 'campaigns'), false)
              or coalesce(app.customer_sending_paused(v_org), true);
    v_taken := 0;
    for v_enr in
      select e.* from public.sequence_enrollments e
        join public.sequences s on s.organization_id = e.organization_id and s.id = e.sequence_id and s.status = 'active'
       where e.organization_id = v_org
         -- review 4: due, or holding messages a pause refused (sent again at once, a running wait kept); delta review 1: a
         -- completed enrollment whose last message a pause refused is taken too, only to send that message again
         and e.id in (select d.id from public.sequence_enrollments d
                       where d.organization_id = v_org and d.status = 'active' and d.next_run_at <= now()
                      union
                      select r.id from public.sequence_enrollments r
                       where r.organization_id = v_org and r.status in ('active', 'completed')
                         and cardinality(r.resend_steps) > 0)
       order by e.next_run_at, e.id
       limit least(v_per, v_max - v_total)
         for update of e skip locked
    loop
      exit when clock_timestamp() > v_deadline;
      select * into v_seq from public.sequences s where s.organization_id = v_org and s.id = v_enr.sequence_id;
      begin
        perform app.sequence_step_one(v_seq, v_enr);
      exception
        when sqlstate '40P01' or sqlstate '40001' or sqlstate '55P03' then
          raise;
        when others then
          raise warning 'sequence enrollment % not run: %', v_enr.id, sqlstate;
          perform app.sequence_stop(v_enr, 'error');
          -- second delta review 1: a completed enrollment keeps its status (sequence_stop ends active ones only), so its
          -- messages to send again are dropped here, else it would be taken (and fail) on every run
          update public.sequence_enrollments e set resend_steps = '{}'
           where e.id = v_enr.id and cardinality(e.resend_steps) > 0;
      end;
      v_taken := v_taken + 1;
    end loop;
    v_total := v_total + v_taken;
    insert into app.sequence_business_turns (organization_id, served_at) values (v_org, clock_timestamp())
    on conflict (organization_id) do update set served_at = excluded.served_at;
  end loop;
  return v_total;
end;
$$;
revoke all on function app.run_sequences(integer) from public, anon, authenticated, service_role;

create or replace function public.sequence_set_status(p_org uuid, p_sequence uuid, p_status text) returns jsonb
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_s public.sequences;
  v_problem text;
  v_enr public.sequence_enrollments;
  v_stopped integer := 0;
begin
  if p_org is null or p_sequence is null or not app.is_admin(p_org) then
    raise exception 'not permitted' using errcode = '42501';
  end if;
  if p_status is null or p_status not in ('active', 'paused', 'archived') then
    raise exception 'unknown status' using errcode = '22023', hint = 'sequence:status';
  end if;
  select * into v_s from public.sequences s where s.organization_id = p_org and s.id = p_sequence for update;
  if v_s.id is null then
    raise exception 'sequence not found' using errcode = 'P0001', hint = 'sequence:not_found';
  end if;
  if v_s.status = 'archived' or v_s.status = p_status then
    raise exception 'the sequence cannot move so' using errcode = 'P0001', hint = 'sequence:status';
  end if;
  if p_status = 'active' then
    -- starting or resuming sends: a writable business with the key, every step sendable now
    if not app.can_write(p_org) then
      raise exception 'not permitted' using errcode = '42501';
    end if;
    if not coalesce(app.org_has_feature(p_org, 'campaigns'), false) then
      raise exception 'campaigns are not in the plan' using errcode = 'P0001', hint = 'feature:campaigns';
    end if;
    v_problem := app.sequence_steps_problem(p_org, v_s.steps, true);
    if v_problem is not null then
      raise exception 'the steps cannot be sent' using errcode = 'P0001', hint = 'sequence:steps', detail = v_problem;
    end if;
    update public.sequences s
       set status = 'active', activated_at = coalesce(s.activated_at, now()), activated_by = coalesce(s.activated_by, auth.uid()),
           updated_by = auth.uid()
     where s.id = p_sequence;
    -- review 4: a resume also takes the messages the pause's send check refused (a job a worker held at the pause): their
    -- steps join resend_steps; the runner sends them at once and keeps a running wait
    -- delta review 1: completed enrollments too (a sequence that ends with a message step)
    -- second delta review 2: only enrollments holding a job a pause refused (jobs_sequence_open_idx), in id order
    for v_enr in select * from public.sequence_enrollments e
                  where e.organization_id = p_org and e.sequence_id = p_sequence and e.status in ('active', 'completed')
                    and e.id in (select (j.payload ->> 'sequence_enrollment_id')::uuid from app.jobs j
                                  where j.organization_id = p_org and j.kind = 'message.send' and j.payload ? 'sequence_id'
                                    and (j.payload ->> 'sequence_id') = p_sequence::text
                                    and j.status = 'refused' and j.last_error = 'refused:sequence_paused'
                                    and coalesce(j.payload ->> 'sequence_enrollment_id', '')
                                        ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$')
                  order by e.id
                  for update loop
      perform app.sequence_collect_paused(v_enr.id);
    end loop;
  elsif p_status = 'paused' then
    if v_s.status <> 'active' then
      raise exception 'only an active sequence is paused' using errcode = 'P0001', hint = 'sequence:status';
    end if;
    update public.sequences s set status = 'paused', updated_by = auth.uid() where s.id = p_sequence;
    -- review 4: the waiting messages are refused now and kept as steps to send again on resume (never lost, never twice)
    -- delta review 1: completed enrollments too (their last message may still wait, e.g. for sending hours); delta review
    -- 3: every refused:sequence_paused job of the enrollment, also one left by an earlier race, keeps its step
    -- second delta review 2: only enrollments holding a waiting job or one a pause refused (jobs_sequence_open_idx), in id
    -- order
    for v_enr in select * from public.sequence_enrollments e
                  where e.organization_id = p_org and e.sequence_id = p_sequence and e.status in ('active', 'completed')
                    and e.id in (select (j.payload ->> 'sequence_enrollment_id')::uuid from app.jobs j
                                  where j.organization_id = p_org and j.kind = 'message.send' and j.payload ? 'sequence_id'
                                    and (j.payload ->> 'sequence_id') = p_sequence::text
                                    and (j.status in ('queued', 'failed', 'running')
                                         or (j.status = 'refused' and j.last_error = 'refused:sequence_paused'))
                                    and coalesce(j.payload ->> 'sequence_enrollment_id', '')
                                        ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$')
                  order by e.id
                  for update loop
      perform app.sequence_pause_jobs(p_org, v_enr.job_ids);
      perform app.sequence_collect_paused(v_enr.id);
    end loop;
  else
    -- archiving ends every active enrollment and refuses its waiting message (also in a business that cannot write)
    update public.sequences s set status = 'archived', archived_at = now(), updated_by = auth.uid(),
                                  activated_at = coalesce(s.activated_at, now())
     where s.id = p_sequence;
    for v_enr in select * from public.sequence_enrollments e
                  where e.organization_id = p_org and e.sequence_id = p_sequence and e.status = 'active' for update loop
      perform app.sequence_stop(v_enr, 'archived');
      v_stopped := v_stopped + 1;
    end loop;
  end if;
  return jsonb_build_object('status', p_status, 'stopped', v_stopped);
end;
$$;
revoke all on function public.sequence_set_status(uuid, uuid, text) from public, anon;
grant execute on function public.sequence_set_status(uuid, uuid, text) to authenticated;

create or replace function public.campaign_ab_status(p_org uuid, p_campaign uuid) returns jsonb
language plpgsql stable security definer
set search_path = ''
as $$
declare
  v_c public.campaigns;
begin
  if p_org is null or p_campaign is null or not app.campaigns_readable(p_org) then
    raise exception 'not permitted' using errcode = '42501';
  end if;
  select * into v_c from public.campaigns c where c.organization_id = p_org and c.id = p_campaign;
  if v_c.id is null then
    raise exception 'campaign not found' using errcode = 'P0001', hint = 'campaign:not_found';
  end if;
  if v_c.subject_b is null then
    return jsonb_build_object('test', false);
  end if;
  return jsonb_build_object('test', true, 'share', v_c.ab_share, 'wait_hours', v_c.ab_wait_hours,
                            'started_at', v_c.ab_test_started_at,
                            'first_sent_at', app.campaign_ab_first_sent(p_org, p_campaign),
                            -- delta review 4: no test message sent after the wait from the test's start: never decided
                            -- automatically, left to an owner or admin
                            'nothing_sent', v_c.ab_test_started_at is not null and v_c.ab_winner is null
                                            and app.campaign_ab_first_sent(p_org, p_campaign) is null
                                            and now() >= v_c.ab_test_started_at + make_interval(hours => v_c.ab_wait_hours),
                            'decide_from', app.campaign_ab_first_sent(p_org, p_campaign) + make_interval(hours => v_c.ab_wait_hours),
                            'winner', v_c.ab_winner, 'decided_at', v_c.ab_decided_at, 'how', v_c.ab_decided_how,
                            'waiting', v_c.status = 'sending' and v_c.ab_test_started_at is not null and v_c.ab_winner is null,
                            'counts', app.campaign_ab_counts(p_org, p_campaign));
end;
$$;
revoke all on function public.campaign_ab_status(uuid, uuid) from public, anon;
grant execute on function public.campaign_ab_status(uuid, uuid) to authenticated;

CREATE OR REPLACE FUNCTION app.email_compose_core(p_job uuid, p_lease uuid, p_site_url text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_job app.jobs;
  v_org public.organizations;
  v_settings public.org_document_settings;
  v_type text;
  v_zone text;
  v_site text;
  v_today date;
  v_lead uuid;
  v_contact uuid;
  v_deal uuid;
  v_email text;
  v_address text;
  v_first text;
  v_full text;
  v_gender text;
  v_owner uuid;
  v_rep uuid;
  v_sender uuid;
  v_sender_admin boolean := false;
  v_reply text;
  v_reply_owner uuid;
  v_template public.message_templates;
  v_problem text;
  v_values jsonb;
  v_subject text;
  v_body text;
  v_subject_out text;
  v_text text;
  v_links jsonb := '{}'::jsonb;
  v_link_token text;
  v_unsubscribe_url text;
  v_link_urls jsonb := '[]'::jsonb;
  v_answer jsonb;
  v_placeholder constant text := repeat('x', 64);
  v_meeting public.meetings;
  v_mrow app.meeting_customer_messages;
  v_doc public.signature_documents;
  v_doc_contact uuid;
  -- SUB-08, owner (789) ב: the provider's stored card page and the failed charge's amount
  v_card_url text;
  v_card_amount bigint;
  -- CAL-16 follow-up (owner (960) ב): the unpaid deposit's payment page and amount
  v_deposit_url text;
  v_deposit_amount bigint;
  v_adoc public.accounting_documents;
  v_offset integer;
  v_card public.punch_cards;
  v_left integer;
  v_submission public.form_submissions;
  v_review app.review_requests;
  v_rsettings public.review_request_settings;
  v_deal_contact uuid;
  v_on boolean;
  v_sender_active boolean := false;
  v_file_owner uuid;
  v_file_team uuid;
  -- PRM-03 (follow-up): the deal's sales process, for its pipeline rule
  v_file_pipeline uuid;
  v_files uuid[] := '{}';
  v_library uuid[] := '{}';
  v_found integer;
  v_bytes bigint := 0;
  v_more bigint := 0;
  v_attachments jsonb := '[]'::jsonb;
  v_quote public.quotes;
  v_quote_system boolean := false;
  v_ldoc public.accounting_documents;
  v_doc_system boolean := false;
  -- EML-06: the sending person's own signature, and the mark that holds its place until the text is filled
  v_signature text;
  v_sig_mark constant text := chr(1) || 'mexuz-signature' || chr(1);
  v_unsigned text;
  -- CMP-05: the template's blocks filled, and the subject test's second subject
  v_blocks jsonb;
  v_block jsonb;
begin
  -- FOR UPDATE: the composer writes the row (composed_lease, email_counted_on)
  select * into v_job from app.jobs j where j.id = p_job for update;
  if v_job.id is null or v_job.kind <> 'message.send' or v_job.status <> 'running' or p_lease is null
     or v_job.lease_id is distinct from p_lease or v_job.locked_until <= now()
     or v_job.send_checked_lease is distinct from p_lease
     -- only a job the send check counted, and once per lease
     or not v_job.usage_counted or v_job.composed_lease is not distinct from p_lease then
    return jsonb_build_object('refused', 'stale');
  end if;
  if (v_job.payload ->> 'channel') is distinct from 'email' then
    update app.jobs j set composed_lease = p_lease where j.id = p_job;
    return jsonb_build_object('refused', 'not_email');
  end if;
  update app.jobs j
     set composed_lease = p_lease,
         email_counted_on = coalesce(j.email_counted_on,
                                     (select (now() at time zone app.intake_zone(o.timezone))::date
                                        from public.organizations o where o.id = j.organization_id))
   where j.id = p_job;
  v_type := coalesce(v_job.payload ->> 'message_type', 'marketing');
  select * into v_org from public.organizations o where o.id = v_job.organization_id and o.deleted_at is null;
  -- RVW-105, owner (399) א: a business in ADM-03's deletion wait is not writable, but its message waits ('paused', which the
  -- worker tries again and which gives the count back), as during HEB-09's pause
  if v_org.id is not null and coalesce(app.org_deletion_waiting(v_org.id), false) then
    return jsonb_build_object('refused', 'paused');
  end if;
  if v_org.id is null or not coalesce(app.org_writable(v_org.id), false) then
    return jsonb_build_object('refused', 'not_writable');
  end if;
  if coalesce(app.customer_sending_paused(v_org.id), true) then
    return jsonb_build_object('refused', 'paused');
  end if;
  v_zone := app.intake_zone(v_org.timezone);
  v_today := (now() at time zone v_zone)::date;
  v_site := case when p_site_url ~ '^https://[a-z0-9.-]+(:[0-9]{1,5})?$'
                   or p_site_url ~ '^http://(localhost|127[.]0[.]0[.]1)(:[0-9]{1,5})?$'
                 then p_site_url end;
  -- a verification code is an SMS of a sender check only (SMS-01b); no email carries one
  if v_type = 'verification_code' or v_job.payload ? 'sender_check_id' then
    return jsonb_build_object('refused', 'unsupported');
  end if;

  -- the record the message is for, live, with its CURRENT email
  v_lead := case when (v_job.payload ->> 'lead_id') ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
                 then (v_job.payload ->> 'lead_id')::uuid end;
  v_contact := case when (v_job.payload ->> 'contact_id') ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
                    then (v_job.payload ->> 'contact_id')::uuid end;
  if num_nonnulls(v_lead, v_contact) <> 1 then
    return jsonb_build_object('refused', 'no_customer');
  end if;
  if v_lead is not null then
    select l.email, split_part(btrim(coalesce(l.full_name, '')), ' ', 1), l.full_name, l.gender, l.owner_id
      into v_email, v_first, v_full, v_gender, v_owner
      from public.leads l where l.organization_id = v_org.id and l.id = v_lead and l.deleted_at is null for key share;
  else
    select c.email, coalesce(nullif(btrim(coalesce(c.first_name, '')), ''), split_part(btrim(coalesce(c.full_name, '')), ' ', 1)),
           c.full_name, c.gender, c.owner_id
      into v_email, v_first, v_full, v_gender, v_owner
      from public.contacts c where c.organization_id = v_org.id and c.id = v_contact and c.deleted_at is null for key share;
  end if;
  if not found then
    return jsonb_build_object('refused', 'record_gone');
  end if;
  -- the address job_message_may_send judged (the same column, trimmed)
  v_address := nullif(btrim(coalesce(v_email, '')), '');
  if v_address is null then
    return jsonb_build_object('refused', 'no_address');
  end if;
  if not app.email_address_ok(v_address) then
    return jsonb_build_object('refused', 'bad_address');
  end if;
  -- the consent rule of the message's type, judged again on the address returned (cannot check = refused)
  if v_type = any (app.service_message_types()) then
    v_on := app.consent_service_blocked(v_org.id, 'email', v_address);
    if v_on is null then
      return jsonb_build_object('refused', 'consent_unknown');
    elsif v_on then
      return jsonb_build_object('refused', 'consent_blocked');
    end if;
  else
    v_on := app.consent_suppressed(v_org.id, 'email', v_address);
    if v_on is null then
      return jsonb_build_object('refused', 'consent_unknown');
    elsif v_on then
      return jsonb_build_object('refused', 'consent_suppressed');
    elsif app.consent_granted(v_org.id, 'email', v_address) is not true then
      return jsonb_build_object('refused', 'consent_missing');
    end if;
  end if;
  -- EML-02: an email sent from a deal goes to the deal's contact: still the deal's contact, the deal still live
  if v_job.payload ? 'deal_id' then
    select dl.id, dl.contact_id into v_deal, v_deal_contact from public.deals dl
     where dl.organization_id = v_org.id and dl.id::text = (v_job.payload ->> 'deal_id') and dl.deleted_at is null;
    if v_deal is null or v_deal_contact is null or v_deal_contact is distinct from v_contact then
      return jsonb_build_object('refused', 'customer_changed');
    end if;
  end if;

  -- the template: still there, an email template of the job's type, sendable now
  select * into v_template from public.message_templates t
   where t.organization_id = v_org.id and t.id::text = (v_job.payload ->> 'template_id');
  if v_template.id is null then
    return jsonb_build_object('refused', 'not_found');
  end if;
  if v_template.channel <> 'email' or v_template.message_type <> v_type then
    return jsonb_build_object('refused', 'template_changed');
  end if;
  v_problem := app.message_template_sendable(v_org.id, v_template.id);
  if v_problem is not null then
    return jsonb_build_object('refused', v_problem);
  end if;
  -- EML-02 / AUT-08: a card's or a rule's email never goes from a template the system sends itself, and collection needs the
  -- plan keys of every collection feature
  -- DOC-15 part 3: a person's document email goes from the system's marked template; app.document_message_refusal judges it
  if v_job.payload ?| array['reply_to_user_id', 'automation_id'] and not (v_job.payload ? 'document_id') then
    if v_template.notice_kind is not null then
      return jsonb_build_object('refused', 'template_changed');
    end if;
    if v_type = 'collection' and not (coalesce(app.org_has_feature(v_org.id, 'collection'), false)
                                      and coalesce(app.org_has_feature(v_org.id, 'documents'), false)
                                      and coalesce(app.org_has_feature(v_org.id, 'payments'), false)) then
      return jsonb_build_object('refused', 'feature_off');
    end if;
  end if;

  -- the person who sent it from the card: the reply-to address while an active member, and the rep's name
  v_sender := case when (v_job.payload ->> 'reply_to_user_id') ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
                   then (v_job.payload ->> 'reply_to_user_id')::uuid end;
  if v_sender is not null then
    select true, ms.role in ('owner', 'admin') into v_on, v_sender_admin
      from public.memberships ms
     where ms.organization_id = v_org.id and ms.user_id = v_sender and ms.status = 'active';
    if coalesce(v_on, false) then
      select nullif(btrim(coalesce(u.email, '')), '') into v_reply from auth.users u where u.id = v_sender;
      if not coalesce(app.email_address_ok(v_reply), false) then
        v_reply := null;
      end if;
    end if;
    v_sender_admin := coalesce(v_sender_admin, false);
    v_sender_active := coalesce(v_on, false);
    -- EML-06: a person's send (a card's, or a quote's or document's that names the person) carries that person's own
    -- signature (profiles.signature), cleaned to plain text, only while they are an active member; never an automation's.
    -- A service message never carries an outside link (MSG-02): a signature holding one is left out of it (a marketing
    -- message keeps it)
    if v_sender_active then
      select app.email_signature_text(p.signature) into v_signature from public.profiles p where p.id = v_sender;
      if v_signature is not null and v_type = any (app.service_message_types())
         and coalesce(app.message_external_link(v_signature,
                                                (select app.website_domain(o.website) from public.organizations o where o.id = v_org.id),
                                                (select s.email from public.org_document_settings s where s.organization_id = v_org.id)),
                      true) then
        v_signature := null;
      end if;
    end if;
  end if;
  -- EML-06: a scheduled card email goes only while the person who scheduled it is still an active member who is not a
  -- viewer; else it is refused, final (as WhatsApp's whatsapp_sender_gone). An email sent at once keeps 021531's rule.
  if v_job.scheduled_at is not null
     and (v_sender is null
          or not exists (select 1 from public.memberships ms
                          where ms.organization_id = v_org.id and ms.user_id = v_sender
                            and ms.status = 'active' and ms.role <> 'viewer')) then
    return jsonb_build_object('refused', 'sender_gone');
  end if;
  -- owner (8) ב (13 November 2026): an automation's email answers to the record's owner (a deal's email: the deal's owner)
  -- while that person is an active member who is not a viewer, with a plain address, else no reply-to; a card send keeps
  -- the sender's address
  if v_sender is null and v_job.payload ? 'automation_id' then
    if v_deal is not null then
      select dl.owner_id into v_reply_owner from public.deals dl where dl.organization_id = v_org.id and dl.id = v_deal;
    else
      v_reply_owner := v_owner;
    end if;
    if v_reply_owner is not null and exists (select 1 from public.memberships ms
                                              where ms.organization_id = v_org.id and ms.user_id = v_reply_owner
                                                and ms.status = 'active' and ms.role <> 'viewer') then
      select nullif(btrim(coalesce(u.email, '')), '') into v_reply from auth.users u where u.id = v_reply_owner;
      if not coalesce(app.email_address_ok(v_reply), false) then
        v_reply := null;
      end if;
    end if;
  end if;
  -- EML-02 (15 November 2026): {שם הנציג} is the person who sent it from the card; for an automation's email (button runs
  -- too) the reply-to's person of (8) ב, the record's owner (a deal's email: the deal's owner), not a viewer (below)
  v_rep := case when v_sender is not null then v_sender
                when v_job.payload ? 'automation_id' then v_reply_owner
                else v_owner end;

  -- owner (195) א: the files, judged again on the send day
  select coalesce(array_agg(distinct (f #>> '{}')::uuid), '{}') into v_files
    from jsonb_array_elements(case when jsonb_typeof(v_job.payload -> 'file_ids') = 'array' then v_job.payload -> 'file_ids'
                                   else '[]'::jsonb end) f;
  select coalesce(array_agg(distinct (f #>> '{}')::uuid), '{}') into v_library
    from jsonb_array_elements(case when jsonb_typeof(v_job.payload -> 'library_file_ids') = 'array'
                                   then v_job.payload -> 'library_file_ids' else '[]'::jsonb end) f;
  if cardinality(v_files) + cardinality(v_library) > 0 and v_sender is null then
    -- files go only with a person's card send (an automation's email carries none, owner (198) ב)
    return jsonb_build_object('refused', 'attachment_changed');
  end if;
  if cardinality(v_files) + cardinality(v_library) > app.record_email_max_files() then
    return jsonb_build_object('refused', 'attachment_changed');
  end if;
  -- RVW-110: the files of a card send go only while the person who sent it is still an active member of the business; a
  -- person suspended or removed since never sends a file (a private note's file of theirs included)
  if cardinality(v_files) + cardinality(v_library) > 0 and not v_sender_active then
    return jsonb_build_object('refused', 'attachment_changed');
  end if;
  -- and only while that person still reads the record the files are on (the record's select rule for that person:
  -- app.user_can_read_record, or an HEB-08 deputy's reading), e.g. not after a team change took it out of their sight
  if cardinality(v_files) + cardinality(v_library) > 0 then
    if v_deal is not null then
      select dl.owner_id, dl.team_id, dl.pipeline_id into v_file_owner, v_file_team, v_file_pipeline from public.deals dl
       where dl.organization_id = v_org.id and dl.id = v_deal;
    elsif v_lead is not null then
      select l.owner_id, l.team_id into v_file_owner, v_file_team from public.leads l
       where l.organization_id = v_org.id and l.id = v_lead;
    else
      select c.owner_id, c.team_id into v_file_owner, v_file_team from public.contacts c
       where c.organization_id = v_org.id and c.id = v_contact;
    end if;
    if not (coalesce(app.user_can_read_record(v_org.id, v_sender, v_file_owner, v_file_team), false)
            or coalesce(app.user_deputy_reads(v_org.id, v_sender,
                                              case when v_deal is not null then 'deal' when v_lead is not null then 'lead' else 'contact' end,
                                              coalesce(v_deal, v_lead, v_contact)), false)) then
      return jsonb_build_object('refused', 'attachment_changed');
    end if;
    -- PRM-03 (follow-up): nor past the person's custom role (view) or a sales process rule that hides the deal
    if not app.user_role_scope_covers(v_org.id, v_sender,
                                      case when v_deal is not null then 'deal' when v_lead is not null then 'lead' else 'contact' end,
                                      'view', v_file_owner, v_file_team, null)
       or (v_deal is not null and app.user_pipeline_hidden(v_org.id, v_sender, v_file_pipeline)) then
      return jsonb_build_object('refused', 'attachment_changed');
    end if;
  end if;
  if cardinality(v_files) > 0 then
    select count(*), coalesce(sum(f.size_bytes), 0),
           coalesce(jsonb_agg(jsonb_build_object('bucket', 'record-files', 'path', f.storage_path, 'name', f.name,
                                                 'type', f.mime_type) order by f.created_at, f.id), '[]'::jsonb)
      into v_found, v_bytes, v_attachments
      from public.files f
     where f.organization_id = v_org.id and f.id = any (v_files)
       and f.unconfirmed_since is null
       and case when v_deal is not null then f.deal_id = v_deal
                when v_lead is not null then f.lead_id = v_lead
                else f.contact_id = v_contact end
       -- a file on a private note is its author's and the admins' (REC-07), judged for the person who sent it
       and (f.activity_id is null or exists (
             select 1 from public.activities a
              where a.organization_id = f.organization_id and a.id = f.activity_id
                and (not a.is_private or a.created_by = v_sender or v_sender_admin)));
    if v_found <> cardinality(v_files) then
      return jsonb_build_object('refused', 'attachment_changed');
    end if;
  end if;
  if cardinality(v_library) > 0 then
    -- (197) ב: the current file (newest confirmed) of an active file item valid today in the business's zone
    select count(*), coalesce(sum(f.size_bytes), 0),
           v_attachments || coalesce(jsonb_agg(jsonb_build_object('bucket', 'record-files', 'path', f.storage_path,
                                                                  'name', f.name, 'type', f.mime_type)
                                               order by f.created_at, f.id), '[]'::jsonb)
      into v_found, v_more, v_attachments
      from public.files f
      join public.library_items i on i.organization_id = f.organization_id and i.id = f.library_item_id
     where f.organization_id = v_org.id and f.id = any (v_library)
       and f.unconfirmed_since is null
       and i.kind = 'file' and i.is_active
       and (i.valid_from is null or i.valid_from <= v_today)
       and (i.valid_until is null or i.valid_until >= v_today)
       and not exists (
             select 1 from public.files n
              where n.organization_id = f.organization_id and n.library_item_id = f.library_item_id
                and n.unconfirmed_since is null and (n.created_at, n.id) > (f.created_at, f.id));
    if v_found <> cardinality(v_library) then
      return jsonb_build_object('refused', 'attachment_changed');
    end if;
    v_bytes := v_bytes + v_more;
  end if;
  if v_bytes > app.record_email_max_bytes() then
    return jsonb_build_object('refused', 'attachments_too_large');
  end if;

  select * into v_settings from public.org_document_settings s where s.organization_id = v_org.id;
  -- every field is "given": a field without a value refuses below, an optional part without one disappears
  select jsonb_object_agg(f, null) into v_values from unnest(app.message_merge_fields()) f;
  v_values := v_values || jsonb_build_object(
    'שם פרטי', nullif(v_first, ''),
    'שם מלא', nullif(btrim(coalesce(v_full, '')), ''),
    'שם העסק', v_org.name,
    'טלפון העסק', coalesce(nullif(btrim(coalesce(v_settings.phone, '')), ''), nullif(btrim(coalesce(v_org.phone, '')), '')),
    'כתובת העסק', nullif(concat_ws(', ', nullif(btrim(coalesce(v_settings.address_line, '')), ''),
                                        nullif(btrim(coalesce(v_settings.city, '')), '')), ''));

  -- ---- each type's own conditions (app.sms_compose_core's, on the email address) ----
  if v_type = 'meeting_reminder' then
    -- CAL-12
    select * into v_mrow from app.meeting_customer_messages r
     where r.job_id = v_job.id and r.organization_id = v_org.id;
    if v_mrow.meeting_id is null or (v_job.payload ->> 'meeting_id') is distinct from v_mrow.meeting_id::text then
      return jsonb_build_object('refused', 'unsupported');
    end if;
    select * into v_meeting from public.meetings m
     where m.organization_id = v_org.id and m.id = v_mrow.meeting_id for key share;
    -- the meeting's customer as CAL-12 picks it: its live contact, else its live lead
    select mt.contact_id, mt.lead_id into v_doc_contact, v_deal_contact
      from (select c.id as contact_id, null::uuid as lead_id from public.contacts c
             where c.organization_id = v_org.id and c.id = v_meeting.contact_id and c.deleted_at is null
            union all
            select null, l.id from public.leads l
             where l.organization_id = v_org.id and l.id = v_meeting.lead_id and l.deleted_at is null
               and not exists (select 1 from public.contacts c where c.organization_id = v_org.id
                                  and c.id = v_meeting.contact_id and c.deleted_at is null)) mt;
    if v_mrow.outcome <> 'queued' or v_meeting.id is null or v_meeting.status <> 'planned' or v_meeting.is_block
       or v_meeting.starts_at <> v_mrow.starts_at or v_meeting.starts_at <= now()
       or v_doc_contact is distinct from v_contact or v_deal_contact is distinct from v_lead then
      return jsonb_build_object('refused', 'meeting_changed');
    end if;
    select case v_mrow.kind when 'day' then s.meeting_remind_day when 'hour' then s.meeting_remind_hour else s.meeting_confirm end
      into v_on from public.org_message_settings s where s.organization_id = v_org.id;
    if not coalesce(app.org_has_feature(v_org.id, 'meeting_reminders'), false) or not coalesce(v_on, false) then
      return jsonb_build_object('refused', 'feature_off');
    end if;
    v_rep := coalesce(v_meeting.owner_id, v_rep);
    v_values := v_values || jsonb_build_object(
      'תאריך', app.sms_hebrew_date((v_meeting.starts_at at time zone v_zone)::date, true),
      'שעה', to_char(v_meeting.starts_at at time zone v_zone, 'HH24:MI'),
      'מיקום', nullif(btrim(coalesce(v_meeting.location, '')), ''));
    v_links := jsonb_build_object('קישור', '/f/book/manage/');
  elsif v_type = 'requested_document' and v_job.payload ? 'quote_id' then
    -- QUO-18: the quote, re-read in the job's business; the one rule decides (app.quote_message_refusal)
    select * into v_quote from public.quotes q
     where q.organization_id = v_org.id and q.id::text = (v_job.payload ->> 'quote_id') for key share;
    v_problem := app.quote_message_refusal(v_job, v_quote, v_contact, v_template);
    if v_problem is not null then
      return jsonb_build_object('refused', v_problem);
    end if;
    -- a message no person sent answers to the quote's owner while an active member who is not a viewer
    if v_sender is null then
      v_quote_system := true;
      v_rep := v_quote.owner_id;
      if v_quote.owner_id is not null and exists (select 1 from public.memberships ms
                                                   where ms.organization_id = v_org.id and ms.user_id = v_quote.owner_id
                                                     and ms.status = 'active' and ms.role <> 'viewer') then
        select nullif(btrim(coalesce(u.email, '')), '') into v_reply from auth.users u where u.id = v_quote.owner_id;
        if not coalesce(app.email_address_ok(v_reply), false) then
          v_reply := null;
        end if;
      end if;
    end if;
    v_values := v_values || jsonb_build_object(
      'מסמך', btrim('הצעת מחיר ' || coalesce(v_quote.number_display, '')),
      'תוקף', app.sms_hebrew_date(v_quote.valid_until, false));
    v_links := jsonb_build_object('קישור להצעה', '/f/quote/');
  elsif v_type = 'consent_confirm' then
    -- CAP-07 double opt-in: the confirmation of an awaiting public-form consent; the one rule decides
    -- (app.consent_confirmation_refusal over app.consent_confirmation_ok), the link is a CNS-10 token minted last
    v_problem := app.consent_confirmation_refusal(v_org.id, v_job, v_lead, v_contact, v_template);
    if v_problem is not null then
      return jsonb_build_object('refused', v_problem);
    end if;
    v_links := jsonb_build_object('קישור לאישור', '/f/prefs/');
  elsif v_type = 'booking_deposit' then
    -- CAL-16 follow-up (owner (960) ב): the reminder of a booking's unpaid deposit, an hour before the booking is cancelled; the
    -- one rule decides (app.booking_deposit_refusal), and the payment page is only the provider's stored https page
    v_problem := app.booking_deposit_refusal(v_org.id, v_job, v_lead, v_contact, v_template);
    if v_problem is not null then
      return jsonb_build_object('refused', v_problem);
    end if;
    select m.* into v_meeting from public.meetings m
      join app.booking_deposit_holds h on h.organization_id = m.organization_id and h.meeting_id = m.id
     where h.organization_id = v_org.id and h.id::text = (v_job.payload ->> 'booking_deposit_id');
    select l.hosted_url, l.amount_agorot into v_deposit_url, v_deposit_amount from public.payment_links l
     where l.organization_id = v_org.id and l.id = v_meeting.deposit_link_id;
    v_rep := coalesce(v_meeting.owner_id, v_rep);
    v_values := v_values || jsonb_build_object(
      'תאריך', app.sms_hebrew_date((v_meeting.starts_at at time zone v_zone)::date, true),
      'שעה', to_char(v_meeting.starts_at at time zone v_zone, 'HH24:MI'),
      'סכום', app.sms_amount_text(v_deposit_amount),
      'קישור לתשלום', v_deposit_url);
  elsif v_type = 'requested_document' and v_job.payload ? 'document_id' then
    -- DOC-15 part 3: the accounting document, re-read in the job's business; the one rule decides (app.document_message_refusal)
    select * into v_ldoc from public.accounting_documents d
     where d.organization_id = v_org.id and d.id::text = (v_job.payload ->> 'document_id') for key share;
    v_problem := app.document_message_refusal(v_job, v_ldoc, v_contact, v_template);
    if v_problem is not null then
      return jsonb_build_object('refused', v_problem);
    end if;
    -- an automatic email (no person): {שם הנציג} is the contact's owner while an active member who is not a viewer, else the
    -- business's name; no reply-to
    if v_sender is null then
      v_doc_system := true;
      v_rep := v_owner;
    end if;
    v_values := v_values || jsonb_build_object(
      'מסמך', btrim(app.document_type_label(v_ldoc.doc_type) || coalesce(' ' || v_ldoc.number, '')));
    v_links := jsonb_build_object('קישור למסמך', '/f/doc/');
  elsif v_type = 'requested_document' and v_job.payload ? 'signature_document_id' then
    -- SGN-03
    select * into v_doc from public.signature_documents d
     where d.organization_id = v_org.id and d.id::text = (v_job.payload ->> 'signature_document_id') for key share;
    if v_doc.id is not null and v_doc.deal_id is not null and v_doc.lead_id is null and v_doc.contact_id is null then
      select dl.contact_id into v_doc_contact from public.deals dl
       where dl.organization_id = v_org.id and dl.id = v_doc.deal_id and dl.deleted_at is null;
    else
      v_doc_contact := v_doc.contact_id;
    end if;
    if v_doc.id is null or v_doc.status not in ('sent', 'viewed') or v_doc.expired_at is not null or v_doc.erased_at is not null
       or v_doc.text_erased_at is not null or v_doc.expires_at is null or v_doc.expires_at <= now()
       or (v_lead is not null and v_doc.lead_id is distinct from v_lead)
       or (v_contact is not null and v_doc_contact is distinct from v_contact)
       or not exists (select 1 from app.signature_customer_reminders r
                       where r.organization_id = v_org.id and r.document_id = v_doc.id and r.job_id = v_job.id) then
      return jsonb_build_object('refused', 'document_changed');
    end if;
    if not coalesce(app.org_has_feature(v_org.id, 'signatures'), false)
       or not coalesce(v_settings.signature_customer_reminder, true) then
      return jsonb_build_object('refused', 'reminder_off');
    end if;
    v_values := v_values || jsonb_build_object(
      'שם המסמך', nullif(btrim(coalesce(v_doc.title, '')), ''),
      'תאריך', app.sms_hebrew_date((v_doc.expires_at at time zone v_zone)::date, false));
    v_links := jsonb_build_object('קישור', '/f/sign/');
  elsif v_type = 'collection' and v_job.payload ? 'recurring_charge_id' then
    -- SUB-08, owner (789) ב: the card-update notice after a failed automatic charge; the one rule decides
    -- (app.recurring_card_update_refusal), and the link is only the provider's stored page (app.recurring_card_update_url)
    v_problem := app.recurring_card_update_refusal(v_org.id, v_job, v_contact);
    if v_problem is not null then
      return jsonb_build_object('refused', v_problem);
    end if;
    if v_template.notice_kind is distinct from 'recurring_card_update' then
      return jsonb_build_object('refused', 'template_changed');
    end if;
    v_card_url := app.recurring_card_update_url(v_org.id, (v_job.payload ->> 'recurring_charge_id')::uuid);
    if v_card_url is null then
      return jsonb_build_object('refused', 'page_gone');
    end if;
    select r.amount_agorot into v_card_amount from public.recurring_charges r
     where r.organization_id = v_org.id and r.id = (v_job.payload ->> 'recurring_charge_id')::uuid;
    v_values := v_values || jsonb_build_object(
      'סכום', app.sms_amount_text(v_card_amount),
      'קישור לעדכון כרטיס', v_card_url);
  elsif v_type = 'collection' and v_job.payload ? 'collection_document_id' then
    -- COL-07
    select r.offset_days into v_offset from app.collection_reminders_sent r
     where r.organization_id = v_org.id and r.customer_job_id = v_job.id
       and r.document_id::text = (v_job.payload ->> 'collection_document_id');
    if not found then
      return jsonb_build_object('refused', 'document_changed');
    end if;
    v_problem := app.collection_customer_refusal(v_org.id, (v_job.payload ->> 'collection_document_id')::uuid, v_contact, v_offset);
    if v_problem is not null then
      return jsonb_build_object('refused', v_problem);
    end if;
    select * into v_adoc from public.accounting_documents d
     where d.organization_id = v_org.id and d.id = (v_job.payload ->> 'collection_document_id')::uuid;
    v_values := v_values || jsonb_build_object(
      'מסמך', btrim(app.document_type_label(v_adoc.doc_type) || coalesce(' ' || v_adoc.number, '')),
      'סכום', app.sms_amount_text(app.document_balance(v_org.id, v_adoc.id)),
      'מועד תשלום', app.sms_hebrew_date(v_adoc.due_date, false));
  elsif v_type = 'punch_card_notice' then
    -- PKG-03 / PKG-06
    select * into v_card from public.punch_cards c
     where c.organization_id = v_org.id and c.id::text = (v_job.payload ->> 'punch_card_id');
    if v_card.id is null or v_card.status <> 'active' or v_contact is null
       or (v_card.contact_id is distinct from v_contact and v_card.payer_contact_id is distinct from v_contact) then
      return jsonb_build_object('refused', 'card_changed');
    end if;
    if not coalesce(app.org_has_feature(v_org.id, 'punch_cards'), false) then
      return jsonb_build_object('refused', 'feature_off');
    end if;
    if not coalesce((select s.customer_messages from public.punch_card_alert_settings s where s.organization_id = v_org.id), false) then
      return jsonb_build_object('refused', 'messages_off');
    end if;
    select v_card.entries_total - count(*)::integer into v_left from public.punch_card_uses u
     where u.organization_id = v_org.id and u.card_id = v_card.id and u.returned_at is null;
    v_values := v_values || jsonb_build_object(
      'שם הכרטיסייה', v_card.name,
      'כניסות', app.punch_card_entries_text(v_left),
      'תאריך', app.sms_hebrew_date(v_card.expires_on, false));
  elsif v_type = 'instant_reply' then
    -- SPD-04: the record's email still the one typed in the submission
    select * into v_submission from public.form_submissions s
     where s.organization_id = v_org.id and s.id::text = (v_job.payload ->> 'form_submission_id') and s.status <> 'spam';
    if v_submission.id is null
       or not exists (select 1 from app.instant_replies r
                       where r.organization_id = v_org.id and r.submission_id = v_submission.id and r.job_id = v_job.id) then
      return jsonb_build_object('refused', 'unsupported');
    end if;
    if not coalesce(app.org_has_feature(v_org.id, 'instant_reply'), false)
       or not exists (select 1 from public.forms f
                       where f.organization_id = v_org.id and f.id = v_submission.form_id and f.kind = 'form' and f.instant_reply) then
      return jsonb_build_object('refused', 'feature_off');
    end if;
    if nullif(lower(btrim(coalesce(v_submission.payload ->> 'email', ''))), '') is distinct from lower(v_address) then
      return jsonb_build_object('refused', 'address_changed');
    end if;
    if not (v_job.payload ? 'event_at') then
      return jsonb_build_object('refused', 'unsupported');
    end if;
    v_values := v_values || jsonb_build_object('שעה', to_char((v_job.payload ->> 'event_at')::timestamptz at time zone v_zone, 'HH24:MI'));
  elsif v_type = 'review_request' then
    -- RET-02: the person and the request from the request's own row
    select * into v_review from app.review_requests r
     where r.organization_id = v_org.id and r.id::text = (v_job.payload ->> 'review_request_id');
    if v_review.id is null or v_review.job_id is distinct from v_job.id
       or v_review.lead_id is distinct from v_lead or v_review.contact_id is distinct from v_contact then
      return jsonb_build_object('refused', 'request_changed');
    end if;
    select * into v_rsettings from public.review_request_settings s where s.organization_id = v_org.id;
    if not coalesce(app.org_has_feature(v_org.id, 'review_requests'), false) or not coalesce(v_rsettings.enabled, false) then
      return jsonb_build_object('refused', 'feature_off');
    end if;
    if coalesce(app.qr_external_off(v_org.id), true) then
      return jsonb_build_object('refused', 'link_blocked');
    end if;
    if not coalesce(app.review_url_ok(v_rsettings.review_url), false) then
      return jsonb_build_object('refused', 'link_invalid');
    end if;
    v_values := v_values || jsonb_build_object('קישור לביקורת', v_rsettings.review_url);
  elsif v_type = 'nps_survey' then
    -- RET-03 follow-up (owner (977) א): the NPS survey (marketing: the envelope and the unsubscribe link come below); the one
    -- rule decides (app.nps_survey_refusal), the answer page's link is minted last
    v_problem := app.nps_survey_refusal(v_org.id, v_job, v_lead, v_contact, v_template);
    if v_problem is not null then
      return jsonb_build_object('refused', v_problem);
    end if;
    v_links := jsonb_build_object('קישור לסקר', '/f/nps/');
  elsif v_type not in ('marketing', 'requested_document', 'collection') then
    return jsonb_build_object('refused', 'unsupported');
  end if;

  v_values := v_values || jsonb_build_object('שם הנציג',
    coalesce((select nullif(btrim(coalesce(p.full_name, '')), '') from public.profiles p
                join public.memberships ms on ms.user_id = p.id and ms.organization_id = v_org.id and ms.status = 'active'
               -- EML-02 (15 November 2026): an automation's rep is an active member who is not a viewer; QUO-18: so is the
               -- quote's owner on a message no person sent
               where p.id = v_rep and (not (v_job.payload ? 'automation_id' or v_quote_system or v_doc_system) or ms.role <> 'viewer')),
             -- QUO-18: a message no person sent, whose owner is not such a member, is signed with the business's name
             case when v_quote_system or v_doc_system then v_org.name end));

  -- HEB-07: an English template gets the values the system writes in words in English (dates, entries, document names)
  if v_template.locale = 'en' then
    v_values := app.message_values_english(v_values);
  end if;

  -- marketing types: the envelope and the unsubscribe link (CNS-07: no type = marketing)
  v_subject := coalesce(v_template.subject, '');
  -- CMP-05: a 'b' message of a campaign's subject test goes with the campaign's second subject (judged below like the
  -- template's: filled, enveloped, one line, 255 at most)
  if (v_job.payload ->> 'subject_variant') = 'b' then
    select c.subject_b into v_subject from public.campaigns c
     where c.organization_id = v_org.id and c.id::text = (v_job.payload ->> 'campaign_id') and c.channel = 'email';
    if v_subject is null then
      return jsonb_build_object('refused', 'campaign_changed');
    end if;
  end if;
  v_body := v_template.body;
  -- EML-06: the signature's place, after the template's text and before the marketing envelope's lines; filled after
  -- the merge fields, so nothing the person typed is read as a field or a block
  if v_signature is not null then
    v_body := regexp_replace(v_body, '[[:space:]]+$', '') || E'\n\n' || v_sig_mark;
  end if;
  if not (v_type = any (app.service_message_types())) then
    -- HEB-07, owner (684) ב: the envelope in the CUSTOMER's language (app.customer_locale), whatever the template's
    v_subject := case when app.customer_locale(v_org.id, v_contact, v_lead) = 'en' then app.email_marketing_subject_en(v_subject) else app.email_marketing_subject(v_subject) end;
    v_body := case when app.customer_locale(v_org.id, v_contact, v_lead) = 'en' then app.email_marketing_body_en(v_body) else app.email_marketing_body(v_body) end;
    v_links := v_links || jsonb_build_object('קישור הסרה', '/f/unsub/');
  end if;
  -- only the links the subject or the body holds
  select coalesce(jsonb_object_agg(k, v), '{}'::jsonb) into v_links
    from jsonb_each_text(v_links) as e(k, v) where strpos(v_body || v_subject, '{' || k || '}') > 0;
  if v_links <> '{}'::jsonb and v_site is null then
    return jsonb_build_object('refused', 'site_url');
  end if;

  -- CMP-05 review 8: a marketing template's button links are refused while the platform's outside-link switch holds the
  -- business, before any link is minted (the blocks themselves are filled below)
  -- delta review 5: only while the blocks are used (well formed and in step with the body), as below
  if v_type = 'marketing' and v_template.email_blocks is not null
     and app.email_blocks_problem(v_template.email_blocks) is null
     and v_template.body = app.email_blocks_text(v_template.email_blocks)
     and exists (select 1 from jsonb_array_elements(v_template.email_blocks) b where b ->> 'type' = 'button')
     and coalesce(app.qr_external_off(v_org.id), true) then
    return jsonb_build_object('refused', 'link_blocked');
  end if;
  -- judged with placeholders of the tokens' exact length before anything is minted
  v_unsigned := app.sms_fill(v_body, v_values || (select coalesce(jsonb_object_agg(k, v_site || v || v_placeholder), '{}'::jsonb)
                                                 from jsonb_each_text(v_links) as e(k, v)), v_gender);
  v_text := replace(v_unsigned, v_sig_mark, coalesce(v_signature, ''));
  v_subject_out := app.sms_fill(v_subject, v_values || (select coalesce(jsonb_object_agg(k, v_site || v || v_placeholder), '{}'::jsonb)
                                                          from jsonb_each_text(v_links) as e(k, v)), v_gender);
  if app.sms_unfilled_in(v_body, v_values || (select coalesce(jsonb_object_agg(k, 'x'), '{}'::jsonb)
                                                from jsonb_each_text(v_links) as e(k, v)), v_gender)
     or app.sms_unfilled_in(v_subject, v_values || (select coalesce(jsonb_object_agg(k, 'x'), '{}'::jsonb)
                                                      from jsonb_each_text(v_links) as e(k, v)), v_gender) then
    return jsonb_build_object('refused', 'unfilled_field');
  end if;
  v_problem := app.message_filled_problem('email', v_type, v_subject_out, v_text);
  -- EML-06: too long only because of the person's signature: named so (the person can shorten it)
  if v_problem = 'too_long' and v_signature is not null
     and app.message_filled_problem('email', v_type, v_subject_out, regexp_replace(replace(v_unsigned, v_sig_mark, ''), '[[:space:]]+$', '')) is null then
    v_problem := 'signature_too_long';
  end if;
  if v_problem is not null then
    return jsonb_build_object('refused', v_problem);
  end if;
  if v_subject_out ~ '[[:cntrl:]]' or btrim(v_subject_out) = '' then
    return jsonb_build_object('refused', 'bad_subject');
  end if;
  if char_length(v_subject_out) > 255 then
    return jsonb_build_object('refused', 'subject_too_long');
  end if;

  -- the links, last
  if v_links ? 'קישור' then
    if v_type = 'meeting_reminder' then
      v_answer := public.meeting_reminder_link(v_job.id, p_lease);
      if v_answer ? 'refused' then
        return jsonb_build_object('refused', v_answer ->> 'refused');
      end if;
      v_link_token := v_answer ->> 'token';
    else
      v_link_token := app.signature_link_issue(v_doc);
    end if;
    if v_link_token is null or char_length(v_link_token) <> 64 then
      return jsonb_build_object('refused', 'link');
    end if;
    v_values := v_values || jsonb_build_object('קישור', v_site || (v_links ->> 'קישור') || v_link_token);
    v_link_urls := v_link_urls || to_jsonb(v_site || (v_links ->> 'קישור') || v_link_token);
  end if;
  if v_links ? 'קישור להצעה' then
    -- QUO-18: a new customer link for this message (since 021285 added beside the quote's earlier links)
    v_link_token := app.quote_message_link_issue(v_quote, v_sender, v_job.id);
    if v_link_token is null or char_length(v_link_token) <> 64 then
      return jsonb_build_object('refused', 'link');
    end if;
    v_values := v_values || jsonb_build_object('קישור להצעה', v_site || (v_links ->> 'קישור להצעה') || v_link_token);
    v_link_urls := v_link_urls || to_jsonb(v_site || (v_links ->> 'קישור להצעה') || v_link_token);
  end if;
  if v_links ? 'קישור למסמך' then
    -- DOC-15 part 3: one more live link of the document (021338); a link sent earlier keeps working
    v_link_token := app.document_message_link_issue(v_ldoc, v_sender, v_job.id);
    if v_link_token is null or char_length(v_link_token) <> 64 then
      return jsonb_build_object('refused', 'link');
    end if;
    v_values := v_values || jsonb_build_object('קישור למסמך', v_site || (v_links ->> 'קישור למסמך') || v_link_token);
    v_link_urls := v_link_urls || to_jsonb(v_site || (v_links ->> 'קישור למסמך') || v_link_token);
  end if;
  if v_links ? 'קישור לאישור' then
    -- CAP-07 double opt-in: the confirmation link (a CNS-10 token of the awaiting entry's record and consent channel)
    v_link_token := app.consent_confirmation_link_issue(v_org.id, v_job.id);
    if v_link_token is null or char_length(v_link_token) <> 64 then
      return jsonb_build_object('refused', 'link');
    end if;
    v_values := v_values || jsonb_build_object('קישור לאישור', v_site || (v_links ->> 'קישור לאישור') || v_link_token);
    v_link_urls := v_link_urls || to_jsonb(v_site || (v_links ->> 'קישור לאישור') || v_link_token);
  end if;
  if v_links ? 'קישור לסקר' then
    -- RET-03 follow-up: the survey's answer page (a new token for this lease; the request keeps only its SHA-256)
    v_link_token := app.nps_survey_link_issue(v_org.id, v_job.id);
    if v_link_token is null or char_length(v_link_token) <> 64 then
      return jsonb_build_object('refused', 'link');
    end if;
    v_values := v_values || jsonb_build_object('קישור לסקר', v_site || (v_links ->> 'קישור לסקר') || v_link_token);
    v_link_urls := v_link_urls || to_jsonb(v_site || (v_links ->> 'קישור לסקר') || v_link_token);
  end if;
  if v_links ? 'קישור הסרה' then
    v_answer := public.consent_preference_link_for_job(v_job.id, p_lease);
    if v_answer ? 'refused' then
      return jsonb_build_object('refused', v_answer ->> 'refused');
    end if;
    v_link_token := v_answer ->> 'token';
    if v_link_token is null or char_length(v_link_token) <> 64 then
      return jsonb_build_object('refused', 'link');
    end if;
    v_values := v_values || jsonb_build_object('קישור הסרה', v_site || (v_links ->> 'קישור הסרה') || v_link_token);
    -- RFC 8058: the one-click POST address for the List-Unsubscribe headers (the same token)
    v_unsubscribe_url := v_site || '/api/forms/unsub/' || v_link_token;
    v_link_urls := v_link_urls || to_jsonb(v_site || (v_links ->> 'קישור הסרה') || v_link_token);
  end if;
  -- RET-02: the stored review link, when the text holds it
  if v_type = 'review_request' and strpos(v_body || v_subject, '{קישור לביקורת}') > 0
     and v_rsettings.review_url like 'https://%' then
    v_link_urls := v_link_urls || to_jsonb(v_rsettings.review_url);
  end if;
  -- SUB-08, owner (789) ב: the provider's stored card page, when the text holds it
  if v_card_url is not null and strpos(v_body || v_subject, '{קישור לעדכון כרטיס}') > 0 then
    v_link_urls := v_link_urls || to_jsonb(v_card_url);
  end if;
  -- CAL-16 follow-up (owner (960) ב): the provider's stored payment page, when the text holds it
  if v_deposit_url is not null and strpos(v_body || v_subject, '{קישור לתשלום}') > 0 then
    v_link_urls := v_link_urls || to_jsonb(v_deposit_url);
  end if;
  v_text := replace(app.sms_fill(v_body, v_values, v_gender), v_sig_mark, coalesce(v_signature, ''));
  v_subject_out := app.sms_fill(v_subject, v_values, v_gender);
  if app.sms_unfilled_in(v_body, v_values, v_gender) or app.sms_unfilled_in(v_subject, v_values, v_gender)
     or app.message_filled_problem('email', v_type, v_subject_out, v_text) is not null
     or v_subject_out ~ '[[:cntrl:]]' or char_length(v_subject_out) > 255 then
    return jsonb_build_object('refused', 'changed');
  end if;
  -- CMP-05: a marketing template's blocks, each filled with the same values as the body (the body is their text); the
  -- button links are listed as clickable, never while the platform's outside-link switch holds the business
  if v_type = 'marketing' and v_template.email_blocks is not null
     and app.email_blocks_problem(v_template.email_blocks) is null
     and v_template.body = app.email_blocks_text(v_template.email_blocks) then
    v_blocks := '[]'::jsonb;
    for v_block in select e from jsonb_array_elements(v_template.email_blocks) e loop
      if v_block ->> 'type' in ('heading', 'text') then
        v_blocks := v_blocks || jsonb_build_array(jsonb_build_object('type', v_block ->> 'type',
                                                                     'text', app.sms_fill(v_block ->> 'text', v_values, v_gender)));
      elsif v_block ->> 'type' = 'button' then
        v_blocks := v_blocks || jsonb_build_array(jsonb_build_object('type', 'button',
                                                                     'label', app.sms_fill(v_block ->> 'label', v_values, v_gender),
                                                                     'url', v_block ->> 'url'));
        v_link_urls := v_link_urls || to_jsonb(v_block ->> 'url');
      else
        v_blocks := v_blocks || jsonb_build_array(jsonb_build_object('type', 'divider'));
      end if;
    end loop;
  end if;

  return jsonb_build_object('to', v_address, 'from_name', v_org.name, 'subject', v_subject_out, 'text', v_text,
                            'reply_to', v_reply, 'list_unsubscribe', v_unsubscribe_url,
                            'links', (select coalesce(jsonb_agg(distinct u), '[]'::jsonb)
                                        from jsonb_array_elements_text(v_link_urls) u
                                       -- delta review (2): only a plain https URL (no space, quote or angle bracket)
                                       where u ~ '^https://[^[:space:]<>"'']+$'),
                            'attachments', v_attachments,
                            -- FLD-04 / DSN-17: the business's own logo and colour, display only
                            'logo_path', case when v_org.logo_path ~ ('^' || v_org.id::text || '/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$')
                                              then v_org.logo_path end,
                            'brand_color', case when v_org.brand_color ~ '^#[0-9a-f]{6}$' then v_org.brand_color end)
         -- CMP-05: the filled blocks (a marketing template with blocks only); the worker draws the HTML part from them
         || case when v_blocks is not null then jsonb_build_object('blocks', v_blocks) else '{}'::jsonb end;
end;
$function$;
revoke all on function app.email_compose_core(uuid, uuid, text) from public, anon, authenticated, service_role;
