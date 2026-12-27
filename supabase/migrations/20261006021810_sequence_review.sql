-- =============================================================================
-- Independent review of CMP-04 (and CMP-02's cancel): turns, the back-dated close, pausing, give-backs, a cap
-- =============================================================================
-- 1. app.run_sequences (021803's body) serves businesses in turns: the one served longest ago first
--    (app.sequence_business_turns: one row per business, RLS on, no grants, cascades with the business).
-- 2. app.sequence_stop_reason (021809's body): a contact's deal closed won or lost counts when
--    greatest(closed_at, stage_entered_at) is after the enrollment (a person may pick a past close day).
-- 4. Pausing a sequence (public.sequence_set_status, 021803's body) refuses the waiting messages of its active enrollments
--    ('refused:sequence_paused', app.sequence_pause_jobs) and keeps their steps in server-only
--    sequence_enrollments.resend_steps; app.sequence_job_refusal (021803's body) refuses a paused sequence's message at the
--    send check ('sequence_paused', a job a worker held at the pause). A resume adds the steps of messages so refused to
--    resend_steps; the runner takes an enrollment holding resend_steps at once (a running wait keeps its time), and
--    app.sequence_step_one (021803's body, its message branch moved unchanged into app.sequence_queue_message) first
--    queues each of those steps once, then goes on from the step pointer when the enrollment is due.
--    The rule: the step pointer moves past a message step only once its job is queued, and never moves back, so on resume
--    no message is lost and no step (message, task or wait) runs twice. app.sequence_stop (021803's body) cancels the job
--    ids as stored now.
-- 5. app.sequence_cancel_jobs (021803's body) and app.campaign_cancel_jobs (021696's body) give back what each refused job
--    counted (app.merge_message_give_back: SMS balance and day, WhatsApp wallet and usage, email day).
-- 9. At most 50 sequences a business (trigger sequences_quota, definer: the outsider guard first, then a lock per
--    business; hint sequences:max).
-- Safe to run twice; no statement starts with drop, no row is deleted.

create table if not exists app.sequence_business_turns (
  organization_id uuid primary key references public.organizations (id) on delete cascade,
  served_at       timestamptz not null
);
alter table app.sequence_business_turns enable row level security;
revoke all on app.sequence_business_turns from public, anon, authenticated, service_role;

alter table public.sequence_enrollments add column if not exists resend_steps smallint[] not null default '{}';
alter table public.sequence_enrollments drop constraint if exists sequence_enrollments_resend_steps_max;
alter table public.sequence_enrollments add constraint sequence_enrollments_resend_steps_max
  check (cardinality(resend_steps) <= 20) not valid;

create or replace function app.sequences_quota() returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  -- the outsider guard first: whoever may not write sequences gets RLS's own refusal, never the count
  if auth.uid() is not null and not coalesce(app.campaigns_writable(new.organization_id), false) then
    return new;
  end if;
  perform pg_advisory_xact_lock(hashtextextended('sequences:quota:' || new.organization_id::text, 0));
  if (select count(*) from public.sequences s where s.organization_id = new.organization_id) >= 50 then
    raise exception 'at most 50 sequences' using errcode = 'P0001', hint = 'sequences:max';
  end if;
  return new;
end;
$$;
revoke all on function app.sequences_quota() from public, anon, authenticated;

create or replace trigger sequences_quota before insert on public.sequences
  for each row execute function app.sequences_quota();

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
  -- review 1: businesses take turns, the one served longest ago first (app.sequence_business_turns), so one business with
  -- many due enrollments never holds the others back
  for v_org in
    select o.organization_id
      from (select distinct e.organization_id from public.sequence_enrollments e
             where e.status = 'active' and (e.next_run_at <= now() or cardinality(e.resend_steps) > 0)) o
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
       where e.organization_id = v_org and e.status = 'active'
         -- review 4: due, or holding messages a pause refused (sent again at once, a running wait kept)
         and (e.next_run_at <= now() or cardinality(e.resend_steps) > 0)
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

create or replace function app.sequence_stop_reason(p_seq public.sequences, p_enr public.sequence_enrollments) returns text
language plpgsql stable security definer
set search_path = ''
as $$
declare
  v_lead public.leads;
  v_contact public.contacts;
  v_channel text;
  v_address text;
begin
  if p_enr.lead_id is not null then
    select * into v_lead from public.leads l where l.organization_id = p_enr.organization_id and l.id = p_enr.lead_id;
    if v_lead.id is null or v_lead.deleted_at is not null then
      return 'record_gone';
    end if;
    if v_lead.converted_at is not null then
      return 'converted';
    end if;
    if p_seq.stop_on_status and v_lead.status_id is distinct from p_enr.baseline_status_id then
      return 'status_changed';
    end if;
  else
    select * into v_contact from public.contacts c where c.organization_id = p_enr.organization_id and c.id = p_enr.contact_id;
    if v_contact.id is null or v_contact.deleted_at is not null then
      return 'record_gone';
    end if;
    -- owner (992) ב: only a deal of the contact closed won or lost after the enrollment (not any stage move)
    if p_seq.stop_on_status and exists (
         select 1 from public.deals d
           join public.stages st on st.organization_id = d.organization_id and st.id = d.stage_id
          where d.organization_id = p_enr.organization_id and d.contact_id = p_enr.contact_id and d.deleted_at is null
            -- review 2: a close day a person picked in the past still counts once the deal moved after the enrollment
            and st.kind in ('won', 'lost') and greatest(d.closed_at, d.stage_entered_at) > p_enr.enrolled_at) then
      return 'deal_closed';
    end if;
  end if;
  if p_seq.stop_on_reply and exists (
       select 1 from public.messages m
        where m.organization_id = p_enr.organization_id and m.direction = 'inbound'
          and m.created_at > p_enr.enrolled_at
          and ((p_enr.lead_id is not null and m.lead_id = p_enr.lead_id)
               or (p_enr.contact_id is not null and m.contact_id = p_enr.contact_id))) then
    return 'replied';
  end if;
  -- a withdrawn consent (an opt-out or a block of the address) on a channel the sequence sends on; cannot check = stop
  for v_channel in
    select distinct s ->> 'kind' from jsonb_array_elements(p_seq.steps) s where s ->> 'kind' in ('email', 'sms', 'whatsapp')
  loop
    v_address := app.campaign_recipient_address(p_enr.organization_id, v_channel, p_enr.lead_id, p_enr.contact_id);
    if v_address is not null and app.consent_suppressed(p_enr.organization_id, v_channel, v_address) is not false then
      return 'consent_withdrawn';
    end if;
  end loop;
  return null;
end;
$$;
revoke all on function app.sequence_stop_reason(public.sequences, public.sequence_enrollments) from public, anon, authenticated, service_role;

create or replace function app.sequence_cancel_jobs(p_org uuid, p_jobs uuid[]) returns integer
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_count integer := 0;
  v_id uuid;
begin
  if coalesce(cardinality(p_jobs), 0) = 0 then
    return 0;
  end if;
  -- review 5: each refused job gives back what its send check or composer counted (SMS balance and day, WhatsApp wallet and
  -- usage, email day), as app.merge_waiting_messages does
  for v_id in
    select j.id from app.jobs j
     where j.id = any (p_jobs) and j.organization_id = p_org and j.kind = 'message.send' and j.status in ('queued', 'failed')
     order by j.id
       for update skip locked
  loop
    update app.jobs j set status = 'refused', lease_id = null, locked_until = null, finished_at = now(),
                          last_error = 'refused:sequence_stopped'
     where j.id = v_id;
    perform app.merge_message_give_back(v_id);
    v_count := v_count + 1;
  end loop;
  if v_count > 0 then
    insert into app.job_cancel_counts (organization_id, reason, pending)
    values (p_org, 'sequence_stopped', v_count)
    on conflict (organization_id, reason) do update set pending = app.job_cancel_counts.pending + excluded.pending;
  end if;
  return v_count;
end;
$$;
revoke all on function app.sequence_cancel_jobs(uuid, uuid[]) from public, anon, authenticated, service_role;

-- review 4: a pause refuses the waiting messages of its active enrollments ('refused:sequence_paused', the counts given back)
-- and answers the steps they were for, so a resume queues those steps again (app.sequence_step_one, resend_steps)
create or replace function app.sequence_pause_jobs(p_org uuid, p_jobs uuid[]) returns smallint[]
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_steps smallint[] := '{}';
  v_job app.jobs;
  v_count integer := 0;
begin
  if coalesce(cardinality(p_jobs), 0) = 0 then
    return v_steps;
  end if;
  for v_job in
    select j.* from app.jobs j
     where j.id = any (p_jobs) and j.organization_id = p_org and j.kind = 'message.send' and j.status in ('queued', 'failed')
     order by j.id
       for update skip locked
  loop
    update app.jobs j set status = 'refused', lease_id = null, locked_until = null, finished_at = now(),
                          last_error = 'refused:sequence_paused'
     where j.id = v_job.id;
    perform app.merge_message_give_back(v_job.id);
    if coalesce(v_job.payload ->> 'sequence_step', '') ~ '^[0-9]{1,2}$' then
      v_steps := v_steps || (v_job.payload ->> 'sequence_step')::smallint;
    end if;
    v_count := v_count + 1;
  end loop;
  if v_count > 0 then
    insert into app.job_cancel_counts (organization_id, reason, pending)
    values (p_org, 'sequence_paused', v_count)
    on conflict (organization_id, reason) do update set pending = app.job_cancel_counts.pending + excluded.pending;
  end if;
  return v_steps;
end;
$$;
revoke all on function app.sequence_pause_jobs(uuid, uuid[]) from public, anon, authenticated, service_role;

create or replace function app.sequence_stop(p_enr public.sequence_enrollments, p_reason text) returns void
language plpgsql volatile security definer
set search_path = ''
as $$
begin
  update public.sequence_enrollments e set status = 'stopped', stop_reason = p_reason, ended_at = now()
   where e.id = p_enr.id and e.status = 'active';
  -- review 4: the job ids as stored now (a run queues and stores them one by one)
  perform app.sequence_cancel_jobs(p_enr.organization_id,
                                   (select e.job_ids from public.sequence_enrollments e where e.id = p_enr.id));
end;
$$;
revoke all on function app.sequence_stop(public.sequence_enrollments, text) from public, anon, authenticated, service_role;

create or replace function app.sequence_job_refusal(p_job app.jobs) returns text
language plpgsql stable security definer
set search_path = ''
as $$
declare
  v_s public.sequences;
  v_e public.sequence_enrollments;
  v_step jsonb;
  v_uuid constant text := '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$';
begin
  if not (p_job.payload ? 'sequence_enrollment_id') then
    return null;
  end if;
  if coalesce(p_job.payload ->> 'sequence_id', '') !~ v_uuid or coalesce(p_job.payload ->> 'sequence_enrollment_id', '') !~ v_uuid
     or coalesce(p_job.payload ->> 'sequence_step', '') !~ '^[0-9]{1,2}$' then
    return 'sequence_gone';
  end if;
  select * into v_s from public.sequences s
   where s.organization_id = p_job.organization_id and s.id = (p_job.payload ->> 'sequence_id')::uuid;
  if v_s.id is null or v_s.status = 'archived' then
    return 'sequence_stopped';
  end if;
  -- review 4: a paused sequence sends nothing; the resume queues the step again (public.sequence_set_status)
  if v_s.status = 'paused' then
    return 'sequence_paused';
  end if;
  if not coalesce(app.org_has_feature(p_job.organization_id, 'campaigns'), false) then
    return 'feature_off';
  end if;
  select * into v_e from public.sequence_enrollments e
   where e.organization_id = p_job.organization_id and e.id = (p_job.payload ->> 'sequence_enrollment_id')::uuid;
  if v_e.id is null or v_e.sequence_id <> v_s.id or v_e.status = 'stopped'
     or not (p_job.id = any (v_e.job_ids))
     or v_e.lead_id::text is distinct from (p_job.payload ->> 'lead_id')
     or v_e.contact_id::text is distinct from (p_job.payload ->> 'contact_id') then
    return 'sequence_stopped';
  end if;
  v_step := v_s.steps -> ((p_job.payload ->> 'sequence_step')::integer);
  if v_step is null or (v_step ->> 'kind') is distinct from (p_job.payload ->> 'channel')
     or ((v_step ->> 'kind') in ('email', 'sms') and (v_step ->> 'template_id') is distinct from (p_job.payload ->> 'template_id')) then
    return 'sequence_changed';
  end if;
  if app.sequence_stop_reason(v_s, v_e) is not null then
    return 'sequence_stopped';
  end if;
  return null;
end;
$$;
revoke all on function app.sequence_job_refusal(app.jobs) from public, anon, authenticated, service_role;

create or replace function app.sequence_queue_message(p_seq public.sequences, p_enr public.sequence_enrollments, p_index integer)
returns text
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_org uuid := p_enr.organization_id;
  v_step jsonb := p_seq.steps -> p_index;
  v_kind text := v_step ->> 'kind';
  v_address text;
  v_payload jsonb;
  v_job uuid;
  v_tpl public.whatsapp_cloud_templates;
  v_fields text[];
  v_vars text[];
begin
  if v_kind is null or v_kind not in ('email', 'sms', 'whatsapp') then
    return 'not_message';
  end if;
  -- a message step: an address, a marketing consent of it now, the template sendable now
  v_address := app.campaign_recipient_address(v_org, v_kind, p_enr.lead_id, p_enr.contact_id);
  if v_address is null then
    perform app.sequence_stop(p_enr, 'no_address');
    return 'no_address';
  end if;
  if not app.campaign_consent_ok(v_org, v_kind, v_address) then
    perform app.sequence_stop(p_enr, 'consent');
    return 'consent';
  end if;
  if v_kind = 'whatsapp' then
    select coalesce(array_agg(f order by n), '{}'::text[]) into v_fields
      from jsonb_array_elements_text(coalesce(v_step -> 'fields', '[]'::jsonb)) with ordinality x(f, n);
    if not coalesce(app.org_has_feature(v_org, 'whatsapp_inbox'), false) or app.whatsapp_send_connection(v_org) is null
       or not exists (select 1 from app.whatsapp_balances b
                       where b.organization_id = v_org and b.loaded_at is not null and b.cleared_at is null) then
      perform app.sequence_stop(p_enr, 'whatsapp_unavailable');
      return 'whatsapp_unavailable';
    end if;
    if app.campaign_template_problem(v_org, 'whatsapp', null, (v_step ->> 'template_id')::uuid,
                                     nullif(v_fields, '{}'::text[]), true) is not null then
      perform app.sequence_stop(p_enr, 'template');
      return 'template';
    end if;
    select * into v_tpl from public.whatsapp_cloud_templates t
     where t.organization_id = v_org and t.id = (v_step ->> 'template_id')::uuid;
    v_vars := app.whatsapp_automation_field_values(v_org, p_enr.contact_id, p_enr.lead_id, null, v_tpl.variables,
                                                   case when v_tpl.variables > 0 then v_fields end, v_tpl.language);
    if v_vars is null then
      perform app.sequence_stop(p_enr, 'variables');
      return 'variables';
    end if;
    v_payload := jsonb_build_object('channel', 'whatsapp', 'message_type', 'marketing', 'sequence_id', p_seq.id,
                                    'sequence_enrollment_id', p_enr.id, 'sequence_step', p_index);
  else
    if app.campaign_template_problem(v_org, v_kind, (v_step ->> 'template_id')::uuid, null, null, true) is not null then
      perform app.sequence_stop(p_enr, 'template');
      return 'template';
    end if;
    v_payload := jsonb_build_object('channel', v_kind, 'message_type', 'marketing', 'template_id', v_step ->> 'template_id',
                                    'sequence_id', p_seq.id, 'sequence_enrollment_id', p_enr.id, 'sequence_step', p_index);
  end if;
  v_payload := v_payload || case when p_enr.lead_id is not null then jsonb_build_object('lead_id', p_enr.lead_id)
                                 else jsonb_build_object('contact_id', p_enr.contact_id) end;
  v_job := app.enqueue_job(v_org, 'message.send', v_payload, null);
  if v_kind = 'whatsapp' then
    insert into app.whatsapp_sends (job_id, organization_id, lead_id, contact_id, kind, template_id, variables, category, automatic)
    values (v_job, v_org, p_enr.lead_id, p_enr.contact_id, 'template', v_tpl.id, v_vars, v_tpl.category, 'sequence');
  end if;
  -- kept at once, so a stop later in this same run refuses it
  update public.sequence_enrollments e set job_ids = e.job_ids || v_job where e.id = p_enr.id;
  return 'queued';
end;
$$;
revoke all on function app.sequence_queue_message(public.sequences, public.sequence_enrollments, integer) from public, anon, authenticated, service_role;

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
    return v_reason;
  end if;
  -- review 4: the messages a pause refused go again first, each once, from their own step (the pointer never moves back,
  -- so no other step runs twice)
  if cardinality(p_enr.resend_steps) > 0 then
    foreach v_resend in array p_enr.resend_steps loop
      v_reason := app.sequence_queue_message(p_seq, p_enr, v_resend);
      if v_reason not in ('queued', 'not_message') then
        return v_reason;
      end if;
    end loop;
    update public.sequence_enrollments e set resend_steps = '{}' where e.id = p_enr.id;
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

create or replace function public.sequence_set_status(p_org uuid, p_sequence uuid, p_status text) returns jsonb
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_s public.sequences;
  v_problem text;
  v_enr public.sequence_enrollments;
  v_stopped integer := 0;
  v_steps smallint[];
  v_refused uuid[];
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
    for v_enr in select * from public.sequence_enrollments e
                  where e.organization_id = p_org and e.sequence_id = p_sequence and e.status = 'active' for update loop
      select coalesce(array_agg((j.payload ->> 'sequence_step')::smallint order by j.id), '{}'), coalesce(array_agg(j.id), '{}')
        into v_steps, v_refused
        from app.jobs j
       where j.id = any (v_enr.job_ids) and j.organization_id = p_org and j.status = 'refused'
         and j.last_error = 'refused:sequence_paused' and coalesce(j.payload ->> 'sequence_step', '') ~ '^[0-9]{1,2}$';
      if cardinality(v_steps) > 0 or cardinality(v_enr.resend_steps) > 0 then
        update public.sequence_enrollments e
           set resend_steps = (select coalesce(array_agg(distinct x order by x), '{}') from unnest(e.resend_steps || v_steps) x),
               job_ids = (select coalesce(array_agg(x), '{}') from unnest(e.job_ids) x where not (x = any (v_refused)))
         where e.id = v_enr.id;
      end if;
    end loop;
  elsif p_status = 'paused' then
    if v_s.status <> 'active' then
      raise exception 'only an active sequence is paused' using errcode = 'P0001', hint = 'sequence:status';
    end if;
    update public.sequences s set status = 'paused', updated_by = auth.uid() where s.id = p_sequence;
    -- review 4: the waiting messages are refused now and kept as steps to send again on resume (never lost, never twice)
    for v_enr in select * from public.sequence_enrollments e
                  where e.organization_id = p_org and e.sequence_id = p_sequence and e.status = 'active' for update loop
      v_steps := app.sequence_pause_jobs(p_org, v_enr.job_ids);
      if cardinality(v_steps) > 0 then
        update public.sequence_enrollments e
           set resend_steps = (select coalesce(array_agg(distinct x order by x), '{}') from unnest(e.resend_steps || v_steps) x),
               job_ids = (select coalesce(array_agg(x.id), '{}') from unnest(e.job_ids) x(id)
                           where not exists (select 1 from app.jobs j where j.id = x.id and j.status = 'refused'
                                               and j.last_error = 'refused:sequence_paused'))
         where e.id = v_enr.id;
      end if;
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

create or replace function app.campaign_cancel_jobs(p_org uuid, p_campaign uuid) returns integer
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_count integer := 0;
  v_id uuid;
begin
  -- review 5: each refused job gives back what was counted for it, as app.merge_waiting_messages does
  for v_id in
    select j.id from public.campaign_recipients r
      join app.jobs j on j.id = r.job_id
     where r.organization_id = p_org and r.campaign_id = p_campaign and r.status = 'queued'
       and j.organization_id = p_org and j.kind = 'message.send' and j.status in ('queued', 'failed')
     order by j.id
       for update of j skip locked
  loop
    update app.jobs j set status = 'refused', lease_id = null, locked_until = null, finished_at = now(),
                          last_error = 'refused:campaign_cancelled'
     where j.id = v_id;
    perform app.merge_message_give_back(v_id);
    v_count := v_count + 1;
  end loop;
  if v_count > 0 then
    insert into app.job_cancel_counts (organization_id, reason, pending)
    values (p_org, 'campaign_cancelled', v_count)
    on conflict (organization_id, reason) do update set pending = app.job_cancel_counts.pending + excluded.pending;
  end if;
  return v_count;
end;
$$;
revoke all on function app.campaign_cancel_jobs(uuid, uuid) from public, anon, authenticated, service_role;

notify pgrst, 'reload schema';
