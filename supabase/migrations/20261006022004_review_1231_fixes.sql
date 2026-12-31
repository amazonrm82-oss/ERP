-- =============================================================================
-- Weekly review of 31 December 2026: RVW-268, RVW-269, RVW-270, RVW-271
-- =============================================================================
-- * RVW-270: app.ticket_survey_low_score_notice (021957's body) treats a ticket in the recycle bin as gone (no notice).
-- * RVW-269: app.whatsapp_meeting_fallback_one (021967's body) that ends `no_channel` asks app.english_template_tell with CAL-12's
--   own arguments (app.meeting_customer_messages_english): an English customer with no English SMS or email template of the
--   kind makes the active owners and admins get the `english_missing:<kind>` notice once a business, kind and day.
-- * RVW-271 (b): app.conversation_fold_repair (021981's body) fills an empty assignee from the snapshot unless a PERSON changed
--   the target's assignee since the snapshot was kept, read from the person-only audit entries of the conversation
--   (conversation_states_audit), never from updated_at, which every server touch moves. Safe side: an entry that is not
--   plainly a status change counts as an assignee change.
-- * RVW-271 (a): app.merge_held_message_notices (021981's body) uses 021598's "the record was merged" wording only for a job
--   refused because of the merge, else the neutral "ההודעה לא נשלחה" / "N הודעות לא נשלחו", "אפשר לבדוק ולשלוח שוב מהרשומה.".
-- * RVW-268: retention for three schema-app tables that grew without a delete, RVW-259's pattern: a wrapper per table called
--   from app.run_old_rows_purge (pg_cron crm-old-rows-purge, 03:33 UTC; 021975's body plus three blocks), which calls the
--   hand-pasted delete of _review_1231_purge_paste.sql once it exists (a no-op until then): rows that ENDED more than 13 months
--   ago (app.whatsapp_media_paths: rechecked; app.merge_held_messages: ended, so its job id is already cleared;
--   app.conversation_fold_retries: done). A partial index per table on that end time.
-- No statement starts with drop; nothing is deleted; no escaped code points. Every statement is safe to run twice.

create index if not exists whatsapp_media_paths_rechecked_idx on app.whatsapp_media_paths (rechecked_at) where rechecked_at is not null;
create index if not exists merge_held_messages_ended_idx on app.merge_held_messages (ended_at) where ended_at is not null;
create index if not exists conversation_fold_retries_done_idx on app.conversation_fold_retries (done_at) where done_at is not null;

-- RVW-270, RVW-269, RVW-271 (b): the three bodies with their one change each
create or replace function app.ticket_survey_low_score_notice(p_org uuid, p_ticket uuid, p_score integer) returns integer
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_ticket public.tickets;
  v_owner_ok boolean := false;
  v_count integer := 0;
begin
  if p_score is null or p_score > 2 then
    return 0;
  end if;
  -- RVW-270: a ticket in the recycle bin is a ticket that is gone (its link does not open)
  select * into v_ticket from public.tickets t where t.organization_id = p_org and t.id = p_ticket and t.deleted_at is null;
  if v_ticket.id is null then
    return 0;
  end if;
  if v_ticket.owner_id is not null
     and exists (select 1 from public.memberships m
                  where m.organization_id = p_org and m.user_id = v_ticket.owner_id and m.status = 'active' and m.role <> 'viewer')
     and coalesce(app.user_can_read_record(p_org, v_ticket.owner_id, v_ticket.owner_id, v_ticket.team_id), false) then
    v_owner_ok := true;
  end if;
  insert into public.notifications (organization_id, user_id, type, title, body, entity_type, entity_id)
  select p_org, u.user_id, 'system', 'סקר שביעות רצון: התקבל ציון נמוך',
         'פנייה #' || v_ticket.number || ': ציון ' || p_score || ' מתוך 5.', 'ticket', p_ticket
    from (select v_ticket.owner_id as user_id where v_owner_ok
          union
          select m.user_id from public.memberships m
           where not v_owner_ok and m.organization_id = p_org and m.status = 'active' and m.role in ('owner', 'admin')) u;
  get diagnostics v_count = row_count;
  return v_count;
end;
$$;
revoke all on function app.ticket_survey_low_score_notice(uuid, uuid, integer) from public, anon, authenticated, service_role;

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
      -- RVW-269: a customer who prefers English and has no English SMS or email template of the kind: the owners are told,
      -- as CAL-12's own path tells them (app.meeting_customer_messages_english); its own exception block, lock errors raised
      perform app.english_template_tell(v_job.organization_id, array[v_send.notice_kind], v_send.notice_kind,
                                        array['sms', 'email'], app.sms_channel_open(v_job.organization_id),
                                        v_send.contact_id, v_send.lead_id, null, true);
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

create or replace function app.conversation_fold_repair(p_id uuid) returns text
language plpgsql security definer
set search_path = ''
as $$
declare
  v_row app.conversation_fold_retries;
  v_lead uuid;
  v_contact uuid;
  v_converted uuid;
  v_assignee uuid;
begin
  select * into v_row from app.conversation_fold_retries r where r.id = p_id and r.done_at is null for update skip locked;
  if not found then
    return 'busy';
  end if;
  v_lead := v_row.to_lead_id;
  v_contact := v_row.to_contact_id;
  if v_lead is not null then
    -- RVW-205: a kept lead converted since hands its conversation to its contact
    select l.converted_contact_id into v_converted
      from public.leads l
     where l.organization_id = v_row.organization_id and l.id = v_lead and l.converted_at is not null;
    if v_converted is not null then
      v_lead := null;
      v_contact := v_converted;
    end if;
  end if;
  if (v_lead is not null and not exists (select 1 from public.leads l where l.organization_id = v_row.organization_id and l.id = v_lead))
     or (v_contact is not null and not exists (select 1 from public.contacts c where c.organization_id = v_row.organization_id and c.id = v_contact)) then
    update app.conversation_fold_retries r set done_at = now(), outcome = 'target_gone' where r.id = p_id;
    return 'target_gone';
  end if;
  perform app.conversation_lock(coalesce(v_lead, v_contact));
  v_assignee := case when v_row.assigned_to is not null
                      and app.conversation_assignee_ok(v_row.organization_id, v_lead, v_contact, v_row.assigned_to)
                     then v_row.assigned_to end;
  if v_lead is not null then
    insert into public.conversation_states as s (organization_id, lead_id, assigned_to, status, status_changed_at,
                                                 last_message_at, last_direction, last_inbound_at, channels)
    values (v_row.organization_id, v_lead, v_assignee, v_row.status, v_row.status_changed_at,
            v_row.last_message_at, v_row.last_direction, v_row.last_inbound_at, v_row.channels)
    on conflict (organization_id, lead_id) do update
      set last_direction = case when v_row.last_message_at > s.last_message_at then v_row.last_direction else s.last_direction end,
          last_message_at = greatest(s.last_message_at, v_row.last_message_at),
          last_inbound_at = greatest(s.last_inbound_at, v_row.last_inbound_at),
          channels = array(select distinct c from unnest(s.channels || v_row.channels) c order by c),
          -- a person's change of the target since the snapshot (e.g. clearing the assignee) stands
          -- RVW-271 (b): judged by the person's own changes of this conversation since the snapshot (the audit trigger
          -- conversation_states_audit writes one only for a person's change of the assignee or the status), never by
          -- updated_at, which every server touch moves; an entry that is not plainly a status change counts as an assignee one
          assigned_to = case when s.updated_by is null
                               or not exists (select 1 from public.audit_log al
                                               where al.organization_id = s.organization_id
                                                 and al.entity_type = 'conversation_states' and al.entity_id = s.id
                                                 and al.created_at >= v_row.created_at
                                                 and (al.changes ? 'assigned_to' or not (al.changes ? 'status')))
                             then coalesce(s.assigned_to, v_assignee) else s.assigned_to end;
  else
    insert into public.conversation_states as s (organization_id, contact_id, assigned_to, status, status_changed_at,
                                                 last_message_at, last_direction, last_inbound_at, channels)
    values (v_row.organization_id, v_contact, v_assignee, v_row.status, v_row.status_changed_at,
            v_row.last_message_at, v_row.last_direction, v_row.last_inbound_at, v_row.channels)
    on conflict (organization_id, contact_id) do update
      set last_direction = case when v_row.last_message_at > s.last_message_at then v_row.last_direction else s.last_direction end,
          last_message_at = greatest(s.last_message_at, v_row.last_message_at),
          last_inbound_at = greatest(s.last_inbound_at, v_row.last_inbound_at),
          channels = array(select distinct c from unnest(s.channels || v_row.channels) c order by c),
          -- a person's change of the target since the snapshot (e.g. clearing the assignee) stands
          -- RVW-271 (b): judged by the person's own changes of this conversation since the snapshot (the audit trigger
          -- conversation_states_audit writes one only for a person's change of the assignee or the status), never by
          -- updated_at, which every server touch moves; an entry that is not plainly a status change counts as an assignee one
          assigned_to = case when s.updated_by is null
                               or not exists (select 1 from public.audit_log al
                                               where al.organization_id = s.organization_id
                                                 and al.entity_type = 'conversation_states' and al.entity_id = s.id
                                                 and al.created_at >= v_row.created_at
                                                 and (al.changes ? 'assigned_to' or not (al.changes ? 'status')))
                             then coalesce(s.assigned_to, v_assignee) else s.assigned_to end;
  end if;
  update app.conversation_fold_retries r set done_at = now(), outcome = 'folded', tries = r.tries + 1 where r.id = p_id;
  return 'folded';
end;
$$;
revoke all on function app.conversation_fold_repair(uuid) from public, anon, authenticated, service_role;

-- the noted jobs that ended: one notice per person, kept record and wording a run (no grants). 021981's body, but (RVW-271 (a))
-- 021598's "the record was merged" wording only for a job refused because of the merge (the duplicate it named is gone: the
-- send check's or a composer's `record_gone`, `no_customer`, `customer_changed`, or 021598's own `merged`); a
-- job refused for any other reason (consent, a pause, a cap, the sender gone) gets the neutral "ההודעה לא נשלחה"
create or replace function app.merge_held_message_notices(p_limit integer default 500) returns integer
language plpgsql security definer
set search_path = ''
as $$
declare
  v_ids uuid[];
  v_merged uuid[];
  v_notified integer := 0;
begin
  with picked as (
    select h.id, h.job_id from app.merge_held_messages h
      left join app.jobs j on j.id = h.job_id
     where h.ended_at is null
       and (j.id is null or j.status in ('done', 'refused', 'dead'))
     order by h.created_at, h.id
     limit greatest(p_limit, 0)
     for update of h skip locked
  ), judged as (
    select p.id,
           case when j.id is null then 'gone'
                when j.status = 'done' then 'sent'
                when j.status = 'refused' then 'notified'
                when j.status = 'dead' and j.provider is null then 'notified'
                when j.status = 'dead' then 'unknown'
           end as outcome,
           -- the refusal code: the send check's `refused:<code>`, else a composer's code on a dead job that reached no provider
           coalesce(substring(j.last_error from '^refused[: ]([a-z_]+)'),
                    case when j.status = 'dead' then j.provider_error_code end)
             in ('record_gone', 'no_customer', 'customer_changed', 'merged') as by_merge
      from picked p left join app.jobs j on j.id = p.job_id
  ), ended as (
    update app.merge_held_messages h set ended_at = now(), outcome = judged.outcome, job_id = null
      from judged
     where h.id = judged.id and judged.outcome is not null
    returning h.id, h.outcome, coalesce(judged.by_merge, false) as by_merge
  )
  select coalesce(array_agg(e.id) filter (where e.outcome = 'notified'), '{}'),
         coalesce(array_agg(e.id) filter (where e.outcome = 'notified' and e.by_merge), '{}')
    into v_ids, v_merged from ended e;

  if cardinality(v_ids) = 0 then
    return 0;
  end if;
  with held as (
    select h.organization_id, h.lead_id, h.contact_id, h.sender_id, h.id = any (v_merged) as by_merge,
           exists (select 1 from public.memberships m
                    where m.organization_id = h.organization_id and m.user_id = h.sender_id and m.status = 'active') as active
      from app.merge_held_messages h
     where h.id = any (v_ids)
  ), recipients as (
    select h.organization_id, h.lead_id, h.contact_id, h.by_merge, h.sender_id as r from held h where h.active
    union all
    select h.organization_id, h.lead_id, h.contact_id, h.by_merge, m.user_id from held h
      join public.memberships m on m.organization_id = h.organization_id and m.status = 'active' and m.role in ('owner', 'admin')
     where not h.active
  ), inserted as (
    insert into public.notifications (organization_id, user_id, type, title, body, entity_type, entity_id)
    select r.organization_id, r.r, 'system',
           case when r.by_merge then
                  case when count(*) = 1 then 'ההודעה לא נשלחה: הרשומה מוזגה'
                       else count(*)::text || ' הודעות לא נשלחו: הרשומה מוזגה' end
                else
                  case when count(*) = 1 then 'ההודעה לא נשלחה'
                       else count(*)::text || ' הודעות לא נשלחו' end
           end,
           case when r.by_merge then 'אפשר לשלוח שוב מהרשומה שנשארת.' else 'אפשר לבדוק ולשלוח שוב מהרשומה.' end,
           case when r.lead_id is not null then 'lead' else 'contact' end,
           coalesce(r.lead_id, r.contact_id)
      from recipients r
     group by r.organization_id, r.r, r.lead_id, r.contact_id, r.by_merge
    returning 1
  )
  select count(*) into v_notified from inserted;
  return v_notified;
end;
$$;
revoke all on function app.merge_held_message_notices(integer) from public, anon, authenticated, service_role;

create or replace function app.run_whatsapp_media_paths_purge() returns integer
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_n integer := 0;
begin
  if to_regprocedure('app.whatsapp_media_paths_purge_rows(integer)') is null then
    return 0;
  end if;
  execute 'select app.whatsapp_media_paths_purge_rows($1)' into v_n using 20000;
  return coalesce(v_n, 0);
end;
$$;
revoke all on function app.run_whatsapp_media_paths_purge() from public, anon, authenticated, service_role;

create or replace function app.run_merge_held_messages_purge() returns integer
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_n integer := 0;
begin
  if to_regprocedure('app.merge_held_messages_purge_rows(integer)') is null then
    return 0;
  end if;
  execute 'select app.merge_held_messages_purge_rows($1)' into v_n using 20000;
  return coalesce(v_n, 0);
end;
$$;
revoke all on function app.run_merge_held_messages_purge() from public, anon, authenticated, service_role;

create or replace function app.run_conversation_fold_retries_purge() returns integer
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_n integer := 0;
begin
  if to_regprocedure('app.conversation_fold_retries_purge_rows(integer)') is null then
    return 0;
  end if;
  execute 'select app.conversation_fold_retries_purge_rows($1)' into v_n using 20000;
  return coalesce(v_n, 0);
end;
$$;
revoke all on function app.run_conversation_fold_retries_purge() from public, anon, authenticated, service_role;

-- 021975's body plus the three blocks (RVW-268)
create or replace function app.run_old_rows_purge() returns integer
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_n integer := 0;
begin
  begin
    v_n := v_n + app.run_recurring_charge_webhook_events_purge();
  exception when others then
    raise warning 'old rows purge of recurring_charge_webhook_events failed: %', sqlstate;
  end;
  begin
    v_n := v_n + app.run_recurring_billing_notices_purge();
  exception when others then
    raise warning 'old rows purge of recurring_billing_notices failed: %', sqlstate;
  end;
  begin
    v_n := v_n + app.run_automation_webhook_cap_notices_purge();
  exception when others then
    raise warning 'old rows purge of automation_webhook_cap_notices failed: %', sqlstate;
  end;
  begin
    v_n := v_n + app.run_email_reply_forwards_purge();
  exception when others then
    raise warning 'old rows purge of email_reply_forwards failed: %', sqlstate;
  end;
  begin
    v_n := v_n + app.run_email_reply_forward_days_purge();
  exception when others then
    raise warning 'old rows purge of email_reply_forward_days failed: %', sqlstate;
  end;
  begin
    v_n := v_n + app.run_recurring_charge_setups_purge();
  exception when others then
    raise warning 'old rows purge of recurring_charge_setups failed: %', sqlstate;
  end;
  begin
    v_n := v_n + app.run_automation_waits_purge();
  exception when others then
    raise warning 'old rows purge of automation_waits failed: %', sqlstate;
  end;
  -- the refund requests before the jobs, so a job a removed request named can go the same night
  begin
    v_n := v_n + app.run_payment_link_refund_requests_purge();
  exception when others then
    raise warning 'old rows purge of payment_link_refund_requests failed: %', sqlstate;
  end;
  begin
    v_n := v_n + app.run_payment_webhook_events_purge();
  exception when others then
    raise warning 'old rows purge of payment_webhook_events failed: %', sqlstate;
  end;
  begin
    v_n := v_n + app.run_billing_webhook_events_purge();
  exception when others then
    raise warning 'old rows purge of billing_webhook_events failed: %', sqlstate;
  end;
  -- RVW-259: the auto replies before the jobs, so a job a removed reply named can go the same night
  begin
    v_n := v_n + app.run_whatsapp_auto_replies_purge();
  exception when others then
    raise warning 'old rows purge of whatsapp_auto_replies failed: %', sqlstate;
  end;
  begin
    v_n := v_n + app.run_jobs_purge();
  exception when others then
    raise warning 'old rows purge of jobs failed: %', sqlstate;
  end;
  begin
    v_n := v_n + app.run_privacy_request_notice_days_purge();
  exception when others then
    raise warning 'old rows purge of privacy_request_notice_days failed: %', sqlstate;
  end;
  begin
    v_n := v_n + app.run_accountant_access_purge();
  exception when others then
    raise warning 'old rows purge of accountant_access failed: %', sqlstate;
  end;
  -- RVW-252 (021726): three more schema-app tables
  begin
    v_n := v_n + app.run_nps_reminder_months_purge();
  exception when others then
    raise warning 'old rows purge of nps_reminder_months failed: %', sqlstate;
  end;
  begin
    v_n := v_n + app.run_ticket_escalation_failures_purge();
  exception when others then
    raise warning 'old rows purge of ticket_escalation_failures failed: %', sqlstate;
  end;
  begin
    v_n := v_n + app.run_platform_sending_holds_purge();
  exception when others then
    raise warning 'old rows purge of platform_sending_holds failed: %', sqlstate;
  end;
  -- RVW-259 (review_1229_retention): three more schema-app tables
  begin
    v_n := v_n + app.run_agency_reports_purge();
  exception when others then
    raise warning 'old rows purge of agency_reports failed: %', sqlstate;
  end;
  begin
    v_n := v_n + app.run_nps_requests_purge();
  exception when others then
    raise warning 'old rows purge of nps_requests failed: %', sqlstate;
  end;
  -- RVW-268 (review_1231_fixes): three more schema-app tables
  begin
    v_n := v_n + app.run_whatsapp_media_paths_purge();
  exception when others then
    raise warning 'old rows purge of whatsapp_media_paths failed: %', sqlstate;
  end;
  begin
    v_n := v_n + app.run_merge_held_messages_purge();
  exception when others then
    raise warning 'old rows purge of merge_held_messages failed: %', sqlstate;
  end;
  begin
    v_n := v_n + app.run_conversation_fold_retries_purge();
  exception when others then
    raise warning 'old rows purge of conversation_fold_retries failed: %', sqlstate;
  end;
  return v_n;
end;
$$;
revoke all on function app.run_old_rows_purge() from public, anon, authenticated, service_role;
