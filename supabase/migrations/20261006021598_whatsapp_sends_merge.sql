-- =============================================================================
-- RVW-209 (ד) remainder (review of 17 December 2026): a merge carries the duplicate's WhatsApp sends (WA-03 outbound)
-- =============================================================================
-- What a person's (or PKG-03's automatic) WhatsApp send holds waits in app.whatsapp_sends, beside its message.send job,
-- whose payload names the record (lead_id or contact_id). public.merge_records deletes the duplicate, and the send row's
-- composite FK to the lead or contact cascades: the row was gone, so public.whatsapp_job_compose refused the waiting job
-- 'whatsapp_unsupported' and told the owners that a chooser queued an unsupported WhatsApp message (a wrong notice), and a
-- charge already taken on an earlier lease was never refunded by app.whatsapp_sends_sweep (the row it reads was gone).
--
-- From the `merged` timeline entry (the pattern of app.merge_messages / app.merge_whatsapp_messages, 021494, and
-- app.merge_automation_waits, 021588), app.merge_whatsapp_sends moves every send row of the merge's own business whose
-- record is the duplicate to the kept record: the kept lead, or, when the kept lead is converted (already, or by the
-- duplicate's conversion copied in the same merge), the kept lead's contact (RVW-196's branch); the kept contact for a
-- contact merge. For a job still to be sent (queued, failed and waiting its retry, or running) the job's payload names the
-- same record in the same update: lead_id is replaced, or for the converted branch removed and contact_id written (the
-- payload keeps every other key; app.job_payload_ok, a check constraint on app.jobs, judges the result). An ended job's row
-- (done, dead, refused) moves without its payload, so the sweep still empties its text and refunds a refused charged job.
--
-- Nothing is judged here: the composer judges the kept record at send time exactly as for any send (live, its current
-- phone, the deal's contact, the 24-hour window and the number the customer last wrote from for free text, consent on the
-- number used, the template, the sender, the wallet). A template therefore goes to the kept record's current phone, as a
-- waiting template already goes to the record's current phone after a person edits it (owner question in the report).
-- No composer check is changed; public.whatsapp_job_compose is not redefined (test 479's pin unchanged).
--
-- Locks: merge_records holds both records. The send rows and their jobs are taken `for update of s, j skip locked`: a job
-- a worker is composing at that moment (it holds the job row, then the send row) is left alone and goes on as before
-- (refused when its row is gone; accepted, rare). The kept record is read from the entry and the business from the
-- entry's organization_id, never from a payload.
-- No statement starts with drop; no row is removed. Safe to run twice.
-- =============================================================================

create or replace function app.merge_whatsapp_sends() returns trigger
language plpgsql security definer
set search_path = ''
as $$
declare
  v_merged  uuid;
  v_lead    uuid;
  v_contact uuid;
  v_row     record;
begin
  if (new.metadata ->> 'merged_id') !~ '^[0-9a-fA-F-]{36}$' then
    return null;
  end if;
  v_merged := (new.metadata ->> 'merged_id')::uuid;

  if new.lead_id is not null and v_merged <> new.lead_id then
    -- RVW-196: a converted kept lead hands the duplicate's sends to its contact
    select l.converted_contact_id into v_contact
      from public.leads l
     where l.organization_id = new.organization_id and l.id = new.lead_id and l.converted_at is not null;
    if v_contact is null then
      v_lead := new.lead_id;
    end if;
    for v_row in
      select s.job_id, j.status from app.whatsapp_sends s
        join app.jobs j on j.id = s.job_id
       where s.organization_id = new.organization_id and s.lead_id = v_merged
         and j.organization_id = new.organization_id
       order by s.job_id
       for update of s, j skip locked
    loop
      if v_row.status in ('queued', 'failed', 'running') then
        update app.jobs j
           set payload = (j.payload - 'lead_id' - 'contact_id')
                         || case when v_lead is not null then jsonb_build_object('lead_id', v_lead)
                                 else jsonb_build_object('contact_id', v_contact) end
         where j.id = v_row.job_id and j.organization_id = new.organization_id
           and (j.payload ->> 'lead_id') = v_merged::text;
      end if;
      update app.whatsapp_sends s set lead_id = v_lead, contact_id = v_contact
       where s.job_id = v_row.job_id and s.organization_id = new.organization_id;
    end loop;
  elsif new.contact_id is not null and v_merged <> new.contact_id then
    for v_row in
      select s.job_id, j.status from app.whatsapp_sends s
        join app.jobs j on j.id = s.job_id
       where s.organization_id = new.organization_id and s.contact_id = v_merged
         and j.organization_id = new.organization_id
       order by s.job_id
       for update of s, j skip locked
    loop
      if v_row.status in ('queued', 'failed', 'running') then
        update app.jobs j
           set payload = j.payload || jsonb_build_object('contact_id', new.contact_id)
         where j.id = v_row.job_id and j.organization_id = new.organization_id
           and (j.payload ->> 'contact_id') = v_merged::text;
      end if;
      update app.whatsapp_sends s set contact_id = new.contact_id
       where s.job_id = v_row.job_id and s.organization_id = new.organization_id;
    end loop;
  end if;
  return null;
end;
$$;
revoke all on function app.merge_whatsapp_sends() from public, anon, authenticated, service_role;

create or replace trigger activities_merge_whatsapp_sends after insert on public.activities
  for each row
  when (new.type = 'system' and (new.lead_id is not null or new.contact_id is not null) and new.metadata ? 'merged_id')
  execute function app.merge_whatsapp_sends();
