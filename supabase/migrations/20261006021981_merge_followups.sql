-- =============================================================================
-- MSG-07 follow-ups (BACKLOG wave 4 round, item 11): what a merge racing the message path used to lose quietly
-- =============================================================================
-- (1) A conversion or a merge folds the source record's conversation state into the surviving record's through
--     app.conversation_fold_quietly (021495), which swallows any error so a conversion or a merge never fails because of the
--     inbox. The accepted loss (CLAUDE.md, MSG-07): a merge racing a multi-message WhatsApp post can, as the deadlock victim
--     (40P01), or on a lock timeout (55P03), skip the fold, and the duplicate's row then goes with the duplicate's cascade,
--     so the kept record never gets the duplicate's assignee, status or channels. Now the failed fold keeps a SNAPSHOT of
--     the source state (read without a lock, so it cannot deadlock again) in app.conversation_fold_retries, and the sweep
--     applies it later with the fold's own rules (insert on conflict: the target keeps its own status and assignee when it
--     has a row; the assignee is carried only while app.conversation_assignee_ok still allows them on the target; times are
--     the greater; channels the union). The assignee fills an empty one only while no person changed the target's
--     conversation since the snapshot was kept (updated_by null, or updated_at not after it), so a person's later clearing
--     stands. A kept lead converted meanwhile hands it to its contact (RVW-205's rule); a target that no longer exists ends
--     the row `target_gone`. A repair that fails is tried again on the next runs and given up after 24 counted tries; a lock
--     conflict (40P01/40001/55P03) only skips the row for that run and counts no try. Accepted: a later merge of the target
--     record itself drops a snapshot still waiting for it (the row cascades with the target), as the old fold would have lost
--     it. The snapshot holds ids, codes and times only.
-- (2) A merge cancels the duplicate's waiting customer messages and tells their senders (021598), but a job a worker holds at
--     that moment (skipped, `for update skip locked`), or a running job whose address differs, is left as is: its payload
--     still names the duplicate, so its composer refuses it later and nobody was told. Now a second BEFORE INSERT trigger on
--     the `merged` entry (named to fire after 021598's) notes each such job of a person's send in app.merge_held_messages
--     (job id until the note ends, the kept record, the sender; never an automation's or a button press's, never a server chooser's: 021598's
--     rule). The sweep watches each noted job: once it ended refused, or dead without reaching a provider, the sender gets
--     021598's notice once ("ההודעה לא נשלחה: הרשומה מוזגה" / "N הודעות לא נשלחו: הרשומה מוזגה", "אפשר לשלוח שוב מהרשומה
--     שנשארת.", linking to the kept record), or the active owners and admins when the sender is no longer an active member;
--     a job that ended done (sent before the merge took effect) or dead after reaching a provider tells nobody (it may have
--     gone out); a job no longer in the queue tells nobody. No composer and no app.jobs trigger is redefined (tests 284, 352,
--     367, 479 pins unchanged); app.merge_waiting_messages is unchanged (test 514).
-- pg_cron crm-merge-followups (every 10 minutes from :06) runs app.run_merge_followups: each part in its own exception block,
-- rows taken `for update skip locked`, 200 retries and 500 ended noted jobs a run (only notes whose job ended, or left the
-- queue, are read, so a job queued for long never holds back newer ones).
-- Follow-up: done rows of both new tables are kept and marked; their removal waits for a hand-pasted purge (they hold ids,
-- codes and times only and cascade with the business and the target record). No statement starts with drop; no row is
-- removed. Safe to run twice.
-- =============================================================================

-- ----------------------------------------------------------------------------
-- (1) A failed fold is kept and repaired later
-- ----------------------------------------------------------------------------
create table if not exists app.conversation_fold_retries (
  id                uuid primary key default gen_random_uuid(),
  organization_id   uuid not null references public.organizations (id) on delete cascade,
  to_lead_id        uuid,
  to_contact_id     uuid,
  assigned_to       uuid,
  status            text not null,
  status_changed_at timestamptz,
  last_message_at   timestamptz not null,
  last_direction    text not null,
  last_inbound_at   timestamptz,
  channels          text[] not null default '{}',
  fold_sqlstate     text,
  tries             integer not null default 0,
  created_at        timestamptz not null default now(),
  done_at           timestamptz,
  outcome           text,
  constraint conversation_fold_retries_one_target check (num_nonnulls(to_lead_id, to_contact_id) = 1),
  constraint conversation_fold_retries_outcome check (outcome is null or outcome in ('folded', 'gave_up', 'target_gone')),
  constraint conversation_fold_retries_lead_fk foreign key (organization_id, to_lead_id)
    references public.leads (organization_id, id) on delete cascade,
  constraint conversation_fold_retries_contact_fk foreign key (organization_id, to_contact_id)
    references public.contacts (organization_id, id) on delete cascade
);
create index if not exists conversation_fold_retries_lead_idx on app.conversation_fold_retries (organization_id, to_lead_id);
create index if not exists conversation_fold_retries_contact_idx on app.conversation_fold_retries (organization_id, to_contact_id);
create index if not exists conversation_fold_retries_open_idx on app.conversation_fold_retries (created_at) where done_at is null;
alter table app.conversation_fold_retries enable row level security;
revoke all on app.conversation_fold_retries from public, anon, authenticated, service_role;

-- 021495's body, plus the snapshot when the fold fails
create or replace function app.conversation_fold_quietly(p_org uuid, p_from_lead uuid, p_from_contact uuid,
                                                         p_to_lead uuid, p_to_contact uuid) returns void
language plpgsql security definer
set search_path = ''
as $$
declare
  v_state text;
  v_from public.conversation_states;
begin
  begin
    perform app.conversation_fold(p_org, p_from_lead, p_from_contact, p_to_lead, p_to_contact);
  exception
    when others then
      v_state := sqlstate;
      raise warning 'conversation state not folded into % (%)', coalesce(p_to_lead, p_to_contact), v_state;
      -- BACKLOG wave 4 round, item 11: keep what the source held, so the sweep can fold it later (the source row may be
      -- gone by then: a merged duplicate's cascades with it)
      begin
        if coalesce(p_from_lead, p_from_contact) is not null and coalesce(p_to_lead, p_to_contact) is not null
           and coalesce(p_from_lead, p_from_contact) <> coalesce(p_to_lead, p_to_contact) then
          select * into v_from from public.conversation_states s
           where s.organization_id = p_org
             and ((p_from_lead is not null and s.lead_id = p_from_lead) or (p_from_contact is not null and s.contact_id = p_from_contact));
          if found then
            insert into app.conversation_fold_retries (organization_id, to_lead_id, to_contact_id, assigned_to, status,
                                                       status_changed_at, last_message_at, last_direction, last_inbound_at,
                                                       channels, fold_sqlstate)
            values (p_org, p_to_lead, p_to_contact, v_from.assigned_to, v_from.status, v_from.status_changed_at,
                    v_from.last_message_at, v_from.last_direction, v_from.last_inbound_at, v_from.channels, v_state);
          end if;
        end if;
      exception
        when others then
          raise warning 'conversation fold of % not kept for a retry (%)', coalesce(p_to_lead, p_to_contact), sqlstate;
      end;
  end;
end;
$$;
revoke all on function app.conversation_fold_quietly(uuid, uuid, uuid, uuid, uuid) from public, anon, authenticated, service_role;

-- one kept fold applied: the fold's own upsert, from the snapshot (no grants)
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
          assigned_to = case when s.updated_by is null or s.updated_at <= v_row.created_at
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
          assigned_to = case when s.updated_by is null or s.updated_at <= v_row.created_at
                             then coalesce(s.assigned_to, v_assignee) else s.assigned_to end;
  end if;
  update app.conversation_fold_retries r set done_at = now(), outcome = 'folded', tries = r.tries + 1 where r.id = p_id;
  return 'folded';
end;
$$;
revoke all on function app.conversation_fold_repair(uuid) from public, anon, authenticated, service_role;

-- the open kept folds, oldest first, each in its own block (no grants)
create or replace function app.conversation_fold_repairs(p_limit integer default 200) returns integer
language plpgsql security definer
set search_path = ''
as $$
declare
  v_id uuid;
  v_done integer := 0;
begin
  for v_id in
    select r.id from app.conversation_fold_retries r where r.done_at is null order by r.created_at, r.id limit greatest(p_limit, 0)
  loop
    begin
      if app.conversation_fold_repair(v_id) = 'folded' then
        v_done := v_done + 1;
      end if;
    exception
      when lock_not_available or deadlock_detected or serialization_failure then
        -- a lock conflict: skipped for this run, no try counted
        raise warning 'conversation fold repair % skipped for this run (%)', v_id, sqlstate;
      when others then
        update app.conversation_fold_retries r
           set tries = r.tries + 1,
               done_at = case when r.tries + 1 >= 24 then now() end,
               outcome = case when r.tries + 1 >= 24 then 'gave_up' end
         where r.id = v_id;
        raise warning 'conversation fold repair % failed (%)', v_id, sqlstate;
    end;
  end loop;
  return v_done;
end;
$$;
revoke all on function app.conversation_fold_repairs(integer) from public, anon, authenticated, service_role;

-- ----------------------------------------------------------------------------
-- (2) A person's message a worker held during the merge: the sender is told once it ends unsent
-- ----------------------------------------------------------------------------
create table if not exists app.merge_held_messages (
  id              uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations (id) on delete cascade,
  job_id          uuid,
  merge_entry_id  uuid,
  lead_id         uuid,
  contact_id      uuid,
  sender_id       uuid not null,
  created_at      timestamptz not null default now(),
  ended_at        timestamptz,
  outcome         text,
  constraint merge_held_messages_job_unique unique (job_id),
  constraint merge_held_messages_open_job check (ended_at is not null or job_id is not null),
  constraint merge_held_messages_one_target check (num_nonnulls(lead_id, contact_id) = 1),
  constraint merge_held_messages_outcome check (outcome is null or outcome in ('notified', 'sent', 'unknown', 'gone')),
  constraint merge_held_messages_lead_fk foreign key (organization_id, lead_id)
    references public.leads (organization_id, id) on delete cascade,
  constraint merge_held_messages_contact_fk foreign key (organization_id, contact_id)
    references public.contacts (organization_id, id) on delete cascade
);
create index if not exists merge_held_messages_lead_idx on app.merge_held_messages (organization_id, lead_id);
create index if not exists merge_held_messages_contact_idx on app.merge_held_messages (organization_id, contact_id);
create index if not exists merge_held_messages_open_idx on app.merge_held_messages (created_at) where ended_at is null;
alter table app.merge_held_messages enable row level security;
revoke all on app.merge_held_messages from public, anon, authenticated, service_role;

-- BEFORE INSERT on the `merged` entry, after app.merge_waiting_messages (021598): the duplicate's message jobs it left as
-- they were (held by a worker, or running to another address), when a person sent them. Never fails the merge.
create or replace function app.merge_held_messages_note() returns trigger
language plpgsql security definer
set search_path = ''
as $$
declare
  v_merged    uuid;
  v_is_lead   boolean;
  v_to_lead   uuid;
  v_to_contact uuid;
  v_row       record;
  v_sender    uuid;
begin
  if coalesce(new.metadata ->> 'merged_id', '') !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then
    return new;
  end if;
  v_merged := (new.metadata ->> 'merged_id')::uuid;
  begin
    if new.lead_id is not null then
      if v_merged = new.lead_id then
        return new;
      end if;
      v_is_lead := true;
      -- 021598's target: a converted kept lead's contact, else the kept lead
      select l.converted_contact_id into v_to_contact
        from public.leads l
       where l.organization_id = new.organization_id and l.id = new.lead_id and l.converted_at is not null;
      if v_to_contact is null then
        v_to_lead := new.lead_id;
      end if;
    elsif new.contact_id is not null then
      if v_merged = new.contact_id then
        return new;
      end if;
      v_is_lead := false;
      v_to_contact := new.contact_id;
    else
      return new;
    end if;

    for v_row in
      select j.id, j.payload from app.jobs j
       where j.organization_id = new.organization_id and j.kind = 'message.send' and j.status in ('queued', 'failed', 'running')
         and v_is_lead and (j.payload ->> 'lead_id') = v_merged::text
      union all
      select j.id, j.payload from app.jobs j
       where j.organization_id = new.organization_id and j.kind = 'message.send' and j.status in ('queued', 'failed', 'running')
         and not v_is_lead and (j.payload ->> 'contact_id') = v_merged::text
       order by 1
    loop
      -- 021598's rule: an automation's (or a button press's) message and a server chooser's tell nobody
      if (v_row.payload ? 'automation_id') or (v_row.payload ? 'pressed_by_user_id') then
        continue;
      end if;
      v_sender := case when (coalesce(v_row.payload ->> 'sent_by_user_id', v_row.payload ->> 'reply_to_user_id'))
                            ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
                       then (coalesce(v_row.payload ->> 'sent_by_user_id', v_row.payload ->> 'reply_to_user_id'))::uuid end;
      if v_sender is null then
        select s.sent_by into v_sender from app.whatsapp_sends s
         where s.job_id = v_row.id and s.organization_id = new.organization_id and s.automatic is null;
      end if;
      if v_sender is null then
        continue;
      end if;
      insert into app.merge_held_messages (organization_id, job_id, merge_entry_id, lead_id, contact_id, sender_id)
      values (new.organization_id, v_row.id, new.id, v_to_lead, v_to_contact, v_sender)
      on conflict (job_id) do nothing;
    end loop;
  exception
    when others then
      if sqlstate in ('40P01', '40001', '55P03') then
        raise;
      end if;
      raise warning 'merge_held_messages: the held messages of business % were not noted (%)', new.organization_id, sqlstate;
  end;
  return new;
end;
$$;
revoke all on function app.merge_held_messages_note() from public, anon, authenticated, service_role;

create or replace trigger activities_zzzzz_merge_held_messages before insert on public.activities
  for each row
  when (new.type = 'system' and (new.lead_id is not null or new.contact_id is not null) and new.metadata ? 'merged_id')
  execute function app.merge_held_messages_note();

-- the jobs purge knows the noted jobs: app.job_reference_columns() (021951's body plus one row); an ended note lets its job go
-- (job_id is cleared when the note ends, so the purge is held back only while the job is still watched)
CREATE OR REPLACE FUNCTION app.job_reference_columns()
 RETURNS TABLE(table_name text, column_name text)
 LANGUAGE sql
 IMMUTABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
  values
    ('app.ad_events', 'job_id'),
    ('app.ad_spend_pulls', 'job_id'),
    ('app.ai_step_jobs', 'job_id'),
    ('app.billing_notice_sends', 'job_id'),
    ('app.billing_requests', 'job_id'),
    ('app.booking_deposit_holds', 'job_id'),
    ('app.collection_reminders_sent', 'customer_job_id'),
    ('app.consent_confirmations', 'job_id'),
    ('app.computed_numberings', 'job_id'),
    ('app.digest_sends', 'job_id'),
    ('app.digest_stop_tokens', 'job_id'),
    ('app.document_link_tokens', 'job_id'),
    ('app.document_messages', 'job_id'),
    ('app.email_reply_forwards', 'job_id'),
    ('app.email_reply_forwards', 'source_job_id'),
    ('app.email_reply_tokens', 'job_id'),
    ('app.email_tracking_stats', 'job_id'),
    ('app.email_tracking_tokens', 'job_id'),
    ('app.instant_replies', 'job_id'),
    ('app.invitation_email_sends', 'job_id'),
    ('app.invoice_document_pulls', 'job_id'),
    ('app.invoice_issue_requests', 'job_id'),
    ('app.landing_waitlist', 'job_id'),
    ('app.meeting_customer_messages', 'job_id'),
    ('app.merge_held_messages', 'job_id'),
    ('app.notify_email_sends', 'job_id'),
    ('app.nps_requests', 'job_id'),
    ('app.payment_link_refund_requests', 'job_id'),
    ('app.punch_card_alerts_sent', 'message_job_id'),
    ('app.punch_card_customer_notices', 'job_id'),
    ('app.punch_card_whatsapp_fallbacks', 'fallback_job_id'),
    ('app.punch_card_whatsapp_fallbacks', 'job_id'),
    ('app.quote_link_tokens', 'job_id'),
    ('app.quote_reminders', 'job_id'),
    ('app.recurring_card_update_messages', 'job_id'),
    ('app.recurring_charge_setups', 'job_id'),
    ('app.report_schedule_sends', 'job_id'),
    ('app.review_requests', 'job_id'),
    ('app.signature_customer_reminders', 'job_id'),
    ('app.signup_email_sends', 'job_id'),
    ('app.sms_balance_movements', 'job_id'),
    ('app.ticket_survey_requests', 'job_id'),
    ('app.whatsapp_auto_replies', 'job_id'),
    ('app.whatsapp_media', 'job_id'),
    ('app.whatsapp_sends', 'job_id'),
    ('public.background_requests', 'queue_job_id'),
    ('public.campaign_recipients', 'job_id'),
    ('public.computed_field_states', 'job_id'),
    ('public.external_calendars', 'job_id'),
    ('public.messages', 'job_id'),
    ('public.recurring_charges', 'job_id'),
    ('public.webhook_deliveries', 'job_id'),
    -- not named *job_id*: WhatsApp wallet charges and refunds name their job here (app.whatsapp_balance_charge(.., p_job))
    ('app.whatsapp_balance_movements', 'ref_id'),
    -- CMP-04: the messages a sequence enrollment queued (an array; app.jobs_unreferenced reads it with @>)
    ('public.sequence_enrollments', 'job_ids')
$function$;
revoke all on function app.job_reference_columns() from public, anon, authenticated, service_role;

-- the noted jobs that ended: one notice per person and kept record a run (021598's wording); no grants
create or replace function app.merge_held_message_notices(p_limit integer default 500) returns integer
language plpgsql security definer
set search_path = ''
as $$
declare
  v_ids uuid[];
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
           end as outcome
      from picked p left join app.jobs j on j.id = p.job_id
  ), ended as (
    update app.merge_held_messages h set ended_at = now(), outcome = judged.outcome, job_id = null
      from judged
     where h.id = judged.id and judged.outcome is not null
    returning h.id, h.outcome
  )
  select coalesce(array_agg(e.id) filter (where e.outcome = 'notified'), '{}') into v_ids from ended e;

  if cardinality(v_ids) = 0 then
    return 0;
  end if;
  with held as (
    select h.organization_id, h.lead_id, h.contact_id, h.sender_id,
           exists (select 1 from public.memberships m
                    where m.organization_id = h.organization_id and m.user_id = h.sender_id and m.status = 'active') as active
      from app.merge_held_messages h
     where h.id = any (v_ids)
  ), recipients as (
    select h.organization_id, h.lead_id, h.contact_id, h.sender_id as r from held h where h.active
    union all
    select h.organization_id, h.lead_id, h.contact_id, m.user_id from held h
      join public.memberships m on m.organization_id = h.organization_id and m.status = 'active' and m.role in ('owner', 'admin')
     where not h.active
  ), inserted as (
    insert into public.notifications (organization_id, user_id, type, title, body, entity_type, entity_id)
    select r.organization_id, r.r, 'system',
           case when count(*) = 1 then 'ההודעה לא נשלחה: הרשומה מוזגה'
                else count(*)::text || ' הודעות לא נשלחו: הרשומה מוזגה' end,
           'אפשר לשלוח שוב מהרשומה שנשארת.',
           case when r.lead_id is not null then 'lead' else 'contact' end,
           coalesce(r.lead_id, r.contact_id)
      from recipients r
     group by r.organization_id, r.r, r.lead_id, r.contact_id
    returning 1
  )
  select count(*) into v_notified from inserted;
  return v_notified;
end;
$$;
revoke all on function app.merge_held_message_notices(integer) from public, anon, authenticated, service_role;

-- the cron job's body: each part in its own block (no grants)
create or replace function app.run_merge_followups() returns void
language plpgsql security definer
set search_path = ''
as $$
begin
  begin
    perform app.conversation_fold_repairs(200);
  exception
    when others then
      raise warning 'run_merge_followups: the conversation folds were not repaired (%)', sqlstate;
  end;
  begin
    perform app.merge_held_message_notices(500);
  exception
    when others then
      raise warning 'run_merge_followups: the held messages were not judged (%)', sqlstate;
  end;
end;
$$;
revoke all on function app.run_merge_followups() from public, anon, authenticated, service_role;

do $$
begin
  if exists (select 1 from pg_extension where extname = 'pg_cron') then
    perform cron.schedule('crm-merge-followups', '6-59/10 * * * *', 'select app.run_merge_followups();');
  end if;
end;
$$;
