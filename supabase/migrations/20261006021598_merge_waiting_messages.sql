-- =============================================================================
-- RVW-209 (ד) remainder, owner's answer of 22 December 2026 (DECISIONS.md "תבנית WhatsApp שממתינה לשליחה לכפיל שמוזג": ב, with
-- an exception): a customer message still waiting to be sent to a merged duplicate
-- =============================================================================
-- Every `message.send` job (WhatsApp, email, SMS; a person's send or an automatic one) whose payload names the duplicate lead or
-- contact and that is still waiting (queued, or failed and waiting its retry) is judged once, from the `merged` timeline entry
-- public.merge_records writes (after the picks, before the duplicate is deleted):
--   * moved to the kept record (the kept lead, or, when the kept lead is converted, already or by the duplicate's conversion
--     copied in the same merge, the kept lead's contact: RVW-196's branch; the kept contact for a contact merge) ONLY when the
--     duplicate's address for the job's channel equals the address the job would now go to after normalization: phone_e164 for
--     SMS and WhatsApp, the email trimmed and lower-cased for email (a WhatsApp free text goes to the number the customer last
--     wrote from, which the composer accepts only while it is the record's phone: equal numbers keep that true; different
--     numbers cancel it, the safe side). The payload's lead_id / contact_id is rewritten (every other key kept; app.job_payload_ok
--     judges it) and the composer judges the kept record at send time as for any send (consent on the number or address used);
--   * otherwise cancelled: status refused, `refused:merged`, counted in app.job_cancel_counts (reason 'merged'); a count or charge
--     already taken goes back (WhatsApp: app.whatsapp_usage_give_back, which also refunds the wallet; SMS: app.sms_balance_refund
--     and the counted day through app.sms_usage_give_back; email: app.email_usage_give_back; a counted job never stamped by a
--     composer gives its usage back through app.whatsapp_usage_give_back, whose usage part serves every channel). A failed job
--     waiting its retry never reached a provider (a try that may have reached one ends the job dead), so a refund is safe.
--     No public.messages row is written (no outbound message reopens the kept conversation); the job's payload keeps naming
--     the duplicate, so it shows on no card.
--   * The person who sent it (payload sent_by_user_id, else reply_to_user_id, else the WhatsApp send row's sender) gets ONE
--     `system` bell notice per merge "ההודעה לא נשלחה: הרשומה מוזגה" / "N הודעות לא נשלחו: הרשומה מוזגה", body "אפשר לשלוח שוב
--     מהרשומה שנשארת.", linking to the kept record (entity lead|contact); a sender who is no longer an active member hands it to
--     the active owners and admins (one each). A message an automation queued (automation_id or pressed_by_user_id), or a
--     server chooser's (no person), tells nobody.
--   * The kept record's `merged` entry carries `waiting_messages_cancelled` (the count; the app draws "N הודעות ממתינות בוטלו
--     במיזוג" under it). No new activity kind.
-- A job a worker is running (status running) is never cancelled (it may be at the provider): with an equal address its payload
-- moves; otherwise it is left as is and its WhatsApp send row moves, so its composer refuses it (`no_customer`, the record it
-- names is gone) and the sweep refunds a charge. An ended job's (done, dead, refused) WhatsApp send row moves too, without its
-- payload, so app.whatsapp_sends_sweep still empties its text and refunds a refused charged job (021598's first form).
--
-- Business-scoped: the business is the entry's organization_id, the kept record the entry's own, the duplicate the entry's
-- merged_id read in that business; jobs and send rows are taken `for update skip locked` (a job a worker holds right now is
-- left alone: accepted, as message_cancel_waiting). It runs as a BEFORE INSERT trigger on the entry so the count is written
-- into the entry itself (no second update, no extra audit line). Two partial indexes find a business's waiting jobs naming a
-- record. No composer is redefined (tests 352, 367, 479, 284 pins unchanged). No statement starts with drop; no row removed.
-- Safe to run twice.
-- =============================================================================

create index if not exists jobs_message_lead_waiting_idx on app.jobs (organization_id, (payload ->> 'lead_id'))
  where kind = 'message.send' and status in ('queued', 'failed', 'running');
create index if not exists jobs_message_contact_waiting_idx on app.jobs (organization_id, (payload ->> 'contact_id'))
  where kind = 'message.send' and status in ('queued', 'failed', 'running');

-- the count or charge a cancelled waiting job had taken, given back (no grants)
create or replace function app.merge_message_give_back(p_job uuid) returns void
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_job app.jobs;
begin
  select * into v_job from app.jobs j where j.id = p_job for update;
  if v_job.id is null or v_job.kind <> 'message.send' then
    return;
  end if;
  if (v_job.payload ->> 'channel') = 'sms' then
    -- SMS-06: the segments charged go back (idempotent by the job's own movements; nothing when none was charged)
    perform app.sms_balance_refund(p_job);
    if v_job.sms_counted_on is not null then
      perform app.sms_usage_give_back(p_job);
      return;
    end if;
  elsif (v_job.payload ->> 'channel') = 'email' and v_job.email_counted_on is not null then
    perform app.email_usage_give_back(p_job);
    return;
  end if;
  -- WhatsApp's wallet charge and, for every channel, a count the send check took (the day of the send row, else today)
  perform app.whatsapp_usage_give_back(p_job);
end;
$$;
revoke all on function app.merge_message_give_back(uuid) from public, anon, authenticated, service_role;

create or replace function app.merge_waiting_messages() returns trigger
language plpgsql security definer
set search_path = ''
as $$
declare
  v_merged    uuid;
  v_is_lead   boolean;
  v_to_lead   uuid;
  v_to_contact uuid;
  v_dup_phone text;
  v_dup_email text;
  v_to_phone  text;
  v_to_email  text;
  v_row       record;
  v_channel   text;
  v_same      boolean;
  v_sender    uuid;
  v_senders   uuid[] := '{}';
  v_cancelled integer := 0;
begin
  if coalesce(new.metadata ->> 'merged_id', '') !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then
    return new;
  end if;
  v_merged := (new.metadata ->> 'merged_id')::uuid;

  if new.lead_id is not null then
    if v_merged = new.lead_id then
      return new;
    end if;
    v_is_lead := true;
    select nullif(btrim(l.phone_e164), ''), nullif(lower(btrim(l.email)), '') into v_dup_phone, v_dup_email
      from public.leads l where l.organization_id = new.organization_id and l.id = v_merged;
    if not found then
      return new;
    end if;
    -- RVW-196: a converted kept lead hands the duplicate's messages to its contact
    select l.converted_contact_id into v_to_contact
      from public.leads l
     where l.organization_id = new.organization_id and l.id = new.lead_id and l.converted_at is not null;
    if v_to_contact is not null then
      select nullif(btrim(c.phone_e164), ''), nullif(lower(btrim(c.email)), '') into v_to_phone, v_to_email
        from public.contacts c where c.organization_id = new.organization_id and c.id = v_to_contact;
    else
      v_to_lead := new.lead_id;
      select nullif(btrim(l.phone_e164), ''), nullif(lower(btrim(l.email)), '') into v_to_phone, v_to_email
        from public.leads l where l.organization_id = new.organization_id and l.id = v_to_lead;
    end if;
  elsif new.contact_id is not null then
    if v_merged = new.contact_id then
      return new;
    end if;
    v_is_lead := false;
    select nullif(btrim(c.phone_e164), ''), nullif(lower(btrim(c.email)), '') into v_dup_phone, v_dup_email
      from public.contacts c where c.organization_id = new.organization_id and c.id = v_merged;
    if not found then
      return new;
    end if;
    v_to_contact := new.contact_id;
    select nullif(btrim(c.phone_e164), ''), nullif(lower(btrim(c.email)), '') into v_to_phone, v_to_email
      from public.contacts c where c.organization_id = new.organization_id and c.id = v_to_contact;
  else
    return new;
  end if;

  -- 1. the duplicate's jobs still to send (a constant key per branch, so the partial indexes serve the read)
  for v_row in
    select j.id, j.status, j.payload from app.jobs j
     where j.organization_id = new.organization_id and j.kind = 'message.send' and j.status in ('queued', 'failed', 'running')
       and v_is_lead and (j.payload ->> 'lead_id') = v_merged::text
    union all
    select j.id, j.status, j.payload from app.jobs j
     where j.organization_id = new.organization_id and j.kind = 'message.send' and j.status in ('queued', 'failed', 'running')
       and not v_is_lead and (j.payload ->> 'contact_id') = v_merged::text
     order by 1
  loop
    -- take the job row; one a worker holds right now is left alone
    perform 1 from app.jobs j where j.id = v_row.id and j.status = v_row.status for update skip locked;
    if not found then
      continue;
    end if;
    v_channel := v_row.payload ->> 'channel';
    v_same := case when v_channel = 'email' then v_dup_email is not null and v_dup_email = v_to_email
                   else v_dup_phone is not null and v_dup_phone = v_to_phone end;
    if v_same then
      update app.jobs j
         set payload = (j.payload - 'lead_id' - 'contact_id')
                       || case when v_to_lead is not null then jsonb_build_object('lead_id', v_to_lead)
                               else jsonb_build_object('contact_id', v_to_contact) end
       where j.id = v_row.id;
      update app.whatsapp_sends s set lead_id = v_to_lead, contact_id = v_to_contact
       where s.job_id = v_row.id and s.organization_id = new.organization_id;
    elsif v_row.status in ('queued', 'failed') then
      -- the send row first (it names the duplicate and would go with it); the sweep empties its text
      update app.whatsapp_sends s set lead_id = v_to_lead, contact_id = v_to_contact
       where s.job_id = v_row.id and s.organization_id = new.organization_id;
      update app.jobs j set status = 'refused', lease_id = null, locked_until = null, finished_at = now(),
                            last_error = 'refused:merged'
       where j.id = v_row.id;
      perform app.merge_message_give_back(v_row.id);
      v_cancelled := v_cancelled + 1;
      -- the person who sent it; an automation's (or a button press's) message and a server chooser's tell nobody
      v_sender := null;
      if not (v_row.payload ? 'automation_id') and not (v_row.payload ? 'pressed_by_user_id') then
        v_sender := case when (coalesce(v_row.payload ->> 'sent_by_user_id', v_row.payload ->> 'reply_to_user_id'))
                              ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
                         then (coalesce(v_row.payload ->> 'sent_by_user_id', v_row.payload ->> 'reply_to_user_id'))::uuid end;
        if v_sender is null then
          select s.sent_by into v_sender from app.whatsapp_sends s
           where s.job_id = v_row.id and s.organization_id = new.organization_id and s.automatic is null;
        end if;
      end if;
      if v_sender is not null then
        v_senders := v_senders || v_sender;
      end if;
    end if;
    -- a running job with another address: left as is (its send row moves in step 2)
  end loop;

  -- 2. the duplicate's remaining WhatsApp send rows (ended jobs, a running job left as is), without their payload
  update app.whatsapp_sends s set lead_id = v_to_lead, contact_id = v_to_contact
   where s.organization_id = new.organization_id
     and s.job_id in (select s2.job_id from app.whatsapp_sends s2
                       where s2.organization_id = new.organization_id
                         and ((v_is_lead and s2.lead_id = v_merged) or (not v_is_lead and s2.contact_id = v_merged))
                       order by s2.job_id
                       for update skip locked);

  if v_cancelled > 0 then
    insert into app.job_cancel_counts (organization_id, reason, pending)
    values (new.organization_id, 'merged', v_cancelled)
    on conflict (organization_id, reason) do update set pending = app.job_cancel_counts.pending + excluded.pending;
    new.metadata := new.metadata || jsonb_build_object('waiting_messages_cancelled', v_cancelled);
  end if;

  -- 3. one notice per person per merge: the sender while an active member, else the active owners and admins
  if cardinality(v_senders) > 0 then
    begin
      with sent as (
        select x.u, exists (select 1 from public.memberships m
                             where m.organization_id = new.organization_id and m.user_id = x.u and m.status = 'active') as active
          from unnest(v_senders) as x(u)
      ), recipients as (
        select s.u as r from sent s where s.active
        union all
        select m.user_id from sent s
          join public.memberships m on m.organization_id = new.organization_id and m.status = 'active'
                                   and m.role in ('owner', 'admin')
         where not s.active
      )
      insert into public.notifications (organization_id, user_id, type, title, body, entity_type, entity_id)
      select new.organization_id, r.r, 'system',
             case when count(*) = 1 then 'ההודעה לא נשלחה: הרשומה מוזגה'
                  else count(*)::text || ' הודעות לא נשלחו: הרשומה מוזגה' end,
             'אפשר לשלוח שוב מהרשומה שנשארת.',
             case when v_to_lead is not null then 'lead' else 'contact' end,
             coalesce(v_to_lead, v_to_contact)
        from recipients r
       group by r.r;
    exception when others then
      if sqlstate in ('40P01', '40001', '55P03') then
        raise;
      end if;
      -- a notice never fails the merge: one warning, the business id only
      raise warning 'merge_waiting_messages: the notices of business % were not written (%)', new.organization_id, sqlstate;
    end;
  end if;
  return new;
end;
$$;
revoke all on function app.merge_waiting_messages() from public, anon, authenticated, service_role;

create or replace trigger activities_zzzz_merge_waiting_messages before insert on public.activities
  for each row
  when (new.type = 'system' and (new.lead_id is not null or new.contact_id is not null) and new.metadata ? 'merged_id')
  execute function app.merge_waiting_messages();
