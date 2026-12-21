-- =============================================================================
-- EML-06 part two: a card email sent at a chosen time
-- =============================================================================
-- Spec 9.2 EML-06 ("תזמון שליחה"). A person who sends an email from a record's card (EML-02) may choose when it goes: later
-- today or up to 30 days ahead in the business's zone, on a 5-minute mark. It is the same OPS-04 `message.send` job (no new
-- job kind, no new payload key): public.record_email_send_at (invoker) runs public.record_email_send unchanged (every rule of
-- the card's send) and then app.record_email_schedule_job, which moves only the job that send queued in this same
-- transaction (created_at = now(), its sender, still queued and never tried) to the chosen time: next_run_at and the
-- server-only app.jobs.scheduled_at. Until then nobody claims it. Consent, the HEB-09 pause, sending hours, rates and caps
-- are judged when its turn comes by the queue's own send check (public.job_message_may_send, unchanged); a time outside the
-- business's sending hours waits for the next opening as any message does.
-- public.record_email_cancel (definer) cancels a scheduled card email while it still waits (queued and never tried): by the person who sent it or an owner or admin (app.is_admin), an active member who is not a viewer
-- (app.membership_role); the job ends refused 'refused:scheduled_cancelled' (no message row is written: the job never reached
-- the provider), counted in app.job_cancel_counts and audited `email_cancelled` on the lead, or the contact for a deal's email
-- (ids and the time only), so a privacy erasure of that person erases it with the rest of their history.
-- public.record_email_queue (021279's body) answers `scheduled_at`, `cancellable`, the state 'scheduled' and the reason
-- 'cancelled'; every other line is 021279's (two exact one-place replacements).
-- No destructive statement, no escaped code point; every statement is safe to run twice.

-- app.jobs.scheduled_at is added by 021553 (the composer reads it); safe to run again here
alter table app.jobs add column if not exists scheduled_at timestamptz;

-- The time rule, the one place it is judged: after now, on a 5-minute mark (whole minute), no later than the end of the
-- 30th day after today in the business's zone. = scheduleSendProblem() in src/features/record-email/schedule.ts.
create or replace function app.record_email_send_at_ok(p_org uuid, p_send_at timestamptz) returns boolean
language sql stable security definer
set search_path = ''
as $$
  select p_send_at is not null and p_send_at > now()
     and extract(second from p_send_at) = 0
     and extract(minute from p_send_at)::integer % 5 = 0
     and (p_send_at at time zone app.intake_zone(o.timezone))::date
         <= (now() at time zone app.intake_zone(o.timezone))::date + 30
    from public.organizations o where o.id = p_org
$$;
revoke all on function app.record_email_send_at_ok(uuid, timestamptz) from public, anon, authenticated, service_role;

-- Moves the card email this transaction queued to the chosen time. Granted to authenticated for public.record_email_send_at
-- only; it judges the job itself (the caller's own, queued in this very transaction, never tried), so a direct call can move
-- nothing else.
create or replace function app.record_email_schedule_job(p_org uuid, p_job uuid, p_send_at timestamptz) returns jsonb
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_user uuid := auth.uid();
  v_id uuid;
begin
  if v_user is null or p_org is null or p_job is null then
    raise exception 'not permitted' using errcode = '42501';
  end if;
  if not coalesce(app.record_email_send_at_ok(p_org, p_send_at), false) then
    raise exception 'the send time is not valid' using errcode = 'P0001', hint = 'record_email:send_at';
  end if;
  select j.id into v_id from app.jobs j
   where j.id = p_job and j.organization_id = p_org and j.kind = 'message.send'
     and (j.payload ->> 'channel') = 'email'
     and (j.payload ->> 'reply_to_user_id') = v_user::text
     and j.status = 'queued' and j.attempts = 0 and j.lease_id is null and j.scheduled_at is null
     and j.created_at = now()
   for update;
  if v_id is null then
    raise exception 'not permitted' using errcode = '42501';
  end if;
  update app.jobs j set next_run_at = p_send_at, scheduled_at = p_send_at where j.id = v_id;
  return jsonb_build_object('job_id', v_id, 'send_at', p_send_at);
end;
$$;
revoke all on function app.record_email_schedule_job(uuid, uuid, timestamptz) from public, anon, authenticated, service_role;
grant execute on function app.record_email_schedule_job(uuid, uuid, timestamptz) to authenticated;

-- The card's send at a chosen time: the card's own send (every rule of public.record_email_send), then the time
create or replace function public.record_email_send_at(p_org uuid, p_kind text, p_record uuid, p_template uuid,
                                                       p_send_at timestamptz, p_files uuid[] default '{}',
                                                       p_library_items uuid[] default '{}')
returns jsonb
language plpgsql volatile security invoker
set search_path = ''
as $$
declare
  v_answer jsonb;
begin
  if auth.uid() is null then
    raise exception 'not permitted' using errcode = '42501';
  end if;
  v_answer := public.record_email_send(p_org, p_kind, p_record, p_template, p_files, p_library_items);
  return v_answer || app.record_email_schedule_job(p_org, (v_answer ->> 'job_id')::uuid, p_send_at);
end;
$$;
revoke all on function public.record_email_send_at(uuid, text, uuid, uuid, timestamptz, uuid[], uuid[]) from public, anon;
grant execute on function public.record_email_send_at(uuid, text, uuid, uuid, timestamptz, uuid[], uuid[]) to authenticated;

-- Cancels a scheduled card email that still waits
create or replace function public.record_email_cancel(p_org uuid, p_job uuid) returns jsonb
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_user uuid := auth.uid();
  v_role text;
  v_job app.jobs;
begin
  v_role := app.membership_role(p_org)::text;
  if v_user is null or p_org is null or p_job is null or v_role is null or v_role = 'viewer' then
    raise exception 'not permitted' using errcode = '42501';
  end if;
  select * into v_job from app.jobs j
   where j.id = p_job and j.organization_id = p_org and j.kind = 'message.send' and j.payload ? 'reply_to_user_id'
     and j.scheduled_at is not null
   for update;
  if v_job.id is null or not ((v_job.payload ->> 'reply_to_user_id') = v_user::text or v_role in ('owner', 'admin')) then
    raise exception 'not permitted' using errcode = '42501', hint = 'record_email:not_found';
  end if;
  -- review L6: only while it was never tried (a try may have reached the provider)
  if v_job.status <> 'queued' or v_job.attempts <> 0 then
    return jsonb_build_object('ok', false, 'reason', case when v_job.status = 'done' then 'sent' else 'not_waiting' end);
  end if;
  update app.jobs j
     set status = 'refused', lease_id = null, locked_until = null, finished_at = now(), last_error = 'refused:scheduled_cancelled'
   where j.id = v_job.id;
  insert into app.job_cancel_counts (organization_id, reason, pending)
  values (p_org, 'scheduled_cancelled', 1)
  on conflict (organization_id, reason) do update set pending = app.job_cancel_counts.pending + 1;
  insert into public.audit_log (organization_id, actor_id, action, entity_type, entity_id, changes)
  values (p_org, v_user, 'email_cancelled',
          case when v_job.payload ? 'lead_id' then 'leads' else 'contacts' end,
          coalesce(v_job.payload ->> 'lead_id', v_job.payload ->> 'contact_id')::uuid,
          jsonb_build_object('job_id', v_job.id, 'scheduled_at', v_job.scheduled_at)
          || case when v_job.payload ? 'template_id' then jsonb_build_object('template_id', v_job.payload ->> 'template_id') else '{}'::jsonb end
          || case when v_job.payload ? 'deal_id' then jsonb_build_object('deal_id', v_job.payload ->> 'deal_id') else '{}'::jsonb end);
  return jsonb_build_object('ok', true);
end;
$$;
revoke all on function public.record_email_cancel(uuid, uuid) from public, anon;
grant execute on function public.record_email_cancel(uuid, uuid) to authenticated;

-- ----------------------------------------------------------------------------
-- public.record_email_queue: 021279's body, a scheduled email's time and state, and the reason 'cancelled'
-- ----------------------------------------------------------------------------
create or replace function public.record_email_queue(p_org uuid, p_kind text, p_record uuid)
returns jsonb
language plpgsql stable security definer
set search_path = ''
as $$
declare
  v_owner uuid;
  v_team uuid;
begin
  -- members who may send from a card (never a viewer; a support session has no membership role)
  if auth.uid() is null or p_org is null or p_record is null
     or coalesce(app.membership_role(p_org)::text, 'viewer') = 'viewer' then
    return '[]'::jsonb;
  end if;
  if p_kind = 'lead' then
    select l.owner_id, l.team_id into v_owner, v_team from public.leads l where l.organization_id = p_org and l.id = p_record;
  elsif p_kind = 'contact' then
    select c.owner_id, c.team_id into v_owner, v_team from public.contacts c where c.organization_id = p_org and c.id = p_record;
  elsif p_kind = 'deal' then
    select d.owner_id, d.team_id into v_owner, v_team from public.deals d where d.organization_id = p_org and d.id = p_record;
  else
    return '[]'::jsonb;
  end if;
  if not found or not app.record_email_readable(p_org, p_kind, p_record, v_owner, v_team) then
    return '[]'::jsonb;
  end if;
  return coalesce((
    select jsonb_agg(jsonb_build_object(
             'job_id', j.id,
             'created_at', j.created_at,
             'template_name', t.name,
             'sender_id', (j.payload ->> 'reply_to_user_id'),
             'files', coalesce(jsonb_array_length(j.payload -> 'file_ids'), 0)
                      + coalesce(jsonb_array_length(j.payload -> 'library_file_ids'), 0),
             -- EML-06: a scheduled email, its time and whether the caller may still cancel it
             'scheduled_at', j.scheduled_at,
             'cancellable', j.scheduled_at is not null and j.status = 'queued' and j.attempts = 0
                            and ((j.payload ->> 'reply_to_user_id') = auth.uid()::text or app.is_admin(p_org)),
             'state', case when j.status = 'done' then 'sent'
                           when j.status = 'queued' and j.scheduled_at > now() then 'scheduled'
                           when j.status in ('queued', 'running', 'failed') then 'waiting'
                           else 'not_sent' end,
             'reason', case when j.status in ('refused', 'dead') then
                              case when j.last_error like 'refused:consent%' then 'consent'
                                   -- EML-06: cancelled by its sender or an owner or admin before it went
                                   when j.last_error = 'refused:scheduled_cancelled' then 'cancelled'
                                   -- EML-06: the person who scheduled it is no longer an active member (021550)
                                   when j.provider is null and j.provider_error_code = 'sender_gone' then 'sender_gone'
                                   -- EML-06: too long only because of the sender's signature (021550)
                                   when j.provider is null and j.provider_error_code = 'signature_too_long' then 'signature_too_long'
                                   -- EML-02 (15 November 2026): the composer found a field without a value
                                   when j.provider is null and j.provider_error_code = 'unfilled_field' then 'unfilled'
                                   when j.last_error = 'refused:pause_expired' then 'paused'
                                   else 'other' end
                       end)
           order by j.created_at desc, j.id)
      from (select * from app.jobs j
             where j.organization_id = p_org and j.kind = 'message.send' and j.payload ? 'reply_to_user_id'
               and j.created_at > now() - interval '30 days'
               -- only emails sent from this record's own card: a deal's email shows on the deal, not on its contact
               and case p_kind when 'lead' then j.payload ->> 'lead_id' = p_record::text
                               when 'contact' then j.payload ->> 'contact_id' = p_record::text and not (j.payload ? 'deal_id')
                               else j.payload ->> 'deal_id' = p_record::text end
             order by j.created_at desc, j.id
             limit 20) j
      left join public.message_templates t
        on t.organization_id = j.organization_id and t.id::text = j.payload ->> 'template_id'), '[]'::jsonb);
end;
$$;

revoke all on function public.record_email_queue(uuid, text, uuid) from public, anon;
grant execute on function public.record_email_queue(uuid, text, uuid) to authenticated;
