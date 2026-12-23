-- =============================================================================
-- RVW-224 (weekly review 2026-12-23): a customer message still waiting to be sent to a lead that is converted before it goes
-- =============================================================================
-- A `message.send` job queued for a lead (a scheduled card email up to 30 days ahead, a job waiting for sending hours, a cap
-- or its retry) kept naming the lead after a conversion: the composer reads the lead by `deleted_at is null` only (a converted
-- lead is not deleted) and app.jobs_record_message writes the public.messages row from the payload, so the message row, the
-- customer's reply (EML-04 stores it on the message row's record), its attachments, the open counts and the conversation
-- landed on the converted lead. app.convert_lead_messages (021490) moves only the rows that already exist.
--
-- Now a conversion judges every `message.send` job of the lead still waiting, exactly by 021598's owner-approved rule for a
-- merge into a converted lead (DECISIONS.md "תבנית WhatsApp שממתינה לשליחה לכפיל שמוזג", ב with an exception):
--   * moved to the lead's contact (converted_contact_id) ONLY when the lead's address for the job's channel equals the
--     contact's after normalization (phone_e164 for SMS and WhatsApp, the email trimmed and lower-cased for email). The payload's
--     lead_id becomes contact_id (every other key kept; app.job_payload_ok judges it) and its WhatsApp send row moves; the
--     composer judges the contact at send time as for any send. public.convert_lead copies the lead's phone and email into the
--     contact it makes, so this is the ordinary case.
--   * otherwise (only a converted_contact_id set some other way, e.g. a contact chosen by the server, or an address missing on
--     either side): a queued job, or a failed one waiting its retry, is cancelled `refused:converted`, counted in
--     app.job_cancel_counts (reason 'converted'), its count or charge given back through 021598's app.merge_message_give_back,
--     no public.messages row; the person who sent it (payload sent_by_user_id, else reply_to_user_id, else the WhatsApp send
--     row's sender) gets ONE `system` notice per conversion "ההודעה לא נשלחה: הרשומה הומרה" / "N הודעות לא נשלחו: הרשומה
--     הומרה", body "אפשר לשלוח שוב מהרשומה החדשה.", linking to the contact; a sender who is no longer an active member hands
--     it to the active owners and admins. An automation's, a button press's or a server chooser's message tells nobody.
--   * A job bound to something that stays on the lead is left on the lead and sent and recorded there as before: a card email
--     with record files (`file_ids`: the composer matches them to the payload's record and files do not follow a conversion)
--     and a job of the lead's signature document (`signature_document_id`). A meeting reminder, a review request and an
--     instant reply follow the record (their meeting, request and submission are judged against the contact after the move).
--   * A running job (a worker's live lease) is never cancelled (it may be at the provider): with an equal address its payload
--     moves (021598's rule: the record row is then written on the contact), otherwise it is left as is. A job row a worker holds
--     right now is skipped (`for update skip locked`; the composer then judges it). An ended job's WhatsApp send row moves too,
--     without its payload, so the sweep still empties its text and refunds a refused charged job.
-- Business-scoped by the lead's organization_id; reads 021598's partial index jobs_message_lead_waiting_idx. An AFTER trigger on
-- the conversion beside leads_messages_convert; app.convert_lead_messages, the composers and app.jobs_record_message are not
-- redefined (tests 284, 352, 367, 479 pins unchanged). No statement starts with drop; no row removed. Safe to run twice.
-- =============================================================================

create or replace function app.convert_waiting_messages() returns trigger
language plpgsql security definer
set search_path = ''
as $$
declare
  v_contact   uuid := new.converted_contact_id;
  v_lead_phone text;
  v_lead_email text;
  v_to_phone  text;
  v_to_email  text;
  v_row       record;
  v_channel   text;
  v_same      boolean;
  v_sender    uuid;
  v_senders   uuid[] := '{}';
  v_cancelled integer := 0;
begin
  if new.converted_at is null or v_contact is null then
    return null;
  end if;
  select nullif(btrim(l.phone_e164), ''), nullif(lower(btrim(l.email)), '') into v_lead_phone, v_lead_email
    from public.leads l where l.organization_id = new.organization_id and l.id = new.id;
  select nullif(btrim(c.phone_e164), ''), nullif(lower(btrim(c.email)), '') into v_to_phone, v_to_email
    from public.contacts c where c.organization_id = new.organization_id and c.id = v_contact;
  if not found then
    return null;
  end if;

  -- 1. the lead's jobs still to send (021598's partial index serves the read)
  for v_row in
    select j.id, j.status, j.payload from app.jobs j
     where j.organization_id = new.organization_id and j.kind = 'message.send' and j.status in ('queued', 'failed', 'running')
       and (j.payload ->> 'lead_id') = new.id::text
     order by j.id
  loop
    -- take the job row; one a worker holds right now is left alone (its composer judges it)
    perform 1 from app.jobs j where j.id = v_row.id and j.status = v_row.status for update skip locked;
    if not found then
      continue;
    end if;
    -- bound to something that stays on the lead: left on the lead, sent and recorded there as before (review): a card
    -- email's record files (the composer matches them to the payload's record; files do not follow a conversion, it would end
    -- attachment_changed) and the lead's own signature document (document_changed). A meeting reminder, a review request and
    -- an instant reply follow the record (convert_lead moves meetings, leads_review_requests_convert the requests) and move.
    if (jsonb_typeof(v_row.payload -> 'file_ids') = 'array' and jsonb_array_length(v_row.payload -> 'file_ids') > 0)
       or v_row.payload ? 'signature_document_id' then
      continue;
    end if;
    v_channel := v_row.payload ->> 'channel';
    v_same := case when v_channel = 'email' then v_lead_email is not null and v_lead_email = v_to_email
                   else v_lead_phone is not null and v_lead_phone = v_to_phone end;
    if v_same then
      update app.jobs j
         set payload = (j.payload - 'lead_id' - 'contact_id') || jsonb_build_object('contact_id', v_contact)
       where j.id = v_row.id;
      update app.whatsapp_sends s set lead_id = null, contact_id = v_contact
       where s.job_id = v_row.id and s.organization_id = new.organization_id;
    elsif v_row.status in ('queued', 'failed') then
      update app.whatsapp_sends s set lead_id = null, contact_id = v_contact
       where s.job_id = v_row.id and s.organization_id = new.organization_id;
      update app.jobs j set status = 'refused', lease_id = null, locked_until = null, finished_at = now(),
                            last_error = 'refused:converted'
       where j.id = v_row.id;
      perform app.merge_message_give_back(v_row.id);
      v_cancelled := v_cancelled + 1;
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
    -- a running job with another address: left as is
  end loop;

  -- 2. the lead's remaining WhatsApp send rows (ended jobs, a running job left as is), without their payload
  update app.whatsapp_sends s set lead_id = null, contact_id = v_contact
   where s.organization_id = new.organization_id
     and s.job_id in (select s2.job_id from app.whatsapp_sends s2
                       where s2.organization_id = new.organization_id and s2.lead_id = new.id
                       order by s2.job_id
                       for update skip locked);

  if v_cancelled > 0 then
    insert into app.job_cancel_counts (organization_id, reason, pending)
    values (new.organization_id, 'converted', v_cancelled)
    on conflict (organization_id, reason) do update set pending = app.job_cancel_counts.pending + excluded.pending;
  end if;

  -- 3. one notice per person: the sender while an active member, else the active owners and admins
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
             case when count(*) = 1 then 'ההודעה לא נשלחה: הרשומה הומרה'
                  else count(*)::text || ' הודעות לא נשלחו: הרשומה הומרה' end,
             'אפשר לשלוח שוב מהרשומה החדשה.',
             'contact', v_contact
        from recipients r
       group by r.r;
    exception when others then
      if sqlstate in ('40P01', '40001', '55P03') then
        raise;
      end if;
      -- a notice never fails the conversion: one warning, the business id only
      raise warning 'convert_waiting_messages: the notices of business % were not written (%)', new.organization_id, sqlstate;
    end;
  end if;
  return null;
end;
$$;
revoke all on function app.convert_waiting_messages() from public, anon, authenticated, service_role;

create or replace trigger leads_waiting_messages_convert
  after update of converted_at, converted_contact_id on public.leads
  for each row
  when (new.converted_at is not null and new.converted_contact_id is not null
        and (old.converted_at is null or old.converted_contact_id is distinct from new.converted_contact_id))
  execute function app.convert_waiting_messages();
