-- =============================================================================
-- Wave 4 completion, item 10 (a): a meeting WhatsApp that waits on the wallet falls back to SMS or email, once
-- =============================================================================
-- (821) א's accepted gap: CAL-12 chooses WhatsApp (app.whatsapp_sends.automatic = 'meeting') only while the wallet has room
-- at queue time, but the wallet can run out before the worker composes it. The composer then hands the job back every 15
-- minutes (app.jobs.cap_wait = 'whatsapp_balance', whatsapp_sends.balance_wait_since) until its event_at passes, and the
-- customer got nothing. PKG-03's owner answer (775) ב is mirrored here (app.run_punch_card_whatsapp_fallbacks):
--
-- * A meeting WhatsApp job is judged once its wait is real (the composer's own current wait: cap_wait 'whatsapp_balance' AND
--   last_error 'waiting:whatsapp_balance'): it waited at least one retry (balance_wait_since 15 minutes ago
--   or more) or its next try would be at or after its event_at; or it ended refused `whatsapp_balance_expired` (24 hours of
--   waiting, app.punch_card_whatsapp_refusal). Only a WALLET wait: a consent, block or any other refusal never falls back.
-- * Never when a charge was taken on any lease (whatsapp_sends.charged_at, even if given back later): that lease's message may
--   have reached Meta ('maybe_sent'); never when the event already passed ('expired'). The meeting is judged again as
--   app.meeting_customer_queue judges it (planned, not a block, the same start and customer, a writable business with
--   `meeting_reminders`; else 'not_needed'). A WhatsApp block of the customer's number now is never bypassed ('blocked', as
--   PKG-03's review (3)).
-- * The next channel is CAL-12's own SMS and email chooser, app.meeting_customer_template (021467's body: the preferred
--   channel, then SMS while the SMS channel is open, then email; HEB-07's strict language rule; never WhatsApp, so a fallback
--   never loops). The chosen channel's address must not be service-blocked (app.consent_service_blocked; cannot check =
--   blocked, fail closed), the template must be sendable (else the owners are told, 'template_problem'); the job's own send
--   check judges everything again. The day cap and the address bucket were taken when the WhatsApp message was queued and are
--   not taken again (it is the same message).
-- * A job still waiting is cancelled first ('refused:whatsapp_fallback', counted in app.job_cancel_counts; it holds no charge
--   and its count was already given back by the composer). The new job carries the first one's event_at and the same
--   payload shape as CAL-12's SMS and email jobs; app.meeting_customer_messages.job_id moves to it, so a later change of the
--   meeting cancels it (app.meeting_customer_cancel) and the row stays 'queued'.
-- * Once per meeting row (meeting, kind, start): server-only app.meeting_customer_messages.whatsapp_fallback (the outcome)
--   and whatsapp_fallback_at. No new table and no new job-id column (app.job_reference_columns() unchanged).
-- * Run by app.run_whatsapp_meeting_fallbacks (jobs of the last 2 days, oldest first, 200 a run, each in its own block; a
--   lock conflict is tried on a later run). pg_cron crm-meeting-customer-reminders keeps its minutes (RVW-152's spread, test
--   438) and now runs app.run_meeting_customer_upkeep(): the fallbacks, then app.send_meeting_customer_reminders()
--   (unchanged), each in its own block.
--
-- The new check is added NOT VALID here and validated in the next migration (RVW-136). No statement starts with drop;
-- nothing is deleted; no escaped code points. Every statement is safe to run twice.

alter table app.meeting_customer_messages add column if not exists whatsapp_fallback text;
alter table app.meeting_customer_messages add column if not exists whatsapp_fallback_at timestamptz;

do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'meeting_customer_messages_whatsapp_fallback') then
    alter table app.meeting_customer_messages add constraint meeting_customer_messages_whatsapp_fallback check (
      whatsapp_fallback is null
      or whatsapp_fallback in ('fell_back', 'blocked', 'maybe_sent', 'expired', 'not_needed', 'no_channel',
                               'template_problem', 'failed')) not valid;
  end if;
end;
$$;

create index if not exists whatsapp_sends_meeting_idx on app.whatsapp_sends (created_at) where automatic = 'meeting';

-- the job's event_at as CAL-12 wrote it (the composer's own shape); null when it is not of that shape
create or replace function app.whatsapp_meeting_event_at(p_payload jsonb) returns timestamptz
language sql stable
set search_path = ''
as $$
  select case when (p_payload ->> 'event_at') ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9:]{8}Z$'
              then (p_payload ->> 'event_at')::timestamptz end
$$;
revoke all on function app.whatsapp_meeting_event_at(jsonb) from public, anon, authenticated, service_role;

-- one meeting WhatsApp job, judged once (the job row, the meeting row for key share and the meeting's message row, all
-- nowait; a lock conflict raises 55P03 and the caller tries again later)
create or replace function app.whatsapp_meeting_fallback_one(p_job uuid) returns text
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_job app.jobs%rowtype;
  v_send app.whatsapp_sends%rowtype;
  v_row app.meeting_customer_messages%rowtype;
  v_waiting boolean;
  v_refusal text;
  v_event timestamptz;
  v_still boolean;
  v_phone text;
  v_email text;
  v_blocked boolean;
  v_template uuid;
  v_channel text;
  v_contact uuid;
  v_lead uuid;
  v_problem text;
  v_new uuid;
  v_outcome text;
begin
  -- lock order (review): the job row, the meeting row, then the meeting's message row, every one nowait, so the run never
  -- waits on (or deadlocks with) a worker's claim or a person's change or delete of the meeting; a 55P03 is skipped by the
  -- caller and tried again on a later run
  select * into v_job from app.jobs j where j.id = p_job for update nowait;
  if v_job.id is null or v_job.kind <> 'message.send' then
    return 'not_meeting';
  end if;
  -- the send row is read only under the job's lock (charged_at and balance_wait_since are written under it)
  select * into v_send from app.whatsapp_sends s where s.job_id = p_job;
  if v_send.job_id is null or v_send.automatic is distinct from 'meeting' then
    return 'not_meeting';
  end if;
  select * into v_row from app.meeting_customer_messages r
   where r.job_id = p_job and r.organization_id = v_job.organization_id;
  if v_row.meeting_id is null then
    return 'judged';
  end if;
  perform 1 from public.meetings m
   where m.organization_id = v_job.organization_id and m.id = v_row.meeting_id
   for key share nowait;
  select * into v_row from app.meeting_customer_messages r
   where r.meeting_id = v_row.meeting_id and r.kind = v_row.kind and r.starts_at = v_row.starts_at
   for update nowait;
  if v_row.meeting_id is null or v_row.job_id is distinct from p_job or v_row.outcome <> 'queued'
     or v_row.whatsapp_fallback is not null then
    return 'judged';
  end if;
  v_event := app.whatsapp_meeting_event_at(v_job.payload);
  -- review: only the composer's own current wallet wait counts (a cap_wait left from an earlier wait does not)
  v_waiting := v_job.status in ('queued', 'failed') and v_job.cap_wait = 'whatsapp_balance'
               and v_job.last_error = 'waiting:whatsapp_balance' and v_job.lease_id is null;
  v_refusal := app.punch_card_whatsapp_refusal(v_job.status, v_job.last_error, v_job.provider, v_job.provider_error_code);
  if not v_waiting and v_refusal is distinct from 'whatsapp_balance_expired' then
    -- not a wallet wait (sent, running, or another refusal: a consent or block refusal is never bypassed)
    return 'not_due';
  end if;
  if v_waiting and not (v_send.balance_wait_since <= now() - interval '15 minutes'
                        or (v_event is not null and v_job.next_run_at >= v_event)) then
    -- the wallet may be loaded within the first retry
    return 'not_due';
  end if;

  <<judge>>
  begin
    -- a charge was taken on some lease (even one given back later): that lease's message may have reached Meta
    if v_send.charged_at is not null then
      v_outcome := 'maybe_sent';
      exit judge;
    end if;
    if v_event is null or v_event <= now() then
      v_outcome := 'expired';
      exit judge;
    end if;
    -- CAL-12's sender again: the meeting still planned at the same start for the same customer, the business, the key
    -- (the meeting row is already held for key share above)
    select true into v_still
      from public.meetings m
     where m.organization_id = v_job.organization_id and m.id = v_row.meeting_id
       and m.status = 'planned' and not m.is_block and m.starts_at = v_row.starts_at
       and ((v_send.contact_id is not null and m.contact_id = v_send.contact_id)
            or (v_send.lead_id is not null and m.lead_id = v_send.lead_id));
    if not coalesce(v_still, false) or not coalesce(app.org_writable(v_job.organization_id), false)
       or not coalesce(app.org_has_feature(v_job.organization_id, 'meeting_reminders'), false) then
      v_outcome := 'not_needed';
      exit judge;
    end if;
    if v_send.contact_id is not null then
      select nullif(btrim(coalesce(c.phone_e164, '')), ''), nullif(btrim(coalesce(c.email, '')), '') into v_phone, v_email
        from public.contacts c
       where c.organization_id = v_job.organization_id and c.id = v_send.contact_id and c.deleted_at is null;
    else
      select nullif(btrim(coalesce(l.phone_e164, '')), ''), nullif(btrim(coalesce(l.email, '')), '') into v_phone, v_email
        from public.leads l
       where l.organization_id = v_job.organization_id and l.id = v_send.lead_id and l.deleted_at is null;
    end if;
    -- a block of the customer's number on WhatsApp now is never bypassed (cannot check = blocked, fail closed)
    if v_phone is not null then
      v_blocked := app.consent_service_blocked(v_job.organization_id, 'whatsapp', v_phone);
      if v_blocked is distinct from false then
        v_outcome := 'blocked';
        exit judge;
      end if;
    end if;
    -- CAL-12's own SMS and email choice (never WhatsApp)
    select mt.template_id, mt.channel, mt.contact_id, mt.lead_id into v_template, v_channel, v_contact, v_lead
      from app.meeting_customer_template(v_job.organization_id, v_send.contact_id, v_send.lead_id, v_send.notice_kind) mt;
    if v_template is null or v_channel not in ('sms', 'email') or num_nonnulls(v_contact, v_lead) <> 1 then
      v_outcome := 'no_channel';
      exit judge;
    end if;
    -- the chosen channel's address must not be service-blocked (cannot check = blocked)
    v_blocked := app.consent_service_blocked(v_job.organization_id, v_channel,
                                             case when v_channel = 'email' then v_email else v_phone end);
    if v_blocked is distinct from false then
      v_outcome := 'blocked';
      exit judge;
    end if;
    v_problem := app.message_template_sendable(v_job.organization_id, v_template);
    if v_problem is not null then
      perform app.message_send_refused(v_job.organization_id, v_template, v_problem);
      v_outcome := 'template_problem';
      exit judge;
    end if;
    if v_waiting then
      update app.jobs j set status = 'refused', lease_id = null, locked_until = null, finished_at = now(),
                            last_error = 'refused:whatsapp_fallback'
       where j.id = p_job;
      insert into app.job_cancel_counts (organization_id, reason, pending)
      values (v_job.organization_id, 'whatsapp_fallback', 1)
      on conflict (organization_id, reason) do update set pending = app.job_cancel_counts.pending + excluded.pending;
    end if;
    -- CAL-12's SMS and email job (app.meeting_customer_queue's shape), with the first job's event_at
    v_new := app.enqueue_job(
      v_job.organization_id, 'message.send',
      jsonb_build_object('channel', v_channel, 'message_type', 'meeting_reminder', 'template_id', v_template,
                         'meeting_id', v_row.meeting_id, 'event_at', v_job.payload ->> 'event_at')
      || case when v_contact is not null then jsonb_build_object('contact_id', v_contact)
              else jsonb_build_object('lead_id', v_lead) end);
    v_outcome := 'fell_back';
  end judge;

  update app.meeting_customer_messages r
     set whatsapp_fallback = v_outcome, whatsapp_fallback_at = now(), job_id = coalesce(v_new, r.job_id)
   where r.meeting_id = v_row.meeting_id and r.kind = v_row.kind and r.starts_at = v_row.starts_at;
  return v_outcome;
end;
$$;
revoke all on function app.whatsapp_meeting_fallback_one(uuid) from public, anon, authenticated, service_role;

create or replace function app.run_whatsapp_meeting_fallbacks(p_orgs uuid[] default null, p_limit integer default 200)
returns integer
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_job uuid;
  v_n integer := 0;
  v_state text;
begin
  for v_job in
    select j.id
      from app.whatsapp_sends s
      join app.jobs j on j.id = s.job_id
      join app.meeting_customer_messages r on r.job_id = j.id and r.organization_id = j.organization_id
     where s.automatic = 'meeting'
       and s.created_at > now() - interval '2 days'
       and r.outcome = 'queued' and r.whatsapp_fallback is null
       and (p_orgs is null or j.organization_id = any (p_orgs))
       and ((j.status in ('queued', 'failed') and j.cap_wait = 'whatsapp_balance'
             and j.last_error = 'waiting:whatsapp_balance' and j.lease_id is null
             and (s.balance_wait_since <= now() - interval '15 minutes'
                  or j.next_run_at >= app.whatsapp_meeting_event_at(j.payload)))
            or (j.status in ('refused', 'dead')
                and app.punch_card_whatsapp_refusal(j.status, j.last_error, j.provider, j.provider_error_code)
                    = 'whatsapp_balance_expired'))
     order by s.created_at, j.id
     limit least(greatest(coalesce(p_limit, 200), 1), 1000)
  loop
    begin
      perform app.whatsapp_meeting_fallback_one(v_job);
      v_n := v_n + 1;
    exception when others then
      get stacked diagnostics v_state = returned_sqlstate;
      -- a lock conflict rolls back the block and is tried on a later run
      if v_state in ('40P01', '40001', '55P03') then
        continue;
      end if;
      raise warning 'meeting WhatsApp fallback failed for job %: %', v_job, v_state;
      begin
        update app.meeting_customer_messages r set whatsapp_fallback = 'failed', whatsapp_fallback_at = now()
         where r.job_id = v_job and r.whatsapp_fallback is null;
      exception when others then
        null;
      end;
    end;
  end loop;
  return v_n;
end;
$$;
revoke all on function app.run_whatsapp_meeting_fallbacks(uuid[], integer) from public, anon, authenticated, service_role;

-- the cron's run: the fallbacks first (so a message the wallet held goes out on this run), then the reminders (unchanged)
create or replace function app.run_meeting_customer_upkeep() returns void
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_state text;
begin
  begin
    perform app.run_whatsapp_meeting_fallbacks(null, 200);
  exception when others then
    get stacked diagnostics v_state = returned_sqlstate;
    raise warning 'crm-meeting-customer-reminders: WhatsApp fallbacks failed (%)', v_state;
  end;
  begin
    perform app.send_meeting_customer_reminders();
  exception when others then
    get stacked diagnostics v_state = returned_sqlstate;
    raise warning 'crm-meeting-customer-reminders: reminders failed (%)', v_state;
  end;
end;
$$;
revoke all on function app.run_meeting_customer_upkeep() from public, anon, authenticated, service_role;

do $$
begin
  if exists (select 1 from pg_extension where extname = 'pg_cron') then
    -- same minutes as 021431 (RVW-152's spread); the command now runs the upkeep
    perform cron.schedule('crm-meeting-customer-reminders', '1,6,11,16,21,26,31,36,41,46,51,56 * * * *', 'select app.run_meeting_customer_upkeep();');
  end if;
end;
$$;
